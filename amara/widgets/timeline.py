"""Kes & Kırp zaman çizelgesi (kurgu programı mantığı).

Video baştan sona parçalara (segment) bölünmüş tek bir şerittir:
- S ile oynatma imlecinden böl, parçaya tıklayıp seç, Delete ile çıkar / geri getir.
- Parça sınırlarını (sarı tutamaçları) sürükleyerek kesim noktasını kaydır; çift tıkla kesimi kaldır.
- Ctrl + tekerlek: imlecin olduğu yere yakınlaş · yakınken tekerlek: sağa-sola kaydır.
- Üstte zaman cetveli, ortada film şeridi, altta ses dalga formu.
Ağır çizimler (film şeridi, dalga formu) önbelleğe alınır; oynatma sırasında sadece imleç çizilir.
"""
import math

from PySide6.QtCore import QPoint, QPointF, QRectF, Qt, Signal
from PySide6.QtGui import QBrush, QColor, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import QWidget

from .. import editing, fmt, theme

RULER, STRIP, WAVE, GAP = 18, 58, 34, 4
HANDLE = 6              # tutamaç yakalama mesafesi (px)


class _Loupe(QWidget):
    """Sürüklerken imlecin üstünde beliren cam mercek: o andaki kare büyütülmüş + altında milisaniyeli zaman.
    Pencerenin üstünde durur (çizelgenin dışına taşar), tıklamaları geçirir."""
    W, H = 176.0, 99.0

    def __init__(self, win):
        super().__init__(win)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._pix = None
        self._text = ""
        self._a = 0.0
        self._goal = 0.0
        from PySide6.QtCore import QTimer

        self._timer = QTimer(self)
        self._timer.setInterval(16)
        self._timer.timeout.connect(self._tick)
        self.hide()

    def place(self, center_x: float, bottom_y: float, pix, text: str):
        """center_x, bottom_y: pencere koordinatları (merceğin alt ortası)."""
        self._pix, self._text = pix, text
        w, h = int(self.W) + 24, int(self.H) + 46
        x = int(max(4, min(self.parentWidget().width() - w - 4, center_x - w / 2)))
        self.setGeometry(x, int(bottom_y - h), w, h)
        if self._goal < 1.0:
            self._goal = 1.0
            self.show()
            self.raise_()
            self._timer.start()
        self.update()

    def release(self):
        self._goal = 0.0
        self._timer.start()

    def _tick(self):
        self._a += (self._goal - self._a) * 0.35
        if abs(self._goal - self._a) < 0.02:
            self._a = self._goal
            self._timer.stop()
            if self._a == 0.0:
                self.hide()
        self.update()

    def paintEvent(self, e):
        if self._a <= 0.0:
            return
        from .glassknob import paint_glass_rect

        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.setOpacity(self._a)
        s = 0.86 + 0.14 * self._a                           # biraz büyüyerek belirir
        cx = self.width() / 2
        lens = QRectF(cx - self.W / 2 * s, 8 + (1 - s) * self.H, self.W * s, self.H * s)
        pix = self._pix

        def content(pp):
            pp.fillRect(lens, QColor(0, 0, 0))
            if pix is not None and not pix.isNull():
                sc = max(lens.width() / pix.width(), lens.height() / pix.height())
                w, h = pix.width() * sc, pix.height() * sc
                pp.drawPixmap(QRectF(lens.center().x() - w / 2, lens.center().y() - h / 2, w, h), pix, QRectF(pix.rect()))
        paint_glass_rect(p, lens, 12, content)
        f = p.font()
        f.setPointSizeF(max(7.5, f.pointSizeF() - 1))
        p.setFont(f)
        tw = p.fontMetrics().horizontalAdvance(self._text) + 16
        box = QRectF(cx - tw / 2, lens.bottom() + 6, tw, 18)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(0, 0, 0, 190))
        p.drawRoundedRect(box, 6, 6)
        p.setPen(QColor("#ffffff"))
        p.drawText(box, Qt.AlignmentFlag.AlignCenter, self._text)
        # merceğin işaret ettiği yer: altta küçük bir ok
        p.setBrush(QColor(255, 255, 255, 200))
        p.setPen(Qt.PenStyle.NoPen)
        tri = QPainterPath()
        tri.moveTo(cx - 5, box.bottom() + 3)
        tri.lineTo(cx + 5, box.bottom() + 3)
        tri.lineTo(cx, box.bottom() + 9)
        tri.closeSubpath()
        p.drawPath(tri)
        p.end()


