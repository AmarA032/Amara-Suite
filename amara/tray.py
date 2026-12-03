"""Sistem tepsisi simgesi (tek simge): sol tık / çift tık pencereyi açar, sağ tık menüsü: Aç · Çık.

Bildirim balonları (Wayland yedeği) ve 'tepside çalışmaya devam ediyor' balonu da bu simgeyi kullanır.
Tepsi olmayan masaüstlerinde (ör. standart GNOME) available() False: pencere asla gizlenmez."""
import sys

from PySide6.QtCore import QObject
from PySide6.QtGui import QAction, QFont, QIcon
from PySide6.QtWidgets import QMenu, QSystemTrayIcon

from .i18n import i18n, t
from .paths import resource


def available() -> bool:
    try:
        return QSystemTrayIcon.isSystemTrayAvailable()
    except Exception:  # noqa: BLE001
        return False


class Tray(QObject):
    def __init__(self, win):
        super().__init__(win)
        self.win = win
        ico = "app_icon.ico" if sys.platform == "win32" else "app_icon.png"
        self.icon = QSystemTrayIcon(QIcon(str(resource("assets", ico))), win)
        self.icon.setToolTip("Amara Suite")
        # menü Python tarafında tutulur (yoksa çöp toplayıcı siler, sağ tık boş menü gösterir)
        self.menu = QMenu()
        self.act_open = QAction(self.menu)
        f = QFont(self.act_open.font())
        f.setBold(True)
        self.act_open.setFont(f)                    # varsayılan eylem kalın: tıklayınca ne olacağı belli
        self.act_open.triggered.connect(lambda: win.bring_front())
        self.act_quit = QAction(self.menu)
        self.act_quit.triggered.connect(lambda: win.quit_app())
        self.menu.addAction(self.act_open)
        self.menu.addSeparator()
        self.menu.addAction(self.act_quit)
        self.icon.setContextMenu(self.menu)
        self.icon.activated.connect(self._activated)
        i18n.bind(self, lambda w: w._retext())

    def _retext(self):
        self.act_open.setText(t("tray.open"))
        self.act_quit.setText(t("tray.quit"))

    def _activated(self, reason):
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            self.win.bring_front()

    def show(self):
        self.icon.show()

    def hide(self):
        self.icon.hide()                            # yoksa çıkınca hayalet simge tepside kalır

    def is_visible(self) -> bool:
        return self.icon.isVisible()

    def message(self, title: str, body: str, kind: str = "info", ms: int = 5000):
        icon = {"error": QSystemTrayIcon.MessageIcon.Critical,
                "warning": QSystemTrayIcon.MessageIcon.Warning}.get(kind, QSystemTrayIcon.MessageIcon.Information)
        self.icon.showMessage(title, body, icon, ms)
