"""İş bitince sonuç kartı ilerleme çubuğundan doğar (Keynote 'Magic Move' / Manim 'Transform' gibi) ve başlığındaki
tik kendini çizer (Manim 'Create').

Çubuk yeşile döndükten sonra onun bir kopyası (yeşil hap) çubuğun altından süzülür, genişleyip kartın kutusuna
dönüşür: renk yeşilden kart zeminine akar, köşeler yuvarlanır, ilk anlarda etrafında hafif bir ışık halkası olur.
Kartın yeri (yükseklik) aynı anda açılır, altındaki her şey yumuşakça aşağı kayar; kartın içi kutu oturmaya yakın
belirir. Katman kartın ve çubuğun ALTINDA çizer: hap çubuğun içinden çıkıyormuş gibi görünür, kart üstüne gelir.
Hareket yaylanmasız (kritik sönümlü) bir yay eğrisi: hızlı kalkar, sakin oturur. Animasyonlar kapalıysa yapılmaz."""
import math

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import QGraphicsOpacityEffect, QWidget

from .. import theme
from ..settings import settings

MS = 720
QMAX = 16777215


def spring(t: float, w: float = 7.5) -> float:
    """Kritik sönümlü yay (taşmasız): hızlı kalkar, yumuşak oturur; 0 → 0, 1 → 1."""
    t = max(0.0, min(1.0, t))
    end = 1 - (1 + w) * math.exp(-w)
    return (1 - (1 + w * t) * math.exp(-w * t)) / end


def smooth(a: float, b: float, t: float) -> float:
    x = max(0.0, min(1.0, (t - a) / (b - a))) if b > a else (1.0 if t >= b else 0.0)
    return x * x * (3 - 2 * x)


def _mix(a: QColor, b: QColor, k: float) -> QColor:
    k = max(0.0, min(1.0, k))
    return QColor.fromRgbF(a.redF() + (b.redF() - a.redF()) * k, a.greenF() + (b.greenF() - a.greenF()) * k,
                           a.blueF() + (b.blueF() - a.blueF()) * k, a.alphaF() + (b.alphaF() - a.alphaF()) * k)


