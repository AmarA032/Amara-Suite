"""Kaldırıcı: kurulu exe'yi '--uninstall' ile çalıştırınca açılır (ayrı program yok).

Güvenlik: sadece kurulumun yazdığı işaret dosyası (.amara_install) olan klasör silinir;
geliştirme klasöründen yanlışlıkla çalıştırılırsa hiçbir şey silinmez.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import APP_NAME, VERSION
from .installinfo import EXE_NAME, MARKER, NO_WINDOW, remove_shortcuts, unregister
from .paths import app_dir, data_dir

DETACHED = 0x00000008  # DETACHED_PROCESS

# veri klasöründekiler üç gruba ayrılır (bilinmeyen her şey 'ayar' sayılır, yanlışlıkla silinmesin):
TOOLS = ("ffmpeg", "rife_ffmpeg", "rife", "ai", "whisper", "deno", "deepfilter")   # indirilen programlar + AI modelleri
CACHES = ("sounds", "ui", "thumbs", "temp", "error.log")             # her zaman silinir, gerekince yeniden oluşur


def _size(p: Path) -> int:
    if p.is_file():
        return p.stat().st_size
    return sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) if p.is_dir() else 0


def tools_size() -> int:
    """İndirilen araçların ve modellerin diskte kapladığı yer (bayt)."""
    d = data_dir()
    try:
        return sum(_size(d / n) for n in TOOLS)
    except OSError:
        return 0


def clean_data(keep_settings: bool, keep_tools: bool):
    """Veri klasörünü temizler. Ayarlar (settings.json, history.json, deneme sayacı…) keep_settings ile,
    indirilen araçlar/modeller keep_tools ile kalır; önbellekler her zaman gider. Boş kalırsa klasör de silinir."""
    d = data_dir()
    if not d.is_dir():
        return
    for item in list(d.iterdir()):
        name = item.name
        if name in TOOLS:
            if keep_tools:
                continue
        elif name not in CACHES and keep_settings:
            continue
        if item.is_dir():
            shutil.rmtree(item, ignore_errors=True)
        else:
            try:
                item.unlink()
            except OSError:
                pass
    try:
        d.rmdir()                       # sadece boşsa siler
    except OSError:
        pass


def _installed_dir() -> Path | None:
    d = app_dir()
    return d if (d / MARKER).exists() and (d / EXE_NAME).exists() else None


_qt_app = None


def _stop_running_app():
    """Uygulama tepside (gizli) çalışıyorsa kapanmasını iste ve bekle: çalışan exe kilitliyken klasör silinemezdi,
    uygulama da yarı silinmiş klasörden çalışmaya devam ederdi. İş sürüyorsa uygulama kendi sorusunu sorar."""
    global _qt_app
    try:
        from PySide6.QtCore import QCoreApplication

        from . import instance

        if QCoreApplication.instance() is None:          # sessiz kaldırma: Qt uygulaması yok (soket için gerekli)
            _qt_app = QCoreApplication([sys.argv[0]])
        if instance.send(["--quit"], connect_ms=600, ack_ms=3000):
            instance.wait_gone(15)
    except Exception:  # noqa: BLE001
        pass


def _uninstall(install_dir: Path, keep_data: bool, keep_tools: bool | None = None):
    _stop_running_app()
    remove_shortcuts()
    unregister()
    try:                                # bilgisayar açılınca başlatma kaydı (Run) kalmasın
        from . import autostart

        autostart.set_enabled(False)
    except Exception:  # noqa: BLE001
        pass
    if keep_tools is None:              # sessiz kaldırma (--quiet) eskisi gibi: ya hepsi kalır ya hepsi gider
        keep_tools = keep_data
    if not keep_data and not keep_tools:
        shutil.rmtree(data_dir(), ignore_errors=True)
    elif not (keep_data and keep_tools):
        clean_data(keep_data, keep_tools)
    # Çalışan exe kendini silemez: kapandıktan 2 sn sonra klasörü silen gizli bir komut başlat.
    # Komut satırı DÜZ METİN verilir: liste verilirse Python iç tırnakları \" yapar, cmd bunu anlamaz
    # ve boşluklu yol ("Amara Suite") bozulur — önceki sürümde klasör bu yüzden silinmiyordu.
    cmd = f'cmd /c ping 127.0.0.1 -n 3 >nul & rmdir /s /q "{install_dir}"'
    subprocess.Popen(cmd, cwd=os.environ.get("TEMP", "C:\\"), creationflags=NO_WINDOW, close_fds=True)


def run(argv) -> int:
    install_dir = _installed_dir()
    quiet = "--quiet" in argv
    if quiet:
        if install_dir:
            _uninstall(install_dir, keep_data=True)
        return 0 if install_dir else 1

    from PySide6.QtWidgets import QApplication

    app = QApplication(sys.argv)
    from .i18n import i18n, t
    from .setupui import Shell, prepare_app
    from .widgets.basic import button, label, toggle_row

    prepare_app()
    win = Shell()
    i18n.bind(win.kicker, lambda w: w.setText(f"Amara Suite {VERSION}"))
    i18n.bind(win.title, lambda w: w.setText(t("uninst.title")))
    body = label("uninst.body", "Dek", wrap=True)
    win.body.addWidget(body)
    row, keep = toggle_row("uninst.keep_data", True)
    win.body.addLayout(row)
    # indirilen araçlar + AI modelleri (FFmpeg, RIFE, Whisper, Deno, yapay zekâ modelleri): boyutuyla göster,
    # varsayılan olarak silinsin (kaldırınca yer açılsın); hiç indirilmemişse satır görünmez
    from . import fmt

    size = tools_size()
    tools_row, del_tools = toggle_row("uninst.del_tools", size > 0)
    tools_lb = tools_row.itemAt(1).widget()          # toggle_row: (anahtar, etiket, boşluk)
    i18n.bind(tools_lb, lambda w: w.setText(t("uninst.del_tools", size=fmt.size(size))))
    win.body.addLayout(tools_row)
    if size <= 0:
        del_tools.hide()
        tools_lb.hide()
    remove = button("uninst.remove", "Primary")
    cancel = button("common.cancel", "Ghost")
    cancel.clicked.connect(win.close)
    win.set_footer(remove, cancel, None)
    if install_dir is None:  # geliştirme ortamı / kurulu değil
        remove.setEnabled(False)
        win.status.setText(f"{APP_NAME}: {app_dir()}")

    def do_remove():
        _uninstall(install_dir, keep.isChecked(), keep_tools=not del_tools.isChecked())
        win.title.setText(t("uninst.done"))
        body.hide()
        keep.setEnabled(False)
        del_tools.setEnabled(False)
        close = button("inst.close", "Primary")
        close.clicked.connect(app.quit)
        win.set_footer(close, None)

    remove.clicked.connect(do_remove)
    win.show()
    return app.exec()
