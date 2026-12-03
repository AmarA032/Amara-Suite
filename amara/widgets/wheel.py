"""Kura çarkı: isimler dilim dilim; çevirince hızlı başlar, uzun ve yumuşak yavaşlar, ibre her dilimde 'tık' eder.
Kazanan ÖNCEDEN SystemRandom ile seçilir, çark ona doğru döner (sonuç animasyona bağlı değil, adil)."""
import math
import time

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer, QVariantAnimation, Signal
from PySide6.QtGui import QColor, QFont, QFontMetricsF, QPainter, QPainterPath, QPen, QRadialGradient
from PySide6.QtWidgets import QWidget

from .. import fonts, frames, games, theme
from ..settings import settings

SPIN_MS = 5600


def palette(n: int) -> list[QColor]:
    """Dilim renkleri: temanın vurgu renginden başlayıp renk çemberinde eşit aralıklı; komşular ayrışsın diye
    tek/çift dilimler hafif farklı parlaklıkta. Vurgu gri ise (Ufuk) ufuk ışığının turuncusundan başlar."""
    cur = theme.current()
    acc = QColor(cur["accent"])
    h0 = acc.hslHueF() if acc.hslSaturationF() > 0.2 and acc.hslHueF() >= 0 else 0.07
    dark = cur.get("dark", True)
    out = []
    for k in range(max(1, n)):
        h = (h0 + k / max(1, n)) % 1.0
        # parlaklığı değil doygunluğu değiştir: koyulaşan sarı zeytin yeşiline döner, bulanık durur
        s, v = (0.64, 0.84) if k % 2 == 0 else (0.50, 0.74)
        out.append(QColor.fromHsvF(h, s, v if dark else min(1.0, v + 0.08)))
    if n % 2 == 1 and n > 1:              # tek sayıda dilimde ilk ve son komşu: sonuncuyu biraz ayır
        out[-1] = QColor.fromHsvF(out[-1].hsvHueF(), 0.42, 0.66 if dark else 0.76)
    return out


