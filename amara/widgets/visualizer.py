"""Ses görselleştirici: arka planın ortasında, çalan sesin frekanslarına göre inip kalkan çizgili çubuklar.

- Ortadan aşağı-yukarı simetrik ince çubuklar; her çubuk küçük bölümlerden (çizgi çizgi) oluşur.
- Ortada bas, kenarlara doğru tiz; komşu çubuklar biraz farklı oynar (düz bir tepe değil, canlı).
- Arka plan öğesi olduğu için hafif bulanık; arkasında aynı biçimde geniş, yumuşak bir ışıma.
- Çizim: çubuk biçimi ayrılabilir (dikey bölüm profili × yatay çubuk profili) → numpy ile tek kanallık alfa,
  Qt bunu temanın renk geçişiyle boyar; ışıma 1/4 çözünürlükte, arkaya konur. Kare başına ~1 ms.
- Ses gelince ~0,35 sn'de belirir, sessizlikte ~0,9 sn'de söner; alpha 0 olunca çağıran zamanlayıcıyı durdurur.
Tasarım: docs/specs/2026-11-12-gorsellestirici-design.md
"""
import math

import numpy as np
from PySide6.QtCore import QPointF, QRectF
from PySide6.QtGui import QBrush, QColor, QImage, QLinearGradient, QPainter

from .. import theme

BANDS = 24
BAR_W, BAR_GAP = 5, 4          # mantıksal piksel
SEG, SEG_GAP = 3, 3            # çubuğun bölümleri (bulanıkken de aralar seçilsin)
SOFT = 1.05                    # çubuk bulanıklığı (Gauss sigma, piksel): çizgiler seçilir ama keskin değil
BAR_A, GLOW_A = 0.62, 0.32
# hareket: her bant kendi yakın geçmişine göre (tepe HI_FALL/sn iner, dip LO_RISE/sn çıkar, aralık en az DYN_MIN);
# boy = ham seviye + bandın oynaması + bütün bantların ortak vuruşu
HI_FALL, LO_RISE, DYN_MIN = 0.6, 0.3, 0.06
W_RAW, W_BAND, W_ALL = 0.3, 0.45, 0.12
ATTACK, RELEASE = 0.012, 0.07
# görünüş: komşu çubuklar SPREAD bant kadar farklı bantlardan beslenir (dişli, referanstaki dalga gibi), sabit
# boy çeşitliliği JAG_LO..1; GAIN = kullanıcının hassasiyeti (Ayarlar, %50 → 1,0)
SPREAD, JAG_LO, SMOOTH_NB = 3, 0.45, False
GAIN = 1.0


def colors() -> tuple:
    """Vurgu + ikinci renk; ikinci renk renksizse (Porcelain'in siyahı gibi) vurgunun koyu tonu."""
    th = theme.current()
    a, b = QColor(th["accent"]), QColor(th["accent2"])
    if b.hsvSaturationF() < 0.15:
        b = QColor(theme.mix(th["accent"], th["text"], 0.3))
    return a, b


def inks() -> tuple:
    """(çubuk solda, sağda, ışıma solda, sağda): koyu temada çubuklar beyaza çekilir (ışık gibi), açıkta koyulaşır."""
    th = theme.current()
    a, b = colors()
    to = "#ffffff" if th.get("dark", True) else th["text"]
    f = 0.5 if th.get("dark", True) else 0.25
    return QColor(theme.mix(a.name(), to, f)), QColor(theme.mix(b.name(), to, f)), a, b


FADE = 0.12                    # uçlarda sönme payı (genişliğin oranı)


def _fade(u):
    """Uçlarda yumuşak sönme (0 → 1), u: 0-1 konum."""
    return np.clip(np.minimum(u, 1.0 - u) / FADE, 0.0, 1.0) ** 1.5


def _ink_gradient(w: float, c0: QColor, c1: QColor) -> QLinearGradient:
    """Soldan sağa renk geçişi; uçlarda saydamlaşır (çubukların kenar sönmesi bedavaya boyamada olur)."""
    g = QLinearGradient(0, 0, w, 0)
    stops = [0.0, FADE * 0.25, FADE * 0.5, FADE * 0.75, FADE]
    for t in stops + [1.0 - s for s in reversed(stops)]:
        c = QColor(round(c0.red() + (c1.red() - c0.red()) * t), round(c0.green() + (c1.green() - c0.green()) * t),
                   round(c0.blue() + (c1.blue() - c0.blue()) * t))
        c.setAlphaF(float(_fade(np.array(t))))
        g.setColorAt(t, c)
    return g


