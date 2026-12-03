"""'İş bitince' seçicisi (HandBrake / Media Encoder'daki gibi): iş sürerken pencerenin sağ altında küçük bir düğme —
Hiçbir şey / Uygulamayı kapat / Uyku / Bilgisayarı kapat. Bütün işler bitince (tek iş değil) 60 sn'lik geri sayım
kutusu çıkar (İptal / Şimdi), süre dolunca seçilen yapılır.

Seçim KAYDEDİLMEZ: her açılışta ve bir kez çalıştıktan sonra 'Hiçbir şey'e döner (HandBrake son seçimi hatırlayıp
beklenmedik anda bilgisayarı kapatabiliyordu). Kullanıcı son işi kendisi iptal ettiyse başındadır: hiçbir şey yapılmaz.
"""
from PySide6.QtCore import QObject, QPoint, Qt, QTimer
from PySide6.QtGui import QAction, QActionGroup
from PySide6.QtWidgets import QApplication, QFrame, QHBoxLayout, QLabel, QMenu, QPushButton, QVBoxLayout, QWidget

from .. import theme
from ..i18n import i18n, t
from ..tasks import center

ACTIONS = ("nothing", "quit", "sleep", "shutdown")


class _Chip(QPushButton):
    def __init__(self, win, ctl):
        super().__init__(win.centralWidget())
        self.win, self.ctl = win, ctl
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.menu_ = QMenu(self)
        self.group = QActionGroup(self)
        self.group.setExclusive(True)
        self.acts = {}
        for a in ACTIONS:
            act = QAction(self)
            act.setCheckable(True)
            act.triggered.connect(lambda _=False, a=a: ctl.set_action(a))
            self.group.addAction(act)
            self.menu_.addAction(act)
            self.acts[a] = act
        self.clicked.connect(self._open)
        i18n.bind(self, lambda w: w.refresh())
        self.hide()

    def _open(self):
        self.menu_.exec(self.mapToGlobal(QPoint(0, -self.menu_.sizeHint().height() - 4)))

    def refresh(self):
        a = self.ctl.action
        for k, act in self.acts.items():
            act.setText(t(f"wd.{k}"))
            act.setChecked(k == a)
        self.setText(f"{t('wd.label')}: {t('wd.' + a)}")
        self.setToolTip(t("wd.tip"))
        th = theme.current()
        armed = a != "nothing"
        col = theme.WARNING if armed else th["muted"]           # seçim yapılmışsa göze çarpsın
        self.setStyleSheet(
            f"QPushButton {{ background: {theme.rgba(th['surface'], 0.92)}; color: {col};"
            f" border: 1px solid {theme.rgba(theme.WARNING, 0.7) if armed else theme.rgba(th['text'], 0.12)};"
            f" border-radius: 14px; padding: 5px 14px; padding-{'left' if self.layoutDirection() == Qt.LayoutDirection.RightToLeft else 'right'}: 28px;"
            f" font-size: 9pt; }}"
            f"QPushButton:hover {{ border-color: {theme.rgba(th['text'], 0.35)}; }}")
        if getattr(self, "_chev", None) is None:
            from .basic import chevron

            chevron(self, pad=False)            # boşluğu yukarıdaki stil veriyor (her seferinde yeniden yazılıyor)
        self.adjustSize()
        self._chev.place()
        self.ctl.place()


