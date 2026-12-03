"""Vokal ayırıcı: şarkıyı yapay zekâyla vokal + müzik (enstrümantal) olarak ikiye ya da vokal, davul, bas ve diğer
olarak dörde ayırır. Videolardan karaoke yapar. 'En iyi kalite': daha temiz ayrım (GPU'da biraz, işlemcide ~2 kat süre)."""

from .. import ai, fmt
from ..ai_jobs import STEMS4, VOC_DEFAULTS, VocalSplitJob
from ..ffmpeg import AUDIO_EXTS, VIDEO_EXTS
from ..i18n import t
from ..settings import settings
from ..widgets import dialogs
from ..widgets.basic import Card, DropZone, FileChip, button, hbox, label, tip, toggle_row
from ..widgets.forms import Collapsible, FieldBox, grid, page, select, set_by_data
from .base import Page, media_info

MODES = ["two", "four"]
MODELS = ["vocals", "instrumental"]
STEMS = ["both", "vocals", "instrumental"]
FORMATS = ["wav", "flac", "mp3"]


class VocalsPage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**VOC_DEFAULTS, **(settings.get("voc") or {})}
        self.drop = DropZone("voc.drop", AUDIO_EXTS | VIDEO_EXTS, icon="♫")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: setattr(self, "src", None))
        self.add(self.chip)

        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        self.mode = select([f"voc.mode.{m}" for m in MODES], data=MODES)
        set_by_data(self.mode, s.get("mode", "two"))
        self.model = select([f"voc.m.{m}" for m in MODELS], data=MODELS)
        set_by_data(self.model, s["model"])
        self.stems = select([f"voc.s.{x}" for x in STEMS], data=STEMS)
        set_by_data(self.stems, s["stems"])
        self.fmt = select(["WAV", "FLAC", "MP3 320 kbps"], data=FORMATS)
        set_by_data(self.fmt, s["fmt"])
        self.f_model = FieldBox("voc.model", self.model, "voc.h.model")
        self.f_stems = FieldBox("voc.stems", self.stems)
        card.add(grid([FieldBox("voc.mode", self.mode, "voc.h.mode"), self.f_model, self.f_stems,
                       FieldBox("voc.fmt", self.fmt, "voc.h.fmt")]))
        b_row, self.best = toggle_row("voc.best", bool(s.get("best")))
        card.add(b_row)
        card.add(label("voc.best_hint", "Hint", wrap=True))      # kısa açıklama: ne kazandırır, bedeli ne
        k_row, self.karaoke = toggle_row("voc.karaoke", bool(s["karaoke"]))
        tip(k_row.itemAt(1).widget(), "voc.h.karaoke")
        self.k_box = page(k_row, spacing=0)
        self.k_box.layout().setContentsMargins(0, 0, 0, 0)
        card.add(self.k_box)
        self.k_box.hide()
        self.status = label("", "Muted", wrap=True)
        card.add(self.status)
        self.device = select([f"sub.dev.{d}" for d in ("auto", "cpu")], data=["auto", "cpu"])
        set_by_data(self.device, s["device"])
        self.remove_btn = button("ai.remove", "Ghost", "✕")
        self.remove_btn.clicked.connect(self._remove)
        adv = page(grid([FieldBox("sub.device", self.device, "ai.h.device"), None]), hbox(self.remove_btn, None))
        card.add(Collapsible("common.advanced", adv, setting="voc_adv_open"))
        for w in (self.mode, self.model, self.stems, self.fmt, self.device):
            w.currentIndexChanged.connect(lambda _: self._changed())
        self.karaoke.toggled.connect(lambda _: self._changed())
        self.best.toggled.connect(lambda _: self._changed())

        self.btn = button("voc.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._sync()

    def options(self):
        return dict(model=self.model.currentData() or "vocals", stems=self.stems.currentData() or "both",
                    fmt=self.fmt.currentData() or "wav", device=self.device.currentData() or "auto",
                    karaoke=self.karaoke.isChecked(), mode=self.mode.currentData() or "two",
                    best=self.best.isChecked())

    def _needed(self) -> list[str]:
        return list(STEMS4) if (self.mode.currentData() or "two") == "four" else [self.model.currentData() or "vocals"]

    def _changed(self):
        settings.set("voc", self.options())
        self._sync()

    def on_show(self):
        self._sync()

    def _sync(self):
        four = (self.mode.currentData() or "two") == "four"
        self.f_model.setVisible(not four)        # 4 parçada model / çıktı seçimi yok: dört dosya birden
        self.f_stems.setVisible(not four)
        self.k_box.setVisible(bool(self.info.get("has_video")) and not four)    # karaoke: iki parça modunda
        need = [m for m in self._needed() if not ai.have(m)]
        if not ai.available():
            self.status.setText(ai.missing_text())
        elif not need:
            self.status.setText(t("ai.model_ready"))
        else:
            self.status.setText(t("ai.model_need", size=fmt.size(sum(ai.MODELS[m]["size"] for m in need))))
        self.remove_btn.setVisible(ai.used_bytes() > 0 and not self.busy())

    def _remove(self):
        if self.busy():
            return
        if dialogs.ask(self, t("ai.remove"), t("ai.remove_q", size=fmt.size(ai.used_bytes())),
                       [("remove", t("ai.remove"), "danger"), ("cancel", t("common.cancel"), "cancel")]) == "remove":
            ai.remove_all()
            self._sync()

    def set_file(self, path):
        self.src = path
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.probe_async(path, self._probed)

    def _probed(self, p, info):
        if p != self.src:
            return
        self.info = info
        self.chip.set_file(p, media_info(info))
        self._sync()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg() or self.busy():
            return
        if not ai.available():
            self.log.append("✕ " + ai.missing_text())
            return
        o = self.options()
        if not confirm_model(self, *self._needed()):
            return
        self.run_job(VocalSplitJob(self.src, o), self.bar, self.log, self.btn, on_done=lambda *_: self._sync())


def confirm_model(page, *mids) -> bool:
    """İlk kullanımda model indirmesini kullanıcıya sor (boyutuyla)."""
    need = [m for m in mids if not ai.have(m)]
    if not need:
        return True
    total = sum(ai.MODELS[m]["size"] for m in need)
    return dialogs.ask(page, t("sub.ask_title"), t("ai.ask_body", size=fmt.size(total)),
                       [("yes", t("sub.ask_yes"), "primary"), ("cancel", t("common.cancel"), "cancel")],
                       default="yes") == "yes"
