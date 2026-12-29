//! 100% Pure Rust AI / GPU Engine Manager & Tool Runners (ZERO Python!).
//! - Discovers existing models/binaries across BOTH `%APPDATA%\AmaraSuite` AND Windows Store Python `LocalCache`
//!   so zero already-downloaded models are wasted.
//! - Provides SHA-256 verified, resumable model downloads (via system `curl`).
//! - Runs **DeepFilterNet 3** (Voice Enhance), **whisper-cli** (Offline Subtitles), and
//!   **rife-ncnn-vulkan / FFmpeg minterpolate** (FPS Booster) natively.
//! - Runs ALL ONNX tensor pipelines (**Real-ESRGAN Upscaler**, **UVR Stem Splitter**, **UVR De-Reverb HQ**,
//!   **RVM/BiRefNet/IS-Net/Silueta/MODNet Background Remover**, **LaMa Magic Eraser**) directly in Rust via
//!   lazy dynamically-loaded `ort` (ONNX Runtime 1.24 + DirectML GPU / CPU fallback) — zero Python!

use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, real_ext, find_ffmpeg, probe_media};
use crate::media_jobs::{emit_log, emit_progress, run_ffmpeg_progress, MediaJobResult};
use crate::settings::data_dir;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

#[derive(Debug, Clone, Copy)]
pub struct ModelSpec {
    pub id: &'static str,
    pub tool: &'static str,
    pub subdir: &'static str,
    pub file: &'static str,
    pub url: &'static str,
    pub size: u64,
    pub sha256: &'static str,
    pub label: &'static str,
}

pub const MODEL_SPECS: &[ModelSpec] = &[
    // DeepFilterNet 3 (native Rust CLI!)
    #[cfg(target_os = "windows")]
    ModelSpec {
        id: "deepfilter", tool: "enhance", subdir: "deepfilter",
        file: "deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
        url: "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
        size: 26_912_256,
        sha256: "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915",
        label: "DeepFilterNet 3 (48 kHz voice cleanup CLI)",
    },
    #[cfg(not(target_os = "windows"))]
    ModelSpec {
        id: "deepfilter", tool: "enhance", subdir: "deepfilter",
        file: "deep-filter-0.5.6-x86_64-unknown-linux-musl",
        url: "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-unknown-linux-musl",
        size: 36_417_296,
        sha256: "70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da",
        label: "DeepFilterNet 3 (48 kHz voice cleanup CLI)",
    },
    // Whisper GGML models
    ModelSpec {
        id: "whisper_base", tool: "subtitles", subdir: "whisper/models",
        file: "ggml-base.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
        size: 147_951_465, sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
        label: "Whisper Base (fast)",
    },
    ModelSpec {
        id: "whisper_small", tool: "subtitles", subdir: "whisper/models",
        file: "ggml-small-q5_1.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        size: 190_085_487, sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
        label: "Whisper Small Q5 (balanced)",
    },
    ModelSpec {
        id: "whisper_medium", tool: "subtitles", subdir: "whisper/models",
        file: "ggml-medium-q5_0.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium-q5_0.bin",
        size: 539_212_467, sha256: "19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f",
        label: "Whisper Medium Q5 (accurate)",
    },
    ModelSpec {
        id: "whisper_turbo", tool: "subtitles", subdir: "whisper/models",
        file: "ggml-large-v3-turbo-q5_0.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
        size: 574_041_195, sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
        label: "Whisper Large-v3 Turbo Q5",
    },
    // UVR MDX-Net stems & reverb
    ModelSpec {
        id: "vocals", tool: "vocals", subdir: "ai", file: "Kim_Vocal_2.onnx",
        url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx",
        size: 66_759_214, sha256: "ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b",
        label: "UVR Kim Vocal 2 (vocals)",
    },
    ModelSpec {
        id: "instrumental", tool: "vocals", subdir: "ai", file: "UVR-MDX-NET-Inst_HQ_3.onnx",
        url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_3.onnx",
        size: 66_759_214, sha256: "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc",
        label: "UVR Inst HQ 3 (instrumental)",
    },
    ModelSpec {
        id: "drums", tool: "vocals", subdir: "ai", file: "kuielab_a_drums.onnx",
        url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/kuielab_a_drums.onnx",
        size: 29_703_204, sha256: "40f586b7091934dd6f5563f0cba8f14bad57ce88440da1098bf388ea716c2901",
        label: "KUIELab Drums stem",
    },
    ModelSpec {
        id: "bass", tool: "vocals", subdir: "ai", file: "kuielab_a_bass.onnx",
        url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/kuielab_a_bass.onnx",
        size: 29_703_204, sha256: "0c3e77b9963185b1ea6bb46a4b8924137d9370fc1ccdefec7b1b416ef550dcaa",
        label: "KUIELab Bass stem",
    },
    ModelSpec {
        id: "reverb", tool: "enhance", subdir: "ai", file: "Reverb_HQ_By_FoxJoy.onnx",
        url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Reverb_HQ_By_FoxJoy.onnx",
        size: 66_780_123, sha256: "233bb5c6aaa365e568659a0a81211746fa881f8f47f82d9e864fce1f7692db80",
        label: "UVR De-Reverb HQ",
    },
    // Background remover & video matting
    ModelSpec {
        id: "rvm", tool: "bgremove", subdir: "ai", file: "rvm_mobilenetv3_fp32.onnx",
        url: "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx",
        size: 14_975_696, sha256: "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828",
        label: "RVM MobileNetV3 (video matting)",
    },
    ModelSpec {
        id: "modnet", tool: "bgremove", subdir: "ai", file: "modnet.onnx",
        url: "https://huggingface.co/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx",
        size: 25_888_640, sha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
        label: "MODNet (portraits)",
    },
    ModelSpec {
        id: "isnet", tool: "bgremove", subdir: "ai", file: "isnet-general-use.onnx",
        url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/isnet-general-use.onnx",
        size: 178_648_008, sha256: "60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a",
        label: "IS-Net General",
    },
    ModelSpec {
        id: "silueta", tool: "bgremove", subdir: "ai", file: "silueta.onnx",
        url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx",
        size: 44_173_029, sha256: "75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb",
        label: "Silueta (lightweight general)",
    },
    ModelSpec {
        id: "birefnet", tool: "bgremove", subdir: "ai", file: "BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
        url: "https://github.com/ZhengPeng7/BiRefNet/releases/download/v1/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
        size: 224_005_088, sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
        label: "BiRefNet Lite (hair & fine edges)",
    },
    // LaMa Magic Eraser
    ModelSpec {
        id: "lama", tool: "erase", subdir: "ai", file: "lama_fp32.onnx",
        url: "https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx",
        size: 208_044_816, sha256: "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
        label: "LaMa Inpainting (Magic Eraser)",
    },
    // Real-ESRGAN Upscaler
    ModelSpec {
        id: "up_general", tool: "upscale", subdir: "ai", file: "realesr-general-x4v3.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth",
        size: 4_885_111, sha256: "8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292",
        label: "Real-ESRGAN General x4v3 (fast video)",
    },
    ModelSpec {
        id: "up_general_wdn", tool: "upscale", subdir: "ai", file: "realesr-general-wdn-x4v3.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth",
        size: 4_885_111, sha256: "1641f8c4464b9f097c9fdda5589273713f67cf59f3d909e0bd688f0cee269dca",
        label: "Real-ESRGAN General x4v3 Denoise pair",
    },
    ModelSpec {
        id: "up_anime_video", tool: "upscale", subdir: "ai", file: "realesr-animevideov3.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth",
        size: 2_504_012, sha256: "b8a8376811077954d82ca3fcf476f1ac3da3e8a68a4f4d71363008000a18b75d",
        label: "Real-ESRGAN AnimeVideo v3",
    },
    ModelSpec {
        id: "up_x2plus", tool: "upscale", subdir: "ai", file: "RealESRGAN_x2plus.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.1/RealESRGAN_x2plus.pth",
        size: 67_061_725, sha256: "49fafd45f8fd7aa8d31ab2a22d14d91b536c34494a5cfe31eb5d89c2fa266abb",
        label: "Real-ESRGAN x2plus",
    },
    ModelSpec {
        id: "up_span2", tool: "upscale", subdir: "ai", file: "spanx2_ch48.pth",
        url: "https://drive.usercontent.google.com/download?id=1iYUA2TzKuxI0vzmA-UXr_nB43XgPOXUg&export=download&confirm=t",
        size: 17_905_041, sha256: "561fd5cf419a23d4de1231ce258180f61aee4aa8caa1aaaa783769c7301847bc",
        label: "SPAN 2× (48ch)",
    },
    ModelSpec {
        id: "up_x4plus", tool: "upscale", subdir: "ai", file: "RealESRGAN_x4plus.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth",
        size: 67_040_989, sha256: "4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1",
        label: "Real-ESRGAN x4plus (photos)",
    },
    ModelSpec {
        id: "up_anime_6b", tool: "upscale", subdir: "ai", file: "RealESRGAN_x4plus_anime_6B.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth",
        size: 17_938_799, sha256: "f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da",
        label: "Real-ESRGAN Anime 6B (illustration)",
    },
];

/// All candidate AmaraSuite data roots (standard `%APPDATA%\AmaraSuite` + Windows Store Python LocalCache).
pub fn data_roots() -> Vec<PathBuf> {
    let mut roots = vec![data_dir()];
    #[cfg(target_os = "windows")]
    if let Some(local) = dirs::data_local_dir() {
        let pkgs = local.join("Packages");
        if let Ok(entries) = fs::read_dir(&pkgs) {
            for e in entries.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if n.starts_with("PythonSoftwareFoundation.Python.") {
                    let r = e.path().join("LocalCache").join("Roaming").join("AmaraSuite");
                    if r.is_dir() && !roots.contains(&r) {
                        roots.push(r);
                    }
                }
            }
        }
    }
    roots
}

fn find_model_file(spec: &ModelSpec) -> Option<PathBuf> {
    for root in data_roots() {
        let p = root.join(spec.subdir).join(spec.file);
        if let Ok(meta) = fs::metadata(&p) {
            if meta.is_file() && meta.len() == spec.size {
                return Some(p);
            }
        }
    }
    None
}

