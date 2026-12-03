"""YouTube küçük resimleri (1280×720, iki seçenek) + Shorts / Reels kapağı (1080×1920) — 2.1, Ufuk.

    python tools/make_thumbs.py   →  marketing/yt_thumb_a.jpg, yt_thumb_b.jpg, shorts_cover.jpg

Küçük boyutta okunsun diye başlıklar 2-3 kelime ve büyük; görüntü gerçek uygulama (marketing/screenshots) ve
uygulamanın kendi ufuk ışığı (tools/brand.py).
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QRectF  # noqa: E402
from PySide6.QtGui import QFont, QImage, QPainter  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

OUT = ROOT / "marketing"
SHOTS = OUT / "screenshots"


def _p(img):
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
    return p


def thumb_a(path=OUT / "yt_thumb_a.jpg", W=1280, H=720):
    """'A new horizon.' — solda büyük başlık, sağda ana ekran penceresi (kenardan taşar), altta ufuk."""
    import brand
    from amara import VERSION, fonts

    img = brand.horizon(W, H, cx=W * 0.30, top=H * 0.70, R=W * 0.75, logical=1.2, heat=1.0, light_at=-40)
    p = _p(img)
    brand.dust(p, QRectF(0, 0, W, H * 0.6), 14, 1.2, seed=31)
    shot = QImage(str(SHOTS / "01_home.png"))
    k = 0.62
    brand.window_shot(p, shot, QRectF(W * 0.50, H * 0.13, shot.width() * k, shot.height() * k), 14)
    brand.text(p, "A new", 70, H * 0.38, 96, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "left")
    brand.text(p, "horizon.", 70, H * 0.38 + 104, 96, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "left")
    brand.text(p, f"Amara Suite {VERSION} · Open Source", 74, H * 0.38 + 172, 24, brand.MUTED, None,
               QFont.Weight.Normal, 0.05, "left")
    p.end()
    img.convertToFormat(QImage.Format.Format_RGB32).save(str(path), quality=93)


def thumb_b(path=OUT / "yt_thumb_b.jpg", W=1280, H=720):
    """'88% smaller.' — sıkıştırıcının gerçek sonuç kartı yakın plan, solda büyük rakam."""
    import brand
    from amara import fonts

    img = brand.horizon(W, H, cx=W * 0.70, top=H * 0.66, R=W * 0.8, logical=1.2, heat=1.0, light_at=60)
    p = _p(img)
    brand.dust(p, QRectF(0, 0, W, H * 0.55), 12, 1.2, seed=37)
    shot = QImage(str(SHOTS / "04_compressor_result.png"))
    src = QRectF(360, 560, 950, 420)                          # sonuç kartı
    k = 0.70
    brand.window_shot(p, shot, QRectF(W - 950 * k - 46, H * 0.22, 950 * k, 420 * k), 14, src)
    brand.text(p, "Smaller.", 70, H * 0.42, 104, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "left")
    brand.text(p, "Same picture.", 70, H * 0.42 + 92, 56, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "left")
    brand.text(p, "Free & Open Source · Amara Suite", 74, H * 0.42 + 150, 24, brand.MUTED, None, QFont.Weight.Normal,
               0.04, "left")
    p.end()
    img.convertToFormat(QImage.Format.Format_RGB32).save(str(path), quality=93)


def shorts_cover(path=OUT / "shorts_cover.jpg", W=1080, H=1920):
    """Dikey kapak: üstte logo ve tek cümle, ortada pencere, altta ufuk."""
    import brand
    from amara import fonts

    img = brand.horizon(W, H, cx=W * 0.5, top=H * 0.71, R=W * 1.05, logical=1.4, heat=1.0, light_at=-30)
    p = _p(img)
    brand.dust(p, QRectF(0, 0, W, H * 0.6), 22, 1.4, seed=41)
    brand.wordmark(p, W / 2, H * 0.16, 120, "center")
    brand.text(p, "Everything you do with video.", W / 2, H * 0.27, 52, brand.IVORY, fonts.display(),
               QFont.Weight.Normal, 0.0, "center")
    shot = QImage(str(SHOTS / "05_cut_trim.png"))
    k = 1000 / shot.width()
    brand.window_shot(p, shot, QRectF(40, H * 0.30, 1000, shot.height() * k), 16)
    brand.text(p, "Free & Open Source · Windows & Linux", W / 2, H * 0.85, 40, brand.IVORY, fonts.display(),   # gezegenin
               QFont.Weight.Normal, 0.0, "center")                                                   # karanlık gövdesinde
    p.end()
    img.convertToFormat(QImage.Format.Format_RGB32).save(str(path), quality=93)


def main():
    app = QApplication.instance() or QApplication(sys.argv[:1])  # noqa: F841
    from amara import fonts

    fonts.init()
    for fn in (thumb_a, thumb_b, shorts_cover):
        fn()
        print("ok:", fn.__name__)


if __name__ == "__main__":
    main()
