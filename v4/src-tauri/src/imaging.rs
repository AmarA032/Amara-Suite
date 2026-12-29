use crate::heif;
use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, problem_with, real_ext};
use crate::media_jobs::{emit_log, emit_progress};
use fast_image_resize::images::{Image as FirImage, ImageRef as FirImageRef};
use fast_image_resize::{FilterType as FirFilter, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::ico::IcoEncoder;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::metadata::Orientation;
use image::{ImageDecoder, DynamicImage, ExtendedColorType, GrayImage, ImageEncoder, Rgb, RgbImage, RgbaImage};
use qrcode::render::svg;
use qrcode::{Color, EcLevel, QrCode};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::AppHandle;

// ========================================================================= OPENING PHOTOS
/// The content decides the format: many pictures saved from the web carry the wrong extension.
fn photo_decoder(path: &Path) -> Result<impl ImageDecoder, String> {
    let reader = image::ImageReader::open(path).and_then(|r| r.with_guessed_format()).map_err(|e| e.to_string())?;
    reader.into_decoder().map_err(|e| format!("Failed to open image: {e}"))
}

/// Phones store a portrait photo lying down, with a note which way is up. Viewers and the page follow that
/// note, so every tool opens photos here, already upright.
pub fn open_photo(path: &Path) -> Result<DynamicImage, String> { open_photo_with_exif(path).map(|(img, _)| img) }

/// Also returns the EXIF data, without the note: the pixels are upright now.
fn open_photo_with_exif(path: &Path) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    // A video called .jpg, a text file, half a download: say that, not what the decoder tripped over.
    read_photo(path).or_else(|e| rare_photo(path, &e).map(|img| (img, None)).ok_or(e)).map_err(|e| if heif::is_heif(path) && !e.contains("damaged") { e } else if crate::ffmpeg::is_image(path) { problem_with(path) } else { "FILE_NOT_HERE: this is no picture".into() })
}

/// Kinds the `image` crate knows by name but not from inside, such as scans stored like video (YCbCr TIFF). FFmpeg reads them.
fn rare_photo(path: &Path, why: &str) -> Option<DynamicImage> {
    if !why.contains("not support") { return None; }
    let done = crate::ffmpeg::quiet_cmd(&heif::ffmpeg().ok()?).args(["-hide_banner", "-loglevel", "error", "-xerror", "-i", &clean_win_path(path)])
        .args(["-frames:v", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"]).output().ok()?;
    if done.status.success() { image::load_from_memory_with_format(&done.stdout, image::ImageFormat::Png).ok() } else { None }
}

fn read_photo(path: &Path) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    if heif::is_heif(path) { return heif::open(path); }
    let mut decoder = photo_decoder(path)?;
    if real_ext(path) == "ico" { if let Some(icon) = open_icon(path) { return Ok((icon, None)); } }
    let up = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut exif = decoder.exif_metadata().ok().flatten();
    if let Some(data) = &mut exif { let _ = Orientation::remove_from_exif_chunk(data); }
    let wide = decoder.icc_profile().ok().flatten().and_then(|icc| crate::icc::Wide::from_profile(&icc));
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| format!("Failed to open image: {e}"))?;
    if let Some(wide) = wide { wide.apply(&mut img); }
    img.apply_orientation(up);
    Ok((img, exif))
}

/// The largest picture of an icon, when it is a PNG. The `image` crate refuses those without transparency.
fn open_icon(path: &Path) -> Option<DynamicImage> {
    let file = fs::read(path).ok()?;
    let number = |at: usize| Some(u32::from_le_bytes(file.get(at..at + 4)?.try_into().ok()?) as usize);
    let side = |v: u8| if v == 0 { 256u32 } else { v as u32 };
    let count = *file.get(4)? as usize;
    let best = (0..count).map(|i| 6 + i * 16).filter(|at| at + 16 <= file.len())
        .max_by_key(|&at| (side(file[at]) * side(file[at + 1]), number(at + 8)))?;
    let from = number(best + 12)?;
    let png = file.get(from..from.checked_add(number(best + 8)?)?)?;
    image::load_from_memory_with_format(png, image::ImageFormat::Png).ok()
}

/// Splits off the transparency, for the AI tools: they only know colors. Under clear parts the color is invisible and
/// often black, and would show up as a dark edge, so it is filled in from around.
pub fn split_alpha(img: DynamicImage) -> (RgbImage, Option<GrayImage>) {
    let rgba = if img.color().has_alpha() { img.into_rgba8() } else { return (img.into_rgb8(), None) };
    if rgba.as_raw().par_chunks_exact(4).all(|p| p[3] == 255) { return (DynamicImage::ImageRgba8(rgba).into_rgb8(), None); }
    let (w, h) = rgba.dimensions();
    let (sw, sh) = (w.div_ceil(8), h.div_ceil(8));
    let alpha = GrayImage::from_raw(w, h, rgba.as_raw().par_chunks_exact(4).map(|p| p[3]).collect()).unwrap_or_else(|| GrayImage::new(w, h));
    let weighted: Vec<u8> = rgba.as_raw().par_chunks_exact(4).flat_map_iter(|p| [0, 1, 2].map(|c| (p[c] as u16 * p[3] as u16 / 255) as u8)).collect();
    let weighted = RgbImage::from_raw(w, h, weighted).unwrap_or_else(|| RgbImage::new(w, h));
    let (mut around, cover) = (fast_resize_rgb(&weighted, sw, sh, false), fast_resize_luma(&alpha, sw, sh, false));
    for (p, a) in around.pixels_mut().zip(cover.pixels()) {
        if a[0] > 0 { for c in &mut p.0 { *c = (*c as u32 * 255 / a[0] as u32).min(255) as u8; } }
    }
    let around = fast_resize_rgb(&around, w, h, false);
    let mut rgb = DynamicImage::ImageRgba8(rgba).into_rgb8();
    for ((p, a), fill) in rgb.pixels_mut().zip(alpha.pixels()).zip(around.pixels()) { if a[0] == 0 { *p = *fill; } }
    (rgb, Some(alpha))
}

