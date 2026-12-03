"""Her resim formatının kendi ayarları: JPG kalite/alt örnekleme, PNG renk azaltma, ICO boyutları ..."""
from PySide6.QtCore import Signal
from PySide6.QtWidgets import QSizePolicy, QStackedWidget, QVBoxLayout, QWidget

from .. import imaging
from ..i18n import t
from ..settings import settings
from .basic import hbox, label, tip, toggle_row
from .forms import FieldBox, ValueSlider, check, grid, page, select, set_by_data

FORMATS = ["png", "jpg", "webp", "avif", "bmp", "tiff", "ico", "gif", "pdf"]


def _w(layout) -> QWidget:
    w = QWidget()
    w.setLayout(layout)
    return w


class ImageOptions(QWidget):
    changed = Signal()

    def __init__(self, setting="img_opts"):
        super().__init__()
        self.setting = setting
        saved = imaging.opts(**(settings.get(setting) or {}))
        self.stack = QStackedWidget()
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(self.stack)
        self.pages = {}
        pct = lambda v: f"{v}"  # noqa: E731

        # JPG
        self.jpg_q = ValueSlider(1, 100, saved["jpg_quality"], lambda v: f"{v}  ·  {self._qword(v)}", 150)
        prog_row, self.jpg_prog = toggle_row("img.o.progressive", saved["jpg_progressive"])
        self.jpg_sub = select(["img.o.sub420", "img.o.sub422", "img.o.sub444"], data=imaging.SUBSAMPLING)
        set_by_data(self.jpg_sub, saved["jpg_subsampling"])
        self.bg = select(["img.o.white", "img.o.black"], data=["white", "black"])
        set_by_data(self.bg, saved["bg"])
        self._add("jpg", page(FieldBox("img.o.quality", self.jpg_q, "img.h.jpg_quality"),
                              grid([FieldBox("img.o.subsampling", self.jpg_sub, "img.h.subsampling"),
                                    FieldBox("img.o.bg", self.bg, "img.h.bg")]), prog_row))
        tip(prog_row.itemAt(1).widget(), "img.h.progressive")

        # PNG
        self.png_level = ValueSlider(0, 9, saved["png_level"], lambda v: t("img.o.level_max") if v == 9 else str(v))
        self.png_colors = select(["img.o.full_color"] + [f"{n}" for n in imaging.PNG_COLORS[1:]],
                                 data=imaging.PNG_COLORS)
        set_by_data(self.png_colors, saved["png_colors"])
        self._add("png", page(grid([FieldBox("img.o.compression", self.png_level, "img.h.png_level"),
                                    FieldBox("img.o.colors", self.png_colors, "img.h.png_colors")])))

        # WEBP
        self.webp_q = ValueSlider(1, 100, saved["webp_quality"], lambda v: f"{v}  ·  {self._qword(v)}", 150)
        ll_row, self.webp_ll = toggle_row("img.o.lossless", saved["webp_lossless"])
        self.webp_m = ValueSlider(0, 6, saved["webp_method"], pct)
        self._add("webp", page(grid([FieldBox("img.o.quality", self.webp_q),
                                     FieldBox("img.o.effort", self.webp_m, "img.h.effort")]), ll_row))
        tip(ll_row.itemAt(1).widget(), "img.h.lossless")

        # AVIF
        self.avif_q = ValueSlider(1, 100, saved["avif_quality"], lambda v: f"{v}  ·  {self._qword(v)}", 150)
        self.avif_s = ValueSlider(0, 10, saved["avif_speed"], pct)
        self._add("avif", page(grid([FieldBox("img.o.quality", self.avif_q),
                                     FieldBox("img.o.speed", self.avif_s, "img.h.avif_speed")])))

        # BMP
        self._add("bmp", page(label("img.o.no_settings", "Muted")))

        # TIFF
        self.tiff = select(["LZW", "Deflate (ZIP)", "JPEG", "img.o.uncompressed"], data=imaging.TIFF_COMP)
        set_by_data(self.tiff, saved["tiff_comp"])
        self._add("tiff", page(grid([FieldBox("img.o.compression", self.tiff, "img.h.tiff")])))

        # ICO
        self.ico_boxes = {s: check(f"{s}×{s}", s in saved["ico_sizes"]) for s in imaging.ICO_SIZES}
        self.ico_png = {s: check(f"{s}×{s}  PNG", s in saved["ico_png"]) for s in imaging.ICO_PNG_SIZES}
        for s, cb in self.ico_png.items():
            tip(cb, "img.h.ico_png")
        self.ico_fit = select([f"img.o.fit_{f}" for f in imaging.ICO_FIT], data=imaging.ICO_FIT)
        set_by_data(self.ico_fit, saved["ico_fit"])
        sizes = grid(list(self.ico_boxes.values()) + list(self.ico_png.values()), cols=5, hspace=18, vspace=10)
        self._add("ico", page(label("img.o.ico_sizes", "FieldLabel"), sizes,
                              grid([FieldBox("img.o.fit", self.ico_fit, "img.h.fit")])))

        # GIF
        self.gif_colors = select(items=[(str(n), n) for n in imaging.GIF_COLORS])
        set_by_data(self.gif_colors, saved["gif_colors"])
        dz_row, self.gif_dither = toggle_row("img.o.dither", saved["gif_dither"])
        self._add("gif", page(grid([FieldBox("img.o.colors", self.gif_colors)]), dz_row))
        tip(dz_row.itemAt(1).widget(), "img.h.dither")

        # PDF
        self.pdf_dpi = select(items=[(f"{d} DPI", d) for d in imaging.PDF_DPI])
        set_by_data(self.pdf_dpi, saved["pdf_dpi"])
        self.bg_pdf = select(["img.o.white", "img.o.black"], data=["white", "black"])
        set_by_data(self.bg_pdf, saved["bg"])
        self._add("pdf", page(grid([FieldBox("img.o.dpi", self.pdf_dpi, "img.h.dpi"),
                                    FieldBox("img.o.bg", self.bg_pdf, "img.h.bg")])))

        for w in (self.jpg_q, self.jpg_prog, self.jpg_sub, self.bg, self.png_level, self.png_colors, self.webp_q,
                  self.webp_ll, self.webp_m, self.avif_q, self.avif_s, self.tiff, self.ico_fit, self.gif_colors,
                  self.gif_dither, self.pdf_dpi, self.bg_pdf, *self.ico_boxes.values(), *self.ico_png.values()):
            for sig in ("currentIndexChanged", "valueChanged", "toggled"):
                s = getattr(w, sig, None)
                if s is not None:
                    s.connect(self._store)
                    break
        self.bg_pdf.currentIndexChanged.connect(lambda i: self.bg.setCurrentIndex(i))
        self.bg.currentIndexChanged.connect(lambda i: self.bg_pdf.setCurrentIndex(i))
        self.webp_ll.toggled.connect(lambda on: self.webp_q.setEnabled(not on))
        self.webp_q.setEnabled(not self.webp_ll.isChecked())
        self.set_target("png")

    def _qword(self, v):
        return t("enc.q.excellent" if v >= 90 else "enc.q.high" if v >= 75 else "enc.q.medium" if v >= 50
                 else "enc.q.low")

    def _add(self, fmt, w):
        self.pages[fmt] = self.stack.count()
        self.stack.addWidget(w)

    def set_target(self, fmt: str):
        i = self.pages.get(fmt, 0)
        self.stack.setCurrentIndex(i)
        for k in range(self.stack.count()):
            pol = QSizePolicy.Policy.Preferred if k == i else QSizePolicy.Policy.Ignored
            self.stack.widget(k).setSizePolicy(QSizePolicy.Policy.Preferred, pol)
        self.stack.adjustSize()

    def options(self) -> dict:
        return imaging.opts(
            jpg_quality=self.jpg_q.value(), jpg_progressive=self.jpg_prog.isChecked(),
            jpg_subsampling=self.jpg_sub.currentData(), bg=self.bg.currentData(),
            png_level=self.png_level.value(), png_colors=self.png_colors.currentData(),
            webp_quality=self.webp_q.value(), webp_lossless=self.webp_ll.isChecked(), webp_method=self.webp_m.value(),
            avif_quality=self.avif_q.value(), avif_speed=self.avif_s.value(),
            ico_sizes=[s for s, cb in self.ico_boxes.items() if cb.isChecked()] or [256],
            ico_png=[s for s, cb in self.ico_png.items() if cb.isChecked()], ico_fit=self.ico_fit.currentData(),
            tiff_comp=self.tiff.currentData(), gif_colors=self.gif_colors.currentData(),
            gif_dither=self.gif_dither.isChecked(), pdf_dpi=self.pdf_dpi.currentData(),
            keep_exif=bool((settings.get(self.setting) or {}).get("keep_exif", False)))

    def _store(self, *_):
        o = self.options()
        old = settings.get(self.setting) or {}
        o["keep_exif"] = bool(old.get("keep_exif", False))
        settings.set(self.setting, o)
        self.changed.emit()


def size_row():
    """Özel boyut: genişlik × yükseklik + oranı koru."""
    from .forms import spin

    w = spin(0, 20000, int(settings.get("img_custom_w") or 0), " px", 2)
    h = spin(0, 20000, int(settings.get("img_custom_h") or 0), " px", 2)
    for s in (w, h):
        s.setSpecialValueText("auto")
    keep_row, keep = toggle_row("img.keep_aspect", settings.get("img_keep_aspect") is not False)
    w.valueChanged.connect(lambda v: settings.set("img_custom_w", v))
    h.valueChanged.connect(lambda v: settings.set("img_custom_h", v))
    keep.toggled.connect(lambda on: settings.set("img_keep_aspect", on))
    box = _w(hbox(FieldBox("enc.width", w), 20, label("", "Muted"), FieldBox("enc.height", h), 28, _w(keep_row),
                  None, spacing=6))
    return box, w, h, keep
