"""His ve cila: düğme dalgası, sürükleyince canlanan pencere kenarı, iş bitince ışık patlaması.

- Hepsi "Animasyonlar" açıkken; her efekt yalnız kendi küçük alanını yeniler, bitince kendini siler.
- Dalga düğme başına süzgeçle (uygulama geneli süzgeç her olayı Python'dan geçirirdi).
Tasarım: docs/specs/2026-11-12-his-cila-design.md
"""
import math
import random

from PySide6.QtCore import QEasingCurve, QElapsedTimer, QEvent, QObject, QPointF, QRect, QRectF, QSizeF, Qt, \
    QTimer, QVariantAnimation, Signal
from PySide6.QtGui import QColor, QLinearGradient, QPainter, QPainterPath, QPen, QRegion, QTransform
from PySide6.QtWidgets import QAbstractButton, QGraphicsEffect, QWidget

from .. import frames, theme
from ..settings import settings


def _anim_on() -> bool:
    return bool(settings.get("animations"))


# ------------------------------------------------------------------------------------------------ düğme dalgası
class Ripple(QWidget):
    """Tıklanan noktadan yayılıp sönen yumuşak daire (düğmenin yuvarlak köşelerine kırpılı)."""

    def __init__(self, btn: QWidget, pos: QPointF):
        super().__init__(btn)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setGeometry(btn.rect())
        self._c = QPointF(pos)
        th = theme.current()
        primary = btn.objectName() == "Primary"
        self._col = QColor(th.get("on_accent", "#ffffff") if primary else th["accent"])
        w, h = self.width(), self.height()
        self._far = max(math.hypot(x - pos.x(), y - pos.y()) for x in (0, w) for y in (0, h))
        self._v = 0.0
        a = QVariantAnimation(self)
        a.setDuration(380)
        a.setStartValue(0.0)
        a.setEndValue(1.0)
        a.setEasingCurve(QEasingCurve.Type.OutCubic)
        a.valueChanged.connect(self._set)
        a.finished.connect(self.deleteLater)
        self.show()
        self.raise_()
        a.start()

    def _set(self, v):
        self._v = float(v)
        self.update()

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        clip = QPainterPath()
        clip.addRoundedRect(QRectF(self.rect()), 8, 8)
        p.setClipPath(clip)
        c = QColor(self._col)
        c.setAlphaF(0.30 * (1.0 - self._v))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(c)
        r = self._far * (0.15 + 0.85 * self._v)
        p.drawEllipse(self._c, r, r)


class _RippleFilter(QObject):
    def eventFilter(self, obj, ev):
        if ev.type() == QEvent.Type.MouseButtonPress and ev.button() == Qt.MouseButton.LeftButton \
                and obj.isEnabled() and _anim_on() and obj.width() > 4:
            Ripple(obj, ev.position())
        return False


_ripple_filter = None


def add_ripple(btn: QAbstractButton):
    global _ripple_filter
    if _ripple_filter is None:
        _ripple_filter = _RippleFilter()
    btn.installEventFilter(_ripple_filter)
    add_press(btn)


# ------------------------------------------------------------------------------------------------ basma hissi
PRESS = 0.97


