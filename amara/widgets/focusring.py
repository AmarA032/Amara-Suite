"""Klavye odağı: Tab / Shift+Tab ile gezerken odaklanan öğenin çevresinde ufuk çizgisi (Ufuk kapalıysa vurgu
renginde ince bir çerçeve). Öğeden öğeye kayarak geçer; fareyle odak değişince söner. Tıklamaları geçirir."""
import math

from PySide6.QtCore import QElapsedTimer, QPoint, QRectF, Qt, QTimer
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QApplication, QWidget

from .. import frames, theme
from ..settings import settings

GLIDE_MS = 190
PAD = 4.0


def _ease(t: float) -> float:
    return 1.0 - (1.0 - t) ** 3


class FocusRing(QWidget):
    def __init__(self, win):
        super().__init__(win)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self._win = win
        self._target = None
        self._kb = False
        self._from = self._to = self._cur = QRectF()
        self._a = 0.0                      # görünürlük (söner / belirir)
        self._fade = 1.0                   # hedef görünürlük
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._last = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 16)
        QApplication.instance().focusChanged.connect(self._focus)
        self.hide()

    def keyboard(self):
        """Ana pencere çağırır: sıradaki odak değişimi klavyeden (Tab / Shift+Tab / kısayol)."""
        self._kb = True

    @staticmethod
    def _radius(w) -> float:
        return 12.0 if w.height() >= 30 else 9.0

    def _rect_of(self, w) -> QRectF:
        p = w.mapTo(self._win, QPoint(0, 0))
        return QRectF(p.x(), p.y(), w.width(), w.height()).adjusted(-PAD, -PAD, PAD, PAD)

    def _focus(self, old, new):
        kb, self._kb = self._kb, False
        if new is None or not kb or new.window() is not self._win or new is self:
            self._target = None
            self._fade = 0.0                # fareyle odak değişti / pencere dışı: söner
            if self.isVisible() and not self._timer.isActive():
                self._start_timer()
            return
        r = self._rect_of(new)
        anim = bool(settings.get("animations"))
        self._from = self._cur if (self._target is not None and self._a > 0.05 and anim) else r
        self._to = r
        self._target = new
        self._fade = 1.0
        if not anim:
            self._a, self._cur = 1.0, r
        self._clock.restart()
        self.setGeometry(self._win.rect())
        self.show()
        self.raise_()
        self._start_timer()

    def _start_timer(self):
        self._last.restart()
        self._timer.start()

    def _tick(self):
        dt = min(0.1, self._last.restart() / 1000.0)
        self._t += dt
        tg = self._target
        if tg is not None:
            try:
                if not tg.isVisible():
                    self._target, self._fade = None, 0.0
                else:
                    self._to = self._rect_of(tg)          # kaydırınca / sayfa kayarken peşinden gider
            except RuntimeError:
                self._target, self._fade = None, 0.0
        k = _ease(min(1.0, self._clock.elapsed() / GLIDE_MS)) if self._clock.isValid() else 1.0
        f, to = self._from, self._to
        self._cur = QRectF(f.x() + (to.x() - f.x()) * k, f.y() + (to.y() - f.y()) * k,
                           f.width() + (to.width() - f.width()) * k, f.height() + (to.height() - f.height()) * k)
        self._a += (self._fade - self._a) * min(1.0, dt / 0.09)
        if self._fade == 0.0 and self._a < 0.02:
            self._a = 0.0
            self._timer.stop()
            self.hide()
            return
        self.update()

    def paintEvent(self, e):
        if self._cur.isNull() or self._a <= 0.0:
            return
        from . import ufuk

        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setOpacity(self._a)
        rad = self._radius(self._target) if self._target is not None else 10.0
        if ufuk.state.on:
            # ışık alt kenarda, hafifçe sağa-sola salınır; parlaklık hafif nabız atar (canlı ama sakin)
            theta = -90.0 + 22.0 * math.sin(self._t * 0.9)
            heat = 0.60 + 0.05 * math.sin(self._t * 2.1)
            ufuk.paint_rim(p, self._cur, rad, theta=theta, boost=0.0, heat=heat)
        else:
            col = QColor(theme.current()["accent"])
            col.setAlpha(220)
            p.setPen(QPen(col, 1.6))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawRoundedRect(self._cur.adjusted(0.8, 0.8, -0.8, -0.8), rad, rad)
        p.end()
