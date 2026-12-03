"""Amara Suite — Linux derlemesi (Linux'ta ya da WSL'de çalıştırılır).

    python3 tools/build_linux.py            → dist/linux/Amara-Suite-<sürüm>-linux-x64.tar.gz

Windows'taki kurulum programı yerine taşınabilir bir klasör + kurulum betiği üretilir:
    tar xzf Amara-Suite-3.0.0-linux-x64.tar.gz && cd "Amara Suite" && ./install.sh
install.sh uygulamayı ~/.local/share/amara-suite'e kopyalar, menüye (.desktop) ve ~/.local/bin'e ekler.
Kurulum gerektirmeden doğrudan "./amara-suite" ile de çalışır.
"""
import os
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
from amara import APP_NAME, VERSION  # noqa: E402
from build import APP_EXCLUDES  # noqa: E402

WORK = Path("/tmp/amara-linux-build")       # /mnt/c üzerinde derlemek çok yavaş: Linux diskinde çalış
OUT = ROOT / "dist" / "linux"
BIN = "amara-suite"
COPY = ["amara", "locales", "assets", "licenses", "Main.py"]

INSTALL_SH = """#!/bin/sh
# Amara Suite: kullanıcı klasörüne kurulum (yönetici şifresi gerekmez)
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/amara-suite"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
mkdir -p "$DEST" "$APPS" "$HOME/.local/bin"
if [ "$SRC" != "$DEST" ]; then
  rm -rf "$DEST"
  cp -a "$SRC" "$DEST"
fi
# kurulum işareti: uygulama kendini bu klasörde güncelleyebilir (GitHub'dan imzalı paket)
touch "$DEST/.amara_install"
ln -sf "$DEST/amara-suite" "$HOME/.local/bin/amara-suite"
cat > "$APPS/amara-suite.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Amara Suite
Comment=Download, convert, compress and enhance videos
Exec="$DEST/amara-suite" %F
Icon=$DEST/_internal/assets/app_icon.png
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
StartupWMClass=Amara Suite
EOF
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
echo "Amara Suite installed. Start it from your app menu or run: amara-suite"
command -v ffmpeg >/dev/null 2>&1 || echo "Note: FFmpeg is not installed. Ubuntu/Debian: sudo apt install ffmpeg"
"""

UNINSTALL_SH = """#!/bin/sh
# Removes Amara Suite. By default the downloaded helpers and AI models go too (they can take GBs),
# your settings stay.   --keep-models: keep helpers and AI models   --all: remove settings as well
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/amara-suite"
DATA="${XDG_CONFIG_HOME:-$HOME/.config}/AmaraSuite"
KEEP_MODELS=0
ALL=0
for a in "$@"; do
  case "$a" in
    --keep-models) KEEP_MODELS=1 ;;
    --all) ALL=1 ;;
  esac
done
rm -rf "$DEST" "$HOME/.local/bin/amara-suite" "${XDG_DATA_HOME:-$HOME/.local/share}/applications/amara-suite.desktop"
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/amara-suite.desktop"      # bilgisayar açılınca başlatma
# yarıda kalmış bir güncellemenin artıkları (kurulumun yanında)
rm -rf "$(dirname "$DEST")/.amara-suite-update" "$(dirname "$DEST")/.amara-suite-old"
if [ -d "$DATA" ]; then
  rm -rf "$DATA/sounds" "$DATA/ui" "$DATA/thumbs" "$DATA/temp" "$DATA/error.log"
  if [ "$KEEP_MODELS" = 0 ]; then
    rm -rf "$DATA/ffmpeg" "$DATA/rife_ffmpeg" "$DATA/rife" "$DATA/ai" "$DATA/whisper" "$DATA/deno" "$DATA/deepfilter"
  fi
  if [ "$ALL" = 1 ]; then
    rm -rf "$DATA"
  fi
  rmdir "$DATA" 2>/dev/null
fi
if [ "$ALL" = 1 ]; then
  echo "Amara Suite removed, settings included."
elif [ "$KEEP_MODELS" = 1 ]; then
  echo "Amara Suite removed. Settings, helpers and AI models are kept in $DATA."
else
  echo "Amara Suite removed, with its downloaded helpers and AI models."
  echo "Your settings are kept in $DATA (delete that folder to remove them too)."
fi
"""


