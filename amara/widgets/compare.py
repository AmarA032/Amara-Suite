"""Önce / sonra karşılaştırma: iki resim üst üste, ortadaki ayraç sürüklenerek hangisinin ne kadar görüneceği
seçilir (solda önce, sonra sağda). Upscaler ve Arka Plan Silici önizlemesi ile iş bitince sonuç kartı kullanır.

- Görünüm resmin kendi oranında boyutlanır (dikey videoda yanlarda kocaman siyah alan kalmaz); en fazla max_h.
- Tekerlek: imlecin olduğu yere yakınlaştırır (1×–8×); sürükleyerek gezilir; çift tık: sığdır. Ayracın yanında
  sürüklemek ayracı taşır.
- Önizleme işlenirken 'sonra' resmi parça parça gelebilir (set_after_partial) ve altta ilerleme gösterilir.
- set_working(True): görüntü vinyetle kararır, ortada dönen simge + "Önizleme hazırlanıyor… %38"; bitince
  karartma yumuşakça açılır (ne olduğu belli olsun).
- İki resmin piksel boyutu farklı olabilir: konumlar 0-1 oranla eşlenir.
"""
from PySide6.QtCore import QElapsedTimer, QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QPixmap, QRadialGradient
from PySide6.QtWidgets import QSizePolicy, QWidget

from .. import theme
from ..i18n import i18n, t

MAX_ZOOM = 8.0


def _checker_brush():
    from PySide6.QtGui import QBrush

    tile = QPixmap(16, 16)
    tile.fill(QColor(58, 58, 64))
    p = QPainter(tile)
    p.fillRect(0, 0, 8, 8, QColor(42, 42, 47))
    p.fillRect(8, 8, 8, 8, QColor(42, 42, 47))
    p.end()
    return QBrush(tile)