pub fn find_model_by_id(model_id: &str) -> Option<PathBuf> {
    MODEL_SPECS.iter().find(|m| m.id == model_id).and_then(find_model_file)
}

/// Strictly require an already-downloaded model file; NEVER trigger a silent background download.
pub fn require_model_file(model_id: &str) -> Result<PathBuf, String> {
    let spec = MODEL_SPECS
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;
    find_model_file(spec).ok_or_else(|| {
        format!(
            "MISSING_COMPONENT:{}:{} is not installed yet. Confirm the download prompt to install it.",
            spec.id, spec.label
        )
    })
}

pub fn find_rife() -> Option<(PathBuf, Vec<String>)> {
    let exe_name = if cfg!(target_os = "windows") { "rife-ncnn-vulkan.exe" } else { "rife-ncnn-vulkan" };
    for root in data_roots() {
        let d = root.join("rife");
        let exe = d.join(exe_name);
        if exe.is_file() {
            let models: Vec<String> = ["rife-v4.6", "rife-v4"]
                .iter()
                .filter(|m| d.join(m).join("flownet.param").is_file())
                .map(|s| (*s).to_string())
                .collect();
            if !models.is_empty() {
                return Some((exe, models));
            }
        }
    }
    None
}

pub fn find_whisper_cli(prefer_gpu: bool) -> Option<(String, PathBuf)> {
    let exe_name = if cfg!(target_os = "windows") { "whisper-cli.exe" } else { "whisper-cli" };
    let order = if prefer_gpu { ["cuda", "cpu"] } else { ["cpu", "cuda"] };
    for kind in order {
        for root in data_roots() {
            let exe = root.join("whisper").join(kind).join(exe_name);
            if exe.is_file() {
                return Some((kind.to_string(), exe));
            }
        }
    }
    if let Some(path_var) = env::var_os("PATH") {
        for d in env::split_paths(&path_var) {
            let full = d.join(exe_name);
            if full.is_file() {
                return Some(("system".to_string(), full));
            }
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelStatusItem {
    pub id: String,
    pub tool: String,
    pub label: String,
    pub file: String,
    pub size_bytes: u64,
    pub installed: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiInventory {
    pub rife_found: bool,
    pub rife_models: Vec<String>,
    pub whisper_cuda: bool,
    pub whisper_needs_cublas: bool,
    pub whisper_cpu: bool,
    pub deepfilter_found: bool,
    pub onnx_native: bool,
    pub onnx_runtime_found: bool,
    pub onnx_bridge_found: bool,
    pub total_installed_bytes: u64,
    pub models: Vec<ModelStatusItem>,
}

pub fn inspect_ai_inventory() -> AiInventory {
    let rife = find_rife();
    let w_cuda = find_whisper_cli(true).map(|(k, _)| k == "cuda").unwrap_or(false);
    #[cfg(target_os = "windows")]
    let whisper_needs_cublas = w_cuda && !crate::cublas::missing(&crate::cublas::directory()).is_empty();
    #[cfg(not(target_os = "windows"))]
    let whisper_needs_cublas = false;
    let w_cpu = find_whisper_cli(false).is_some();
    let ort_found = crate::onnx_rt::find_ort_dll().is_some();

    let mut total = 0u64;
    let mut models = Vec::with_capacity(MODEL_SPECS.len());
    let mut df_found = false;

    for spec in MODEL_SPECS {
        let found = find_model_file(spec);
        let inst = found.is_some();
        if inst {
            total += spec.size;
            if spec.id == "deepfilter" { df_found = true; }
        }
        models.push(ModelStatusItem {
            id: spec.id.into(),
            tool: spec.tool.into(),
            label: spec.label.into(),
            file: spec.file.into(),
            size_bytes: spec.size,
            installed: inst,
            path: found.map(|p| clean_win_path(&p)),
        });
    }

    AiInventory {
        rife_found: rife.is_some(),
        rife_models: rife.map(|(_, m)| m).unwrap_or_default(),
        whisper_cuda: w_cuda && !whisper_needs_cublas,
        whisper_needs_cublas,
        whisper_cpu: w_cpu,
        deepfilter_found: df_found,
        onnx_native: true,
        onnx_runtime_found: ort_found,
        onnx_bridge_found: true,
        total_installed_bytes: total,
        models,
    }
}

pub fn verify_sha256(path: &Path, expected_hex: &str) -> Result<bool, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    Ok(hex.eq_ignore_ascii_case(expected_hex))
}

pub fn download_range_args(id: &str) -> &'static [&'static str] {
    // The first ZIP entry is a 45-byte header + 16,781,361 bytes of compressed data.
    // Avoid fetching 1.3 GB of unrelated results. Refuse unbounded full responses.
    if id == "up_span2" {
        &["--range", "0-16781405", "--max-filesize", "16781406"]
    } else {
        &["-C", "-"]
    }
}

pub fn verify_model_part(path: &Path, spec: &ModelSpec) -> Result<bool, String> {
    if spec.id == "up_span2" {
        let data = span_member(path, spec)?;
        fs::write(path, data).map_err(|e| e.to_string())?;
    }
    verify_sha256(path, spec.sha256)
}

fn span_member(path: &Path, spec: &ModelSpec) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut input = fs::File::open(path).map_err(|e| e.to_string())?;
    let member = zip::read::read_zipfile_from_stream(&mut input)
        .map_err(|e| e.to_string())?.ok_or("Missing SPAN checkpoint")?;
    if !member.name().is_ok_and(|n| n == spec.file) || member.size() != spec.size {
        return Err("Unexpected SPAN archive version".into());
    }
    let mut bytes = Vec::new();
    member.take(spec.size + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub async fn download_model(
    app: AppHandle,
    job_id: String,
    model_id: String,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    let spec = MODEL_SPECS
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown model id: {model_id}"))?;

    if let Some(existing) = find_model_file(spec) {
        return Ok(clean_win_path(&existing));
    }

    let dest_dir = data_dir().join(spec.subdir);
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_dir.join(spec.file);
    let part = dest_dir.join(format!("{}.part", spec.file));

    emit_log(&app, &job_id, format!("Downloading {} ({:.1} MB)…", spec.file, spec.size as f64 / 1_048_576.0));
    let curl = if cfg!(target_os = "windows") { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(curl);
    cmd.args(download_range_args(spec.id));
    cmd.args([
        "-L", "--fail", "--retry", "3",
        "-A", "AmaraSuite/4.0",
        "-o", &clean_win_path(&part),
        spec.url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start curl: {e}"))?;
    let expected = spec.size.max(1) as f64;

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err("CANCELLED".into());
        }
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() {
                return Err(format!("Download failed (curl exit {:?}).", status.code()));
            }
            break;
        }
        if let Ok(meta) = fs::metadata(&part) {
            let pct = ((meta.len() as f64 / expected) * 95.0).clamp(0.0, 95.0);
            emit_progress(
                &app,
                JobProgressEvent {
                    job_id: job_id.clone(),
                    pct,
                    speed: format!("{:.1} / {:.1} MB", meta.len() as f64 / 1_048_576.0, expected / 1_048_576.0),
                    fps: String::new(),
                    eta_sec: None,
                    pass: 1,
                },
            );
        }
        tokio::time::sleep(Duration::from_millis(220)).await;
    }

    emit_log(&app, &job_id, "Verifying SHA-256 checksum…");
    let part_c = part.clone();
    let ok = tokio::task::spawn_blocking(move || verify_model_part(&part_c, spec))
        .await
        .map_err(|e| e.to_string())??;
    if !ok {
        let _ = fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {} — corrupt download removed.", spec.file));
    }

    fs::rename(&part, &dest).map_err(|e| e.to_string())?;
    if spec.id == "deepfilter" {
        crate::installer::make_executable(&dest);
    }
    emit_progress(&app, JobProgressEvent { job_id: job_id.clone(), pct: 100.0, speed: "verified".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1 });
    emit_log(&app, &job_id, format!("Verified OK: {}", clean_win_path(&dest)));
    Ok(clean_win_path(&dest))
}

pub fn delete_model(model_id: &str) -> Result<bool, String> {
    let spec = MODEL_SPECS.iter().find(|m| m.id == model_id).ok_or("Unknown model")?;
    crate::onnx_rt::drop_cached_session();
    let mut removed = false;
    for root in data_roots() {
        let p = root.join(spec.subdir).join(spec.file);
        if p.is_file() {
            fs::remove_file(&p).map_err(|e| e.to_string())?;
            removed = true;
        }
    }
    Ok(removed)
}

/// Remove all cached AI model files (or only models for a specific tool) — matches v3 `× Delete AI models`.
pub fn delete_all_models(tool_filter: Option<&str>) -> Result<u64, String> {
    crate::onnx_rt::drop_cached_session();
    let mut freed = 0u64;
    let tf = tool_filter.map(str::trim).filter(|s| !s.is_empty());
    for spec in MODEL_SPECS {
        if let Some(want) = tf {
            if spec.tool != want {
                continue;
            }
        }
        for root in data_roots() {
            let p = root.join(spec.subdir).join(spec.file);
            if p.is_file() {
                if let Ok(m) = fs::metadata(&p) {
                    freed = freed.saturating_add(m.len());
                }
                let _ = fs::remove_file(&p);
            }
        }
    }
    // Also clean compiled ONNX cache conversions in `%APPDATA%\AmaraSuite\onnx_cache` when deleting upscale/all
    if tf.is_none() || tf == Some("upscale") {
        for root in data_roots() {
            let cdir = root.join("onnx_cache");
            if cdir.is_dir() {
                let _ = fs::remove_dir_all(&cdir);
            }
        }
    }
    Ok(freed)
}

/// Remove installed `rife-ncnn-vulkan` folder (`× Remove RIFE`).
pub fn remove_rife() -> Result<bool, String> {
    let mut removed = false;
    for root in data_roots() {
        let d = root.join("rife");
        if d.is_dir() {
            fs::remove_dir_all(&d).map_err(|e| e.to_string())?;
            removed = true;
        }
    }
    Ok(removed)
}

// ========================================================================= 1. VOICE ENHANCE (DeepFilterNet 3 + UVR De-Reverb HQ!)
#[derive(Debug, Clone, Deserialize)]
pub struct EnhanceRequest {
    pub job_id: String,
    pub path: String,
    /// denoise | dereverb | both (studio)
    pub mode: Option<String>,
    /// light (12 dB) | balanced (30 dB) | strong (100 dB)
    pub strength: String,
    /// wav | flac | mp3
    pub format: String,
    pub normalize: bool,
    #[serde(default)]
    pub device: Option<String>, // auto | cpu
}

pub async fn run_enhance(
    app: AppHandle,
    req: EnhanceRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = find_ffmpeg(&custom_ff).ok_or("FFmpeg not found.")?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&req.path, &custom_ff)?;
    if !info.has_audio { return Err(crate::media_jobs::SILENT.into()); }

    let mode = match req.mode.as_deref().unwrap_or("denoise") {
        "dereverb" => "dereverb",
        "both" | "studio" => "studio",
        _ => "denoise",
    };
    let do_rev = matches!(mode, "dereverb" | "studio");
    let do_df = matches!(mode, "denoise" | "studio");

    let scratch = tempfile::Builder::new().prefix("amara_v4_enh_").tempdir().map_err(|e| e.to_string())?;
    let tmp_dir = scratch.path().to_path_buf();
    let mut cur_wav = src.clone();
    let mut labels: Vec<String> = Vec::new();

    if do_rev {
        let dry_wav = tmp_dir.join("dry_44k.wav");
        let span = if do_df { 42.0 } else { 78.0 };
        let use_gpu = req.device.as_deref().unwrap_or("auto") != "cpu";
        match crate::onnx_audio::run_dereverb_wav(
            &app, &req.job_id, &ff, &cur_wav, &dry_wav, info.duration, 2.0, span, use_gpu, &cancel,
        ).await {
            Ok(dev) => {
                cur_wav = dry_wav;
                labels.push(format!("De-Reverb ({dev})"));
            }
            Err(e) => {
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err(e);
            }
        }
    }

    if do_df {
        let df_bin = match require_model_file("deepfilter") {
            Ok(p) => p,
            Err(e) => { let _ = fs::remove_dir_all(&tmp_dir); return Err(e); }
        };
        let in_wav = tmp_dir.join("in_48k.wav");
        let df_out_dir = tmp_dir.join("out");
        let _ = fs::create_dir_all(&df_out_dir);

        emit_log(&app, &req.job_id, "Extracting 48 kHz stereo WAV for DeepFilterNet 3…");
        let r1 = run_ffmpeg_progress(
            &app, &req.job_id, &ff,
            vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&cur_wav), "-vn".into(), "-ar".into(), "48000".into(), "-ac".into(), "2".into(),
                "-c:a".into(), "pcm_s16le".into(), clean_win_path(&in_wav),
            ],
            info.duration, 1, 3, cancel.clone(),
        ).await;
        if let Err(e) = r1 { let _ = fs::remove_dir_all(&tmp_dir); return Err(e); }

        let atten = match req.strength.as_str() { "light" => "12", "strong" => "100", _ => "30" };
        emit_log(&app, &req.job_id, format!("Running DeepFilterNet 3 (atten {atten} dB)…"));
        emit_progress(&app, JobProgressEvent {
            job_id: req.job_id.clone(),
            pct: if do_rev { 68.0 } else { 52.0 },
            speed: "DeepFilterNet 3".into(), fps: String::new(), eta_sec: None, pass: 2,
        });

        let mut df_args = vec!["-D".into(), "-a".into(), atten.into(), "-o".into(), clean_win_path(&df_out_dir)];
        if matches!(req.strength.as_str(), "balanced" | "strong") {
            df_args.push("--pf".into());
        }
        df_args.push(clean_win_path(&in_wav));

        let mut cmd = Command::new(&df_bin);
        cmd.args(&df_args)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| format!("Failed to run DeepFilterNet: {e}"))?;
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill().await;
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err("CANCELLED".into());
            }
            if let Ok(Some(st)) = child.try_wait() {
                if !st.success() {
                    let _ = fs::remove_dir_all(&tmp_dir);
                    return Err(format!("DeepFilterNet exited with code {:?}", st.code()));
                }
                break;
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }

        let cleaned_wav = df_out_dir.join("in_48k.wav");
        if !cleaned_wav.is_file() {
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("DeepFilterNet output WAV missing.".into());
        }
        cur_wav = cleaned_wav;
        labels.push(format!("DeepFilterNet 3 ({} · {} dB)", req.strength, atten));
    }

    let src_ext = real_ext(&src);
    let out_ext = if info.has_video {
        if src_ext == "mkv" { "mkv" } else if src_ext == "mov" { "mov" } else if src_ext == "webm" { "webm" } else { "mp4" }
    } else {
        match req.format.as_str() { "flac" => "flac", "mp3" => "mp3", _ => "wav" }
    };
    let out = unique_output_path(&src, &out_dir, "_enhanced", out_ext);
    let out_str = clean_win_path(&out);

    emit_log(&app, &req.job_id, "Exporting enhanced file…");
    let mut exp: Vec<String> = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
    ];
    if info.has_video {
        exp.extend([
            "-i".into(), clean_win_path(&src), "-i".into(), clean_win_path(&cur_wav),
            "-map".into(), "0:v:0".into(), "-map".into(), "1:a:0".into(), "-c:v".into(), "copy".into(),
        ]);
    } else {
        exp.extend(["-i".into(), clean_win_path(&cur_wav)]);
    }
    if req.normalize {
        exp.extend(["-af".into(), "loudnorm=I=-16:TP=-1.5:LRA=11".into()]);
        labels.push("EBU R128".into());
    }
    match out_ext {
        "flac" => exp.extend(["-c:a".into(), "flac".into()]),
        "mp3" => exp.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "320k".into()]),
        "wav" => exp.extend(["-c:a".into(), "pcm_s16le".into()]),
        "webm" => exp.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "160k".into()]),
        _ => exp.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into(), "-movflags".into(), "+faststart".into()]),
    }
    exp.push(out_str.clone());

    let r3 = run_ffmpeg_progress(&app, &req.job_id, &ff, exp, info.duration, 3, 3, cancel).await;
    let _ = fs::remove_dir_all(&tmp_dir);
    if let Err(e) = r3 { let _ = fs::remove_file(&out); return Err(e); }

    let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: "enhance".into(),
        output_name: out.file_name().and_then(|n| n.to_str()).unwrap_or("output").into(),
        output_path: out_str,
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: labels.join(" + "),
    })
}

