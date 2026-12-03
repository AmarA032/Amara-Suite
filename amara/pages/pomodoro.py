import time
from pathlib import Path

from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtWidgets import QFileDialog, QHBoxLayout, QLabel, QPushButton, QSlider, QSpinBox, QWidget

from .. import APP_NAME, fmt, sounds
from ..ffmpeg import AUDIO_EXTS
from ..i18n import i18n, t
from ..notify import notify
from ..settings import settings
from ..widgets.basic import Card, Segmented, button, hbox, label, primary_style
from ..widgets.dial import Dial
from .base import Page

MODES = {"work": ("#ff5a6e", "pomo.work", [15, 25, 50]),
         "short": ("#4ade80", "pomo.short", [3, 5, 10]),
         "long": ("#60a5fa", "pomo.long", [10, 15, 30])}
ORDER = ["work", "short", "long"]


class PomodoroPage(Page):
    def build(self):
        self.mode = "work"
        self.running = False
        self.end_at = 0.0
        self.left = 0
        self.done_count = 0
        self._player = None

        left = Card()
        self.dial = Dial()
        left.add(self.dial)
        self.seg_mode = Segmented([MODES[m][1] for m in ORDER])
        self.seg_mode.changed.connect(lambda i: self.set_mode(ORDER[i]))
        left.add(hbox(None, self.seg_mode, None))
        self.start_btn = QPushButton()
        self.start_btn.setObjectName("Primary")
        self.start_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.start_btn.clicked.connect(self.toggle)
        primary_style(self.start_btn)
        self.start_btn.setMinimumWidth(170)   # yanında iki düğme daha var; 260 dar pencerede kartı taşırıyordu
        reset = button("pomo.reset", "", "↺")
        reset.clicked.connect(self.reset)
        skip = button("pomo.skip", "Ghost", "⏭")
        skip.clicked.connect(self.finish)
        left.add(hbox(self.start_btn, reset, skip))
        self.dots = QLabel()
        self.dots.setAlignment(Qt.AlignmentFlag.AlignCenter)
        left.add(self.dots)

        right = Card()
        right.add(label("pomo.duration", "Section"))
        self.chips_box = QWidget()
        self.chips = QHBoxLayout(self.chips_box)
        self.chips.setContentsMargins(0, 0, 0, 0)
        right.add(self.chips_box)
        self.custom = QSpinBox()
        self.custom.setRange(1, 180)
        i18n.bind(self.custom, lambda w: w.setSuffix(" " + t("pomo.min")))
        self.custom.valueChanged.connect(self._custom_changed)
        right.add(hbox(label("pomo.custom", "FieldLabel"), self.custom, None))
        self.goal = QSpinBox()
        self.goal.setRange(1, 12)
        self.goal.setValue(int(settings.get("pomo_goal") or 4))
        self.goal.valueChanged.connect(lambda v: (settings.set("pomo_goal", v), self._dots()))
        right.add(hbox(label("pomo.goal", "FieldLabel"), self.goal, None))

        right.add(label("pomo.sound", "Section"))
        self.snd_mode = Segmented(["pomo.s.default", "pomo.s.file", "pomo.s.off"],
                                  index=["default", "file", "off"].index(settings.get("pomo_sound") or "default"))
        self.snd_mode.changed.connect(self._snd_mode)
        right.add(self.snd_mode)
        self.file_box = QWidget()
        fl = QHBoxLayout(self.file_box)
        fl.setContentsMargins(0, 0, 0, 0)
        self.file_lb = label("", "Muted")
        pick = button("pomo.pick", "Ghost", "♪")
        pick.clicked.connect(self._pick_sound)
        fl.addWidget(self.file_lb, 1)
        fl.addWidget(pick)
        right.add(self.file_box)
        self.s_start = QSlider(Qt.Orientation.Horizontal)
        self.s_start.setRange(0, 600)
        self.s_start.setValue(int(settings.get("pomo_sound_start") or 0))
        self.s_len = QSlider(Qt.Orientation.Horizontal)
        self.s_len.setRange(1, 60)
        self.s_len.setValue(int(settings.get("pomo_sound_len") or 8))
        self.s_start_lb, self.s_len_lb = label("", "Muted"), label("", "Muted")
        for lb in (self.s_start_lb, self.s_len_lb):
            lb.setFixedWidth(60)
        self.s_start.valueChanged.connect(lambda v: (settings.set("pomo_sound_start", v), self._snd_labels()))
        self.s_len.valueChanged.connect(lambda v: (settings.set("pomo_sound_len", v), self._snd_labels()))
        self.file_opts = QWidget()
        from PySide6.QtWidgets import QVBoxLayout

        fo = QVBoxLayout(self.file_opts)
        fo.setContentsMargins(0, 0, 0, 0)
        fo.addLayout(hbox(label("pomo.s_start", "FieldLabel"), self.s_start, self.s_start_lb))
        fo.addLayout(hbox(label("pomo.s_len", "FieldLabel"), self.s_len, self.s_len_lb))
        right.add(self.file_opts)
        self.vol = QSlider(Qt.Orientation.Horizontal)
        self.vol.setRange(0, 100)
        self.vol.setValue(int(settings.get("pomo_volume") or 80))
        self.vol.valueChanged.connect(lambda v: settings.set("pomo_volume", v))
        self.vol_row = QWidget()
        self.vol_row.setLayout(hbox(label("pomo.volume", "FieldLabel"), self.vol))
        right.add(self.vol_row)
        test = button("pomo.test", "", "▶")
        test.clicked.connect(self.play_sound)
        right.add(test)
        right.lay.addStretch(1)
        self.add(self.two_col(left, right))

        self.timer = QTimer(self)
        self.timer.setInterval(250)
        self.timer.timeout.connect(self._tick)
        i18n.bind(self, lambda w: w._retext())
        self._snd_mode(self.snd_mode.index(), save=False)
        self.set_mode("work")

    # ------------------------------------------------------------------ süreler
    def minutes(self, mode=None) -> int:
        return int(settings.get(f"pomo_{mode or self.mode}") or MODES[mode or self.mode][2][1])

    def _build_chips(self):
        while self.chips.count():
            it = self.chips.takeAt(0)
            w = it.widget()
            if w:
                w.hide()
                w.setParent(None)
                w.deleteLater()
        cur = self.minutes()
        presets = MODES[self.mode][2]
        seg = Segmented(texts=[f"{m} {t('pomo.min')}" for m in presets], index=-1)
        for b, m in zip(seg.buttons, presets):
            b.setChecked(m == cur)
        seg.changed.connect(lambda i, ps=presets: self.custom.setValue(ps[i]))
        self.chips.addWidget(seg)
        self.custom.blockSignals(True)
        self.custom.setValue(cur)
        self.custom.blockSignals(False)

    def _custom_changed(self, v):
        settings.set(f"pomo_{self.mode}", v)
        self._build_chips()
        if not self.running:
            self.left = v * 60
            self._update_dial()

    def set_mode(self, mode):
        self.mode = mode
        self.running = False
        self.timer.stop()
        self.seg_mode.set_index(ORDER.index(mode))
        self.left = self.minutes() * 60
        self._build_chips()
        self._retext()

    # ------------------------------------------------------------------ çalışma
    def toggle(self):
        if self.running:
            self.running = False
            self.left = max(0, round(self.end_at - time.monotonic()))
            self.timer.stop()
        else:
            if self.left <= 0:
                self.left = self.minutes() * 60
            self.running = True
            self.end_at = time.monotonic() + self.left
            self.timer.start()
        self._retext()

    def reset(self):
        self.running = False
        self.timer.stop()
        self.left = self.minutes() * 60
        self._retext()

    def _tick(self):
        left = max(0, round(self.end_at - time.monotonic()))
        if left != self.left:
            self.left = left
            self._update_dial()
        if left <= 0:
            self.finish()

    def finish(self):
        was = self.mode
        self.running = False
        self.timer.stop()
        self.play_sound()
        if was == "work":
            self.done_count += 1
            goal = self.goal.value()
            if self.done_count % goal == 0:
                notify(t("pomo.n.long_title"), t("pomo.n.long_body", n=self.done_count), "success", sound=False)
                self.set_mode("long")
            else:
                notify(t("pomo.n.short_title"), t("pomo.n.short_body"), "success", sound=False)
                self.set_mode("short")
        else:
            notify(t("pomo.n.work_title"), t("pomo.n.work_body"), "info", sound=False)
            self.set_mode("work")

    def _update_dial(self):
        self.dial.set_time(self.minutes() * 60, self.left)
        if self.running:
            self.win.setWindowTitle(f"{fmt.clock(self.left)} · {t(MODES[self.mode][1])} — {APP_NAME}")
        else:
            self.win.setWindowTitle(APP_NAME)

    def _dots(self):
        goal = self.goal.value()
        done = self.done_count % goal if self.done_count % goal or not self.done_count else goal
        dots = "".join("●" if i < done else "○" for i in range(goal))
        self.dots.setText(f"<span style='font-size:16pt; color:{MODES['work'][0]}; letter-spacing:4px'>{dots}</span>"
                          f"<br><span style='color:gray'>{t('pomo.done', n=self.done_count)}</span>")

    def _retext(self):
        color, key, _ = MODES[self.mode]
        self.dial.set_mode(color, t(key))
        self.start_btn.setText(("❚❚  " + t("pomo.pause")) if self.running else ("▶  " + t("pomo.start")))
        self._build_chips()
        self._update_dial()
        self._dots()
        self._snd_labels()

    # ------------------------------------------------------------------ ses
    def _snd_mode(self, i, save=True):
        mode = ["default", "file", "off"][i]
        if save:
            settings.set("pomo_sound", mode)
        self.file_box.setVisible(mode == "file")
        self.file_opts.setVisible(mode == "file")
        self.vol_row.setVisible(mode == "file")
        self._snd_labels()

    def _snd_labels(self):
        f = settings.get("pomo_sound_file")
        self.file_lb.setText(Path(f).name if f else t("pomo.no_file"))
        self.s_start_lb.setText(fmt.clock(self.s_start.value()))
        self.s_len_lb.setText(f"{self.s_len.value()} s")

    def _pick_sound(self):
        pattern = " ".join(f"*{x}" for x in sorted(AUDIO_EXTS))
        f, _ = QFileDialog.getOpenFileName(self, t("pomo.pick"), "", f"Audio ({pattern})")
        if f:
            settings.set("pomo_sound_file", f)
            self._snd_labels()

    def play_sound(self):
        mode = settings.get("pomo_sound")
        if mode == "off":
            return
        f = settings.get("pomo_sound_file")
        if mode != "file" or not f or not Path(f).exists():
            sounds.play("alarm", force=True)
            return
        from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer

        if self._player is None:
            self._player = QMediaPlayer(self)
            self._out = QAudioOutput(self)
            self._player.setAudioOutput(self._out)
            self._stop_timer = QTimer(self)
            self._stop_timer.setSingleShot(True)
            self._stop_timer.timeout.connect(self._player.stop)
        self._out.setVolume(self.vol.value() / 100)
        self._player.stop()
        self._player.setSource(QUrl())
        start_ms = self.s_start.value() * 1000

        def go(status):
            from PySide6.QtMultimedia import QMediaPlayer as MP

            if status in (MP.MediaStatus.LoadedMedia, MP.MediaStatus.BufferedMedia):
                try:
                    self._player.mediaStatusChanged.disconnect(go)
                except TypeError:
                    pass
                self._player.setPosition(start_ms)
                self._player.play()
                self._stop_timer.start(self.s_len.value() * 1000)

        self._player.mediaStatusChanged.connect(go)
        self._player.setSource(QUrl.fromLocalFile(f))

    def shutdown(self):
        super().shutdown()
        if self._player:
            self._player.stop()
