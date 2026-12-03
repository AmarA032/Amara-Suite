"""Pencerenin üstünde açılan katman + ortada kart (arama penceresi, Yenilikler).

Pencere hafifçe kararır, kart temanın renginde. Pencere büyüyüp küçülünce peşinden gelir. Açıkken:
  - Esc ve kartın dışına tıklamak (basıp bırakmak) kapatır;
  - Tab yalnız kartın içinde döner (arkadaki gizli öğelere gitmez);
  - pencerenin kısayolları (Esc'in iş panelini kapatması, Ctrl+O, Ctrl+J, Ctrl+K…) alttaki uygulamaya geçmez:
    kısayol isteği katmana alınır, tuş katmanın kendisine gelir.
Kapanınca odak eski yerine döner. Animasyonlar açıksa kısa bir belirme (kapanış daha da kısa)."""
from PySide6.QtCore import QEvent, QObject, Qt, QTimer
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QApplication, QFrame, QWidget

from .. import theme
from ..settings import settings

_open: list = []


def current():
    return _open[-1] if _open else None


class _Keys(QObject):
    """Açık katmanın içindeyken kısayol isteklerini katmana al (Ctrl'li tuşlar ve Esc alttaki pencereye gitmesin)."""

    def __init__(self, ov):
        super().__init__(ov)
        self.ov = ov

    def eventFilter(self, obj, ev):  # noqa: N802
        if ev.type() == QEvent.Type.ShortcutOverride and isinstance(obj, QWidget):
            try:
                inside = obj is self.ov or self.ov.isAncestorOf(obj)
            except RuntimeError:
                return False
            if inside and (ev.key() == Qt.Key.Key_Escape or ev.modifiers() & Qt.KeyboardModifier.ControlModifier):
                ev.accept()                     # kısayol değil, normal tuş olarak katmana gelsin
                return True
        return False


