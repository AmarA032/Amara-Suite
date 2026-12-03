"""Ortak arayüz parçaları. Animasyonlar sadece etkileşim anında kısa süre çalışır."""
import math
import time
import weakref
from pathlib import Path

from PySide6.QtCore import (QEasingCurve, QElapsedTimer, QEvent, QObject, QPoint, QPointF, QPropertyAnimation, QRect, QRectF,
                            QSize, Qt, QTimer, QVariantAnimation, Signal)
from PySide6.QtGui import QBrush, QColor, QLinearGradient, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import (QAbstractButton, QButtonGroup, QComboBox, QFileDialog, QFrame, QGraphicsDropShadowEffect,
                             QHBoxLayout, QLabel, QLayout, QPlainTextEdit, QProgressBar, QPushButton, QSizePolicy,
                             QVBoxLayout, QWidget)

from .. import fmt, theme
from ..fonts import spaced, up
from ..i18n import i18n, t, tr
from ..paths import desktop_dir, reveal
from . import feel

# Büyük harf + açık harf aralığı artık hiçbir etikette yok: her başlığın üstündeki aralıklı BÜYÜK HARF
# etiketler "şablon/yapay zekâ işi" görüntüsünün en belirgin işaretiydi; normal yazım hem okunur hem sakin.
CAPS: tuple = ()


def tip(widget, key: str, **kw):
    """Açıklamayı ekrana yazmak yerine üzerine gelince gösterilen ipucu yapar. Yazısız (yalnız simgeli) düğmede ipucu
    aynı zamanda ekran okuyucunun okuyacağı ad olur."""
    def apply(w):
        w.setToolTip(t(key, **kw))
        name_from_tip(w)
    i18n.bind(widget, apply)
    return widget


def name_from_tip(w):
    """Yazısı olmayan düğmenin ekran okuyucu adı = ipucu (ipucu yalnız 'açıklama' olarak okunuyordu, ad boştu)."""
    from PySide6.QtWidgets import QAbstractButton

    if not isinstance(w, QAbstractButton):
        return

    def go():
        try:
            mine = getattr(w, "_tip_name", None)        # adı daha önce BİZ ipucundan mı yazdık
            custom = bool(w.accessibleName()) and w.accessibleName() != mine and w.accessibleName() != w.toolTip()
            if not (w.text() or "").strip():
                if custom:                      # ad zaten verilmiş (anahtarın yanındaki yazı): ipucu açıklama olur
                    w.setAccessibleDescription(w.toolTip())
                else:
                    w.setAccessibleName(w.toolTip())
                    w._tip_name = w.toolTip()
            elif w.accessibleName() == w.toolTip():
                w.setAccessibleName("")         # yazısı sonradan geldi: okunan ad görünen yazı olsun
        except RuntimeError:
            pass
    go()
    QTimer.singleShot(0, w, go)                 # yazı bağlaması ipucundan sonra çalışıyorsa sırası gelince düzelt


def arrow() -> str:
    from ..i18n import RTL
    from ..settings import settings

    if settings.get("uwu"):
        return "♡"
    return "←" if i18n.lang in RTL else "→"


def label(key: str = "", obj: str = "", /, wrap: bool = False, **kw) -> QLabel:
    lb = QLabel()
    if obj:
        lb.setObjectName(obj)
    if key:
        if obj in CAPS:  # dergi tarzı: büyük harf + açık harf aralığı
            i18n.bind(lb, lambda w: w.setText(up(t(key, **kw))))
        else:
            tr(lb, key, **kw)
    if obj in CAPS:
        spaced(lb, 2.6)
    lb.setWordWrap(wrap)
    return lb


# Eski yazı karakteri simgeleri → Lucide simge adı. Buton çağrıları değişmeden gerçek simgeye geçer.
# '■' gibi seçilen rengi gösteren işaretler simge değil, olduğu gibi kalır.
GLYPH_ICONS = {"▤": "folder-open", "▣": "image", "◐": "scan-eye", "⟲": "rotate-ccw", "↺": "rotate-ccw",
               "⤓": "download", "✕": "x", "⏭": "chevrons-right", "♪": "music", "▶": "play", "⎘": "copy",
               "✓": "check", "↗": "external-link", "§": "info", "↻": "refresh-cw", "＋": "plus", "›_": "info",
               "✦": "sparkles", "⚄": "dices", "◉": "coins"}


def button(key: str, obj: str = "", icon: str = "") -> QPushButton:
    from .. import icons

    b = QPushButton()
    if obj:
        b.setObjectName(obj)
    b.setCursor(Qt.CursorShape.PointingHandCursor)
    name = GLYPH_ICONS.get(icon, icon if icons.exists(icon) else "")
    if obj == "Primary":  # ana eylem: yaptığı işi söyleyen düz yazı (sonda ok yok; UwU modunda kalp)
        i18n.bind(b, lambda w: w.setText(t(key) + (f"   {arrow()}" if arrow() == "♡" else "")))
        primary_style(b)
    elif name:
        i18n.bind(b, lambda w: w.setText("  " + t(key)))     # simge ile yazı arası boşluk
        icons.apply(b, name, 16, "muted" if obj == "Ghost" else "text")
    else:
        i18n.bind(b, lambda w: w.setText((icon + "  " if icon else "") + t(key)))
    from .feel import add_ripple

    add_ripple(b)                       # basınca tıklanan noktadan yayılan dalga
    return b


# --------------------------------------------------------------------------- parlama
_glows: "weakref.WeakSet[QPushButton]" = weakref.WeakSet()
_glow_filter = None


def _glow_color(alpha=95) -> QColor:
    c = QColor(theme.current()["accent"])
    c.setAlpha(alpha)
    return c


class _GlowFilter(QObject):
    """Ana butonların altındaki renkli ışık: üzerine gelince büyür (160 ms)."""

    def eventFilter(self, obj, ev):
        et = ev.type()
        if et in (QEvent.Type.Enter, QEvent.Type.Leave):
            eff = obj.graphicsEffect()
            if isinstance(eff, QGraphicsDropShadowEffect) and obj.isEnabled():
                anim = QPropertyAnimation(eff, b"blurRadius", obj)
                anim.setDuration(180)
                anim.setEndValue(34.0 if et == QEvent.Type.Enter else 18.0)
                anim.setEasingCurve(QEasingCurve.Type.OutCubic)
                anim.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)
        elif et == QEvent.Type.EnabledChange:
            eff = obj.graphicsEffect()
            if eff:
                eff.setEnabled(obj.isEnabled())
        return False


def glow(btn: QPushButton):
    global _glow_filter
    if _glow_filter is None:
        _glow_filter = _GlowFilter()
    eff = QGraphicsDropShadowEffect(btn)
    eff.setOffset(0, 8)
    eff.setBlurRadius(18)
    eff.setColor(_glow_color())
    btn.setGraphicsEffect(eff)
    btn.installEventFilter(_glow_filter)
    _glows.add(btn)


def refresh_glows():
    for b in list(_glows):
        try:
            eff = b.graphicsEffect()
            if isinstance(eff, QGraphicsDropShadowEffect):
                eff.setColor(_glow_color())
        except RuntimeError:
            pass


def primary_style(b: QPushButton):
    """Ana eylem butonu: dolu renk, normal yazım, tam genişlik değil. Altındaki renkli parlama kaldırıldı
    (her ana butonun altında aynı ışık, hazır şablon görüntüsü veriyordu)."""
    b.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Fixed)
    b.setMinimumWidth(168)


