"""Bildirimler.

Eski sürüm her bildirim için yeni bir Python süreci + Tkinter penceresi açıyordu
(exe'de bu, uygulamanın baştan yüklenmesi demek; 1-3 sn gecikme ve ekstra RAM).
Burada pencere içinde hafif bir 'toast'; pencere arka plandaysa (ör. iş sürerken video izliyorsun) ekranın sağ altında
bizim tasarımımızda küçük bir kutu (DesktopToast): başlık, bilgi, 'Dosyayı aç' / 'Klasörde göster'; tıklayınca uygulama
öne gelir. Wayland pencere yeri seçtirmediği için orada sistem bildirimi kullanılır.
"""

from PySide6.QtCore import QEasingCurve, QPoint, QPropertyAnimation, Qt, QTimer, QUrl
from PySide6.QtGui import QDesktopServices, QIcon
from PySide6.QtWidgets import (QApplication, QFrame, QHBoxLayout, QLabel, QPushButton, QVBoxLayout,
                               QWidget)

from . import sounds, theme
from .paths import resource
from .settings import settings

_manager = None


class Toast(QFrame):
    ICONS = {"success": "check", "error": "x", "info": "info", "warning": "circle-alert"}

    def __init__(self, parent, title, body, kind, action=None):
        super().__init__(parent)
        self.setObjectName("Toast")
        self.setFixedWidth(340)
        color = {"success": theme.SUCCESS, "error": theme.DANGER, "warning": theme.WARNING}.get(
            kind, theme.current()["accent2"])
        row = QHBoxLayout(self)
        row.setContentsMargins(14, 12, 14, 12)
        row.setSpacing(12)
        from . import icons

        icon = QLabel()
        icon.setFixedSize(28, 28)
        icon.setAlignment(Qt.AlignmentFlag.AlignCenter)
        icon.setPixmap(icons.pixmap(self.ICONS.get(kind, "info"), 15, color))      # ikon setinden (yazı işareti değil)
        icon.setStyleSheet(f"background:{theme.rgba(color, 0.18)}; border-radius:14px;")
        row.addWidget(icon, 0, Qt.AlignmentFlag.AlignTop)
        col = QVBoxLayout()
        col.setSpacing(2)
        t = QLabel(title)
        t.setObjectName("ToastTitle")
        t.setWordWrap(True)
        col.addWidget(t)
        if kind == "error":     # hatada sadece ilk satır (ffmpeg çıktısı kartı taşırıyordu); ayrıntı günlükte/kopyala
            body = next((ln.strip() for ln in (body or "").splitlines() if ln.strip()), "")
            if len(body) > 160:
                body = body[:157].rstrip() + "…"
        if body:
            b = QLabel(body)
            b.setObjectName("ToastBody")
            b.setWordWrap(True)
            col.addWidget(b)
        row.addLayout(col, 1)
        if action:                      # (yazı, işlev): ör. 'Geri al'. Tıklayınca işlev çalışır, bildirim kapanır
            text, fn = action
            th = theme.current()
            b = QPushButton(text)
            b.setObjectName("ToastAction")
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            b.setStyleSheet(
                f"QPushButton {{ background: transparent; border: 1px solid {theme.rgba(th['text'], 0.22)};"
                f" border-radius: 6px; padding: 4px 10px; color: {th['text']}; font-weight: 600; }}"
                f" QPushButton:hover {{ background: {theme.rgba(th['text'], 0.08)}; }}")
            b.clicked.connect(lambda: (fn(), self.close_toast()))
            row.addWidget(b, 0, Qt.AlignmentFlag.AlignVCenter)
        self.adjustSize()
        hfw = row.heightForWidth(self.width())        # kaydırmalı etiketlerin gerçek yüksekliği (adjustSize tahmin ediyor)
        if hfw > 0:
            self.setFixedHeight(max(hfw, self.sizeHint().height()))

    def mousePressEvent(self, event):
        self.close_toast()

    def close_toast(self):
        if _manager:
            _manager.remove(self)


def _first_line(kind, body):
    if kind == "error":     # hatada sadece ilk satır (ayrıntı günlükte / kopyala düğmesinde)
        body = next((ln.strip() for ln in (body or "").splitlines() if ln.strip()), "")
        if len(body) > 160:
            body = body[:157].rstrip() + "…"
    return body


