"""Mini zaman çizelgesi: videonun küçük kareleri bir şerit hâlinde, üstünde konum çizgisi, yanında
'00:12 / 00:34'. Sürüklerken moved(sn), bırakınca released(sn). Kareler arka planda ffmpeg ile çıkarılır."""
import uuid
from pathlib import Path

from PySide6.QtCore import QPointF, QRectF, Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import QWidget

from .. import fmt, theme
from ..jobs import Job
from ..paths import temp_dir

THUMBS = 12


class _StripJob(Job):
    ready = Signal(list)

    def __init__(self, path, duration: float, n: int):
        super().__init__()
        self.path, self.dur, self.n = Path(path), float(duration), int(n)

    def work(self):
        d = temp_dir("strip")
        tag = uuid.uuid4().hex[:8]
        out = []
        for i in range(self.n):
            self.check()
            at = (i + 0.5) / self.n * self.dur
            dst = d / f"{tag}_{i:02d}.jpg"
            try:
                self.ffmpeg(["-ss", f"{at:.3f}", "-i", self.path, "-frames:v", "1", "-vf", "scale=-2:64", "-q:v", "5",
                             dst])
                out.append(str(dst))
            except Exception:  # noqa: BLE001  (bir kare çıkmazsa şeritte boşluk kalır)
                out.append("")
        self.ready.emit(out)
        return "", ""


class Scrubber(QWidget):
    moved = Signal(float)
    released = Signal(float)
    LABEL_W = 118

    def __init__(self):
        super().__init__()
        self.setFixedHeight(46)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.dur = 0.0
        self.sec = 0.0
        self.thumbs: list[QPixmap] = []
        self._job = None
        self._drag = False

    # ------------------------------------------------------------------ içerik
    def set_media(self, path, duration: float, at: float | None = None):
        self.dur = max(0.0, float(duration or 0))
        self.sec = min(self.dur, max(0.0, at if at is not None else self.dur * 0.1))
        self.thumbs = []
        try:
            if self._job is not None and self._job.isRunning():
                self._job.cancel()
        except RuntimeError:        # önceki şerit işi bitip silinmiş (deleteLater): ikinci sonuçta hata veriyordu
            pass
        if path and self.dur > 0:
            job = _StripJob(path, self.dur, THUMBS)
            job.ready.connect(self._strip)
            job.finished.connect(job.deleteLater)
            self._job = job
            job.start()
        self.update()

    def _strip(self, paths):
        self.thumbs = [QPixmap(p) if p else QPixmap() for p in paths]
        self.update()

    def value(self) -> float:
        return self.sec

    def set_value(self, sec: float):
        self.sec = min(self.dur, max(0.0, float(sec)))
        self.update()

    # ------------------------------------------------------------------ fare
    def _track(self) -> QRectF:
        return QRectF(0.5, 3.5, max(10.0, self.width() - self.LABEL_W - 12), self.height() - 7)

    def _at(self, x: float) -> float:
        tr = self._track()
        return min(self.dur, max(0.0, (x - tr.left()) / max(1.0, tr.width()) * self.dur))

    def mousePressEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton and self.dur > 0:
            self._drag = True
            self.sec = self._at(e.position().x())
            self.update()
            self.moved.emit(self.sec)

    def mouseMoveEvent(self, e):
        if self._drag:
            self.sec = self._at(e.position().x())
            self.update()
            self.moved.emit(self.sec)

    def mouseReleaseEvent(self, e):
        if self._drag:
            self._drag = False
            self.released.emit(self.sec)

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        tr = self._track()
        path = QPainterPath()
        path.addRoundedRect(tr, 8, 8)
        p.save()
        p.setClipPath(path)
        p.fillRect(tr, QColor(255, 255, 255, 14))
        if self.thumbs:
            cw = tr.width() / len(self.thumbs)
            for i, pm in enumerate(self.thumbs):
                if pm.isNull():
                    continue
                cell = QRectF(tr.left() + i * cw, tr.top(), cw + 0.5, tr.height())
                k = max(cell.width() / pm.width(), cell.height() / pm.height())        # hücreyi doldur, taşanı kırp
                sw, sh = cell.width() / k, cell.height() / k
                p.drawPixmap(cell, pm, QRectF((pm.width() - sw) / 2, (pm.height() - sh) / 2, sw, sh))
            p.fillRect(tr, QColor(0, 0, 0, 70))
        x = tr.left() + (self.sec / self.dur * tr.width() if self.dur else 0.0)
        p.fillRect(QRectF(tr.left(), tr.top(), x - tr.left(), tr.height()), QColor(255, 255, 255, 26))
        p.restore()
        p.setPen(QPen(QColor(255, 255, 255, 60), 1))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawPath(path)
        # konum çizgisi + tutamaç
        p.setPen(QPen(QColor(255, 255, 255), 2))
        p.drawLine(QPointF(x, tr.top() - 2), QPointF(x, tr.bottom() + 2))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(255, 255, 255))
        p.drawEllipse(QPointF(x, tr.top() - 1), 4, 4)
        # süre
        p.setPen(QColor(th["text"]))
        lab = QRectF(tr.right() + 12, 0, self.LABEL_W, self.height())
        p.drawText(lab, Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignLeft,
                   f"{fmt.clock(self.sec)} / {fmt.clock(self.dur)}")
