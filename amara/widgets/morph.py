"""Morph sayfa geçişi (Keynote'taki 'Magic Move', Manim'deki TransformMatchingShapes gibi).

Sayfa değişirken iki sayfanın parçaları yakalanır: başlık, alt başlık, başlık düğmesi, dosya alanı, dosya çipi,
kartlar, ana düğme, satırlar. Aynı türden parçalar sırayla eşlenir:
  - eşleşen parça eski yerinden yeni yerine kayar ve boyut değiştirir (yukarıdan aşağı küçük gecikmelerle, dalga
    gibi); içi eskiden yeniye hafifçe kayarak geçer. Kartta kutu ayrıca çizilir, içerik kartın zemini olmadan
    yakalanır: geçişte iki kenar görünmez
  - dosya alanı iki sayfada da aynı yerdeyse kutu hiç kıpırdamaz: yeni sayfanın canlı gösterisi altta oynar,
    eski içerik üstünden söner (yalnız resim değişir)
  - başlığın harfleri tek tek: yeni başlıkta da olan harf oraya uçar (yay çizerek, soldan sağa gecikmeyle), olmayan
    söner, yeni gelen belirir. Sağdan sola yazılarda ve iki satıra kırılan başlıkta bütün başlık kayarak geçer
    (Arapça harfler tek tek çizilince birbirinden kopar)
  - eşleşmeyen eski parçalar yukarı kayıp küçülerek söner, yeniler aşağıdan sırayla büyüyerek gelir

Yeni sayfa geçiş boyunca görünürdür; yalnız katmanın çizdiği parçalar (kendi saydamlık efektleriyle) gizlidir. Her
parça yerine VARDIĞI karede katman onu çizmeyi bırakır, gerçek kutu görünür: çizilen resim kutunun kendi çizimi
olduğundan devir görünmez. (Eskiden sonda katman sönerken sayfa beliriyordu: ikisi bir an yarı saydam kalıp
görüntü kararıp açılıyordu — ölçüldü, 'pırpır' buydu.) Gizli kutulardaki gösteriler durur, görününce kaldıkları
kareden sürer: sıçramaz. Kareler Tween'den: akıcılık ayarının hızında. Ayarlar: 'morph', 'morph_ms'."""
import math
import re

from PySide6.QtCore import QEvent, QPoint, QPointF, QRectF, Qt
from PySide6.QtGui import QColor, QFont, QFontMetricsF, QPainter, QPainterPath, QPen, QPixmap, QRegion
from PySide6.QtWidgets import QApplication, QGraphicsDropShadowEffect, QGraphicsOpacityEffect, QLabel, QWidget

from .. import theme

DEFAULT_MS = 650
MIN_MS, MAX_MS = 300, 1500
RADIUS = 18.0                   # kart köşesi (theme.py QFrame#Card ile aynı)
MOVE = 0.80                     # eşleşen bir parçanın kendi yolculuğu (toplam sürenin payı); kalan pay gecikmeler
STAGGER = 0.045                 # yukarıdan aşağı her parça bu kadar sonra kalkar
TEXTY = {"sub", "row", "primary", "title", "action", "chip"}     # içi yazı: önce söner, sonra gelir
STEADY_PX = 6.0                 # dosya alanı bu kadar yakınsa kutu durur, yalnız içi değişir
_RTL = re.compile("[֐-ࣿיִ-﷿ﹰ-﻿]")


