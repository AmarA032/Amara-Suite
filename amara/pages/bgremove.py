"""Arka plan silici: resim ve videolarda yapay zekâ ya da yeşil/mavi perde (renk anahtarı).
Ayarları dosyayı işlemeden önce önizlemede (dama tahtası zemin üstünde) görebilirsin."""
from PySide6.QtGui import QColor, QPainter, QPixmap
from PySide6.QtWidgets import QColorDialog, QFileDialog

from .. import ai
from ..ai_jobs import BG_DEFAULTS, PHOTO_MODELS, BgRemoveJob
from ..ffmpeg import IMAGE_EXTS, VIDEO_EXTS
from ..i18n import t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, hbox, label, tip
from ..widgets.forms import FieldBox, ValueSlider, grid, repack, select, set_by_data
from .base import Page
from .vocals import confirm_model

METHODS = ["ai", "green", "blue", "custom"]
BGS = ["transparent", "color", "blur", "image"]


def _checker(w, h, s=12) -> QPixmap:
    pm = QPixmap(w, h)
    pm.fill(QColor(205, 205, 205))
    p = QPainter(pm)
    for y in range(0, h, s):
        for x in range(0, w, s):
            if (x // s + y // s) % 2:
                p.fillRect(x, y, s, s, QColor(150, 150, 150))
    p.end()
    return pm


class BgRemovePage(Page):
    def build(self):
        self.paths = []
        s = {**BG_DEFAULTS, **(settings.get("bgr") or {})}
        self.drop = DropZone("bg.drop", IMAGE_EXTS | VIDEO_EXTS, multi=True, icon="◪")
        self.drop.files.connect(self.set_files)
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(lambda: (self.paths.clear(), self._sync()))
        self.add(self.chip)

        # ---------------------------------------------------------- yöntem
        card = self.add(Card(spacing=14, margins=(26, 22, 26, 24)))
        card.add(label("bg.method", "FieldLabel"))
        method = s["method"] if s["method"] in METHODS else "ai"
        if method == "custom" and s["key"] in ("#00ff00", "#0047ff"):
            method = "green" if s["key"] == "#00ff00" else "blue"
        self.method = Segmented([f"bg.m.{m}" for m in METHODS], index=METHODS.index(method))
        tip(self.method.buttons[0], "bg.h.ai")
        tip(self.method.buttons[1], "bg.h.chroma")
        self.method.changed.connect(lambda _: self._changed())
        card.add(self.method)
        self.model = select([f"bg.q.{m}" for m in PHOTO_MODELS], data=list(PHOTO_MODELS))
        set_by_data(self.model, s["model"])
        self.f_model = FieldBox("bg.quality", self.model, "bg.h.quality")
        # video: RVM (akıcı, GPL-3.0) / kişiler (MODNet) / her konu (IS-Net)
        self.vmodel = select([f"bg.vq.{m}" for m in ai.VIDEO_MODELS], data=list(ai.VIDEO_MODELS))
        set_by_data(self.vmodel, s["vmodel"] if s.get("vmodel") in ai.VIDEO_MODELS else "rvm")
        self.f_vmodel = FieldBox("bg.vquality", self.vmodel, "bg.h.vquality")
        self.key = s["key"]
        self.key_btn = button("bg.key", "", "■")
        self.key_btn.clicked.connect(self._pick_key)
        self.f_key = FieldBox("bg.key", self.key_btn)
        self.sim = ValueSlider(5, 70, int(s["similarity"]), lambda v: f"{v}%", 54)
        self.blend = ValueSlider(0, 40, int(s["blend"]), lambda v: f"{v}%", 54)
        self.f_sim = FieldBox("bg.similarity", self.sim, "bg.h.similarity")
        self.f_blend = FieldBox("bg.blend", self.blend, "bg.h.blend")
        self._g1 = [self.f_model, self.f_vmodel, self.f_key, self.f_sim, self.f_blend]
        self.grid1 = grid(self._g1)
        card.add(self.grid1)

        # ---------------------------------------------------------- arka plan + çıktı
        self.bg = select([f"bg.b.{b}" for b in BGS], data=BGS)
        set_by_data(self.bg, s["bg"])
        self.bg_color = s["bg_color"]
        self.color_btn = button("bg.color", "", "■")
        self.color_btn.clicked.connect(self._pick_color)
        self.bg_image = s["bg_image"]
        self.image_btn = button("bg.pick_image", "", "▣")
        self.image_btn.clicked.connect(self._pick_image)
        self.vformat = select(["bg.v.mov", "bg.v.webm"], data=["mov", "webm"])
        set_by_data(self.vformat, s["vformat"])
        self.f_vformat = FieldBox("bg.vformat", self.vformat, "bg.h.vformat")
        self.f_extra = FieldBox("bg.color", self.color_btn)
        self.f_image = FieldBox("bg.image", self.image_btn)
        self._g2 = [FieldBox("bg.background", self.bg), self.f_vformat, self.f_extra, self.f_image]
        self.grid2 = grid(self._g2)
        card.add(self.grid2)
        self.note = label("", "Muted", wrap=True)
        card.add(self.note)

        # ---------------------------------------------------------- önizleme
        pv = self.add(Card(spacing=10, margins=(26, 18, 26, 18)))
        from ..widgets.compare import CompareView

        self.preview = CompareView(220, 600, checker=True)     # önce / sonra, tekerlekle yakınlaştır
        self.preview.placeholder = "bg.preview_hint"
        self.preview_btn = button("bg.preview", "", "◐")
        self.preview_btn.clicked.connect(self.run_preview)
        pv.add(hbox(label("bg.preview_title", "FieldLabel"), None, self.preview_btn))
        pv.add(self.preview)

        for w in (self.model, self.vmodel, self.bg, self.vformat):
            w.currentIndexChanged.connect(lambda _: self._changed())
        self.sim.valueChanged.connect(lambda _: self._changed())
        self.blend.valueChanged.connect(lambda _: self._changed())

        self.btn = button("bg.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._sync()

    # ------------------------------------------------------------------ ayarlar
    def options(self):
        m = METHODS[max(0, self.method.index())]
        key = {"green": "#00ff00", "blue": "#0047ff"}.get(m, self.key)
        return dict(method="ai" if m == "ai" else "custom", key=key, model=self.model.currentData() or "silueta",
                    vmodel=self.vmodel.currentData() or "rvm",
                    similarity=self.sim.value(), blend=self.blend.value(), bg=self.bg.currentData() or "transparent",
                    bg_color=self.bg_color, bg_image=self.bg_image, vformat=self.vformat.currentData() or "mov",
                    device="auto")

    def _changed(self):
        settings.set("bgr", self.options())
        self._sync()

    def _swatch(self, btn, color, text_key):
        btn.setText(f"■  {t(text_key)}  {color.upper()}")
        btn.setStyleSheet(f"QPushButton {{ color: {color}; }}")

    def _sync(self):
        o = self.options()
        ai_mode = o["method"] == "ai"
        has_img = any(p.lower().endswith(tuple(IMAGE_EXTS)) for p in self.paths)
        has_vid = any(not p.lower().endswith(tuple(IMAGE_EXTS)) for p in self.paths)
        self.f_model.setVisible(ai_mode and (has_img or not self.paths))
        self.f_vmodel.setVisible(ai_mode and (has_vid or not self.paths))
        chroma = not ai_mode
        for w in (self.f_sim, self.f_blend):
            w.setVisible(chroma)
        self.f_key.setVisible(METHODS[max(0, self.method.index())] == "custom")
        # bulanık arka plan sadece yapay zekâda anlamlı (yeşil perdeyi bulanıklaştırmak işe yaramaz)
        blur_i = BGS.index("blur")
        self.bg.model().item(blur_i).setEnabled(ai_mode)
        if not ai_mode and o["bg"] == "blur":
            self.bg.setCurrentIndex(0)
        self.f_extra.setVisible(o["bg"] == "color")
        self.f_image.setVisible(o["bg"] == "image")
        self.f_vformat.setVisible(o["bg"] == "transparent" and (has_vid or not self.paths))
        repack(self.grid1, self._g1)
        repack(self.grid2, self._g2)
        self._swatch(self.color_btn, self.bg_color, "bg.color")
        self._swatch(self.key_btn, self.key, "bg.key")
        if self.bg_image:
            self.image_btn.setText("  " + self.bg_image.replace("\\", "/").rsplit("/", 1)[-1][:40])
        notes = []
        if not ai.available():
            notes.append(ai.missing_text())
        elif ai_mode and has_vid:
            notes.append(t(f"bg.vnote.{o['vmodel']}"))
        if o["bg"] == "transparent" and has_img:
            notes.append(t("bg.png_note"))
        self.note.setText("  ·  ".join(notes))
        self.note.setVisible(bool(notes))

    def _pick_color(self):
        c = QColorDialog.getColor(QColor(self.bg_color), self, t("bg.color"))
        if c.isValid():
            self.bg_color = c.name()
            self._changed()

    def _pick_key(self):
        c = QColorDialog.getColor(QColor(self.key), self, t("bg.key"))
        if c.isValid():
            self.key = c.name()
            self._changed()

    def _pick_image(self):
        f, _ = QFileDialog.getOpenFileName(self, t("bg.image"), "", "Images (*.png *.jpg *.jpeg *.webp *.bmp)")
        if f:
            self.bg_image = f
            self._changed()

    # ------------------------------------------------------------------ dosyalar
    def set_files(self, files):
        self.paths = list(dict.fromkeys(files))
        if len(self.paths) == 1:
            self.chip.set_file(self.paths[0], "")
        else:
            self.chip.set_many(self.paths)
        self.log.append(t("files.count", n=len(self.paths)))
        self._sync()

    def _needed_models(self, o):
        if o["method"] != "ai":
            return []
        need = []
        if any(p.lower().endswith(tuple(IMAGE_EXTS)) for p in self.paths):
            need.append(o["model"])
        if any(not p.lower().endswith(tuple(IMAGE_EXTS)) for p in self.paths):
            need.append(o["vmodel"])
        return list(dict.fromkeys(need))        # foto + video ikisi de IS-Net ise bir kez

    def run_preview(self):
        if not self.paths:
            self.log.append(t("files.need"))
            return
        if self.busy() or not self.need_ffmpeg():
            return
        o = self.options()
        if o["bg"] == "image" and not self.bg_image:
            self.log.append("✕ " + t("bg.need_image"))
            return
        first = self.paths[:1]
        is_img = first[0].lower().endswith(tuple(IMAGE_EXTS))
        need = [o["model"] if is_img else o["vmodel"]] if o["method"] == "ai" else []
        if not confirm_model(self, *need):
            return
        job = BgRemoveJob(first, o, preview=True)
        job.preview_both.connect(self._show_preview)
        self.preview.set_working(True)
        self.run_job(job, self.bar, self.log, self.preview_btn, quiet=True,
                     on_done=lambda *_: self.preview.set_working(False))

    def _show_preview(self, before, after):
        if QPixmap(after).isNull():
            return
        self.preview.set_images(before or after, after)

    def start(self):
        if not self.paths:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg() or self.busy():
            return
        o = self.options()
        if o["bg"] == "image" and not self.bg_image:
            self.log.append("✕ " + t("bg.need_image"))
            return
        if not confirm_model(self, *self._needed_models(o)):
            return
        self.run_job(BgRemoveJob(self.paths, o), self.bar, self.log, self.btn)