class _PressScale(QGraphicsEffect):
    """Düğmenin çizimini ortasından ölçekler (basınca %97). Ölçek ~1 iken kaynağı aynen çizer (yazı bulanmaz)."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self.k = 1.0
        self.a = 1.0                         # saydamlık (açılan kart büyürken belirir)
        self.anim = None

    def draw(self, p):  # noqa: D102
        if self.k >= 0.999 and self.a >= 0.999:
            self.drawSource(p)
            return
        if self.a <= 0.001:
            return
        from PySide6.QtCore import QPoint

        off = QPoint()                       # PySide6: konum bu nesneye yazılır (C++'taki çıkış parametresi)
        pm = self.sourcePixmap(Qt.CoordinateSystem.DeviceCoordinates, off, QGraphicsEffect.PixmapPadMode.NoPad)
        if pm.isNull():
            self.drawSource(p)
            return
        p.save()
        p.setWorldTransform(QTransform())
        r = QRectF(QPointF(off), QSizeF(pm.size()))
        c = r.center()
        p.translate(c)
        p.scale(self.k, self.k)
        p.translate(-c)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setOpacity(p.opacity() * self.a)
        p.drawPixmap(off, pm)
        p.restore()


def _press(w: QWidget, down: bool):
    """Basınca hızla %97'ye iner, bırakınca yumuşakça geri gelir; sonunda efekt kalkar. Başka bir efekti olan
    (sayfa geçişi, morph, açılış saydamlığı…) düğmeye dokunmaz; animasyonlar kapalıysa yapılmaz."""
    try:
        eff = w.graphicsEffect()
        if eff is not None and not isinstance(eff, _PressScale):
            return
        if down:
            if not _anim_on() or not w.isEnabled():
                return
            if eff is None:
                eff = _PressScale(w)
                w.setGraphicsEffect(eff)
        elif eff is None:
            return
        if eff.anim is not None:
            eff.anim.stop()
        a = QVariantAnimation(eff)
        a.setDuration(90 if down else 170)
        a.setStartValue(eff.k)
        a.setEndValue(PRESS if down else 1.0)
        a.setEasingCurve(QEasingCurve.Type.OutCubic)

        def step(v, e=eff):
            e.k = float(v)
            e.update()
        a.valueChanged.connect(step)
        if not down:
            def done(e=eff, wid=w):
                try:
                    if wid.graphicsEffect() is e:
                        wid.setGraphicsEffect(None)
                except RuntimeError:
                    pass
            a.finished.connect(done)
        eff.anim = a
        a.start()
    except RuntimeError:
        pass


class _PressFilter(QObject):
    def eventFilter(self, obj, ev):  # noqa: N802
        t = ev.type()
        if t == QEvent.Type.MouseButtonPress and ev.button() == Qt.MouseButton.LeftButton:
            _press(obj, True)
        elif t in (QEvent.Type.MouseButtonRelease, QEvent.Type.Leave, QEvent.Type.Hide):
            _press(obj, False)
        return False


_press_filter = None


def add_press(w: QWidget):
    """Basma hissi (bkz. _press). Dalga efektli her düğmede kendiliğinden var; çip / kutu gibi tıklananlara da eklenir."""
    global _press_filter
    if _press_filter is None:
        _press_filter = _PressFilter()
    w.installEventFilter(_press_filter)


# ------------------------------------------------------------------------------------------------ sürükleme parıltısı
class DragGlow(QWidget):
    """Pencerenin kenarlarında vurgu renginde, nabız gibi atan iç parıltı (dosya pencere üstünde sürüklenirken)."""
    EDGE = 38

    def __init__(self, parent: QWidget):
        super().__init__(parent)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._t = 0.0
        self._a = 0.0                   # görünürlük 0-1: şak diye değil, yavaşça gelir / gider
        self._p = 0.0                   # doğrusal ilerleme (a = smoothstep(p))
        self._goal = 0.0
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 40)
        self.hide()

    def set_on(self, on: bool):
        goal = 1.0 if on else 0.0
        if goal == self._goal:
            return
        self._goal = goal
        if on and not self.isVisible():
            self._a = self._p = 0.0
            self.setGeometry(self.parentWidget().rect())
            self.raise_()
            self.show()
        if not _anim_on():              # animasyonlar kapalı: doğrudan aç / kapa
            self._a = self._p = goal
            self._timer.stop()
            self.setVisible(on)
            self.update()
            return
        self._clock.restart()
        self._timer.start()

    def _tick(self):
        dt = min(0.1, self._clock.restart() / 1000.0)
        self._t += dt
        # yumuşak başlar, yumuşak biter (smoothstep): ~0,55 sn'de belirir, ~0,8 sn'de söner
        if self._goal > self._p:
            self._p = min(1.0, self._p + dt / 0.55)
        else:
            self._p = max(0.0, self._p - dt / 0.8)
        self._a = self._p * self._p * (3.0 - 2.0 * self._p)
        if self._goal <= 0.0 and self._p <= 0.0:
            self._a = 0.0
            self._timer.stop()
            self.hide()
            return
        self.update(self._edges())

    def _edges(self) -> QRegion:
        r, e = self.rect(), self.EDGE
        reg = QRegion(r)
        return reg.subtracted(QRegion(r.adjusted(e, e, -e, -e)))

    def paintEvent(self, ev):
        if self._a <= 0.005:
            return
        th = theme.current()
        p = QPainter(self)
        pulse = (0.86 + 0.14 * math.sin(self._t * 2.6) if self._timer.isActive() else 1.0) * self._a
        acc = QColor(th["accent"])
        w, h, e = self.width(), self.height(), self.EDGE
        for x0, y0, x1, y1, rect in ((0, 0, 0, e, QRectF(0, 0, w, e)), (0, h, 0, h - e, QRectF(0, h - e, w, e)),
                                     (0, 0, e, 0, QRectF(0, 0, e, h)), (w, 0, w - e, 0, QRectF(w - e, 0, e, h))):
            g = QLinearGradient(x0, y0, x1, y1)
            c0, c1 = QColor(acc), QColor(acc)
            c0.setAlphaF(0.15 * pulse)
            c1.setAlphaF(0.0)
            g.setColorAt(0, c0)
            g.setColorAt(1, c1)
            p.fillRect(rect, g)
        c = QColor(acc)
        c.setAlphaF(0.36 * pulse)
        p.setPen(QPen(c, 1.5))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawRect(QRectF(1, 1, w - 2, h - 2))


class WindowDragWatch(QObject):
    """Pencerenin kendi (yerel) penceresindeki sürükleme olaylarını izler: alt widget kabul etse de görür."""

    def __init__(self, qwindow, callback):
        super().__init__(qwindow)
        self._cb = callback
        qwindow.installEventFilter(self)

    def eventFilter(self, obj, ev):
        t = ev.type()
        if t in (QEvent.Type.DragEnter, QEvent.Type.DragMove, QEvent.Type.Drop):
            from .result import is_own_drag

            if is_own_drag(ev.mimeData()):      # sonuç kartından dışarı sürüklenen çıktı: bu pencere almaz
                ev.ignore()
                return True
        if t == QEvent.Type.DragEnter:
            self._cb(ev, "enter")
        elif t == QEvent.Type.DragMove:
            self._cb(ev, "move")
        elif t == QEvent.Type.DragLeave:
            self._cb(ev, "leave")
        elif t == QEvent.Type.Drop:
            self._cb(ev, "drop")
        return False


# ------------------------------------------------------------------------------------------------ bitiş patlaması
class Burst(QWidget):
    """Bir noktadan saçılan küçük ışık parçacıkları + genişleyen halka (~0,9 sn), sonra kendini siler."""
    LIFE = 0.95

    PAD = 110

    def __init__(self, host: QWidget, anchor: QWidget):
        super().__init__(host)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._anchor_w = anchor
        self._o = QPointF(self.PAD, self.PAD)
        self._anchor()
        th = theme.current()
        cols = [th["accent"], th["accent2"], th["text"]]
        rng = random.Random()
        self._parts = []
        for i in range(26):
            a = rng.uniform(math.radians(200), math.radians(340))       # yukarı doğru yelpaze
            sp = rng.uniform(110, 300)
            self._parts.append([math.cos(a) * sp, math.sin(a) * sp, rng.uniform(1.6, 3.4), QColor(cols[i % 3])])
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._clock.start()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 30)
        self.show()
        self.raise_()
        self._timer.start()

    def _anchor(self):
        """Çubuğun o anki sağ ucuna otur (iptal düğmesi gizlenince çubuk bir an sonra uzuyor)."""
        w = self._anchor_w
        try:
            end = w.mapTo(self.parentWidget(), w.rect().topRight())
        except RuntimeError:
            return
        y = w.mapTo(self.parentWidget(), w.rect().center()).y()
        self.setGeometry(QRect(end.x() - 4 - self.PAD, y - self.PAD, self.PAD * 2, self.PAD * 2))

    def _tick(self):
        self._t = self._clock.elapsed() / 1000.0
        if self._t < 0.15:
            self._anchor()
        if self._t >= self.LIFE:
            self._timer.stop()
            self.deleteLater()
            return
        self.update()

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        t, k = self._t, self._t / self.LIFE
        fade = max(0.0, 1.0 - k) ** 1.2
        ring = QColor(theme.current()["accent"])
        ring.setAlphaF(0.55 * fade)
        p.setPen(QPen(ring, 2.0))
        p.setBrush(Qt.BrushStyle.NoBrush)
        rr = 8 + 70 * (1 - (1 - min(1.0, k * 1.6)) ** 3)
        p.drawEllipse(self._o, rr, rr)
        p.setPen(Qt.PenStyle.NoPen)
        for vx, vy, size, col in self._parts:
            x = self._o.x() + vx * t
            y = self._o.y() + vy * t + 0.5 * 520 * t * t                   # yerçekimi
            c = QColor(col)
            c.setAlphaF(fade)
            p.setBrush(c)
            p.drawEllipse(QPointF(x, y), size * (1 - 0.4 * k), size * (1 - 0.4 * k))


def burst(widget: QWidget):
    """İş bitti: çubuğun sağ ucundan ışık patlaması (pencere görünür ve animasyonlar açıkken)."""
    win = widget.window()
    if not _anim_on() or not widget.isVisible() or win.isMinimized():
        return None
    return Burst(win, widget)                                    # pencerenin üst katmanı: sayfaların üstünde


# ================================================================================================ animasyon boşlukları
# Tasarım: docs/specs/2026-11-12-animasyon-bosluklari-design.md. Hepsi bir harekete cevap verir ya da tek seferlik;
# animasyonlar kapalıyken eski (anında) davranış.
QMAX = 16777215


def _win_ok(w: QWidget) -> bool:
    """Animasyonlar açık + widget'ın penceresi görünür ve küçültülmemiş."""
    if w is None or not _anim_on():
        return False
    win = w.window()
    return win.isVisible() and not win.isMinimized()


