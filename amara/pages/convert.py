from PySide6.QtCore import Qt
from PySide6.QtWidgets import QGridLayout, QSlider, QWidget

from .. import encode
from ..ffmpeg import VIDEO_EXTS
from ..i18n import i18n, t
from ..widgets.basic import Card, DropZone, FileChip, button, combo, field, hbox, label, tip
from ..widgets.encode_panel import EncodePanel
from ..workers import CRF_RANGE, ConvertJob, EncodeJob
from .base import Page, media_info

CODEC_KEYS = [f"conv.codec.{c}" for c in ConvertJob.CODECS]
ENC_MODES = ["auto", "cpu", "nvenc", "amf", "qsv"]
HEIGHTS = [0, 2160, 1440, 1080, 720, 480, 360]
FPS = [0, 24, 25, 30, 50, 60]


class ConvertPage(Page):
    def build(self):
        self.src = None
        self.info = {}
        self.mode = self.mode_switch(self._mode_changed)
        self.drop = DropZone("drop.video", VIDEO_EXTS, icon="")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)
        self.tracks = label("", "Muted")
        self.tracks.hide()
        i18n.bind(self.tracks, lambda w: w.setText(self.tracks_text(self.info)))
        self.add(self.tracks)

        # ---------------------------------------------------------- Klasik
        card = self.classic = self.add(Card(spacing=20, margins=(26, 22, 26, 24)))
        grid = QGridLayout()
        grid.setHorizontalSpacing(36)
        grid.setVerticalSpacing(22)
        grid.setColumnStretch(0, 1)
        grid.setColumnStretch(1, 1)
        self.codec = combo(CODEC_KEYS)
        self.codec.currentIndexChanged.connect(self._codec_changed)
        self.enc = combo([f"enc.{m}" for m in ENC_MODES])
        self.res = combo(["conv.same"])
        for h in HEIGHTS[1:]:
            self.res.addItem(f"{h}p")
        self.fps = combo(["conv.same"])
        for f in FPS[1:]:
            self.fps.addItem(f"{f} fps")
        for i, (k, w) in enumerate((("conv.codec", self.codec), ("conv.encoder_l", self.enc),
                                    ("conv.resolution", self.res), ("conv.fps", self.fps))):
            box = QWidget()
            box.setLayout(field(k, w))
            grid.addWidget(box, i // 2, i % 2)
        card.add(grid)

        self.crf_box = QWidget()
        cl = hbox()
        self.crf_label = label("", "FieldLabel")
        self.crf_label.setFixedWidth(90)
        self.crf = QSlider(Qt.Orientation.Horizontal)
        self.crf.valueChanged.connect(self._crf_text)
        tip(self.crf, "conv.crf_hint")
        tip(self.crf_label, "conv.crf_hint")
        cl.addWidget(self.crf_label)
        cl.addWidget(self.crf, 1)
        self.crf_box.setLayout(cl)
        card.add(self.crf_box)

        # ---------------------------------------------------------- Gelişmiş
        self.adv = self.add(Card(spacing=16, margins=(26, 20, 26, 24)))
        self.panel = EncodePanel(encode.CONVERT_PRESETS, "adv_convert", "web_1080")
        self.adv.add(self.panel)

        self.btn = button("conv.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        i18n.bind(self, lambda w: w._crf_text())
        self._codec_changed(0)
        self._mode_changed(self.mode.index())

    def _mode_changed(self, i):
        self.classic.setVisible(i == 0)
        self.adv.setVisible(i == 1)

    def _cleared(self):
        self.src, self.info = None, {}
        self.tracks.hide()
        self.panel.set_info({})

    def set_file(self, path):
        self.src = path
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.probe_async(path, self._probed)

    def _probed(self, path, info):
        if path != self.src:
            return
        self.info = info
        self.chip.set_file(path, media_info(info))
        text = self.tracks_text(info)
        self.tracks.setText(text)
        self.tracks.setVisible(bool(text))
        self.panel.set_info(info)

    def _codec(self):
        return ConvertJob.CODECS[self.codec.currentIndex()]

    def _codec_changed(self, _):
        c = self._codec()
        rng = CRF_RANGE.get(c)
        self.crf_box.setVisible(rng is not None)
        self.enc.setEnabled(c in ("h264", "hevc"))
        self.res.setEnabled(c != "mp3")
        self.fps.setEnabled(c != "mp3")
        if rng:
            lo, hi, default = rng
            self.crf.blockSignals(True)
            self.crf.setRange(lo, hi)
            self.crf.setValue(default)
            self.crf.blockSignals(False)
            self._crf_text()

    def _crf_text(self, *_):
        self.crf_label.setText(f"CRF {self.crf.value()}")

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg():
            return
        if self.mode.index() == 1:
            job = EncodeJob(self.src, self.panel.options())
        else:
            job = ConvertJob(self.src, self._codec(), ENC_MODES[self.enc.currentIndex()], self.crf.value(),
                             HEIGHTS[self.res.currentIndex()], FPS[self.fps.currentIndex()])
        self.run_job(job, self.bar, self.log, self.btn)
