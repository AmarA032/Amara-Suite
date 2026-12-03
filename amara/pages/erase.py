"""Magic Eraser (LaMa AI): fotoğrafta fırçayla boyanan nesneyi, kişiyi, yazıyı ya da filigranı siler.
Kaydetmeden önce Önizle ile canlı önce/sonra karşılaştırması yapılabilir."""
from pathlib import Path

from PySide6.QtGui import QKeySequence, QPixmap, QShortcut

from .. import ai, fmt
from ..ai_jobs import EraseJob
from ..ffmpeg import IMAGE_EXTS
from ..i18n import t
from ..settings import settings
from ..widgets import dialogs
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label
from ..widgets.compare import CompareView
from ..widgets.forms import FieldBox, ValueSlider, select, set_by_data
from ..widgets.maskcanvas import MaskCanvas
from .base import Page
from .vocals import confirm_model

FORMATS = ["same", "png", "jpg", "webp"]


class ErasePage(Page):
    max_width = 1000

    def build(self):
        self.src: str | None = None
        self.last_out: str | None = None
        self._preview_cache: str | None = None      # aynı maske için önizlemede üretilen tam çözünürlüklü PNG
        self._gen = 0                               # bayat önizlemenin yeni maskeyi/dosyayı ezmesini önler
        s = settings.get("er") or {}

        self.drop = DropZone("er.drop", IMAGE_EXTS, icon="wand-sparkles")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        # ---------------------------------------------------------- tuval + fırça
        card = self.add(Card(spacing=12, margins=(24, 20, 24, 22)))
        self.mode = Segmented(["er.brush", "er.eraser"], index=0)
        self.brush = ValueSlider(10, 140, int(s.get("brush") or 36), lambda v: f"{v} px", 52)
        self.undo_btn = button("er.undo", "Ghost", "undo-2")
        self.clear_btn = button("er.clear", "Ghost", "trash-2")
        self.fmt = select(["up.f.same", "PNG", "JPG", "WebP"], data=FORMATS)
        set_by_data(self.fmt, s.get("fmt") or "same")

        tools_row = hbox(self.mode, 16, FieldBox("er.brush_size", self.brush), 14,
                         FieldBox("up.img_fmt", self.fmt), None, self.undo_btn, self.clear_btn, spacing=6)
        card.add(tools_row)

        self.canvas = MaskCanvas()
        self.canvas.set_brush(self.brush.value())
        card.add(self.canvas)

        self.hint = label("er.tip", "Hint", wrap=True)
        self.status = label("", "Muted", wrap=True)
        self.remove_btn = button("ai.remove", "Ghost", "✕")
        self.remove_btn.clicked.connect(self._remove_models)
        card.add(hbox(self.hint, None, self.remove_btn))
        card.add(self.status)

        # ---------------------------------------------------------- önce / sonra önizleme
        self.pv_card = self.add(Card(spacing=10, margins=(24, 18, 24, 18)))
        self.preview_btn = button("bg.preview", "", "scan-eye")
        self.preview_btn.clicked.connect(self.run_preview)
        self.use_res_btn = button("er.continue", "Ghost", "wand-sparkles")
        self.use_res_btn.clicked.connect(self._continue_from_result)
        self.use_res_btn.hide()
        self.pv_card.add(hbox(label("bg.preview_title", "FieldLabel"), None, self.use_res_btn, self.preview_btn))
        self.compare = CompareView(240, 540)
        self.compare.placeholder = "er.preview_hint"
        self.pv_card.add(self.compare)

        self.btn = button("er.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

        self.mode.changed.connect(lambda i: self.canvas.set_erase_mode(i == 1))
        self.brush.valueChanged.connect(self._brush_changed)
        self.fmt.currentIndexChanged.connect(lambda _: self._save_opts())
        self.undo_btn.clicked.connect(self.canvas.undo)
        self.clear_btn.clicked.connect(self.canvas.clear_mask)
        self.canvas.changed.connect(self._on_mask_changed)
        QShortcut(QKeySequence("Ctrl+Z"), self, activated=self.canvas.undo)
        self._sync()

    def _brush_changed(self, v: int):
        self.canvas.set_brush(v)
        self._save_opts()

    def _save_opts(self):
        settings.set("er", dict(brush=self.brush.value(), fmt=self.fmt.currentData() or "same"))

    def _on_mask_changed(self):
        self._gen += 1
        self._preview_cache = None      # maske değişti: önceki önizleme geçersiz
        self._sync()

    def on_show(self):
        self._sync()

    def _sync(self):
        has_img = bool(self.src)
        has_msk = self.canvas.has_mask()
        self.undo_btn.setEnabled(self.canvas.can_undo())
        self.clear_btn.setEnabled(has_msk)
        self.preview_btn.setEnabled(has_img and has_msk and not self.busy())
        self.use_res_btn.setVisible(bool(self.last_out and Path(self.last_out).is_file()))
        if not ai.available():
            self.status.setText(ai.missing_text())
        elif ai.have("lama"):
            self.status.setText(t("ai.model_ready"))
        else:
            self.status.setText(t("ai.model_need", size=fmt.size(ai.MODELS["lama"]["size"])))
        self.remove_btn.setVisible(ai.used_bytes() > 0 and not self.busy())

    def _remove_models(self):
        if self.busy():
            return
        if dialogs.ask(self, t("ai.remove"), t("ai.remove_q", size=fmt.size(ai.used_bytes())),
                       [("remove", t("ai.remove"), "danger"), ("cancel", t("common.cancel"), "cancel")]) == "remove":
            ai.remove_all()
            self._sync()

    def set_file(self, path: str):
        self._gen += 1
        self.src = path
        self.last_out = None
        self._preview_cache = None
        self.compare.clear()
        try:
            from PIL import Image, ImageOps

            im = ImageOps.exif_transpose(Image.open(path))
            meta = f"{im.width}×{im.height} · {Path(path).suffix.lstrip('.').upper()}"
        except Exception:  # noqa: BLE001
            meta = ""
        self.chip.set_file(path, meta)
        self.canvas.set_image(path)
        self.log.append(t("files.loaded", name=path))
        self._sync()

    def _cleared(self):
        self._gen += 1
        self.src = None
        self.last_out = None
        self._preview_cache = None
        self.canvas.set_image(None)
        self.compare.clear()
        self._sync()

    def _continue_from_result(self):
        if self.last_out and Path(self.last_out).is_file():
            self.set_file(self.last_out)

    # ------------------------------------------------------------------ önizleme & kaydet
    def run_preview(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.canvas.has_mask():
            self.log.append("✕ " + t("er.need_mask"))
            return
        if self.busy():
            return
        if not ai.available():
            self.log.append("✕ " + ai.missing_text())
            return
        if not confirm_model(self, "lama"):
            return
        gen = self._gen
        job = EraseJob(self.src, self.canvas.mask_pil(), preview=True)
        job.preview_both.connect(lambda b, a, g=gen: self._show_preview(b, a, g))
        self.compare.set_working(True)
        self.run_job(job, self.bar, self.log, self.preview_btn, quiet=True,
                     on_done=lambda *_: (self.compare.set_working(False), self._sync()))

    def _show_preview(self, before: str, after: str, gen: int | None = None):
        if gen is not None and gen != self._gen:
            return
        if QPixmap(after).isNull():
            return
        self._preview_cache = after
        self.last_out = after
        self.compare.set_images(before or after, after)
        self._sync()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.canvas.has_mask():
            self.log.append("✕ " + t("er.need_mask"))
            return
        if self.busy():
            return
        cached = self._preview_cache if (self._preview_cache and Path(self._preview_cache).is_file()) else None
        if not cached:
            if not ai.available():
                self.log.append("✕ " + ai.missing_text())
                return
            if not confirm_model(self, "lama"):
                return
        mask = self.canvas.mask_pil()
        src_before = self.src
        out_fmt = self.fmt.currentData() or "same"

        def done(ok, _msg, out):
            if ok and out and Path(out).is_file():
                self.last_out = out
                self.compare.set_images(src_before, out)
            self._sync()

        self.run_job(EraseJob(src_before, mask, out_fmt, cached_result=cached),
                     self.bar, self.log, self.btn, on_done=done)
