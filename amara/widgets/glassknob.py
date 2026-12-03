"""Sıvı cam topuzlar (anahtar + kaydırıcı). Dururken beyaz, net bir topuz (açık/kapalı rahat okunur); tutulunca /
sürüklenirken / anahtar geçiş yaparken büyüyüp cama dönüşür: altındaki çizgiyi büyüteç gibi kalınlaştırır, kenarında
kırmızı-mavi tayf ayrışması ve üst-solda parlama. Bırakınca yeniden beyaz topuza döner."""
import math

from PySide6.QtCore import QEasingCurve, QEvent, QObject, QPointF, QRectF, Qt, QVariantAnimation
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QRadialGradient
from PySide6.QtWidgets import QSlider, QStyle

KNOB = 16          # kaydırıcı topuzunun çapı (stil sayfasındaki tutamaç da bu boyda: tıklama alanı aynı)


def paint_bead(p: QPainter, c: QPointF, rx: float, ry: float, g: float, lens=None):
    """c merkezli, rx/ry yarıçaplı topuz. g = 0 beyaz topuz … 1 tam cam. lens(p): topuzun içine (kırpılmış)
    altındakini büyütülmüş çizer; cam olunca görünür."""
    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    r = QRectF(c.x() - rx, c.y() - ry, 2 * rx, 2 * ry)
    # yumuşak gölge (cam olunca hafifler)
    sh = QRadialGradient(QPointF(c.x(), c.y() + 1.6), max(rx, ry) + 3)
    sh.setColorAt(0.55, QColor(0, 0, 0, int(80 * (1 - 0.6 * g))))
    sh.setColorAt(1.0, QColor(0, 0, 0, 0))
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(sh)
    p.drawEllipse(r.adjusted(-3, -2, 3, 4))
    path = QPainterPath()
    path.addEllipse(r)
    if lens is not None and g > 0.02:
        p.save()
        p.setClipPath(path)
        p.setOpacity(g)
        lens(p)
        p.restore()
    # gövde: beyazdan saydama
    body = QRadialGradient(QPointF(c.x() - 0.25 * rx, c.y() - 0.3 * ry), max(rx, ry) * 1.15)
    a0, a1 = 255 - 225 * g, 250 - 205 * g
    body.setColorAt(0.0, QColor(255, 255, 255, int(a0)))
    body.setColorAt(0.85, QColor(250, 251, 255, int(a1)))
    body.setColorAt(1.0, QColor(235, 238, 245, int(a1 + 25 * g)))
    p.setBrush(body)
    p.drawPath(path)
    # cam kenarı: içte hafif koyuluk, çizgide tayf ayrışması (kırmızı sağ-alta, mavi sol-üste kayar)
    if g > 0.02:
        p.setBrush(Qt.BrushStyle.NoBrush)
        for col, dx, a in ((QColor(255, 70, 60), 0.7, 120), (QColor(60, 140, 255), -0.7, 130)):
            col.setAlpha(int(a * g))
            p.setPen(QPen(col, 1.1))
            p.drawEllipse(r.adjusted(0.9 + dx, 0.9 + dx, -0.9 + dx, -0.9 + dx))
        p.setPen(QPen(QColor(255, 255, 255, int(200 * g)), 1.0))
        p.drawEllipse(r.adjusted(0.5, 0.5, -0.5, -0.5))
        inner = QRadialGradient(c, max(rx, ry))
        inner.setColorAt(0.70, QColor(0, 0, 0, 0))
        inner.setColorAt(1.0, QColor(0, 0, 0, int(55 * g)))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(inner)
        p.drawPath(path)
    # parlama: üst-solda küçük, yumuşak beyaz leke
    hi = QRadialGradient(QPointF(c.x() - 0.38 * rx, c.y() - 0.45 * ry), max(rx, ry) * 0.55)
    hi.setColorAt(0.0, QColor(255, 255, 255, int(120 + 110 * g)))
    hi.setColorAt(1.0, QColor(255, 255, 255, 0))
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(hi)
    p.drawPath(path)
    p.restore()


