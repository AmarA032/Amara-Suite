"""AI Upscaler: resim ve videoları Real-ESRGAN ile büyütür. Hazır ayarlar (Doğal, Sinematik, Anime, Film greni,
Detaylı), 2×-4× ya da hedef çözünürlük, ve kaydetmeden önce karenin tamamının önce/sonra önizlemesi (tekerlekle
yakınlaştır, sürükleyerek gez; videoda mini zaman çizelgesinden an seçilir)."""
from pathlib import Path

from PySide6.QtCore import QTimer
from PySide6.QtGui import QImage, QPixmap
from PySide6.QtWidgets import QWidget

from .. import ai, fmt, upscale
from ..ai_jobs import UP_DEFAULTS, UpscaleJob, up_choice
from ..ffmpeg import IMAGE_EXTS, VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label
from ..widgets.compare import CompareView
from ..widgets.scrubber import Scrubber
from ..widgets.forms import Collapsible, FieldBox, ValueSlider, grid, page, select, set_by_data
from .base import Page, media_info
from .vocals import confirm_model

PRESETS = list(upscale.PRESETS)
SCALE_TEXT = ["2×", "3×", "4×", "1080p", "1440p", "4K"]


class UpscalePage(Page):
    max_width = 1000

    def build(self):
        self.files: list[str] = []
        self.info = {}
        self._pv_job = None
        self._grab = None
        s = {**UP_DEFAULTS, **(settings.get("up") or {})}
        # gürültü/gren elle değiştirildiyse o değer, değilse hazır ayarınki kullanılır
        self._overrides = {"denoise": s["denoise"] is not None, "grain": s["grain"] is not None}

        self.drop = DropZone("up.drop", IMAGE_EXTS | VIDEO_EXTS, multi=True, icon="image-upscale")
        self.drop.files.connect(self.set_files)
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        # ------------------------------------------------------------ hazır ayar + boyut
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 22)))
        self.preset = Segmented([f"up.p.{p}" for p in PRESETS],
                                index=PRESETS.index(s["preset"]) if s["preset"] in PRESETS else 0)
        self.preset_hint = label("", "Hint", wrap=True)
        box = QWidget()
        box.setLayout(hbox(label("up.preset", "FieldLabel"), 18, self.preset, None))
        card.add(box)
        card.add(self.preset_hint)
        self.scale = Segmented(texts=SCALE_TEXT, index=upscale.SCALES.index(s["scale"]) if s["scale"] in upscale.SCALES
                               else 0)
        self.size_lb = label("", "Muted")
        box2 = QWidget()
        box2.setLayout(hbox(label("up.scale", "FieldLabel"), 18, self.scale, 18, self.size_lb, None))
        card.add(box2)

        # gelişmiş
        self.model = select(["up.m.auto"] + [f"up.m.{m}" for m in upscale.MODELS if m != "up_general_wdn"],
                            data=["auto"] + [m for m in upscale.MODELS if m != "up_general_wdn"])
        set_by_data(self.model, s["model"])
        p0 = upscale.PRESETS[PRESETS[max(0, self.preset.index())]]
        self.denoise = ValueSlider(0, 100, int(100 * (p0["denoise"] if s["denoise"] is None else s["denoise"])),
                                   lambda v: f"%{v}" if i18n.lang == "tr" else f"{v}%")
        self.grain = ValueSlider(0, 15, p0["grain"] if s["grain"] is None else int(s["grain"]))
        self.img_fmt = select(["up.f.same", "PNG", "JPG", "WebP"], data=["same", "png", "jpg", "webp"])
        set_by_data(self.img_fmt, s["img_fmt"])
        self.vcodec = select(["H.264", "H.265 / HEVC"], data=["h264", "hevc"])
        set_by_data(self.vcodec, s["vcodec"])
        self.device = select([f"sub.dev.{d}" for d in ("auto", "cpu")], data=["auto", "cpu"])
        set_by_data(self.device, s["device"])
        self.speed = select(["up.sp.quality", "up.sp.fast"], data=["quality", "fast"])
        set_by_data(self.speed, s.get("speed", "quality"))
        self.remove_btn = button("ai.remove", "Ghost", "✕")
        self.remove_btn.clicked.connect(self._remove)
        self.den_box = FieldBox("up.denoise", self.denoise, "up.h.denoise")
        adv = page(grid([FieldBox("up.model", self.model, "up.h.model"), self.den_box,
                         FieldBox("up.grain", self.grain, "up.h.grain"), FieldBox("up.img_fmt", self.img_fmt),
                         FieldBox("up.speed", self.speed, "up.h.speed"), FieldBox("up.vcodec", self.vcodec),
                         FieldBox("sub.device", self.device, "ai.h.device")]),
                   hbox(self.remove_btn, None))
        card.add(Collapsible("common.advanced", adv, setting="up_adv_open"))
        self.status = label("", "Hint", wrap=True)
        card.add(self.status)

        # ------------------------------------------------------------ önizleme
        pv = self.add(Card(spacing=12, margins=(22, 18, 22, 18)))
        self.compare = CompareView(300, 600)
        pv.add(self.compare)
        self.scrub = Scrubber()                 # videoda hangi an (küçük karelerle)
        self.scrub.released.connect(self._time_changed)
        pv.add(self.scrub)
        self.pv_btn = button("up.preview", "", "scan-eye")
        self.pv_btn.clicked.connect(self.preview)
        hint = label("up.preview_hint", "Hint", wrap=True)
        pv.add(hbox(self.pv_btn, 14, hint, spacing=0))
        self.pv_card = pv

        self.btn = button("up.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

        self.preset.changed.connect(lambda _: self._preset_changed())
        self.scale.changed.connect(lambda _: self._changed())
        for w in (self.model, self.img_fmt, self.vcodec, self.device, self.speed):
            w.currentIndexChanged.connect(lambda _: self._changed())
        self._auto = QTimer(self)
        self._auto.setSingleShot(True)
        self._auto.setInterval(450)
        self._auto.timeout.connect(lambda: self.preview(auto=True))
        self.denoise.valueChanged.connect(lambda _: self._changed())
        self.grain.valueChanged.connect(lambda _: self._changed())
        i18n.bind(self, lambda w: w._sync())
        self.denoise.slider.sliderPressed.connect(lambda: self._overrides.__setitem__("denoise", True))
        self.grain.slider.sliderPressed.connect(lambda: self._overrides.__setitem__("grain", True))
        self.pv_card.hide()

    # ------------------------------------------------------------------ ayarlar
    def options(self) -> dict:
        return dict(preset=PRESETS[max(0, self.preset.index())], scale=upscale.SCALES[max(0, self.scale.index())],
                    denoise=self.denoise.value() / 100 if self._overrides.get("denoise") else None,
                    grain=self.grain.value() if self._overrides.get("grain") else None,
                    model=self.model.currentData() or "auto", device=self.device.currentData() or "auto",
                    img_fmt=self.img_fmt.currentData() or "same", vcodec=self.vcodec.currentData() or "h264",
                    speed=self.speed.currentData() or "quality")

    def preset_extra(self) -> dict:
        """Kayıtlı ayarlar için: sürgülere elle dokunulmuş mu (dokunulmadıysa hazır ayarın değeri geçer)."""
        return {"overrides": dict(self._overrides)}

    def apply_preset_extra(self, d: dict):
        o = d.get("overrides") or {}
        self._overrides = {"denoise": bool(o.get("denoise")), "grain": bool(o.get("grain"))}
        self._changed()

    def _preset_changed(self):
        """Hazır ayar değişince gürültü/gren sürgüleri o ayarın değerine döner (elle oynanmış olsa da)."""
        p = upscale.PRESETS[PRESETS[max(0, self.preset.index())]]
        self._overrides = {"denoise": False, "grain": False}
        self.denoise.setValue(int(p["denoise"] * 100))
        self.grain.setValue(p["grain"])
        self._changed()

    def _changed(self):
        settings.set("up", self.options())
        self._sync()
        if self.compare.has_images() and self._models_ready():
            self._auto.start()          # önizleme açıksa ayar değişince kendini yeniler

    def _is_video(self) -> bool:
        return bool(self.files) and Path(self.files[0]).suffix.lower() not in IMAGE_EXTS

    def _models_ready(self) -> bool:
        if not self.files:
            return False
        o = self.options()
        model, den, _g = up_choice(o, self._is_video())
        return all(ai.have(m) for m in upscale.needed_models(model, den))

    def _sync(self):
        o = self.options()
        self.preset_hint.setText(t(f"up.ph.{o['preset']}"))
        vid = self._is_video()
        model, den, _g = up_choice(o, vid)
        self.den_box.setEnabled(model == "up_general")
        w, h = self.info.get("width") or 0, self.info.get("height") or 0
        if w and h:
            w2, h2 = upscale.out_size(w, h, o["scale"])
            self.size_lb.setText(t("up.size_info", w=w, h=h, w2=w2, h2=h2))
        else:
            self.size_lb.setText("")
        self.scrub.setVisible(vid)
        if not ai.available():
            self.status.setText(ai.missing_text())
        else:
            need = [m for m in upscale.needed_models(model, den) if not ai.have(m)]
            parts = [t("ai.model_need", size=fmt.size(sum(ai.MODELS[m]["size"] for m in need)))
                     if need else t("ai.model_ready")]
            if vid:
                parts.append(t("up.video_slow"))
            self.status.setText("  ".join(parts))
        self.remove_btn.setVisible(ai.used_bytes() > 0 and not self.busy())

    def on_show(self):
        self._sync()

    def _remove(self):
        from .vocals import VocalsPage

        VocalsPage._remove(self)        # aynı onay penceresi + silme
        upscale.clear_sessions()

    # ------------------------------------------------------------------ dosyalar
    def set_files(self, files):
        self.files = [str(f) for f in files]
        if len(self.files) == 1:
            self.chip.set_file(self.files[0], t("common.reading"))
        else:
            self.chip.set_many(self.files)
        self.log.append(t("files.loaded", name=", ".join(Path(f).name for f in self.files[:3])
                          + (" …" if len(self.files) > 3 else "")))
        self.compare.clear()
        self.pv_card.show()
        self.probe_async(self.files[0], self._probed)

    def _cleared(self):
        self.files, self.info = [], {}
        self.compare.clear()
        self.pv_card.hide()
        self._sync()

    def _probed(self, path, info):
        if not self.files or path != self.files[0]:
            return
        self.info = info
        if len(self.files) == 1:      # resimde fps/süre anlamsız: sadece boyut
            self.chip.set_file(path, media_info(info) if self._is_video()
                               else (f"{info['width']}×{info['height']}" if info.get("width") else ""))
        if self._is_video():
            dur = self.info.get("duration") or 0
            self.scrub.set_media(path, dur, dur * 0.1)
            self._grab_frame()
        else:
            pm = QPixmap(path)
            if not pm.isNull():
                self.info["width"] = self.info.get("width") or pm.width()
                self.info["height"] = self.info.get("height") or pm.height()
                self.compare.set_before(pm, working=False)      # kaynak hemen büyük görünsün
        self._sync()

    def _time_sec(self) -> float:
        return self.scrub.value() if self._is_video() else 0.0

    def _time_changed(self, _sec):
        """Zaman çizelgesinde an değişti: önizleme yapıldıysa o anı yeniden işle, yapılmadıysa sadece kareyi göster."""
        if self.compare.has_images():
            self._new_moment = True             # yeni anın karesi hemen gelsin, AI üstüne parça parça dolsun
            self.preview(auto=True)
        else:
            self._grab_frame()

    def _grab_frame(self):
        from ..workers import FrameGrabJob

        if not self._is_video():
            return
        self._grab = FrameGrabJob(id(self) % 1000, self.files[0], self._time_sec())
        self._grab.frame.connect(lambda _i, p: None if self.compare.has_images()
                                 else self.compare.set_before(QPixmap(p), working=False))
        self._grab.start()

    def _partial(self, arr, k):
        if self.compare.has_images() and not getattr(self, "_pv_fresh", True):
            self.compare.progress = k           # önceki önizleme duruyor: sadece ilerleme çizgisi akar
            self.compare.update()
            return
        h, w = arr.shape[:2]
        img = QImage(arr.data, w, h, 3 * w, QImage.Format.Format_RGB888).copy()
        self.compare.set_after_partial(QPixmap.fromImage(img), k)

    # ------------------------------------------------------------------ önizleme
    def preview(self, auto=False):
        if not self.files or not ai.available():
            return
        if auto and self.busy():        # büyütme sürerken ayar değişti: kendiliğinden önizleme yok, işi yavaşlatmasın
            return
        try:
            running = self._pv_job is not None and self._pv_job.isRunning()
        except RuntimeError:            # iş nesnesi silinmiş
            running = False
        if running:
            self._auto.start()          # bitince yeniden dene
            return
        o = self.options()
        model, den, _g = up_choice(o, self._is_video())
        need = upscale.needed_models(model, den)
        if auto and not all(ai.have(m) for m in need):
            return
        if not auto and not confirm_model(self, *need):
            return
        self._pv_fresh = not self.compare.has_images() or getattr(self, "_new_moment", False)
        self._new_moment = False
        job = UpscaleJob([self.files[0]], o, preview=dict(file=self.files[0], time=self._time_sec()))
        job.preview_before.connect(lambda p: self.compare.set_before(p) if self._pv_fresh else None)
        job.preview_partial.connect(self._partial)
        job.preview_ready.connect(self.compare.set_images)
        job.log.connect(lambda m: self.log.append(m) if not auto else None)
        job.done.connect(lambda ok, msg, _o: (self.compare.set_busy(False), self.compare.set_working(False), self._sync(),
                                              None if ok or msg == t("job.cancelled") else self.log.append("✕ " + msg)))
        job.finished.connect(lambda j=job: setattr(self, "_pv_job", None) if self._pv_job is j else None)
        job.finished.connect(job.deleteLater)
        self._pv_job = job
        if not self.compare.has_images():
            self.compare.set_busy(True)
        self.compare.set_working(True)          # kararır + "Önizleme hazırlanıyor…" (bitince açılır)
        job.start()

    # ------------------------------------------------------------------ çalıştır
    def start(self):
        if not self.files:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg() or self.busy():
            return
        if not ai.available():
            self.log.append("✕ " + ai.missing_text())
            return
        o = self.options()
        need = set()
        for f in self.files:
            model, den, _g = up_choice(o, Path(f).suffix.lower() not in IMAGE_EXTS)
            need.update(upscale.needed_models(model, den))
        if not confirm_model(self, *sorted(need)):
            return
        settings.set("up", o)
        self._auto.stop()
        try:                            # süren önizleme varsa bıraksın: asıl iş motoru beklemesin
            if self._pv_job is not None and self._pv_job.isRunning():
                self._pv_job.cancel()
        except RuntimeError:
            pass
        self.bar.time_hint = self._time_sec() if self._is_video() else None   # sonuç kartı aynı anı göstersin
        self.run_job(UpscaleJob(self.files, o), self.bar, self.log, self.btn, on_done=lambda *_: self._sync())
