//! Phase 3 AI / GPU Engine Manager & Tool Runners.
//! - Discovers existing models/binaries across BOTH `%APPDATA%\AmaraSuite` AND Windows Store Python `LocalCache`
//!   so zero already-downloaded models are wasted.
//! - Provides SHA-256 verified, resumable model downloads (via system `curl`).
//! - Runs **DeepFilterNet 3** (Voice Enhance), **whisper-cli** (Offline Subtitles), and
//!   **rife-ncnn-vulkan / FFmpeg minterpolate** (FPS Booster) 100% natively with ZERO Python!
//! - Runs ONNX tensor pipelines (**Real-ESRGAN Upscaler**, **UVR Stem Splitter**, **RVM/BiRefNet/ISNet/MODNet
//!   Background Remover**, **LaMa Magic Eraser**) via lazy on-demand DirectML/CPU ONNX worker bridge
//!   (loaded only when user runs the tool; startup remains 0.1 s & ~7.5 MB binary!).

use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, find_ffmpeg, probe_media};
use crate::media_jobs::{emit_log, emit_progress, run_ffmpeg_progress, MediaJobResult};
use crate::settings::data_dir;
use base64::Engine;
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
    ModelSpec {
        id: "deepfilter", tool: "enhance", subdir: "deepfilter",
        file: "deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
        url: "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-x86_64-pc-windows-msvc.exe",
        size: 26_912_256,
        sha256: "75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915",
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
        id: "up_anime_video", tool: "upscale", subdir: "ai", file: "realesr-animevideov3.pth",
        url: "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth",
        size: 2_504_012, sha256: "b8a8376811077954d82ca3fcf476f1ac3da3e8a68a4f4d71363008000a18b75d",
        label: "Real-ESRGAN AnimeVideo v3",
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
    None
}

