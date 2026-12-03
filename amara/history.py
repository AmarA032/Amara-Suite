"""Ana ekranın 'Son işlerin' ve 'Sık kullandıkların' kaynağı.

- Biten işlerin çıktıları kalıcı tutulur (data_dir/history.json, en çok 30); silinen/taşınan dosyalar gösterilmez.
- Araç başına başarılı iş sayısı ayarlarda ('tool_use'); en çok kullanılanlar öne çıkar.
Görev merkezinin finished sinyalinden beslenir (main_window._init_tasks).
"""
import json
import os
import time
from pathlib import Path

from .ffmpeg import AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS
from .paths import data_dir
from .settings import settings

KEEP = 30
DEFAULT_TOP = ["download", "compress", "convert", "upscale", "bgremove"]


def _file() -> Path:
    return data_dir() / "history.json"


def kind_of(path: str) -> str:
    ext = Path(path).suffix.lower()
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in IMAGE_EXTS:
        return "image"
    return "other"


def _load() -> list:
    try:
        data = json.loads(_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return [d for d in data if isinstance(d, dict) and d.get("path")] if isinstance(data, list) else []


def _save(items: list):
    p = _file()
    tmp = p.with_name(p.name + ".tmp")
    try:
        tmp.write_text(json.dumps(items[:KEEP], ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)                              # yarım yazılmış dosya kalmasın
    except OSError:
        pass


def record(pid: str, out: str) -> None:
    """Başarılı işin çıktısını en üste ekle (aynı dosya varsa yukarı taşınır). Klasör/boş/olmayan yol kaydedilmez."""
    if not out or not Path(out).is_file():
        return
    path = str(Path(out))
    items = [d for d in _load() if d.get("path") != path]
    items.insert(0, {"path": path, "pid": pid, "at": time.time()})
    _save(items)


def recent(limit: int = 12) -> list[dict]:
    """Yeniden eskiye, sadece hâlâ var olan dosyalar: {'path', 'pid', 'at', 'kind'}."""
    res = []
    for d in _load():
        path = str(d["path"])
        if Path(path).is_file():
            res.append({"path": path, "pid": str(d.get("pid") or ""), "at": float(d.get("at") or 0),
                        "kind": kind_of(path)})
            if len(res) >= limit:
                break
    return res


def bump(pid: str) -> None:
    use = dict(settings.get("tool_use") or {})
    use[pid] = int(use.get(pid, 0)) + 1
    settings.set("tool_use", use)


def top_tools(n: int = 5) -> list[str]:
    """En çok başarılı iş yapılan araçlar; eksik kalırsa DEFAULT_TOP ile tamamlanır."""
    from .pages import PAGE_INDEX

    use = settings.get("tool_use") or {}
    ranked = sorted((p for p, c in use.items() if int(c or 0) > 0), key=lambda p: -int(use[p]))
    out: list[str] = []
    for p in ranked + DEFAULT_TOP:
        if p in PAGE_INDEX and p not in ("home", "settings") and p not in out:
            out.append(p)
    return out[:n]
