//! 100% Pure Rust Vision ONNX Pipelines (`amara/ai.py` exact math, ZERO Python!):
//! - **Magic Eraser (`lama_fp32.onnx`)**: context crop, 5×5 max dilation, 512×512 CPU inpainting,
//!   feathered Gaussian blend preserving 100% of untouched original pixels.
//! - **Background Remover (Images & Streaming Videos)**:
//!   - Photos: `birefnet` (1024 sigmoid, CPU-only), `isnet` (1024), `silueta` (320), `modnet` (short=512 mult-32)
//!   - Videos: `rvm` (Robust Video Matting recurrent `r1..r4`), `modnet` / `isnet` with motion-adaptive
//!     temporal smoothing (`BASE = 0.35`, `THR = 12.0`)
//!   - Chroma key (`green`, `blue`, `custom` color + despill — zero AI model needed!)
//!   - Quarter-resolution edge foreground color decontamination (`decontaminate`)
//!   - Outputs: transparent PNG / MOV ProRes 4444 / WebM VP9 alpha, solid color, or blurred background.

use crate::ai_engine::require_model_file;
use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, find_ffmpeg, probe_media, quiet_cmd};
use crate::imaging::{fast_resize_luma, fast_resize_rgb};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::onnx_rt::{require_ort_dll, with_sized_file_session};
use base64::Engine;
use image::imageops::{self, FilterType};
use image::{GrayImage, ImageBuffer, ImageFormat, Rgb, RgbImage, RgbaImage};
use ort::session::Session;
use ort::value::TensorRef;
use rayon::prelude::*;
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Instant;
use tauri::AppHandle;

fn reflect_idx(i: isize, n: usize) -> usize {
    if n <= 1 {
        return 0;
    }
    let mut x = i;
    let m = (n - 1) as isize;
    while x < 0 || x > m {
        if x < 0 {
            x = -x;
        }
        if x > m {
            x = 2 * m - x;
        }
    }
    x as usize
}

/// Fast multi-threaded separable reflect-padded box blur on interleaved `C`-channel f32 `[h * w * c]`.
fn box_blur_f32(src: &[f32], w: usize, h: usize, c: usize, radius: usize) -> Vec<f32> {
    let r = radius.min(w.saturating_sub(1)).min(h.saturating_sub(1));
    if r == 0 || w == 0 || h == 0 {
        return src.to_vec();
    }
    let inv = 1.0 / (2 * r + 1) as f32;
    let row_stride = w * c;
    let mut tmp = vec![0.0f32; h * row_stride];

    // Horizontal pass (parallel over rows)
    tmp.par_chunks_exact_mut(row_stride)
        .enumerate()
        .for_each(|(y, out_row)| {
            let in_row = &src[y * row_stride..(y + 1) * row_stride];
            let mut acc = [0.0f32; 8];
            let acc = &mut acc[..c.min(8)];
            if c <= 8 {
                for dx in -(r as isize)..=(r as isize) {
                    let sx = reflect_idx(dx, w) * c;
                    for ch in 0..c {
                        acc[ch] += in_row[sx + ch];
                    }
                }
                for x in 0..w {
                    let o = x * c;
                    for ch in 0..c {
                        out_row[o + ch] = acc[ch] * inv;
                    }
                    let o_out = reflect_idx(x as isize - r as isize, w) * c;
                    let o_in = reflect_idx(x as isize + r as isize + 1, w) * c;
                    for ch in 0..c {
                        acc[ch] += in_row[o_in + ch] - in_row[o_out + ch];
                    }
                }
            } else {
                let mut vacc = vec![0.0f32; c];
                for dx in -(r as isize)..=(r as isize) {
                    let sx = reflect_idx(dx, w) * c;
                    for ch in 0..c {
                        vacc[ch] += in_row[sx + ch];
                    }
                }
                for x in 0..w {
                    let o = x * c;
                    for ch in 0..c {
                        out_row[o + ch] = vacc[ch] * inv;
                    }
                    let o_out = reflect_idx(x as isize - r as isize, w) * c;
                    let o_in = reflect_idx(x as isize + r as isize + 1, w) * c;
                    for ch in 0..c {
                        vacc[ch] += in_row[o_in + ch] - in_row[o_out + ch];
                    }
                }
            }
        });

    // Transpose `tmp` (`h x w`) -> `t_cols` (`w x h`) so vertical sliding windows are cache-local & parallel
    let col_stride = h * c;
    let mut t_cols = vec![0.0f32; w * col_stride];
    t_cols
        .par_chunks_exact_mut(col_stride)
        .enumerate()
        .for_each(|(x, col_out)| {
            let mut acc = vec![0.0f32; c];
            for dy in -(r as isize)..=(r as isize) {
                let sy = reflect_idx(dy, h);
                let off = (sy * w + x) * c;
                for ch in 0..c {
                    acc[ch] += tmp[off + ch];
                }
            }
            for y in 0..h {
                let o = y * c;
                for ch in 0..c {
                    col_out[o + ch] = acc[ch] * inv;
                }
                let y_out = reflect_idx(y as isize - r as isize, h);
                let y_in = reflect_idx(y as isize + r as isize + 1, h);
                let o_out = (y_out * w + x) * c;
                let o_in = (y_in * w + x) * c;
                for ch in 0..c {
                    acc[ch] += tmp[o_in + ch] - tmp[o_out + ch];
                }
            }
        });

    let mut dst = vec![0.0f32; h * row_stride];
    dst.par_chunks_exact_mut(row_stride)
        .enumerate()
        .for_each(|(y, out_row)| {
            for x in 0..w {
                let src_off = (x * h + y) * c;
                let dst_off = x * c;
                out_row[dst_off..dst_off + c].copy_from_slice(&t_cols[src_off..src_off + c]);
            }
        });
    dst
}

/// 5×5 max-filter dilation matching `PIL.ImageFilter.MaxFilter(5)` (radius = 2).
fn dilate_binary_5x5(mask: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut out = vec![0u8; w * h];
    out.par_chunks_exact_mut(w.max(1)).enumerate().for_each(|(y, line)| {
        let y0 = y.saturating_sub(2);
        let y1 = (y + 2).min(h - 1);
        for x in 0..w {
            let x0 = x.saturating_sub(2);
            let x1 = (x + 2).min(w - 1);
            let mut hit = 0u8;
            'scan: for yy in y0..=y1 {
                let row = yy * w;
                for xx in x0..=x1 {
                    if mask[row + xx] > 32 {
                        hit = 255;
                        break 'scan;
                    }
                }
            }
            line[x] = hit;
        }
    });
    out
}