class Timeline(QWidget):
    seek = Signal(float)
    about_to_edit = Signal()    # sürükleme / birleştirme başlıyor (geri al için anlık görüntü)
    edited = Signal()           # parçalar değişti
    selected = Signal(int)

    def __init__(self):
        super().__init__()
        self.setMinimumHeight(RULER + STRIP + WAVE + GAP * 3 + 4)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setMouseTracking(True)
        self.setFocusPolicy(Qt.FocusPolicy.ClickFocus)
        self.dur = 0.0
        self.pos = 0.0
        self.segs: list[list] = []          # [başlangıç, bitiş, tutulsun mu]
        self.sel = -1
        self.v0, self.v1 = 0.0, 0.0         # görünen aralık (yakınlaştırma)
        self._thumbs: list[QPixmap] = []
        self._strip = self._strip_key = None
        self._wave = self._wave_key = None
        self.peaks = None                   # 0-1 tepe değerleri (numpy, eşit aralıklı)
        self._hover_x = None
        self._drag = None                   # ("edge", sınır indeksi) | ("scrub",)

    # ------------------------------------------------------------------ veri
    def set_strip(self, paths):
        self._thumbs = [QPixmap(p) for p in paths]
        self._strip = None
        self.update()

    def set_peaks(self, peaks):
        self.peaks = peaks
        self._wave = None
        self.update()

    def set_duration(self, d):
        self.dur = max(0.0, float(d))
        if not self.segs and self.dur:
            self.segs = [[0.0, self.dur, True]]
        elif self.segs:
            self.segs[-1][1] = self.dur
        self.v0, self.v1 = 0.0, self.dur
        self._strip = self._wave = None
        self.update()

    def set_position(self, t):
        old = self._x(self.pos)
        self.pos = float(t)
        if self.dur and self.v1 > self.v0 and (t < self.v0 or t > self.v1) and self._drag is None:
            span = self.v1 - self.v0        # oynarken görünümün dışına çıkınca sayfa çevir
            self._set_view(t - span * 0.1, span)
        elif int(self._x(self.pos)) != int(old):
            self.update()

    def set_segments(self, segs, sel=None):
        self.segs = editing.copy(segs)
        if sel is not None:
            self.sel = sel
        self.sel = min(self.sel, len(self.segs) - 1)
        self._wave = None
        self.update()

    def clear(self):
        self._thumbs, self._strip, self._wave, self.peaks = [], None, None, None
        self.segs, self.sel, self.dur, self.pos, self.v0, self.v1 = [], -1, 0.0, 0.0, 0.0, 0.0
        self.update()

    def seg_at(self, t) -> int:
        return editing.seg_at(self.segs, t)

    # ------------------------------------------------------------------ yakınlaştırma
    def _set_view(self, v0, span):
        span = max(min(0.5, self.dur), min(self.dur, span))
        self.v0 = max(0.0, min(self.dur - span, v0))
        self.v1 = self.v0 + span
        self.update()

    def zoom(self, factor, around=None):
        if not self.dur:
            return
        around = self.pos if around is None else around
        span = max(min(0.5, self.dur), min(self.dur, (self.v1 - self.v0) / factor))
        rel = (around - self.v0) / max(1e-9, self.v1 - self.v0)
        self._set_view(around - rel * span, span)

    def fit(self):
        self._set_view(0.0, self.dur)

    def zoomed(self) -> bool:
        return self.dur > 0 and (self.v1 - self.v0) < self.dur * 0.999

    # ------------------------------------------------------------------ geometri
    def _area(self) -> QRectF:
        return QRectF(6, RULER + GAP, self.width() - 12, STRIP)

    def _wave_area(self) -> QRectF:
        a = self._area()
        return QRectF(a.left(), a.bottom() + GAP, a.width(), WAVE)

    def _x(self, t) -> float:
        a = self._area()
        span = self.v1 - self.v0
        return a.left() + ((t - self.v0) / span * a.width() if span > 0 else 0)

    def _t(self, x) -> float:
        a = self._area()
        f = max(0.0, min(1.0, (x - a.left()) / max(1.0, a.width())))
        return self.v0 + f * (self.v1 - self.v0)

    def _edge_at(self, x) -> int:
        """Fareye en yakın iç parça sınırı (1..n-1), yoksa -1."""
        best, bi = HANDLE + 1, -1
        for i in range(1, len(self.segs)):
            d = abs(self._x(self.segs[i][0]) - x)
            if d < best:
                best, bi = d, i
        return bi

    # ------------------------------------------------------------------ cam mercek
    def _loupe_at(self, t: float):
        """Sürüklerken imlecin üstünde o andaki kare camdan büyür (film şeridi yoksa mercek yok)."""
        if not self._thumbs or not self.dur:
            return
        win = self.window()
        lp = getattr(self, "_loupe", None)
        if lp is None or lp.parentWidget() is not win:
            lp = self._loupe = _Loupe(win)
        t = max(0.0, min(self.dur, t))
        n = len(self._thumbs)
        pt = self.mapTo(win, QPoint(int(self._x(t)), int(self._area().top())))
        lp.place(pt.x(), pt.y() - 4, self._thumbs[min(n - 1, int(t / self.dur * n))], fmt.clock(t, ms=True))

    def _loupe_off(self):
        lp = getattr(self, "_loupe", None)
        if lp is not None:
            lp.release()

    # ------------------------------------------------------------------ fare
    def mousePressEvent(self, e):
        if e.button() != Qt.MouseButton.LeftButton or not self.dur:
            return
        x = e.position().x()
        edge = self._edge_at(x) if e.position().y() >= RULER else -1
        if edge > 0:
            self.about_to_edit.emit()
            self._drag = ("edge", edge)
            self._loupe_at(self.segs[edge][0])
            return
        self._drag = ("scrub",)
        t = self._t(x)
        self._loupe_at(t)
        i = self.seg_at(t)
        if i != self.sel:
            self.sel = i
            self.selected.emit(i)
        self.seek.emit(t)
        self.update()

    def mouseDoubleClickEvent(self, e):
        edge = self._edge_at(e.position().x()) if e.position().y() >= RULER else -1
        if edge > 0:
            self.about_to_edit.emit()
            self.segs = editing.join(self.segs, edge)
            self.sel = min(self.sel, len(self.segs) - 1)
            self._drag = None
            self._wave = None
            self.edited.emit()
            self.update()

    def mouseMoveEvent(self, e):
        x = e.position().x()
        self._hover_x = x
        if self._drag and self._drag[0] == "edge":
            i = self._drag[1]
            lo, hi = self.segs[i - 1][0] + editing.MIN_SEG, self.segs[i][1] - editing.MIN_SEG
            t = max(lo, min(hi, self._t(x)))
            self.segs[i - 1][1] = self.segs[i][0] = t
            self._wave = None
            self.seek.emit(t)
            self._loupe_at(t)
        elif self._drag and (e.buttons() & Qt.MouseButton.LeftButton):
            self.seek.emit(self._t(x))
            self._loupe_at(self._t(x))
        else:
            near = self._edge_at(x) > 0 and e.position().y() >= RULER
            self.setCursor(Qt.CursorShape.SizeHorCursor if near else Qt.CursorShape.PointingHandCursor)
        self.update()

    def mouseReleaseEvent(self, e):
        if self._drag and self._drag[0] == "edge":
            self.edited.emit()
        self._drag = None
        self._loupe_off()

    def hideEvent(self, e):
        super().hideEvent(e)
        self._loupe_off()

    def leaveEvent(self, e):
        self._hover_x = None
        self.update()

    def wheelEvent(self, e):
        if not self.dur:
            return super().wheelEvent(e)
        dy = e.angleDelta().y() or e.angleDelta().x()
        if e.modifiers() & Qt.KeyboardModifier.ControlModifier:
            self.zoom(1.25 if dy > 0 else 0.8, self._t(e.position().x()))
            e.accept()
        elif self.zoomed():
            span = self.v1 - self.v0
            self._set_view(self.v0 - dy / 120 * span * 0.12, span)
            e.accept()
        else:
            super().wheelEvent(e)       # yakın değilken sayfa kaysın

    def resizeEvent(self, e):
        self._strip = self._wave = None
        super().resizeEvent(e)

    # ------------------------------------------------------------------ önbellekli katmanlar
    def _render_strip(self, a: QRectF):
        pm = QPixmap(max(1, int(a.width())), max(1, int(a.height())))
        pm.fill(QColor(theme.current()["surface2"]))
        if self._thumbs and self.dur:
            p = QPainter(pm)
            n = len(self._thumbs)
            tile = max(40.0, a.height() * 16 / 9 * 0.9)
            k = max(1, int(a.width() / tile) + 1)
            for j in range(k):
                t = self.v0 + (j + 0.5) / k * (self.v1 - self.v0)
                th = self._thumbs[min(n - 1, int(t / self.dur * n))]
                if th.isNull():
                    continue
                target = QRectF(j * a.width() / k, 0, a.width() / k + 1, a.height())
                scale = max(target.width() / th.width(), target.height() / th.height())
                sw, sh = target.width() / scale, target.height() / scale
                p.drawPixmap(target, th, QRectF((th.width() - sw) / 2, (th.height() - sh) / 2, sw, sh))
            p.end()
        self._strip = pm
        self._strip_key = (int(a.width()), self.v0, self.v1)

    def _render_wave(self, wa: QRectF):
        import numpy as np

        th = theme.current()
        w, h = max(1, int(wa.width())), max(1, int(wa.height()))
        pm = QPixmap(w, h)
        pm.fill(Qt.GlobalColor.transparent)
        pk = self.peaks
        n = len(pk)
        # piksel başına bir sütun, tam sayı konumlarda: kesirli genişlikte çubuklar kenar yuvarlamasıyla
        # yarısı dolu yarısı çizgili görünüyordu
        t = self.v0 + np.arange(w + 1) / w * (self.v1 - self.v0)
        idx = np.clip((t / self.dur * n).astype(np.int64), 0, n - 1)
        vals = np.maximum.reduceat(pk, idx[:-1])     # her sütun: kendi zaman aralığının en yüksek tepesi
        p = QPainter(pm)
        on = QColor(th["accent2"])
        on.setAlpha(150)
        off = QColor(th["text"])
        off.setAlpha(34)
        mid = h // 2
        si = 0
        for x in range(w):
            tx = float(t[x])
            while si < len(self.segs) - 1 and tx >= self.segs[si][1]:
                si += 1
            keep = self.segs[si][2] if self.segs else True
            bh = max(1, int(float(vals[x]) * (mid - 1) + 0.5))
            p.fillRect(x, mid - bh, 1, bh * 2, on if keep else off)
        p.end()
        self._wave = pm
        self._wave_key = (w, self.v0, self.v1)

    def _ticks(self):
        span = self.v1 - self.v0
        for step in (0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600):
            if span / step <= max(4, self.width() / 90):
                return step
        return 3600

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        a = self._area()
        wa = self._wave_area()
        accent = QColor(th["accent"])
        f = p.font()
        f.setPointSizeF(max(7.0, f.pointSizeF() - 2))
        p.setFont(f)
        # cetvel
        if self.dur:
            step = self._ticks()
            t = math.floor(self.v0 / step) * step
            p.setPen(QPen(QColor(th["muted"]), 1))
            while t <= self.v1 + 1e-6:
                x = self._x(t)
                if a.left() - 1 <= x <= a.right() + 1:
                    p.drawLine(QPointF(x, RULER - 5), QPointF(x, RULER))
                    p.drawText(QRectF(x + 3, 0, 80, RULER - 3), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignBottom,
                               fmt.clock(t, ms=step < 1))
                t += step
        # film şeridi
        path = QPainterPath()
        path.addRoundedRect(a, 8, 8)
        p.save()
        p.setClipPath(path)
        if self._strip is None or self._strip_key != (int(a.width()), self.v0, self.v1):
            self._render_strip(a)
        p.drawPixmap(a.topLeft(), self._strip)
        p.fillRect(a, QColor(0, 0, 0, 40))
        hatch = QBrush(QColor(255, 255, 255, 38), Qt.BrushStyle.BDiagPattern)
        danger = QColor(theme.DANGER)
        danger.setAlpha(55)
        for s, en, keep in self.segs:      # çıkarılan parçalar: karartılmış + çizgili
            if keep or en < self.v0 or s > self.v1:
                continue
            x1, x2 = self._x(s), self._x(en)
            r = QRectF(x1, a.top(), max(1.0, x2 - x1), a.height())
            p.fillRect(r, QColor(10, 0, 3, 190))
            p.fillRect(r, hatch)
            p.fillRect(r, danger)
        p.restore()
        # dalga formu
        if self.peaks is not None and len(self.peaks) and self.dur:
            if self._wave is None or self._wave_key != (int(wa.width()), self.v0, self.v1):
                self._render_wave(wa)
            p.drawPixmap(wa.topLeft(), self._wave)
        else:
            p.setPen(QPen(QColor(th["border"]), 1, Qt.PenStyle.DotLine))
            p.drawLine(QPointF(wa.left(), wa.center().y()), QPointF(wa.right(), wa.center().y()))
        # kenarlık + seçili parça + sınır tutamaçları
        p.setPen(QPen(QColor(th["border"]), 1))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawRoundedRect(a, 8, 8)
        if 0 <= self.sel < len(self.segs):
            s, en, keep = self.segs[self.sel]
            x1, x2 = max(a.left(), self._x(s)), min(a.right(), self._x(en))
            if x2 > x1:
                p.setPen(QPen(accent if keep else QColor(theme.DANGER), 2))
                p.drawRoundedRect(QRectF(x1 + 1, a.top() + 1, x2 - x1 - 2, a.height() - 2), 6, 6)
        for i in range(1, len(self.segs)):
            x = self._x(self.segs[i][0])
            if not (a.left() <= x <= a.right()):
                continue
            hot = self._drag == ("edge", i) or (self._hover_x is not None and abs(self._hover_x - x) <= HANDLE)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor("#ffe08a") if hot else QColor("#f5c542"))
            wdt = 6 if hot else 4
            p.drawRoundedRect(QRectF(x - wdt / 2, a.top() - 3, wdt, a.height() + 6), 2, 2)
            p.setBrush(QColor(0, 0, 0, 120))
            for k in (-6, 0, 6):        # tutamaç çentikleri
                p.drawRect(QRectF(x - 1, a.center().y() + k - 1, 2, 2))
        if not self.dur:
            return
        if self._hover_x is not None and a.left() <= self._hover_x <= a.right() and self._drag is None:
            p.setPen(QPen(QColor(255, 255, 255, 70), 1, Qt.PenStyle.DashLine))
            p.drawLine(QPointF(self._hover_x, a.top()), QPointF(self._hover_x, wa.bottom()))
            ht = fmt.clock(self._t(self._hover_x), ms=True)
            tw = p.fontMetrics().horizontalAdvance(ht) + 10
            bx = min(a.right() - tw, max(a.left(), self._hover_x - tw / 2))
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(0, 0, 0, 170))
            p.drawRoundedRect(QRectF(bx, a.bottom() - 18, tw, 16), 4, 4)
            p.setPen(QColor("#ffffff"))
            p.drawText(QRectF(bx, a.bottom() - 18, tw, 16), Qt.AlignmentFlag.AlignCenter, ht)
        # oynatma imleci
        x = self._x(self.pos)
        if a.left() - 1 <= x <= a.right() + 1:
            p.setPen(QPen(QColor("#ffffff"), 2))
            p.drawLine(QPointF(x, a.top() - 2), QPointF(x, wa.bottom() + 2))
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor("#ffffff"))
            tri = QPainterPath()
            tri.moveTo(x - 6, RULER - 2)
            tri.lineTo(x + 6, RULER - 2)
            tri.lineTo(x, RULER + 6)
            tri.closeSubpath()
            p.drawPath(tri)
        if self.zoomed():   # görünüm şeridi: tüm videonun neresine bakıldığı
            bar = QRectF(a.left(), self.height() - 3, a.width(), 2)
            p.fillRect(bar, QColor(255, 255, 255, 25))
            p.fillRect(QRectF(a.left() + self.v0 / self.dur * a.width(), bar.top(),
                              max(6.0, (self.v1 - self.v0) / self.dur * a.width()), 2), accent)
