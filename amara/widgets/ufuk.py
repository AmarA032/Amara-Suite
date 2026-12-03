"""Ufuk modu: derin siyah zemin; altta ışıklı bir şekil (küre, gezegen ufku ya da dağ), kenarında cam gibi bir ışık bandı.

- Şekiller: "sphere" (alt ortada yarısı görünen küre), "planet" (geniş, neredeyse düz gezegen ufku), "wave" (dağ/dalga).
- Işık fareyi izler: en parlak nokta imlecin yönüne (dalgada imlecin x'ine) yumuşakça döner, fare dururken minik minik
  salınır (kenar boyunca ~50 px), imleç pencerede değilse yavaşça döner (gezegende tam tur atmaz, görünen ufukta
  gidip gelir; dağda ortada durur).
- Kenar sabit kalınlıkta bir çizgi DEĞİL: imleç kenara yaklaştıkça (heat) çizginin kendisi içe doğru şişer — ortada
  kalın, uçlara doğru kıl gibi incelen bir bant. Dış sınırı keskin, içi yumuşakça gövdeye erir (cam). Üstünde beyaz-sıcak,
  derinde turuncu/kızıl yanar; bandın bir ucu turuncuya, öbür ucu maviye sönerek incelir. Çizginin üstünde (dışında)
  ışıma yok denecek kadar az: parlaklık bandın kendisinden gelir. Müzik çalarken bant biraz daha kalınlaşır.
- Tek model, üç çizici: shade() (numpy) = GLSL gölgelendirici (ekran kartı, her piksel tam çözünürlükte) =
  QPainter yedeği (kenara hizalı ince şeritler + düşük çözünürlüklü yumuşak iç kısım, en fazla ~30 kare/sn).
- Kutular (bırakma alanı, ana ekran sahnesi): paint_rim() aynı bandı küçük ölçekte kenarlarında dolaştırır; her kutu
  kendi Follower'ı ile fareyi izler.
Tasarım: docs/specs/2026-11-13-ufuk-modu-akicilik-design.md
"""
import math
import os

from PySide6.QtCore import QObject, QPointF, QRect, QRectF, Qt, QTimer, Signal
from PySide6.QtGui import (QBrush, QColor, QConicalGradient, QImage, QLinearGradient, QPainter, QPainterPath, QPen,
                           QRadialGradient, QRegion)

SHAPES = ("sphere", "planet", "wave")
DRIFT = 6.0                            # derece/sn: imleç pencerede değilken yavaş dönüş
GLOW_OUT, GLOW_IN = 72.0, 130.0        # mantıksal px: ışığın dışa / içe uzandığı yer (işlemci yedeğinin tazelediği şerit)
NSTOP = 72                             # kutu kenarı: açısal renk durakları (5°)
CELL = 4.0                             # işlemci yedeği: yumuşak iç kısmın örnek aralığı (mantıksal px)
STRIP_IN, STRIP_OUT = 7.0, 4.0         # işlemci yedeği: kenarın bu kadar içi / dışı tam çözünürlükte hesaplanır


def _adiff(a: float, b: float) -> float:
    return (a - b + 180.0) % 360.0 - 180.0


class Follower:
    """Işığın fareyi izlemesi. target: derece (çember, 3 yönünden saat yönünün tersine) ya da px (dalga); None →
    yavaş dönüş. prox 0-1: imlecin kenara yakınlığı; speed: imleç hızı (px/sn). heat: parlamanın büyüklüğü."""

    def __init__(self, theta: float = 90.0, wrap: bool = True):
        self.theta = float(theta)
        self.heat = 0.35
        self.wrap = wrap
        self.sway = 6.0                # derece: fare dururken minik salınım (büyük yarıçapta çağıran küçültür)
        self._t = 0.0

    def step(self, dt: float, target, prox: float = 0.0, speed: float = 0.0):
        self._t += dt
        if target is None:
            if self.wrap:
                self.theta = (self.theta + DRIFT * dt) % 360.0
            ht = 0.30
        else:
            diff = _adiff(target, self.theta) if self.wrap else (target - self.theta)
            self.theta += diff * (1.0 - math.exp(-dt / 0.22))
            if self.wrap:
                self.theta %= 360.0
            ht = min(1.2, 0.30 + 0.55 * max(0.0, min(1.0, prox)) + 0.20 * min(1.0, speed / 1600.0))
        k = dt / (0.12 if ht > self.heat else 0.7)
        self.heat += (ht - self.heat) * min(1.0, k)

    def shown(self) -> float:
        """Gösterilen açı/konum: fare dururken de minik minik salınır."""
        return self.theta + (self.sway * math.sin(self._t * 0.9) if self.wrap else 0.0)


class _State(QObject):
    """Ortak durum: Ufuk açık mı, canlı mı, şekil, ışığın yeri (theta: derece ya da dalgada px), parlama (heat),
    müzik itişi. Arka plan her karede ilerletir ve ticked yayar; kutular buna bağlanıp kendi ışıklarını ilerletir."""
    ticked = Signal()
    changed = Signal()

    def __init__(self):
        super().__init__()
        self.on = False
        self.live = False
        self.shape = "sphere"
        self.theta = 90.0
        self.heat = 0.35
        self.boost = 0.0
        self.mx = 0.0                  # imlecin pencere ortasından yumuşatılmış kayması (-1…1): toz paralaksı
        self.my = 0.0
        self.t = 0.0                   # geçen süre (sn): tozun süzülmesi, grenin kıpırtısı
        self.reveal = 1.0              # açılış sahnesi: 0 → 1, ufuk çizgisi soldan sağa yanar (1 = normal)
        self.cursor = None             # imlecin küresel konumu (pencerenin üstündeyse); kartlar bunu okur
        self.spec = [0.0] * 16         # ses bantları (bas → tiz), ufuk çizgisine işlenir
        self.audio = 0.0               # ses çizgiye ne kadar işliyor (0-1)
        self.glass = None              # cam kutu: (merkez x, y, yarı genişlik, yarı yükseklik, köşe) arka plan px
        self.glass_owner = None
        self.glass_k = 0.0             # cam kutunun ek canlılığı (dosya sürüklenirken 1)
        self.glass_lens = 1.0          # cam kutuda fare mercek gibi mi kabartır (ana ekran 1; araç sayfaları 0:
        #                                orada fareyle gelen şey kenardaki ufuk çizgisi)
        self.glass_bevel = 46.0        # cam kenarının eğimli şeridi (px)
        self.glass_a = 1.0             # camın görünürlüğü: sahibinin ekrandaki saydamlığı (açılış / sayfa geçişi
        #                                belirmesiyle birlikte gelir; arayüzden önce tam parlaklıkta çıkmasın)
        self.drop = None               # sürüklenen dosya damlası: (x, y arka plan px, yarıçap px, görünürlük)
        self.wave = None               # şok dalgası: [x, y (arka plan px), geçen sn]
        self.flare = None              # yatay mercek parlaması: [x, y, geçen sn]
        self.calm = False              # sakin mod: hareketler kısılır
        self.warm = [1.0, 0.52, 0.16]  # o anki ışık renkleri (yüklenen dosyanın baskın renklerine doğru kayar)
        self.cool = [0.30, 0.55, 1.0]
        self.tint = None               # hedef (sıcak, soğuk) renk çifti ya da None (varsayılan turuncu / mavi)

    def set(self, on: bool, live: bool):
        on, live = bool(on), bool(live) and bool(on)
        if (on, live) != (self.on, self.live):
            self.on, self.live = on, live
            self.changed.emit()


state = _State()


# ------------------------------------------------------------------------------------------------ biçim
def geometry(w: float, h: float, cx=None, shape: str = "sphere"):
    """Çember şekilleri için merkez (x, y) ve yarıçap (mantıksal px)."""
    cx = w / 2.0 if cx is None else float(cx)
    if shape == "planet":
        return cx, h * 2.95, h * 2.4           # üstü ~0,55 yükseklikte, neredeyse düz geniş ufuk (içerikten aşağıda)
    return cx, h * 1.06, h * 0.56              # üst yarısı görünen küre


