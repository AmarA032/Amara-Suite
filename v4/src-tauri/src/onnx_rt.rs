//! Dynamic ONNX Runtime 1.24 + DirectML loader & single-session holder (100% pure Rust, zero Python!).
//!
//! Design mirrors `amara/ai.py::_Holder`:
//! - `amara-suite.exe` stays tiny (~8 MB) and starts in ~4 ms without loading any AI DLLs.
//! - On first AI tool run, locates `onnxruntime.dll` inside:
//!   1) `%APPDATA%\AmaraSuite\ort\` (and Store `data_roots()`)
//!   2) Next to `amara-suite.exe`
//!   3) Workspace `.venv\Lib\site-packages\onnxruntime\capi\` (dev convenience)
//!   Never downloads silently — missing DLLs are installed only via `installer::install_component("ort")`
//!   after explicit user approval in the in-app confirmation modal.
//! - Enforces **at most ONE live `ort::session::Session`** globally, dropping the old session BEFORE
//!   creating the next one, and serializing all `run()` calls behind a single `Mutex` — preventing
//!   both the DirectML 1.24.4 two-session close access violation and `DXGI_ERROR_DEVICE_REMOVED`.

use crate::ai_engine::data_roots;
#[cfg(not(target_os = "windows"))]
use ort::ep::CUDA;
#[cfg(target_os = "windows")]
use ort::ep::DirectML;
use ort::ep::CPU;
use ort::logging::LogLevel;
use ort::session::Session;
use std::env;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[allow(dead_code)]
pub const ORT_NUGET_VER: &str = "1.24.4";

struct CachedSession {
    key: String,
    device_label: String,
    session: Session,
}

static ORT_INIT: OnceLock<Result<PathBuf, String>> = OnceLock::new();
static SESSION_HOLD: OnceLock<Mutex<Option<CachedSession>>> = OnceLock::new();

fn holder() -> &'static Mutex<Option<CachedSession>> {
    SESSION_HOLD.get_or_init(|| Mutex::new(None))
}

#[cfg(target_os = "windows")]
fn preload_sibling_dll(dir: &Path, name: &str) {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryW(path: *const u16) -> isize;
    }

    let p = dir.join(name);
    if p.is_file() {
        let wide: Vec<u16> = OsStr::new(&p).encode_wide().chain(std::iter::once(0)).collect();
        unsafe {
            let _ = LoadLibraryW(wide.as_ptr());
        }
    }
}

/// Locate an existing `onnxruntime.dll` without downloading anything.
pub fn find_ort_dll() -> Option<PathBuf> {
    let dll_name = if cfg!(target_os = "windows") {
        "onnxruntime.dll"
    } else if cfg!(target_os = "macos") {
        "libonnxruntime.dylib"
    } else {
        "libonnxruntime.so"
    };

    // 1. Managed app data dir (`%APPDATA%\AmaraSuite\ort\onnxruntime.dll`)
    for root in data_roots() {
        let p = root.join("ort").join(dll_name);
        if p.is_file() {
            return Some(p);
        }
    }

    // 2. Next to current executable
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join(dll_name);
            if p.is_file() {
                return Some(p);
            }
            let sub = dir.join("ort").join(dll_name);
            if sub.is_file() {
                return Some(sub);
            }
        }
    }

    // 3. Explicit environment variable override
    if let Ok(env_p) = env::var("ORT_DYLIB_PATH") {
        let p = PathBuf::from(env_p);
        if p.is_file() {
            return Some(p);
        }
    }

    // 3b. Standard Linux shared library directories
    #[cfg(target_os = "linux")]
    for sys_dir in ["/usr/local/lib", "/usr/lib", "/usr/lib/x86_64-linux-gnu"] {
        let p = Path::new(sys_dir).join(dll_name);
        if p.is_file() {
            return Some(p);
        }
    }

    // 4. Local dev `.venv` DirectML DLLs if present (avoids redundant download on dev machines)
    let mut bases = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        bases.extend(cwd.ancestors().take(5).map(Path::to_path_buf));
    }
    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            bases.extend(d.ancestors().take(6).map(Path::to_path_buf));
        }
    }
    for base in bases {
        let p = base
            .join(".venv")
            .join("Lib")
            .join("site-packages")
            .join("onnxruntime")
            .join("capi")
            .join(dll_name);
        if p.is_file() {
            return Some(p);
        }
    }

    None
}

/// Return the local `onnxruntime.dll` path, or fail explicitly without downloading.
/// Installation is performed solely via `installer::install_component("ort")` after user approval.
pub fn require_ort_dll() -> Result<PathBuf, String> {
    find_ort_dll().ok_or_else(|| {
        let label = if cfg!(target_os = "windows") {
            "ONNX Runtime 1.24 + DirectML"
        } else {
            "ONNX Runtime 1.24"
        };
        format!("MISSING_COMPONENT:ort:{label} is not installed yet. Confirm the download prompt to install it.")
    })
}

/// Initialize the global `ort` dynamic environment exactly once per process.
pub fn init_runtime(dll_path: &Path) -> Result<(), String> {
    let res = ORT_INIT.get_or_init(|| {
        #[cfg(target_os = "windows")]
        if let Some(dir) = dll_path.parent() {
            preload_sibling_dll(dir, "DirectML.dll");
            preload_sibling_dll(dir, "onnxruntime_providers_shared.dll");
        }
        let builder = ort::init_from(dll_path)
            .map_err(|e| format!("Failed to load ONNX Runtime from {}: {e}", dll_path.display()))?;
        let _ = builder.with_name("amara_suite_v4").commit();
        Ok(dll_path.to_path_buf())
    });
    res.as_ref().map(|_| ()).map_err(Clone::clone)
}