def hbox(*items, spacing=10, margins=(0, 0, 0, 0)) -> QHBoxLayout:
    lay = QHBoxLayout()
    lay.setSpacing(spacing)
    lay.setContentsMargins(*margins)
    for it in items:
        if it is None:
            lay.addStretch(1)
        elif isinstance(it, int):
            lay.addSpacing(it)
        elif isinstance(it, QWidget):
            lay.addWidget(it)
        else:
            lay.addLayout(it)
    return lay


def field(key: str, widget: QWidget, stretch: bool = True) -> QVBoxLayout:
    """Üstte küçük başlık, altında kontrol."""
    lay = QVBoxLayout()
    lay.setSpacing(2)
    lay.setContentsMargins(0, 0, 0, 0)    # bir widget'a takılınca Qt'nin varsayılan ~9 px'i alanı içeri itiyordu (hizasız)
    lay.addWidget(label(key, "FieldLabel"))
    lay.addWidget(widget)
    if not stretch:
        widget.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Fixed)
    return lay


def top_light(w, radius: float, alpha: float = 0.11):
    """Kutunun yalnız ÜST kenarına ince ışık (yanlar ve alt kendi soluk çizgisinde kalır): üstten ışık alan cam.
    Ortada en parlak, iki uca doğru söner; köşe kavislerinin başını hafifçe izler."""
    r = QRectF(w.rect()).adjusted(0.5, 0.5, -0.5, -0.5)
    if r.width() < 2 * radius + 8:
        return
    g = QLinearGradient(r.left(), 0, r.right(), 0)
    c = QColor(255, 255, 255, 0)
    g.setColorAt(0.0, c)
    c.setAlphaF(alpha)
    g.setColorAt(0.2, c)
    g.setColorAt(0.8, c)
    c.setAlphaF(0.0)
    g.setColorAt(1.0, c)
    path = QPainterPath()
    path.addRoundedRect(r, radius - 0.5, radius - 0.5)
    p = QPainter(w)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setClipRect(QRectF(0, 0, w.width(), radius * 0.45))
    p.setPen(QPen(QBrush(g), 1.0))
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.drawPath(path)
    p.end()


class Card(QFrame):
    def __init__(self, spacing=12, margins=(18, 16, 18, 16)):
        super().__init__()
        self.setObjectName("Card")
        self.lay = QVBoxLayout(self)
        self.lay.setSpacing(spacing)
        self.lay.setContentsMargins(*margins)
        # Ufuk modu: fare kartın üstünde / yakınındayken kenarında silik bir ışık yanar (uygulama tek parça dursun)
        self._rim_a = 0.0
        self._rimf = None
        self._rim_clock = QElapsedTimer()
        self._rim_live = False

    def add(self, item):
        if isinstance(item, QWidget):
            self.lay.addWidget(item)
        else:
            self.lay.addLayout(item)
        return item

    def showEvent(self, e):
        super().showEvent(e)
        if not self._rim_live:              # yalnız görünen kartlar kare saatini dinler
            from . import ufuk

            ufuk.state.ticked.connect(self._rim_tick)
            self._rim_live = True

    def hideEvent(self, e):
        super().hideEvent(e)
        if self._rim_live:
            from . import ufuk

            try:
                ufuk.state.ticked.disconnect(self._rim_tick)
            except (RuntimeError, TypeError):
                pass
            self._rim_live = False
        self._rim_a = 0.0

    def _rim_tick(self):
        from . import ufuk

        gp = ufuk.state.cursor if ufuk.state.on else None
        want = 0.0
        if gp is not None:
            m = self.mapFromGlobal(gp)
            r = self.rect()
            out = math.hypot(max(r.left() - m.x(), 0, m.x() - r.right()), max(r.top() - m.y(), 0, m.y() - r.bottom()))
            want = max(0.0, 1.0 - out / 70.0)
        if want <= 0.0 and self._rim_a <= 0.0:
            return                          # fare uzakta: hiçbir şey yapma
        dt = min(0.1, self._rim_clock.restart() / 1000.0) if self._rim_clock.isValid() else 1 / 60
        if not self._rim_clock.isValid():
            self._rim_clock.start()
        if self._rimf is None:
            self._rimf = ufuk.RimFollower()
        self._rimf.update_from(self, dt, gp)
        self._rim_a += (want - self._rim_a) * min(1.0, dt / 0.16)
        if self._rim_a < 0.01 and want <= 0.0:
            self._rim_a = 0.0
            self._rim_clock.invalidate()
        self.update(ufuk.rim_region(self.rect().adjusted(1, 1, -1, -1)))

    def paintEvent(self, e):
        super().paintEvent(e)
        th = theme.current()
        if th.get("glass") and th.get("dark", True) and e.rect().top() < 8:
            top_light(self, 18)
        if self._rim_a > 0.01 and self._rimf is not None:
            from . import ufuk

            p = QPainter(self)
            p.setOpacity(0.6 * self._rim_a)
            ufuk.paint_rim(p, QRectF(self.rect()).adjusted(1, 1, -1, -1), 17, self._rimf.shown(),
                           heat=min(0.62, self._rimf.heat))
            p.end()


class Hairline(QWidget):
    """İnce, sağa doğru kaybolan renkli çizgi (dergi sayfası ayracı)."""

    def __init__(self, height=2):
        super().__init__()
        self.setFixedHeight(height)

    def paintEvent(self, e):
        """1 px ince ayırıcı çizgi. (Başındaki kısa kırmızı vurgu kaldırıldı: bilgi taşımayan süstü.)"""
        th = theme.current()
        p = QPainter(self)
        line = QColor(th["text"])
        line.setAlphaF(0.13)
        p.fillRect(0, self.height() - 1, self.width(), 1, line)


class PageHeader(QWidget):
    """Sayfa başlığı: serif başlık (normal yazım) + altında sayfanın ne işe yaradığını söyleyen tek satır.
    Eskiden üstte 'N° 04 — VİDEO' etiketi ve altta kırmızı çizgi vardı: sayfalar bir sıra değil, kategori
    zaten kenar çubuğunda yazıyor; ikisi de bilgi taşımayan süstü."""

    def __init__(self, pid: str, index: int = 0, cat_key: str = ""):
        super().__init__()
        row = QHBoxLayout(self)
        row.setContentsMargins(0, 10, 0, 10)
        row.setSpacing(16)
        col = QVBoxLayout()
        col.setContentsMargins(0, 0, 0, 0)
        col.setSpacing(0)
        row.addLayout(col, 1)
        self._row = row
        title = QLabel()
        title.setObjectName("PageTitle")
        title.setWordWrap(True)
        i18n.bind(title, lambda w: w.setText(t(f"page.{pid}.title")))
        sub = QLabel()
        sub.setObjectName("PageSub")
        sub.setWordWrap(True)
        i18n.bind(sub, lambda w: w.setText(t(f"page.{pid}.sub")))
        col.addWidget(title)
        col.addSpacing(6)
        col.addWidget(sub)

    def add_action(self, w: QWidget):
        """Başlığın sağına küçük bir düğme (ör. 'Kayıtlı ayarlar')."""
        self._row.addWidget(w, 0, Qt.AlignmentFlag.AlignTop)


class NoWheelCombo(QComboBox):
    """Sayfayı kaydırırken yanlışlıkla seçimin değişmesini engeller."""

    def __init__(self):
        super().__init__()
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def minimumSizeHint(self):  # noqa: N802
        # Tercih edilen genişlik en uzun seçeneğe göre; ama pencere daralınca kutu küçülebilsin
        # (yoksa uzun çevirilerde sayfa yana taşıp yatay kaydırma çubuğu çıkıyordu).
        s = super().minimumSizeHint()
        return QSize(min(s.width(), 150), s.height())

    def wheelEvent(self, e):
        if self.hasFocus() and self.view().isVisible():
            super().wheelEvent(e)
        else:
            e.ignore()


