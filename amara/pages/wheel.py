"""Kura çarkı: her satıra bir isim, çevir, biri çıksın. Kura için 'çıkanı listeden çıkar' + 'baştan başla'."""
import random

from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QPlainTextEdit, QWidget

from .. import sounds
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, button, hbox, label, tip, toggle_row
from ..widgets.wheel import Wheel
from .base import Page

MAX_NAMES = 200


def parse_names(text: str) -> list[str]:
    return [s.strip() for s in text.splitlines() if s.strip()][:MAX_NAMES]


class WheelPage(Page):
    max_width = 1040

    def build(self):
        self.history: list[str] = []
        self._original = settings.get("wheel_original") or None   # çıkarmalardan önceki liste (baştan başla)

        # ---------------------------------------------------------------- sol: çark + sonuç
        left = Card()
        self.wheel = Wheel()
        self.wheel.setMinimumSize(400, 460)
        # dönerken başka sayfaya geçilirse tıklar orada çalmasın (sonuç yine kaydedilir)
        self.wheel.ticked.connect(lambda: sounds.play("tick", min_gap=0.025) if self.isVisible() else None)
        self.wheel.landed.connect(self._landed)
        self.wheel.clicked.connect(self.spin)
        left.lay.addWidget(self.wheel, 1)
        self.caption = label("wheel.ready", "Muted")
        self.caption.setAlignment(Qt.AlignmentFlag.AlignCenter)
        left.add(self.caption)
        self.result = label("", "PageTitle", wrap=True)
        self.result.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.result.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        left.add(self.result)

        # ---------------------------------------------------------------- sağ: isimler
        right = Card()
        right.add(label("wheel.names", "Section"))
        self.edit = QPlainTextEdit()
        i18n.bind(self.edit, lambda w: w.setPlaceholderText(t("wheel.placeholder")))
        self.edit.setMinimumHeight(240)
        saved = settings.get("wheel_names")
        if saved is None:                       # ilk açılış: örnek liste (ne yesek?)
            saved = [s.strip() for s in t("wheel.sample").split(",") if s.strip()]
        self.edit.setPlainText("\n".join(saved))
        self.edit.textChanged.connect(self._names_changed)
        right.lay.addWidget(self.edit, 1)
        self.count = label("", "Muted")
        right.add(self.count)
        row, self.remove = toggle_row("wheel.remove", bool(settings.get("wheel_remove")))
        tip(self.remove, "wheel.h.remove")
        self.remove.toggled.connect(lambda v: settings.set("wheel_remove", v))
        right.add(row)
        shuffle = button("wheel.shuffle", "Ghost", "⚄")
        shuffle.clicked.connect(self._shuffle)
        self.reset = button("wheel.reset", "Ghost", "↺")
        tip(self.reset, "wheel.h.reset")
        self.reset.clicked.connect(self._reset)
        right.add(hbox(shuffle, self.reset, None))
        self.hist = label("", "Muted", wrap=True)
        self.hist.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        right.add(self.hist)

        self.add(self.two_col(left, right, (3, 2)))
        self.spin_btn = button("wheel.spin", "Primary")
        self.spin_btn.clicked.connect(self.spin)
        self.add(self.spin_btn)
        i18n.bind(self, lambda w: w._retext())
        self._names_changed(save=False)

    # ------------------------------------------------------------------ isimler
    def names(self) -> list[str]:
        return parse_names(self.edit.toPlainText())

    def _names_changed(self, save=True):
        names = self.names()
        self.wheel.set_names(names)
        if save:
            settings.set("wheel_names", names)
        self.spin_btn.setEnabled(bool(names) and not self.wheel.busy())
        self._retext()

    def _retext(self):
        n = len(self.names())
        self.count.setText(t("wheel.count", n=n))
        self.wheel.empty_text = t("wheel.empty")
        self.wheel.update()
        self.hist.setText(t("wheel.history", list=", ".join(self.history)) if self.history else "")
        self.reset.setVisible(bool(self.history) or self._original is not None)

    def _shuffle(self):
        if self.wheel.busy():
            return
        names = self.names()
        random.SystemRandom().shuffle(names)
        self.edit.setPlainText("\n".join(names))

    def _reset(self):
        """Baştan başla: çıkarılan isimleri geri getir, çıkanlar listesini temizle."""
        if self.wheel.busy():
            return
        if self._original is not None:
            self.edit.setPlainText("\n".join(self._original))
        self._original = None
        settings.set("wheel_original", None)
        self.wheel.winner = -1
        self.history.clear()
        self.caption.setText(t("wheel.ready"))
        self.result.setText("")
        self._retext()

    # ------------------------------------------------------------------ çevir
    def spin(self):
        if self.wheel.busy():
            return
        k = self.wheel.winner                     # çarkta hâlâ vurgulu duran son çıkan (liste değişince -1 olur)
        if self.remove.isChecked() and 0 <= k < len(self.wheel.names):
            # kura: önceki çıkanı listeden çıkar, çark onsuz döner. Sırayla çıkarılır: aynı isim iki kez yazılmışsa
            # yalnız çıkan dilim gider
            names = list(self.wheel.names)
            if self._original is None:
                self._original = list(names)
                settings.set("wheel_original", self._original)
            del names[k]
            self.edit.blockSignals(True)
            self.edit.setPlainText("\n".join(names))
            self.edit.blockSignals(False)
            self._names_changed()
        if not self.names():
            from ..widgets.feel import shake

            shake(self.edit)
            return
        self.result.setText("")
        self.caption.setText("…")
        self.spin_btn.setEnabled(False)
        self.edit.setReadOnly(True)
        self.wheel.spin()

    def _landed(self, k):
        names = self.wheel.names
        self.spin_btn.setEnabled(True)
        self.edit.setReadOnly(False)
        if not (0 <= k < len(names)):
            return
        name = names[k]
        self.caption.setText(t("wheel.result"))
        self.result.setText(name)
        self.history.append(name)
        self._retext()
        if not self.isVisible():        # kullanıcı başka sayfada: kutlama orada patlamasın
            return
        sounds.play("success")
        bd = getattr(self.win, "backdrop", None)
        if bd is not None:
            QTimer.singleShot(0, bd.ufuk_pulse)
