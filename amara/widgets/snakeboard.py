"""Yılan tahtası. Kurallar amara/games.py'de (Snake).

- Ok tuşları / WASD yön, Boşluk duraklat/devam, Enter yeniden başlat.
- Mantık sabit adımla ilerler (hız ayarı); çizim akıcılık ayarındaki kare hızında, iki adım arasını kaydırarak çizer
  (animasyonlar kapalıysa yalnız adımlarda). Odak kaçınca / sayfa gizlenince oyun kendiliğinden durur.
"""
import math
import time

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QPainter, QPainterPath, QPen, QRadialGradient
from PySide6.QtWidgets import QSizePolicy, QWidget

from .. import fonts, frames, games, theme
from ..settings import settings

SPEEDS = {"slow": 150, "normal": 110, "fast": 75}          # ms / adım
KEYS = {Qt.Key.Key_Up: "up", Qt.Key.Key_W: "up", Qt.Key.Key_Down: "down", Qt.Key.Key_S: "down",
        Qt.Key.Key_Left: "left", Qt.Key.Key_A: "left", Qt.Key.Key_Right: "right", Qt.Key.Key_D: "right"}


class SnakeBoard(QWidget):
    score_changed = Signal(int)
    ate = Signal()
    over = Signal(int, bool)          # skor, tahtayı doldurdu mu

    def __init__(self):
        super().__init__()
        sp = QSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        sp.setHeightForWidth(True)
        self.setSizePolicy(sp)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.speed = "normal"
        self.walls = True
        self.state = "ready"              # ready | run | paused | over
        self.texts = {"ready": "", "paused": "", "over": "", "again": ""}
        self.game = games.Snake(walls=self.walls)
        self._last_step = time.monotonic()
        self._burst = []                  # (x, y, t0) yem yeme parıltısı
        self._dead_at = 0.0
        self._step = QTimer(self)
        self._step.setTimerType(Qt.TimerType.PreciseTimer)
        self._step.timeout.connect(self._advance)
        self._frame = QTimer(self)
        frames.bind(self._frame, 16)
        self._frame.timeout.connect(self.update)

    # ------------------------------------------------------------------ boyut
    def _cell(self, width=None) -> float:
        w = self.width() if width is None else width
        return max(12.0, min(32.0, math.floor(w / self.game.w)))

    def hasHeightForWidth(self):
        return True

    def heightForWidth(self, w):
        return int(self._cell(w) * self.game.h)

    def sizeHint(self):
        from PySide6.QtCore import QSize

        return QSize(28 * self.game.w, 28 * self.game.h)

    def minimumSizeHint(self):
        from PySide6.QtCore import QSize

        return QSize(12 * self.game.w, 12 * self.game.h)

    def _board(self) -> QRectF:
        cs = self._cell()
        bw, bh = cs * self.game.w, cs * self.game.h
        return QRectF((self.width() - bw) / 2.0, 0.0, bw, bh)

    # ------------------------------------------------------------------ oyun
    def new_game(self):
        self._step.stop()
        self._frame.stop()
        self.game = games.Snake(walls=self.walls)
        self.state = "ready"
        self._burst.clear()
        self._dead_at = 0.0
        self.score_changed.emit(0)
        self.update()

    def set_speed(self, key: str):
        self.speed = key if key in SPEEDS else "normal"
        self._step.setInterval(SPEEDS[self.speed])

    def _run(self):
        self.state = "run"
        self._step.setInterval(SPEEDS[self.speed])
        self._last_step = time.monotonic()
        self._step.start()
        if settings.get("animations"):
            self._frame.start()
        self.update()

    def pause(self):
        if self.state == "run":
            self.state = "paused"
            self._step.stop()
            self._frame.stop()
            self.update()

    def _advance(self):
        res = self.game.step()
        self._last_step = time.monotonic()
        if res == "eat":
            hx, hy = self.game.body[0]
            self._burst.append((hx, hy, self._last_step))
            self.score_changed.emit(self.game.score)
            self.ate.emit()
        elif res in ("dead", "won"):
            if res == "won":
                self.score_changed.emit(self.game.score)
            self.state = "over"
            self._dead_at = self._last_step
            self._step.stop()
            if not settings.get("animations"):
                self._frame.stop()
            else:       # kırmızı parlama sönene kadar çiz (bu arada yeni oyun başladıysa durdurma)
                QTimer.singleShot(900, lambda: self._frame.stop() if self.state != "run" else None)
            self.over.emit(self.game.score, res == "won")
        if not self._frame.isActive():
            self.update()

    # ------------------------------------------------------------------ klavye
    def keyPressEvent(self, e):
        k = e.key()
        if k in KEYS:
            if self.state == "over":
                return
            self.game.turn(games.DIRS[KEYS[k]])
            if self.state in ("ready", "paused"):
                self._run()
            e.accept()
            return
        if k == Qt.Key.Key_Space:
            if self.state == "run":
                self.pause()
            elif self.state in ("ready", "paused"):
                self._run()
            e.accept()
            return
        if k in (Qt.Key.Key_Return, Qt.Key.Key_Enter) and self.state == "over":
            self.new_game()
            e.accept()
            return
        super().keyPressEvent(e)

    def mousePressEvent(self, e):
        self.setFocus(Qt.FocusReason.MouseFocusReason)
        super().mousePressEvent(e)

    def focusOutEvent(self, e):
        self.pause()
        super().focusOutEvent(e)

    def hideEvent(self, e):
        self.pause()
        super().hideEvent(e)

    # ------------------------------------------------------------------ çizim
    @staticmethod
    def _food_color(cur) -> QColor:
        """Yem: temanın ikinci rengi; renksiz palette (Ufuk) ufuk ışığının sıcak turuncusu, göz onu bulsun."""
        c = QColor(cur.get("accent2") or cur["accent"])
        return c if c.hsvSaturationF() > 0.15 else QColor("#ffad5c")

    def _points(self, f: float) -> list[QPointF]:
        """Gövdenin çizgi noktaları (kare biriminde, merkezler): baş öne, kuyruk arkaya f kadar kayar."""
        g = self.game
        body, prev = g.body, g.prev

        def unwrap(a, b):   # b'yi a'nın komşusu olacak şekilde aç (duvarsız geçişte tahtanın öbür ucu)
            dx, dy = b[0] - a[0], b[1] - a[1]
            if abs(dx) > 1:
                dx = -1 if dx > 0 else 1
            if abs(dy) > 1:
                dy = -1 if dy > 0 else 1
            return a[0] + dx, a[1] + dy

        moving = self.state == "run" and len(prev) and prev[0] != body[0]
        if not moving:
            return [QPointF(x + 0.5, y + 0.5) for x, y in body]
        h0 = prev[0]
        h1 = unwrap(h0, body[0])
        pts = [QPointF(h0[0] + (h1[0] - h0[0]) * f + 0.5, h0[1] + (h1[1] - h0[1]) * f + 0.5)]
        pts += [QPointF(x + 0.5, y + 0.5) for x, y in body[1:]]
        if len(body) == len(prev):            # yemeden ilerledi: kuyruk eski yerinden çekiliyor
            t0 = prev[-1]
            t1 = unwrap(t0, body[-1])
            pts.append(QPointF(t0[0] + (t1[0] - t0[0]) * f + 0.5, t0[1] + (t1[1] - t0[1]) * f + 0.5))
        return pts

    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        cur = theme.current()
        g = self.game
        cs = self._cell()
        b = self._board()
        now = time.monotonic()
        # zemin + silik nokta ızgarası
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QColor(theme.mix(cur["bg"], cur["surface"], 0.6)))
        p.drawRoundedRect(b, 10, 10)
        dot = QColor(cur["text"])
        dot.setAlphaF(0.07)
        p.setBrush(dot)
        for y in range(g.h):
            for x in range(g.w):
                p.drawEllipse(QPointF(b.left() + (x + 0.5) * cs, b.top() + (y + 0.5) * cs), 1.1, 1.1)
        if g.walls:
            edge = QColor(cur["text"])
            edge.setAlphaF(0.18)
            p.setPen(QPen(edge, 1.5))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawRoundedRect(b.adjusted(0.75, 0.75, -0.75, -0.75), 10, 10)
        p.save()
        clip = QPainterPath()
        clip.addRoundedRect(b, 10, 10)
        p.setClipPath(clip)
        acc = QColor(cur["accent"])
        # yem: nabız gibi atan ışıklı nokta
        if g.food:
            fx, fy = g.food
            c = QPointF(b.left() + (fx + 0.5) * cs, b.top() + (fy + 0.5) * cs)
            pulse = 0.5 + 0.5 * math.sin(now * 5.0) if self.state == "run" and settings.get("animations") else 0.6
            food = self._food_color(cur)
            halo = QRadialGradient(c, cs * 0.9)
            hc = QColor(food)
            hc.setAlphaF(0.35 + 0.25 * pulse)
            halo.setColorAt(0.0, hc)
            hc2 = QColor(food)
            hc2.setAlphaF(0.0)
            halo.setColorAt(1.0, hc2)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(halo)
            p.drawEllipse(c, cs * 0.9, cs * 0.9)
            p.setBrush(food)
            rr = cs * (0.26 + 0.04 * pulse)
            p.drawEllipse(c, rr, rr)
        # yılan: baştan kuyruğa incelen, renk kuyruğa doğru zemine karışan kalın çizgi
        f = 1.0
        if self.state == "run" and settings.get("animations"):
            f = max(0.0, min(1.0, (now - self._last_step) / (SPEEDS[self.speed] / 1000.0)))
        pts = self._points(f)
        n = len(pts)
        width = cs * 0.74
        dead = self.state == "over" and not g.won
        tail_col = QColor(theme.mix(acc.name(), cur["bg"], 0.55))
        for i in range(n - 1):
            a, c2 = pts[i], pts[i + 1]
            if abs(a.x() - c2.x()) > 1.01 or abs(a.y() - c2.y()) > 1.01:
                continue                      # tahtanın öbür ucuna geçiş: çizgiyi kes
            k = i / max(1, n - 2)
            col = QColor(theme.mix(acc.name(), tail_col.name(), k))
            if dead:
                col = QColor(theme.mix(col.name(), theme.DANGER, 0.55))
            p.setPen(QPen(col, width * (1.0 - 0.28 * k), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap,
                          Qt.PenJoinStyle.RoundJoin))
            p.drawLine(QPointF(b.left() + a.x() * cs, b.top() + a.y() * cs),
                       QPointF(b.left() + c2.x() * cs, b.top() + c2.y() * cs))
        if n:
            head = QPointF(b.left() + pts[0].x() * cs, b.top() + pts[0].y() * cs)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(QColor(theme.mix(acc.name(), theme.DANGER, 0.55)) if dead else acc)
            p.drawEllipse(head, width * 0.52, width * 0.52)
            dx, dy = g.dir
            eye = QColor(cur["bg"])
            p.setBrush(eye)
            for side in (-1, 1):
                ex = head.x() + dx * width * 0.18 - dy * side * width * 0.22
                ey = head.y() + dy * width * 0.18 + dx * side * width * 0.22
                p.drawEllipse(QPointF(ex, ey), width * 0.09, width * 0.09)
        # yeme parıltısı
        live = []
        for bx, by, t0 in self._burst:
            age = now - t0
            if age > 0.45:
                continue
            live.append((bx, by, t0))
            c = QPointF(b.left() + (bx + 0.5) * cs, b.top() + (by + 0.5) * cs)
            ring = self._food_color(cur)
            ring.setAlphaF(max(0.0, 0.7 * (1 - age / 0.45)))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.setPen(QPen(ring, 2))
            p.drawEllipse(c, cs * (0.4 + 1.6 * age), cs * (0.4 + 1.6 * age))
        self._burst = live
        # öldü: kısa kırmızı parlama
        if dead and settings.get("animations"):
            a = max(0.0, 0.35 - (now - self._dead_at) * 0.5)
            if a > 0:
                red = QColor(theme.DANGER)
                red.setAlphaF(a)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(red)
                p.drawRect(b)
        p.restore()
        # bilgi katmanı
        if self.state != "run":
            msg = {"ready": self.texts["ready"], "paused": self.texts["paused"],
                   "over": self.texts["over"]}.get(self.state, "")
            sub = self.texts["again"] if self.state == "over" else ""
            shade = QColor(cur["bg"])
            shade.setAlphaF(0.55)
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(shade)
            p.drawRoundedRect(b, 10, 10)
            # yazı tahtanın üst kısmında: yılan ortadan başlıyor, üstüne binmesin
            top = QRectF(b.left() + 20, b.top(), b.width() - 40, b.height() * 0.40)
            p.setPen(QColor(cur["text"]))
            p.setFont(fonts.make(fonts.display(), max(14.0, cs * 0.75)))
            p.drawText(top.adjusted(0, 0, 0, -cs * 0.6 if sub else 0),
                       Qt.AlignmentFlag.AlignHCenter | Qt.AlignmentFlag.AlignBottom | Qt.TextFlag.TextWordWrap, msg)
            if sub:
                p.setPen(QColor(cur["muted"]))
                p.setFont(fonts.make(fonts.body(), max(9.0, cs * 0.42)))
                p.drawText(QRectF(top.left(), top.bottom() - cs * 0.45, top.width(), cs * 1.2),
                           Qt.AlignmentFlag.AlignHCenter | Qt.AlignmentFlag.AlignTop, sub)
