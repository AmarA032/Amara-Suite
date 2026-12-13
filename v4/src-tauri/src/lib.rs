mod ai_engine;
mod audio_dsp;
mod audio_tap;
mod captions;
mod clicker;
mod compress;
mod downloader;
mod encode;
mod ffmpeg;
mod history;
mod hwmon;
mod i18n;
mod imaging;
mod installer;
mod media_jobs;
mod onnx_audio;
mod onnx_rt;
mod onnx_upscale;
mod onnx_vision;
mod reframe;
mod rust_tools;
mod settings;
mod system;
mod updater;

use ai_engine::{
    delete_all_models, delete_model, download_model, inspect_ai_inventory, remove_rife,
    run_enhance, run_interpolate, run_onnx_preview, run_onnx_task, run_subtitles, AiInventory,
    EnhanceRequest, InterpolateRequest, OnnxPreviewResult, OnnxTaskRequest, SubtitlesRequest,
};
use audio_dsp::{analyze_audio_file, fast_waveform, peaks_to_le_bytes, AudioAnalysis};
use audio_tap::AudioTapController;
use captions::CaptionStyle;
use clicker::{ClickerConfig, ClickerController, ClickerStateEvent};
use compress::{run_compress_job, CompressRequest, CompressResult};
use downloader::{fetch_video_meta, inspect_ytdlp, run_download, DownloadRequest, VideoMeta, YtdlpStatus};
use encode::{preview_encode_command, run_advanced_encode, AdvancedEncodeRequest, EncodeOptions, EncodePreviewResult};
use ffmpeg::{inspect_ffmpeg, probe_media, FfmpegStatus, MediaInfo};
use history::{reveal_in_folder, HistoryEntry, HistoryStore};
use hwmon::{sample_hw, HwSnapshot};
use i18n::{load_bundle, LocaleBundle};
use imaging::{
    build_qr_preview, render_fast_thumbnail, run_batch_images, save_qr_file, BatchImageRequest,
    BatchImageResult, QrPreview, QrRequest,
};
use installer::{check_missing_deps, install_component, DepCheckRequest, MissingComponent};
use media_jobs::{
    run_convert, run_cut, run_gif, run_normalize, run_speed, run_vertical,
    ConvertRequest, CutRequest, GifRequest, MediaJobResult, NormalizeRequest, SpeedRequest, VerticalRequest,
};
use rust_tools::{
    generate_cube_text, inspect_metadata, parse_cube_file, run_lut_export, scan_duplicates,
    strip_metadata_batch, trash_files, DedupeScanRequest, DedupeScanResult, ExifStripRequest,
    ExifStripResult, GradeParams, LutExportRequest, MetaInspectResult, ParsedCubePreview,
    TrashResult,
};
use updater::{check_for_update, download_and_apply_update, UpdateInfo};
use serde::Serialize;
use serde_json::{Map, Value};
use settings::{all_themes, data_dir, desktop_dir, special_themes, ufuk_theme, SettingsStore, ThemeDef};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{ProgressBarState, ProgressBarStatus};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

pub struct AppState {
    boot: Instant,
    settings: Mutex<SettingsStore>,
    history: Mutex<HistoryStore>,
    ffmpeg_cache: Mutex<Option<(String, FfmpegStatus)>>,
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    initial_files: Mutex<Vec<String>>,
    clicker: ClickerController,
    audio_tap: AudioTapController,
    window_frame: Mutex<(String, bool)>,
}

impl AppState {
    fn register_job(&self, job_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.active_jobs
            .lock()
            .unwrap()
            .insert(job_id.to_string(), flag.clone());
        flag
    }

    fn finish_job(&self, job_id: &str) {
        self.active_jobs.lock().unwrap().remove(job_id);
    }

    fn record_media_result(&self, tool: &str, input_name: String, ok: &MediaJobResult) {
        self.settings.lock().unwrap().increment_tool_use(tool);
        self.history.lock().unwrap().push(HistoryEntry {
            tool: tool.into(),
            input_name,
            output_path: ok.output_path.clone(),
            output_name: ok.output_name.clone(),
            summary: ok.summary.clone(),
            before_bytes: ok.before_bytes,
            after_bytes: ok.after_bytes,
            timestamp: 0,
        });
    }