// ========================================================================= 2. OFFLINE SUBTITLES (Native whisper.cpp CLI!)
#[derive(Debug, Clone, Deserialize)]
pub struct SubtitlesRequest {
    pub job_id: String,
    pub path: String,
    /// whisper_base | whisper_small | whisper_medium | whisper_turbo
    pub model_id: String,
    /// auto | tr | en | de | es | fr | ru | ar | ja | ko | zh ...
    pub language: String,
    /// srt | vtt | txt | burn
    pub output_mode: String,
    pub translate: bool,
    pub use_gpu: bool,
    // v3 Advanced subtitle options
    #[serde(default)]
    pub sub_length: Option<String>, // natural | short | word
    #[serde(default)]
    pub also_vtt: Option<bool>,
    #[serde(default)]
    pub also_txt: Option<bool>,
    #[serde(default)]
    pub vad: Option<bool>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub audio_track: Option<usize>,
    #[serde(default)]
    pub caption_style: Option<crate::captions::CaptionStyle>,
}

pub async fn run_subtitles(
    app: AppHandle,
    req: SubtitlesRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = find_ffmpeg(&custom_ff).ok_or("FFmpeg not found.")?;
    #[cfg(target_os = "windows")]
    let use_gpu = req.use_gpu && (find_whisper_cli(true).is_none_or(|(kind, _)| kind != "cuda")
        || crate::cublas::missing(&crate::cublas::directory()).is_empty());
    #[cfg(not(target_os = "windows"))]
    let use_gpu = req.use_gpu;
    let (dev_kind, w_cli) = find_whisper_cli(use_gpu)
        .ok_or("MISSING_COMPONENT:whisper_cpu:whisper-cli.exe is not installed yet. Confirm the download prompt to install it.")?;

    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    let plain = info.make_plain();

    // Require already-approved GGML model (never downloads silently!)
    let model_path = clean_win_path(&require_model_file(&req.model_id)?);

    let scratch = tempfile::Builder::new().prefix("amara_v4_wh_").tempdir().map_err(|e| e.to_string())?;
    let tmp_dir = scratch.path().to_path_buf();
    let wav = tmp_dir.join("audio_16k.wav");
    let out_prefix = tmp_dir.join("subs");

    emit_log(&app, &req.job_id, "1/2 · Extracting 16 kHz mono audio…");
    let map_a = format!("0:a:{}", req.audio_track.unwrap_or(0));
    let r1 = run_ffmpeg_progress(
        &app, &req.job_id, &ff,
        vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
            "-i".into(), clean_win_path(&src), "-map".into(), map_a, "-vn".into(), "-ar".into(), "16000".into(), "-ac".into(), "1".into(),
            "-c:a".into(), "pcm_s16le".into(), clean_win_path(&wav),
        ],
        info.duration, 1, 2, cancel.clone(),
    ).await;
    if let Err(e) = r1 { let _ = fs::remove_dir_all(&tmp_dir); return Err(e); }

    let fmt_flag = match req.output_mode.as_str() { "vtt" => "-ovtt", "txt" => "-otxt", _ => "-osrt" };
    let fmt_ext = match req.output_mode.as_str() { "vtt" => "vtt", "txt" => "txt", _ => "srt" };
    let mut w_args = vec![
        "-m".into(), model_path,
        "-f".into(), clean_win_path(&wav),
        "-l".into(), if req.language.is_empty() { "auto".into() } else { req.language.clone() },
        fmt_flag.into(),
        "-of".into(), clean_win_path(&out_prefix),
        "-pp".into(),
    ];
    // The CUDA package can also serve CPU-only installs.
    if !use_gpu {
        // whisper-cli stays at 4 threads unless told otherwise. Leave a few for the rest of the PC.
        let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
        w_args.extend(["--no-gpu".into(), "-t".into(), (cores * 3 / 4).max(4).min(cores).to_string()]);
    }
    if req.also_vtt.unwrap_or(false) && fmt_flag != "-ovtt" { w_args.push("-ovtt".into()); }
    if req.also_txt.unwrap_or(false) && fmt_flag != "-otxt" { w_args.push("-otxt".into()); }
    let is_shorts = req.output_mode == "shorts" && info.has_video;
    if is_shorts {
        // Shorts animated captions always need word-level timestamps
        w_args.extend(["-ml".into(), "1".into(), "-sow".into()]);
    } else {
        match req.sub_length.as_deref().unwrap_or("natural") {
            "short" => w_args.extend(["-ml".into(), "28".into(), "-sow".into()]),
            "word" => w_args.extend(["-ml".into(), "1".into(), "-sow".into()]),
            _ => {}
        }
    }
    if req.vad.unwrap_or(false) {
        w_args.extend(["--no-speech-thold".into(), "0.6".into()]);
    }
    if let Some(pr) = req.prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        w_args.extend(["--prompt".into(), pr.to_string()]);
    }
    if req.translate && req.model_id != "whisper_turbo" {
        w_args.push("-tr".into());
    }

    emit_log(&app, &req.job_id, format!("2/2 · Transcribing with whisper.cpp ({dev_kind})…"));
    emit_log(&app, &req.job_id, format!("$ {}", crate::media_jobs::format_cmd_for_log("whisper-cli", &w_args)));
    let mut cmd = Command::new(&w_cli);
    cmd.args(&w_args).kill_on_drop(true).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    if let Some(dir) = w_cli.parent() { cmd.current_dir(dir); }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start whisper-cli: {e}"))?;
    let stderr = child.stderr.take().unwrap();
    let app_e = app.clone();
    let jid_e = req.job_id.clone();
    let err_task = tokio::spawn(async move {
        let mut ls = BufReader::new(stderr).lines();
        let mut cpu_fallback = false;
        while let Ok(Some(l)) = ls.next_line().await {
            if l.contains("no GPU found") { cpu_fallback = true; }
            if let Some(pos) = l.find("progress =") {
                let tail = l[pos + 10..].trim().trim_end_matches('%').trim();
                if let Ok(p) = tail.parse::<f64>() {
                    emit_progress(&app_e, JobProgressEvent {
                        job_id: jid_e.clone(),
                        pct: (50.0 + p * 0.48).clamp(50.0, 98.0),
                        speed: "whisper".into(), fps: String::new(), eta_sec: None, pass: 2,
                    });
                }
            } else if !l.trim().is_empty() {
                emit_log(&app_e, &jid_e, l.trim().to_string());
            }
        }
        cpu_fallback
    });

    let used_cpu;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("CANCELLED".into());
        }
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            used_cpu = err_task.await.unwrap_or(false) || !use_gpu;
            if !st.success() {
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err(format!("whisper-cli exited with code {:?}", st.code()));
            }
            break;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }

    let dev_kind = if used_cpu { "cpu" } else { dev_kind.as_str() };
    let generated = tmp_dir.join(format!("subs.{fmt_ext}"));
    if !generated.is_file() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err("Subtitle file was not produced.".into());
    }

    let copy_extra = |ext: &str| {
        let g = tmp_dir.join(format!("subs.{ext}"));
        if g.is_file() {
            let dst = unique_output_path(&src, &out_dir, "", ext);
            fs::copy(&g, &dst).map_err(|e| e.to_string())?;
        }
        Ok::<(), String>(())
    };
    if req.also_vtt.unwrap_or(false) && fmt_ext != "vtt" { copy_extra("vtt")?; }
    if req.also_txt.unwrap_or(false) && fmt_ext != "txt" { copy_extra("txt")?; }

    let final_out: PathBuf;
    if is_shorts {
        let style = req.caption_style.clone().unwrap_or_default();
        let raw_srt = fs::read_to_string(&generated).map_err(|e| format!("Failed to read SRT: {e}"))?;
        let entries = crate::captions::parse_srt_entries(&raw_srt);
        let words = crate::captions::words_from_entries(&entries);
        let lang_code = if req.language == "auto" { "" } else { req.language.as_str() };
        let groups = crate::captions::group_words(&words, style.words, lang_code);
        let vw = if info.width > 0 { info.width } else { 1080 };
        let vh = if info.height > 0 { info.height } else { 1920 };
        let ass_text = crate::captions::build_ass(&groups, &style, vw, vh, lang_code);
        let ass_file = tmp_dir.join("shorts.ass");
        fs::write(&ass_file, &ass_text).map_err(|e| e.to_string())?;
        // Also save plain .srt next to output (matches v3 behavior)
        let srt_copy = unique_output_path(&src, &out_dir, "", "srt");
        let _ = fs::copy(&generated, &srt_copy);

        final_out = unique_output_path(&src, &out_dir, "_shorts_subs", "mp4");
        let esc_ass = crate::captions::escape_ass_filter_path(&ass_file);
        let fonts_opt = crate::captions::find_fonts_dir()
            .map(|d| format!(":fontsdir='{}'", crate::captions::escape_ass_filter_path(&d)))
            .unwrap_or_default();
        emit_log(&app, &req.job_id, format!("Burning Shorts captions ({} · {} · {} words/line)…", style.anim, style.font, style.words));
        let rb = run_ffmpeg_progress(
            &app, &req.job_id, &ff,
            [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&src),
                "-vf".into(), format!("{plain}ass='{esc_ass}'{fonts_opt}"),
                "-c:v".into(), "libx264".into(), "-pix_fmt".into(), "yuv420p".into(), "-preset".into(), "medium".into(), "-crf".into(), "19".into(),
                "-movflags".into(), "+faststart".into(),
            ], info.mp4_audio(), vec![clean_win_path(&final_out)]].concat(),
            info.duration, 1, 1, cancel,
        ).await;
        let _ = fs::remove_dir_all(&tmp_dir);
        if let Err(e) = rb { let _ = fs::remove_file(&final_out); return Err(e); }
    } else if req.output_mode == "burn" && info.has_video {
        final_out = unique_output_path(&src, &out_dir, "_subtitled", "mp4");
        let esc_srt = clean_win_path(&generated).replace('\\', "/").replace(':', "\\:");
        emit_log(&app, &req.job_id, "Burning subtitles into video…");
        let rb = run_ffmpeg_progress(
            &app, &req.job_id, &ff,
            [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&src),
                "-vf".into(), format!("{plain}subtitles='{esc_srt}'"),
                "-c:v".into(), "libx264".into(), "-pix_fmt".into(), "yuv420p".into(), "-preset".into(), "medium".into(), "-crf".into(), "20".into(),
                "-movflags".into(), "+faststart".into(),
            ], info.mp4_audio(), vec![clean_win_path(&final_out)]].concat(),
            info.duration, 1, 1, cancel,
        ).await;
        let _ = fs::remove_dir_all(&tmp_dir);
        if let Err(e) = rb { let _ = fs::remove_file(&final_out); return Err(e); }
    } else if req.output_mode == "soft" && info.has_video {
        final_out = unique_output_path(&src, &out_dir, "_subtitled", "mkv");
        emit_log(&app, &req.job_id, "Embedding soft subtitle track (MKV)…");
        let rs = run_ffmpeg_progress(
            &app, &req.job_id, &ff,
            [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&src),
                "-i".into(), clean_win_path(&generated),
                "-map".into(), "0:v".into(), "-map".into(), "0:a?".into(), "-map".into(), "0:s?".into(), "-map".into(), "0:t?".into(),
                "-map".into(), "1:0".into(), "-c".into(), "copy".into(),
                // Picture subtitles already in the file cannot become text: only the new track does.
                format!("-c:s:{}", info.sub_tracks.len()), "srt".into(),
            ], info.mkv_subtitles(), vec![clean_win_path(&final_out)]].concat(),
            info.duration, 1, 1, cancel,
        ).await;
        let _ = fs::remove_dir_all(&tmp_dir);
        if let Err(e) = rs { let _ = fs::remove_file(&final_out); return Err(e); }
    } else {
        final_out = unique_output_path(&src, &out_dir, "", fmt_ext);
        fs::copy(&generated, &final_out).map_err(|e| e.to_string())?;
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    let after = fs::metadata(&final_out).map(|m| m.len()).unwrap_or(0);
    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: "subtitles".into(),
        output_name: final_out.file_name().and_then(|n| n.to_str()).unwrap_or("subs").into(),
        output_path: clean_win_path(&final_out),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("whisper.cpp ({dev_kind}) · {}", req.output_mode.to_uppercase()),
    })
}

