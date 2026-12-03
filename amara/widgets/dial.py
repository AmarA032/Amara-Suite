"""Pomodoro halkası. Saniyede bir güncellenir, başka zaman çizilmez."""
from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QWidget

from .. import fmt, theme
from .. import fonts


class Dial(QWidget):
    def __init__(self):
        super().__init__()
        self.setMinimumSize(260, 260)
        self.total, self.left = 1500, 1500
        self.color = "#ff5a6e"
        self.caption = ""
        from .numroll import Roller

        self.roll = Roller(self, 420)           # değişen hane yuvarlanır (24:59 → 24:58)
        self.roll.old = self.roll.new = fmt.clock(self.left)

    def set_time(self, total, left):
        self.total, self.left = max(1, total), max(0, left)
        self.roll.set(fmt.clock(self.left))
        self.update()

    def set_mode(self, color, caption):
        self.color, self.caption = color, caption
        self.update()

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        side = min(self.width(), self.height()) - 20
        r = QRectF((self.width() - side) / 2, (self.height() - side) / 2, side, side)
        track = QColor(th["text"])
        track.setAlphaF(0.08)
        p.setPen(QPen(track, 3))
        p.drawEllipse(r)
        frac = self.left / self.total
        p.setPen(QPen(QColor(self.color), 3, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.drawArc(r, 90 * 16, int(frac * 360 * 16))
        self.roll.paint(p, r, Qt.AlignmentFlag.AlignCenter, fonts.make(fonts.light(), side / 7.5), QColor(th["text"]))
        p.setFont(fonts.make(th.get("f_label", "Segoe UI"), max(8.0, side / 28), spacing=3))
        p.setPen(QColor(self.color))
        cap = QRectF(r.left(), r.center().y() + side * 0.12, r.width(), side * 0.12)
        p.drawText(cap, Qt.AlignmentFlag.AlignHCenter | Qt.AlignmentFlag.AlignTop, fonts.up(self.caption))
