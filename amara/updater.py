"""Otomatik güncelleme (GitHub Releases).

Akış: açılışta (günde en fazla bir kez) son sürüme bakılır → yeniyse sağ üstte "Güncelleme var" düğmesi →
tıklayınca notlar + "Şimdi güncelle" → kurulum dosyası arka planda iner, İMZASI doğrulanır →
uygulama kapanır, kurulum sessizce yeni sürümü yazar ve uygulamayı yeniden açar. Ayarlar ve lisans korunur.

Güvenlik: her sürümle birlikte "Amara Suite Setup.exe.sig" yayınlanır (tools/release.py üretir). Bu imza
geliştiricinin gizli anahtarıyla atılır; uygulama config.PUBLIC_KEY_HEX ile doğrular. İmza tutmazsa
dosya ÇALIŞTIRILMAZ (GitHub hesabı ele geçirilse bile sahte güncelleme kurulamaz).

Linux: aynı sürümde "Amara-Suite-<sürüm>-linux-x64.tar.gz" + ".sig" yayınlanır. Uygulama paketi indirir, imzayı
doğrular, kurulum klasörünün yanına açar (Pro lisansı ve kurulum işareti yeni klasöre taşınır); kapanınca küçük bir
betik klasörleri yer değiştirir ve uygulamayı yeniden açar. Sadece install.sh ile kurulmuş (işaretli) klasörde.
"""
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

from PySide6.QtCore import Signal

from . import VERSION, config, ed25519
from .i18n import t
from .installinfo import MARKER
from .jobs import Job, JobError
from .paths import FROZEN, app_dir, temp_dir
from .settings import settings

ASSET = "Amara Suite Setup.exe"
SIG_ASSET = ASSET + ".sig"
LINUX = sys.platform.startswith("linux")


def linux_asset(version: str) -> str:
    """Linux paketinin adı."""
    return f"Amara-Suite-{version}-linux-x64.tar.gz"
DOMAIN = b"AMARA-SUITE/UPDATE/v1"
CHECK_EVERY = 20 * 3600
UA = {"User-Agent": f"AmaraSuite/{VERSION}", "Accept": "application/vnd.github+json"}


def _norm(name: str) -> str:
    """'Amara.Suite.Setup.exe' == 'Amara Suite Setup.exe' == 'amara-suite-setup.exe'"""
    return re.sub(r"[^a-z0-9]", "", name.lower())


def vtuple(v: str) -> tuple:
    nums = [int(x) for x in re.findall(r"\d+", v or "")[:4]]
    return tuple(nums + [0] * (4 - len(nums)))


def is_newer(remote: str, local: str = VERSION) -> bool:
    return vtuple(remote) > vtuple(local)


def _api() -> str:
    # AMARA_UPDATE_API: test için yerel sunucu. Güvenli: imzasız dosya hiçbir durumda kurulmaz.
    return (os.environ.get("AMARA_UPDATE_API") or getattr(config, "UPDATE_API", "") or
            (f"https://api.github.com/repos/{config.UPDATE_REPO}/releases/latest" if config.UPDATE_REPO else ""))


def enabled() -> bool:
    return bool(_api())


def can_self_update() -> bool:
    """Sadece kurulum programıyla (Linux'ta install.sh ile) kurulmuş sürüm kendini güncelleyebilir (kaynak koddan
    çalışırken değil). Linux'ta klasör ve üst klasörü yazılabilir olmalı (yeni sürüm yanına açılıp yer değiştirir)."""
    if not (FROZEN and (app_dir() / MARKER).exists()):
        return False
    if LINUX:
        return os.access(app_dir(), os.W_OK) and os.access(app_dir().parent, os.W_OK)
    return True


def file_digest(path: Path) -> bytes:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.digest()


def sign_file(path: Path, secret: bytes) -> bytes:
    """tools/release.py kullanır: dosyanın SHA-256 özetini imzalar."""
    return ed25519.sign(secret, DOMAIN + file_digest(path))


def verify_file(path: Path, signature: bytes, public_hex: str | None = None) -> bool:
    public_hex = public_hex if public_hex is not None else config.PUBLIC_KEY_HEX
    if not public_hex or len(signature) != 64:
        return False
    return ed25519.verify(bytes.fromhex(public_hex), DOMAIN + file_digest(path), signature)