// ========================================================================= 3. FPS BOOSTER (Native RIFE Vulkan + CPU minterpolate!)
#[derive(Debug, Clone, Deserialize)]
pub struct InterpolateRequest {
    pub job_id: String,
    pub path: String,
    pub target_fps: u32, // 24..=240
    pub engine: String,  // rife | cpu
    pub model: String,   // rife-v4.6 | rife-v4
    // v3 Advanced options
    #[serde(default)]
    pub output: Option<String>,      // h264 | hevc | prores | vp9
    #[serde(default)]
    pub crf: Option<u32>,            // 10..=32
    #[serde(default)]
    pub gpu: Option<i32>,            // None = auto, -1 = CPU, 0..N = GPU id
    #[serde(default)]
    #[allow(dead_code)]
    pub uhd: Option<String>,         // unused: v4 models ignore -u. Kept so older saved requests still load
    #[serde(default)]
    pub frame_fmt: Option<String>,   // jpg | png
    #[serde(default)]
    pub tta: Option<bool>,           // -x TTA mode
    #[serde(default)]
    pub sensitivity: Option<u32>,    // 0..=100 (scene cut detection)
    #[serde(default)]
    pub cpu_quality: Option<String>, // fast | balanced | best
    #[serde(default)]
    pub stream: Option<bool>,        // encode while frames are generated (default true)
}

fn frame_complete(bytes: &[u8], is_png: bool) -> bool {
    if is_png {
        bytes.len() >= 12 && bytes[bytes.len() - 8..] == [0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]
    } else {
        bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[bytes.len() - 2..] == [0xFF, 0xD9]
    }
}

