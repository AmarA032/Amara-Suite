"""Amara Suite simgesi (2.1, Ufuk): derin siyah karede ışıkla yanan bir gezegen ufku.

Işık uygulamanın kendi Ufuk modeliyle (amara.widgets.ufuk.shade) çizilir: ortası beyaz-sıcak, bir ucu turuncu öbür
ucu mavi; kürenin içi derin siyah ve hafif tanecikli, üstte birkaç toz zerresi. Her boyut ayrı çizilir: küçük
boyutlar 4 kat büyük çizilip küçültülür ve ışık bandı orantılı kalınlaşır (16 px'de de ufuk okunur).

    python tools/make_icon.py            -> assets/app_icon.ico + assets/app_icon.png (1024)
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
from PySide6.QtCore import QPointF, QRectF, Qt  # noqa: E402
from PySide6.QtGui import QColor, QGuiApplication, QImage, QPainter, QPainterPath, QPen, QRadialGradient  # noqa: E402

SIZES = [256, 128, 64, 48, 40, 32, 24, 20, 16]
TOP, RAD = 0.56, 0.70          # ufkun tepesi (yükseklik oranı), kürenin yarıçapı (genişlik oranı)
CORNER = 0.225                 # yuvarlak kare köşesi


def _logical(target: int) -> float:
    """Simge boyutuna göre ışığın 'mantıksal' tuvali: büyükte 512 (uygulamadaki oran), küçükte daha dar → bant kalın."""
    return 512.0 if target >= 128 else float(np.interp(target, [16, 32, 64, 128], [210, 270, 380, 512]))


def scene(S: int, target: int) -> QImage:
    from amara.widgets import ufuk

    k = S / _logical(target)
    y, x = np.mgrid[0:S, 0:S].astype(np.float32) + 0.5
    R = RAD * S
    cx, cy = S * 0.5, TOP * S + R
    dx, dy = x - cx, y - cy
    d = (np.hypot(dx, dy) - R) / k                       # kenara uzaklık (dışarı +), mantıksal px
    s = np.arctan2(dx, -dy) * R / k                      # ışığın merkezine kenar boyunca uzaklık
    light = ufuk.shade(d, -s, 1.0, 0.35, False, 1.0)     # sol turuncu, sağ mavi (uygulamadaki gibi)
    inside = (d < 0)[..., None]
    body = 0.004 + (np.exp(np.minimum(d, 0) / 60.0) * 0.035)[..., None] * np.array([0.9, 0.95, 1.0], np.float32)
    vig = np.exp(-((x - cx) ** 2 + (y - TOP * S) ** 2) / (2 * (0.55 * S) ** 2))
    bg = (0.006 + 0.018 * vig)[..., None] * np.ones(3, np.float32)
    rgb = np.where(inside, body, bg) + light
    if target >= 64:                                     # kürenin içinde çok hafif tanecik (düşük ISO)
        rgb = rgb + np.random.default_rng(3).standard_normal((S, S, 1)).astype(np.float32) * 0.006 * inside
    a8 = np.ascontiguousarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    return QImage(a8.data, S, S, S * 3, QImage.Format.Format_RGB888).copy()


def _dust(p: QPainter, S: int, n=10, seed=5):
    rng = np.random.default_rng(seed)
    p.setPen(Qt.PenStyle.NoPen)
    for _ in range(n):
        x, y = rng.uniform(0.12, 0.88) * S, rng.uniform(0.10, 0.48) * S
        r = rng.uniform(0.6, 1.8) * S / 512
        g = QRadialGradient(QPointF(x, y), r * 2.4)
        g.setColorAt(0, QColor(255, 255, 255, int(rng.uniform(40, 120))))
        g.setColorAt(1, QColor(255, 255, 255, 0))
        p.setBrush(g)
        p.drawEllipse(QPointF(x, y), r * 2.4, r * 2.4)


def render(size: int) -> QImage:
    S = size if size >= 128 else min(1024, size * 4)
    img = scene(S, size)
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    if size >= 64:
        _dust(p, S)
    p.end()
    out = QImage(S, S, QImage.Format.Format_ARGB32_Premultiplied)
    out.fill(Qt.GlobalColor.transparent)
    p = QPainter(out)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    path = QPainterPath()
    path.addRoundedRect(QRectF(0, 0, S, S), S * CORNER, S * CORNER)
    p.setClipPath(path)
    p.drawImage(0, 0, img)
    p.setClipping(False)
    if size >= 32:                                       # cam kenarı: çok ince açık çizgi
        p.setPen(QPen(QColor(255, 255, 255, 34), max(1.0, S / 400)))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawRoundedRect(QRectF(0.5, 0.5, S - 1, S - 1), S * CORNER, S * CORNER)
    p.end()
    if S != size:
        out = out.scaled(size, size, Qt.AspectRatioMode.IgnoreAspectRatio, Qt.TransformationMode.SmoothTransformation)
    return out


def main(out_dir: Path):
    app = QGuiApplication.instance() or QGuiApplication(sys.argv[:1])  # noqa: F841
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp = ROOT / "build" / "icon_parts"
    tmp.mkdir(parents=True, exist_ok=True)
    paths = []
    for s in SIZES:
        path = tmp / f"icon_{s}.png"
        render(s).save(str(path))
        paths.append(path)
    big = render(1024)
    big.save(str(out_dir / "app_icon.png"))
    from PIL import Image

    imgs = [Image.open(p).convert("RGBA") for p in paths]
    imgs[0].save(out_dir / "app_icon.ico", format="ICO", sizes=[(s, s) for s in SIZES], append_images=imgs[1:])
    strip = QImage(1024 + 40 + sum(SIZES) + 10 * len(SIZES), 1064, QImage.Format.Format_ARGB32)  # önizleme şeridi
    strip.fill(QColor("#2a2a2e"))
    sp = QPainter(strip)
    sp.drawImage(20, 20, big)
    x = 1064
    for s, path in zip(SIZES, paths):
        sp.drawImage(x, 1044 - s, QImage(str(path)))
        x += s + 10
    sp.end()
    strip.save(str(tmp / "preview.png"))
    print("ok:", out_dir / "app_icon.ico")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "assets")