def size_mb(p: Path) -> float:
    return sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 1e6


def main():
    if sys.platform != "linux":
        sys.exit("Bu betik Linux'ta (ya da WSL'de) çalıştırılır.")
    t0 = time.time()
    # yayın derlemesi kaynaktan derlenmiş PyInstaller başlatıcısıyla (tools/build_bootloader.py); deneme: --stock-bootloader
    chk = subprocess.run([sys.executable, str(ROOT / "tools" / "build_bootloader.py"), "--check"],
                         capture_output=True, text=True, encoding="utf-8", errors="replace",
                         env=dict(os.environ, PYTHONIOENCODING="utf-8"))
    print(chk.stdout.strip(), flush=True)
    if chk.returncode and "--stock-bootloader" not in sys.argv:
        sys.exit("Durdu: önce python3 tools/build_bootloader.py  (deneme için: --stock-bootloader)")
    subprocess.run([sys.executable, str(ROOT / "tools" / "collect_licenses.py")], check=True)   # lisans bildirimleri
    shutil.rmtree(WORK, ignore_errors=True)
    src = WORK / "src"
    src.mkdir(parents=True)
    for name in COPY:
        p = ROOT / name
        if p.is_dir():
            shutil.copytree(p, src / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        else:
            shutil.copy2(p, src / name)
    print("[1/3] PyInstaller", flush=True)
    args = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--log-level", "WARN", "--windowed",
            "--onedir", "--name", BIN, "--workpath", str(WORK / "pyi"), "--specpath", str(WORK),
            "--distpath", str(WORK / "dist"), "--add-data", f"{src / 'locales'}:locales",
            "--add-data", f"{src / 'assets'}:assets", "--add-data", f"{src / 'licenses'}:licenses",
            "--collect-submodules", "amara", "--paths", str(src), "--collect-data", "yt_dlp_ejs"]
    for m in APP_EXCLUDES:
        args += ["--exclude-module", m]
    subprocess.run(args + [str(src / "Main.py")], cwd=src, check=True)
    app = WORK / "dist" / BIN
    print("[2/3] Temizlik", flush=True)
    q = app / "_internal" / "PySide6"
    for junk in [q / "Qt" / "translations", q / "Qt" / "plugins" / "platforminputcontexts",
                 q / "Qt" / "plugins" / "iconengines", q / "Qt" / "plugins" / "styles"]:
        shutil.rmtree(junk, ignore_errors=True)
    for lib in ("libQt6Quick.so.6", "libQt6Qml.so.6", "libQt6QmlModels.so.6", "libQt6QmlMeta.so.6",
                "libQt6QmlWorkerScript.so.6", "libQt6VirtualKeyboard.so.6", "libQt6Pdf.so.6"):
        for f in (q / "Qt" / "lib").glob(lib + "*"):
            f.unlink()
    (app / "install.sh").write_text(INSTALL_SH)
    (app / "uninstall.sh").write_text(UNINSTALL_SH)
    for f in ("install.sh", "uninstall.sh", BIN):
        (app / f).chmod(0o755)
    print(f"      klasör: {size_mb(app):.0f} MB", flush=True)
    print("[3/3] Arşiv", flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    tar = OUT / f"Amara-Suite-{VERSION}-linux-x64.tar.gz"
    with tarfile.open(tar, "w:gz", compresslevel=6) as t:
        t.add(app, arcname=APP_NAME)
    print(f"\nBitti ({time.time() - t0:.0f} sn)")
    print(f"  {tar}  ({tar.stat().st_size / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