// Stamp every decoded frame with its zero-based index BEFORE selecting cuts.
// A showinfo counter after select would count cuts instead of source frames.
// `to_frames` (scale options) applies to the extracted frames only, never to the analysis.
// Frame 0 always passes (scene_indices drops it): FFmpeg fails when an output receives no frame at all.
fn scene_filter(sensitivity: u32, first: &str, to_frames: &str) -> String {
    let thresh = (0.55 - (sensitivity.min(95) as f64 / 100.0) * 0.45).clamp(0.08, 0.55);
    format!("[0:V:0]{first}split[src][sc];[src]scale={to_frames}[frames];[sc]scale=160:-2:flags=fast_bilinear,settb=1/1,setpts=N,select='eq(n,0)+gt(scene,{thresh:.3})'[cuts]")
}

fn scene_indices(text: &str) -> std::collections::HashSet<usize> {
    text.lines().filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.split(',').nth(2)?.trim().parse::<usize>().ok())
        .filter(|&n| n > 0).collect()
}

/// Where rife-ncnn-vulkan puts output `k` (0-based): source frames `sx` and `sx + 1` blended at `fx`,
/// where 0 and 1 return the source frame untouched. Same arithmetic as its main.cpp, f32 included.
fn rife_position(k: usize, n_in: usize, n_out: usize) -> (usize, f64) {
    let pos = (k as f64 * (n_in as f64 / n_out as f64)) as f32;
    let sx = pos.floor();
    if sx as usize + 1 >= n_in { return (n_in.saturating_sub(2), 1.0); }
    (sx as usize, (pos - sx) as f64)
}

/// If output `k` is a blend across a scene cut, returns the nearest crisp source frame to use instead
/// of RIFE's melted one (1-based, like FFmpeg's `%08d`).
fn scene_pick(k: usize, n_in: usize, n_out: usize, cuts: &std::collections::HashSet<usize>) -> Option<usize> {
    if cuts.is_empty() || n_in < 2 || n_out < 2 { return None; }
    let (sx, fx) = rife_position(k, n_in, n_out);
    if fx > 0.02 && fx < 0.98 && cuts.contains(&(sx + 1)) {
        Some(if fx < 0.5 { sx + 1 } else { sx + 2 })
    } else {
        None
    }
}

fn interp_codec_args(output: &str, crf: u32, info: &crate::ffmpeg::MediaInfo) -> (&'static str, Vec<String>) {
    let q = crf.clamp(10, 32).to_string();
    match output {
        "hevc" => ("mp4", vec![
            "-c:v".into(), "libx265".into(), "-tag:v".into(), "hvc1".into(),
            "-preset".into(), "medium".into(), "-crf".into(), q,
            "-x265-params".into(), "log-level=error".into(),
            "-pix_fmt".into(), "yuv420p".into(), "-movflags".into(), "+faststart".into(),
        ].into_iter().chain(info.mp4_audio()).collect()),
        "prores" => ("mov", vec![
            "-c:v".into(), "prores_ks".into(), "-profile:v".into(), "3".into(), "-vendor".into(), "apl0".into(),
            "-pix_fmt".into(), "yuv422p10le".into(), "-c:a".into(), "pcm_s16le".into(),
        ]),
        "vp9" => ("webm", vec![
            "-c:v".into(), "libvpx-vp9".into(), "-deadline".into(), "good".into(), "-cpu-used".into(), "3".into(),
            "-row-mt".into(), "1".into(), "-crf".into(), q, "-b:v".into(), "0".into(),
            "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "libopus".into(), "-b:a".into(), "160k".into(),
        ]),
        _ => ("mp4", vec![
            "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), q,
            "-pix_fmt".into(), "yuv420p".into(), "-movflags".into(), "+faststart".into(),
        ].into_iter().chain(info.mp4_audio()).collect()),
    }
}

