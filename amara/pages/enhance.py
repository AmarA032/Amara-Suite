"""AI Ses Temizleyici & Yankı Giderici (Voice Enhance):
Mikrofon dip sesini (DeepFilterNet 3, 48 kHz) ve oda yankısını (UVR Reverb HQ) temizler.
"""
from .. import ai, enhance, fmt
from ..ffmpeg import AUDIO_EXTS, VIDEO_EXTS
from ..i18n import t
from ..settings import settings
from ..widgets import dialogs
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label, toggle_row
from ..widgets.forms import Collapsible, FieldBox, grid, page, select, set_by_data
from .base import Page, media_info

MODES = ["denoise", "dereverb", "studio"]
STRENGTHS = ["light", "balanced", "strong"]
FORMATS = ["wav", "flac", "mp3"]


class EnhancePage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**enhance.ENH_DEFAULTS, **(settings.get("enh") or {})}

        self.drop = DropZone("enh.drop", AUDIO_EXTS | VIDEO_EXTS, icon="sparkles")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        self.mode = Segmented([f"enh.m.{m}" for m in MODES],
                              index=MODES.index(s["mode"]) if s["mode"] in MODES else 0)
        card.add(FieldBox("enh.mode", self.mode))
        self.mode_hint = label("", "Hint", wrap=True)
        card.add(self.mode_hint)

        self.strength = Segmented([f"enh.s.{x}" for x in STRENGTHS],
                                  index=STRENGTHS.index(s["strength"]) if s["strength"] in STRENGTHS else 1)
        self.f_strength = FieldBox("enh.strength", self.strength, "enh.h.strength")
        self.fmt = select(["WAV", "FLAC", "MP3 320 kbps"], data=FORMATS)
        set_by_data(self.fmt, s["fmt"])
        self.f_fmt = FieldBox("voc.fmt", self.fmt, "voc.h.fmt")
        card.add(grid([self.f_strength, self.f_fmt]))

        n_row, self.norm = toggle_row("enh.normalize", bool(s.get("normalize", True)))
        card.add(n_row)
        self.video_note = label("enh.video_keep", "Hint", wrap=True)
        self.video_note.hide()
        card.add(self.video_note)
        self.status = label("", "Muted", wrap=True)
        card.add(self.status)

        self.device = select([f"sub.dev.{d}" for d in ("auto", "cpu")], data=["auto", "cpu"])
        set_by_data(self.device, s["device"])
        self.remove_btn = button("ai.remove", "Ghost", "✕")
        self.remove_btn.clicked.connect(self._remove)
        adv = page(grid([FieldBox("sub.device", self.device, "ai.h.device"), None]), hbox(self.remove_btn, None))
        card.add(Collapsible("common.advanced", adv, setting="enh_adv_open"))

        for w in (self.fmt, self.device):
            w.currentIndexChanged.connect(lambda _: self._changed())
        self.mode.changed.connect(lambda _: self._changed())
        self.strength.changed.connect(lambda _: self._changed())
        self.norm.toggled.connect(lambda _: self._changed())

        self.btn = button("enh.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._sync()

    def options(self) -> dict:
        return dict(
            mode=MODES[max(0, self.mode.index())],
            strength=STRENGTHS[max(0, self.strength.index())],
            normalize=self.norm.isChecked(),
            fmt=self.fmt.currentData() or "wav",
            device=self.device.currentData() or "auto",
        )

    def _changed(self):
        settings.set("enh", self.options())
        self._sync()

    def on_show(self):
        self._sync()

    def _sync(self):
        o = self.options()
        self.mode_hint.setText(t(f"enh.h.{o['mode']}"))
        self.f_strength.setVisible(o["mode"] in ("denoise", "studio"))
        is_vid = bool(self.info.get("has_video"))
        self.f_fmt.setVisible(not is_vid)
        self.video_note.setVisible(is_vid)
        need = enhance.needed_bytes(o["mode"])
        if o["mode"] in ("dereverb", "studio") and not ai.available():
            self.status.setText(ai.missing_text())
        elif need == 0:
            self.status.setText(t("ai.model_ready"))
        else:
            self.status.setText(t("ai.model_need", size=fmt.size(need)))
        used = ai.used_bytes() + enhance.used_bytes()
        self.remove_btn.setVisible(used > 0 and not self.busy())

    def _remove(self):
        if self.busy():
            return
        used = ai.used_bytes() + enhance.used_bytes()
        if dialogs.ask(self, t("ai.remove"), t("ai.remove_q", size=fmt.size(used)),
                       [("remove", t("ai.remove"), "danger"), ("cancel", t("common.cancel"), "cancel")]) == "remove":
            ai.remove_all()
            enhance.remove_df()
            self._sync()

    def set_file(self, path: str):
        self.src = path
        self.info = {}
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.probe_async(path, self._probed)

    def _probed(self, p, info):
        if p != self.src:
            return
        self.info = info
        self.chip.set_file(p, media_info(info))
        self._sync()

    def _cleared(self):
        self.src = None
        self.info = {}
        self._sync()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg() or self.busy():
            return
        o = self.options()
        if o["mode"] in ("dereverb", "studio") and not ai.available():
            self.log.append("✕ " + ai.missing_text())
            return
        need = enhance.needed_bytes(o["mode"])
        if need > 0:
            ok = dialogs.ask(self, t("sub.ask_title"), t("ai.ask_body", size=fmt.size(need)),
                             [("yes", t("sub.ask_yes"), "primary"), ("cancel", t("common.cancel"), "cancel")],
                             default="yes") == "yes"
            if not ok:
                return
        self.run_job(enhance.VoiceEnhanceJob(self.src, o), self.bar, self.log, self.btn, on_done=lambda *_: self._sync())
