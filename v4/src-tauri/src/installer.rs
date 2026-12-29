//! Strict explicit-consent, minimal-extract binary & AI model installer (100% pure Rust, zero extra crates).
//!
//! Design principles:
//! - **Zero silent downloads:** Jobs and previews never download anything behind the user's back.
//!   The frontend always queries `check_missing_deps` first, shows an in-app confirmation modal
//!   with exact/estimated sizes, extracted filenames, source host, and destination folder, and only
//!   calls `install_component` for items the user explicitly approves.
//! - **Minimal extraction via HTTP Range:** Large upstream archives (RIFE 431 MB, FFmpeg 97 MB,
//!   whisper.cpp, NuGet ONNX Runtime DirectML) are read over `Range: bytes=start-end` using native
//!   `curl.exe` (`CREATE_NO_WINDOW`) so only the exact required `.exe`/`.dll`/model files are fetched.
//!   If a server or proxy strips HTTP Range support, it cleanly falls back to downloading the ZIP
//!   to a temp `.part` file, extracting only the selected files, and deleting the archive right away.
//! - **Atomic & verified:** AI models and Deno are strictly SHA-256 verified before moving into place.
//!   Multi-file archives extract into a staging sibling folder before being moved so cancelling
//!   mid-way never leaves half-installed binaries behind.

use crate::ai_engine::{find_model_by_id, find_rife, find_whisper_cli, verify_sha256, ModelSpec, MODEL_SPECS};
use crate::downloader::{find_deno, find_ytdlp};
use crate::ffmpeg::{clean_win_path, find_ffmpeg, find_ffprobe};
use crate::onnx_rt::find_ort_dll;
use crate::settings::data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::process::Command as AsyncCommand;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

// Official upstream pinned URLs (verified against Amara Suite v4.0.0)
pub const FFMPEG_URL: &str =
    "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip";
pub const FFMPEG_APPROX_RANGE_BYTES: u64 = 68_157_440; // ~65 MB (ffmpeg.exe + ffprobe.exe; full zip ~97 MB)

#[cfg(target_os = "windows")]
pub const YTDLP_URL: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";
#[cfg(not(target_os = "windows"))]
pub const YTDLP_URL: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux";
pub const YTDLP_APPROX_BYTES: u64 = 18_000_000; // ~17.2 MB

#[cfg(target_os = "windows")]
pub const DENO_URL: &str =
    "https://github.com/denoland/deno/releases/download/v2.9.8/deno-x86_64-pc-windows-msvc.zip";
#[cfg(target_os = "windows")]
pub const DENO_ZIP_BYTES: u64 = 42_917_472; // ~40.9 MB exact
#[cfg(target_os = "windows")]
pub const DENO_ZIP_SHA256: &str =
    "cba84b26e0df5ae7f74fc66b86a95b866872a86292ebd84fa1e959927edd93bf";

#[cfg(not(target_os = "windows"))]
pub const DENO_URL: &str =
    "https://github.com/denoland/deno/releases/download/v2.9.8/deno-x86_64-unknown-linux-gnu.zip";
#[cfg(not(target_os = "windows"))]
pub const DENO_ZIP_BYTES: u64 = 41_963_064; // ~40.0 MB exact
#[cfg(not(target_os = "windows"))]
pub const DENO_ZIP_SHA256: &str =
    "e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609";

#[cfg(target_os = "windows")]
pub const RIFE_URL: &str =
    "https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-windows.zip";
#[cfg(not(target_os = "windows"))]
pub const RIFE_URL: &str =
    "https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-ubuntu.zip";
pub const RIFE_APPROX_RANGE_BYTES: u64 = 23_068_672; // ~22 MB via Range (skips ~409 MB of legacy models)

pub const WHISPER_CPU_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip";
pub const WHISPER_CPU_APPROX_BYTES: u64 = 4_400_000; // ~4.2 MB

pub const WHISPER_CUDA_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-win-cuda-11.8.0-x64.zip";
pub const WHISPER_CUDA_APPROX_BYTES: u64 = 293_601_280; // ~280 MB

pub const ORT_NUGET_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.24.4/microsoft.ml.onnxruntime.directml.1.24.4.nupkg";
pub const DML_NUGET_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg";
pub const ORT_APPROX_BYTES: u64 = 39_845_888; // ~38 MB combined win-x64 DLLs

#[cfg(not(target_os = "windows"))]
pub const ORT_LINUX_URL: &str =
    "https://github.com/microsoft/onnxruntime/releases/download/v1.24.4/onnxruntime-linux-x64-1.24.4.tgz";
#[cfg(not(target_os = "windows"))]
pub const ORT_LINUX_TGZ_BYTES: u64 = 8_155_822;
#[cfg(not(target_os = "windows"))]
pub const ORT_LINUX_TGZ_SHA256: &str =
    "3a211fbea252c1e66290658f1b735b772056149f28321e71c308942cdb54b747";

const WHISPER_SKIP_DLLS: &[&str] = &[
    "llama.dll",
    "parakeet.dll",
    "sdl2.dll",
    "cudart32_110.dll",
];

#[derive(Debug, Clone, Deserialize, Default)]
pub struct DepCheckRequest {
    /// Tool id: ffmpeg | ytdlp | deno | rife | whisper_cpu | whisper_cuda | ort |
    /// download | convert | compress | cut | speed | vertical | gif | normalize |
    /// lut | interpolate | upscale | subtitles | vocals | enhance | bgremove | erase |
    /// images | exif | dedupe | qr
    pub tool: String,
    #[serde(default)]
    pub is_video: bool,
    #[serde(default)]
    pub is_image: bool,
    #[serde(default)]
    pub is_youtube: bool,
    /// Optional explicit component IDs (e.g. `["ffmpeg"]`, `["whisper_cuda"]`, `["rife"]`).
    #[serde(default)]
    pub explicit_ids: Vec<String>,
    /// Model id for upscale / subtitles / vocals / bgremove.
    #[serde(default)]
    pub model: String,
    /// Upscaler preset (`natural` | `cinematic` | `anime` | `grain` | `detail`).
    #[serde(default)]
    pub preset: String,
    /// Optional upscaler denoise override `0.0..=1.0`.
    #[serde(default)]
    pub denoise: Option<f32>,
    /// Vocals stems count (`"2"` | `"4"`).
    #[serde(default)]
    pub stems: String,
    /// BgRemove method (`"ai"` | `"green"` | `"blue"` | `"custom"`).
    #[serde(default)]
    pub method: String,
    /// Voice Enhance mode (`"denoise"` | `"dereverb"` | `"studio"` | `"both"`).
    #[serde(default)]
    pub clean_mode: String,
    /// FPS Booster engine (`"rife"` | `"ffmpeg"`).
    #[serde(default)]
    pub engine: String,
    /// Prefer GPU runtime (reserved for explicit GPU engine hints).
    #[serde(default)]
    #[allow(dead_code)]
    pub use_gpu: bool,
    /// When true, include components even if already installed (e.g. explicit `Update yt-dlp`).
    #[serde(default)]
    pub force: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MissingComponent {
    pub id: String,
    /// "tool" | "runtime" | "model"
    pub kind: String,
    pub name: String,
    pub detail: String,
    pub files_note: String,
    pub size_bytes: u64,
    pub approx: bool,
    pub source_host: String,
    pub install_dir: String,
    pub optional: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct InstallProgressEvent {
    pub job_id: String,
    pub id: String,
    pub pct: f64,
    pub got_bytes: u64,
    pub total_bytes: u64,
    pub speed: String,
    pub stage: String,
}

fn emit_install(app: &AppHandle, ev: InstallProgressEvent) {
    let _ = app.emit("install-progress", ev);
}

fn curl_bin() -> &'static str {
    if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    }
}

#[cfg(unix)]
pub(crate) fn make_executable(p: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = fs::metadata(p) {
        let mut perms = meta.permissions();
        perms.set_mode(perms.mode() | 0o755);
        let _ = fs::set_permissions(p, perms);
    }
}

#[cfg(not(unix))]
pub(crate) fn make_executable(_p: &Path) {}

fn host_of(raw: &str) -> String {
    url::Url::parse(raw)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "github.com".to_string())
}

fn format_speed(bytes_per_sec: f64) -> String {
    if !bytes_per_sec.is_finite() || bytes_per_sec <= 1.0 {
        return String::new();
    }
    if bytes_per_sec >= 1_048_576.0 {
        format!("{:.1} MB/s", bytes_per_sec / 1_048_576.0)
    } else {
        format!("{:.0} KB/s", bytes_per_sec / 1024.0)
    }
}

fn preset_denoise_val(preset: &str) -> f32 {
    match preset {
        "cinematic" => 0.7,
        "anime" => 1.0,
        "grain" => 0.0,
        "detail" => 0.6,
        _ => 0.5,
    }
}