/// Exact port of `amara/ai.py::decontaminate` — cleans bright/colored fringes on translucent hair edges.
pub fn decontaminate_edges(rgb: &[u8], alpha: &[f32], w: usize, h: usize) -> Vec<f32> {
    let n = w * h;
    let mut out: Vec<f32> = rgb.par_iter().with_min_len(1 << 16).map(|&b| b as f32).collect();
    if w < 16 || h < 16 || alpha.len() != n || rgb.len() != n * 3 {
        return out;
    }
    let has_edge = alpha.par_chunks(w).any(|row| row.iter().any(|&a| a > 0.004 && a < 0.95));
    if !has_edge {
        return out;
    }

    let sw = (w / 4).max(4);
    let sh = (h / 4).max(4);
    let mut cw = vec![0.0f32; sw * sh * 3];
    let mut wt = vec![0.0f32; sw * sh];
    let mut c_avg = vec![0.0f32; sw * sh * 3];

    // Fast box downsample to 1/4 res, every small row from the full rows that fall into it
    c_avg.par_chunks_exact_mut(sw * 3).zip(cw.par_chunks_exact_mut(sw * 3)).zip(wt.par_chunks_exact_mut(sw))
        .enumerate().for_each(|(sy, ((avg, weighted), weight))| {
            let mut counts = vec![0.0f32; sw];
            let mut a_sum = vec![0.0f32; sw];
            for y in (sy * h).div_ceil(sh)..((sy + 1) * h).div_ceil(sh) {
                let row = &rgb[y * w * 3..(y + 1) * w * 3];
                for (x, (px, &a)) in row.chunks_exact(3).zip(&alpha[y * w..(y + 1) * w]).enumerate() {
                    let sx = x * sw / w;
                    counts[sx] += 1.0;
                    a_sum[sx] += a;
                    for ch in 0..3 { avg[sx * 3 + ch] += px[ch] as f32; }
                }
            }
            for sx in 0..sw {
                let inv = 1.0 / counts[sx].max(1.0);
                let wg = ((a_sum[sx] * inv - 0.6) / 0.35).clamp(0.0, 1.0);
                weight[sx] = wg * wg;
                for ch in sx * 3..sx * 3 + 3 {
                    avg[ch] *= inv;
                    weighted[ch] = avg[ch] * weight[sx];
                }
            }
        });

    let rad = (sw.min(sh) / 60).max(2);
    let num = box_blur_f32(&box_blur_f32(&cw, sw, sh, 3, rad), sw, sh, 3, rad);
    let den = box_blur_f32(&box_blur_f32(&wt, sw, sh, 1, rad), sw, sh, 1, rad);
    let mut est = vec![0.0f32; sw * sh * 3];
    for i in 0..(sw * sh) {
        if den[i] > 0.02 {
            let d = den[i].max(1e-4);
            est[i * 3] = num[i * 3] / d;
            est[i * 3 + 1] = num[i * 3 + 1] / d;
            est[i * 3 + 2] = num[i * 3 + 2] / d;
        } else {
            est[i * 3] = c_avg[i * 3];
            est[i * 3 + 1] = c_avg[i * 3 + 1];
            est[i * 3 + 2] = c_avg[i * 3 + 2];
        }
    }

    let sy_scale = sh as f32 / h as f32;
    let sx_scale = sw as f32 / w as f32;
    out.par_chunks_exact_mut(w * 3).enumerate().for_each(|(y, out)| {
        let fy = ((y as f32 + 0.5) * sy_scale - 0.5).clamp(0.0, (sh - 1) as f32);
        let y0 = fy as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let wy = fy - y0 as f32;
        for x in 0..w {
            let a = alpha[y * w + x];
            if a <= 0.004 || a >= 0.95 {
                continue;
            }
            let fx = ((x as f32 + 0.5) * sx_scale - 0.5).clamp(0.0, (sw - 1) as f32);
            let x0 = fx as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let wx = fx - x0 as f32;
            let k = ((0.95 - a) / 0.3).clamp(0.0, 1.0);
            let i00 = (y0 * sw + x0) * 3;
            let i01 = (y0 * sw + x1) * 3;
            let i10 = (y1 * sw + x0) * 3;
            let i11 = (y1 * sw + x1) * 3;
            for ch in 0..3 {
                let top = est[i00 + ch] * (1.0 - wx) + est[i01 + ch] * wx;
                let bot = est[i10 + ch] * (1.0 - wx) + est[i11 + ch] * wx;
                let e = top * (1.0 - wy) + bot * wy;
                let px = out[x * 3 + ch];
                out[x * 3 + ch] = px + k * (e - px);
            }
        }
    });
    out
}

