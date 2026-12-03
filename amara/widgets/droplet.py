"""Sürüklenen dosya damlası: pencerenin üstünde dosya sürüklenirken imleci (hafif gecikmeyle, hıza göre uzayarak)
takip eden küçük cam damla; içinde dosyanın küçük resmi. Ufuk ekran kartıyla çiziliyorsa arkasındaki ufku da büker
(ufuk.state.drop → gölgelendirici). Bırakınca bırakılan noktaya küçülerek erir; bırakmadan çıkınca söner."""
import math

from PySide6.QtCore import QElapsedTimer, QPointF, QRect, QRectF, Qt, QTimer
from PySide6.QtGui import QPainter, QPixmap
from PySide6.QtWidgets import QWidget

from .. import frames
from ..settings import settings

R = 30.0            # damlanın yarıçapı (px)


class Droplet(QWidget):
    def __init__(self, win):
        super().__init__(win)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self._win = win
        self._goal = self._cur = QPointF()
        self._vel = QPointF()
        self._r = 0.0                  # boyut çarpanı (0 yok … 1 tam)
        self._a = 0.0                  # görünürlük
        self._mode = "idle"            # follow | drop | leave | idle
        self._pix = None
        self._path = None
        self._last = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 16)
        self._dirty = QRect()
        self.hide()

    # ---------------------------------------------------------------- ana pencereden
    def track(self, pos: QPointF, mime):
        if not settings.get("animations"):
            return
        if self._mode in ("idle", "leave", "drop"):
            if self._mode != "leave":
                self._cur = QPointF(pos)
                self._vel = QPointF()
            urls = mime.urls() if mime is not None and mime.hasUrls() else []
            path = urls[0].toLocalFile() if urls else ""
            if path and path != self._path:
                self._path, self._pix = path, None
                from .. import thumbs

                thumbs.request(path, self._thumb)
            self._mode = "follow"
            self.setGeometry(self._win.rect())
            self.show()
            self.raise_()
            self._last.restart()
            self._timer.start()
        self._goal = QPointF(pos)

    def _thumb(self, path, res):
        if path == self._path and res:
            pm = QPixmap(str(res))
            self._pix = pm if not pm.isNull() else None

    def leave(self):
        if self._mode == "follow":
            self._mode = "leave"

    def dropped(self):
        if self._mode in ("follow", "leave"):
            self._mode = "drop"

    # ---------------------------------------------------------------- akış
    def _tick(self):
        from . import ufuk

        dt = min(0.05, self._last.restart() / 1000.0) or 1 / 60
        prev = QPointF(self._cur)
        if self._mode != "drop":
            k = min(1.0, dt / 0.055)                      # hafif gecikmeyle takip (sıvı gibi)
            self._cur += (self._goal - self._cur) * k
        v = (self._cur - prev) / dt
        self._vel += (v - self._vel) * min(1.0, dt / 0.06)
        if self._mode == "follow":
            self._r += (1.0 - self._r) * min(1.0, dt / 0.10)
            self._a += (1.0 - self._a) * min(1.0, dt / 0.08)
        elif self._mode == "leave":
            self._a += (0.0 - self._a) * min(1.0, dt / 0.09)
        elif self._mode == "drop":                        # bırakılan noktaya küçülerek erir
            self._r = max(0.0, self._r - dt / 0.24)
        if self._a < 0.01 or self._r < 0.01:
            self._mode = "idle"
            self._a = self._r = 0.0
            self._timer.stop()
            ufuk.state.drop = None
            self.hide()
            return
        bd = getattr(self._win, "backdrop", None)
        if bd is not None:
            c = bd.mapFrom(self._win, self._cur.toPoint())
            ufuk.state.drop = (float(c.x()), float(c.y()), R * self._r, self._a)
        r = int(R * 1.6) + 6                              # yalnız damlanın çevresi yenilenir
        now = QRect(int(self._cur.x()) - r, int(self._cur.y()) - r, 2 * r, 2 * r)
        self.update(now.united(self._dirty))
        self._dirty = now

    def paintEvent(self, e):
        if self._a <= 0.0 or self._r <= 0.0:
            return
        from .glassknob import paint_bead

        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setOpacity(self._a)
        sp = math.hypot(self._vel.x(), self._vel.y())
        st = min(0.28, sp / 3200.0)                       # hızlı sürüklerken harekete doğru uzar
        ang = math.degrees(math.atan2(self._vel.y(), self._vel.x())) if sp > 1 else 0.0
        p.translate(self._cur)
        p.rotate(ang)
        rx, ry = R * self._r * (1 + st), R * self._r * (1 - 0.55 * st)
        pix = self._pix

        def inside(pp):                                   # dosyanın küçük resmi damlayı doldurur (biraz büyütülmüş)
            if pix is None:
                return
            pp.save()
            pp.rotate(-ang)
            s = max(2 * rx / pix.width(), 2 * ry / pix.height()) * 1.15
            w, h = pix.width() * s, pix.height() * s
            pp.setOpacity(pp.opacity() * 0.9)
            pp.drawPixmap(QRectF(-w / 2, -h / 2, w, h), pix, QRectF(pix.rect()))
            pp.restore()
        paint_bead(p, QPointF(0, 0), rx, ry, 1.0, inside)
        p.end()
