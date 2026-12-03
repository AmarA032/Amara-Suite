"""Yeni sürüm yayınlama (geliştirici kullanır).

1) amara/__init__.py içindeki VERSION'ı artır (ör. "2.1.0")
2) build.bat ile derle  → dist/Amara Suite Setup.exe
   (Linux: WSL'de python3 tools/build_linux.py → dist/linux/Amara-Suite-<sürüm>-linux-x64.tar.gz)
3) python tools/release.py                       → imza dosyalarını üretir ve kontrol eder (Windows + Linux)
   python tools/release.py --publish --notes "Yenilikler..."   → GitHub'a yükler (gh CLI gerekir)

Kullanıcıların uygulaması, imzası keys/amara_private_key.txt ile atılmamış hiçbir güncellemeyi kurmaz.
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Türkçe Windows'ta çıktı bir dosyaya / boruya gidince kodlama cp1254 oluyor; '→', '✓' gibi karakterler çökertmesin
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, str(ROOT))
from amara import VERSION, config, updater  # noqa: E402

PRIV = ROOT / "keys" / "amara_private_key.txt"
SETUP = ROOT / "dist" / updater.ASSET
SIG = ROOT / "dist" / updater.SIG_ASSET
# Linux paketi (+ imzası) da aynı GitHub sürümüne gider; Linux'taki uygulama kendini bununla günceller.
LINUX_TAR = ROOT / "dist" / "linux" / updater.linux_asset(VERSION)
LINUX_SIG = LINUX_TAR.with_name(LINUX_TAR.name + ".sig")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--publish", action="store_true", help="gh CLI ile GitHub release oluştur")
    ap.add_argument("--notes", default="", help="sürüm notları (Markdown)")
    a = ap.parse_args()
    if not SETUP.exists():
        sys.exit(f"Önce derle: {SETUP} yok")
    if not PRIV.exists():
        sys.exit("Gizli imza anahtarı yok: keys/amara_private_key.txt")
    chk = subprocess.run([sys.executable, str(ROOT / "tools" / "build_bootloader.py"), "--check"],
                         capture_output=True, text=True, encoding="utf-8", errors="replace",
                         env={**__import__("os").environ, "PYTHONIOENCODING": "utf-8"})
    if chk.returncode:
        print("UYARI: bu bilgisayardaki PyInstaller başlatıcısı hazır olan (kaynaktan derlenmemiş). Kurulum onunla "
              "derlendiyse antivirüs yanlış alarmı verebilir: tools/build_bootloader.py, sonra yeniden derle.")
    secret = bytes.fromhex(PRIV.read_text().strip())
    sig = updater.sign_file(SETUP, secret)
    SIG.write_bytes(sig)
    if not updater.verify_file(SETUP, sig):
        sys.exit("İmza doğrulanamadı! config.PUBLIC_KEY_HEX gizli anahtarla eşleşmiyor.")
    files = [SETUP, SIG]
    if LINUX_TAR.exists():
        lsig = updater.sign_file(LINUX_TAR, secret)
        LINUX_SIG.write_bytes(lsig)
        if not updater.verify_file(LINUX_TAR, lsig):
            sys.exit("Linux paketinin imzası doğrulanamadı!")
        files += [LINUX_TAR, LINUX_SIG]
    else:
        print(f"UYARI: Linux paketi yok ({LINUX_TAR.name}); Linux kullanıcıları bu sürümü kendiliğinden alamaz.")
    print(f"Sürüm   : v{VERSION}")
    print(f"Kurulum : {SETUP}  ({SETUP.stat().st_size / 1e6:.1f} MB)")
    print(f"SHA-256 : {updater.file_digest(SETUP).hex()}")
    print(f"İmza    : {SIG}  ✓ doğrulandı")
    if LINUX_TAR.exists():
        print(f"Linux   : {LINUX_TAR.name}  ({LINUX_TAR.stat().st_size / 1e6:.1f} MB) + .sig  ✓ doğrulandı")
    repo = config.UPDATE_REPO
    cmd = ["gh", "release", "create", f"v{VERSION}", *map(str, files), "--title", f"Amara Suite {VERSION}",
           "--notes", a.notes or f"Amara Suite {VERSION}"]
    if repo:
        cmd += ["--repo", repo]
    if not a.publish:
        print("\nYayınlamak için (GitHub > Releases'a bu dosyaları yükle ya da):")
        print("  " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
        if not repo:
            print("\nNOT: amara/config.py içinde UPDATE_REPO boş; uygulamalar güncellemeyi denetlemez.")
        return
    if not repo:
        sys.exit("Önce amara/config.py içine UPDATE_REPO = 'kullanici/depo' yaz.")
    if not shutil.which("gh"):
        sys.exit("GitHub CLI (gh) yok: https://cli.github.com  — ya da dosyaları web'den yükle.")
    subprocess.run(cmd, check=True)
    print("Yayınlandı. Kullanıcılar bir sonraki açılışta güncellemeyi görecek.")


if __name__ == "__main__":
    main()
