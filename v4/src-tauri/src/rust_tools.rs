//! Phase E — 3 Surgical Everyday Pure-Rust Tools (zero bloat, 16-thread `rayon` + SIMD):
//! 1. **Duplicate & Similar Media Finder (`dedupe`)**: `jwalk` parallel crawl + 3-tier `blake3`
//!    streaming exact hashing + 64-bit `dHash` perceptual image clustering + safe Windows Recycle Bin delete.
//! 2. **Lossless EXIF / Privacy Scrubber (`exif`)**: `img-parts` zero-reencode JPEG/PNG/WebP
//!    metadata reader (incl. TIFF/EXIF/GPS tag decoding) and parallel batch scrubber.
//! 3. **Color & 3D LUT Studio (`lut`)**: Adobe `.cube` parser/writer, 7 built-in cinema looks,
//!    trilinear 3D LUT + grading applied via `rayon` (photos) or FFmpeg `lut3d` + NVENC (videos).

use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, real_ext, find_ffmpeg, probe_media, quiet_cmd, IMG_COMPRESSIBLE_EXTS};
use crate::imaging::{encode_png_oxipng, fast_resize_luma};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::reframe::escape_filter_path;
use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageFormat};
use image::metadata::Orientation;
use img_parts::jpeg::{markers as jpg_m, Jpeg, JpegSegment};
use img_parts::png::{Png, PngChunk};
use img_parts::riff::{RiffChunk, RiffContent};
use img_parts::webp::WebP;
use img_parts::{ImageEXIF, ImageICC};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Instant, UNIX_EPOCH};
use tauri::AppHandle;

// ========================================================================= 1. DUPLICATE & SIMILAR FINDER
const IMG_DEDUPE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "gif"];
const VID_DEDUPE_EXTS: &[&str] = &["mp4", "mkv", "mov", "avi", "webm", "m4v", "flv", "wmv", "ts", "3gp"];
const AUD_DEDUPE_EXTS: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma"];
const SKIP_DIRS: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    ".git",
    "node_modules",
    "target",
    ".venv",
    "__pycache__",
];

#[derive(Debug, Clone, Deserialize)]
pub struct DedupeScanRequest {
    pub folder: String,
    /// all | images | videos | audio | media
    pub scope: String,
    pub min_bytes: Option<u64>,
    pub include_similar: bool,
    /// Candidate filter only. Display groups must also pass color and geometry checks.
    pub max_hamming: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DedupeFileEntry {
    pub path: String,
    pub name: String,
    pub rel_dir: String,
    pub size: u64,
    pub modified: u64,
    pub is_image: bool,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct DedupeGroup {
    pub kind: String, // "exact" | "similar"
    pub signature: String,
    pub similarity_pct: u32,
    pub wasted_bytes: u64,
    pub files: Vec<DedupeFileEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DedupeScanResult {
    pub scanned_files: usize,
    pub hashed_files: usize,
    pub images_fingerprinted: usize,
    pub exact_groups: Vec<DedupeGroup>,
    pub similar_groups: Vec<DedupeGroup>,
    pub total_wasted_bytes: u64,
    pub elapsed_ms: u64,
    pub threads: usize,
}

fn scope_matches(ext: &str, scope: &str) -> bool {
    match scope {
        "images" => IMG_DEDUPE_EXTS.contains(&ext),
        "videos" => VID_DEDUPE_EXTS.contains(&ext),
        "audio" => AUD_DEDUPE_EXTS.contains(&ext),
        "media" => {
            IMG_DEDUPE_EXTS.contains(&ext)
                || VID_DEDUPE_EXTS.contains(&ext)
                || AUD_DEDUPE_EXTS.contains(&ext)
        }
        _ => true,
    }
}

fn quick_blake3(path: &Path, size: u64) -> Option<[u8; 32]> {
    let mut f = File::open(path).ok()?;
    let mut hasher = blake3::Hasher::new();
    let chunk = 65_536usize;
    let mut buf = vec![0u8; chunk];
    let n1 = f.read(&mut buf).ok()?;
    hasher.update(&buf[..n1]);
    if size > (chunk as u64) * 2 {
        f.seek(SeekFrom::End(-(chunk as i64))).ok()?;
        let n2 = f.read(&mut buf).ok()?;
        hasher.update(&buf[..n2]);
    }
    hasher.update(&size.to_le_bytes());
    Some(*hasher.finalize().as_bytes())
}

fn full_blake3(path: &Path, cancel: &AtomicBool) -> Option<[u8; 32]> {
    let mut f = File::open(path).ok()?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 131_072];
    loop {
        if cancel.load(Ordering::Relaxed) { return None; }
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(*hasher.finalize().as_bytes())
}

struct Print {
    hash: u64,
    w: u32,
    h: u32,
    rgb: Vec<u8>,
}

/// Bounds the pixels decoded at the same time, so many cores do not mean many gigabytes.
#[derive(Default)]
struct DecodeRoom { used: Mutex<usize>, freed: Condvar }

struct DecodePlace<'a> { room: &'a DecodeRoom, pixels: usize }

impl DecodeRoom {
    const PIXELS: usize = 96_000_000;

    /// Waits until `pixels` fit. A single picture always does.
    fn enter(&self, pixels: usize) -> DecodePlace<'_> {
        let used = self.used.lock().unwrap_or_else(|e| e.into_inner());
        let mut used = self.freed.wait_while(used, |u| *u > 0 && *u + pixels > Self::PIXELS).unwrap_or_else(|e| e.into_inner());
        *used += pixels;
        DecodePlace { room: self, pixels }
    }
}

impl Drop for DecodePlace<'_> {
    fn drop(&mut self) {
        *self.room.used.lock().unwrap_or_else(|e| e.into_inner()) -= self.pixels;
        self.room.freed.notify_all();
    }
}

// dHash is only a prefilter. Flat skies, paper, and transparent overlays
// can all have the same 64 bits despite entirely different artwork.
fn fingerprint(path: &Path, room: &DecodeRoom) -> Option<Print> {
    let heif = crate::heif::is_heif(path);
    let (w, h) = if heif { crate::heif::size(path).ok()? } else { image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.into_dimensions().ok()? };
    if w as u64 * h as u64 > 32_000_000 || w.min(h) < 16 { return None; }
    let _place = room.enter(w as usize * h as usize);
    let img = if heif { crate::heif::open(path).ok()?.0 } else { image::ImageReader::open(path).ok()?.with_guessed_format().ok()?.decode().ok()? };
    if img.color().has_alpha() { return None; }
    let gray = img.to_luma8();
    let small = fast_resize_luma(&gray, 9, 8, false);
    let raw = small.as_raw();
    let mut bits = 0u64;
    for y in 0..8 {
        let row = y * 9;
        for x in 0..8 {
            if raw[row + x] > raw[row + x + 1] {
                bits |= 1u64 << (y * 8 + x);
            }
        }
    }
    drop(gray);
    let rgb = crate::imaging::fast_resize_rgb(&img.into_rgb8(), 32, 32, true).into_raw();
    let light = rgb.chunks_exact(3).map(|p| (p[0] as f64 + 2. * p[1] as f64 + p[2] as f64) / 4.);
    let mean = light.clone().sum::<f64>() / 1024.;
    if light.map(|v| (v-mean).powi(2)).sum::<f64>() / 1024. < 144. { return None; }
    Some(Print { hash: bits, w, h, rgb })
}

fn close_image(a: &Print, b: &Print, limit: u32) -> bool {
    if (a.hash ^ b.hash).count_ones() > limit { return false; }
    let ratio = (a.w as f64 * b.h as f64) / (a.h as f64 * b.w as f64);
    if !(0.985..=1.015).contains(&ratio) { return false; }
    let mut error = 0u32;
    for (x,y) in a.rgb.iter().zip(&b.rgb) {
        let delta = x.abs_diff(*y) as u32;
        error += delta * delta;
        if delta > 42 || error > 36 * a.rgb.len() as u32 { return false; }
    }
    true
}

fn make_entry(root: &Path, path: &Path, size: u64, modified: u64, dims: Option<(u32, u32)>) -> DedupeFileEntry {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .to_string();
    let rel_dir = path
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .and_then(|p| p.to_str())
        .unwrap_or("")
        .to_string();
    let ext = ext_lower(path);
    let is_image = IMG_DEDUPE_EXTS.contains(&ext.as_str());
    let (w, h) = dims.unwrap_or((0, 0));
    DedupeFileEntry {
        path: clean_win_path(path),
        name,
        rel_dir,
        size,
        modified,
        is_image,
        width: w,
        height: h,
    }
}

