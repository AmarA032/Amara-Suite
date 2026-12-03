"""itch.io mağaza görselleri ve Apple-vari galeri kartları (v3.0, Ufuk).

    python tools/make_store_art.py
      → marketing/itch_cover.png (630×500)
      → marketing/itch_banner.png (960×330)
      → marketing/itch_background.png (1920×1300)
      → marketing/devlog_cover.png (1280×720)
      → marketing/logo.png (1800×560, saydam)
      → marketing/itch_gallery/01..06 (1600×1000 vitrin kartları)
"""
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QPointF, QRectF, Qt  # noqa: E402
from PySide6.QtGui import QColor, QFont, QImage, QLinearGradient, QPainter, QPainterPath, QPen  # noqa: E402
from PySide6.QtWidgets import QApplication  # noqa: E402

OUT = ROOT / "marketing"
SHOTS = OUT / "screenshots"
GALLERY = OUT / "itch_gallery"

SUBTLE = QColor(168, 168, 178)
SOFT_DIM = QColor(132, 132, 142)

GALLERY_CARDS = [
    ("01_studio.png", "01_home.png", "One quiet studio.",
     "27 offline tools for video, audio, image and AI."),
    ("02_drop.png", "02_home_actions.png", "Drop a file.",
     "Amara suggests the right tool right away."),
    ("03_timeline.png", "05_cut_trim.png", "Cut and trim.",
     "Filmstrip, waveform and glass loupe — all built in."),
    ("04_compress.png", "04_compressor_result.png", "Smaller files. Same picture.",
     "Target-size compression with live before & after preview."),
    ("05_vertical.png", "06_vertical_video.png", "Ready for Shorts.",
     "9:16 smart reframe, animated captions, AI upscale and FPS boost."),
    ("06_open_source.png", "08_settings.png", "Free and open source.",
     "Every tool unlocked forever under GPL-3.0. Windows and Linux."),
]


def _painter(img: QImage) -> QPainter:
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
    p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
    return p


def _glass_pill(p: QPainter, label: str, cx: float, cy: float, px: float = 11.0, pad_x: float = 16.0,
                pad_y: float = 7.5, align: str = "center"):
    """Apple tarzı narin, göz yormayan yarı saydam cam etiket."""
    import brand
    from amara import fonts

    f = brand._font(fonts.label(), px, QFont.Weight.Medium, 0.14)
    path = QPainterPath()
    path.addText(0, 0, f, label)
    br = path.boundingRect()
    tw = br.width() - px * 0.14
    th = br.height()
    w, h = tw + pad_x * 2, th + pad_y * 2
    rx = cx - w / 2 if align == "center" else (cx if align == "left" else cx - w)
    ry = cy - h / 2
    rect = QRectF(rx, ry, w, h)

    p.save()
    p.setBrush(QColor(255, 255, 255, 11))
    p.setPen(QPen(QColor(255, 255, 255, 34), 1.0))
    p.drawRoundedRect(rect, h / 2, h / 2)
    # üst kenarda çok hafif ipeksi parlama
    g = QLinearGradient(rect.left() + h / 2, rect.top(), rect.right() - h / 2, rect.top())
    g.setColorAt(0.0, QColor(255, 255, 255, 0))
    g.setColorAt(0.5, QColor(255, 255, 255, 52))
    g.setColorAt(1.0, QColor(255, 255, 255, 0))
    p.setPen(QPen(g, 1.0))
    p.drawLine(QPointF(rect.left() + h / 2, rect.top() + 0.6), QPointF(rect.right() - h / 2, rect.top() + 0.6))
    p.restore()

    tx = rect.center().x()
    ty = rect.center().y() + th * 0.37
    brand.text(p, label, tx, ty, px, QColor(224, 224, 232), fonts.label(), QFont.Weight.Medium, 0.14, "center")


def _hairline(p: QPainter, x1: float, y: float, x2: float, alpha: int = 38):
    """Uçlarda yumuşakça eriyen narin 1px ayırıcı."""
    p.save()
    g = QLinearGradient(x1, y, x2, y)
    g.setColorAt(0.0, QColor(255, 255, 255, 0))
    g.setColorAt(0.18, QColor(255, 255, 255, alpha))
    g.setColorAt(0.82, QColor(255, 255, 255, alpha))
    g.setColorAt(1.0, QColor(255, 255, 255, 0))
    p.setPen(QPen(g, 1.0))
    p.drawLine(QPointF(x1, y), QPointF(x2, y))
    p.restore()


def _apple_window(p: QPainter, img: QImage, r: QRectF, radius: float = 16.0):
    """Pencereyi derin siyah üstünde yumuşak gölge + 1px cam çerçeve + narin üst kenar ışığıyla süzülerek çizer."""
    import brand

    brand.window_shot(p, img, r, radius)
    p.save()
    g = QLinearGradient(r.left() + radius, r.top(), r.right() - radius, r.top())
    g.setColorAt(0.0, QColor(255, 255, 255, 0))
    g.setColorAt(0.30, QColor(255, 255, 255, 58))
    g.setColorAt(0.70, QColor(255, 255, 255, 58))
    g.setColorAt(1.0, QColor(255, 255, 255, 0))
    p.setPen(QPen(g, 1.1))
    p.drawLine(QPointF(r.left() + radius, r.top() + 0.6), QPointF(r.right() - radius, r.top() + 0.6))
    p.restore()