/// Puts the transparency back, at whatever size the picture has now.
pub fn join_alpha(rgb: RgbImage, alpha: Option<GrayImage>) -> DynamicImage {
    let Some(alpha) = alpha else { return DynamicImage::ImageRgb8(rgb) };
    let alpha = fast_resize_luma(&alpha, rgb.width(), rgb.height(), true);
    let mut both = DynamicImage::ImageRgb8(rgb).into_rgba8();
    for (p, a) in both.pixels_mut().zip(alpha.pixels()) { p[3] = a[0]; }
    DynamicImage::ImageRgba8(both)
}

/// What "same as the photo" means for the AI tools and the converter. HEIC can be read, but not written.
pub fn same_format(path: &Path) -> &'static str {
    match real_ext(path).as_str() {
        "jpg" | "jpeg" | "heic" | "heif" => "jpg",
        "webp" => "webp",
        "avif" => "avif",
        _ => "png",
    }
}

/// Saves a finished photo as jpg, webp, avif or png.
pub fn save_photo(img: &DynamicImage, out: &Path, ext: &str) -> Result<(), String> {
    let format = match ext {
        "avif" => return fs::write(out, heif::encode(&img.to_rgba8(), 90, None)?).map_err(|e| e.to_string()),
        // JPEG knows no transparency. Clear parts become white, as in the converter.
        "jpg" if img.color().has_alpha() => {
            return flatten_alpha(img, [255; 3]).save_with_format(out, image::ImageFormat::Jpeg).map_err(|e| e.to_string());
        }
        "jpg" => image::ImageFormat::Jpeg,
        "webp" => image::ImageFormat::WebP,
        _ => image::ImageFormat::Png,
    };
    img.save_with_format(out, format).map_err(|e| e.to_string())
}

/// Size of the upright photo.
pub fn photo_size(path: &Path) -> Result<(u32, u32), String> {
    if heif::is_heif(path) { return heif::size(path); }
    let mut decoder = match photo_decoder(path) {
        Ok(decoder) => decoder,
        Err(e) => return rare_photo(path, &e).map(|img| (img.width(), img.height())).ok_or(e),
    };
    let (w, h) = decoder.dimensions();
    let sideways = decoder.orientation().is_ok_and(|o| o.to_exif() >= 5);
    Ok(if sideways { (h, w) } else { (w, h) })
}

// ========================================================================= SIMD RESIZE & OXIPNG
/// Runtime-dispatched AVX2 / SSE4.1 SIMD resize for RGB8 buffers.
pub fn fast_resize_rgb(src: &RgbImage, nw: u32, nh: u32, high_quality: bool) -> RgbImage {
    let (w, h) = src.dimensions();
    let nw = nw.max(1);
    let nh = nh.max(1);
    if w == nw && h == nh {
        return src.clone();
    }
    let alg = if high_quality {
        ResizeAlg::Convolution(FirFilter::Lanczos3)
    } else {
        ResizeAlg::Convolution(FirFilter::Bilinear)
    };
    if let Ok(sr) = FirImageRef::new(w, h, src.as_raw(), PixelType::U8x3) {
        let mut dst = FirImage::new(nw, nh, PixelType::U8x3);
        let mut resizer = Resizer::new();
        let opts = ResizeOptions::new().resize_alg(alg);
        if resizer.resize(&sr, &mut dst, &opts).is_ok() {
            if let Some(im) = RgbImage::from_raw(nw, nh, dst.into_vec()) {
                return im;
            }
        }
    }
    let f = if high_quality { image::imageops::FilterType::Lanczos3 } else { image::imageops::FilterType::Triangle };
    image::imageops::resize(src, nw, nh, f)
}

/// Runtime-dispatched AVX2 / SSE4.1 SIMD resize for RGBA8 buffers.
pub fn fast_resize_rgba(src: &RgbaImage, nw: u32, nh: u32, high_quality: bool) -> RgbaImage {
    let (w, h) = src.dimensions();
    let nw = nw.max(1);
    let nh = nh.max(1);
    if w == nw && h == nh {
        return src.clone();
    }
    let alg = if high_quality {
        ResizeAlg::Convolution(FirFilter::Lanczos3)
    } else {
        ResizeAlg::Convolution(FirFilter::Bilinear)
    };
    if let Ok(sr) = FirImageRef::new(w, h, src.as_raw(), PixelType::U8x4) {
        let mut dst = FirImage::new(nw, nh, PixelType::U8x4);
        let mut resizer = Resizer::new();
        let opts = ResizeOptions::new().resize_alg(alg);
        if resizer.resize(&sr, &mut dst, &opts).is_ok() {
            if let Some(im) = RgbaImage::from_raw(nw, nh, dst.into_vec()) {
                return im;
            }
        }
    }
    let f = if high_quality { image::imageops::FilterType::Lanczos3 } else { image::imageops::FilterType::Triangle };
    image::imageops::resize(src, nw, nh, f)
}

