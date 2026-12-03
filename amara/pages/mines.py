"""Mayın tarlası: Kolay / Orta / Zor / Özel (genişlik, yükseklik, mayın). Süre ve zorluk başına en iyi süre."""
import time

from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QSpinBox, QWidget

from .. import fonts, games, sounds
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, Segmented, button, hbox, label
from ..widgets.minefield import MineField
from .base import Page

LEVELS = ["easy", "medium", "hard", "custom"]


def clock(sec: float) -> str:
    sec = int(sec)
    return f"{sec // 60}:{sec % 60:02d}"


class MinesPage(Page):
    max_width = 1100

    def build(self):
        self._elapsed = 0.0
        self._since = None              # oyun sürerken: sürenin işlemeye başladığı an
        self._last_msg = ("", "")

        top = self.add(Card())
        lvl = settings.get("mines_level")
        self.level = Segmented([f"mines.{k}" for k in LEVELS], index=LEVELS.index(lvl) if lvl in LEVELS else 0)
        self.level.changed.connect(self._level_changed)
        new = button("mines.new", "Ghost", "↺")
        new.clicked.connect(self.new_game)
        top.add(hbox(label("mines.level", "FieldLabel"), self.level, None, new))
        # özel boyut
        cw, ch, cn = settings.get("mines_custom") or [20, 12, 40]
        self.cw, self.ch, self.cn = QSpinBox(), QSpinBox(), QSpinBox()
        self.cw.setRange(*games.W_RANGE)
        self.ch.setRange(*games.H_RANGE)
        for sp, v in ((self.cw, cw), (self.ch, ch)):
            sp.setValue(int(v))
            sp.setFixedWidth(90)
            sp.valueChanged.connect(self._custom_changed)
        self.cn.setFixedWidth(90)
        self.cn.setRange(1, games.max_mines(self.cw.value(), self.ch.value()))
        self.cn.setValue(int(cn))
        self.cn.valueChanged.connect(self._custom_changed)
        self.custom_row = QWidget()
        self.custom_row.setLayout(hbox(label("mines.width", "FieldLabel"), self.cw, 16,
                                       label("mines.height", "FieldLabel"), self.ch, 16,
                                       label("mines.count", "FieldLabel"), self.cn, None))
        top.add(self.custom_row)
        # durum: kalan mayın, süre, en iyi
        self.left_lb, self.time_lb, self.best_lb = label("", ""), label("", ""), label("", "Muted")
        for lb in (self.left_lb, self.time_lb, self.best_lb):
            lb.setFont(fonts.tabular(lb.font()))
        top.add(hbox(self.left_lb, 28, self.time_lb, 28, self.best_lb, None))

        board = self.add(Card())
        self.field = MineField()
        self.field.started.connect(self._started)
        self.field.changed.connect(self._status)
        self.field.finished.connect(self._finished)
        board.add(self.field)
        self.msg = label("", "Section")
        self.msg.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.msg.hide()
        board.add(self.msg)
        self.add(label("mines.hint", "Muted", wrap=True))

        self._clock = QTimer(self)
        self._clock.setInterval(250)
        self._clock.timeout.connect(self._status)
        i18n.bind(self, lambda w: w._status())
        self._level_changed(self.level.index(), save=False)

    # ------------------------------------------------------------------ ayarlar
    def _dims(self) -> tuple[int, int, int]:
        k = LEVELS[self.level.index()]
        if k == "custom":
            return self.cw.value(), self.ch.value(), self.cn.value()
        return games.LEVELS[k]

    def _level_changed(self, i, save=True):
        if save:
            settings.set("mines_level", LEVELS[i])
        self.custom_row.setVisible(LEVELS[i] == "custom")
        self.new_game()

    def _custom_changed(self, *_):
        self.cn.setMaximum(games.max_mines(self.cw.value(), self.ch.value()))
        settings.set("mines_custom", [self.cw.value(), self.ch.value(), self.cn.value()])
        if LEVELS[self.level.index()] == "custom":
            QTimer.singleShot(0, self.new_game)        # spinbox'ta hızlı yazarken tek seferde

    def _best_key(self) -> str:
        k = LEVELS[self.level.index()]
        if k == "custom":
            w, h, n = self._dims()
            return f"custom_{w}x{h}_{n}"
        return k

    # ------------------------------------------------------------------ oyun
    def new_game(self):
        self._clock.stop()
        self._elapsed, self._since = 0.0, None
        self.msg.hide()
        self.field.new_game(*self._dims())
        self._status()

    def _started(self):
        self._since = time.monotonic()
        self._clock.start()

    def _time(self) -> float:
        return self._elapsed + (time.monotonic() - self._since if self._since else 0.0)

    def _status(self):
        g = self.field.game
        self.left_lb.setText(t("mines.left", n=g.mines_left))
        self.time_lb.setText(t("mines.time", t=clock(self._time())))
        best = (settings.get("mines_best") or {}).get(self._best_key())
        self.best_lb.setText(t("mines.best", t=clock(best) if best else "—"))
        if self.msg.isVisible() and self._last_msg[0]:
            self.msg.setText(t(self._last_msg[0], t=self._last_msg[1]))

    def _finished(self, won):
        sec = self._time()
        self._elapsed, self._since = sec, None
        self._clock.stop()
        if won:
            bests = dict(settings.get("mines_best") or {})
            key = self._best_key()
            record = key not in bests or sec < bests[key]
            if record:
                bests[key] = round(sec, 2)
                settings.set("mines_best", bests)
            self._last_msg = ("mines.won_record" if record else "mines.won", clock(sec))
            sounds.play("success")
            bd = getattr(self.win, "backdrop", None)
            if bd is not None:
                QTimer.singleShot(0, bd.ufuk_pulse)
        else:
            self._last_msg = ("mines.lost", "")
        self.msg.setText(t(self._last_msg[0], t=self._last_msg[1]))
        self.msg.show()
        self._status()

    # sayfa gizliyken süre işlemesin (başka araca geçip dönünce kaldığı yerden)
    def hideEvent(self, e):
        if self._since is not None:
            self._elapsed += time.monotonic() - self._since
            self._since = None
            self._clock.stop()
        super().hideEvent(e)

    def showEvent(self, e):
        super().showEvent(e)
        g = self.field.game
        if g.placed and not g.over and self._since is None:
            self._since = time.monotonic()
            self._clock.start()