class DesktopToast(QWidget):
    """Uygulama arka plandayken ekranın sağ altında çıkan küçük kutu (uygulamanın kendi görünümünde)."""
    W = 360
    LIFE_MS = 8000

    def __init__(self, mgr, title, body, kind, path=None):
        super().__init__(None, Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint |
                         Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowDoesNotAcceptFocus)
        self.mgr, self.path = mgr, path
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setFixedWidth(self.W)
        th = theme.current()
        color = {"success": theme.SUCCESS, "error": theme.DANGER, "warning": theme.WARNING}.get(kind, th["accent2"])
        outer = QVBoxLayout(self)
        outer.setContentsMargins(0, 0, 0, 0)
        card = QFrame(self)
        card.setObjectName("DeskToast")
        card.setStyleSheet(
            f"QFrame#DeskToast {{ background: {theme.rgba(th['surface'], 0.97)}; border: 1px solid "
            f"{theme.rgba(th['text'], 0.10)}; border-left: 3px solid {color}; border-radius: 14px; }}"
            f"QLabel {{ background: transparent; }}")
        outer.addWidget(card)
        col = QVBoxLayout(card)
        col.setContentsMargins(16, 12, 12, 14)
        col.setSpacing(6)
        head = QHBoxLayout()
        head.setSpacing(8)
        ico = QLabel()
        ico.setPixmap(QIcon(str(resource("assets", "app_icon.png"))).pixmap(16, 16))
        app = QLabel("Amara Suite")
        app.setStyleSheet(f"color: {th['muted']}; font-size: 9pt;")
        close = QPushButton()
        close.setObjectName("Ghost")
        close.setFixedSize(24, 24)
        from . import icons
        from .i18n import t

        icons.apply(close, "x", 14, "muted")
        close.setToolTip(t("common.close"))
        close.setAccessibleName(t("common.close"))
        close.setCursor(Qt.CursorShape.PointingHandCursor)
        close.clicked.connect(self.fade_out)
        head.addWidget(ico)
        head.addWidget(app)
        head.addStretch(1)
        head.addWidget(close)
        col.addLayout(head)
        tl = QLabel(title)
        tl.setWordWrap(True)
        tl.setStyleSheet(f"color: {th['text']}; font-weight: 600; font-size: 10.5pt;")
        col.addWidget(tl)
        body = _first_line(kind, body)
        if body:
            bl = QLabel(body)
            bl.setWordWrap(True)
            bl.setStyleSheet(f"color: {th['muted']}; font-size: 9pt;")
            col.addWidget(bl)
        if path:
            from .i18n import t

            row = QHBoxLayout()
            row.setSpacing(8)
            b_open = QPushButton(t("result.open"))
            b_open.setObjectName("Primary")
            b_open.setCursor(Qt.CursorShape.PointingHandCursor)
            b_open.clicked.connect(self._open)
            b_show = QPushButton(t("job.show"))
            b_show.setObjectName("Ghost")
            b_show.setCursor(Qt.CursorShape.PointingHandCursor)
            b_show.clicked.connect(self._show)
            row.addWidget(b_open)
            row.addWidget(b_show)
            row.addStretch(1)
            col.addSpacing(4)
            col.addLayout(row)
        self.adjustSize()
        self._life = QTimer(self)
        self._life.setSingleShot(True)
        self._life.setInterval(self.LIFE_MS)
        self._life.timeout.connect(self.fade_out)
        self._gone = False

    # ------------------------------------------------------------------ davranış
    def popup(self, target: QPoint):
        self.move(target + QPoint(40, 0) if settings.get("animations") else target)
        self.setWindowOpacity(0.0 if settings.get("animations") else 1.0)
        self.show()
        self.raise_()
        if settings.get("animations"):
            a = QPropertyAnimation(self, b"pos", self)
            a.setDuration(260)
            a.setEndValue(target)
            a.setEasingCurve(QEasingCurve.Type.OutCubic)
            a.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)
            o = QPropertyAnimation(self, b"windowOpacity", self)
            o.setDuration(220)
            o.setStartValue(0.0)
            o.setEndValue(1.0)
            o.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)
        self._life.start()

    def enterEvent(self, e):                # fare üstündeyken kapanmasın
        self._life.stop()
        super().enterEvent(e)

    def leaveEvent(self, e):
        if not self._gone:
            self._life.start(3000)
        super().leaveEvent(e)

    def mousePressEvent(self, e):           # kutuya tıklamak: uygulamayı öne getir
        self.mgr.bring_front()
        self.fade_out()

    def _open(self):
        QDesktopServices.openUrl(QUrl.fromLocalFile(self.path))
        self.fade_out()

    def _show(self):
        from .paths import reveal

        reveal(self.path)
        self.fade_out()

    def fade_out(self):
        if self._gone:
            return
        self._gone = True
        self._life.stop()
        if not settings.get("animations"):
            return self._done()
        o = QPropertyAnimation(self, b"windowOpacity", self)
        o.setDuration(240)
        o.setStartValue(self.windowOpacity())
        o.setEndValue(0.0)
        o.finished.connect(self._done)
        o.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)

    def _done(self):
        self.hide()
        self.mgr.desk_removed(self)
        self.deleteLater()