def on_screen(w: QWidget, need: float = 0.6) -> bool:
    """Widget kullanıcıya gerçekten görünüyor mu (isVisible yetmez): pencere opaklığı × atalarındaki saydamlık
    efektleri × penceredeki örtüler (Curtain) en az 'need'. Açılışta pencere saydam başlar, Ufuk sahnesinde arayüz
    bir süre tamamen saydam bekler, sayfa geçişinde sayfa solarak gelir: bu arada oynayan bir efekt görülmeden biter."""
    from PySide6.QtWidgets import QGraphicsOpacityEffect

    if w is None or not w.isVisible():
        return False
    win = w.window()
    if win.isMinimized():
        return False
    k = win.windowOpacity()
    x = w
    while x is not None and k >= need:
        eff = x.graphicsEffect()
        if isinstance(eff, QGraphicsOpacityEffect) and eff.isEnabled():
            k *= eff.opacity()
        x = x.parentWidget()
    for c in win.findChildren(Curtain):
        if k < need:
            break
        if c.isVisible():
            k *= 1.0 - c._a
    return k >= need


# ------------------------------------------------------------------------------------------------ geçiş saati
class Tween(QObject):
    """Süreye bağlı geçiş; kare hızı akıcılık ayarından (hassas zamanlayıcı). Qt'nin animasyon saati 60 kare/sn'de
    kalır; bu, Doğal'da 90'a çıkar. on_value(t): t 0 → 1 doğrusal (eğriyi çağıran uygular)."""
    finished = Signal()

    def __init__(self, parent, duration_ms: int, on_value):
        super().__init__(parent)
        self._dur = max(1, int(duration_ms))
        self._fn = on_value
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 16)

    def start(self):
        self._clock.start()
        self._fn(0.0)
        self._timer.start()

    def stop(self):
        self._timer.stop()

    def isRunning(self) -> bool:  # noqa: N802
        return self._timer.isActive()

    def _tick(self):
        t = min(1.0, self._clock.elapsed() / self._dur)
        self._fn(t)
        if t >= 1.0:
            self._timer.stop()
            self.finished.emit()


