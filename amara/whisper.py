"""Yapay zekâ altyazı motoru (whisper.cpp).

- Konuşmayı tamamen bilgisayarda yazıya çevirir; internet / API anahtarı gerekmez.
- Program (whisper-cli) resmi GitHub sürümünden, modeller Hugging Face'ten İLK KULLANIMDA indirilir.
  Zip'in içinden HTTP Range ile sadece gereken dosyalar alınır (işlemci paketi ~4 MB).
- NVIDIA kartlar için isteğe bağlı CUDA paketi (~280 MB) çok daha hızlıdır; yoksa işlemciyle çalışır.
- Model dosyaları SHA-256 ile doğrulanır; yarıda kalan indirme kaldığı yerden devam eder.
"""
import hashlib
import io
import os
import re
import shutil
import struct
import sys
import time
import urllib.error
import urllib.request
import zipfile
import zlib
from pathlib import Path

from .paths import data_dir
from .rife import RangeFile

RELEASE = "b5454"
BASE = f"https://github.com/ggml-org/whisper.cpp/releases/download/{RELEASE}/"
WIN = sys.platform == "win32"
if WIN:
    PACKS = {  # tür: (arşiv adı, yaklaşık indirme MB)
        "cpu": ("whisper-bin-x64.zip", 4),
        "cuda": ("whisper-bin-win-cuda-11.8.0-x64.zip", 280),
    }
    EXE = "whisper-cli.exe"
else:   # Linux: resmi derleme tek bir tar.gz (işlemci); kütüphaneler exe'nin yanında durur
    PACKS = {"cpu": ("whisper-bin-ubuntu-x64.tar.gz", 10)}
    EXE = "whisper-cli"
_SKIP_DLL = {"llama.dll", "parakeet.dll", "sdl2.dll", "cudart32_110.dll"}   # altyazı için gerekmeyenler

MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/"
MODELS = {  # kimlik: (dosya, bayt, sha256)  — boyut/özet Hugging Face API'sinden (2026-11)
    "base": ("ggml-base.bin", 147951465, "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe"),
    "small": ("ggml-small-q5_1.bin", 190085487, "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"),
    "medium": ("ggml-medium-q5_0.bin", 539212467, "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f"),
    "turbo": ("ggml-large-v3-turbo-q5_0.bin", 574041195,
              "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"),
    "large": ("ggml-large-v3-q5_0.bin", 1081140203, "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1"),
}
MODEL_ORDER = ["base", "small", "medium", "turbo", "large"]
NO_TRANSLATE = {"turbo"}      # large-v3-turbo çeviri verisiyle eğitilmedi: 'İngilizceye çevir' kötü sonuç verir
VAD_URL = "https://huggingface.co/ggml-org/whisper-vad/resolve/main/"
VAD = ("ggml-silero-v5.1.2.bin", 885098, "29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf")

# arayüzde gösterilen kaynak dilleri (whisper kodu, kendi dilindeki adı, ffmpeg/mkv için ISO 639-2)
LANGS = [("tr", "Türkçe", "tur"), ("en", "English", "eng"), ("de", "Deutsch", "ger"), ("es", "Español", "spa"),
         ("fr", "Français", "fre"), ("ru", "Русский", "rus"), ("ar", "العربية", "ara"), ("zh", "中文", "chi"),
         ("ja", "日本語", "jpn"), ("ko", "한국어", "kor"), ("it", "Italiano", "ita"), ("pt", "Português", "por"),
         ("nl", "Nederlands", "dut"), ("pl", "Polski", "pol"), ("uk", "Українська", "ukr"), ("hi", "हिन्दी", "hin"),
         ("id", "Indonesia", "ind"), ("az", "Azərbaycan", "aze"), ("fa", "فارسی", "per"), ("el", "Ελληνικά", "gre")]
ISO3 = {c: i for c, _, i in LANGS}
UA = {"User-Agent": "AmaraSuite"}


# ------------------------------------------------------------------ konumlar
def root() -> Path:
    return data_dir() / "whisper"


def models_dir() -> Path:
    return root() / "models"


def engine_dir(kind: str) -> Path:
    return root() / kind


def installed() -> list[str]:
    return [k for k in PACKS if (engine_dir(k) / EXE).is_file()]