# ------------------------------------------------------------------ eğriler
def ease_io(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def ease_out(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) ** 3


def smooth(a: float, b: float, t: float) -> float:
    if b <= a:
        return 1.0 if t >= b else 0.0
    x = max(0.0, min(1.0, (t - a) / (b - a)))
    return x * x * (3 - 2 * x)


def lerp(a: float, b: float, k: float) -> float:
    return a + (b - a) * k


def lerp_rect(a: QRectF, b: QRectF, k: float) -> QRectF:
    return QRectF(lerp(a.x(), b.x(), k), lerp(a.y(), b.y(), k), lerp(a.width(), b.width(), k),
                  lerp(a.height(), b.height(), k))


def css_color(s, default="#ffffff") -> QColor:
    """'#rrggbb' ya da theme.rgba() çıktısı 'rgba(r,g,b,a)' → QColor."""
    s = str(s or "").strip()
    m = re.match(r"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)", s)
    if m:
        c = QColor(int(float(m.group(1))), int(float(m.group(2))), int(float(m.group(3))))
        if m.group(4) is not None:
            c.setAlphaF(max(0.0, min(1.0, float(m.group(4)))))
        return c
    c = QColor(s)
    return c if c.isValid() else QColor(default)


# ------------------------------------------------------------------ parçalar
class Elem:
    def __init__(self, kind: str, rect: QRectF, pm: QPixmap, anchor: str = "tl", box: bool = False, widgets=()):
        self.kind, self.rect, self.pm, self.anchor, self.box = kind, rect, pm, anchor, box
        self.widgets = list(widgets)    # yeni sayfada: katman çizerken gizlenecek gerçek kutular
        self.full = None                # kartın zeminli hâli (varış anında kendisiyle birebir)
        self.glyphs = None              # başlık: ([(harf, x, taban)], font, renk)
        self.order = 0


def _grab(w: QWidget, region=None) -> QPixmap:
    """Saydam zeminli yakalama: QWidget.grab() opak sayılan kutuları palet rengiyle dolduruyordu (geçişte açık gri
    şeritler). Yalnız çizilenler alınır (DrawWindowBackground yok) — kutunun ekrandaki çizimiyle aynı."""
    r = region if region is not None else QWidget.rect(w)
    dpr = w.devicePixelRatioF()
    pm = QPixmap(max(1, round(r.width() * dpr)), max(1, round(r.height() * dpr)))
    pm.setDevicePixelRatio(dpr)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    try:
        QWidget.render(w, p, QPoint(0, 0), QRegion(r), QWidget.RenderFlag.DrawChildren)
    finally:
        p.end()
    return pm


def _bare(card: QWidget) -> QPixmap:
    """Kartın içi, kendi zemini ve kenarı olmadan (yalnız çocukları): kutuyu geçişte biz çizeriz."""
    dpr = card.devicePixelRatioF()
    pm = QPixmap(max(1, round(QWidget.width(card) * dpr)), max(1, round(QWidget.height(card) * dpr)))
    pm.setDevicePixelRatio(dpr)
    pm.fill(Qt.GlobalColor.transparent)
    p = QPainter(pm)
    try:
        for ch in card.findChildren(QWidget, options=Qt.FindChildOption.FindDirectChildrenOnly):
            # QWidget.yöntem(ch): bazı widget'lar Qt yöntemleriyle aynı adda kendi öznitelik taşıyor (Scrubber.pos bir
            # sayıydı) ve yöntemi eziyordu: hata fırlayıp boyayıcı açık kalınca uygulama çöküyordu
            if QWidget.isVisible(ch) and not QWidget.isWindow(ch):
                QWidget.render(ch, p, QWidget.pos(ch), QRegion(), QWidget.RenderFlag.DrawChildren)
    finally:
        p.end()                     # ne olursa olsun kapat: açık boyayıcıyla yıkılan resim çökertir
    return pm


def _layout_widgets(lay) -> list:
    out = []
    for i in range(lay.count()):
        it = lay.itemAt(i)
        if it.widget() is not None:
            if it.widget().isVisible():
                out.append(it.widget())
        elif it.layout() is not None:
            out += _layout_widgets(it.layout())
    return out


def _title_glyphs(lb: QLabel, origin: QPointF):
    """Başlık tek satırsa her harfin yeri (katman koordinatında); sağdan sola / iki satırsa None."""
    text = lb.text()
    if not text or _RTL.search(text) or lb.layoutDirection() == Qt.LayoutDirection.RightToLeft:
        return None
    f = QFont(lb.font())
    fm = QFontMetricsF(f)
    cr = QRectF(lb.contentsRect())
    if fm.horizontalAdvance(text) > cr.width() + 2 or cr.height() > fm.height() * 1.6:
        return None                                         # kırılmış (iki satır) başlık
    base = origin.y() + cr.top() + (cr.height() - fm.height()) / 2 + fm.ascent()
    out = []
    for i, ch in enumerate(text):
        if ch.isspace():
            continue
        out.append((ch, origin.x() + cr.left() + fm.horizontalAdvance(text[:i]), base))
    return out, f, QColor(lb.palette().color(lb.foregroundRole()))


def collect(page: QWidget, stack: QWidget) -> list[Elem]:
    """Sayfanın görünen parçaları, katman (stack) koordinatında."""
    from .basic import Card, DropZone, FileChip, PageHeader

    lay = getattr(page, "lay", None)
    if lay is None:
        return []
    inner = lay.parentWidget()
    area = QRectF(stack.rect())
    out: list[Elem] = []

    def at(w) -> QRectF:
        return QRectF(QPointF(w.mapTo(stack, QPoint(0, 0))), QPointF(w.mapTo(stack, QPoint(w.width(), w.height()))))

    def add(kind, w, anchor="tl", box=False, pm=None):
        r = at(w)
        if w.width() < 2 or w.height() < 2 or not r.intersects(area):
            return None
        e = Elem(kind, r, pm if pm is not None else _grab(w), anchor, box, [w])
        out.append(e)
        return e

    for i in range(lay.count()):
        item = lay.itemAt(i)
        w = item.widget()
        if w is None:
            sub = item.layout()
            if sub is None:
                continue
            g = sub.geometry()
            if g.width() < 2 or g.height() < 2:
                continue
            tl = inner.mapTo(stack, g.topLeft())
            r = QRectF(QPointF(tl), QPointF(tl.x() + g.width(), tl.y() + g.height()))
            if r.intersects(area):
                out.append(Elem("row", r, _grab(inner, g), widgets=_layout_widgets(sub)))
            continue
        if not w.isVisible():
            continue
        if isinstance(w, PageHeader):
            for lb in w.findChildren(QLabel):
                if not lb.isVisible():
                    continue
                if lb.objectName() == "PageTitle":
                    e = add("title", lb, "l")
                    if e is not None:
                        e.glyphs = _title_glyphs(lb, e.rect.topLeft())
                elif lb.objectName() == "PageSub":
                    add("sub", lb, "l")
            row = getattr(w, "_row", None)
            if row is not None:
                for k in range(1, row.count()):          # başlığın sağındaki düğmeler (ör. Kayıtlı ayarlar)
                    aw = row.itemAt(k).widget()
                    if aw is not None and aw.isVisible():
                        add("action", aw, "r")
            continue
        if isinstance(w, Card):
            e = add("card", w, "tl", box=True, pm=_bare(w))
            if e is not None:
                e.full = _grab(w)
        elif isinstance(w, DropZone) or w is getattr(page, "stage", None):
            add("drop", w, "c")                         # ana ekranın büyük bırakma alanı da: araçtakine dönüşür
        elif isinstance(w, FileChip):
            add("chip", w, "tl")
        elif w.objectName() == "Primary":
            add("primary", w, "l")
        else:
            add(type(w).__name__, w, "tl")
    for k, e in enumerate(sorted(out, key=lambda x: (round(x.rect.top() / 8), x.rect.left()))):
        e.order = k
    return out


def match(old: list[Elem], new: list[Elem]):
    """Aynı türden parçalar sırayla eşlenir. → (çiftler, yalnız eskide olanlar, yalnız yenide olanlar)"""
    pairs, used = [], set()
    for b in new:
        for j, a in enumerate(old):
            if j not in used and a.kind == b.kind:
                used.add(j)
                pairs.append((a, b))
                break
    paired_new = {id(b) for _a, b in pairs}
    return pairs, [a for j, a in enumerate(old) if j not in used], [b for b in new if id(b) not in paired_new]


def match_letters(old: list, new: list):
    """Başlık harfleri: yeni başlıktaki her harfe eskide kullanılmamış aynı harf (önce birebir, sonra büyük-küçük
    farksız), sıradaki yeri en yakın olan. → [(eski i | None, yeni j)], eşlenmeyen eski i'ler"""
    used: set[int] = set()
    out = []
    n_old, n_new = max(1, len(old)), max(1, len(new))
    for j, (ch, _x, _y) in enumerate(new):
        want = j / n_new
        best, best_d = None, 9.0
        for exact in (True, False):
            for i, (c2, _x2, _y2) in enumerate(old):
                if i in used:
                    continue
                if (c2 == ch) if exact else (c2.casefold() == ch.casefold()):
                    d = abs(i / n_old - want)
                    if d < best_d:
                        best, best_d = i, d
            if best is not None:
                break
        if best is not None:
            used.add(best)
        out.append((best, j))
    return out, [i for i in range(len(old)) if i not in used]


def _near(a: QRectF, b: QRectF, px: float) -> bool:
    return (abs(a.left() - b.left()) <= px and abs(a.top() - b.top()) <= px and abs(a.right() - b.right()) <= px
            and abs(a.bottom() - b.bottom()) <= px)


# ------------------------------------------------------------------ gizle / göster (yeni sayfanın gerçek kutuları)
class _Hidden:
    """Katman çizerken gerçek kutuyu gizler: saydamlık 0 (Qt hiç çizmez), düzen yerinden oynamaz. Kutunun kendi
    efekti varsa: parlama (glow) sonra yeniden kurulur; başka bir efekt (ör. açılma animasyonu) varsa dokunulmaz,
    kutu 'canlı' kalır. İçindeki gösteriler durur, gösterilince kaldıkları kareden sürer."""

    def __init__(self, widgets):
        from . import basic
        from .demos import Demo

        self.items = []                 # (widget, efekt, glow muydu)
        self.live = False
        self.demos = []
        for w in widgets:
            old = w.graphicsEffect()
            glow = isinstance(old, QGraphicsDropShadowEffect) and w in getattr(basic, "_glows", ())
            if old is not None and not glow:
                self.live = True
                continue
            eff = QGraphicsOpacityEffect(w)
            eff.setObjectName("morph_hide")
            eff.setOpacity(0.0)
            w.setGraphicsEffect(eff)
            self.items.append((w, eff, glow))
            for d in ([w] if isinstance(w, Demo) else []) + w.findChildren(Demo):
                if d._timer.isActive():
                    d._timer.stop()
                    self.demos.append(d)
        self.shown = not self.items

    def show(self):
        if self.shown:
            return
        self.shown = True
        from . import basic

        for d in self.demos:
            try:
                d.sync()                # kaldığı kareden sürer (saat yeniden başlar, t ilerlemez)
            except RuntimeError:
                pass
        for w, eff, glow in self.items:
            try:
                if w.graphicsEffect() is eff:
                    w.setGraphicsEffect(None)
                    if glow:
                        basic.glow(w)
            except RuntimeError:
                pass


# ------------------------------------------------------------------ çizim katmanı
class MorphOverlay(QWidget):
    """Sayfa alanının üstünde geçişi çizer; fareyi geçirir. finish() bir kez çalışır: gizli kalan her kutuyu
    gösterir, katmanı siler."""

    def __init__(self, stack: QWidget, page: QWidget, old: list[Elem], new: list[Elem], duration_ms: int,
                 on_done=None):
        super().__init__(stack)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground, True)
        self.setGeometry(stack.rect())
        self.page, self.on_done = page, on_done
        self.rtl = stack.layoutDirection() == Qt.LayoutDirection.RightToLeft
        self.pairs, self.gone, self.come = match(old, new)
        self.come.sort(key=lambda e: e.order)
        self.t = 0.0
        th = theme.current()
        self.card_bg = css_color(th.get("card"), "#000000")
        self.card_line = css_color(th.get("card_border"), "#ffffff")
        self.letters = None
        # dosya alanı yerinde duruyorsa: kutu kıpırdamaz, yeni sayfanınki baştan görünür (canlı gösterisiyle)
        self.steady = [(a, b) for a, b in self.pairs if a.kind == "drop" and _near(a.rect, b.rect, STEADY_PX)]
        steady_ids = {id(b) for _a, b in self.steady}
        self.pairs = [(a, b) for a, b in self.pairs if id(b) not in steady_ids]
        for a, b in self.pairs:
            if a.kind == "title" and a.glyphs and b.glyphs and a.glyphs[1].family() == b.glyphs[1].family():
                pairs_l, gone_l = match_letters(a.glyphs[0], b.glyphs[0])
                self.letters = (a, b, pairs_l, gone_l)
        self.hid = {}
        for b in [b for _a, b in self.pairs] + self.come:
            h = _Hidden(b.widgets)
            self.hid[id(b)] = h
            if h.live:                  # gizlenemeyen kutu: katman onu çizmesin (iki kez görünmesin)
                b.pm = QPixmap()
                b.full = None
        from .feel import Tween

        self.tw = Tween(self, max(MIN_MS, min(MAX_MS, int(duration_ms))), self._step)
        self.tw.finished.connect(self.finish)
        self._done = False
        self.show()
        self.raise_()

    def start(self):
        self.tw.start()

    # ------------------------------------------------------------------ zaman
    @staticmethod
    def _local(t: float, order: int) -> float:
        """Eşleşen parçanın kendi ilerlemesi (0-1): sırası geldikçe kalkar, MOVE süresinde varır."""
        d = min(1.0 - MOVE, STAGGER * order)
        return max(0.0, min(1.0, (t - d) / MOVE))

    @staticmethod
    def _come_k(t: float, j: int) -> float:
        s = 0.16 + min(0.26, 0.045 * j)
        return smooth(s, s + 0.44, t)

    def _step(self, t: float):
        self.t = t
        for a, b in self.pairs:                         # yerine varan parça: gerçek kutu görünür
            if self.letters is not None and a is self.letters[0]:
                arrived = t >= 1.0
            else:
                arrived = self._local(t, b.order) >= 1.0
            if arrived:
                self.hid[id(b)].show()
        for j, el in enumerate(self.come):
            if self._come_k(t, j) >= 1.0:
                self.hid[id(el)].show()
        self.update()

    def finish(self):
        if self._done:
            return
        self._done = True
        try:
            self.tw.stop()
        except RuntimeError:
            pass
        for h in self.hid.values():
            h.show()
        self.hide()
        self.deleteLater()
        if self.on_done:
            self.on_done()

    # ------------------------------------------------------------------ boyama
    def paintEvent(self, e):  # noqa: N802
        t = self.t
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        side = -1.0 if self.rtl else 1.0
        # 1) giden parçalar: yukarı kayar, biraz küçülür, söner
        k = smooth(0.0, 0.40, t)
        for el in self.gone:
            self._pm(p, el.pm, QRectF(el.rect).translated(0, -16 * k), 1 - k, scale=1 - 0.03 * k)
        # 2) yerinde duran dosya alanı: yeni gösteri altta oynar, eski içerik üstünden söner
        for a, _b in self.steady:
            p.save()
            path = QPainterPath()
            path.addRoundedRect(a.rect, RADIUS, RADIUS)
            p.setClipPath(path)
            self._pm(p, a.pm, a.rect, 1 - smooth(0.0, 0.50, t))
            p.restore()
        # 3) eşleşen parçalar
        for a, b in self.pairs:
            if self.letters is not None and a is self.letters[0]:
                if not self.hid[id(b)].shown:
                    self._letters(p, t)
                continue
            lt = self._local(t, b.order)
            if lt >= 1.0 or self.hid[id(b)].shown:
                continue                                # vardı: gerçek kutu görünüyor
            g = ease_io(lt)
            r = lerp_rect(a.rect, b.rect, g)
            if a.kind in TEXTY:                         # yazı: üst üste binip okunmaz olmasın
                oa, na = 1 - smooth(0.0, 0.38, lt), smooth(0.34, 0.80, lt)
            elif a.kind == "drop":                      # gösteri kutusu: yenisi eskisi gitmeden gelir (solmasın)
                oa, na = 1 - smooth(0.30, 0.62, lt), smooth(0.14, 0.50, lt)
            else:
                oa, na = 1 - smooth(0.0, 0.55, lt), smooth(0.22, 0.78, lt)
            slide = 10.0 * (1 - g)                      # içerik hafifçe kayarak değişir
            if a.kind == "sub":
                dxo, dyo, dxn, dyn = -14 * side * smooth(0.0, 0.38, lt), 0.0, 14 * side * (1 - smooth(0.34, 0.8, lt)), 0.0
            else:
                dxo, dyo, dxn, dyn = 0.0, -10.0 * smooth(0.0, 0.55, lt), 0.0, slide
            if a.box or b.box:
                full = b.full is not None and not b.full.isNull()
                fin = smooth(0.86, 1.0, lt) if full else 0.0    # varışa doğru kartın kendi hâline (birebir devir)
                self._box(p, r, 1 - fin)
                p.save()
                path = QPainterPath()
                path.addRoundedRect(r, RADIUS, RADIUS)
                p.setClipPath(path)
                self._pm(p, a.pm, self._place(a, r).translated(dxo, dyo), oa)
                self._pm(p, b.pm, self._place(b, r).translated(dxn, dyn), na * (1 - fin))
                p.restore()
                if fin > 0:
                    self._pm(p, b.full, self._place(b, r), fin)
                continue
            p.save()
            if a.kind == "drop":
                path = QPainterPath()
                path.addRoundedRect(r, RADIUS, RADIUS)
                p.setClipPath(path)
            self._pm(p, a.pm, self._place(a, r).translated(dxo, dyo), oa)
            p.restore()
            self._pm(p, b.pm, self._place(b, r).translated(dxn, dyn), na)
        # 4) gelen parçalar: aşağıdan sırayla, hafif büyüyerek
        for j, el in enumerate(self.come):
            k = self._come_k(t, j)
            if k >= 1.0 or self.hid[id(el)].shown:
                continue
            e = ease_out(k)
            rr = QRectF(el.rect).translated(0, 22 * (1 - e))
            sc = 0.96 + 0.04 * e
            if el.box:
                self._box(p, self._scaled(rr, sc), k)
                self._pm(p, el.pm, rr, k, scale=sc)
            else:
                self._pm(p, el.pm, rr, k, scale=sc)
        p.end()

    @staticmethod
    def _place(el: Elem, r: QRectF) -> QRectF:
        """Parçanın resmi, kayan kutunun içinde nereye oturur (resim boyu sabit, kutu değişir)."""
        w, h = el.rect.width(), el.rect.height()
        if el.anchor == "c":
            return QRectF(r.center().x() - w / 2, r.center().y() - h / 2, w, h)
        if el.anchor == "r":
            return QRectF(r.right() - w, r.top(), w, h)
        if el.anchor == "l":
            return QRectF(r.left(), r.center().y() - h / 2, w, h)
        return QRectF(r.left(), r.top(), w, h)

    @staticmethod
    def _scaled(r: QRectF, s: float) -> QRectF:
        c = r.center()
        return QRectF(c.x() - r.width() * s / 2, c.y() - r.height() * s / 2, r.width() * s, r.height() * s)

    def _pm(self, p: QPainter, pm, rect: QRectF, alpha: float, scale: float = 1.0):
        if pm is None or pm.isNull() or alpha <= 0.003:
            return
        p.setOpacity(min(1.0, alpha))
        if abs(scale - 1.0) < 1e-3:
            p.drawPixmap(rect.topLeft(), pm)
        else:
            p.drawPixmap(self._scaled(rect, scale), pm, QRectF(pm.rect()))
        p.setOpacity(1.0)

    def _box(self, p: QPainter, r: QRectF, alpha: float):
        if alpha <= 0.003:
            return
        p.save()
        p.setOpacity(min(1.0, alpha))
        p.setBrush(self.card_bg)
        p.setPen(QPen(self.card_line, 1.0))
        p.drawRoundedRect(r.adjusted(0.5, 0.5, -0.5, -0.5), RADIUS, RADIUS)
        p.restore()

    def _letters(self, p: QPainter, t: float):
        """Başlık harf harf: eşleşen uçar (yay + soldan sağa gecikme), eşleşmeyen söner / belirir. Sonda harfler
        başlığın kendi resmine devreder (varışta gerçek başlıkla birebir)."""
        a, b, pairs, gone = self.letters
        old, font, col = a.glyphs
        new, font2, col2 = b.glyphs
        hand = smooth(0.88, 0.99, t)
        p.save()
        p.setFont(font2)
        lift = QFontMetricsF(font2).height() * 0.26
        k = smooth(0.0, 0.40, t)
        p.setPen(col)
        for i in gone:
            ch, x, y = old[i]
            p.setOpacity(1 - k)
            p.drawText(QPointF(x, y - 12 * k), ch)
        n = max(1, len(new))
        for i, j in pairs:
            ch, x2, y2 = new[j]
            p.setPen(col2)
            if i is None:                               # yeni harf: aşağıdan belirir
                kk = smooth(0.30 + 0.20 * j / n, 0.74 + 0.12 * j / n, t)
                p.setOpacity(kk * (1 - hand))
                p.drawText(QPointF(x2, y2 + 14 * (1 - kk)), ch)
                continue
            _c, x1, y1 = old[i]
            d = 0.18 * j / n                            # soldan sağa gecikme (Manim'deki lag_ratio)
            kk = ease_io((t - d) / (0.86 - 0.18))
            arc = -math.sin(math.pi * kk) * lift
            p.setOpacity(1 - hand)
            p.drawText(QPointF(lerp(x1, x2, kk), lerp(y1, y2, kk) + arc), ch)
        p.restore()
        if hand > 0:
            self._pm(p, b.pm, b.rect, hand)


def settle(page: QWidget):
    """Yeni sayfanın düzeni hemen otursun (yakalanan yerler gerçek olsun)."""
    for _ in range(2):
        QApplication.sendPostedEvents(None, QEvent.Type.LayoutRequest)
    lay = page.layout()
    if lay is not None:
        lay.activate()