pub async fn run_interpolate(
    app: AppHandle,
    req: InterpolateRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = find_ffmpeg(&custom_ff).ok_or("FFmpeg not found.")?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    if !info.has_video || info.duration <= 0.05 { return Err("Invalid video.".into()); }
    let plain = info.make_plain();

    let tfps = req.target_fps.clamp(24, 240);
    let out_kind = req.output.as_deref().unwrap_or("h264");
    let crf = req.crf.unwrap_or(18).clamp(10, 32);
    let (out_ext, codec_args) = interp_codec_args(out_kind, crf, &info);
    let out = unique_output_path(&src, &out_dir, &format!("_{tfps}fps"), out_ext);
    let out_str = clean_win_path(&out);

    if req.engine == "rife" {
        if let Some((rife_exe, avail)) = find_rife() {
            let steady = info.make_steady();
            let chosen_model = if avail.contains(&req.model) { req.model.clone() } else { avail[0].clone() };
            let use_png = req.frame_fmt.as_deref().unwrap_or("jpg") == "png";
            let f_pat = if use_png { "%08d.png" } else { "%08d.jpg" };
            let scratch = tempfile::Builder::new().prefix("amara_v4_rife_").tempdir().map_err(|e| e.to_string())?;
            let tmp = scratch.path().to_path_buf();
            let in_dir = tmp.join("in");
            let out_dir_f = tmp.join("out");
            let _ = fs::create_dir_all(&in_dir);
            let _ = fs::create_dir_all(&out_dir_f);

            emit_log(&app, &req.job_id, format!("1/3 · Extracting source frames ({})…", if use_png { "PNG lossless" } else { "JPG" }));
            let mut ext_args = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&src),
            ];
            let sens = req.sensitivity.unwrap_or(15).min(100);
            let cut_file = tmp.join("cuts.framecrc");
            let first = steady + &plain;
            let to_frames = info.to_frames_opts(!use_png);
            if sens > 0 {
                ext_args.extend(["-filter_complex".into(), scene_filter(sens, &first, &to_frames), "-map".into(), "[frames]".into()]);
            } else {
                ext_args.extend(["-vf".into(), format!("{first}scale={to_frames}")]);
            }
            if use_png {
                ext_args.extend(["-compression_level".into(), "1".into()]);
            } else {
                ext_args.extend(["-qscale:v".into(), "2".into()]);
            }
            ext_args.push(clean_win_path(&in_dir.join(f_pat)));
            if sens > 0 {
                // A second, sparse output shares decoding with extraction. Keep its
                // timestamps intact even for fractional FPS and long static shots.
                ext_args.extend([
                    "-map".into(), "[cuts]".into(), "-fps_mode".into(), "passthrough".into(),
                    "-enc_time_base".into(), "1:1".into(), "-c:v".into(), "rawvideo".into(),
                    "-f".into(), "framecrc".into(), clean_win_path(&cut_file),
                ]);
            }
            let r1 = run_ffmpeg_progress(&app, &req.job_id, &ff, ext_args, info.duration, 1, 3, cancel.clone()).await;
            if let Err(e) = r1 { let _ = fs::remove_dir_all(&tmp); return Err(e); }

            let src_fps = if info.fps > 1.0 { info.fps } else { 30.0 };
            let in_count = fs::read_dir(&in_dir).map(|d| d.count()).unwrap_or(0) as f64;
            let target_count = ((in_count * (tfps as f64 / src_fps)).round() as usize).max(2);

            let mut rife_args = vec![
                "-i".into(), clean_win_path(&in_dir),
                "-o".into(), clean_win_path(&out_dir_f),
                "-n".into(), target_count.to_string(),
                "-m".into(), chosen_model.clone(),
                "-j".into(), "2:2:4".into(),
                "-f".into(), f_pat.into(),
            ];
            if req.tta.unwrap_or(false) { rife_args.push("-x".into()); }
            if let Some(gid) = req.gpu {
                rife_args.extend(["-g".into(), gid.to_string()]);
            }

            let use_stream = req.stream.unwrap_or(true);
            let cuts = if sens > 0 {
                scene_indices(&fs::read_to_string(&cut_file).map_err(|e| format!("Scene detection: {e}"))?)
            } else {
                std::collections::HashSet::new()
            };

            let n_in = (in_count as usize).max(1);
            let f_ext = if use_png { "png" } else { "jpg" };
            let sens_note = if sens > 0 { format!(" · sc {sens}% ({} cuts)", cuts.len()) } else { String::new() };
            let mode_note = if use_stream { " · streaming" } else { "" };
            emit_log(&app, &req.job_id, format!("2/{} · RIFE Vulkan ({chosen_model}{}{sens_note}{mode_note}) -> {target_count} frames…",
                if use_stream { 2 } else { 3 },
                if req.tta.unwrap_or(false) { " · TTA" } else { "" }
            ));
            emit_log(&app, &req.job_id, format!("$ {}", crate::media_jobs::format_cmd_for_log("rife-ncnn-vulkan", &rife_args)));

            let mut cmd = Command::new(&rife_exe);
            cmd.args(&rife_args)
                .current_dir(rife_exe.parent().unwrap_or(Path::new(".")))
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);
            let mut child = cmd.spawn().map_err(|e| format!("Failed to start RIFE: {e}"))?;

            if use_stream {
                use tokio::io::AsyncWriteExt;
                let pipe_codec = if use_png { "png" } else { "mjpeg" };
                let mut enc_args = vec![
                    "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                    "-f".into(), "image2pipe".into(),
                    "-framerate".into(), tfps.to_string(),
                    "-c:v".into(), pipe_codec.into(),
                    "-i".into(), "-".into(),
                    "-i".into(), clean_win_path(&src),
                    "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into(),
                    "-vf".into(), format!("scale={}", info.from_frames_opts(!use_png)),
                ];
                enc_args.extend(codec_args);
                enc_args.push(out_str.clone());
                emit_log(&app, &req.job_id, format!("$ {}", crate::media_jobs::format_cmd_for_log("ffmpeg", &enc_args)));

                let mut ecmd = Command::new(&ff);
                ecmd.args(&enc_args)
                    .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped());
                #[cfg(target_os = "windows")]
                ecmd.creation_flags(CREATE_NO_WINDOW);
                let mut ep = ecmd.spawn().map_err(|e| {
                    let _ = child.start_kill();
                    let _ = fs::remove_dir_all(&tmp);
                    format!("Failed to start FFmpeg encoder: {e}")
                })?;
                let mut estdin = ep.stdin.take().unwrap();
                let estderr = ep.stderr.take().unwrap();
                let app_se = app.clone();
                let jid_se = req.job_id.clone();
                let err_t = tokio::spawn(async move {
                    let mut ls = BufReader::new(estderr).lines();
                    let mut tail = Vec::new();
                    while let Ok(Some(l)) = ls.next_line().await {
                        let t = l.trim().to_string();
                        if !t.is_empty() {
                            if tail.len() >= 12 { tail.remove(0); }
                            tail.push(t.clone());
                            emit_log(&app_se, &jid_se, t);
                        }
                    }
                    tail.join("\n")
                });

                // Detect whether RIFE starts numbering at 00000000 or 00000001
                let mut start_idx: Option<usize> = None;
                let mut rife_done = false;
                let mut rife_ok = true;
                let mut rife_code: Option<i32> = None;
                while start_idx.is_none() {
                    if cancel.load(Ordering::Relaxed) {
                        let _ = child.kill().await;
                        let _ = ep.kill().await;
                        let _ = fs::remove_dir_all(&tmp);
                        return Err("CANCELLED".into());
                    }
                    if out_dir_f.join(format!("{:08}.{f_ext}", 0)).is_file() {
                        start_idx = Some(0);
                        break;
                    }
                    if out_dir_f.join(format!("{:08}.{f_ext}", 1)).is_file() {
                        start_idx = Some(1);
                        break;
                    }
                    if let Ok(Some(st)) = child.try_wait() {
                        rife_done = true;
                        rife_ok = st.success();
                        rife_code = st.code();
                        if out_dir_f.join(format!("{:08}.{f_ext}", 0)).is_file() { start_idx = Some(0); }
                        else if out_dir_f.join(format!("{:08}.{f_ext}", 1)).is_file() { start_idx = Some(1); }
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(35)).await;
                }

                let base = start_idx.unwrap_or(1);
                let mut k: usize = 0;
                let mut in_deleted: usize = 0;
                let mut last_prog = Instant::now() - Duration::from_secs(1);
                let mut replaced = 0usize;
                let stream_t0 = Instant::now();
                let mut pipe_err: Option<String> = None;

                while k < target_count {
                    if cancel.load(Ordering::Relaxed) {
                        let _ = child.kill().await;
                        let _ = ep.kill().await;
                        let _ = fs::remove_dir_all(&tmp);
                        let _ = fs::remove_file(&out);
                        return Err("CANCELLED".into());
                    }
                    let fp = out_dir_f.join(format!("{:08}.{f_ext}", base + k));
                    let ready_bytes = match fs::read(&fp) {
                        Ok(b) if frame_complete(&b, use_png) => Some(b),
                        _ => None,
                    };
                    if let Some(bytes) = ready_bytes {
                        let payload = if let Some(src_idx) = scene_pick(k, n_in, target_count, &cuts) {
                            let sp = in_dir.join(format!("{src_idx:08}.{f_ext}"));
                            if let Ok(sb) = fs::read(&sp) {
                                replaced += 1;
                                sb
                            } else {
                                bytes
                            }
                        } else {
                            bytes
                        };
                        if let Err(e) = estdin.write_all(&payload).await {
                            pipe_err = Some(format!("Encoder pipe write failed: {e}"));
                            break;
                        }
                        let _ = fs::remove_file(&fp);
                        // Also clean already-consumed source frames well behind the RIFE window. Positions
                        // never go back, so no output after `k` needs a frame before `cur_src`.
                        if n_in > 4 && target_count > 1 {
                            let (cur_src, _) = rife_position(k, n_in, target_count);
                            let safe_del = cur_src.saturating_sub(3);
                            while in_deleted < safe_del {
                                in_deleted += 1;
                                let _ = fs::remove_file(in_dir.join(format!("{in_deleted:08}.{f_ext}")));
                            }
                        }
                        k += 1;
                        if last_prog.elapsed() >= Duration::from_millis(160) || k == target_count {
                            let frac = k as f64 / target_count as f64;
                            let el = stream_t0.elapsed().as_secs_f64().max(0.05);
                            let rate_fps = k as f64 / el;
                            let eta = if rate_fps > 0.1 && k < target_count {
                                Some((target_count - k) as f64 / rate_fps)
                            } else {
                                None
                            };
                            emit_progress(&app, JobProgressEvent {
                                job_id: req.job_id.clone(),
                                pct: (33.0 + frac * 66.0).clamp(33.0, 99.0),
                                speed: format!("{k}/{target_count} frames"),
                                fps: format!("{rate_fps:.1} fps"),
                                eta_sec: eta,
                                pass: 2,
                            });
                            last_prog = Instant::now();
                        }
                        continue;
                    }
                    if !rife_done {
                        if let Ok(Some(st)) = child.try_wait() {
                            rife_done = true;
                            rife_ok = st.success();
                            rife_code = st.code();
                        }
                    } else if !fp.is_file() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(18)).await;
                }

                drop(estdin);
                if !rife_done {
                    if let Ok(st) = child.wait().await {
                        rife_ok = st.success();
                        rife_code = st.code();
                    }
                }
                let enc_st = ep.wait().await.map_err(|e| e.to_string())?;
                let enc_err = err_t.await.unwrap_or_default();
                let _ = fs::remove_dir_all(&tmp);

                if let Some(pe) = pipe_err {
                    let _ = fs::remove_file(&out);
                    return Err(pe);
                }
                if !rife_ok {
                    let _ = fs::remove_file(&out);
                    return Err(format!("RIFE exited with code {rife_code:?}"));
                }
                if !enc_st.success() || k == 0 {
                    let _ = fs::remove_file(&out);
                    return Err(if enc_err.is_empty() {
                        format!("FFmpeg stream encode exited with code {:?}", enc_st.code())
                    } else {
                        enc_err
                    });
                }
                if replaced > 0 {
                    emit_log(&app, &req.job_id, format!("Replaced {replaced} scene-cut frame(s) with crisp source frames."));
                }
                emit_log(&app, &req.job_id, format!("Stream-encoded {k} frames in {:.1}s (temp frames deleted on the fly).", stream_t0.elapsed().as_secs_f64()));
            } else {
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        let _ = child.kill().await;
                        let _ = fs::remove_dir_all(&tmp);
                        return Err("CANCELLED".into());
                    }
                    if let Ok(Some(st)) = child.try_wait() {
                        if !st.success() {
                            let _ = fs::remove_dir_all(&tmp);
                            return Err(format!("RIFE exited with code {:?}", st.code()));
                        }
                        break;
                    }
                    let done_f = fs::read_dir(&out_dir_f).map(|d| d.count()).unwrap_or(0);
                    let pct = 33.0 + (done_f as f64 / target_count as f64).min(1.0) * 34.0;
                    emit_progress(&app, JobProgressEvent {
                        job_id: req.job_id.clone(), pct,
                        speed: format!("{done_f}/{target_count} frames"), fps: String::new(), eta_sec: None, pass: 2,
                    });
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                if !cuts.is_empty() {
                    let base = if out_dir_f.join(format!("{:08}.{f_ext}", 0)).is_file() { 0 } else { 1 };
                    let mut rep = 0usize;
                    for k in 0..target_count {
                        if let Some(si) = scene_pick(k, n_in, target_count, &cuts) {
                            let sp = in_dir.join(format!("{si:08}.{f_ext}"));
                            let dp = out_dir_f.join(format!("{:08}.{f_ext}", base + k));
                            if sp.is_file() && dp.is_file() && fs::copy(&sp, &dp).is_ok() {
                                rep += 1;
                            }
                        }
                    }
                    if rep > 0 {
                        emit_log(&app, &req.job_id, format!("Replaced {rep} scene-cut frame(s) with crisp source frames."));
                    }
                }

                emit_log(&app, &req.job_id, format!("3/3 · Encoding interpolated video ({out_kind} CRF {crf})…"));
                let mut enc_args = vec![
                    "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                    "-progress".into(), "pipe:1".into(), "-nostats".into(),
                    "-framerate".into(), tfps.to_string(),
                    "-i".into(), clean_win_path(&out_dir_f.join(f_pat)),
                    "-i".into(), clean_win_path(&src),
                    "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into(),
                    "-vf".into(), format!("scale={}", info.from_frames_opts(!use_png)),
                ];
                enc_args.extend(codec_args);
                enc_args.push(out_str.clone());
                let r3 = run_ffmpeg_progress(&app, &req.job_id, &ff, enc_args, info.duration, 3, 3, cancel).await;
                let _ = fs::remove_dir_all(&tmp);
                if let Err(e) = r3 { let _ = fs::remove_file(&out); return Err(e); }
            }

            let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
            return Ok(MediaJobResult {
                job_id: req.job_id, tool: "interpolate".into(),
                output_name: out.file_name().and_then(|n| n.to_str()).unwrap_or("out.mp4").into(),
                output_path: out_str, before_bytes: before, after_bytes: after,
                elapsed_sec: started.elapsed().as_secs_f64(),
                summary: format!("RIFE Vulkan ({chosen_model}) · {tfps} fps · {}", out_kind.to_uppercase()),
            });
        }
    }

    // CPU fallback (FFmpeg minterpolate with fast | balanced | best quality modes!)
    let cq = req.cpu_quality.as_deref().unwrap_or("balanced");
    let vf_cpu = match cq {
        "fast" => format!("{plain}minterpolate=fps={tfps}:mi_mode=blend"),
        "best" => format!("{plain}minterpolate=fps={tfps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:mb_size=8:search_param=64"),
        _ => format!("{plain}minterpolate=fps={tfps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1"),
    };
    emit_log(&app, &req.job_id, format!("CPU minterpolate ({cq}) -> {tfps} fps…"));
    let mut cpu_args = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), clean_win_path(&src),
        "-vf".into(), vf_cpu,
    ];
    cpu_args.extend(codec_args);
    cpu_args.push(out_str.clone());
    let r = run_ffmpeg_progress(&app, &req.job_id, &ff, cpu_args, info.duration, 1, 1, cancel).await;
    if let Err(e) = r { let _ = fs::remove_file(&out); return Err(e); }
    let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    Ok(MediaJobResult {
        job_id: req.job_id, tool: "interpolate".into(),
        output_name: out.file_name().and_then(|n| n.to_str()).unwrap_or("out.mp4").into(),
        output_path: out_str, before_bytes: before, after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("CPU minterpolate ({cq}) · {tfps} fps"),
    })
}

