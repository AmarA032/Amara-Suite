//! Session-only power controls. Never slow the worker, only its presentation.
use crate::compress::JobProgressEvent;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
#[path = "mini_win.rs"]
mod mini;

static SAVING: AtomicBool = AtomicBool::new(false);
static CANCELLED: AtomicBool = AtomicBool::new(false);
static PENDING: Mutex<Batch> = Mutex::new(Batch {
    generation: 0,
    events: None,
});

struct Batch {
    generation: u64,
    events: Option<HashMap<String, JobProgressEvent>>,
}

impl Batch {
    // Only the first event schedules a wakeup. Old sleepers cannot drain a new session.
    fn push(&mut self, event: JobProgressEvent) -> Option<u64> {
        let first = self.events.is_none();
        self.events
            .get_or_insert_with(HashMap::new)
            .insert(event.job_id.clone(), event);
        first.then_some(self.generation)
    }

    fn take(&mut self, generation: Option<u64>) -> Option<HashMap<String, JobProgressEvent>> {
        if generation.is_some_and(|g| g != self.generation) {
            return None;
        }
        self.generation = self.generation.wrapping_add(1);
        self.events.take()
    }
}

#[derive(Clone, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MiniView {
    job_id: Option<String>,
    pct: u8,
    message: String,
    cancel: String,
    countdown: bool,
}

// Acknowledge the mini button after JS has stopped its own interval.
// Until then the native flag also blocks delayed timer callbacks.
#[tauri::command]
pub fn cmd_cancel_countdown() {
    CANCELLED.store(false, Ordering::Release);
}

pub fn countdown_cancelled() -> bool {
    CANCELLED.swap(false, Ordering::AcqRel)
}

#[tauri::command]
pub fn cmd_power_saver(app: AppHandle, enabled: bool) {
    SAVING.store(enabled, Ordering::Release);
    if !enabled {
        flush(&app, None);
    }
}

pub fn progress(app: &AppHandle, ev: JobProgressEvent) {
    if !SAVING.load(Ordering::Acquire) {
        let _ = app.emit("job-progress", ev);
        return;
    }
    let generation = PENDING.lock().unwrap().push(ev);
    if let Some(generation) = generation {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            flush(&app, Some(generation));
        });
    }
}

fn flush(app: &AppHandle, generation: Option<u64>) {
    let batch = PENDING.lock().unwrap().take(generation);
    if let Some(batch) = batch {
        for ev in batch.into_values() {
            #[cfg(windows)]
            mini::progress(&ev);
            let _ = app.emit("job-progress", ev);
        }
    }
}

#[tauri::command]
pub async fn cmd_mini(app: AppHandle, view: MiniView, enter: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(mini::present(&handle, view, enter));
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, view, enter);
        Err("Mini mode requires Windows".into())
    }
}

#[cfg(windows)]
fn webview_power(app: &AppHandle, hidden: bool, idle: bool) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, TrySuspendCompletedHandler};
    use windows_core::Interface;
    let Some(w) = app.get_webview_window("main") else { return; };
    let handle = app.clone();
    let _ = w.with_webview(move |view| unsafe {
        let state = handle.state::<crate::AppState>();
        if hidden && (!state.effects_paused.load(Ordering::Acquire)
            || handle.get_webview_window("main").is_none_or(|w| w.is_visible().unwrap_or(true))) { return; }
        let controller = view.controller();
        let Ok(core) = controller.CoreWebView2() else { return; };
        let can_sleep = idle && !SAVING.load(Ordering::Acquire)
            && state.active_jobs.lock().unwrap().is_empty() && !state.clicker.status().running;
        if let Ok(memory) = core.cast::<ICoreWebView2_19>() {
            let _ = memory.SetMemoryUsageTargetLevel(if hidden { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW }
                else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL });
        }
        if !hidden || !can_sleep {
            if let Ok(engine) = core.cast::<ICoreWebView2_3>() { let _ = engine.Resume(); }
            let _ = controller.SetIsVisible(true);
        } else if controller.SetIsVisible(false).is_ok() {
            if let Ok(engine) = core.cast::<ICoreWebView2_3>() {
                let callback = TrySuspendCompletedHandler::create(Box::new(|_,_|Ok(())));
                let _ = engine.TrySuspend(&callback);
            }
        }
    });
}

#[tauri::command]
pub fn tray_idle(app: AppHandle, idle: bool) {
    #[cfg(windows)]
    webview_power(&app, true, idle);
    #[cfg(not(windows))]
    let _ = (app, idle);
}

// Also used by the existing tray and single-instance entry points.
pub fn restore(app: &AppHandle) {
    if app.get_webview_window("main").is_none() {
        crate::ensure_main_window(app);
        return;
    }
    app.state::<crate::AppState>()
        .window_revealed
        .store(true, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(windows)]
        webview_power(app, false, false);
        if w.show().is_err() {
            return;
        }
        let _ = w.unminimize();
        crate::set_effects_paused(app, false);
        #[cfg(windows)]
        mini::dismiss(app);
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn batches_keep_latest_per_job_and_ignore_stale_wakeups() {
        let mut batch = Batch {
            generation: 0,
            events: None,
        };
        let event = |id: &str, pct| JobProgressEvent {
            job_id: id.into(),
            pct,
            speed: String::new(),
            fps: String::new(),
            eta_sec: None,
            pass: 1,
        };
        let first = batch.push(event("a", 5.)).unwrap();
        assert!(batch.push(event("b", 7.)).is_none());
        assert!(batch.push(event("a", 9.)).is_none());
        let events = batch.take(None).unwrap();
        assert_eq!((events["a"].pct, events["b"].pct), (9., 7.));
        let second = batch.push(event("c", 12.)).unwrap();
        assert!(batch.take(Some(first)).is_none());
        assert_eq!(batch.take(Some(second)).unwrap()["c"].pct, 12.);
    }
}