def combo(keys=None, items=None) -> NoWheelCombo:
    """keys: çevrilecek anahtarlar, items: (görünen metin, veri) çiftleri."""
    from ..i18n import tr_items

    c = NoWheelCombo()
    if keys:
        tr_items(c, keys)
    for text, data in items or []:
        c.addItem(text, data)
    return c


# --------------------------------------------------------------------------- sürükle bırak
_EXT_ORDER = ["mp4", "mkv", "mov", "webm", "avi", "mp3", "wav", "flac", "m4a", "ogg", "png", "jpg", "jpeg", "webp",
              "gif", "heic", "avif", "bmp", "tiff"]
FULL_H, SLIM_H = 112, 46
DEMO_H = 148            # solunda canlı gösteri varken tam hâl (gösteri 120 + kenar boşlukları)


def _rim_cursor(widget):
    """İmleç bu pencerenin üstündeyse küresel konumu, değilse None (ışık yavaşça döner)."""
    from PySide6.QtGui import QCursor

    pos = QCursor.pos()
    return pos if widget.window().frameGeometry().contains(pos) else None


class DropZone(QFrame):
    """Dosya bırakma alanı. Sayfada dosya seçilince ince bir 'değiştir' şeridine döner (yer kaplamasın),
    temizlenince eski haline büyür. Sürüklerken kesikli kenar akar. set_demo ile solunda aracın canlı
    gösterisi durur (yalnız tam hâlde ve sayfa genişliği yetiyorsa)."""
    files = Signal(list)

    def __init__(self, hint_key: str, exts=None, multi=False, icon="", folder_btn=False):
        super().__init__()
        from . import ufuk

        self._rim_on = ufuk.state.on
        self._rimf = ufuk.RimFollower()          # kenar ışığı fareyi izler
        self._glass = False                      # cam kutu olarak mı çiziliyor (Ufuk ekran kartı + ayar)
        self._rim_clock = QElapsedTimer()
        ufuk.state.changed.connect(self._ufuk_changed)
        ufuk.state.ticked.connect(self._rim_tick)
        self.setObjectName("DropZone")
        self.setAcceptDrops(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)     # Tab ile gelinir, Enter / Boşluk dosya seçtirir
        i18n.bind(self, lambda w: w.setAccessibleName(t("drop.choose")))
        self.setMinimumHeight(FULL_H)
        self.exts = {e.lower() for e in (exts or [])}
        self.multi = multi
        self._slim = False
        self._dash = 0.0
        self._drag_on = False
        self._reject = False                     # sürüklenen dosya bu araca uymuyor (bırakmadan söylenir)
        self.demo = None
        self._demo_fits = True
        tip(self, hint_key)  # ayrıntılı açıklama sadece ipucunda
        self._outer = QHBoxLayout(self)          # [gösteri] [yazılar]; Arapçada kendiliğinden aynalanır
        self._outer.setContentsMargins(16, 12, 16, 12)
        self._outer.setSpacing(18)
        lay = QVBoxLayout()
        lay.setSpacing(4)
        self._outer.addLayout(lay, 1)
        lay.addStretch(1)
        # sade: başlık, 'ya da tıkla', altında kabul edilen türler (ortadaki dev '+' süsü kaldırıldı)
        self._title_key = "drop.short_multi" if multi else "drop.short"
        self._title = label(self._title_key, "DropTitle")
        self._title.setAlignment(Qt.AlignmentFlag.AlignCenter)
        lay.addWidget(self._title)
        row = [label("drop.or_click", "Muted")]
        self._fmt = QLabel(self._formats(), self)    # ebeveynli: yoksa görünür yapılınca bir an ayrı pencere açılıyordu
        self._fmt.setObjectName("Hint")
        self._fmt.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._fmt.setVisible(bool(self._fmt.text()))
        self._folder_btn = None
        if folder_btn:
            b = button("drop.pick_folder", "Ghost")
            b.clicked.connect(self._pick_folder)
            row += [label("", "Muted"), b]
            self._folder_btn = b
        self._row = QWidget()
        self._row.setLayout(hbox(None, *row, None, spacing=4))
        lay.addWidget(self._row)
        lay.addSpacing(2)
        lay.addWidget(self._fmt)
        self._swap_key = "drop.swap_multi" if multi else "drop.swap"
        self._swap = label(self._swap_key, "Muted")
        self._swap.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._swap.hide()
        lay.addWidget(self._swap)
        lay.addStretch(1)
        self._h_anim = QVariantAnimation(self)
        self._h_anim.setDuration(220)
        self._h_anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._h_anim.valueChanged.connect(lambda v: self.setFixedHeight(int(v)))
        self._h_anim.finished.connect(self._anim_done)
        self._ants = QVariantAnimation(self)        # sürüklerken akan kesikli kenar
        self._ants.setStartValue(0.0)
        self._ants.setEndValue(16.0)
        self._ants.setDuration(900)
        self._ants.setLoopCount(-1)
        self._ants.valueChanged.connect(self._on_ants)

    def _formats(self) -> str:
        if not self.exts:
            return ""
        names = sorted({e.lstrip(".") for e in self.exts},
                       key=lambda e: (_EXT_ORDER.index(e) if e in _EXT_ORDER else 99, e))
        shown = [n.upper() for n in names[:5]]
        rest = len(names) - len(shown)
        return ", ".join(shown) + (f" +{rest}" if rest > 0 else "")

    # ------------------------------------------------------------------ canlı gösteri
    def set_demo(self, pid: str):
        """Aracın canlı gösterisini alanın soluna koyar; gösterisi olmayan araçta bir şey yapmaz."""
        from .demos import make

        if self.demo is None:
            self.demo = make(pid)
            if self.demo is not None:
                self._outer.insertWidget(0, self.demo, 0, Qt.AlignmentFlag.AlignVCenter)
                if not self._slim:
                    self._anim_done()
        return self.demo

    def fit_demo(self, avail: int):
        """Sayfanın verdiği genişlikte gösteri + yazılar sığıyor mu; sığmıyorsa yalnız yazılar (yan kaydırma yok)."""
        if self.demo is None:
            return
        m = self._outer.contentsMargins()
        text = max(w.sizeHint().width() for w in (self._title, self._row, self._fmt))
        fits = avail >= m.left() + m.right() + self.demo.width() + self._outer.spacing() + text
        if fits != self._demo_fits:
            self._demo_fits = fits
            if not self._slim and self._h_anim.state() != QVariantAnimation.State.Running:
                self._anim_done()

    def _full_h(self) -> int:
        return DEMO_H if self.demo is not None and self._demo_fits else FULL_H

    # ------------------------------------------------------------------ ince / tam hal
    def set_slim(self, on: bool):
        from ..settings import settings

        if on == self._slim:
            return
        self._slim = on
        for w in (self._title, self._row):
            w.setVisible(not on)
        self._fmt.setVisible(not on and bool(self._fmt.text()))
        self._swap.setVisible(on)
        if self.demo is not None and on:
            self.demo.hide()                     # büyürken değil, büyüme bitince geri gelir (_anim_done)
        start = self.height()
        end = SLIM_H if on else self._full_h()
        self.setMinimumHeight(0)
        if not settings.get("animations") or not self.isVisible():
            self._h_anim.stop()
            self._anim_done()
            return
        self._h_anim.stop()
        self._h_anim.setStartValue(float(start))
        self._h_anim.setEndValue(float(end))
        self._h_anim.start()

    def _anim_done(self):
        self.setMinimumHeight(SLIM_H if self._slim else self._full_h())
        self.setMaximumHeight(SLIM_H if self._slim else 16777215)
        if self.demo is not None:
            self.demo.setVisible(not self._slim and self._demo_fits)

    def _on_ants(self, v):
        self._dash = float(v)
        self.update()

    def _ufuk_changed(self):
        from . import ufuk

        self._rim_on = ufuk.state.on
        self.update()

    def _glass_sync(self, dt: float, off: bool = False):
        """Ufuk (ekran kartı) + ayar açıkken kutu cam gibi çizilir: yerini arka plana bildirir. Ana ekrandakinden
        farkı: fareyle gelen şey mercek kabarması değil, kenarda dolaşan ufuk çizgisi (paint_rim)."""
        from ..settings import settings
        from . import ufuk

        st = ufuk.state
        bd = getattr(self.window(), "backdrop", None)
        on = (not off and not self._slim and bool(settings.get("glass_box")) and st.on and bd is not None
              and isinstance(getattr(bd, "_orb", None), QWidget) and self.height() >= 96)
        if on:
            p0 = bd.mapFromGlobal(self.mapToGlobal(QPoint(0, 0)))
            hw, hh = self.width() / 2 - 1, self.height() / 2 - 1
            st.glass = (p0.x() + self.width() / 2, p0.y() + self.height() / 2, hw, hh, 16.0)
            st.glass_owner, st.glass_lens, st.glass_bevel = self, 0.0, min(46.0, 0.9 * min(hw, hh))
            st.glass_a = ufuk.shown_opacity(self)
            st.glass_k += ((1.0 if getattr(self, "_drag_on", False) else 0.0) - st.glass_k) * min(1.0, dt / 0.15)
        elif st.glass_owner is self:
            st.glass, st.glass_owner = None, None
        if on != self._glass:
            self._glass = on
            self.setProperty("glass", "true" if on else "false")
            self.style().unpolish(self)
            self.style().polish(self)
            self.update()

    def showEvent(self, e):
        super().showEvent(e)
        if self._rim_on:
            self._glass_sync(0.0)           # ilk boyamadan önce: bir an düz kutu görünüp cama dönmesin

    def hideEvent(self, e):
        super().hideEvent(e)
        from . import ufuk

        if ufuk.state.glass_owner is self:  # sayfa değişti: cam hemen kalksın (yeni sayfanın üstünde bir an kalıyordu)
            ufuk.state.glass, ufuk.state.glass_owner = None, None

    def _rim_tick(self):
        if self._rim_on and self.isVisible():
            from . import ufuk

            dt = min(0.1, self._rim_clock.restart() / 1000.0) if self._rim_clock.isValid() else 1 / 60
            if not self._rim_clock.isValid():
                self._rim_clock.start()
            self._rimf.update_from(self, dt, _rim_cursor(self))
            self._glass_sync(dt)
            self.update(ufuk.rim_region(self.rect().adjusted(1, 1, -1, -1)))
        elif self._glass:
            self._glass_sync(0.0, off=True)

    def paintEvent(self, e):
        super().paintEvent(e)
        if self._rim_on:                # Ufuk modu: kürenin ışığı kenarda dolaşır (aynı açı)
            from . import ufuk

            p = QPainter(self)
            ufuk.paint_rim(p, QRectF(self.rect()).adjusted(1, 1, -1, -1), 16, self._rimf.shown(),
                           heat=self._rimf.heat)
            p.end()
        if self._reject:                 # uymayan dosya: kırmızı kesik kenar, hafif kırmızı zemin (akmaz)
            p = QPainter(self)
            p.setRenderHint(QPainter.RenderHint.Antialiasing)
            bad = QColor(theme.DANGER)
            fill = QColor(bad)
            fill.setAlphaF(0.06)
            p.setBrush(fill)
            pen = QPen(bad, 1.4, Qt.PenStyle.CustomDashLine)
            pen.setDashPattern([5, 3])
            p.setPen(pen)
            p.drawRoundedRect(QRectF(self.rect()).adjusted(1, 1, -1, -1), 16, 16)
            return
        if not self._drag_on:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        pen = QPen(QColor(theme.current()["accent2"]), 1.4, Qt.PenStyle.CustomDashLine)
        pen.setDashPattern([5, 3])
        pen.setDashOffset(-self._dash / 1.4)
        p.setPen(pen)
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawRoundedRect(QRectF(self.rect()).adjusted(1, 1, -1, -1), 16, 16)

    def _accept(self, path: Path) -> bool:
        return path.is_file() and (not self.exts or path.suffix.lower() in self.exts)

    def accepts(self, mime) -> bool:
        """Sürüklenenlerden en az biri bu alana uyuyor mu (bırakınca alınacak olanlarla aynı ölçü). Klasörün içi
        taranmaz (sürüklerken her harekette çalışır): çoklu alanda klasör uygun sayılır."""
        for url in mime.urls():
            if not url.isLocalFile():
                continue
            p = Path(url.toLocalFile())
            if (self.multi and p.is_dir()) or self._accept(p):
                return True
        return False

    def _set_drag(self, on, ok=True):
        from ..settings import settings

        good, bad = bool(on and ok), bool(on and not ok)
        if bad != self._reject:
            self._reject = bad
            if bad:
                self._title.setText(t("drop.reject"))
                self._fmt.setText(t("drop.reject_fmt", fmt=self._formats()) if self._formats() else "")
                self._fmt.setVisible(bool(self._fmt.text()) and not self._slim)
                self._swap.setText(t("drop.reject"))
            else:
                self._title.setText(t(self._title_key))
                self._fmt.setText(self._formats())
                self._fmt.setVisible(bool(self._fmt.text()) and not self._slim)
                self._swap.setText(t(self._swap_key))
        self._drag_on = good
        self.setProperty("drag", "true" if good else "false")
        self.style().unpolish(self)
        self.style().polish(self)
        if good and settings.get("animations"):
            self._ants.start()
        else:
            self._ants.stop()
        self.update()

    def dragEnterEvent(self, e):
        from .result import is_own_drag

        if e.mimeData().hasUrls() and not is_own_drag(e.mimeData()):
            ok = self.accepts(e.mimeData())
            if ok:
                e.acceptProposedAction()
            else:                                    # olaylar gelsin ama imleç 'bırakılamaz' göstersin
                e.setDropAction(Qt.DropAction.IgnoreAction)
                e.accept()
            self._set_drag(True, ok)
        else:
            e.ignore()

    def dragMoveEvent(self, e):
        if self._reject:
            e.setDropAction(Qt.DropAction.IgnoreAction)
            e.accept()
        elif self._drag_on:
            e.acceptProposedAction()

    def dragLeaveEvent(self, e):
        self._set_drag(False)

    def dropEvent(self, e):
        self._set_drag(False)
        paths = []
        for url in e.mimeData().urls():
            p = Path(url.toLocalFile())
            if p.is_dir() and self.multi:
                paths += [q for q in sorted(p.rglob("*")) if self._accept(q)]
            elif self._accept(p):
                paths.append(p)
        if not self.multi:
            paths = paths[:1]
        if paths:
            from .. import sounds

            sounds.play("drop")                                      # cama hafif bir tık (kısık)
            bd = getattr(self.window(), "backdrop", None)
            if bd is not None and hasattr(bd, "ufuk_wave"):          # bırakılan yerden şok dalgası
                from PySide6.QtGui import QCursor

                bd.ufuk_wave(QCursor.pos())
            self.files.emit([str(p) for p in paths])
        else:
            from ..notify import notify

            feel.shake(self)
            notify(t("drop.unsupported"), "", "warning")

    def mouseReleaseEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton and self.rect().contains(e.position().toPoint()):
            self.pick()

    def keyPressEvent(self, e):
        if self.hasFocus() and e.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter, Qt.Key.Key_Space):
            self.pick()
            return
        super().keyPressEvent(e)

    def pick(self):
        """Dosya penceresi (tıklama, Enter / Boşluk, Ctrl+O)."""
        pattern = " ".join(f"*{x}" for x in sorted(self.exts)) or "*"
        filt = f"{t('drop.supported')} ({pattern});;{t('drop.all_files')} (*)"
        start = str(desktop_dir())
        if self.multi:
            got, _ = QFileDialog.getOpenFileNames(self, t("drop.choose"), start, filt)
        else:
            one, _ = QFileDialog.getOpenFileName(self, t("drop.choose"), start, filt)
            got = [one] if one else []
        if got:
            self.files.emit(got)

    def _pick_folder(self):
        d = QFileDialog.getExistingDirectory(self, t("drop.pick_folder"), str(desktop_dir()))
        if d:
            paths = [str(q) for q in sorted(Path(d).rglob("*")) if self._accept(q)]
            if paths:
                self.files.emit(paths)
            else:
                from ..notify import notify

                notify(t("drop.folder_empty"), d, "warning")