class Overlay(QWidget):
    CARD_W = 560
    TOP = 0.16                  # kartın üst kenarı pencere yüksekliğinin bu kadarında (None: ortada)
    DIM = 70                    # karartma (0-255): bulanıklığın üstüne hafif

    def __init__(self, win):
        super().__init__(win)
        self.win = win
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, False)
        self._prev_focus = QApplication.focusWidget()
        self._press_out = False
        th = theme.current()
        self.card = QFrame(self)
        self.card.setObjectName("OverlayCard")
        self.card.setStyleSheet(
            f"QFrame#OverlayCard {{ background: {th['surface']}; border: 1px solid {theme.rgba(th['text'], 0.12)};"
            f" border-radius: 16px; }}")
        self._keys = _Keys(self)
        QApplication.instance().installEventFilter(self._keys)
        win.installEventFilter(self)
        self.setGeometry(win.rect())
        _open.append(self)

    # ------------------------------------------------------------------ yerleşim
    def place(self):
        r = self.win.rect()
        self.setGeometry(r)
        w = min(self.CARD_W, max(320, r.width() - 64))
        self.card.setFixedWidth(w)
        lay = self.card.layout()
        if lay is not None:                     # içerik değişti: önbellekteki eski ölçüyle değil, şimdikiyle ölç
            lay.invalidate()
            hint = lay.heightForWidth(w) if lay.hasHeightForWidth() else lay.sizeHint().height()
        else:
            hint = self.card.sizeHint().height()
        h = min(max(hint, 1), r.height() - 48)
        self.card.setFixedHeight(h)
        if lay is not None:
            lay.activate()
        y = int(r.height() * self.TOP) if self.TOP is not None else (r.height() - h) // 2 - 12
        self.card.move((r.width() - w) // 2, max(24, min(y, r.height() - h - 24)))

    def eventFilter(self, obj, ev):  # noqa: N802
        if obj is self.win and ev.type() == QEvent.Type.Resize:
            self.place()
        return False

    def open(self):
        """Açılış: arkadaki pencere yumuşakça bulanıklaşıp kararır; kart bir tık arkasından %94'ten büyüyerek
        ve belirerek gelir (taşmasız, yaylanmasız). Animasyonlar kapalıysa her şey hemen yerinde."""
        self._bg = _blurred(self.win)             # açılmadan önceki görüntü (katman henüz yok) bulanıklaştırılır
        self.place()
        if settings.get("animations"):
            from .feel import Tween, _PressScale, ease_out

            fx = _PressScale(self.card)
            fx.k, fx.a = 0.94, 0.0
            self.card.setGraphicsEffect(fx)
            self._fade = 0.0

            def step(t):
                self._fade = ease_out(min(1.0, t / 0.8))            # bulanıklık + karartma önde
                c = ease_out(max(0.0, (t - 0.18) / 0.82))           # kart bir tık arkasından
                try:
                    fx.k, fx.a = 0.94 + 0.06 * c, min(1.0, c * 1.4)
                    fx.update()
                except RuntimeError:
                    return
                self.update()

            def done():
                self._fade = 1.0
                try:
                    if self.card.graphicsEffect() is fx:
                        self.card.setGraphicsEffect(None)       # bitti: yazılar keskin
                except RuntimeError:
                    pass
                self.update()
            self._tw = Tween(self, 260, step)
            self._tw.finished.connect(done)
            self.show()
            self.raise_()
            self._tw.start()
        else:
            self._fade = 1.0
            self.show()
            self.raise_()
        self.focus_first()

    def focus_first(self):
        pass

    def close_overlay(self, then=None):
        if getattr(self, "_closing", False):
            return
        self._closing = True
        try:
            QApplication.instance().removeEventFilter(self._keys)
            self.win.removeEventFilter(self)
        except RuntimeError:
            pass
        if self in _open:
            _open.remove(self)
        try:
            if self._prev_focus is not None and self._prev_focus.isVisible():
                self._prev_focus.setFocus()
        except RuntimeError:
            pass

        def gone():
            try:
                self.hide()
                self.deleteLater()
            except RuntimeError:
                pass
            if then is not None:
                QTimer.singleShot(0, then)      # sayfa geçişi karartmayı yakalamasın

        tw = getattr(self, "_tw", None)
        if tw is not None:
            tw.stop()
        if not settings.get("animations") or not self.isVisible():
            gone()
            return
        # kapanış açılıştan kısa: kart hafifçe küçülüp söner, arka plan netleşir
        from .feel import Tween, _PressScale, ease_out

        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        fx = self.card.graphicsEffect()
        if not isinstance(fx, _PressScale):
            fx = _PressScale(self.card)
            self.card.setGraphicsEffect(fx)
        k0, a0, f0 = fx.k, fx.a, getattr(self, "_fade", 1.0)

        def step(t):
            e = ease_out(t)
            try:
                fx.k, fx.a = k0 + (0.97 - k0) * e, a0 * (1 - e)
                fx.update()
            except RuntimeError:
                return
            self._fade = f0 * (1 - e)
            self.update()
        self._tw = Tween(self, 140, step)
        self._tw.finished.connect(gone)
        self._tw.start()

    # ------------------------------------------------------------------ fare / klavye
    def mousePressEvent(self, e):  # noqa: N802
        self._press_out = not self.card.geometry().contains(e.position().toPoint())
        e.accept()

    def mouseReleaseEvent(self, e):  # noqa: N802
        if self._press_out and not self.card.geometry().contains(e.position().toPoint()):
            self.close_overlay()
        self._press_out = False
        e.accept()

    def keyPressEvent(self, e):  # noqa: N802
        if e.key() == Qt.Key.Key_Escape:
            self.close_overlay()
            return
        e.accept()                               # alttaki pencereye gitmesin

    def focusNextPrevChild(self, nxt):  # noqa: N802
        """Tab yalnız kartın içindeki odaklanabilir öğeler arasında döner."""
        items = [w for w in self.card.findChildren(QWidget)
                 if w.isVisible() and w.isEnabled() and w.focusPolicy() & Qt.FocusPolicy.TabFocus]
        if not items:
            return True
        cur = QApplication.focusWidget()
        i = items.index(cur) if cur in items else -1
        items[(i + (1 if nxt else -1)) % len(items)].setFocus(Qt.FocusReason.TabFocusReason)
        return True

    def paintEvent(self, e):  # noqa: N802
        k = getattr(self, "_fade", 1.0)
        p = QPainter(self)
        bg = getattr(self, "_bg", None)
        if bg is not None and not bg.isNull() and k > 0.001:    # arkadaki pencerenin bulanık görüntüsü belirir
            p.setOpacity(k)
            p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
            p.drawPixmap(self.rect(), bg)
            p.setOpacity(1.0)
        p.fillRect(self.rect(), QColor(0, 0, 0, int(self.DIM * k)))
        p.end()


def _blurred(win):
    """Pencerenin o anki görüntüsü, buzlu cam gibi bulanık (küçült → büyüt; hızlı). Alınamazsa None (yalnız karartma)."""
    try:
        from PySide6.QtGui import QPixmap

        pm = win.grab()
        img = pm.toImage()
        w, h = img.width(), img.height()
        if w < 16 or h < 16:
            return None
        smooth, free = Qt.TransformationMode.SmoothTransformation, Qt.AspectRatioMode.IgnoreAspectRatio
        small = img.scaled(max(8, w // 4), max(8, h // 4), free, smooth)        # adım adım küçült: yumuşak bulanık
        small = small.scaled(max(4, w // 14), max(4, h // 14), free, smooth)
        big = small.scaled(max(8, w // 3), max(8, h // 3), free, smooth).scaled(w, h, free, smooth)
        out = QPixmap.fromImage(big)
        out.setDevicePixelRatio(pm.devicePixelRatio())
        return out
    except Exception:  # noqa: BLE001
        return None