def ease_out(t: float) -> float:
    return 1.0 - (1.0 - t) ** 3


def fade_in_widget(w: QWidget, ms: int = 300):
    """Widget yumuşakça belirir (ör. dosya bilgileri gelince bilgi satırı). Bitince efekt kaldırılır."""
    if not _win_ok(w):
        return
    from PySide6.QtWidgets import QGraphicsOpacityEffect

    eff = QGraphicsOpacityEffect(w)
    eff.setOpacity(0.0)
    w.setGraphicsEffect(eff)

    def step(t):
        try:
            eff.setOpacity(ease_out(t))
        except RuntimeError:
            pass

    def done():
        try:
            w.setGraphicsEffect(None)
        except RuntimeError:
            pass
    tw = Tween(w, ms, step)
    tw.finished.connect(done)
    tw.finished.connect(tw.deleteLater)
    tw.start()


# ------------------------------------------------------------------------------------------------ yumuşak kaydırma
class _SmoothScroll(QObject):
    """Fare tekerleği: her tık sayfayı zıplatmaz, ~260 ms'de kayarak durur; art arda tıklar hedefte birikir.
    Dokunmatik yüzey (piksel adımlı) ve Ctrl/Shift/Alt'lı tekerlek Qt'ye bırakılır. Alt widget tekerleği kendisi
    kullanırsa (zaman çizelgesi, odaklı açılır liste) olay buraya hiç gelmez."""
    STEP = 1.25                 # Qt'nin bir tıktaki adımına göre (3 satır × tek adım)

    def __init__(self, area):
        super().__init__(area)
        self._sb = area.verticalScrollBar()
        self._target = None
        self._from = 0.0
        self._anim = Tween(self, 260, self._step)     # kare hızı akıcılık ayarından (Doğal: 90 kare/sn)
        self._anim.finished.connect(self.stop)
        self._sb.sliderPressed.connect(self.stop)
        area.viewport().installEventFilter(self)

    def stop(self):
        self._anim.stop()
        self._target = None

    def _step(self, t: float):
        if self._target is not None:
            self._sb.setValue(round(self._from + (self._target - self._from) * ease_out(t)))

    def eventFilter(self, obj, ev):
        if ev.type() != QEvent.Type.Wheel:
            return False
        mods = Qt.KeyboardModifier.ControlModifier | Qt.KeyboardModifier.ShiftModifier | Qt.KeyboardModifier.AltModifier
        dy = ev.angleDelta().y()
        # yalnız tam tekerlek tıkları (120'nin katı) kayar; Windows'ta hassas dokunmatik yüzey ve serbest dönen
        # tekerlek küçük açı adımları gönderir (piksel adımı vermez): onlar zaten akıcı, Qt'ye bırakılır
        if not _anim_on() or ev.modifiers() & mods or not ev.pixelDelta().isNull() or dy == 0 or dy % 120:
            self.stop()
            return False
        sb = self._sb
        if sb.maximum() <= sb.minimum():
            return False
        from PySide6.QtWidgets import QApplication

        step = QApplication.wheelScrollLines() * sb.singleStep() * self.STEP
        base = self._target if self._target is not None else sb.value()
        target = max(sb.minimum(), min(sb.maximum(), base - dy / 120.0 * step))
        self._anim.stop()
        self._target = target
        self._from = float(sb.value())
        self._anim.start()
        return True


