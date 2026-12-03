"""Pencerenin arka planı: koyu zemin, yumuşak renkli ışıklar ve uçuşan minik şekiller.

Performans notları:
- Işıklı sahne küçük çözünürlükte (1/6) çizilip büyütülüyor: bulanık cam görünümü
  bedavaya geliyor. Sonuç önbellekte; sadece boyut/tema/sayfa değişince yenileniyor.
- Uçuşan parçacıklar (yıldız, kare, sarı yıldız) saniyede 20 kare hareket ediyor ama
  her karede SADECE parçacıkların bulunduğu küçük kutular yeniden çiziliyor
  (pencerenin tamamı değil). Pencere küçültülünce durur.
"""
import math
import random

from PySide6.QtCore import QElapsedTimer, QEasingCurve, QPointF, QRect, QRectF, Qt, QTimer, QVariantAnimation, Signal
from PySide6.QtGui import QColor, QImage, QLinearGradient, QPainter, QPainterPath, QPen, QRadialGradient, QRegion
from PySide6.QtWidgets import QWidget

from .. import frames, theme

BASE = [(0.12, 0.18), (0.88, 0.22), (0.62, 0.92), (0.30, 0.70)]


def star_path(cx, cy, r, points=4, inner=0.36, spin=0.0) -> QPainterPath:
    path = QPainterPath()
    for i in range(points * 2):
        rad = r if i % 2 == 0 else r * inner
        a = math.radians(spin + i * 180 / points - 90)
        pt = QPointF(cx + rad * math.cos(a), cy + rad * math.sin(a))
        path.moveTo(pt) if i == 0 else path.lineTo(pt)
    path.closeSubpath()
    return path


def _petal_path() -> QPainterPath:
    """Sakura yaprağı: ucunda küçük çentik olan damla (birim boyut, sap aşağıda)."""
    p = QPainterPath(QPointF(0, 1))
    p.cubicTo(-0.95, 0.55, -0.85, -0.55, -0.28, -0.95)
    p.lineTo(0, -0.66)
    p.lineTo(0.28, -0.95)
    p.cubicTo(0.85, -0.55, 0.95, 0.55, 0, 1)
    return p


def _maple_path() -> QPainterPath:
    """Sadeleştirilmiş akçaağaç yaprağı (5 dilim)."""
    pts = [(0, -1), (0.16, -0.55), (0.42, -0.72), (0.36, -0.3), (0.86, -0.36), (0.62, -0.02), (0.74, 0.18),
           (0.3, 0.2), (0.12, 0.62), (0.04, 0.62), (0.04, 1.0), (-0.04, 1.0), (-0.04, 0.62), (-0.12, 0.62),
           (-0.3, 0.2), (-0.74, 0.18), (-0.62, -0.02), (-0.86, -0.36), (-0.36, -0.3), (-0.42, -0.72), (-0.16, -0.55)]
    p = QPainterPath(QPointF(*pts[0]))
    for x, y in pts[1:]:
        p.lineTo(x, y)
    p.closeSubpath()
    return p


def _oval_leaf_path() -> QPainterPath:
    p = QPainterPath(QPointF(0, -1))
    p.cubicTo(0.62, -0.5, 0.55, 0.55, 0, 0.92)
    p.cubicTo(-0.55, 0.55, -0.62, -0.5, 0, -1)
    return p


def heart_path() -> QPainterPath:
    """Birim kalp (merkez 0,0; yaklaşık -1..1)."""
    p = QPainterPath(QPointF(0, 0.95))
    p.cubicTo(-0.55, 0.55, -1.05, 0.15, -1.0, -0.35)
    p.cubicTo(-0.95, -0.85, -0.3, -1.0, 0, -0.55)
    p.cubicTo(0.3, -1.0, 0.95, -0.85, 1.0, -0.35)
    p.cubicTo(1.05, 0.15, 0.55, 0.55, 0, 0.95)
    return p


_SHAPES: dict = {}


def _shape(name) -> QPainterPath:
    if name not in _SHAPES:
        _SHAPES[name] = {"petal": _petal_path, "maple": _maple_path, "oval": _oval_leaf_path, "heart": heart_path}[name]()
    return _SHAPES[name]


SAKURA = ["#ffd1dc", "#ffc0d0", "#ffe4ec", "#f9b4c8"]
AUTUMN = ["#e8742a", "#c8451f", "#d9a23b", "#b5541c", "#a03a1c"]
HEARTS = ["#ff8fc0", "#ff6fae", "#f9a8d4", "#c4a1ff", "#ff9ecb", "#ffb3d1"]
FALLING = {"sakura", "autumn", "snow", "hearts"}


