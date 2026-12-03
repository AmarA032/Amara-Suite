"""YouTube için JavaScript motoru (Deno).

YouTube video adreslerini, oynatıcısının JavaScript kodundaki bir bulmacayla (imza + 'n' parametresi) karıştırıyor ve
bu kodu sık sık değiştiriyor. yt-dlp eskiden bunu kendi küçük Python yorumlayıcısıyla çözüyordu; artık YouTube'un
gerçek oynatıcı kodunu gerçek bir JS motorunda çalıştırıyor. Motor yoksa bazı kaliteler hiç gelmiyor, zamanla indirme
tamamen duruyor.

- Bilgisayarda Deno / Node / Bun kuruluysa o kullanılır.
- Yoksa ilk YouTube indirmesinde resmi Deno sürümü GitHub'dan bir kez indirilir (~41 MB zip), SHA-256 ile doğrulanır,
  veri klasörüne (data_dir/deno) açılır. yt-dlp onu izinsiz (dosya / ağ erişimi kapalı) bir kum havuzunda çalıştırır.
- Çözücü betikler 'yt-dlp-ejs' paketinden gelir; paket yoksa ya da sürümü uymuyorsa yt-dlp onları kendi GitHub
  sürümünden alır (remote_components, özetle doğrulanır).
"""
import os
import shutil
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlparse

from .paths import data_dir

VERSION = "2.9.8"                       # yt-dlp 2026.10.26'nın sabitlediği sürüm (yt-dlp[pin-deno])
BASE = f"https://github.com/denoland/deno/releases/download/v{VERSION}/"
WIN = sys.platform == "win32"
if WIN:
    ZIP = ("deno-x86_64-pc-windows-msvc.zip", 42917472,
           "cba84b26e0df5ae7f74fc66b86a95b866872a86292ebd84fa1e959927edd93bf")
    EXE = "deno.exe"
else:
    ZIP = ("deno-x86_64-unknown-linux-gnu.zip", 41963064,
           "e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609")
    EXE = "deno"
SIZE = ZIP[1]
YT_HOSTS = ("youtube.com", "youtu.be", "youtube-nocookie.com")
_system = None                          # bilgisayarda kurulu, yt-dlp'nin desteklediği motorun yolu ("" = yok)


def root() -> Path:
    return data_dir() / "deno"


def bundled() -> Path | None:
    """Uygulamanın indirdiği Deno (varsa)."""
    p = root() / EXE
    return p if p.is_file() and p.stat().st_size > 0 else None


def is_youtube(url: str) -> bool:
    try:
        host = (urlparse(url.strip()).hostname or "").lower()
    except ValueError:
        return False
    return any(host == h or host.endswith("." + h) for h in YT_HOSTS)


def system_engine() -> str:
    """Bilgisayarda kurulu, yeterince yeni Deno / Node / Bun ('' = yok). Sonuç süreç boyunca saklanır."""
    global _system
    if _system is None:
        _system = ""
        try:
            from yt_dlp.utils._jsruntime import BunJsRuntime, DenoJsRuntime, NodeJsRuntime

            for cls in (DenoJsRuntime, NodeJsRuntime, BunJsRuntime):
                info = cls().info
                if info and info.supported:
                    _system = info.path
                    break
        except Exception:
            pass
    return _system


def usable() -> str:
    """Kullanılabilecek bir motor var mı? Yolunu verir ('' = yok, indirilmeli)."""
    p = bundled()
    return str(p) if p else system_engine()


def runtimes() -> dict:
    """yt-dlp 'js_runtimes' seçeneği: önce bizim Deno'muz, yoksa bilgisayarda hangisi kuruluysa."""
    p = bundled()
    return {"deno": {"path": str(p)} if p else {}, "node": {}, "bun": {}, "quickjs": {}}


def install(progress=None, check_cancel=None) -> Path:
    """Deno'yu indirir, doğrular, data_dir/deno içine açar. Yarıda kalan indirme kaldığı yerden sürer."""
    from .whisper import _download_file

    name, size, sha = ZIP
    folder = root()
    folder.mkdir(parents=True, exist_ok=True)
    arc = folder / name
    if not (arc.is_file() and arc.stat().st_size == size):      # (doğrulanmış zip, açılırken yarıda kaldıysa durur)
        _download_file(BASE + name, arc, size, sha, progress, check_cancel)
    dest = folder / EXE
    part = folder / (EXE + ".part")
    with zipfile.ZipFile(arc) as z:
        member = next((m for m in z.namelist() if m.rsplit("/", 1)[-1].lower() == EXE), None)
        if member is None:
            raise ValueError(f"{EXE} not found in {name}")
        with z.open(member) as src, open(part, "wb") as out:
            shutil.copyfileobj(src, out)
    if not WIN:
        part.chmod(0o755)
    os.replace(part, dest)
    arc.unlink(missing_ok=True)
    return dest


def remove():
    shutil.rmtree(root(), ignore_errors=True)
