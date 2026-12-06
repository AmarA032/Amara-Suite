mod clicker;
mod compress;
mod downloader;
mod ffmpeg;
mod history;
mod i18n;
mod imaging;
mod media_jobs;
mod settings;

use clicker::{ClickerConfig, ClickerController, ClickerStateEvent};
use compress::{run_compress_job, CompressRequest, CompressResult};
use downloader::{fetch_video_meta, inspect_ytdlp, run_download, DownloadRequest, VideoMeta, YtdlpStatus};
use ffmpeg::{inspect_ffmpeg, probe_media, FfmpegStatus, MediaInfo};
use history::{reveal_in_folder, HistoryEntry, HistoryStore};
use i18n::{load_bundle, LocaleBundle};
use imaging::{build_qr_preview, run_batch_images, save_qr_file, BatchImageRequest, BatchImageResult, QrPreview, QrRequest};
use media_jobs::{
    extract_waveform, run_convert, run_cut, run_gif, run_normalize, run_speed, run_vertical,
    ConvertRequest, CutRequest, GifRequest, MediaJobResult, NormalizeRequest, SpeedRequest, VerticalRequest,
};
use serde::Serialize;
use serde_json::{Map, Value};
use settings::{all_themes, data_dir, desktop_dir, ufuk_theme, SettingsStore, ThemeDef};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Manager, State};

pub struct AppState {
    boot: Instant,
    settings: Mutex<SettingsStore>,
    history: Mutex<HistoryStore>,
    ffmpeg_cache: Mutex<Option<(String, FfmpegStatus)>>,
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    clicker: ClickerController,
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
    pub locale: LocaleBundle,
    pub history: Vec<HistoryEntry>,
}

