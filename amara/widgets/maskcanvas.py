"""Magic Eraser için fırça maskesi tuvali: fotoğrafın üstüne silinecek alanı boya, geri al, temizle."""
from PySide6.QtCore import QPointF, QRectF, Qt, Signal
from PySide6.QtGui import QColor, QImage, QPainter, QPen, QPixmap
from PySide6.QtWidgets import QWidget

from .. import theme
from ..i18n import t


class MaskCanvas(QWidget):
    """Fotoğraf üstünde yarı saydam fırçayla maske çizer; maskeyi orijinal fotoğraf çözünürlüğünde dışa verir."""

    changed = Signal()

    def __init__(self, min_h: int = 340, max_h: int = 560):
        super().__init__()
        self.setMinimumHeight(min_h)
        self.setMaximumHeight(max_h)
        self.setMouseTracking(True)
        self._img: QImage | None = None
        self._mask: QImage | None = None
        self._overlay: QPixmap | None = None
        self._undo: list[QImage] = []
        self._brush = 36                     # ekran px cinsinden yarıçapın 2 katı (çap)
        self._erase_mode = False
        self._drawing = False
        self._last: QPointF | None = None
        self._hover: QPointF | None = None
        self._rect = QRectF()
        self._dirty = False

    def set_brush(self, px: int):
        self._brush = max(6, min(180, int(px)))
        self.update()

    def set_erase_mode(self, on: bool):
        self._erase_mode = bool(on)
        self.update()

    def set_image(self, path_or_img):
        if path_or_img is None:
            self._img = self._mask = self._overlay = None
            self._undo.clear()
            self._dirty = False
            self.changed.emit()
            self.update()
            return
        if isinstance(path_or_img, QImage):
            im = path_or_img.convertToFormat(QImage.Format.Format_ARGB32)
        else:
            from PIL import Image, ImageOps

            pil = ImageOps.exif_transpose(Image.open(path_or_img)).convert("RGBA")
            data = pil.tobytes("raw", "RGBA")
            im = QImage(data, pil.width, pil.height, pil.width * 4, QImage.Format.Format_RGBA8888).copy()
        self._img = im
        self._mask = QImage(im.width(), im.height(), QImage.Format.Format_Alpha8)
        self._mask.fill(0)
        self._overlay = None
        self._undo.clear()
        self._dirty = True
        self.changed.emit()
        self.update()

    def clear_mask(self):
        if self._mask is None or not self.has_mask():
            return
        self._push_undo()
        self._mask.fill(0)
        self._dirty = True
        self.changed.emit()
        self.update()

    def undo(self):
        if not self._undo or self._mask is None:
            return
        self._mask = self._undo.pop()
        self._dirty = True
        self.changed.emit()
        self.update()

    def can_undo(self) -> bool:
        return bool(self._undo)

    def has_mask(self) -> bool:
        if self._mask is None:
            return False
        return any(bytes(self._mask.constBits()))

    def mask_pil(self):
        """Orijinal fotoğraf boyutunda PIL 'L' maske (255 = silinecek bölge)."""
        from PIL import Image

        if self._mask is None:
            return None
        w, h = self._mask.width(), self._mask.height()
        bpl = self._mask.bytesPerLine()
        raw = bytes(self._mask.constBits())
        return Image.frombytes("L", (w, h), raw, "raw", "L", bpl, 1).copy()

    def _push_undo(self):
        if self._mask is None:
            return
        self._undo.append(self._mask.copy())
        if len(self._undo) > 25:
            self._undo.pop(0)

    def _img_rect(self) -> QRectF:
        if self._img is None or self._img.isNull():
            return QRectF()
        w, h = self.width() - 16, self.height() - 16
        if w <= 4 or h <= 4:
            return QRectF()
        iw, ih = self._img.width(), self._img.height()
        s = min(w / iw, h / ih)
        rw, rh = iw * s, ih * s
        return QRectF((self.width() - rw) / 2, (self.height() - rh) / 2, rw, rh)

    def _to_img(self, pt: QPointF) -> QPointF:
        r = self._rect
        if r.width() <= 0 or r.height() <= 0 or self._img is None:
            return QPointF(0, 0)
        x = (pt.x() - r.left()) * self._img.width() / r.width()
        y = (pt.y() - r.top()) * self._img.height() / r.height()
        return QPointF(x, y)

    def _stroke(self, a: QPointF, b: QPointF):
        if self._mask is None or self._rect.width() <= 0:
            return
        scale = self._img.width() / self._rect.width()
        width = max(2.0, self._brush * scale)
        p = QPainter(self._mask)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        if self._erase_mode:
            p.setCompositionMode(QPainter.CompositionMode.CompositionMode_Clear)
            col = Qt.GlobalColor.transparent
        else:
            col = QColor(255, 255, 255, 255)
        pen = QPen(col, width, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
        p.setPen(pen)
        p.drawLine(self._to_img(a), self._to_img(b))
        p.end()
        self._dirty = True
        self.update()

    def _build_overlay(self):
        if self._mask is None:
            self._overlay = None
            return
        col = QColor(theme.current()["accent"])
        # Ufuk modunda vurgu beyaz: maske açık fotoğraflarda da kolayca seçilsin diye sıcak mercan tonu kullan
        if col.red() > 220 and col.green() > 220 and col.blue() > 220:
            col = QColor("#ff5252")
        ov = QImage(self._mask.size(), QImage.Format.Format_ARGB32_Premultiplied)
        ov.fill(Qt.GlobalColor.transparent)
        p = QPainter(ov)
        p.drawImage(0, 0, self._mask)
        p.setCompositionMode(QPainter.CompositionMode.CompositionMode_SourceIn)
        col.setAlpha(135)
        p.fillRect(ov.rect(), col)
        p.end()
        self._overlay = QPixmap.fromImage(ov)
        self._dirty = False

    # ------------------------------------------------------------------ fare
    def mousePressEvent(self, e):
        if self._img is None:
            return
        if e.button() in (Qt.MouseButton.LeftButton, Qt.MouseButton.RightButton):
            self._rect = self._img_rect()
            if not self._rect.contains(e.position()):
                return
            self._push_undo()
            self._drawing = True
            self._prev_erase = self._erase_mode
            if e.button() == Qt.MouseButton.RightButton:
                self._erase_mode = True
            self._last = e.position()
            self._stroke(self._last, self._last + QPointF(0.1, 0.1))
            self.changed.emit()

    def mouseMoveEvent(self, e):
        self._hover = e.position()
        if self._drawing and self._last is not None:
            self._stroke(self._last, e.position())
            self._last = e.position()
        else:
            self.update()

    def mouseReleaseEvent(self, e):
        if self._drawing:
            self._drawing = False
            self._last = None
            self._erase_mode = getattr(self, "_prev_erase", self._erase_mode)
            self.changed.emit()

    def leaveEvent(self, e):
        self._hover = None
        self.update()

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        th = theme.current()
        bg = QColor(th["bg"])
        p.setPen(QPen(QColor(th["border"]), 1))
        p.setBrush(bg)
        p.drawRoundedRect(QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5), 10, 10)
        if self._img is None:
            p.setPen(QColor(th["muted"]))
            p.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter, t("er.canvas_hint"))
            return
        self._rect = self._img_rect()
        p.drawImage(self._rect, self._img)
        if self._dirty or self._overlay is None:
            self._build_overlay()
        if self._overlay is not None:
            p.drawPixmap(self._rect, self._overlay, QRectF(self._overlay.rect()))
        # fırça halkası
        if self._hover is not None and self._rect.contains(self._hover):
            r = self._brush / 2.0
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.setPen(QPen(QColor(0, 0, 0, 170), 2.4))
            p.drawEllipse(self._hover, r, r)
            ring = QColor("#ffffff") if not self._erase_mode else QColor("#60a5fa")
            p.setPen(QPen(ring, 1.3))
            p.drawEllipse(self._hover, r, r)
        p.end()