def _get(url: str, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    return urllib.request.urlopen(req, timeout=timeout)


def latest() -> dict | None:
    """Son sürüm bilgisi; depo ayarlı değilse None. Ağ hatasında istisna fırlatır."""
    api = _api()
    if not api:
        return None
    with _get(api) as r:
        data = json.loads(r.read().decode("utf-8"))
    # GitHub dosya adlarındaki boşlukları noktaya çeviriyor ("Amara.Suite.Setup.exe") → adları sadeleştirerek eşle
    assets = {_norm(a.get("name") or ""): a for a in data.get("assets") or []}
    version = str(data.get("tag_name") or "").lstrip("vV")
    name = linux_asset(version) if LINUX else ASSET          # Linux: o sürümün .tar.gz paketi
    setup, sig = assets.get(_norm(name)), assets.get(_norm(name + ".sig"))
    digest = (setup or {}).get("digest") or ""
    return {
        "version": version,
        "notes": (data.get("body") or "").strip(),
        "page": data.get("html_url") or "",
        "url": (setup or {}).get("browser_download_url"),
        "size": int((setup or {}).get("size") or 0),
        "sha256": digest.split(":", 1)[1] if digest.startswith("sha256:") else "",
        "sig_url": (sig or {}).get("browser_download_url"),
    }


def due() -> bool:
    return enabled() and time.time() - float(settings.get("update_checked") or 0) > CHECK_EVERY


class CheckJob(Job):
    """Arka planda son sürüme bakar; yeni sürüm varsa found(info) yayar."""
    found = Signal(dict)

    def work(self):
        info = latest()
        settings.set("update_checked", time.time())
        if not info:
            return "", ""
        # Linux: sürümde Linux paketi yoksa (yalnız Windows düzeltmesi) düğme hiç çıkmasın; boş sayfaya götürmesin
        has_pkg = bool(info.get("url")) or not LINUX
        if info["version"] and is_newer(info["version"]) and has_pkg:
            settings.set("update_available", info)
            self.found.emit(info)
        else:
            settings.set("update_available", None)
        return "", ""


class DownloadJob(Job):
    """Kurulum dosyasını indirir ve imzasını doğrular → (mesaj, dosya yolu)."""

    def __init__(self, info: dict):
        super().__init__()
        self.info = info

    def work(self):
        info = self.info
        if not info.get("url") or not info.get("sig_url"):
            raise JobError(t("upd.no_asset"))
        folder = temp_dir("update")
        for pat in ("*.exe", "*.tar.gz"):  # eski yarım indirmeler
            for old in folder.glob(pat):
                old.unlink(missing_ok=True)
        dest = folder / (linux_asset(info["version"]) if LINUX else f"AmaraSuite-{info['version']}-Setup.exe")
        self._outputs.append(dest)
        self.log.emit(t("upd.downloading", v=info["version"]))
        with _get(info["sig_url"]) as r:
            sig = r.read(256)
        with _get(info["url"], timeout=60) as r, open(dest, "wb") as f:
            total = int(r.headers.get("content-length") or info.get("size") or 0)
            got = 0
            while chunk := r.read(256 * 1024):
                self.check()
                f.write(chunk)
                got += len(chunk)
                if total:
                    self.set_progress(got / total)
        if info.get("size") and dest.stat().st_size != info["size"]:
            raise JobError(t("upd.bad_file"))
        if info.get("sha256") and file_digest(dest).hex() != info["sha256"].lower():
            raise JobError(t("upd.bad_file"))
        self.log.emit(t("upd.verifying"))
        if not verify_file(dest, sig):
            dest.unlink(missing_ok=True)
            raise JobError(t("upd.bad_sig"))
        if LINUX:                         # imza tuttu: yeni sürümü kurulumun yanına aç (uygulama açıkken, arka planda)
            self.log.emit(t("upd.unpacking"))
            new = prepare_linux(dest)
            dest.unlink(missing_ok=True)
            return t("upd.ready", v=info["version"]), str(new)
        self._outputs.clear()  # başarılı: silme
        return t("upd.ready", v=info["version"]), str(dest)


# ------------------------------------------------------------------------------------------------ Linux
def _stage_dir() -> Path:
    d = app_dir()
    return d.parent / f".{d.name}-update"


def _bin_name() -> str:
    return Path(sys.executable).name if getattr(sys, "frozen", False) else "amara-suite"


def prepare_linux(tar_path: Path) -> Path:
    """İmzası doğrulanmış paketi kurulum klasörünün yanına açar; Pro lisansı ve kurulum işaretini yeni klasöre
    kopyalar. Yeni klasörün yolunu verir (yer değiştirme uygulama kapanınca)."""
    stage = _stage_dir()
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)
    try:
        with tarfile.open(tar_path, "r:gz") as tf:
            if hasattr(tarfile, "data_filter"):     # dışarı taşan yol / bağlantı / aygıt dosyası yok (Python 3.12+)
                tf.extractall(stage, filter="data")
            else:
                tf.extractall(stage)
        tops = [p for p in stage.iterdir() if p.is_dir()]
        if len(tops) != 1 or not (tops[0] / _bin_name()).is_file():
            raise JobError(t("upd.bad_file"))
        new = tops[0]
        src = app_dir() / MARKER
        if src.is_file() and not (new / MARKER).exists():
            shutil.copy2(src, new / MARKER)
        return new
    except JobError:
        shutil.rmtree(stage, ignore_errors=True)
        raise
    except (OSError, tarfile.TarError) as e:
        shutil.rmtree(stage, ignore_errors=True)
        raise JobError(f"{t('upd.bad_file')} ({e})")


