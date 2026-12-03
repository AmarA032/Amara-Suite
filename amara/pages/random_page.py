import random

from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QLabel, QSpinBox

from .. import sounds
from ..i18n import t
from ..widgets.basic import Card, Segmented, button, hbox, label, toggle_row
from .base import Page

FACES = "⚀⚁⚂⚃⚄⚅"
_rng = random.SystemRandom()


class RandomPage(Page):
    max_width = 760

    def build(self):
        num = self.add(Card())
        num.add(label("rnd.number", "Section"))
        self.lo, self.hi, self.count = QSpinBox(), QSpinBox(), QSpinBox()
        for sp, v in ((self.lo, 1), (self.hi, 100)):
            sp.setRange(-1_000_000_000, 1_000_000_000)
            sp.setValue(v)
            sp.setFixedWidth(140)
        self.count.setRange(1, 100)
        self.count.setFixedWidth(80)
        row, self.unique = toggle_row("rnd.unique", True)
        num.add(hbox(label("rnd.min", "FieldLabel"), self.lo, label("rnd.max", "FieldLabel"), self.hi,
                     label("rnd.count", "FieldLabel"), self.count, None))
        num.add(row)
        self.num_out = QLabel("—")
        self.num_out.setObjectName("Big")
        self.num_out.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.num_out.setWordWrap(True)
        self.num_out.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        num.add(self.num_out)
        b1 = button("rnd.generate", "Primary", "✦")
        b1.clicked.connect(self.gen_number)
        num.add(b1)

        dice = self.add(Card())
        dice.add(label("rnd.dice", "Section"))
        self.dice_n = Segmented(texts=["1", "2", "3", "4", "5", "6"], index=1)
        dice.add(hbox(label("rnd.dice_count", "FieldLabel"), self.dice_n, None))
        self.dice_out = QLabel(FACES[0] + FACES[5])
        self.dice_out.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.dice_out.setStyleSheet("font-family:'Segoe UI Symbol'; font-size:64pt;")
        dice.add(self.dice_out)
        self.dice_sum = label("", "Muted")
        self.dice_sum.setAlignment(Qt.AlignmentFlag.AlignCenter)
        dice.add(self.dice_sum)
        b2 = button("rnd.roll", "Primary", "⚄")
        b2.clicked.connect(self.roll)
        dice.add(b2)
        self._rolls = 0
        self._timer = QTimer(self)
        self._timer.setInterval(70)
        self._timer.timeout.connect(self._roll_step)

    def gen_number(self):
        lo, hi = sorted((self.lo.value(), self.hi.value()))
        n = self.count.value()
        if self.unique.isChecked():
            n = min(n, hi - lo + 1)
            vals = _rng.sample(range(lo, hi + 1), n)
        else:
            vals = [_rng.randint(lo, hi) for _ in range(n)]
        self.num_out.setText("  ".join(str(v) for v in vals))
        size = 40 if n == 1 else 22 if n <= 6 else 14
        from .. import theme

        self.num_out.setStyleSheet(f"font-family:'{theme.current().get('f_display', 'Georgia')}'; font-size:{size}pt;")
        sounds.play("success")

    def roll(self):
        if self._timer.isActive():
            return
        self._rolls = 0
        self._timer.start()

    def _roll_step(self):
        n = self.dice_n.index() + 1
        vals = [_rng.randint(1, 6) for _ in range(n)]
        self.dice_out.setText(" ".join(FACES[v - 1] for v in vals))
        self._rolls += 1
        sounds.play("tick", min_gap=0.0)
        if self._rolls >= 9:
            self._timer.stop()
            self.dice_sum.setText(t("rnd.sum", s=sum(vals)) if n > 1 else str(vals[0]))
            sounds.play("success")