/// Build the user-facing metadata descriptor for any component or `MODEL_SPECS` ID.
pub fn describe_component(id: &str, optional: bool) -> Option<MissingComponent> {
    let root = data_dir();
    match id {
        "ffmpeg" => Some(MissingComponent {
            id: "ffmpeg".into(),
            kind: "tool".into(),
            name: "FFmpeg 8.0.1".into(),
            detail: "Video & audio processing engine (NVENC safe)".into(),
            files_note: "ffmpeg.exe, ffprobe.exe (skips ffplay & docs · max ~97 MB zip)".into(),
            size_bytes: FFMPEG_APPROX_RANGE_BYTES,
            approx: true,
            source_host: host_of(FFMPEG_URL),
            install_dir: clean_win_path(&root.join("ffmpeg")),
            optional,
        }),
        "ytdlp" => Some(MissingComponent {
            id: "ytdlp".into(),
            kind: "tool".into(),
            name: "yt-dlp".into(),
            detail: "Video & audio downloader binary".into(),
            files_note: if cfg!(target_os = "windows") { "yt-dlp.exe" } else { "yt-dlp" }.into(),
            size_bytes: YTDLP_APPROX_BYTES,
            approx: true,
            source_host: host_of(YTDLP_URL),
            install_dir: clean_win_path(&root.join("bin")),
            optional,
        }),
        "deno" => Some(MissingComponent {
            id: "deno".into(),
            kind: "runtime".into(),
            name: "Deno 2.9.8 (JS runtime)".into(),
            detail: "Unlocks YouTube 4K / high-bitrate formats in yt-dlp".into(),
            files_note: if cfg!(target_os = "windows") {
                "deno.exe (SHA-256 verified)"
            } else {
                "deno (SHA-256 verified)"
            }
            .into(),
            size_bytes: DENO_ZIP_BYTES,
            approx: false,
            source_host: host_of(DENO_URL),
            install_dir: clean_win_path(&root.join("deno")),
            optional,
        }),
        "rife" => Some(MissingComponent {
            id: "rife".into(),
            kind: "tool".into(),
            name: "RIFE GPU Engine (Vulkan)".into(),
            detail: "AI frame interpolation for FPS Booster".into(),
            files_note: if cfg!(target_os = "windows") {
                "rife-ncnn-vulkan.exe, vcomp140.dll, rife-v4.6, rife-v4 (skips ~409 MB legacy models)"
            } else {
                "rife-ncnn-vulkan, rife-v4.6, rife-v4 (skips ~409 MB legacy models)"
            }
            .into(),
            size_bytes: RIFE_APPROX_RANGE_BYTES,
            approx: true,
            source_host: host_of(RIFE_URL),
            install_dir: clean_win_path(&root.join("rife")),
            optional,
        }),
        "whisper_cpu" => Some(MissingComponent {
            id: "whisper_cpu".into(),
            kind: "tool".into(),
            name: "whisper.cpp CLI (CPU)".into(),
            detail: "Offline speech-to-text engine".into(),
            files_note: "whisper-cli.exe + required DLLs".into(),
            size_bytes: WHISPER_CPU_APPROX_BYTES,
            approx: true,
            source_host: host_of(WHISPER_CPU_URL),
            install_dir: clean_win_path(&root.join("whisper").join("cpu")),
            optional,
        }),
        #[cfg(target_os = "windows")]
        "whisper_cublas" => {
            let dir = crate::cublas::directory();
            let files = crate::cublas::missing(&dir);
            if files.is_empty() { return None; }
            Some(MissingComponent {
                id: id.into(), kind: "runtime".into(),
                name: "NVIDIA cuBLAS 11.8 (Whisper)".into(),
                detail: "GPU acceleration for Whisper".into(),
                files_note: files.iter().map(|lib| lib.name).collect::<Vec<_>>().join(", "),
                size_bytes: files.iter().map(|lib| lib.compressed).sum(),
                approx: true, source_host: host_of(crate::cublas::URL),
                install_dir: clean_win_path(&dir), optional,
            })
        }
        "whisper_cuda" => Some(MissingComponent {
            id: "whisper_cuda".into(),
            kind: "tool".into(),
            name: "whisper.cpp CLI (NVIDIA CUDA 11.8)".into(),
            detail: "GPU-accelerated offline transcription for NVIDIA cards".into(),
            files_note: "whisper-cli.exe + CUDA 11.8 runtime DLLs".into(),
            size_bytes: WHISPER_CUDA_APPROX_BYTES,
            approx: true,
            source_host: host_of(WHISPER_CUDA_URL),
            install_dir: clean_win_path(&root.join("whisper").join("cuda")),
            optional,
        }),
        "ort" => {
            #[cfg(target_os = "windows")]
            {
                Some(MissingComponent {
                    id: "ort".into(),
                    kind: "runtime".into(),
                    name: "ONNX Runtime 1.24 + DirectML".into(),
                    detail: "Shared GPU/CPU AI runtime (one-time install)".into(),
                    files_note: "onnxruntime.dll, onnxruntime_providers_shared.dll, DirectML.dll".into(),
                    size_bytes: ORT_APPROX_BYTES,
                    approx: true,
                    source_host: host_of(ORT_NUGET_URL),
                    install_dir: clean_win_path(&root.join("ort")),
                    optional,
                })
            }
            #[cfg(not(target_os = "windows"))]
            {
                Some(MissingComponent {
                    id: "ort".into(),
                    kind: "runtime".into(),
                    name: "ONNX Runtime 1.24.4 (Linux x64)".into(),
                    detail: "Shared AI runtime (one-time install)".into(),
                    files_note: "libonnxruntime.so (SHA-256 verified)".into(),
                    size_bytes: ORT_LINUX_TGZ_BYTES,
                    approx: false,
                    source_host: host_of(ORT_LINUX_URL),
                    install_dir: clean_win_path(&root.join("ort")),
                    optional,
                })
            }
        }
        other => MODEL_SPECS.iter().find(|m| m.id == other).map(|spec| model_to_missing(spec, optional)),
    }
}

fn model_to_missing(spec: &ModelSpec, optional: bool) -> MissingComponent {
    MissingComponent {
        id: spec.id.to_string(),
        kind: "model".into(),
        name: spec.label.to_string(),
        detail: format!("AI model for {}", spec.tool),
        files_note: format!("{} (SHA-256 verified)", spec.file),
        size_bytes: spec.size,
        approx: false,
        source_host: host_of(spec.url),
        install_dir: clean_win_path(&data_dir().join(spec.subdir)),
        optional,
    }
}

/// Check whether a single component is currently available locally (checks standard `%APPDATA%\AmaraSuite`,
/// Windows Store Python `LocalCache`, beside exe, and PATH where applicable).
pub fn is_component_installed(id: &str, custom_ff: &str) -> bool {
    match id {
        "ffmpeg" => find_ffmpeg(custom_ff).is_some() && find_ffprobe(custom_ff).is_some(),
        "ytdlp" => find_ytdlp().is_some(),
        "deno" => find_deno().is_some(),
        "rife" => find_rife().is_some(),
        "whisper_cpu" => find_whisper_cli(false).is_some(),
        #[cfg(target_os = "windows")]
        "whisper_cublas" => crate::cublas::missing(&crate::cublas::directory()).is_empty(),
        "whisper_cuda" => find_whisper_cli(true).map(|(k, _)| k == "cuda").unwrap_or(false),
        "ort" => find_ort_dll().is_some(),
        other => find_model_by_id(other).is_some(),
    }
}