class _Sweep(QWidget):
    """Dosya kartının üstünden geçen ışık (okunurken): soluk, eğik bir parıltı ve altta kenar boyunca kayan, ufuk
    renklerinde ince bir çizgi. Tıklamaları geçirir; ~1,3 sn'de bir tur."""

    def __init__(self, parent):
        super().__init__(parent)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._t = 0.0
        self._an = QVariantAnimation(self)
        self._an.setDuration(1300)
        self._an.setStartValue(0.0)
        self._an.setEndValue(1.0)
        self._an.setLoopCount(-1)
        self._an.valueChanged.connect(self._step)
        self.hide()

    def _step(self, v):
        self._t = float(v)
        self.update()

    def start(self):
        self.show()
        if self._an.state() != QVariantAnimation.State.Running:
            self._an.start()

    def stop(self):
        self._an.stop()
        self.hide()

    def hideEvent(self, e):
        super().hideEvent(e)
        self._an.stop()

    def paintEvent(self, e):
        from PySide6.QtGui import QLinearGradient

        from . import ufuk

        if self._an.state() != QVariantAnimation.State.Running:
            return                                         # kart gizlenip yeniden açıldıysa durgun bir bant kalmasın
        w, h = self.width(), self.height()
        x = -0.35 * w + 1.7 * w * self._t                  # soldan sağa, kartın dışından dışına
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        clip = QPainterPath()
        clip.addRoundedRect(QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5), 10, 10)
        p.setClipPath(clip)
        band = QLinearGradient(QPointF(x - 0.22 * w, 0), QPointF(x + 0.22 * w, h * 0.35))
        band.setColorAt(0.0, QColor(255, 255, 255, 0))
        band.setColorAt(0.5, QColor(255, 255, 255, 20))
        band.setColorAt(1.0, QColor(255, 255, 255, 0))
        p.fillRect(self.rect(), band)
        warm = [int(255 * min(1.0, v)) for v in ufuk.state.warm] if ufuk.state.on else [255, 170, 90]
        cool = [int(255 * min(1.0, v)) for v in ufuk.state.cool] if ufuk.state.on else [110, 160, 255]
        line = QLinearGradient(QPointF(x - 0.20 * w, 0), QPointF(x + 0.20 * w, 0))
        line.setColorAt(0.0, QColor(*cool, 0))
        line.setColorAt(0.35, QColor(*cool, 150))
        line.setColorAt(0.5, QColor(255, 255, 255, 235))
        line.setColorAt(0.65, QColor(*warm, 150))
        line.setColorAt(1.0, QColor(*warm, 0))
        p.fillRect(QRectF(0, h - 2.0, w, 1.6), line)


