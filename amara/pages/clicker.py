from PySide6.QtCore import Qt, QTimer
from PySide6.QtWidgets import QDoubleSpinBox, QLineEdit, QPushButton, QSlider, QSpinBox, QStackedWidget, QWidget

from .. import sounds
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, LogPanel, Segmented, field, hbox, label, primary_style, tip, toggle_row
from ..workers import ClickerJob, HotkeyListener
from .base import Page


class ClickerPage(Page):
    def build(self):
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        card.add(label("clk.target", "FieldLabel"))
        self.mode = Segmented(["clk.mouse", "clk.keyboard"])
        self.mode.changed.connect(lambda i: self.which.setCurrentIndex(i))
        card.add(self.mode)
        self.which = QStackedWidget()
        self.mbtn = Segmented(["clk.left", "clk.right", "clk.middle"])
        self.key = QLineEdit("space")
        i18n.bind(self.key, lambda w: w.setPlaceholderText(t("clk.key_ph")))
        self.which.addWidget(self.mbtn)
        self.which.addWidget(self.key)
        self.which.setFixedHeight(46)
        card.add(self.which)

        self.cmin, self.cmax = QDoubleSpinBox(), QDoubleSpinBox()
        for sp, v in ((self.cmin, 7.0), (self.cmax, 9.5)):
            sp.setRange(0.5, 50)
            sp.setDecimals(1)
            sp.setSingleStep(0.5)
            sp.setValue(v)
            sp.setFixedWidth(90)
        self.limit = QSpinBox()
        self.limit.setRange(0, 1_000_000)
        self.limit.setFixedWidth(120)
        i18n.bind(self.limit, lambda w: w.setSpecialValueText(t("clk.unlimited")))
        dash = label("", "Muted")
        dash.setText("—")
        cps = QWidget()
        cps.setLayout(field("clk.cps", QWidget()))
        cps.layout().itemAt(1).widget().setLayout(hbox(self.cmin, dash, self.cmax, None, spacing=8))
        lim = QWidget()
        lim.setLayout(field("clk.limit", self.limit))
        card.lay.addSpacing(8)
        card.add(hbox(cps, 40, lim, None))
        self.jitter = QSlider(Qt.Orientation.Horizontal)
        self.jitter.setRange(0, 150)
        self.jitter.setValue(40)
        tip(self.jitter, "clk.jitter_hint")
        self.jitter_lb = label("", "Muted")
        self.jitter_lb.setFixedWidth(60)
        self.jitter.valueChanged.connect(lambda v: self.jitter_lb.setText(f"{v} ms"))
        self.jitter_lb.setText("40 ms")
        jl = label("clk.jitter", "FieldLabel")
        tip(jl, "clk.jitter_hint")
        card.add(hbox(jl, 12, self.jitter, self.jitter_lb))
        row, self.delay = toggle_row("clk.delay", True)
        card.add(row)

        self.count_lb = label("", "Big")
        self.count_lb.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.count_lb.setText("0")
        self.add(self.count_lb)
        self.hint = label("", "Muted")
        self.hint.setAlignment(Qt.AlignmentFlag.AlignCenter)
        i18n.bind(self.hint, lambda w: w.setText(t("clk.hotkey", key=settings.get("clicker_hotkey").upper())))
        self.add(self.hint)
        self._running = False
        self.btn = QPushButton()
        self.btn.setObjectName("Primary")
        self.btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.btn.clicked.connect(self.toggle)
        primary_style(self.btn)
        self.btn._clk_text = lambda: self.btn.setText(("■  " + t("clk.stop")) if self._running else ("▶  " + t("clk.start")))
        i18n.bind(self.btn, lambda w: w._clk_text())
        tip(self.btn, "clk.warn")
        self.add(self.btn)
        self.add(label("clk.warn", "Warn", wrap=True))
        self.log = LogPanel()
        self.add(self.log)

        self._countdown = QTimer(self)
        self._countdown.setInterval(1000)
        self._countdown.timeout.connect(self._tick)
        self._left = 0
        self.hotkey = HotkeyListener(settings.get("clicker_hotkey") or "f6")
        self.hotkey.pressed.connect(self.toggle)
        if not self.hotkey.start():
            self.hint.setText(t("dep.missing", name="pynput"))

    def _set_running_ui(self, running):
        self._running = running
        self.btn._clk_text()

    def toggle(self):
        if self.busy():
            self.job.cancel()
            return
        if self._countdown.isActive():
            self._countdown.stop()
            self.count_lb.setText("0")
            self._set_running_ui(False)
            return
        if self.delay.isChecked():
            self._left = 3
            self.count_lb.setText("3…")
            self._set_running_ui(True)
            self._countdown.start()
            sounds.play("tick", force=True)
        else:
            self._go()

    def _tick(self):
        self._left -= 1
        if self._left <= 0:
            self._countdown.stop()
            self._go()
        else:
            self.count_lb.setText(f"{self._left}…")
            sounds.play("tick", force=True)

    def _go(self):
        mouse = self.mode.index() == 0
        job = ClickerJob("mouse" if mouse else "keyboard", ["left", "right", "middle"][self.mbtn.index()],
                         self.key.text(), self.cmin.value(), self.cmax.value(), self.jitter.value(), self.limit.value())
        job.count.connect(lambda n: self.count_lb.setText(f"{n:,}".replace(",", ".")))
        self._set_running_ui(True)
        self.run_job(job, None, self.log, None, on_done=lambda *_: self._set_running_ui(False), quiet=True)

    def shutdown(self):
        super().shutdown()
        self.hotkey.stop()
