from ..ffmpeg import AUDIO_EXTS, VIDEO_EXTS
from ..i18n import t
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, label
from ..workers import NormalizeJob
from .base import Page, media_info


class NormalizePage(Page):
    def build(self):
        self.src = None
        self.drop = DropZone("norm.hint", VIDEO_EXTS | AUDIO_EXTS)
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: setattr(self, "src", None))
        self.add(self.chip)
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        card.add(label("norm.target", "FieldLabel"))
        self.preset = Segmented(["norm.p.youtube", "norm.p.podcast", "norm.p.broadcast"])
        card.add(self.preset)
        self.btn = button("norm.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

    def set_file(self, path):
        self.src = path
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.probe_async(path, lambda p, info: self.chip.set_file(p, media_info(info)) if p == self.src else None)

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg():
            return
        job = NormalizeJob(self.src, NormalizeJob.PRESETS[self.preset.index()])
        self.run_job(job, self.bar, self.log, self.btn)