def smooth_scroll(area):
    return _SmoothScroll(area)


class _ScrollFade(QObject):
    """Kaydırma çubuğu yalnız kaydırırken / üstüne gelince görünür; durunca ~0,5 sn sonra söner (yerini korur,
    görünmezken de üstüne gelince belirir). Animasyonlar kapalıyken hep görünür."""
    HOLD_MS = 500

    def __init__(self, bar):
        super().__init__(bar)
        from PySide6.QtWidgets import QGraphicsOpacityEffect

        self.bar = bar
        self.eff = QGraphicsOpacityEffect(bar)
        self.eff.setOpacity(0.0 if _anim_on() else 1.0)
        bar.setGraphicsEffect(self.eff)
        self._hold = QTimer(self)
        self._hold.setSingleShot(True)
        self._hold.setInterval(self.HOLD_MS)
        self._hold.timeout.connect(lambda: self._fade(0.0))
        self._anim = QVariantAnimation(self)
        self._anim.valueChanged.connect(lambda v: self.eff.setOpacity(float(v)))
        bar.valueChanged.connect(self.poke)
        bar.rangeChanged.connect(lambda lo, hi: self.poke() if hi > lo else None)   # kaydırılabilir olunca bir an
        bar.installEventFilter(self)

    def poke(self):
        self._fade(1.0)
        if not (self.bar.underMouse() or self.bar.isSliderDown()):
            self._hold.start()

    def _fade(self, goal: float):
        if not _anim_on():
            self._anim.stop()
            self._hold.stop()
            self.eff.setOpacity(1.0)
            return
        if self._anim.state() == QVariantAnimation.State.Running and float(self._anim.endValue() or 0.0) == goal:
            return
        if abs(self.eff.opacity() - goal) < 0.01:
            return
        cur = self.eff.opacity()
        self._anim.stop()
        # durmuş animasyonun süresi / uçları değişince Qt eski zamandaki değeri yayar: opaklık bir anda düşüyordu
        # ('şak' diye gitme). Ayar yapılırken sinyal susturulur, başlangıç önceden okunan değerden.
        self._anim.blockSignals(True)
        # Qt saydamlığı sRGB (göze yakın) uzayda karıştırır: doğrusal opaklık göze eşit hızda kararır
        self._anim.setEasingCurve(QEasingCurve.Type.Linear)
        self._anim.setDuration(170 if goal > 0 else 480)
        self._anim.setStartValue(cur)
        self._anim.setEndValue(goal)
        self._anim.blockSignals(False)
        self._anim.start()

    def eventFilter(self, obj, ev):
        t = ev.type()
        if t == QEvent.Type.Enter:
            self._hold.stop()
            self._fade(1.0)
        elif t in (QEvent.Type.Leave, QEvent.Type.MouseButtonRelease):
            if not (self.bar.underMouse() or self.bar.isSliderDown()):
                self._hold.start()
        return False


