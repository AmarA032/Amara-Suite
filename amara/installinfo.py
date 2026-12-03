"""Kurulum / kaldırma için ortak yardımcılar (Windows, yönetici izni gerektirmez).

- Kurulum yeri:   %LOCALAPPDATA%\\Programs\\Amara Suite
- Kısayollar:      Masaüstü + Başlat menüsü
- Kayıt:           HKCU\\...\\Uninstall\\AmaraSuite  ("Uygulamalar ve özellikler"de görünür)
"""
import os
import subprocess
from pathlib import Path

from . import APP_NAME, VERSION

EXE_NAME = f"{APP_NAME}.exe"
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\AmaraSuite"
MARKER = ".amara_install"
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0


def default_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(base) / "Programs" / APP_NAME


def start_menu_dir() -> Path:
    return Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs"


def desktop_dir() -> Path:
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as k:
            val, _ = winreg.QueryValueEx(k, "Desktop")
            return Path(os.path.expandvars(val))
    except OSError:
        return Path.home() / "Desktop"


def shortcut_paths() -> list[Path]:
    return [desktop_dir() / f"{APP_NAME}.lnk", start_menu_dir() / f"{APP_NAME}.lnk"]


def make_shortcut(lnk: Path, target: Path, workdir: Path):
    """WScript.Shell ile .lnk oluşturur. Yollar ortam değişkeniyle geçer (tırnak sorunu yok)."""
    lnk.parent.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, AS_LNK=str(lnk), AS_TARGET=str(target), AS_DIR=str(workdir))
    script = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:AS_LNK);"
              "$s.TargetPath=$env:AS_TARGET;$s.WorkingDirectory=$env:AS_DIR;"
              "$s.IconLocation=$env:AS_TARGET+',0';$s.Description='Amara Suite';$s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
                   env=env, creationflags=NO_WINDOW, capture_output=True, timeout=30, check=True)


def refresh_shell_icons(paths) -> None:
    """Windows'a 'bu öğeler ve simgeleri değişti' de. Güncelleme exe'yi aynı yolda değiştirince Gezgin (masaüstü,
    Başlat, görev çubuğu) eski simgeyi bellekte tutmaya devam ediyordu (2.0 → 2.1'de eski kırmızı A kaldı).
    Ayar değiştirmez; yalnız kabuğa yenileme bildirimi gönderir."""
    if os.name != "nt":
        return
    try:
        import ctypes

        sh = ctypes.windll.shell32
        SHCNE_UPDATEITEM, SHCNE_ASSOCCHANGED = 0x00002000, 0x08000000
        SHCNF_PATHW, SHCNF_IDLIST, SHCNF_FLUSHNOWAIT = 0x0005, 0x0000, 0x3000
        for p in paths:
            if Path(p).exists():
                sh.SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, ctypes.c_wchar_p(str(p)), None)
        sh.SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSHNOWAIT, None, None)   # simge listesini tazele
    except Exception:  # noqa: BLE001 — bildirim gitmezse kurulum yine tamamdır
        pass


def pinned_shortcut() -> Path:
    """Görev çubuğuna sabitlenmiş kısayol (kullanıcı sabitlediyse)."""
    return (Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Internet Explorer" / "Quick Launch" / "User Pinned"
            / "TaskBar" / f"{APP_NAME}.lnk")


def remove_shortcuts():
    for p in shortcut_paths():
        try:
            p.unlink(missing_ok=True)
        except OSError:
            pass


def folder_size_kb(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file()) // 1024


def register(install_dir: Path):
    import winreg

    exe = install_dir / EXE_NAME
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY) as k:
        for name, val in (("DisplayName", APP_NAME), ("DisplayVersion", VERSION), ("Publisher", "Amara"),
                          ("DisplayIcon", f"{exe},0"), ("InstallLocation", str(install_dir)),
                          ("UninstallString", f'"{exe}" --uninstall'),
                          ("QuietUninstallString", f'"{exe}" --uninstall --quiet')):
            winreg.SetValueEx(k, name, 0, winreg.REG_SZ, val)
        winreg.SetValueEx(k, "NoModify", 0, winreg.REG_DWORD, 1)
        winreg.SetValueEx(k, "NoRepair", 0, winreg.REG_DWORD, 1)
        winreg.SetValueEx(k, "EstimatedSize", 0, winreg.REG_DWORD, folder_size_kb(install_dir))


def unregister():
    try:
        import winreg

        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY)
    except OSError:
        pass


def registered_dir() -> Path | None:
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY) as k:
            val, _ = winreg.QueryValueEx(k, "InstallLocation")
            return Path(val)
    except OSError:
        return None


def is_running(install_dir: Path) -> bool:
    """Kurulu exe çalışıyorsa yazmak için açılamaz."""
    exe = install_dir / EXE_NAME
    if not exe.exists():
        return False
    try:
        with open(exe, "r+b"):
            return False
    except PermissionError:
        return True
    except OSError:
        return False
