//! Native low-CPU Auto Clicker with global hotkey support.
//! On Windows, uses standard `user32.dll` `SendInput` and `GetAsyncKeyState` directly (zero bloat).

use rand::Rng;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ClickerConfig {
    /// "mouse" | "key"
    pub kind: String,
    /// "left" | "right" | "middle"
    pub button: String,
    pub key: String,
    pub cps_min: f64,
    pub cps_max: f64,
    pub jitter_ms: u32,
    pub delay_3s: bool,
    /// 0 = infinite
    pub limit: u64,
    /// e.g. "f6", "f7", "f8", "f9", "f10", "insert"
    pub hotkey: String,
}

impl Default for ClickerConfig {
    fn default() -> Self {
        Self {
            kind: "mouse".into(),
            button: "left".into(),
            key: "space".into(),
            cps_min: 8.0,
            cps_max: 12.0,
            jitter_ms: 35,
            delay_3s: false,
            limit: 0,
            hotkey: "f6".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ClickerStateEvent {
    pub running: bool,
    pub count: u64,
    pub countdown: u8,
    pub hotkey: String,
}

pub struct ClickerController {
    running: Arc<AtomicBool>,
    count: Arc<AtomicU64>,
    config: Arc<Mutex<ClickerConfig>>,
    // (explicit start permission, watcher alive). A manual run only needs stop.
    watcher: Arc<Mutex<(bool, bool)>>,
}

impl ClickerController {
    pub fn new(initial_hotkey: String) -> Self {
        let mut cfg = ClickerConfig::default();
        if !initial_hotkey.trim().is_empty() {
            cfg.hotkey = initial_hotkey.trim().to_ascii_lowercase();
        }
        Self {
            running: Arc::new(AtomicBool::new(false)),
            count: Arc::new(AtomicU64::new(0)),
            config: Arc::new(Mutex::new(cfg)),
            watcher: Arc::new(Mutex::new((false, false))),
        }
    }

    pub fn set_shortcut(&self, app: AppHandle, enabled: bool) {
        self.watcher.lock().unwrap().0 = enabled;
        if enabled { self.ensure_hotkey_watcher(app); }
    }

    fn ensure_hotkey_watcher(&self, app: AppHandle) {
        let mut guard = self.watcher.lock().unwrap();
        if guard.1 { return; }
        guard.1 = true;
        let watcher = self.watcher.clone();
        let running = self.running.clone();
        let count = self.count.clone();
        let config = self.config.clone();
        thread::spawn(move || {
            // Ignore keys already held when arming.
            let mut was_down = true;
            loop {
                thread::sleep(Duration::from_millis(45));
                let mut guard = watcher.lock().unwrap();
                if !guard.0 && !running.load(Ordering::SeqCst) {
                    guard.1 = false;
                    return;
                }
                let hk = config.lock().unwrap().hotkey.clone();
                let down = is_key_pressed(&hk);
                if down && !was_down {
                    if running.swap(false, Ordering::SeqCst) {
                        emit_state(&app, false, count.load(Ordering::Relaxed), 0, &hk);
                    } else if guard.0 {
                        let cfg = config.lock().unwrap().clone();
                        spawn_click_loop(app.clone(), running.clone(), count.clone(), cfg);
                    }
                }
                was_down = down;
            }
        });
    }

    pub fn update_config(&self, cfg: ClickerConfig) {
        *self.config.lock().unwrap() = cfg;
    }

    pub fn start(&self, app: AppHandle, cfg: ClickerConfig) {
        *self.config.lock().unwrap() = cfg.clone();
        if self.running.load(Ordering::SeqCst) {
            return;
        }
        spawn_click_loop(app.clone(), self.running.clone(), self.count.clone(), cfg);
        self.ensure_hotkey_watcher(app);
    }

    pub fn stop(&self, app: &AppHandle) {
        self.running.store(false, Ordering::SeqCst);
        let hk = self.config.lock().unwrap().hotkey.clone();
        emit_state(app, false, self.count.load(Ordering::Relaxed), 0, &hk);
    }

    pub fn status(&self) -> ClickerStateEvent {
        let hk = self.config.lock().unwrap().hotkey.clone();
        ClickerStateEvent {
            running: self.running.load(Ordering::SeqCst),
            count: self.count.load(Ordering::Relaxed),
            countdown: 0,
            hotkey: hk,
        }
    }
}

fn emit_state(app: &AppHandle, running: bool, count: u64, countdown: u8, hotkey: &str) {
    let _ = app.emit(
        "clicker-state",
        ClickerStateEvent {
            running,
            count,
            countdown,
            hotkey: hotkey.to_string(),
        },
    );
}

fn spawn_click_loop(
    app: AppHandle,
    running: Arc<AtomicBool>,
    count: Arc<AtomicU64>,
    cfg: ClickerConfig,
) {
    if running.swap(true, Ordering::SeqCst) {
        return;
    }
    count.store(0, Ordering::Relaxed);

    thread::spawn(move || {
        let hk = cfg.hotkey.clone();
        if cfg.delay_3s {
            for sec in (1..=3).rev() {
                if !running.load(Ordering::SeqCst) {
                    emit_state(&app, false, 0, 0, &hk);
                    return;
                }
                emit_state(&app, true, 0, sec, &hk);
                for _ in 0..20 {
                    if !running.load(Ordering::SeqCst) {
                        emit_state(&app, false, 0, 0, &hk);
                        return;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            }
        }

        emit_state(&app, true, 0, 0, &hk);
        let mut rng = rand::rng();
        let lo = cfg.cps_min.clamp(0.2, 60.0);
        let hi = cfg.cps_max.max(lo).clamp(lo, 60.0);
        let mut done: u64 = 0;

        while running.load(Ordering::SeqCst) {
            if cfg.kind == "key" {
                send_key_tap(&cfg.key);
            } else {
                send_mouse_click(&cfg.button);
            }
            done += 1;
            count.store(done, Ordering::Relaxed);
            if done == 1 || done % 3 == 0 || (cfg.limit > 0 && done >= cfg.limit) {
                emit_state(&app, true, done, 0, &hk);
            }
            if cfg.limit > 0 && done >= cfg.limit {
                break;
            }
            let cps = if (hi - lo).abs() < 0.01 {
                lo
            } else {
                rng.random_range(lo..=hi)
            };
            let base_ms = 1000.0 / cps;
            let jit = if cfg.jitter_ms > 0 {
                rng.random_range(-(cfg.jitter_ms as f64)..=(cfg.jitter_ms as f64))
            } else {
                0.0
            };
            let sleep_ms = (base_ms + jit).max(12.0) as u64;
            let mut waited = 0u64;
            while waited < sleep_ms && running.load(Ordering::SeqCst) {
                let step = (sleep_ms - waited).min(40);
                thread::sleep(Duration::from_millis(step));
                waited += step;
            }
        }

        running.store(false, Ordering::SeqCst);
        emit_state(&app, false, done, 0, &hk);
    });
}

#[cfg(target_os = "windows")]
pub fn vk_from_name(name: &str) -> Option<u16> {
    let n = name.trim().to_ascii_lowercase();
    let code = match n.as_str() {
        "f1" => 0x70, "f2" => 0x71, "f3" => 0x72, "f4" => 0x73,
        "f5" => 0x74, "f6" => 0x75, "f7" => 0x76, "f8" => 0x77,
        "f9" => 0x78, "f10" => 0x79, "f11" => 0x7A, "f12" => 0x7B,
        "space" => 0x20, "enter" | "return" => 0x0D, "tab" => 0x09,
        "esc" | "escape" => 0x1B, "backspace" => 0x08, "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D, "pause" => 0x13, "home" => 0x24, "end" => 0x23,
        "up" => 0x26, "down" => 0x28, "left" => 0x25, "right" => 0x27,
        "shift" => 0x10, "ctrl" => 0x11, "alt" => 0x12,
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_lowercase() { (b - 32) as u16 }
            else if b.is_ascii_digit() { b as u16 }
            else { return None; }
        }
        _ => return None,
    };
    Some(code)
}

#[cfg(target_os = "windows")]
mod win32 {
    use std::mem::size_of;

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct MouseInput {
        pub dx: i32,
        pub dy: i32,
        pub mouse_data: u32,
        pub dw_flags: u32,
        pub time: u32,
        pub dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct KeybdInput {
        pub w_vk: u16,
        pub w_scan: u16,
        pub dw_flags: u32,
        pub time: u32,
        pub dw_extra_info: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub union InputUnion {
        pub mi: MouseInput,
        pub ki: KeybdInput,
        pub _pad: [usize; 4],
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Input {
        pub r#type: u32,
        pub u: InputUnion,
    }

    #[link(name = "user32")]
    extern "system" {
        fn SendInput(c_inputs: u32, p_inputs: *const Input, cb_size: i32) -> u32;
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    pub fn key_down(vk: u16) -> bool {
        unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 }
    }

    pub fn click_mouse(down_flag: u32, up_flag: u32) {
        let inputs = [
            Input {
                r#type: 0, // INPUT_MOUSE
                u: InputUnion {
                    mi: MouseInput { dx: 0, dy: 0, mouse_data: 0, dw_flags: down_flag, time: 0, dw_extra_info: 0 },
                },
            },
            Input {
                r#type: 0,
                u: InputUnion {
                    mi: MouseInput { dx: 0, dy: 0, mouse_data: 0, dw_flags: up_flag, time: 0, dw_extra_info: 0 },
                },
            },
        ];
        unsafe {
            SendInput(2, inputs.as_ptr(), size_of::<Input>() as i32);
        }
    }

    pub fn tap_key(vk: u16) {
        let inputs = [
            Input {
                r#type: 1, // INPUT_KEYBOARD
                u: InputUnion {
                    ki: KeybdInput { w_vk: vk, w_scan: 0, dw_flags: 0, time: 0, dw_extra_info: 0 },
                },
            },
            Input {
                r#type: 1,
                u: InputUnion {
                    ki: KeybdInput { w_vk: vk, w_scan: 0, dw_flags: 0x0002, time: 0, dw_extra_info: 0 },
                },
            },
        ];
        unsafe {
            SendInput(2, inputs.as_ptr(), size_of::<Input>() as i32);
        }
    }
}

fn is_key_pressed(name: &str) -> bool {
    #[cfg(target_os = "windows")]
    {
        vk_from_name(name).map(win32::key_down).unwrap_or(false)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = name;
        false
    }
}

fn send_mouse_click(button: &str) {
    #[cfg(target_os = "windows")]
    {
        let (d, u) = match button {
            "right" => (0x0008, 0x0010),
            "middle" => (0x0020, 0x0040),
            _ => (0x0002, 0x0004),
        };
        win32::click_mouse(d, u);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = button;
    }
}

fn send_key_tap(key: &str) {
    #[cfg(target_os = "windows")]
    {
        if let Some(vk) = vk_from_name(key) {
            win32::tap_key(vk);
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = key;
    }
}