def find(prefer_gpu: bool = True) -> tuple[str, Path] | None:
    """Kullanılacak motor: (tür, exe yolu). GPU paketi kuruluysa ve isteniyorsa o, yoksa işlemci paketi."""
    have = installed()
    order = ["cuda", "cpu"] if prefer_gpu else ["cpu", "cuda"]
    for k in order:
        if k in have:
            return k, engine_dir(k) / EXE
    return None


def has_nvidia() -> bool:
    """NVIDIA sürücüsü (CUDA) kurulu mu? → GPU paketini önermek için (sadece Windows'ta paket var)."""
    if "cuda" not in PACKS:
        return False
    sysroot = os.environ.get("SystemRoot") or r"C:\Windows"
    return os.path.exists(os.path.join(sysroot, "System32", "nvcuda.dll"))


def run_env(exe) -> dict | None:
    """Linux'ta motorun kütüphaneleri (libwhisper.so, libggml*.so) exe'nin yanında: yükleyici orada arasın."""
    if WIN:
        return None
    env = dict(os.environ)
    folder = str(Path(exe).parent)
    env["LD_LIBRARY_PATH"] = folder + (":" + env["LD_LIBRARY_PATH"] if env.get("LD_LIBRARY_PATH") else "")
    return env


def model_path(mid: str) -> Path:
    return models_dir() / MODELS[mid][0]


def have_model(mid: str) -> bool:
    p = model_path(mid)
    return p.is_file() and p.stat().st_size == MODELS[mid][1]


def remove(kind: str | None = None):
    """kind=None: her şeyi (motorlar + modeller) sil."""
    shutil.rmtree(engine_dir(kind) if kind else root(), ignore_errors=True)


# ------------------------------------------------------------------ indirme yardımcıları
def _stream(url, start, end, on_chunk, check_cancel=None, tries=5):
    """url'nin [start, end) baytlarını parça parça on_chunk'a verir; bağlantı koparsa kaldığı yerden sürer."""
    pos = start
    attempt = 0
    while pos < end:
        if check_cancel:
            check_cancel()
        try:
            req = urllib.request.Request(url, headers={**UA, "Range": f"bytes={pos}-{end - 1}"})
            with urllib.request.urlopen(req, timeout=60) as r:
                if pos > 0 and r.status == 200:      # sunucu Range'i yok saydı: baştan gelen veriyi atla
                    skip = pos
                    while skip > 0:
                        skip -= len(r.read(min(skip, 1 << 20)) or b"\0" * skip)
                while pos < end:
                    if check_cancel:
                        check_cancel()
                    data = r.read(min(1 << 18, end - pos))
                    if not data:
                        break
                    on_chunk(data)
                    pos += len(data)
                    attempt = 0
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            attempt += 1
            if attempt >= tries or (isinstance(e, urllib.error.HTTPError) and e.code in (403, 404, 416)):
                raise
            time.sleep(1 + attempt)