/// Finds the workspace root containing `amara/ai.py` + a Python executable with `onnxruntime` for lazy ONNX bridge.
fn find_onnx_bridge() -> Option<(PathBuf, PathBuf)> {
    let mut repo_cands = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        for anc in cwd.ancestors().take(5) {
            repo_cands.push(anc.to_path_buf());
        }
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            for anc in d.ancestors().take(6) {
                repo_cands.push(anc.to_path_buf());
            }
        }
    }
    for repo in repo_cands {
        if repo.join("amara").join("ai.py").is_file() {
            let venv_py = if cfg!(target_os = "windows") {
                repo.join(".venv").join("Scripts").join("python.exe")
            } else {
                repo.join(".venv").join("bin").join("python")
            };
            if venv_py.is_file() {
                return Some((venv_py, repo));
            }
            return Some((PathBuf::from("python"), repo));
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
    pub whisper_cpu: bool,
    pub deepfilter_found: bool,
    pub onnx_bridge_found: bool,
    pub total_installed_bytes: u64,
    pub models: Vec<ModelStatusItem>,
}

pub fn inspect_ai_inventory() -> AiInventory {
    let rife = find_rife();
    let w_cuda = find_whisper_cli(true).map(|(k, _)| k == "cuda").unwrap_or(false);
    let w_cpu = find_whisper_cli(false).is_some();
    let bridge = find_onnx_bridge().is_some();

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
        whisper_cuda: w_cuda,
        whisper_cpu: w_cpu,
        deepfilter_found: df_found,
        onnx_bridge_found: bridge,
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

/// Resumable HTTP download + strict SHA-256 verification using native OS `curl`.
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
    cmd.args([
        "-L", "--fail", "--retry", "3", "-C", "-",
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
    let sha = spec.sha256;
    let ok = tokio::task::spawn_blocking(move || verify_sha256(&part_c, sha))
        .await
        .map_err(|e| e.to_string())??;
    if !ok {
        let _ = fs::remove_file(&part);
        return Err(format!("SHA-256 mismatch for {} — corrupt download removed.", spec.file));
    }

    fs::rename(&part, &dest).map_err(|e| e.to_string())?;
    emit_progress(&app, JobProgressEvent { job_id: job_id.clone(), pct: 100.0, speed: "verified".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1 });
    emit_log(&app, &job_id, format!("Verified OK: {}", clean_win_path(&dest)));
    Ok(clean_win_path(&dest))
}

pub fn delete_model(model_id: &str) -> Result<bool, String> {
    let spec = MODEL_SPECS.iter().find(|m| m.id == model_id).ok_or("Unknown model")?;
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

// ========================================================================= 1. VOICE ENHANCE (Native Rust DeepFilterNet 3 CLI!)
#[derive(Debug, Clone, Deserialize)]
pub struct EnhanceRequest {
    pub job_id: String,
    pub path: String,
    /// light (12 dB) | balanced (30 dB) | strong (100 dB)
    pub strength: String,
    /// wav | flac | mp3
    pub format: String,
    pub normalize: bool,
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
    if !info.has_audio { return Err("This file has no audio.".into()); }

    // Ensure DeepFilterNet 3 native binary (auto-downloads 26.9 MB + SHA-256 verified on first run!)
    let df_bin = PathBuf::from(download_model(app.clone(), req.job_id.clone(), "deepfilter".into(), cancel.clone()).await?);

    let tmp_dir = env::temp_dir().join(format!("amara_v4_df_{}", req.job_id));
    let _ = fs::create_dir_all(&tmp_dir);
    let in_wav = tmp_dir.join("in_48k.wav");
    let df_out_dir = tmp_dir.join("out");
    let _ = fs::create_dir_all(&df_out_dir);

    emit_log(&app, &req.job_id, "1/3 · Extracting 48 kHz WAV…");
    let r1 = run_ffmpeg_progress(
        &app, &req.job_id, &ff,
        vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
            "-i".into(), clean_win_path(&src), "-vn".into(), "-ar".into(), "48000".into(), "-ac".into(), "2".into(),
            "-c:a".into(), "pcm_s16le".into(), clean_win_path(&in_wav),
        ],
        info.duration, 1, 3, cancel.clone(),
    ).await;
    if let Err(e) = r1 { let _ = fs::remove_dir_all(&tmp_dir); return Err(e); }

    let atten = match req.strength.as_str() { "light" => "12", "strong" => "100", _ => "30" };
    emit_log(&app, &req.job_id, format!("2/3 · Running DeepFilterNet 3 (atten {atten} dB)…"));
    emit_progress(&app, JobProgressEvent { job_id: req.job_id.clone(), pct: 48.0, speed: "48 kHz AI".into(), fps: String::new(), eta_sec: None, pass: 2 });

    let mut cmd = Command::new(&df_bin);
    cmd.args(["--atten-lim", atten, "-o", &clean_win_path(&df_out_dir), &clean_win_path(&in_wav)])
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

    let src_ext = ext_lower(&src);
    let out_ext = if info.has_video {
        if src_ext == "mkv" { "mkv" } else { "mp4" }
    } else {
        match req.format.as_str() { "flac" => "flac", "mp3" => "mp3", _ => "wav" }
    };
    let out = unique_output_path(&src, &out_dir, "_enhanced", out_ext);
    let out_str = clean_win_path(&out);

    emit_log(&app, &req.job_id, "3/3 · Exporting enhanced file…");
    let mut exp: Vec<String> = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
    ];
    if info.has_video {
        exp.extend(["-i".into(), clean_win_path(&src), "-i".into(), clean_win_path(&cleaned_wav), "-map".into(), "0:v:0".into(), "-map".into(), "1:a:0".into(), "-c:v".into(), "copy".into()]);
    } else {
        exp.extend(["-i".into(), clean_win_path(&cleaned_wav)]);
    }
    if req.normalize {
        exp.extend(["-af".into(), "loudnorm=I=-16:TP=-1.5:LRA=11".into()]);
    }
    match out_ext {
        "flac" => exp.extend(["-c:a".into(), "flac".into()]),
        "mp3" => exp.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "320k".into()]),
        "wav" => exp.extend(["-c:a".into(), "pcm_s16le".into()]),
        _ => exp.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "256k".into(), "-movflags".into(), "+faststart".into()]),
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
        summary: format!("DeepFilterNet 3 ({} · {} dB)", req.strength, atten),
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
    let (dev_kind, w_cli) = find_whisper_cli(req.use_gpu)
        .ok_or("whisper-cli.exe not found in %APPDATA%\\AmaraSuite\\whisper. Download once via v3 or place whisper-cli.exe there.")?;

    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&req.path, &custom_ff)?;

    // Ensure GGML model (uses already-downloaded file or downloads + SHA-256 verifies!)
    let model_path = download_model(app.clone(), req.job_id.clone(), req.model_id.clone(), cancel.clone()).await?;

    let tmp_dir = env::temp_dir().join(format!("amara_v4_wh_{}", req.job_id));
    let _ = fs::create_dir_all(&tmp_dir);
    let wav = tmp_dir.join("audio_16k.wav");
    let out_prefix = tmp_dir.join("subs");

    emit_log(&app, &req.job_id, "1/2 · Extracting 16 kHz mono audio…");
    let r1 = run_ffmpeg_progress(
        &app, &req.job_id, &ff,
        vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
            "-i".into(), clean_win_path(&src), "-vn".into(), "-ar".into(), "16000".into(), "-ac".into(), "1".into(),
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
    if req.translate && req.model_id != "whisper_turbo" {
        w_args.push("-tr".into());
    }

    emit_log(&app, &req.job_id, format!("2/2 · Transcribing with whisper.cpp ({dev_kind})…"));
    let mut cmd = Command::new(&w_cli);
    cmd.args(&w_args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = w_cli.parent() { cmd.current_dir(dir); }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start whisper-cli: {e}"))?;
    let stderr = child.stderr.take().unwrap();
    let app_e = app.clone();
    let jid_e = req.job_id.clone();
    let err_task = tokio::spawn(async move {
        let mut ls = BufReader::new(stderr).lines();
        while let Ok(Some(l)) = ls.next_line().await {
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
    });

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("CANCELLED".into());
        }
        if let Ok(Some(st)) = child.try_wait() {
            let _ = err_task.await;
            if !st.success() {
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err(format!("whisper-cli exited with code {:?}", st.code()));
            }
            break;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }

    let generated = tmp_dir.join(format!("subs.{fmt_ext}"));
    if !generated.is_file() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err("Subtitle file was not produced.".into());
    }

    let final_out: PathBuf;
    if req.output_mode == "burn" && info.has_video {
        final_out = unique_output_path(&src, &out_dir, "_subtitled", "mp4");
        let esc_srt = clean_win_path(&generated).replace('\\', "/").replace(':', "\\:");
        emit_log(&app, &req.job_id, "Burning subtitles into video…");
        let rb = run_ffmpeg_progress(
            &app, &req.job_id, &ff,
            vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-i".into(), clean_win_path(&src),
                "-vf".into(), format!("subtitles='{esc_srt}'"),
                "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "20".into(),
                "-c:a".into(), "copy".into(), "-movflags".into(), "+faststart".into(),
                clean_win_path(&final_out),
            ],
            info.duration, 1, 1, cancel,
        ).await;
        let _ = fs::remove_dir_all(&tmp_dir);
        if let Err(e) = rb { let _ = fs::remove_file(&final_out); return Err(e); }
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
    pub target_fps: u32, // 60 | 120 | etc.
    pub engine: String,  // rife | cpu
    pub model: String,   // rife-v4.6 | rife-v4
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
    let info = probe_media(&req.path, &custom_ff)?;
    if !info.has_video || info.duration <= 0.05 { return Err("Invalid video.".into()); }

    let tfps = req.target_fps.clamp(24, 240);
    let out = unique_output_path(&src, &out_dir, &format!("_{tfps}fps"), "mp4");
    let out_str = clean_win_path(&out);

    if req.engine == "rife" {
        if let Some((rife_exe, avail)) = find_rife() {
            let chosen_model = if avail.contains(&req.model) { req.model.clone() } else { avail[0].clone() };
            let tmp = env::temp_dir().join(format!("amara_v4_rife_{}", req.job_id));
            let in_dir = tmp.join("in");
            let out_dir_f = tmp.join("out");
            let _ = fs::create_dir_all(&in_dir);
            let _ = fs::create_dir_all(&out_dir_f);

            emit_log(&app, &req.job_id, "1/3 · Extracting source frames…");
            let r1 = run_ffmpeg_progress(
                &app, &req.job_id, &ff,
                vec![
                    "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                    "-progress".into(), "pipe:1".into(), "-nostats".into(),
                    "-i".into(), clean_win_path(&src), "-qscale:v".into(), "2".into(),
                    clean_win_path(&in_dir.join("%08d.jpg")),
                ],
                info.duration, 1, 3, cancel.clone(),
            ).await;
            if let Err(e) = r1 { let _ = fs::remove_dir_all(&tmp); return Err(e); }

            let src_fps = if info.fps > 1.0 { info.fps } else { 30.0 };
            let in_count = fs::read_dir(&in_dir).map(|d| d.count()).unwrap_or(0) as f64;
            let target_count = ((in_count * (tfps as f64 / src_fps)).round() as usize).max(2);

            emit_log(&app, &req.job_id, format!("2/3 · RIFE Vulkan ({chosen_model}) -> {target_count} frames…"));
            let mut cmd = Command::new(&rife_exe);
            cmd.args([
                "-i", &clean_win_path(&in_dir),
                "-o", &clean_win_path(&out_dir_f),
                "-n", &target_count.to_string(),
                "-m", &chosen_model,
                "-j", "2:2:4",
                "-f", "%08d.jpg",
            ])
            .current_dir(rife_exe.parent().unwrap_or(Path::new(".")))
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            #[cfg(target_os = "windows")]
            cmd.creation_flags(CREATE_NO_WINDOW);

            let mut child = cmd.spawn().map_err(|e| format!("Failed to start RIFE: {e}"))?;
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

            emit_log(&app, &req.job_id, "3/3 · Encoding interpolated video…");
            let r3 = run_ffmpeg_progress(
                &app, &req.job_id, &ff,
                vec![
                    "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                    "-progress".into(), "pipe:1".into(), "-nostats".into(),
                    "-framerate".into(), tfps.to_string(),
                    "-i".into(), clean_win_path(&out_dir_f.join("%08d.jpg")),
                    "-i".into(), clean_win_path(&src),
                    "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into(),
                    "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "19".into(),
                    "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "copy".into(), "-shortest".into(),
                    "-movflags".into(), "+faststart".into(),
                    out_str.clone(),
                ],
                info.duration, 3, 3, cancel,
            ).await;
            let _ = fs::remove_dir_all(&tmp);
            if let Err(e) = r3 { let _ = fs::remove_file(&out); return Err(e); }

            let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
            return Ok(MediaJobResult {
                job_id: req.job_id, tool: "interpolate".into(),
                output_name: out.file_name().and_then(|n| n.to_str()).unwrap_or("out.mp4").into(),
                output_path: out_str, before_bytes: before, after_bytes: after,
                elapsed_sec: started.elapsed().as_secs_f64(),
                summary: format!("RIFE Vulkan ({chosen_model}) · {tfps} fps"),
            });
        }
    }

    // CPU fallback (FFmpeg minterpolate)
    emit_log(&app, &req.job_id, format!("CPU minterpolate -> {tfps} fps…"));
    let r = run_ffmpeg_progress(
        &app, &req.job_id, &ff,
        vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
            "-i".into(), clean_win_path(&src),
            "-vf".into(), format!("minterpolate=fps={tfps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1"),
            "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "20".into(),
            "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "copy".into(),
            "-movflags".into(), "+faststart".into(),
            out_str.clone(),
        ],
        info.duration, 1, 1, cancel,
    ).await;
    if let Err(e) = r { let _ = fs::remove_file(&out); return Err(e); }
    let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    Ok(MediaJobResult {
        job_id: req.job_id, tool: "interpolate".into(),
        output_name: out.file_name().and_then(|n| n.to_str()).unwrap_or("out.mp4").into(),
        output_path: out_str, before_bytes: before, after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("CPU minterpolate · {tfps} fps"),
    })
}