// ========================================================================= 4. 100% PURE RUST ONNX DISPATCHER (ZERO PYTHON!)
#[derive(Debug, Clone, Deserialize)]
pub struct OnnxTaskRequest {
    pub job_id: String,
    /// upscale | vocals | bgremove | erase
    pub tool: String,
    pub path: String,
    pub model: String,
    pub scale: Option<u32>,
    pub target_short: Option<u32>,
    #[serde(skip)]
    pub preview_short: Option<u32>,
    #[serde(skip)]
    pub video_frame: bool,
    pub preset: Option<String>,
    pub method: Option<String>,
    pub bg_mode: Option<String>,
    pub bg_color: Option<String>,
    pub video_fmt: Option<String>,
    pub stems: Option<String>,
    pub save_which: Option<String>,
    pub format: Option<String>,
    pub best_quality: Option<bool>,
    pub out_fmt: Option<String>,
    pub mask_data_url: Option<String>,
    // v3 Advanced ONNX fields
    #[serde(default)]
    pub device: Option<String>,      // auto | cpu
    #[serde(default)]
    pub denoise: Option<f32>,        // 0.0..=1.0 (upscale wdn blend)
    #[serde(default)]
    pub grain: Option<u32>,          // 0..=15 (upscale grain)
    #[serde(default)]
    pub vcodec: Option<String>,      // h264 | hevc (upscale video)
    #[serde(default)]
    pub speed: Option<String>,       // quality | fast (upscale)
    #[serde(default)]
    pub key_color: Option<String>,   // chroma key custom hex
    #[serde(default)]
    pub similarity: Option<f32>,     // 5..=70 (percent) or 0.05..=0.70
    #[serde(default)]
    pub blend: Option<f32>,          // 0..=40 (percent) or 0.0..=0.40
    #[serde(default)]
    pub karaoke: Option<bool>,       // vocals: mux instrumental back into video
}

