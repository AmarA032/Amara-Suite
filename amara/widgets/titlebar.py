"""Görünmez üst şerit + küçült / büyüt / kapat düğmeleri (çerçevesiz pencere, winframe.py).

Şerit arka plan çizmez: uygulamanın zemini (Backdrop) en üste kadar görünür, ayrı bir bar gibi durmaz. Düğmeler
uygulamanın ince çizgi stilinde; tıklama alanı Windows ölçüsünde (46×36). Windows'ta büyüt düğmesinin üzerine gelme /
basma durumu yerli mesajlardan gelir (Snap Layouts için o bölge HTMAXBUTTON), bu yüzden set_hover / set_pressed var.
"""
from PySide6.QtCore import QPointF, QRectF, QSize, Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QAbstractButton, QHBoxLayout, QWidget

from .. import theme
from ..i18n import i18n, t

CLOSE_RED = "#e81123"
CLOSE_DOWN = "#c42b1c"
KINDS = ("min", "max", "close")
TIPS = {"min": "win.minimize", "max": "win.maximize", "close": "win.close"}


class CaptionButton(QAbstractButton):
    W, H = 46, 36

    def __init__(self, kind: str, parent=None):
        super().__init__(parent)
        self.kind = kind
        self.maximized = False
        self.active = True
        self.ext_hover = False          # Windows: imleç büyüt düğmesinde (yerli mesajdan)
        self.ext_down = False
        self.setFixedSize(self.W, self.H)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.setAttribute(Qt.WidgetAttribute.WA_Hover, True)

    def sizeHint(self):
        return QSize(self.W, self.H)

    def enterEvent(self, e):
        super().enterEvent(e)
        self.update()

    def leaveEvent(self, e):
        super().leaveEvent(e)
        self.update()

    def paintEvent(self, e):
        th = theme.current()
        hover = self.underMouse() or self.ext_hover
        down = self.isDown() or self.ext_down
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        ink = QColor(th["text"])
        if self.kind == "close" and (hover or down):
            p.fillRect(self.rect(), QColor(CLOSE_DOWN if down else CLOSE_RED))
            ink = QColor("#ffffff")
        elif hover or down:
            fill = QColor(th["text"])
            fill.setAlpha(36 if down else 20)
            p.fillRect(self.rect(), fill)
        if not self.active and not (hover or down):
            ink.setAlphaF(0.45)
        pen = QPen(ink, 1.0)
        pen.setCosmetic(True)               # her DPI'da tek fiziksel piksel: keskin çizgi
        p.setPen(pen)
        p.setBrush(Qt.BrushStyle.NoBrush)
        cx, cy, s = self.width() / 2, self.height() / 2, 5.0
        if self.kind == "min":
            p.drawLine(QPointF(cx - s, cy), QPointF(cx + s, cy))
        elif self.kind == "close":
            p.drawLine(QPointF(cx - s, cy - s), QPointF(cx + s, cy + s))
            p.drawLine(QPointF(cx - s, cy + s), QPointF(cx + s, cy - s))
        elif self.maximized:                # geri al: önde kare, arkada kenarı görünen ikinci kare
            p.drawRoundedRect(QRectF(cx - s, cy - s + 2, 8, 8), 1.2, 1.2)
            p.drawLine(QPointF(cx - s + 2, cy - s), QPointF(cx + s - 1, cy - s))
            p.drawLine(QPointF(cx + s, cy - s + 1), QPointF(cx + s, cy + s - 2))
        else:
            p.drawRoundedRect(QRectF(cx - s, cy - s, 2 * s, 2 * s), 1.5, 1.5)
        p.end()


class TitleStrip(QWidget):
    """Pencerenin üstünde 36 px görünmez şerit; düğmeler sonda (RTL'de düzen aynalanır, düğmeler sola geçer)."""

    HEIGHT = 36
    command = Signal(str)               # "min" | "max" | "close"

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setFixedHeight(self.HEIGHT)
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(0)
        lay.addStretch(1)
        self._buttons = {}
        for kind in KINDS:
            b = CaptionButton(kind, self)
            b.clicked.connect(lambda _=False, k=kind: self.command.emit(k))
            lay.addWidget(b)
            self._buttons[kind] = b
        i18n.bind(self, lambda w: w._retext())

    def _retext(self):
        for kind, b in self._buttons.items():
            key = "win.restore" if kind == "max" and b.maximized else TIPS[kind]
            b.setToolTip(t(key))
            b.setAccessibleName(t(key))

    def button(self, kind: str) -> CaptionButton:
        return self._buttons[kind]

    def button_at(self, pos) -> str | None:
        for kind, b in self._buttons.items():
            if b.geometry().contains(pos):
                return kind
        return None

    def buttons_width(self) -> int:
        return sum(b.width() for b in self._buttons.values())

    def set_maximized(self, on: bool) -> None:
        b = self._buttons["max"]
        if b.maximized != on:
            b.maximized = on
            self._retext()
            b.update()

    def set_active(self, on: bool) -> None:
        for b in self._buttons.values():
            if b.active != on:
                b.active = on
                b.update()

    def set_hover(self, kind: str | None) -> None:
        for k, b in self._buttons.items():
            if b.ext_hover != (k == kind):
                b.ext_hover = k == kind
                b.update()

    def set_pressed(self, kind: str | None) -> None:
        for k, b in self._buttons.items():
            if b.ext_down != (k == kind):
                b.ext_down = k == kind
                b.update()
