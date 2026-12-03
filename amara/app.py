"""Uygulamayı başlatır."""
import os
import sys
import time
import traceback

from . import APP_ID, APP_NAME, VERSION


def _set_app_id():
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
        except Exception:
            pass


def _excepthook(etype, value, tb):
    """Yakalanmayan hata uygulamayı çökertmesin: log'a yaz + bildirim göster."""
    text = "".join(traceback.format_exception(etype, value, tb))
    try:
        from .paths import data_dir

        with open(data_dir() / "error.log", "a", encoding="utf-8") as f:
            f.write(f"\n--- {time.ctime()}\n{text}")
    except Exception:
        pass
    sys.__stderr__ and sys.__stderr__.write(text)
    try:
        from .i18n import t
        from .notify import notify

        notify(t("err.unexpected"), f"{etype.__name__}: {value}", "error")
    except Exception:
        pass


def run() -> int:
    os.environ.setdefault("QT_LOGGING_RULES", "qt.multimedia*=false;qt.qpa.*=false")
    _set_app_id()
    from PySide6.QtCore import Qt
    from PySide6.QtWidgets import QApplication

    QApplication.setHighDpiScaleFactorRoundingPolicy(Qt.HighDpiScaleFactorRoundingPolicy.PassThrough)
    app = QApplication(sys.argv)
    app.setApplicationName(APP_NAME)
    app.setApplicationVersion(VERSION)
    app.setStyle("Fusion")
    # tek örnek: zaten açıksa onu öne getir (tepsideyse açılır) ve kapan — ikinci kopya hiç açılmaz. Öz testte
    # (başka klasör / çalışan uygulama ile karışmasın) ve '--no-single' ile yok.
    server = None
    if not os.environ.get("AMARA_SELFTEST") and "--no-single" not in sys.argv:
        from . import instance

        if not instance.claim():                 # başka bir canlı kopya var (belki hâlâ açılıyor): ona söyle
            instance.send(sys.argv[1:])
            return 0
        if "--quit" in sys.argv:                 # çalışan yok: yapılacak bir şey de yok
            return 0
        server = instance.Server(app)            # dinleme pencere hazır olunca (aşağıda): mesaj boşa düşmesin
    app.setQuitOnLastWindowClosed(False)         # tepside gizliyken küçük pencereler (bildirim, kutu) uygulamayı kapatmasın
    sys.excepthook = _excepthook
    from .jobs import stop_all

    app.aboutToQuit.connect(stop_all)   # arka plan işleri bitmeden çıkılırsa Qt programı çökertiyor

    from . import fonts
    from .i18n import i18n
    from .settings import settings

    fonts.init()
    i18n.set_language(settings.get("language") or i18n.detect())

    from .main_window import MainWindow

    win = MainWindow()
    win._instance = server
    if server is not None:
        server.message.connect(win.on_instance_message)
        server.listen()
    from . import autostart

    autostart.sync(settings)                     # kayıtlı komut güncel mi (başka klasöre kurulduysa düzelt)
    if not win._hidden_start:
        win.show()
    report = os.environ.get("AMARA_SELFTEST")
    if report:  # derlenmiş exe testi: tüm sayfaları ve dilleri dene, sonucu dosyaya yaz, kapan
        from PySide6.QtCore import QTimer

        QTimer.singleShot(300, lambda: _selftest(win, report))
    return app.exec()


def _selftest(win, report_path):
    from PySide6.QtWidgets import QApplication

    from .i18n import LANGUAGES
    from .main_window import ErrorPage
    from .pages import PAGES
    from .settings import settings

    lines = []
    for pid, *_ in PAGES:
        win.show_page(pid)
        QApplication.processEvents()
        page = win.pages[pid]
        lines.append(f"{pid}: {'ERROR' if isinstance(page, ErrorPage) else 'ok'}")
    for code, _ in LANGUAGES:
        settings.set("language", code)
        QApplication.processEvents()
    for mod in ("yt_dlp", "yt_dlp_ejs.yt.solver", "qrcode", "PIL.Image", "pynput.keyboard", "PySide6.QtMultimedia", "PySide6.QtNetwork", "numpy", "onnxruntime"):
        try:
            __import__(mod)
            lines.append(f"import {mod}: ok")
        except Exception as e:  # noqa: BLE001
            lines.append(f"import {mod}: FAIL {e}")
    try:   # YouTube çözücü betikleri (.js veri dosyaları) pakete girmiş mi
        import yt_dlp_ejs.yt.solver as solver

        lines.append(f"ejs scripts: ok ({len(solver.core())} + {len(solver.lib())})")
    except Exception as e:  # noqa: BLE001
        lines.append(f"ejs scripts: FAIL {e}")
    from .ffmpeg import find_ffmpeg, run_quiet

    lines.append(f"ffmpeg: {find_ffmpeg()}")
    # paketli Linux: dış programlar uygulamanın kütüphane yoluyla açılmamalı (Main._restore_library_path)
    lib = os.environ.get("LD_LIBRARY_PATH", "")
    meipass = getattr(sys, "_MEIPASS", "") or "\0"
    lines.append(f"library path: {'FAIL ' + lib if meipass in lib else 'ok'}")
    ff = find_ffmpeg()
    if ff:   # sistemin / indirilen FFmpeg'i gerçekten çalışıyor mu (kısa bir kodlama)
        try:
            r = run_quiet([ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                           "testsrc2=size=320x240:rate=10:duration=1", "-c:v", "mpeg4", "-f", "null", "-"], timeout=60)
            lines.append(f"ffmpeg run: {'ok' if r.returncode == 0 else 'FAIL ' + (r.stderr or '')[-300:]}")
        except Exception as e:  # noqa: BLE001
            lines.append(f"ffmpeg run: FAIL {e}")
    lines.append(f"version: {VERSION}")
    if os.environ.get("AMARA_SELFTEST_UPDATE"):
        # yalnız derleme testi (AMARA_UPDATE_API yerel sahte sunucuyu gösterir): gerçek paket kendini günceller;
        # yeniden açılan sürüm testini '<rapor>.after' dosyasına yazar (döngüye girmesin diye bu değişken silinir)
        from . import updater

        try:
            upd = updater.latest() or {}
            lines.append(f"update found: {upd.get('version')} package={bool(upd.get('url'))} "
                         f"self-update={updater.can_self_update()}")
            _msg, new_path = updater.DownloadJob(upd).work()
            os.environ.pop("AMARA_SELFTEST_UPDATE", None)
            os.environ["AMARA_SELFTEST"] = report_path + ".after"
            lines.append(f"update install: {'ok' if updater.install_and_restart(new_path) else 'FAIL'}")
        except Exception as e:  # noqa: BLE001
            lines.append(f"update install: FAIL {e}")
    with open(report_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    QApplication.quit()