def wave_y(x, w: float, h: float):
    """Dağ/dalga şeklinin üst kenarı (mantıksal px, y aşağı). x sayı ya da numpy dizisi."""
    np = _k().np
    u = x / max(1.0, w)
    return 0.66 * h + 0.040 * h * np.sin(2 * math.pi * 1.05 * u + 0.9) + 0.026 * h * np.sin(2 * math.pi * 2.2 * u + 2.4)


def wave_slope(x, w: float, h: float):
    """Dalga kenarının eğimi (dy/dx)."""
    np = _k().np
    u = x / max(1.0, w)
    k = 2 * math.pi / max(1.0, w)
    return 0.040 * h * k * 1.05 * np.cos(2 * math.pi * 1.05 * u + 0.9) + 0.026 * h * k * 2.2 * np.cos(2 * math.pi * 2.2 * u + 2.4)


# ------------------------------------------------------------------------------------------------ mikro toz
DUST_N = 18
_DUST = None


def dust_now(w: float, h: float):
    """Tozun o anki hâli (ortak durumdan): sakin mod hareketi kısar; dosya sürüklenirken zerreler cam kutuya akar."""
    st = state
    pull = (st.glass[0], st.glass[1], st.glass_k) if (st.glass is not None and st.glass_k > 0.01) else None
    return dust(w, h, st.t, st.mx, st.my, pull, 0.35 if st.calm else 1.0)


def dust(w: float, h: float, t: float = 0.0, mx: float = 0.0, my: float = 0.0, pull=None, live: float = 1.0):
    """Havada asılı mikro toz: (x, y, yarıçap, güç) listesi, mantıksal px. Yerleri sabit tohumdan; her zerre çok yavaş
    süzülür, hafifçe göz kırpar ve imleç hareket edince derinliğine göre ters yöne kayar (yakın olan daha çok): paralaks.
    Bilerek az ve silik: derin siyahı bozmaz, yalnız derinlik hissi verir."""
    global _DUST
    if _DUST is None:
        import random

        rnd = random.Random(7)
        # her zerre: başlangıç yeri, derinlik, evre, salınım hızı, kendi süzülme hızı (px/sn; çok yavaş, hafif yukarı-sağa)
        _DUST = [(rnd.uniform(0.0, 1.0), rnd.uniform(0.0, 1.0), rnd.uniform(0.25, 1.0), rnd.uniform(0.0, 6.283),
                  rnd.uniform(0.10, 0.22), rnd.uniform(1.2, 3.4), rnd.uniform(-1.6, -0.3)) for _ in range(DUST_N)]
    out = []
    pad = 24.0                                             # kenarın biraz dışında dolanır: girip çıkarken zıplamaz
    for bx, by, z, ph, sp, vx, vy in _DUST:
        # kendi kendine süzülme: yakın zerre biraz daha hızlı; kenardan çıkan karşı kenardan geri gelir
        x0 = (bx * (w + 2 * pad) + vx * z * t * live) % (w + 2 * pad) - pad
        y0 = (by * (h + 2 * pad) + vy * z * t * live) % (h + 2 * pad) - pad
        edge = min(x0 + pad, w + pad - x0, y0 + pad, h + pad - y0)
        x = x0 + (math.sin(t * sp + ph) * 7.0 * z - mx * 30.0 * z) * live
        y = y0 + (math.cos(t * sp * 0.8 + ph * 1.7) * 5.0 * z - my * 20.0 * z) * live
        a = (0.10 + 0.26 * z) * (0.78 + 0.22 * math.sin(t * 0.55 + ph * 3.0)) * max(0.0, min(1.0, edge / 40.0))
        # alan derinliği: uzak zerre küçük ve net; yakın zerre büyük ve bulanık (ışığı yayıldığı için daha silik)
        r0 = 0.55 + 0.95 * z
        r = 0.5 + 0.5 * z + 3.6 * max(0.0, (z - 0.55) / 0.45) ** 2
        a *= (r0 / r) ** 1.2
        if pull is not None:                               # dosya sürükleniyor: kutuya doğru kıvrılarak akar
            k = pull[2] * pull[2] * (3.0 - 2.0 * pull[2])
            dx, dy = x - pull[0], y - pull[1]
            turn = 0.9 * k * (1.0 - 0.5 * k) * (0.6 + 0.8 * z)
            cs, sn = math.cos(turn), math.sin(turn)
            shrink = 1.0 - 0.85 * k
            x, y = pull[0] + (dx * cs - dy * sn) * shrink, pull[1] + (dx * sn + dy * cs) * shrink
        out.append((x, y, r, a))
    return out


def tint_from_image(src):
    """Yüklenen dosyanın küçük resminden iki baskın renk çıkarır; ufkun turuncu / mavi ışığı onlara doğru kayar.
    Gri görüntüde ya da Ufuk kapalıyken dokunmaz."""
    if not state.on or src is None:
        return
    img = src if isinstance(src, QImage) else QImage(str(src))
    if img.isNull():
        return
    np = _k().np
    img = img.convertToFormat(QImage.Format.Format_RGB32).scaled(24, 24)
    a = np.frombuffer(img.constBits(), np.uint8, img.sizeInBytes()).reshape(img.height(), img.bytesPerLine())
    a = a[:, :img.width() * 4].reshape(-1, 4)[:, [2, 1, 0]].astype(np.float32) / 255.0
    sat = a.max(axis=1) - a.min(axis=1)
    if float(sat.mean()) < 0.06:
        state.tint = None
        return
    wt = sat + 0.05                                        # doygun pikseller daha çok söz sahibi
    mean = (a * wt[:, None]).sum(axis=0) / wt.sum()
    d = a - mean
    axis = np.linalg.eigh((d * wt[:, None]).T @ d / wt.sum())[1][:, -1]     # renklerin en çok ayrıştığı yön
    pr = d @ axis

    def side(m):
        c = (a[m] * wt[m, None]).sum(axis=0) / wt[m].sum() if m.any() else mean
        c = c - float(c.min()) * 0.55                      # canlılaştır
        return c / max(1e-6, float(c.max()))
    c1, c2 = side(pr > 0), side(pr <= 0)
    if (c1[0] - c1[2]) < (c2[0] - c2[2]):                  # sıcak olan (kırmızısı fazla) turuncunun yerine geçer
        c1, c2 = c2, c1
    state.tint = (tuple(float(0.42 * w0 + 0.58 * v) for w0, v in zip((1.0, 0.52, 0.16), c1)),
                  tuple(float(0.42 * w0 + 0.58 * v) for w0, v in zip((0.30, 0.55, 1.0), c2)))


def tint_from_file(path):
    if not state.on:
        return
    from .. import thumbs

    thumbs.request(str(path), lambda _p, res: tint_from_image(res))


def tint_clear():
    state.tint = None


def deep_of(c):
    """Bir ışık renginin 'derin' (daha doygun) hâli: turuncu → kızıl, mavi → koyu mavi."""
    sq = [v * v for v in c]
    m = max(sq) or 1.0
    return [v / m for v in sq]


def paint_dust(p: QPainter, pts):
    """İşlemci yedeği: tozu QPainter ile çizer (ekran kartında gölgelendirici çizer)."""
    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    for x, y, r, a in pts:
        g = QRadialGradient(QPointF(x, y), r * 1.9)
        g.setColorAt(0.0, QColor(244, 241, 236, int(255 * min(1.0, a))))
        g.setColorAt(1.0, QColor(244, 241, 236, 0))
        p.setBrush(QBrush(g))
        p.drawEllipse(QPointF(x, y), r * 1.9, r * 1.9)
    p.restore()


def dust_region(pts) -> QRegion:
    reg = QRegion()
    for x, y, r, _a in pts:
        reg += QRect(int(x - 5), int(y - 5), 10, 10)
    return reg


