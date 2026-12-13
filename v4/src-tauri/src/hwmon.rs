//! Zero-spawn real-time hardware telemetry (CPU, RAM, NVIDIA NVML GPU/VRAM/temp/NVENC).
//! Dynamically binds to the driver's pre-installed `nvml.dll` via `libloading` — zero `nvidia-smi`
//! subprocess spawns, graceful CPU/RAM fallback on AMD/Intel systems.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Serialize)]
pub struct HwSnapshot {
    pub cpu_pct: f32,
    pub cpu_threads: usize,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub ram_pct: f32,
    pub gpu_available: bool,
    pub gpu_name: String,
    pub gpu_pct: u32,
    pub gpu_temp_c: u32,
    pub gpu_vram_used_mb: u64,
    pub gpu_vram_total_mb: u64,
    pub gpu_nvenc_pct: u32,
    pub gpu_power_w: Option<f32>,
}

// ------------------------------------------------------------------------- Windows CPU & RAM FFI
#[cfg(target_os = "windows")]
mod win_sys {
    use super::*;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    impl FileTime {
        fn as_u64(self) -> u64 {
            ((self.high as u64) << 32) | (self.low as u64)
        }
    }

    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> i32;
        fn GlobalMemoryStatusEx(buf: *mut MemoryStatusEx) -> i32;
    }

    static PREV_CPU: Mutex<Option<(u64, u64, u64)>> = Mutex::new(None);

    pub fn cpu_percent() -> f32 {
        let mut idle = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
        if ok == 0 {
            return 0.0;
        }
        let cur = (idle.as_u64(), kernel.as_u64(), user.as_u64());
        let mut guard = PREV_CPU.lock().unwrap();
        let pct = if let Some(prev) = *guard {
            let di = cur.0.saturating_sub(prev.0);
            let dk = cur.1.saturating_sub(prev.1);
            let du = cur.2.saturating_sub(prev.2);
            let total = dk.saturating_add(du);
            if total > 0 {
                let busy = total.saturating_sub(di);
                ((busy as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32
            } else {
                0.0
            }
        } else {
            0.0
        };
        *guard = Some(cur);
        (pct * 10.0).round() / 10.0
    }

    pub fn memory_mb() -> (u64, u64, f32) {
        let mut st = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut st) };
        if ok == 0 || st.ull_total_phys == 0 {
            return (0, 0, 0.0);
        }
        let used = st.ull_total_phys.saturating_sub(st.ull_avail_phys);
        let pct = ((used as f64 / st.ull_total_phys as f64) * 100.0).clamp(0.0, 100.0) as f32;
        (used / (1024 * 1024), st.ull_total_phys / (1024 * 1024), (pct * 10.0).round() / 10.0)
    }
}

#[cfg(not(target_os = "windows"))]
mod win_sys {
    use super::*;

    static PREV_CPU: Mutex<Option<(u64, u64)>> = Mutex::new(None);

    pub fn cpu_percent() -> f32 {
        let Ok(text) = std::fs::read_to_string("/proc/stat") else {
            return 0.0;
        };
        let Some(line) = text.lines().next() else {
            return 0.0;
        };
        let nums: Vec<u64> = line
            .split_whitespace()
            .skip(1)
            .filter_map(|s| s.parse::<u64>().ok())
            .collect();
        if nums.len() < 4 {
            return 0.0;
        }
        let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
        let total: u64 = nums.iter().copied().sum();
        let mut guard = PREV_CPU.lock().unwrap();
        let pct = if let Some((prev_idle, prev_total)) = *guard {
            let dt = total.saturating_sub(prev_total);
            let di = idle.saturating_sub(prev_idle);
            if dt > 0 {
                let busy = dt.saturating_sub(di);
                ((busy as f64 / dt as f64) * 100.0).clamp(0.0, 100.0) as f32
            } else {
                0.0
            }
        } else {
            0.0
        };
        *guard = Some((idle, total));
        (pct * 10.0).round() / 10.0
    }

