"""Uygulama içi onay / bilgi kutusu (Windows'un kendi mesaj kutusu yerine).

Pencerenin üstü hafifçe kararır, ortada temanın renklerinde bir kart: başlık, metin, isteğe bağlı uzun ayrıntı
(kaydırılır), sağ altta düğmeler. Esc, kartın dışına tıklamak ve 'İptal' hep iptal (None) demektir. Tehlikeli
kutularda (silme, çıkma) varsayılan düğme İptal'dir: Enter hiçbir şeyi silmez.

Pencere küçültülmüş / görünmüyorsa (ör. görev çubuğundan kapatırken) kart ekranın ortasında, karartmasız açılır;
yoksa ekran dışında kalır, uygulama donmuş sanılırdı. Wayland'de pencere konumu seçilemediği için Qt'nin kendi kutusu
kullanılır.

    ask(parent, başlık, metin, [(anahtar, yazı, rol), ...], default=anahtar, detail="") -> anahtar | None
    rol: "primary" (vurgu dolgulu), "danger" (kırmızı), "normal", "cancel"
"""
from PySide6.QtCore import QRect, Qt
from PySide6.QtGui import QColor, QPainter
from PySide6.QtWidgets import (QApplication, QDialog, QFrame, QHBoxLayout, QLabel, QPushButton, QScrollArea,
                               QVBoxLayout)

from .. import theme
from ..i18n import t
from ..settings import settings

CARD_W = 480
_open: list = []            # açık kutular (testler ve iç içe açılış için)


def current():
    """Şu an açık olan en üstteki kutu (yoksa None)."""
    return _open[-1] if _open else None


def _host(parent):
    """Kutunun bineceği pencere: açık bir modal pencere varsa o (ör. karşılama), yoksa verilen widget'ın penceresi."""
    modal = QApplication.activeModalWidget()
    if modal is not None and modal.isVisible() and not isinstance(modal, _Ask):
        return modal
    if parent is not None:
        return parent.window()
    return QApplication.activeWindow() or next((w for w in QApplication.topLevelWidgets()
                                                if w.isVisible() and w.inherits("QMainWindow")), None)


def _covers(host) -> bool:
    """Karartma pencerenin üstüne konabilir mi (görünür, küçültülmemiş, saydam değil)."""
    return (host is not None and host.isVisible() and not host.isMinimized() and host.windowOpacity() > 0.5
            and not QApplication.platformName().startswith("wayland"))


