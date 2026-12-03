"""Marka çizim parçaları (2.1, Ufuk): gerçek ufuk ışığı, toz zerreleri, sözcük logosu. Mağaza görselleri ve simge
bunları kullanır; ışık uygulamanın kendi modelinden (amara.widgets.ufuk.shade) gelir, uygulamayla birebir aynıdır."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402
from PySide6.QtCore import QPointF, QRectF, Qt  # noqa: E402
from PySide6.QtGui import QColor, QFont, QImage, QPainter, QPainterPath, QRadialGradient  # noqa: E402

IVORY = QColor(247, 244, 238)
MUTED = QColor(150, 150, 158)


def horizon(W: int, H: int, cx: float, top: float, R: float, logical: float = 1.0, heat: float = 1.0,
            boost: float = 0.35, light_at: float = 0.0, grain: bool = True) -> QImage:
    """Derin siyah zemin + (cx, top+R) merkezli, R yarıçaplı kürenin ışıklı kenarı. logical: px başına mantıksal px
    (bant kalınlığı ölçeği; 1 = uygulamadaki gibi). light_at: ışığın tepeden sapması (px, + sağ)."""
    from amara.widgets import ufuk

    y, x = np.mgrid[0:H, 0:W].astype(np.float32) + 0.5
    cy = top + R
    dx, dy = x - cx, y - cy
    d = (np.hypot(dx, dy) - R) / logical
    s = (np.arctan2(dx, -dy) * R - light_at) / logical
    light = ufuk.shade(d, -s, heat, boost, False, 1.0)
    inside = (d < 0)[..., None]
    body = 0.004 + (np.exp(np.minimum(d, 0) / 70.0) * 0.035)[..., None] * np.array([0.9, 0.95, 1.0], np.float32)
    vig = np.exp(-((x - cx) ** 2 + (y - top) ** 2) / (2 * (0.6 * max(W, H)) ** 2))
    bg = (0.005 + 0.016 * vig)[..., None] * np.ones(3, np.float32)
    rgb = np.where(inside, body, bg) + light
    if grain:
        rgb = rgb + np.random.default_rng(3).standard_normal((H, W, 1)).astype(np.float32) * 0.006 * inside
    a8 = np.ascontiguousarray((np.clip(rgb, 0, 1) * 255).astype(np.uint8))
    return QImage(a8.data, W, H, W * 3, QImage.Format.Format_RGB888).copy().convertToFormat(QImage.Format.Format_ARGB32)


def dust(p: QPainter, rect: QRectF, n: int, scale: float = 1.0, seed: int = 5):
    rng = np.random.default_rng(seed)
    p.save()
    p.setPen(Qt.PenStyle.NoPen)
    for _ in range(n):
        x = rect.left() + rng.uniform(0, 1) * rect.width()
        y = rect.top() + rng.uniform(0, 1) * rect.height()
        z = rng.uniform(0, 1)
        r = (0.6 + 2.4 * z * z) * scale
        g = QRadialGradient(QPointF(x, y), r * 2.4)
        g.setColorAt(0, QColor(255, 255, 255, int(40 + 90 * (1 - z * 0.6))))
        g.setColorAt(1, QColor(255, 255, 255, 0))
        p.setBrush(g)
        p.drawEllipse(QPointF(x, y), r * 2.4, r * 2.4)
    p.restore()


def _font(family: str, px: float, weight=QFont.Weight.Normal, spacing_em: float = 0.0) -> QFont:
    f = QFont(family)
    f.setPixelSize(max(1, int(round(px))))
    f.setWeight(weight)
    if spacing_em:
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, px * spacing_em)
    f.setHintingPreference(QFont.HintingPreference.PreferNoHinting)
    return f


def text(p: QPainter, s: str, x: float, y: float, px: float, color: QColor = IVORY, family: str | None = None,
         weight=QFont.Weight.Normal, spacing_em: float = 0.0, align: str = "left") -> QRectF:
    """y: yazının taban çizgisi. align: left | center | right. Çizilen kutuyu döndürür."""
    from amara import fonts

    f = _font(family or fonts.label(), px, weight, spacing_em)
    path = QPainterPath()
    path.addText(0, 0, f, s)
    path.setFillRule(Qt.FillRule.WindingFill)        # harfin üst üste binen parçaları delik gibi boyanmasın (A, H)
    br = path.boundingRect()
    w = br.width() - (px * spacing_em if spacing_em else 0)       # son harften sonraki aralık sayılmasın
    ox = x - br.left() if align == "left" else (x - w / 2 - br.left() if align == "center" else x - w - br.left())
    path.translate(ox, y)
    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(color)
    p.drawPath(path)
    p.restore()
    return path.boundingRect()


def window_shot(p: QPainter, img: QImage, r: QRectF, radius: float = 14.0, src: QRectF | None = None):
    """Uygulama ekran görüntüsünü siyah zeminde süzülen pencere gibi çizer: yumuşak gölge, yuvarlak köşe, ince kenar."""
    from PySide6.QtGui import QPen

    p.save()
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
    for i, al in enumerate((60, 38, 22, 12)):
        d = 6 + i * 10
        sh = QPainterPath()
        sh.addRoundedRect(r.adjusted(-d * 0.6, -d * 0.2, d * 0.6, d * 1.1), radius + d, radius + d)
        p.fillPath(sh, QColor(0, 0, 0, al))
    clip = QPainterPath()
    clip.addRoundedRect(r, radius, radius)
    p.setClipPath(clip)
    p.drawImage(r, img, src or QRectF(img.rect()))
    p.setClipping(False)
    p.setPen(QPen(QColor(255, 255, 255, 30), 1.2))
    p.setBrush(Qt.BrushStyle.NoBrush)
    p.drawRoundedRect(r, radius, radius)
    p.restore()


def wordmark(p: QPainter, x: float, y: float, size: float, align: str = "left", color: QColor = IVORY,
             suite: bool = True) -> QRectF:
    """'AMARA' (ince Didone, hafif aralıklı) ve altında geniş aralıklı 'SUITE'. size: AMARA'nın büyük harf boyu (px).
    y: AMARA'nın taban çizgisi."""
    from amara import fonts

    r = text(p, "AMARA", x, y, size * 1.40, color, fonts.display(), QFont.Weight.Normal, 0.035, align)
    if suite:
        sx = r.left() if align == "left" else (r.center().x() if align == "center" else r.right())
        sub = QColor(color)
        sub.setAlphaF(0.78)
        text(p, "SUITE", sx + (size * 0.03 if align == "left" else 0), y + size * 0.62, size * 0.235, sub,
             fonts.label(), QFont.Weight.Normal, 0.62, align)
    return r