/// Resolve the ordered list of `(component_id, optional)` required by a tool request,
/// without touching the filesystem (pure & unit-testable).
pub fn required_ids_for(req: &DepCheckRequest) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = Vec::new();
    let mut push = |id: &str, opt: bool| {
        if let Some(existing) = out.iter_mut().find(|(k, _)| k == id) {
            if !opt {
                existing.1 = false;
            }
            return;
        }
        out.push((id.to_string(), opt));
    };

    if !req.explicit_ids.is_empty() {
        for raw in &req.explicit_ids {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                push(trimmed, false);
            }
        }
        return out;
    }

    match req.tool.as_str() {
        // Direct component requests (e.g. Settings "Download FFmpeg", "Download RIFE", "Add CUDA")
        "ffmpeg" | "ytdlp" | "deno" | "rife" | "whisper_cpu" | "whisper_cuda" | "ort" => {
            push(&req.tool, false);
        }

        // Pure-Rust tools (never require external downloads)
        "images" | "exif" | "dedupe" | "qr" => {}

        // Video Download: yt-dlp + FFmpeg (for 1080p/4K merging & MP3) + optional Deno on YouTube
        "download" => {
            push("ytdlp", false);
            push("ffmpeg", false);
            if req.is_youtube {
                push("deno", true);
            }
        }
        "download_meta" => {
            push("ytdlp", false);
            if req.is_youtube {
                push("deno", true);
            }
        }

        // Classic media tools
        "convert" | "cut" | "speed" | "vertical" | "gif" | "normalize" => {
            push("ffmpeg", false);
        }
        // Image compression & image LUT export are 100% pure Rust!
        "compress" | "lut" => {
            if req.is_video || !req.is_image {
                push("ffmpeg", false);
            }
        }

        // FPS Booster
        "interpolate" => {
            push("ffmpeg", false);
            if req.engine.is_empty() || req.engine == "rife" {
                push("rife", false);
            }
        }

        // Offline AI Subtitles (whisper.cpp CLI + selected GGML model + FFmpeg)
        "subtitles" => {
            push("ffmpeg", false);
            // Any whisper-cli (CUDA or CPU) satisfies transcription; if neither exists, offer compact CPU (~4 MB).
            push("whisper_cpu", false);
            let mid = match req.model.as_str() {
                "whisper_base" | "whisper_small" | "whisper_medium" | "whisper_turbo" => req.model.as_str(),
                _ => "whisper_small",
            };
            push(mid, false);
        }
        "caption_preview" => {
            push("ffmpeg", false);
        }

        // Real-ESRGAN AI Upscaler
        "upscale" => {
            if req.is_video {
                push("ffmpeg", false);
            }
            push("ort", false);
            let mid = match req.model.as_str() {
                "up_anime_video" => "up_anime_video",
                "up_span2" => "up_span2",
                "up_x2plus" => "up_x2plus",
                "up_x4plus" => "up_x4plus",
                "up_anime_6b" => "up_anime_6b",
                _ => "up_general",
            };
            push(mid, false);
            if mid == "up_general" {
                let d = req
                    .denoise
                    .map(|v| v.clamp(0.0, 1.0))
                    .unwrap_or_else(|| preset_denoise_val(&req.preset));
                if d < 0.999 {
                    push("up_general_wdn", false);
                }
            }
        }

        // UVR Stem Splitter / Vocal Remover
        "vocals" => {
            push("ffmpeg", false);
            push("ort", false);
            if req.stems == "4" {
                push("vocals", false);
                push("drums", false);
                push("bass", false);
            } else {
                let mid = if req.model == "instrumental" { "instrumental" } else { "vocals" };
                push(mid, false);
            }
        }

        // Voice Enhance (DeepFilterNet 3 and/or UVR De-Reverb HQ)
        "enhance" => {
            push("ffmpeg", false);
            let mode = match req.clean_mode.as_str() {
                "dereverb" => "dereverb",
                "both" | "studio" => "studio",
                _ => "denoise",
            };
            if matches!(mode, "dereverb" | "studio") {
                push("ort", false);
                push("reverb", false);
            }
            if matches!(mode, "denoise" | "studio") {
                push("deepfilter", false);
            }
        }

        // AI Background Remover (chroma key on photos is 100% pure Rust!)
        "bgremove" => {
            if req.is_video {
                push("ffmpeg", false);
            }
            let is_chroma = matches!(req.method.as_str(), "green" | "blue" | "custom");
            if !is_chroma {
                push("ort", false);
                let mid = if req.is_video {
                    match req.model.as_str() {
                        "modnet" => "modnet",
                        "isnet" => "isnet",
                        _ => "rvm",
                    }
                } else {
                    match req.model.as_str() {
                        "birefnet" => "birefnet",
                        "modnet" => "modnet",
                        "silueta" => "silueta",
                        _ => "isnet",
                    }
                };
                push(mid, false);
            }
        }

        // LaMa Magic Eraser (pure Rust image I/O — no FFmpeg needed!)
        "erase" => {
            push("ort", false);
            push("lama", false);
        }

        other => {
            if MODEL_SPECS.iter().any(|m| m.id == other) {
                push(other, false);
            }
        }
    }

    out
}

#[cfg(target_os = "windows")]
fn with_cuda_runtime(mut ids: Vec<(String, bool)>, req: &DepCheckRequest, cuda_installed: bool) -> Vec<(String, bool)> {
    let requested = ids.iter().any(|(id, _)| id == "whisper_cuda");
    let auto = req.tool == "subtitles" && req.use_gpu && cuda_installed && req.explicit_ids.is_empty();
    if (requested || auto) && !ids.iter().any(|(id, _)| id == "whisper_cublas") {
        ids.push(("whisper_cublas".into(), !requested));
    }
    ids
}

/// Return only the components that are NOT yet installed locally for the given request
/// (or all requested components when `req.force` is true, e.g. explicit `Update yt-dlp`).
pub fn check_missing_deps(req: &DepCheckRequest, custom_ff: &str) -> Vec<MissingComponent> {
    let ids = required_ids_for(req);
    #[cfg(target_os = "windows")]
    let ids = with_cuda_runtime(ids, req, req.tool == "subtitles" && req.use_gpu && is_component_installed("whisper_cuda", custom_ff));
    ids.into_iter()
        .filter(|(id, _)| req.force || !is_component_installed(id, custom_ff))
        .filter_map(|(id, opt)| describe_component(&id, opt))
        .collect()
}

// ========================================================================= Minimal ZIP Entry Filters

fn is_safe_zip_path(raw: &str) -> bool {
    let norm = raw.replace('\\', "/");
    if norm.is_empty() || norm.starts_with('/') || norm.contains(':') {
        return false;
    }
    norm.split('/').all(|seg| seg != "..")
}

/// Map a ZIP entry name to a safe relative destination path inside `<target_dir>`,
/// returning `None` for any file we want to skip (docs, ffplay, unused RIFE models, unrelated DLLs).
pub fn filter_zip_entry(kind: &str, raw_name: &str) -> Option<PathBuf> {
    if raw_name.ends_with('/') || raw_name.ends_with('\\') || !is_safe_zip_path(raw_name) {
        return None;
    }
    let norm = raw_name.replace('\\', "/");
    let lower = norm.to_ascii_lowercase();
    let base = norm.rsplit('/').next().unwrap_or("");
    let base_lower = base.to_ascii_lowercase();
    if base.is_empty() {
        return None;
    }

    match kind {
        #[cfg(target_os = "windows")]
        "whisper_cublas" | "cublas64_11.dll" | "cublasLt64_11.dll" => crate::cublas::zip_entry(kind, &norm),
        "ffmpeg" => {
            if matches!(base_lower.as_str(), "ffmpeg.exe" | "ffprobe.exe") {
                Some(PathBuf::from(base_lower))
            } else {
                None
            }
        }
        "deno" => {
            if matches!(base_lower.as_str(), "deno.exe" | "deno") {
                Some(PathBuf::from(base_lower))
            } else {
                None
            }
        }
        "rife" => {
            // Strip top-level archive folder (e.g. "rife-ncnn-vulkan-20221029-windows/")
            let rel = norm.split_once('/').map(|(_, rest)| rest).unwrap_or(&norm);
            let rel_lower = rel.to_ascii_lowercase();
            if matches!(
                rel_lower.as_str(),
                "rife-ncnn-vulkan.exe" | "rife-ncnn-vulkan" | "vcomp140.dll" | "license"
            ) {
                return Some(PathBuf::from(rel));
            }
            if rel_lower.starts_with("rife-v4.6/") || rel_lower.starts_with("rife-v4/") {
                // Keep exact subdir + filename (no nested unexpected paths)
                let parts: Vec<&str> = rel.split('/').collect();
                if parts.len() == 2 && !parts[1].is_empty() {
                    return Some(PathBuf::from(parts[0]).join(parts[1]));
                }
            }
            None
        }
        "whisper_cpu" | "whisper_cuda" => {
            if base_lower == "whisper-cli.exe" {
                return Some(PathBuf::from("whisper-cli.exe"));
            }
            if base_lower.ends_with(".dll") && !WHISPER_SKIP_DLLS.contains(&base_lower.as_str()) {
                return Some(PathBuf::from(base));
            }
            None
        }
        "ort_pkg" => {
            let is_x64 = lower.contains("win-x64") || lower.contains("x64-win");
            if is_x64 && matches!(base_lower.as_str(), "onnxruntime.dll" | "onnxruntime_providers_shared.dll") {
                Some(PathBuf::from(base_lower))
            } else {
                None
            }
        }
        "dml_pkg" => {
            let is_x64 = lower.contains("win-x64") || lower.contains("x64-win");
            if is_x64 && base_lower == "directml.dll" {
                Some(PathBuf::from("DirectML.dll"))
            } else {
                None
            }
        }
        _ => None,
    }
}

// ========================================================================= HTTP Range Partial ZIP Reader

#[derive(Debug, Clone)]
struct RangeProbe {
    final_url: String,
    total_len: u64,
}