class CompareView(QWidget):
    def __init__(self, min_height=280, max_height=560, checker=False):
        super().__init__()
        self.min_h, self.max_h = int(min_height), int(max_height)
        self.setMinimumHeight(self.min_h)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)
        self.setFixedHeight(self.min_h)
        self.setMouseTracking(True)
        self.before = QPixmap()
        self.after = QPixmap()
        self.split = 0.5
        self.zoom = 1.0
        self.cx, self.cy = 0.5, 0.5             # görünen pencerenin merkezi (resim içinde 0-1)
        self.checker = checker                   # şeffaf alanlar dama deseni üstünde
        self.progress = None                     # 0-1: önizleme işleniyor (altta ince çizgi)
        self._drag = None                        # "split" | "pan"
        self._pan_from = None
        self.labels = ("compare.before", "compare.after")
        self.placeholder = "compare.empty"
        self.busy = False
        self._working = False                    # önizleme hazırlanıyor: vinyet + yazı
        self._work_a = 0.0                       # görünürlüğü 0-1 (yumuşak gelir / gider)
        self._spin = 0.0
        self._wclock = QElapsedTimer()
        self._wtimer = QTimer(self)
        self._wtimer.setInterval(16)
        self._wtimer.timeout.connect(self._work_tick)
        i18n.bind(self, lambda w: w.update())

    # ------------------------------------------------------------------ hazırlanıyor göstergesi
    def set_working(self, on: bool):
        self._working = bool(on)
        from ..settings import settings

        if not settings.get("animations"):       # animasyonsuz: doğrudan aç / kapa
            self._work_a = 1.0 if on else 0.0
            self._wtimer.stop()
            self.update()
            return
        if not self._wtimer.isActive():
            self._wclock.start()
            self._wtimer.start()

    def is_working(self) -> bool:
        return self._working

    def _work_tick(self):
        dt = min(0.1, self._wclock.restart() / 1000.0)
        self._spin = (self._spin + dt * 300.0) % 360.0
        goal = 1.0 if self._working else 0.0
        step = dt / (0.22 if goal > self._work_a else 0.45)     # gelirken hızlı, açılırken yavaşça
        self._work_a = min(goal, self._work_a + step) if goal > self._work_a else max(goal, self._work_a - step)
        if not self._working and self._work_a <= 0.0:
            self._wtimer.stop()
        self.update()

    # ------------------------------------------------------------------ içerik
    def set_images(self, before, after, intro: bool = False):
        """intro: sonuç anı. Görüntü camın arkasından belirir, sonra 'sonra' görüntüsü sağdan sola silerek gelir
        ve ayraç ortaya oturur; ayraç geçerken üstünden ince bir ışık kayar."""
        same_shape = self._shape() is not None
        self.before = before if isinstance(before, QPixmap) else QPixmap(str(before))
        self.after = after if isinstance(after, QPixmap) else QPixmap(str(after))
        self.busy = False
        self.progress = None
        self._intro = None
        if self._working:                       # sonuç geldi: karartma yumuşakça açılır
            self.set_working(False)
        if not same_shape:
            self.reset_view()
        self._fit_height()
        if intro and not self.before.isNull() and not self.after.isNull():
            from PySide6.QtCore import QEasingCurve, QVariantAnimation

            an = QVariantAnimation(self)
            an.setDuration(1300)
            an.setStartValue(0.0)
            an.setEndValue(1.0)
            ease = QEasingCurve(QEasingCurve.Type.InOutCubic)

            def step(v):
                v = float(v)
                self._intro = v
                w = max(0.0, min(1.0, (v - 0.25) / 0.75))           # önce belirme, sonra silme
                self.split = 1.0 - 0.5 * ease.valueForProgress(w)
                self.update()
            an.valueChanged.connect(step)
            an.finished.connect(lambda: (setattr(self, "_intro", None), setattr(self, "split", 0.5), self.update()))
            self.split = 1.0
            self._intro = 0.0
            self._intro_an = an
            an.start()
        self.update()

    def set_before(self, before, working: bool = True):
        """Yalnız kaynak: dosya yüklenince hemen (working=False) ya da önizleme başlarken ('sonra' işlendikçe gelir)."""
        self.before = before if isinstance(before, QPixmap) else QPixmap(str(before))
        self.after = QPixmap()
        self.progress = 0.0 if working else None
        self._fit_height()
        self.update()

    def set_after_partial(self, pm: QPixmap, progress: float):
        self.after = pm
        self.progress = max(0.0, min(1.0, progress))
        self.update()

    def clear(self):
        self.before, self.after = QPixmap(), QPixmap()
        self.progress = None
        self.reset_view()
        self.update()

    def set_busy(self, on: bool):
        self.busy = on
        self.update()

    def has_images(self) -> bool:
        return not self.after.isNull()

    def reset_view(self):
        self.zoom, self.cx, self.cy = 1.0, 0.5, 0.5
        self.update()

    # ------------------------------------------------------------------ boyut
    def _shape(self):
        pm = self.after if not self.after.isNull() else self.before
        return None if pm.isNull() else (pm.width(), pm.height())

    def _fit_height(self):
        s = self._shape()
        if s is None or self.width() <= 0:
            h = self.min_h
        else:
            h = int(max(self.min_h, min(self.max_h, self.width() * s[1] / max(1, s[0]))))
        if h != self.height():
            self.setFixedHeight(h)

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self._fit_height()

    def _target(self) -> QRectF:
        """Resmin ekrandaki çerçevesi (sığdırılmış, ortalı)."""
        s = self._shape()
        r = QRectF(self.rect()).adjusted(1, 1, -1, -1)
        if s is None:
            return r
        k = min(r.width() / s[0], r.height() / s[1])
        w, h = s[0] * k, s[1] * k
        return QRectF(r.center().x() - w / 2, r.center().y() - h / 2, w, h)

    def _window(self):
        """Görünen pencere, resim içinde 0-1: (x0, y0, genişlik, yükseklik)."""
        vw = vh = 1.0 / self.zoom
        x0 = max(0.0, min(1.0 - vw, self.cx - vw / 2))
        y0 = max(0.0, min(1.0 - vh, self.cy - vh / 2))
        return x0, y0, vw, vh

    def _to_image(self, pos: QPointF):
        tr = self._target()
        x0, y0, vw, vh = self._window()
        return (x0 + (pos.x() - tr.left()) / max(1.0, tr.width()) * vw,
                y0 + (pos.y() - tr.top()) / max(1.0, tr.height()) * vh)

    # ------------------------------------------------------------------ fare
    def _split_x(self) -> float:
        tr = self._target()
        return tr.left() + self.split * tr.width()

    def _set_split(self, x):
        tr = self._target()
        self.split = max(0.0, min(1.0, (x - tr.left()) / max(1.0, tr.width())))
        self.update()

    def wheelEvent(self, e):
        if not self.has_images() and self.before.isNull():
            return super().wheelEvent(e)
        steps = e.angleDelta().y() / 120.0
        if not steps:
            return
        ix, iy = self._to_image(e.position())
        old = self.zoom
        self.zoom = max(1.0, min(MAX_ZOOM, self.zoom * (1.25 ** steps)))
        if self.zoom != old:
            # imlecin altındaki nokta yerinde kalsın
            tr = self._target()
            fx = (e.position().x() - tr.left()) / max(1.0, tr.width())
            fy = (e.position().y() - tr.top()) / max(1.0, tr.height())
            vw = 1.0 / self.zoom
            self.cx = ix - fx * vw + vw / 2
            self.cy = iy - fy * vw + vw / 2
            x0, y0, vw, vh = self._window()
            self.cx, self.cy = x0 + vw / 2, y0 + vh / 2
            self.update()
            e.accept()
        else:
            e.ignore()          # sığmışken uzaklaştırma: sayfa kaysın

    def mouseDoubleClickEvent(self, e):
        self.reset_view()

    def mousePressEvent(self, e):
        if e.button() != Qt.MouseButton.LeftButton or (not self.has_images() and self.before.isNull()):
            return
        if self.has_images() and abs(e.position().x() - self._split_x()) < 16:
            self._drag = "split"
            self._set_split(e.position().x())
        elif self.zoom > 1.0:
            self._drag = "pan"
            self._pan_from = (e.position(), self.cx, self.cy)
            self.setCursor(Qt.CursorShape.ClosedHandCursor)
        elif self.has_images():
            self._drag = "split"
            self._set_split(e.position().x())

    def mouseMoveEvent(self, e):
        if self._drag == "split":
            self._set_split(e.position().x())
        elif self._drag == "pan" and self._pan_from:
            p0, cx0, cy0 = self._pan_from
            tr = self._target()
            vw = 1.0 / self.zoom
            self.cx = cx0 - (e.position().x() - p0.x()) / max(1.0, tr.width()) * vw
            self.cy = cy0 - (e.position().y() - p0.y()) / max(1.0, tr.height()) * vw
            x0, y0, vw, vh = self._window()
            self.cx, self.cy = x0 + vw / 2, y0 + vh / 2
            self.update()
        elif self.has_images() or not self.before.isNull():
            near = self.has_images() and abs(e.position().x() - self._split_x()) < 16
            self.setCursor(Qt.CursorShape.SplitHCursor if near else
                           Qt.CursorShape.OpenHandCursor if self.zoom > 1.0 else Qt.CursorShape.ArrowCursor)

    def mouseReleaseEvent(self, e):
        if self._drag == "pan":
            self.setCursor(Qt.CursorShape.OpenHandCursor)
        self._drag = None
        self._pan_from = None

    # ------------------------------------------------------------------ çizim
    def _draw(self, p, pm: QPixmap, tr: QRectF):
        x0, y0, vw, vh = self._window()
        p.drawPixmap(tr, pm, QRectF(x0 * pm.width(), y0 * pm.height(), vw * pm.width(), vh * pm.height()))

    def _paint_working(self, p, tr: QRectF, frame):
        a = self._work_a
        p.save()
        p.setClipPath(frame)
        g = QRadialGradient(tr.center(), max(tr.width(), tr.height()) * 0.72)
        g.setColorAt(0.0, QColor(0, 0, 0, int(70 * a)))
        g.setColorAt(0.6, QColor(0, 0, 0, int(120 * a)))
        g.setColorAt(1.0, QColor(0, 0, 0, int(200 * a)))
        p.fillRect(tr, g)
        p.restore()
        text = t("compare.rendering")
        if self.progress is not None and self.progress > 0.0:
            text += f"  {self.progress * 100:.0f}%"
        f = p.font()
        p.setFont(f)
        tw = p.fontMetrics().horizontalAdvance(text)
        pill = QRectF(tr.center().x() - (tw + 64) / 2, tr.center().y() - 20, tw + 64, 40)
        p.save()
        p.setOpacity(a)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(0, 0, 0, 175))
        p.drawRoundedRect(pill, 20, 20)
        c = QPointF(pill.left() + 24, pill.center().y())        # dönen yay
        p.setPen(QPen(QColor(255, 255, 255, 60), 2.2))
        p.drawEllipse(c, 8, 8)
        p.setPen(QPen(QColor(255, 255, 255), 2.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawArc(QRectF(c.x() - 8, c.y() - 8, 16, 16), int(-self._spin * 16), int(-100 * 16))
        p.setPen(QColor(255, 255, 255))
        p.drawText(QRectF(pill.left() + 40, pill.top(), pill.width() - 48, pill.height()),
                   Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft, text)
        p.restore()

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, self.zoom < 2.5)   # yakında pikseller net
        if not self.has_images() and self.before.isNull():
            frame = QPainterPath()
            frame.addRoundedRect(QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5), 10, 10)
            p.fillPath(frame, QColor(0, 0, 0, 90 if th.get("dark", True) else 25))
            p.setPen(QColor(th["muted"]))
            p.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap,
                       t("compare.working") if self.busy else t(self.placeholder))
            return
        tr = self._target()
        frame = QPainterPath()                    # yalnız resmin kendisi: etrafında siyah dolgu yok
        frame.addRoundedRect(tr, 10, 10)
        only_before = not self.has_images()
        x = tr.right() if only_before else tr.left() + self.split * tr.width()
        intro = getattr(self, "_intro", None)
        p.save()
        p.setClipPath(frame)
        if intro is not None:                   # camın arkasından belirme (ilk ~0,3 sn)
            p.setOpacity(min(1.0, intro / 0.25))
        if self.checker:
            p.fillRect(tr, _checker_brush())
        if not only_before:
            self._draw(p, self.after, tr)
        if not self.before.isNull():
            p.setClipRect(QRectF(tr.left(), tr.top(), x - tr.left(), tr.height()), Qt.ClipOperation.IntersectClip)
            self._draw(p, self.before, tr)
        p.restore()
        if intro is not None and 0.25 < intro < 1.0:   # silme çizgisinin üstünde kayan ince ışık (cam kenarı gibi)
            from PySide6.QtGui import QLinearGradient

            glow = QLinearGradient(QPointF(x - 26, 0), QPointF(x + 26, 0))
            a = int(70 * min(1.0, (1.0 - intro) / 0.25))
            glow.setColorAt(0.0, QColor(255, 255, 255, 0))
            glow.setColorAt(0.5, QColor(255, 255, 255, a))
            glow.setColorAt(1.0, QColor(255, 255, 255, 0))
            p.save()
            p.setClipPath(frame)
            p.fillRect(QRectF(x - 26, tr.top(), 52, tr.height()), glow)
            p.restore()
        if self.progress is not None and self.progress < 1.0:      # önizleme işleniyor
            p.save()
            p.setClipPath(frame)
            p.fillRect(QRectF(tr.left(), tr.bottom() - 3, tr.width(), 3), QColor(255, 255, 255, 40))
            p.fillRect(QRectF(tr.left(), tr.bottom() - 3, tr.width() * self.progress, 3), QColor(255, 255, 255, 220))
            p.restore()
        if not only_before:
            # ayraç + tutamaç
            p.setPen(QPen(QColor(255, 255, 255, 220), 2))
            p.drawLine(QPointF(x, tr.top()), QPointF(x, tr.bottom()))
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(255, 255, 255, 235))
            cy = tr.center().y()
            p.drawEllipse(QPointF(x, cy), 13, 13)
            p.setPen(QPen(QColor(20, 20, 24), 1.8, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            for d in (-1, 1):       # ‹ › okları
                p.drawLine(QPointF(x + d * 3, cy - 4), QPointF(x + d * 7, cy))
                p.drawLine(QPointF(x + d * 7, cy), QPointF(x + d * 3, cy + 4))
        # köşe etiketleri + yakınlık
        f = p.font()
        f.setPointSizeF(max(7.5, f.pointSizeF() - 1))
        p.setFont(f)
        tags = [] if only_before else [(t(self.labels[0]), "l"), (t(self.labels[1]), "r")]
        if self.zoom > 1.01:
            tags.append((f"{self.zoom * 100:.0f}%", "b"))
        for text, side in tags:
            if (side == "l" and self.split < 0.08) or (side == "r" and self.split > 0.92):
                continue
            tw = p.fontMetrics().horizontalAdvance(text) + 14
            rx = tr.left() + 8 if side == "l" else tr.right() - 8 - tw
            ry = tr.bottom() - 28 if side == "b" else tr.top() + 8
            box = QRectF(rx, ry, tw, 20)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(0, 0, 0, 150))
            p.drawRoundedRect(box, 6, 6)
            p.setPen(QColor(255, 255, 255))
            p.drawText(box, Qt.AlignmentFlag.AlignCenter, text)
        if self._work_a > 0.0:                  # hazırlanıyor: kenarlardan kararan vinyet + ortada yazı (en üstte)
            self._paint_working(p, tr, frame)
