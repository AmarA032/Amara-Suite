"""Güncelleme arayüzü: sağ üstte küçük 'Güncelleme var' düğmesi, notlar penceresi, indirme ilerlemesi."""
from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import QApplication, QProgressDialog, QPushButton

from .. import VERSION, theme, updater
from ..fonts import spaced
from ..i18n import i18n, t


class UpdatePill(QPushButton):
    """Pencerenin sağ üst köşesinde duran, tıklanınca güncelleme penceresini açan düğme."""

    def __init__(self, win):
        super().__init__(win.centralWidget())
        self.win, self.info = win, None
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        spaced(self, 1.2)
        self.clicked.connect(lambda: show_dialog(self.win, self.info))
        i18n.bind(self, lambda w: w._retext())
        self.hide()

    def _retext(self):
        if self.info:
            self.setText("↑  " + t("upd.pill", v=self.info["version"]))
            self.adjustSize()
            self.place()

    def restyle(self):
        th = theme.current()
        self.setStyleSheet(
            f"QPushButton {{ background: {theme.rgba(th['accent'], 0.92)}; color: {th.get('on_accent', '#ffffff')};"
            f" border: none; border-radius: 14px; padding: 6px 16px; font-size: 9pt; }}"
            f"QPushButton:hover {{ background: {th['accent2']}; color: {theme.ink_on(th['accent2'])}; }}")

    def set_info(self, info):
        self.info = info
        if info:
            self.restyle()
            self._retext()
            self.show()
            self.raise_()
        else:
            self.hide()

    def place(self):
        parent = self.parentWidget()
        if parent is None:
            return
        rtl = self.layoutDirection() == Qt.LayoutDirection.RightToLeft
        strip = getattr(self.win, "title_strip", None)
        if strip is not None:       # kendi üst şeridimiz: rozet şeritte, küçült/büyüt/kapat düğmelerinin yanında
            off, y = strip.buttons_width() + 12, max(0, (strip.HEIGHT - self.height()) // 2)
        else:
            off, y = 24, 14
        x = off if rtl else parent.width() - self.width() - off
        self.move(max(0, x), y)


def show_dialog(win, info):
    if not info:
        return
    from .dialogs import ask

    notes = (info.get("notes") or "").strip()
    detail = (t("upd.notes") + "\n" + (notes[:1500] + ("…" if len(notes) > 1500 else ""))) if notes else ""
    self_update = updater.can_self_update() and info.get("url") and info.get("sig_url")
    pick = ask(win, t("upd.title"), t("upd.body", v=info["version"], cur=VERSION),
               [("now", t("upd.now") if self_update else t("upd.open_page"), "primary"),
                ("later", t("upd.later"), "cancel")], default="now", detail=detail)
    if pick != "now":
        return
    if not self_update:
        QDesktopServices.openUrl(QUrl(info.get("page") or info.get("url") or ""))
        return
    download_and_install(win, info)


def download_and_install(win, info):
    job = updater.DownloadJob(info)
    dlg = QProgressDialog(t("upd.downloading", v=info["version"]), t("common.cancel"), 0, 100, win)
    dlg.setWindowTitle(t("upd.title"))
    dlg.setWindowModality(Qt.WindowModality.WindowModal)
    dlg.setMinimumDuration(0)
    dlg.setAutoClose(False)
    dlg.setAutoReset(False)
    job.progress.connect(dlg.setValue)
    job.log.connect(dlg.setLabelText)
    dlg.canceled.connect(job.cancel)

    def done(ok, msg, path):
        dlg.close()
        if not ok:
            if msg != t("job.cancelled"):
                from .dialogs import info as info_box

                info_box(win, t("upd.title"), msg)
            return
        from ..notify import notify

        notify(t("upd.title"), t("upd.restarting"), "info")
        win._updating = True  # kapanırken 'iş var' sorusunu sorma
        if updater.install_and_restart(path):
            QApplication.processEvents()
            win.close()  # ayarlar kaydedilir, işler durdurulur
            QApplication.quit()
        else:
            win._updating = False

    job.done.connect(done)
    win._update_job = job
    job.start()
    dlg.show()