pub fn scan_duplicates(req: &DedupeScanRequest, cancel: &AtomicBool) -> Result<DedupeScanResult, String> {
    let check = || if cancel.load(Ordering::Relaxed) { Err("CANCELLED".to_string()) } else { Ok(()) };
    let t0 = Instant::now();
    let root = PathBuf::from(req.folder.trim());
    if !root.is_dir() {
        return Err(format!("Folder not found: {}", req.folder));
    }
    let min_bytes = req.min_bytes.unwrap_or(1024);
    let scope = req.scope.to_ascii_lowercase();

    struct RawFile {
        path: PathBuf,
        size: u64,
        modified: u64,
        is_image: bool,
    }

    let mut all_files: Vec<RawFile> = Vec::new();
    let walker = jwalk::WalkDir::new(&root)
        .skip_hidden(true)
        .process_read_dir(|_depth, _path, _state, children| {
            children.retain(|res| {
                let Ok(ent) = res else { return false };
                if ent.file_type().is_dir() {
                    let low = ent.file_name().to_string_lossy().to_ascii_lowercase();
                    return !SKIP_DIRS.contains(&low.as_str());
                }
                true
            });
        });

    for entry in walker.into_iter().flatten() {
        check()?;
        if !entry.file_type().is_file() {
            continue;
        }
        let p = entry.path();
        let ext = ext_lower(&p);
        if !scope_matches(&ext, &scope) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let size = meta.len();
        if size < min_bytes {
            continue;
        }
        let modified = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        all_files.push(RawFile {
            path: p,
            size,
            modified,
            is_image: IMG_DEDUPE_EXTS.contains(&ext.as_str()),
        });
    }
    let scanned_files = all_files.len();

    // Tier 1: Group by exact byte length
    let mut by_size: HashMap<u64, Vec<usize>> = HashMap::new();
    for (i, f) in all_files.iter().enumerate() {
        by_size.entry(f.size).or_default().push(i);
    }
    let size_cands: Vec<usize> = by_size
        .into_values()
        .filter(|v| v.len() >= 2)
        .flatten()
        .collect();

    // Tier 2: Parallel 64 KB head+tail BLAKE3 quick hash
    let quick_hits: Vec<(usize, [u8; 32])> = size_cands
        .par_iter()
        .filter_map(|&idx| {
            let f = &all_files[idx];
            if cancel.load(Ordering::Relaxed) { return None; }
            quick_blake3(&f.path, f.size).map(|h| (idx, h))
        })
        .collect();

    let mut by_quick: HashMap<[u8; 32], Vec<usize>> = HashMap::new();
    for (idx, h) in quick_hits {
        by_quick.entry(h).or_default().push(idx);
    }
    let full_cands: Vec<usize> = by_quick
        .into_values()
        .filter(|v| v.len() >= 2)
        .flatten()
        .collect();
    let hashed_files = full_cands.len();

    // Tier 3: Full streaming BLAKE3 verification (parallel across all CPU cores)
    let full_hits: Vec<(usize, [u8; 32])> = full_cands
        .par_iter()
        .filter_map(|&idx| full_blake3(&all_files[idx].path, cancel).map(|h| (idx, h)))
        .collect();

    let mut by_full: HashMap<[u8; 32], Vec<usize>> = HashMap::new();
    for (idx, h) in full_hits {
        by_full.entry(h).or_default().push(idx);
    }

    let mut exact_dup_indices: HashSet<usize> = HashSet::new();
    let mut exact_groups: Vec<DedupeGroup> = Vec::new();
    for (hash, mut idxs) in by_full {
        check()?;
        if idxs.len() < 2 {
            continue;
        }
        // Keep oldest / shortest path first as the suggested original
        idxs.sort_by_key(|&i| (all_files[i].modified, all_files[i].path.as_os_str().len()));
        for &i in &idxs[1..] {
            exact_dup_indices.insert(i);
        }
        let fsize = all_files[idxs[0]].size;
        let wasted = fsize * (idxs.len() as u64 - 1);
        let files = idxs
            .into_iter()
            .map(|i| {
                let f = &all_files[i];
                let dims = if f.is_image && !cancel.load(Ordering::Relaxed) { image::image_dimensions(&f.path).ok() } else { None };
                make_entry(&root, &f.path, f.size, f.modified, dims)
            })
            .collect();
        exact_groups.push(DedupeGroup {
            kind: "exact".into(),
            signature: blake3::Hash::from_bytes(hash).to_hex().to_string(),
            similarity_pct: 100,
            wasted_bytes: wasted,
            files,
        });
    }
    exact_groups.sort_by(|a, b| b.wasted_bytes.cmp(&a.wasted_bytes));

    // Perceptual dHash clustering for visually similar images (cap at 5000 unique images for snappy UX)
    check()?;
    let mut similar_groups: Vec<DedupeGroup> = Vec::new();
    let mut images_fingerprinted = 0usize;
    if req.include_similar {
        let max_h = req.max_hamming.unwrap_or(4).min(8);
        let img_idxs: Vec<usize> = all_files
            .iter()
            .enumerate()
            .filter(|(i, f)| f.is_image && !exact_dup_indices.contains(i) && f.size <= 45 * 1024 * 1024)
            .map(|(i, _)| i)
            .take(5000)
            .collect();

        // Threads of their own: on the shared pool, a thread that resizes one picture could pick up the
        // next and wait for room that it holds itself.
        let room = DecodeRoom::default();
        let next = AtomicUsize::new(0);
        let found = Mutex::new(Vec::new());
        std::thread::scope(|scope| for _ in 0..rayon::current_num_threads().min(12) {
            scope.spawn(|| while let Some(&idx) = img_idxs.get(next.fetch_add(1, Ordering::Relaxed)) {
                if cancel.load(Ordering::Relaxed) { return; }
                if let Some(fp) = fingerprint(&all_files[idx].path, &room) { found.lock().unwrap().push((idx, fp)); }
            });
        });
        check()?;
        let mut prints: Vec<(usize, Print)> = found.into_inner().map_err(|e| e.to_string())?;
        prints.sort_by_key(|(idx, _)| *idx);
        images_fingerprinted = prints.len();
        let mut assigned = vec![false; prints.len()];
        for i in 0..prints.len() {
            check()?;
            if assigned[i] { continue; }
            let mut members = vec![i];
            for j in i+1..prints.len() {
                if assigned[j] || !members.iter().all(|&k| close_image(&prints[k].1, &prints[j].1, max_h)) { continue; }
                assigned[j] = true;
                members.push(j);
                if members.len() == 24 { break; }
            }
            if members.len() < 2 { continue; }
            let files = members.into_iter().map(|k| {
                let (idx, fp) = &prints[k];
                let f = &all_files[*idx];
                make_entry(&root, &f.path, f.size, f.modified, Some((fp.w, fp.h)))
            }).collect();
            similar_groups.push(DedupeGroup {
                kind: "similar".into(), signature: String::new(), similarity_pct: 0,
                wasted_bytes: 0, files,
            });
        }
    }
    check()?;
    let total_wasted_bytes = exact_groups.iter().map(|g| g.wasted_bytes).sum::<u64>();
    Ok(DedupeScanResult {
        scanned_files,
        hashed_files,
        images_fingerprinted,
        exact_groups,
        similar_groups,
        total_wasted_bytes,
        elapsed_ms: t0.elapsed().as_millis() as u64,
        threads: rayon::current_num_threads(),
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct TrashResult {
    pub moved: usize,
    pub failed: usize,
    pub freed_bytes: u64,
}

#[cfg(target_os = "windows")]
fn send_to_recycle_bin_win(path: &Path) -> Result<(), String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[cfg(target_arch = "x86")]
    #[repr(C, packed(1))]
    struct ShFileOpStructW {
        hwnd: *mut c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut c_void,
        lpsz_progress_title: *const u16,
    }
    #[cfg(not(target_arch = "x86"))]
    #[repr(C)]
    struct ShFileOpStructW {
        hwnd: *mut c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut c_void,
        lpsz_progress_title: *const u16,
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SHFileOperationW(lp_file_op: *mut ShFileOpStructW) -> i32;
    }

    // Strip verbatim `\\?\` prefix since Shell API rejects it for Recycle Bin operations
    let clean = clean_win_path(path);
    let mut wide: Vec<u16> = std::ffi::OsStr::new(&clean).encode_wide().collect();
    wide.push(0);
    wide.push(0); // double-NUL required by SHFileOperationW

    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;

    let mut op = ShFileOpStructW {
        hwnd: std::ptr::null_mut(),
        w_func: FO_DELETE,
        p_from: wide.as_ptr(),
        p_to: std::ptr::null(),
        f_flags: FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI,
        f_any_operations_aborted: 0,
        h_name_mappings: std::ptr::null_mut(),
        lpsz_progress_title: std::ptr::null(),
    };
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc == 0 && op.f_any_operations_aborted == 0 {
        Ok(())
    } else {
        Err(format!("SHFileOperationW failed (code {rc})"))
    }
}

#[derive(Deserialize)]
pub struct RecycleCopy {
    path: String,
    keep: String,
    signature: String,
}

fn verified_copy(copy: &RecycleCopy) -> bool {
    let check = |raw: &str| -> Option<PathBuf> {
        let p = Path::new(raw);
        if !p.is_absolute() || !p.symlink_metadata().ok()?.is_file() { return None; }
        let path = p.canonicalize().ok()?;
        let hash = full_blake3(&path, &AtomicBool::new(false))?;
        (blake3::Hash::from_bytes(hash).to_hex().as_str() == copy.signature).then_some(path)
    };
    match (check(&copy.keep), check(&copy.path)) {
        (Some(a),Some(b)) => a != b,
        _ => false,
    }
}

pub fn trash_files(copies: &[RecycleCopy]) -> TrashResult {
    let mut moved = 0usize;
    let mut failed = 0usize;
    let mut freed_bytes = 0u64;
    for copy in copies {
        let p = PathBuf::from(&copy.path);
        if copies.iter().any(|other| other.keep == copy.path) || !verified_copy(copy) {
            failed += 1;
            continue;
        }
        let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
        #[cfg(target_os = "windows")]
        let ok = send_to_recycle_bin_win(&p).is_ok();
        #[cfg(not(target_os = "windows"))]
        let ok = std::process::Command::new("gio")
            .arg("trash")
            .arg(&p)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
            || std::process::Command::new("trash-put")
                .arg(&p)
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        if ok {
            moved += 1;
            freed_bytes += sz;
        } else {
            failed += 1;
        }
    }
    TrashResult { moved, failed, freed_bytes }
}

// ========================================================================= 2. LOSSLESS EXIF / PRIVACY SCRUBBER
#[derive(Debug, Clone, Serialize)]
pub struct MetaTag {
    pub key: String,
    pub value: String,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MetaInspectResult {
    pub path: String,
    pub name: String,
    pub format: String,
    pub size_bytes: u64,
    pub has_exif: bool,
    pub has_gps: bool,
    pub has_xmp: bool,
    pub has_icc: bool,
    pub removable_bytes: usize,
    pub chunks: Vec<String>,
    pub tags: Vec<MetaTag>,
}

fn read_u16_e(b: &[u8], off: usize, le: bool) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(if le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) })
}
fn read_u32_e(b: &[u8], off: usize, le: bool) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(if le { u32::from_le_bytes([s[0], s[1], s[2], s[3]]) } else { u32::from_be_bytes([s[0], s[1], s[2], s[3]]) })
}

