"""Amara Suite kurulum programı (tek dosya: "Amara Suite Setup.exe").

Uygulamanın kendisiyle aynı tasarımda: Vogue başlık, cam, uçuşan yıldızlar.
- Yönetici izni istemez; %LOCALAPPDATA%\\Programs\\Amara Suite içine kurar.
- Masaüstü / Başlat menüsü kısayolu, "Uygulamalar ve özellikler" kaydı.
- Bilgisayarda FFmpeg yoksa indirip uygulamanın yanına kurar (video/ses araçları için).

Test / otomasyon için sessiz kurulum:
    "Amara Suite Setup.exe" --silent [--dir YOL] [--no-shortcuts] [--no-register] [--no-ffmpeg]
Uygulamanın kendi güncellemesi (amara/updater.py başlatır):
    "Amara Suite Setup.exe" --silent --update --dir YOL --no-ffmpeg --launch --wait-pid PID
"""
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

if not getattr(sys, "frozen", False):  # geliştirme: proje kökünü yola ekle
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from PySide6.QtCore import QThread, Signal  # noqa: E402

from amara import APP_NAME, VERSION  # noqa: E402
from amara.ffmpeg import FFMPEG_ZIP_URL, find_ffmpeg  # noqa: E402
from amara.i18n import t  # noqa: E402
from amara.installinfo import (EXE_NAME, MARKER, default_dir, desktop_dir, is_running, make_shortcut,  # noqa: E402
                               register, registered_dir, start_menu_dir)


def payload_path() -> Path:
    for i, a in enumerate(sys.argv):
        if a == "--payload" and i + 1 < len(sys.argv):
            return Path(sys.argv[i + 1])
    base = getattr(sys, "_MEIPASS", None)
    return Path(base) / "payload.zip" if base else Path(__file__).resolve().parent.parent / "build" / "payload.zip"


def _close_tray_app(d: Path, wait: float = 15.0) -> bool:
    """Uygulama tepside (penceresi gizli) çalışıyorsa: borusuna '--quit' yaz, kapanana kadar bekle (kurulumda QtNetwork
    yok, boru doğrudan dosya gibi açılır). Eski sürüm / boru yok: hiçbir şey yapmaz, eski 'kapatın' uyarısı çıkar."""
    try:
        from amara.instance import quit_via_pipe

        f = quit_via_pipe()
    except Exception:  # noqa: BLE001
        return False
    if f is None:
        return False
    try:
        end = time.monotonic() + wait
        while time.monotonic() < end:
            if not is_running(d):
                return True
            time.sleep(0.25)
        return not is_running(d)
    finally:
        try:
            f.close()
        except OSError:
            pass


class InstallError(Exception):
    pass