class Wheel(QWidget):
    ticked = Signal()          # ibre bir dilim sınırından geçti
    landed = Signal(int)       # durduğu dilim
    clicked = Signal()

    def __init__(self):
        super().__init__()
        self.setMinimumSize(300, 300)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.names: list[str] = []
        self.rotation = 0.0
        self.winner = -1                  # son duruşta seçilen dilim (vurgulanır)
        self.empty_text = ""
        self._from = self._to = 0.0
        self._last_idx = -1
        self._flap = 0.0                  # ibre esnemesi (derece), her tıkta çarpar ve söner
        self._won_at = 0.0
        self._fits = {}                   # (isim, punto, alan) → (font, sığdırılmış yazı)
        self._anim = QVariantAnimation(self)
        self._anim.setStartValue(0.0)
        self._anim.setEndValue(1.0)
        self._anim.valueChanged.connect(self._step)
        self._anim.finished.connect(self._finish)
        self._glow = QTimer(self)         # kazananın parlaması ve ibrenin sönmesi (dönüşten sonra kısa süre)
        frames.bind(self._glow, 16)
        self._glow.timeout.connect(self._glow_tick)

    # ------------------------------------------------------------------ dışarıdan
    def set_names(self, names: list[str]):
        if names != self.names:
            self.names = list(names)
            self.winner = -1
            self.update()

    def busy(self) -> bool:
        return self._anim.state() == QVariantAnimation.State.Running

    def spin(self, winner: int | None = None) -> int:
        """Çevir; kazananın sırasını verir (-1: isim yok)."""
        n = len(self.names)
        if self.busy() or n == 0:
            return -1
        win = games.wheel_pick(n) if winner is None else winner
        anim_on = bool(settings.get("animations"))
        self.rotation %= 360.0
        self._from = self.rotation
        self._to = games.wheel_target(self.rotation, n, win, turns=5 if anim_on else 1)
        self._pending = win
        self.winner = -1
        self._last_idx = games.wheel_index(self.rotation, n)
        self._anim.setDuration(SPIN_MS if anim_on else 700)
        self._anim.start()
        return win

    # ------------------------------------------------------------------ hareket
    def _step(self, v):
        v = float(v)
        ease = 1.0 - (1.0 - v) ** 4           # hızlı başla, uzun yumuşak yavaşla
        self.rotation = self._from + (self._to - self._from) * ease
        idx = games.wheel_index(self.rotation, len(self.names))
        if idx != self._last_idx:
            self._last_idx = idx
            self._flap = min(22.0, self._flap + 14.0)
            self.ticked.emit()
        self._flap *= 0.82
        self.update()

    def _finish(self):
        self.rotation = self._to % 360.0
        self.winner = games.wheel_index(self.rotation, len(self.names))
        self._won_at = time.monotonic()
        if settings.get("animations"):
            self._glow.start()
        self.update()
        self.landed.emit(self.winner)

    def _glow_tick(self):
        self._flap *= 0.8
        if time.monotonic() - self._won_at > 1.6:
            self._glow.stop()
            self._flap = 0.0
        self.update()

    def mouseReleaseEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton and self.rect().contains(e.position().toPoint()):
            self.clicked.emit()

    def hideEvent(self, e):
        self._glow.stop()
        super().hideEvent(e)

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        # Arapça arayüzde hizalama aynalanıp yazılar kenar yerine göbeğe yapışmasın: çizim düzeni hep soldan sağa
        # (yazının kendisi yine kendi yönünde okunur)
        p.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        cur = theme.current()
        r = min(self.width(), self.height() - 16) / 2.0 * 0.86     # hale için çevrede pay kalsın
        c = QPointF(self.width() / 2.0, self.height() / 2.0 + 8)
        n = len(self.names)
        # yumuşak ışık halesi (vurgu renginde); widget kenarında kesilip köşeli iz bırakmasın diye kenara sığar
        hr = min(r * 1.22, c.x(), self.width() - c.x(), c.y(), self.height() - c.y())
        halo = QRadialGradient(c, hr)
        acc = QColor(cur["accent"])
        a = QColor(acc)
        a.setAlphaF(0.20)
        halo.setColorAt(min(0.95, r / hr * 0.92), a)
        a2 = QColor(acc)
        a2.setAlphaF(0.0)
        halo.setColorAt(1.0, a2)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(halo)
        p.drawEllipse(c, hr, hr)
        disc = QRectF(c.x() - r, c.y() - r, 2 * r, 2 * r)
        if n == 0:
            p.setBrush(QColor(cur["surface2"]))
            p.setPen(QPen(QColor(cur["border"]), 2, Qt.PenStyle.DashLine))
            p.drawEllipse(disc)
            p.setPen(QColor(cur["muted"]))
            p.setFont(fonts.make(fonts.body(), 11))
            p.drawText(disc.adjusted(r * 0.25, 0, -r * 0.25, 0), Qt.AlignmentFlag.AlignCenter | Qt.TextFlag.TextWordWrap,
                       self.empty_text)
            self._pointer(p, c, r, cur)
            return
        cols = palette(n)
        s = 360.0 / n
        glow_f = 0.0
        if self.winner >= 0:
            glow_f = max(0.0, 1.0 - (time.monotonic() - self._won_at) / 1.6) if settings.get("animations") else 0.0
        # dilimler: Qt açısı saat yönünün tersine ve 3 yönünden başlar; bizimki tepeden saat yönünde
        for k in range(n):
            start = self.rotation + k * s
            path = QPainterPath(c)
            path.arcTo(disc, 90.0 - start, -s)
            path.closeSubpath()
            col = QColor(cols[k])
            if self.winner >= 0 and k != self.winner:
                col = col.darker(170)
            p.setBrush(col)
            p.setPen(Qt.PenStyle.NoPen)
            p.drawPath(path)
        # ayraç çizgileri (zemin renginde, dilimler kesilmiş gibi)
        if n > 1:
            p.setPen(QPen(QColor(cur["bg"]), max(1.5, r / 120.0)))
            for k in range(n):
                ang = math.radians(self.rotation + k * s)
                p.drawLine(c, QPointF(c.x() + r * math.sin(ang), c.y() - r * math.cos(ang)))
        # yazılar: dilimin ortasından dışa doğru, kenara yakın
        chord = 2 * r * math.sin(math.radians(min(s, 179.0) / 2.0))
        pt = max(7.0, min(17.0, chord * 0.30, r / 11.0))
        if chord * 0.5 >= 9:
            room = r * 0.66                  # yazı alanı: göbekten sonra başlar, kenara (ve ibreye) değmez
            for k in range(n):
                f, text = self._fit(self.names[k], pt, room)
                fm = QFontMetricsF(f)
                p.setFont(f)
                mid = (self.rotation + (k + 0.5) * s) % 360.0
                p.save()
                p.translate(c)
                col = QColor(cols[k])
                if self.winner >= 0 and k != self.winner:
                    col = col.darker(170)
                ink = QColor(theme.ink_on(col.name()))
                if self.winner >= 0 and k != self.winner:
                    ink.setAlphaF(0.55)
                p.setPen(ink)
                if mid <= 180.0:             # sağ yarı: merkezden dışa doğru okunur
                    p.rotate(mid - 90.0)
                    p.drawText(QRectF(r * 0.86 - room, -fm.height() / 2, room, fm.height()),
                               Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter, text)
                else:                        # sol yarı: ters durmasın, kenardan merkeze doğru okunur
                    p.rotate(mid + 90.0)
                    p.drawText(QRectF(-r * 0.86, -fm.height() / 2, room, fm.height()),
                               Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, text)
                p.restore()
        # kazanan dilime ışıklı kenar
        if self.winner >= 0:
            path = QPainterPath(c)
            path.arcTo(disc, 90.0 - (self.rotation + self.winner * s), -s)
            path.closeSubpath()
            w = QColor(cur["text"])
            w.setAlphaF(0.85)
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.setPen(QPen(w, 2.0 + 3.0 * glow_f))
            p.drawPath(path)
        # dış çember + göbek
        p.setBrush(Qt.BrushStyle.NoBrush)
        rim = QColor(cur["text"])
        rim.setAlphaF(0.22)
        p.setPen(QPen(rim, 2))
        p.drawEllipse(c, r, r)
        hub = r * 0.13
        g = QRadialGradient(QPointF(c.x() - hub * 0.3, c.y() - hub * 0.4), hub * 1.6)
        g.setColorAt(0.0, QColor(cur["surface2"]).lighter(150))
        g.setColorAt(1.0, QColor(cur["surface"]))
        p.setBrush(g)
        p.setPen(QPen(QColor(cur["border"]), 1.5))
        p.drawEllipse(c, hub, hub)
        p.setBrush(acc)
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(c, hub * 0.32, hub * 0.32)
        self._pointer(p, c, r, cur)

    def _fit(self, name: str, pt: float, room: float):
        """Yazıyı dilime sığdır: önce yazı küçülür (en çok %30), yine sığmazsa sonu '…' olur. Sonuç saklanır
        (dönerken her karede 200 isim için yeniden ölçmesin)."""
        key = (fonts.body(), name, round(pt, 1), round(room))
        hit = self._fits.get(key)
        if hit:
            return hit
        weight = fonts.safe_weight(fonts.body(), QFont.Weight.DemiBold)
        f = fonts.make(fonts.body(), pt, weight)
        wdt = QFontMetricsF(f).horizontalAdvance(name)
        if wdt > room:   # %5 pay: punto yuvarlanınca yazı bir iki piksel genişleyip kesilmesin
            f = fonts.make(fonts.body(), max(pt * 0.6, pt * room / wdt * 0.95), weight)
        text = QFontMetricsF(f).elidedText(name, Qt.TextElideMode.ElideRight, room + 1)
        if len(self._fits) > 800:
            self._fits.clear()
        self._fits[key] = (f, text)
        return f, text

    def _pointer(self, p, c, r, cur):
        """Tepede, aşağı bakan ibre; tıkta hafifçe yana esner."""
        p.save()
        tip = QPointF(c.x(), c.y() - r + r * 0.10)
        p.translate(tip.x(), tip.y() - r * 0.16)
        p.rotate(-self._flap)
        w, h = r * 0.085, r * 0.20
        path = QPainterPath()
        path.moveTo(0, h * 0.80)
        path.cubicTo(w * 0.35, h * 0.45, w, h * 0.05, w, -h * 0.12)
        path.arcTo(QRectF(-w, -h * 0.12 - w, 2 * w, 2 * w), 0, 180)
        path.cubicTo(-w, h * 0.05, -w * 0.35, h * 0.45, 0, h * 0.80)
        shadow = QColor(0, 0, 0, 110)
        p.translate(0, 2)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(shadow)
        p.drawPath(path)
        p.translate(0, -2)
        p.setBrush(QColor(cur["text"]))
        p.setPen(QPen(QColor(cur["bg"]), 1.2))
        p.drawPath(path)
        p.setBrush(QColor(cur["accent"]) if QColor(cur["accent"]).hslSaturationF() > 0.2 else QColor(cur["bg"]))
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(QPointF(0, -h * 0.12), w * 0.36, w * 0.36)
        p.restore()