    async fn resolve_hw_encoder(&self, custom_ff: &str) -> Option<String> {
        if let Some((k, st)) = self.ffmpeg_cache.lock().unwrap().clone() {
            if k == custom_ff {
                return st.hw_encoder;
            }
        }
        let ff_c = custom_ff.to_string();
        if let Ok(st) = tokio::task::spawn_blocking(move || inspect_ffmpeg(&ff_c)).await {
            let hw = st.hw_encoder.clone();
            *self.ffmpeg_cache.lock().unwrap() = Some((custom_ff.to_string(), st));
            return hw;
        }
        None
    }
}

fn file_basename(p: &str) -> String {
    Path::new(p)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(p)
        .to_string()
}

#[derive(Debug, Serialize)]
pub struct BootstrapPayload {
    pub version: &'static str,
    pub boot_ms: u64,
    pub platform: &'static str,
    pub data_dir: String,
    pub desktop_dir: String,
    pub settings: Map<String, Value>,
    pub themes: Vec<ThemeDef>,
    pub ufuk_theme: ThemeDef,
    pub special_themes: Vec<ThemeDef>,
    pub locale: LocaleBundle,
    pub history: Vec<HistoryEntry>,
    pub initial_files: Vec<String>,
    pub autostart_active: bool,
}

#[tauri::command]
fn get_bootstrap(state: State<'_, AppState>) -> BootstrapPayload {
    let mut settings_map = state.settings.lock().unwrap().data.clone();
    let autostart_active = system::get_autostart();
    settings_map.insert("autostart".into(), Value::Bool(autostart_active));
    let req_lang = settings_map.get("language").and_then(Value::as_str).unwrap_or("");
    let locale = load_bundle(req_lang);
    let history = state.history.lock().unwrap().items.clone();
    let initial_files = std::mem::take(&mut *state.initial_files.lock().unwrap());
    BootstrapPayload {
        version: env!("CARGO_PKG_VERSION"),
        boot_ms: state.boot.elapsed().as_millis() as u64,
        platform: std::env::consts::OS,
        data_dir: data_dir().to_string_lossy().to_string(),
        desktop_dir: desktop_dir().to_string_lossy().to_string(),
        settings: settings_map,
        themes: all_themes(),
        ufuk_theme: ufuk_theme(),
        special_themes: special_themes(),
        locale,
        history,
        initial_files,
        autostart_active,
    }
}

#[tauri::command]
fn cmd_set_autostart(enabled: bool, state: State<'_, AppState>) -> Result<bool, String> {
    let actual = system::set_autostart(enabled, true)?;
    let mut patch = HashMap::new();
    patch.insert("autostart".into(), Value::Bool(actual));
    let _ = state.settings.lock().unwrap().patch(patch);
    Ok(actual)
}

#[tauri::command]
fn cmd_power_action(action: String, app: AppHandle) -> Result<(), String> {
    if action == "quit" {
        app.exit(0);
        return Ok(());
    }
    system::execute_power_action(&action)
}

#[tauri::command]
fn cmd_notify(title: String, body: String) {
    system::send_system_notification(&title, &body);
}

#[tauri::command]
async fn cmd_check_update(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    let res = check_for_update().await;
    if res.is_ok() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut patch = HashMap::new();
        patch.insert("update_checked".into(), Value::from(now));
        let _ = state.settings.lock().unwrap().patch(patch);
    }
    res
}

#[tauri::command]
async fn cmd_apply_update(
    info: UpdateInfo,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let cancel = state.register_job("__app_update__");
    let res = download_and_apply_update(app, info, cancel).await;
    state.finish_job("__app_update__");
    res
}

