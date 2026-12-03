from ..ffmpeg import IMAGE_EXTS
from ..i18n import t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, button, label, tip, toggle_row
from ..widgets.forms import FieldBox, grid, select, set_by_data
from ..widgets.image_opts import ImageOptions, size_row
from ..workers import ImagesJob
from .base import Page

TARGET_KEYS = ["img.t.png", "img.t.jpg", "img.t.webp", "img.t.avif", "img.t.bmp", "img.t.tiff", "img.t.ico",
               "img.t.gif", "img.t.pdf"]
RESIZE_KEYS = ["img.r.none", "75%", "50%", "25%", "img.r.max3840", "img.r.max1920", "img.r.max1280",
               "img.r.max720", "img.r.max512", "img.r.custom"]


class ImagesPage(Page):
    def build(self):
        self.paths: list[str] = []
        self.drop = DropZone("img.hint", IMAGE_EXTS, multi=True, folder_btn=True)
        self.drop.files.connect(self.set_files)
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: self.paths.clear())
        self.add(self.chip)
        card = self.add(Card(spacing=18, margins=(26, 22, 26, 24)))
        self.target = select(TARGET_KEYS, data=ImagesJob.TARGETS)
        set_by_data(self.target, settings.get("img_target") or "png")
        self.target.currentIndexChanged.connect(self._target_changed)
        self.resize = select(RESIZE_KEYS, data=list(range(len(RESIZE_KEYS))))
        self.resize.setCurrentIndex(int(settings.get("img_resize") or 0))
        self.resize.currentIndexChanged.connect(self._resize_changed)
        card.add(grid([FieldBox("img.format", self.target), FieldBox("img.resize", self.resize, "img.h.resize")]))
        self.custom, self.cw, self.ch, self.keep = size_row()
        card.add(self.custom)
        card.add(label("img.settings", "Kicker"))
        self.opts = ImageOptions("img_opts")
        card.add(self.opts)
        row, self.merge = toggle_row("img.merge_pdf", True)
        self.merge_row = _w(row)
        card.add(self.merge_row)
        exif_row, self.exif = toggle_row("img.keep_exif", bool((settings.get("img_opts") or {}).get("keep_exif")))
        tip(exif_row.itemAt(1).widget(), "img.h.keep_exif")
        self.exif.toggled.connect(self._exif_changed)
        self.exif_row = _w(exif_row)
        card.add(self.exif_row)
        self.btn = button("img.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._target_changed(self.target.currentIndex())
        self._resize_changed(self.resize.currentIndex())

    def _target_changed(self, i):
        tg = ImagesJob.TARGETS[i]
        settings.set("img_target", tg)
        self.merge_row.setVisible(tg == "pdf")
        self.exif_row.setVisible(tg in ("jpg", "png", "webp", "avif"))
        self.opts.set_target(tg)

    def _resize_changed(self, i):
        settings.set("img_resize", i)
        self.custom.setVisible(i == len(RESIZE_KEYS) - 1)

    def _exif_changed(self, on):
        o = dict(settings.get("img_opts") or {})
        o["keep_exif"] = on
        settings.set("img_opts", o)

    def set_files(self, files):
        self.paths = list(dict.fromkeys(files))
        if len(self.paths) == 1:
            self.chip.set_file(self.paths[0], t("common.image"))
        else:
            self.chip.set_many(self.paths)
        self.log.append(t("files.count", n=len(self.paths)))

    def start(self):
        if not self.paths:
            self.log.append(t("files.need"))
            return
        o = self.opts.options()
        o["keep_exif"] = self.exif.isChecked()
        job = ImagesJob(self.paths, ImagesJob.TARGETS[self.target.currentIndex()], self.resize.currentIndex(),
                        self.merge.isChecked(), opts=o,
                        custom=(self.cw.value(), self.ch.value(), self.keep.isChecked()))
        self.run_job(job, self.bar, self.log, self.btn)


def _w(layout):
    from PySide6.QtWidgets import QWidget

    w = QWidget()
    w.setLayout(layout)
    return w
