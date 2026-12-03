"""Yuvarlanan rakamlar (Apple'ın sayı geçişi gibi) ve Manim tarzı karakter dönüşümü.

Roller bir metnin yerine yenisi gelirken çizer:
  - uzunluk aynıysa her hane ayrı: aynı kalan yerinde durur, değişen dikey kayar (saat '24:59' → '24:58'de
    yalnız son hane döner, iki nokta kıpırdamaz)
  - uzunluk farklıysa ortak baş ve son yerinde kalır (gerekirse yana kayar), aradaki kısım kayar
    ('240,0 MB' → '18,4 MB': ' MB' sola kayar, sayı yuvarlanır)
  - yön: sayı büyüdüyse yenisi aşağıdan gelir, eskisi yukarı çıkar (sayaç gibi); küçüldüyse tersi
  - 'morph' kipi: aynı karakterler eski yerinden yenisine uçar (yay çizerek), kalanlar söner / belirir — hesap
    makinesinde '12+7' → '19' (Manim'in TransformMatchingShapes'i)
Geçiş bittiğinde sahip widget normal çizimine döner: son kare onunla birebir (aynı font, aynı hizalama, aynı
drawText). Animasyonlar kapalıysa / widget görünmüyorsa metin anında değişir."""
import math
import re

from PySide6.QtCore import QObject, QPointF, QRectF, Qt
from PySide6.QtGui import QFontMetricsF, QPainter
from PySide6.QtWidgets import QLabel

from ..settings import settings

_NUM = re.compile(r"-?\d+(?:[.,]\d+)?")