#[tauri::command]
fn cmd_sync_window_frame(
    bg_hex: String,
    is_dark: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) {
    if let Ok(mut guard) = state.window_frame.lock() {
        *guard = (bg_hex.clone(), is_dark);
    }
    #[cfg(target_os = "windows")]
    if let Some(w) = app.get_webview_window("main") {
        if let Ok(hwnd) = w.hwnd() {
            system::apply_window_frame_style(hwnd.0 as isize, &bg_hex, is_dark, true);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
}

#[tauri::command]
fn get_locale(lang: String) -> LocaleBundle {
    load_bundle(&lang)
}

#[tauri::command]
fn save_settings(
    patch: HashMap<String, Value>,
    state: State<'_, AppState>,
) -> Result<Map<String, Value>, String> {
    let ff_changed = patch.contains_key("ffmpeg_path");
    let updated = state.settings.lock().unwrap().patch(patch)?;
    if ff_changed { *state.ffmpeg_cache.lock().unwrap() = None; }
    Ok(updated)
}

#[tauri::command]
fn set_taskbar_progress(app: AppHandle, pct: Option<u64>, mode: Option<String>) {
    let Some(win) = app.get_webview_window("main") else { return; };
    let status = match mode.as_deref() {
        Some("normal") => ProgressBarStatus::Normal,
        Some("error") => ProgressBarStatus::Error,
        Some("indeterminate") => ProgressBarStatus::Indeterminate,
        _ => ProgressBarStatus::None,
    };
    let _ = win.set_progress_bar(ProgressBarState {
        status: Some(status),
        progress: pct.map(|v| v.min(100)),
    });
}

#[tauri::command]
async fn get_ffmpeg_status(refresh: Option<bool>, state: State<'_, AppState>) -> Result<FfmpegStatus, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    if !refresh.unwrap_or(false) {
        if let Some((cached_key, cached)) = state.ffmpeg_cache.lock().unwrap().clone() {
            if cached_key == custom { return Ok(cached); }
        }
    }
    let key = custom.clone();
    let status = tokio::task::spawn_blocking(move || inspect_ffmpeg(&custom))
        .await.map_err(|e| e.to_string())?;
    *state.ffmpeg_cache.lock().unwrap() = Some((key, status.clone()));
    Ok(status)
}

#[tauri::command]
async fn cmd_probe_media(path: String, state: State<'_, AppState>) -> Result<MediaInfo, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    tokio::task::spawn_blocking(move || probe_media(&path, &custom))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_compress(req: CompressRequest, app: AppHandle, state: State<'_, AppState>) -> Result<CompressResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let hw_enc = if req.enc_mode.as_deref() == Some("cpu") || req.mode == "target" { None } else { state.resolve_hw_encoder(&custom_ff).await };
    let jid = req.job_id.clone();
    let input_name = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_compress_job(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res {
        state.settings.lock().unwrap().increment_tool_use("compress");
        state.history.lock().unwrap().push(HistoryEntry {
            tool: "compress".into(), input_name,
            output_path: ok.output_path.clone(), output_name: ok.output_name.clone(),
            summary: format!("{} · -{:.0}%", ok.encoder_used, ok.saved_pct.max(0.0)),
            before_bytes: ok.before_bytes, after_bytes: ok.after_bytes, timestamp: 0,
        });
    }
    res
}

#[tauri::command]
async fn start_convert(req: ConvertRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let hw_enc = if req.enc_mode.as_deref() == Some("cpu") { None } else { state.resolve_hw_encoder(&custom_ff).await };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_convert(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("convert", iname, ok); }
    res
}

#[tauri::command]
async fn cmd_waveform(path: String, buckets: Option<usize>, state: State<'_, AppState>) -> Result<Vec<f32>, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    tokio::task::spawn_blocking(move || fast_waveform(Path::new(&path), buckets.unwrap_or(280), &custom))
        .await.map_err(|e| e.to_string())?
}

/// Zero-copy binary waveform command (`Float32Array` little-endian over Tauri 2 IPC).
#[tauri::command]
async fn cmd_waveform_bin(path: String, buckets: Option<usize>, state: State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let bytes = tokio::task::spawn_blocking(move || {
        fast_waveform(Path::new(&path), buckets.unwrap_or(280), &custom).map(|p| peaks_to_le_bytes(&p))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Pure-Rust single-pass streaming audio intelligence (`symphonia` SIMD + `ebur128` + `rustfft`).
#[tauri::command]
async fn cmd_analyze_audio(path: String, buckets: Option<usize>, state: State<'_, AppState>) -> Result<AudioAnalysis, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    tokio::task::spawn_blocking(move || analyze_audio_file(Path::new(&path), buckets.unwrap_or(200), &custom))
        .await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_cut(req: CutRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_cut(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("cut", iname, ok); }
    res
}

#[tauri::command]
async fn start_speed(req: SpeedRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_speed(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("speed", iname, ok); }
    res
}

#[tauri::command]
async fn start_vertical(req: VerticalRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_vertical(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("vertical", iname, ok); }
    res
}

#[tauri::command]
async fn start_gif(req: GifRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_gif(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("gif", iname, ok); }
    res
}

#[tauri::command]
async fn start_normalize(req: NormalizeRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_normalize(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("normalize", iname, ok); }
    res
}

#[tauri::command]
async fn get_ytdlp_status() -> Result<YtdlpStatus, String> {
    tokio::task::spawn_blocking(inspect_ytdlp).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_video_meta(url: String) -> Result<VideoMeta, String> {
    tokio::task::spawn_blocking(move || fetch_video_meta(&url)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_download(req: DownloadRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let url_label = req.url.clone();
    let cancel = state.register_job(&jid);
    let res = run_download(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("download", url_label, ok); }
    res
}

#[tauri::command]
async fn start_batch_images(req: BatchImageRequest, app: AppHandle, state: State<'_, AppState>) -> Result<BatchImageResult, String> {
    let out_dir = state.settings.lock().unwrap().get_str("output_dir");
    let jid = req.job_id.clone();
    let cancel = state.register_job(&jid);
    let res = run_batch_images(app, req, out_dir, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res {
        if ok.ok_count > 0 && !ok.last_output.is_empty() {
            state.settings.lock().unwrap().increment_tool_use("images");
            state.history.lock().unwrap().push(HistoryEntry {
                tool: "images".into(), input_name: format!("{} image(s)", ok.ok_count),
                output_path: ok.last_output.clone(), output_name: file_basename(&ok.last_output),
                summary: format!("{} ok, {} failed", ok.ok_count, ok.fail_count),
                before_bytes: ok.before_total, after_bytes: ok.after_total, timestamp: 0,
            });
        }
    }
    res
}

#[tauri::command]
fn cmd_qr_preview(req: QrRequest) -> Result<QrPreview, String> { build_qr_preview(&req) }

#[tauri::command]
fn cmd_qr_save(req: QrRequest, out_path: String, is_svg: bool) -> Result<String, String> {
    save_qr_file(&req, &PathBuf::from(out_path), is_svg)
}

#[tauri::command]
fn clicker_status(state: State<'_, AppState>) -> ClickerStateEvent { state.clicker.status() }
#[tauri::command]
fn clicker_update(cfg: ClickerConfig, state: State<'_, AppState>) { state.clicker.update_config(cfg); }
#[tauri::command]
fn clicker_start(cfg: ClickerConfig, app: AppHandle, state: State<'_, AppState>) { state.clicker.start(app, cfg); }
#[tauri::command]
fn clicker_stop(app: AppHandle, state: State<'_, AppState>) { state.clicker.stop(&app); }

// --- Phase 3 AI commands ---
#[tauri::command]
async fn get_ai_inventory() -> Result<AiInventory, String> {
    tokio::task::spawn_blocking(inspect_ai_inventory).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_check_missing_deps(
    req: DepCheckRequest,
    state: State<'_, AppState>,
) -> Result<Vec<MissingComponent>, String> {
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    tokio::task::spawn_blocking(move || check_missing_deps(&req, &custom_ff))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_install_component(
    job_id: String,
    component_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let cancel = state.register_job(&job_id);
    let is_ff = component_id == "ffmpeg";
    let res = install_component(app, job_id.clone(), component_id, custom_ff, cancel).await;
    state.finish_job(&job_id);
    if is_ff && res.is_ok() {
        *state.ffmpeg_cache.lock().unwrap() = None;
    }
    res
}

#[tauri::command]
async fn cmd_download_model(job_id: String, model_id: String, app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let cancel = state.register_job(&job_id);
    let res = download_model(app, job_id.clone(), model_id, cancel).await;
    state.finish_job(&job_id);
    res
}

#[tauri::command]
fn cmd_delete_model(model_id: String) -> Result<bool, String> { delete_model(&model_id) }

#[tauri::command]
async fn start_enhance(req: EnhanceRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_enhance(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("enhance", iname, ok); }
    res
}

#[tauri::command]
async fn start_subtitles(req: SubtitlesRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_subtitles(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("subtitles", iname, ok); }
    res
}

#[tauri::command]
async fn start_interpolate(req: InterpolateRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = { let s = state.settings.lock().unwrap(); (s.get_str("output_dir"), s.get_str("ffmpeg_path")) };
    let jid = req.job_id.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_interpolate(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("interpolate", iname, ok); }
    res
}

#[tauri::command]
async fn start_onnx_task(req: OnnxTaskRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone(); let tool = req.tool.clone(); let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_onnx_task(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result(&tool, iname, ok); }
    res
}

#[tauri::command]
fn cancel_job(job_id: String, state: State<'_, AppState>) -> bool {
    if let Some(flag) = state.active_jobs.lock().unwrap().get(&job_id) {
        flag.store(true, Ordering::Relaxed);
        return true;
    }
    false
}

#[tauri::command]
fn get_history(state: State<'_, AppState>) -> Vec<HistoryEntry> { state.history.lock().unwrap().items.clone() }
#[tauri::command]
fn clear_history(state: State<'_, AppState>) { state.history.lock().unwrap().clear(); }
#[tauri::command]
fn cmd_reveal_file(path: String) -> Result<(), String> { reveal_in_folder(&path) }

#[tauri::command]
fn cmd_hw_stats() -> HwSnapshot {
    sample_hw()
}

#[tauri::command]
fn cmd_set_audio_tap(app: AppHandle, state: State<'_, AppState>, enabled: bool) {
    state.audio_tap.set_enabled(&app, enabled);
}

#[tauri::command]
fn cmd_delete_all_models(tool: Option<String>) -> Result<u64, String> {
    delete_all_models(tool.as_deref())
}

#[tauri::command]
fn cmd_remove_rife() -> Result<bool, String> {
    remove_rife()
}

#[tauri::command]
fn cmd_caption_fonts() -> Vec<String> {
    captions::available_fonts()
}

#[tauri::command]
async fn cmd_preview_caption(
    state: State<'_, AppState>,
    video_path: Option<String>,
    style: CaptionStyle,
    sample_text: String,
    lang: String,
) -> Result<String, String> {
    use base64::Engine;
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let bytes = tokio::task::spawn_blocking(move || {
        captions::render_caption_preview_jpeg(video_path.as_deref(), &style, &sample_text, &lang, &custom_ff)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

#[tauri::command]
async fn cmd_grab_frame(
    state: State<'_, AppState>,
    path: String,
    time_sec: Option<f64>,
    max_w: Option<u32>,
) -> Result<String, String> {
    use base64::Engine;
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let ts = time_sec.unwrap_or(0.0);
    let mw = max_w.unwrap_or(960);
    let bytes = tokio::task::spawn_blocking(move || media_jobs::grab_video_frame_jpeg(&path, ts, mw, &custom_ff))
        .await
        .map_err(|e| e.to_string())??;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

#[tauri::command]
async fn cmd_grab_filmstrip(
    state: State<'_, AppState>,
    path: String,
    count: Option<u32>,
    thumb_w: Option<u32>,
) -> Result<Vec<String>, String> {
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let n = count.unwrap_or(12);
    let tw = thumb_w.unwrap_or(120);
    tokio::task::spawn_blocking(move || media_jobs::grab_filmstrip_data_urls(&path, n, tw, &custom_ff))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_preview_onnx(
    app: AppHandle,
    state: State<'_, AppState>,
    req: OnnxTaskRequest,
    time_sec: Option<f64>,
) -> Result<OnnxPreviewResult, String> {
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let cancel = Arc::new(AtomicBool::new(false));
    run_onnx_preview(app, req, time_sec.unwrap_or(0.5), custom_ff, cancel).await
}

/// Zero-copy binary thumbnail command (`ArrayBuffer` over Tauri 2 IPC — avoids base64 +33% inflation).
#[tauri::command]
async fn cmd_preview_thumb(path: String, max_side: Option<u32>) -> Result<tauri::ipc::Response, String> {
    let pb = PathBuf::from(path);
    let max_s = max_side.unwrap_or(1024);
    let (bytes, _mime) = tokio::task::spawn_blocking(move || render_fast_thumbnail(&pb, max_s))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn cmd_dedupe_scan(req: DedupeScanRequest) -> Result<DedupeScanResult, String> {
    tokio::task::spawn_blocking(move || scan_duplicates(&req))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_trash_files(paths: Vec<String>) -> Result<TrashResult, String> {
    tokio::task::spawn_blocking(move || trash_files(&paths))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_inspect_exif(path: String) -> Result<MetaInspectResult, String> {
    tokio::task::spawn_blocking(move || inspect_metadata(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_strip_exif(req: ExifStripRequest, state: State<'_, AppState>) -> Result<ExifStripResult, String> {
    let out_dir = state.settings.lock().unwrap().get_str("output_dir");
    tokio::task::spawn_blocking(move || strip_metadata_batch(&req, &out_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_parse_cube_lut(path: String) -> Result<ParsedCubePreview, String> {
    tokio::task::spawn_blocking(move || {
        let lut = parse_cube_file(Path::new(&path))?;
        Ok(ParsedCubePreview {
            title: lut.title,
            size: lut.size,
            path,
            data: lut.data,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_export_cube_lut(out_path: String, title: String, grade: GradeParams) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let base_cube = match grade.cube_path.as_deref() {
            Some(cp) if !cp.trim().is_empty() => Some(parse_cube_file(Path::new(cp.trim()))?),
            _ => None,
        };
        let txt = generate_cube_text(&grade, base_cube.as_ref(), 33, &title);
        std::fs::write(&out_path, txt).map_err(|e| e.to_string())?;
        Ok(out_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_lut_export(req: LutExportRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let hw_enc = state.resolve_hw_encoder(&custom_ff).await;
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_lut_export(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("lut", iname, ok); }
    res
}

#[tauri::command]
async fn cmd_preview_encode(path: Option<String>, opts: EncodeOptions, state: State<'_, AppState>) -> Result<EncodePreviewResult, String> {
    let custom_ff = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let hw_enc = state.resolve_hw_encoder(&custom_ff).await;
    tokio::task::spawn_blocking(move || preview_encode_command(path.as_deref(), &opts, &custom_ff, hw_enc.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_advanced_encode(req: AdvancedEncodeRequest, app: AppHandle, state: State<'_, AppState>) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let hw_enc = state.resolve_hw_encoder(&custom_ff).await;
    let jid = req.job_id.clone();
    let tool = req.tool.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_advanced_encode(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result(&tool, iname, ok); }
    res
}

#[tauri::command]
fn validate_url(raw: String) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() >= 2000 || s.chars().any(char::is_whitespace) { return false; }
    match url::Url::parse(s) {
        Ok(u) => matches!(u.scheme(), "http" | "https") && u.host_str().is_some(),
        Err(_) => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let raw_args: Vec<String> = std::env::args().collect();
    let start_hidden = raw_args.iter().any(|a| a == "--tray");
    let init_files = system::extract_cli_files(&raw_args);

    let store = SettingsStore::load();
    let want_auto = store.data.get("autostart").and_then(Value::as_bool).unwrap_or(false);
    let _ = system::sync_autostart_if_enabled(want_auto, true);
    let hk = store.get_str("clicker_hotkey");
    let app_state = AppState {
        boot: Instant::now(),
        settings: Mutex::new(store),
        history: Mutex::new(HistoryStore::load()),
        ffmpeg_cache: Mutex::new(None),
        active_jobs: Mutex::new(HashMap::new()),
        initial_files: Mutex::new(init_files),
        clicker: ClickerController::new(hk),
        audio_tap: AudioTapController::new(),
        window_frame: Mutex::new(("#000000".into(), true)),
    };

    tauri::Builder::default()
        .manage(app_state)
        .register_asynchronous_uri_scheme_protocol("amara", |_ctx, req, responder| {
            let uri_s = req.uri().to_string();
            tauri::async_runtime::spawn_blocking(move || {
                let err_resp = |code: u16, msg: &str| {
                    tauri::http::Response::builder()
                        .status(code)
                        .header("Content-Type", "text/plain")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(msg.as_bytes().to_vec())
                        .unwrap()
                };
                let Ok(parsed) = url::Url::parse(&uri_s) else {
                    responder.respond(err_resp(400, "Bad URI"));
                    return;
                };
                let mut file_path = String::new();
                let mut max_side = 640u32;
                for (k, v) in parsed.query_pairs() {
                    if k == "p" {
                        file_path = v.into_owned();
                    } else if k == "max" {
                        if let Ok(m) = v.parse::<u32>() {
                            max_side = m.clamp(64, 2048);
                        }
                    }
                }
                if file_path.is_empty() {
                    responder.respond(err_resp(400, "Missing path"));
                    return;
                }
                let pb = PathBuf::from(&file_path);
                let ext = ffmpeg::ext_lower(&pb);
                if !pb.is_file()
                    || !matches!(
                        ext.as_str(),
                        "jpg" | "jpeg" | "png" | "webp" | "bmp" | "tif" | "tiff" | "gif" | "ico"
                    )
                {
                    responder.respond(err_resp(404, "Not an image file"));
                    return;
                }
                match render_fast_thumbnail(&pb, max_side) {
                    Ok((bytes, mime)) => {
                        let resp = tauri::http::Response::builder()
                            .status(200)
                            .header("Content-Type", mime)
                            .header("Cache-Control", "private, max-age=120")
                            .header("Access-Control-Allow-Origin", "*")
                            .body(bytes)
                            .unwrap();
                        responder.respond(resp);
                    }
                    Err(e) => responder.respond(err_resp(500, &e)),
                }
            });
        })
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files = system::extract_cli_files(&argv);
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            } else {
                let _ = app.emit("already-open", true);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            if let Some(w) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                if let Ok(hwnd) = w.hwnd() {
                    let (bg_hex, is_dark) = app
                        .state::<AppState>()
                        .window_frame
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| ("#000000".into(), true));
                    system::apply_window_frame_style(hwnd.0 as isize, &bg_hex, is_dark, true);
                }
                if start_hidden {
                    let _ = w.hide();
                }
            }
            let st = app.state::<AppState>();
            st.clicker.ensure_hotkey_watcher(app.handle().clone());

            // Native System Tray icon with Show / Quit menu
            let show_i = MenuItem::with_id(app, "show", "Open Amara Suite", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &quit_i])?;
            let mut tb = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Amara Suite v4.0")
                .on_menu_event(|app, ev| match ev.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.unminimize();
                            let _ = w.set_focus();
                        }
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tb = tb.icon(icon.clone());
            }
            let _ = tb.build(app);
            Ok(())
        })
        .on_window_event(|win, ev| {
            match ev {
                WindowEvent::Focused(true) => {
                    #[cfg(target_os = "windows")]
                    if let Ok(hwnd) = win.hwnd() {
                        let (bg_hex, is_dark) = win
                            .app_handle()
                            .state::<AppState>()
                            .window_frame
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| ("#000000".into(), true));
                        system::apply_window_frame_style(hwnd.0 as isize, &bg_hex, is_dark, false);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let st = win.app_handle().state::<AppState>();
                    st.audio_tap.stop();
                    let to_tray = st.settings.lock().unwrap().data
                        .get("close_to_tray")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if to_tray {
                        api.prevent_close();
                        let _ = win.hide();
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap, get_locale, save_settings, set_taskbar_progress,
            cmd_set_autostart, cmd_power_action, cmd_notify, cmd_sync_window_frame,
            get_ffmpeg_status, cmd_probe_media,
            start_compress, start_convert, cmd_waveform, cmd_waveform_bin, cmd_analyze_audio, start_cut, start_speed,
            start_vertical, start_gif, start_normalize,
            get_ytdlp_status, cmd_fetch_video_meta, start_download,
            start_batch_images, cmd_qr_preview, cmd_qr_save,
            clicker_status, clicker_update, clicker_start, clicker_stop,
            get_ai_inventory, cmd_check_missing_deps, cmd_install_component, cmd_download_model, cmd_delete_model,
            start_enhance, start_subtitles, start_interpolate, start_onnx_task,
            cancel_job, get_history, clear_history, cmd_reveal_file, validate_url,
            cmd_hw_stats, cmd_set_audio_tap, cmd_preview_thumb,
            cmd_delete_all_models, cmd_remove_rife, cmd_caption_fonts, cmd_preview_caption,
            cmd_grab_frame, cmd_grab_filmstrip, cmd_preview_onnx,
            cmd_dedupe_scan, cmd_trash_files, cmd_inspect_exif, cmd_strip_exif,
            cmd_parse_cube_lut, cmd_export_cube_lut, start_lut_export,
            cmd_preview_encode, start_advanced_encode,
            cmd_check_update, cmd_apply_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running Amara Suite v4");
}