class FileChip(QFrame):
    """Seçili dosya + bilgi satırı + temizle butonu."""
    cleared = Signal()
    visible_changed = Signal(bool)

    def setVisible(self, on):  # noqa: N802  (show/hide da buradan geçer)
        was = not self.isHidden()
        if self._folding and on:            # katlanırken yeni dosya geldi: katlanmayı bırak, açık kal
            self._folding = False
            feel.reveal(self, 0)
        super().setVisible(on)
        if on and not was:
            feel.reveal(self)               # yükseklikten açılarak belirir
        if bool(on) != was:
            self.visible_changed.emit(bool(on))

    def __init__(self):
        super().__init__()
        self._folding = False
        self.setObjectName("FileChip")
        row = QHBoxLayout(self)
        row.setContentsMargins(12, 8, 8, 8)
        col = QVBoxLayout()
        col.setSpacing(0)
        self.name = QLabel()
        self.name.setStyleSheet("font-size: 11pt;")
        self.info = QLabel()
        self.info.setObjectName("Muted")
        col.addWidget(self.name)
        col.addWidget(self.info)
        row.addLayout(col, 1)
        x = QPushButton()
        x.setObjectName("Ghost")
        x.setFixedWidth(32)
        from .. import icons

        icons.apply(x, "x", 15, "muted")
        tip(x, "common.clear")
        x.setCursor(Qt.CursorShape.PointingHandCursor)
        x.clicked.connect(self._clear)
        row.addWidget(x)
        self.hide()

    def _tint_off(self):
        from . import ufuk

        self._tint_path = None
        ufuk.tint_clear()

    def set_file(self, path: str, info: str = ""):
        from . import ufuk

        if path != getattr(self, "_tint_path", None):          # Ufuk ışığı bu dosyanın renklerine doğru kayar
            self._tint_path = path
            ufuk.tint_from_file(path)
        p = Path(path)
        self.name.setText(p.name)
        size = fmt.size(p.stat().st_size) if p.exists() else ""
        self.info.setText(" · ".join(x for x in (size, info) if x))
        self.show()
        self._loading(info == t("common.reading"))

    # ---------------------------------------------------------------- okunurken ışık süpürmesi
    def _loading(self, on: bool):
        """Dosya okunurken kartın üstünden ufuk ışığı geçer (dönen simge yerine); bilgiler gelince ışık durur,
        bilgi satırı yumuşakça belirir."""
        from ..settings import settings

        sw = getattr(self, "_sweep", None)
        was = sw is not None and sw.isVisible()
        if on and settings.get("animations"):
            if sw is None:
                sw = self._sweep = _Sweep(self)
            sw.setGeometry(self.rect())
            sw.raise_()
            sw.start()
        elif was:
            sw.stop()
            from .feel import fade_in_widget

            fade_in_widget(self.info, 320)

    def resizeEvent(self, e):
        super().resizeEvent(e)
        sw = getattr(self, "_sweep", None)
        if sw is not None:
            sw.setGeometry(self.rect())

    def set_many(self, paths):
        n = len(paths)
        self.name.setText(t("files.selected", n=n))
        total = sum(Path(p).stat().st_size for p in paths if Path(p).exists())
        self.info.setText(fmt.size(total))
        self.show()

    def _clear(self):
        """Sayfa durumu hemen sıfırlanır; çip katlanarak kapanır, bırakma alanı ondan sonra büyür."""
        if feel._win_ok(self) and self.isVisible():
            self._folding = True
            self._tint_off()
            self.cleared.emit()

            def done():
                if self._folding:
                    self._folding = False
                    self.hide()

            feel.fold(self, done)
            return
        self.hide()
        self._tint_off()
        self.cleared.emit()


