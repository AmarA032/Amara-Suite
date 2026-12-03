"""UwU modu: tıklayınca 'Nyan~', 'UwU', 'OwO' baloncukları + etrafa saçılan minik kalpler,
sayfa değişince ekranı süpüren pembe bir ışık.

Performans: katman sadece bir şey uçuşurken 60 kare/sn çizer, gerisinde tamamen boştur.
Tıklamaları yakalayan uygulama geneli olay süzgeci SADECE UwU modu açıkken takılıdır.
"""
import math
import random
import time

from PySide6.QtCore import QElapsedTimer, QEvent, QObject, QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import QColor, QFont, QFontMetricsF, QLinearGradient, QPainter
from PySide6.QtWidgets import QAbstractButton, QApplication, QComboBox, QWidget

from .backdrop import heart_path

# Japonca yarım genişlik karakterli kaomojiler (･ ｡ ‿) her bilgisayarın fontunda yok: sade karakterlerle
WORDS = ["Nyan~", "UwU", "OwO", "nya!", ">w<", "^w^", "Nyaa~ ♡", "(=^ω^=)", "uwu", "✧ nya ✧", "rawr x3",
         "*boop*", "owo?", "(♥ω♥)", "kyaa~", "(^ω^)", "purr~", "teehee"]
COLORS = ["#ff5fa2", "#ff7eb6", "#b07cff", "#ff8fc0", "#e86fd8"]
_RING = [(-2, 0), (2, 0), (0, -2), (0, 2), (-1.5, -1.5), (1.5, -1.5), (-1.5, 1.5), (1.5, 1.5)]
LIFE = 0.95         # baloncuk ömrü (sn)
SWEEP = 0.45        # sayfa geçişindeki pembe ışık (sn)


class _Pop:
    __slots__ = ("text", "x", "y", "age", "color", "hearts", "tilt")

    def __init__(self, x, y, rng: random.Random):
        self.text = rng.choice(WORDS)
        self.x, self.y = x, y
        self.age = 0.0
        self.color = rng.choice(COLORS)
        self.tilt = rng.uniform(-9, 9)
        # kalpler: tıklanan yerden dışarı saçılır, yavaşlar ve söner
        self.hearts = []
        for k in range(rng.randint(4, 6)):
            a = -math.pi / 2 + rng.uniform(-1.4, 1.4)
            sp = rng.uniform(70, 150)
            self.hearts.append([math.cos(a) * sp, math.sin(a) * sp, rng.uniform(3.5, 6.5), rng.choice(COLORS),
                                rng.uniform(-30, 30)])


