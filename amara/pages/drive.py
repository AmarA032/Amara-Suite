import re

from PySide6.QtWidgets import QApplication, QLineEdit

from ..i18n import i18n, t
from ..notify import notify
from ..widgets.basic import Card, button, label, tip
from .base import Page

_FILE = re.compile(r"(?:file/d/|folders/|open\?id=|uc\?(?:[^#]*&)?id=|/d/)([a-zA-Z0-9_-]{20,})")
_DOC = re.compile(r"docs\.google\.com/(document|spreadsheets|presentation)/d/([a-zA-Z0-9_-]{20,})")
_EXPORT = {"document": "docx", "spreadsheets": "xlsx", "presentation": "pptx"}


def convert(url: str) -> str:
    url = url.strip()
    m = _DOC.search(url)
    if m:
        kind, fid = m.groups()
        return f"https://docs.google.com/{kind}/d/{fid}/export?format={_EXPORT[kind]}"
    if "folders/" in url:
        return ""
    m = _FILE.search(url)
    return f"https://drive.google.com/uc?export=download&id={m.group(1)}" if m else ""


class DrivePage(Page):
    def build(self):
        card = self.add(Card(spacing=10, margins=(26, 22, 26, 24)))
        card.add(label("drive.share", "FieldLabel"))
        self.inp = QLineEdit()
        self.inp.setClearButtonEnabled(True)
        self.inp.setPlaceholderText("https://drive.google.com/file/d/…/view?usp=sharing")
        self.inp.textChanged.connect(self._convert)
        tip(self.inp, "drive.hint")
        card.add(self.inp)
        card.lay.addSpacing(14)
        card.add(label("drive.direct", "FieldLabel"))
        self.out = QLineEdit()
        self.out.setReadOnly(True)
        i18n.bind(self.out, lambda w: w.setPlaceholderText(t("drive.auto")))
        tip(self.out, "drive.types")
        card.add(self.out)
        self.status = label("", "Muted")
        card.add(self.status)
        self.copy = button("drive.copy", "Primary")
        self.copy.setEnabled(False)
        self.copy.clicked.connect(self._copy)
        self.add(self.copy)

    def _convert(self, text):
        res = convert(text) if text.strip() else ""
        self.out.setText(res)
        self.copy.setEnabled(bool(res))
        if not text.strip():
            self.status.setText("")
        elif "folders/" in text:
            self.status.setText(t("drive.folder"))
        else:
            self.status.setText(t("drive.ok") if res else t("drive.bad"))

    def _copy(self):
        QApplication.clipboard().setText(self.out.text())
        notify(t("drive.copied"), "", "success")