class _Particle:
    __slots__ = ("x", "y", "vx", "vy", "size", "kind", "phase", "rot", "vrot", "alpha", "sway", "tw", "flip",
                 "vflip", "color", "shape")

    def __init__(self, w, h, rng: random.Random, kind=None, y=None):
        self.kind = kind or rng.choices(["spark", "dot", "square"], [5, 2, 3])[0]
        if self.kind in FALLING:
            self._falling(w, h, rng, y)
            return
        self.x = rng.uniform(0, w)
        self.y = rng.uniform(0, h) if y is None else y
        self.vx = rng.uniform(-3, 3)
        self.vy = -rng.uniform(4, 13)            # yavaşça yukarı süzülür
        self.phase = rng.uniform(0, math.tau)
        self.sway = rng.uniform(3, 10)
        self.tw = rng.uniform(0.8, 2.2)          # parıldama hızı
        self.rot = rng.uniform(0, 360)
        self.vrot = rng.uniform(-18, 18)
        if self.kind == "spark":
            self.size, self.alpha = rng.uniform(2.2, 4.6), rng.uniform(0.35, 0.85)
        elif self.kind == "dot":
            self.size, self.alpha = rng.uniform(0.9, 1.8), rng.uniform(0.25, 0.6)
        elif self.kind == "square":
            self.size, self.alpha = rng.uniform(5, 11), rng.uniform(0.10, 0.22)
        else:  # gold
            self.size, self.alpha = rng.uniform(4.5, 6.5), rng.uniform(0.55, 0.8)
            self.vrot = rng.uniform(-25, 25)

    def _falling(self, w, h, rng, y):
        """Yukarıdan süzülerek düşen yaprak / kar: her biri kendi hızında, sallanarak ve dönerek."""
        depth = rng.random()                         # 0 = uzak (küçük, yavaş, soluk) · 1 = yakın
        self.x = rng.uniform(-40, w)
        self.y = rng.uniform(-40, h) if y is None else y
        self.phase = rng.uniform(0, math.tau)
        self.tw = rng.uniform(0.5, 1.1)              # sallanma hızı
        self.rot = rng.uniform(0, 360)
        self.flip = rng.uniform(0, math.tau)         # yaprağın kendi ekseninde dönmesi (3B görünüm)
        self.vflip = rng.uniform(1.2, 3.2) * rng.choice((-1, 1))
        self.vx = rng.uniform(6, 16)                 # hafif rüzgâr: sağa doğru
        if self.kind == "snow":
            self.size = 1.2 + 2.4 * depth
            self.vy = 16 + 26 * depth
            self.sway = rng.uniform(6, 16)
            self.vrot = 0.0
            self.alpha = 0.35 + 0.45 * depth
            self.color, self.shape = "#ffffff", ""
            return
        self.size = 5.5 + 7.0 * depth
        self.vy = 20 + 30 * depth
        self.sway = rng.uniform(14, 34)
        self.vrot = rng.uniform(-40, 40)
        self.alpha = 0.45 + 0.45 * depth
        if self.kind == "sakura":
            self.color, self.shape = rng.choice(SAKURA), "petal"
        elif self.kind == "hearts":         # kalpler: daha yavaş, daha az dönerek süzülür
            self.color, self.shape = rng.choice(HEARTS), "heart"
            self.vy *= 0.75
            self.vrot = rng.uniform(-18, 18)
            self.rot = rng.uniform(-25, 25)
            self.vflip *= 0.6
        else:
            self.color = rng.choice(AUTUMN)
            self.shape = rng.choices(["maple", "oval"], [3, 2])[0]
            self.size *= 1.25

    def pos(self, t):
        if self.kind in FALLING:
            return QPointF(self.x + self.sway * math.sin(t * self.tw + self.phase), self.y)
        return QPointF(self.x + self.sway * math.sin(t * 0.6 + self.phase), self.y)

    def bounds(self, t) -> QRect:
        c = self.pos(t)
        m = self.size * 1.6 + 3
        return QRect(int(c.x() - m), int(c.y() - m), int(2 * m) + 1, int(2 * m) + 1)


