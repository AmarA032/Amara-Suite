mod compress;
mod ffmpeg;
mod history;
mod i18n;
mod settings;

use compress::{run_compress_job, CompressRequest, CompressResult};
use ffmpeg::{inspect_ffmpeg, probe_media, FfmpegStatus, MediaInfo};
use history::{reveal_in_folder, HistoryEntry, HistoryStore};
use i18n::{load_bundle, LocaleBundle};
use serde::Serialize;
use serde_json::{Map, Value};
use settings::{all_themes, data_dir, desktop_dir, ufuk_theme, SettingsStore, ThemeDef};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, State};

pub struct AppState {
    boot: Instant,
    settings: Mutex<SettingsStore>,
    history: Mutex<HistoryStore>,
    ffmpeg_cache: Mutex<Option<(String, FfmpegStatus)>>,
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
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
    let (out_dir, custom_ff, cached_hw) = {
        let s = state.settings.lock().unwrap();
        let od = s.get_str("output_dir");
        let ff = s.get_str("ffmpeg_path");
        let hw = state
            .ffmpeg_cache
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|(k, st)| if k == &ff { st.hw_encoder.clone() } else { None });
        (od, ff, hw)
    };

    // Probe HW encoder lazily once if needed for auto video mode
    let hw_enc = if cached_hw.is_some() || req.enc_mode.as_deref() == Some("cpu") || req.mode == "target" {
        cached_hw
    } else {
        let ff_c = custom_ff.clone();
        let st = tokio::task::spawn_blocking(move || inspect_ffmpeg(&ff_c))
            .await
            .map_err(|e| e.to_string())?;
        let found = st.hw_encoder.clone();
        *state.ffmpeg_cache.lock().unwrap() = Some((custom_ff.clone(), st));
        found
    };

    let cancel = Arc::new(AtomicBool::new(false));
    let jid = req.job_id.clone();
    let input_name = Path::new(&req.path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&req.path)
        .to_string();

    state
        .active_jobs
        .lock()
        .unwrap()
        .insert(jid.clone(), cancel.clone());

    let res = run_compress_job(app, req, out_dir, custom_ff, hw_enc, cancel).await;
    state.active_jobs.lock().unwrap().remove(&jid);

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
    let app_state = AppState {
        boot: Instant::now(),
        settings: Mutex::new(SettingsStore::load()),
        history: Mutex::new(HistoryStore::load()),
        ffmpeg_cache: Mutex::new(None),
        active_jobs: Mutex::new(HashMap::new()),
    };

    tauri::Builder::default()
        .manage(app_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_bootstrap,
            get_locale,
            save_settings,
            get_ffmpeg_status,
            cmd_probe_media,
            start_compress,
            cancel_job,
            get_history,
            clear_history,
            cmd_reveal_file,
            validate_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Amara Suite v4");
}