pub fn parse_hex_rgb(hex: &str) -> [u8; 3] {
    let s = hex.trim().trim_start_matches('#');
    if s.len() >= 6 {
        let r = u8::from_str_radix(&s[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&s[2..4], 16).unwrap_or(255);
        let b = u8::from_str_radix(&s[4..6], 16).unwrap_or(0);
        return [r, g, b];
    }
    [0, 255, 0]
}

fn rgb_to_uv(r: f32, g: f32, b: f32) -> (f32, f32) {
    (
        -0.169 * r - 0.331 * g + 0.5 * b,
        0.5 * r - 0.419 * g - 0.081 * b,
    )
}

/// Exact port of `amara/ai.py::chroma_alpha` + `despill`, parallelized across all CPU cores.
pub fn chroma_key_frame(rgb: &[u8], key: [u8; 3], similarity: f32, blend: f32) -> (Vec<f32>, Vec<f32>) {
    let n = rgb.len() / 3;
    let (ku, kv) = rgb_to_uv(key[0] as f32 / 255.0, key[1] as f32 / 255.0, key[2] as f32 / 255.0);
    let dom = if key[1] >= key[0] && key[1] >= key[2] {
        1
    } else if key[2] >= key[0] && key[2] >= key[1] {
        2
    } else {
        0
    };
    let d1 = (dom + 1) % 3;
    let d2 = (dom + 2) % 3;
    let mut alpha = vec![0.0f32; n];
    let mut fg = vec![0.0f32; n * 3];
    alpha
        .par_iter_mut()
        .zip(fg.par_chunks_exact_mut(3))
        .zip(rgb.par_chunks_exact(3))
        .for_each(|((ao, fo), px_in)| {
            let r = px_in[0] as f32;
            let g = px_in[1] as f32;
            let b = px_in[2] as f32;
            let (u, v) = rgb_to_uv(r * (1.0 / 255.0), g * (1.0 / 255.0), b * (1.0 / 255.0));
            let d = ((u - ku).powi(2) + (v - kv).powi(2)).sqrt() * (1.0 / 0.7071);
            let a = if blend > 1e-4 {
                ((d - similarity) / blend).clamp(0.0, 1.0)
            } else if d > similarity {
                1.0
            } else {
                0.0
            };
            *ao = a;
            let mut px = [r, g, b];
            let lim = px[d1].max(px[d2]);
            let w = (((1.0 - a) * 3.0).clamp(0.0, 1.0) + if a < 0.999 { 0.35 } else { 0.0 }).clamp(0.0, 1.0);
            px[dom] = (px[dom] - (px[dom] - lim).max(0.0) * w).clamp(0.0, 255.0);
            fo[0] = px[0];
            fo[1] = px[1];
            fo[2] = px[2];
        });
    (alpha, fg)
}

/// The picture itself, strongly blurred. Worked out on a small copy: nothing finer survives the blur.
fn blurred_backdrop(rgb: &[u8], w: usize, h: usize) -> Vec<u8> {
    let rad = (w.min(h) / 38).max(8);
    let shrink = if rad >= 16 { 4 } else { 1 };
    let (sw, sh) = (w.div_ceil(shrink), h.div_ceil(shrink));
    let Some(full) = RgbImage::from_raw(w as u32, h as u32, rgb.to_vec()) else { return rgb.to_vec() };
    let small: Vec<f32> = fast_resize_rgb(&full, sw as u32, sh as u32, false).into_raw().into_iter().map(f32::from).collect();
    let once = box_blur_f32(&small, sw, sh, 3, rad / shrink);
    let soft: Vec<u8> = box_blur_f32(&once, sw, sh, 3, rad / shrink).into_iter().map(|v| (v + 0.5) as u8).collect();
    match RgbImage::from_raw(sw as u32, sh as u32, soft) {
        Some(soft) => fast_resize_rgb(&soft, w as u32, h as u32, false).into_raw(),
        None => rgb.to_vec(),
    }
}

fn composite_rgb(fg: &[f32], orig: &[u8], alpha: &[f32], w: usize, h: usize, bg_mode: &str, bg_color: [u8; 3]) -> Vec<u8> {
    let n = w * h;
    let mut out = vec![0u8; n * 3];
    if bg_mode == "blur" {
        let bg = blurred_backdrop(orig, w, h);
        out.par_chunks_exact_mut(3)
            .zip(fg.par_chunks_exact(3))
            .zip(bg.par_chunks_exact(3))
            .zip(alpha.par_iter())
            .for_each(|(((o, f), b), &a)| {
                let ia = 1.0 - a;
                for ch in 0..3 { o[ch] = (f[ch] * a + b[ch] as f32 * ia).clamp(0.0, 255.0) as u8; }
            });
    } else {
        let bc = [bg_color[0] as f32, bg_color[1] as f32, bg_color[2] as f32];
        out.par_chunks_exact_mut(3)
            .zip(fg.par_chunks_exact(3))
            .zip(alpha.par_iter())
            .for_each(|((o, f), &a)| {
                let ia = 1.0 - a;
                o[0] = (f[0] * a + bc[0] * ia).clamp(0.0, 255.0) as u8;
                o[1] = (f[1] * a + bc[1] * ia).clamp(0.0, 255.0) as u8;
                o[2] = (f[2] * a + bc[2] * ia).clamp(0.0, 255.0) as u8;
            });
    }
    out
}

fn composite_rgba(fg: &[f32], alpha: &[f32], w: usize, h: usize) -> Vec<u8> {
    let n = w * h;
    let mut out = vec![0u8; n * 4];
    out.par_chunks_exact_mut(4)
        .zip(fg.par_chunks_exact(3))
        .zip(alpha.par_iter())
        .for_each(|((o, f), &a)| {
            o[0] = f[0].clamp(0.0, 255.0) as u8;
            o[1] = f[1].clamp(0.0, 255.0) as u8;
            o[2] = f[2].clamp(0.0, 255.0) as u8;
            o[3] = (a * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        });
    out
}

// ========================================================================= 1. MAGIC ERASER (LaMa)
/// With this size left open the model takes 9 seconds to load instead of 2.
pub const LAMA_DIMS: &[(&str, i64)] = &[("batch", 1)];

/// Core pure-Rust LaMa inpainting callable both from Tauri commands and integration tests.
pub fn inpaint_lama_sync(rgb: &RgbImage, mask: &GrayImage, sess: &mut Session) -> Result<RgbImage, String> {
    let (w, h) = (rgb.width() as usize, rgb.height() as usize);
    let m_resized = if mask.width() != rgb.width() || mask.height() != rgb.height() {
        imageops::resize(mask, rgb.width(), rgb.height(), FilterType::Nearest)
    } else {
        mask.clone()
    };

    let dilated = dilate_binary_5x5(m_resized.as_raw(), w, h);

    // Find bounding box of masked pixels
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0usize, 0usize);
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            if dilated[row + x] > 0 {
                x0 = x0.min(x);
                y0 = y0.min(y);
                x1 = x1.max(x + 1);
                y1 = y1.max(y + 1);
            }
        }
    }
    if x0 >= x1 || y0 >= y1 {
        return Ok(rgb.clone());
    }

    let bw = x1 - x0;
    let bh = y1 - y0;
    let side = (bw.max(bh) as f32 * 2.1).floor().max(512.0) as usize;
    let (cx0, cy0, cx1, cy1) = if (side as f32) >= (w.min(h) as f32 * 0.92) {
        (0, 0, w, h)
    } else {
        let mx = (x0 + x1) / 2;
        let my = (y0 + y1) / 2;
        let half = side / 2;
        let cx0 = mx.saturating_sub(half).min(w.saturating_sub(side));
        let cy0 = my.saturating_sub(half).min(h.saturating_sub(side));
        (cx0, cy0, (cx0 + side).min(w), (cy0 + side).min(h))
    };
    let cw = (cx1 - cx0) as u32;
    let ch = (cy1 - cy0) as u32;

    let dilated_img: GrayImage = ImageBuffer::from_raw(w as u32, h as u32, dilated)
        .ok_or("Failed to construct dilated mask")?;
    let crop_im = imageops::crop_imm(rgb, cx0 as u32, cy0 as u32, cw, ch).to_image();
    let crop_m = imageops::crop_imm(&dilated_img, cx0 as u32, cy0 as u32, cw, ch).to_image();

    let im512 = imageops::resize(&crop_im, 512, 512, FilterType::Lanczos3);
    let m512 = imageops::resize(&crop_m, 512, 512, FilterType::Nearest);

    let plane = 512 * 512;
    let mut img_nchw = vec![0.0f32; 3 * plane];
    let raw_im = im512.as_raw();
    for i in 0..plane {
        img_nchw[i] = raw_im[i * 3] as f32 / 255.0;
        img_nchw[plane + i] = raw_im[i * 3 + 1] as f32 / 255.0;
        img_nchw[2 * plane + i] = raw_im[i * 3 + 2] as f32 / 255.0;
    }
    let mask_nchw: Vec<f32> = m512.as_raw().iter().map(|&v| if v > 127 { 1.0 } else { 0.0 }).collect();

    let t_img = TensorRef::from_array_view(([1usize, 3, 512, 512], img_nchw.as_slice()))
        .map_err(|e| format!("LaMa image tensor: {e}"))?;
    let t_msk = TensorRef::from_array_view(([1usize, 1, 512, 512], mask_nchw.as_slice()))
        .map_err(|e| format!("LaMa mask tensor: {e}"))?;

    let outputs = sess
        .run(ort::inputs!["image" => t_img, "mask" => t_msk])
        .map_err(|e| format!("LaMa inference failed: {e}"))?;
    let (_shape, pred) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("LaMa output extract: {e}"))?;

    let mut pred_rgb = vec![0u8; plane * 3];
    for i in 0..plane {
        pred_rgb[i * 3] = pred[i].clamp(0.0, 255.0) as u8;
        pred_rgb[i * 3 + 1] = pred[plane + i].clamp(0.0, 255.0) as u8;
        pred_rgb[i * 3 + 2] = pred[2 * plane + i].clamp(0.0, 255.0) as u8;
    }
    let pred_img: RgbImage = ImageBuffer::from_raw(512, 512, pred_rgb).ok_or("LaMa output buffer")?;
    let filled = imageops::resize(&pred_img, cw, ch, FilterType::Lanczos3);

    // Feathered blend matching `crop_m.filter(GaussianBlur(max(2.0, min(cw, ch) * 0.006)))`
    let sigma = ((cw.min(ch) as f32) * 0.006).max(2.0);
    let feather_r = (sigma * 1.15).round().max(2.0) as usize;
    let mf: Vec<f32> = crop_m.as_raw().iter().map(|&v| v as f32 / 255.0).collect();
    let f1 = box_blur_f32(&mf, cw as usize, ch as usize, 1, feather_r);
    let fa = box_blur_f32(&f1, cw as usize, ch as usize, 1, feather_r);

    let mut out = rgb.clone();
    for y in 0..ch {
        for x in 0..cw {
            let a = fa[(y as usize) * (cw as usize) + (x as usize)].clamp(0.0, 1.0);
            if a <= 0.001 {
                continue;
            }
            let o = crop_im.get_pixel(x, y);
            let f = filled.get_pixel(x, y);
            let blend = |fv: u8, ov: u8| -> u8 {
                (fv as f32 * a + ov as f32 * (1.0 - a)).round().clamp(0.0, 255.0) as u8
            };
            out.put_pixel(
                cx0 as u32 + x,
                cy0 as u32 + y,
                Rgb([blend(f[0], o[0]), blend(f[1], o[1]), blend(f[2], o[2])]),
            );
        }
    }
    Ok(out)
}

