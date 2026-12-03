"""Kendini yazan başlık (Manim'in 'Write' animasyonu): harflerin önce kontürü sırayla çizilir, sonra içleri dolar,
kontür söner. Ana ekrandaki soru ve karşılama penceresinin başlığında, oturum başına bir kez.

Her harf kendi yolu (QPainterPath.addText); kontür kesik çizgi deseninin kaydırılmasıyla 'çekilir' (yolun baştan
şu kadarı). Harfler soldan sağa küçük gecikmelerle başlar (Manim'deki lag_ratio). Sonda yazının kendi çizimine
(etiketin drawText'i) kısa bir geçişle devreder: bittiğinde görünen, etiketin normal hâliyle birebir. Tek satır
değilse, sağdan sola bir yazıysa ya da animasyonlar kapalıysa düz görünür."""
import re

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import QColor, QFontMetricsF, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import QLabel

from ..settings import settings

_RTL = re.compile("[֐-ࣿיִ-﷿ﹰ-﻿]")
MS = 1500
LAG = 0.55              # son harf toplam sürenin bu kadarında başlar
GLYPH = 0.45            # her harfin kendi süresi (toplamın payı)


def _smooth(a: float, b: float, t: float) -> float:
    x = max(0.0, min(1.0, (t - a) / (b - a))) if b > a else (1.0 if t >= b else 0.0)
    return x * x * (3 - 2 * x)


def _ease(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


POLL_MS = 50
WAIT_MAX = 9000         # açılış sahnesi en geç ~6 sn'de biter; görünmeyi bundan uzun beklerse yazmadan düz gösterir


class WriteLabel(QLabel):
    """delay_ms: yazı GÖRÜNÜR olduktan (pencere / sahne / sayfa geçişi açıldıktan) sonra ne kadar beklenip başlanacağı.
    O ana kadar yer boş durur: düz metin önce belirip sonra silinip yazılmasın."""

    def __init__(self, text: str = "", auto: bool = True, delay_ms: int = 140):
        super().__init__(text)
        self.k = 1.0
        self._auto, self._delay = auto, int(delay_ms)
        self._played = False
        self._armed = False
        self._glyphs = []
        self._tw = None
        self._poll = None
        self._waited = 0

    def showEvent(self, e):  # noqa: N802
        super().showEvent(e)
        if self._auto and not self._played and settings.get("animations"):
            self._arm()

    def hideEvent(self, e):  # noqa: N802
        super().hideEvent(e)
        if self._poll is not None:
            self._poll.stop()                       # görünmezken bekleme saymaz; tekrar görününce sürer

    def _arm(self):
        self._armed = True
        if self._poll is None:
            self._poll = QTimer(self)
            self._poll.setInterval(POLL_MS)
            self._poll.timeout.connect(self._tick)
        self._poll.start()
        self.update()

    def _tick(self):
        from .feel import on_screen

        self._waited += POLL_MS
        try:
            ready = on_screen(self)
        except RuntimeError:
            return
        if not ready and self._waited < WAIT_MAX:
            return
        self._poll.stop()
        self._played = True                         # oturum başına bir kez (her sayfa dönüşünde değil)
        if ready:
            QTimer.singleShot(self._delay, self, self.play)
        else:
            self._release()

    def _release(self):
        self._armed = False
        self.k = 1.0
        self.update()

    def play(self):
        try:
            if not settings.get("animations") or not self.isVisible() or not self._build():
                self._release()
                return
        except RuntimeError:
            return
        from .feel import Tween

        self._armed = False
        self.k = 0.0
        self._tw = Tween(self, MS, self._set)
        self._tw.start()

    def setText(self, text):  # noqa: N802
        if text != self.text():                     # yazarken dil değişti: eski harflerin yolu geçersiz, düz göster
            if self._tw is not None and self.k < 1.0:
                self._tw.stop()
                self.k = 1.0
        super().setText(text)

    def _set(self, t: float):
        self.k = t
        self.update()

    def _build(self) -> bool:
        text = self.text()
        if not text or "<" in text or "\n" in text or _RTL.search(text) \
                or self.layoutDirection() == Qt.LayoutDirection.RightToLeft:
            return False
        f = self.font()
        fm = QFontMetricsF(f)
        cr = QRectF(self.contentsRect())
        w = fm.horizontalAdvance(text)
        if w > cr.width() + 1:
            return False                            # iki satıra kırılıyor
        al = self.alignment()
        if al & Qt.AlignmentFlag.AlignRight:
            x0 = cr.right() - w
        elif al & Qt.AlignmentFlag.AlignHCenter:
            x0 = cr.center().x() - w / 2
        else:
            x0 = cr.left()
        base = cr.top() + (cr.height() - fm.height()) / 2 + fm.ascent()
        if al & Qt.AlignmentFlag.AlignTop:
            base = cr.top() + fm.ascent()
        self._glyphs = []
        for i, ch in enumerate(text):
            if ch.isspace():
                continue
            path = QPainterPath()
            path.addText(QPointF(x0 + fm.horizontalAdvance(text[:i]), base), f, ch)
            self._glyphs.append((path, max(1.0, path.length())))
        self._pw = max(1.0, fm.height() * 0.022)
        return bool(self._glyphs)

    def paintEvent(self, e):  # noqa: N802
        if self._armed:
            return                                  # yazı başlamayı bekliyor: yer boş
        if self.k >= 1.0 or not self._glyphs:
            super().paintEvent(e)
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        col = QColor(self.palette().color(self.foregroundRole()))
        hand = _smooth(0.88, 1.0, self.k)           # sonda etiketin kendi çizimine devret
        n = len(self._glyphs)
        pw = self._pw
        for i, (path, length) in enumerate(self._glyphs):
            start = LAG * i / max(1, n - 1)
            s = max(0.0, min(1.0, (self.k - start) / GLYPH))
            if s <= 0.0:
                continue
            fill = _smooth(0.50, 1.0, s)
            if fill > 0:
                c = QColor(col)
                c.setAlphaF(col.alphaF() * fill)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(c)
                p.setOpacity(1.0 - hand)
                p.drawPath(path)
            line = 1.0 - _smooth(0.78, 1.0, s)      # kontür: çekilir, içi dolunca söner
            if line > 0.01:
                draw = _ease(min(1.0, s / 0.7))
                pen = QPen(col, pw, Qt.PenStyle.CustomDashLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
                units = length / pw
                pen.setDashPattern([units, units])
                pen.setDashOffset(units * (1.0 - draw))
                p.setPen(pen)
                p.setBrush(Qt.BrushStyle.NoBrush)
                p.setOpacity(line * (1.0 - hand))
                p.drawPath(path)
        if hand > 0:
            p.setOpacity(hand)
            p.setPen(col)
            p.setFont(self.font())
            p.drawText(QRectF(self.contentsRect()), int(self.alignment()), self.text())
        p.end()