class UwuLayer(QWidget):
    """Pencerenin üstünde duran, fareyi engellemeyen çizim katmanı."""

    def __init__(self, parent):
        super().__init__(parent)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground, True)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self._rng = random.Random()
        self._pops: list[_Pop] = []
        self._sweep = -1.0              # <0: yok, 0..1: ilerleme
        self._sweep_rect = QRectF()
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        from .. import frames

        frames.bind(self._timer, 16)
        self._filter = _ClickFilter(self)
        self._last = 0.0
        self.on = False
        self.hide()

    # ------------------------------------------------------------------ kontrol
    def set_on(self, on: bool):
        if on == self.on:
            return
        self.on = on
        app = QApplication.instance()
        if on:
            app.installEventFilter(self._filter)
            self.setGeometry(self.parentWidget().rect())
            self.show()
            self.raise_()
        else:
            app.removeEventFilter(self._filter)
            self._pops.clear()
            self._sweep = -1.0
            self._timer.stop()
            self.hide()

    def pop(self, global_pos):
        now = time.monotonic()
        if now - self._last < 0.06:     # bir tık, iç içe widget'larda birden fazla olay üretebiliyor
            return
        self._last = now
        p = self.mapFromGlobal(global_pos)
        self._pops.append(_Pop(p.x(), p.y(), self._rng))
        del self._pops[:-14]            # ekrana en fazla 14 baloncuk
        self._start()

    def sweep(self, rect: QRectF):
        """Sayfa değişince sayfa alanını soldan sağa süpüren pembe ışık + birkaç kalp."""
        self._sweep, self._sweep_rect = 0.0, QRectF(rect)
        for _ in range(3):
            x = rect.left() + self._rng.uniform(0.2, 0.8) * rect.width()
            y = rect.top() + self._rng.uniform(0.55, 0.85) * rect.height()
            pp = _Pop(x, y, self._rng)
            pp.text = ""
            self._pops.append(pp)
        self._start()

    def _start(self):
        self.raise_()
        if not self._timer.isActive():
            self._clock.restart()
            self._timer.start()

    def _tick(self):
        dt = min(0.05, self._clock.restart() / 1000.0)
        for pp in self._pops:
            pp.age += dt
            for h in pp.hearts:
                h[0] *= 0.93            # sürtünme
                h[1] = h[1] * 0.93 + 9  # hafif yer çekimi
        self._pops = [pp for pp in self._pops if pp.age < LIFE]
        if self._sweep >= 0:
            self._sweep += dt / SWEEP
            if self._sweep >= 1:
                self._sweep = -1.0
        if not self._pops and self._sweep < 0:
            self._timer.stop()
        self.update()

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self.update()

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        if not self._pops and self._sweep < 0:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        if self._sweep >= 0:
            self._paint_sweep(p)
        heart = heart_path()
        f = QFont(self.font())
        f.setPointSizeF(13)
        f.setBold(True)
        fm = QFontMetricsF(f)
        for pp in self._pops:
            k = pp.age / LIFE
            # kalpler
            for vx, vy, size, col, rot in pp.hearts:
                t = pp.age
                x = pp.x + vx * t
                y = pp.y + vy * t
                c = QColor(col)
                c.setAlphaF(max(0.0, 1 - k) * 0.9)
                p.save()
                p.translate(x, y)
                p.rotate(rot)
                s = size * (0.6 + 0.6 * min(1.0, k * 4))
                p.scale(s, s)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(c)
                p.drawPath(heart)
                p.restore()
            if not pp.text:
                continue
            # yazı: hızla belirip büyür, yukarı süzülür, sonunda söner
            grow = 1 - (1 - min(1.0, k * 5)) ** 3
            alpha = 1.0 if k < 0.6 else max(0.0, 1 - (k - 0.6) / 0.4)
            rise = 46 * (1 - (1 - k) ** 2)
            p.save()
            p.translate(pp.x, pp.y - 18 - rise)
            p.rotate(pp.tilt * (1 - k))
            p.scale(0.6 + 0.4 * grow, 0.6 + 0.4 * grow)
            p.setFont(f)
            # drawText kullanılıyor (QPainterPath.addText yedek fonta geçmiyor; ･ ｡ ‿ gibi kaomoji
            # karakterleri boş çıkıyordu). Beyaz kenar: yazı 8 yöne kaydırılarak çizilir, her temada okunur.
            w, h = fm.horizontalAdvance(pp.text), fm.height()
            r = QRectF(-w / 2 - 12, -h / 2, w + 24, h)
            outline = QColor("#ffffff")
            outline.setAlphaF(alpha * 0.9)
            p.setPen(outline)
            for dx, dy in _RING:
                p.drawText(r.translated(dx, dy), Qt.AlignmentFlag.AlignCenter, pp.text)
            c = QColor(pp.color)
            c.setAlphaF(alpha)
            p.setPen(c)
            p.drawText(r, Qt.AlignmentFlag.AlignCenter, pp.text)
            p.restore()

    def _paint_sweep(self, p: QPainter):
        r = self._sweep_rect
        k = self._sweep
        ease = 1 - (1 - k) ** 3
        x = r.left() - r.width() * 0.35 + ease * r.width() * 1.35
        band = r.width() * 0.35
        g = QLinearGradient(QPointF(x - band, 0), QPointF(x + band * 0.2, 0))
        a = 0.22 * math.sin(math.pi * k)
        c0, c1, c2 = QColor("#ff8fc0"), QColor("#ffc2dc"), QColor("#c9a6ff")
        c0.setAlphaF(0.0)
        c1.setAlphaF(a)
        c2.setAlphaF(0.0)
        g.setColorAt(0.0, c0)
        g.setColorAt(0.75, c1)
        g.setColorAt(1.0, c2)
        p.fillRect(r, g)


def set_mode(on: bool):
    """UwU modunu aç/kapa. Açarken tema, düşen şekil ve yaprak ayarı hatırlanır; kapatınca (kullanıcı arada
    kendisi değiştirmediyse) eski haline döner."""
    from ..settings import settings

    if on == bool(settings.get("uwu")):
        return
    if on:
        settings.set("uwu_prev", {"theme": settings.get("theme"), "style": settings.get("particle_style"),
                                  "particles": settings.get("particles")})
        settings.set("theme", "uwu")
        settings.set("particle_style", "hearts")
        settings.set("particles", True)
        settings.set("uwu", True)
        return
    prev = settings.get("uwu_prev") or {}
    settings.set("uwu", False)
    if settings.get("theme") == "uwu":
        settings.set("theme", prev.get("theme") if prev.get("theme") not in (None, "uwu") else "graphite")
    if settings.get("particle_style") == "hearts":
        settings.set("particle_style", prev.get("style") if prev.get("style") not in (None, "hearts") else "sakura")
    if "particles" in prev or "falling" in prev:      # "falling": 2.1 geliştirme sürümünde kaydedilmiş eski durum
        settings.set("particles", bool(prev.get("particles", prev.get("falling"))))


class _ClickFilter(QObject):
    """Sol tıkla basılan buton, açılır liste ya da dosya bırakma alanında baloncuk çıkar."""

    def __init__(self, layer: UwuLayer):
        super().__init__(layer)
        self.layer = layer

    def eventFilter(self, obj, ev):
        if ev.type() == QEvent.Type.MouseButtonPress and obj.isWidgetType():
            try:
                if ev.button() != Qt.MouseButton.LeftButton or obj.window() is not self.layer.window():
                    return False
                w, hit = obj, False
                for _ in range(3):      # buton içindeki yazıya tıklanmış olabilir: birkaç üst ebeveyne bak
                    if w is None:
                        break
                    if isinstance(w, (QAbstractButton, QComboBox)) or w.objectName() == "DropZone":
                        hit = True
                        break
                    w = w.parentWidget()
                if hit:
                    self.layer.pop(ev.globalPosition().toPoint())
            except RuntimeError:
                pass
        return False