def autohide_scrollbar(area):
    """QScrollArea'nın dikey kaydırma çubuğu kendini gizlesin."""
    return _ScrollFade(area.verticalScrollBar())


# ------------------------------------------------------------------------------------------------ örtü
class Curtain(QWidget):
    """Pencerenin üstünde bir örtü: eski görüntü (tema/dil geçişi) ya da düz renk (açılış); saydamlaşıp kendini siler."""

    def __init__(self, host: QWidget, pixmap=None, color=None, ms: int = 320):
        super().__init__(host)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._pix, self._col, self._a = pixmap, (QColor(color) if color else None), 1.0
        self.setGeometry(host.rect())
        self.raise_()
        self.show()
        a = QVariantAnimation(self)
        a.setDuration(ms)
        a.setStartValue(1.0)
        a.setEndValue(0.0)
        a.setEasingCurve(QEasingCurve.Type.InOutQuad if pixmap is not None else QEasingCurve.Type.OutCubic)
        a.valueChanged.connect(self._set)
        a.finished.connect(self.deleteLater)
        self._anim = a
        # saat ilk boyamada başlar (soğuk açılışta ilk kare geç gelirse an kaçmasın); boyama hiç gelmezse de kalksın
        self._started = False
        QTimer.singleShot(ms + 400, self, self._go)
        host.installEventFilter(self)               # pencere büyür/küçülürse örtü peşinden gider

    def _go(self):
        if not self._started:
            self._started = True
            self._anim.start()

    def eventFilter(self, obj, ev):
        if ev.type() == QEvent.Type.Resize:
            self.setGeometry(obj.rect())
        return False

    def _set(self, v):
        self._a = float(v)
        self.update()

    def paintEvent(self, e):
        if not self._started:
            QTimer.singleShot(0, self, self._go)
        p = QPainter(self)
        p.setOpacity(self._a)
        if self._pix is not None:
            p.drawPixmap(self.rect(), self._pix)
        elif self._col is not None:
            p.fillRect(self.rect(), self._col)