def cover():
    """itch kapak (630×500): nefes alan Apple estetiği, üstte cam hap, ortada logo, altta dingin ufuk."""
    import brand
    from amara import VERSION

    W, H = 630, 500
    img = brand.horizon(W, H, cx=W * 0.5, top=336, R=W * 1.08, logical=1.05, heat=0.90, boost=0.26, light_at=-36)
    p = _painter(img)
    brand.dust(p, QRectF(36, 20, W - 72, 290), 14, 0.95, seed=7)
    _glass_pill(p, "FREE & OPEN SOURCE", W / 2, 62, px=10.5, pad_x=15, pad_y=6.5)
    brand.wordmark(p, W / 2, 180, 66, "center")
    brand.text(p, "Offline AI & media studio.", W / 2, 276, 16.0, SUBTLE, align="center")
    brand.text(p, "Windows · Linux", 34, H - 26, 12.0, SOFT_DIM, align="left")
    brand.text(p, f"GPL-3.0 · v{VERSION.rsplit('.', 1)[0]}", W - 34, H - 26, 12.0, SOFT_DIM, align="right")
    p.end()
    img.save(str(OUT / "itch_cover.png"))


def banner():
    """itch afişi (960×330): solda ferah tipografi, sağda dingin yükselen gezegen kenarı."""
    import brand

    W, H = 960, 330
    img = brand.horizon(W, H, cx=W * 0.87, top=156, R=650, logical=1.05, heat=0.88, boost=0.25, light_at=-205)
    p = _painter(img)
    brand.dust(p, QRectF(390, 20, 520, 165), 10, 0.95, seed=3)
    brand.wordmark(p, 68, 146, 70, "left")
    brand.text(p, "27 offline tools for video, audio, image & AI.", 70, 234, 15.0, SUBTLE, align="left")
    _hairline(p, 70, 255, 360, alpha=34)
    brand.text(p, "Free & Open Source  ·  GPL-3.0  ·  Windows & Linux", 70, 282, 12.2, SOFT_DIM, align="left")
    p.end()
    img.save(str(OUT / "itch_banner.png"))


def background():
    """itch sayfa arka planı (1920×1300): metinleri hiç yormayan derin siyah + altta yumuşak ufuk."""
    import brand

    W, H = 1920, 1300
    img = brand.horizon(W, H, cx=W * 0.5, top=910, R=W * 0.98, logical=1.7, heat=0.76, boost=0.19, light_at=150)
    p = _painter(img)
    brand.dust(p, QRectF(0, 0, W, 860), 48, 1.25, seed=11)
    p.end()
    img.convertToFormat(QImage.Format.Format_RGB32).save(str(OUT / "itch_background.png"))


def devlog():
    """Devlog / v3.0.0 duyuru kapağı (1280×720)."""
    import brand
    from amara import VERSION, fonts

    W, H = 1280, 720
    img = brand.horizon(W, H, cx=W * 0.5, top=482, R=W * 0.92, logical=1.35, heat=0.88, boost=0.25, light_at=-55)
    p = _painter(img)
    brand.dust(p, QRectF(60, 40, W - 120, 410), 22, 1.15, seed=19)
    brand.wordmark(p, 68, 92, 28, "left")
    _glass_pill(p, f"v{VERSION}  ·  GPL-3.0", W - 68, 86, px=11.5, pad_x=16, pad_y=7, align="right")
    brand.text(p, "Free & Open Source.", W / 2, 306, 98, brand.IVORY, fonts.display(),
               QFont.Weight.Normal, 0.01, "center")
    brand.text(p, "All 27 offline media & AI tools unlocked — Windows and Linux.", W / 2, 372, 21, SUBTLE,
               align="center")
    p.end()
    img.save(str(OUT / "devlog_cover.png"))


def logo():
    """Saydam zeminde sözcük logosu (fildişi), koyu zeminlerde kullanmak için."""
    import brand

    img = QImage(1800, 560, QImage.Format.Format_ARGB32_Premultiplied)
    img.fill(Qt.GlobalColor.transparent)
    p = _painter(img)
    brand.wordmark(p, 900, 330, 240, "center")
    p.end()
    img.save(str(OUT / "logo.png"))


def gallery():
    """Apple vitrini tarzı 1600×1000 itch.io galeri kartları → marketing/itch_gallery/."""
    import brand
    from amara import fonts

    GALLERY.mkdir(parents=True, exist_ok=True)
    W, H = 1600, 1000
    win_w, win_h = 1216, 760  # 1440×900 ile birebir aynı 16:10 oranı
    win_x = (W - win_w) / 2
    win_y = 200

    for idx, (out_name, shot_name, headline, subtitle) in enumerate(GALLERY_CARDS):
        shot_path = SHOTS / shot_name
        if not shot_path.is_file():
            print("skip (missing screenshot):", shot_name)
            continue
        light_shift = (-110, 90, -70, 120, -90, 75)[idx % 6]
        img = brand.horizon(W, H, cx=W * 0.5, top=H * 0.80, R=W * 0.92, logical=1.45,
                            heat=0.72, boost=0.18, light_at=light_shift)
        p = _painter(img)
        brand.dust(p, QRectF(80, 24, W - 160, 220), 14, 1.0, seed=50 + idx * 7)
        brand.text(p, headline, W / 2, 102, 54, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.01, "center")
        brand.text(p, subtitle, W / 2, 146, 19.5, SUBTLE, align="center")
        shot = QImage(str(shot_path))
        _apple_window(p, shot, QRectF(win_x, win_y, win_w, win_h), radius=16.0)
        p.end()
        img.convertToFormat(QImage.Format.Format_RGB32).save(str(GALLERY / out_name), "PNG")
        print("ok: gallery/", out_name)


def main():
    app = QApplication.instance() or QApplication(sys.argv[:1])  # noqa: F841
    from amara import fonts

    fonts.init()
    OUT.mkdir(parents=True, exist_ok=True)
    for fn in (cover, banner, background, devlog, logo, gallery):
        fn()
        print("ok:", fn.__name__)


if __name__ == "__main__":
    main()
