"""Yapay zekâ altyazı: konuşmayı bilgisayarda yazıya çevirir (whisper.cpp), istenirse İngilizceye çevirir,
altyazıyı dosya olarak kaydeder ve videoya ekler / görüntüye gömer. 'Shorts tarzı' seçilince kelime kelime
zamanlanan hareketli altyazı gömülür; stili (animasyon, font, boyut, konum, kenar, renkler) altta seçilir ve
videonun bir karesinde önizlenir."""
from pathlib import Path

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QPixmap
from PySide6.QtWidgets import QHBoxLayout, QLabel, QVBoxLayout, QWidget

from .. import captions, fmt, whisper
from ..ffmpeg import AUDIO_EXTS, VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets import dialogs
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label, tip, toggle_row
from ..widgets.forms import Collapsible, FieldBox, ValueSlider, grid, line, page, select, set_by_data
from ..widgets.swatch import SwatchRow
from ..workers import (SUB_DEFAULTS, SUB_DEVICES, SUB_EMBED, SUB_LENGTHS, CaptionPreviewJob, SubtitleJob,
                       WhisperInstallJob)
from .base import Page, media_info


class SubtitlesPage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**SUB_DEFAULTS, **(settings.get("subs") or {})}
        self.drop = DropZone("sub.drop", VIDEO_EXTS | AUDIO_EXTS, icon="❝")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: setattr(self, "src", None))
        self.add(self.chip)

        # ---------------------------------------------------------- motor durumu
        eng = self.add(Card(spacing=10, margins=(26, 18, 26, 18)))
        eng.add(label("sub.engine", "FieldLabel"))
        self.status = label("", "Muted", wrap=True)
        self.btn_cuda = button("sub.get_cuda", "Ghost", "⤓")
        cuda_mb = whisper.PACKS.get("cuda", ("", 0))[1]   # NVIDIA paketi sadece Windows'ta var
        i18n.bind(self.btn_cuda, lambda w: w.setText("  " + t("sub.get_cuda", mb=cuda_mb)))   # simge zaten takılı
        tip(self.btn_cuda, "sub.h.cuda")
        self.btn_cuda.clicked.connect(self._install_cuda)
        self.btn_remove = button("sub.remove", "Ghost", "✕")
        self.btn_remove.clicked.connect(self._remove)
        row = hbox(self.status, self.btn_cuda, self.btn_remove)
        row.setStretch(0, 1)
        eng.add(row)
        self.ibar, self.ilog = self.job_widgets()
        eng.add(self.ibar)

        # ---------------------------------------------------------- ayarlar
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        self.model = select([f"sub.m.{m}" for m in whisper.MODEL_ORDER], data=whisper.MODEL_ORDER)
        i18n.bind(self.model, lambda w: self._model_texts())
        set_by_data(self.model, s["model"])
        self.lang = select(items=[("", "auto")] + [(name, code) for code, name, _ in whisper.LANGS])
        i18n.bind(self.lang, lambda w: w.setItemText(0, t("sub.lang_auto")))
        set_by_data(self.lang, s["lang"])
        self.length = select([f"sub.len.{k}" for k in SUB_LENGTHS], data=list(SUB_LENGTHS))
        set_by_data(self.length, s["length"])
        self.embed = select([f"sub.embed.{k}" for k in SUB_EMBED], data=SUB_EMBED)
        set_by_data(self.embed, s["embed"])
        self.track = select()
        self.f_track = FieldBox("sub.track", self.track, "sub.h.track")
        self.f_track.hide()
        self.f_length = FieldBox("sub.length", self.length, "sub.h.length")
        card.add(grid([FieldBox("sub.model", self.model, "sub.h.model"),
                       FieldBox("sub.lang", self.lang, "sub.h.lang"),
                       self.f_length,
                       FieldBox("sub.embed", self.embed, "sub.h.embed"),
                       self.f_track, None]))
        self.model_lb = label("", "Muted", wrap=True)
        card.add(self.model_lb)
        tr_row, self.translate = toggle_row("sub.translate", bool(s["translate"]))
        tip(tr_row.itemAt(1).widget(), "sub.h.translate")
        card.add(tr_row)

        # ---------------------------------------------------------- gelişmiş
        vad_row, self.vad = toggle_row("sub.vad", bool(s["vad"]))
        tip(vad_row.itemAt(1).widget(), "sub.h.vad")
        vtt_row, self.vtt = toggle_row("sub.fmt.vtt", bool(s["vtt"]))
        txt_row, self.txt = toggle_row("sub.fmt.txt", bool(s["txt"]))
        self.device = select([f"sub.dev.{d}" for d in SUB_DEVICES], data=SUB_DEVICES)
        set_by_data(self.device, s["device"])
        self.prompt = line("sub.prompt_ph")
        self.prompt.setText(s["prompt"])
        body = page(vad_row, vtt_row, txt_row,
                    grid([FieldBox("sub.device", self.device, "sub.h.device"),
                          FieldBox("sub.prompt", self.prompt, "sub.h.prompt")]))
        self.more = Collapsible("common.advanced", body, setting="subs_adv_open")
        card.add(self.more)
        for w in (self.model, self.lang, self.length, self.embed, self.device):
            w.currentIndexChanged.connect(lambda _: self._changed())
        for tg in (self.translate, self.vad, self.vtt, self.txt):
            tg.toggled.connect(lambda _: self._changed())
        self.prompt.textChanged.connect(lambda _: self._save())
        self._build_caps(s)

        self.btn = button("sub.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self.ibar.btn_open.hide()
        self.ilog.hide()
        i18n.bind(self, lambda w: w._sync())

    # ------------------------------------------------------------------ Shorts altyazı stili
    def _build_caps(self, s):
        cs = {**captions.DEFAULTS, **(s.get("cap") or {})}
        self.cap_card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        self.cap_card.add(label("cap.title", "Section"))
        self.cap_card.add(label("cap.hint", "Hint", wrap=True))
        anims = list(captions.ANIMS)
        self.cap_anim = Segmented([f"cap.anim.{a}" for a in anims],
                                  index=anims.index(cs["anim"]) if cs["anim"] in anims else 0)
        fonts = captions.fonts()
        self.cap_font = select(items=[(f, f) for f in fonts])
        set_by_data(self.cap_font, cs["font"] if cs["font"] in fonts else fonts[0])
        self.cap_words = Segmented(texts=["1", "2", "3", "4"], index=max(0, min(3, int(cs["words"]) - 1)))
        self.cap_size = ValueSlider(5, 16, int(cs["size"]), lambda v: f"{v}%")
        self.cap_pos = ValueSlider(10, 90, int(cs["pos"]), lambda v: f"{v}%")
        outs = list(captions.OUTLINES)
        self.cap_outline = Segmented([f"cap.outline.{o}" for o in outs],
                                     index=outs.index(cs["outline"]) if cs["outline"] in outs else 2)
        self.cap_color = SwatchRow(captions.COLORS, cs["color"])
        self.cap_accent = SwatchRow(captions.COLORS, cs["accent"])
        sh_row, self.cap_shadow = toggle_row("cap.shadow", bool(cs["shadow"]))
        up_row, self.cap_upper = toggle_row("cap.upper", bool(cs["upper"]))

        left = QVBoxLayout()
        left.setSpacing(18)
        left.addWidget(FieldBox("cap.anim", self.cap_anim))
        left.addLayout(grid([FieldBox("cap.font", self.cap_font), FieldBox("cap.words", self.cap_words),
                             FieldBox("cap.size", self.cap_size), FieldBox("cap.pos", self.cap_pos, "cap.h.pos")]))
        left.addWidget(FieldBox("cap.outline", self.cap_outline))
        left.addWidget(FieldBox("cap.color", self.cap_color))
        left.addWidget(FieldBox("cap.accent", self.cap_accent))
        left.addLayout(sh_row)
        left.addLayout(up_row)
        left.addStretch(1)
        self.cap_view = QLabel()
        self.cap_view.setObjectName("CapPreview")
        self.cap_view.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.cap_view.setFixedWidth(250)
        self.cap_view.setMinimumHeight(200)
        right = QVBoxLayout()
        right.setSpacing(6)
        right.addWidget(label("cap.preview", "FieldLabel"))
        right.addWidget(self.cap_view, 0, Qt.AlignmentFlag.AlignTop)
        right.addStretch(1)
        row = QHBoxLayout()
        row.setSpacing(28)
        row.addLayout(left, 1)
        row.addLayout(right, 0)
        box = QWidget()
        row.setContentsMargins(0, 0, 0, 0)
        box.setLayout(row)
        self.cap_card.add(box)

        self._pv_timer = QTimer(self)
        self._pv_timer.setSingleShot(True)
        self._pv_timer.setInterval(280)
        self._pv_timer.timeout.connect(self._cap_preview)
        self._pv_job = None
        self._pv_again = False
        self._pv_file = ""
        for seg in (self.cap_anim, self.cap_words, self.cap_outline):
            seg.changed.connect(lambda _: self._cap_changed())
        for sl in (self.cap_size, self.cap_pos):
            sl.valueChanged.connect(lambda _: self._cap_changed())
        for sw in (self.cap_color, self.cap_accent):
            sw.changed.connect(lambda _: self._cap_changed())
        for tg in (self.cap_shadow, self.cap_upper):
            tg.toggled.connect(lambda _: self._cap_changed())
        self.cap_font.currentIndexChanged.connect(lambda _: self._cap_changed())
        i18n.changed.connect(lambda: self._pv_timer.start())          # örnek cümle dile göre değişir

    def cap_options(self) -> dict:
        return dict(anim=captions.ANIMS[max(0, self.cap_anim.index())],
                    font=self.cap_font.currentData() or captions.DEFAULTS["font"],
                    size=self.cap_size.value(), pos=self.cap_pos.value(), words=max(0, self.cap_words.index()) + 1,
                    color=self.cap_color.value(), accent=self.cap_accent.value(),
                    outline=captions.OUTLINES[max(0, self.cap_outline.index())],
                    shadow=self.cap_shadow.isChecked(), upper=self.cap_upper.isChecked())

    def _cap_changed(self):
        self._save()
        self._pv_timer.start()

    def _cap_preview(self):
        """Önizlemeyi arka planda çizdir; biri sürerken yeni istek gelirse bitince bir kez daha."""
        from ..ffmpeg import find_ffmpeg

        if self.cap_card.isHidden() or not find_ffmpeg():
            return
        if self._pv_job is not None:
            self._pv_again = True
            return
        at = float(self.info.get("duration") or 0) * 0.3 if self.src else 0.0
        job = CaptionPreviewJob(self.src if self.src and self.info.get("has_video") else None, at,
                                self.cap_options(), i18n.lang, t("cap.sample"))
        job.ready.connect(self._cap_ready)
        job.finished.connect(self._cap_done)
        job.finished.connect(job.deleteLater)
        self._pv_job = job
        job.start()

    def _cap_ready(self, path: str):
        pm = QPixmap(path)
        old, self._pv_file = self._pv_file, path
        if old and old != path:
            Path(old).unlink(missing_ok=True)
        if pm.isNull():
            return
        dpr = self.devicePixelRatioF()
        w = self.cap_view.width()
        h = min(440, round(w * pm.height() / max(1, pm.width())))
        pm = pm.scaled(round(w * dpr), round(h * dpr), Qt.AspectRatioMode.KeepAspectRatio,
                       Qt.TransformationMode.SmoothTransformation)
        pm.setDevicePixelRatio(dpr)
        self.cap_view.setPixmap(pm)
        self.cap_view.setFixedHeight(round(pm.height() / dpr))

    def _cap_done(self):
        self._pv_job = None
        if self._pv_again:
            self._pv_again = False
            self._cap_preview()

    # ------------------------------------------------------------------ durum
    def _model_texts(self):
        for i, mid in enumerate(whisper.MODEL_ORDER):
            mark = "  ✓" if whisper.have_model(mid) else ""
            self.model.setItemText(i, t(f"sub.m.{mid}", size=fmt.size(whisper.MODELS[mid][1])) + mark)

    def on_show(self):
        self._sync()

    def _sync(self):
        have = whisper.installed()
        busy = self.busy()
        if "cuda" in have:
            self.status.setText(t("sub.eng_cuda"))
        elif "cpu" in have:
            self.status.setText(t("sub.eng_cpu"))
        else:
            self.status.setText(t("sub.eng_missing", mb=whisper.PACKS["cpu"][1]))
        self.btn_cuda.setVisible("cuda" not in have and whisper.has_nvidia() and not busy)
        self.btn_remove.setVisible(bool(have or whisper.models_dir().is_dir()) and not busy)
        self._model_texts()
        mid = self.model.currentData() or "small"
        notes = []
        if not whisper.have_model(mid):
            notes.append(t("sub.model_need", size=fmt.size(whisper.MODELS[mid][1])))
        if self.translate.isChecked() and mid in whisper.NO_TRANSLATE:
            notes.append(t("sub.translate_note"))
        self.model_lb.setText(" · ".join(notes))
        self.model_lb.setVisible(bool(notes))
        self.lang.setToolTip(t("sub.h.lang"))
        shorts = (self.embed.currentData() or "") == "shorts"
        self.f_length.setEnabled(not shorts)              # Shorts tarzı zaten kelime kelime zamanlar
        was = not self.cap_card.isHidden()
        self.cap_card.setVisible(shorts)
        if shorts and (not was or self.cap_view.pixmap().isNull()):
            self._pv_timer.start()

    def _changed(self):
        self._save()
        self._sync()

    def options(self) -> dict:
        return dict(model=self.model.currentData() or "small", lang=self.lang.currentData() or "auto",
                    translate=self.translate.isChecked(), length=self.length.currentData() or "natural",
                    vad=self.vad.isChecked(), device=self.device.currentData() or "auto",
                    vtt=self.vtt.isChecked(), txt=self.txt.isChecked(), embed=self.embed.currentData() or "none",
                    audio_track=self.track.currentData() or 0, prompt=self.prompt.text().strip(),
                    cap=self.cap_options())

    def _save(self):
        o = self.options()
        o.pop("audio_track", None)   # dosyaya özgü
        settings.set("subs", o)

    # ------------------------------------------------------------------ motor
    def _install_cuda(self):
        if self.busy():
            return
        self.btn_cuda.hide()
        self.run_job(WhisperInstallJob("cuda"), self.ibar, self.log, self.btn,
                     on_done=lambda *_: (self.ibar.btn_open.hide(), self._sync()))

    def _remove(self):
        if self.busy():
            return
        size = sum(f.stat().st_size for f in whisper.root().rglob("*") if f.is_file()) if whisper.root().is_dir() else 0
        if dialogs.ask(self, t("sub.remove"), t("sub.remove_q", size=fmt.size(size)),
                       [("remove", t("sub.remove"), "danger"), ("cancel", t("common.cancel"), "cancel")]) == "remove":
            whisper.remove()
            self._sync()

    def _confirm_downloads(self, o) -> bool:
        """İlk kullanımda neyin ne kadar ineceğini söyle; kullanıcı onaylamadan indirme başlamasın."""
        mid = o["model"]
        if o["translate"] and mid in whisper.NO_TRANSLATE:
            mid = "large" if whisper.have_model("large") else "medium"
        parts, total = [], 0
        if whisper.find(o["device"] != "cpu") is None:
            parts.append(t("sub.part_engine"))
            total += whisper.PACKS["cpu"][1] * 1_000_000
        if not whisper.have_model(mid):
            parts.append(t("sub.part_model", name=t(f"sub.mn.{mid}")))
            total += whisper.MODELS[mid][1]
        if not parts:
            return True
        return dialogs.ask(self, t("sub.ask_title"), t("sub.ask_body", what=" + ".join(parts), size=fmt.size(total)),
                           [("yes", t("sub.ask_yes"), "primary"), ("cancel", t("common.cancel"), "cancel")],
                           default="yes") == "yes"

    # ------------------------------------------------------------------ dosya / başlat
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
        tracks = info.get("audio_tracks") or []
        self.track.blockSignals(True)
        self.track.clear()
        for i, tr in enumerate(tracks):
            bits = [str(i + 1), (tr.get("lang") or "").upper(), tr.get("title") or "", tr.get("codec") or ""]
            self.track.addItem(" · ".join(b for b in bits if b), i)
        self.track.blockSignals(False)
        self.f_track.setVisible(len(tracks) > 1)   # çift dilli videolarda hangi ses yazıya çevrilsin
        self._pv_timer.start()                     # önizleme artık bu videonun bir karesinde

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg() or self.busy():
            return
        o = self.options()
        if not self._confirm_downloads(o):
            return
        self.run_job(SubtitleJob(self.src, o), self.bar, self.log, self.btn, on_done=lambda *_: self._sync())
        self._sync()
