"""HandBrake tarzı Gelişmiş kodlama paneli (Video · Görüntü · Filtreler · Ses · Altyazı · Diğer).

Converter ve Compressor 'Gelişmiş' modda bunu kullanır. Üstte OBS/HandBrake gibi hazır ayar seçici var;
bir ayarı değiştirince hazır ayar 'Özel' olur. Ayarlar kalıcıdır, kullanıcı kendi hazır ayarını kaydedebilir.
"""
import shlex

from PySide6.QtCore import Signal
from PySide6.QtWidgets import (QFileDialog, QInputDialog, QLineEdit, QPlainTextEdit, QSizePolicy, QStackedWidget,
                             QVBoxLayout, QWidget)

from .. import encode, icons
from ..i18n import i18n, t
from ..paths import desktop_dir
from ..settings import settings
from .basic import Segmented, button, hbox, label, tip, toggle_row
from .forms import FieldBox, ValueSlider, check, grid, page, select, set_by_data, spin

TABS = ["video", "picture", "filters", "audio", "subs", "other"]
SUB_EXTS = "*.srt *.ass *.ssa *.vtt"


def _ch(n: int) -> str:
    return {1: "mono", 2: "2.0", 6: "5.1", 8: "7.1"}.get(n, f"{n}ch" if n else "")


class TrackList(QWidget):
    """Dosyadaki ses / altyazı izleri; hepsi varsayılan olarak işaretli (korunur)."""
    changed = Signal()

    def __init__(self, kind: str):
        super().__init__()
        self.kind = kind
        self.lay = QVBoxLayout(self)
        self.lay.setContentsMargins(0, 0, 0, 0)
        self.lay.setSpacing(8)
        self.empty = label("", "Muted", wrap=True)
        self.lay.addWidget(self.empty)
        self.boxes = []
        self.tracks = []
        self._loaded = False
        i18n.bind(self.empty, lambda w: w.setText(t("enc.no_tracks" if self._loaded else "enc.no_file_tracks")))

    def set_tracks(self, tracks):
        for cb in self.boxes:
            cb.setParent(None)
            cb.deleteLater()
        self.boxes, self.tracks = [], list(tracks)
        for tr in self.tracks:
            parts = [f"{tr['index'] + 1}.", (tr.get("lang") or "und").upper(), tr.get("codec", "?").upper()]
            if self.kind == "audio" and tr.get("channels"):
                parts[-1] += " " + _ch(tr["channels"])
            if tr.get("title"):
                parts.append(tr["title"])
            if tr.get("default"):
                parts.append(t("enc.track_default"))
            if self.kind == "sub" and not tr.get("text"):
                parts.append(t("enc.track_image"))
            cb = check("   ·   ".join(parts), True)
            if self.kind == "sub" and not tr.get("text"):
                tip(cb, "enc.track_image_hint")
            cb.toggled.connect(lambda _on: self.changed.emit())
            self.lay.addWidget(cb)
            self.boxes.append(cb)
        self._loaded = True
        self.empty.setText(t("enc.no_tracks"))
        self.empty.setVisible(not tracks)

    def keep(self):
        if all(cb.isChecked() for cb in self.boxes):
            return None  # hepsi (yeni dosyada da hepsi)
        return [tr["index"] for tr, cb in zip(self.tracks, self.boxes) if cb.isChecked()]

    def set_keep(self, keep):
        for tr, cb in zip(self.tracks, self.boxes):
            cb.setChecked(keep is None or tr["index"] in keep)


