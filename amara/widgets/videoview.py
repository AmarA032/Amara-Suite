"""Yerel pencere açmayan video önizlemesi.

QVideoWidget kendi yerel penceresini açar; kaydırma alanının içinde olunca Qt, penceredeki bütün widget'ları da yerel
pencereye çevirir. Bu, Ufuk modunun ekran kartı katmanını bozuyordu (arka plan düz griye dönüyor, video kaldırılsa da
geri gelmiyordu) ve pencereye bırakılan dosyaların alınmasını engelliyordu. Burada kareler QVideoSink'ten alınıp
sıradan bir widget'a çizilir: yerel pencere yok, üstüne dosya bırakılabilir, sayfa geçişinde solabilir.

Kareyi resme çevirmek büyük videolarda pahalı (2560×1440'ta ~16 ms): arka plan işçisinde yapılır ve orada ekrandaki
boyuta küçültülür; arayüz yalnız hazır resmi çizer. İşçi meşgulken gelen kareler atlanır, hep en yenisi gösterilir.
"""
from PySide6.QtCore import QRectF, QSize, Qt, QThreadPool, Signal
from PySide6.QtGui import QColor, QImage, QPainter, QPainterPath
from PySide6.QtWidgets import QWidget


class VideoView(QWidget):
    _ready = Signal(QImage, int)

    def __init__(self, parent=None, radius: float = 10.0):
        super().__init__(parent)
        from PySide6.QtMultimedia import QVideoSink

        self.radius = radius
        self.sink = QVideoSink(self)
        self.sink.videoFrameChanged.connect(self._on_frame)
        self._ready.connect(self._show)
        self._next = None           # işçi meşgulken gelen en yeni kare
        self._busy = False
        self._img = None            # ekranda duran kare (ekran boyutuna küçültülmüş)
        self._gen = 0               # clear() sonrası yolda kalan eski kareler gösterilmesin
        self._target = QSize(1, 1)
        self._pool = QThreadPool.globalInstance()

    def _on_frame(self, frame):
        if not frame.isValid():
            self.clear()
            return
        if self._busy:
            self._next = frame
            return
        self._start(frame)

    def _start(self, frame):
        self._busy = True
        gen, target = self._gen, QSize(self._target)
        emit = self._ready.emit

        def work():
            img = frame.toImage()
            if not img.isNull() and (img.width() > target.width() or img.height() > target.height()):
                img = img.scaled(target, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)
            try:
                emit(img, gen)
            except RuntimeError:    # sayfa bu arada kapandı
                pass
        self._pool.start(work)

    def _show(self, img, gen):
        self._busy = False
        if gen == self._gen and not img.isNull():
            self._img = img
            self.update()
        nxt, self._next = self._next, None
        if nxt is not None and self.isVisible():
            self._start(nxt)

    def clear(self):
        self._gen += 1
        self._next = None
        if self._img is not None:
            self._img = None
            self.update()

    def has_frame(self) -> bool:
        return self._img is not None

    def resizeEvent(self, e):
        super().resizeEvent(e)
        dpr = self.devicePixelRatioF()
        self._target = QSize(max(1, round(self.width() * dpr)), max(1, round(self.height() * dpr)))

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        r = QRectF(self.rect())
        path = QPainterPath()
        path.addRoundedRect(r, self.radius, self.radius)
        p.fillPath(path, QColor(0, 0, 0))
        img = self._img
        if img is None or img.width() < 1 or img.height() < 1:
            return
        k = min(r.width() / img.width(), r.height() / img.height())
        w, h = img.width() * k, img.height() * k
        p.setClipPath(path)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.drawImage(QRectF(r.center().x() - w / 2, r.center().y() - h / 2, w, h), img)