fn read_tiff_ascii(tiff: &[u8], count: usize, val_off: usize, raw_val: usize) -> Option<String> {
    let start = if count <= 4 { raw_val } else { val_off };
    let slice = tiff.get(start..start + count.min(256))?;
    let trimmed = slice.split(|&c| c == 0).next().unwrap_or(slice);
    let s = String::from_utf8_lossy(trimmed).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn read_gps_dms(tiff: &[u8], off: usize, le: bool) -> Option<f64> {
    let mut vals = [0.0f64; 3];
    for (i, slot) in vals.iter_mut().enumerate() {
        let num = read_u32_e(tiff, off + i * 8, le)? as f64;
        let den = read_u32_e(tiff, off + i * 8 + 4, le)? as f64;
        if den == 0.0 { return None; }
        *slot = num / den;
    }
    Some(vals[0] + vals[1] / 60.0 + vals[2] / 3600.0)
}

/// Lightweight, bounds-checked TIFF/EXIF IFD reader extracting privacy-relevant tags (zero external crate).
fn parse_exif_tags(raw: &[u8]) -> (Vec<MetaTag>, bool) {
    let tiff = if raw.starts_with(b"Exif\0\0") { &raw[6..] } else { raw };
    if tiff.len() < 8 {
        return (Vec::new(), false);
    }
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return (Vec::new(), false),
    };
    if read_u16_e(tiff, 2, le) != Some(42) {
        return (Vec::new(), false);
    }
    let Some(ifd0) = read_u32_e(tiff, 4, le).map(|v| v as usize) else {
        return (Vec::new(), false);
    };

    let mut tags = Vec::new();
    let mut scan_ifd = |base: usize, is_sub: bool| -> (Option<usize>, Option<usize>) {
        let mut ex_sub = None;
        let mut gp_sub = None;
        let Some(cnt) = read_u16_e(tiff, base, le).map(|v| (v as usize).min(128)) else {
            return (None, None);
        };
        for i in 0..cnt {
            let e = base + 2 + i * 12;
            let (Some(tag), Some(ty), Some(count), Some(vo)) = (
                read_u16_e(tiff, e, le),
                read_u16_e(tiff, e + 2, le),
                read_u32_e(tiff, e + 4, le),
                read_u32_e(tiff, e + 8, le),
            ) else { break };
            if !is_sub && tag == 0x8769 { ex_sub = Some(vo as usize); continue; }
            if !is_sub && tag == 0x8825 { gp_sub = Some(vo as usize); continue; }
            let info: Option<(&str, bool)> = match tag {
                0x010F => Some(("Camera Make", true)),
                0x0110 => Some(("Camera Model", true)),
                0x0131 => Some(("Software", false)),
                0x0132 => Some(("Date Modified", true)),
                0x013B => Some(("Artist / Author", true)),
                0x8298 => Some(("Copyright", false)),
                0x010E => Some(("Description", false)),
                0x9003 => Some(("Date Taken", true)),
                0x9004 => Some(("Date Digitized", true)),
                0xA431 => Some(("Body Serial", true)),
                0xA434 => Some(("Lens Model", true)),
                0xA435 => Some(("Lens Serial", true)),
                _ => None,
            };
            if let Some((lbl, sens)) = info {
                if ty == 2 {
                    if let Some(s) = read_tiff_ascii(tiff, count as usize, vo as usize, e + 8) {
                        tags.push(MetaTag { key: lbl.into(), value: s, sensitive: sens });
                    }
                }
            }
        }
        (ex_sub, gp_sub)
    };

    let (exif_ifd, gps_ifd) = scan_ifd(ifd0, false);
    let has_gps = gps_ifd.is_some();
    if let Some(sub) = exif_ifd {
        let _ = scan_ifd(sub, true);
    }
    if let Some(gb) = gps_ifd {
        let mut lat_ref = "N".to_string();
        let mut lon_ref = "E".to_string();
        let mut lat: Option<f64> = None;
        let mut lon: Option<f64> = None;
        if let Some(cnt) = read_u16_e(tiff, gb, le).map(|v| (v as usize).min(64)) {
            for i in 0..cnt {
                let e = gb + 2 + i * 12;
                let (Some(tag), Some(count), Some(vo)) = (
                    read_u16_e(tiff, e, le),
                    read_u32_e(tiff, e + 4, le),
                    read_u32_e(tiff, e + 8, le),
                ) else { break };
                match tag {
                    1 => if let Some(s) = read_tiff_ascii(tiff, count as usize, vo as usize, e + 8) { lat_ref = s; },
                    2 if count >= 3 => lat = read_gps_dms(tiff, vo as usize, le),
                    3 => if let Some(s) = read_tiff_ascii(tiff, count as usize, vo as usize, e + 8) { lon_ref = s; },
                    4 if count >= 3 => lon = read_gps_dms(tiff, vo as usize, le),
                    _ => {}
                }
            }
        }
        let val = match (lat, lon) {
            (Some(la), Some(lo)) => {
                let sla = if lat_ref.starts_with('S') { -la } else { la };
                let slo = if lon_ref.starts_with('W') { -lo } else { lo };
                format!("{sla:.5}, {slo:.5} ({lat_ref}/{lon_ref})")
            }
            _ => "GPS block present".into(),
        };
        tags.insert(0, MetaTag { key: "GPS Location".into(), value: val, sensitive: true });
    }
    (tags, has_gps)
}

/// A cleaned photo keeps one harmless thing: which way is up. Without it phone photos would lie on their side.
/// It is a TIFF block with that single entry.
const UPRIGHT_NOTE: &[u8] = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0";

/// JPEG and some WebP files put this in front of the TIFF block.
fn exif_tiff(raw: &[u8]) -> &[u8] { raw.strip_prefix(b"Exif\0\0").unwrap_or(raw) }

fn is_upright_note(raw: &[u8]) -> bool {
    let tiff = exif_tiff(raw);
    tiff.len() == UPRIGHT_NOTE.len() + 8 && tiff.starts_with(UPRIGHT_NOTE)
}

fn upright_note(raw: &[u8]) -> Option<Vec<u8>> {
    let up = Orientation::from_exif_chunk(exif_tiff(raw))?.to_exif();
    (up != 1).then(|| [UPRIGHT_NOTE, &[up, 0, 0, 0, 0, 0, 0, 0]].concat())
}

fn webp_data(wp: &WebP, id: [u8; 4]) -> Option<&[u8]> { wp.chunk_by_id(id)?.content().data().map(|d| &d[..]) }

