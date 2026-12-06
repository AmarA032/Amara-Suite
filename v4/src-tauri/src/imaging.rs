use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower};
use crate::media_jobs::{emit_log, emit_progress};
use image::codecs::ico::IcoEncoder;
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::imageops::FilterType as ResizeFilter;
use image::{DynamicImage, ExtendedColorType, ImageEncoder, Rgb, RgbImage};
use qrcode::render::svg;
use qrcode::{Color, EcLevel, QrCode};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;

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
    let mut out = RgbImage::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = px[3] as f32 / 255.0;
        let inv = 1.0 - a;
        let r = (px[0] as f32 * a + bg_rgb[0] as f32 * inv).round() as u8;
        let g = (px[1] as f32 * a + bg_rgb[1] as f32 * inv).round() as u8;
        let b = (px[2] as f32 * a + bg_rgb[2] as f32 * inv).round() as u8;
        out.put_pixel(x, y, Rgb([r, g, b]));
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchImageRequest {
    pub job_id: String,
    pub paths: Vec<String>,
    /// same | jpg | png | webp | bmp | tiff | ico
    pub format: String,
    pub quality: u8,          // 10..100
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

pub fn process_single_image(
    src: &Path,
    out_dir: &str,
    req: &BatchImageRequest,
) -> Result<BatchImageItemResult, String> {
    let input_name = src
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image")
        .to_string();
    let before = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let mut img = image::open(src).map_err(|e| format!("Decode failed: {e}"))?;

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
            img = img.resize_exact(nw, nh, ResizeFilter::Lanczos3);
        }
        "max_side" if rv > 0 && (cw > rv || ch > rv) => {
            img = img.resize(rv, rv, ResizeFilter::Lanczos3);
        }
        "width" if rv > 0 && cw != rv => {
            let nh = ((ch as f64 * rv as f64) / (cw.max(1) as f64)).round().max(1.0) as u32;
            img = img.resize_exact(rv, nh, ResizeFilter::Lanczos3);
        }
        _ => {}
    }

    let src_ext = ext_lower(src);
    let target = if req.format == "same" {
        match src_ext.as_str() {
            "jpeg" | "jpg" => "jpg",
            "webp" => "webp",
            "bmp" => "bmp",
            "tif" | "tiff" => "tiff",
            "ico" => "ico",
            _ => "png",
        }
    } else {
        req.format.as_str()
    };

    let bg = parse_hex_rgb(req.bg_color.as_deref().unwrap_or("#ffffff"), [255, 255, 255]);
    let suffix = if req.format == "same" { "_edited" } else { "" };
    let out = unique_output_path(src, out_dir, suffix, target);
    let q = req.quality.clamp(10, 100);

    match target {
        "jpg" => {
            let rgb = flatten_alpha(&img, bg);
            let mut buf = Vec::new();
            JpegEncoder::new_with_quality(&mut buf, q)
                .encode(&rgb, rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
                .map_err(|e| e.to_string())?;
            fs::write(&out, buf).map_err(|e| e.to_string())?;
        }
        "png" => {
            let rgba = img.to_rgba8();
            let mut file = fs::File::create(&out).map_err(|e| e.to_string())?;
            PngEncoder::new_with_quality(&mut file, CompressionType::Best, FilterType::Adaptive)
                .write_image(&rgba, rgba.width(), rgba.height(), ExtendedColorType::Rgba8)
                .map_err(|e| e.to_string())?;
        }
        "webp" => {
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::WebP)
                .map_err(|e| e.to_string())?;
            fs::write(&out, buf.into_inner()).map_err(|e| e.to_string())?;
        }
        "ico" => {
            // ICO supports max 256x256 square
            let sz = img.width().max(img.height()).min(256).max(16);
            let sq = img.resize_exact(sz, sz, ResizeFilter::Lanczos3).to_rgba8();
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
    let mut items = Vec::with_capacity(total);
    let mut ok_count = 0usize;
    let mut fail_count = 0usize;
    let mut before_total = 0u64;
    let mut after_total = 0u64;
    let mut last_output = String::new();

    for (idx, p) in req.paths.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err("CANCELLED".into());
        }
        let path_buf = PathBuf::from(p);
        let od = out_dir.clone();
        let req_c = req.clone();
        let name = path_buf
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(p)
            .to_string();

        emit_log(&app, &req.job_id, format!("[{}/{total}] {name}", idx + 1));
        let res = tokio::task::spawn_blocking(move || process_single_image(&path_buf, &od, &req_c))
            .await
            .map_err(|e| e.to_string())?;

        match res {
            Ok(it) => {
                ok_count += 1;
                before_total += it.before_bytes;
                after_total += it.after_bytes;
                last_output = it.output_path.clone();
                items.push(it);
            }
            Err(e) => {
                fail_count += 1;
                emit_log(&app, &req.job_id, format!("  error: {e}"));
                items.push(BatchImageItemResult {
                    input_name: name,
                    output_path: String::new(),
                    before_bytes: 0,
                    after_bytes: 0,
                    width: 0,
                    height: 0,
                    error: Some(e),
                });
            }
        }

        emit_progress(
            &app,
            JobProgressEvent {
                job_id: req.job_id.clone(),
                pct: ((idx + 1) as f64 / total as f64) * 100.0,
                speed: format!("{}/{total}", idx + 1),
                fps: String::new(),
                eta_sec: None,
                pass: 1,
            },
        );
    }

    Ok(BatchImageResult {
        job_id: req.job_id,
        ok_count,
        fail_count,
        before_total,
        after_total,
        last_output,
        elapsed_sec: started.elapsed().as_secs_f64(),
        items,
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
            quality: 85,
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
}
