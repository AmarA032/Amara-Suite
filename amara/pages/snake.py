"""Yılan: ok tuşları / WASD. Hız (yavaş / normal / hızlı), duvarlar açık ya da kapalı, en iyi skor."""
from PySide6.QtCore import Qt, QTimer

from .. import fonts, sounds
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, Segmented, button, hbox, label, toggle_row
from ..widgets.snakeboard import SPEEDS, SnakeBoard
from .base import Page

SPEED_KEYS = list(SPEEDS)          # slow, normal, fast


class SnakePage(Page):
    max_width = 1000

    def build(self):
        top = self.add(Card())
        sp = settings.get("snake_speed")
        self.speed = Segmented([f"snake.{k}" for k in SPEED_KEYS],
                               index=SPEED_KEYS.index(sp) if sp in SPEED_KEYS else 1)
        self.speed.changed.connect(self._speed_changed)
        new = button("snake.new", "Ghost", "↺")
        new.clicked.connect(self.new_game)
        top.add(hbox(label("snake.speed", "FieldLabel"), self.speed, None, new))
        row, self.walls = toggle_row("snake.walls", settings.get("snake_walls") is not False)
        self.walls.toggled.connect(self._walls_changed)
        top.add(row)
        self.score_lb, self.best_lb = label("", ""), label("", "Muted")
        for lb in (self.score_lb, self.best_lb):
            lb.setFont(fonts.tabular(lb.font()))
        top.add(hbox(self.score_lb, 28, self.best_lb, None))

        card = self.add(Card())
        self.board = SnakeBoard()
        self.board.set_speed(SPEED_KEYS[self.speed.index()])
        self.board.walls = self.walls.isChecked()
        self.board.score_changed.connect(lambda n: self._score())
        self.board.ate.connect(lambda: sounds.play("tick", min_gap=0.0))
        self.board.over.connect(self._over)
        card.add(self.board)
        self.add(label("snake.hint", "Muted", wrap=True))
        self._record = False
        i18n.bind(self, lambda w: w._retext())
        self.board.new_game()

    def _retext(self):
        b = self.board
        b.texts = {"ready": t("snake.ready"), "paused": t("snake.paused"),
                   "over": t("snake.won") if b.game.won else t("snake.record" if self._record else "snake.over",
                                                               n=b.game.score),
                   "again": t("snake.again")}
        b.update()
        self._score()

    def _score(self):
        self.score_lb.setText(t("snake.score", n=self.board.game.score))
        self.best_lb.setText(t("snake.best", n=int(settings.get("snake_best") or 0)))

    def _speed_changed(self, i):
        settings.set("snake_speed", SPEED_KEYS[i])
        self.board.set_speed(SPEED_KEYS[i])
        self.board.setFocus()

    def _walls_changed(self, on):
        settings.set("snake_walls", bool(on))
        self.board.walls = bool(on)
        self.new_game()

    def new_game(self):
        self._record = False
        self.board.new_game()
        self._retext()
        self.board.setFocus(Qt.FocusReason.OtherFocusReason)

    def _over(self, score, won):
        best = int(settings.get("snake_best") or 0)
        self._record = score > best
        if self._record:
            settings.set("snake_best", score)
        self._retext()
        if won or self._record:
            sounds.play("success")
            bd = getattr(self.win, "backdrop", None)
            if bd is not None:
                QTimer.singleShot(0, bd.ufuk_pulse)
        else:
            sounds.play("error")

    def showEvent(self, e):
        super().showEvent(e)
        QTimer.singleShot(0, lambda: self.board.setFocus(Qt.FocusReason.OtherFocusReason))
