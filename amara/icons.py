"""Simgeler: Lucide (ISC lisansı, assets/icons). Yazı karakteri simgeleri (✂ ⚙ ◇ « ↶ ...) fonttan fonta farklı
çiziliyor, kalınlıkları tutmuyordu; bunlar tek elden çıkma, aynı çizgi kalınlığında SVG'ler.

- Her simge temanın renginde çizilir (SVG'deki currentColor değiştirilir), sonuç önbellekte tutulur.
- apply() ile butona takılan simgeler kaydedilir; tema değişince refresh() hepsini yeni renkle yeniler.
"""
import weakref

from PySide6.QtCore import QByteArray, QRectF, QSize, Qt
from PySide6.QtGui import QColor, QIcon, QPainter, QPixmap

from . import theme
from .paths import resource

_svg: dict[str, bytes] = {}
_pm: dict[tuple, QPixmap] = {}
_applied: "weakref.WeakKeyDictionary" = weakref.WeakKeyDictionary()


def exists(name: str) -> bool:
    return bool(name) and name.isascii() and resource("assets", "icons", f"{name}.svg").is_file()


def _data(name: str) -> bytes:
    if name not in _svg:
        try:
            _svg[name] = resource("assets", "icons", f"{name}.svg").read_bytes()
        except OSError:
            _svg[name] = b""
    return _svg[name]


def color(role: str) -> str:
    th = theme.current()
    if role.startswith("#"):
        return role
    return {"text": th["text"], "muted": th["muted"], "accent": th["accent"], "accent2": th["accent2"],
            "on_accent": th.get("on_accent", "#ffffff"), "danger": theme.DANGER, "success": theme.SUCCESS,
            "warning": theme.WARNING}.get(role, th["text"])


def pixmap(name: str, size: int = 16, col: str = "text", dpr: float = 2.0, alpha: float = 1.0,
           stroke: float = 2.0) -> QPixmap:
    """İstenen renkte, keskin (yüksek DPI) simge. Bulunamazsa boş (saydam) pixmap."""
    c = QColor(color(col))
    c.setAlphaF(c.alphaF() * alpha)
    key = (name, size, c.name(QColor.NameFormat.HexArgb), dpr, stroke)
    if key in _pm:
        return _pm[key]
    pm = QPixmap(int(size * dpr), int(size * dpr))
    pm.setDevicePixelRatio(dpr)
    pm.fill(Qt.GlobalColor.transparent)
    data = _data(name)
    if data:
        from PySide6.QtSvg import QSvgRenderer

        svg = data.replace(b"currentColor", QColor(c.red(), c.green(), c.blue()).name().encode())
        if stroke != 2.0:
            svg = svg.replace(b'stroke-width="2"', f'stroke-width="{stroke:g}"'.encode())
        r = QSvgRenderer(QByteArray(svg))
        p = QPainter(pm)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setOpacity(c.alphaF())
        r.render(p, QRectF(0, 0, size, size))
        p.end()
    _pm[key] = pm
    return pm


def icon(name: str, size: int = 16, col: str = "text") -> QIcon:
    ic = QIcon()
    ic.addPixmap(pixmap(name, size, col), QIcon.Mode.Normal)
    ic.addPixmap(pixmap(name, size, col, alpha=0.35), QIcon.Mode.Disabled)
    return ic


def apply(widget, name: str, size: int = 16, col: str = "text"):
    """Butona (ya da setIcon'u olan herhangi bir widget'a) simge takar; tema değişince kendiliğinden yenilenir."""
    if not exists(name):
        return widget
    _applied[widget] = (name, size, col)
    widget.setIcon(icon(name, size, col))
    widget.setIconSize(QSize(size, size))
    return widget


def refresh():
    """Tema değişti: önbelleği boşalt, takılı simgeleri yeni renkle çiz."""
    _pm.clear()
    for w, (name, size, col) in list(_applied.items()):
        try:
            w.setIcon(icon(name, size, col))
        except RuntimeError:     # widget silinmiş
            pass
