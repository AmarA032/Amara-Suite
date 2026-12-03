"""Bilgisayar açılınca arka planda başlama (tepside, pencere açmadan).

Windows: HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run altında bir değer ('Başlangıç uygulamaları'nda görünür).
Kullanıcı orada kapatınca Windows değeri SİLMEZ, Explorer\\StartupApproved\\Run altına 'kapalı' işareti yazar: kapalı
sayılır; uygulamadan yeniden açınca o işaret de kaldırılır (yoksa açık görünür ama hiç başlamazdı).
Linux: ~/.config/autostart/amara-suite.desktop. Komut '--tray' alır: pencere açılmaz.
Değer adı AMARA_AUTOSTART_NAME ile değiştirilebilir (testler gerçek kaydı bozmasın)."""
import os
import shutil
import sys
from pathlib import Path

RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
APPROVED_KEY = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
DEFAULT_NAME = "AmaraSuite"


def value_name() -> str:
    return os.environ.get("AMARA_AUTOSTART_NAME") or DEFAULT_NAME


def _exe() -> str:
    exe = Path(sys.executable)
    if getattr(sys, "frozen", False):
        return str(exe)
    if sys.platform == "win32":                 # kaynaktan: konsol penceresi açılmasın diye pythonw
        for cand in (exe.with_name("pythonw.exe"), shutil.which("pythonw")):
            if cand and Path(cand).exists():
                return str(cand)
    return str(exe)


def argv() -> list:
    if getattr(sys, "frozen", False):
        return [_exe(), "--tray"]
    return [_exe(), str(Path(__file__).resolve().parent.parent / "Main.py"), "--tray"]


def command() -> str:
    """Her açılışta çalışacak komut (yollar tırnaklı: 'Amara Suite' gibi boşluklu klasörler)."""
    return " ".join(a if a.startswith("--") else f'"{a}"' for a in argv())


# ------------------------------------------------------------------ Linux (.desktop)
def _desktop_path() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "autostart" / "amara-suite.desktop"


def _exec_arg(a: str) -> str:
    """Desktop Entry kuralı: tırnak içinde " ` $ \\ önüne \\ konur; sonra dizge kuralıyla her \\ ikilenir; % → %%."""
    if a.startswith("--"):
        return a
    q = a.replace("\\", "\\\\").replace('"', '\\"').replace("`", "\\`").replace("$", "\\$")
    return '"' + q.replace("\\", "\\\\").replace("%", "%%") + '"'


def _exec_line() -> str:
    return " ".join(_exec_arg(a) for a in argv())


def _desktop_text() -> str:
    return ("[Desktop Entry]\nType=Application\nName=Amara Suite\nComment=Amara Suite (background)\n"
            f"Exec={_exec_line()}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n")


# ------------------------------------------------------------------ Windows (Run + StartupApproved)
def _approved_off() -> bool:
    """Windows 'Başlangıç uygulamaları'nda kapatılmış mı (ilk bayt tek = kapalı)."""
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APPROVED_KEY) as k:
            data = winreg.QueryValueEx(k, value_name())[0]
    except OSError:
        return False
    return isinstance(data, (bytes, bytearray)) and len(data) > 0 and bool(data[0] & 1)


def _approved_clear():
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, APPROVED_KEY, 0, winreg.KEY_SET_VALUE) as k:
            winreg.DeleteValue(k, value_name())
    except OSError:
        pass


def current() -> str | None:
    """Şu an kayıtlı ve etkin komut (Windows: Run değeri; Linux: Exec satırı olduğu gibi). Yoksa / kapatılmışsa None."""
    try:
        if sys.platform == "win32":
            import winreg

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
                val = str(winreg.QueryValueEx(k, value_name())[0])
            return None if _approved_off() else val
        p = _desktop_path()
        if p.exists():
            for line in p.read_text(encoding="utf-8").splitlines():
                if line.startswith("Exec="):
                    return line[5:]
    except OSError:
        pass
    return None


def expected() -> str:
    """current()'in olması gereken hâli (kayıt güncel mi karşılaştırması)."""
    return command() if sys.platform == "win32" else _exec_line()


def is_enabled() -> bool:
    return current() is not None


def set_enabled(on: bool) -> bool:
    """Açar / kapatır. Başarılıysa True."""
    try:
        if sys.platform == "win32":
            import winreg

            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
                if on:
                    winreg.SetValueEx(k, value_name(), 0, winreg.REG_SZ, command())
                else:
                    try:
                        winreg.DeleteValue(k, value_name())
                    except FileNotFoundError:
                        pass
            _approved_clear()               # açarken: Windows'taki 'kapalı' işareti kalkar; kapatırken: iz kalmasın
            return True
        p = _desktop_path()
        if on:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(_desktop_text(), encoding="utf-8")
        else:
            p.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def sync(settings) -> None:
    """Her açılışta: ayar açıksa kayıt güncel mi (uygulama başka klasöre kurulduysa yolu düzelt); kayıt silinmiş ya da
    Windows'un Başlangıç uygulamalarından kapatılmışsa ayarı sessizce kapat, kendiliğinden geri açma."""
    if not settings.get("autostart"):
        return
    cur = current()
    if cur is None:
        settings.set("autostart", False)
    elif cur != expected():
        set_enabled(True)
