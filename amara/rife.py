"""RIFE kare ara-değerleme motoru (rife-ncnn-vulkan).

- Flowframes'in de kullandığı RIFE modelleri; Vulkan ile NVIDIA / AMD / Intel GPU'da çalışır,
  CUDA veya Python kurulumu gerekmez.
- Resmi paket 431 MB (onlarca model). HTTP Range istekleriyle zip'in içinden SADECE
  program + gerekli modeller (~22 MB) indirilir.
"""
import io
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

from .ffmpeg import NO_WINDOW
from .paths import data_dir, temp_dir

WIN = sys.platform == "win32"
RIFE_ZIP = ("https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/"
            f"rife-ncnn-vulkan-20221029-{'windows' if WIN else 'ubuntu'}.zip")
MODELS = ["rife-v4.6", "rife-v4"]          # ikisi de istenen sayıda ara kare üretebiliyor (-n)
EXE_NAME = "rife-ncnn-vulkan.exe" if WIN else "rife-ncnn-vulkan"
EXTRA_FILES = [EXE_NAME, "vcomp140.dll", "LICENSE"] if WIN else [EXE_NAME, "LICENSE"]
APPROX_MB = 22
UA = {"User-Agent": "AmaraSuite"}


def rife_dir() -> Path:
    return data_dir() / "rife"


def find_rife() -> Path | None:
    exe = rife_dir() / EXE_NAME
    return exe if exe.is_file() and any((rife_dir() / m).is_dir() for m in MODELS) else None


def installed_models() -> list[str]:
    return [m for m in MODELS if (rife_dir() / m / "flownet.param").is_file()]


def remove():
    shutil.rmtree(rife_dir(), ignore_errors=True)