# --------------------------------------------------------------------------- günlük
class LogPanel(QWidget):
    def __init__(self, open_=False):
        super().__init__()
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.setSpacing(6)
        self.toggle = QPushButton()
        self.toggle.setObjectName("Ghost")
        self.toggle.setCursor(Qt.CursorShape.PointingHandCursor)
        self.toggle.clicked.connect(self._flip)
        lay.addLayout(hbox(self.toggle, None))
        self.box = QPlainTextEdit()
        self.box.setObjectName("Log")
        self.box.setReadOnly(True)
        self.box.setMaximumBlockCount(600)
        self.box.setFixedHeight(150)
        lay.addWidget(self.box)
        self._open = open_
        self.box.setVisible(open_)
        i18n.bind(self, lambda w: w._label())

    def _label(self):
        self.toggle.setText(t("log.title"))
        if getattr(self.toggle, "_chev", None) is None:
            chevron(self.toggle, lambda: self._open)
        self.toggle._chev.place()

    def _flip(self):
        self._open = not self._open
        self.box.setVisible(self._open)
        self._label()

    def append(self, msg: str):
        self.box.appendPlainText(f"[{time.strftime('%H:%M:%S')}] {msg}")


# --------------------------------------------------------------------------- iş çubuğu
class JobBar(QWidget):
    """İlerleme çubuğu + yüzde + iptal + 'klasörde göster'. Altında küçük bir satır: şu anki adım ve kalan süre
    ('Kareler çıkarılıyor… · ~1:20 kaldı'). Adım, işin günlüğüne yazdığı '…' ile biten durum mesajlarından gelir."""
    cancel = Signal()

    def __init__(self):
        super().__init__()
        outer = QVBoxLayout(self)       # üstte ilerleme satırı, iş bitince altında sonuç kartı
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(14)
        lay = QHBoxLayout()
        lay.setSpacing(10)
        top = QVBoxLayout()
        top.setSpacing(4)
        top.addLayout(lay)
        from .numroll import RollLabel

        self.info = RollLabel("", 380)      # kalan süre: değişen hane yuvarlanır
        self.info.setObjectName("Hint")
        self.info.hide()
        top.addWidget(self.info)
        outer.addLayout(top)
        from PySide6.QtCore import QTimer

        self._tick = QTimer(self)           # kalan süre her saniye geri saysın
        self._tick.setInterval(1000)
        self._tick.timeout.connect(self._refresh_info)
        self._t0 = 0.0
        self._eta = None                    # (tahmin sn, tahminin yapıldığı an)
        self._step = ""
        self._outer = outer
        self._src = ""
        self.result = None
        self.bar = QProgressBar()
        self.bar.setTextVisible(False)
        self.bar.setRange(0, 100)
        self.pct = RollLabel("0%", 220)
        self.pct.setObjectName("Muted")
        self.pct.setFixedWidth(44)
        self.btn_cancel = button("job.cancel", "Danger")
        self.btn_cancel.clicked.connect(lambda _checked=False: self.cancel.emit())
        self.btn_open = button("job.show", "Ghost", "▤")
        self.btn_open.clicked.connect(lambda: reveal(self._out) if self._out else None)
        self.btn_copy = button("job.copy_error", "Ghost", "copy")   # iş hata verince: destek için ayrıntı
        self.btn_copy.clicked.connect(self._copy_error)
        lay.addWidget(self.bar, 1)
        lay.addWidget(self.pct)
        lay.addWidget(self.btn_cancel)
        lay.addWidget(self.btn_open)
        lay.addWidget(self.btn_copy)
        self.btn_copy.hide()
        self._detail = ""
        self._out = ""
        self._anim = QPropertyAnimation(self.bar, b"value", self)
        self._anim.setDuration(240)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._shimmer = None
        self.hide()

    def set_source(self, src: str):
        """Sonuç kartının 'önce' tarafı için işin kaynak dosyası (yoksa kart gösterilmez)."""
        self._src = str(src or "")

    def _copy_error(self):
        from PySide6.QtCore import QTimer
        from PySide6.QtWidgets import QApplication

        QApplication.clipboard().setText(self._detail)
        self.btn_copy.setText(t("job.copied"))
        QTimer.singleShot(1800, lambda: self.btn_copy.setText(t("job.copy_error")) if self._detail else None)

    def _shine(self, on: bool):
        if on and self._shimmer is None:
            self._shimmer = feel.Shimmer(self.bar)
        if self._shimmer is not None:
            self._shimmer.run(on)

    def start(self):
        self._out = ""
        self._t0 = time.monotonic()
        self._eta = None
        self._step = ""
        self.info.setText("")
        self.info.hide()
        self._tick.start()
        if self.result is not None:
            rise = getattr(self.result, "_rise", None)
            if rise is not None:
                try:
                    rise.finish()           # önceki kartın doğuşu sürüyorsa hemen bitsin
                except RuntimeError:
                    pass
                self.result._rise = None
            self.result.hide()
        self._anim.stop()
        self._state("")
        self.bar.setRange(0, 100)
        self.bar.setValue(0)
        self.pct.setText("0%")
        self.btn_cancel.show()
        self.btn_cancel.setEnabled(True)
        self.btn_open.hide()
        self.btn_copy.hide()
        self._detail = ""
        self.show()
        self._shine(True)               # iş sürerken çubukta ince bir ışık akar

    def _state(self, s: str):
        self.bar.setProperty("state", s)
        self.bar.style().unpolish(self.bar)
        self.bar.style().polish(self.bar)

    def note_log(self, msg: str):
        """İşin günlük satırı: '…' ile biten kısa durum mesajı şu anki adım olur."""
        m = (msg or "").strip()
        if m.endswith(("…", "...")) and len(m) <= 90 and "\n" not in m:
            self._step = m
            self._refresh_info()

    def _update_eta(self, v: int):
        spent = time.monotonic() - self._t0
        if v < 3 or v >= 100 or spent < 4:
            return
        raw = spent * (100 - v) / v
        if self._eta is not None:               # zıplamasın: önceki tahminle yumuşat
            prev = max(0.0, self._eta[0] - (time.monotonic() - self._eta[1]))
            raw = 0.75 * prev + 0.25 * raw
        self._eta = (raw, time.monotonic())

    def _refresh_info(self):
        parts = [self._step] if self._step else []
        if self._eta is not None and self.bar.maximum() > 0:
            left = max(0.0, self._eta[0] - (time.monotonic() - self._eta[1]))
            parts.append(t("job.eta", t=fmt.clock(max(1.0, left))))
        text = "  ·  ".join(parts)
        self.info.setText(text)
        self.info.setVisible(bool(text) and self.btn_cancel.isVisible())

    def set_value(self, v: int):
        from ..settings import settings

        if v < 0:
            self._anim.stop()
            self.bar.setRange(0, 0)
            self.pct.setText("…")
            self._eta = None
            self._refresh_info()
            return
        if v < self.bar.value():                # yeni aşama 0'dan başladı: tahmin baştan
            self._t0, self._eta = time.monotonic(), None
        self._update_eta(v)
        if self.bar.maximum() == 0:
            self.bar.setRange(0, 100)
        self.pct.setText(f"{v}%")
        # ilerleme sıçramasın, kısa bir akışla ilerlesin (geri gitmez; yeni aşamada 0'a iner)
        if settings.get("animations") and self.isVisible() and v > self.bar.value():
            self._anim.stop()
            self._anim.setStartValue(self.bar.value())
            self._anim.setEndValue(v)
            self._anim.start()
        else:
            self._anim.stop()
            self.bar.setValue(v)

    def finish(self, ok: bool, out: str = "", detail: str = ""):
        """detail: iş HATA verdiyse (iptal değil) kopyalanacak ayrıntı; çubuk kırmızı kalır, kopyala düğmesi çıkar."""
        self.btn_cancel.hide()
        self._tick.stop()
        self.info.hide()
        self._out = out
        self._shine(False)
        if ok:
            self.set_value(100)
            self._state("ok")       # bitti: çubuk yeşile döner, tek bakışta anlaşılsın
            from .feel import burst

            burst(self.bar)         # ve ucundan küçük bir ışık patlaması
        self.btn_open.setVisible(bool(ok and out))
        if not ok:
            if detail:
                self._detail = detail
                self._anim.stop()
                self.bar.setRange(0, 100)
                self.bar.setValue(100)          # %0'da düşen işte kırmızı görünmüyordu: çubuk dolu ve kırmızı
                self._state("err")
                self.pct.setText("")
                self.btn_copy.setText(t("job.copy_error"))
                self.btn_copy.show()
                feel.shake(self.bar)            # hata: çubuk sarsılır, kenarı bir an kırmızı yanar
            else:
                self.hide()
            return
        from .result import ResultCard, wants_card

        if out and wants_card(self._src, out):     # sonuç önizlemesi: kaynak ile çıktı yan yana
            if self.result is None:
                self.result = ResultCard()
                self._outer.addWidget(self.result)
            from .result import NO_COMPARE

            pid = getattr(self, "pid", "")
            from .rise import bar_to_card

            self.result.show_result(self._src, out, at=getattr(self, "time_hint", None),
                                    compare=pid not in NO_COMPARE, pid=pid, intro=False)
            if not bar_to_card(self, self.bar, self.result):    # kart yeşil çubuktan doğar
                self.result.setMaximumHeight(16777215)
                self.result.show()
                self.result.check.play(0)
            self.time_hint = None