class InstallJob(QThread):
    status = Signal(str)
    progress = Signal(int)
    done = Signal(bool, str, list)

    def __init__(self, target: Path, desktop=True, startmenu=True, reg=True, ffmpeg=True):
        super().__init__()
        self.target, self.desktop, self.startmenu, self.reg, self.want_ffmpeg = Path(target), desktop, startmenu, reg, ffmpeg
        self.notes: list[str] = []

    def run(self):
        try:
            self.work()
            self.done.emit(True, "", self.notes)
        except Exception as e:  # noqa: BLE001
            self.done.emit(False, t("inst.failed", err=e), self.notes)

    def work(self):
        d = self.target
        d.mkdir(parents=True, exist_ok=True)
        if is_running(d):
            _close_tray_app(d)
        if is_running(d):
            raise InstallError(t("inst.running"))
        old = d / "_internal"
        if old.exists():  # eski sürümün kütüphaneleri karışmasın
            shutil.rmtree(old)
        top = 85 if self.want_ffmpeg else 96
        with zipfile.ZipFile(payload_path()) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            total = max(1, sum(i.file_size for i in infos))
            got, last = 0, -1
            for info in infos:
                z.extract(info, d)
                got += info.file_size
                pct = int(got / total * top)
                if pct != last:
                    last = pct
                    self.progress.emit(pct)
                    self.status.emit(t("inst.copying", pct=int(got / total * 100)))
        (d / MARKER).write_text(VERSION, encoding="utf-8")
        exe = d / EXE_NAME
        if self.desktop or self.startmenu:
            self.status.emit(t("inst.shortcuts"))
            for want, folder in ((self.desktop, desktop_dir()), (self.startmenu, start_menu_dir())):
                if want:
                    try:
                        make_shortcut(folder / f"{APP_NAME}.lnk", exe, d)
                    except Exception as e:  # noqa: BLE001
                        self.notes.append(f"{folder}: {e}")
        if self.reg:
            register(d)
        from amara.installinfo import pinned_shortcut, refresh_shell_icons, shortcut_paths

        refresh_shell_icons([exe, *shortcut_paths(), pinned_shortcut()])   # güncellemeden sonra eski simge kalmasın
        if self.want_ffmpeg:
            try:
                self._ffmpeg(d / "ffmpeg", top)
            except Exception:  # noqa: BLE001 — FFmpeg olmadan da uygulama açılır, sonra indirilebilir
                self.notes.append(t("inst.ff_fail"))
        self.progress.emit(100)

    def _ffmpeg(self, dest: Path, start: int):
        dest.mkdir(parents=True, exist_ok=True)
        tmp = Path(tempfile.gettempdir()) / "amara_ffmpeg.zip"
        req = urllib.request.Request(FFMPEG_ZIP_URL, headers={"User-Agent": f"AmaraSuiteSetup/{VERSION}"})
        with urllib.request.urlopen(req, timeout=30) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("content-length") or 0)
            got, last = 0, -1
            while chunk := r.read(256 * 1024):
                f.write(chunk)
                got += len(chunk)
                if total:
                    pct = int(got / total * 100)
                    if pct != last:
                        last = pct
                        self.progress.emit(start + int((100 - start - 2) * got / total))
                        self.status.emit(t("inst.ff_dl", pct=pct))
        self.status.emit(t("inst.ff_extract"))
        found = 0
        with zipfile.ZipFile(tmp) as z:
            for name in z.namelist():
                base = name.rsplit("/", 1)[-1].lower()
                if base in ("ffmpeg.exe", "ffprobe.exe"):
                    with z.open(name) as src, open(dest / base, "wb") as out:
                        shutil.copyfileobj(src, out)
                    found += 1
        tmp.unlink(missing_ok=True)
        if found < 2:
            raise InstallError("ffmpeg")


# ============================================================================ sessiz kurulum
def _wait_pid(pid: int, timeout: float = 45.0):
    """Güncellemede eski uygulamanın tamamen kapanmasını bekle (dosyaları kilitli kalmasın)."""
    if sys.platform != "win32" or pid <= 0:
        return
    import ctypes

    k32 = ctypes.windll.kernel32
    h = k32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if h:
        k32.WaitForSingleObject(h, int(timeout * 1000))
        k32.CloseHandle(h)


def silent() -> int:
    """Sessiz kurulum. Güncelleme: --update --dir YOL --wait-pid PID --launch"""
    from PySide6.QtCore import QCoreApplication

    QCoreApplication(sys.argv)
    args = sys.argv
    update = "--update" in args
    target = Path(args[args.index("--dir") + 1]) if "--dir" in args else (registered_dir() or default_dir())
    if "--wait-pid" in args:
        try:
            _wait_pid(int(args[args.index("--wait-pid") + 1]))
        except (ValueError, IndexError):
            pass
    if update:
        for _ in range(30):  # exe kilidi bazen bir an daha sürer
            if not is_running(target):
                break
            time.sleep(0.5)
        # güncellemede kullanıcının kısayol tercihini koru: sadece zaten varsa yenile
        desk = (desktop_dir() / f"{APP_NAME}.lnk").exists()
        menu = (start_menu_dir() / f"{APP_NAME}.lnk").exists()
    else:
        desk = menu = "--no-shortcuts" not in args
    job = InstallJob(target, desktop=desk, startmenu=menu, reg="--no-register" not in args,
                     ffmpeg="--no-ffmpeg" not in args and not update and not find_ffmpeg())
    job.status.connect(lambda s: print(s, flush=True))
    result = {}
    job.done.connect(lambda ok, msg, notes: result.update(ok=ok, msg=msg, notes=notes))
    job.run()
    ok = bool(result.get("ok"))
    print("OK" if ok else f"FAILED: {result.get('msg')}", result.get("notes") or "")
    if "--launch" in args:
        exe = target / EXE_NAME
        if exe.exists():  # başarısız olsa bile (eski sürüm duruyorsa) uygulamayı geri aç
            extra = [] if ok else ["--update-failed"]
            subprocess.Popen([str(exe), *extra], cwd=str(target), creationflags=0x00000008, close_fds=True)
    return 0 if ok else 1