// ========================================================================= 4. ON-DEMAND ONNX BRIDGE (Upscale / Vocals / BgRemove / Erase)
#[derive(Debug, Clone, Deserialize)]
pub struct OnnxTaskRequest {
    pub job_id: String,
    /// upscale | vocals | bgremove | erase
    pub tool: String,
    pub path: String,
    pub model: String,
    pub scale: Option<u32>,
    pub bg_mode: Option<String>,
    pub bg_color: Option<String>,
    pub stems: Option<String>, // "2" | "4"
    pub mask_data_url: Option<String>,
}

pub async fn run_onnx_bridge(
    app: AppHandle,
    req: OnnxTaskRequest,
    out_dir: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let (py_bin, repo_dir) = find_onnx_bridge()
        .ok_or("ONNX Runtime bridge requires a local Amara Python runtime (native Rust `ort` migration is next!).")?;

    let tmp_dir = env::temp_dir().join(format!("amara_v4_onnx_{}", req.job_id));
    let _ = fs::create_dir_all(&tmp_dir);

    let mut mask_file = String::new();
    if let Some(ref data_url) = req.mask_data_url {
        if let Some((_, b64)) = data_url.split_once(",") {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| format!("Invalid mask PNG: {e}"))?;
            let mp = tmp_dir.join("mask.png");
            fs::write(&mp, bytes).map_err(|e| e.to_string())?;
            mask_file = clean_win_path(&mp);
        }
    }

    let script = r##"
