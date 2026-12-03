import random

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QLabel, QLineEdit

from .. import theme
from ..i18n import i18n, t
from ..widgets.basic import Card, button, hbox, label
from .base import Page

LEVELS = [(90, "#ff2d8f", "♥", "love.l5"), (70, "#ff6b9d", "♥", "love.l4"), (50, "#ffa8c5", "♡", "love.l3"),
          (30, "#a8a8c5", "◌", "love.l2"), (0, "#8b8ba5", "✕", "love.l1")]


_RNG = random.SystemRandom()


def score(a: str, b: str) -> int:
    """Her hesaplamada tamamen rastgele (isimlerin uzunluğu ya da harfleriyle bağı yok)."""
    x, y = sorted((a.strip().casefold(), b.strip().casefold()))
    if {x, y} == {"tuna", "sude"}:
        return 100
    return _RNG.randint(0, 100)


class LovePage(Page):
    max_width = 720

    def build(self):
        card = self.add(Card(spacing=16))
        self.a, self.b = QLineEdit(), QLineEdit()
        i18n.bind(self.a, lambda w: w.setPlaceholderText(t("love.you")))
        i18n.bind(self.b, lambda w: w.setPlaceholderText(t("love.them")))
        heart = QLabel("♥")
        heart.setStyleSheet("color:#ff6b9d; font-size:26pt;")
        card.add(hbox(self.a, heart, self.b))
        self.calc_btn = button("love.calc", "Primary")      # sonuç her harfte değişip zıplamasın: düğmeyle
        self.calc_btn.clicked.connect(self._calc)
        card.add(hbox(None, self.calc_btn, None))
        self.pct = QLabel("?")
        self.pct.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.icon = QLabel("")
        self.icon.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.msg = label("", "Muted")
        self.msg.setAlignment(Qt.AlignmentFlag.AlignCenter)
        res = self.add(Card(spacing=4, margins=(18, 24, 18, 24)))
        res.add(self.icon)
        res.add(self.pct)
        res.add(self.msg)
        self.a.textChanged.connect(self._reset)
        self.b.textChanged.connect(self._reset)
        self.a.returnPressed.connect(self._calc)
        self.b.returnPressed.connect(self._calc)
        self._last = None                   # dil değişince aynı sonuç kalsın (yeniden zar atılmasın)
        i18n.bind(self, lambda w: w._show(w._last))

    def _reset(self, *_):
        self._last = None
        self._show(None)

    def _calc(self, *_):
        a, b = self.a.text().strip(), self.b.text().strip()
        self._last = score(a, b) if a and b else None
        self._show(self._last)

    def _show(self, s):
        if s is None:
            self.pct.setText("?")
            self.pct.setStyleSheet(f"font-family:'{theme.current().get('f_display', 'Georgia')}'; font-size:64pt;"
                                   " color:rgba(255,107,157,0.35);")
            self.icon.setText("")
            self.msg.setText(t("love.enter"))
            return
        _, color, icon, key = next(lv for lv in LEVELS if s >= lv[0])
        self.pct.setText(f"%{s}" if i18n.lang == "tr" else f"{s}%")
        self.pct.setStyleSheet(f"font-family:'{theme.current().get('f_display', 'Georgia')}'; font-size:64pt; color:{color};")
        self.icon.setText(icon)
        self.icon.setStyleSheet(f"font-size:34pt; color:{color};")
        self.msg.setText(t(key))