def crossfade(host: QWidget, change):
    """Değişimden önce pencerenin görüntüsü alınır, değişim yapılır, eski görüntü üstte yumuşakça kaybolur."""
    if not _win_ok(host):
        change()
        return None
    pix = host.grab()
    change()
    return Curtain(host, pixmap=pix, ms=320)


# ------------------------------------------------------------------------------------------------ açılma / katlanma
def reveal(w: QWidget, ms: int = 260):
    """Yükseklikten açılarak belirme (en çok yükseklik 0 → doğal boy); bitince sınır kalkar."""
    old = getattr(w, "_fold_anim", None)
    if old is not None:
        old.stop()
        w._fold_anim = None
    if not _win_ok(w):
        w.setMaximumHeight(QMAX)
        return None
    lay = w.layout()
    target = lay.totalHeightForWidth(w.width()) if lay is not None and lay.hasHeightForWidth() and w.width() > 0 \
        else w.sizeHint().height()
    a = QVariantAnimation(w)
    a.setDuration(ms)
    a.setStartValue(0.0)
    a.setEndValue(float(max(1, target)))
    a.setEasingCurve(QEasingCurve.Type.OutCubic)
    a.valueChanged.connect(lambda v: w.setMaximumHeight(int(v)))
    a.finished.connect(lambda: w.setMaximumHeight(QMAX))
    w.setMaximumHeight(0)
    w._fold_anim = a
    a.start()
    return a


def fold(w: QWidget, done, ms: int = 200):
    """Katlanarak kapanma; bitince done() (genelde gizleme) ve yükseklik sınırı geri kalkar."""
    old = getattr(w, "_fold_anim", None)
    if old is not None:
        old.stop()

    def end():
        w._fold_anim = None
        done()
        w.setMaximumHeight(QMAX)

    if not _win_ok(w) or not w.isVisible():
        end()
        return None
    a = QVariantAnimation(w)
    a.setDuration(ms)
    a.setStartValue(float(w.height()))
    a.setEndValue(0.0)
    a.setEasingCurve(QEasingCurve.Type.InCubic)
    a.valueChanged.connect(lambda v: w.setMaximumHeight(int(v)))
    a.finished.connect(end)
    w._fold_anim = a
    a.start()
    return a