def _download_file(url, dest: Path, size: int, sha256: str, progress=None, check_cancel=None):
    """Büyük dosya indir: .part dosyasına yazar, yarıda kaldıysa oradan devam eder, sonunda özeti doğrular."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    have = part.stat().st_size if part.exists() else 0
    if have > size:
        part.unlink()
        have = 0
    got = [have]
    with open(part, "ab") as f:
        def on_chunk(data):
            f.write(data)
            got[0] += len(data)
            if progress:
                progress(got[0] / size)

        if have < size:
            _stream(url, have, size, on_chunk, check_cancel)
    h = hashlib.sha256()
    with open(part, "rb") as f:
        while chunk := f.read(1 << 20):
            if check_cancel:
                check_cancel()
            h.update(chunk)
    if h.hexdigest() != sha256:
        part.unlink(missing_ok=True)
        raise ValueError("checksum mismatch (download corrupted)")
    os.replace(part, dest)
    return dest


def download_model(mid: str, progress=None, check_cancel=None) -> Path:
    name, size, sha = MODELS[mid]
    if have_model(mid):
        return model_path(mid)
    return _download_file(MODEL_URL + name, model_path(mid), size, sha, progress, check_cancel)


def vad_path() -> Path:
    return models_dir() / VAD[0]


def ensure_vad(check_cancel=None) -> Path:
    p = vad_path()
    if not (p.is_file() and p.stat().st_size == VAD[1]):
        _download_file(VAD_URL + VAD[0], p, VAD[1], VAD[2], None, check_cancel)
    return p


def _wanted(name: str) -> bool:
    base = name.rsplit("/", 1)[-1].lower()
    return base == EXE or (base.endswith(".dll") and base not in _SKIP_DLL)


def _install_tar(url, part: Path, progress=None, check_cancel=None):
    """Linux paketi (tar.gz, ~10 MB): tamamını indir, sadece whisper-cli + .so kütüphanelerini çıkar."""
    import tarfile

    buf = io.BytesIO()
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        total = int(r.headers.get("Content-Length") or 0) or 1
        while chunk := r.read(1 << 18):
            if check_cancel:
                check_cancel()
            buf.write(chunk)
            if progress:
                progress(min(1.0, buf.tell() / total))
    buf.seek(0)
    with tarfile.open(fileobj=buf, mode="r:gz") as t:
        for m in t.getmembers():
            base = m.name.rsplit("/", 1)[-1]
            if not (base == EXE or (base.startswith("lib") and ".so" in base)) or "parakeet" in base:
                continue
            dest = part / base
            if m.issym():
                if "/" in m.linkname or m.linkname.startswith("."):
                    continue                     # sadece aynı klasördeki kısa bağlantılar
                os.symlink(m.linkname, dest)
            elif m.isfile():
                with t.extractfile(m) as src, open(dest, "wb") as out:
                    shutil.copyfileobj(src, out)
                dest.chmod(0o755)


def install(kind: str = "cpu", progress=None, check_cancel=None) -> Path:
    """Motor paketini kurar: zip'in dizinini okur, sadece gereken dosyaları (exe + dll) tek tek akıtarak çıkarır.
    Önce geçici klasöre yazılır; iptal/hata olursa yarım kurulum kalmaz."""
    target = engine_dir(kind)
    part = target.with_name(kind + ".part")
    shutil.rmtree(part, ignore_errors=True)
    part.mkdir(parents=True, exist_ok=True)
    if PACKS[kind][0].endswith(".tar.gz"):
        try:
            _install_tar(BASE + PACKS[kind][0], part, progress, check_cancel)
            if not (part / EXE).is_file():
                raise RuntimeError(f"{EXE} not found in archive")
            shutil.rmtree(target, ignore_errors=True)
            part.rename(target)
        finally:
            shutil.rmtree(part, ignore_errors=True)
        return target
    try:
        rf = RangeFile(BASE + PACKS[kind][0])
        z = zipfile.ZipFile(io.BufferedReader(rf, buffer_size=256 * 1024))
        wanted = [i for i in z.infolist() if not i.is_dir() and _wanted(i.filename)]
        total = max(1, sum(i.compress_size for i in wanted))
        got = [0]
        for info in wanted:
            if check_cancel:
                check_cancel()
            # yerel başlık: 30 bayt + dosya adı + ek alan → sıkıştırılmış veri oradan başlar
            rf.seek(info.header_offset)
            head = rf.read(30)
            n, m = struct.unpack("<HH", head[26:30])
            start = info.header_offset + 30 + n + m
            dec = zlib.decompressobj(-15) if info.compress_type == zipfile.ZIP_DEFLATED else None
            crc = [0]
            dest = part / info.filename.rsplit("/", 1)[-1]
            with open(dest, "wb") as out:
                def on_chunk(data, dec=dec, out=out, crc=crc):
                    raw = dec.decompress(data) if dec else data
                    out.write(raw)
                    crc[0] = zlib.crc32(raw, crc[0])
                    got[0] += len(data)
                    if progress:
                        progress(min(1.0, got[0] / total))

                rf._resolve()   # imzalı adresin süresi dolmuş olabilir (büyük pakette dakikalar sürer)
                _stream(rf.url, start, start + info.compress_size, on_chunk, check_cancel)
                if dec:
                    tail = dec.flush()
                    out.write(tail)
                    crc[0] = zlib.crc32(tail, crc[0])
            if crc[0] != info.CRC:
                raise ValueError(f"{dest.name}: checksum mismatch")
        if not (part / EXE).is_file():
            raise RuntimeError(f"{EXE} not found in archive")
        shutil.rmtree(target, ignore_errors=True)
        part.rename(target)
    finally:
        shutil.rmtree(part, ignore_errors=True)
    return target


# ------------------------------------------------------------------ çalıştırma
def threads() -> int:
    n = os.cpu_count() or 4
    return max(2, min(12, n // 2 if n > 4 else n))


def args(exe, model, audio, out_base, lang="auto", translate=False, max_len=0, vad=None, use_gpu=True,
         prompt="") -> list:
    """whisper-cli komut satırı. model / audio / out_base: exe'nin çalışma klasörüne GÖRELİ yollar olmalı
    (kullanıcı adında ASCII dışı harf olsa da sorun çıkmasın)."""
    a = [str(exe), "-m", str(model), "-f", str(audio), "-of", str(out_base), "-osrt", "-l", lang or "auto",
         "-t", str(threads()), "-sns"]
    if translate:
        a.append("-tr")
    if max_len:
        a += ["-ml", str(int(max_len)), "-sow"]
    if vad:
        a += ["--vad", "-vm", str(vad)]
    if not use_gpu:
        a.append("-ng")
    if prompt:
        a += ["--prompt", prompt]
    return a


_SEG = re.compile(r"^\[(\d+):(\d\d):(\d\d)[.,](\d{3}) --> (\d+):(\d\d):(\d\d)[.,](\d{3})\]\s*(.*)$")
_LANG = re.compile(r"auto-detected language:\s*([a-z]{2,3})")


def parse_segment(line: str):
    """'[00:00:01.000 --> 00:00:04.200]  metin' → (başlangıç sn, bitiş sn, metin) ya da None."""
    m = _SEG.match(line.strip())
    if not m:
        return None
    g = m.groups()
    a = int(g[0]) * 3600 + int(g[1]) * 60 + int(g[2]) + int(g[3]) / 1000
    b = int(g[4]) * 3600 + int(g[5]) * 60 + int(g[6]) + int(g[7]) / 1000
    return a, b, g[8].strip()


def parse_language(line: str) -> str | None:
    m = _LANG.search(line)
    return m.group(1) if m else None


# ------------------------------------------------------------------ SRT
_TIME = re.compile(r"(\d+):(\d\d):(\d\d)[,.](\d{3})\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d{3})")
_NOISE = re.compile(r"^[\[(（【♪*].*[\])）】♪*]$")   # [Music], (applause), ♪ ... ♪ gibi konuşma olmayan satırlar


def read_srt(path) -> list[tuple[float, float, str]]:
    text = Path(path).read_text(encoding="utf-8", errors="replace").replace("\r", "")
    out = []
    for block in re.split(r"\n\s*\n", text.strip()):
        lines = block.strip().split("\n")
        for i, ln in enumerate(lines):
            m = _TIME.search(ln)
            if m:
                g = [int(x) for x in m.groups()]
                a = g[0] * 3600 + g[1] * 60 + g[2] + g[3] / 1000
                b = g[4] * 3600 + g[5] * 60 + g[6] + g[7] / 1000
                out.append((a, b, "\n".join(lines[i + 1:]).strip()))
                break
    return out


def clean(entries, drop_noise=True, min_dur=0.25, merge_repeats=True):
    """Boş / gürültü satırlarını at, art arda tekrarlanan cümleleri (modelin takılması) birleştir, süreleri düzelt.
    merge_repeats: kelime kelime modda kapatılır ('çok çok güzel' gibi gerçek tekrarlar silinmesin)."""
    out = []
    for a, b, text in entries:
        text = re.sub(r"[ \t]+", " ", text).strip()
        if not text or (drop_noise and _NOISE.match(text)):
            continue
        if b - a < min_dur:
            b = a + min_dur
        if merge_repeats and len(text) >= 10 and out and out[-1][2].lower() == text.lower() \
                and a - out[-1][1] < 1.5:
            out[-1] = (out[-1][0], max(out[-1][1], b), text)      # aynı cümle üst üste: tek satır yap
            continue
        if out and a < out[-1][1]:                                 # üst üste binen süreler
            out[-1] = (out[-1][0], max(out[-1][0] + 0.05, a), out[-1][2])
        out.append((a, b, text))
    return out


def _stamp(sec: float, sep=",") -> str:
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def to_srt(entries) -> str:
    return "".join(f"{i}\n{_stamp(a)} --> {_stamp(b)}\n{text}\n\n" for i, (a, b, text) in enumerate(entries, 1))


def to_vtt(entries) -> str:
    return "WEBVTT\n\n" + "".join(f"{_stamp(a, '.')} --> {_stamp(b, '.')}\n{text}\n\n" for a, b, text in entries)


def to_txt(entries) -> str:
    return "\n".join(text.replace("\n", " ") for _, _, text in entries) + "\n"