class CountdownBox(QWidget):
    """Bütün işler bitti: '... 60 sn içinde ...' + İptal / Şimdi. Ekranın sağ altında, odağı çalmaz."""
    W = 360

    def __init__(self, ctl, action: str, seconds: int):
        super().__init__(None, Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint |
                         Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowDoesNotAcceptFocus)
        self.ctl, self.action, self.left = ctl, action, int(seconds)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setFixedWidth(self.W)
        th = theme.current()
        outer = QVBoxLayout(self)
        outer.setContentsMargins(0, 0, 0, 0)
        card = QFrame(self)
        card.setObjectName("WdBox")
        card.setStyleSheet(
            f"QFrame#WdBox {{ background: {theme.rgba(th['surface'], 0.97)}; border: 1px solid "
            f"{theme.rgba(th['text'], 0.10)}; border-left: 3px solid {theme.WARNING}; border-radius: 14px; }}"
            f"QLabel {{ background: transparent; }}")
        outer.addWidget(card)
        col = QVBoxLayout(card)
        col.setContentsMargins(16, 14, 14, 14)
        col.setSpacing(6)
        title = QLabel(t("wd.title"))
        title.setStyleSheet(f"color: {th['text']}; font-weight: 600; font-size: 10.5pt;")
        self.line = QLabel()
        self.line.setStyleSheet(f"color: {th['muted']}; font-size: 9.5pt;")
        col.addWidget(title)
        col.addWidget(self.line)
        row = QHBoxLayout()
        row.setSpacing(8)
        self.b_cancel = QPushButton(t("wd.cancel"))
        self.b_cancel.setObjectName("Primary")          # en belirgin düğme: iptal
        self.b_cancel.setCursor(Qt.CursorShape.PointingHandCursor)
        self.b_cancel.clicked.connect(ctl.cancel)
        self.b_now = QPushButton(t("wd.now"))
        self.b_now.setObjectName("Ghost")
        self.b_now.setCursor(Qt.CursorShape.PointingHandCursor)
        self.b_now.clicked.connect(lambda: ctl.fire())
        row.addWidget(self.b_cancel)
        row.addWidget(self.b_now)
        row.addStretch(1)
        col.addSpacing(4)
        col.addLayout(row)
        self._tick = QTimer(self)
        self._tick.setInterval(1000)
        self._tick.timeout.connect(self._step)
        self._text()
        self.adjustSize()

    def _text(self):
        self.line.setText(t(f"wd.in_{self.action}", s=self.left))

    def popup(self):
        scr = self.ctl.win.screen() or QApplication.primaryScreen()
        ag = scr.availableGeometry()
        y = ag.bottom() - 16 - self.height()
        mgr = getattr(self.ctl.win, "toasts", None)          # sağ altta bildirim kutuları varsa üstlerine
        for d in getattr(mgr, "desk", []) or []:
            if d.isVisible():
                y = min(y, d.y() - 10 - self.height())
        self.move(ag.right() - self.width() - 16, y)
        self.show()
        self.raise_()
        self._tick.start()

    def _step(self):
        self.left -= 1
        if self.left <= 0:
            self._tick.stop()
            self.ctl.fire()
            return
        self._text()

    def stop(self):
        self._tick.stop()
        self.hide()
        self.deleteLater()


class WhenDone(QObject):
    COUNTDOWN = 60

    def __init__(self, win):
        super().__init__(win)
        self.win = win
        self.action = "nothing"             # her açılışta sıfırdan (bilerek kaydedilmez)
        self.box = None
        self.chip = _Chip(win, self)
        self.chip.refresh()
        center.changed.connect(self._sync)
        center.finished.connect(self._finished)
        panel = getattr(win, "task_panel", None)
        if panel is not None:
            panel.opened.connect(lambda _on: QTimer.singleShot(240, self.place))

    # ------------------------------------------------------------------ seçim
    def set_action(self, a: str):
        self.action = a if a in ACTIONS else "nothing"
        self.chip.refresh()

    def _sync(self):
        running = bool(center.running())
        if running and self.box is not None:        # yeni iş başladı: geri sayım durur, seçim bekler
            self.box.stop()
            self.box = None
        self.chip.setVisible(running)
        if running:
            self.chip.raise_()
        self.place()

    def _finished(self, task):
        if self.action == "nothing" or center.running():
            return
        if getattr(task, "state", "") == "cancelled":      # son işi kullanıcı iptal etti: başında, dokunma
            self.set_action("nothing")
            return
        self.box = CountdownBox(self, self.action, self.COUNTDOWN)
        self.box.popup()

    # ------------------------------------------------------------------ geri sayım
    def cancel(self):
        if self.box is not None:
            self.box.stop()
            self.box = None
        self.set_action("nothing")

    def fire(self):
        action = self.action
        if self.box is not None:
            self.box.stop()
            self.box = None
        self.set_action("nothing")                  # bir kez çalışır
        from .. import power
        from ..settings import settings

        if action == "quit":
            QTimer.singleShot(0, self.win.quit_app)         # tepsiye küçülmesin: gerçekten çık
        elif action == "sleep":
            power.sleep()
        elif action == "shutdown":
            settings.save()                         # ayarlar kapanmadan yazılsın
            power.shutdown()

    # ------------------------------------------------------------------ yer
    def place(self):
        chip = getattr(self, "chip", None)
        if chip is None:                    # kurulurken (dil bağlaması hemen çağırır)
            return
        if not chip.isVisible():
            self.win._toast_lift = 0
        else:
            parent = chip.parentWidget()
            right = parent.width()
            panel = getattr(self.win, "task_panel", None)
            if panel is not None and panel.isVisible() and getattr(panel, "_open", False):
                right = panel.x()
            rtl = chip.layoutDirection() == Qt.LayoutDirection.RightToLeft
            x = 16 if rtl else right - chip.width() - 16
            chip.move(max(0, x), parent.height() - chip.height() - 14)
            self.win._toast_lift = chip.height() + 10
        mgr = getattr(self.win, "toasts", None)
        if mgr is not None:
            mgr.layout()
