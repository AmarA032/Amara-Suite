"""Araç sayfalarının boş hâlindeki canlı gösteriler: aracın işini kodla çizilen kısa bir döngüyle gösterir.

- Dışarıdan resim/video yok: ortak "kartpostal" sahnesi temanın renkleriyle çizilip önbelleklenir.
- Yalnız görünürken + animasyonlar açıkken + pencere küçültülmemişken oynar; değilse tek temsilî kare (still_t).
- Tıklamaları geçirir (bırakma alanı tıklanınca dosya seçtirir).
Tasarım: docs/specs/2026-11-12-canli-araclar-design.md
"""
import math

from PySide6.QtCore import QElapsedTimer, QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import (QColor, QFont, QFontMetricsF, QImage, QLinearGradient, QPainter, QPainterPath, QPen,
                           QPolygonF, QRadialGradient)
from PySide6.QtWidgets import QWidget

from .. import fmt, fonts, theme
from ..i18n import RTL, i18n
from ..i18n import t as tr
from ..settings import settings

LEFT_V = Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignAbsolute   # gösteri bir resim:
RIGHT_V = Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignAbsolute  # Arapçada aynalanmaz

_scene_cache: dict = {}


def _mix(a, b, f: float) -> QColor:
    a, b = QColor(a), QColor(b)
    f = max(0.0, min(1.0, f))
    return QColor(round(a.red() + (b.red() - a.red()) * f), round(a.green() + (b.green() - a.green()) * f),
                  round(a.blue() + (b.blue() - a.blue()) * f))


def _qc(c, alpha: float = 1.0) -> QColor:
    q = QColor(c)
    q.setAlphaF(max(0.0, min(1.0, alpha)))
    return q


def _ease(x: float) -> float:
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def _tkey() -> tuple:
    th = theme.current()
    return th["accent"], th["accent2"], th["bg"], th["surface2"], th.get("dark", True)


def _dpr(p: QPainter) -> float:
    """Çizilen yüzeyin piksel oranı (125-200% ekran ölçeğinde önbellek resimleri net kalsın)."""
    d = p.device()
    return max(1.0, round(float(d.devicePixelRatioF()), 2)) if d is not None else 1.0


def _canvas(w: int, h: int, dpr: float) -> QImage:
    img = QImage(max(1, round(w * dpr)), max(1, round(h * dpr)), QImage.Format.Format_ARGB32_Premultiplied)
    img.setDevicePixelRatio(dpr)
    img.fill(0)
    return img


def scene(w: int, h: int, dpr: float = 1.0) -> QImage:
    """Temanın renkleriyle kartpostal sahne (gökyüzü, güneş, iki sıra dağ, çamlar, göl); boyut + tema + piksel
    oranı başına bir kez çizilir."""
    th = theme.current()
    w, h = max(1, int(w)), max(1, int(h))
    key = ("scene", w, h, dpr) + _tkey()
    img = _scene_cache.get(key)
    if img is not None:
        return img
    dark = th.get("dark", True)
    base = QColor(th["bg"]) if dark else QColor("#ffffff")
    acc = QColor(th["accent"])
    img = _canvas(w, h, dpr)
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    horizon = _mix(base, acc, 0.78) if dark else _mix(base, acc, 0.5)
    sky = QLinearGradient(0, 0, 0, h * 0.8)
    sky.setColorAt(0, _mix(base, th["accent2"], 0.16) if dark else _mix(base, acc, 0.08))
    sky.setColorAt(1, horizon)
    p.fillRect(0, 0, w, h, sky)
    p.setPen(Qt.PenStyle.NoPen)
    if dark:
        p.setBrush(_qc("#ffffff", 0.75))
        for i in range(16):
            p.drawRect(QRectF((i * 97 + 13) % w, (i * 53 + 5) % max(1, int(h * 0.4)), 1.3, 1.3))
    sun_c, r = QPointF(w * 0.68, h * 0.5), h * 0.14
    sun = QColor("#fff2d8")
    glow = QRadialGradient(sun_c, r * 3.2)
    glow.setColorAt(0, _qc(sun, 0.5))
    glow.setColorAt(1, _qc(sun, 0.0))
    p.setBrush(glow)
    p.drawEllipse(sun_c, r * 3.2, r * 3.2)
    p.setBrush(sun)
    p.drawEllipse(sun_c, r, r)
    far = _mix(base, acc, 0.42) if dark else _mix(acc, "#000000", 0.1)
    near = _mix(base, acc, 0.1) if dark else _mix(acc, "#000000", 0.6)
    for col, pts in ((far, [(0, .6), (.17, .4), (.32, .55), (.49, .34), (.66, .57), (.83, .43), (1, .58)]),
                     (near, [(0, .73), (.24, .65), (.5, .72), (.76, .67), (1, .72)])):
        p.setBrush(col)
        p.drawPolygon(QPolygonF([QPointF(x * w, y * h) for x, y in pts] + [QPointF(w, h * .81), QPointF(0, h * .81)]))
    for x, s in ((.05, 1.0), (.09, .75), (.13, .9), (.86, .85), (.9, 1.05), (.95, .7)):  # çam ağaçları
        bx, by, th_, tw = x * w, h * .79, h * .2 * s, h * .08 * s
        p.drawPolygon(QPolygonF([QPointF(bx, by - th_), QPointF(bx - tw / 2, by), QPointF(bx + tw / 2, by)]))
    lake = QLinearGradient(0, h * .8, 0, h)
    lake.setColorAt(0, _mix(horizon, near, 0.35))
    lake.setColorAt(1, _mix(horizon, near, 0.75))
    p.fillRect(QRectF(0, h * .8, w, h * .2 + 1), lake)
    p.setBrush(_qc(sun, 0.75))
    for i, k in enumerate((1.5, 1.1, .75, .45)):                # suda güneşin yansıması
        p.drawRoundedRect(QRectF(sun_c.x() - r * k, h * (.835 + i * .045), r * 2 * k, max(1.0, h * .016)), 1, 1)
    p.end()
    return _put(key, img)