pub async fn run_erase_native(
    app: AppHandle,
    job_id: String,
    src_path: String,
    mask_data_url: String,
    out_fmt: String,
    out_dir: String,
    _cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let src = PathBuf::from(&src_path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();

    let (_, b64) = mask_data_url
        .split_once(',')
        .ok_or("Invalid mask data URL.")?;
    let mask_bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Invalid mask PNG base64: {e}"))?;

    let dll = require_ort_dll()?;
    let model_p = require_model_file("lama")?;

    emit_log(&app, &job_id, "Running LaMa Magic Eraser (pure Rust ONNX · CPU)…");
    emit_progress(&app, JobProgressEvent {
        job_id: job_id.clone(), pct: 42.0, speed: "LaMa CPU".into(), fps: String::new(), eta_sec: None, pass: 1,
    });

    let src_c = src.clone();
    let fmt_c = out_fmt.clone();
    let od_c = out_dir.clone();
    let (out_path, dev_lbl) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String), String> {
        let img = crate::imaging::open_photo(&src_c)?.to_rgb8();
        let msk = image::load_from_memory(&mask_bytes)
            .map_err(|e| format!("Failed to decode mask PNG: {e}"))?
            .to_luma8();

        // LaMa always runs on CPU (`amara/ai.py` line 22: FFC fails with 0x80070057 on DirectML)
        let (result_img, dev) = with_sized_file_session(&dll, "lama:cpu", &model_p, false, LAMA_DIMS, |sess, dev| {
            let r = inpaint_lama_sync(&img, &msk, sess)?;
            Ok((r, dev.to_string()))
        })?;

        let src_ext = ext_lower(&src_c);
        let chosen_ext = match fmt_c.as_str() {
            "png" => "png",
            "jpg" | "jpeg" => "jpg",
            "webp" => "webp",
            _ => match src_ext.as_str() {
                "jpg" | "jpeg" => "jpg",
                "webp" => "webp",
                _ => "png",
            },
        };
        let out_p = unique_output_path(&src_c, &od_c, "_erased", chosen_ext);
        let img_fmt = match chosen_ext {
            "jpg" => ImageFormat::Jpeg,
            "webp" => ImageFormat::WebP,
            _ => ImageFormat::Png,
        };
        result_img
            .save_with_format(&out_p, img_fmt)
            .map_err(|e| format!("Failed to save erased image: {e}"))?;
        Ok((out_p, dev))
    })
    .await
    .map_err(|e| e.to_string())??;

    let after = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    emit_progress(&app, JobProgressEvent {
        job_id: job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
    });
    Ok(MediaJobResult {
        job_id,
        tool: "erase".into(),
        output_name: out_path.file_name().and_then(|n| n.to_str()).unwrap_or("erased.png").into(),
        output_path: clean_win_path(&out_path),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("LaMa · {dev_lbl}"),
    })
}

// ========================================================================= 2. BACKGROUND REMOVER
#[derive(Clone, Copy)]
struct SegSpec {
    side: u32,
    is_modnet: bool,
    mean: [f32; 3],
    std: [f32; 3],
    sigmoid: bool,
    cpu_only: bool,
}

impl SegSpec {
    fn input_size(&self, w: u32, h: u32) -> (u32, u32) {
        if !self.is_modnet { return (self.side, self.side); }
        let sc = self.side as f32 / w.min(h).max(1) as f32;
        let fit = |v: u32| (((v as f32 * sc) / 32.0).round() as u32 * 32).max(32);
        (fit(w), fit(h))
    }

    /// Free sizes of the model file. Known when it loads, it runs a third faster.
    fn dims(&self, w: u32, h: u32) -> Vec<(&'static str, i64)> {
        if !self.is_modnet { return Vec::new(); }
        let (w, h) = self.input_size(w, h);
        vec![("batch_size", 1), ("width", w as i64), ("height", h as i64)]
    }
}

fn seg_spec(model_id: &str) -> SegSpec {
    match model_id {
        "birefnet" => SegSpec {
            side: 1024, is_modnet: false,
            mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225],
            sigmoid: true, cpu_only: true,
        },
        "silueta" => SegSpec {
            side: 320, is_modnet: false,
            mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225],
            sigmoid: false, cpu_only: false,
        },
        "modnet" => SegSpec {
            side: 512, is_modnet: true,
            mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5],
            sigmoid: false, cpu_only: false,
        },
        _ => SegSpec {
            // isnet
            side: 1024, is_modnet: false,
            mean: [0.5, 0.5, 0.5], std: [1.0, 1.0, 1.0],
            sigmoid: false, cpu_only: false,
        },
    }
}

/// Core pure-Rust single-image matting mask `[w * h]` in `0.0..=1.0` (`birefnet | isnet | silueta | modnet`).
pub fn infer_image_mask_sync(
    rgb: &RgbImage,
    model_id: &str,
    sess: &mut Session,
    video_mode: bool,
) -> Result<Vec<f32>, String> {
    let sp = seg_spec(model_id);
    let input = prepare_mask_input(rgb, &sp, video_mode);
    let raw = run_mask(sess, &input, model_id)?;
    Ok(finish_mask(raw, &sp, rgb.width(), rgb.height(), video_mode))
}

/// Network input and output: width, height and values.
type Plane = (usize, usize, Vec<f32>);

fn prepare_mask_input(rgb: &RgbImage, sp: &SegSpec, video_mode: bool) -> Plane {
    let (nw, nh) = sp.input_size(rgb.width(), rgb.height());

    let hq = !(sp.sigmoid || sp.is_modnet || video_mode);
    let resized = fast_resize_rgb(rgb, nw, nh, hq);
    let raw = resized.as_raw();
    let plane = (nw * nh) as usize;
    let div = if sp.sigmoid || sp.is_modnet {
        255.0f32
    } else {
        raw.par_iter().copied().max().unwrap_or(1).max(1) as f32
    };
    let inv_div = 1.0 / div;
    let inv_std = [1.0 / sp.std[0], 1.0 / sp.std[1], 1.0 / sp.std[2]];

    let mut x = vec![0.0f32; 3 * plane];
    let (xr, rest) = x.split_at_mut(plane);
    let (xg, xb) = rest.split_at_mut(plane);
    xr.par_iter_mut()
        .zip(xg.par_iter_mut())
        .zip(xb.par_iter_mut())
        .zip(raw.par_chunks_exact(3))
        .for_each(|(((r_o, g_o), b_o), px)| {
            *r_o = (px[0] as f32 * inv_div - sp.mean[0]) * inv_std[0];
            *g_o = (px[1] as f32 * inv_div - sp.mean[1]) * inv_std[1];
            *b_o = (px[2] as f32 * inv_div - sp.mean[2]) * inv_std[2];
        });

    (nw as usize, nh as usize, x)
}

