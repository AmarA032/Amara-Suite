"""Amara Suite — giriş noktası.

Çalıştırmak için:  python Main.py
"""
import os
import sys


def _restore_library_path():
    """Paketli Linux uygulaması: PyInstaller başlatıcısı LD_LIBRARY_PATH'in başına kendi _internal klasörünü ekliyor
    (asıl değer LD_LIBRARY_PATH_ORIG'de). Bu ortam sonradan açılan her dış programa geçiyor: sistemin FFmpeg'i,
    ses çalar, Whisper / RIFE, Qt'nin açtığı xdg-open, bizim kütüphanelerimizle açılıp çökebilir. PyInstaller'ın
    belgesi dış program açmadan önce asıl değerin geri konmasını söylüyor; burada bir kez yapılır. Uygulamanın
    kendisi etkilenmez: Linux'un yükleyicisi bu değişkeni yalnız program başlarken okur."""
    if not (getattr(sys, "frozen", False) and sys.platform.startswith("linux")):
        return
    orig = os.environ.get("LD_LIBRARY_PATH_ORIG")
    if orig is not None:
        os.environ["LD_LIBRARY_PATH"] = orig
    else:
        os.environ.pop("LD_LIBRARY_PATH", None)


if __name__ == "__main__":
    _restore_library_path()
    if "--uninstall" in sys.argv:  # "Uygulamalar ve özellikler" → Kaldır buradan gelir
        from amara.uninstall import run as uninstall

        sys.exit(uninstall(sys.argv))
    from amara.app import run

    sys.exit(run())
