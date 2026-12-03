"""Yazı-tura parası. Animasyon sadece fırlatma sırasında (~1.3 sn) çalışır."""
import math
import random

from PySide6.QtCore import QEasingCurve, QPointF, QRectF, Qt, QVariantAnimation, Signal
from PySide6.QtGui import QColor, QPainter, QPen, QRadialGradient
from PySide6.QtWidgets import QWidget


class Coin(QWidget):
    landed = Signal(str)  # "heads" | "tails"

    def __init__(self):
        super().__init__()
        self.setMinimumSize(260, 280)
        self.angle = 0.0      # derece; 0 = yazı, 180 = tura
        self.lift = 0.0       # 0..1 zıplama
        self.face_text = {"heads": "", "tails": ""}
        self._result = "heads"
        self._anim = QVariantAnimation(self)
        self._anim.setDuration(1300)
        self._anim.setStartValue(0.0)
        self._anim.setEndValue(1.0)
        self._anim.setEasingCurve(QEasingCurve.Type.Linear)
        self._anim.valueChanged.connect(self._step)
        self._anim.finished.connect(lambda: self.landed.emit(self._result))
        self._from = 0.0
        self._to = 0.0

    def busy(self):
        return self._anim.state() == QVariantAnimation.State.Running

    def flip(self):
        if self.busy():
            return
        self._result = random.SystemRandom().choice(["heads", "tails"])
        spins = random.randint(4, 6) * 360
        base = self.angle % 360
        target = 0 if self._result == "heads" else 180
        self._from = base
        self._to = base + spins + ((target - base) % 360)
        self._anim.start()

    def _step(self, v):
        v = float(v)
        ease = 1 - (1 - v) ** 3
        self.angle = self._from + (self._to - self._from) * ease
        self.lift = math.sin(math.pi * min(1.0, v * 1.15))
        self.update()

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        w, h = self.width(), self.height()
        r = min(w, h) * 0.32
        cy = h * 0.55 - self.lift * h * 0.22
        cx = w / 2
        # gölge
        sh = 1 - self.lift * 0.6
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(0, 0, 0, int(70 * sh)))
        p.drawEllipse(QPointF(cx, h * 0.55 + r + 18), r * 0.8 * sh, r * 0.16 * sh)
        squash = abs(math.cos(math.radians(self.angle)))
        front = math.cos(math.radians(self.angle)) >= 0
        rx, ry = r, max(2.0, r * squash)
        rim = QColor("#b8860b")
        p.setBrush(rim)
        p.drawEllipse(QPointF(cx, cy + 4 * (1 - squash) + 3), rx, ry)
        g = QRadialGradient(QPointF(cx - rx * 0.3, cy - ry * 0.4), r * 1.4)
        g.setColorAt(0, QColor("#fff3b0"))
        g.setColorAt(0.5, QColor("#f6c945") if front else QColor("#e9b73a"))
        g.setColorAt(1, QColor("#c99416"))
        p.setBrush(g)
        p.setPen(QPen(QColor("#a87808"), 2))
        p.drawEllipse(QPointF(cx, cy), rx, ry)
        if squash > 0.15:
            p.setPen(QPen(QColor(120, 80, 0, 160), 2))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawEllipse(QPointF(cx, cy), rx * 0.82, ry * 0.82)
            p.save()
            p.translate(cx, cy)
            p.scale(1, squash)
            from .. import fonts, theme

            f = fonts.make(theme.current().get("f_display", "Georgia"), r / 4.0, spacing=1.5)
            p.setFont(f)
            p.setPen(QColor(110, 70, 0))
            text = self.face_text["heads" if front else "tails"]
            p.drawText(QRectF(-rx, -r, rx * 2, r * 2), Qt.AlignmentFlag.AlignCenter, text)
            p.restore()