def pixelated(w: int, h: int, dpr: float = 1.0) -> QImage:
    """Sahnenin 1/10 çözünürlüğe düşürülmüş, iri pikselli hâli ("önce")."""
    w, h = max(1, int(w)), max(1, int(h))
    key = ("px", w, h, dpr) + _tkey()
    img = _scene_cache.get(key)
    if img is None:
        small = scene(w, h).scaled(max(1, w // 10), max(1, h // 10), Qt.AspectRatioMode.IgnoreAspectRatio,
                                   Qt.TransformationMode.SmoothTransformation)
        img = small.scaled(max(1, round(w * dpr)), max(1, round(h * dpr)), Qt.AspectRatioMode.IgnoreAspectRatio,
                           Qt.TransformationMode.FastTransformation)
        img.setDevicePixelRatio(dpr)
        _put(key, img)
    return img


def _round_clip(p: QPainter, w: float, h: float, r: float = 10.0) -> QPainterPath:
    path = QPainterPath()
    path.addRoundedRect(QRectF(0, 0, w, h), r, r)
    p.setClipPath(path)
    return path


def _put(key, img: QImage) -> QImage:
    if len(_scene_cache) > 40:
        _scene_cache.clear()
    _scene_cache[key] = img
    return img


def checker(w: int, h: int, dpr: float = 1.0) -> QImage:
    """Saydamlığı anlatan damalı zemin (tema başına önbellekli)."""
    th = theme.current()
    dark = th.get("dark", True)
    w, h = max(1, int(w)), max(1, int(h))
    key = ("chk", w, h, dpr) + _tkey()
    img = _scene_cache.get(key)
    if img is not None:
        return img
    img = _canvas(w, h, dpr)
    q = QPainter(img)
    q.fillRect(0, 0, w, h, _mix(th["surface2"], "#ffffff", 0.07) if dark else QColor("#ffffff"))
    b = _mix(th["surface2"], "#ffffff", 0.16) if dark else QColor("#e2e2e2")
    c = 10
    for yy in range(0, h, c):
        for xx in range(0, w, c):
            if (xx // c + yy // c) % 2:
                q.fillRect(xx, yy, c, c, b)
    q.end()
    return _put(key, img)


def _phase(t: float, period: float) -> float:
    return (t % period) / period


def _seg(ph: float, a: float, b: float) -> float:
    """ph, a'dan b'ye giderken 0→1 (yumuşak); öncesi 0, sonrası 1."""
    return _ease((ph - a) / (b - a))


def _font(px: float, bold: bool = False) -> QFont:
    f = fonts.make(theme.current().get("f_body", "Segoe UI"), 9,
                   QFont.Weight.DemiBold if bold else QFont.Weight.Normal)
    f.setPixelSize(max(6, int(px)))
    return f


def _text(p: QPainter, rect: QRectF, text: str, px: float, col, bold=False, align=Qt.AlignmentFlag.AlignCenter,
          alpha: float = 1.0):
    p.setFont(_font(px, bold))
    p.setPen(_qc(col, alpha))
    p.drawText(rect, align, text)
    p.setPen(Qt.PenStyle.NoPen)


def _panel(p: QPainter, w: float, h: float) -> dict:
    """Gösterinin zemini: temaya göre hafif tonlu yuvarlak kart; sonrası bu şekle kırpılır."""
    th = theme.current()
    path = _round_clip(p, w, h)
    p.fillPath(path, _mix(th["surface2"], th["accent"], 0.07))
    p.setPen(Qt.PenStyle.NoPen)
    return th


def _play(p: QPainter, c: QPointF, r: float):
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(_qc("#000000", 0.45))
    p.drawEllipse(c, r, r)
    p.setBrush(QColor("#ffffff"))
    k = r * 0.45
    p.drawPolygon(QPolygonF([QPointF(c.x() - k * 0.7, c.y() - k), QPointF(c.x() - k * 0.7, c.y() + k),
                             QPointF(c.x() + k * 1.1, c.y())]))


def _thumb(p: QPainter, rect: QRectF, radius: float = 6.0, src: QRectF | None = None, w: float = 0, h: float = 0):
    """Sahneden bir kesit, yuvarlak köşeli küçük resim olarak."""
    path = QPainterPath()
    path.addRoundedRect(rect, radius, radius)
    p.save()
    p.setClipPath(path, Qt.ClipOperation.IntersectClip)
    if src is None:
        p.drawImage(rect, scene(int(rect.width()), int(rect.height()), _dpr(p)))
    else:
        d = _dpr(p)                     # kaynak dikdörtgeni resmin fiziksel pikselinde verilir
        p.drawImage(rect, scene(int(w), int(h), d), QRectF(src.x() * d, src.y() * d, src.width() * d, src.height() * d))
    p.restore()


def _check(p: QPainter, c: QPointF, r: float, col):
    p.setPen(Qt.PenStyle.NoPen)
    p.setBrush(QColor(col))
    p.drawEllipse(c, r, r)
    p.setPen(QPen(QColor("#ffffff"), max(1.2, r * 0.28), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap,
                  Qt.PenJoinStyle.RoundJoin))
    p.drawPolyline([QPointF(c.x() - r * .45, c.y()), QPointF(c.x() - r * .1, c.y() + r * .38),
                    QPointF(c.x() + r * .48, c.y() - r * .35)])
    p.setPen(Qt.PenStyle.NoPen)


def _badge(p: QPainter, c: QPointF, text: str, sx: float, th: dict, wd: float = 50.0, ht: float = 20.0):
    """Biçim rozeti (MP4, WEBP...); sx yatay ölçek (dönme efekti için)."""
    p.save()
    p.translate(c)
    p.scale(max(0.02, sx), 1.0)
    p.setBrush(QColor(th["accent"]))
    p.drawRoundedRect(QRectF(-wd / 2, -ht / 2, wd, ht), ht / 2, ht / 2)
    _text(p, QRectF(-wd / 2, -ht / 2, wd, ht), text, ht * 0.55, th.get("on_accent", "#ffffff"), True)
    p.restore()


# =========================================================================== taban
class Demo(QWidget):
    """Kısa döngü gösterisi. Alt sınıf draw(p, w, h, t) yazar; t saniye (döngü alt sınıfın işi)."""
    W, H = 240, 120
    still_t = 1.5

    def __init__(self):
        super().__init__()
        self.setFixedSize(self.W, self.H)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        from .. import frames

        frames.bind(self._timer, 33)
        settings.changed.connect(self._on_setting)

    # ---------------------------------------------------------------- oynatma kuralı
    def _on_setting(self, key):
        if key in ("animations", "theme", "uwu"):
            self.sync()
            self.update()

    def _may_animate(self) -> bool:
        win = self.window()
        return self.isVisible() and bool(settings.get("animations")) and not (win is not None and win.isMinimized())

    def sync(self):
        on = self._may_animate()
        if on and not self._timer.isActive():
            self._clock.restart()
            self._timer.start()
        elif not on and self._timer.isActive():
            self._timer.stop()
            self.update()

    # Pencere küçültülünce Qt alt widget'lara kendiliğinden gizlenme, geri açılınca gösterilme olayı yollar:
    # sayfa değişimi, dosya yükleme ve küçült/geri aç hepsi bu iki olaydan geçer (demos_test bunu sınar).
    def showEvent(self, e):
        super().showEvent(e)
        self.sync()

    def hideEvent(self, e):
        super().hideEvent(e)
        self._timer.stop()

    def _tick(self):
        win = self.window()
        if win is not None and win.isMinimized():
            self._timer.stop()
            return
        self._t += min(0.1, self._clock.restart() / 1000.0)
        self.update()

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setLayoutDirection(Qt.LayoutDirection.LeftToRight)   # çizici yönü uygulamadan gelir; Arapçada "MB 31.0" olmasın
        self.draw(p, float(self.width()), float(self.height()), self._t if self._timer.isActive() else self.still_t)

    def draw(self, p: QPainter, w: float, h: float, t: float):
        raise NotImplementedError


# =========================================================================== gösteriler
class UpscaleDemo(Demo):
    """Ayraç gidip gelir: solu pikselli (önce), sağı net (sonra)."""
    still_t = 0.9

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        _round_clip(p, w, h)
        r = QRectF(0, 0, w, h)
        p.drawImage(r, pixelated(w, h, _dpr(p)))
        x = w * (0.5 + 0.32 * math.sin(t * 1.15))
        p.save()
        p.setClipRect(QRectF(x, 0, w - x, h), Qt.ClipOperation.IntersectClip)
        p.drawImage(r, scene(w, h, _dpr(p)))
        p.restore()
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(_qc("#000000", 0.28))                       # gölge: açık gökyüzünde de seçilsin
        p.drawRect(QRectF(x - 2, 0, 4, h))
        p.drawEllipse(QPointF(x, h / 2), 9.5, 9.5)
        p.setBrush(QColor("#ffffff"))
        p.drawRect(QRectF(x - 1, 0, 2, h))
        p.drawEllipse(QPointF(x, h / 2), 8, 8)
        p.setBrush(QColor("#22242a"))
        for s in (-1, 1):
            p.drawPolygon(QPolygonF([QPointF(x + 4.5 * s, h / 2), QPointF(x + 1 * s, h / 2 - 3.2),
                                     QPointF(x + 1 * s, h / 2 + 3.2)]))


def _person(p: QPainter, cx: float, h: float, th: dict):
    """Arka plan silicinin öznesi: baş + omuz silueti (temanın yazı renginde, hep yerinde kalır)."""
    path = QPainterPath()
    path.addEllipse(QPointF(cx, h * .4), h * .15, h * .15)
    body = QPainterPath()
    body.addRoundedRect(QRectF(cx - h * .33, h * .62, h * .66, h * .6), h * .26, h * .26)
    path = path.united(body)
    g = QLinearGradient(0, h * .25, 0, h)
    g.setColorAt(0, QColor(th["text"]))
    g.setColorAt(1, _mix(th["text"], th["accent"], 0.3))
    p.setPen(QPen(_qc("#000000", 0.25), 1.5))
    p.setBrush(g)
    p.drawPath(path)
    p.setPen(Qt.PenStyle.NoPen)


class BgRemoveDemo(Demo):
    """Arka plan soldan sağa silinip damalı (saydam) zemine döner; kişi yerinde kalır."""
    still_t = 3.0

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = theme.current()
        _round_clip(p, w, h)
        r = QRectF(0, 0, w, h)
        ph = _phase(t, 5.5)
        wipe, back = _seg(ph, .16, .46), _seg(ph, .86, 1.0)
        p.drawImage(r, checker(w, h, _dpr(p)))
        xw = w * wipe
        if xw < w:
            p.save()
            p.setClipRect(QRectF(xw, 0, w - xw + 1, h), Qt.ClipOperation.IntersectClip)
            p.drawImage(r, scene(w, h, _dpr(p)))
            p.restore()
        if back > 0:
            p.setOpacity(back)
            p.drawImage(r, scene(w, h, _dpr(p)))
            p.setOpacity(1.0)
        if 0 < wipe < 1:                                         # silgi çizgisi
            g = QLinearGradient(xw - 16, 0, xw, 0)
            g.setColorAt(0, _qc(th["accent"], 0.0))
            g.setColorAt(1, _qc(th["accent"], 0.55))
            p.fillRect(QRectF(xw - 16, 0, 16, h), g)
            p.fillRect(QRectF(xw - 1, 0, 2, h), _qc("#ffffff", 0.9))
        _person(p, w * .34, h, th)


class VocalsDemo(Demo):
    """Tek dalga ilerler, sağda ikiye ayrılır: üstte vokal, altta müzik."""
    still_t = 2.5

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        open_ = _seg(ph, .06, .28) * (1 - _seg(ph, .86, 1.0))
        g, mid, xs = h * .21 * open_, h / 2, w * .3
        va, mu = QColor(th["accent"]), QColor(th["accent2"] if th.get("dark", True) else th["muted"])
        for x in range(8, int(w) - 6, 4):
            u = _ease((x - xs) / (w * .22))
            av = h * .12 * (.25 + .75 * abs(math.sin(x * .05 - t * 2.4)) * (.55 + .45 * math.sin(x * .017 + t * 1.1)))
            am = h * .1 * (.3 + .7 * abs(math.sin(x * .19 - t * 3.3)))
            cv, cm = mid - g * u, mid + g * u
            p.setBrush(_qc(mu, .85))
            p.drawRoundedRect(QRectF(x - 1.2, cm - am, 2.4, am * 2), 1.2, 1.2)
            p.setBrush(_qc(va, .9))
            p.drawRoundedRect(QRectF(x - 1.2, cv - av, 2.4, av * 2), 1.2, 1.2)
        if open_ > 0.05:
            lw = w * .5 - 10
            _text(p, QRectF(w - 10 - lw, 3, lw, 14), tr("demo.vocals"), 10.5, va, True, RIGHT_V, open_)
            _text(p, QRectF(w - 10 - lw, h - 17, lw, 14), tr("demo.music"), 10.5, mu, True, RIGHT_V, open_)


class CompressDemo(Demo):
    """Video küçülür, boyut sayarak düşer: 248 MB → 31 MB."""
    still_t = 3.9

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 5.5)
        k = _seg(ph, .14, .6) * (1 - _seg(ph, .9, 1.0))
        s = 1 - .14 * k
        tw, tht = w * .4 * s, h * .64 * s
        c = QPointF(w * .25, h * .5)
        _thumb(p, QRectF(c.x() - tw / 2, c.y() - tht / 2, tw, tht), 6, QRectF(w * .3, 0, w * .56, h), w, h)
        _play(p, c, 10 * s)
        mb = 248 - 217 * k
        x0 = w * .5
        cw = w - x0 - 14
        _text(p, QRectF(x0, h * .2, cw, 28), fmt.size(mb * 1048576), 21, th["text"], True, LEFT_V)
        track = QRectF(x0, h * .56, cw, 6)
        p.setBrush(_qc(th["text"], .12))
        p.drawRoundedRect(track, 3, 3)
        p.setBrush(QColor(th["accent"]))
        p.drawRoundedRect(QRectF(track.x(), track.y(), max(6.0, cw * mb / 248), 6), 3, 3)
        done = _seg(ph, .58, .66) * (1 - _seg(ph, .9, 1.0))
        if done > 0:
            _text(p, QRectF(x0, h * .66, cw, 18), "−87%", 12, th["accent"], True, LEFT_V, done)


class InterpolateDemo(Demo):
    """Aynı hareket: üstte kesik kesik (az kare), altta akıcı (ara kareler eklenmiş)."""
    still_t = 1.1

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        x0, x1 = 66.0, w - 16

        def pos(tt):
            return x0 + (x1 - x0) * (.5 - .5 * math.cos(tt * 1.5))

        for y, smooth, label_, col in ((h * .32, False, "30 fps", th["muted"]),
                                       (h * .7, True, "120 fps", th["accent"])):
            p.setPen(QPen(_qc(th["text"], .12), 3, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            p.drawLine(QPointF(x0, y), QPointF(x1, y))
            p.setPen(Qt.PenStyle.NoPen)
            _text(p, QRectF(10, y - 9, 52, 18), label_, 11, col, True, LEFT_V)
            if smooth:
                for k in (3, 2, 1):                              # hareket izi
                    p.setBrush(_qc(col, .1 + .1 * (3 - k)))
                    p.drawEllipse(QPointF(pos(t - k * .05), y), 7, 7)
                p.setBrush(QColor(col))
                p.drawEllipse(QPointF(pos(t), y), 7, 7)
            else:
                p.setBrush(QColor(th["text"]))
                p.drawEllipse(QPointF(pos(math.floor(t * 5) / 5), y), 7, 7)


class CutDemo(Demo):
    """Zaman çizgisinden bir parça işaretlenir, çıkar; kalanlar kayıp birleşir."""
    still_t = 2.0

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        mark, lift, close, back = _seg(ph, .06, .2), _seg(ph, .24, .42), _seg(ph, .42, .62), _seg(ph, .88, 1.0)
        if back > 0:
            lift, close = 0.0, 1 - back
        n, gap, x0 = 5, 4.0, 12.0
        sw = (w - 2 * x0 - gap * (n - 1)) / n
        y, sh = h * .38, h * .42
        p.setBrush(_qc(th["muted"], .55))                        # cetvel
        for i in range(int((w - 2 * x0) / 8) + 1):
            tall = i % 4 == 0
            p.drawRect(QRectF(x0 + i * 8, h * .17 + (0 if tall else 3), 1, 7 if tall else 4))
        src_w = w / n
        src_h = min(h, src_w * sh / max(1.0, sw))
        for i in range(n):
            x = x0 + i * (sw + gap)
            dy, op = 0.0, 1.0
            if i == 2:
                op = back if back > 0 else 1 - lift
                dy = -h * .3 * lift
            elif i > 2:
                x -= (sw + gap) * close
            if op <= 0.01:
                continue
            rr = QRectF(x, y + dy, sw, sh)
            p.save()
            p.setOpacity(op)
            _thumb(p, rr, 4, QRectF(i * src_w, max(0.0, h * .62 - src_h / 2), src_w, src_h), w, h)
            if i == 2 and mark > 0 and back == 0:
                p.setBrush(_qc(th["accent"], .3 * mark))
                p.setPen(QPen(_qc(th["accent"], mark), 2))
                p.drawRoundedRect(rr, 4, 4)
                p.setPen(Qt.PenStyle.NoPen)
            p.restore()
        cut = mark * (1 - lift) * (1 - back)
        if cut > 0.02:                                           # kesim çizgileri
            p.setPen(QPen(_qc(th["accent"], cut), 1.5, Qt.PenStyle.DashLine))
            for cx in (x0 + 2 * (sw + gap) - gap / 2, x0 + 3 * (sw + gap) - gap / 2):
                p.drawLine(QPointF(cx, y - 8), QPointF(cx, y + sh + 8))
            p.setPen(Qt.PenStyle.NoPen)


class SubtitlesDemo(Demo):
    """Video karesi; konuşma dalgası; altta kullanıcının dilinde altyazı yazılır."""
    still_t = 1.4

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        _round_clip(p, w, h)
        p.drawImage(QRectF(0, 0, w, h), scene(w, h, _dpr(p)))
        p.fillRect(QRectF(0, 0, w, h), _qc("#000000", .12))
        ph = _phase(t, 6.0)
        line = tr("demo.subs1") if ph < .5 else tr("demo.subs2")
        loc = (ph % .5) / .5
        talking = loc < .5
        box = QRectF(10, 10, 62, 22)
        p.setBrush(_qc("#000000", .4))
        p.drawRoundedRect(box, 11, 11)
        p.setBrush(_qc("#ffffff", .9))
        for i in range(9):
            a = (.2 + .8 * abs(math.sin(i * 1.3 + t * 7.0))) * (1.0 if talking else .25)
            bh = 3 + 11 * a
            p.drawRoundedRect(QRectF(box.x() + 10 + i * 5, box.center().y() - bh / 2, 2.2, bh), 1.1, 1.1)
        f = _font(12.5, True)
        fm = QFontMetricsF(f)
        full = fm.elidedText(line, Qt.TextElideMode.ElideRight, w - 40)
        pw = fm.horizontalAdvance(full) + 22
        pill = QRectF((w - pw) / 2, h - 36, pw, 25)
        p.setBrush(_qc("#000000", .66))
        p.drawRoundedRect(pill, 6, 6)
        shown = full[:round(len(full) * _ease(loc / .42))]
        p.setFont(f)
        p.setPen(QColor("#ffffff"))
        rtl = i18n.lang in RTL                   # altyazı satırı kendi dilinin yönünde (ünlem doğru uçta)
        side = Qt.AlignmentFlag.AlignRight if rtl else Qt.AlignmentFlag.AlignLeft
        p.setLayoutDirection(Qt.LayoutDirection.RightToLeft if rtl else Qt.LayoutDirection.LeftToRight)
        p.drawText(pill.adjusted(11, 0, -11, 0),
                   side | Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignAbsolute, shown)
        p.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        p.setPen(Qt.PenStyle.NoPen)


class GifDemo(Demo):
    """Film şeridinde kareler akar (her karede top bir adım ilerler), köşede döngü rozeti."""
    still_t = 1.0

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        dark = th.get("dark", True)
        band = QRectF(0, h * .2, w, h * .62)
        p.fillRect(band, _mix(th["bg"], "#000000", .3) if dark else QColor("#2b2729"))
        s = t * 26
        p.setBrush(_qc("#ffffff", .22))
        step = 12.0
        for k in range(int(w / step) + 2):                      # delikler
            x = k * step - s % step
            p.drawRoundedRect(QRectF(x, band.y() + 3, 6, 4), 1.2, 1.2)
            p.drawRoundedRect(QRectF(x, band.bottom() - 7, 6, 4), 1.2, 1.2)
        fh = band.height() - 20
        fw, gap = fh * 1.35, 8.0
        pitch = fw + gap
        first = math.floor(s / pitch)
        ball = _mix(th["accent"], "#ffffff", .3)
        for i in range(-1, int(w / pitch) + 2):
            nidx = first + i
            rr = QRectF(nidx * pitch - s + 6, band.y() + 10, fw, fh)
            _thumb(p, rr, 3)
            u = (nidx % 6) / 5.0
            p.setBrush(ball)
            p.drawEllipse(QPointF(rr.x() + rr.width() * (.18 + .64 * u),
                                  rr.y() + rr.height() * (.75 - .5 * math.sin(math.pi * u))), 3.4, 3.4)
        c = QPointF(w - 22, h * .2)                              # döngü rozeti
        p.setBrush(QColor(th["accent"]))
        p.drawEllipse(c, 14, 14)
        on = QColor(th.get("on_accent", "#ffffff"))
        a0 = (t * 160) % 360
        p.setPen(QPen(on, 2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawArc(QRectF(c.x() - 7, c.y() - 7, 14, 14), int(a0 * 16), 270 * 16)
        p.setPen(Qt.PenStyle.NoPen)
        ae = math.radians(a0 + 270)
        tip = QPointF(c.x() + 7 * math.cos(ae), c.y() - 7 * math.sin(ae))
        d = QPointF(-math.sin(ae), -math.cos(ae))
        nrm = QPointF(math.cos(ae), -math.sin(ae))
        p.setBrush(on)
        p.drawPolygon(QPolygonF([tip + d * 4, tip - nrm * 3.2, tip + nrm * 3.2]))


class ConvertDemo(Demo):
    """Dosya simgesi; biçim rozeti dönerek değişir: MP4 → MKV → MOV → WEBM."""
    FORMATS = ("MP4", "MKV", "MOV", "WEBM")
    still_t = 0.9

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        slot = 1.4
        i = int(t // slot) % len(self.FORMATS)
        flip = _seg((t % slot) / slot, 0, .22)
        cx, cy = w / 2, h * .44
        p.setPen(QPen(_qc(th["accent"], .45), 2.2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        p.setBrush(Qt.BrushStyle.NoBrush)
        R = h * .4
        a = (t * 50) % 360
        for k in (0, 180):                                      # dönen dönüşüm okları
            p.drawArc(QRectF(cx - R, cy - R, 2 * R, 2 * R), int((a + k) * 16), 110 * 16)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(_qc(th["accent"], .45))
        for k in (0, 180):
            ae = math.radians(a + k + 110)
            tip = QPointF(cx + R * math.cos(ae), cy - R * math.sin(ae))
            d = QPointF(-math.sin(ae), -math.cos(ae))
            nrm = QPointF(math.cos(ae), -math.sin(ae))
            p.drawPolygon(QPolygonF([tip + d * 5, tip - nrm * 4, tip + nrm * 4]))
        fw, fh = h * .5, h * .64
        rr = QRectF(cx - fw / 2, cy - fh / 2, fw, fh)
        cn = fw * .3
        p.setPen(QPen(QColor(th["border"]), 1.5))
        p.setBrush(QColor(th["surface"]))
        p.drawPolygon(QPolygonF([rr.topLeft(), QPointF(rr.right() - cn, rr.top()), QPointF(rr.right(), rr.top() + cn),
                                 rr.bottomRight(), rr.bottomLeft()]))
        p.setBrush(QColor(th["border"]))
        p.drawPolygon(QPolygonF([QPointF(rr.right() - cn, rr.top()), QPointF(rr.right() - cn, rr.top() + cn),
                                 QPointF(rr.right(), rr.top() + cn)]))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(_qc(th["muted"], .8))
        k = fw * .14
        c = QPointF(cx, cy - fh * .08)
        p.drawPolygon(QPolygonF([QPointF(c.x() - k * .8, c.y() - k), QPointF(c.x() - k * .8, c.y() + k),
                                 QPointF(c.x() + k, c.y())]))
        txt = self.FORMATS[i] if flip >= .5 else self.FORMATS[i - 1]
        _badge(p, QPointF(cx, rr.bottom() - 6), txt, abs(math.cos(math.pi * flip)), th, 54, 20)
        for j in range(len(self.FORMATS)):                       # sıra noktaları
            p.setBrush(QColor(th["accent"]) if j == i else _qc(th["muted"], .4))
            p.drawEllipse(QPointF(cx + (j - 1.5) * 10, h - 8), 2.6, 2.6)


class NormalizeDemo(Demo):
    """İnişli çıkışlı ses çubukları hedef çizgisine hizalanır (-14 LUFS)."""
    BARS = (.3, .85, .45, 1.0, .25, .65, .2, .9, .4, .75, .3, .95, .5, .22, .7, .35)
    still_t = 3.5

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 5.0)
        lev = _seg(ph, .18, .5) * (1 - _seg(ph, .88, 1.0))
        n, x0 = len(self.BARS), 14.0
        bw = (w - 2 * x0) / n
        base, maxh = h * .88, h * .66
        target = maxh * .52
        ty = base - target
        p.setPen(QPen(_qc(th["accent"], .3 + .6 * lev), 1.4, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(x0 - 4, ty), QPointF(w - x0 + 4, ty))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(_mix(th["muted"], th["accent"], .3 + .7 * lev))
        for i, v in enumerate(self.BARS):
            raw = maxh * v * (.85 + .15 * math.sin(i * 2.1 + t * 4))
            calm = target * (.94 + .06 * math.sin(i * 1.7 + t * 3))
            bh = raw + (calm - raw) * lev
            p.drawRoundedRect(QRectF(x0 + i * bw + bw * .18, base - bh, bw * .64, bh), 2, 2)
        if lev > 0.02:
            _text(p, QRectF(w * .4, ty - 18, w * .6 - x0, 14), "−14 LUFS", 10, th["accent"], True, RIGHT_V, lev)


class SpeedDemo(Demo):
    """Oynatma çizgisi önce normal, sonra iki kat hızlı ilerler, ardından geri sarar (ters)."""
    still_t = 2.8

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        if ph < .35:
            pos, mode = .3 * ph / .35, "1×"
        elif ph < .62:
            pos, mode = .3 + .7 * (ph - .35) / .27, "2×"
        elif ph < .7:
            pos, mode = 1.0, "2×"
        elif ph < .95:
            pos, mode = 1.0 - (ph - .7) / .25, "rev"
        else:
            pos, mode = 0.0, "rev"
        x0, x1 = w * .08, w * .92
        rr = QRectF(x0, h * .12, x1 - x0, h * .5)
        pan = w * .6
        _thumb(p, rr, 6, QRectF(pos * pan, 0, rr.width(), rr.height()), rr.width() + pan, rr.height())
        y = h * .78
        p.setBrush(_qc(th["muted"], .35))
        p.drawRoundedRect(QRectF(x0, y - 2, x1 - x0, 4), 2, 2)
        p.setBrush(QColor(th["accent"]))
        p.drawRoundedRect(QRectF(x0, y - 2, (x1 - x0) * pos, 4), 2, 2)
        p.setBrush(QColor("#ffffff"))
        p.drawEllipse(QPointF(x0 + (x1 - x0) * pos, y), 5, 5)
        c = QPointF(rr.right() - 30, rr.top() + 16)
        if mode == "rev":                                   # geri sarma: iki sola bakan üçgen
            p.setBrush(QColor(th["accent"]))
            p.drawRoundedRect(QRectF(c.x() - 22, c.y() - 10, 44, 20), 10, 10)
            p.setBrush(QColor(th.get("on_accent", "#ffffff")))
            for dx in (-7.0, 3.0):
                p.drawPolygon(QPolygonF([QPointF(c.x() + dx + 6, c.y() - 5), QPointF(c.x() + dx + 6, c.y() + 5),
                                         QPointF(c.x() + dx - 2, c.y())]))
        else:
            _badge(p, c, mode, 1.0, th, 44, 20)


class VerticalDemo(Demo):
    """Yatay sahnede kişi yürür, dikey pencere onu takip eder; pencerenin dışı kararır."""
    still_t = 2.2

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        walk = .5 - .5 * math.cos(ph * 2 * math.pi)                # 0 → 1 → 0, yumuşak dönüş
        rr = QRectF(w * .06, h * .1, w * .88, h * .8)
        _thumb(p, rr, 6)
        px = rr.left() + rr.width() * (.2 + .6 * walk)
        p.save()
        p.setClipRect(rr)
        _person(p, px, h, th)
        p.restore()
        cw = rr.height() * 9 / 16
        cam = rr.left() + rr.width() * (.2 + .6 * (.5 - .5 * math.cos(max(0.0, ph - .04) * 2 * math.pi)))
        x = max(rr.left(), min(rr.right() - cw, cam - cw / 2))
        win = QRectF(x, rr.top(), cw, rr.height())
        p.setBrush(_qc("#000000", .5))
        p.drawRect(QRectF(rr.left(), rr.top(), win.left() - rr.left(), rr.height()))
        p.drawRect(QRectF(win.right(), rr.top(), rr.right() - win.right(), rr.height()))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.setPen(QPen(QColor(th["accent"]), 2))
        p.drawRoundedRect(win, 4, 4)
        p.setPen(Qt.PenStyle.NoPen)


class ImagesDemo(Demo):
    """Üç resim küçülür (eski boyutları kesikli çizgide), rozet PNG → WEBP döner."""
    still_t = 2.6

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        k = _seg(ph, .15, .45) * (1 - _seg(ph, .86, 1.0))
        cw = w * .2
        ch = cw * .8
        s = 1 - .32 * k
        sw_, sh_ = w / 3, w / 3 * .8
        for i in range(3):
            c = QPointF(w * (.14 + i * .22), h * .5)
            if k > 0.02:
                p.setPen(QPen(_qc(th["muted"], .7 * k), 1.2, Qt.PenStyle.DashLine))
                p.setBrush(Qt.BrushStyle.NoBrush)
                p.drawRoundedRect(QRectF(c.x() - cw / 2, c.y() - ch / 2, cw, ch), 5, 5)
                p.setPen(Qt.PenStyle.NoPen)
            _thumb(p, QRectF(c.x() - cw * s / 2, c.y() - ch * s / 2, cw * s, ch * s), 5,
                   QRectF(i * w / 3, min(h - sh_, h * .2 + i * 6), sw_, sh_), w, h)
        p.setBrush(_qc(th["muted"], .7))
        ax, ay = w * .7, h * .5
        p.drawPolygon(QPolygonF([QPointF(ax - 3, ay - 6), QPointF(ax + 4, ay), QPointF(ax - 3, ay + 6)]))
        _badge(p, QPointF(w * .85, h * .5), "WEBP" if k >= .5 else "PNG", abs(math.cos(math.pi * k)), th, 52, 22)


class DownloadDemo(Demo):
    """Bağlantı yazılır → ilerleme dolar → video kartı belirir."""
    URL = "https://…/video/48213"
    still_t = 2.7

    def draw(self, p, w, h, t):
        if w < 8 or h < 8:
            return
        th = _panel(p, w, h)
        ph = _phase(t, 6.0)
        typed, prog = _seg(ph, .02, .24), _seg(ph, .3, .6)
        card, out = _seg(ph, .62, .74), _seg(ph, .92, 1.0)
        p.setOpacity((1 - out) * (1 - .8 * card))
        pill = QRectF(12, h * (.27 - .2 * card), w - 24, 26)          # ortada; kart gelince yukarı kayıp söner
        p.setPen(QPen(QColor(th["border"]), 1))
        p.setBrush(QColor(th["surface"]))
        p.drawRoundedRect(pill, 13, 13)
        p.setPen(Qt.PenStyle.NoPen)
        ic = QPointF(pill.x() + 14, pill.center().y())
        p.setBrush(QColor(th["accent"]))
        p.drawEllipse(ic, 8, 8)
        on = QColor(th.get("on_accent", "#ffffff"))
        p.setPen(QPen(on, 1.6, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawLine(QPointF(ic.x(), ic.y() - 4), QPointF(ic.x(), ic.y() + 3))
        p.drawPolyline([QPointF(ic.x() - 3, ic.y()), QPointF(ic.x(), ic.y() + 3.5), QPointF(ic.x() + 3, ic.y())])
        p.setPen(Qt.PenStyle.NoPen)
        absolute = Qt.AlignmentFlag.AlignVCenter | Qt.AlignmentFlag.AlignAbsolute
        url = self.URL[:round(len(self.URL) * typed)]
        _text(p, pill.adjusted(28, 0, -10, 0), url, 10.5, th["muted"], False, Qt.AlignmentFlag.AlignLeft | absolute)
        track = QRectF(12, pill.bottom() + 9, w - 24, 5)
        p.setBrush(_qc(th["text"], .12))
        p.drawRoundedRect(track, 2.5, 2.5)
        if prog > 0:
            p.setBrush(QColor(th["accent"]))
            p.drawRoundedRect(QRectF(track.x(), track.y(), max(5.0, track.width() * prog), 5), 2.5, 2.5)
            _text(p, QRectF(track.right() - 60, track.bottom() + 2, 60, 14), f"{round(prog * 100)}%", 10,
                  th["muted"], True, Qt.AlignmentFlag.AlignRight | absolute)
        if card > 0:
            p.setOpacity(card * (1 - out))
            s = .85 + .15 * card
            cw_, ch_ = w * .42 * s, h * .54 * s
            c = QPointF(w / 2, h * .56)
            rr = QRectF(c.x() - cw_ / 2, c.y() - ch_ / 2, cw_, ch_)
            p.setBrush(_qc("#000000", .25))
            p.drawRoundedRect(rr.translated(0, 2), 7, 7)
            _thumb(p, rr, 7, QRectF(w * .3, h * .1, w * .55, h * .65), w, h)
            _play(p, c, 9 * s)
            _check(p, QPointF(rr.right() - 2, rr.top() + 2), 8, th["accent"])
        p.setOpacity(1.0)


DEMOS: dict[str, type[Demo]] = {
    "upscale": UpscaleDemo, "bgremove": BgRemoveDemo, "vocals": VocalsDemo, "compress": CompressDemo,
    "interpolate": InterpolateDemo, "cut": CutDemo, "subtitles": SubtitlesDemo, "gif": GifDemo,
    "convert": ConvertDemo, "normalize": NormalizeDemo, "images": ImagesDemo, "download": DownloadDemo,
    "speed": SpeedDemo, "vertical": VerticalDemo,
}


def make(pid: str) -> Demo | None:
    cls = DEMOS.get(pid)
    return cls() if cls else None