fn build_file_session(path: &Path, use_gpu: bool) -> Result<(Session, String), String> {
    if use_gpu {
        #[cfg(target_os = "windows")]
        {
            let gpu_try = (|| -> ort::Result<Session> {
                Session::builder()?
                    .with_log_level(LogLevel::Error)?
                    .with_memory_pattern(false)?
                    .with_parallel_execution(false)?
                    .with_execution_providers([DirectML::default().build().error_on_failure()])?
                    .commit_from_file(path)
            })();
            if let Ok(sess) = gpu_try {
                return Ok((sess, "GPU (DirectML)".into()));
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let gpu_try = (|| -> ort::Result<Session> {
                Session::builder()?
                    .with_log_level(LogLevel::Error)?
                    .with_execution_providers([CUDA::default().build().error_on_failure()])?
                    .commit_from_file(path)
            })();
            if let Ok(sess) = gpu_try {
                return Ok((sess, "GPU (CUDA)".into()));
            }
        }
    }

    let sess = Session::builder()
        .map_err(|e| format!("ORT session builder: {e}"))?
        .with_log_level(LogLevel::Error)
        .map_err(|e| format!("ORT log level: {e}"))?
        .with_execution_providers([CPU::default().build()])
        .map_err(|e| format!("ORT CPU provider: {e}"))?
        .commit_from_file(path)
        .map_err(|e| format!("Failed to open model {}: {e}", path.display()))?;
    Ok((sess, "CPU".into()))
}

fn build_memory_session(bytes: &[u8], use_gpu: bool) -> Result<(Session, String), String> {
    if use_gpu {
        #[cfg(target_os = "windows")]
        {
            let gpu_try = (|| -> ort::Result<Session> {
                Session::builder()?
                    .with_log_level(LogLevel::Error)?
                    .with_memory_pattern(false)?
                    .with_parallel_execution(false)?
                    .with_execution_providers([DirectML::default().build().error_on_failure()])?
                    .commit_from_memory(bytes)
            })();
            if let Ok(sess) = gpu_try {
                return Ok((sess, "GPU (DirectML)".into()));
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let gpu_try = (|| -> ort::Result<Session> {
                Session::builder()?
                    .with_log_level(LogLevel::Error)?
                    .with_execution_providers([CUDA::default().build().error_on_failure()])?
                    .commit_from_memory(bytes)
            })();
            if let Ok(sess) = gpu_try {
                return Ok((sess, "GPU (CUDA)".into()));
            }
        }
    }

    let sess = Session::builder()
        .map_err(|e| format!("ORT session builder: {e}"))?
        .with_log_level(LogLevel::Error)
        .map_err(|e| format!("ORT log level: {e}"))?
        .with_execution_providers([CPU::default().build()])
        .map_err(|e| format!("ORT CPU provider: {e}"))?
        .commit_from_memory(bytes)
        .map_err(|e| format!("Failed to build in-memory ONNX session: {e}"))?;
    Ok((sess, "CPU".into()))
}

/// Acquire exclusive access to the single global ONNX session loaded from `model_path`.
/// Safely drops any previous different session BEFORE creating the new one.
pub fn with_file_session<R, F>(
    dll_path: &Path,
    key: &str,
    model_path: &Path,
    use_gpu: bool,
    f: F,
) -> Result<R, String>
where
    F: FnOnce(&mut Session, &str) -> Result<R, String>,
{
    init_runtime(dll_path)?;
    let mut guard = holder().lock().map_err(|_| "ONNX session lock poisoned".to_string())?;
    let need_build = guard.as_ref().map(|c| c.key != key).unwrap_or(true);
    if need_build {
        // Drop previous session FIRST (DirectML 1.24.4 requirement!)
        *guard = None;
        let (session, device_label) = build_file_session(model_path, use_gpu)?;
        *guard = Some(CachedSession {
            key: key.to_string(),
            device_label,
            session,
        });
    }
    let cached = guard.as_mut().unwrap();
    let dev = cached.device_label.clone();
    f(&mut cached.session, &dev)
}

/// Acquire exclusive access to the single global ONNX session built from in-memory protobuf bytes.
pub fn with_memory_session<R, B, F>(
    dll_path: &Path,
    key: &str,
    use_gpu: bool,
    build_bytes: B,
    f: F,
) -> Result<R, String>
where
    B: FnOnce() -> Result<Vec<u8>, String>,
    F: FnOnce(&mut Session, &str) -> Result<R, String>,
{
    init_runtime(dll_path)?;
    let mut guard = holder().lock().map_err(|_| "ONNX session lock poisoned".to_string())?;
    let need_build = guard.as_ref().map(|c| c.key != key).unwrap_or(true);
    if need_build {
        *guard = None;
        let bytes = build_bytes()?;
        let (session, device_label) = build_memory_session(&bytes, use_gpu)?;
        *guard = Some(CachedSession {
            key: key.to_string(),
            device_label,
            session,
        });
    }
    let cached = guard.as_mut().unwrap();
    let dev = cached.device_label.clone();
    f(&mut cached.session, &dev)
}

/// Explicitly close any cached ONNX session (e.g., before deleting a model file on Windows).
pub fn drop_cached_session() {
    if let Ok(mut guard) = holder().lock() {
        *guard = None;
    }
}