fn parse_content_range_total(headers: &str) -> Option<u64> {
    let mut found: Option<u64> = None;
    for line in headers.lines() {
        let low = line.trim().to_ascii_lowercase();
        if let Some(rest) = low.strip_prefix("content-range:") {
            // e.g. "bytes 0-0/452345678"
            if let Some((_, total_s)) = rest.trim().rsplit_once('/') {
                if let Ok(n) = total_s.trim().parse::<u64>() {
                    if n > 22 {
                        found = Some(n);
                    }
                }
            }
        }
    }
    found
}

fn probe_http_range(url: &str) -> Option<RangeProbe> {
    let mut cmd = StdCommand::new(curl_bin());
    let sink = if cfg!(target_os = "windows") { "NUL" } else { "/dev/null" };
    cmd.args([
        "-sSL",
        "--max-time", "20",
        "--connect-timeout", "12",
        "-A", "AmaraSuite/4.0",
        "-r", "0-0",
        "-D", "-",
        "-o", sink,
        "-w", "\n__AMARA_FINAL_URL__:%{url_effective}\n__AMARA_HTTP_CODE__:%{http_code}\n",
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut http_code = 0u16;
    let mut final_url = url.to_string();
    for line in text.lines() {
        if let Some(u) = line.strip_prefix("__AMARA_FINAL_URL__:") {
            let trimmed = u.trim();
            if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                final_url = trimmed.to_string();
            }
        } else if let Some(c) = line.strip_prefix("__AMARA_HTTP_CODE__:") {
            http_code = c.trim().parse::<u16>().unwrap_or(0);
        }
    }
    if http_code != 206 {
        return None;
    }
    let total_len = parse_content_range_total(&text)?;
    Some(RangeProbe { final_url, total_len })
}

struct RangeProgressState {
    app: AppHandle,
    job_id: String,
    comp_id: String,
    stage: String,
    expected_bytes: u64,
    fetched_bytes: u64,
    base_pct: f64,
    span_pct: f64,
    started: Instant,
    last_emit: Instant,
}

impl RangeProgressState {
    fn add_bytes(&mut self, n: u64, force_emit: bool) {
        self.fetched_bytes = self.fetched_bytes.saturating_add(n);
        if !force_emit && self.last_emit.elapsed() < Duration::from_millis(120) {
            return;
        }
        self.last_emit = Instant::now();
        let denom = self.expected_bytes.max(self.fetched_bytes).max(1) as f64;
        let frac = (self.fetched_bytes as f64 / denom).clamp(0.0, 0.99);
        let pct = (self.base_pct + frac * self.span_pct).clamp(0.0, 99.0);
        let elapsed = self.started.elapsed().as_secs_f64().max(0.05);
        emit_install(
            &self.app,
            InstallProgressEvent {
                job_id: self.job_id.clone(),
                id: self.comp_id.clone(),
                pct,
                got_bytes: self.fetched_bytes,
                total_bytes: self.expected_bytes.max(self.fetched_bytes),
                speed: format_speed(self.fetched_bytes as f64 / elapsed),
                stage: self.stage.clone(),
            },
        );
    }
}

/// Seeking reader backed by HTTP `Range: bytes=start-end` requests via `curl.exe`.
/// Keeps a 2 MB sliding cache so sequential ZIP entry reads only make a handful of requests.
struct HttpRangeReader {
    orig_url: String,
    active_url: String,
    total_len: u64,
    pos: u64,
    buf_start: u64,
    buf: Vec<u8>,
    chunk_size: u64,
    cancel: Arc<AtomicBool>,
    progress: Option<Arc<std::sync::Mutex<RangeProgressState>>>,
}

impl HttpRangeReader {
    fn new(
        orig_url: String,
        probe: RangeProbe,
        cancel: Arc<AtomicBool>,
        progress: Option<Arc<std::sync::Mutex<RangeProgressState>>>,
    ) -> Self {
        Self {
            orig_url,
            active_url: probe.final_url,
            total_len: probe.total_len,
            pos: 0,
            buf_start: 0,
            buf: Vec::new(),
            chunk_size: 2 * 1024 * 1024, // 2 MB chunks for fast throughput + responsive cancel
            cancel,
            progress,
        }
    }

    fn fetch_range(&mut self, start: u64, end_inclusive: u64) -> io::Result<Vec<u8>> {
        let range_arg = format!("{start}-{end_inclusive}");
        let mut last_err = String::new();
        for attempt in 0..3u32 {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "CANCELLED"));
            }
            let target_url = if attempt == 0 {
                self.active_url.as_str()
            } else {
                // Re-follow original URL in case a CDN presigned redirect expired
                self.orig_url.as_str()
            };
            let mut cmd = StdCommand::new(curl_bin());
            cmd.args([
                "-sSL",
                "--fail",
                "--connect-timeout", "15",
                "--max-time", "90",
                "-A", "AmaraSuite/4.0",
                "-r", &range_arg,
                target_url,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);

            match cmd.spawn() {
                Ok(mut child) => {
                    let mut stdout = child.stdout.take().ok_or_else(|| io::Error::other("curl stdout"))?;
                    let mut data = Vec::with_capacity((end_inclusive - start + 1) as usize);
                    let mut tmp = [0u8; 65536];
                    let mut read_err: Option<String> = None;
                    loop {
                        if self.cancel.load(Ordering::Relaxed) {
                            let _ = child.kill();
                            let _ = child.wait();
                            return Err(io::Error::new(io::ErrorKind::Interrupted, "CANCELLED"));
                        }
                        match stdout.read(&mut tmp) {
                            Ok(0) => break,
                            Ok(n) => {
                                data.extend_from_slice(&tmp[..n]);
                                if let Some(ref prog) = self.progress {
                                    if let Ok(mut st) = prog.lock() {
                                        st.add_bytes(n as u64, false);
                                    }
                                }
                            }
                            Err(e) => {
                                read_err = Some(e.to_string());
                                break;
                            }
                        }
                    }
                    let status = child.wait()?;
                    let expected = (end_inclusive - start + 1) as usize;
                    if read_err.is_none() && status.success() && data.len() == expected {
                        if attempt > 0 {
                            self.active_url = self.orig_url.clone();
                        }
                        return Ok(data);
                    }
                    last_err = match read_err {
                        Some(re) => format!("stdout read error: {re}"),
                        None => format!(
                            "curl exit {:?} (got {} / {} bytes)",
                            status.code(),
                            data.len(),
                            expected
                        ),
                    };
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
            if attempt < 2 {
                std::thread::sleep(Duration::from_millis(450 * (attempt as u64 + 1)));
            }
        }
        Err(io::Error::other(format!("HTTP Range fetch failed ({range_arg}): {last_err}")))
    }

    fn ensure_buffered(&mut self) -> io::Result<()> {
        if self.pos >= self.total_len {
            return Ok(());
        }
        let buf_end = self.buf_start.saturating_add(self.buf.len() as u64);
        if self.pos >= self.buf_start && self.pos < buf_end {
            return Ok(());
        }
        // When `zip` scans the EOCD / Central Directory near the tail of the archive,
        // fetch the last 128 KB once so backward seeks hit RAM instead of issuing extra requests.
        let tail_win = 128 * 1024u64;
        let (start, end) = if self.buf.is_empty() && self.total_len.saturating_sub(self.pos) <= tail_win {
            let s = self.total_len.saturating_sub(tail_win);
            (s, self.total_len - 1)
        } else {
            let s = self.pos;
            let e = s.saturating_add(self.chunk_size).min(self.total_len) - 1;
            (s, e)
        };
        let data = self.fetch_range(start, end)?;
        self.buf_start = start;
        self.buf = data;
        Ok(())
    }
}

impl Read for HttpRangeReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.total_len || out.is_empty() {
            return Ok(0);
        }
        self.ensure_buffered()?;
        let off = (self.pos - self.buf_start) as usize;
        let avail = self.buf.len().saturating_sub(off);
        if avail == 0 {
            return Ok(0);
        }
        let n = avail.min(out.len());
        out[..n].copy_from_slice(&self.buf[off..off + n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for HttpRangeReader {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let next: i128 = match style {
            SeekFrom::Start(p) => p as i128,
            SeekFrom::End(off) => self.total_len as i128 + off as i128,
            SeekFrom::Current(off) => self.pos as i128 + off as i128,
        };
        if next < 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "seek before start"));
        }
        self.pos = (next as u64).min(self.total_len);
        Ok(self.pos)
    }
}

// ========================================================================= Staging & Extraction Helpers

fn make_staging_dir(target_dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(target_dir).map_err(|e| format!("Cannot create {}: {e}", target_dir.display()))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let stage = target_dir.join(format!(".amara_stage_{}_{}", std::process::id(), stamp));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    Ok(stage)
}