#[tauri::command]
fn get_bootstrap(state: State<'_, AppState>) -> BootstrapPayload {
    let settings_map = state.settings.lock().unwrap().data.clone();
    let req_lang = settings_map
        .get("language")
        .and_then(Value::as_str)
        .unwrap_or("");
    let locale = load_bundle(req_lang);
    let history = state.history.lock().unwrap().items.clone();

    BootstrapPayload {
        version: env!("CARGO_PKG_VERSION"),
        boot_ms: state.boot.elapsed().as_millis() as u64,
        platform: std::env::consts::OS,
        data_dir: data_dir().to_string_lossy().to_string(),
        desktop_dir: desktop_dir().to_string_lossy().to_string(),
        settings: settings_map,
        themes: all_themes(),
        ufuk_theme: ufuk_theme(),
        locale,
        history,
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
    if ff_changed {
        *state.ffmpeg_cache.lock().unwrap() = None;
    }
    Ok(updated)
}

#[tauri::command]
async fn get_ffmpeg_status(
    refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<FfmpegStatus, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    if !refresh.unwrap_or(false) {
        if let Some((cached_key, cached)) = state.ffmpeg_cache.lock().unwrap().clone() {
            if cached_key == custom {
                return Ok(cached);
            }
        }
    }
    let key = custom.clone();
    let status = tokio::task::spawn_blocking(move || inspect_ffmpeg(&custom))
        .await
        .map_err(|e| e.to_string())?;
    *state.ffmpeg_cache.lock().unwrap() = Some((key, status.clone()));
    Ok(status)
}

#[tauri::command]
async fn cmd_probe_media(path: String, state: State<'_, AppState>) -> Result<MediaInfo, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    tokio::task::spawn_blocking(move || probe_media(&path, &custom))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_compress(
    req: CompressRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CompressResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let hw_enc = if req.enc_mode.as_deref() == Some("cpu") || req.mode == "target" {
        None
    } else {
        state.resolve_hw_encoder(&custom_ff).await
    };
    let jid = req.job_id.clone();
    let input_name = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_compress_job(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);

    if let Ok(ref ok) = res {
        state.settings.lock().unwrap().increment_tool_use("compress");
        state.history.lock().unwrap().push(HistoryEntry {
            tool: "compress".into(),
            input_name,
            output_path: ok.output_path.clone(),
            output_name: ok.output_name.clone(),
            summary: format!("{} · -{:.0}%", ok.encoder_used, ok.saved_pct.max(0.0)),
            before_bytes: ok.before_bytes,
            after_bytes: ok.after_bytes,
            timestamp: 0,
        });
    }
    res
}

#[tauri::command]
async fn start_convert(
    req: ConvertRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let hw_enc = if req.enc_mode.as_deref() == Some("cpu") {
        None
    } else {
        state.resolve_hw_encoder(&custom_ff).await
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_convert(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("convert", iname, ok); }
    res
}

#[tauri::command]
async fn cmd_waveform(
    path: String,
    buckets: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<f32>, String> {
    let custom = state.settings.lock().unwrap().get_str("ffmpeg_path");
    let count = buckets.unwrap_or(280);
    tokio::task::spawn_blocking(move || extract_waveform(&path, count, &custom))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_cut(
    req: CutRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_cut(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("cut", iname, ok); }
    res
}

#[tauri::command]
async fn start_speed(
    req: SpeedRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_speed(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("speed", iname, ok); }
    res
}

#[tauri::command]
async fn start_vertical(
    req: VerticalRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_vertical(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("vertical", iname, ok); }
    res
}

#[tauri::command]
async fn start_gif(
    req: GifRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_gif(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("gif", iname, ok); }
    res
}

#[tauri::command]
async fn start_normalize(
    req: NormalizeRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let iname = file_basename(&req.path);
    let cancel = state.register_job(&jid);
    let res = run_normalize(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("normalize", iname, ok); }
    res
}

#[tauri::command]
async fn get_ytdlp_status() -> Result<YtdlpStatus, String> {
    tokio::task::spawn_blocking(inspect_ytdlp)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_fetch_video_meta(url: String) -> Result<VideoMeta, String> {
    tokio::task::spawn_blocking(move || fetch_video_meta(&url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_download(
    req: DownloadRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<MediaJobResult, String> {
    let (out_dir, custom_ff) = {
        let s = state.settings.lock().unwrap();
        (s.get_str("output_dir"), s.get_str("ffmpeg_path"))
    };
    let jid = req.job_id.clone();
    let url_label = req.url.clone();
    let cancel = state.register_job(&jid);
    let res = run_download(app, req, out_dir, custom_ff, cancel).await;
    state.finish_job(&jid);
    if let Ok(ref ok) = res { state.record_media_result("download", url_label, ok); }
    res
}

#[tauri::command]
async fn start_batch_images(
    req: BatchImageRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BatchImageResult, String> {
    let out_dir = state.settings.lock().unwrap().get_str("output_dir");
    let jid = req.job_id.clone();
    let cancel = state.register_job(&jid);
    let res = run_batch_images(app, req, out_dir, cancel).await;
    state.finish_job(&jid);

    if let Ok(ref ok) = res {
        if ok.ok_count > 0 && !ok.last_output.is_empty() {
            state.settings.lock().unwrap().increment_tool_use("images");
            state.history.lock().unwrap().push(HistoryEntry {
                tool: "images".into(),
                input_name: format!("{} image(s)", ok.ok_count),
                output_path: ok.last_output.clone(),
                output_name: file_basename(&ok.last_output),
                summary: format!("{} ok, {} failed", ok.ok_count, ok.fail_count),
                before_bytes: ok.before_total,
                after_bytes: ok.after_total,
                timestamp: 0,
            });
        }
    }
    res
}

#[tauri::command]
fn cmd_qr_preview(req: QrRequest) -> Result<QrPreview, String> {
    build_qr_preview(&req)
}

#[tauri::command]
fn cmd_qr_save(req: QrRequest, out_path: String, is_svg: bool) -> Result<String, String> {
    save_qr_file(&req, &PathBuf::from(out_path), is_svg)
}

#[tauri::command]
fn clicker_status(state: State<'_, AppState>) -> ClickerStateEvent {
    state.clicker.status()
}

#[tauri::command]
fn clicker_update(cfg: ClickerConfig, state: State<'_, AppState>) {
    state.clicker.update_config(cfg);
}

#[tauri::command]
fn clicker_start(cfg: ClickerConfig, app: AppHandle, state: State<'_, AppState>) {
    state.clicker.start(app, cfg);
}

#[tauri::command]
fn clicker_stop(app: AppHandle, state: State<'_, AppState>) {
    state.clicker.stop(&app);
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
fn get_history(state: State<'_, AppState>) -> Vec<HistoryEntry> {
    state.history.lock().unwrap().items.clone()
}

#[tauri::command]
fn clear_history(state: State<'_, AppState>) {
    state.history.lock().unwrap().clear();
}

#[tauri::command]
fn cmd_reveal_file(path: String) -> Result<(), String> {
    reveal_in_folder(&path)
}

#[tauri::command]
fn validate_url(raw: String) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() >= 2000 || s.chars().any(char::is_whitespace) {
        return false;
    }
    match url::Url::parse(s) {
        Ok(u) => matches!(u.scheme(), "http" | "https") && u.host_str().is_some(),
        Err(_) => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let store = SettingsStore::load();
    let hk = store.get_str("clicker_hotkey");
    let app_state = AppState {
        boot: Instant::now(),
        settings: Mutex::new(store),
        history: Mutex::new(HistoryStore::load()),
        ffmpeg_cache: Mutex::new(None),
        active_jobs: Mutex::new(HashMap::new()),
        clicker: ClickerController::new(hk),
    };

    tauri::Builder::default()
        .manage(app_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let st = app.state::<AppState>();
            st.clicker.ensure_hotkey_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            get_locale,
            save_settings,
            get_ffmpeg_status,
            cmd_probe_media,
            start_compress,
            start_convert,
            cmd_waveform,
            start_cut,
            start_speed,
            start_vertical,
            start_gif,
            start_normalize,
            get_ytdlp_status,
            cmd_fetch_video_meta,
            start_download,
            start_batch_images,
            cmd_qr_preview,
            cmd_qr_save,
            clicker_status,
            clicker_update,
            clicker_start,
            clicker_stop,
            cancel_job,
            get_history,
            clear_history,
            cmd_reveal_file,
            validate_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Amara Suite v4");
}