class _Ask(QDialog):
    def __init__(self, host, title, text, buttons, default, detail):
        super().__init__(host)
        self.choice = None
        self._cover = _covers(host)
        self.setWindowTitle(title)
        self.setAccessibleName(title)
        self.setModal(True)
        self.setWindowFlags(Qt.WindowType.Dialog | Qt.WindowType.FramelessWindowHint)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        th = theme.current()
        self.card = QFrame(self)
        self.card.setObjectName("AskCard")
        self.card.setStyleSheet(
            f"QFrame#AskCard {{ background: {th['surface']}; border: 1px solid {theme.rgba(th['text'], 0.12)};"
            f" border-radius: 16px; }}")
        lay = QVBoxLayout(self.card)
        lay.setContentsMargins(24, 22, 24, 20)
        lay.setSpacing(10)
        head = QLabel(title)
        head.setObjectName("CardName")
        head.setWordWrap(True)
        head.setStyleSheet(f"font-size: {int(settings.get('font_size') or 10) + 2}pt; font-weight: 600;")
        lay.addWidget(head)
        body = QLabel(text)
        body.setWordWrap(True)
        body.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        lay.addWidget(body)
        if detail:
            more = QLabel(detail)
            more.setObjectName("Muted")
            more.setWordWrap(True)
            more.setStyleSheet(f"color: {th['muted']};")
            more.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
            area = QScrollArea()
            area.setWidgetResizable(True)
            area.setFrameShape(QFrame.Shape.NoFrame)
            area.setStyleSheet("QScrollArea, QScrollArea > QWidget > QWidget { background: transparent; }")
            area.setWidget(more)
            area.setMaximumHeight(260)                       # uzun sürüm notları kaydırılır, kutu ekrana sığar
            lay.addWidget(area)
        lay.addSpacing(8)
        row = QHBoxLayout()
        row.setSpacing(8)
        row.addStretch(1)
        self._buttons = {}
        cancel_key = next((k for k, _l, r in buttons if r == "cancel"), None)
        # sıra: İptal, ikinci seçenekler, en sonda (sağda) ana düğme
        rank = {"cancel": 0, "normal": 1, "danger": 2, "primary": 3}
        ordered = sorted(buttons, key=lambda b: rank.get(b[2], 1))
        for key, label, role in ordered:
            b = QPushButton(label)
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            if role == "primary":
                b.setObjectName("Primary")
            elif role == "danger":
                b.setObjectName("Danger")
            b.setAutoDefault(False)
            b.clicked.connect(lambda _c=False, k=key: self._pick(k))
            row.addWidget(b)
            self._buttons[key] = b
        lay.addLayout(row)
        # Enter: verilen varsayılan; tehlikeli kutuda (varsayılan yok) İptal — Enter hiçbir şeyi silmez
        dflt = self._buttons.get(default) or self._buttons.get(cancel_key)
        if dflt is not None:
            dflt.setDefault(True)
            dflt.setFocus()
        self._cancel_key = cancel_key
        self._place(host)

    def _place(self, host):
        w = CARD_W
        if self._cover:
            area = host.geometry() if host.isWindow() else QRect(host.mapToGlobal(host.rect().topLeft()), host.size())
            w = min(CARD_W, max(320, area.width() - 64))
            self.card.setFixedWidth(w)
            self.card.adjustSize()
            h = min(self.card.sizeHint().height(), area.height() - 48)
            self.card.setFixedHeight(h)
            self.setGeometry(area)
            self.card.move((area.width() - w) // 2, max(24, (area.height() - h) // 2 - 12))
        else:                                               # küçük / görünmez pencere: ekranın ortasında kart
            scr = (host.screen() if host is not None else None) or QApplication.primaryScreen()
            area = scr.availableGeometry()
            self.card.setFixedWidth(w)
            self.card.adjustSize()
            h = min(self.card.sizeHint().height(), area.height() - 80)
            self.card.setFixedHeight(h)
            self.setGeometry(QRect(area.center().x() - w // 2, area.center().y() - h // 2, w, h))
            self.card.move(0, 0)

    def _pick(self, key):
        self.choice = None if key == self._cancel_key else key
        self.accept()

    def reject(self):
        self.choice = None
        super().reject()

    def mousePressEvent(self, e):  # noqa: N802
        if not self.card.geometry().contains(e.position().toPoint()):
            self.reject()                                   # kartın dışı: iptal
            return
        super().mousePressEvent(e)

    def paintEvent(self, e):  # noqa: N802
        if not self._cover:
            return
        p = QPainter(self)
        p.fillRect(self.rect(), QColor(0, 0, 0, 115))       # pencere hafifçe kararır, kart öne çıkar
        p.end()

    def showEvent(self, e):  # noqa: N802
        super().showEvent(e)
        if settings.get("animations") and self._cover:
            from .feel import Tween, ease_out

            self.setWindowOpacity(0.0)
            self._tw = Tween(self, 160, lambda k: self.setWindowOpacity(ease_out(k)))
            self._tw.finished.connect(lambda: self.setWindowOpacity(1.0))
            self._tw.start()


def _native(host, title, text, buttons, default, detail):
    """Wayland: Qt'nin kendi kutusu (pencere konumu seçilemiyor)."""
    from PySide6.QtWidgets import QMessageBox

    box = QMessageBox(host)
    box.setWindowTitle(title)
    box.setText(text)
    if detail:
        box.setInformativeText(detail)
    roles = {"primary": QMessageBox.ButtonRole.AcceptRole, "danger": QMessageBox.ButtonRole.DestructiveRole,
             "normal": QMessageBox.ButtonRole.NoRole, "cancel": QMessageBox.ButtonRole.RejectRole}
    made = {}
    for key, label, role in buttons:
        made[key] = box.addButton(label, roles.get(role, QMessageBox.ButtonRole.NoRole))
    cancel_key = next((k for k, _l, r in buttons if r == "cancel"), None)
    dflt = made.get(default) or made.get(cancel_key)
    if dflt is not None:
        box.setDefaultButton(dflt)
    box.exec()
    hit = next((k for k, b in made.items() if box.clickedButton() is b), None)
    return None if hit == cancel_key else hit


def ask(parent, title: str, text: str, buttons, default=None, detail: str = ""):
    host = _host(parent)
    if QApplication.platformName().startswith("wayland"):
        return _native(host, title, text, buttons, default, detail)
    dlg = _Ask(host, title, text, buttons, default, detail)
    _open.append(dlg)
    try:
        dlg.exec()
    finally:
        _open.remove(dlg)
        dlg.deleteLater()
    return dlg.choice


def info(parent, title: str, text: str, detail: str = ""):
    """Tek düğmeli bilgi kutusu ('Tamam'). Kapatılırsa da 'ok'."""
    ask(parent, title, text, [("ok", t("common.ok"), "primary")], default="ok", detail=detail)
    return "ok"