# --------------------------------------------------------------------------- segment
class FlowLayout(QLayout):
    """Öğeleri yan yana dizer; sığmayınca alt satıra geçer (dar pencere / uzun çeviriler için).
    Sağdan sola dillerde sağdan başlar."""

    def __init__(self, parent=None, hspace=26, vspace=2):
        super().__init__(parent)
        self._items = []
        self._hs, self._vs = hspace, vspace
        self.setContentsMargins(0, 0, 0, 0)

    def addItem(self, item):  # noqa: N802
        self._items.append(item)

    def count(self):
        return len(self._items)

    def itemAt(self, i):  # noqa: N802
        return self._items[i] if 0 <= i < len(self._items) else None

    def takeAt(self, i):  # noqa: N802
        return self._items.pop(i) if 0 <= i < len(self._items) else None

    def expandingDirections(self):  # noqa: N802
        return Qt.Orientation(0)

    def hasHeightForWidth(self):  # noqa: N802
        return True

    def heightForWidth(self, w):  # noqa: N802
        return self._place(QRect(0, 0, w, 0), dry=True)

    def setGeometry(self, rect):  # noqa: N802
        super().setGeometry(rect)
        self._place(rect, dry=False)

    def sizeHint(self):  # noqa: N802  (tercih: tek satır)
        hints = [it.sizeHint() for it in self._items]
        if not hints:
            return QSize(0, 0)
        return QSize(sum(h.width() for h in hints) + self._hs * (len(hints) - 1), max(h.height() for h in hints))

    def minimumSize(self):  # noqa: N802  (en dar: en geniş tek öğe)
        hints = [it.sizeHint() for it in self._items]
        if not hints:
            return QSize(0, 0)
        return QSize(max(h.width() for h in hints), max(h.height() for h in hints))

    def _place(self, rect, dry):
        rtl = self.parentWidget() is not None and \
            self.parentWidget().layoutDirection() == Qt.LayoutDirection.RightToLeft
        x, y, row_h = 0, 0, 0
        for it in self._items:
            sz = it.sizeHint()
            if x > 0 and x + sz.width() > rect.width():
                x, y, row_h = 0, y + row_h + self._vs, 0
            if not dry:
                gx = rect.x() + (rect.width() - x - sz.width() if rtl else x)
                it.setGeometry(QRect(QPoint(gx, rect.y() + y), sz))
            x += sz.width() + self._hs
            row_h = max(row_h, sz.height())
        return y + row_h


def _hfw_policy() -> QSizePolicy:
    """FlowLayout taşıyan widget için boyut kuralı. Dikeyde 'Fixed' OLMAZ: widget tek satır yüksekliğinde
    kalıyor, alt satıra geçen öğeler kırpılıp görünmez oluyordu (ölçüldü)."""
    sp = QSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Preferred)
    sp.setHeightForWidth(True)
    return sp


class _SegButton(QPushButton):
    """Seçilince yazısı kalınlaşır (stil sayfası); genişlik kalın hâline göre ayrılır, yoksa uzun seçeneğin
    (ör. 'Bumerang (ileri + geri)') iki ucu kırpılıyordu."""

    def sizeHint(self):  # noqa: N802
        from PySide6.QtGui import QFont, QFontMetrics

        s = super().sizeHint()
        f = QFont(self.font())
        f.setWeight(QFont.Weight.DemiBold)
        need = QFontMetrics(f).horizontalAdvance(self.text()) + 4
        return QSize(max(s.width(), need), s.height())

    def minimumSizeHint(self):  # noqa: N802
        return self.sizeHint()


class Segmented(QFrame):
    changed = Signal(int)

    def __init__(self, keys=None, texts=None, index=0):
        super().__init__()
        self.setObjectName("Segmented")
        self.lay = FlowLayout(self, hspace=26)   # sığmayan seçenekler alt satıra geçer
        self.group = QButtonGroup(self)
        self.group.setExclusive(True)
        self.group.idClicked.connect(self.changed.emit)
        self.buttons: list[QPushButton] = []
        for i, item in enumerate(keys or texts or []):
            b = _SegButton()
            b.setObjectName("SegBtn")
            b.setCheckable(True)
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            if keys:
                i18n.bind(b, lambda w, k=item: w.setText(t(k)))
            else:
                b.setText(item)
            self.group.addButton(b, i)
            self.lay.addWidget(b)
            self.buttons.append(b)
        self.setSizePolicy(_hfw_policy())
        self._rect: QRectF | None = None
        self._anim = QVariantAnimation(self)
        self._anim.setDuration(260)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._anim.valueChanged.connect(self._on_anim)
        for b in self.buttons:
            b.toggled.connect(lambda on, b=b: self._slide(b) if on else None)
        if self.buttons and index >= 0:
            self.buttons[min(index, len(self.buttons) - 1)].setChecked(True)

    def index(self) -> int:
        return self.group.checkedId()

    def set_index(self, i: int):
        if 0 <= i < len(self.buttons):
            self.buttons[i].setChecked(True)

    # ------------------------------------------------------------------ kayan seçim
    def _on_anim(self, v):
        self._rect = QRectF(v)
        self.update()

    def _slide(self, b):
        from ..settings import settings

        if self._rect is None or not self.isVisible() or not settings.get("animations"):
            self._rect = None
            self.update()
            return
        self._anim.stop()
        self._anim.setStartValue(QRectF(self._rect))
        self._anim.setEndValue(QRectF(b.geometry()))
        self._anim.start()

    def paintEvent(self, e):
        super().paintEvent(e)
        b = self.group.checkedButton()
        if b is None:
            return
        running = self._anim.state() == QVariantAnimation.State.Running
        r = self._rect if (running and self._rect is not None) else QRectF(b.geometry())
        if not running:
            self._rect = r
        # seçili sekmenin altında kayan 2 px vurgu çizgisi (dergi sitesi menüsü gibi)
        th = theme.current()
        p = QPainter(self)
        p.fillRect(QRectF(r.left(), r.y() + r.height() - 2, r.width(), 2), QColor(th["accent"]))


