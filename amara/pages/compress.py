from pathlib import Path

from PySide6.QtWidgets import QDoubleSpinBox, QWidget

from .. import encode
from ..ffmpeg import VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, combo, field, hbox, label, tip
from ..widgets.encode_panel import EncodePanel
from ..widgets.forms import FieldBox, grid, select, set_by_data
from ..widgets.image_opts import ImageOptions
from ..workers import IMG_COMPRESSIBLE, CompressJob
from .base import Page, media_info

IMG_TARGETS = ["same", "jpg", "webp", "avif", "png"]


class CompressPage(Page):
    def build(self):
        self.src = None
        self.mode = self.mode_switch(lambda _: self._refresh())
        self.drop = DropZone("drop.video_image", VIDEO_EXTS | IMG_COMPRESSIBLE, icon="⇲")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)
        self.tracks = label("", "Muted")
        self.tracks.hide()
        self.vinfo = {}
        i18n.bind(self.tracks, lambda w: w.setText(self.tracks_text(self.vinfo)))
        self.add(self.tracks)

        # ---------------------------------------------------------- Klasik
        card = self.classic = self.add(Card(spacing=18, margins=(26, 22, 26, 24)))
        card.add(label("comp.mode", "FieldLabel"))
        self.level = Segmented([f"comp.m.{m}" for m in CompressJob.MODES], index=1)
        self.level.changed.connect(self._level_changed)
        for b, m in zip(self.level.buttons, CompressJob.MODES):  # açıklamalar ipucunda
            tip(b, f"comp.h.{m}")
        tip(self.level.buttons[-1], "comp.discord_hint")
        card.add(self.level)

        self.target_box = QWidget()
        self.mb = QDoubleSpinBox()
        self.mb.setRange(0.5, 4000)
        self.mb.setDecimals(1)
        self.mb.setValue(10)
        self.mb.setSuffix(" MB")
        self.mb.setFixedWidth(130)
        quick = []
        for v in (8, 10, 25, 50, 100):
            b = button("", "Ghost")
            b.setText(f"{v} MB")
            b.clicked.connect(lambda _=False, x=v: self.mb.setValue(x))
            quick.append(b)
        self.target_box.setLayout(hbox(self.mb, 10, *quick, None, spacing=4))
        card.add(self.target_box)

        self.enc = combo(["enc.auto", "enc.cpu"])
        self.enc.setFixedWidth(280)
        self.enc_row = QWidget()
        self.enc_row.setLayout(field("conv.encoder_l", self.enc))
        card.add(self.enc_row)

        # ---------------------------------------------------------- Gelişmiş (video)
        self.adv = self.add(Card(spacing=16, margins=(26, 20, 26, 24)))
        self.panel = EncodePanel(encode.COMPRESS_PRESETS, "adv_compress", "discord")
        self.adv.add(self.panel)
        # ---------------------------------------------------------- Gelişmiş (resim)
        self.adv_img = self.add(Card(spacing=16, margins=(26, 20, 26, 24)))
        self.img_target = select([f"comp.img.{x}" for x in IMG_TARGETS], data=IMG_TARGETS)
        set_by_data(self.img_target, settings.get("comp_img_target") or "same")
        self.img_target.currentIndexChanged.connect(self._img_target_changed)
        self.img_opts = ImageOptions("img_opts_compress")
        self.adv_img.add(grid([FieldBox("img.format", self.img_target, "comp.h.img_format"), None]))
        self.adv_img.add(self.img_opts)

        self.btn = button("comp.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._level_changed(1)
        self._refresh()

    # ------------------------------------------------------------------ görünüm
    def _is_img(self):
        return bool(self.src) and Path(self.src).suffix.lower() in IMG_COMPRESSIBLE

    def _src_fmt(self):
        ext = Path(self.src).suffix.lower()[1:] if self.src else "jpg"
        return {"jpeg": "jpg", "tif": "tiff", "bmp": "png"}.get(ext, ext)

    def _img_fmt(self):
        tg = self.img_target.currentData()
        return self._src_fmt() if tg == "same" else tg

    def _img_target_changed(self, _):
        settings.set("comp_img_target", self.img_target.currentData())
        self.img_opts.set_target(self._img_fmt())

    def _refresh(self):
        adv = self.mode.index() == 1
        img = self._is_img()
        self.classic.setVisible(not adv)
        self.adv.setVisible(adv and not img)
        self.adv_img.setVisible(adv and img)
        if img:
            self.img_opts.set_target(self._img_fmt())

    def _level_changed(self, i):
        m = CompressJob.MODES[i]
        self.target_box.setVisible(m == "target")
        self.enc_row.setVisible(m != "target")

    def _cleared(self):
        self.src = None
        self.vinfo = {}
        self.tracks.hide()
        self.panel.set_info({})
        self._refresh()

    def set_file(self, path):
        self.src = path
        is_img = self._is_img()
        self.chip.set_file(path, t("common.image") if is_img else t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.tracks.hide()
        self._refresh()
        if not is_img:
            self.probe_async(path, self._probed)

    def _probed(self, path, info):
        if path != self.src:
            return
        self.chip.set_file(path, media_info(info))
        self.vinfo = info
        text = self.tracks_text(info)
        self.tracks.setText(text)
        self.tracks.setVisible(bool(text))
        self.panel.set_info(info)

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        is_img = self._is_img()
        if not is_img and not self.need_ffmpeg():
            return
        mode = CompressJob.MODES[self.level.index()]
        if self.mode.index() == 1:
            if is_img:
                o = self.img_opts.options()
                o["_target"] = self._img_fmt()
                job = CompressJob(self.src, mode, img_opts=o)
            else:
                job = CompressJob(self.src, mode, opts=self.panel.options())
        else:
            job = CompressJob(self.src, mode, self.mb.value(), ["auto", "cpu"][self.enc.currentIndex()])
        self.run_job(job, self.bar, self.log, self.btn)
