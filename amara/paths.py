"""Dosya yolları: uygulama klasörü, kaynaklar, kullanıcı verisi, çıktı klasörü."""
import os
import subprocess
import sys
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)


def app_dir() -> Path:
    """Exe'nin (ya da Main.py'nin) bulunduğu klasör."""
    if FROZEN:
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def resource(*parts: str) -> Path:
    """Paketlenmiş kaynak dosyası (locales/, assets/)."""
    base = getattr(sys, "_MEIPASS", None)
    return (Path(base) if base else app_dir()).joinpath(*parts)


def _package_family() -> str | None:
    """Microsoft Store Python gibi paketli bir uygulamanın içinde mi çalışıyoruz? → paket aile adı."""
    if sys.platform != "win32":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        k32 = ctypes.windll.kernel32
        n = wintypes.UINT(0)
        if k32.GetCurrentPackageFamilyName(ctypes.byref(n), None) != 122:  # 122 = tampon küçük → paketli
            return None
        buf = ctypes.create_unicode_buffer(n.value)
        if k32.GetCurrentPackageFamilyName(ctypes.byref(n), buf) != 0:
            return None
        return buf.value or None
    except Exception:
        return None


_data_dir: Path | None = None


def data_dir() -> Path:
    """Ayarlar, geçici dosyalar ve indirilen FFmpeg / RIFE için yazılabilir klasör.

    Store Python'da %APPDATA%'ya yazılanlar gizlice paketin LocalCache klasörüne yönlendirilir; ama
    başlattığımız programlar (ffmpeg, rife-ncnn-vulkan) bu yönlendirmeyi görmez ve dosyaları bulamaz.
    Bu yüzden orada doğrudan gerçek konumu kullanırız."""
    global _data_dir
    root = os.environ.get("APPDATA") or os.environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    std = Path(os.environ.get("USERPROFILE") or Path.home()) / "AppData" / "Roaming"
    key = Path(root)
    if _data_dir is not None and getattr(data_dir, "_key", None) == key:
        return _data_dir
    p = key / "AmaraSuite"
    fam = _package_family()
    local = os.environ.get("LOCALAPPDATA")
    if fam and local and os.path.normcase(str(key)) == os.path.normcase(str(std)):
        p = Path(local) / "Packages" / fam / "LocalCache" / "Roaming" / "AmaraSuite"
    p.mkdir(parents=True, exist_ok=True)
    _data_dir, data_dir._key = p, key
    return p


def temp_dir(name: str = "tmp") -> Path:
    p = data_dir() / "temp" / name
    p.mkdir(parents=True, exist_ok=True)
    return p


def desktop_dir() -> Path:
    """Gerçek masaüstü (OneDrive'a taşınmış masaüstleri dahil)."""
    try:
        from PySide6.QtCore import QStandardPaths

        d = QStandardPaths.writableLocation(QStandardPaths.StandardLocation.DesktopLocation)
        if d and Path(d).is_dir():
            return Path(d)
    except Exception:
        pass
    return Path.home() / "Desktop"


def output_dir() -> Path:
    from .settings import settings

    custom = settings.get("output_dir")
    p = Path(custom) if custom else desktop_dir()
    p.mkdir(parents=True, exist_ok=True)
    return p


def unique_path(path: Path) -> Path:
    """Var olan dosyanın üzerine yazmamak için 'ad (2).mp4' gibi yeni ad üretir."""
    if not path.exists():
        return path
    i = 2
    while True:
        cand = path.with_name(f"{path.stem} ({i}){path.suffix}")
        if not cand.exists():
            return cand
        i += 1


def safe_stem(name: str, limit: int = 80) -> str:
    bad = '<>:"/\\|?*'
    clean = "".join("_" if c in bad or ord(c) < 32 else c for c in name).strip(" .")
    return (clean or "output")[:limit]


def reveal(path) -> None:
    """Dosyayı Gezgin'de seçili göster (klasörse aç)."""
    p = Path(path)
    try:
        if sys.platform == "win32":
            if p.is_file():
                subprocess.Popen(["explorer", "/select,", str(p)])
            else:
                os.startfile(str(p if p.exists() else p.parent))  # noqa: S606
        else:
            subprocess.Popen(["xdg-open", str(p.parent if p.is_file() else p)])
    except Exception:
        pass