def _ease(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


def _ease_io(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def _value(s: str):
    m = _NUM.findall(s or "")
    if not m:
        return None
    try:
        return float(m[0].replace(",", "."))
    except ValueError:
        return None


def diff(old: str, new: str):
    """→ (aynı kalan [(eski i, yeni j)], giden eski i'ler, gelen yeni j'ler)"""
    if len(old) == len(new):
        same = [(i, i) for i in range(len(new)) if old[i] == new[i]]
        changed = [i for i in range(len(new)) if old[i] != new[i]]
        return same, changed, changed
    p = 0
    while p < min(len(old), len(new)) and old[p] == new[p]:
        p += 1
    s = 0
    while s < min(len(old), len(new)) - p and old[len(old) - 1 - s] == new[len(new) - 1 - s]:
        s += 1
    same = [(i, i) for i in range(p)] + [(len(old) - 1 - k, len(new) - 1 - k) for k in range(s)]
    return same, list(range(p, len(old) - s)), list(range(p, len(new) - s))


class Roller(QObject):
    """Sahip widget'ın metin geçişini zamanlar ve çizer. Sahip: paintEvent'te running() ise paint() çağırır."""

    def __init__(self, owner, ms: int = 340):
        super().__init__(owner)
        self.owner, self.ms = owner, int(ms)
        self.old = self.new = ""
        self.t = 1.0
        self.mode = "roll"
        self.dir = 1.0
        self._tw = None

    def running(self) -> bool:
        return self.t < 1.0

    def set(self, text: str, animate: bool = True, mode: str = "roll"):
        text = str(text)
        if text == self.new and not self.running():
            return
        live = animate and bool(settings.get("animations")) and self.owner.isVisible() and bool(self.new or text)
        if self._tw is not None:
            self._tw.stop()
            self._tw = None
        if not live:
            self.old = self.new = text
            self.t = 1.0
            self.owner.update()
            return
        self.old, self.new, self.mode = self.new, text, mode
        a, b = _value(self.old), _value(self.new)
        self.dir = -1.0 if (a is not None and b is not None and b < a) else 1.0
        from .feel import Tween

        self.t = 0.0
        self._tw = Tween(self, self.ms if mode == "roll" else int(self.ms * 1.6), self._step)
        self._tw.start()

    def _step(self, t: float):
        self.t = t
        try:
            self.owner.update()
        except RuntimeError:
            pass
        if t >= 1.0 and self._tw is not None:
            self._tw.stop()
            self._tw = None

    # ------------------------------------------------------------------ çizim
    @staticmethod
    def _layout(text, fm, rect: QRectF, align):
        w = fm.horizontalAdvance(text)
        if align & Qt.AlignmentFlag.AlignRight:
            x0 = rect.right() - w
        elif align & Qt.AlignmentFlag.AlignHCenter:
            x0 = rect.center().x() - w / 2
        else:
            x0 = rect.left()
        if align & Qt.AlignmentFlag.AlignTop:
            base = rect.top() + fm.ascent()
        elif align & Qt.AlignmentFlag.AlignBottom:
            base = rect.bottom() - fm.descent()
        else:
            base = rect.top() + (rect.height() - fm.height()) / 2 + fm.ascent()
        return [x0 + fm.horizontalAdvance(text[:i]) for i in range(len(text))], base

    def paint(self, p: QPainter, rect: QRectF, align, font, color):
        if not self.running():
            p.setFont(font)
            p.setPen(color)
            p.drawText(rect, int(align), self.new)
            return
        fm = QFontMetricsF(font)
        xo, bo = self._layout(self.old, fm, rect, align)
        xn, bn = self._layout(self.new, fm, rect, align)
        p.save()
        p.setFont(font)
        p.setPen(color)
        p.setClipRect(rect.adjusted(-fm.height(), -fm.height() * 0.15, fm.height(), fm.height() * 0.15))
        t = self.t
        hand = max(0.0, min(1.0, (t - 0.9) / 0.1))     # sonda bütün metnin kendi çizimine devret (birebir)
        if self.mode == "morph":
            self._paint_morph(p, fm, xo, bo, xn, bn, t, 1.0 - hand)
        else:
            self._paint_roll(p, fm, xo, bo, xn, bn, t, 1.0 - hand)
        if hand > 0:
            p.setOpacity(hand)
            p.drawText(rect, int(align), self.new)
        p.restore()

    def _paint_roll(self, p, fm, xo, bo, xn, bn, t, a=1.0):
        same, gone, come = diff(self.old, self.new)
        lh = fm.height() * 0.62
        e = _ease_io(t)
        for i, j in same:                               # yerinde kalan (uzunluk değiştiyse yana kayar)
            p.setOpacity(a)
            p.drawText(QPointF(xo[i] + (xn[j] - xo[i]) * e, bo + (bn - bo) * e), self.new[j])
        n = max(1, max(len(gone), len(come)))
        for k, i in enumerate(gone):                    # eskisi çıkar
            d = 0.10 * (len(gone) - 1 - k) / n          # sağdaki önce döner (sayaç gibi)
            u = _ease(max(0.0, min(1.0, (t - d) / 0.72)))
            p.setOpacity(a * max(0.0, 1.0 - u * 1.25))
            p.drawText(QPointF(xo[i], bo - self.dir * lh * u), self.old[i])
        for k, j in enumerate(come):                    # yenisi gelir
            d = 0.10 * (len(come) - 1 - k) / n
            u = _ease(max(0.0, min(1.0, (t - d - 0.08) / 0.80)))
            p.setOpacity(a * min(1.0, u * 1.15))
            p.drawText(QPointF(xn[j], bn + self.dir * lh * (1 - u)), self.new[j])

    def _paint_morph(self, p, fm, xo, bo, xn, bn, t, a=1.0):
        from .morph import match_letters, smooth

        old = [(c, xo[i], bo) for i, c in enumerate(self.old)]
        new = [(c, xn[j], bn) for j, c in enumerate(self.new)]
        pairs, gone = match_letters(old, new)
        lift = fm.height() * 0.35
        k = smooth(0.0, 0.45, t)
        for i in gone:
            c, x, y = old[i]
            p.setOpacity(a * (1 - k))
            p.drawText(QPointF(x, y - lift * 0.6 * k), c)
        n = max(1, len(new))
        for i, j in pairs:
            c, x2, y2 = new[j]
            if i is None:
                kk = smooth(0.35 + 0.15 * j / n, 0.85, t)
                p.setOpacity(a * kk)
                p.drawText(QPointF(x2, y2 + lift * 0.6 * (1 - kk)), c)
                continue
            _c, x1, y1 = old[i]
            kk = _ease_io(max(0.0, min(1.0, (t - 0.12 * j / n) / 0.85)))
            p.setOpacity(a)
            p.drawText(QPointF(x1 + (x2 - x1) * kk, y1 + (y2 - y1) * kk - math.sin(math.pi * kk) * lift), c)


class RollLabel(QLabel):
    """Metni değişince rakamları yuvarlanan etiket (tek satırlık düz metin için; sığmazsa / çok satırsa anında)."""

    def __init__(self, text: str = "", ms: int = 340):
        super().__init__(text)
        self.roller = Roller(self, ms)
        self.roller.old = self.roller.new = text

    def setText(self, text, mode: str = "roll", animate: bool = True):  # noqa: N802
        text = str(text or "")
        if text == self.text() and not self.roller.running():
            return
        fits = animate and not self.wordWrap() and "<" not in text and "\n" not in text
        super().setText(text)
        self.roller.set(text, animate=fits, mode=mode)

    def paintEvent(self, e):  # noqa: N802
        if not self.roller.running():
            super().paintEvent(e)
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        self.roller.paint(p, QRectF(self.contentsRect()), self.alignment(), self.font(),
                          self.palette().color(self.foregroundRole()))
        p.end()