def threads(gpu=None) -> str:
    """-j yükle:işle:kaydet iş parçacığı sayıları.
    Programın varsayılanı 1:2:2; GPU kareleri bundan çok daha hızlı üretiyor ve iki çekirdekle PNG
    kaydetmek darboğaz oluyordu (GPU boşta bekliyordu). Okuma/kaydetmeyi işlemci çekirdeğine göre açarız."""
    n = os.cpu_count() or 4
    load = max(2, min(4, n // 4))
    save = max(2, min(8, n // 2))
    proc = max(2, n // 2) if gpu == -1 else 2   # CPU modunda 'işle' de işlemcide çalışır
    return f"{load}:{proc}:{save}"


def args(exe, indir, outdir, count, model, gpu=None, tta=False, uhd=False, ext="png", threads_=None):
    """rife-ncnn-vulkan komut satırı. count = üretilecek toplam kare sayısı (-n).
    -m: SADECE model klasörünün adı. Program yolun başına kendi klasörünü ekliyor; tam yol verilirse
    '...\\rife\\C:\\...\\rife\\rife-v4.6' gibi bozuk bir yol oluşup model yüklenemiyor ve çöküyor."""
    threads_ = threads_ or threads(gpu)
    a = [str(exe), "-i", str(indir), "-o", str(outdir), "-n", str(int(count)), "-m", Path(model).name,
         "-j", threads_, "-f", f"%08d.{ext}"]
    if gpu is not None:
        a += ["-g", str(gpu)]
    if tta:
        a.append("-x")
    if uhd:
        a.append("-u")
    return a


def parse_gpus(text: str) -> list[tuple[int, str]]:
    found = []
    for line in text.splitlines():
        m = re.match(r"\[(\d+) (.+?)\]\s+queueC", line.strip())
        if m and (int(m.group(1)), m.group(2)) not in found:
            found.append((int(m.group(1)), m.group(2)))
    return found


def selftest(timeout=90) -> tuple[bool, list, str]:
    """İki küçük kareyle gerçek bir ara-değerleme dener; GPU listesini de çıkarır.
    → (çalıştı mı, [(gpu_id, ad)], çıktı metni)"""
    from PIL import Image

    exe = find_rife()
    if not exe:
        return False, [], "rife-ncnn-vulkan.exe yok"
    work = temp_dir("rifetest") / uuid.uuid4().hex
    indir, outdir = work / "in", work / "out"
    indir.mkdir(parents=True)
    outdir.mkdir(parents=True)
    try:
        for i, c in enumerate(((180, 20, 40), (20, 40, 180))):
            Image.new("RGB", (64, 64), c).save(indir / f"{i + 1:08d}.png")
        model = (installed_models() or MODELS)[0]
        text = ""
        for gpu in (None, -1):  # önce GPU, olmazsa CPU
            r = subprocess.run(args(exe, indir, outdir, 3, model, gpu), capture_output=True, text=True,
                               errors="ignore", timeout=timeout, creationflags=NO_WINDOW, cwd=str(exe.parent),
                               stdin=subprocess.DEVNULL)
            text += r.stdout + r.stderr
            if r.returncode == 0 and len(list(outdir.glob("*.png"))) >= 3:
                gpus = parse_gpus(text)
                if gpu == -1:
                    gpus = [(-1, "CPU")]
                return True, gpus, text
            for f in outdir.glob("*"):
                f.unlink(missing_ok=True)
        return False, parse_gpus(text), text
    except Exception as e:  # noqa: BLE001
        return False, [], str(e)
    finally:
        shutil.rmtree(work, ignore_errors=True)


class RangeFile(io.RawIOBase):
    """Uzak dosyayı HTTP Range istekleriyle parça parça okuyan, zipfile'ın kullanabileceği dosya."""

    def __init__(self, url, on_bytes=None):
        self.src = url
        self.pos = 0
        self.on_bytes = on_bytes
        self._resolve()

    def _resolve(self):
        req = urllib.request.Request(self.src, method="HEAD", headers=UA)
        with urllib.request.urlopen(req, timeout=30) as r:
            self.url = r.geturl()            # GitHub imzalı adresi birkaç dakika geçerli
            self.size = int(r.headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, off, whence=0):
        self.pos = off if whence == 0 else (self.pos + off if whence == 1 else self.size + off)
        return self.pos

    def read(self, n=-1):
        if n is None or n < 0:
            n = self.size - self.pos
        if n <= 0 or self.pos >= self.size:
            return b""
        end = min(self.size, self.pos + n) - 1
        for attempt in range(4):
            try:
                req = urllib.request.Request(self.url, headers={**UA, "Range": f"bytes={self.pos}-{end}"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                break
            except urllib.error.HTTPError as e:
                if attempt == 3:
                    raise
                if e.code in (401, 403, 410):  # imzalı adresin süresi doldu → yenile
                    self._resolve()
                time.sleep(1 + attempt)
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                if attempt == 3:
                    raise
                time.sleep(1 + attempt)
        self.pos += len(data)
        if self.on_bytes:
            self.on_bytes(len(data))
        return data

    def readinto(self, b):
        data = self.read(len(b))
        b[:len(data)] = data
        return len(data)


def install(progress=None, check_cancel=None):
    """Sadece gereken dosyaları indirip rife_dir() içine çıkarır. progress(0..1).
    Önce geçici klasöre yazılır; iptal/hata olursa yarım kurulum kalmaz."""
    target = rife_dir()
    part = target.with_name("rife.part")
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True, exist_ok=True)
    state = {"got": 0, "total": 1}

    def on_bytes(n):
        state["got"] += n
        if progress:
            progress(min(1.0, state["got"] / state["total"]))

    try:
        rf = RangeFile(RIFE_ZIP, on_bytes)
        z = zipfile.ZipFile(io.BufferedReader(rf, buffer_size=1024 * 1024))
        wanted = []
        for info in z.infolist():
            parts = info.filename.split("/")
            if len(parts) < 2 or info.is_dir():
                continue
            rel = "/".join(parts[1:])
            if rel in EXTRA_FILES or parts[1] in MODELS:
                wanted.append((info, rel))
        state["total"] = max(1, sum(i.compress_size for i, _ in wanted))
        state["got"] = 0
        for info, rel in wanted:
            if check_cancel:
                check_cancel()
            dest = part / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, open(dest, "wb") as out:
                while chunk := src.read(1024 * 1024):
                    out.write(chunk)
        if not (part / EXE_NAME).is_file():
            raise RuntimeError(f"{EXE_NAME} not found in archive")
        if not WIN:
            (part / EXE_NAME).chmod(0o755)   # zip çalıştırma iznini taşımıyor
        shutil.rmtree(target, ignore_errors=True)
        part.rename(target)
    finally:
        shutil.rmtree(part, ignore_errors=True)
    return target