fn commit_staged_files(stage_dir: &Path, target_dir: &Path, rel_paths: &[PathBuf]) -> Result<(), String> {
    for rel in rel_paths {
        let src = stage_dir.join(rel);
        let dst = target_dir.join(rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if dst.exists() {
            let _ = fs::remove_file(&dst);
        }
        fs::rename(&src, &dst).map_err(|e| format!("Failed to install {}: {e}", dst.display()))?;
    }
    let _ = fs::remove_dir_all(stage_dir);
    Ok(())
}

fn copy_with_cancel<R: Read, W: io::Write>(
    src: &mut R,
    dst: &mut W,
    cancel: &Arc<AtomicBool>,
) -> Result<u64, String> {
    let mut buf = vec![0u8; 128 * 1024];
    let mut total = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("CANCELLED".into());
        }
        let n = src.read(&mut buf).map_err(|e| {
            if e.kind() == io::ErrorKind::Interrupted {
                "CANCELLED".to_string()
            } else {
                e.to_string()
            }
        })?;
        if n == 0 {
            return Ok(total);
        }
        dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        total += n as u64;
    }
}

/// Stream a direct file using `curl.exe -C -` with live byte count, %, and MB/s speed.
async fn curl_download_file(
    app: &AppHandle,
    job_id: &str,
    comp_id: &str,
    url: &str,
    dest_part: &Path,
    expected_bytes: u64,
    base_pct: f64,
    span_pct: f64,
    stage: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<u64, String> {
    if let Some(parent) = dest_part.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let initial_len = fs::metadata(dest_part).map(|m| m.len()).unwrap_or(0);
    emit_install(
        app,
        InstallProgressEvent {
            job_id: job_id.to_string(),
            id: comp_id.to_string(),
            pct: base_pct,
            got_bytes: initial_len,
            total_bytes: expected_bytes,
            speed: String::new(),
            stage: stage.to_string(),
        },
    );

    let mut cmd = AsyncCommand::new(curl_bin());
    cmd.args(crate::ai_engine::download_range_args(comp_id));
    cmd.args([
        "-sS", "-L", "--fail", "--retry", "3",
        "--connect-timeout", "15",
        "-A", "AmaraSuite/4.0",
        "-o", &clean_win_path(dest_part),
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start curl: {e}"))?;
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err("CANCELLED".into());
        }
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() {
                return Err(format!("Download failed (curl exit {:?}).", status.code()));
            }
            let final_len = fs::metadata(dest_part).map(|m| m.len()).unwrap_or(0);
            emit_install(
                app,
                InstallProgressEvent {
                    job_id: job_id.to_string(),
                    id: comp_id.to_string(),
                    pct: (base_pct + span_pct).min(99.0),
                    got_bytes: final_len,
                    total_bytes: expected_bytes.max(final_len),
                    speed: String::new(),
                    stage: stage.to_string(),
                },
            );
            return Ok(final_len);
        }
        if let Ok(meta) = fs::metadata(dest_part) {
            let got = meta.len();
            let delta = got.saturating_sub(initial_len) as f64;
            let elapsed = started.elapsed().as_secs_f64().max(0.1);
            let denom = expected_bytes.max(got).max(1) as f64;
            let frac = (got as f64 / denom).clamp(0.0, 0.99);
            emit_install(
                app,
                InstallProgressEvent {
                    job_id: job_id.to_string(),
                    id: comp_id.to_string(),
                    pct: (base_pct + frac * span_pct).min(99.0),
                    got_bytes: got,
                    total_bytes: expected_bytes.max(got),
                    speed: format_speed(delta / elapsed),
                    stage: stage.to_string(),
                },
            );
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
    }
}

/// Extract only `filter_zip_entry(filter_kind, name)` entries from a local ZIP into `target_dir` atomically.
fn extract_filtered_local_zip(
    zip_path: &Path,
    target_dir: &Path,
    filter_kind: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<usize, String> {
    let f = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(BufReader::new(f))
        .map_err(|e| format!("Invalid ZIP archive: {e}"))?;
    let stage = make_staging_dir(target_dir)?;
    let mut staged: Vec<PathBuf> = Vec::new();
    let res: Result<(), String> = (|| {
        for i in 0..archive.len() {
            if cancel.load(Ordering::Relaxed) {
                return Err("CANCELLED".into());
            }
            let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
            let Some(rel) = entry.name().ok().and_then(|n| filter_zip_entry(filter_kind, &n)) else {
                continue;
            };
            let out_p = stage.join(&rel);
            if let Some(parent) = out_p.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let mut out = fs::File::create(&out_p).map_err(|e| e.to_string())?;
            copy_with_cancel(&mut entry, &mut out, cancel)?;
            staged.push(rel);
        }
        Ok(())
    })();
    if let Err(e) = res {
        let _ = fs::remove_dir_all(&stage);
        return Err(e);
    }
    if staged.is_empty() {
        let _ = fs::remove_dir_all(&stage);
        return Err("Archive did not contain expected files.".into());
    }
    commit_staged_files(&stage, target_dir, &staged)?;
    Ok(staged.len())
}

/// Download & extract ONLY selected entries via HTTP Range (with automatic fallback to full ZIP stream).
async fn install_zip_minimal(
    app: &AppHandle,
    job_id: &str,
    comp_id: &str,
    filter_kind: &str,
    url: &str,
    target_dir: &Path,
    approx_range_bytes: u64,
    base_pct: f64,
    span_pct: f64,
    label: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<usize, String> {
    emit_install(
        app,
        InstallProgressEvent {
            job_id: job_id.to_string(),
            id: comp_id.to_string(),
            pct: base_pct,
            got_bytes: 0,
            total_bytes: approx_range_bytes,
            speed: String::new(),
            stage: format!("Connecting ({label})…"),
        },
    );

    let url_s = url.to_string();
    let probe = tokio::task::spawn_blocking(move || probe_http_range(&url_s))
        .await
        .ok()
        .flatten();

    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }

    if let Some(p) = probe {
        let app_c = app.clone();
        let jid_c = job_id.to_string();
        let cid_c = comp_id.to_string();
        let fk_c = filter_kind.to_string();
        let url_c = url.to_string();
        let dir_c = target_dir.to_path_buf();
        let lbl_c = label.to_string();
        let cancel_c = cancel.clone();

        let range_res = tokio::task::spawn_blocking(move || -> Result<usize, String> {
            let prog = Arc::new(std::sync::Mutex::new(RangeProgressState {
                app: app_c,
                job_id: jid_c,
                comp_id: cid_c,
                stage: format!("Reading archive index ({lbl_c})…"),
                expected_bytes: approx_range_bytes,
                fetched_bytes: 0,
                base_pct,
                span_pct,
                started: Instant::now(),
                last_emit: Instant::now() - Duration::from_secs(1),
            }));
            let reader = HttpRangeReader::new(url_c, p, cancel_c.clone(), Some(prog.clone()));
            let mut archive = zip::ZipArchive::new(BufReader::with_capacity(256 * 1024, reader))
                .map_err(|e| format!("Range ZIP open failed: {e}"))?;

            // Collect selected indices & compute exact compressed download bytes
            let mut picks: Vec<(usize, PathBuf, u64)> = Vec::new();
            for i in 0..archive.len() {
                let raw = archive.by_index_raw(i).map_err(|e| e.to_string())?;
                if let Some(rel) = raw.name().ok().and_then(|n| filter_zip_entry(&fk_c, &n)) {
                    picks.push((i, rel, raw.compressed_size()));
                }
            }
            if picks.is_empty() {
                return Err("Archive index had no matching files.".into());
            }
            let exact_compressed: u64 = picks.iter().map(|(_, _, sz)| *sz).sum();
            if let Ok(mut st) = prog.lock() {
                st.expected_bytes = exact_compressed.max(1);
                st.fetched_bytes = 0;
                st.started = Instant::now();
                st.stage = format!("Downloading {} file(s)…", picks.len());
                st.add_bytes(0, true);
            }

            let stage_dir = make_staging_dir(&dir_c)?;
            let mut staged: Vec<PathBuf> = Vec::new();
            let total_picks = picks.len();
            let res: Result<(), String> = (|| {
                for (pos, (idx, rel, _)) in picks.into_iter().enumerate() {
                    if cancel_c.load(Ordering::Relaxed) {
                        return Err("CANCELLED".into());
                    }
                    if let Ok(mut st) = prog.lock() {
                        let fname = rel.file_name().and_then(|s| s.to_str()).unwrap_or("");
                        st.stage = format!("{}/{total_picks} · {fname}", pos + 1);
                    }
                    let mut entry = archive.by_index(idx).map_err(|e| e.to_string())?;
                    let out_p = stage_dir.join(&rel);
                    if let Some(parent) = out_p.parent() {
                        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                    }
                    let mut out = fs::File::create(&out_p).map_err(|e| e.to_string())?;
                    copy_with_cancel(&mut entry, &mut out, &cancel_c)?;
                    staged.push(rel);
                }
                Ok(())
            })();
            if let Err(e) = res {
                let _ = fs::remove_dir_all(&stage_dir);
                return Err(e);
            }
            commit_staged_files(&stage_dir, &dir_c, &staged)?;
            Ok(staged.len())
        })
        .await
        .map_err(|e| e.to_string())?;

        match range_res {
            Ok(count) => return Ok(count),
            Err(e) if e == "CANCELLED" => return Err(e),
            Err(_) => {
                // Graceful fallback to full archive stream if proxy/CDN rejected Range mid-flight
            }
        }
    }

    // Fallback: stream complete ZIP to temp `.part` file, extract only selected entries, delete archive
    fs::create_dir_all(target_dir).map_err(|e| e.to_string())?;
    let tmp_zip = target_dir.join(format!(".amara_dl_{filter_kind}.zip.part"));
    let dl_span = span_pct * 0.85;
    let dl_res = curl_download_file(
        app,
        job_id,
        comp_id,
        url,
        &tmp_zip,
        approx_range_bytes,
        base_pct,
        dl_span,
        &format!("Downloading {label}…"),
        cancel,
    )
    .await;
    if let Err(e) = dl_res {
        if e != "CANCELLED" {
            let _ = fs::remove_file(&tmp_zip);
        }
        return Err(e);
    }

    emit_install(
        app,
        InstallProgressEvent {
            job_id: job_id.to_string(),
            id: comp_id.to_string(),
            pct: (base_pct + dl_span).min(97.0),
            got_bytes: 0,
            total_bytes: 0,
            speed: String::new(),
            stage: format!("Extracting minimal files ({label})…"),
        },
    );

    let tz_c = tmp_zip.clone();
    let dir_c = target_dir.to_path_buf();
    let fk_c = filter_kind.to_string();
    let cancel_c = cancel.clone();
    let extracted = tokio::task::spawn_blocking(move || {
        extract_filtered_local_zip(&tz_c, &dir_c, &fk_c, &cancel_c)
    })
    .await
    .map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&tmp_zip);
    extracted
}

// ========================================================================= Public Install Entrypoint

/// Install (or force-update when `force == true`) a SINGLE user-approved component into
/// `%APPDATA%\AmaraSuite\...` with live `"install-progress"` events.
pub async fn install_component(
    app: AppHandle,
    job_id: String,
    comp_id: String,
    custom_ff: String,
    force: bool,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    if !force && is_component_installed(&comp_id, &custom_ff) {
        emit_install(
            &app,
            InstallProgressEvent {
                job_id,
                id: comp_id.clone(),
                pct: 100.0,
                got_bytes: 0,
                total_bytes: 0,
                speed: String::new(),
                stage: "Already installed".into(),
            },
        );
        return Ok(comp_id);
    }

    let root = data_dir();
    let installed_path: PathBuf = match comp_id.as_str() {
        "ffmpeg" => {
            #[cfg(not(target_os = "windows"))]
            {
                return Err("Install FFmpeg via your Linux package manager (e.g. sudo apt install ffmpeg / sudo pacman -S ffmpeg / sudo dnf install ffmpeg), or pick a custom ffmpeg binary in Settings.".into());
            }
            #[cfg(target_os = "windows")]
            {
                let dir = root.join("ffmpeg");
                install_zip_minimal(
                    &app, &job_id, "ffmpeg", "ffmpeg", FFMPEG_URL, &dir,
                    FFMPEG_APPROX_RANGE_BYTES, 0.0, 99.0, "FFmpeg 8.0.1", &cancel,
                )
                .await?;
                let exe = dir.join("ffmpeg.exe");
                if !exe.is_file() || !dir.join("ffprobe.exe").is_file() {
                    return Err("FFmpeg extraction did not produce ffmpeg.exe and ffprobe.exe.".into());
                }
                exe
            }
        }

        "ytdlp" => {
            let dir = root.join("bin");
            let bin_name = if cfg!(target_os = "windows") { "yt-dlp.exe" } else { "yt-dlp" };
            let dest = dir.join(bin_name);
            // The latest URL is mutable. Never append old bytes or remove a working
            // installation until the complete replacement matches the release digest.
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let stage = tempfile::tempdir_in(&dir).map_err(|e| e.to_string())?;
            let part = stage.path().join(bin_name);
            let sums = stage.path().join("SHA2-256SUMS");
            curl_download_file(
                &app, &job_id, "ytdlp", YTDLP_URL, &part,
                YTDLP_APPROX_BYTES, 0.0, 94.0, &format!("Downloading {bin_name}…"), &cancel,
            ).await?;
            let sums_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS";
            curl_download_file(&app, &job_id, "ytdlp", sums_url, &sums,
                0, 94.0, 5.0, "Verifying yt-dlp…", &cancel).await?;
            let manifest = fs::read_to_string(sums).map_err(|e| e.to_string())?;
            let filename = YTDLP_URL.rsplit('/').next().unwrap_or_default();
            let digest = manifest.lines().find_map(|line| {
                let mut fields = line.split_whitespace();
                let hash = fields.next()?;
                (fields.next()? == filename).then_some(hash)
            }).ok_or("Missing yt-dlp checksum")?;
            if !verify_sha256(&part, digest)? {
                return Err("yt-dlp checksum mismatch. Please retry the update.".into());
            }
            if cancel.load(Ordering::Relaxed) { return Err("CANCELLED".into()); }
            make_executable(&part);
            fs::rename(&part, &dest).map_err(|e| e.to_string())?;
            dest
        }

        "deno" => {
            let dir = root.join("deno");
            let bin_name = if cfg!(target_os = "windows") { "deno.exe" } else { "deno" };
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let part = dir.join("deno-2.9.8.zip.part");
            curl_download_file(
                &app, &job_id, "deno", DENO_URL, &part,
                DENO_ZIP_BYTES, 0.0, 88.0, "Downloading Deno 2.9.8…", &cancel,
            )
            .await?;
            emit_install(
                &app,
                InstallProgressEvent {
                    job_id: job_id.clone(),
                    id: "deno".into(),
                    pct: 90.0,
                    got_bytes: DENO_ZIP_BYTES,
                    total_bytes: DENO_ZIP_BYTES,
                    speed: String::new(),
                    stage: "Verifying SHA-256…".into(),
                },
            );
            let p_c = part.clone();
            let ok = tokio::task::spawn_blocking(move || verify_sha256(&p_c, DENO_ZIP_SHA256))
                .await
                .map_err(|e| e.to_string())??;
            if !ok {
                let _ = fs::remove_file(&part);
                return Err("SHA-256 mismatch for Deno 2.9.8 — corrupt download removed.".into());
            }
            emit_install(
                &app,
                InstallProgressEvent {
                    job_id: job_id.clone(),
                    id: "deno".into(),
                    pct: 95.0,
                    got_bytes: DENO_ZIP_BYTES,
                    total_bytes: DENO_ZIP_BYTES,
                    speed: String::new(),
                    stage: format!("Extracting {bin_name}…"),
                },
            );
            let p_c2 = part.clone();
            let d_c = dir.clone();
            let c_c = cancel.clone();
            let ex = tokio::task::spawn_blocking(move || {
                extract_filtered_local_zip(&p_c2, &d_c, "deno", &c_c)
            })
            .await
            .map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&part);
            ex?;
            let out_bin = dir.join(bin_name);
            make_executable(&out_bin);
            out_bin
        }

        "rife" => {
            let dir = root.join("rife");
            let bin_name = if cfg!(target_os = "windows") { "rife-ncnn-vulkan.exe" } else { "rife-ncnn-vulkan" };
            install_zip_minimal(
                &app, &job_id, "rife", "rife", RIFE_URL, &dir,
                RIFE_APPROX_RANGE_BYTES, 0.0, 99.0, "RIFE Vulkan", &cancel,
            )
            .await?;
            let exe = dir.join(bin_name);
            if !exe.is_file() {
                return Err(format!("RIFE extraction did not produce {bin_name}."));
            }
            make_executable(&exe);
            exe
        }

        "whisper_cpu" => {
            #[cfg(not(target_os = "windows"))]
            {
                return Err("Install whisper-cli (whisper.cpp) via your Linux package manager or place whisper-cli inside ~/.local/share/AmaraSuite/whisper/cpu/ (or in PATH).".into());
            }
            #[cfg(target_os = "windows")]
            {
                let dir = root.join("whisper").join("cpu");
                install_zip_minimal(
                    &app, &job_id, "whisper_cpu", "whisper_cpu", WHISPER_CPU_URL, &dir,
                    WHISPER_CPU_APPROX_BYTES, 0.0, 99.0, "whisper.cpp CPU", &cancel,
                )
                .await?;
                let exe = dir.join("whisper-cli.exe");
                if !exe.is_file() {
                    return Err("whisper.cpp extraction did not produce whisper-cli.exe.".into());
                }
                exe
            }
        }

        #[cfg(target_os = "windows")]
        "whisper_cublas" => {
            let dir = crate::cublas::directory();
            let files = crate::cublas::missing(&dir);
            if !files.is_empty() {
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                let stage = tempfile::tempdir_in(&dir).map_err(|e| e.to_string())?;
                install_zip_minimal(
                    &app, &job_id, &comp_id, crate::cublas::filter_kind(&files),
                    crate::cublas::URL, stage.path(), files.iter().map(|lib| lib.compressed).sum(),
                    0.0, 96.0, "NVIDIA cuBLAS", &cancel,
                ).await?;
                let dest = dir.clone();
                let flag = cancel.clone();
                tokio::task::spawn_blocking(move || {
                    crate::cublas::publish(stage.path(), &dest, &files, &flag)
                }).await.map_err(|e| e.to_string())??;
            }
            dir
        }

        "whisper_cuda" => {
            #[cfg(not(target_os = "windows"))]
            {
                return Err("On Linux, install CUDA-enabled whisper-cli from your distro or build whisper.cpp with -DGGML_CUDA=1 and place whisper-cli in PATH.".into());
            }
            #[cfg(target_os = "windows")]
            {
                let dir = root.join("whisper").join("cuda");
                install_zip_minimal(
                    &app, &job_id, "whisper_cuda", "whisper_cuda", WHISPER_CUDA_URL, &dir,
                    WHISPER_CUDA_APPROX_BYTES, 0.0, 99.0, "whisper.cpp CUDA 11.8", &cancel,
                )
                .await?;
                let exe = dir.join("whisper-cli.exe");
                if !exe.is_file() {
                    return Err("whisper.cpp CUDA extraction did not produce whisper-cli.exe.".into());
                }
                exe
            }
        }

        "ort" => {
            #[cfg(not(target_os = "windows"))]
            {
                let dir = root.join("ort");
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                let part = dir.join("onnxruntime-linux-x64-1.24.4.tgz.part");
                curl_download_file(
                    &app, &job_id, "ort", ORT_LINUX_URL, &part,
                    ORT_LINUX_TGZ_BYTES, 0.0, 84.0, "Downloading ONNX Runtime 1.24.4…", &cancel,
                )
                .await?;
                emit_install(
                    &app,
                    InstallProgressEvent {
                        job_id: job_id.clone(),
                        id: "ort".into(),
                        pct: 88.0,
                        got_bytes: ORT_LINUX_TGZ_BYTES,
                        total_bytes: ORT_LINUX_TGZ_BYTES,
                        speed: String::new(),
                        stage: "Verifying SHA-256…".into(),
                    },
                );
                let p_c = part.clone();
                let ok = tokio::task::spawn_blocking(move || verify_sha256(&p_c, ORT_LINUX_TGZ_SHA256))
                    .await
                    .map_err(|e| e.to_string())??;
                if !ok {
                    let _ = fs::remove_file(&part);
                    return Err("SHA-256 mismatch for ONNX Runtime Linux archive — corrupt download removed.".into());
                }
                emit_install(
                    &app,
                    InstallProgressEvent {
                        job_id: job_id.clone(),
                        id: "ort".into(),
                        pct: 93.0,
                        got_bytes: ORT_LINUX_TGZ_BYTES,
                        total_bytes: ORT_LINUX_TGZ_BYTES,
                        speed: String::new(),
                        stage: "Extracting libonnxruntime.so…".into(),
                    },
                );
                let stage = make_staging_dir(&dir)?;
                let st = StdCommand::new("tar")
                    .args(["-xzf", &clean_win_path(&part), "-C", &clean_win_path(&stage)])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped())
                    .status()
                    .map_err(|e| format!("Failed to run tar: {e}"))?;
                let _ = fs::remove_file(&part);
                if !st.success() {
                    let _ = fs::remove_dir_all(&stage);
                    return Err(format!("tar extraction failed (exit {:?}).", st.code()));
                }
                let lib_dir = stage.join("onnxruntime-linux-x64-1.24.4").join("lib");
                let mut main_so: Option<PathBuf> = None;
                if let Ok(entries) = fs::read_dir(&lib_dir) {
                    for e in entries.flatten() {
                        let p = e.path();
                        let name = e.file_name().to_string_lossy().to_string();
                        if name.starts_with("libonnxruntime") && name.contains(".so") {
                            let dst = dir.join(&name);
                            let _ = fs::remove_file(&dst);
                            if let Ok(real) = fs::canonicalize(&p) {
                                let _ = fs::copy(&real, &dst);
                                if name == "libonnxruntime.so" || main_so.is_none() {
                                    main_so = Some(dst);
                                }
                            }
                        }
                    }
                }
                let _ = fs::remove_dir_all(&stage);
                let target_so = dir.join("libonnxruntime.so");
                if !target_so.is_file() {
                    if let Some(ref found) = main_so {
                        let _ = fs::copy(found, &target_so);
                    }
                }
                if !target_so.is_file() {
                    return Err("ONNX Runtime archive did not contain libonnxruntime.so.".into());
                }
                target_so
            }
            #[cfg(target_os = "windows")]
            {
                let dir = root.join("ort");
                install_zip_minimal(
                    &app, &job_id, "ort", "ort_pkg", ORT_NUGET_URL, &dir,
                    31_000_000, 0.0, 74.0, "ONNX Runtime 1.24.4", &cancel,
                )
                .await?;
                if !dir.join("onnxruntime.dll").is_file() {
                    return Err("NuGet package did not contain win-x64 onnxruntime.dll.".into());
                }
                // Best-effort DirectML 1.15.4 redist (newer than inbox System32 on older Win10/11)
                if !dir.join("DirectML.dll").is_file() {
                    let dml_res = install_zip_minimal(
                        &app, &job_id, "ort", "dml_pkg", DML_NUGET_URL, &dir,
                        8_800_000, 74.0, 25.0, "DirectML 1.15.4", &cancel,
                    )
                    .await;
                    if let Err(e) = dml_res {
                        if e == "CANCELLED" {
                            return Err(e);
                        }
                    }
                }
                dir.join("onnxruntime.dll")
            }
        }

        model_id => {
            let spec = MODEL_SPECS
                .iter()
                .find(|m| m.id == model_id)
                .ok_or_else(|| format!("Unknown component id: {model_id}"))?;
            let dest_dir = root.join(spec.subdir);
            fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
            let dest = dest_dir.join(spec.file);
            let part = dest_dir.join(format!("{}.part", spec.file));
            curl_download_file(
                &app, &job_id, spec.id, spec.url, &part,
                spec.size, 0.0, 92.0, &format!("Downloading {}…", spec.file), &cancel,
            )
            .await?;
            emit_install(
                &app,
                InstallProgressEvent {
                    job_id: job_id.clone(),
                    id: spec.id.to_string(),
                    pct: 95.0,
                    got_bytes: spec.size,
                    total_bytes: spec.size,
                    speed: String::new(),
                    stage: "Verifying SHA-256…".into(),
                },
            );
            let part_c = part.clone();
            let ok = tokio::task::spawn_blocking(move || crate::ai_engine::verify_model_part(&part_c, spec))
                .await
                .map_err(|e| e.to_string())??;
            if !ok {
                let _ = fs::remove_file(&part);
                return Err(format!("SHA-256 mismatch for {} — corrupt download removed.", spec.file));
            }
            if dest.exists() {
                let _ = fs::remove_file(&dest);
            }
            fs::rename(&part, &dest).map_err(|e| e.to_string())?;
            if spec.id == "deepfilter" {
                make_executable(&dest);
            }
            dest
        }
    };

    emit_install(
        &app,
        InstallProgressEvent {
            job_id,
            id: comp_id,
            pct: 100.0,
            got_bytes: 0,
            total_bytes: 0,
            speed: String::new(),
            stage: "Installed".into(),
        },
    );
    Ok(clean_win_path(&installed_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "asks the servers of the pinned programs, a few MB"]
    fn the_pinned_archives_open_and_hold_what_the_app_takes() {
        for (kind, url) in [("ffmpeg", FFMPEG_URL), ("rife", RIFE_URL), ("whisper_cpu", WHISPER_CPU_URL), ("whisper_cuda", WHISPER_CUDA_URL),
            ("ort_pkg", ORT_NUGET_URL), ("dml_pkg", DML_NUGET_URL)] {
            let cancel = Arc::new(AtomicBool::new(false));
            let probe = probe_http_range(url).expect(url);
            let reader = HttpRangeReader::new(url.into(), probe, cancel, None);
            let mut archive = zip::ZipArchive::new(BufReader::with_capacity(256 * 1024, reader)).unwrap();
            let mut picks: Vec<(u64, usize, PathBuf)> = (0..archive.len()).filter_map(|i| {
                let entry = archive.by_index_raw(i).unwrap();
                let rel = entry.name().ok().and_then(|n| filter_zip_entry(kind, &n))?;
                Some((entry.compressed_size(), i, rel))
            }).collect();
            picks.sort();
            assert!(!picks.is_empty(), "{kind}");
            // Unpacking also checks the sum that is stored in the archive.
            let mut bytes = Vec::new();
            archive.by_index(picks[0].1).unwrap().read_to_end(&mut bytes).unwrap();
            assert!(!bytes.is_empty());
            println!("{kind}: {} files, {} unpacked ({} B)", picks.len(), picks[0].2.display(), bytes.len());
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cuda_consent_paths() {
        for (tool, gpu, installed, expected) in [
            ("whisper_cuda", false, false, Some(false)),
            ("whisper_cuda", false, true, Some(false)),
            ("subtitles", true, true, Some(true)),
            ("subtitles", false, true, None),
            ("subtitles", true, false, None),
            ("convert", true, true, None),
        ] {
            let req = DepCheckRequest { tool: tool.into(), use_gpu: gpu, ..Default::default() };
            let ids = with_cuda_runtime(required_ids_for(&req), &req, installed);
            assert_eq!(ids.iter().find(|(id, _)| id == "whisper_cublas").map(|i| i.1), expected);
        }
    }

    #[test]
    fn zip_filters_keep_only_minimal_files() {
        // FFmpeg: keep ffmpeg.exe & ffprobe.exe; skip ffplay.exe, docs, presets
        assert_eq!(
            filter_zip_entry("ffmpeg", "ffmpeg-8.0.1-essentials_build/bin/ffmpeg.exe"),
            Some(PathBuf::from("ffmpeg.exe"))
        );
        assert_eq!(
            filter_zip_entry("ffmpeg", "ffmpeg-8.0.1-essentials_build/bin/ffprobe.exe"),
            Some(PathBuf::from("ffprobe.exe"))
        );
        assert_eq!(filter_zip_entry("ffmpeg", "ffmpeg-8.0.1-essentials_build/bin/ffplay.exe"), None);
        assert_eq!(filter_zip_entry("ffmpeg", "ffmpeg-8.0.1-essentials_build/doc/ffmpeg.html"), None);
        assert_eq!(filter_zip_entry("ffmpeg", "ffmpeg-8.0.1-essentials_build/presets/libvpx.ffpreset"), None);
        assert_eq!(filter_zip_entry("ffmpeg", "../evil/ffmpeg.exe"), None);

        // RIFE: keep exe, vcomp140.dll, LICENSE, rife-v4.6/*, rife-v4/*; skip ~409 MB legacy models
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/rife-ncnn-vulkan.exe"),
            Some(PathBuf::from("rife-ncnn-vulkan.exe"))
        );
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/vcomp140.dll"),
            Some(PathBuf::from("vcomp140.dll"))
        );
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/rife-v4.6/flownet.bin"),
            Some(PathBuf::from("rife-v4.6").join("flownet.bin"))
        );
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/rife-v4/flownet.param"),
            Some(PathBuf::from("rife-v4").join("flownet.param"))
        );
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/rife-UHD/flownet.bin"),
            None
        );
        assert_eq!(
            filter_zip_entry("rife", "rife-ncnn-vulkan-20221029-windows/rife-v2.3/flownet.bin"),
            None
        );

        // Whisper: keep whisper-cli.exe & core DLLs; skip llama/parakeet/sdl2/cudart32
        assert_eq!(
            filter_zip_entry("whisper_cpu", "Release/whisper-cli.exe"),
            Some(PathBuf::from("whisper-cli.exe"))
        );
        assert_eq!(
            filter_zip_entry("whisper_cpu", "Release/ggml-base.dll"),
            Some(PathBuf::from("ggml-base.dll"))
        );
        assert_eq!(filter_zip_entry("whisper_cpu", "Release/llama.dll"), None);
        assert_eq!(filter_zip_entry("whisper_cpu", "Release/SDL2.dll"), None);
        assert_eq!(filter_zip_entry("whisper_cuda", "Release/cudart32_110.dll"), None);
        assert_eq!(filter_zip_entry("whisper_cuda", "Release/main.exe"), None);

        // NuGet ORT: keep win-x64 DLLs only, skip win-x86 / win-arm64
        assert_eq!(
            filter_zip_entry("ort_pkg", "runtimes/win-x64/native/onnxruntime.dll"),
            Some(PathBuf::from("onnxruntime.dll"))
        );
        assert_eq!(
            filter_zip_entry("ort_pkg", "runtimes/win-x86/native/onnxruntime.dll"),
            None
        );
        assert_eq!(
            filter_zip_entry("dml_pkg", "bin/x64-win/DirectML.dll"),
            Some(PathBuf::from("DirectML.dll"))
        );
    }

    #[test]
    fn required_ids_distinguish_pure_rust_and_ai_modes() {
        // Pure-Rust image compress needs 0 downloads
        let img_comp = DepCheckRequest { tool: "compress".into(), is_image: true, ..Default::default() };
        assert!(required_ids_for(&img_comp).is_empty());

        // Video compress needs ffmpeg
        let vid_comp = DepCheckRequest { tool: "compress".into(), is_video: true, ..Default::default() };
        assert_eq!(required_ids_for(&vid_comp), vec![("ffmpeg".into(), false)]);

        // Image chroma bgremove is pure Rust -> 0 downloads
        let chroma = DepCheckRequest {
            tool: "bgremove".into(),
            is_image: true,
            method: "green".into(),
            ..Default::default()
        };
        assert!(required_ids_for(&chroma).is_empty());

        // Upscaler general with default preset ("natural" => denoise 0.5) needs BOTH up_general & up_general_wdn
        let up_nat = DepCheckRequest {
            tool: "upscale".into(),
            is_video: true,
            model: "up_general".into(),
            preset: "natural".into(),
            ..Default::default()
        };
        assert_eq!(
            required_ids_for(&up_nat),
            vec![
                ("ffmpeg".into(), false),
                ("ort".into(), false),
                ("up_general".into(), false),
                ("up_general_wdn".into(), false),
            ]
        );

        for model in ["up_span2", "up_x2plus"] {
            let req = DepCheckRequest {
                tool: "upscale".into(), is_image: true, model: model.into(), ..Default::default()
            };
            assert_eq!(required_ids_for(&req), vec![("ort".into(), false), (model.into(), false)]);
        }

        // Upscaler general with denoise 1.0 skips up_general_wdn
        let up_sharp = DepCheckRequest {
            tool: "upscale".into(),
            is_image: true,
            model: "up_general".into(),
            denoise: Some(1.0),
            ..Default::default()
        };
        assert_eq!(
            required_ids_for(&up_sharp),
            vec![("ort".into(), false), ("up_general".into(), false)]
        );

        // 4-stem vocals needs ffmpeg + ort + vocals + drums + bass
        let v4 = DepCheckRequest { tool: "vocals".into(), stems: "4".into(), ..Default::default() };
        assert_eq!(
            required_ids_for(&v4),
            vec![
                ("ffmpeg".into(), false),
                ("ort".into(), false),
                ("vocals".into(), false),
                ("drums".into(), false),
                ("bass".into(), false),
            ]
        );

        // Voice enhance studio mode needs ffmpeg + ort + reverb + deepfilter
        let enh = DepCheckRequest { tool: "enhance".into(), clean_mode: "studio".into(), ..Default::default() };
        assert_eq!(
            required_ids_for(&enh),
            vec![
                ("ffmpeg".into(), false),
                ("ort".into(), false),
                ("reverb".into(), false),
                ("deepfilter".into(), false),
            ]
        );

        // YouTube download includes deno as optional=true
        let yt = DepCheckRequest { tool: "download".into(), is_youtube: true, ..Default::default() };
        assert_eq!(
            required_ids_for(&yt),
            vec![("ytdlp".into(), false), ("ffmpeg".into(), false), ("deno".into(), true)]
        );
    }

    #[test]
    fn deno_sha256_and_content_range_parser_are_valid() {
        assert_eq!(DENO_ZIP_SHA256.len(), 64);
        assert!(DENO_ZIP_SHA256.chars().all(|c| c.is_ascii_hexdigit()));
        let hdr = "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-0/452345678\r\n";
        assert_eq!(parse_content_range_total(hdr), Some(452_345_678));
        assert_eq!(parse_content_range_total("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n"), None);
    }
}
