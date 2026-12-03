"""İki tutamaçlı kare şeridi (GIF için aralık seçimi, yalnız fareyle).

Videonun küçük kareleri bir şerit hâlinde; seçili aralık çerçeveli, dışı hafifçe karartılmış. Tutamaçlar seçimin iki
kenarının DIŞINDA durur (telefonlardaki kırpma gibi): seçim incecik olsa da tutulabilirler. İki tutamaç üst üste
binmişse ilk sürükleme yönü hangisinin hareket edeceğine karar verir. Seçimin içinden tutunca aralık bütün olarak kayar,
dışarıya tıklayınca yakın kenar oraya gelir. Sürüklerken changed(başlangıç, bitiş, kenar), bırakınca released(...)."""
from PySide6.QtCore import QPointF, QRectF, Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import QWidget

from .. import theme

THUMBS = 12


class RangeBar(QWidget):
    changed = Signal(float, float, str)     # başlangıç, bitiş, "start" | "end" | "move"
    released = Signal(float, float)
    MIN = 0.3                               # en kısa seçim (sn)
    HANDLE = 12                             # tutamaç genişliği (px)
    PAD = 14                                # şeridin iki yanında tutamaçlara yer

    def __init__(self):
        super().__init__()
        self.setFixedHeight(58)
        self.setMouseTracking(True)
        self.dur = 0.0
        self.a, self.b = 0.0, 0.0
        self.playhead = None
        self.thumbs: list[QPixmap] = []
        self._job = None
        self._drag = None                   # "start" | "end" | "move" | "pending"
        self._x0 = 0.0
        self._grab = (0.0, 0.0)

    # ------------------------------------------------------------------ içerik
    def set_media(self, path, duration: float):
        self.dur = max(0.0, float(duration or 0))
        self.thumbs = []
        try:
            if self._job is not None and self._job.isRunning():
                self._job.cancel()
        except RuntimeError:            # önceki iş bitip silinmiş
            pass
        self._job = None
        if path and self.dur > 0:
            from .scrubber import _StripJob

            job = _StripJob(path, self.dur, THUMBS)
            job.ready.connect(self._strip)
            job.finished.connect(job.deleteLater)
            self._job = job
            job.start()
        self.update()

    def _strip(self, paths):
        self.thumbs = [QPixmap(p) if p else QPixmap() for p in paths]
        self.update()

    def value(self) -> tuple[float, float]:
        return self.a, self.b

    def set_range(self, a: float, b: float):
        """Koddan ayarlama (sinyal yok: alanlar ve önizleme döngüye girmesin)."""
        self.a, self.b = self._clamp(a, b)
        self.update()

    def set_playhead(self, sec):
        self.playhead = None if sec is None else float(sec)
        self.update()

    def _clamp(self, a, b):
        d = self.dur
        if d <= 0:
            return float(a), float(b)
        mn = min(self.MIN, d)
        a = max(0.0, min(float(a), d - mn))
        b = max(a + mn, min(float(b), d))
        return a, b

    # ------------------------------------------------------------------ geometri
    def _track(self) -> QRectF:
        return QRectF(self.PAD, 4, max(10.0, self.width() - 2 * self.PAD), self.height() - 8)

    def x_of(self, sec: float) -> float:
        tr = self._track()
        return tr.left() + (sec / self.dur * tr.width() if self.dur else 0.0)

    def sec_of(self, x: float) -> float:
        tr = self._track()
        return min(self.dur, max(0.0, (x - tr.left()) / max(1.0, tr.width()) * self.dur))

    def _hit(self, x: float) -> str:
        xs, xe = self.x_of(self.a), self.x_of(self.b)
        on_s = xs - self.HANDLE - 2 <= x <= xs + 3
        on_e = xe - 3 <= x <= xe + self.HANDLE + 2
        if on_s and on_e:
            return "pending"                # üst üste: sürükleme yönü karar verir
        if on_s:
            return "start"
        if on_e:
            return "end"
        if xs < x < xe:
            return "move"
        return "outside"

    # ------------------------------------------------------------------ fare
    def mousePressEvent(self, e):  # noqa: N802
        if e.button() != Qt.MouseButton.LeftButton or self.dur <= 0:
            return
        x = e.position().x()
        hit = self._hit(x)
        if hit == "outside":                # dışarı tıklama: yakın kenar oraya
            s = self.sec_of(x)
            if x < self.x_of(self.a):
                self.a, self.b = self._clamp(s, self.b)
                hit = "start"
            else:
                self.a, self.b = self._clamp(self.a, s)
                hit = "end"
            self.changed.emit(self.a, self.b, hit)
        self._drag, self._x0, self._grab = hit, x, (self.a, self.b)
        self.setCursor(Qt.CursorShape.ClosedHandCursor if hit == "move" else Qt.CursorShape.SizeHorCursor)
        self.update()

    def mouseMoveEvent(self, e):  # noqa: N802
        x = e.position().x()
        if self._drag is None:
            hit = self._hit(x) if self.dur > 0 else "outside"
            self.setCursor({"move": Qt.CursorShape.OpenHandCursor, "outside": Qt.CursorShape.PointingHandCursor}
                           .get(hit, Qt.CursorShape.SizeHorCursor))
            return
        if self._drag == "pending":
            if abs(x - self._x0) < 1:
                return
            self._drag = "end" if x > self._x0 else "start"
        a0, b0 = self._grab
        if self._drag == "move":
            d = (x - self._x0) / max(1.0, self._track().width()) * self.dur
            length = b0 - a0
            a = max(0.0, min(a0 + d, self.dur - length))
            self.a, self.b = a, a + length
        elif self._drag == "start":
            self.a, self.b = self._clamp(min(self.sec_of(x), b0 - min(self.MIN, self.dur)), b0)
        else:
            self.a, self.b = self._clamp(a0, max(self.sec_of(x), a0 + min(self.MIN, self.dur)))
        self.changed.emit(self.a, self.b, self._drag)
        self.update()

    def mouseReleaseEvent(self, e):  # noqa: N802
        if self._drag is None:
            return
        self._drag = None
        self.setCursor(Qt.CursorShape.ArrowCursor)
        self.released.emit(self.a, self.b)
        self.update()

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):  # noqa: N802
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        tr = self._track()
        clip = QPainterPath()
        clip.addRoundedRect(tr, 8, 8)
        p.save()
        p.setClipPath(clip)
        p.fillRect(tr, QColor(255, 255, 255, 14))
        if self.thumbs:
            cw = tr.width() / len(self.thumbs)
            for i, pm in enumerate(self.thumbs):
                if pm.isNull():
                    continue
                cell = QRectF(tr.left() + i * cw, tr.top(), cw + 0.5, tr.height())
                k = max(cell.width() / pm.width(), cell.height() / pm.height())
                sw, sh = cell.width() / k, cell.height() / k
                p.drawPixmap(cell, pm, QRectF((pm.width() - sw) / 2, (pm.height() - sh) / 2, sw, sh))
        if self.dur > 0:                    # seçim dışı karartılır
            xs, xe = self.x_of(self.a), self.x_of(self.b)
            dim = QColor(0, 0, 0, 150)
            p.fillRect(QRectF(tr.left(), tr.top(), xs - tr.left(), tr.height()), dim)
            p.fillRect(QRectF(xe, tr.top(), tr.right() - xe, tr.height()), dim)
        p.restore()
        if self.dur <= 0:
            return
        xs, xe = self.x_of(self.a), self.x_of(self.b)
        acc = QColor(th["accent"])
        ink = QColor(th.get("on_accent", "#ffffff"))
        # çerçeve: üst ve alt çizgi, iki yanda tutamaç (seçimin dışında)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(acc)
        p.drawRect(QRectF(xs, tr.top() - 1, xe - xs, 2.5))
        p.drawRect(QRectF(xs, tr.bottom() - 1.5, xe - xs, 2.5))
        for hx in (xs - self.HANDLE, xe):
            r = QRectF(hx, tr.top() - 1, self.HANDLE, tr.height() + 2)
            p.setBrush(acc)
            p.setPen(Qt.PenStyle.NoPen)
            p.drawRoundedRect(r, 4, 4)
            p.setPen(QPen(ink, 1.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            cx = r.center().x()
            p.drawLine(QPointF(cx, r.center().y() - 6), QPointF(cx, r.center().y() + 6))
        if self.playhead is not None and self.a <= self.playhead <= self.b:     # oynatılan yer
            x = self.x_of(self.playhead)
            p.setPen(QPen(QColor(255, 255, 255, 230), 2))
            p.drawLine(QPointF(x, tr.top() + 3), QPointF(x, tr.bottom() - 3))