    pub fn memory_mb() -> (u64, u64, f32) {
        let Ok(text) = std::fs::read_to_string("/proc/meminfo") else {
            return (0, 0, 0.0);
        };
        let mut total_kb = 0u64;
        let mut avail_kb = 0u64;
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                total_kb = rest.split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0);
            } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                avail_kb = rest.split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0);
            }
        }
        if total_kb == 0 {
            return (0, 0, 0.0);
        }
        let used_kb = total_kb.saturating_sub(avail_kb);
        let pct = ((used_kb as f64 / total_kb as f64) * 100.0).clamp(0.0, 100.0) as f32;
        (used_kb / 1024, total_kb / 1024, (pct * 10.0).round() / 10.0)
    }
}

// ------------------------------------------------------------------------- Dynamic NVML (GPU)
#[repr(C)]
#[derive(Default)]
struct NvmlUtilization {
    gpu: u32,
    memory: u32,
}

#[repr(C)]
#[derive(Default)]
struct NvmlMemory {
    total: u64,
    free: u64,
    used: u64,
}

type FnInit = unsafe extern "C" fn() -> i32;
type FnGetHandle = unsafe extern "C" fn(u32, *mut *mut std::ffi::c_void) -> i32;
type FnGetName = unsafe extern "C" fn(*mut std::ffi::c_void, *mut u8, u32) -> i32;
type FnGetUtil = unsafe extern "C" fn(*mut std::ffi::c_void, *mut NvmlUtilization) -> i32;
type FnGetMem = unsafe extern "C" fn(*mut std::ffi::c_void, *mut NvmlMemory) -> i32;
type FnGetTemp = unsafe extern "C" fn(*mut std::ffi::c_void, u32, *mut u32) -> i32;
type FnGetEnc = unsafe extern "C" fn(*mut std::ffi::c_void, *mut u32, *mut u32) -> i32;
type FnGetPwr = unsafe extern "C" fn(*mut std::ffi::c_void, *mut u32) -> i32;

struct NvmlClient {
    _lib: libloading::Library,
    dev: usize, // opaque handle stored as usize for Send + Sync (queried under NVML mutex)
    name: String,
    get_util: FnGetUtil,
    get_mem: FnGetMem,
    get_temp: FnGetTemp,
    get_enc: Option<FnGetEnc>,
    get_pwr: Option<FnGetPwr>,
}

static NVML: OnceLock<Option<Mutex<NvmlClient>>> = OnceLock::new();

fn load_nvml() -> Option<Mutex<NvmlClient>> {
    #[cfg(target_os = "windows")]
    let candidates: Vec<String> = {
        let mut v = Vec::new();
        if let Ok(sr) = std::env::var("SystemRoot") {
            v.push(format!("{sr}\\System32\\nvml.dll"));
        }
        v.push("nvml.dll".to_string());
        if let Ok(pf) = std::env::var("ProgramFiles") {
            v.push(format!("{pf}\\NVIDIA Corporation\\NVSMI\\nvml.dll"));
        }
        v
    };
    #[cfg(not(target_os = "windows"))]
    let candidates: Vec<String> = vec!["libnvidia-ml.so.1".to_string()];

    let lib = candidates
        .iter()
        .find_map(|p| unsafe { libloading::Library::new(p).ok() })?;

    unsafe {
        let init: FnInit = *lib.get(b"nvmlInit_v2\0").ok()?;
        if init() != 0 {
            return None;
        }
        let get_handle: FnGetHandle = *lib.get(b"nvmlDeviceGetHandleByIndex_v2\0").ok()?;
        let mut dev: *mut std::ffi::c_void = std::ptr::null_mut();
        if get_handle(0, &mut dev) != 0 || dev.is_null() {
            return None;
        }
        let name = if let Ok(get_name) = lib.get::<FnGetName>(b"nvmlDeviceGetName\0") {
            let mut buf = [0u8; 96];
            if get_name(dev, buf.as_mut_ptr(), buf.len() as u32) == 0 {
                let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
                String::from_utf8_lossy(&buf[..end]).trim().to_string()
            } else {
                "NVIDIA GPU".into()
            }
        } else {
            "NVIDIA GPU".into()
        };

        let get_util: FnGetUtil = *lib.get(b"nvmlDeviceGetUtilizationRates\0").ok()?;
        let get_mem: FnGetMem = *lib.get(b"nvmlDeviceGetMemoryInfo\0").ok()?;
        let get_temp: FnGetTemp = *lib.get(b"nvmlDeviceGetTemperature\0").ok()?;
        let get_enc = lib.get::<FnGetEnc>(b"nvmlDeviceGetEncoderUtilization\0").ok().map(|s| *s);
        let get_pwr = lib.get::<FnGetPwr>(b"nvmlDeviceGetPowerUsage\0").ok().map(|s| *s);

        Some(Mutex::new(NvmlClient {
            _lib: lib,
            dev: dev as usize,
            name,
            get_util,
            get_mem,
            get_temp,
            get_enc,
            get_pwr,
        }))
    }
}

