from PySide6.QtCore import Qt

from .. import sounds
from ..i18n import i18n, t
from ..widgets.basic import Card, button, label
from ..widgets.coin import Coin
from .base import Page


class CoinPage(Page):
    max_width = 640

    def build(self):
        self.counts = {"heads": 0, "tails": 0}
        card = self.add(Card())
        self.coin = Coin()
        self.coin.landed.connect(self._landed)
        card.add(self.coin)
        self.result = label("", "PageTitle")
        self.result.setAlignment(Qt.AlignmentFlag.AlignCenter)
        card.add(self.result)
        self.stats = label("", "Muted")
        self.stats.setAlignment(Qt.AlignmentFlag.AlignCenter)
        card.add(self.stats)
        self.btn = button("coin.flip", "Primary", "◉")
        self.btn.clicked.connect(self.flip)
        self.add(self.btn)
        i18n.bind(self, lambda w: w._retext())

    def _retext(self):
        self.coin.face_text = {"heads": t("coin.heads").upper(), "tails": t("coin.tails").upper()}
        self.coin.update()
        self.stats.setText(t("coin.stats", h=self.counts["heads"], t=self.counts["tails"]))

    def flip(self):
        if self.coin.busy():
            return
        self.btn.setEnabled(False)
        self.result.setText("…")
        sounds.play("tick")
        self.coin.flip()

    def _landed(self, side):
        self.counts[side] += 1
        self.result.setText(t(f"coin.{side}"))
        self._retext()
        self.btn.setEnabled(True)
        sounds.play("success")