def system_env() -> dict:
    """Paketli (PyInstaller) uygulamanın ortamı sistem araçlarına ve yeniden açılan yeni sürüme geçmesin:
    LD_LIBRARY_PATH uygulamanın kendi _internal klasörünü gösterir (taşınırken mv/rm oradan kütüphane yüklemesin),
    _PYI_* değişkenleri yeni sürümü eskisinin alt süreci sanırdı. Asıl LD_LIBRARY_PATH geri konur."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("_PYI_")}
    orig = env.pop("LD_LIBRARY_PATH_ORIG", None)
    if getattr(sys, "frozen", False):
        if orig:
            env["LD_LIBRARY_PATH"] = orig
        else:
            env.pop("LD_LIBRARY_PATH", None)
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return env


def swap_linux(new_dir: Path, wait_pid: int) -> None:
    """Uygulama (wait_pid) kapanınca kurulum klasörünü yenisiyle değiştirip uygulamayı yeniden açan betiği başlatır.
    Taşıma başarısız olursa eski klasör yerine geri konur."""
    dest = app_dir()
    old = dest.parent / f".{dest.name}-old"
    stage = _stage_dir()
    q = shlex.quote
    script = stage / "swap.sh"
    script.write_text(
        "#!/bin/sh\n"
        f"while kill -0 {int(wait_pid)} 2>/dev/null; do sleep 0.2; done\n"
        f"rm -rf {q(str(old))}\n"
        f"if mv {q(str(dest))} {q(str(old))}; then\n"
        f"  if mv {q(str(new_dir))} {q(str(dest))}; then\n"
        f"    rm -rf {q(str(old))}\n"
        "  else\n"
        f"    mv {q(str(old))} {q(str(dest))}\n"
        "  fi\n"
        "fi\n"
        # her durumda uygulama yeniden açılır (değişmediyse eski sürüm)
        f"cd {q(str(dest))} && nohup ./{q(_bin_name())} >/dev/null 2>&1 &\n"
        f"rm -rf {q(str(stage))}\n", encoding="utf-8")
    subprocess.Popen(["/bin/sh", str(script)], start_new_session=True, close_fds=True, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=system_env())


def install_and_restart(setup_path: str, extra_args=()) -> bool:
    """Kurulumu sessiz güncelleme modunda başlatır; çağıran uygulama hemen kapanmalı.
    Linux: setup_path, prepare_linux'un açtığı yeni klasör."""
    if not can_self_update():
        return False
    if LINUX:
        swap_linux(Path(setup_path), os.getpid())
        settings.set("update_available", None)
        settings.save()
        return True
    args = [setup_path, "--silent", "--update", "--dir", str(app_dir()), "--no-ffmpeg", "--launch",
            "--wait-pid", str(os.getpid()), *extra_args]
    flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(args, creationflags=flags if sys.platform == "win32" else 0, close_fds=True,
                     cwd=str(Path(setup_path).parent))
    settings.set("update_available", None)
    settings.save()
    return True