/// Runtime-dispatched AVX2 / SSE4.1 SIMD resize for single-channel Luma8 masks/images.
pub fn fast_resize_luma(src: &GrayImage, nw: u32, nh: u32, high_quality: bool) -> GrayImage {
    let (w, h) = src.dimensions();
    let nw = nw.max(1);
    let nh = nh.max(1);
    if w == nw && h == nh {
        return src.clone();
    }
    let alg = if high_quality {
        ResizeAlg::Convolution(FirFilter::Lanczos3)
    } else {
        ResizeAlg::Convolution(FirFilter::Bilinear)
    };
    if let Ok(sr) = FirImageRef::new(w, h, src.as_raw(), PixelType::U8) {
        let mut dst = FirImage::new(nw, nh, PixelType::U8);
        let mut resizer = Resizer::new();
        let opts = ResizeOptions::new().resize_alg(alg);
        if resizer.resize(&sr, &mut dst, &opts).is_ok() {
            if let Some(im) = GrayImage::from_raw(nw, nh, dst.into_vec()) {
                return im;
            }
        }
    }
    let f = if high_quality { image::imageops::FilterType::Lanczos3 } else { image::imageops::FilterType::Triangle };
    image::imageops::resize(src, nw, nh, f)
}

/// Resize any `DynamicImage` using AVX2 / SSE4.1 SIMD preserving channel layout.
pub fn fast_resize_dynamic(img: &DynamicImage, nw: u32, nh: u32, high_quality: bool) -> DynamicImage {
    match img {
        DynamicImage::ImageRgb8(im) => DynamicImage::ImageRgb8(fast_resize_rgb(im, nw, nh, high_quality)),
        DynamicImage::ImageLuma8(im) => DynamicImage::ImageLuma8(fast_resize_luma(im, nw, nh, high_quality)),
        _ => DynamicImage::ImageRgba8(fast_resize_rgba(&img.to_rgba8(), nw, nh, high_quality)),
    }
}

/// Pure-Rust multi-threaded lossless PNG optimizer (`rayon`, zero C deps):
/// 1) Auto-reduces bit-layout losslessly (`RGBA8 -> RGB8` when opaque, `-> L8` when opaque gray).
/// 2) Evaluates PNG row filter strategies in parallel across all CPU cores and keeps the smallest byte stream.
pub fn encode_png_oxipng(rgba: &[u8], w: u32, h: u32, preset: u8) -> Result<Vec<u8>, String> {
    encode_png_options(rgba, w, h, preset, CompressionType::Best, None)
}

const PNG_LOOK: u8 = 3;
const PNG_KEEP: usize = 2;

fn encode_png_options(rgba: &[u8], w: u32, h: u32, preset: u8, compression: CompressionType, exif: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let (opaque, gray) = rgba
        .par_chunks_exact(4)
        .fold(
            || (true, true),
            |(op, gr), px| (op && px[3] == 255, gr && px[0] == px[1] && px[1] == px[2]),
        )
        .reduce(|| (true, true), |(o1, g1), (o2, g2)| (o1 && o2, g1 && g2));

    let (pixels, color): (Vec<u8>, ExtendedColorType) = if opaque && gray {
        let g: Vec<u8> = rgba.par_chunks_exact(4).map(|px| px[0]).collect();
        (g, ExtendedColorType::L8)
    } else if opaque {
        let mut rgb = vec![0u8; (w as usize) * (h as usize) * 3];
        rgb.par_chunks_exact_mut(3)
            .zip(rgba.par_chunks_exact(4))
            .for_each(|(o, px)| {
                o[0] = px[0];
                o[1] = px[1];
                o[2] = px[2];
            });
        (rgb, ExtendedColorType::Rgb8)
    } else if gray {
        let mut la = vec![0u8; (w as usize) * (h as usize) * 2];
        la.par_chunks_exact_mut(2)
            .zip(rgba.par_chunks_exact(4))
            .for_each(|(o, px)| {
                o[0] = px[0];
                o[1] = px[3];
            });
        (la, ExtendedColorType::La8)
    } else {
        (rgba.to_vec(), ExtendedColorType::Rgba8)
    };

    let filters: &[FilterType] = match preset {
        0..=1 => &[FilterType::Sub, FilterType::Adaptive],
        2 => &[FilterType::NoFilter, FilterType::Sub, FilterType::Paeth, FilterType::Adaptive],
        _ => &[
            FilterType::NoFilter,
            FilterType::Sub,
            FilterType::Up,
            FilterType::Avg,
            FilterType::Paeth,
            FilterType::Adaptive,
        ],
    };

    let encode = |flt: FilterType, compression: CompressionType| {
        let mut buf = Vec::new();
        let mut encoder = PngEncoder::new_with_quality(&mut buf, compression, flt);
        if let Some(data) = exif { encoder.set_exif_metadata(data.to_vec()).ok()?; }
        encoder.write_image(&pixels, w, h, color).ok()?;
        Some(buf)
    };
    if matches!(compression, CompressionType::Level(n) if n <= PNG_LOOK) {
        return filters.par_iter().filter_map(|&flt| encode(flt, compression)).min_by_key(|b| b.len())
            .ok_or_else(|| "PNG encoding failed".to_string());
    }
    // A quick look tells which filters suit the picture. Only the best of them get the slow treatment.
    let mut ranked: Vec<(usize, FilterType)> = filters.par_iter()
        .filter_map(|&flt| Some((encode(flt, CompressionType::Level(PNG_LOOK))?.len(), flt)))
        .collect();
    ranked.sort_by_key(|(size, _)| *size);
    ranked.truncate(PNG_KEEP);
    ranked.par_iter().filter_map(|&(_, flt)| encode(flt, compression)).min_by_key(|b| b.len())
        .ok_or_else(|| "PNG encoding failed".to_string())
}