class ToastManager:
    def __init__(self, window: QWidget):
        self.win = window
        self.items: list[Toast] = []
        self.desk: list[DesktopToast] = []
        self.tray = None

    def show(self, title, body="", kind="info", ms=4500, path=None, action=None):
        toast = Toast(self.win, title, body, kind, action)
        if action:
            ms = max(ms, 7000)                          # geri almaya vakit kalsın
        toast.show()
        toast.raise_()
        self.items.append(toast)
        self.layout(animate_new=toast)
        QTimer.singleShot(ms, lambda: self.remove(toast))
        if settings.get("system_notify") and (not self.win.isActiveWindow() or self.win.isMinimized()):
            if QApplication.platformName().startswith("wayland"):
                self._system(title, body, kind)         # Wayland: pencere yeri seçilemez
            else:
                self._desktop(title, body, kind, path)

    # ------------------------------------------------------------------ masaüstü kutusu
    def _desktop(self, title, body, kind, path):
        d = DesktopToast(self, title, body, kind, path)
        self.desk.append(d)
        while len(self.desk) > 3:                       # en fazla 3 üst üste (en eskisi gider)
            self.desk.pop(0).fade_out()
        target = self._desk_layout(new=d)
        d.popup(target)

    def _desk_layout(self, new=None) -> QPoint:
        scr = self.win.screen() or QApplication.primaryScreen()
        ag = scr.availableGeometry()
        y = ag.bottom() - 16
        target = None
        for d in reversed(self.desk):
            d.adjustSize()
            y -= d.height()
            p = QPoint(ag.right() - d.width() - 16, y)
            if d is new:
                target = p
            else:
                d.move(p)
            y -= 10
        return target or QPoint(ag.right() - DesktopToast.W - 16, ag.bottom() - 120)

    def desk_removed(self, d):
        if d in self.desk:
            self.desk.remove(d)
            self._desk_layout()

    def bring_front(self):
        w = self.win
        if hasattr(w, "bring_front"):           # ana pencere: tepside gizliyse açar, tam ekranı bozmaz
            w.bring_front()
            return
        if w.isMinimized():
            w.showNormal()
        w.raise_()
        w.activateWindow()

    def remove(self, toast):
        if toast in self.items:
            self.items.remove(toast)
            toast.deleteLater()
            self.layout()

    def layout(self, animate_new=None):
        margin = 18
        y = self.win.height() - margin - getattr(self.win, "_toast_lift", 0)   # 'İş bitince' düğmesinin üstünden
        for toast in reversed(self.items):
            toast.adjustSize()
            y -= toast.height()
            target = QPoint(self.win.width() - toast.width() - margin, y)
            if toast is animate_new and settings.get("animations"):
                toast.move(target + QPoint(30, 0))
                anim = QPropertyAnimation(toast, b"pos", toast)
                anim.setDuration(180)
                anim.setEndValue(target)
                anim.setEasingCurve(QEasingCurve.Type.OutCubic)
                anim.start(QPropertyAnimation.DeletionPolicy.DeleteWhenStopped)
            else:
                toast.move(target)
            y -= 10

    def _system(self, title, body, kind):
        try:
            tray = self.win.ensure_tray()                       # tek tepsi simgesi (tray.py); tepsi yoksa None
            if tray is not None:
                tray.message(title, body, kind)
        except Exception:
            pass


def install(window):
    global _manager
    _manager = ToastManager(window)
    return _manager


UWU_FACES = {"success": " ✧ yay ^ω^ ✧", "error": " (T_T)", "warning": " (o_o;)", "info": " ^w^"}


def notify(title: str, body: str = "", kind: str = "info", sound: bool = True, path: str | None = None,
           action=None):
    """path: işin çıktısı; arka planda çıkan kutuda 'Dosyayı aç' / 'Klasörde göster' için.
    action: (yazı, işlev) — bildirimde bir düğme (ör. 'Geri al')."""
    from .settings import settings

    if settings.get("uwu"):
        title += UWU_FACES.get(kind, "")
    if sound:
        sounds.play({"success": "success", "error": "error"}.get(kind, "tick"))
    if _manager:
        _manager.show(title, body, kind, path=path, action=action)