def _gauss(s: float):
    r = max(1, math.ceil(3 * s))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / s) ** 2)
    return k / k.sum(), r


class Bars:
    def __init__(self):
        self.t = 0.0
        self.alpha = 0.0
        self.band = (0.0, 0.0)          # son karede çizilenin kapladığı y aralığı (yenileme alanı için)
        self.gain = GAIN                # hassasiyet çarpanı
        self._lv = np.zeros(BANDS)      # gösterilen bant boyları (0-1)
        self._hi = np.zeros(BANDS)      # her bandın yakın geçmişteki tepe / dip seviyesi
        self._lo = np.zeros(BANDS)
        self._cols = None               # genişliğe bağlı önbellek
        self._rows = None               # yüksekliğe bağlı önbellek
        self._frame = None              # ((genişlik, yükseklik, dpr), QImage): kare tekrar kullanılır
        self._grad = None               # (anahtar, renk geçişi): tema/genişlik değişince yeniden kurulur

    def step(self, dt: float, levels, loud: bool):
        self.t += dt
        if loud:
            self.alpha = min(1.0, self.alpha + dt / 0.35)
        else:
            self.alpha = max(0.0, self.alpha - dt / 0.9)
        lv = np.asarray(levels, float)
        if lv.shape == (BANDS,):
            # her bant kendi son birkaç saniyelik aralığına göre ölçülür: yüksek sesli (sıkıştırılmış) müzikte bütün
            # bantlar hep tepede durur, yalnız ham seviye "oynayan bir top" gibi görünür; böylece her vuruş seçilir
            self._hi = np.maximum(lv, self._hi - dt * HI_FALL)
            self._lo = np.minimum(lv, self._lo + dt * LO_RISE)
            dyn = np.clip((lv - self._lo) / np.maximum(self._hi - self._lo, DYN_MIN), 0.0, 1.0)
            target = np.clip(W_RAW * lv * lv + W_BAND * dyn + W_ALL * dyn.mean(), 0.0, 1.0)
            k = np.where(target > self._lv, min(1.0, dt / ATTACK), min(1.0, dt / RELEASE))   # anında çık, çabuk in
            self._lv += (target - self._lv) * k

    # ------------------------------------------------------------------ düzen (boyut değişince bir kez)
    def _layout_cols(self, w: int) -> dict:
        if self._cols is not None and self._cols["w"] == w:
            return self._cols
        p = BAR_W + BAR_GAP
        nb = max(1, (w + BAR_GAP) // p)
        x0 = (w - (nb * p - BAR_GAP)) // 2                               # tam piksel: her çubuk aynı profil
        # bir çubuğun yatay profili (bulanık kutu), aralığın yarısı kadar iki yana taşar; çubuklar bunun kopyası
        lead = BAR_GAP // 2
        xc = np.arange(p) + 0.5 - lead
        erf = np.frompyfunc(math.erf, 1, 1)
        s = SOFT * math.sqrt(2)
        prof = 0.5 * (erf(xc / s).astype(float) - erf((xc - BAR_W) / s).astype(float))
        u = (np.arange(nb) + 0.5) / nb
        rng = np.random.default_rng(nb)
        wq = max(2, w // 4)
        xq = (np.arange(wq) + 0.5) * w / wq
        comb = QImage(p, 1, QImage.Format.Format_ARGB32_Premultiplied)   # profil: döşenen 9×1 alfa deseni
        for i, a in enumerate(prof):
            comb.setPixelColor(i, 0, QColor(0, 0, 0, max(0, min(255, round(a * 255)))))
        self._cols = dict(
            w=w, nb=nb, x0=x0 - lead, comb=QBrush(comb), u=u,
            spec_x=np.clip(np.abs(2.0 * u - 1.0) * (BANDS - 1) + rng.integers(-SPREAD, SPREAD + 1, nb), 0, BANDS - 1),
            env=np.clip(np.minimum(u, 1.0 - u) / 0.12, 0.0, 1.0) ** 0.7,          # düz; yalnız uçlarda alçalır
            jag=rng.uniform(JAG_LO, 1.0, nb), wob_w=rng.uniform(1.6, 3.6, nb), wob_p=rng.uniform(0, 2 * np.pi, nb),
            wq=wq, idxq=np.clip(np.round((xq - x0 - BAR_W / 2) / p).astype(np.intp), 0, nb - 1),
            fadeq=_fade(xq / w), uq=xq / w)
        return self._cols

    def _layout_rows(self, h: int) -> dict:
        if self._rows is not None and self._rows["h"] == h:
            return self._rows
        odd = h % 2
        hh = (h + 1) // 2
        d = np.arange(hh) + (0.0 if odd else 0.5)                        # merkez çizgisine uzaklık
        pitch = SEG + SEG_GAP
        q = d - SEG_GAP / 2
        maxsegs = max(1, int((hh * 0.92 - SEG_GAP / 2) // pitch))
        tip = 1.0 - 0.45 * np.clip(d / (maxsegs * pitch), 0, 1)        # uca doğru hafif sönük
        k, r = _gauss(SOFT)
        hq = max(2, h // 4)
        dq = np.abs((np.arange(hq) + 0.5) * h / hq - h / 2).astype(np.float32)
        self._rows = dict(
            h=h, odd=odd, hh=hh, seg_i=np.floor(q / pitch), mask=(((q % pitch) < SEG) & (q >= 0)) * tip,
            maxsegs=maxsegs, k=k, r=r, pad=np.arange(r, 0, -1) if odd else np.arange(r - 1, -1, -1),
            hq=hq, dq=dq, fadeq=(1.0 - np.clip(dq / (h / 2), 0, 1)) ** 1.5)
        return self._rows

    # ------------------------------------------------------------------ kare
    def heights(self, w: int, h: int = 0) -> np.ndarray:
        """Her çubuğun o anki boyu (0-1, yarım yüksekliğe göre), soldan sağa."""
        C = self._layout_cols(max(8, int(w)))
        spec = np.interp(C["spec_x"], np.arange(BANDS), self._lv)
        if SMOOTH_NB:
            spec = np.convolve(np.pad(spec, 1, mode="edge"), (0.25, 0.5, 0.25), mode="valid")   # tek çubuk diken olmasın
        wob = 0.8 + 0.2 * np.sin(self.t * C["wob_w"] + C["wob_p"])
        return np.clip(spec * C["env"] * C["jag"] * wob * self.gain, 0, 1)

    def render(self, w: int, h: int, dpr: float = 1.0) -> QImage:
        """Görselleştirici dikdörtgeninin tamamı için tek, cihaz çözünürlüğünde hazır kare."""
        w, h = max(8, int(w)), max(8, int(h))
        C, R = self._layout_cols(w), self._layout_rows(h)
        b_ink0, b_ink1, g_ink0, g_ink1 = inks()
        dark = theme.current().get("dark", True)
        pitch = SEG + SEG_GAP
        n = 1.0 + self.heights(w, h) * (R["maxsegs"] - 1)                              # en az bir bölüm

        # çubuklar: yarım yükseklikte bölüm profili, dikey bulanıklık (merkezden aynalı), sonra yatay profil
        hh, r, k = R["hh"], R["r"], R["k"]
        M = np.clip(n[None, :] - R["seg_i"][:, None], 0.0, 1.0) * R["mask"][:, None]
        P = np.vstack((M[R["pad"]], M, np.zeros((r, C["nb"]))))
        B = k[0] * P[0:hh]
        for j in range(1, 2 * r + 1):
            B += k[j] * P[j:j + hh]
        lit = np.nonzero(B.max(axis=1) > 0.4 / 255)[0]
        e = int(lit[-1]) + 1 if len(lit) else 1                          # yalnız dolu satırlar hesaplanır
        # yalnız ÜST yarı çizilir (merkez satırı dahil); alt yarı en sonda bunun aynası olarak kopyalanır
        V = B[e - 1::-1]
        y0 = h // 2 - (e - 1) if R["odd"] else h // 2 - e
        # numpy yalnız satır × çubuk alfası (küçük, çubuk başına bir sütun); Qt bu küçük resmi renk geçişiyle boyar
        # (uç sönmesi dahil), sonra yatayda her çubuğu 9 piksele açar; profili (aralar, bulanık kenar) desen fırçası çarpar
        V8 = np.ascontiguousarray((V * (255.0 * BAR_A * self.alpha) + 0.5).astype(np.uint8))
        rows, nb = V8.shape
        vimg = QImage(nb, rows, QImage.Format.Format_ARGB32_Premultiplied)
        vimg.fill(0)
        q = QPainter(vimg)
        q.drawImage(0, 0, QImage(V8.data, nb, rows, nb, QImage.Format.Format_Alpha8))
        q.setCompositionMode(QPainter.CompositionMode.CompositionMode_SourceIn)
        key = (nb, b_ink0.rgba(), b_ink1.rgba())
        if self._grad is None or self._grad[0] != key:
            self._grad = (key, _ink_gradient(nb, b_ink0, b_ink1))
        q.fillRect(vimg.rect(), self._grad[1])
        q.end()

        # ışıma: çubukların zarfı, 1/4 çözünürlükte, yine yalnız üst yarı (merkezi aşan bir satır payıyla)
        wq, hq = C["wq"], R["hq"]
        sy = h / hq
        nt = min(hq, int(h / 2 / sy + 0.5) + 1)
        Hc = (n * pitch)[C["idxq"]].astype(np.float32)
        kq, rq = _gauss(3.0)
        Hc = np.convolve(np.pad(Hc, rq, mode="edge"), kq, mode="valid")
        G = 1.0 / (1.0 + np.exp(np.clip((R["dq"][:nt, None] - 0.8 * Hc[None, :]) * np.float32(1 / 14.0), -30, 30)))
        G *= R["fadeq"][:nt, None] * C["fadeq"][None, :] * (255.0 * GLOW_A * (1.0 if dark else 0.6) * self.alpha)
        ga = np.ascontiguousarray(G.astype(np.uint8))
        gl = np.nonzero(ga.max(axis=1) > 1)[0]
        g0 = max(0, int(gl[0]) - 1) if len(gl) else nt
        gimg = QImage(wq, nt, QImage.Format.Format_ARGB32_Premultiplied)
        gimg.fill(0)
        q = QPainter(gimg)
        q.drawImage(0, 0, QImage(ga.data, wq, nt, wq, QImage.Format.Format_Alpha8))
        q.setCompositionMode(QPainter.CompositionMode.CompositionMode_SourceIn)
        gg = QLinearGradient(0, 0, wq, 0)
        gg.setColorAt(0.0, g_ink0)
        gg.setColorAt(1.0, g_ink1)
        q.fillRect(gimg.rect(), gg)
        q.end()
        ext = max(e + 1.0, h / 2 - g0 * sy)
        self.band = (max(0.0, h / 2 - ext - 2), min(float(h), h / 2 + ext + 2))

        size = (max(1, round(w * dpr)), max(1, round(h * dpr)), dpr)
        if self._frame is None or self._frame[0] != size:                # kare her seferinde yeniden ayrılmaz
            img = QImage(size[0], size[1], QImage.Format.Format_ARGB32_Premultiplied)
            img.setDevicePixelRatio(dpr)
            self._frame = (size, img)
        frame = self._frame[1]
        frame.fill(0)
        p = QPainter(frame)
        brect = QRectF(C["x0"], y0, nb * (BAR_W + BAR_GAP), rows)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, abs(dpr - 1.0) > 1e-3)   # 1:1'de en yakın: tam blok
        p.drawImage(brect, vimg)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setCompositionMode(QPainter.CompositionMode.CompositionMode_DestinationIn)     # çubuk profili (aralar, bulanık kenar)
        p.setBrushOrigin(QPointF(C["x0"], 0))
        p.fillRect(brect, C["comb"])
        p.setBrushOrigin(QPointF(0, 0))
        p.setCompositionMode(QPainter.CompositionMode.CompositionMode_DestinationOver)  # ışıma arkaya
        if nt > g0:                                                                       # yalnız dolu satırlar
            p.drawImage(QRectF(0, g0 * sy, w, (nt - g0) * sy), gimg, QRectF(0, g0, wq, nt - g0))
        p.end()
        # alt yarı = üst yarının aynası (cihaz pikselinde, tek kopya); tek sayıda satırda merkez satırı yerinde kalır
        hd = size[1]
        half = hd // 2
        px = np.frombuffer(frame.bits(), np.uint8, frame.sizeInBytes()).reshape(hd, frame.bytesPerLine())
        px[hd - half:] = px[half - 1::-1]
        return frame