# ------------------------------------------------------------------------------------------------ ışık modeli
WHITE_F = (1.0, 0.97, 0.92)         # beyaz-sıcak
WARM_F = (1.0, 0.52, 0.16)          # turuncu
WARM_DEEP_F = (1.0, 0.26, 0.05)     # derinde kızıl
COOL_F = (0.30, 0.55, 1.0)          # mavi
COOL_DEEP_F = (0.10, 0.28, 1.0)     # derinde koyu mavi
SILVER_F = (0.72, 0.74, 0.80)       # ışıktan uzak kenar: ince gümüş


class _K:
    """numpy + renk sabitleri (numpy ilk çizimde yüklenir, açılışta değil)."""

    def __init__(self):
        import numpy as np

        self.np = np
        f4 = np.float32
        self.white, self.warm, self.warm_deep = np.array(WHITE_F, f4), np.array(WARM_F, f4), np.array(WARM_DEEP_F, f4)
        self.cool, self.cool_deep, self.silver = np.array(COOL_F, f4), np.array(COOL_DEEP_F, f4), np.array(SILVER_F, f4)


_KK = None


def _k() -> _K:
    global _KK
    if _KK is None:
        _KK = _K()
    return _KK


def _ss(a, b, x):
    """smoothstep (numpy)."""
    np = _k().np
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def spans(heat: float, boost: float = 0.0, rim: bool = False):
    """Bandın ölçüleri (mantıksal px): (kenar boyunca yarı uzunluk, ortadaki kalınlık, şişme 0-1,15).
    heat 0,30 (fare uzak) → kıl gibi; 0,85 (fare kenarda) → kalın bant. rim: kutu kenarı için küçük ölçek."""
    e = min(1.15, max(0.0, (heat - 0.30) / 0.55))
    k = 1.0 + 0.3 * max(0.0, boost)
    if rim:
        return 70.0 + 60.0 * e, (1.0 + 4.5 * e ** 1.4) * k, e
    return 120.0 + 110.0 * e, (2.4 + 26.0 * e ** 1.4) * k, e


def thickness(s, heat: float, boost: float = 0.0, rim: bool = False):
    """Bandın kalınlığı: ışığın merkezinden kenar boyunca s px ötede."""
    np = _k().np
    lw, tmax, _e = spans(heat, boost, rim)
    return tmax * np.exp(-1.5 * (np.asarray(s, float) / lw) ** 2)


def _along(s, heat, boost=0.0, rim=False):
    """Işığın yalnız kenar boyunca konuma (s) bağlı büyüklükleri: kalınlık, güçler, renkler."""
    K = _k()
    np = K.np
    s = np.asarray(s)
    lw, tmax, e = spans(heat, boost, rim)
    gain = (0.9 + 0.2 * e) * (1.0 + 0.4 * max(0.0, boost))
    u2 = (s / lw) ** 2
    L = np.exp(-u2)
    T = tmax * np.exp(-1.5 * u2)                          # kalınlık: ortada kalın, uçlarda kıl gibi
    side = _ss(-0.9 * lw, 0.1 * lw, s)[..., None]         # 0 mavi uç … 1 turuncu taraf
    tip = K.cool + (K.warm - K.cool) * side
    top = tip * 1.25
    top = top + (K.white - top) * _ss(0.30, 0.90, L)[..., None]     # ortada beyaz-sıcak, uçlarda renk
    swell = T / (T + 4.0)
    wide = np.exp(-u2 / (1.6 if rim else 2.6) ** 2)[..., None]
    return dict(T=T,
                amp=2.6 * gain * np.exp(-0.35 * u2) * (1.0 - _ss(5.76, 10.24, u2)),      # bant: 3,2 uzunlukta biter
                aft=gain * L * swell, blm=0.30 * gain * L * swell, frg=0.55 * gain * np.exp(-0.5 * u2),
                top=top, deep=K.cool_deep + (K.warm_deep - K.cool_deep) * side, frc=K.cool * 0.6 + tip * 0.4,
                hair=K.silver * 0.20 + (tip * 0.65 + K.white * 0.35) * (0.9 * wide))


def _across(d, A, cell=1.0, sharp=True, pick=None):
    """Kenara dik yönde (d: dışarı +, mantıksal px) ışığı kurar. A: _along() sonucu; pick: her nokta için A'daki sıra
    (tablodan okuma) ya da None (A zaten noktalarla hizalı). sharp=False: dış saçak ve ince çizgi katılmaz.
    Döndürür: rgb (ton eşlemeden önce). GLSL gölgelendirici ile birebir aynı formül."""
    np = _k().np
    d = np.asarray(d)
    g = (lambda v: v[pick]) if pick is not None else (lambda v: v)
    T = g(A["T"])
    q = np.maximum(-d, 0.0)                               # içe derinlik
    dp = np.maximum(d, 0.0)
    inside = np.clip(0.5 - d / cell, 0.0, 1.0)            # dış sınır keskin
    out = 1.0 - inside
    inner = 1.0 - _ss(0.45 * T, 1.3 * T + 1.5, q)         # iç sınır yumuşak (ikinci çizgi yok)
    dm = _ss(0.25 * T, 0.95 * T + 0.5, q)                 # üstte beyaz → derinde turuncu / kızıl
    band = g(A["amp"]) * inner * inside
    w_top = band * (1.0 - dm) + g(A["blm"]) * out * (np.exp(-dp / (2.5 + 0.28 * T))      # bandın üstü + dış ışıma (dar + hafif geniş)
                                                     + 0.40 * np.exp(-dp / (8.0 + 0.9 * T)))
    w_deep = band * dm + g(A["aft"]) * inside * (0.55 * np.exp(-q / (1.4 * T + 5.0))     # bandın derini + cam ışıması
                                                 + 0.10 * np.exp(-q / (2.0 * T + 20.0)))
    rgb = g(A["top"]) * w_top[..., None] + g(A["deep"]) * w_deep[..., None]
    if sharp:
        rgb = rgb + g(A["frc"]) * (g(A["frg"]) * out * np.exp(-dp / 1.5))[..., None] \
            + g(A["hair"]) * np.exp(-(d / 0.85) ** 2)[..., None]
    return rgb


def _toned(v):
    """Yumuşak ton eşleme: parlak yer beyaza patlamadan doyar, renkler korunur."""
    np = _k().np
    return 1.0 - np.exp(-1.1 * np.maximum(v, 0.0))


def shade(d, s, heat: float, boost: float = 0.0, rim: bool = False, cell: float = 1.0):
    """Bir noktadaki ışık (rgb 0-1, gövde rengi hariç). d: kenara işaretli uzaklık (dışarı +, mantıksal px),
    s: ışığın merkezine kenar boyunca işaretli uzaklık (px; + taraf turuncu, − taraf mavi)."""
    return _toned(_across(d, _along(s, heat, boost, rim), cell))


