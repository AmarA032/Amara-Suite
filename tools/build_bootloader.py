"""PyInstaller başlatıcısını (bootloader) kaynaktan derleyip derlemede kullanılan Python'a kurar.

Neden: hazır PyInstaller başlatıcısı binlerce programda bayt bayt aynı. Bazı antivirüsler (Bkav vb.) aynı başlatıcıyı
kötü amaçlı programlarda da gördüğü için PyInstaller ile paketlenmiş her şeyi şüpheli sayıyor. Kendi derlediğimiz
başlatıcı aynı açık kaynak kodu çalıştırır ama baytları bize özeldir; bu yanlış alarmların çoğunu keser.

Gerekenler:
  Windows: Visual Studio Build Tools, "C++ ile masaüstü geliştirme" (MSVC + Windows SDK). PyInstaller'ın kendi
           başlatıcıları da bununla derleniyor (MinGW'yi belgesi kısıtlamalı sayıyor, kullanmıyoruz).
  Linux (WSL): gcc + zlib1g-dev (build-essential).

    python tools/build_bootloader.py           # kaynağı indir + doğrula, derle, kur, sonucu denetle
    python tools/build_bootloader.py --check   # kurulu başlatıcı bizim derlememiz mi

Kaynak: PyPI'daki resmi kaynak paketi (sdist), PyPI'ın verdiği SHA-256 ile doğrulanır. Kurulu PyInstaller'ın
sürümü kullanılır (sürüm değiştirmez).
"""
import argparse
import hashlib
import importlib.metadata as md
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Türkçe Windows'ta çıktı bir dosyaya / boruya gidince kodlama cp1254 oluyor; '→', '✓' gibi karakterler çökertmesin
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")
WORK = ROOT / "build" / "bootloader"
WIN = sys.platform == "win32"


def platform_dir() -> Path:
    """Kurulu PyInstaller'ın bu sistem için başlatıcı klasörü (ör. .../bootloader/Windows-64bit-intel)."""
    spec = importlib.util.find_spec("PyInstaller")
    if spec is None or not spec.origin:
        sys.exit("PyInstaller kurulu değil: önce 'pip install pyinstaller'")
    pkg = Path(spec.origin).parent
    out = subprocess.run([sys.executable, "-c", "from PyInstaller import PLATFORM; print(PLATFORM)"],
                         capture_output=True, text=True, check=True).stdout.strip()
    return pkg / "bootloader" / out


def hashes(folder: Path) -> dict:
    return {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(folder.iterdir()) if f.is_file()}


def fetch_sdist(version: str) -> Path:
    """Resmi kaynak paketini indir (önbellekte varsa onu kullan), PyPI'ın SHA-256 özetiyle doğrula."""
    WORK.mkdir(parents=True, exist_ok=True)
    meta = json.loads(urllib.request.urlopen(f"https://pypi.org/pypi/pyinstaller/{version}/json", timeout=30).read())
    sdist = next(u for u in meta["urls"] if u["packagetype"] == "sdist")
    dest = WORK / sdist["filename"]
    want = sdist["digests"]["sha256"]
    if not (dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest() == want):
        print(f"indiriliyor: {sdist['filename']} ({sdist['size'] / 1e6:.1f} MB)", flush=True)
        data = urllib.request.urlopen(sdist["url"], timeout=180).read()
        if hashlib.sha256(data).hexdigest() != want:
            sys.exit("SHA-256 tutmadı: indirme bozuk ya da değiştirilmiş, durduruldu.")
        dest.write_bytes(data)
    print(f"kaynak doğrulandı: {dest.name} sha256={want[:16]}…", flush=True)
    src = WORK / dest.name[:-len(".tar.gz")]
    shutil.rmtree(src, ignore_errors=True)
    with tarfile.open(dest) as tf:
        tf.extractall(WORK, filter="data")
    # paketin içindeki hazır başlatıcıları sil: derleme ya bizimkini üretir ya da hata verir (hazırı sessizce kurulmaz)
    for d in (src / "PyInstaller" / "bootloader").iterdir():
        if d.is_dir() and d.name != "images":
            shutil.rmtree(d)
    return src


def has_compiler() -> bool:
    if not WIN:
        return bool(shutil.which("gcc") or shutil.which("cc"))
    vswhere = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / \
        "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    if not vswhere.exists():
        return False
    out = subprocess.run([str(vswhere), "-products", "*", "-requires",
                          "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
                         capture_output=True, text=True).stdout.strip()
    return bool(out)


def pip_cmd() -> list:
    """Bu Python'un pip'i; yoksa (pip'siz sanal ortam) PATH'teki Python'un pip'i '--python' ile bu ortama kurar."""
    if importlib.util.find_spec("pip"):
        return [sys.executable, "-m", "pip"]
    for name in ("python", "py", "python3"):
        exe = shutil.which(name)
        if exe and Path(exe).resolve() != Path(sys.executable).resolve():
            return [exe, "-m", "pip", "--python", sys.executable]
    sys.exit("pip bulunamadı.")


def record_path() -> Path:
    return WORK / f"installed-{'win' if WIN else 'linux'}.json"


def check() -> bool:
    """Kurulu başlatıcı, en son bizim derleyip kurduğumuzla aynı mı."""
    rec = record_path()
    if not rec.exists():
        return False
    saved = json.loads(rec.read_text(encoding="utf-8"))
    try:
        return saved.get("hashes") == hashes(platform_dir()) and saved.get("version") == md.version("pyinstaller")
    except (OSError, md.PackageNotFoundError):
        return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    if a.check:
        ok = check()
        print("başlatıcı: kendi derlememiz (tamam)" if ok else "başlatıcı: HAZIR (PyInstaller'ın dağıttığı) — "
              "antivirüs yanlış alarmı riski. python tools/build_bootloader.py")
        sys.exit(0 if ok else 1)

    version = md.version("pyinstaller")
    print(f"PyInstaller {version}, Python {sys.version.split()[0]} ({sys.executable})", flush=True)
    if not has_compiler():
        sys.exit("C derleyicisi yok. Windows: Visual Studio Build Tools + 'C++ ile masaüstü geliştirme'. "
                 "Linux: sudo apt install build-essential zlib1g-dev")
    before = hashes(platform_dir())
    src = fetch_sdist(version)
    env = dict(os.environ, PYINSTALLER_COMPILE_BOOTLOADER="1", PYINSTALLER_BOOTLOADER_WAF_ARGS="--target-arch=64bit")
    print("derleniyor ve kuruluyor (birkaç dakika)…", flush=True)
    cmd = pip_cmd() + ["install", "--no-deps", "--force-reinstall", "--no-cache-dir", str(src)]
    subprocess.run(cmd, env=env, check=True)
    after = hashes(platform_dir())
    needed = {"run.exe", "runw.exe"} if WIN else {"run"}
    if not needed <= set(after):
        sys.exit(f"Başlatıcı eksik: {sorted(needed - set(after))}")
    same = [n for n in needed if before.get(n) == after.get(n)]
    if same:
        sys.exit(f"Başlatıcı değişmedi ({same}): derleme hazır dosyayı kullanmış olabilir, durduruldu.")
    record_path().write_text(json.dumps({"version": version, "hashes": after}, indent=2), encoding="utf-8")
    for n in sorted(needed):
        print(f"  {n}: {before.get(n, '-')[:16]}... -> {after[n][:16]}...")
    print("tamam: başlatıcı kaynaktan derlendi ve kuruldu. Şimdi uygulamayı yeniden derle (tools/build.py).")


if __name__ == "__main__":
    main()