/// Shorten verbose GPU strings (`NVIDIA GeForce GTX 1080 Ti` -> `GTX 1080 Ti`) for compact badges.
pub fn short_gpu_name(full: &str) -> String {
    full.replace("NVIDIA GeForce ", "")
        .replace("NVIDIA ", "")
        .replace("GeForce ", "")
        .trim()
        .to_string()
}

/// Sample live CPU, RAM, and NVIDIA NVML telemetry with zero subprocess overhead.
pub fn sample_hw() -> HwSnapshot {
    let cpu_pct = win_sys::cpu_percent();
    let cpu_threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    let (ram_used_mb, ram_total_mb, ram_pct) = win_sys::memory_mb();

    let mut snap = HwSnapshot {
        cpu_pct,
        cpu_threads,
        ram_used_mb,
        ram_total_mb,
        ram_pct,
        gpu_available: false,
        gpu_name: String::new(),
        gpu_pct: 0,
        gpu_temp_c: 0,
        gpu_vram_used_mb: 0,
        gpu_vram_total_mb: 0,
        gpu_nvenc_pct: 0,
        gpu_power_w: None,
    };

    if let Some(mtx) = NVML.get_or_init(load_nvml) {
        if let Ok(c) = mtx.lock() {
            let dev = c.dev as *mut std::ffi::c_void;
            snap.gpu_available = true;
            snap.gpu_name = short_gpu_name(&c.name);
            unsafe {
                let mut util = NvmlUtilization::default();
                if (c.get_util)(dev, &mut util) == 0 {
                    snap.gpu_pct = util.gpu.min(100);
                }
                let mut mem = NvmlMemory::default();
                if (c.get_mem)(dev, &mut mem) == 0 {
                    snap.gpu_vram_used_mb = mem.used / (1024 * 1024);
                    snap.gpu_vram_total_mb = mem.total / (1024 * 1024);
                }
                let mut temp = 0u32;
                if (c.get_temp)(dev, 0, &mut temp) == 0 {
                    snap.gpu_temp_c = temp;
                }
                if let Some(f) = c.get_enc {
                    let mut eu = 0u32;
                    let mut period = 0u32;
                    if f(dev, &mut eu, &mut period) == 0 {
                        snap.gpu_nvenc_pct = eu.min(100);
                    }
                }
                if let Some(f) = c.get_pwr {
                    let mut mw = 0u32;
                    if f(dev, &mut mw) == 0 {
                        snap.gpu_power_w = Some(((mw as f32 / 100.0).round()) / 10.0);
                    }
                }
            }
        }
    }
    snap
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_gpu_name_strips_vendor_prefix() {
        assert_eq!(short_gpu_name("NVIDIA GeForce GTX 1080 Ti"), "GTX 1080 Ti");
        assert_eq!(short_gpu_name("NVIDIA RTX A4000"), "RTX A4000");
    }

    #[test]
    fn sample_hw_reads_system_and_nvml() {
        let _ = sample_hw();
        std::thread::sleep(std::time::Duration::from_millis(60));
        let s = sample_hw();
        assert!(s.cpu_threads >= 1);
        assert!(s.ram_total_mb > 512);
        println!(
            "HWMON_OK cpu={:.1}% ({}T) ram={}/{}MB gpu={} load={}% temp={}C vram={}/{}MB nvenc={}% pwr={:?}W",
            s.cpu_pct, s.cpu_threads, s.ram_used_mb, s.ram_total_mb,
            if s.gpu_available { s.gpu_name.as_str() } else { "none" },
            s.gpu_pct, s.gpu_temp_c, s.gpu_vram_used_mb, s.gpu_vram_total_mb,
            s.gpu_nvenc_pct, s.gpu_power_w
        );
    }
}
