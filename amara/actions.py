"""Ana ekran: bırakılan dosya(lar)la hangi araçlar kullanılabilir, hangi sırayla önerilir, araca nasıl verilir.

Kabul edilen uzantılar her aracın kendi bırakma alanıyla aynı (sayfalar tembel yüklendiği için burada tutulur).
Sıra: kullanıcının en çok kullandığı araçlar önce, eşitlikte ACTIONS sırası.
"""
from pathlib import Path

from .ffmpeg import AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS
from .settings import settings

# pid: (dosya türleri, çoklu dosya alır mı) — sıra varsayılan öneri sırasıdır
ACTIONS: dict[str, tuple[set[str], bool]] = {
    "compress": ({"video", "image"}, False),
    "cut": ({"video"}, False),
    "speed": ({"video", "audio"}, False),
    "vertical": ({"video"}, False),
    "upscale": ({"video", "image"}, True),
    "bgremove": ({"video", "image"}, True),
    "erase": ({"image"}, False),
    "subtitles": ({"video", "audio"}, False),
    "vocals": ({"video", "audio"}, False),
    "enhance": ({"audio", "video"}, False),
    "convert": ({"video"}, False),
    "gif": ({"video"}, False),
    "interpolate": ({"video"}, False),
    "normalize": ({"video", "audio"}, False),
    "images": ({"image"}, True),
}
_KIND_EXTS = {"video": VIDEO_EXTS, "audio": AUDIO_EXTS, "image": IMAGE_EXTS}


def exts(pid: str) -> set[str]:
    """Aracın kabul ettiği uzantılar (Sıkıştırıcı her resmi değil, sadece sıkıştırılabilenleri alır)."""
    kinds, _multi = ACTIONS[pid]
    out: set[str] = set()
    for k in kinds:
        out |= _KIND_EXTS[k]
    if pid == "compress":
        from .workers import IMG_COMPRESSIBLE

        out = VIDEO_EXTS | IMG_COMPRESSIBLE
    return out


def fitting(paths: list[str], pid: str) -> list[str]:
    """paths içinden bu aracın alabildikleri (sıra korunur)."""
    ok = exts(pid)
    return [p for p in paths if Path(p).suffix.lower() in ok]


def actions_for(paths: list[str]) -> list[str]:
    """Dosyalardan en az birini alabilen araçlar; çok kullanılan önce."""
    if not paths:
        return []
    use = settings.get("tool_use") or {}
    order = list(ACTIONS)
    fit = [pid for pid in order if fitting(paths, pid)]
    return sorted(fit, key=lambda pid: (-int(use.get(pid, 0) or 0), order.index(pid)))


def open_in(win, pid: str, paths: list[str]) -> None:
    """Aracı aç ve dosyayı kendi bırakma alanından ver (tekli araçta ilk uygun dosya)."""
    win.show_page(pid)
    page = win.pages.get(pid)
    drop = getattr(page, "drop", None)
    if drop is None:
        return
    files = [p for p in paths if Path(p).suffix.lower() in (drop.exts or exts(pid))]
    if not ACTIONS.get(pid, (set(), False))[1]:
        files = files[:1]
    if files:
        drop.files.emit(files)