import json, sys
from pathlib import Path
cfg = json.loads(sys.argv[1])
from amara import ai_jobs as aj, paths as p_mod
if cfg.get("out_dir"):
    out_p = Path(cfg["out_dir"])
    out_p.mkdir(parents=True, exist_ok=True)
    p_mod.output_dir = lambda: out_p
    aj.output_dir = lambda: out_p
tool = cfg["tool"]
src = cfg["path"]
if tool == "erase":
    from PIL import Image
    mask = Image.open(cfg["mask"]).convert("L")
    job = aj.EraseJob(src, mask, out_fmt="same")
elif tool == "bgremove":
    mdl = cfg.get("model") or "isnet"
    opts = {
        "method": "ai",
        "model": "isnet" if mdl == "rvm" else mdl,
        "vmodel": mdl if mdl in ("rvm", "modnet") else "rvm",
        "bg": cfg.get("bg_mode") or "transparent",
        "bg_color": cfg.get("bg_color") or "#00ff00",
    }
    job = aj.BgRemoveJob([src], opts)
elif tool == "vocals":
    mode = "four" if cfg.get("stems") == "4" else "two"
    job = aj.VocalSplitJob(src, {"mode": mode})
elif tool == "upscale":
    scale = f"{int(cfg.get('scale') or 2)}x"
    job = aj.UpscaleJob([src], {"model": cfg.get("model") or "up_general", "scale": scale})