def _partial_polyline(pts, frac: float) -> QPainterPath:
    """Kırık çizginin baştan 'frac' kadarı (tik kendini çizerken)."""
    segs = [(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
    total = sum(math.hypot(b.x() - a.x(), b.y() - a.y()) for a, b in segs)
    left = total * max(0.0, min(1.0, frac))
    path = QPainterPath(pts[0])
    for a, b in segs:
        d = math.hypot(b.x() - a.x(), b.y() - a.y())
        if left >= d:
            path.lineTo(b)
            left -= d
        else:
            k = left / d if d else 0
            path.lineTo(QPointF(a.x() + (b.x() - a.x()) * k, a.y() + (b.y() - a.y()) * k))
            break
    return path


class CheckDraw(QWidget):
    """Kendini çizen tik: önce daire saat yönünde dolar, sonra tik çekilir, içi hafifçe yeşile boyanır."""

    def __init__(self, size: int = 20):
        super().__init__()
        self.setFixedSize(size, size)
        self.k = 1.0
        self._tw = None

    def play(self, delay_ms: int = 0):
        if not settings.get("animations"):
            self.k = 1.0
            self.update()
            return
        self.k = 0.0
        self.update()
        QTimer.singleShot(max(0, int(delay_ms)), self._start)

    def _start(self):
        from .feel import Tween

        try:
            if self._tw is not None:
                self._tw.stop()
            self._tw = Tween(self, 560, self._set)
            self._tw.start()
        except RuntimeError:
            pass

    def _set(self, t: float):
        self.k = t
        self.update()

    def paintEvent(self, e):  # noqa: N802
        if self.k <= 0.0:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        c = QColor(theme.SUCCESS)
        s = float(self.width())
        r = QRectF(1.5, 1.5, s - 3, s - 3)
        fill = QColor(c)
        fill.setAlphaF(0.16 * smooth(0.45, 1.0, self.k))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(fill)
        p.drawEllipse(r)
        pen = QPen(c, 1.7, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
        p.setPen(pen)
        p.setBrush(Qt.BrushStyle.NoBrush)
        sweep = smooth(0.0, 0.55, self.k)
        if sweep > 0:
            p.drawArc(r, 90 * 16, int(-360 * 16 * sweep))
        tick = smooth(0.42, 0.95, self.k)
        if tick > 0:
            pts = [QPointF(s * 0.30, s * 0.52), QPointF(s * 0.44, s * 0.66), QPointF(s * 0.71, s * 0.37)]
            p.drawPath(_partial_polyline(pts, tick))
        p.end()


class _Rise(QWidget):
    def __init__(self, host: QWidget, bar: QWidget, card: QWidget, target_h: int, eff):
        super().__init__(host)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.card, self.eff, self.target = card, eff, max(1, int(target_h))
        b = QRectF(QPointF(bar.mapTo(host, bar.rect().topLeft())), bar.size().toSizeF())
        self.src = b
        self.dst = QRectF(card.x(), card.y(), card.width(), self.target)
        self.setGeometry(0, 0, host.width(), int(self.dst.bottom()) + 24)
        th = theme.current()
        from .morph import css_color

        self.green = QColor(theme.SUCCESS)
        self.bg = css_color(th.get("card"), "#000000")
        self.line = css_color(th.get("card_border"), "#ffffff")
        self.t = 0.0
        self.lower()                    # kartın ve çubuğun altında: hap çubuğun içinden çıkar, kart üstüne gelir
        self.show()
        from .feel import Tween

        self.tw = Tween(self, MS, self._step)
        self.tw.finished.connect(self.finish)
        self._done = False

    def start(self):
        self.tw.start()

    def _step(self, t: float):
        self.t = t
        try:
            slot = self.target * (1 - (1 - min(1.0, t / 0.62)) ** 3)       # yer kutudan önde açılır
            self.card.setMaximumHeight(max(1, round(slot)))
            self.eff.setOpacity(smooth(0.18, 0.66, t))     # içi, yeşil erirken gelir (arada boş kutu kalmaz)
        except RuntimeError:
            return
        self.update()

    def finish(self):
        if self._done:
            return
        self._done = True
        try:
            self.tw.stop()
        except RuntimeError:
            pass
        try:
            if self.card.graphicsEffect() is self.eff:
                self.card.setGraphicsEffect(None)
            self.card.setMaximumHeight(QMAX)
        except RuntimeError:
            pass
        self.hide()
        self.deleteLater()

    def paintEvent(self, e):  # noqa: N802
        t = self.t
        a, b = self.src, self.dst
        gy = spring(min(1.0, t / 0.55))                         # önce ince hâliyle aşağı süzülür...
        gh = spring(max(0.0, (t - 0.12) / 0.88))                # ...sonra açılır
        gw = spring(t)
        top = a.y() + (b.y() - a.y()) * gy
        h = a.height() + (b.height() - a.height()) * gh
        r = QRectF(a.x() + (b.x() - a.x()) * gw, top, a.width() + (b.width() - a.width()) * gw, h)
        alpha = 1.0 - smooth(0.80, 1.0, t)
        if alpha <= 0.003:
            return
        rad = min(h / 2, 18.0)
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setOpacity(alpha)
        c = smooth(0.0, 0.22, t)                                # renk yalnız başta: açılmadan cama döner
        halo = 1.0 - smooth(0.0, 0.30, t)                       # kalkarken etrafında hafif bir ışık
        if halo > 0.01:
            for i, grow in enumerate((8.0, 4.0)):
                q = QColor(self.green)
                q.setAlphaF(0.035 * halo * (i + 1))
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(q)
                p.drawRoundedRect(r.adjusted(-grow, -grow * 0.6, grow, grow * 0.6), rad + grow, rad + grow)
        green = QColor(self.green)
        green.setAlphaF(0.70)
        p.setBrush(_mix(green, self.bg, c))
        line = QColor(self.line)
        line.setAlphaF(line.alphaF() * smooth(0.30, 0.75, t))
        p.setPen(QPen(line, 1.0) if line.alphaF() > 0.002 else Qt.PenStyle.NoPen)
        p.drawRoundedRect(r.adjusted(0.5, 0.5, -0.5, -0.5), rad, rad)
        p.end()


def bar_to_card(host: QWidget, bar: QWidget, card: QWidget) -> bool:
    """Kartı çubuktan doğur. Animasyon yoksa / pencere hazır değilse False (çağıran düz gösterir)."""
    from .feel import _win_ok

    if not settings.get("animations") or not _win_ok(host) or not host.isVisible():
        return False
    try:
        old = getattr(card, "_fold_anim", None)
        if old is not None:
            old.stop()
            card._fold_anim = None
        card.setMaximumHeight(QMAX)
        card.show()
        lay = card.layout()
        w = card.width() or host.width()
        target = lay.totalHeightForWidth(w) if lay is not None and lay.hasHeightForWidth() and w > 0 \
            else card.sizeHint().height()
        card.setMaximumHeight(0)
        if host.layout() is not None:
            host.layout().activate()
        eff = QGraphicsOpacityEffect(card)
        eff.setOpacity(0.0)
        card.setGraphicsEffect(eff)
        ov = _Rise(host, bar, card, target, eff)
        card._rise = ov
        ov.start()
        chk = getattr(card, "check", None)
        if chk is not None:
            chk.play(int(MS * 0.52))
        return True
    except RuntimeError:
        return False