pub fn inspect_metadata(path: &Path) -> Result<MetaInspectResult, String> {
    let raw = fs::read(path).map_err(|e| format!("Read failed: {e}"))?;
    let size_bytes = raw.len() as u64;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("image").to_string();
    let ext = real_ext(path);

    let mut has_exif = false;
    let mut has_gps = false;
    let mut has_xmp = false;
    let has_icc;
    let mut removable_bytes = 0usize;
    let mut chunks = Vec::new();
    let mut tags = Vec::new();
    let fmt;

    match ext.as_str() {
        "jpg" | "jpeg" => {
            fmt = "JPEG";
            let jpg = Jpeg::from_bytes(raw.into()).map_err(|e| format!("Invalid JPEG: {e}"))?;
            has_icc = jpg.icc_profile().is_some();
            if let Some(ex) = jpg.exif().filter(|ex| !is_upright_note(ex)) {
                has_exif = true;
                let (t, g) = parse_exif_tags(&ex);
                has_gps = g;
                tags.extend(t);
            }
            for seg in jpg.segments() {
                let m = seg.marker();
                let len = seg.contents().len();
                match m {
                    jpg_m::APP1 if !is_upright_note(seg.contents()) => {
                        let c = seg.contents();
                        if c.starts_with(b"http://ns.adobe.com/xap/") {
                            has_xmp = true;
                            chunks.push(format!("XMP ({len} B)"));
                        } else {
                            has_exif = true;
                            chunks.push(format!("EXIF APP1 ({len} B)"));
                        }
                        removable_bytes += len + 4;
                    }
                    jpg_m::APP13 => {
                        chunks.push(format!("IPTC/Photoshop ({len} B)"));
                        removable_bytes += len + 4;
                    }
                    jpg_m::COM => {
                        let txt = String::from_utf8_lossy(seg.contents()).trim().to_string();
                        if !txt.is_empty() {
                            tags.push(MetaTag { key: "Comment".into(), value: txt.chars().take(140).collect(), sensitive: false });
                        }
                        chunks.push(format!("COM ({len} B)"));
                        removable_bytes += len + 4;
                    }
                    jpg_m::APP2 if seg.contents().starts_with(b"ICC_PROFILE") => {
                        chunks.push(format!("ICC Profile ({len} B, kept by default)"));
                    }
                    jpg_m::APP12 | jpg_m::APP14 | jpg_m::APP15 if m != jpg_m::APP14 => {
                        chunks.push(format!("APP{} ({len} B)", m - 0xE0));
                        removable_bytes += len + 4;
                    }
                    _ => {}
                }
            }
        }
        "png" => {
            fmt = "PNG";
            let png = Png::from_bytes(raw.into()).map_err(|e| format!("Invalid PNG: {e}"))?;
            has_icc = png.icc_profile().is_some();
            if let Some(ex) = png.exif().filter(|ex| !is_upright_note(ex)) {
                has_exif = true;
                let (t, g) = parse_exif_tags(&ex);
                has_gps = g;
                tags.extend(t);
            }
            for ch in png.chunks() {
                let k = ch.kind();
                let len = ch.contents().len();
                match &k {
                    b"eXIf" if !is_upright_note(ch.contents()) => {
                        has_exif = true;
                        chunks.push(format!("eXIf ({len} B)"));
                        removable_bytes += len + 12;
                    }
                    b"tEXt" | b"iTXt" | b"zTXt" => {
                        let kn = String::from_utf8_lossy(&k).to_string();
                        if k == *b"tEXt" {
                            if let Some(pos) = ch.contents().iter().position(|&b| b == 0) {
                                let tk = String::from_utf8_lossy(&ch.contents()[..pos]).to_string();
                                let tv = String::from_utf8_lossy(&ch.contents()[pos + 1..]).chars().take(120).collect::<String>();
                                if tk.to_ascii_lowercase().contains("xmp") { has_xmp = true; }
                                tags.push(MetaTag { key: format!("PNG:{tk}"), value: tv, sensitive: tk.to_ascii_lowercase().contains("author") || tk.to_ascii_lowercase().contains("source") });
                            }
                        } else if k == *b"iTXt" && ch.contents().starts_with(b"XML:com.adobe.xmp") {
                            has_xmp = true;
                        }
                        chunks.push(format!("{kn} ({len} B)"));
                        removable_bytes += len + 12;
                    }
                    b"tIME" => {
                        chunks.push(format!("tIME ({len} B)"));
                        removable_bytes += len + 12;
                    }
                    b"iCCP" => {
                        chunks.push(format!("iCCP Color Profile ({len} B, kept by default)"));
                    }
                    _ => {}
                }
            }
        }
        "webp" => {
            fmt = "WebP";
            let wp = WebP::from_bytes(raw.into()).map_err(|e| format!("Invalid WebP: {e}"))?;
            has_icc = wp.icc_profile().is_some();
            // Not `wp.exif()`: it only sees blocks with the JPEG prefix, which WebP files should not have.
            if let Some(ex) = webp_data(&wp, *b"EXIF").filter(|ex| !is_upright_note(ex)) {
                has_exif = true;
                let (t, g) = parse_exif_tags(ex);
                has_gps = g;
                tags.extend(t);
                chunks.push(format!("EXIF ({} B)", ex.len()));
                removable_bytes += ex.len() + 8;
            }
            for ch in wp.chunks() {
                if ch.id() == *b"XMP " {
                    has_xmp = true;
                    chunks.push(format!("XMP ({} B)", ch.content().len()));
                    removable_bytes += ch.content().len() as usize + 8;
                } else if ch.id() == *b"ICCP" {
                    chunks.push(format!("ICCP ({} B, kept by default)", ch.content().len()));
                }
            }
        }
        "avif" | "heic" | "heif" => {
            let notes = crate::heif::notes(&raw)?;
            fmt = notes.format;
            has_icc = notes.icc.is_some();
            if let Some((tiff, len)) = notes.exif {
                has_exif = true;
                let (t, g) = parse_exif_tags(&tiff);
                has_gps = g;
                tags.extend(t);
                chunks.push(format!("EXIF ({len} B)"));
                removable_bytes += len;
            }
            if let Some(len) = notes.xmp {
                has_xmp = true;
                chunks.push(format!("XMP ({len} B)"));
                removable_bytes += len;
            }
            if let Some(len) = notes.icc { chunks.push(format!("Color profile ({len} B, kept by default)")); }
        }
        _ => return Err(format!("Lossless metadata supports JPEG, PNG, WebP, AVIF and HEIC (got .{ext}).")),
    }

    Ok(MetaInspectResult {
        path: clean_win_path(path),
        name,
        format: fmt.into(),
        size_bytes,
        has_exif,
        has_gps,
        has_xmp,
        has_icc,
        removable_bytes,
        chunks,
        tags,
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExifStripRequest {
    pub paths: Vec<String>,
    pub keep_icc: bool,
    pub in_place: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExifStripItem {
    pub input_name: String,
    pub output_path: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub removed_chunks: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExifStripResult {
    pub ok_count: usize,
    pub fail_count: usize,
    pub saved_bytes: u64,
    pub last_output: String,
    pub elapsed_ms: u64,
    pub items: Vec<ExifStripItem>,
}

pub fn strip_single_lossless(
    src: &Path,
    out_dir: &str,
    keep_icc: bool,
    in_place: bool,
) -> Result<ExifStripItem, String> {
    let raw = fs::read(src).map_err(|e| e.to_string())?;
    let before = raw.len() as u64;
    let name = src.file_name().and_then(|s| s.to_str()).unwrap_or("image").to_string();
    let ext = ext_lower(src);
    let kind = real_ext(src);
    let mut out_bytes = Vec::with_capacity(raw.len());
    let removed;

    match kind.as_str() {
        "jpg" | "jpeg" => {
            let mut jpg = Jpeg::from_bytes(raw.into()).map_err(|e| format!("Invalid JPEG: {e}"))?;
            let before_cnt = jpg.segments().len();
            let note = jpg.exif().and_then(|ex| upright_note(&ex));
            jpg.segments_mut().retain(|s| {
                let m = s.marker();
                if is_upright_note(s.contents()) { return true; }
                if matches!(m, jpg_m::APP1 | jpg_m::APP12 | jpg_m::APP13 | jpg_m::APP15 | jpg_m::COM) {
                    return false;
                }
                if !keep_icc && m == jpg_m::APP2 && s.contents().starts_with(b"ICC_PROFILE") {
                    return false;
                }
                true
            });
            removed = before_cnt.saturating_sub(jpg.segments().len());
            if let Some(note) = note.filter(|_| jpg.exif().is_none()) {
                let at = jpg.segments().iter().take_while(|s| s.marker() == jpg_m::APP0).count();
                jpg.segments_mut().insert(at, JpegSegment::new_with_contents(jpg_m::APP1, [b"Exif\0\0", &note[..]].concat().into()));
            }
            jpg.encoder().write_to(&mut out_bytes).map_err(|e| e.to_string())?;
        }
        "png" => {
            let mut png = Png::from_bytes(raw.into()).map_err(|e| format!("Invalid PNG: {e}"))?;
            let before_cnt = png.chunks().len();
            let note = png.exif().and_then(|ex| upright_note(&ex));
            png.chunks_mut().retain(|c| {
                let k = c.kind();
                if is_upright_note(c.contents()) { return true; }
                if matches!(&k, b"eXIf" | b"tEXt" | b"iTXt" | b"zTXt" | b"tIME") {
                    return false;
                }
                if !keep_icc && &k == b"iCCP" {
                    return false;
                }
                true
            });
            removed = before_cnt.saturating_sub(png.chunks().len());
            if let Some(note) = note.filter(|_| png.exif().is_none()) {
                let at = png.chunks().iter().position(|c| c.kind() == *b"IDAT").unwrap_or(1);
                png.chunks_mut().insert(at, PngChunk::new(*b"eXIf", note.into()));
            }
            png.encoder().write_to(&mut out_bytes).map_err(|e| e.to_string())?;
        }
        "webp" => {
            let mut wp = WebP::from_bytes(raw.into()).map_err(|e| format!("Invalid WebP: {e}"))?;
            let before_cnt = wp.chunks().len();
            // Not `set_exif` or `set_icc_profile`: they also drop the VP8X header, and transparent or
            // animated pictures cannot be opened without it.
            let exif = webp_data(&wp, *b"EXIF").map(<[u8]>::to_vec).unwrap_or_default();
            if !is_upright_note(&exif) { wp.remove_chunks_by_id(*b"EXIF"); }
            wp.remove_chunks_by_id(*b"XMP ");
            if !keep_icc { wp.remove_chunks_by_id(*b"ICCP"); }
            removed = before_cnt.saturating_sub(wp.chunks().len());
            // The header says which of them the file has.
            if let Some(mut head) = webp_data(&wp, *b"VP8X").filter(|h| !h.is_empty()).map(<[u8]>::to_vec) {
                if let Some(note) = upright_note(&exif).filter(|_| !wp.has_chunk(*b"EXIF")) {
                    wp.chunks_mut().push(RiffChunk::new(*b"EXIF", RiffContent::Data(note.into())));
                }
                head[0] &= !(0x20 | 0x08 | 0x04);
                if wp.has_chunk(*b"ICCP") { head[0] |= 0x20; }
                if wp.has_chunk(*b"EXIF") { head[0] |= 0x08; }
                for c in wp.chunks_mut().iter_mut().filter(|c| c.id() == *b"VP8X") {
                    *c = RiffChunk::new(*b"VP8X", RiffContent::Data(head.clone().into()));
                }
            }
            wp.encoder().write_to(&mut out_bytes).map_err(|e| e.to_string())?;
        }
        "avif" | "heic" | "heif" => (out_bytes, removed) = crate::heif::clean(raw, keep_icc)?,
        _ => return Err(format!("Unsupported extension .{ext} (use JPEG, PNG, WebP, AVIF or HEIC)")),
    }

    let out_path = if in_place {
        let tmp = src.with_extension(format!("{ext}.amara_tmp"));
        fs::write(&tmp, &out_bytes).map_err(|e| e.to_string())?;
        fs::rename(&tmp, src).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            e.to_string()
        })?;
        src.to_path_buf()
    } else {
        // Publish only complete copies, even when parallel jobs pick the same name.
        use std::io::Write;
        let mut dst = unique_output_path(src, out_dir, "_clean", &ext);
        let mut staged = tempfile::NamedTempFile::new_in(dst.parent().ok_or("Invalid output path")?)
            .map_err(|e| e.to_string())?;
        staged.write_all(&out_bytes).map_err(|e| e.to_string())?;
        loop {
            match staged.persist_noclobber(&dst) {
                Ok(_) => break dst,
                Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
                    staged = e.file;
                    let next = unique_output_path(src, out_dir, "_clean", &ext);
                    if next == dst { return Err("No free output name".into()); }
                    dst = next;
                }
                Err(e) => return Err(e.error.to_string()),
            }
        }
    };

    let after = out_bytes.len() as u64;
    Ok(ExifStripItem {
        input_name: name,
        output_path: clean_win_path(&out_path),
        before_bytes: before,
        after_bytes: after,
        removed_chunks: removed,
        error: None,
    })
}

pub fn strip_metadata_batch(req: &ExifStripRequest, out_dir: &str) -> Result<ExifStripResult, String> {
    let t0 = Instant::now();
    if req.paths.is_empty() {
        return Err("Pick at least one JPEG, PNG, WebP, AVIF or HEIC file.".into());
    }
    let items: Vec<ExifStripItem> = req
        .paths
        .par_iter()
        .map(|p| {
            let pb = PathBuf::from(p);
            let name = pb.file_name().and_then(|s| s.to_str()).unwrap_or(p).to_string();
            match strip_single_lossless(&pb, out_dir, req.keep_icc, req.in_place) {
                Ok(it) => it,
                Err(e) => ExifStripItem {
                    input_name: name,
                    output_path: String::new(),
                    before_bytes: 0,
                    after_bytes: 0,
                    removed_chunks: 0,
                    error: Some(e),
                },
            }
        })
        .collect();

    let mut ok_count = 0usize;
    let mut fail_count = 0usize;
    let mut saved_bytes = 0u64;
    let mut last_output = String::new();
    for it in &items {
        if it.error.is_none() {
            ok_count += 1;
            saved_bytes += it.before_bytes.saturating_sub(it.after_bytes);
            last_output = it.output_path.clone();
        } else {
            fail_count += 1;
        }
    }
    Ok(ExifStripResult {
        ok_count,
        fail_count,
        saved_bytes,
        last_output,
        elapsed_ms: t0.elapsed().as_millis() as u64,
        items,
    })
}

// ========================================================================= 3. COLOR & 3D LUT STUDIO (`.cube`)
#[derive(Debug, Clone, Deserialize)]
pub struct GradeParams {
    /// none | teal_orange | kodak_2383 | fuji_eterna | noir_silver | warm_vintage | cyber_neon
    pub preset: String,
    pub intensity: f32,   // 0.0..=1.0
    pub exposure: f32,    // -2.0..=2.0 EV
    pub contrast: f32,    // -1.0..=1.0
    pub saturation: f32,  // -1.0..=1.0
    pub temperature: f32, // -1.0..=1.0 (cool -> warm)
    pub tint: f32,        // -1.0..=1.0 (green -> magenta)
    pub shadows: f32,     // -1.0..=1.0
    pub highlights: f32,  // -1.0..=1.0
    pub vignette: f32,    // 0.0..=1.0
    pub grain: f32,       // 0.0..=1.0
    pub cube_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CubeLut {
    pub size: usize,
    pub title: String,
    /// Flat RGB floats ordered with R fastest (`((b * size + g) * size + r) * 3`), matching `.cube` spec.
    pub data: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ParsedCubePreview {
    pub title: String,
    pub size: usize,
    pub path: String,
    pub data: Vec<f32>,
}

pub fn parse_cube_file(path: &Path) -> Result<CubeLut, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("Cannot read .cube: {e}"))?;
    parse_cube_str(&text)
}

pub fn parse_cube_str(text: &str) -> Result<CubeLut, String> {
    let mut size = 0usize;
    let mut title = String::from("Custom LUT");
    let mut data = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("TITLE") {
            title = rest.trim().trim_matches('"').to_string();
            continue;
        }
        if let Some(rest) = line.strip_prefix("LUT_3D_SIZE") {
            size = rest.trim().parse::<usize>().map_err(|_| "Invalid LUT_3D_SIZE")?;
            if !(2..=65).contains(&size) {
                return Err(format!("Unsupported 3D LUT size: {size} (expected 2..65)"));
            }
            data.reserve(size * size * size * 3);
            continue;
        }
        if line.starts_with("DOMAIN_") || line.starts_with("LUT_1D_") {
            continue;
        }
        let mut parts = line.split_whitespace();
        if let (Some(rs), Some(gs), Some(bs)) = (parts.next(), parts.next(), parts.next()) {
            if let (Ok(r), Ok(g), Ok(b)) = (rs.parse::<f32>(), gs.parse::<f32>(), bs.parse::<f32>()) {
                data.push(r.clamp(0.0, 1.0));
                data.push(g.clamp(0.0, 1.0));
                data.push(b.clamp(0.0, 1.0));
            }
        }
    }
    if size == 0 || data.len() != size * size * size * 3 {
        return Err(format!("Invalid .cube table: expected {} RGB entries, found {}", size * size * size, data.len() / 3));
    }
    Ok(CubeLut { size, title, data })
}

#[inline]
pub fn sample_cube_trilinear(lut: &CubeLut, rgb: [f32; 3]) -> [f32; 3] {
    let s = lut.size;
    let max_i = (s - 1) as f32;
    let rx = rgb[0].clamp(0.0, 1.0) * max_i;
    let gy = rgb[1].clamp(0.0, 1.0) * max_i;
    let bz = rgb[2].clamp(0.0, 1.0) * max_i;
    let r0 = rx.floor() as usize;
    let g0 = gy.floor() as usize;
    let b0 = bz.floor() as usize;
    let r1 = (r0 + 1).min(s - 1);
    let g1 = (g0 + 1).min(s - 1);
    let b1 = (b0 + 1).min(s - 1);
    let dr = rx - r0 as f32;
    let dg = gy - g0 as f32;
    let db = bz - b0 as f32;

    let at = |r: usize, g: usize, b: usize| -> [f32; 3] {
        let i = ((b * s + g) * s + r) * 3;
        [lut.data[i], lut.data[i + 1], lut.data[i + 2]]
    };
    let lerp3 = |a: [f32; 3], b: [f32; 3], t: f32| -> [f32; 3] {
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    };

    let c00 = lerp3(at(r0, g0, b0), at(r1, g0, b0), dr);
    let c10 = lerp3(at(r0, g1, b0), at(r1, g1, b0), dr);
    let c01 = lerp3(at(r0, g0, b1), at(r1, g0, b1), dr);
    let c11 = lerp3(at(r0, g1, b1), at(r1, g1, b1), dr);
    let c0 = lerp3(c00, c10, dg);
    let c1 = lerp3(c01, c11, dg);
    lerp3(c0, c1, db)
}

#[inline]
fn s_curve(x: f32, amt: f32) -> f32 {
    let c = x.clamp(0.0, 1.0);
    let s = c * c * (3.0 - 2.0 * c);
    c + (s - c) * amt
}

#[inline]
pub fn apply_preset_look(rgb: [f32; 3], preset: &str) -> [f32; 3] {
    let [mut r, mut g, mut b] = rgb;
    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    match preset {
        "teal_orange" => {
            let sh = (1.0 - luma).powf(1.5);
            let hi = luma.powf(1.2);
            r = s_curve(r + 0.11 * hi - 0.06 * sh, 0.35);
            g = s_curve(g + 0.03 * sh + 0.02 * hi, 0.30);
            b = s_curve(b + 0.12 * sh - 0.09 * hi, 0.35);
        }
        "kodak_2383" => {
            // Classic cinema print-film curve: rich warm mids, crisp shadows, subtle teal toe
            let sh = (1.0 - luma).powf(1.8);
            r = s_curve(r * 1.04 + 0.02 * luma - 0.015 * sh, 0.48);
            g = s_curve(g * 1.01 + 0.008 * sh, 0.44);
            b = s_curve(b * 0.94 + 0.045 * sh, 0.42);
            let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = l2 + (r - l2) * 1.12;
            g = l2 + (g - l2) * 1.08;
            b = l2 + (b - l2) * 1.04;
        }
        "fuji_eterna" => {
            // Soft low-contrast muted cinematic green/cyan shadows
            r = 0.03 + s_curve(r * 0.94, -0.10);
            g = 0.035 + s_curve(g * 0.97, -0.08);
            b = 0.04 + s_curve(b * 0.96, -0.08);
            let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = l2 + (r - l2) * 0.80;
            g = l2 + (g - l2) * 0.86;
            b = l2 + (b - l2) * 0.84;
        }
        "noir_silver" => {
            let bw = s_curve((0.29 * r + 0.59 * g + 0.12 * b).clamp(0.0, 1.0), 0.62);
            r = bw * 0.99;
            g = bw;
            b = (bw * 1.03 + 0.008).min(1.0);
        }
        "warm_vintage" => {
            let fade = 0.055;
            r = fade + r * 0.93 + 0.04 * luma;
            g = fade * 0.85 + g * 0.90 + 0.015 * luma;
            b = fade * 0.65 + b * 0.80;
            let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = l2 + (r - l2) * 0.86;
            g = l2 + (g - l2) * 0.84;
            b = l2 + (b - l2) * 0.78;
        }
        "cyber_neon" => {
            let sh = (1.0 - luma).powf(1.4);
            let hi = luma.powf(1.25);
            r = s_curve(r + 0.14 * hi + 0.04 * sh, 0.45);
            g = s_curve(g * 0.93 + 0.07 * sh, 0.35);
            b = s_curve(b + 0.16 * sh + 0.08 * hi, 0.45);
            let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            r = l2 + (r - l2) * 1.24;
            g = l2 + (g - l2) * 1.14;
            b = l2 + (b - l2) * 1.26;
        }
        _ => {}
    }
    [r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]
}

#[inline]
pub fn evaluate_grade_rgb(rgb: [f32; 3], p: &GradeParams, cube: Option<&CubeLut>) -> [f32; 3] {
    let ev = 2.0f32.powf(p.exposure.clamp(-2.5, 2.5));
    let mut r = rgb[0] * ev;
    let mut g = rgb[1] * ev;
    let mut b = rgb[2] * ev;

    // White balance (temperature + tint)
    let tmp = p.temperature.clamp(-1.0, 1.0) * 0.16;
    let tnt = p.tint.clamp(-1.0, 1.0) * 0.12;
    r *= 1.0 + tmp + tnt * 0.5;
    g *= 1.0 - tnt;
    b *= 1.0 - tmp + tnt * 0.5;

    r = r.clamp(0.0, 1.0);
    g = g.clamp(0.0, 1.0);
    b = b.clamp(0.0, 1.0);

    // Shadows / Highlights
    let l0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let sh_w = (1.0 - l0).powi(2);
    let hi_w = l0 * l0;
    let lift = p.shadows.clamp(-1.0, 1.0) * 0.24 * sh_w + p.highlights.clamp(-1.0, 1.0) * 0.24 * hi_w;
    r = (r + lift).clamp(0.0, 1.0);
    g = (g + lift).clamp(0.0, 1.0);
    b = (b + lift).clamp(0.0, 1.0);

    // Contrast around midpoint 0.5
    let cf = 1.0 + p.contrast.clamp(-1.0, 1.0) * 0.75;
    r = ((r - 0.5) * cf + 0.5).clamp(0.0, 1.0);
    g = ((g - 0.5) * cf + 0.5).clamp(0.0, 1.0);
    b = ((b - 0.5) * cf + 0.5).clamp(0.0, 1.0);

    // Saturation
    let l1 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let sat = (1.0 + p.saturation.clamp(-1.0, 1.0)).max(0.0);
    let base = [
        (l1 + (r - l1) * sat).clamp(0.0, 1.0),
        (l1 + (g - l1) * sat).clamp(0.0, 1.0),
        (l1 + (b - l1) * sat).clamp(0.0, 1.0),
    ];

    // Preset look & optional custom `.cube` LUT blended by intensity
    let mut looked = apply_preset_look(base, &p.preset);
    if let Some(cl) = cube {
        looked = sample_cube_trilinear(cl, looked);
    }
    let k = p.intensity.clamp(0.0, 1.0);
    [
        (base[0] + (looked[0] - base[0]) * k).clamp(0.0, 1.0),
        (base[1] + (looked[1] - base[1]) * k).clamp(0.0, 1.0),
        (base[2] + (looked[2] - base[2]) * k).clamp(0.0, 1.0),
    ]
}

/// Export the active color grade (including any loaded `.cube` LUT) as a standard Adobe `.cube` file.
pub fn generate_cube_text(p: &GradeParams, cube: Option<&CubeLut>, size: usize, title: &str) -> String {
    let s = size.clamp(17, 65);
    let inv = 1.0 / (s - 1) as f32;
    let mut out = String::with_capacity(s * s * s * 28 + 128);
    out.push_str(&format!("# Generated by Amara Suite v4 (Pure Rust 3D LUT)\nTITLE \"{}\"\nLUT_3D_SIZE {s}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n", title.replace('"', "'")));
    for b in 0..s {
        for g in 0..s {
            for r in 0..s {
                let c = evaluate_grade_rgb([r as f32 * inv, g as f32 * inv, b as f32 * inv], p, cube);
                out.push_str(&format!("{:.6} {:.6} {:.6}\n", c[0], c[1], c[2]));
            }
        }
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
pub struct LutExportRequest {
    pub job_id: String,
    pub path: String,
    pub format: String, // same | png | jpg | webp | avif (for photos)
    pub grade: GradeParams,
}

#[inline]
fn fast_hash_noise(x: u32, y: u32) -> f32 {
    let mut h = x.wrapping_mul(374_761_393).wrapping_add(y.wrapping_mul(668_265_263));
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^= h >> 16;
    ((h & 0xFFFF) as f32 / 32767.5) - 1.0
}

pub async fn run_lut_export(
    app: AppHandle,
    req: LutExportRequest,
    out_dir: String,
    custom_ffmpeg: String,
    hw_encoder: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let t0 = Instant::now();
    let src = PathBuf::from(&req.path);
    if !src.is_file() {
        return Err(format!("File not found: {}", req.path));
    }
    let before = fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
    let ext = real_ext(&src);
    let cube = match req.grade.cube_path.as_deref() {
        Some(cp) if !cp.trim().is_empty() => Some(parse_cube_file(Path::new(cp.trim()))?),
        _ => None,
    };

    // Photo path: 100% pure-Rust `rayon` 16-thread grading!
    if IMG_COMPRESSIBLE_EXTS.contains(&ext.as_str()) {
        emit_log(&app, &req.job_id, format!("Pure Rust 3D LUT photo grade ({} threads)…", rayon::current_num_threads()));
        emit_progress(&app, JobProgressEvent {
            job_id: req.job_id.clone(), pct: 20.0, speed: "SIMD".into(), fps: String::new(), eta_sec: None, pass: 1,
        });
        let target = if req.format == "same" || req.format.is_empty() {
            crate::imaging::same_format(&src)
        } else {
            req.format.as_str()
        }.to_string();
        let out_p = unique_output_path(&src, &out_dir, "_graded", &target);
        let out_c = out_p.clone();
        let grade = req.grade.clone();
        let src_c = src.clone();

        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let img = crate::imaging::open_photo(&src_c)?;
            let mut rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            let inv_w = 1.0 / (w.max(1) as f32);
            let inv_h = 1.0 / (h.max(1) as f32);
            let vig = grade.vignette.clamp(0.0, 1.0);
            let grn = grade.grain.clamp(0.0, 1.0) * 0.085;
            let row_len = (w as usize) * 4;
            rgba.as_mut()
                .par_chunks_exact_mut(row_len)
                .enumerate()
                .for_each(|(y, row)| {
                    let ny = (y as f32 * inv_h) * 2.0 - 1.0;
                    for x in 0..w as usize {
                        let o = x * 4;
                        let mut c = evaluate_grade_rgb(
                            [row[o] as f32 / 255.0, row[o + 1] as f32 / 255.0, row[o + 2] as f32 / 255.0],
                            &grade,
                            cube.as_ref(),
                        );
                        if vig > 0.001 {
                            let nx = (x as f32 * inv_w) * 2.0 - 1.0;
                            let d2 = nx * nx + ny * ny;
                            let vf = (1.0 - vig * 0.58 * (d2 - 0.25).max(0.0)).clamp(0.22, 1.0);
                            c[0] *= vf; c[1] *= vf; c[2] *= vf;
                        }
                        if grn > 0.0005 {
                            let n = fast_hash_noise(x as u32, y as u32) * grn;
                            c[0] = (c[0] + n).clamp(0.0, 1.0);
                            c[1] = (c[1] + n).clamp(0.0, 1.0);
                            c[2] = (c[2] + n).clamp(0.0, 1.0);
                        }
                        row[o] = (c[0] * 255.0 + 0.5) as u8;
                        row[o + 1] = (c[1] * 255.0 + 0.5) as u8;
                        row[o + 2] = (c[2] * 255.0 + 0.5) as u8;
                    }
                });

            match target.as_str() {
                "jpg" => {
                    let rgb = image::DynamicImage::ImageRgba8(rgba).to_rgb8();
                    let mut buf = Vec::new();
                    JpegEncoder::new_with_quality(&mut buf, 92)
                        .encode(&rgb, w, h, ExtendedColorType::Rgb8)
                        .map_err(|e| e.to_string())?;
                    fs::write(&out_c, buf).map_err(|e| e.to_string())?;
                }
                "webp" => {
                    let mut cur = Cursor::new(Vec::new());
                    image::DynamicImage::ImageRgba8(rgba)
                        .write_to(&mut cur, ImageFormat::WebP)
                        .map_err(|e| e.to_string())?;
                    fs::write(&out_c, cur.into_inner()).map_err(|e| e.to_string())?;
                }
                "avif" => crate::imaging::save_photo(&image::DynamicImage::ImageRgba8(rgba), &out_c, "avif")?,
                _ => {
                    let bytes = encode_png_oxipng(rgba.as_raw(), w, h, 2)?;
                    fs::write(&out_c, bytes).map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;

        let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
        emit_progress(&app, JobProgressEvent {
            job_id: req.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
        });
        let out_name = out_p.file_name().and_then(|s| s.to_str()).unwrap_or("graded").to_string();
        return Ok(MediaJobResult {
            job_id: req.job_id,
            tool: "lut".into(),
            output_path: clean_win_path(&out_p),
            output_name: out_name,
            before_bytes: before,
            after_bytes: after,
            elapsed_sec: t0.elapsed().as_secs_f64(),
            summary: format!("3D LUT photo grade ({})", req.grade.preset),
        });
    }

    // Video path: bake exact combined 33^3 .cube LUT -> FFmpeg `lut3d` + NVENC/x264!
    let ff = find_ffmpeg(&custom_ffmpeg).ok_or("FFmpeg not found for video LUT export.")?;
    let mut info = probe_media(&req.path, &custom_ffmpeg)?;
    let plain = info.make_plain();
    let dur = info.duration;
    let tmp_cube = std::env::temp_dir().join(format!("amara_lut_{}.cube", req.job_id));
    let cube_txt = generate_cube_text(&req.grade, cube.as_ref(), 33, &req.grade.preset);
    fs::write(&tmp_cube, cube_txt).map_err(|e| e.to_string())?;

    let mut vf = vec![format!("{plain}lut3d='{}':interp=trilinear", escape_filter_path(&clean_win_path(&tmp_cube)))];
    if req.grade.vignette > 0.02 {
        let ang = (0.18 + req.grade.vignette.clamp(0.0, 1.0) * 0.65).min(0.95);
        vf.push(format!("vignette=angle={ang:.3}"));
    }
    if req.grade.grain > 0.02 {
        let strength = (req.grade.grain.clamp(0.0, 1.0) * 14.0).round() as u32;
        vf.push(format!("noise=alls={strength}:allf=t+u"));
    }

    let out_p = unique_output_path(&src, &out_dir, "_graded", "mp4");
    let mut args = vec![
        "-y".into(), "-nostdin".into(), "-i".into(), clean_win_path(&src),
        "-vf".into(), vf.join(","),
    ];
    let (encoder, codec) = crate::compress::h264_args(hw_encoder.as_deref(), if hw_encoder.is_some() { 20 } else { 18 });
    args.extend(codec);
    args.extend(info.mp4_audio());
    args.extend([
        "-movflags".into(), "+faststart".into(),
        "-progress".into(), "pipe:1".into(),
        "-nostats".into(),
        clean_win_path(&out_p),
    ]);

    emit_log(&app, &req.job_id, format!("Video 3D LUT export via {encoder}…"));
    let mut child = quiet_cmd(&ff)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("FFmpeg LUT spawn failed: {e}"))?;

    let out_pipe = child.stdout.take();
    let app_c = app.clone();
    let jid_c = req.job_id.clone();
    let cancel_c = cancel.clone();
    let run_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        use std::io::{BufRead, BufReader};
        if let Some(p) = out_pipe {
            let mut rdr = BufReader::new(p);
            let mut line = String::new();
            while rdr.read_line(&mut line).unwrap_or(0) > 0 {
                if cancel_c.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    return Err("CANCELLED".into());
                }
                if let Some(us_s) = line.trim().strip_prefix("out_time_us=") {
                    if let Ok(us) = us_s.parse::<f64>() {
                        if dur > 0.1 {
                            let pct = ((us / 1_000_000.0) / dur * 99.0).clamp(1.0, 99.0);
                            emit_progress(&app_c, JobProgressEvent {
                                job_id: jid_c.clone(), pct, speed: "lut3d".into(), fps: String::new(), eta_sec: None, pass: 1,
                            });
                        }
                    }
                }
                line.clear();
            }
        }
        let st = child.wait().map_err(|e| e.to_string())?;
        if !st.success() {
            return Err(format!("FFmpeg LUT exited with {:?}", st.code()));
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    let _ = fs::remove_file(&tmp_cube);
    if let Err(e) = run_res {
        let _ = fs::remove_file(&out_p);
        return Err(e);
    }

    let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
    emit_progress(&app, JobProgressEvent {
        job_id: req.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
    });
    let out_name = out_p.file_name().and_then(|s| s.to_str()).unwrap_or("graded.mp4").to_string();
    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: "lut".into(),
        output_path: clean_win_path(&out_p),
        output_name: out_name,
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: t0.elapsed().as_secs_f64(),
        summary: format!("Video 3D LUT ({})", req.grade.preset),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};
    use img_parts::jpeg::JpegSegment;

    #[test]
    fn dedupe_rejects_changed_original_and_different_textures() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.png");
        let b = dir.path().join("b.png");
        let img = RgbImage::from_pixel(96,96,Rgb([220,215,207]));
        img.save(&a).unwrap();
        fs::copy(&a, &b).unwrap();
        assert!(fingerprint(&a, &DecodeRoom::default()).is_none());
        let copy = RecycleCopy {
            path: b.to_str().unwrap().into(), keep: a.to_str().unwrap().into(),
            signature: blake3::hash(&fs::read(&a).unwrap()).to_hex().to_string(),
        };
        assert!(verified_copy(&copy));
        fs::write(&a, b"edited").unwrap();
        assert!(!verified_copy(&copy));
        assert!(b.exists());
        let print = |v| Print { hash:0, w:32, h:32, rgb:vec![v;3072] };
        assert!(!close_image(&print(50),&print(90),8));
        let req = DedupeScanRequest { folder:dir.path().to_str().unwrap().into(), scope:"all".into(),
            min_bytes:Some(0), include_similar:true, max_hamming:None };
        assert_eq!(scan_duplicates(&req,&AtomicBool::new(true)).unwrap_err(),"CANCELLED");
    }

    #[test]
    fn blake3_and_dhash_find_exact_and_similar_images() {
        let dir = std::env::temp_dir().join("amara_v4_test_dedupe");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let mut im = RgbImage::new(128, 96);
        for (x, y, px) in im.enumerate_pixels_mut() {
            *px = Rgb([(x * 2) as u8, (y * 2) as u8, ((x ^ y) & 255) as u8]);
        }
        let p1 = dir.join("orig.png");
        let p2 = dir.join("copy.png");
        let p3 = dir.join("resized_similar.jpg");
        im.save(&p1).unwrap();
        fs::copy(&p1, &p2).unwrap();
        let small = crate::imaging::fast_resize_rgb(&im, 64, 48, true);
        small.save(&p3).unwrap();

        let res = scan_duplicates(&DedupeScanRequest {
            folder: dir.to_string_lossy().into(),
            scope: "images".into(),
            min_bytes: Some(16),
            include_similar: true,
            max_hamming: Some(10),
        }, &AtomicBool::new(false))
        .unwrap();
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(res.scanned_files, 3);
        assert_eq!(res.exact_groups.len(), 1);
        assert_eq!(res.exact_groups[0].files.len(), 2);
        assert_eq!(res.similar_groups.len(), 1);
        assert_eq!(res.similar_groups[0].files.len(), 2);
    }

    #[test]
    fn parallel_exif_copies_preserve_same_named_inputs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut paths = Vec::new();
        for n in 0..12 {
            let sub = root.join(n.to_string());
            fs::create_dir(&sub).unwrap();
            let path = sub.join("same.png");
            image::RgbImage::new(1 + n, 1).save(&path).unwrap();
            paths.push(path.to_str().unwrap().to_owned());
        }
        let req = ExifStripRequest { paths, keep_icc: true, in_place: false };
        let result = strip_metadata_batch(&req, root.to_str().unwrap()).unwrap();
        assert_eq!(result.ok_count, 12);
        for (n, item) in result.items.iter().enumerate() {
            assert_eq!(image::image_dimensions(&item.output_path).unwrap(), (n as u32 + 1, 1));
        }
    }

    #[test]
    fn lossless_jpeg_exif_scrub_removes_metadata_without_reencoding() {
        let dir = std::env::temp_dir().join("amara_v4_test_exif");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let im = RgbImage::from_pixel(32, 32, Rgb([120, 80, 200]));
        let mut raw = Vec::new();
        JpegEncoder::new_with_quality(&mut raw, 90)
            .encode(&im, 32, 32, ExtendedColorType::Rgb8)
            .unwrap();
        let mut jpg = Jpeg::from_bytes(raw.into()).unwrap();
        jpg.segments_mut().insert(1, JpegSegment::new_with_contents(jpg_m::COM, b"Secret camera note".to_vec().into()));
        let mut with_meta = Vec::new();
        jpg.encoder().write_to(&mut with_meta).unwrap();

        let src = dir.join("photo.jpg");
        fs::write(&src, &with_meta).unwrap();
        let info = inspect_metadata(&src).unwrap();
        assert!(info.removable_bytes > 0);
        assert!(info.tags.iter().any(|t| t.key == "Comment"));

        let stripped = strip_single_lossless(&src, &dir.to_string_lossy(), true, false).unwrap();
        assert_eq!(stripped.removed_chunks, 1);
        assert!(stripped.after_bytes < stripped.before_bytes);
        let info2 = inspect_metadata(Path::new(&stripped.output_path)).unwrap();
        assert_eq!(info2.removable_bytes, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    /// Big-endian TIFF with a camera name, the way up and a place, as phones write it.
    fn phone_exif(orientation: u8) -> Vec<u8> {
        let mut t = b"MM\0*\0\0\0\x08\0\x03".to_vec();
        t.extend(b"\x01\x0f\0\x02\0\0\0\x04Cam\0");
        t.extend([1, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0]);
        t.extend(b"\x88\x25\0\x04\0\0\0\x01\0\0\0\x32\0\0\0\0");
        t.extend(b"\0\x01\0\x01\0\x02\0\0\0\x02N\0\0\0\0\0\0\0");
        t
    }

    fn webp_file(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        for (id, data) in chunks {
            body.extend(*id);
            body.extend((data.len() as u32).to_le_bytes());
            body.extend(*data);
            if data.len() % 2 == 1 { body.push(0); }
        }
        [b"RIFF".as_slice(), &(body.len() as u32).to_le_bytes(), &body].concat()
    }

    #[test]
    fn webp_metadata_is_found_and_the_picture_survives() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.webp");
        // Alpha 0x10, animation 0x02, EXIF 0x08, XMP 0x04, ICC 0x20.
        let head = |flags: u8| [flags, 0, 0, 0, 9, 0, 0, 9, 0, 0];
        for prefix in [&b""[..], b"Exif\0\0"] {
            let exif = [prefix, &phone_exif(1)].concat();
            for (kind, flag, picture) in [(b"ALPH", 0x10, b"VP8 "), (b"ANIM", 0x02, b"ANMF")] {
                fs::write(&src, webp_file(&[(b"VP8X", &head(0x2c | flag)), (b"ICCP", b"icc"), (kind, b"xx"), (picture, b"picture!"), (b"EXIF", &exif), (b"XMP ", b"<x/>")])).unwrap();
                let seen = inspect_metadata(&src).unwrap();
                assert!(seen.has_exif && seen.has_gps && seen.has_xmp && seen.has_icc);
                assert!(seen.tags.iter().any(|t| t.value == "Cam"));
                for (keep_icc, want) in [(true, 0x20 | flag), (false, flag)] {
                    let out = strip_single_lossless(&src, dir.path().to_str().unwrap(), keep_icc, false).unwrap();
                    let wp = WebP::from_bytes(fs::read(&out.output_path).unwrap().into()).unwrap();
                    let ids: Vec<[u8; 4]> = wp.chunks().iter().map(|c| c.id()).collect();
                    let icc = if keep_icc { vec![*b"ICCP"] } else { vec![] };
                    assert_eq!(ids, [vec![*b"VP8X"], icc, vec![*kind, *picture]].concat());
                    assert_eq!(wp.chunks()[0].content().data().unwrap()[..], head(want));
                    let clean = inspect_metadata(Path::new(&out.output_path)).unwrap();
                    assert!(!clean.has_exif && !clean.has_gps && !clean.has_xmp && clean.removable_bytes == 0);
                }
            }
        }
    }

    #[test]
    fn cleaned_phone_photos_stay_upright() {
        use image::{metadata::Orientation, ImageDecoder};
        let dir = tempfile::tempdir().unwrap();
        for ext in ["jpg", "png", "webp"] {
            let src = dir.path().join(format!("a.{ext}"));
            let rgb = RgbImage::from_pixel(32, 16, Rgb([120, 80, 200]));
            let mut raw = Cursor::new(Vec::new());
            match ext {
                "jpg" => { let mut e = JpegEncoder::new(&mut raw); image::ImageEncoder::set_exif_metadata(&mut e, phone_exif(6)).unwrap(); e.encode_image(&rgb).unwrap(); }
                "png" => { let mut e = image::codecs::png::PngEncoder::new(&mut raw); image::ImageEncoder::set_exif_metadata(&mut e, phone_exif(6)).unwrap(); rgb.write_with_encoder(e).unwrap(); }
                _ => { let mut e = image::codecs::webp::WebPEncoder::new_lossless(&mut raw); image::ImageEncoder::set_exif_metadata(&mut e, phone_exif(6)).unwrap(); rgb.write_with_encoder(e).unwrap(); }
            }
            fs::write(&src, raw.into_inner()).unwrap();
            assert!(inspect_metadata(&src).unwrap().has_gps, "{ext}");
            // Cleaning a clean copy again changes nothing.
            let once = strip_single_lossless(&src, dir.path().to_str().unwrap(), true, false).unwrap();
            let twice = strip_single_lossless(Path::new(&once.output_path), dir.path().to_str().unwrap(), true, false).unwrap();
            assert_eq!((once.removed_chunks, twice.removed_chunks), (1, 0), "{ext}");
            assert_eq!(fs::read(&once.output_path).unwrap(), fs::read(&twice.output_path).unwrap(), "{ext}");
            let info = inspect_metadata(Path::new(&once.output_path)).unwrap();
            assert!(!info.has_exif && !info.has_gps && info.tags.is_empty() && info.removable_bytes == 0, "{ext}");
            let mut left = image::ImageReader::open(&once.output_path).unwrap().into_decoder().unwrap();
            assert_eq!(left.orientation().unwrap(), Orientation::Rotate90, "{ext}");
            assert!(left.exif_metadata().unwrap().unwrap().len() < 30, "{ext}");
        }
    }

    #[test]
    fn cube_lut_roundtrip_and_trilinear_identity() {
        let p = GradeParams {
            preset: "none".into(),
            intensity: 1.0,
            exposure: 0.0,
            contrast: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
            shadows: 0.0,
            highlights: 0.0,
            vignette: 0.0,
            grain: 0.0,
            cube_path: None,
        };
        let txt = generate_cube_text(&p, None, 17, "Identity Test");
        let parsed = parse_cube_str(&txt).unwrap();
        assert_eq!(parsed.size, 17);
        assert_eq!(parsed.title, "Identity Test");
        let c = sample_cube_trilinear(&parsed, [0.25, 0.5, 0.8]);
        assert!((c[0] - 0.25).abs() < 1e-4 && (c[1] - 0.5).abs() < 1e-4 && (c[2] - 0.8).abs() < 1e-4);
    }
}
