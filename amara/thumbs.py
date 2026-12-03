"""Ana ekranın 'Son işlerin' küçük resimleri: videoda tek kare (ffmpeg), resimde kendisi (PIL), 320 px JPEG.

Önbellek data_dir/thumbs; anahtar yol + boyut + değişme zamanı (dosya değişirse yenisi üretilir), en çok MAX_FILES
dosya (eskiler silinir). Üretim tek bir arka iş parçacığında; sonuç Qt ana iş parçacığında bildirilir, arayüz beklemez.
"""
import hashlib
import os
import queue
import threading
from pathlib import Path

from PySide6.QtCore import QObject, Signal

from .ffmpeg import IMAGE_EXTS, VIDEO_EXTS, find_ffmpeg, run_quiet
from .paths import data_dir

WIDTH = 320
MAX_FILES = 200


def _dir() -> Path:
    d = data_dir() / "thumbs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _key(path: str) -> str | None:
    try:
        p = Path(path)
        st = p.stat()
    except OSError:
        return None
    raw = f"{p.resolve()}|{st.st_size}|{st.st_mtime_ns}".encode("utf-8", "ignore")
    return hashlib.sha1(raw).hexdigest()[:24]


def cached(path: str) -> Path | None:
    """Önbellekte varsa küçük resmin yolu (diske/ffmpeg'e beklemeden)."""
    k = _key(path)
    if not k:
        return None
    p = _dir() / f"{k}.jpg"
    return p if p.is_file() else None


def make(path: str) -> Path | None:
    """Küçük resmi üret (ya da önbellekten ver). Ses, desteklenmeyen, bozuk ya da olmayan dosyada None."""
    hit = cached(path)
    if hit:
        return hit
    k = _key(path)
    if not k or not Path(path).is_file():
        return None
    out = _dir() / f"{k}.jpg"
    ext = Path(path).suffix.lower()
    try:
        if ext in IMAGE_EXTS:
            _image(path, out)
        elif ext in VIDEO_EXTS:
            _video(path, out)
        else:
            return None
    except Exception:  # noqa: BLE001  (bozuk dosya, zaman aşımı: simgeye düşülür)
        out.unlink(missing_ok=True)
        return None
    if not out.is_file():
        return None
    _prune(out)
    return out


def _image(path: str, out: Path):
    from PIL import Image, ImageOps

    with Image.open(path) as im:
        im.draft("RGB", (WIDTH * 2, WIDTH * 2))         # büyük JPEG'de hızlı okuma
        im = ImageOps.exif_transpose(im).convert("RGB")
        h = max(1, round(im.height * WIDTH / max(1, im.width)))
        im.resize((WIDTH, h), Image.Resampling.LANCZOS).save(out, "JPEG", quality=82)


def _video(path: str, out: Path):
    ff = find_ffmpeg()
    if not ff:
        return
    tmp = out.with_name(out.stem + ".part.jpg")
    for ss in ("1", "0"):                                # 1 sn'den kısa videoda ilk kare
        r = run_quiet([ff, "-hide_banner", "-loglevel", "error", "-y", "-ss", ss, "-i", str(path), "-frames:v", "1",
                       "-vf", f"scale={WIDTH}:-2", "-q:v", "4", str(tmp)], timeout=15)
        if r.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 0:
            os.replace(tmp, out)
            return
    tmp.unlink(missing_ok=True)


def _prune(keep: Path):
    files = sorted(_dir().glob("*.jpg"), key=lambda f: f.stat().st_mtime)
    extra = len(files) - MAX_FILES
    for f in files:
        if extra <= 0:
            break
        if f != keep:
            f.unlink(missing_ok=True)
            extra -= 1


# ------------------------------------------------------------------ arka planda üretim
class _Bridge(QObject):
    ready = Signal(str, object, object)              # yol, sonuç (Path | None), geri çağrı


_bridge: _Bridge | None = None
_jobs: "queue.Queue[tuple[str, object]]" = queue.Queue()
_worker: threading.Thread | None = None


def _run():
    while True:
        path, done = _jobs.get()
        res = make(path)
        if _bridge is not None:
            _bridge.ready.emit(path, res, done)


def request(path: str, done) -> None:
    """Küçük resmi arkada üret; done(path, Path | None) Qt ana iş parçacığında çağrılır. Ana iş parçacığından çağır."""
    global _bridge, _worker
    if _bridge is None:
        _bridge = _Bridge()
        _bridge.ready.connect(lambda p, r, cb: cb(p, r))
    if _worker is None or not _worker.is_alive():
        _worker = threading.Thread(target=_run, daemon=True, name="thumbs")
        _worker.start()
    _jobs.put((path, done))
