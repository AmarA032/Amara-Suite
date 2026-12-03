import ast
import operator as op

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QGridLayout, QLabel, QListWidget, QPushButton

from .. import sounds
from ..i18n import t
from ..settings import settings
from ..widgets.basic import Card, button, hbox, label, tip
from .base import Page

_OPS = {ast.Add: op.add, ast.Sub: op.sub, ast.Mult: op.mul, ast.Div: op.truediv, ast.Pow: op.pow,
        ast.Mod: op.mod, ast.USub: op.neg, ast.UAdd: op.pos}


def safe_eval(expr: str) -> float:
    """eval() yerine güvenli matematik: sadece sayı ve + - × ÷ ( ) %."""
    def ev(n):
        if isinstance(n, ast.Expression):
            return ev(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return n.value
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            a, b = ev(n.left), ev(n.right)
            if isinstance(n.op, ast.Pow) and abs(b) > 1000:
                raise ValueError("pow")
            return _OPS[type(n.op)](a, b)
        if isinstance(n, ast.UnaryOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.operand))
        raise ValueError("bad")
    return ev(ast.parse(expr, mode="eval"))


def to_py(expr: str) -> str:
    return expr.replace("×", "*").replace("÷", "/").replace("−", "-").replace("%", "/100").replace(",", ".")


def nice(v: float) -> str:
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e15:
        v = int(v)
    s = f"{v:.12g}" if isinstance(v, float) else str(v)
    return s.replace("-", "−")


KEYS = [["C", "⌫", "( )", "÷"], ["7", "8", "9", "×"], ["4", "5", "6", "−"], ["1", "2", "3", "+"],
        ["%", "0", ".", "="]]


class CalculatorPage(Page):
    max_width = 860

    def build(self):
        self.expr = ""
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        top = hbox(spacing=18)
        calc = Card(spacing=10)
        screen = Card(spacing=2)
        screen.setObjectName("Inset")
        self.preview = QLabel("")
        self.preview.setObjectName("Muted")
        self.preview.setAlignment(Qt.AlignmentFlag.AlignRight)
        from ..widgets.numroll import RollLabel

        self.display = RollLabel("0", 260)
        self.display.setObjectName("Big")
        self.display.setAlignment(Qt.AlignmentFlag.AlignRight)
        self.display.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        screen.add(self.preview)
        screen.add(self.display)
        calc.add(screen)
        grid = QGridLayout()
        grid.setSpacing(8)
        for r, row in enumerate(KEYS):
            for c, k in enumerate(row):
                b = QPushButton(k)
                b.setObjectName("CalcEq" if k == "=" else "CalcOp" if k in "÷×−+%( )C⌫" else "CalcBtn")
                b.setCursor(Qt.CursorShape.PointingHandCursor)
                b.setFocusPolicy(Qt.FocusPolicy.NoFocus)
                b.clicked.connect(lambda _=False, x=k: self.press(x))
                grid.addWidget(b, r, c)
        calc.add(grid)
        top.addWidget(calc, 3)

        hist = Card()
        clear = button("calc.clear_hist", "Ghost")
        clear.clicked.connect(self.clear_history)
        hist.add(hbox(label("calc.history", "Section"), None, clear))
        self.hist = QListWidget()
        self.hist.itemClicked.connect(lambda it: self._load(it.data(Qt.ItemDataRole.UserRole)))
        hist.add(self.hist)
        tip(self.hist, "calc.keys")
        tip(self.display, "calc.keys")
        top.addWidget(hist, 2)
        self.add(top)
        for line in settings.get("calc_history") or []:
            self._add_hist(line, save=False)

    def on_show(self):
        self.setFocus()

    def _refresh(self):
        self.display.setText(self.expr or "0")
        self.preview.setText("")
        if self.expr and self.expr[-1] not in "÷×−+(.":
            try:
                v = safe_eval(to_py(self._closed()))
                if self._closed() != self.expr or any(c in self.expr for c in "÷×−+%"):
                    self.preview.setText("= " + nice(v))
            except Exception:
                pass

    def _closed(self):
        return self.expr + ")" * max(0, self.expr.count("(") - self.expr.count(")"))

    def _load(self, value):
        self.expr = str(value)
        self._refresh()
        self.setFocus()

    def press(self, k):
        e = self.expr
        if k == "C":
            self.expr = ""
        elif k == "⌫":
            self.expr = e[:-1]
        elif k == "( )":
            opened = e.count("(") - e.count(")")
            self.expr = e + ("(" if opened <= 0 or (e and e[-1] in "÷×−+(") or not e else ")")
        elif k == "=":
            self.calculate()
            return
        elif k in "÷×+−":
            if e and e[-1] in "÷×+−":
                self.expr = e[:-1] + k
            elif e or k == "−":
                self.expr = e + k
        elif k == ".":
            tail = e.split("÷")[-1].split("×")[-1].split("+")[-1].split("−")[-1]
            if "." not in tail:
                self.expr = e + ("0." if not tail or tail[-1] in "()" else ".")
        else:
            self.expr = e + k
        self._refresh()

    def calculate(self):
        if not self.expr:
            return
        full = self._closed()
        try:
            v = safe_eval(to_py(full))
        except ZeroDivisionError:
            self.preview.setText(t("calc.div_zero"))
            sounds.play("error")
            return
        except Exception:
            self.preview.setText(t("calc.invalid"))
            sounds.play("error")
            return
        res = nice(v)
        self._add_hist(f"{full} = {res}")
        self.expr = res
        self.display.setText(res, mode="morph")         # ifade sonuca dönüşür (aynı karakterler uçar)
        self.preview.setText(full + " =")
        sounds.play("tick")

    def _add_hist(self, line, save=True):
        from PySide6.QtWidgets import QListWidgetItem

        it = QListWidgetItem(line)
        it.setData(Qt.ItemDataRole.UserRole, line.split(" = ")[-1])
        self.hist.insertItem(0, it)
        while self.hist.count() > 40:
            self.hist.takeItem(self.hist.count() - 1)
        if save:
            settings.set("calc_history", [self.hist.item(i).text() for i in range(self.hist.count() - 1, -1, -1)])

    def clear_history(self):
        self.hist.clear()
        settings.set("calc_history", [])

    def keyPressEvent(self, e):
        k, txt = e.key(), e.text()
        mapping = {"*": "×", "x": "×", "/": "÷", "-": "−", "+": "+", ",": ".", ".": ".", "%": "%"}
        if txt and txt.isdigit():
            self.press(txt)
        elif txt in mapping:
            self.press(mapping[txt])
        elif txt in "()":
            self.expr += txt
            self._refresh()
        elif k in (Qt.Key.Key_Return, Qt.Key.Key_Enter) or txt == "=":
            self.calculate()
        elif k == Qt.Key.Key_Backspace:
            self.press("⌫")
        elif k in (Qt.Key.Key_Escape, Qt.Key.Key_Delete):
            self.press("C")
        else:
            super().keyPressEvent(e)
