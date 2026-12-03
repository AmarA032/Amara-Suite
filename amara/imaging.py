"""Resim kaydetme: her format için kendi kalite / sıkıştırma ayarı (Resim Araçları + Sıkıştırıcı)."""
from pathlib import Path

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ICO_PNG_SIZES = [512, 1024]          # ICO en fazla 256 px olabilir; bunlar ayrı PNG olarak kaydedilir
SUBSAMPLING = ["4:2:0", "4:2:2", "4:4:4"]
PNG_COLORS = [0, 256, 128, 64, 32, 16]
GIF_COLORS = [256, 128, 64, 32, 16]
TIFF_COMP = ["tiff_lzw", "tiff_adobe_deflate", "jpeg", "raw"]
PDF_DPI = [72, 150, 300]
ICO_FIT = ["pad", "crop", "stretch"]

DEFAULTS = dict(
    jpg_quality=92, jpg_progressive=True, jpg_subsampling="4:2:0", bg="white",
    png_level=9, png_colors=0,
    webp_quality=90, webp_lossless=False, webp_method=4,
    avif_quality=75, avif_speed=6,
    ico_sizes=[16, 24, 32, 48, 64, 128, 256], ico_png=[], ico_fit="pad",
    tiff_comp="tiff_lzw",
    gif_colors=256, gif_dither=True,
    pdf_dpi=150,
    keep_exif=False,
)


def opts(**kw) -> dict:
    o = dict(DEFAULTS)
    o.update({k: v for k, v in kw.items() if k in DEFAULTS})
    return o


def has_alpha(img) -> bool:
    return "A" in img.getbands() or (img.mode == "P" and "transparency" in img.info)


def flatten(img, bg="white"):
    from PIL import Image

    if has_alpha(img) or img.mode in ("RGBA", "LA", "P"):
        rgba = img.convert("RGBA")
        base = Image.new("RGB", img.size, "black" if bg == "black" else "white")
        base.paste(rgba, mask=rgba.split()[-1])
        return base
    return img.convert("RGB")


def square(img, fit: str, size: int):
    """ICO için kare görsel: kenar boşluğu (şeffaf) / ortadan kırp / esnet."""
    from PIL import Image, ImageOps

    im = img.convert("RGBA")
    if fit == "stretch":
        return im.resize((size, size), Image.Resampling.LANCZOS)
    if fit == "crop":
        return ImageOps.fit(im, (size, size), Image.Resampling.LANCZOS)
    scale = size / max(im.size)
    w, h = max(1, round(im.width * scale)), max(1, round(im.height * scale))
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(im.resize((w, h), Image.Resampling.LANCZOS), ((size - w) // 2, (size - h) // 2))
    return canvas


def _meta(img, o) -> dict:
    kw = {}
    icc = img.info.get("icc_profile")
    if icc:
        kw["icc_profile"] = icc  # renk profili her zaman korunur (renkler kaymasın)
    if o.get("keep_exif"):
        ex = img.info.get("exif")
        if ex:
            kw["exif"] = ex
    return kw


def save(img, out: Path, target: str, o: dict | None = None) -> list[Path]:
    """Görseli hedef formatta kaydeder. Yazılan dosyaların listesini döndürür."""
    from PIL import Image

    o = opts(**(o or {}))
    out = Path(out)
    written = [out]
    meta = _meta(img, o)
    alpha = has_alpha(img)
    if target == "jpg":
        sub = {"4:4:4": 0, "4:2:2": 1, "4:2:0": 2}.get(o["jpg_subsampling"], 2)
        flatten(img, o["bg"]).save(out, "JPEG", quality=int(o["jpg_quality"]), optimize=True,
                                   progressive=bool(o["jpg_progressive"]), subsampling=sub, **meta)
    elif target == "png":
        im = img if img.mode in ("RGB", "RGBA", "L", "LA", "P", "I;16") else img.convert("RGBA")
        n = int(o["png_colors"] or 0)
        if n:
            src = im.convert("RGBA") if alpha else im.convert("RGB")
            method = Image.Quantize.FASTOCTREE if src.mode == "RGBA" else Image.Quantize.MEDIANCUT
            im = src.quantize(colors=n, method=method)
        level = int(o["png_level"])
        im.save(out, "PNG", optimize=level >= 9, compress_level=min(9, max(0, level)), **meta)
    elif target == "webp":
        im = img.convert("RGBA" if alpha else "RGB")
        im.save(out, "WEBP", quality=int(o["webp_quality"]), lossless=bool(o["webp_lossless"]),
                method=int(o["webp_method"]), **meta)
    elif target == "avif":
        im = img.convert("RGBA" if alpha else "RGB")
        im.save(out, "AVIF", quality=int(o["avif_quality"]), speed=int(o["avif_speed"]), **meta)
    elif target == "bmp":
        flatten(img, o["bg"]).save(out, "BMP")
    elif target == "tiff":
        comp = o["tiff_comp"]
        im = img.convert("RGB") if comp == "jpeg" else img.convert("RGBA" if alpha else "RGB")
        kw = {"compression": None if comp == "raw" else comp}
        if "icc_profile" in meta:
            kw["icc_profile"] = meta["icc_profile"]
        im.save(out, "TIFF", **kw)
    elif target == "ico":
        sizes = sorted({int(s) for s in (o["ico_sizes"] or [256]) if int(s) <= 256}) or [256]
        big = max(sizes)
        sq = square(img, o["ico_fit"], big)
        sq.save(out, "ICO", sizes=[(s, s) for s in sizes])
        for s in sorted(int(x) for x in o["ico_png"] or []):
            extra = out.with_name(f"{out.stem}_{s}x{s}.png")
            square(img, o["ico_fit"], s).save(extra, "PNG", optimize=True)
            written.append(extra)
    elif target == "gif":
        n = int(o["gif_colors"])
        dither = Image.Dither.FLOYDSTEINBERG if o["gif_dither"] else Image.Dither.NONE
        if alpha:
            im = img.convert("RGBA").quantize(colors=n, method=Image.Quantize.FASTOCTREE, dither=dither)
        else:
            im = img.convert("RGB").quantize(colors=n, method=Image.Quantize.MEDIANCUT, dither=dither)
        im.save(out, "GIF", optimize=True)
    elif target == "pdf":
        flatten(img, o["bg"]).save(out, "PDF", resolution=int(o["pdf_dpi"]))
    else:
        raise ValueError(target)
    return written


def quality_key(target: str) -> str | None:
    """Hedef boyuta sıkıştırırken değiştirilecek kalite ayarı."""
    return {"jpg": "jpg_quality", "webp": "webp_quality", "avif": "avif_quality"}.get(target)
