"""Mayın tarlası tahtası (çizim + fare). Kurallar amara/games.py'de.

- Sol tık aç, sağ tık bayrak, açık sayıya sol/orta tık: çevresini aç (bayraklar tamamsa).
- Açılan boş alan tıklanan yerden dalga gibi yayılır; mayına basınca öteki mayınlar uzaklığa göre sırayla belirir;
  kazanınca tahtada çapraz bir ışık geçer. Animasyonlar kapalıysa hepsi anında.
"""
import math
import time

from PySide6.QtCore import QPointF, QRectF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QFont, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import QSizePolicy, QWidget

from .. import fonts, frames, games, theme
from ..settings import settings

GAP = 2
OPEN_MS = 0.13            # bir karenin açılma süresi
WAVE_MS = 0.018           # dalga: halka başına gecikme
NUM_DARK = ["", "#6ea8ff", "#5fd08a", "#ff6b6b", "#b18cff", "#ffa24c", "#4fd6d0", "text", "muted"]
NUM_LIGHT = ["", "#2563eb", "#15803d", "#dc2626", "#7c3aed", "#c2410c", "#0f766e", "text", "muted"]


class MineField(QWidget):
    started = Signal()
    changed = Signal()            # bayrak / açılan kare sayısı değişti
    finished = Signal(bool)       # kazandı mı

    def __init__(self):
        super().__init__()
        sp = QSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        sp.setHeightForWidth(True)
        self.setSizePolicy(sp)
        self.setMouseTracking(True)
        self.game = games.Mines(9, 9, 10)
        self._t_open = {}           # kare → açılma anı (animasyon)
        self._t_end = 0.0           # kazanma ışığının başladığı an
        self._hover = -1
        self._press = None          # (kare, düğme)
        self._anim = QTimer(self)
        frames.bind(self._anim, 16)
        self._anim.timeout.connect(self._tick)

    # ------------------------------------------------------------------ oyun
    def new_game(self, w: int, h: int, n: int):
        self.game = games.Mines(w, h, n)
        self._t_open.clear()
        self._t_end = 0.0
        self._press = None
        self.updateGeometry()
        self.update()
        self.changed.emit()

    # ------------------------------------------------------------------ boyut
    def _cell(self, width: int | None = None) -> float:
        w = self.width() if width is None else width
        return max(14.0, min(36.0, math.floor((w - GAP) / self.game.w)))

    def hasHeightForWidth(self):
        return True

    def heightForWidth(self, w):
        return int(self._cell(w) * self.game.h + GAP)

    def sizeHint(self):
        from PySide6.QtCore import QSize

        return QSize(int(30 * self.game.w), int(30 * self.game.h))

    def minimumSizeHint(self):
        from PySide6.QtCore import QSize

        return QSize(int(14 * self.game.w + GAP), int(14 * self.game.h + GAP))

    def _origin(self) -> QPointF:
        cs = self._cell()
        bw = cs * self.game.w
        return QPointF((self.width() - bw) / 2.0, 0.0)

    def _at(self, pos) -> int:
        cs = self._cell()
        o = self._origin()
        x = int((pos.x() - o.x()) // cs)
        y = int((pos.y() - o.y()) // cs)
        if 0 <= x < self.game.w and 0 <= y < self.game.h:
            return self.game.idx(x, y)
        return -1

    # ------------------------------------------------------------------ fare
    def mouseMoveEvent(self, e):
        i = self._at(e.position())
        if i != self._hover:
            self._hover = i
            self.update()

    def leaveEvent(self, e):
        self._hover = -1
        self.update()

    def mousePressEvent(self, e):
        i = self._at(e.position())
        self._press = (i, e.button()) if i >= 0 else None
        self.update()

    def mouseReleaseEvent(self, e):
        press, self._press = self._press, None
        i = self._at(e.position())
        if press is None or i != press[0] or i < 0 or self.game.over:
            self.update()
            return
        g = self.game
        btn = press[1]
        first = not g.placed
        if btn == Qt.MouseButton.RightButton:
            if g.toggle_flag(i):
                from .. import sounds

                sounds.play("pop")
                self.changed.emit()
        elif btn in (Qt.MouseButton.LeftButton, Qt.MouseButton.MiddleButton):
            if g.state[i] == games.OPEN:
                opened = g.chord(i)
            elif btn == Qt.MouseButton.LeftButton and g.state[i] == games.HIDDEN:
                opened = g.reveal(i)
            else:
                opened = []
            if opened:
                if first:
                    self.started.emit()
                self._opened(i, opened)
        self.update()

    def _opened(self, origin: int, cells: list[int]):
        from .. import sounds

        now = time.monotonic()
        anim = bool(settings.get("animations"))
        ox, oy = self.game.xy(origin)
        for c in cells:
            x, y = self.game.xy(c)
            ring = max(abs(x - ox), abs(y - oy))
            self._t_open[c] = now + (min(ring * WAVE_MS, 0.45) if anim else -1.0)
        g = self.game
        if g.over and not g.won:                    # mayın: ötekiler uzaklığa göre belirsin
            ex, ey = g.xy(g.exploded)
            for c in range(g.w * g.h):
                if g.mine[c] and c != g.exploded:
                    x, y = g.xy(c)
                    d = math.hypot(x - ex, y - ey)
                    self._t_open[c] = now + (0.12 + min(d * 0.035, 1.1) if anim else -1.0)
            self._t_open[g.exploded] = now - 1.0
            sounds.play("error")
            self.finished.emit(False)
        elif g.won:
            self._t_end = now + (0.25 if anim else -10.0)
            self.finished.emit(True)
        else:
            sounds.play("tick")
        self.changed.emit()
        if anim:
            self._anim.start()

    def _tick(self):
        now = time.monotonic()
        busy = any(now - t0 < OPEN_MS for t0 in self._t_open.values())
        if self._t_end and now - self._t_end < 1.4:
            busy = True
        self.update()
        if not busy:
            self._anim.stop()

    def hideEvent(self, e):
        self._anim.stop()
        super().hideEvent(e)

    # ------------------------------------------------------------------ çizim
    def paintEvent(self, e):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        cur = theme.current()
        g = self.game
        cs = self._cell()
        o = self._origin()
        rad = max(2.0, cs * 0.16)
        now = time.monotonic()
        dark = cur.get("dark", True)
        nums = NUM_DARK if dark else NUM_LIGHT
        # kapalı kare yazı rengine doğru açılmış 'karo', açılmış kare zemine gömük: ikisi ilk bakışta ayrılsın
        hidden = QColor(theme.mix(cur["surface2"], cur["text"], 0.11 if dark else 0.10))
        hidden_top = QColor(theme.mix(hidden.name(), cur["text"], 0.18 if dark else 0.0)) if dark else hidden.lighter(106)
        open_c = QColor(theme.mix(cur["bg"], cur["surface"], 0.3) if dark else theme.mix(cur["bg"], cur["surface"], 0.7))
        hover_c = QColor(theme.mix(hidden.name(), cur["text"], 0.09))
        f = fonts.make(fonts.body(), max(8.0, cs * 0.42), fonts.safe_weight(fonts.body(), QFont.Weight.Bold))
        p.setFont(f)
        pressed = self._press[0] if self._press and self._press[1] == Qt.MouseButton.LeftButton else -1
        sweep = (now - self._t_end) / 1.2 if self._t_end and now >= self._t_end else -1.0
        for i in range(g.w * g.h):
            x, y = g.xy(i)
            r = QRectF(o.x() + x * cs + GAP / 2, o.y() + y * cs + GAP / 2, cs - GAP, cs - GAP)
            st = g.state[i]
            t0 = self._t_open.get(i)
            k = 1.0
            if st == games.OPEN or (g.over and not g.won and g.mine[i] and t0 is not None):
                k = 1.0 if t0 is None else max(0.0, min(1.0, (now - t0) / OPEN_MS))
            show_open = (st == games.OPEN or (g.over and not g.won and g.mine[i] and st != games.FLAG)) and k > 0
            if not show_open or k < 1.0:
                # kapalı kare: hafif kabarık (üstte ışık)
                c = hover_c if (i == self._hover and not g.over and st != games.OPEN) else hidden
                if i == pressed and st == games.HIDDEN:
                    c = open_c
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(c)
                p.drawRoundedRect(r, rad, rad)
                if i != pressed:
                    p.setPen(QPen(hidden_top, 1))
                    p.drawLine(QPointF(r.left() + rad, r.top() + 0.5), QPointF(r.right() - rad, r.top() + 0.5))
            if show_open:
                rr = r if k >= 1.0 else QRectF(r.center().x() - r.width() * (0.5 + 0.5 * k) / 2,
                                               r.center().y() - r.height() * (0.5 + 0.5 * k) / 2,
                                               r.width() * (0.5 + 0.5 * k), r.height() * (0.5 + 0.5 * k))
                p.setOpacity(k)
                bg = QColor(theme.DANGER) if i == g.exploded else open_c
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(bg)
                p.drawRoundedRect(rr, rad, rad)
                if g.mine[i]:
                    self._mine(p, rr, QColor("#140f12") if i == g.exploded else QColor(cur["text"]))
                elif g.count[i]:
                    col = nums[g.count[i]]
                    p.setPen(QColor(cur[col]) if col in ("text", "muted") else QColor(col))
                    p.drawText(rr, Qt.AlignmentFlag.AlignCenter, str(g.count[i]))
                p.setOpacity(1.0)
            if st == games.FLAG:
                wrong = g.over and not g.won and not g.mine[i]
                self._flag(p, r, QColor(cur["accent"]), wrong)
            if sweep >= 0 and sweep <= 1.2:          # kazandı: çapraz ışık
                d = (x + y) / max(1, g.w + g.h - 2)
                a = max(0.0, 1.0 - abs(sweep - d) * 6.0)
                if a > 0:
                    glow = QColor(cur["text"])
                    glow.setAlphaF(0.30 * a)
                    p.setPen(Qt.PenStyle.NoPen)
                    p.setBrush(glow)
                    p.drawRoundedRect(r, rad, rad)

    @staticmethod
    def _mine(p, r: QRectF, col: QColor):
        c = r.center()
        rad = r.width() * 0.22
        p.setPen(QPen(col, max(1.2, r.width() * 0.07), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
        for k in range(4):
            a = k * math.pi / 4
            dx, dy = math.cos(a) * rad * 1.55, math.sin(a) * rad * 1.55
            p.drawLine(QPointF(c.x() - dx, c.y() - dy), QPointF(c.x() + dx, c.y() + dy))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(col)
        p.drawEllipse(c, rad, rad)
        hl = QColor(255, 255, 255, 150) if col.lightness() < 128 else QColor(0, 0, 0, 90)
        p.setBrush(hl)
        p.drawEllipse(QPointF(c.x() - rad * 0.35, c.y() - rad * 0.35), rad * 0.28, rad * 0.28)

    @staticmethod
    def _flag(p, r: QRectF, col: QColor, wrong: bool):
        w = r.width()
        x0, y0 = r.left() + w * 0.36, r.top() + w * 0.22
        pole = QPen(QColor(col).darker(110), max(1.2, w * 0.07), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap)
        p.setPen(pole)
        p.drawLine(QPointF(x0, y0), QPointF(x0, r.top() + w * 0.78))
        p.drawLine(QPointF(x0 - w * 0.12, r.top() + w * 0.78), QPointF(x0 + w * 0.22, r.top() + w * 0.78))
        path = QPainterPath(QPointF(x0, y0))
        path.lineTo(x0 + w * 0.38, y0 + w * 0.13)
        path.lineTo(x0, y0 + w * 0.28)
        path.closeSubpath()
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(col)
        p.drawPath(path)
        if wrong:                                   # yanlış bayrak: üstüne çarpı
            p.setPen(QPen(QColor(theme.DANGER), max(1.5, w * 0.09), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap))
            p.drawLine(QPointF(r.left() + w * 0.2, r.top() + w * 0.2), QPointF(r.right() - w * 0.2, r.bottom() - w * 0.2))
            p.drawLine(QPointF(r.right() - w * 0.2, r.top() + w * 0.2), QPointF(r.left() + w * 0.2, r.bottom() - w * 0.2))
