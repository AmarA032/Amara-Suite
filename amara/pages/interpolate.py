"""FPS Artır: RIFE (yapay zekâ, GPU · Flowframes'in motoru) ya da yedek CPU modu."""

from .. import rife
from ..ffmpeg import VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets import dialogs
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label, tip, toggle_row
from ..widgets.forms import Collapsible, FieldBox, ValueSlider, grid, page, select, set_by_data
from ..workers import INTERP_DEFAULTS, INTERP_OUTPUTS, InterpolateJob, RifeInstallJob, RifeTestJob
from .base import Page, media_info

MULTS = [2, 3, 4, 5, 6, 7, 8, 9, 10]   # RIFE v4 modelleri istenen sayıda ara kare üretebiliyor (-n)
TARGETS = [0, 48, 50, 60, 90, 100, 120, 144, 165, 240]
CRF_MIN, CRF_MAX = 10, 32
CPU_Q = ["fast", "balanced", "best"]


class InterpolatePage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**INTERP_DEFAULTS, **(settings.get("interp") or {})}
        self.drop = DropZone("drop.video", VIDEO_EXTS, icon="⇉")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: setattr(self, "src", None))
        self.add(self.chip)

        # ---------------------------------------------------------- motor
        eng = self.add(Card(spacing=12, margins=(26, 20, 26, 20)))
        eng.add(label("interp.engine", "FieldLabel"))
        self.engine = Segmented(["interp.e.rife", "interp.e.cpu"], index=0 if s["engine"] == "rife" else 1)
        tip(self.engine.buttons[0], "interp.h.rife")
        tip(self.engine.buttons[1], "interp.h.cpu")
        self.engine.changed.connect(lambda _: (self._save(), self._sync()))
        eng.add(self.engine)
        self.status = label("", "Muted", wrap=True)
        self.btn_get = button("rife.get", "Ghost", "⤓")
        self.btn_get.clicked.connect(lambda: self.install_rife(False))
        self.btn_remove = button("rife.remove", "Ghost", "✕")
        self.btn_remove.clicked.connect(self._remove_rife)
        srow = hbox(self.status, self.btn_get, self.btn_remove)
        srow.setStretch(0, 1)
        eng.add(srow)
        self.ibar, self.ilog = self.job_widgets()
        eng.add(self.ibar)

        # ---------------------------------------------------------- ayarlar
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        card.add(label("interp.mult", "FieldLabel"))
        self.mult = Segmented(texts=[f"{m}×" for m in MULTS],
                              index=MULTS.index(s["mult"]) if s["mult"] in MULTS else 0)
        self.mult.changed.connect(lambda _: (self.target.setCurrentIndex(0), self._save(), self._plan()))
        card.add(self.mult)
        self.target = select(["interp.t.mult"] + [f"{f} fps" for f in TARGETS[1:]], data=TARGETS)
        set_by_data(self.target, s["target_fps"])
        self.target.currentIndexChanged.connect(lambda _: (self._save(), self._plan()))
        self.output = select([f"interp.out.{o}" for o in INTERP_OUTPUTS], data=INTERP_OUTPUTS)
        set_by_data(self.output, s["output"])
        # kalite = CRF (düşük = daha iyi). ProRes'te CRF yok, kapanır.
        self.quality = ValueSlider(CRF_MIN, CRF_MAX, min(CRF_MAX, max(CRF_MIN, int(s["quality"]))),
                                   lambda v: f"CRF {v}", 80)
        self.f_quality = FieldBox("interp.quality", self.quality, "interp.h.quality")
        card.lay.addSpacing(6)
        card.add(grid([FieldBox("interp.target", self.target, "interp.h.target"),
                       FieldBox("interp.output", self.output),
                       self.f_quality, None]))
        self.plan = label("", "Muted")
        card.add(self.plan)

        # ---------------------------------------------------------- gelişmiş (RIFE)
        self.model = select(["interp.m.v46", "interp.m.v4"], data=rife.MODELS)
        set_by_data(self.model, s["model"])
        self.sens = ValueSlider(0, 100, int(s["sensitivity"]),
                                lambda v: t("interp.sens_off") if v == 0 else f"{v}%", 90)
        self.gpu = select()
        self._fill_gpus(s["gpu"])
        self.uhd = select(["enc.auto_short", "interp.on", "interp.off"], data=["auto", True, False])
        set_by_data(self.uhd, s["uhd"])
        self.ffmt = select(["interp.ff.png", "interp.ff.jpg"], data=["png", "jpg"])
        set_by_data(self.ffmt, s["frame_fmt"])
        tta_row, self.tta = toggle_row("interp.tta", bool(s["tta"]))
        tip(tta_row.itemAt(1).widget(), "interp.h.tta")
        stream_row, self.stream = toggle_row("interp.stream", bool(s.get("stream", True)))
        tip(stream_row.itemAt(1).widget(), "interp.h.stream")
        self.cpu_q = select([f"interp.cq.{q}" for q in CPU_Q], data=CPU_Q)
        set_by_data(self.cpu_q, s["cpu_quality"])
        self.f_cpu = FieldBox("interp.cpu_quality", self.cpu_q)
        self.rife_box = page(
            grid([FieldBox("interp.model", self.model, "interp.h.model"),
                  FieldBox("interp.sens", self.sens, "interp.h.sens"),
                  FieldBox("interp.gpu", self.gpu, "interp.h.gpu"),
                  FieldBox("interp.uhd", self.uhd, "interp.h.uhd"),
                  FieldBox("interp.frames", self.ffmt, "interp.h.frames"), None]),
            stream_row, tta_row)
        adv_body = page(self.rife_box, self.f_cpu)
        self.more = Collapsible("common.advanced", adv_body, setting="interp_adv_open")
        card.add(self.more)
        for w in (self.model, self.gpu, self.uhd, self.ffmt, self.cpu_q):
            w.currentIndexChanged.connect(lambda _: self._save())
        self.output.currentIndexChanged.connect(lambda _: (self._save(), self._sync()))
        self.sens.valueChanged.connect(lambda _: self._save())
        self.quality.valueChanged.connect(lambda _: self._save())
        self.tta.toggled.connect(lambda _: self._save())
        self.stream.toggled.connect(lambda _: self._save())

        self.btn = button("interp.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self.ibar.btn_open.hide()
        self.ilog.hide()
        i18n.bind(self, lambda w: (w._sync(), w._plan()))

    # ------------------------------------------------------------------ durum
    def on_show(self):
        self._sync()
        if rife.find_rife() and not settings.get("rife_gpus") and not getattr(self, "_tested", False):
            self._tested = True
            job = RifeTestJob()
            job.result.connect(lambda ok, gpus: self._fill_gpus(self.gpu.currentData()))
            self._bg_job = job
            job.start()

    def _fill_gpus(self, current):
        self.gpu.blockSignals(True)
        self.gpu.clear()
        self.gpu.addItem(t("enc.auto_short"), None)
        for i, name in settings.get("rife_gpus") or []:
            if i >= 0:
                self.gpu.addItem(f"{i} · {name}", i)
        self.gpu.addItem(t("interp.gpu_cpu"), -1)
        set_by_data(self.gpu, current)
        self.gpu.blockSignals(False)

    def _sync(self):
        have = rife.find_rife() is not None
        use_rife = self.engine.index() == 0
        gpus = [n for i, n in settings.get("rife_gpus") or [] if i >= 0]
        if have:
            self.status.setText(t("rife.installed", gpu=", ".join(gpus) or "Vulkan"))
        else:
            self.status.setText(t("rife.missing", mb=rife.APPROX_MB))
        busy = self.busy()
        self.btn_get.setVisible(not have and not busy)
        self.btn_remove.setVisible(have and not busy)
        self.rife_box.setEnabled(use_rife)
        self.f_cpu.setVisible(not use_rife)
        self.f_quality.setEnabled(self.output.currentData() != "mov_prores")

    def _plan(self):
        fps = self.info.get("fps") or 0
        tgt = self.target.currentData() or 0
        mult = MULTS[max(0, self.mult.index())]
        self.mult.setEnabled(not tgt)
        if fps:
            dst = tgt or fps * mult
            self.plan.setText(t("interp.plan_ui", src=f"{fps:.3g}", dst=f"{dst:.4g}"))
        else:
            self.plan.setText("")

    def _save(self):
        settings.set("interp", self.options())

    def options(self) -> dict:
        return dict(engine="rife" if self.engine.index() == 0 else "cpu", mult=MULTS[max(0, self.mult.index())],
                    target_fps=self.target.currentData() or 0, model=self.model.currentData(),
                    sensitivity=self.sens.value(), tta=self.tta.isChecked(), uhd=self.uhd.currentData(),
                    gpu=self.gpu.currentData(), frame_fmt=self.ffmt.currentData(),
                    output=self.output.currentData(), quality=self.quality.value(),
                    cpu_quality=self.cpu_q.currentData(), stream=self.stream.isChecked())

    # ------------------------------------------------------------------ RIFE kurulum
    def install_rife(self, then_start: bool):
        if self.busy():
            return
        job = RifeInstallJob()

        def done(ok, msg, out):
            self.ibar.btn_open.hide()
            self._fill_gpus(self.gpu.currentData())
            self._sync()
            if ok and then_start:
                self.start()

        self.btn_get.hide()
        self.run_job(job, self.ibar, self.log, self.btn, on_done=done)

    def _remove_rife(self):
        if self.busy():
            return
        if dialogs.ask(self, t("rife.remove"), t("rife.remove_q"),
                       [("remove", t("rife.remove"), "danger"), ("cancel", t("common.cancel"), "cancel")]) == "remove":
            rife.remove()
            settings.set("rife_gpus", [])
            self._fill_gpus(None)
            self._sync()

    def _ask_rife(self) -> str:
        """RIFE yoksa sor: 'install' | 'cpu' | 'cancel'"""
        pick = dialogs.ask(self, t("rife.ask_title"), t("rife.ask_body", mb=rife.APPROX_MB),
                           [("install", t("rife.ask_yes"), "primary"), ("cpu", t("rife.ask_cpu"), "normal"),
                            ("cancel", t("common.cancel"), "cancel")], default="install")
        return pick or "cancel"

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
        self._plan()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg():
            return
        o = self.options()
        if o["engine"] == "rife" and not rife.find_rife():
            ans = self._ask_rife()
            if ans == "install":
                self.install_rife(True)
                return
            if ans == "cancel":
                return
            o["engine"] = "cpu"
        self.run_job(InterpolateJob(self.src, o), self.bar, self.log, self.btn, on_done=lambda *_: self._sync())
        self._sync()