def paint_glass_rect(p: QPainter, r: QRectF, radius: float, content=None):
    """Yuvarlak köşeli cam mercek: gölge, içerik (kırpılmış), üstte yumuşak parlama, kenarda tayf ayrışması,
    içte hafif kenar koyuluğu."""
    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    path = QPainterPath()
    path.addRoundedRect(r, radius, radius)
    for i, a in enumerate((34, 22, 12)):                # yumuşak gölge
        sh = QPainterPath()
        d = 2.0 + 3.0 * i
        sh.addRoundedRect(r.adjusted(-d * 0.5, d * 0.2, d * 0.5, d), radius + d, radius + d)
        p.fillPath(sh, QColor(0, 0, 0, a))
    if content is not None:
        p.save()
        p.setClipPath(path)
        content(p)
        p.restore()
    from PySide6.QtGui import QLinearGradient

    sheen = QLinearGradient(r.topLeft(), QPointF(r.left(), r.top() + r.height() * 0.55))
    sheen.setColorAt(0.0, QColor(255, 255, 255, 70))
    sheen.setColorAt(0.25, QColor(255, 255, 255, 18))
    sheen.setColorAt(1.0, QColor(255, 255, 255, 0))
    p.fillPath(path, sheen)
    p.setBrush(Qt.BrushStyle.NoBrush)
    for col, dx, a in ((QColor(255, 70, 60), 0.8, 150), (QColor(60, 140, 255), -0.8, 160)):
        col.setAlpha(a)
        p.setPen(QPen(col, 1.2))
        p.drawRoundedRect(r.adjusted(1.2 + dx, 1.2 + dx, -1.2 + dx, -1.2 + dx), radius - 1, radius - 1)
    p.setPen(QPen(QColor(255, 255, 255, 210), 1.0))
    p.drawRoundedRect(r.adjusted(0.5, 0.5, -0.5, -0.5), radius, radius)
    p.restore()


def _glass_of(s) -> float:
    an = getattr(s, "_glass_an", None)
    return float(getattr(s, "_glass_g", 0.0)) if an is not None else 0.0


def _go(s, to: float):
    from ..settings import settings

    an = getattr(s, "_glass_an", None)
    if an is None:
        an = QVariantAnimation(s)
        an.setEasingCurve(QEasingCurve.Type.OutCubic)
        an.valueChanged.connect(lambda v, s=s: (setattr(s, "_glass_g", float(v)), s.update()))
        s._glass_an = an
        s._glass_g = 0.0
    an.stop()
    if not settings.get("animations"):
        s._glass_g = to
        s.update()
        return
    an.setDuration(260 if to > 0 else 420)
    an.setStartValue(float(s._glass_g))
    an.setEndValue(to)
    an.start()


def paint_slider_knob(s: QSlider):
    from .. import theme

    if s.orientation() != Qt.Orientation.Horizontal:
        return
    th = theme.current()
    g = _glass_of(s)
    span = max(1, s.width() - KNOB)
    pos = QStyle.sliderPositionFromValue(s.minimum(), s.maximum(), s.value(), span, s.invertedAppearance())
    c = QPointF(pos + KNOB / 2, s.height() / 2)
    k = 1.0 + 0.32 * g                                  # tutulunca büyür
    rx, ry = KNOB / 2 * k * (1 + 0.10 * g), KNOB / 2 * k

    def lens(p):                                        # çizgi topuzun içinde büyütülmüş görünür (2 → ~5 px)
        cy = c.y()
        sides = ((c.x() - rx - 2, c.x(), QColor(th["accent"]), 0.95), (c.x(), c.x() + rx + 2, QColor(th["text"]), 0.40))
        for col, dy, a in ((QColor(255, 80, 70), 0.7, 0.40), (QColor(70, 150, 255), -0.7, 0.40), (None, 0.0, 1.0)):
            for x0, x1, base, ba in sides:              # dolu kısım vurgu renginde, kalan oluk soluk yazı renginde
                cc = QColor(col if col is not None else base)
                cc.setAlphaF(a * ba)
                p.fillRect(QRectF(x0, cy - 2.4 + dy, x1 - x0, 4.8), cc)
    p = QPainter(s)
    if not s.isEnabled():
        p.setOpacity(0.45)
    paint_bead(p, c, rx, ry, g, lens)
    p.end()


class _Filter(QObject):
    def eventFilter(self, obj, e):
        tp = e.type()
        if tp == QEvent.Type.Paint and isinstance(obj, QSlider):
            QSlider.paintEvent(obj, e)                  # oluk + dolu kısım stil sayfasından (tutamaç saydam)
            paint_slider_knob(obj)
            return True
        if tp == QEvent.Type.MouseButtonPress and isinstance(obj, QSlider) and obj.isEnabled():
            _go(obj, 1.0)
        elif tp == QEvent.Type.MouseButtonRelease and isinstance(obj, QSlider):
            _go(obj, 0.0)
        return False


_filter = None


def attach(root):
    """root içindeki bütün yatay kaydırıcıların topuzu cam topuz olur (bir kez)."""
    global _filter
    if _filter is None:
        _filter = _Filter()
    for s in root.findChildren(QSlider):
        if s.property("_glassknob"):
            continue
        s.setProperty("_glassknob", True)
        s.setMinimumHeight(max(s.minimumHeight(), 28))     # tutunca büyüyen cam topuz kesilmesin
        s.installEventFilter(_filter)


def toggle_glass(v: float) -> float:
    """Anahtar geçişi (0..1 ilerleme) sırasında camlık: ortada en fazla, iki uçta beyaz."""
    return math.sin(math.pi * max(0.0, min(1.0, v)))