class EncodePanel(QWidget):
    changed = Signal()

    def __init__(self, presets: list[str], setting: str, default_preset: str):
        super().__init__()
        self.setting, self.preset_ids = setting, presets
        self._loading = True
        self.info: dict = {}
        root = QVBoxLayout(self)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(16)

        # ---------------------------------------------------------- hazır ayar satırı
        self.preset = select()
        self.preset.setMinimumWidth(300)
        self._fill_presets()
        self.preset.activated.connect(self._preset_chosen)
        self.btn_save = button("enc.preset_save", "Ghost", "＋")
        self.btn_save.clicked.connect(self._save_preset)
        self.btn_del = button("enc.preset_delete", "Ghost", "✕")
        self.btn_del.clicked.connect(self._delete_preset)
        box = FieldBox("enc.preset", self.preset, "enc.preset_hint")
        root.addLayout(hbox(box, 12, self.btn_save, self.btn_del, None, spacing=4))

        self.tabs = Segmented([f"enc.tab.{k}" for k in TABS])
        root.addWidget(self.tabs)
        self.stack = QStackedWidget()
        root.addWidget(self.stack)
        self.tabs.changed.connect(self._tab)

        self._build_video()
        self._build_picture()
        self._build_filters()
        self._build_audio()
        self._build_subs()
        self._build_other()
        self.tabs.set_index(0)
        self._tab(0)

        saved = settings.get(setting)
        self.set_options(encode.make(**saved) if isinstance(saved, dict) else encode.from_preset(default_preset))
        sel = settings.get(setting + "_preset")
        set_by_data(self.preset, sel if sel is not None else (default_preset if not isinstance(saved, dict) else ""))
        self._loading = False
        self._sync()

    # ================================================================== kurulum
    def _tab(self, i):
        self.stack.setCurrentIndex(max(0, i))
        # sadece görünen sekmenin yüksekliği kadar yer kapla
        for k in range(self.stack.count()):
            pol = QSizePolicy.Policy.Preferred if k == i else QSizePolicy.Policy.Ignored
            self.stack.widget(k).setSizePolicy(QSizePolicy.Policy.Preferred, pol)
        self.stack.adjustSize()

    def _wire(self, *widgets):
        for w in widgets:
            for sig in ("currentIndexChanged", "valueChanged", "toggled", "textChanged", "changed"):
                s = getattr(w, sig, None)
                if s is not None and hasattr(s, "connect"):
                    s.connect(self._on_change)
                    break

    def _build_video(self):
        self.vcodec = select([f"enc.vc.{c}" for c in encode.VCODECS], data=encode.VCODECS)
        self.container = select(items=[(c.upper() if c != "webm" else "WebM", c) for c in encode.CONTAINERS])
        self.encoder = select([f"enc.{m}" for m in encode.ENC_MODES], data=encode.ENC_MODES)
        self.speed = select([f"enc.sp.{s}" for s in encode.SPEEDS], data=encode.SPEEDS)
        self.tune = select([f"enc.tune.{x or 'none'}" for x in encode.TUNES], data=encode.TUNES)
        self.profile = select(["enc.auto_short", "Baseline", "Main", "High"], data=encode.PROFILES)
        self.bitdepth = select(items=[("8-bit", 8), ("10-bit", 10)])
        self.prores = select(items=[(p.upper() if p != "standard" else "Standard", i) for i, p in enumerate(encode.PRORES)])
        self.rc = Segmented([f"enc.rc.{m}" for m in encode.RC_MODES])
        self.crf = ValueSlider(0, 51, 23, self._crf_text, width=150)
        self.bitrate = spin(100, 200000, 6000, " kbps", 100)
        self.target = spin(0.5, 100000, 50, " MB", 1, decimals=1)
        self.maxrate = spin(0, 200000, 0, " kbps", 500)
        self.keyint = spin(0, 20, 0, " s", 1, decimals=1)
        self.fps = select(["conv.same"] + [f"{f:g} fps" for f in encode.FPS_LIST[1:]], data=encode.FPS_LIST)
        self.fps_mode = select(["enc.cfr", "enc.vfr"], data=["cfr", "vfr"])
        self.f_encoder = FieldBox("conv.encoder_l", self.encoder, "enc.h.encoder")
        self.f_speed = FieldBox("enc.speed", self.speed, "enc.h.speed")
        self.f_tune = FieldBox("enc.tune", self.tune, "enc.h.tune")
        self.f_profile = FieldBox("enc.profile", self.profile, "enc.h.profile")
        self.f_depth = FieldBox("enc.bitdepth", self.bitdepth, "enc.h.bitdepth")
        self.f_prores = FieldBox("enc.prores", self.prores)
        self.f_crf = FieldBox("enc.quality", self.crf, "conv.crf_hint")
        self.f_bitrate = FieldBox("enc.bitrate", self.bitrate, "enc.h.bitrate")
        self.f_target = FieldBox("enc.target", self.target, "comp.h.target")
        self.f_maxrate = FieldBox("enc.maxrate", self.maxrate, "enc.h.maxrate")
        self.f_keyint = FieldBox("enc.keyint", self.keyint, "enc.h.keyint")
        rate = QWidget()
        rl = QVBoxLayout(rate)
        rl.setContentsMargins(0, 0, 0, 0)
        rl.setSpacing(12)
        rl.addWidget(label("enc.ratecontrol", "FieldLabel"))
        rl.addWidget(self.rc)
        rl.addLayout(hbox(self.f_crf, self.f_bitrate, self.f_target, spacing=24))
        tip(self.rc, "enc.h.rc")
        self.stack.addWidget(page(
            grid([FieldBox("enc.vcodec", self.vcodec, "enc.h.vcodec"), FieldBox("enc.container", self.container,
                                                                                 "enc.h.container"),
                  self.f_encoder, self.f_speed, self.f_tune, self.f_profile, self.f_depth, self.f_prores]),
            rate,
            grid([self.f_maxrate, self.f_keyint, FieldBox("conv.fps", self.fps), FieldBox("enc.fps_mode", self.fps_mode,
                                                                                         "enc.h.fps_mode")])))
        self.vcodec.currentIndexChanged.connect(self._codec_changed)
        self.container.currentIndexChanged.connect(self._container_changed)
        self.rc.changed.connect(lambda _: (self._sync(), self._on_change()))
        self._wire(self.vcodec, self.container, self.encoder, self.speed, self.tune, self.profile, self.bitdepth,
                   self.prores, self.crf, self.bitrate, self.target, self.maxrate, self.keyint, self.fps, self.fps_mode)

    def _build_picture(self):
        self.res = select(["conv.same"] + [f"{r}p" + (" (8K)" if r == 4320 else " (4K)" if r == 2160 else "")
                                           for r in encode.RES_LIST[1:-1]] + ["enc.custom"], data=encode.RES_LIST)
        self.width = spin(0, 16384, 0, " px", 2)
        self.height = spin(0, 16384, 0, " px", 2)
        for s in (self.width, self.height):
            s.setSpecialValueText(t("enc.auto_short"))
            i18n.bind(s, lambda w: w.setSpecialValueText(t("enc.auto_short")))
        pad_row, self.pad = toggle_row("enc.pad")
        up_row, self.no_upscale = toggle_row("enc.no_upscale", True)
        self.crop = select([f"enc.crop.{c}" for c in encode.FILTER_CHOICES["crop"]], data=encode.FILTER_CHOICES["crop"])
        self.crop_spins = [spin(0, 4000, 0, " px", 2, width=90) for _ in range(4)]
        self.rotate = select(items=[("0°", 0), ("90° ↻", 90), ("180°", 180), ("270° ↺", 270)])
        hf_row, self.hflip = toggle_row("enc.hflip")
        vf_row, self.vflip = toggle_row("enc.vflip")
        self.f_w = FieldBox("enc.width", self.width)
        self.f_h = FieldBox("enc.height", self.height)
        crop_boxes = [FieldBox(k, s) for k, s in zip(("enc.left", "enc.right", "enc.top", "enc.bottom"), self.crop_spins)]
        self.f_crops = crop_boxes
        self.pad_w = QWidget()
        self.pad_w.setLayout(pad_row)
        self.stack.addWidget(page(
            grid([FieldBox("conv.resolution", self.res, "enc.h.res"), None, self.f_w, self.f_h]),
            self.pad_w, up_row,
            grid([FieldBox("enc.crop", self.crop, "enc.h.crop"), FieldBox("enc.rotate", self.rotate)]),
            grid(crop_boxes, cols=4, hspace=18),
            hbox(_wrap(hf_row), 24, _wrap(vf_row), None)))
        self.res.currentIndexChanged.connect(lambda _: self._sync())
        self.crop.currentIndexChanged.connect(lambda _: self._sync())
        self._wire(self.res, self.width, self.height, self.pad, self.no_upscale, self.crop, *self.crop_spins,
                   self.rotate, self.hflip, self.vflip)

    def _build_filters(self):
        fc = encode.FILTER_CHOICES
        self.deint = select([f"enc.f.{x}" for x in fc["deinterlace"]], data=fc["deinterlace"])
        self.denoise = select([f"enc.f.{x}" for x in fc["denoise"]], data=fc["denoise"])
        self.sharpen = select([f"enc.f.{x}" for x in fc["sharpen"]], data=fc["sharpen"])
        pct = lambda v: f"{v:+d}" if v else "0"  # noqa: E731
        self.bright = ValueSlider(-50, 50, 0, pct)
        self.contrast = ValueSlider(-50, 50, 0, pct)
        self.sat = ValueSlider(-100, 100, 0, pct)
        tm_row, self.tonemap = toggle_row("enc.tonemap")
        self.tm_w = _wrap(tm_row)
        tip(self.tm_w, "enc.h.tonemap")
        self.stack.addWidget(page(
            grid([FieldBox("enc.deinterlace", self.deint, "enc.h.deinterlace"),
                  FieldBox("enc.denoise", self.denoise, "enc.h.denoise"),
                  FieldBox("enc.sharpen", self.sharpen), None,
                  FieldBox("enc.brightness", self.bright), FieldBox("enc.contrast", self.contrast),
                  FieldBox("enc.saturation", self.sat)]),
            self.tm_w))
        self._wire(self.deint, self.denoise, self.sharpen, self.bright, self.contrast, self.sat, self.tonemap)

    def _build_audio(self):
        self.audio_tracks = TrackList("audio")
        self.acodec = select([f"enc.ac.{a}" for a in encode.ACODECS], data=encode.ACODECS)
        self.abitrate = select(items=[(f"{b} kbps", b) for b in encode.ABITRATES])
        self.channels = select(["conv.same", "enc.mono", "enc.stereo", "5.1"], data=encode.CHANNELS)
        self.samplerate = select(["conv.same", "44.1 kHz", "48 kHz"], data=encode.SAMPLERATES)
        self.f_abitrate = FieldBox("enc.abitrate", self.abitrate)
        self.f_channels = FieldBox("enc.channels", self.channels)
        self.f_rate = FieldBox("enc.samplerate", self.samplerate)
        self.stack.addWidget(page(
            label("enc.audio_tracks", "FieldLabel"), self.audio_tracks,
            grid([FieldBox("enc.acodec", self.acodec, "enc.h.acodec"), self.f_abitrate, self.f_channels, self.f_rate])))
        self.acodec.currentIndexChanged.connect(lambda _: self._sync())
        self.audio_tracks.changed.connect(self._on_change)
        self._wire(self.acodec, self.abitrate, self.channels, self.samplerate)

    def _build_subs(self):
        self.sub_tracks = TrackList("sub")
        self.sub_mode = Segmented(["enc.sub.soft", "enc.sub.burn"])
        tip(self.sub_mode.buttons[0], "enc.h.sub_soft")
        tip(self.sub_mode.buttons[1], "enc.h.sub_burn")
        self.ext = QLineEdit()
        self.ext.setReadOnly(True)
        i18n.bind(self.ext, lambda w: w.setPlaceholderText(t("enc.ext_none")))
        pick = button("enc.ext_pick", "Ghost", "＋")
        pick.clicked.connect(self._pick_sub)
        clear = button("", "Ghost")
        icons.apply(clear, "x", 15, "muted")
        tip(clear, "common.clear")
        clear.setFixedWidth(32)
        clear.clicked.connect(lambda: self.ext.clear())
        self.stack.addWidget(page(
            label("enc.sub_tracks", "FieldLabel"), self.sub_tracks,
            label("enc.sub_mode", "FieldLabel"), self.sub_mode,
            FieldBox("enc.ext_subs", _wrap(hbox(self.ext, pick, clear, spacing=6)), "enc.h.ext_subs")))
        self.sub_mode.changed.connect(lambda _: self._on_change())
        self.sub_tracks.changed.connect(self._on_change)
        self._wire(self.ext)

    def _build_other(self):
        m_row, self.metadata = toggle_row("enc.metadata", True)
        c_row, self.chapters = toggle_row("enc.chapters", True)
        f_row, self.faststart = toggle_row("enc.faststart", True)
        for r, k in ((m_row, "enc.h.metadata"), (f_row, "enc.h.faststart")):
            tip(r.itemAt(1).widget(), k)
        self.extra = QLineEdit()
        i18n.bind(self.extra, lambda w: w.setPlaceholderText("-x264-params aq-mode=3   ·   -metadata title=..."))
        self.cmd = QPlainTextEdit()
        self.cmd.setObjectName("Log")
        self.cmd.setReadOnly(True)
        self.cmd.setFixedHeight(96)
        self.cmd.hide()
        show = button("enc.show_cmd", "Ghost", "›_")
        show.clicked.connect(self._show_cmd)
        self.stack.addWidget(page(m_row, c_row, f_row,
                                  FieldBox("enc.extra", self.extra, "enc.h.extra"),
                                  hbox(show, None), self.cmd))
        self._wire(self.metadata, self.chapters, self.faststart, self.extra)

    # ================================================================== hazır ayarlar
    def _fill_presets(self):
        self.preset.blockSignals(True)
        self.preset.clear()
        keys = ["enc.preset.custom"] + [f"preset.{p}" for p in self.preset_ids]
        for k, d in zip(keys, [""] + self.preset_ids):
            self.preset.addItem(t(k), d)
        for name in sorted((settings.get("user_presets") or {}).keys(), key=str.lower):
            self.preset.addItem(f"★  {name}", "user:" + name)
        self.preset.blockSignals(False)
        i18n.bind(self.preset, lambda c: [c.setItemText(i, t(k)) for i, k in enumerate(keys) if i < c.count()])

    def _preset_chosen(self, i):
        pid = self.preset.itemData(i) or ""
        settings.set(self.setting + "_preset", pid)
        self.btn_del.setVisible(pid.startswith("user:"))
        if not pid:
            return
        if pid.startswith("user:"):
            o = encode.make(**(settings.get("user_presets") or {}).get(pid[5:], {}))
        else:
            o = encode.from_preset(pid)
        keep = (self.audio_tracks.keep(), self.sub_tracks.keep(), self.ext.text())
        o["audio_keep"], o["subs_keep"], o["ext_subs"] = keep
        self.set_options(o)
        self._store()

    def _save_preset(self):
        name, ok = QInputDialog.getText(self, t("enc.preset_save"), t("enc.preset_name"))
        name = (name or "").strip()[:40]
        if not ok or not name:
            return
        ups = dict(settings.get("user_presets") or {})
        o = self.options()
        for k in ("audio_keep", "subs_keep", "ext_subs"):
            o.pop(k, None)
        ups[name] = o
        settings.set("user_presets", ups)
        self._fill_presets()
        set_by_data(self.preset, "user:" + name)
        settings.set(self.setting + "_preset", "user:" + name)
        self.btn_del.show()

    def _delete_preset(self):
        pid = self.preset.currentData() or ""
        if not pid.startswith("user:"):
            return
        ups = dict(settings.get("user_presets") or {})
        ups.pop(pid[5:], None)
        settings.set("user_presets", ups)
        self._fill_presets()
        self.preset.setCurrentIndex(0)
        settings.set(self.setting + "_preset", "")
        self.btn_del.hide()

    # ================================================================== değerler
    def options(self) -> dict:
        res = self.res.currentData()
        return encode.make(
            container=self.container.currentData(), vcodec=self.vcodec.currentData(),
            encoder=self.encoder.currentData(), speed=self.speed.currentData(), tune=self.tune.currentData(),
            profile=self.profile.currentData(), bitdepth=self.bitdepth.currentData(),
            prores_profile=self.prores.currentData(), rc=encode.RC_MODES[max(0, self.rc.index())],
            crf=self.crf.value(), bitrate=self.bitrate.value(), target_mb=self.target.value(),
            maxrate=self.maxrate.value(), keyint=self.keyint.value(), fps=self.fps.currentData(),
            fps_mode=self.fps_mode.currentData(), res=res, width=self.width.value(), height=self.height.value(),
            pad=self.pad.isChecked(), no_upscale=self.no_upscale.isChecked(), crop=self.crop.currentData(),
            crop_l=self.crop_spins[0].value(), crop_r=self.crop_spins[1].value(), crop_t=self.crop_spins[2].value(),
            crop_b=self.crop_spins[3].value(), rotate=self.rotate.currentData(), hflip=self.hflip.isChecked(),
            vflip=self.vflip.isChecked(), deinterlace=self.deint.currentData(), denoise=self.denoise.currentData(),
            sharpen=self.sharpen.currentData(), brightness=self.bright.value(), contrast=self.contrast.value(),
            saturation=self.sat.value(), tonemap=self.tonemap.isChecked() and self.tonemap.isEnabled(),
            audio_keep=self.audio_tracks.keep(), acodec=self.acodec.currentData(),
            abitrate=self.abitrate.currentData(), channels=self.channels.currentData(),
            samplerate=self.samplerate.currentData(), subs_keep=self.sub_tracks.keep(),
            sub_mode=["soft", "burn"][max(0, self.sub_mode.index())], ext_subs=self.ext.text(),
            metadata=self.metadata.isChecked(), chapters=self.chapters.isChecked(),
            faststart=self.faststart.isChecked(), extra=self.extra.text())

    def set_options(self, o: dict):
        was = self._loading
        self._loading = True
        o = encode.make(**o)
        set_by_data(self.vcodec, o["vcodec"])
        self._codec_changed(0, user=False)
        set_by_data(self.container, o["container"])
        for c, k in ((self.encoder, "encoder"), (self.speed, "speed"), (self.tune, "tune"), (self.profile, "profile"),
                     (self.bitdepth, "bitdepth"), (self.prores, "prores_profile"), (self.fps, "fps"),
                     (self.fps_mode, "fps_mode"), (self.res, "res"), (self.crop, "crop"), (self.rotate, "rotate"),
                     (self.deint, "deinterlace"), (self.denoise, "denoise"), (self.sharpen, "sharpen"),
                     (self.acodec, "acodec"), (self.abitrate, "abitrate"), (self.channels, "channels"),
                     (self.samplerate, "samplerate")):
            set_by_data(c, o[k])
        self.rc.set_index(encode.RC_MODES.index(o["rc"]) if o["rc"] in encode.RC_MODES else 0)
        self.crf.setValue(o["crf"])
        self.bitrate.setValue(int(o["bitrate"]))
        self.target.setValue(float(o["target_mb"]))
        self.maxrate.setValue(int(o["maxrate"]))
        self.keyint.setValue(float(o["keyint"]))
        self.width.setValue(int(o["width"]))
        self.height.setValue(int(o["height"]))
        self.pad.setChecked(bool(o["pad"]))
        self.no_upscale.setChecked(bool(o["no_upscale"]))
        for s, k in zip(self.crop_spins, ("crop_l", "crop_r", "crop_t", "crop_b")):
            s.setValue(int(o[k]))
        self.hflip.setChecked(bool(o["hflip"]))
        self.vflip.setChecked(bool(o["vflip"]))
        self.bright.setValue(o["brightness"])
        self.contrast.setValue(o["contrast"])
        self.sat.setValue(o["saturation"])
        self.tonemap.setChecked(bool(o["tonemap"]))
        self.audio_tracks.set_keep(o["audio_keep"])
        self.sub_tracks.set_keep(o["subs_keep"])
        self.sub_mode.set_index(1 if o["sub_mode"] == "burn" else 0)
        self.ext.setText(o["ext_subs"] or "")
        self.metadata.setChecked(bool(o["metadata"]))
        self.chapters.setChecked(bool(o["chapters"]))
        self.faststart.setChecked(bool(o["faststart"]))
        self.extra.setText(o["extra"] or "")
        self._loading = was
        self._sync()

    def set_info(self, info: dict):
        """Yeni dosya: izleri listele (hepsi seçili), HDR ise ton eşlemeyi aç."""
        self.info = info or {}
        self.audio_tracks.set_tracks(self.info.get("audio_tracks", []))
        self.sub_tracks.set_tracks(self.info.get("sub_tracks", []))
        self._sync()

    def _store(self):
        o = self.options()
        for k in ("audio_keep", "subs_keep", "ext_subs"):  # dosyaya özel, saklanmaz
            o.pop(k, None)
        settings.set(self.setting, o)

    def _on_change(self, *_):
        if self._loading:
            return
        if self.preset.currentIndex() != 0:
            self.preset.setCurrentIndex(0)  # elle değişiklik → 'Özel'
            settings.set(self.setting + "_preset", "")
            self.btn_del.hide()
        self._store()
        self.changed.emit()

    # ================================================================== bağımlılıklar
    def _crf_text(self, v):
        lo, hi, default = encode.CRF_RANGE.get(self.vcodec.currentData() if hasattr(self, "vcodec") else "h264",
                                               (0, 51, 23))
        d = v - default
        word = "enc.q.excellent" if d <= -5 else "enc.q.high" if d <= 0 else "enc.q.medium" if d <= 5 else "enc.q.low"
        return f"RF {v}  ·  {t(word)}"

    def _codec_changed(self, _=0, user=True):
        vc = self.vcodec.currentData()
        rng = encode.CRF_RANGE.get(vc)
        if rng:
            lo, hi, default = rng
            keep = self.crf.value()
            self.crf.setRange(lo, hi)
            self.crf.setValue(default if user else min(hi, max(lo, keep)))
        if user and not self._loading:
            cont = self.container.currentData()
            if vc == "prores" and cont != "mov":
                set_by_data(self.container, "mov")
            elif vc in ("h264", "hevc") and cont == "webm":
                set_by_data(self.container, "mp4")
            if vc == "prores":
                set_by_data(self.acodec, "pcm")
            elif self.acodec.currentData() == "pcm" and self.container.currentData() != "mov":
                set_by_data(self.acodec, "aac")
        self._sync()

    def _container_changed(self, _=0):
        if self._loading:
            return
        cont = self.container.currentData()
        vc = self.vcodec.currentData()
        if cont == "webm":
            if vc not in ("vp9", "av1"):
                set_by_data(self.vcodec, "vp9")
            set_by_data(self.acodec, "opus")
        elif vc == "prores" and cont != "mov":
            set_by_data(self.vcodec, "h264")
        self._sync()

    def _sync(self):
        vc = self.vcodec.currentData()
        copy = vc == "copy"
        rc = encode.RC_MODES[max(0, self.rc.index())]
        self.f_encoder.setEnabled(vc in ("h264", "hevc"))
        self.f_speed.setEnabled(vc not in ("prores", "copy"))
        self.f_tune.setEnabled(vc in ("h264", "hevc"))
        self.f_profile.setEnabled(vc == "h264")
        self.f_depth.setEnabled(vc in ("h264", "hevc", "av1", "vp9"))
        self.f_prores.setEnabled(vc == "prores")
        self.rc.setEnabled(vc not in ("prores", "copy"))
        self.f_crf.setVisible(rc == "crf")
        self.f_bitrate.setVisible(rc in ("abr", "2pass"))
        self.f_target.setVisible(rc == "size")
        for f in (self.f_crf, self.f_bitrate, self.f_target, self.f_maxrate, self.f_keyint):
            f.setEnabled(vc not in ("prores", "copy"))
        for i in (1, 2):  # Görüntü ve Filtre sekmeleri kopyalamada anlamsız
            self.stack.widget(i).setEnabled(not copy)
        custom = self.res.currentData() == -1
        self.f_w.setEnabled(custom)
        self.f_h.setEnabled(custom)
        self.pad_w.setEnabled(custom)
        cc = self.crop.currentData() == "custom"
        for f in self.f_crops:
            f.setEnabled(cc)
        hdr = bool(self.info.get("hdr"))
        self.tm_w.setEnabled(hdr)
        ac = self.acodec.currentData()
        self.f_abitrate.setEnabled(ac in ("aac", "opus", "mp3", "ac3"))
        self.f_channels.setEnabled(ac != "copy")
        self.f_rate.setEnabled(ac != "copy")
        self.sub_mode.setEnabled(not copy)
        self.btn_del.setVisible(str(self.preset.currentData() or "").startswith("user:"))
        self.crf._refresh()

    # ================================================================== yardımcılar
    def _pick_sub(self):
        f, _ = QFileDialog.getOpenFileName(self, t("enc.ext_pick"), str(desktop_dir()),
                                           f"{t('enc.ext_subs')} ({SUB_EXTS})")
        if f:
            self.ext.setText(f)

    def _show_cmd(self):
        info = self.info or {"duration": 60.0, "width": 1920, "height": 1080, "has_video": True,
                             "audio_tracks": [{"index": 0, "codec": "aac", "channels": 2}], "sub_tracks": []}
        o, notes = encode.normalize(self.options(), info)
        try:
            passes, label_, notes2 = encode.build("input" + (".mkv"), "output." + o["container"], o, info,
                                                  "crop=…" if o["crop"] == "auto" else None,
                                                  "subs.ass" if encode.burn_plan(o, info) else None)
            text = "\n\n".join("ffmpeg " + " ".join(shlex.quote(str(a)) for a in p) for p in passes)
            text = "\n".join(f"# {n}" for n in dict.fromkeys(notes + notes2)) + ("\n" if notes + notes2 else "") + text
        except ValueError as e:
            text = str(e)
        self.cmd.setPlainText(text)
        self.cmd.show()


def _wrap(layout) -> QWidget:
    w = QWidget()
    w.setLayout(layout)
    return w