fn run_mask(sess: &mut Session, (nw, nh, x): &Plane, model_id: &str) -> Result<Plane, String> {
    let in_name = sess.inputs()[0].name().to_string();
    let tensor = TensorRef::from_array_view(([1usize, 3, *nh, *nw], x.as_slice()))
        .map_err(|e| format!("Seg input tensor: {e}"))?;
    let outputs = sess
        .run(ort::inputs![in_name.as_str() => tensor])
        .map_err(|e| format!("Seg inference failed ({model_id}): {e}"))?;
    let (oshape, pred) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("Seg output extract: {e}"))?;

    let (oh, ow) = if oshape.len() >= 4 { (oshape[2] as usize, oshape[3] as usize) } else { (*nh, *nw) };
    let values = pred.get(..ow * oh).ok_or("Seg output is smaller than its shape")?.to_vec();
    Ok((ow, oh, values))
}

/// Mask `[w * h]` in `0.0..=1.0` from the raw network output.
fn finish_mask((ow, oh, pred): Plane, sp: &SegSpec, w: u32, h: u32, video_mode: bool) -> Vec<f32> {
    let o_len = ow * oh;
    let mut m_u8 = vec![0u8; o_len];
    if sp.sigmoid {
        for i in 0..o_len {
            let v = 1.0 / (1.0 + (-pred[i]).exp());
            m_u8[i] = (v * 255.0).clamp(0.0, 255.0) as u8;
        }
    } else if sp.is_modnet || video_mode {
        for i in 0..o_len {
            m_u8[i] = (pred[i].clamp(0.0, 1.0) * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        }
    } else {
        let mut lo = f32::INFINITY;
        let mut hi = f32::NEG_INFINITY;
        for &v in &pred[..o_len] {
            if v < lo { lo = v; }
            if v > hi { hi = v; }
        }
        let span = (hi - lo).max(1e-6);
        for i in 0..o_len {
            m_u8[i] = (((pred[i] - lo) / span) * 255.0).clamp(0.0, 255.0) as u8;
        }
    }

    let mg: GrayImage = ImageBuffer::from_raw(ow as u32, oh as u32, m_u8).expect("one byte per value");
    let up = fast_resize_luma(&mg, w, h, !video_mode);
    up.as_raw().par_iter().map(|&v| v as f32 * (1.0 / 255.0)).collect()
}

#[derive(Clone)]
pub struct BgRemoveParams {
    pub job_id: String,
    pub path: String,
    /// ai | green | blue | custom
    pub method: String,
    /// birefnet | isnet | modnet | silueta | rvm
    pub model: String,
    /// transparent | color | blur
    pub bg_mode: String,
    pub bg_color: String,
    /// Chroma key hex color when `method == "custom"` (defaults to `bg_color` if empty)
    pub key_color: String,
    /// Chroma key similarity 0.05..=0.70 (default 0.30)
    pub similarity: f32,
    /// Chroma key blend 0.0..=0.40 (default 0.10)
    pub blend: f32,
    pub use_gpu: bool,
    /// mov | webm
    pub video_fmt: String,
    pub out_dir: String,
    pub custom_ff: String,
}

pub async fn run_bgremove_native(
    app: AppHandle,
    params: BgRemoveParams,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let src = PathBuf::from(&params.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let ext = ext_lower(&src);
    let is_video = matches!(
        ext.as_str(),
        "mp4" | "mkv" | "mov" | "webm" | "avi" | "flv" | "wmv" | "m4v" | "ts" | "mpg" | "mpeg"
    );

    let bg_rgb = parse_hex_rgb(&params.bg_color);
    let custom_key = if params.key_color.trim().is_empty() { bg_rgb } else { parse_hex_rgb(&params.key_color) };
    let sim = params.similarity.clamp(0.05, 0.70);
    let bld = params.blend.clamp(0.0, 0.40);
    let want_gpu = params.use_gpu;
    let key_rgb = match params.method.as_str() {
        "green" => Some([0u8, 255, 0]),
        "blue" => Some([0u8, 71, 255]),
        "custom" => Some(custom_key),
        _ => None,
    };

    if !is_video {
        // ---- PHOTO BACKGROUND REMOVAL ----
        let (dll_opt, model_opt, mdl_id) = if key_rgb.is_none() {
            let mid = match params.model.as_str() {
                "birefnet" => "birefnet",
                "modnet" => "modnet",
                "silueta" => "silueta",
                _ => "isnet",
            };
            let dll = require_ort_dll()?;
            let mp = require_model_file(mid)?;
            (Some(dll), Some(mp), mid.to_string())
        } else {
            (None, None, params.method.clone())
        };

        emit_log(&app, &params.job_id, format!("Removing photo background ({mdl_id}, pure Rust)…"));
        emit_progress(&app, JobProgressEvent {
            job_id: params.job_id.clone(), pct: 40.0, speed: mdl_id.clone(), fps: String::new(), eta_sec: None, pass: 1,
        });

        let src_c = src.clone();
        let bg_mode = params.bg_mode.clone();
        let od = params.out_dir.clone();
        let mdl_in = mdl_id.clone();
        let (out_p, dev_lbl) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String), String> {
            let rgb = crate::imaging::open_photo(&src_c)?.to_rgb8();
            let (w, h) = (rgb.width() as usize, rgb.height() as usize);

            let (alpha, fg, dev) = if let Some(k) = key_rgb {
                let (a, f) = chroma_key_frame(rgb.as_raw(), k, sim, bld);
                (a, f, "Chroma key".to_string())
            } else {
                let dll = dll_opt.unwrap();
                let mp = model_opt.unwrap();
                let sp = seg_spec(&mdl_in);
                let use_gpu = want_gpu && !sp.cpu_only;
                let skey = format!("seg:{mdl_in}:{}", if use_gpu { "gpu" } else { "cpu" });
                let (a, d) = with_sized_file_session(&dll, &skey, &mp, use_gpu, &sp.dims(w as u32, h as u32), |sess, d| {
                    Ok((infer_image_mask_sync(&rgb, &mdl_in, sess, false)?, d.to_string()))
                })?;
                let f = decontaminate_edges(rgb.as_raw(), &a, w, h);
                (a, f, d)
            };

            let out_p = if bg_mode == "transparent" {
                let p = unique_output_path(&src_c, &od, "_nobg", "png");
                let raw = composite_rgba(&fg, &alpha, w, h);
                let img: RgbaImage = ImageBuffer::from_raw(w as u32, h as u32, raw).ok_or("RGBA buffer")?;
                img.save_with_format(&p, ImageFormat::Png).map_err(|e| e.to_string())?;
                p
            } else {
                let p = unique_output_path(&src_c, &od, "_nobg", "png");
                let raw = composite_rgb(&fg, rgb.as_raw(), &alpha, w, h, &bg_mode, bg_rgb);
                let img: RgbImage = ImageBuffer::from_raw(w as u32, h as u32, raw).ok_or("RGB buffer")?;
                img.save_with_format(&p, ImageFormat::Png).map_err(|e| e.to_string())?;
                p
            };
            Ok((out_p, dev))
        })
        .await
        .map_err(|e| e.to_string())??;

        let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
        emit_progress(&app, JobProgressEvent {
            job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
        });
        return Ok(MediaJobResult {
            job_id: params.job_id,
            tool: "bgremove".into(),
            output_name: out_p.file_name().and_then(|n| n.to_str()).unwrap_or("nobg.png").into(),
            output_path: clean_win_path(&out_p),
            before_bytes: before,
            after_bytes: after,
            elapsed_sec: started.elapsed().as_secs_f64(),
            summary: format!("{mdl_id} · {dev_lbl}"),
        });
    }

    // ---- VIDEO STREAMING BACKGROUND REMOVAL (FFmpeg rawvideo pipes) ----
    let ff = find_ffmpeg(&params.custom_ff).ok_or("FFmpeg not found.")?;
    let info = probe_media(&params.path, &params.custom_ff)?;
    if !info.has_video || info.width == 0 || info.height == 0 {
        return Err("This file has no valid video stream.".into());
    }
    let w = info.width as usize;
    let h = info.height as usize;
    let fps = if (1.0..=240.0).contains(&info.fps) { info.fps } else { 30.0 };
    let total_frames = ((info.duration * fps).round() as usize).max(1);

    let (dll_opt, model_opt, mdl_id) = if key_rgb.is_none() {
        let mid = match params.model.as_str() {
            "modnet" => "modnet",
            "isnet" => "isnet",
            _ => "rvm",
        };
        let dll = require_ort_dll()?;
        let mp = require_model_file(mid)?;
        (Some(dll), Some(mp), mid.to_string())
    } else {
        (None, None, params.method.clone())
    };

    let want_alpha = params.bg_mode == "transparent";
    let out_ext = if want_alpha {
        if params.video_fmt == "webm" { "webm" } else { "mov" }
    } else {
        "mp4"
    };
    let out_p = unique_output_path(&src, &params.out_dir, "_nobg", out_ext);

    emit_log(&app, &params.job_id, format!("Streaming video matting ({w}×{h} @ {fps:.1} fps, {mdl_id})…"));

    let app_c = app.clone();
    let jid_c = params.job_id.clone();
    let bg_mode = params.bg_mode.clone();
    let out_c = out_p.clone();
    let src_c = src.clone();
    let cancel_c = cancel.clone();
    let mdl_c = mdl_id.clone();
    let has_audio = info.has_audio;
    let to_rgb = format!("scale={}", info.to_frames_opts(false));
    let to_yuv = format!("scale={}", info.from_frames_opts(false));
    let out_ext_s = out_ext.to_string();

    let dev_lbl = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut dec = quiet_cmd(&ff)
            .args([
                "-hide_banner", "-loglevel", "error",
                "-i", &clean_win_path(&src_c),
                "-an", "-sn", "-vf", &to_rgb, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Decoder FFmpeg failed: {e}"))?;

        let in_pix = if want_alpha { "rgba" } else { "rgb24" };
        let mut enc_args = vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
            "-f".into(), "rawvideo".into(), "-pix_fmt".into(), in_pix.into(),
            "-s".into(), format!("{w}x{h}"), "-r".into(), format!("{fps:.4}"),
            "-i".into(), "pipe:0".into(),
        ];
        if has_audio {
            enc_args.extend(["-i".into(), clean_win_path(&src_c), "-map".into(), "0:v:0".into(), "-map".into(), "1:a:0?".into()]);
        } else {
            enc_args.extend(["-map".into(), "0:v:0".into()]);
        }
        enc_args.extend(["-vf".into(), to_yuv]);
        match out_ext_s.as_str() {
            "mov" => enc_args.extend(["-c:v".into(), "prores_ks".into(), "-profile:v".into(), "4444".into(), "-pix_fmt".into(), "yuva444p10le".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
            "webm" => enc_args.extend(["-c:v".into(), "libvpx-vp9".into(), "-pix_fmt".into(), "yuva420p".into(), "-crf".into(), "28".into(), "-b:v".into(), "0".into(), "-auto-alt-ref".into(), "0".into(), "-c:a".into(), "libopus".into(), "-b:a".into(), "160k".into()]),
            _ => enc_args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "19".into(), "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-movflags".into(), "+faststart".into()]),
        }
        enc_args.push(clean_win_path(&out_c));

        let mut enc = quiet_cmd(&ff)
            .args(&enc_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Encoder FFmpeg failed: {e}"))?;

        let stdout = dec.stdout.take().ok_or("No decoder stdout")?;
        let stdin = enc.stdin.take().ok_or("No encoder stdin")?;

        /// 3-stage concurrent video pipeline: `prep` runs next to the decoder, `step` alone on this thread
        /// (DirectML wants its session on one), `finish`, the composite and the encoder pipe on a third.
        /// Bounded queues keep a few frames in memory.
        #[allow(clippy::too_many_arguments)]
        fn stream_frames<P: Send + 'static, M: Send + 'static>(
            mut stdout: std::process::ChildStdout,
            mut stdin: std::process::ChildStdin,
            w: usize,
            h: usize,
            total_frames: usize,
            want_alpha: bool,
            bg_mode: &str,
            bg_rgb: [u8; 3],
            app: &AppHandle,
            job_id: &str,
            cancel: &Arc<AtomicBool>,
            prep: impl Fn(&[u8]) -> P + Send + 'static,
            mut step: impl FnMut(P) -> Result<M, String>,
            // Alpha and foreground colours of a frame.
            mut finish: impl FnMut(&[u8], M) -> (Vec<f32>, Vec<f32>) + Send + 'static,
        ) -> Result<(), String> {
            let frame_bytes = w * h * 3;
            let stop = Arc::new(AtomicBool::new(false));
            let (tx_dec, rx_dec) = mpsc::sync_channel::<Result<(Vec<u8>, P), String>>(1);
            let (tx_enc, rx_enc) = mpsc::sync_channel::<(Vec<u8>, M)>(3);

            // Stage 1: FFmpeg raw RGB24 reader thread
            let stop_dec = stop.clone();
            let cancel_dec = cancel.clone();
            let dec_handle = std::thread::spawn(move || {
                loop {
                    if stop_dec.load(Ordering::Relaxed) || cancel_dec.load(Ordering::Relaxed) {
                        break;
                    }
                    let mut buf = vec![0u8; frame_bytes];
                    let mut got = 0usize;
                    let mut read_err = None;
                    while got < frame_bytes {
                        match stdout.read(&mut buf[got..]) {
                            Ok(0) => break,
                            Ok(n) => got += n,
                            Err(e) => {
                                read_err = Some(e.to_string());
                                break;
                            }
                        }
                    }
                    if let Some(e) = read_err {
                        let _ = tx_dec.send(Err(e));
                        break;
                    }
                    if got < frame_bytes {
                        break;
                    }
                    let ready = prep(&buf);
                    if tx_dec.send(Ok((buf, ready))).is_err() {
                        break;
                    }
                }
            });

            // Stage 3: Rayon parallel composite + FFmpeg encoder writer thread
            let stop_enc = stop.clone();
            let bg_mode_s = bg_mode.to_string();
            let enc_handle = std::thread::spawn(move || -> Result<(), String> {
                while let Ok((orig, result)) = rx_enc.recv() {
                    if stop_enc.load(Ordering::Relaxed) {
                        break;
                    }
                    let (alpha, fg) = finish(&orig, result);
                    let out_raw = if want_alpha {
                        composite_rgba(&fg, &alpha, w, h)
                    } else {
                        composite_rgb(&fg, &orig, &alpha, w, h, &bg_mode_s, bg_rgb)
                    };
                    if let Err(e) = stdin.write_all(&out_raw) {
                        stop_enc.store(true, Ordering::Relaxed);
                        return Err(format!("Encoder write failed: {e}"));
                    }
                }
                let _ = stdin.flush();
                drop(stdin);
                Ok(())
            });

            // Stage 2 (caller thread — preserves DirectML single-session affinity): AI inference
            let t0 = Instant::now();
            let mut idx = 0usize;
            let mut mid_res: Result<(), String> = Ok(());
            while let Ok(pkt) = rx_dec.recv() {
                if cancel.load(Ordering::Relaxed) {
                    mid_res = Err("CANCELLED".into());
                    break;
                }
                let (buf, ready) = match pkt {
                    Ok(b) => b,
                    Err(e) => {
                        mid_res = Err(e);
                        break;
                    }
                };
                match step(ready) {
                    Ok(result) => {
                        if tx_enc.send((buf, result)).is_err() {
                            mid_res = Err("Encoder thread stopped early".into());
                            break;
                        }
                    }
                    Err(e) => {
                        mid_res = Err(e);
                        break;
                    }
                }
                idx += 1;
                if idx % 4 == 0 || idx == total_frames {
                    let el = t0.elapsed().as_secs_f64().max(0.05);
                    let fps_v = idx as f64 / el;
                    let rem = total_frames.saturating_sub(idx) as f64;
                    let eta = if fps_v > 0.05 && total_frames > 0 { Some(rem / fps_v) } else { None };
                    let pct = ((idx as f64 / total_frames.max(1) as f64) * 98.0).clamp(1.0, 99.0);
                    emit_progress(app, JobProgressEvent {
                        job_id: job_id.to_string(),
                        pct,
                        speed: format!("{idx}/{total_frames}"),
                        fps: format!("{fps_v:.1} fps"),
                        eta_sec: eta,
                        pass: 1,
                    });
                }
            }

            if mid_res.is_err() {
                stop.store(true, Ordering::Relaxed);
            }
            drop(tx_enc);
            drop(rx_dec);
            let _ = dec_handle.join();
            let enc_res = enc_handle
                .join()
                .map_err(|_| "Encoder pipeline thread panicked".to_string())?;
            mid_res?;
            enc_res?;
            Ok(())
        }

        let loop_res: Result<String, String> = if let Some(k) = key_rgb {
            stream_frames(
                stdout, stdin, w, h, total_frames, want_alpha, &bg_mode, bg_rgb,
                &app_c, &jid_c, &cancel_c,
                |_| (), Ok,
                move |raw, ()| chroma_key_frame(raw, k, sim, bld),
            ).map(|()| "Chroma key (3-stage SIMD)".into())
        } else {
            let dll = dll_opt.unwrap();
            let mp = model_opt.unwrap();
            let skey = format!("vseg:{mdl_c}:{}", if want_gpu { "gpu" } else { "cpu" });
            let dims = if mdl_c == "rvm" { Vec::new() } else { seg_spec(&mdl_c).dims(w as u32, h as u32) };
            with_sized_file_session(&dll, &skey, &mp, want_gpu, &dims, |sess, dev| {
                let dev_s = dev.to_string();
                if mdl_c == "rvm" {
                    let mut r_shapes: [[usize; 4]; 4] = [[1, 1, 1, 1]; 4];
                    let mut r_data: [Vec<f32>; 4] = [vec![0.0], vec![0.0], vec![0.0], vec![0.0]];
                    let ratio = [(512.0f32 / w.max(h) as f32).min(1.0)];
                    let plane = w * h;
                    stream_frames(
                        stdout, stdin, w, h, total_frames, want_alpha, &bg_mode, bg_rgb,
                        &app_c, &jid_c, &cancel_c,
                        move |raw| {
                            let mut src_nchw = vec![0.0f32; 3 * plane];
                            {
                                let (sr, rest) = src_nchw.split_at_mut(plane);
                                let (sg, sb) = rest.split_at_mut(plane);
                                sr.par_iter_mut()
                                    .zip(sg.par_iter_mut())
                                    .zip(sb.par_iter_mut())
                                    .zip(raw.par_chunks_exact(3))
                                    .for_each(|(((ro, go), bo), px)| {
                                        *ro = px[0] as f32 * (1.0 / 255.0);
                                        *go = px[1] as f32 * (1.0 / 255.0);
                                        *bo = px[2] as f32 * (1.0 / 255.0);
                                    });
                            }
                            src_nchw
                        },
                        |src_nchw| {
                            let t_src = TensorRef::from_array_view(([1usize, 3, h, w], src_nchw.as_slice())).map_err(|e| e.to_string())?;
                            let t_r1 = TensorRef::from_array_view((r_shapes[0], r_data[0].as_slice())).map_err(|e| e.to_string())?;
                            let t_r2 = TensorRef::from_array_view((r_shapes[1], r_data[1].as_slice())).map_err(|e| e.to_string())?;
                            let t_r3 = TensorRef::from_array_view((r_shapes[2], r_data[2].as_slice())).map_err(|e| e.to_string())?;
                            let t_r4 = TensorRef::from_array_view((r_shapes[3], r_data[3].as_slice())).map_err(|e| e.to_string())?;
                            let t_ds = TensorRef::from_array_view(([1usize], ratio.as_slice())).map_err(|e| e.to_string())?;
                            let outs = sess.run(ort::inputs![
                                "src" => t_src, "r1i" => t_r1, "r2i" => t_r2, "r3i" => t_r3, "r4i" => t_r4, "downsample_ratio" => t_ds
                            ]).map_err(|e| format!("RVM step failed: {e}"))?;
                            let (_, fgr) = outs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                            let (_, pha) = outs[1].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                            for k in 0..4 {
                                let (sh, sl) = outs[2 + k].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                                r_shapes[k] = [sh[0] as usize, sh[1] as usize, sh[2] as usize, sh[3] as usize];
                                r_data[k] = sl.to_vec();
                            }
                            let alpha: Vec<f32> = pha[..plane].par_iter().map(|&v| v.clamp(0.0, 1.0)).collect();
                            let mut fg = vec![0.0f32; plane * 3];
                            let (fr, fgb) = fgr.split_at(plane);
                            let (fgg, fb) = fgb.split_at(plane);
                            fg.par_chunks_exact_mut(3)
                                .zip(fr.par_iter())
                                .zip(fgg.par_iter())
                                .zip(fb[..plane].par_iter())
                                .for_each(|(((o, &r), &g), &b)| {
                                    o[0] = (r * 255.0).clamp(0.0, 255.0);
                                    o[1] = (g * 255.0).clamp(0.0, 255.0);
                                    o[2] = (b * 255.0).clamp(0.0, 255.0);
                                });
                            Ok((alpha, fg))
                        },
                        |_, result| result,
                    )?;
                } else {
                    let mut prev_a: Option<Vec<f32>> = None;
                    let mut prev_g: Option<Vec<f32>> = None;
                    let gw = (w / 4).max(1);
                    let gh = (h / 4).max(1);
                    let (mdl_prep, mdl_post) = (mdl_c.clone(), mdl_c.clone());
                    stream_frames(
                        stdout, stdin, w, h, total_frames, want_alpha, &bg_mode, bg_rgb,
                        &app_c, &jid_c, &cancel_c,
                        move |raw| {
                            let im: RgbImage = ImageBuffer::from_raw(w as u32, h as u32, raw.to_vec()).expect("whole frames only");
                            prepare_mask_input(&im, &seg_spec(&mdl_prep), true)
                        },
                        |input| run_mask(sess, &input, &mdl_c),
                        move |raw, result| {
                            let mut a = finish_mask(result, &seg_spec(&mdl_post), w as u32, h as u32, true);
                            let mut g = vec![0.0f32; gw * gh];
                            for y in 0..gh {
                                let sy = (y * h / gh).min(h - 1);
                                for x in 0..gw {
                                    let sx = (x * w / gw).min(w - 1);
                                    let pi = (sy * w + sx) * 3;
                                    g[y * gw + x] = 0.299 * raw[pi] as f32 + 0.587 * raw[pi + 1] as f32 + 0.114 * raw[pi + 2] as f32;
                                }
                            }
                            if let (Some(pa), Some(pg)) = (&prev_a, &prev_g) {
                                a.par_chunks_exact_mut(w).enumerate().for_each(|(y, row)| {
                                    let gy = (y * gh / h).min(gh - 1);
                                    let pa_row = &pa[y * w..(y + 1) * w];
                                    for x in 0..w {
                                        let gx = (x * gw / w).min(gw - 1);
                                        let mot = (g[gy * gw + gx] - pg[gy * gw + gx]).abs();
                                        let k = 0.35 + 0.65 * (mot / 12.0).clamp(0.0, 1.0);
                                        row[x] = pa_row[x] + k * (row[x] - pa_row[x]);
                                    }
                                });
                            }
                            prev_a = Some(a.clone());
                            prev_g = Some(g);
                            let fg = decontaminate_edges(raw, &a, w, h);
                            (a, fg)
                        },
                    )?;
                }
                Ok(dev_s)
            })
        };

        if loop_res.is_err() {
            let _ = dec.kill();
            let _ = enc.kill();
        }
        let _ = dec.wait();
        let st = enc.wait().map_err(|e| e.to_string())?;
        let dev = loop_res?;
        if !st.success() || !out_c.is_file() {
            return Err(format!("Video encoder failed (exit {:?}).", st.code()));
        }
        Ok(dev)
    })
    .await
    .map_err(|e| e.to_string())?;

    let dev_lbl = match dev_lbl {
        Ok(d) => d,
        Err(e) => {
            let _ = fs::remove_file(&out_p);
            return Err(e);
        }
    };

    let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
    emit_progress(&app, JobProgressEvent {
        job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
    });
    Ok(MediaJobResult {
        job_id: params.job_id,
        tool: "bgremove".into(),
        output_name: out_p.file_name().and_then(|n| n.to_str()).unwrap_or("nobg").into(),
        output_path: clean_win_path(&out_p),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("{mdl_id} · {dev_lbl}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chroma_key_removes_pure_green_and_keeps_red() {
        let px = [0u8, 255, 0, 220, 40, 40];
        let (a, _fg) = chroma_key_frame(&px, [0, 255, 0], 0.30, 0.10);
        assert!(a[0] < 0.05, "green alpha={}", a[0]);
        assert!(a[1] > 0.95, "red alpha={}", a[1]);
    }

    #[test]
    fn box_blur_preserves_constant_image() {
        let src = vec![0.42f32; 16 * 16 * 3];
        let out = box_blur_f32(&src, 16, 16, 3, 2);
        for v in out {
            assert!((v - 0.42).abs() < 1e-4);
        }
    }

    #[test]
    fn small_backdrop_looks_like_the_full_one() {
        let img = image::open("../ui/assets/themes/moon.webp").unwrap().to_rgb8();
        let img = fast_resize_rgb(&img, 1920, 1080, true);
        let full: Vec<f32> = img.as_raw().iter().map(|&v| v as f32).collect();
        let want = box_blur_f32(&box_blur_f32(&full, 1920, 1080, 3, 28), 1920, 1080, 3, 28);
        let got = blurred_backdrop(img.as_raw(), 1920, 1080);
        let worst = want.iter().zip(&got).map(|(a, &b)| (a - b as f32).abs()).fold(0.0, f32::max);
        assert!(worst < 6.0, "{worst}");
    }

    /// Against the plain one-pixel-at-a-time version.
    #[test]
    fn edge_cleanup_is_the_same_on_all_cores() {
        let (w, h) = (163usize, 97usize);
        let rgb: Vec<u8> = (0..w * h * 3).map(|i| ((i * 2_654_435_761usize) >> 9) as u8).collect();
        let alpha: Vec<f32> = (0..w * h).map(|i| ((i % w) as f32 / w as f32 * 1.6 - 0.3).clamp(0.0, 1.0)).collect();
        let out = decontaminate_edges(&rgb, &alpha, w, h);
        let (sw, sh) = (w / 4, h / 4);
        let mut cells = vec![(0.0f32, 0.0f32, [0.0f32; 3]); sw * sh];
        for y in 0..h { for x in 0..w {
            let c = &mut cells[(y * sh / h) * sw + x * sw / w];
            c.0 += 1.0;
            c.1 += alpha[y * w + x];
            for ch in 0..3 { c.2[ch] += rgb[(y * w + x) * 3 + ch] as f32; }
        } }
        let weight: Vec<f32> = cells.iter().map(|c| ((c.1 / c.0 - 0.6) / 0.35).clamp(0.0, 1.0).powi(2)).collect();
        let sum: Vec<f32> = cells.iter().zip(&weight).flat_map(|(c, w)| c.2.map(|v| v / c.0 * w)).collect();
        let blur = |v: &[f32], c| box_blur_f32(&box_blur_f32(v, sw, sh, c, 2), sw, sh, c, 2);
        let (num, den) = (blur(&sum, 3), blur(&weight, 1));
        let est: Vec<f32> = (0..sw * sh * 3).map(|i| if den[i / 3] > 0.02 { num[i] / den[i / 3] } else { cells[i / 3].2[i % 3] / cells[i / 3].0 }).collect();
        for y in 0..h { for x in 0..w { for ch in 0..3 {
            let (a, px) = (alpha[y * w + x], rgb[(y * w + x) * 3 + ch] as f32);
            let at = |v: usize, small: usize, full: usize| ((v as f32 + 0.5) * small as f32 / full as f32 - 0.5).clamp(0.0, (small - 1) as f32);
            let (fx, fy) = (at(x, sw, w), at(y, sh, h));
            let (x0, y0) = (fx as usize, fy as usize);
            let e = |x: usize, y: usize| est[(y.min(sh - 1) * sw + x.min(sw - 1)) * 3 + ch];
            let mix = |a: f32, b: f32, t: f32| a * (1.0 - t) + b * t;
            let e = mix(mix(e(x0, y0), e(x0 + 1, y0), fx.fract()), mix(e(x0, y0 + 1), e(x0 + 1, y0 + 1), fx.fract()), fy.fract());
            let want = if a <= 0.004 || a >= 0.95 { px } else { px + ((0.95 - a) / 0.3).clamp(0.0, 1.0) * (e - px) };
            assert!((out[(y * w + x) * 3 + ch] - want).abs() < 0.05, "{x},{y},{ch}: {} {want}", out[(y * w + x) * 3 + ch]);
        } } }
    }

    #[test]
    fn dilate_5x5_expands_single_pixel() {
        let mut m = vec![0u8; 9 * 9];
        m[4 * 9 + 4] = 255;
        let d = dilate_binary_5x5(&m, 9, 9);
        let cnt = d.iter().filter(|&&v| v == 255).count();
        assert_eq!(cnt, 25);
    }
}