# ============================================================================ pencere
def gui() -> int:
    from PySide6.QtWidgets import QApplication, QFileDialog, QLineEdit

    app = QApplication(sys.argv)
    from amara import fonts
    from amara.i18n import LANGUAGES, i18n
    from amara.setupui import Shell, apply_style, prepare_app
    from amara.widgets.basic import button, combo, field, hbox, label, toggle_row

    prepare_app()
    win = Shell()
    i18n.bind(win.kicker, lambda w: w.setText(f"AMARA SUITE {VERSION}"))
    i18n.bind(win.title, lambda w: w.setText(t("inst.title")))

    path = QLineEdit(str(registered_dir() or default_dir()))
    path.setStyleSheet("font-size: 11pt;")
    browse = button("inst.browse", "Ghost")

    def pick():
        d = QFileDialog.getExistingDirectory(win, t("inst.folder"), path.text())
        if d:
            p = Path(d)
            path.setText(str(p if p.name == APP_NAME else p / APP_NAME))

    browse.clicked.connect(pick)
    from PySide6.QtWidgets import QWidget

    box = QWidget()
    box.setLayout(field("inst.folder", path))
    win.body.addLayout(hbox(box, browse))
    win.body.addSpacing(6)
    r1, desk = toggle_row("inst.desktop", True)
    r2, start = toggle_row("inst.startmenu", True)
    win.body.addLayout(r1)
    win.body.addLayout(r2)
    has_ff = bool(find_ffmpeg())
    r3, ff = toggle_row("inst.ffmpeg", not has_ff)
    if has_ff:
        ff_note = label("inst.ffmpeg_found", "Muted", wrap=True)
        win.body.addWidget(ff_note)
    else:
        win.body.addLayout(r3)

    lang = combo(items=[(name, code) for code, name in LANGUAGES])
    codes = [c for c, _ in LANGUAGES]
    lang.setCurrentIndex(codes.index(i18n.lang) if i18n.lang in codes else 1)
    lang.setFixedWidth(170)

    def change_lang(_):
        i18n.set_language(lang.currentData())
        apply_style()

    lang.currentIndexChanged.connect(change_lang)
    install = button("inst.install", "Primary")
    win.set_footer(install, None, lang)
    state = {}

    def finished(ok, msg, notes):
        win.bar.setValue(100 if ok else 0)
        if not ok:
            win.status.setText(msg)
            install.setEnabled(True)
            for w in (path, browse, desk, start, ff):
                w.setEnabled(True)
            return
        win.title.setText(t("inst.done"))
        win.status.setText("\n".join([t("inst.done_body"), *notes]))
        open_btn = button("inst.open", "Primary")
        close_btn = button("inst.close", "Ghost")
        exe = Path(path.text()) / EXE_NAME

        def launch():
            subprocess.Popen([str(exe)], cwd=str(exe.parent), creationflags=0x00000008)
            app.quit()

        open_btn.clicked.connect(launch)
        close_btn.clicked.connect(app.quit)
        win.set_footer(open_btn, close_btn, None)
        fonts.spaced(open_btn, 2.4)

    def go():
        target = Path(path.text().strip() or default_dir())
        for w in (path, browse, desk, start, ff, install):
            w.setEnabled(False)
        win.bar.show()
        win.status.setText(t("inst.installing"))
        job = InstallJob(target, desk.isChecked(), start.isChecked(), True, ff.isChecked() and not has_ff)
        job.status.connect(win.status.setText)
        job.progress.connect(win.bar.setValue)
        job.done.connect(finished)
        state["job"] = job
        job.start()

    install.clicked.connect(go)
    win.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(silent() if "--silent" in sys.argv else gui())