# ------------------------------------------------------------------------------------------------ işlemci yedeği
class Orb:
    """QPainter + numpy ile aynı görünüş (ekran kartı yoksa / test ekranı / açılışın ilk yarım saniyesi).
    - Kenar şeridi (STRIP_IN içe, STRIP_OUT dışa): her ekran pikseli gölgelendiricinin aynı formülüyle hesaplanıp
      doğrudan kareye yazılır → dış sınır, ince çizgi ve incelen uçlar tam çözünürlükte keskin.
    - Daha derini (kalın bant, cam ışıması) ve dış ışıma: 1/CELL çözünürlükte hesaplanıp büyütülür (yumuşak kısımlar).
    Şeridin kenarlarında ikisi piksel piksel karışır, dikiş kalmaz."""

    def __init__(self):
        self._s = None

    def _grids(self, S, dpr, x0, y0, bw, bh, dist, along):
        np = _k().np
        f4 = np.float32
        static = S["static"]
        # düşük çözünürlüklü örnekler: yalnız ışığın uzanabildiği şerit
        mw, mh = max(2, int(math.ceil(bw / CELL))), max(2, int(math.ceil(bh / CELL)))
        X, Y = np.meshgrid(x0 + (np.arange(mw) + 0.5) * CELL, y0 + (np.arange(mh) + 0.5) * CELL)
        d = dist(X, Y).ravel()
        idx = np.flatnonzero((d > -GLOW_IN) & (d < GLOW_OUT))
        ds = d[idx].astype(f4)
        q, dp = np.maximum(-ds, 0.0), np.maximum(ds, 0.0)
        S.update(x0=x0, y0=y0, mw=mw, mh=mh, buf=np.zeros((mh, mw, 4), np.uint8), idx=idx, gx=idx % mw, gy=idx // mw,
                 d=ds, a=along(X, Y).ravel()[idx].astype(f4), lit=idx[:0], prev=None,
                 fade=((1.0 - _ss(GLOW_IN - 30.0, GLOW_IN, q)) * (1.0 - _ss(GLOW_OUT - 8.0, GLOW_OUT, dp)))[:, None].astype(f4))
        # tam çözünürlüklü kenar şeridi: kenara yakın hücrelerin ekran pikselleri
        wd, hd = static.width(), static.height()
        near = np.flatnonzero(np.abs(d) < max(STRIP_IN, STRIP_OUT) + CELL * 1.5)
        n = int(math.ceil(CELL * dpr)) + 1
        bx = np.floor((x0 + (near % mw) * CELL) * dpr).astype(np.int64)
        by = np.floor((y0 + (near // mw) * CELL) * dpr).astype(np.int64)
        oy, ox = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        px = (bx[:, None] + ox.ravel()[None, :]).ravel()
        py = (by[:, None] + oy.ravel()[None, :]).ravel()
        ok = (px >= 0) & (px < wd) & (py >= 0) & (py < hd)
        pix = np.unique(py[ok] * wd + px[ok])
        PX, PY = ((pix % wd) + 0.5) / dpr, ((pix // wd) + 0.5) / dpr
        dd = dist(PX, PY)
        keep = (dd > -STRIP_IN) & (dd < STRIP_OUT)
        pix, dd, PX, PY = pix[keep], dd[keep], PX[keep], PY[keep]
        q, dp = np.maximum(-dd, 0.0), np.maximum(dd, 0.0)
        base = np.frombuffer(static.constBits(), np.uint8, wd * hd * 4).reshape(-1, 4)[pix, :3].astype(f4)
        S.update(pix=pix, sd=dd.astype(f4), sa=along(PX, PY).astype(f4), sbase=base,
                 shl=np.exp(-(dd / 0.85) ** 2)[:, None].astype(f4),
                 salpha=((1.0 - _ss(STRIP_IN - 3.0, STRIP_IN, q)) * (1.0 - _ss(STRIP_OUT - 2.0, STRIP_OUT, dp)))[:, None].astype(f4))

    def _prepare(self, w, h, dpr, cx, shape):
        key = (w, h, round(dpr, 3), None if cx is None else round(cx, 1), shape)
        if self._s is not None and self._s["key"] == key:
            return self._s
        np = _k().np
        static = QImage(max(1, round(w * dpr)), max(1, round(h * dpr)), QImage.Format.Format_RGB32)
        static.setDevicePixelRatio(dpr)
        static.fill(QColor(0, 0, 0))
        p = QPainter(static)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(Qt.PenStyle.NoPen)
        S = dict(key=key, shape=shape, static=static)
        if shape == "wave":
            xs = np.linspace(0.0, float(w), 241)
            ys = wave_y(xs, w, h)
            body = QPainterPath(QPointF(0.0, float(ys[0])))
            for x, y in zip(xs[1:], ys[1:]):
                body.lineTo(QPointF(float(x), float(y)))
            body.lineTo(QPointF(w, h))
            body.lineTo(QPointF(0, h))
            body.closeSubpath()
            top, bottom = float(ys.min()), float(ys.max())
            g = QLinearGradient(0, top, 0, h)
            g.setColorAt(0.0, QColor(7, 7, 7))          # nötr derin siyah (mavimsi değil)
            g.setColorAt(1.0, QColor(1, 1, 1))
            p.fillPath(body, QBrush(g))
            p.end()
            y0 = max(0.0, top - GLOW_OUT)
            y1 = min(float(h), bottom + GLOW_IN)
            ring = QRegion(QRect(0, int(y0), int(w), int(math.ceil(y1 - y0)) + 1))
            self._grids(S, dpr, 0.0, y0, float(w), max(1.0, y1 - y0),
                        lambda X, Y: (wave_y(X, w, h) - Y) / np.sqrt(1.0 + wave_slope(X, w, h) ** 2),
                        lambda X, Y: X)
        else:
            cxx, cy, R = geometry(w, h, cx, shape)
            body = QRadialGradient(QPointF(cxx, cy - R * 0.6), R * 1.15)
            body.setColorAt(0.0, QColor(7, 7, 7))       # nötr derin siyah (mavimsi değil)
            body.setColorAt(1.0, QColor(1, 1, 1))
            p.setBrush(QBrush(body))
            p.drawEllipse(QPointF(cxx, cy), R, R)
            p.end()
            x0, x1 = max(0.0, cxx - R - GLOW_OUT), min(float(w), cxx + R + GLOW_OUT)
            y0, y1 = max(0.0, cy - R - GLOW_OUT), float(h)
            outer = R + GLOW_OUT
            ring = QRegion(QRect(int(cxx - outer), int(cy - outer), int(2 * outer), int(2 * outer)),
                           QRegion.RegionType.Ellipse)
            inner = R - GLOW_IN
            ring -= QRegion(QRect(int(cxx - inner), int(cy - inner), int(2 * inner), int(2 * inner)),
                            QRegion.RegionType.Ellipse)
            S["R"] = R
            self._grids(S, dpr, x0, y0, max(1.0, x1 - x0), max(1.0, y1 - y0),
                        lambda X, Y: np.hypot(X - cxx, Y - cy) - R,
                        # kenar boyunca konum (px): açı × R; dikiş en altta (görünmeyen yerde), sarma gerekmez
                        lambda X, Y: np.radians((np.degrees(np.arctan2(-(Y - cy), X - cxx)) + 90.0) % 360.0 - 90.0) * R)
        S["ring"] = ring & QRegion(0, 0, int(w), int(h))      # ekranda yenilenecek bölge
        self._s = S
        return S

    def ring_region(self, w, h, dpr=1.0, cx=None, shape=None) -> QRegion:
        return self._prepare(w, h, dpr, cx, shape or state.shape)["ring"]

    def render(self, w, h, dpr=1.0, theta=90.0, boost=0.0, cx=None, heat=None, shape=None) -> QImage:
        S = self._prepare(w, h, dpr, cx, shape or state.shape)
        frame = S["static"].copy()
        self.paint_dynamic(frame, w, h, dpr, theta, boost, cx, heat, shape)
        return frame

    def paint_dynamic(self, frame: QImage, w, h, dpr=1.0, theta=90.0, boost=0.0, cx=None, heat=None, shape=None):
        """Kareyi ışığın o anki yeri / büyüklüğüyle günceller (frame: render()'ın verdiği kare, yerinde değişir)."""
        shape = shape or state.shape
        heat = state.heat if heat is None else heat
        S = self._prepare(w, h, dpr, cx, shape)
        np = _k().np
        f4 = np.float32
        lw = spans(heat, boost)[0]
        reach = 3.2 * lw                                      # bundan ötede yalnız ince çizgi var
        half = int(math.ceil(7.8 * lw))                       # bundan ötede ince çizgi de sabit gümüş
        A = _along(np.arange(-half, half + 1, dtype=f4), heat, boost)     # kenar boyunca 1 px'lik tablo
        c0 = f4(theta if shape == "wave" else math.radians((theta + 90.0) % 360.0 - 90.0) * S["R"])

        def pick(a):                                          # noktaların tablodaki sırası
            return np.clip(np.rint(a - (c0 - half)), 0, 2 * half).astype(np.intp)
        # 1) yumuşak kısımlar, düşük çözünürlük, yalnız ışığın çevresi
        lit = np.flatnonzero(np.abs(S["a"] - c0) < reach)
        flat = S["buf"].reshape(-1, 4)
        flat[S["lit"], :3] = 0
        cur = None
        if len(lit):
            col = _toned(_across(S["d"][lit], A, CELL, sharp=False, pick=pick(S["a"][lit]))) * S["fade"][lit]
            flat[S["idx"][lit], :3] = (col[:, ::-1] * 255.0).astype(np.uint8)
            gx, gy = S["gx"][lit], S["gy"][lit]
            cur = (max(0, int(gx.min()) - 1), max(0, int(gy.min()) - 1),
                   min(S["mw"], int(gx.max()) + 2), min(S["mh"], int(gy.max()) + 2))
        S["lit"] = S["idx"][lit]

        def rect(c):                                          # örnek dikdörtgeni → mantıksal px
            return QRectF(S["x0"] + c[0] * CELL, S["y0"] + c[1] * CELL, (c[2] - c[0]) * CELL, (c[3] - c[1]) * CELL)
        dirty = QRegion()
        for c in (S["prev"], cur):
            if c is not None:
                dirty += rect(c).toAlignedRect().adjusted(-1, -1, 1, 1)
        S["prev"] = cur
        if S.get("fid") != id(frame):                        # başka bir kare (yeni boyut / şekil): baştan
            S["fid"] = id(frame)
            dirty = QRegion(0, 0, int(w) + 1, int(h) + 1)
        if not dirty.isEmpty():
            p = QPainter(frame)
            p.setClipRegion(dirty)
            p.setCompositionMode(QPainter.CompositionMode.CompositionMode_Source)
            p.drawImage(QRectF(0, 0, w, h), S["static"])
            if cur is not None:
                p.setCompositionMode(QPainter.CompositionMode.CompositionMode_Plus)
                p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
                buf = S["buf"]
                img = QImage(buf.data, buf.shape[1], buf.shape[0], buf.shape[1] * 4, QImage.Format.Format_RGB32)
                p.drawImage(rect(cur), img, QRectF(cur[0], cur[1], cur[2] - cur[0], cur[3] - cur[1]))
            p.end()
        # 2) kenar şeridi: tam çözünürlük, doğrudan kareye
        si = pick(S["sa"])
        light = _toned(A["hair"][si] * S["shl"])              # bütün kenar boyunca ince çizgi
        px = np.frombuffer(frame.bits(), np.uint8).reshape(-1, 4)
        base = S["sbase"].copy()
        li = np.flatnonzero(np.abs(S["sa"] - c0) < reach)
        if len(li):
            light[li] = _toned(_across(S["sd"][li], A, 1.0 / dpr, pick=si[li]))
            base[li] = px[S["pix"][li], :3]                   # altında düşük çözünürlüklü kısım var: onunla karışır
        al = S["salpha"]
        out = base * (1.0 - al) + np.minimum(S["sbase"] + light[:, ::-1] * 255.0, 255.0) * al
        px[S["pix"], :3] = out.astype(np.uint8)


# ------------------------------------------------------------------------------------------------ kutularda ışık
def paint_rim(p: QPainter, rect: QRectF, radius: float, theta=None, boost=None, heat=None):
    """Yuvarlak köşeli kutunun kenarında aynı bant, küçük ölçekte: uzakta ince gümüş çizgi; fareye yakın yerde kenar
    içe doğru kalınlaşır, ortası beyaz-sıcak, bir ucu turuncu öbür ucu mavi yanar."""
    theta = state.theta if theta is None else theta
    boost = state.boost if boost is None else boost
    heat = state.heat if heat is None else heat
    np = _k().np
    c = rect.center()
    perim = 2.0 * (rect.width() + rect.height())
    tmax = spans(heat, boost, rim=True)[1]
    n = min(8, int(math.ceil(1.15 * tmax + 1.0)))             # içe doğru 1 px'lik katman sayısı
    ds = np.array([1.0] + [-(i + 0.5) for i in range(n)])     # dış saçak + içe katmanlar
    phis = np.linspace(0.0, 360.0, NSTOP + 1)
    s = ((phis - theta + 180.0) % 360.0 - 180.0) / 360.0 * perim
    tot = shade(ds[:, None], s[None, :], heat, boost, rim=True)      # (katman, durak, 3)
    m = np.maximum(tot.max(axis=-1), 1e-6)
    rgb = tot / m[..., None] * 255.0
    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setBrush(Qt.BrushStyle.NoBrush)
    for i in range(n + 1):
        q = 0.0 if i == 0 else float(i) - 0.5                 # katmanın ortasının derinliği
        k = 1.0 if i == 0 or i - 1 < n - 2 else (0.66 if i - 1 == n - 2 else 0.33)    # en içteki iki katman söner
        g = QConicalGradient(c, 0.0)
        for j in range(NSTOP + 1):
            col = QColor(int(rgb[i, j, 0]), int(rgb[i, j, 1]), int(rgb[i, j, 2]))
            col.setAlphaF(float(min(1.0, m[i, j] * k)))
            g.setColorAt(j / NSTOP, col)
        r = rect.adjusted(-1.0, -1.0, 1.0, 1.0) if i == 0 else rect.adjusted(q, q, -q, -q)
        p.setPen(QPen(QBrush(g), 1.4 if i == 0 else 1.0))
        rad = max(0.0, radius + (r.width() - rect.width()) / 2)
        p.drawRoundedRect(r, rad, rad)
    p.restore()


def rim_region(rect: QRect, pad: int = 8) -> QRegion:
    """Kutunun yalnız kenar şeridi (yenilenecek bölge)."""
    outer = QRegion(rect.adjusted(-pad, -pad, pad, pad))
    return outer - QRegion(rect.adjusted(pad + 2, pad + 2, -pad - 2, -pad - 2))


class RimFollower(Follower):
    """Bir kutunun kenar ışığı: imlece doğru döner; imleç kutuya yaklaştıkça parlar."""

    def update_from(self, widget, dt: float, cursor_global):
        r = QRectF(widget.rect())
        if cursor_global is None:
            self.step(dt, None)
            return
        m = QPointF(widget.mapFromGlobal(cursor_global))
        c = r.center()
        ang = math.degrees(math.atan2(-(m.y() - c.y()), m.x() - c.x()))
        dx = max(r.left() - m.x(), 0.0, m.x() - r.right())
        dy = max(r.top() - m.y(), 0.0, m.y() - r.bottom())
        out = math.hypot(dx, dy)
        inside = min(m.x() - r.left(), r.right() - m.x(), m.y() - r.top(), r.bottom() - m.y()) if out == 0 else 0
        dist = out if out > 0 else max(0.0, inside)
        prox = max(0.0, 1.0 - dist / 140.0)
        self.step(dt, ang, prox, 0.0)


# ------------------------------------------------------------------------------------------------ ekran kartı
VS = """
#version 120
attribute vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }
"""

FS = """
#version 120
uniform vec2 u_res;      // cihaz px
uniform vec2 u_c;        // çember merkezi (cihaz px, GL: alt-sol köken)
uniform float u_r;       // yarıçap (cihaz px)
uniform int u_shape;     // 0 çember (küre / gezegen), 1 dalga
uniform float u_theta;   // ışığın yeri: çemberde radyan (saat yönünün tersine), dalgada x (cihaz px)
uniform float u_heat;    // fare kenara ne kadar yakın: bandı şişirir
uniform float u_boost;   // müzik
uniform float u_px;      // cihaz px / mantıksal px
uniform float u_time;    // sn: grenin kıpırtısı
uniform float u_reveal;  // açılış: 0 → 1, çizgi soldan sağa yanar
uniform vec2 u_span;     // şeklin ekranda başladığı / bittiği yer (0-1): yanma boş alanda vakit kaybetmesin
uniform vec4 u_dust[18]; // mikro toz: x, y (cihaz px, GL), yarıçap (cihaz px), güç
uniform float u_spec[16]; // ses bantları 0-1 (bas → tiz), yumuşatılmış
uniform float u_audio;   // ses çizgiye ne kadar işliyor (0-1)
uniform vec4 u_box;      // cam kutu: merkez x, y, yarı genişlik, yarı yükseklik (cihaz px, GL); z <= 0: yok
uniform float u_boxr;    // cam kutunun köşe yarıçapı (cihaz px)
uniform float u_boxk;    // cam kutunun ek canlılığı (dosya sürüklenirken 1)
uniform vec2 u_mouse;    // imleç (cihaz px, GL); pencerede değilse çok uzakta
const float PI = 3.14159265;
const vec3 WHITE = vec3(1.0, 0.97, 0.92);
uniform vec3 u_warm, u_warmd, u_cool, u_coold;     // ışık renkleri (yüklenen dosyanın renklerine doğru kayar)
#define WARM u_warm
#define WARM_DEEP u_warmd
#define COOL u_cool
#define COOL_DEEP u_coold
uniform vec4 u_wave;     // şok dalgası: merkez x, y, yarıçap (cihaz px, GL), güç
uniform vec3 u_flare;    // yatay mercek parlaması: x, y (cihaz px, GL), güç
uniform float u_boxm;    // cam kutuda fare mercek gibi kabartır mı (ana ekran 1, araç sayfaları 0)
uniform float u_boxb;    // cam kenarının eğimli şeridi (mantıksal px)
uniform float u_boxa;    // camın görünürlüğü (0-1): kutunun sahibiyle birlikte belirir
uniform vec4 u_drop;     // sürüklenen dosya damlası: merkez x, y (cihaz px, GL), yarıçap (cihaz px), görünürlük
uniform float u_live;    // hareketin ölçüsü (sakin modda küçük)
const vec3 SILVER = vec3(0.72, 0.74, 0.80);
float adiff(float a, float b) { return mod(a - b + PI, 2.0 * PI) - PI; }
float ss(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float waveY(float x) {   // dalganın üst kenarı (GL y, cihaz px)
    float u = x / u_res.x, H = u_res.y;
    return H - (0.66 * H + 0.040 * H * sin(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * sin(6.2831853 * 2.2 * u + 2.4));
}
float waveSlope(float x) {
    float u = x / u_res.x, H = u_res.y, k = 6.2831853 / u_res.x;
    return -(0.040 * H * k * 1.05 * cos(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * k * 2.2 * cos(6.2831853 * 2.2 * u + 2.4));
}
vec3 tone(vec3 c) { return vec3(1.0) - exp(-c * 1.1); }
float specAt(float t) {
    float f = clamp(t, 0.0, 1.0) * 15.0;
    int i0 = int(f);
    int i1 = i0 < 15 ? i0 + 1 : 15;
    return mix(u_spec[i0], u_spec[i1], f - float(i0));
}
vec3 scene(vec2 p) {     // bir noktadaki bütün sahne: gövde + ışık + gren + toz (cam kutu bunu bükerek okur)
    if (u_wave.w > 0.0) {                              // şok dalgası: görünmez bir halka geçerken sahneyi büker
        vec2 dv = p - u_wave.xy;
        float rr = length(dv) + 0.001;
        float kw = (rr - u_wave.z) / (46.0 * u_px);
        p += dv / rr * (u_wave.w * 16.0 * u_px * kw * exp(-kw * kw));
    }
    float d, s;          // d: kenara uzaklık (mantıksal px, dışarı +); s: ışığın merkezine kenar boyunca uzaklık (px)
    if (u_shape == 1) {
        float sl = waveSlope(p.x);
        d = (p.y - waveY(p.x)) / sqrt(1.0 + sl * sl) / u_px;
        s = (p.x - u_theta) / u_px;
    } else {
        vec2 v = p - u_c;
        d = (length(v) - u_r) / u_px;
        s = adiff(atan(v.y, v.x), u_theta) * u_r / u_px;
    }
    // ses: ufuk çizgisinin kendisi görselleştirici (bas ortada, tizler yanlarda; çizgi kabarır ve kalınlaşır)
    float lvl = 0.0;
    if (u_audio > 0.0) {
        float xa = abs(p.x / u_res.x - 0.5 * (u_span.x + u_span.y)) * 2.0 / max(0.05, u_span.y - u_span.x);
        float xl = p.x / u_px;
        float rip = 0.80 + 0.20 * sin(xl * 0.021 + u_time * 1.9) + 0.14 * sin(xl * 0.057 - u_time * 2.7 + 1.7);
        lvl = specAt(xa) * rip * (1.0 - ss(0.86, 1.0, xa)) * u_audio * (0.45 + 0.55 * u_live);
        d -= 13.0 * lvl * lvl + 4.0 * lvl;
    }
    float la = ss(0.02, 0.30, lvl);
    // ufuk._along() + _across() ile aynı formül (+ ses terimleri)
    float e = clamp((u_heat - 0.30) / 0.55, 0.0, 1.15);
    float lw = 120.0 + 110.0 * e;
    float tmax = (2.4 + 26.0 * pow(e, 1.4)) * (1.0 + 0.3 * u_boost);
    float gain = (0.9 + 0.2 * e) * (1.0 + 0.4 * u_boost);
    float u2 = (s / lw) * (s / lw);                    // (negatif sayıda pow() tanımsız: çarpım kullanılır)
    float L = exp(-u2);
    float T = tmax * exp(-1.5 * u2) + 24.0 * lvl;      // kalınlık: ortada kalın, uçlarda kıl gibi (+ ses)
    float q = max(-d, 0.0), dp = max(d, 0.0);
    float side = ss(-0.9 * lw, 0.1 * lw, s);           // 0 mavi uç … 1 turuncu taraf
    vec3 tip = mix(COOL, WARM, side);
    vec3 deep = mix(COOL_DEEP, WARM_DEEP, side);
    vec3 top = mix(tip * 1.25, WHITE, max(ss(0.30, 0.90, L), 0.85 * la));
    float Lg = L + 0.8 * la;
    float inside = clamp(0.5 - d * u_px, 0.0, 1.0);    // dış sınır keskin
    float inner = 1.0 - ss(0.45 * T, 1.3 * T + 1.5, q);    // iç sınır yumuşak
    float dm = ss(0.25 * T, 0.95 * T + 0.5, q);        // üstte beyaz → derinde turuncu / kızıl
    float swell = T / (T + 4.0);
    vec3 add = mix(top, deep, dm) * ((2.6 * gain * exp(-0.35 * u2) * (1.0 - ss(5.76, 10.24, u2)) + 2.3 * la) * inner * inside)
             + deep * (gain * Lg * swell * inside * (0.55 * exp(-q / (1.4 * T + 5.0)) + 0.10 * exp(-q / (2.0 * T + 20.0))))
             + (COOL * 0.6 + tip * 0.4) * (0.55 * gain * sqrt(L) * exp(-dp / 1.5) * (1.0 - inside))
             + top * (0.30 * gain * Lg * swell * (exp(-dp / (2.5 + 0.28 * T)) + 0.40 * exp(-dp / (8.0 + 0.9 * T))) * (1.0 - inside))
             + (SILVER * 0.20 + (tip * 0.65 + WHITE * 0.35) * (0.9 * exp(-u2 / 6.76))) * exp(-(d / 0.85) * (d / 0.85));
    vec3 body = vec3(0.0);
    if (d < 0.0) {                                     // gövde: çok koyu, üstü bir tık açık
        float kk = clamp(-d / (0.6 * u_res.y / u_px), 0.0, 1.0);
        body = mix(vec3(0.028), vec3(0.004), kk) * inside;      // nötr derin siyah (mavimsi değil)
    }
    // açılış sahnesi: ışık soldan sağa yanarak gelir, ucunda parlak bir baş
    float xn = p.x / u_res.x, front = u_span.x - 0.02 + u_reveal * (u_span.y - u_span.x + 0.16);
    float vis = u_reveal >= 1.0 ? 1.0 : 1.0 - ss(front - 0.10, front, xn);
    float hx = (xn - front + 0.02) / 0.035;
    add = add * vis + WHITE * ((u_reveal >= 1.0 ? 0.0 : 2.4 * exp(-hx * hx)) * exp(-(d / 1.6) * (d / 1.6)));
    vec3 col = body * vis + tone(add);
    // kürenin içinde ince film greni (saniyede ~14 kez değişir; yalnız gövdede, çok hafif)
    vec2 gp = floor(p / max(1.0, floor(u_px + 0.5)));
    float n = fract(sin(dot(gp + vec2(37.0, 17.0) * floor(u_time * 14.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    col += vec3(n) * (0.020 + 0.10 * max(col.r, max(col.g, col.b))) * (d < 0.0 ? inside : 0.0);
    // havada asılı mikro toz (yerleri uygulamadan gelir: fareyle paralaks)
    for (int i = 0; i < 18; i++) {
        vec2 q2 = p - u_dust[i].xy;
        col += vec3(0.957, 0.945, 0.925) * (u_dust[i].w * u_reveal * exp(-dot(q2, q2) / (u_dust[i].z * u_dust[i].z)));
    }
    return col;
}
void main() {
    vec2 p = gl_FragCoord.xy;
    vec3 col;
    float dIn = -1e6;
    vec2 n = vec2(0.0);
    if (u_box.z > 0.0) {                               // cam kutu: yuvarlak köşeli dikdörtgene uzaklık + dışa bakan yön
        vec2 rel = p - u_box.xy;
        vec2 q = abs(rel) - (u_box.zw - vec2(u_boxr));
        dIn = -(length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - u_boxr);
        vec2 sg = vec2(rel.x < 0.0 ? -1.0 : 1.0, rel.y < 0.0 ? -1.0 : 1.0);
        if (q.x > 0.0 && q.y > 0.0) n = normalize(q) * sg;
        else if (q.x > q.y) n = vec2(sg.x, 0.0);
        else n = vec2(0.0, sg.y);
    }
    float bevel = u_boxb * u_px;
    vec2 md = u_mouse - p;
    if (dIn > -0.5 && dIn < bevel) {
        // kenardaki eğimli şerit: sahne kutunun DIŞINA doğru kaymış yerden okunur (çevre sıkışarak kenara dolar);
        // 8 dalga boyu ayrı kırılır (tayf ayrışması); örnekler kenarda biraz saçılır → kenarda bulanık, içeride net
        float fall = pow(1.0 - clamp(dIn / bevel, 0.0, 1.0), 1.7);
        vec2 tg = vec2(-n.y, n.x);
        float along = dot(p, tg) / u_px;
        float prox = max(exp(-dot(md, md) / pow(250.0 * u_px, 2.0)) * u_boxm, u_boxk);     // fare yakınında cam kabarır
        float wob = 1.0 + (0.40 * sin(along * 0.018 + u_time * 0.55) + 0.25 * sin(along * 0.043 - u_time * 0.8 + 2.0)) * u_live + 0.9 * prox;
        vec2 turb = (tg * sin(along * 0.031 + u_time * 0.7 + dIn * 0.05) + n * sin(along * 0.024 - u_time * 0.5 + 1.1))
                  * ((9.0 * u_live + 10.0 * prox) * u_px * pow(fall, 0.7));
        vec3 acc = vec3(0.0), wsum = vec3(0.0);
        for (int i = 0; i < 8; i++) {
            float fi = float(i);
            float lam = -1.0 + 2.0 * fi / 7.0;                                   // -1 kırmızı … +1 mavi
            float ang = fi * 2.39996 + 0.7;
            vec2 jit = vec2(cos(ang), sin(ang)) * (sqrt((fi + 0.5) / 8.0) * 7.0 * u_px * fall);
            vec3 c = scene(p + (n * (62.0 * u_px * fall * wob) + turb) * (1.0 + 0.30 * lam) + jit);
            vec3 wv = vec3(clamp(-lam * 1.25 + 0.15, 0.0, 1.0), clamp(1.0 - abs(lam) * 1.35, 0.0, 1.0), clamp(lam * 1.25 + 0.15, 0.0, 1.0));
            acc += c * wv;
            wsum += wv;
        }
        vec3 g = acc / wsum * (1.0 - 0.10 * fall * fall);
        // yansıma: kenar çizgileri de renklere ayrılır; fareye bakan yüz daha parlak
        float dl = dIn / u_px;
        float face = clamp(dot(n, normalize(md + vec2(0.001))) * 0.5 + 0.5, 0.0, 1.0);
        float hi = 0.10 + prox * (0.45 + 0.75 * face);
        vec3 lamc = vec3(-0.8, 0.0, 0.8);
        vec3 a1 = (vec3(dl) - (vec3(1.0) + 1.3 * lamc)) / 0.9;
        vec3 a2 = (vec3(dl) - (vec3(u_boxb * 0.20) + 3.2 * lamc)) / 1.4;
        g += exp(-a1 * a1) * hi * vec3(1.0, 0.985, 0.96) + exp(-a2 * a2) * (0.30 * hi * hi);
        col = mix(scene(p), g, clamp(dIn + 0.5, 0.0, 1.0) * u_boxa);
    } else {
        col = scene(p);
    }
    if (u_drop.w > 0.003 && u_drop.z > 1.0) {          // sürüklenen damla: ortası büyütür, kenarı çevreyi içine doldurur
        vec2 dv = p - u_drop.xy;
        float dl = length(dv);
        float rr = dl / u_drop.z;
        if (rr < 1.0) {
            vec2 nd = dv / max(dl, 0.001);
            float push = (1.0 - sqrt(max(0.0, 1.0 - rr * rr))) * u_drop.z * 0.85;
            vec3 acc = vec3(0.0), ws = vec3(0.0);
            for (int i = 0; i < 4; i++) {
                float lam = -1.0 + 2.0 * float(i) / 3.0;
                vec3 c = scene(p - dv * 0.30 + nd * (push * (1.0 + 0.22 * lam)));
                vec3 wv = vec3(clamp(-lam * 1.25 + 0.15, 0.0, 1.0), clamp(1.0 - abs(lam) * 1.35, 0.0, 1.0), clamp(lam * 1.25 + 0.15, 0.0, 1.0));
                acc += c * wv;
                ws += wv;
            }
            float er = (1.0 - rr) * u_drop.z / (1.6 * u_px);
            vec3 dc = acc / ws + WHITE * (0.30 * exp(-er * er));
            col = mix(col, dc, clamp((1.0 - rr) * u_drop.z / u_px, 0.0, 1.0) * u_drop.w);
        }
    }
    if (u_box.z > 0.0) {                               // parlama: fareye yakın kenarda yumuşak ışıma (dışarı da taşar)
        float px2 = max(exp(-dot(md, md) / pow(170.0 * u_px, 2.0)) * u_boxm, 0.6 * u_boxk);
        col += WHITE * (0.16 * px2 * exp(-abs(dIn) / (9.0 * u_px)) * u_boxa);
    }
    if (u_flare.z > 0.0) {                             // iş bitti: ufuk boyunca ince, prizmatik yatay parlama
        vec2 fv = (p - u_flare.xy) / u_px;
        float ax = abs(fv.x);
        float core = exp(-(fv.y * fv.y) / 1.7) * exp(-ax / 420.0) + 0.22 * exp(-(fv.y * fv.y) / 60.0) * exp(-ax / 190.0);
        col += mix(WHITE, fv.x < 0.0 ? WARM : COOL, 1.0 - exp(-ax / 260.0)) * (core * u_flare.z)
             + WHITE * (0.5 * u_flare.z * exp(-dot(fv, fv) / 500.0));
    }
    gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
"""

_GL_OK = None


def shown_opacity(w) -> float:
    """Widget'ın ekranda ne kadar görünür olduğu: kendisi ve üstlerindeki saydamlık efektlerinin çarpımı (açılışta
    arayüzün belirmesi, sayfa geçişinin belirmesi). Cam kutu bununla birlikte belirir."""
    from PySide6.QtWidgets import QGraphicsOpacityEffect

    a = 1.0
    while w is not None:
        e = w.graphicsEffect()
        if isinstance(e, QGraphicsOpacityEffect):
            a *= e.opacity()
        w = w.parentWidget()
    return a


def gl_available() -> bool:
    """Ekran kartıyla (OpenGL 2+) çizim mümkün mü? Test/yazılımsal ortamda ya da AMARA_NO_GPU varsa hayır."""
    global _GL_OK
    if _GL_OK is not None:
        return _GL_OK
    _GL_OK = False
    try:
        from PySide6.QtGui import QGuiApplication, QOffscreenSurface, QOpenGLContext

        if os.environ.get("AMARA_NO_GPU") or QGuiApplication.platformName() in ("offscreen", "minimal", "vnc"):
            return False
        ctx = QOpenGLContext()
        if not ctx.create():
            return False
        surf = QOffscreenSurface()
        surf.create()
        ok = ctx.makeCurrent(surf)
        if ok:
            ctx.doneCurrent()
        _GL_OK = bool(ok and ctx.format().majorVersion() >= 2)
    except Exception:  # noqa: BLE001  (OpenGL modülü yok / sürücü yok: işlemci yedeği)
        _GL_OK = False
    return _GL_OK


def make_gl_layer(parent, overlays):
    """Ekran kartı katmanı (QOpenGLWidget): sayfaların altında, pencere boyu. overlays(painter, rect) üstüne
    parçacıkları / Ağ'ı / görselleştiriciyi çizer. Gölgelendirici kurulamazsa failed sinyali gelir.
    Not: pencere daha gösterilirken eklemek Windows'ta çöktürüyor; çağıran pencere oturduktan sonra ekler."""
    import array

    from PySide6.QtGui import QVector2D, QVector3D, QVector4D
    from PySide6.QtOpenGL import QOpenGLBuffer, QOpenGLShader, QOpenGLShaderProgram
    from PySide6.QtOpenGLWidgets import QOpenGLWidget

    class GLOrb(QOpenGLWidget):
        failed = Signal()

        def __init__(self):
            super().__init__(parent)
            self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
            self.cx = None
            self.ok = None
            self._prog = self._vbo = None
            self._dust_loc = None
            self._spec_loc = None

        def initializeGL(self):
            try:
                prog = QOpenGLShaderProgram(self)
                ok = prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Vertex, VS)
                ok = ok and prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Fragment, FS)
                prog.bindAttributeLocation("pos", 0)
                if not (ok and prog.link()):
                    raise RuntimeError(prog.log())
                vbo = QOpenGLBuffer(QOpenGLBuffer.Type.VertexBuffer)
                vbo.create()
                vbo.bind()
                data = array.array("f", [-1.0, -1.0, 1.0, -1.0, -1.0, 1.0, 1.0, 1.0]).tobytes()
                vbo.allocate(data, len(data))
                vbo.release()
                self._prog, self._vbo, self.ok = prog, vbo, True
            except Exception:  # noqa: BLE001
                self.ok = False
                QTimer.singleShot(0, self.failed.emit)

        def paintGL(self):
            f = self.context().functions()
            if not self.ok:
                f.glClearColor(0.0, 0.0, 0.0, 1.0)
                f.glClear(0x4000)
                return
            dpr = self.devicePixelRatioF()
            w, h = self.width(), self.height()
            st = state
            prog = self._prog
            prog.bind()
            prog.setUniformValue("u_res", QVector2D(w * dpr, h * dpr))
            if st.shape == "wave":
                prog.setUniformValue1i("u_shape", 1)
                prog.setUniformValue1f("u_theta", st.theta * dpr)
                prog.setUniformValue("u_c", QVector2D(0.0, 0.0))
                prog.setUniformValue("u_span", QVector2D(0.0, 1.0))
                prog.setUniformValue1f("u_r", 1.0)
            else:
                cx, cy, R = geometry(w, h, self.cx, st.shape)
                prog.setUniformValue1i("u_shape", 0)
                prog.setUniformValue1f("u_theta", math.radians(st.theta))
                prog.setUniformValue("u_c", QVector2D(cx * dpr, (h - cy) * dpr))
                prog.setUniformValue("u_span", QVector2D(max(0.0, (cx - R) / max(1.0, w)), min(1.0, (cx + R) / max(1.0, w))))
                prog.setUniformValue1f("u_r", R * dpr)
            prog.setUniformValue1f("u_heat", st.heat)
            prog.setUniformValue1f("u_boost", st.boost)
            prog.setUniformValue1f("u_px", dpr)
            prog.setUniformValue1f("u_time", st.t % 600.0)
            prog.setUniformValue1f("u_reveal", st.reveal)
            prog.setUniformValue1f("u_audio", st.audio)
            if self._spec_loc is None:
                self._spec_loc = [prog.uniformLocation(f"u_spec[{i}]") for i in range(16)]
            for loc, v in zip(self._spec_loc, st.spec):
                prog.setUniformValue1f(loc, float(v))
            g = st.glass
            if g is not None and st.glass_a > 0.002:
                prog.setUniformValue("u_box", QVector4D(g[0] * dpr, (h - g[1]) * dpr, g[2] * dpr, g[3] * dpr))
                prog.setUniformValue1f("u_boxr", g[4] * dpr)
            else:
                prog.setUniformValue("u_box", QVector4D(0.0, 0.0, 0.0, 0.0))
            prog.setUniformValue1f("u_boxa", min(1.0, max(0.0, st.glass_a)))
            dr = st.drop
            if dr is not None:
                prog.setUniformValue("u_drop", QVector4D(dr[0] * dpr, (h - dr[1]) * dpr, dr[2] * dpr, dr[3]))
            else:
                prog.setUniformValue("u_drop", QVector4D(0.0, 0.0, 0.0, 0.0))
            prog.setUniformValue1f("u_boxk", st.glass_k)
            prog.setUniformValue1f("u_boxm", st.glass_lens)
            prog.setUniformValue1f("u_boxb", st.glass_bevel)
            prog.setUniformValue1f("u_live", 0.35 if st.calm else 1.0)
            wd, cd = deep_of(st.warm), deep_of(st.cool)
            prog.setUniformValue("u_warm", QVector3D(*st.warm))
            prog.setUniformValue("u_warmd", QVector3D(*wd))
            prog.setUniformValue("u_cool", QVector3D(*st.cool))
            prog.setUniformValue("u_coold", QVector3D(*cd))
            wv = st.wave
            if wv is not None:
                amp = math.exp(-wv[2] / 0.8) * (0.4 if st.calm else 1.0)
                prog.setUniformValue("u_wave", QVector4D(wv[0] * dpr, (h - wv[1]) * dpr, (60.0 + 950.0 * wv[2]) * dpr, amp))
            else:
                prog.setUniformValue("u_wave", QVector4D(0.0, 0.0, 0.0, 0.0))
            fl = st.flare
            if fl is not None:
                amp = 1.1 * math.exp(-fl[2] / 0.5) * (1.0 - math.exp(-fl[2] / 0.06)) * (0.45 if st.calm else 1.0)
                prog.setUniformValue("u_flare", QVector3D(fl[0] * dpr, (h - fl[1]) * dpr, amp))
            else:
                prog.setUniformValue("u_flare", QVector3D(0.0, 0.0, 0.0))
            if st.cursor is not None:
                m = self.mapFromGlobal(st.cursor)
                prog.setUniformValue("u_mouse", QVector2D(m.x() * dpr, (h - m.y()) * dpr))
            else:
                prog.setUniformValue("u_mouse", QVector2D(-1e5, -1e5))
            if self._dust_loc is None:
                self._dust_loc = [prog.uniformLocation(f"u_dust[{i}]") for i in range(DUST_N)]
            for loc, (x, y, r, a) in zip(self._dust_loc, dust_now(w, h)):
                prog.setUniformValue(loc, QVector4D(x * dpr, (h - y) * dpr, r * dpr, a))
            self._vbo.bind()
            prog.enableAttributeArray(0)
            prog.setAttributeBuffer(0, 0x1406, 0, 2, 0)
            f.glDrawArrays(0x0005, 0, 4)
            prog.disableAttributeArray(0)
            self._vbo.release()
            prog.release()
            if overlays is not None:
                p = QPainter(self)
                overlays(p, self.rect())
                p.end()

    return GLOrb()