else:
    raise RuntimeError(f"Unsupported tool: {tool}")
def on_prog(p):
    val = float(p)
    if 0.0 <= val <= 1.0 and isinstance(p, float):
        val *= 100.0
    print(f"AMARA_P:{val}", flush=True)
def on_log(m): print(f"AMARA_L:{m}", flush=True)
if hasattr(job, "progress"): job.progress.connect(on_prog)
if hasattr(job, "log"): job.log.connect(on_log)
res = job.work()
out_path = res[1] if isinstance(res, tuple) and len(res) > 1 else str(res)
summary = res[0] if isinstance(res, tuple) and len(res) > 0 else "Done"
print("AMARA_OK:" + json.dumps({"out": str(out_path), "summary": str(summary)}), flush=True)
"##;

    let payload = serde_json::json!({
        "tool": req.tool,
        "path": req.path,
        "model": req.model,
        "scale": req.scale.unwrap_or(2),
        "bg_mode": req.bg_mode.unwrap_or_else(|| "transparent".into()),
        "bg_color": req.bg_color.unwrap_or_else(|| "#00ff00".into()),
        "stems": req.stems.unwrap_or_else(|| "2".into()),
        "mask": mask_file,
        "out_dir": out_dir,
    });

    emit_log(&app, &req.job_id, format!("Launching ONNX DirectML worker ({})…", req.tool));
    let mut cmd = Command::new(&py_bin);
    cmd.args(["-u", "-c", script, &payload.to_string()])
        .current_dir(&repo_dir)
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start ONNX worker: {e}"))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();

    let app_e = app.clone();
    let jid_e = req.job_id.clone();
    let err_task = tokio::spawn(async move {
        let mut ls = BufReader::new(stderr).lines();
        let mut tail = Vec::new();
        while let Ok(Some(l)) = ls.next_line().await {
            if tail.len() >= 12 { tail.remove(0); }
            tail.push(l.clone());
            if !l.trim().is_empty() { emit_log(&app_e, &jid_e, l); }
        }
        tail.join("\n")
    });

    let mut ls = BufReader::new(stdout).lines();
    let mut ok_json: Option<serde_json::Value> = None;

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            let _ = fs::remove_dir_all(&tmp_dir);
            return Err("CANCELLED".into());
        }
        match tokio::time::timeout(Duration::from_millis(120), ls.next_line()).await {
            Ok(Ok(Some(line))) => {
                if let Some(p) = line.strip_prefix("AMARA_P:") {
                    if let Ok(v) = p.trim().parse::<f64>() {
                        emit_progress(&app, JobProgressEvent {
                            job_id: req.job_id.clone(), pct: v.clamp(0.0, 99.5),
                            speed: "ONNX".into(), fps: String::new(), eta_sec: None, pass: 1,
                        });
                    }
                } else if let Some(m) = line.strip_prefix("AMARA_L:") {
                    emit_log(&app, &req.job_id, m.trim().to_string());
                } else if let Some(j) = line.strip_prefix("AMARA_OK:") {
                    ok_json = serde_json::from_str(j.trim()).ok();
                }
            }
            Ok(Ok(None)) | Ok(Err(_)) => break,
            Err(_) => {}
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let err_tail = err_task.await.unwrap_or_default();
    let _ = fs::remove_dir_all(&tmp_dir);

    if !status.success() {
        return Err(if err_tail.is_empty() { format!("ONNX worker exited ({:?})", status.code()) } else { err_tail });
    }
    let val = ok_json.ok_or("ONNX worker finished without returning an output path.")?;
    let out_path_str = val.get("out").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let summary = val.get("summary").and_then(|v| v.as_str()).unwrap_or("Done").to_string();
    let out_p = PathBuf::from(&out_path_str);
    let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);

    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: req.tool,
        output_name: out_p.file_name().and_then(|n| n.to_str()).unwrap_or("output").into(),
        output_path: clean_win_path(&out_p),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