# ------------------------------------------------------------------------------------------------ çalışırken ışık
class Shimmer(QWidget):
    """İş sürerken ilerleme çubuğunun dolu kısmında (belirsizken tamamında) akan ince ışık. Yalnız iş sürerken ve
    çubuk görünürken çalışır (sayfa değişince / pencere küçülünce gizlenme olayıyla durur)."""
    PERIOD = 1.6

    def __init__(self, bar):
        super().__init__(bar)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._bar = bar
        self._running = False
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        frames.bind(self._timer, 33)
        self.hide()

    def run(self, on: bool):
        self._running = bool(on) and _win_ok(self._bar)
        if self._running:
            win = self._bar.window()
            if getattr(self, "_watched", None) is not win:      # pencere odağını izle (başka uygulamaya geçince dur)
                win.installEventFilter(self)
                self._watched = win
            self.setGeometry(self._bar.rect())
            self.raise_()
            self.show()
        else:
            self.hide()
        self._sync()

    def _sync(self):
        """Yalnız iş sürerken + çubuk görünürken + pencere odakta ve küçültülmemişken akar (arka planda yük yok)."""
        win = self._bar.window()
        go = self._running and self.isVisible() and win.isActiveWindow() and not win.isMinimized()
        if go and not self._timer.isActive():
            self._clock.restart()
            self._timer.start()
        elif not go:
            self._timer.stop()

    def eventFilter(self, obj, ev):
        if ev.type() in (QEvent.Type.ActivationChange, QEvent.Type.WindowStateChange):
            self._sync()
        return False

    def showEvent(self, e):
        self._sync()

    def hideEvent(self, e):
        self._timer.stop()

    def _tick(self):
        self._t += self._clock.restart() / 1000.0
        if self.geometry() != self._bar.rect():
            self.setGeometry(self._bar.rect())
        self.update()

    def paintEvent(self, e):
        bar = self._bar
        w, h = self.width(), self.height()
        fill = w if bar.maximum() <= bar.minimum() else w * (bar.value() - bar.minimum()) / (bar.maximum() - bar.minimum())
        if fill < 6:
            return
        k = (self._t % self.PERIOD) / self.PERIOD
        band = max(40.0, fill * 0.35)
        x = -band + (fill + band) * k
        x0 = 0.0
        # sağdan sola dillerde (ya da ters görünümde) çubuk sağdan dolar: ışık da sağdaki dolu kısımda, sağdan sola akar
        if (bar.layoutDirection() == Qt.LayoutDirection.RightToLeft) != bar.invertedAppearance():
            x0 = w - fill
            x = w - x - band
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        clip = QPainterPath()
        clip.addRoundedRect(QRectF(x0, 0, fill, h), h / 2, h / 2)
        p.setClipPath(clip)
        g = QLinearGradient(x, 0, x + band, 0)
        c0, c1 = QColor(255, 255, 255, 0), QColor(255, 255, 255, 80)
        g.setColorAt(0.0, c0)
        g.setColorAt(0.5, c1)
        g.setColorAt(1.0, c0)
        p.fillRect(QRectF(x, 0, band, h), g)


# ------------------------------------------------------------------------------------------------ hata sarsılması
class Flash(QWidget):
    """Hedefin kenarında bir an yanan kırmızı çerçeve (hata); söner ve kendini siler."""

    def __init__(self, target: QWidget, color: str, ms: int = 650):
        super().__init__(target)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._col = QColor(color)
        self._a = 1.0
        self.setGeometry(target.rect())
        self.raise_()
        self.show()
        a = QVariantAnimation(self)
        a.setDuration(ms)
        a.setStartValue(1.0)
        a.setEndValue(0.0)
        a.setEasingCurve(QEasingCurve.Type.InQuad)
        a.valueChanged.connect(self._set)
        a.finished.connect(self.deleteLater)
        a.start()

    def _set(self, v):
        self._a = float(v)
        self.update()

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        r = QRectF(self.rect()).adjusted(1, 1, -1, -1)
        rad = min(14.0, r.height() / 2)
        c = QColor(self._col)
        c.setAlphaF(0.10 * self._a)
        p.setBrush(c)
        c2 = QColor(self._col)
        c2.setAlphaF(0.9 * self._a)
        p.setPen(QPen(c2, 2))
        p.drawRoundedRect(r, rad, rad)


def shake(w: QWidget, color: str = ""):
    """Hata: alan sönümlü biçimde yana sarsılır (~0,42 sn) ve kenarı bir an kırmızı yanar. Sonunda yerleşim
    yeniden uygulanır; bu sırada yerleşim değişmiş olsa bile widget doğru yerine döner."""
    if not _win_ok(w) or not w.isVisible() or getattr(w, "_shaking", False):
        return None
    w._shaking = True
    Flash(w, color or theme.DANGER)
    base = w.pos()
    a = QVariantAnimation(w)
    a.setDuration(420)
    a.setStartValue(0.0)
    a.setEndValue(1.0)

    def step(v):
        t = float(v)
        w.move(base.x() + round(9 * math.exp(-4.5 * t) * math.sin(2 * math.pi * 4 * t)), base.y())

    def end():
        w._shaking = False
        w.move(base)
        par = w.parentWidget()
        lay = par.layout() if par is not None else None
        if lay is not None:
            lay.invalidate()
            lay.activate()

    a.valueChanged.connect(step)
    a.finished.connect(end)
    a.start()
    return a