pub async fn run_onnx_task(
    app: AppHandle,
    req: OnnxTaskRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    match req.tool.as_str() {
        "erase" => {
            let mask_url = req.mask_data_url.ok_or("Missing erase mask PNG.")?;
            crate::onnx_vision::run_erase_native(
                app,
                req.job_id,
                req.path,
                mask_url,
                req.out_fmt.unwrap_or_else(|| "same".into()),
                out_dir,
                cancel,
            )
            .await
        }
        "bgremove" => {
            let sim_raw = req.similarity.unwrap_or(0.30);
            let sim = if sim_raw > 1.0 { sim_raw / 100.0 } else { sim_raw };
            let bld_raw = req.blend.unwrap_or(0.10);
            let bld = if bld_raw > 1.0 { bld_raw / 100.0 } else { bld_raw };
            crate::onnx_vision::run_bgremove_native(
                app,
                crate::onnx_vision::BgRemoveParams {
                    job_id: req.job_id,
                    path: req.path,
                    method: req.method.unwrap_or_else(|| "ai".into()),
                    model: req.model,
                    bg_mode: req.bg_mode.unwrap_or_else(|| "transparent".into()),
                    bg_color: req.bg_color.unwrap_or_else(|| "#00ff00".into()),
                    key_color: req.key_color.unwrap_or_default(),
                    similarity: sim,
                    blend: bld,
                    use_gpu: req.device.as_deref().unwrap_or("auto") != "cpu",
                    video_fmt: req.video_fmt.unwrap_or_else(|| "mov".into()),
                    out_dir,
                    custom_ff,
                },
                cancel,
            )
            .await
        }
        "vocals" => {
            crate::onnx_audio::run_vocals_native(
                app,
                crate::onnx_audio::VocalsParams {
                    job_id: req.job_id,
                    path: req.path,
                    stems: req.stems.unwrap_or_else(|| "2".into()),
                    model: req.model,
                    save_which: req.save_which.unwrap_or_else(|| "both".into()),
                    format: req.format.unwrap_or_else(|| "wav".into()),
                    best_quality: req.best_quality.unwrap_or(false),
                    karaoke: req.karaoke.unwrap_or(false),
                    use_gpu: req.device.as_deref().unwrap_or("auto") != "cpu",
                    out_dir,
                    custom_ff,
                },
                cancel,
            )
            .await
        }
        "upscale" => {
            crate::onnx_upscale::run_upscale_native(
                app,
                crate::onnx_upscale::UpscaleParams {
                    job_id: req.job_id,
                    path: req.path,
                    model: req.model,
                    scale: req.scale.unwrap_or(2),
                    target_short: req.target_short,
                    preview_short: req.preview_short,
                    preset: req.preset.unwrap_or_else(|| "natural".into()),
                    denoise: req.denoise,
                    grain: req.grain,
                    img_fmt: req.out_fmt.unwrap_or_else(|| "same".into()),
                    vcodec: req.vcodec.unwrap_or_else(|| "h264".into()),
                    speed: req.speed.unwrap_or_else(|| "quality".into()),
                    video_frame: req.video_frame,
                    use_gpu: req.device.as_deref().unwrap_or("auto") != "cpu",
                    out_dir,
                    custom_ff,
                },
                cancel,
            )
            .await
        }
        other => Err(format!("Unsupported ONNX tool: {other}")),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct OnnxPreviewResult {
    pub before_url: String,
    pub after_url: String,
    pub width: u32,
    pub height: u32,
}

/// Fast single-frame live preview reusing the exact pure-Rust ONNX pipelines (`upscale`, `bgremove`, `erase`).
pub async fn run_onnx_preview(
    app: AppHandle,
    mut req: OnnxTaskRequest,
    time_sec: f64,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<OnnxPreviewResult, String> {
    use base64::Engine;
    let src = PathBuf::from(&req.path);
    if !src.is_file() {
        return Err("Source file not found.".into());
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let scratch = tempfile::Builder::new().prefix("amara_v4_pv_").tempdir().map_err(|e| e.to_string())?;
    let tmp = scratch.path().to_path_buf();
    let out_dir = tmp.join("out");
    fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

    let is_video = !crate::ffmpeg::is_image(&src);
    let in_file = tmp.join("frame.png");

    // Resolve absolute targets against the original before capping the preview.
    if req.tool == "upscale" && req.target_short.is_some() {
        let (w, h) = if is_video {
            let info = probe_media(&req.path, &custom_ff)?;
            (info.width, info.height)
        } else {
            crate::imaging::photo_size(&src)?
        };
        req.preview_short = Some(w.min(h));
    }
    let before_bytes: Vec<u8> = if is_video {
        let cap_w = if req.tool == "upscale" { 960 } else { 1280 };
        let jpg = crate::media_jobs::grab_video_frame_jpeg(&req.path, time_sec, cap_w, &custom_ff)?;
        let img = image::load_from_memory(&jpg).map_err(|e| e.to_string())?;
        img.save(&in_file).map_err(|e| e.to_string())?;
        jpg
    } else {
        let img = crate::imaging::open_photo(&src)?;
        let max_side = match req.tool.as_str() {
            "upscale" => 960u32,
            "erase" => 1600u32,
            _ => 1280u32,
        };
        let work = if img.width().max(img.height()) > max_side && req.tool != "erase" {
            img.resize(max_side, max_side, image::imageops::FilterType::Triangle)
        } else {
            img
        };
        work.save(&in_file).map_err(|e| e.to_string())?;
        let mut buf = std::io::Cursor::new(Vec::new());
        let _ = work.to_rgb8().write_to(&mut buf, image::ImageFormat::Jpeg);
        buf.into_inner()
    };

    req.video_frame = is_video;
    req.job_id = format!("_pv_{stamp}");
    req.path = clean_win_path(&in_file);
    if req.tool == "upscale" || req.tool == "bgremove" || req.tool == "erase" {
        req.out_fmt = Some("png".into());
    }
    let res = run_onnx_task(app, req, clean_win_path(&out_dir), custom_ff, cancel).await;
    let out_res = match res {
        Ok(r) => {
            let out_p = PathBuf::from(&r.output_path);
            let after_raw = fs::read(&out_p).map_err(|e| e.to_string())?;
            let (w, h) = image::image_dimensions(&out_p).unwrap_or((0, 0));
            let after_mime = match ext_lower(&out_p).as_str() {
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                _ => "image/png",
            };
            let b64_b = base64::engine::general_purpose::STANDARD.encode(&before_bytes);
            let b64_a = base64::engine::general_purpose::STANDARD.encode(&after_raw);
            Ok(OnnxPreviewResult {
                before_url: format!("data:image/jpeg;base64,{b64_b}"),
                after_url: format!("data:{after_mime};base64,{b64_a}"),
                width: w,
                height: h,
            })
        }
        Err(e) => Err(e),
    };
    let _ = fs::remove_dir_all(&tmp);
    out_res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_use_source_pts_and_keep_first_cut() {
        let cuts = scene_indices("#tb 0: 1/1\n0, 0, 0, 0, 200\n0, 6, 6, 0, 200\n0, 201, 201, 0, 200");
        assert_eq!(cuts, std::collections::HashSet::from([6, 201]));
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn clip_without_cuts_still_extracts() {
        let ff = find_ffmpeg("").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let cuts = dir.path().join("cuts.framecrc");
        let run = |source: &str| {
            let out = crate::ffmpeg::quiet_cmd(&ff).args(["-y", "-v", "error", "-f", "lavfi", "-i", source,
                "-filter_complex", &scene_filter(15, "", "flags=lanczos"), "-map", "[frames]", "-f", "null", "-",
                "-map", "[cuts]", "-fps_mode", "passthrough", "-enc_time_base", "1:1", "-c:v", "rawvideo", "-f", "framecrc"])
                .arg(&cuts).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            scene_indices(&fs::read_to_string(&cuts).unwrap())
        };
        assert!(run("testsrc2=s=320x180:r=30:d=1").is_empty());
        let cut = run("color=black:s=320x180:r=30:d=0.5[a];color=white:s=320x180:r=30:d=0.5[b];[a][b]concat");
        assert_eq!(cut, std::collections::HashSet::from([15]));
    }

    /// rife-ncnn-vulkan's main.cpp written out again on purpose, so the guard is not tested against itself.
    fn rife_cpp(i: usize, count: usize, numframe: usize) -> (i32, f32) {
        let scale = count as f64 / numframe as f64;
        let mut fx = (i as f64 * scale) as f32;
        let mut sx = fx.floor() as i32;
        fx -= sx as f32;
        if sx < 0 { sx = 0; fx = 0.0; }
        if sx >= count as i32 - 1 { sx = count as i32 - 2; fx = 1.0; }
        (sx, fx)
    }

    #[test]
    fn scene_guard_covers_the_whole_clip() {
        let n_in = 6000;
        for (from, to) in [(24, 60), (30, 120), (60, 120)] {
            let n_out = n_in * to / from;
            let cuts: std::collections::HashSet<usize> = (1..n_in).step_by(37).chain([n_in - 1]).collect();
            let mut tail = 0;
            for k in 0..n_out {
                let (sx, fx) = rife_cpp(k, n_in, n_out);
                let melted = fx > 0.0 && fx < 1.0 && cuts.contains(&(sx as usize + 1));
                match scene_pick(k, n_in, n_out, &cuts) {
                    Some(file) => {
                        assert!(melted, "{from}->{to}: output {k} was fine but got replaced");
                        let off = (file as f64 - 1.0) - (sx as f64 + fx as f64);
                        assert!(off.abs() <= 0.5, "{from}->{to}: output {k} got the farther frame {file}");
                    }
                    None => assert!(!melted, "{from}->{to}: output {k} is a blend across a cut"),
                }
                if melted && sx as usize >= n_in * 9 / 10 { tail += 1; }
            }
            assert!(tail > 10, "{from}->{to}: no cuts tested near the end");
        }
    }

    #[test]
    fn scene_guard_handles_the_ends() {
        let picks = |n_in: usize, n_out: usize, cut: usize| -> Vec<Option<usize>> {
            let cuts = std::collections::HashSet::from([cut]);
            (0..n_out).map(|k| scene_pick(k, n_in, n_out, &cuts)).collect()
        };
        assert_eq!(picks(2, 5, 1), [None, Some(1), Some(2), None, None]);
        assert_eq!(picks(100, 250, 99)[245..], [None, Some(99), Some(100), None, None]);
        assert_eq!(picks(1, 3, 1), [None, None, None]);
        assert_eq!(scene_pick(1, 2, 5, &std::collections::HashSet::new()), None);
    }

    /// The clean-up deletes source frames behind the current position, so it must never go back.
    #[test]
    fn rife_position_matches_upstream_and_never_goes_back() {
        for (n_in, n_out) in [(2, 2), (2, 5), (3, 2), (5000, 2000), (6001, 15018), (200_000, 500_500)] {
            let mut last = 0;
            for k in 0..n_out {
                let (sx, fx) = rife_position(k, n_in, n_out);
                let (want_sx, want_fx) = rife_cpp(k, n_in, n_out);
                assert_eq!((sx, fx), (want_sx as usize, want_fx as f64), "{n_in}->{n_out} output {k}");
                assert!(sx >= last && sx + 1 < n_in, "{n_in}->{n_out} output {k}");
                last = sx;
            }
        }
    }

    #[test]
    #[ignore = "requires the upstream SPAN archive prefix"]
    fn span_download_matches_checkpoint() {
        let spec = MODEL_SPECS.iter().find(|m| m.id == "up_span2").unwrap();
        let file = PathBuf::from(std::env::var("AMARA_TEST_MODELS").unwrap()).join("span.range");
        let data = span_member(&file, spec).unwrap();
        let tmp = tempfile::NamedTempFile::new().unwrap();
        fs::write(tmp.path(), data).unwrap();
        assert!(verify_sha256(tmp.path(), spec.sha256).unwrap());
    }

    #[test]
    fn model_specs_have_valid_sha256_hex() {
        assert!(MODEL_SPECS.len() >= 18);
        for m in MODEL_SPECS {
            assert_eq!(m.sha256.len(), 64, "Invalid sha256 length for {}", m.id);
            assert!(m.sha256.chars().all(|c| c.is_ascii_hexdigit()), "Non-hex sha256 for {}", m.id);
            assert!(m.size > 0);
        }
    }

    #[test]
    fn sha256_verifier_validates_known_payload() {
        let p = env::temp_dir().join("amara_v4_sha_test.bin");
        fs::write(&p, b"amara-suite").unwrap();
        // sha256("amara-suite")
        let mut h = Sha256::new();
        h.update(b"amara-suite");
        let exp: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
        assert!(verify_sha256(&p, &exp).unwrap());
        assert!(!verify_sha256(&p, "0000000000000000000000000000000000000000000000000000000000000000").unwrap());
        let _ = fs::remove_file(&p);
    }

    /// Real end-to-end pure-Rust ONNX + DirectML hardware verification (ZERO Python!).
    /// Run explicitly with `cargo test -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn live_pure_rust_onnx_models_smoke() {
        let dll = crate::onnx_rt::find_ort_dll().expect("onnxruntime.dll not found locally");
        println!("ORT_DLL={}", dll.display());

        // 1. In-memory built SRVGGNetCompact ONNX graph on DirectML GPU!
        let mut p = std::collections::HashMap::new();
        p.insert("body.0.weight".into(), crate::onnx_upscale::TensorData { shape: vec![4, 3, 3, 3], data: vec![0.01; 4 * 3 * 9] });
        p.insert("body.0.bias".into(), crate::onnx_upscale::TensorData { shape: vec![4], data: vec![0.0; 4] });
        p.insert("body.1.weight".into(), crate::onnx_upscale::TensorData { shape: vec![4], data: vec![0.1; 4] });
        p.insert("body.2.weight".into(), crate::onnx_upscale::TensorData { shape: vec![48, 4, 3, 3], data: vec![0.01; 48 * 4 * 9] });
        p.insert("body.2.bias".into(), crate::onnx_upscale::TensorData { shape: vec![48], data: vec![0.0; 48] });
        let srvgg_bytes = crate::onnx_upscale::build_srvgg_onnx(&p, 0, 2).unwrap();
        let mut held = crate::onnx_rt::HeldSession::lock(&dll).unwrap();
        let dev_up = held.open("test:srvgg", true, Some((16, 16)), || Ok(srvgg_bytes.clone())).unwrap();
        let inp = vec![128u8; 16 * 16 * 3];
        let t = ort::value::TensorRef::from_array_view(([1usize, 16, 16, 3], inp.as_slice())).unwrap();
        let outs = held.session().unwrap().run(ort::inputs!["input" => t]).unwrap();
        let (sh, sl) = outs[0].try_extract_tensor::<u8>().unwrap();
        assert_eq!(&sh[..], &[1i64, 32, 32, 3]);
        assert_eq!(sl.len(), 32 * 32 * 3);
        drop(outs);
        drop(held);
        println!("LIVE_SRVGG_OK device={dev_up}");

        // 2. Real Kim_Vocal_2.onnx (63.7 MB) via pure-Rust MdxStream on DirectML GPU!
        if let Some(spec) = MODEL_SPECS.iter().find(|m| m.id == "vocals") {
            if let Some(mp) = find_model_file(spec) {
                let n = 44100;
                let left: Vec<f32> = (0..n).map(|i| (2.0 * std::f32::consts::PI * 330.0 * i as f32 / 44100.0).sin() * 0.25).collect();
                let right = left.clone();
                let (got, dev_v) = crate::onnx_rt::with_file_session(&dll, "test:vocals", &mp, true, |sess, dev| {
                    let in_n = sess.inputs()[0].name().to_string();
                    let mut st = crate::onnx_audio::MdxStream::new("vocals", in_n, false);
                    let mut count = 0usize;
                    st.feed(&left, &right, sess, |pl, _pr, sl, _sr| {
                        assert_eq!(pl.len(), sl.len());
                        assert!(pl.iter().all(|v| v.is_finite()));
                        count += pl.len();
                        Ok(())
                    })?;
                    st.flush(sess, |pl, _pr, sl, _sr| {
                        assert_eq!(pl.len(), sl.len());
                        assert!(pl.iter().all(|v| v.is_finite()));
                        count += pl.len();
                        Ok(())
                    })?;
                    Ok((count, dev.to_string()))
                }).unwrap();
                assert_eq!(got, n);
                println!("LIVE_KIM_VOCAL_2_OK samples={got} device={dev_v}");
            }
        }

        // 3. Real lama_fp32.onnx (198.4 MB) on CPU (tests DirectML -> CPU session swap too!)
        if let Some(spec) = MODEL_SPECS.iter().find(|m| m.id == "lama") {
            if let Some(mp) = find_model_file(spec) {
                let rgb = image::RgbImage::from_pixel(64, 64, image::Rgb([90, 140, 200]));
                let mut msk = image::GrayImage::from_pixel(64, 64, image::Luma([0]));
                for y in 24..40 { for x in 24..40 { msk.put_pixel(x, y, image::Luma([255])); } }
                let (out, dev_l) = crate::onnx_rt::with_file_session(&dll, "test:lama", &mp, false, |sess, dev| {
                    Ok((crate::onnx_vision::inpaint_lama_sync(&rgb, &msk, sess)?, dev.to_string()))
                }).unwrap();
                assert_eq!((out.width(), out.height()), (64, 64));
                println!("LIVE_LAMA_OK size=64x64 device={dev_l}");
            }
        }

        // 4. Real BiRefNet Lite (213.6 MB) on CPU
        if let Some(spec) = MODEL_SPECS.iter().find(|m| m.id == "birefnet") {
            if let Some(mp) = find_model_file(spec) {
                let mut rgb = image::RgbImage::from_pixel(128, 128, image::Rgb([240, 240, 240]));
                for y in 32..96 { for x in 44..84 { rgb.put_pixel(x, y, image::Rgb([40, 60, 120])); } }
                let (a_len, dev_b) = crate::onnx_rt::with_file_session(&dll, "test:birefnet", &mp, false, |sess, dev| {
                    let a = crate::onnx_vision::infer_image_mask_sync(&rgb, "birefnet", sess, false)?;
                    assert!(a.iter().all(|v| (0.0..=1.0).contains(v)));
                    Ok((a.len(), dev.to_string()))
                }).unwrap();
                assert_eq!(a_len, 128 * 128);
                println!("LIVE_BIREFNET_OK pixels={a_len} device={dev_b}");
            }
        }

        crate::onnx_rt::drop_cached_session();
    }
}
