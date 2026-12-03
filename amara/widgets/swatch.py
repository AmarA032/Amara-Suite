"""Renk yuvarlakları: birkaç hazır renkten biri seçilir (Shorts altyazı yazı / vurgu rengi)."""
from PySide6.QtCore import QRectF, QSize, Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QAbstractButton, QButtonGroup, QHBoxLayout, QWidget

from .. import theme


def _alpha(c: str, a: float) -> QColor:
    q = QColor(c)
    q.setAlphaF(a)
    return q


class _Dot(QAbstractButton):
    D = 26

    def __init__(self, color: str):
        super().__init__()
        self.color = color
        self.setCheckable(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFixedSize(QSize(self.D + 6, self.D + 6))
        self.setToolTip(color)
        self.setAccessibleName(color)

    def paintEvent(self, e):  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        th = theme.current()
        r = QRectF(3, 3, self.D, self.D)
        p.setPen(QPen(_alpha(th["text"], 0.25), 1))
        p.setBrush(QColor(self.color))
        p.drawEllipse(r)
        if self.isChecked():                            # seçili: dışında vurgu halkası
            p.setPen(QPen(QColor(th["accent"]), 2))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawEllipse(QRectF(1, 1, self.D + 4, self.D + 4))
        elif self.underMouse():
            p.setPen(QPen(_alpha(th["text"], 0.5), 1.5))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawEllipse(QRectF(1.5, 1.5, self.D + 3, self.D + 3))
        p.end()

    def enterEvent(self, e):  # noqa: N802
        self.update()
        super().enterEvent(e)

    def leaveEvent(self, e):  # noqa: N802
        self.update()
        super().leaveEvent(e)


class SwatchRow(QWidget):
    changed = Signal(str)

    def __init__(self, colors, value: str = ""):
        super().__init__()
        self.colors = [c.upper() for c in colors]
        lay = QHBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(4)
        self.group = QButtonGroup(self)
        self.group.setExclusive(True)
        self.dots = []
        for i, c in enumerate(self.colors):
            d = _Dot(c)
            self.group.addButton(d, i)
            lay.addWidget(d)
            self.dots.append(d)
        lay.addStretch(1)
        self.group.idClicked.connect(lambda i: self.changed.emit(self.colors[i]))
        self.set_value(value or self.colors[0])

    def value(self) -> str:
        i = self.group.checkedId()
        return self.colors[i] if i >= 0 else self.colors[0]

    def set_value(self, c: str):
        c = (c or "").upper()
        i = self.colors.index(c) if c in self.colors else 0
        self.dots[i].setChecked(True)

    # kayıtlı ayarlar (widgets/presets.py) bu ikisiyle saklar / geri yükler
    def preset_value(self) -> str:
        return self.value()

    def set_preset_value(self, v):
        old = self.value()
        self.set_value(str(v))
        if self.value() != old:
            self.changed.emit(self.value())