# --------------------------------------------------------------------------- anahtar
class Toggle(QAbstractButton):
    """iOS tarzı aç/kapa. Animasyon sadece tıklayınca 140 ms çalışır."""

    def __init__(self, checked=False):
        super().__init__()
        self._anim = QVariantAnimation(self)
        self._anim.setDuration(140)
        self._anim.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._anim.valueChanged.connect(self._set_pos)
        self._g = 0.0                                   # geçiş sırasında topuzun camlığı (0 beyaz … 1 cam)
        self._ganim = QVariantAnimation(self)
        self._ganim.setDuration(480)
        self._ganim.setStartValue(0.0)
        self._ganim.setEndValue(1.0)
        self._ganim.valueChanged.connect(self._set_glass)
        self.setCheckable(True)
        self.setChecked(checked)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFixedSize(44, 24)
        self._pos = 1.0 if checked else 0.0
        self.toggled.connect(self._animate)

    def _set_pos(self, v):
        self._pos = float(v)
        self.update()

    def _set_glass(self, v):
        from .glassknob import toggle_glass

        self._g = toggle_glass(float(v))
        self.update()

    def _animate(self, on):
        from ..settings import settings

        if not settings.get("animations"):
            self._set_pos(1.0 if on else 0.0)
            return
        self._anim.stop()
        self._anim.setDuration(300)                     # cam topuz kayarken görünsün (140 ms'de seçilmiyordu)
        self._anim.setStartValue(self._pos)
        self._anim.setEndValue(1.0 if on else 0.0)
        self._anim.start()
        self._ganim.stop()
        self._ganim.start()

    def setChecked(self, on):  # programatik değişimde de konum güncellensin
        super().setChecked(on)
        self._anim.stop()
        self._pos = 1.0 if on else 0.0
        self.update()

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        r = QRectF(1, 1, self.width() - 2, self.height() - 2)
        off, on = QColor(th["surface2"]), QColor(th["accent"])
        track = QColor(
            round(off.red() + (on.red() - off.red()) * self._pos),
            round(off.green() + (on.green() - off.green()) * self._pos),
            round(off.blue() + (on.blue() - off.blue()) * self._pos))
        p.setPen(QColor(th["border"]) if self._pos < 0.5 else Qt.PenStyle.NoPen)
        p.setBrush(track)
        p.drawRoundedRect(r, r.height() / 2, r.height() / 2)
        d = r.height() - 6
        x = r.left() + 3 + (r.width() - d - 6) * self._pos
        from .glassknob import paint_bead

        g = self._g
        c = QPointF(x + d / 2, r.top() + 3 + d / 2)

        def lens(pp):                                   # camın içinden iz rengi biraz daha parlak görünür (büyüteç)
            pp.setPen(Qt.PenStyle.NoPen)
            pp.setBrush(track.lighter(135))
            pp.drawEllipse(c, d, d)
        paint_bead(p, c, d / 2 * (1 + 0.42 * g), d / 2 * (1 + 0.16 * g), g, lens)   # geçerken uzar, cama döner
        if not self.isEnabled():
            p.setBrush(QColor(0, 0, 0, 90))
            p.drawRoundedRect(r, r.height() / 2, r.height() / 2)


def flow(*widgets, hspace=30, vspace=12) -> QWidget:
    """Yan yana duran, sığmayınca alt satıra geçen satır (dar pencere / uzun çeviri)."""
    w = QWidget()
    lay = FlowLayout(w, hspace=hspace, vspace=vspace)
    for it in widgets:
        lay.addWidget(it)
    w.setSizePolicy(_hfw_policy())
    return w


def soft_path(path) -> str:
    """Uzun dosya yolları etikette satır bölebilsin diye ayraçlardan sonra görünmez kesme noktası ekler
    (bölünemeyen tek 'kelime' sayfayı yana taşırıyordu)."""
    return str(path).replace("\\", "\\​").replace("/", "/​")


class FitLabel(QLabel):
    """Yer varken tek satır (tam genişlik), dar pencerede alt satıra geçer. Uzun çeviriler (ör. Rusça)
    sayfayı yana taşırmasın diye; normal kelime kaydırmalı QLabel ise yer olsa bile erkenden 2-3 satıra bölünür."""

    def __init__(self):
        super().__init__()
        self.setWordWrap(True)

    def sizeHint(self):
        fm = self.fontMetrics()
        m = self.contentsMargins()
        return QSize(fm.horizontalAdvance(self.text()) + 2 + m.left() + m.right(),
                     super().heightForWidth(10 ** 4) if self.text() else super().sizeHint().height())

    def minimumSizeHint(self):
        return QSize(min(160, self.sizeHint().width()), super().minimumSizeHint().height())


class _Chevron(QObject):
    """Düğmenin sonunda çizgi ok (eski '▾' yazısının yerine, ikon setinden). Açıkken yukarı döner; sağdan sola
    dillerde düğmenin başında durur. Yazıyla çakışmasın diye o taraf iç boşluğu büyür (pad=False: düğme kendi
    stilini her seferinde yazıyorsa boşluğu kendisi ekler)."""

    def __init__(self, btn, opened=None, pad=True):
        super().__init__(btn)
        self.btn, self.opened, self.pad = btn, opened or (lambda: False), pad
        self.lab = QLabel(btn)
        self.lab.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        btn.installEventFilter(self)
        i18n.bind(self.lab, lambda w: self.place())          # tema / dil değişince rengi ve yeri
        self.place()

    def eventFilter(self, obj, ev):  # noqa: N802
        if ev.type() in (QEvent.Type.Resize, QEvent.Type.Show, QEvent.Type.LayoutDirectionChange):
            self.place()
        return False

    def rtl(self) -> bool:
        return self.btn.layoutDirection() == Qt.LayoutDirection.RightToLeft

    def place(self):
        from PySide6.QtGui import QTransform

        from .. import icons

        try:
            pm = icons.pixmap("chevron-down", 12, "muted")
            if self.opened():
                dpr = pm.devicePixelRatio()
                pm = pm.transformed(QTransform().rotate(180))
                pm.setDevicePixelRatio(dpr)
            self.lab.setPixmap(pm)
            s = pm.deviceIndependentSize().toSize()
            self.lab.resize(s)
            x = 10 if self.rtl() else self.btn.width() - s.width() - 10
            self.lab.move(x, (self.btn.height() - s.height()) // 2)
            if self.pad:
                want = f"QPushButton {{ padding-{'left' if self.rtl() else 'right'}: 28px; }}"
                if self.btn.styleSheet() != want:
                    self.btn.setStyleSheet(want)
        except RuntimeError:
            pass


def chevron(btn, opened=None, pad=True):
    btn._chev = _Chevron(btn, opened, pad)
    return btn


def toggle_row(key: str, checked=False) -> tuple[QHBoxLayout, Toggle]:
    tg = Toggle(checked)
    i18n.bind(tg, lambda w: w.setAccessibleName(t(key)))      # anahtarın adı yanındaki yazı (ekran okuyucu)
    lb = FitLabel()
    tr(lb, key)
    lb.setCursor(Qt.CursorShape.PointingHandCursor)
    lb.mousePressEvent = lambda e: tg.toggle()  # etikete tıklamak da değiştirsin
    return hbox(tg, lb, None), tg
