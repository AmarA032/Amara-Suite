"""Tanıtım videoları — 2.1'den beri yeni film hattı üretir (Ufuk, sinematik, gerçek uygulama kayıtları):

    python tools/film_capture.py   gerçek uygulama sahneleri (ekran kartı gerekir)
    python tools/film_audio.py     müzik + efektler
    python tools/make_film.py      → marketing/promo_16x9.mp4 + promo_9x16.mp4

Bu dosya eski komutu çalışır tutmak için üçünü sırayla çağırır. Eski 30 sn'lik kinetik tanıtımın kopyası
marketing/_eski_kizil_gece/ içinde.
"""
import runpy
from pathlib import Path

if __name__ == "__main__":
    here = Path(__file__).parent
    for step in ("film_capture.py", "film_audio.py", "make_film.py"):
        runpy.run_path(str(here / step), run_name="__main__")