class Backdrop(QWidget):
    revealed = Signal()            # açılış sahnesi: çizgi yeterince yandı, arayüz belirebilir
    def __init__(self):
        super().__init__()
        self.setObjectName("Root")
        self.setAttribute(Qt.WidgetAttribute.WA_OpaquePaintEvent, True)
        self._phase = 0.0
        self._cache = None
        self._anim = QVariantAnimation(self)
        self._anim.setDuration(900)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._anim.valueChanged.connect(self._set_phase)
        self._live = QTimer(self)
        self._live.setInterval(100)
        self._live.timeout.connect(lambda: self._set_phase(self._phase + 0.018))
        # parçacıklar
        self._rng = random.Random(7)
        self._parts: list[_Particle] = []
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._fx = QTimer(self)
        self._fx.timeout.connect(self._fx_tick)
        self._fx_bind = frames.bind(self._fx, 50)    # 20 kare/sn (eco); akıcılık ayarı üst sınırı belirler
        self._style = "stars"     # stars | sakura | autumn | snow | hearts | network
        self._net = None          # 'Ağ' stili (widgets/network.py)
        self._net_bass = 0.0
        # Ufuk modu (widgets/ufuk.py): derin siyah + alttaki dönen küre. Ekran kartı katmanı (_orb bir QOpenGLWidget)
        # ya da işlemci yedeği (_orb bir Orb, kare _uf_frame'de); dönüş _uf_timer ile, yalnız pencere odaktayken.
        self._orb = None
        self._gl_pending = None                   # pencere gösterilmeden hazırlanan, gizli ekran kartı katmanı
        self._gl_dead = False                     # gölgelendirici kurulamadı: bu oturumda işlemci yedeği
        self._uf_on = False
        self._uf_frame = None
        self._shown_clock = QElapsedTimer()       # ilk gösterimden beri (ekran kartı katmanı ancak pencere oturunca)
        self._uf_cpu_clock = QElapsedTimer()      # işlemci yedeğinin son karesinden beri (en fazla ~30 kare/sn)
        self._uf_follow = None                    # ışığın fareyi izlemesi (ufuk.Follower)
        self._uf_dust_prev = None                 # işlemci yedeği: tozun bir önceki karedeki yeri (silinecek)
        self._uf_pulse_t = None                   # iş bitince ışık nabzı: başlayalı kaç sn oldu
        self._uf_prog = 0.0                       # ufukta gösterilen ilerleme (yumuşatılmış 0-1)
        self._uf_reveal_wait = 0.0                # açılış: ekran kartı katmanını beklerken geçen süre
        self._uf_last_m = None
        self._uf_clock = QElapsedTimer()
        self._uf_timer = QTimer(self)
        self._uf_timer.timeout.connect(self._uf_tick)
        frames.bind(self._uf_timer, 50)
        # ses görselleştirici: yalnız açıkken dinler; ses yokken 30 kare/sn zamanlayıcısı durur (5 Hz'lik ucuz bekçi).
        # Bars/numpy ilk açılışta yüklenir: kurulum programı numpy'sız derleniyor ve aynı Backdrop'u kullanıyor.
        self._viz = None
        self._viz_area = QRect()
        self._viz_on = False
        self._viz_gain = 1.0          # hassasiyet çarpanı (ayar)
        self._viz_imgs = None
        self._viz_prev = QRect()
        self._tap = None
        self._viz_clock = QElapsedTimer()
        self._viz_timer = QTimer(self)
        self._viz_timer.timeout.connect(self._viz_tick)
        frames.bind(self._viz_timer, 33)            # hassas zamanlayıcı: Windows'un kaba olanı 33 ms'yi ~21 kare yapar
        self._viz_watch = QTimer(self)
        self._viz_watch.setInterval(200)
        self._viz_watch.timeout.connect(self._viz_check)

    viz_tap_factory = None        # testler sahte dinleyici verir; None → audio_tap.AudioTap

    @staticmethod
    def viz_gain_for(sens) -> float:
        """Hassasiyet (0-100, %50 = 1,0) → çubuk boyu çarpanı 0,5 … 2 (üstel: kaydırıcıda eşit adımlar)."""
        try:
            s = float(sens)
        except (TypeError, ValueError):
            s = 50.0
        return 2.0 ** ((max(0.0, min(100.0, s)) - 50.0) / 50.0)

    def set_viz_gain(self, gain: float):
        self._viz_gain = float(gain)
        if self._viz is not None:
            self._viz.gain = self._viz_gain

    # ------------------------------------------------------------------ ses görselleştirici
    def set_viz_area(self, rect: QRect):
        if rect == self._viz_area:
            return
        old, self._viz_area = QRect(self._viz_area), QRect(rect)
        self._viz_imgs = None
        self._viz_prev = QRect()
        if self._viz is not None and self._viz.alpha > 0:
            self.update(old)
            self.update(self._viz_area)

    def set_viz_enabled(self, on: bool):
        """Ana pencere karar verir (ayar + animasyon + tema + pencere görünür/odakta); kapalıyken dinleme de durur."""
        if on == self._viz_on:
            return
        self._viz_on = on
        if on:
            if self._viz is None:
                from .visualizer import Bars

                self._viz = Bars()
                self._viz.gain = self._viz_gain
            if self._tap is None:
                from ..audio_tap import AudioTap

                factory = type(self).viz_tap_factory
                self._tap = factory() if factory else AudioTap()
            self._tap.start()
            self._viz_watch.start()
            self._viz_check()
        else:
            self._viz_watch.stop()
            self._viz_timer.stop()
            if self._tap is not None:
                self._tap.stop()
            if self._viz is not None and (self._viz.alpha > 0 or self._viz_imgs is not None):
                self._viz.alpha = 0.0
                self._viz_imgs = None
                self._viz_prev = QRect()
                self.update(self._viz_area)

    def _viz_check(self):
        if self._tap is not None and self._tap.loud and not self._viz_timer.isActive():
            self._viz_clock.restart()
            self._viz_timer.start()

    def _viz_tick(self):
        dt = min(0.1, self._viz_clock.restart() / 1000.0) or 1 / 30
        tap = self._tap
        self._viz.step(dt, tap.levels() if tap is not None else (), bool(tap is not None and tap.loud))
        if self._viz.alpha <= 0:
            self._viz_timer.stop()
            self._viz_imgs = None
            self._viz_prev = QRect()
            self._dirty(self._viz_area)
            return
        if self._viz_area.isEmpty():
            return
        from . import ufuk

        if self._uf_on and (isinstance(self._orb, QWidget) or (ufuk.gl_available() and not self._gl_dead)):
            # Ufuk (ekran kartı): çubuklar çizilmez, ses ufuk çizgisinin kendisine işlenir (_uf_tick). Açılışta katman
            # gelene kadarki işlemci karelerinde de çizilmez (yoksa bir an tam ekran çubuklar görünüyordu)
            if self._viz_imgs is not None:
                self._viz_imgs = None
                self._dirty(self._viz_area)
            return
        # kare BİR kez cihaz çözünürlüğünde hazırlanır: üstteki animasyonlu kartlar (ana ekran sahnesi) arka planı
        # saniyede onlarca kez boyatsa da her boyama yalnız düz bir kopya olur (büyütme yok)
        w, h, dpr = self._viz_area.width(), self._viz_area.height(), self.devicePixelRatioF()
        self._viz_imgs = (self._viz.render(w, h, dpr),)
        # yalnız çubukların önceki ve şimdiki karede kapladığı bant yenilenir (sakin müzikte ince bir şerit)
        a = self._viz_area
        y0, y1 = self._viz.band
        band = QRect(a.x(), a.y() + int(y0), a.width(), max(1, int(y1 - y0) + 1))
        self._dirty(band.united(self._viz_prev) if not self._viz_prev.isEmpty() else band)
        self._viz_prev = band

    # ------------------------------------------------------------------ kontrol
    def _set_phase(self, v):
        self._phase = float(v)
        self._cache = None
        if not self._uf_on:                # Ufuk modunda zemin siyah: faz değişince yeniden çizilecek bir şey yok
            self.update()

    def glide_to(self, seed: int, animate: bool = True):
        # Ufuk: sayfa değişince ışık geçiş yönüne doğru hafifçe kayar, sonra yerine oturur (sayfalar aynı dünyada)
        last = getattr(self, "_uf_seed", seed)
        f = getattr(self, "_uf_follow", None)
        if getattr(self, "_uf_on", False) and animate and f is not None and seed != last:
            from . import ufuk as _uf

            k = (1.0 if seed > last else -1.0) * (0.35 if _uf.state.calm else 1.0)
            f.theta = (f.theta - k * 16.0 * min(1.0, f.sway / 5.7)) % 360.0 if f.wrap else f.theta + k * 150.0
        self._uf_seed = seed
        target = seed * 1.37
        self._anim.stop()
        if not animate:
            self._set_phase(target)
            return
        self._anim.setStartValue(self._phase)
        self._anim.setEndValue(target)
        self._anim.start()

    def set_live(self, on: bool):
        self._live.start() if on else self._live.stop()

    def set_fx(self, on: bool, keep: bool = False):
        """keep: durdururken son kareyi bırak (Ağ, pencere odaktan çıkınca donar; silinmez)."""
        if on and not self._fx.isActive():
            if self._style != "network" or self._net is None:     # Ağ kaldığı yerden sürer
                self._seed()
            self._clock.restart()
            self._fx.start()
        elif not on and self._fx.isActive():
            self._fx.stop()
            if not keep:
                self._parts = []
                self._net = None
            self._dirty()
        elif not on and not keep and self._net is not None:
            self._net = None
            self._dirty()

    def set_style(self, style: str):
        style = style if style in FALLING or style in ("stars", "network") else "stars"
        if style == self._style:
            return
        self._style = style
        # düşen yapraklar daha hızlı hareket ediyor: 30 kare/sn'de daha akıcı (yine sadece küçük kutular çizilir)
        self._fx_bind.default = 33 if style in FALLING else 40 if style == "network" else 50
        frames.apply(self._fx, self._fx_bind.default)
        if self._fx.isActive():
            self._seed()
            self._dirty()

    def refresh(self):
        self._cache = None
        self.update()

    def resizeEvent(self, e):
        old = e.oldSize()
        if old.width() <= 0 or abs(e.size().width() - old.width()) > 120 or abs(e.size().height() - old.height()) > 120:
            self._cache = None
        if self._parts and old.width() > 0 and old.height() > 0:
            sx, sy = e.size().width() / old.width(), e.size().height() / old.height()
            if self._fx.isActive() and (sx * sy > 1.6 or sx * sy < 0.6):
                self._seed()          # pencere çok büyüdü/küçüldü: parçacık sayısı alana göre yeniden
            else:
                for q in self._parts:
                    q.x *= sx
                    q.y *= sy
        if self._net is not None:
            self._net.resize(e.size().width(), e.size().height())
        self._uf_frame = None
        if self._orb is not None and isinstance(self._orb, QWidget):
            self._orb.setGeometry(self.rect())
        super().resizeEvent(e)

    # ------------------------------------------------------------------ parçacıklar
    def _seed(self):
        w, h = max(200, self.width()), max(200, self.height())
        self._net = None
        if self._style == "network":
            import numpy as np

            from .network import Network

            self._parts = []
            self._net = Network(w, h, np.random.default_rng(7))
            return
        if self._style in FALLING:
            k = 34000 if self._style == "snow" else 52000
            n = max(10, min(40 if self._style == "snow" else 24, int(w * h / k)))
            self._parts = [_Particle(w, h, self._rng, kind=self._style) for _ in range(n)]
            return
        n = max(10, min(20, int(w * h / 55000)))
        self._parts = [_Particle(w, h, self._rng) for _ in range(n)]
        for _ in range(2):  # birkaç sarı yıldız
            self._parts.append(_Particle(w, h, self._rng, kind="gold"))

    def _cursor(self):
        """İmlecin bu widget'taki yeri (pencere dışındaysa None). Testler değiştirebilir."""
        from PySide6.QtGui import QCursor

        m = QPointF(self.mapFromGlobal(QCursor.pos()))
        return m if self.rect().contains(m.toPoint()) else None

    def _fx_tick(self):
        dt = min(0.1, self._clock.restart() / 1000.0)
        self._t += dt
        if self._net is not None:
            from PySide6.QtGui import QCursor

            m = QPointF(self.mapFromGlobal(QCursor.pos()))
            tap = self._tap
            self._net_bass = tap.bass() if (self._viz_on and tap is not None and tap.loud) else 0.0
            self._net.step(dt, m if self.rect().contains(m.toPoint()) else None, self._net_bass)
            self._dirty()
            return
        w, h = self.width(), self.height()
        region = QRegion()
        for q in self._parts:
            region += self._bounds(q)
            q.x += q.vx * dt
            q.y += q.vy * dt
            q.rot += q.vrot * dt
            if q.kind in FALLING:
                q.flip += q.vflip * dt
                if q.y > h + 24 or q.x > w + 50:     # döngü: yukarıdan yeniden düş
                    nq = _Particle(w, h, self._rng, kind=q.kind, y=-self._rng.uniform(15, 80))
                    for s in _Particle.__slots__:
                        setattr(q, s, getattr(nq, s))
            elif q.y < -20 or q.x < -30 or q.x > w + 30:  # döngü: alttan yeniden doğ
                kind = q.kind
                nq = _Particle(w, h, self._rng, kind=kind, y=h + self._rng.uniform(5, 40))
                for s in _Particle.__slots__:
                    if hasattr(nq, s):
                        setattr(q, s, getattr(nq, s))
            region += self._bounds(q)
        self._dirty(region)

    def _bounds(self, q) -> QRect:
        return q.bounds(self._t)

    def _paint_particles(self, p: QPainter, clip: QRect):
        th = theme.current()
        dark = th.get("dark", True)
        star_c = QColor(255, 244, 228) if dark else QColor(th["accent"])
        sq_c = QColor(th["accent2"]) if dark else QColor(th["text"])
        gold = QColor("#ffd36b")
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        t = self._t
        for q in self._parts:
            b = self._bounds(q)
            if not b.intersects(clip):
                continue
            c = q.pos(t)
            if q.kind in FALLING:
                self._paint_falling(p, q, c)
                continue
            tw = 0.55 + 0.45 * math.sin(t * q.tw + q.phase)
            if q.kind == "spark":
                col = QColor(star_c)
                col.setAlphaF(q.alpha * tw)
                halo = QColor(star_c)
                halo.setAlphaF(0.10 * tw)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(halo)
                p.drawEllipse(c, q.size * 1.3, q.size * 1.3)
                p.setBrush(col)
                p.drawPath(star_path(c.x(), c.y(), q.size * (0.85 + 0.25 * tw), 4, 0.3, q.rot * 0.2))
            elif q.kind == "dot":
                col = QColor(star_c)
                col.setAlphaF(q.alpha * tw)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(col)
                p.drawEllipse(c, q.size, q.size)
            elif q.kind == "square":
                p.save()
                p.translate(c)
                p.rotate(q.rot)
                edge = QColor(sq_c)
                edge.setAlphaF(q.alpha * 1.6)
                fill = QColor(sq_c)
                fill.setAlphaF(q.alpha * 0.35)
                p.setPen(QPen(edge, 1))
                p.setBrush(fill)
                s = q.size
                p.drawRoundedRect(QRectF(-s / 2, -s / 2, s, s), 1.5, 1.5)
                p.restore()
            else:  # sarı yıldız
                glow = QColor(gold)
                glow.setAlphaF(0.16 * tw)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(glow)
                p.drawEllipse(c, q.size * 1.9, q.size * 1.9)
                col = QColor(gold)
                col.setAlphaF(q.alpha * (0.75 + 0.25 * tw))
                p.setBrush(col)
                p.drawPath(star_path(c.x(), c.y(), q.size, 5, 0.45, q.rot))

    @staticmethod
    def _paint_falling(p: QPainter, q, c: QPointF):
        p.setPen(Qt.PenStyle.NoPen)
        if q.kind == "snow":
            col = QColor(q.color)
            col.setAlphaF(q.alpha * 0.35)
            p.setBrush(col)
            p.drawEllipse(c, q.size * 1.9, q.size * 1.9)   # yumuşak hale
            col.setAlphaF(q.alpha)
            p.setBrush(col)
            p.drawEllipse(c, q.size, q.size)
            return
        # kendi ekseninde dönme: genişlik cos ile daralıp genişler, arka yüz biraz koyu görünür
        f = math.cos(q.flip)
        sx = max(0.12, abs(f))
        base = QColor(q.color)
        if f < 0:
            base = base.darker(118)
        p.save()
        p.translate(c)
        p.rotate(q.rot)
        p.scale(q.size * sx, q.size)
        g = QLinearGradient(QPointF(0, -1), QPointF(0, 1))
        top, bottom = QColor(base), QColor(base)
        top.setAlphaF(q.alpha)
        bottom.setAlphaF(q.alpha * 0.8)
        if q.kind == "sakura":
            top = top.lighter(108)
        g.setColorAt(0, top)
        g.setColorAt(1, bottom)
        p.setBrush(g)
        p.drawPath(_shape(q.shape))
        if q.kind == "autumn" and sx > 0.35:   # orta damar
            vein = QColor(base.darker(140))
            vein.setAlphaF(q.alpha * 0.55)
            pen = QPen(vein, 0.07)
            p.setPen(pen)
            p.drawLine(QPointF(0, -0.75), QPointF(0, 0.85))
        p.restore()

    # ------------------------------------------------------------------ çizim
    def _render(self):
        th = theme.current()
        w, h = max(1, self.width()), max(1, self.height())
        bg = QColor(th["bg"])
        glows = th.get("glow") or []
        if not th.get("glass") or not glows:
            img = QImage(8, 8, QImage.Format.Format_ARGB32_Premultiplied)
            img.fill(bg)
            return img
        sw, sh = max(8, w // 6), max(8, h // 6)
        img = QImage(sw, sh, QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(bg)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(Qt.PenStyle.NoPen)
        dark = th.get("dark", True)
        for i, col in enumerate(glows):
            bx, by = BASE[i % len(BASE)]
            ph = self._phase + i * 2.1
            cx = (bx + 0.16 * math.sin(ph * 0.9)) * sw
            cy = (by + 0.13 * math.cos(ph * 0.7 + i)) * sh
            r = (0.55 + 0.12 * math.sin(ph * 0.5 + i * 1.7)) * max(sw, sh)
            g = QRadialGradient(QPointF(cx, cy), r)
            c0, c1 = QColor(col), QColor(col)
            c0.setAlphaF(0.34 if dark else 0.7)
            c1.setAlphaF(0.0)
            g.setColorAt(0.0, c0)
            g.setColorAt(1.0, c1)
            p.setBrush(g)
            p.drawEllipse(QPointF(cx, cy), r, r)
        if dark:  # kenarları karart (vinyet)
            v = QRadialGradient(QPointF(sw * 0.55, sh * 0.45), max(sw, sh) * 0.85)
            v.setColorAt(0.35, QColor(0, 0, 0, 0))
            v.setColorAt(1.0, QColor(0, 0, 0, 185))
            p.setBrush(v)
            p.drawRect(0, 0, sw, sh)
        p.end()
        return img

    def paintEvent(self, e):
        if self._cache is None:
            self._cache = self._render()
        if self._uf_on and isinstance(self._orb, QWidget):
            return                                      # Ufuk ekran kartı katmanı üstte, her şeyi o çiziyor
        p = QPainter(self)
        if self._uf_on and self._orb is not None:
            # Ufuk (işlemci yedeği): siyah zemin + küre hazır kare; yalnız halka bölgesi karede tazelenir
            dpr = self.devicePixelRatioF()
            fr = self._uf_frame
            if fr is None or fr.width() != round(self.width() * dpr) or fr.height() != round(self.height() * dpr):
                from . import ufuk

                fr = self._uf_frame = self._orb.render(self.width(), self.height(), dpr, ufuk.state.theta,
                                                       ufuk.state.boost, self._uf_cx())
            from . import ufuk as _uf

            if _uf.state.reveal < 1.0:
                p.fillRect(self.rect(), QColor(0, 0, 0))
                p.setOpacity(_uf.state.reveal)
            p.drawImage(QRectF(self.rect()), fr)

            _uf.paint_dust(p, _uf.dust_now(self.width(), self.height()))
        else:
            # küçük görüntüyü bilinear büyüterek çiz; painter güncellenen bölgeye kırpılı
            p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
            p.drawImage(QRectF(self.rect()), self._cache)
        self._paint_overlays(p, e.rect())

    def _paint_overlays(self, p: QPainter, clip: QRect):
        """Zeminin üstündekiler: parçacıklar, Ağ, görselleştirici (Ufuk ekran kartı katmanı da bunu çağırır)."""
        if self._parts:
            self._paint_particles(p, clip)
        if self._net is not None:
            self._net.paint(p, self._net_bass)
        if self._viz_imgs is not None and clip.intersects(self._viz_area):
            p.setOpacity(1.0)
            for img in self._viz_imgs:                  # hazır kare (çubuklar + ışıma)
                p.drawImage(QRectF(self._viz_area), img)

    def _dirty(self, area=None):
        """Yeniden çizim isteği: Ufuk ekran kartı katmanı açıksa o (tamamı, ekran kartında ucuz), değilse kendisi."""
        if self._uf_on and isinstance(self._orb, QWidget):
            self._orb.update()
        elif area is None:
            self.update()
        else:
            self.update(area)

    # ------------------------------------------------------------------ Ufuk modu
    def _uf_cx(self):
        return self._viz_area.center().x() + 0.5 if not self._viz_area.isEmpty() else None

    def set_ufuk(self, on: bool, live: bool):
        """Ana pencere karar verir: on = ayar; live = animasyonlar açık + pencere odakta ve küçültülmemiş."""
        from . import ufuk

        if on and self._orb is None:
            if ufuk.gl_available() and self._gl_settled():
                self._make_gl()
            else:
                # pencere daha gösterilirken ekran kartı katmanı eklemek Windows'ta çöktürüyor (ölçüldü): ilk anda
                # aynı görünüş işlemciyle, pencere oturunca ekran kartına geçilir (görünüş aynı, geçiş fark edilmez)
                self._orb = ufuk.Orb()
                if ufuk.gl_available():
                    QTimer.singleShot(450, self._try_gpu)
            self._uf_frame = None
        elif not on and self._orb is not None:
            if isinstance(self._orb, QWidget):
                self._orb.hide()
                self._orb.deleteLater()
            self._orb = None
            self._uf_frame = None
        self._uf_on = bool(on)
        if isinstance(self._orb, QWidget):
            self._orb.cx = self._uf_cx()
        live = bool(on and live)
        if live and not self._uf_timer.isActive():
            self._uf_clock.restart()
            self._uf_timer.start()
        elif not live:
            self._uf_timer.stop()
        ufuk.state.set(on, live)
        self.update()
        if isinstance(self._orb, QWidget):
            self._orb.update()

    def _gl_settled(self) -> bool:
        """Pencere görünür ve gösterimin üstünden biraz zaman geçmiş mi?"""
        # (pencere açılışta saydamdan beliriyorsa o bitene kadar da beklenir: katmanlı pencereye eklemeyelim)
        return (self.window().isVisible() and self.window().windowOpacity() >= 1.0
                and self._shown_clock.isValid() and self._shown_clock.elapsed() > 400)

    def prepare_gl(self):
        """Pencere ilk kez gösterilmeden ÖNCE çağrılır: ekran kartı katmanını gizli olarak yaratır. Böylece Windows
        ana pencereyi baştan OpenGL yüzeyli açar; katman sonradan eklenince pencereyi yok edip yeniden yaratıyordu
        (açılışta bir an beyaz pencere gelip gidiyordu, ölçüldü). Katman yine pencere oturunca görünür olur."""
        from . import ufuk

        if self._gl_pending is not None or self.window().isVisible() or not ufuk.gl_available():
            return
        self._gl_pending = ufuk.make_gl_layer(self, self._paint_overlays)
        self._gl_pending.hide()                   # açıkça gizli: pencereyle birlikte gösterilmesin, ilklenmesin

    def _make_gl(self):
        from . import ufuk

        if self._gl_pending is not None:
            self._orb, self._gl_pending = self._gl_pending, None
        else:
            self._orb = ufuk.make_gl_layer(self, self._paint_overlays)
        self._orb.failed.connect(self._gl_failed)
        self._orb.cx = self._uf_cx()
        self._orb.setGeometry(self.rect())
        self._orb.lower()
        self._orb.show()

    def _try_gpu(self):
        from . import ufuk

        if not (self._uf_on and isinstance(self._orb, ufuk.Orb)):
            return
        if not self._gl_settled():
            QTimer.singleShot(300, self._try_gpu)
            return
        self._make_gl()
        self._uf_frame = None
        self.update()

    def showEvent(self, e):
        super().showEvent(e)
        if not self._shown_clock.isValid():
            self._shown_clock.start()

    def _gl_failed(self):
        """Gölgelendirici kurulamadı: aynı görünüş işlemciyle."""
        from . import ufuk

        self._gl_dead = True
        if isinstance(self._orb, QWidget):
            self._orb.hide()
            self._orb.deleteLater()
            self._orb = ufuk.Orb()
            self._uf_frame = None
            self.update()

    def ufuk_pulse(self):
        """Bir iş başarıyla bitti: ufuktaki bant bir kez kalınlaşıp söner; ışığın olduğu yerden bir şok dalgası
        yayılır ve ufuk boyunca yatay bir mercek parlaması geçer."""
        if not self._uf_on:
            return
        import math

        from . import ufuk

        self._uf_pulse_t = 0.0
        st, f = ufuk.state, self._uf_follow
        w, h = self.width(), self.height()
        if st.shape == "wave":
            x = f.theta if f is not None else w * 0.5
            pt = [x, float(ufuk.wave_y(x, w, h))]
        else:
            cx, cy, rr = ufuk.geometry(w, h, self._uf_cx(), st.shape)
            a = math.radians(f.theta if f is not None else 90.0)
            pt = [cx + rr * math.cos(a), cy - rr * math.sin(a)]
        st.wave = pt + [0.0]
        st.flare = pt + [0.0]

    def ufuk_wave(self, global_pos):
        """Verilen noktadan (dosyanın bırakıldığı yer) bir şok dalgası başlatır."""
        if not self._uf_on:
            return
        from . import ufuk

        p = self.mapFromGlobal(global_pos)
        ufuk.state.wave = [float(p.x()), float(p.y()), 0.0]

    def start_reveal(self):
        """Açılış sahnesini başlatır: ekran siyah, ufuk çizgisi soldan sağa yanar; ~%60'ında revealed yayılır."""
        from . import ufuk

        ufuk.state.reveal = 0.0
        self._uf_reveal_wait = 0.0
        self.update()

    def _uf_tick(self):
        """Ufuk karesi: ışık fareyi izler (imlecin yönü / dalgada x'i), kenara yakınlık ve hız parlamayı büyütür."""
        import math

        from . import ufuk

        dt = min(0.1, self._uf_clock.restart() / 1000.0)
        st = ufuk.state
        w, h, cx = self.width(), self.height(), self._uf_cx()
        wave = st.shape == "wave"
        f = self._uf_follow
        if f is None or f.wrap == wave:
            f = self._uf_follow = ufuk.Follower(w * 0.5 if wave else 90.0, wrap=not wave)
        if not wave:
            # salınım kenar boyunca ~50 px olsun: gezegenin yarıçapı çok büyük, 6° orada 200 px'ten fazla eder
            f.sway = min(6.0, math.degrees(50.0 / max(1.0, ufuk.geometry(w, h, cx, st.shape)[2])))
        m = self._cursor()
        # iş sürerken ışık ilerlemeyi gösterir: görünen kenarda soldan sağa, yüzde kaç bittiyse orada durur
        from ..tasks import center

        ov = center.overall()
        if ov is not None and ov >= 0:
            self._uf_prog += (ov / 100.0 - self._uf_prog) * (1.0 - math.exp(-dt / 0.4))
            if wave:
                goal = w * (0.06 + 0.88 * self._uf_prog)
            else:
                rr = ufuk.geometry(w, h, cx, st.shape)[2]
                half = min(75.0, math.degrees(math.asin(min(1.0, 0.5 * w / max(1.0, rr)))) * 0.92)
                goal = 90.0 + half - 2.0 * half * self._uf_prog
            f.step(dt, goal, 0.5, 0.0)
            self._uf_last_m = None
        elif m is None:
            self._uf_prog = 0.0
            if wave:
                f.step(dt, w * 0.5)
            elif st.shape == "planet":
                # gezegende tam tur atarsa ışık dakikanın çoğunda görünmeyen yerde kalır: görünen ufukta gidip gelir
                f.step(dt, 90.0 + 12.0 * math.sin(f._t * 0.22))
            else:
                f.step(dt, None)
            self._uf_last_m = None
        else:
            self._uf_prog = 0.0
            speed = 0.0
            if self._uf_last_m is not None and dt > 0:
                speed = math.hypot(m.x() - self._uf_last_m.x(), m.y() - self._uf_last_m.y()) / dt
            self._uf_last_m = m
            if wave:
                prox = max(0.0, 1.0 - abs(m.y() - ufuk.wave_y(m.x(), w, h)) / (0.35 * h))
                f.step(dt, m.x(), prox, speed)
            else:
                ccx, ccy, R = ufuk.geometry(w, h, cx, st.shape)
                ang = math.degrees(math.atan2(-(m.y() - ccy), m.x() - ccx))
                prox = max(0.0, 1.0 - abs(math.hypot(m.x() - ccx, m.y() - ccy) - R) / (0.5 * min(R, h)))
                f.step(dt, ang, prox, speed)
        st.theta, st.heat = f.shown(), f.heat
        if center.running():                       # iş sürerken ışık yavaşça nefes alır (ilerlemeyi gösterirken)
            amp = 0.06 if st.calm else 0.13
            st.heat = f.heat + amp * (0.5 - 0.5 * math.cos(st.t * 2.0 * math.pi / 3.6))
        # toz paralaksı: imlecin pencere ortasından kayması, yumuşatılmış (imleç yoksa ortaya döner)
        tx = max(-1.0, min(1.0, (m.x() / max(1.0, w) - 0.5) * 2.0)) if m is not None else 0.0
        ty = max(-1.0, min(1.0, (m.y() / max(1.0, h) - 0.5) * 2.0)) if m is not None else 0.0
        k = 1.0 - math.exp(-dt / 0.35)
        st.mx += (tx - st.mx) * k
        st.my += (ty - st.my) * k
        st.t += dt
        tap = self._tap
        bass = tap.bass() if (self._viz_on and tap is not None and tap.loud) else 0.0
        st.boost += (bass - st.boost) * min(1.0, dt / (0.05 if bass > st.boost else 0.18))
        # sakin mod (ayar) + şok dalgası / parlama saatleri + ışığın dosya rengine doğru kayması
        from ..settings import settings as _set

        st.calm = bool(_set.get("calm"))
        for name, life in (("wave", 2.4), ("flare", 2.2)):
            ev = getattr(st, name)
            if ev is not None:
                ev[2] += dt
                if ev[2] > life:
                    setattr(st, name, None)
        tw, tc = st.tint if st.tint is not None else ((1.0, 0.52, 0.16), (0.30, 0.55, 1.0))
        if max(abs(a - b) for a, b in zip(st.warm + st.cool, tuple(tw) + tuple(tc))) > 0.002:
            kt = 1.0 - math.exp(-dt / 0.6)
            st.warm = [a + (b - a) * kt for a, b in zip(st.warm, tw)]
            st.cool = [a + (b - a) * kt for a, b in zip(st.cool, tc)]
            kk_ = ufuk._k()                                # kutu kenarlarındaki ışık da aynı renklere geçsin
            kk_.warm[:], kk_.cool[:] = st.warm, st.cool
            kk_.warm_deep[:], kk_.cool_deep[:] = ufuk.deep_of(st.warm), ufuk.deep_of(st.cool)
        # ses görselleştirici Ufuk'ta ayrı çubuk değil: bantlar ufuk çizgisine işlenir (hızlı çıkış, yumuşak iniş)
        viz = getattr(self, "_viz", None)
        goal, amt = [0.0] * 16, 0.0
        if self._viz_on and viz is not None and viz.alpha > 0 and isinstance(self._orb, QWidget):
            lv = [max(0.0, min(1.0, float(v) * viz.gain)) for v in viz._lv]
            n = len(lv)
            goal = [sum(lv[i * n // 16:max(i * n // 16 + 1, (i + 1) * n // 16)]) / max(1, max(i * n // 16 + 1, (i + 1) * n // 16) - i * n // 16)
                    for i in range(16)]
            # çubuklar için ayarlanan seviyeler hep orta-yüksek (gerçek şarkıda ortalama 0,55): çizgi sürekli kalın
            # kalmasın diye eşik + genişletme → sakin anda ince, vuruşta belirgin şişer
            goal = [max(0.0, min(1.0, (g - 0.38) / 0.44)) ** 1.5 for g in goal]
            amt = viz.alpha
        ku, kd = 1.0 - math.exp(-dt / 0.022), 1.0 - math.exp(-dt / 0.20)
        st.spec = [v + (g - v) * (ku if g > v else kd) for v, g in zip(st.spec, goal)]
        st.audio += (amt - st.audio) * min(1.0, dt / 0.25)
        # iş bitince nabız: bant bir kez kalınlaşıp söner (hızlı yükselir, ~1 sn'de iner)
        if self._uf_pulse_t is not None:
            self._uf_pulse_t += dt
            pulse = math.exp(-self._uf_pulse_t / 0.5) * (1.0 - math.exp(-self._uf_pulse_t / 0.07))
            st.heat = min(1.2, st.heat + 0.65 * pulse)
            st.boost = max(st.boost, 0.9 * pulse)
            if self._uf_pulse_t > 3.0:
                self._uf_pulse_t = None
        # açılış sahnesi: ekran kartı katmanı gelince (ya da gelmeyecekse) çizgi ~2,2 sn'de soldan sağa yanar
        if st.reveal < 1.0:
            self._uf_reveal_wait += dt
            if isinstance(self._orb, QWidget) or not ufuk.gl_available() or self._uf_reveal_wait > 1.3:
                before = st.reveal
                st.reveal = min(1.0, st.reveal + dt / 2.2)
                if before < 0.62 <= st.reveal:
                    self.revealed.emit()
            if not isinstance(self._orb, QWidget):
                self.update()
        from PySide6.QtGui import QCursor

        gp = QCursor.pos()
        st.cursor = gp if self.window().frameGeometry().contains(gp) else None
        if isinstance(self._orb, QWidget):
            self._orb.cx = cx
            self._orb.update()
        elif self._orb is not None:
            # işlemci yedeği: seçilen akıcılık ne olursa olsun en fazla ~30 kare/sn çizer (90 kareyi işlemciyle
            # çizmek israf; ekran kartı yolu bu sınırı taşımaz)
            if self._uf_cpu_clock.isValid() and self._uf_cpu_clock.elapsed() < 31:
                st.ticked.emit()
                return
            self._uf_cpu_clock.restart()
            dpr = self.devicePixelRatioF()
            if self._uf_frame is None or self._uf_frame.width() != round(w * dpr):
                self._uf_frame = self._orb.render(w, h, dpr, st.theta, st.boost, cx)
            else:
                self._orb.paint_dynamic(self._uf_frame, w, h, dpr, st.theta, st.boost, cx)
            pts = ufuk.dust_now(w, h)
            reg = self._orb.ring_region(w, h, dpr, cx) + ufuk.dust_region(pts)
            if self._uf_dust_prev is not None:
                reg += self._uf_dust_prev
            self._uf_dust_prev = ufuk.dust_region(pts)
            self.update(reg)
        st.ticked.emit()

    def set_ufuk_shape(self, shape: str):
        from . import ufuk

        shape = shape if shape in ufuk.SHAPES else "sphere"
        if shape != ufuk.state.shape:
            ufuk.state.shape = shape
            self._uf_follow = None
            self._uf_frame = None
            self._dirty()
