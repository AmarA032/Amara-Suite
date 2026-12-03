"""Yenilikler kartı: güncellemeden sonraki ilk açılışta bir kez, arayüz göründükten sonra ortada bir kart.

Maddeler tıklanınca o aracı açar (Hızlı arama maddesi arama penceresini açar). Yeni kurulumda gösterilmez (orada
karşılama penceresi var) ama sürüm 'görüldü' sayılır. Kart ekranda gerçekten görününce 'görüldü' yazılır: uygulama
daha önce kapanırsa bir dahaki açılışta çıkar. Test / ekran dışı ortamda (AMARA_FORCE_WHATSNEW yoksa) çıkmaz."""
import os

from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import QAbstractButton, QApplication, QHBoxLayout, QLabel, QVBoxLayout

from .. import VERSION, icons, theme
from ..i18n import t
from ..settings import settings
from .overlay import Overlay

# (açılacak sayfa ya da "palette" ya da None, simge, başlık anahtarı, açıklama anahtarı)
ITEMS = [
    (None, "sparkles", "new.foss.t", "new.foss"),
    ("erase", "wand-sparkles", "nav.erase", "page.erase.sub"),
    ("enhance", "sparkles", "nav.enhance", "page.enhance.sub"),
    ("bgremove", "eraser", "new.rvm.t", "new.rvm"),
    ("upscale", "image-upscale", "nav.upscale", "page.upscale.sub"),
    ("settings", "heart", "new.community.t", "new.community"),
]


def due() -> bool:
    """Gösterilmeli mi? Yeni kurulumda hayır (sürüm sessizce 'görüldü' olur)."""
    if not os.environ.get("AMARA_FORCE_WHATSNEW"):
        if os.environ.get("AMARA_SELFTEST") or QApplication.platformName() in ("offscreen", "minimal"):
            return False
    if settings.fresh:
        if settings.get("seen_version") != VERSION:
            settings.set("seen_version", VERSION)
        return False
    return settings.get("seen_version") != VERSION


class _Item(QAbstractButton):
    def __init__(self, target, icon, title_key, body_key):
        super().__init__()
        self.target = target
        title, body = t(title_key), t(body_key)
        self.setAccessibleName(title)
        self.setAccessibleDescription(body)
        self.setFocusPolicy(Qt.FocusPolicy.TabFocus if target else Qt.FocusPolicy.NoFocus)
        if target:
            self.setCursor(Qt.CursorShape.PointingHandCursor)
        th = theme.current()
        lay = QHBoxLayout(self)
        lay.setContentsMargins(10, 8, 10, 8)
        lay.setSpacing(12)
        ic = QLabel()
        ic.setPixmap(icons.pixmap(icon, 18, "muted"))
        ic.setFixedWidth(20)
        col = QVBoxLayout()
        col.setSpacing(1)
        tl = QLabel(title)
        tl.setStyleSheet("font-weight: 600; background: transparent;")
        bl = QLabel(body)
        bl.setWordWrap(True)
        bl.setStyleSheet(f"color: {th['muted']}; background: transparent;")
        col.addWidget(tl)
        col.addWidget(bl)
        for w in (ic, tl, bl):
            w.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        lay.addWidget(ic, 0, Qt.AlignmentFlag.AlignTop)
        lay.addLayout(col, 1)

    def sizeHint(self):  # noqa: D102
        return self.layout().sizeHint()

    def hasHeightForWidth(self):  # noqa: N802
        return True

    def heightForWidth(self, w):  # noqa: N802
        return self.layout().heightForWidth(w)

    def paintEvent(self, e):  # noqa: N802
        if not self.target or not (self.underMouse() or self.hasFocus()):
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        c = QColor(theme.current()["text"])
        c.setAlphaF(0.06)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(c)
        p.drawRoundedRect(QRectF(self.rect()), 10, 10)
        p.end()

    def enterEvent(self, e):  # noqa: N802
        self.update()

    def leaveEvent(self, e):  # noqa: N802
        self.update()


class WhatsNew(Overlay):
    CARD_W = 520
    TOP = None

    def __init__(self, win):
        super().__init__(win)
        lay = QVBoxLayout(self.card)
        lay.setContentsMargins(22, 20, 22, 18)
        lay.setSpacing(4)
        head = QLabel(t("new.title"))
        head.setObjectName("CardName")
        head.setStyleSheet(f"font-size: {int(settings.get('font_size') or 10) + 5}pt; font-weight: 600;")
        sub = QLabel(t("new.sub"))
        sub.setStyleSheet(f"color: {theme.current()['muted']};")
        lay.addWidget(head)
        lay.addWidget(sub)
        lay.addSpacing(10)
        self.items = []
        for target, icon, tk, bk in ITEMS:
            it = _Item(target, icon, tk, bk)
            if target:
                it.clicked.connect(lambda _c=False, tg=target: self._go(tg))
            lay.addWidget(it)
            self.items.append(it)
        lay.addSpacing(12)
        from .basic import button

        self.ok = button("common.ok", "Primary")
        self.ok.setMinimumWidth(120)
        self.ok.clicked.connect(lambda: self.close_overlay())
        row = QHBoxLayout()
        row.addStretch(1)
        row.addWidget(self.ok)
        lay.addLayout(row)

    def focus_first(self):
        self.ok.setFocus()

    def showEvent(self, e):  # noqa: N802
        super().showEvent(e)
        settings.set("seen_version", VERSION)       # ekranda göründü: bu sürüm için bir daha çıkmaz

    def keyPressEvent(self, e):  # noqa: N802
        if e.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter, Qt.Key.Key_Space):
            fw = QApplication.focusWidget()
            if isinstance(fw, _Item) and fw.target:
                self._go(fw.target)
            else:
                self.close_overlay()
            return
        super().keyPressEvent(e)

    def _go(self, target):
        win = self.win
        if target == "palette":
            self.close_overlay(lambda: win.focus_search())
        else:
            self.close_overlay(lambda: win.show_page(target))


def show(win):
    w = WhatsNew(win)
    w.open()
    return w