/// Fast downscaled preview encoder for the zero-copy `amara://thumb` URI protocol.
/// Avoids decoding giant 4K+ files on the WebView UI thread and avoids base64 JSON inflation.
pub fn render_fast_thumbnail(path: &Path, max_side: u32) -> Result<(Vec<u8>, &'static str), String> {
    let max_s = max_side.clamp(64, 2048);
    let img = open_photo(path)?;
    let (w, h) = (img.width(), img.height());
    let resized = if w > max_s || h > max_s {
        let sc = max_s as f64 / w.max(h) as f64;
        let nw = (w as f64 * sc).round().max(1.0) as u32;
        let nh = (h as f64 * sc).round().max(1.0) as u32;
        fast_resize_dynamic(&img, nw, nh, false)
    } else {
        img
    };
    let ext = real_ext(path);
    if matches!(ext.as_str(), "png" | "webp" | "avif" | "ico" | "gif") && resized.color().has_alpha() {
        let rgba = resized.to_rgba8();
        let mut buf = Vec::new();
        PngEncoder::new_with_quality(&mut buf, CompressionType::Fast, FilterType::Sub)
            .write_image(&rgba, rgba.width(), rgba.height(), ExtendedColorType::Rgba8)
            .map_err(|e| e.to_string())?;
        Ok((buf, "image/png"))
    } else {
        let rgb = resized.to_rgb8();
        let mut buf = Vec::new();
        JpegEncoder::new_with_quality(&mut buf, 86)
            .encode(&rgb, rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
            .map_err(|e| e.to_string())?;
        Ok((buf, "image/jpeg"))
    }
}

fn parse_hex_rgb(hex: &str, fallback: [u8; 3]) -> [u8; 3] {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return fallback;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok();
    let g = u8::from_str_radix(&h[2..4], 16).ok();
    let b = u8::from_str_radix(&h[4..6], 16).ok();
    match (r, g, b) {
        (Some(r), Some(g), Some(b)) => [r, g, b],
        _ => fallback,
    }
}

fn flatten_alpha(img: &DynamicImage, bg_rgb: [u8; 3]) -> RgbImage {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let src = rgba.as_raw();
    let mut dst = vec![0u8; (w as usize) * (h as usize) * 3];
    let (br, bg, bb) = (bg_rgb[0] as f32, bg_rgb[1] as f32, bg_rgb[2] as f32);
    dst.par_chunks_exact_mut(3)
        .zip(src.par_chunks_exact(4))
        .for_each(|(o, px)| {
            let a = px[3] as f32 * (1.0 / 255.0);
            let inv = 1.0 - a;
            o[0] = (px[0] as f32 * a + br * inv).round() as u8;
            o[1] = (px[1] as f32 * a + bg * inv).round() as u8;
            o[2] = (px[2] as f32 * a + bb * inv).round() as u8;
        });
    RgbImage::from_raw(w, h, dst).unwrap_or_else(|| RgbImage::new(w, h))
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchImageRequest {
    pub job_id: String,
    pub paths: Vec<String>,
    /// same | jpg | png | webp | avif | bmp | tiff | ico
    pub format: String,
    pub quality: u8,          // 10..100
    #[serde(default)]
    pub compression: Option<u8>,
    #[serde(default)]
    pub keep_exif: bool,
    /// none | percent | max_side | width
    pub resize_mode: String,
    pub resize_value: u32,
    pub rotate: u16,          // 0 | 90 | 180 | 270
    pub flip_h: bool,
    pub flip_v: bool,
    pub grayscale: bool,
    pub bg_color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchImageItemResult {
    pub input_name: String,
    pub output_path: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchImageResult {
    pub job_id: String,
    pub ok_count: usize,
    pub fail_count: usize,
    pub before_total: u64,
    pub after_total: u64,
    pub last_output: String,
    pub elapsed_sec: f64,
    pub items: Vec<BatchImageItemResult>,
}

#[cfg(test)]
pub fn process_single_image(
    src: &Path,
    out_dir: &str,
    req: &BatchImageRequest,
) -> Result<BatchImageItemResult, String> {
    process_single_image_reserved(src, out_dir, req, None)
}

fn claim_unique_output(
    src: &Path,
    out_dir: &str,
    suffix: &str,
    ext: &str,
    reserved: Option<&Mutex<HashSet<PathBuf>>>,
) -> PathBuf {
    let Some(mtx) = reserved else {
        return unique_output_path(src, out_dir, suffix, ext);
    };
    let mut set = mtx.lock().unwrap();
    let base = unique_output_path(src, out_dir, suffix, ext);
    if !set.contains(&base) {
        set.insert(base.clone());
        return base;
    }
    let parent = base.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from(out_dir));
    let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    for n in 2..9999 {
        let cand = parent.join(format!("{stem}{suffix}_{n}.{ext}"));
        if !cand.exists() && !set.contains(&cand) {
            set.insert(cand.clone());
            return cand;
        }
    }
    base
}

fn process_single_image_reserved(
    src: &Path,
    out_dir: &str,
    req: &BatchImageRequest,
    reserved: Option<&Mutex<HashSet<PathBuf>>>,
) -> Result<BatchImageItemResult, String> {
    let input_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image")
        .to_string();
    let before = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let (mut img, exif) = open_photo_with_exif(src)?;
    let exif = exif.filter(|_| req.keep_exif);

    // Transforms
    img = match req.rotate {
        90 => img.rotate90(),
        180 => img.rotate180(),
        270 => img.rotate270(),
        _ => img,
    };
    if req.flip_h { img = img.fliph(); }
    if req.flip_v { img = img.flipv(); }
    if req.grayscale { img = DynamicImage::ImageLuma8(img.to_luma8()); }

    let (cw, ch) = (img.width(), img.height());
    let rv = req.resize_value;
    match req.resize_mode.as_str() {
        "percent" if rv > 0 && rv != 100 => {
            let nw = ((cw as f64 * rv as f64) / 100.0).round().max(1.0) as u32;
            let nh = ((ch as f64 * rv as f64) / 100.0).round().max(1.0) as u32;
            img = fast_resize_dynamic(&img, nw, nh, true);
        }
        "max_side" if rv > 0 && (cw > rv || ch > rv) => {
            let sc = rv as f64 / cw.max(ch).max(1) as f64;
            let nw = (cw as f64 * sc).round().max(1.0) as u32;
            let nh = (ch as f64 * sc).round().max(1.0) as u32;
            img = fast_resize_dynamic(&img, nw, nh, true);
        }
        "width" if rv > 0 && cw != rv => {
            let nh = ((ch as f64 * rv as f64) / (cw.max(1) as f64)).round().max(1.0) as u32;
            img = fast_resize_dynamic(&img, rv, nh, true);
        }
        _ => {}
    }

    let src_ext = real_ext(src);
    let target = if req.format == "same" {
        match src_ext.as_str() {
            "bmp" => "bmp",
            "tif" | "tiff" => "tiff",
            "ico" => "ico",
            _ => same_format(src),
        }
    } else {
        req.format.as_str()
    };

    let bg = parse_hex_rgb(req.bg_color.as_deref().unwrap_or("#ffffff"), [255, 255, 255]);
    let suffix = if req.format == "same" { "_edited" } else { "" };
    let out = claim_unique_output(src, out_dir, suffix, target, reserved);
    let q = req.quality.clamp(10, 100);

    match target {
        "jpg" => {
            let rgb = flatten_alpha(&img, bg);
            let mut buf = Vec::new();
            let mut encoder = JpegEncoder::new_with_quality(&mut buf, q);
            if let Some(data) = exif { encoder.set_exif_metadata(data).map_err(|e| e.to_string())?; }
            encoder
                .encode(&rgb, rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
                .map_err(|e| e.to_string())?;
            fs::write(&out, buf).map_err(|e| e.to_string())?;
        }
        "png" => {
            let rgba = img.to_rgba8();
            let preset = if q <= 65 { 3 } else { 2 };
            let compression = req.compression.map(|n| CompressionType::Level(n.clamp(1, 9)))
                .unwrap_or(CompressionType::Best);
            let bytes = encode_png_options(rgba.as_raw(), rgba.width(), rgba.height(), preset, compression, exif.as_deref())?;
            fs::write(&out, bytes).map_err(|e| e.to_string())?;
        }
        "webp" => {
            let mut buf = Cursor::new(Vec::new());
            let mut encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut buf);
            if let Some(data) = exif { encoder.set_exif_metadata(data).map_err(|e| e.to_string())?; }
            img.write_with_encoder(encoder)
                .map_err(|e| e.to_string())?;
            fs::write(&out, buf.into_inner()).map_err(|e| e.to_string())?;
        }
        "avif" => fs::write(&out, heif::encode(&img.to_rgba8(), q, exif)?).map_err(|e| e.to_string())?,
        "ico" => {
            // ICO supports max 256x256 square
            let sz = img.width().max(img.height()).min(256).max(16);
            let sq = fast_resize_rgba(&img.to_rgba8(), sz, sz, true);
            let mut file = fs::File::create(&out).map_err(|e| e.to_string())?;
            IcoEncoder::new(&mut file)
                .write_image(&sq, sz, sz, ExtendedColorType::Rgba8)
                .map_err(|e| e.to_string())?;
        }
        "bmp" => {
            let rgb = flatten_alpha(&img, bg);
            DynamicImage::ImageRgb8(rgb)
                .save_with_format(&out, image::ImageFormat::Bmp)
                .map_err(|e| e.to_string())?;
        }
        "tiff" => {
            img.save_with_format(&out, image::ImageFormat::Tiff)
                .map_err(|e| e.to_string())?;
        }
        _ => {
            img.save(&out).map_err(|e| e.to_string())?;
        }
    }

    let after = fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok(BatchImageItemResult {
        input_name,
        output_path: clean_win_path(&out),
        before_bytes: before,
        after_bytes: after,
        width: img.width(),
        height: img.height(),
        error: None,
    })
}

pub async fn run_batch_images(
    app: AppHandle,
    req: BatchImageRequest,
    out_dir: String,
    cancel: Arc<AtomicBool>,
) -> Result<BatchImageResult, String> {
    let started = Instant::now();
    if req.paths.is_empty() {
        return Err("Pick at least one image.".into());
    }
    let total = req.paths.len();
    let threads = rayon::current_num_threads();
    emit_log(
        &app,
        &req.job_id,
        format!("Rayon SIMD batch: {total} image(s) across {threads} threads…"),
    );

    let jid = req.job_id.clone();
    let paths = req.paths.clone();
    let app_c = app.clone();
    let cancel_c = cancel.clone();
    let req_c = req.clone();

    let items: Vec<Option<BatchImageItemResult>> = tokio::task::spawn_blocking(move || {
        let done = AtomicUsize::new(0);
        let reserved: Mutex<HashSet<PathBuf>> = Mutex::new(HashSet::with_capacity(total));
        paths
            .par_iter()
            .map(|p| {
                if cancel_c.load(Ordering::Relaxed) {
                    return None;
                }
                let path_buf = PathBuf::from(p);
                let name = path_buf
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(p)
                    .to_string();
                let res = process_single_image_reserved(&path_buf, &out_dir, &req_c, Some(&reserved));
                let cur = done.fetch_add(1, Ordering::Relaxed) + 1;
                let item = match res {
                    Ok(it) => {
                        emit_log(&app_c, &req_c.job_id, format!("[{cur}/{total}] {name}"));
                        it
                    }
                    Err(e) => {
                        emit_log(&app_c, &req_c.job_id, format!("[{cur}/{total}] {name} — error: {e}"));
                        BatchImageItemResult {
                            input_name: name,
                            output_path: String::new(),
                            before_bytes: 0,
                            after_bytes: 0,
                            width: 0,
                            height: 0,
                            error: Some(e),
                        }
                    }
                };
                emit_progress(
                    &app_c,
                    JobProgressEvent {
                        job_id: req_c.job_id.clone(),
                        pct: (cur as f64 / total as f64) * 100.0,
                        speed: format!("{cur}/{total} ({threads}T)"),
                        fps: String::new(),
                        eta_sec: None,
                        pass: 1,
                    },
                );
                Some(item)
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())?;

    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }

    let mut final_items = Vec::with_capacity(total);
    let mut ok_count = 0usize;
    let mut fail_count = 0usize;
    let mut before_total = 0u64;
    let mut after_total = 0u64;
    let mut last_output = String::new();
    for it in items.into_iter().flatten() {
        if it.error.is_none() {
            ok_count += 1;
            before_total += it.before_bytes;
            after_total += it.after_bytes;
            last_output = it.output_path.clone();
        } else {
            fail_count += 1;
        }
        final_items.push(it);
    }

    Ok(BatchImageResult {
        job_id: jid,
        ok_count,
        fail_count,
        before_total,
        after_total,
        last_output,
        elapsed_sec: started.elapsed().as_secs_f64(),
        items: final_items,
    })
}

// ========================================================================= QR STUDIO (Pure Rust)
#[derive(Debug, Clone, Deserialize)]
pub struct QrRequest {
    pub content: String,
    pub fg: String,
    pub bg: String,
    pub ecc: String, // L | M | Q | H
    pub size_px: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct QrPreview {
    pub svg: String,
    pub modules: usize,
    pub chars: usize,
}

fn parse_ecc(s: &str) -> EcLevel {
    match s.to_ascii_uppercase().as_str() {
        "L" => EcLevel::L,
        "Q" => EcLevel::Q,
        "H" => EcLevel::H,
        _ => EcLevel::M,
    }
}

pub fn build_qr_preview(req: &QrRequest) -> Result<QrPreview, String> {
    if req.content.is_empty() {
        return Err("Empty QR content".into());
    }
    let code = QrCode::with_error_correction_level(req.content.as_bytes(), parse_ecc(&req.ecc))
        .map_err(|e| format!("QR encode error: {e}"))?;
    let modules = code.width();
    let fg = if req.fg.starts_with('#') && req.fg.len() == 7 { req.fg.as_str() } else { "#000000" };
    let bg = if req.bg.starts_with('#') && req.bg.len() == 7 { req.bg.as_str() } else { "#ffffff" };
    let svg_str = code
        .render::<svg::Color<'_>>()
        .min_dimensions(280, 280)
        .quiet_zone(true)
        .dark_color(svg::Color(fg))
        .light_color(svg::Color(bg))
        .build();
    Ok(QrPreview {
        svg: svg_str,
        modules,
        chars: req.content.chars().count(),
    })
}

pub fn save_qr_file(req: &QrRequest, out_path: &Path, is_svg: bool) -> Result<String, String> {
    let code = QrCode::with_error_correction_level(req.content.as_bytes(), parse_ecc(&req.ecc))
        .map_err(|e| format!("QR encode error: {e}"))?;
    if is_svg {
        let pv = build_qr_preview(req)?;
        fs::write(out_path, pv.svg).map_err(|e| e.to_string())?;
        return Ok(clean_win_path(out_path));
    }

    let fg = parse_hex_rgb(&req.fg, [0, 0, 0]);
    let bg = parse_hex_rgb(&req.bg, [255, 255, 255]);
    let quiet = 4usize;
    let w_mod = code.width();
    let total_mod = w_mod + quiet * 2;
    let target = req.size_px.clamp(128, 4096) as usize;
    let scale = (target / total_mod).max(2);
    let dim = (total_mod * scale) as u32;

    let mut img = RgbImage::from_pixel(dim, dim, Rgb(bg));
    for my in 0..w_mod {
        for mx in 0..w_mod {
            if code[(mx, my)] == Color::Dark {
                let px0 = ((mx + quiet) * scale) as u32;
                let py0 = ((my + quiet) * scale) as u32;
                for dy in 0..scale as u32 {
                    for dx in 0..scale as u32 {
                        img.put_pixel(px0 + dx, py0 + dy, Rgb(fg));
                    }
                }
            }
        }
    }
    img.save_with_format(out_path, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(clean_win_path(out_path))
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn transparency_survives_tools_that_only_know_colors() {
        // A red disc on clear black, the way logos come.
        let logo = RgbaImage::from_fn(200, 120, |x, y| if (x as i32 - 100).pow(2) + (y as i32 - 60).pow(2) < 2500 { image::Rgba([220, 30, 30, 255]) } else { image::Rgba([0, 0, 0, 0]) });
        let (rgb, alpha) = split_alpha(DynamicImage::ImageRgba8(logo));
        // Just outside the disc the invisible color is red now, not black.
        assert!(rgb.get_pixel(100, 7)[0] > 150, "{:?}", rgb.get_pixel(100, 7));
        let big = join_alpha(fast_resize_rgb(&rgb, 400, 240, true), alpha).to_rgba8();
        assert_eq!((big.get_pixel(200, 120)[3], big.get_pixel(4, 4)[3]), (255, 0));
        let (_, none) = split_alpha(DynamicImage::ImageRgba8(RgbaImage::from_pixel(9, 9, image::Rgba([1, 2, 3, 255]))));
        assert!(none.is_none());
    }

    #[test]
    fn a_photo_with_a_wide_profile_is_opened_in_its_real_colors() {
        let dir = tempfile::tempdir().unwrap();
        // The P3 numbers of pure sRGB red, saved with and without the profile.
        let red = RgbImage::from_pixel(32, 32, Rgb([234, 51, 35]));
        for (name, icc, want) in [("p3.png", Some(crate::icc::tests::p3_profile()), [255, 0, 0]), ("plain.png", None, [234, 51, 35])] {
            let mut png = Vec::new();
            let mut encoder = PngEncoder::new(&mut png);
            if let Some(icc) = icc { encoder.set_icc_profile(icc).unwrap(); }
            encoder.write_image(&red, 32, 32, ExtendedColorType::Rgb8).unwrap();
            let path = dir.path().join(name);
            fs::write(&path, png).unwrap();
            let got = open_photo(&path).unwrap().to_rgb8().get_pixel(9, 9).0;
            assert!(got.iter().zip(want).all(|(a, b)| a.abs_diff(b) <= 3), "{name}: {got:?}");
        }
    }

    #[test]
    fn icons_and_other_old_formats_open() {
        let dir = tempfile::tempdir().unwrap();
        let red = RgbImage::from_pixel(48, 48, Rgb([200, 40, 40]));
        for ext in ["tga", "ppm", "bmp", "gif", "tiff"] {
            let path = dir.path().join(format!("a.{ext}"));
            red.save(&path).unwrap();
            assert_eq!(photo_size(&path).unwrap(), (48, 48), "{ext}");
            assert!(open_photo(&path).unwrap().to_rgb8().get_pixel(9, 9)[0] > 190, "{ext}");
        }
        // An icon whose picture is a PNG without transparency.
        let mut png = Vec::new();
        red.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let mut ico = vec![0, 0, 1, 0, 1, 0, 48, 48, 0, 0, 1, 0, 24, 0];
        ico.extend((png.len() as u32).to_le_bytes());
        ico.extend(22u32.to_le_bytes());
        ico.extend(&png);
        let path = dir.path().join("a.ico");
        fs::write(&path, ico).unwrap();
        assert_eq!(open_photo(&path).unwrap().to_rgb8().get_pixel(9, 9)[0], 200);
    }

    #[test]
    fn qr_svg_and_png_generation_works() {
        let req = QrRequest {
            content: "https://amara032.github.io/Amara-Suite/".into(),
            fg: "#111113".into(),
            bg: "#ffffff".into(),
            ecc: "M".into(),
            size_px: 512,
        };
        let pv = build_qr_preview(&req).unwrap();
        assert!(pv.svg.contains("<svg"));
        assert!(pv.modules >= 25);

        let tmp = std::env::temp_dir().join("amara_v4_test_qr.png");
        let _ = fs::remove_file(&tmp);
        save_qr_file(&req, &tmp, false).unwrap();
        assert!(tmp.is_file());
        let (w, h) = image::image_dimensions(&tmp).unwrap();
        assert_eq!(w, h);
        assert!(w >= 256);
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn batch_exif_opt_in_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source.png");
        let data = b"II\x2a\x00\x08\x00\x00\x00\x00\x00\x00\x00\x00\x00";
        fs::write(&src, encode_png_options(&[1,2,3,255], 1, 1, 1, CompressionType::Level(1), Some(data)).unwrap()).unwrap();
        for fmt in ["jpg", "png", "webp"] {
            for keep in [false, true] {
                let req = BatchImageRequest {
                    job_id: "exif".into(), paths: vec![], format: fmt.into(), quality: 85,
                    keep_exif: keep, compression: Some(9), resize_mode: "none".into(), resize_value: 100,
                    rotate: 0, flip_h: false, flip_v: false, grayscale: false, bg_color: None,
                };
                let result = process_single_image(&src, dir.path().to_str().unwrap(), &req).unwrap();
                let mut decoder = image::ImageReader::open(result.output_path).unwrap().into_decoder().unwrap();
                assert_eq!(decoder.exif_metadata().unwrap().as_deref(), keep.then_some(data.as_slice()), "{fmt}");
            }
        }
    }

    /// 40×20 lying down, red on the left. Upright it is 20×40 with red on top.
    fn lying_photo(path: &Path) {
        let rgb = RgbImage::from_fn(40, 20, |x, _| if x < 20 { Rgb([220, 20, 20]) } else { Rgb([20, 20, 220]) });
        let mut buf = Vec::new();
        let mut enc = JpegEncoder::new_with_quality(&mut buf, 95);
        enc.set_exif_metadata(b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec()).unwrap();
        enc.encode_image(&rgb).unwrap();
        fs::write(path, buf).unwrap();
    }

    #[test]
    fn phone_photos_come_out_upright() {
        let dir = tempfile::tempdir().unwrap();
        // The content decides, not the name: many saved web pictures carry the wrong one.
        for name in ["phone.jpg", "phone.png"] {
            let src = dir.path().join(name);
            lying_photo(&src);
            let upright = |path: &Path| {
                let mut dec = image::ImageReader::open(path).unwrap().with_guessed_format().unwrap().into_decoder().unwrap();
                assert_eq!(dec.orientation().unwrap(), image::metadata::Orientation::NoTransforms);
                let img = DynamicImage::from_decoder(dec).unwrap().to_rgb8();
                assert_eq!(img.dimensions(), (20, 40));
                assert!(img.get_pixel(10, 5)[0] > 180 && img.get_pixel(10, 35)[2] > 180);
            };
            for (fmt, keep_exif) in [("jpg", false), ("jpg", true), ("png", true), ("webp", true)] {
                let req = BatchImageRequest {
                    job_id: "up".into(), paths: vec![], format: fmt.into(), quality: 85, keep_exif, compression: None,
                    resize_mode: "none".into(), resize_value: 100, rotate: 0, flip_h: false, flip_v: false, grayscale: false, bg_color: None,
                };
                let done = process_single_image(&src, dir.path().to_str().unwrap(), &req).unwrap();
                assert_eq!((done.width, done.height), (20, 40));
                upright(Path::new(&done.output_path));
            }
            let (small, ..) = crate::compress::compress_image_file(&src, dir.path().to_str().unwrap(), "strong", 1.0, "").unwrap();
            upright(&small);
            let info = crate::ffmpeg::probe_media(src.to_str().unwrap(), "").unwrap();
            assert_eq!((info.width, info.height), (20, 40));
            let (thumb, _) = render_fast_thumbnail(&src, 512).unwrap();
            let thumb = image::load_from_memory(&thumb).unwrap();
            assert_eq!((thumb.width(), thumb.height()), (20, 40));
        }
    }

    #[test]
    fn batch_image_resize_rotate_and_webp() {
        let dir = std::env::temp_dir().join("amara_v4_test_batch");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("in.png");
        RgbImage::from_pixel(200, 100, Rgb([200, 60, 40])).save(&src).unwrap();

        let req = BatchImageRequest {
            job_id: "t1".into(),
            paths: vec![src.to_string_lossy().into()],
            format: "webp".into(),
            quality: 85, compression: None, keep_exif: false,
            resize_mode: "percent".into(),
            resize_value: 50,
            rotate: 90,
            flip_h: false,
            flip_v: false,
            grayscale: false,
            bg_color: None,
        };
        let res = process_single_image(&src, &dir.to_string_lossy(), &req).unwrap();
        // 200x100 rotated 90 -> 100x200, scaled 50% -> 50x100
        assert_eq!((res.width, res.height), (50, 100));
        assert!(Path::new(&res.output_path).is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn simd_resize_oxipng_and_thumbnail_work() {
        let mut src = RgbaImage::new(320, 180);
        for (x, y, px) in src.enumerate_pixels_mut() {
            *px = image::Rgba([(x % 256) as u8, (y % 256) as u8, ((x + y) % 256) as u8, 255]);
        }
        let small = fast_resize_rgba(&src, 160, 90, true);
        assert_eq!(small.dimensions(), (160, 90));

        let opt = encode_png_oxipng(small.as_raw(), 160, 90, 2).unwrap();
        assert!(opt.starts_with(&[137, 80, 78, 71])); // PNG magic

        let tmp = std::env::temp_dir().join("amara_v4_test_thumb.png");
        fs::write(&tmp, &opt).unwrap();
        // Opaque RGBA was losslessly reduced to RGB8 by our optimizer, so thumbnail picks fast JPEG!
        let (tb, mime) = render_fast_thumbnail(&tmp, 80).unwrap();
        assert_eq!(mime, "image/jpeg");
        let dec = image::load_from_memory(&tb).unwrap();
        assert_eq!(dec.width(), 80);

        // Translucent PNG preserves alpha channel and renders PNG thumbnail
        let mut trans = small.clone();
        trans.put_pixel(0, 0, image::Rgba([255, 0, 0, 128]));
        let opt_a = encode_png_oxipng(trans.as_raw(), 160, 90, 2).unwrap();
        fs::write(&tmp, &opt_a).unwrap();
        let (_tba, mime_a) = render_fast_thumbnail(&tmp, 80).unwrap();
        assert_eq!(mime_a, "image/png");
        let _ = fs::remove_file(&tmp);
    }
}
