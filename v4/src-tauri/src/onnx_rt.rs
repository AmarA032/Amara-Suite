//! Dynamic ONNX Runtime 1.24 + DirectML loader & single-session holder (100% pure Rust, zero Python!).
//!
//! Design mirrors `amara/ai.py::_Holder`:
//! - `amara-suite.exe` stays tiny (~8 MB) and starts in ~4 ms without loading any AI DLLs.
//! - On first AI tool run, locates `onnxruntime.dll` inside:
//!   1) `%APPDATA%\AmaraSuite\ort\` (and Store `data_roots()`)
//!   2) Next to `amara-suite.exe`
//!   3) Workspace `.venv\Lib\site-packages\onnxruntime\capi\` (dev convenience)
//!   4) Otherwise downloads the official Microsoft NuGet `Microsoft.ML.OnnxRuntime.DirectML 1.24.4`
//!      package (standard `.nupkg` ZIP) directly into `%APPDATA%\AmaraSuite\ort\` via `curl.exe`.
//! - Enforces **at most ONE live `ort::session::Session`** globally, dropping the old session BEFORE
//!   creating the next one, and serializing all `run()` calls behind a single `Mutex` — preventing
//!   both the DirectML 1.24.4 two-session close access violation and `DXGI_ERROR_DEVICE_REMOVED`.

use crate::ai_engine::data_roots;
use crate::compress::JobProgressEvent;
use crate::ffmpeg::clean_win_path;
use crate::media_jobs::{emit_log, emit_progress};
use crate::settings::data_dir;
use ort::ep::{DirectML, CPU};
use ort::logging::LogLevel;
use ort::session::Session;
use std::env;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::AppHandle;
use tokio::process::Command;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

pub const ORT_NUGET_VER: &str = "1.24.4";
const ORT_NUGET_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.24.4/microsoft.ml.onnxruntime.directml.1.24.4.nupkg";
const DML_NUGET_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg";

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

async fn download_nuget_zip(
    app: &AppHandle,
    job_id: &str,
    url: &str,
    dest_zip: &Path,
    label: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    emit_log(app, job_id, format!("Downloading {label}…"));
    let curl = if cfg!(target_os = "windows") { "curl.exe" } else { "curl" };
    let mut cmd = Command::new(curl);
    cmd.args([
        "-L", "--fail", "--retry", "3", "-C", "-",
        "-A", "AmaraSuite/4.0",
        "-o", &clean_win_path(dest_zip),
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start curl: {e}"))?;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err("CANCELLED".into());
        }
        if let Ok(Some(st)) = child.try_wait() {
            if !st.success() {
                return Err(format!("Failed to download {label} (curl exit {:?}).", st.code()));
            }
            return Ok(());
        }
        if let Ok(meta) = fs::metadata(dest_zip) {
            emit_progress(
                app,
                JobProgressEvent {
                    job_id: job_id.to_string(),
                    pct: 8.0,
                    speed: format!("{:.1} MB", meta.len() as f64 / 1_048_576.0),
                    fps: String::new(),
                    eta_sec: None,
                    pass: 1,
                },
            );
        }
        tokio::time::sleep(Duration::from_millis(220)).await;
    }
}

fn extract_win_x64_dlls(nupkg: &Path, out_dir: &Path, targets: &[&str]) -> Result<usize, String> {
    let f = fs::File::open(nupkg).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| format!("Invalid NuGet zip: {e}"))?;
    let mut extracted = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name_lower = entry.name().replace('\\', "/").to_ascii_lowercase();
        let is_x64 = name_lower.contains("win-x64") || name_lower.contains("x64-win");
        if !is_x64 {
            continue;
        }
        let base = name_lower.rsplit('/').next().unwrap_or("");
        if let Some(&want) = targets.iter().find(|t| t.eq_ignore_ascii_case(base)) {
            let dst = out_dir.join(want);
            let mut out = fs::File::create(&dst).map_err(|e| e.to_string())?;
            io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            extracted += 1;
        }
    }
    Ok(extracted)
}

/// Ensure `onnxruntime.dll` (and sibling `DirectML.dll` on Windows) exists locally,
/// downloading the official Microsoft NuGet package on demand if absent (zero Python!).
pub async fn ensure_ort_dll(
    app: &AppHandle,
    job_id: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<PathBuf, String> {
    if let Some(p) = find_ort_dll() {
        return Ok(p);
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, job_id, cancel);
        return Err("onnxruntime shared library not found. Set ORT_DYLIB_PATH or place it in AmaraSuite/ort/.".into());
    }

    #[cfg(target_os = "windows")]
    {
        let ort_dir = data_dir().join("ort");
        fs::create_dir_all(&ort_dir).map_err(|e| e.to_string())?;
        let tmp_ort = ort_dir.join(format!("ort_{ORT_NUGET_VER}.nupkg.part"));
        let tmp_dml = ort_dir.join("dml_1.15.4.nupkg.part");

        download_nuget_zip(
            app,
            job_id,
            ORT_NUGET_URL,
            &tmp_ort,
            &format!("ONNX Runtime DirectML {ORT_NUGET_VER} (one-time native runtime)"),
            cancel,
        )
        .await?;

        emit_log(app, job_id, "Extracting ONNX Runtime DLLs…");
        let od_c = ort_dir.clone();
        let to_c = tmp_ort.clone();
        let n = tokio::task::spawn_blocking(move || {
            extract_win_x64_dlls(&to_c, &od_c, &["onnxruntime.dll", "onnxruntime_providers_shared.dll"])
        })
        .await
        .map_err(|e| e.to_string())??;
        let _ = fs::remove_file(&tmp_ort);
        if n == 0 || !ort_dir.join("onnxruntime.dll").is_file() {
            return Err("Downloaded NuGet package did not contain win-x64 onnxruntime.dll.".into());
        }

        // Best-effort DirectML redist DLL (newer than inbox System32 DirectML.dll on older Win10/11)
        if !ort_dir.join("DirectML.dll").is_file() {
            if download_nuget_zip(app, job_id, DML_NUGET_URL, &tmp_dml, "DirectML 1.15.4 redist", cancel)
                .await
                .is_ok()
            {
                let od_c2 = ort_dir.clone();
                let td_c = tmp_dml.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    extract_win_x64_dlls(&td_c, &od_c2, &["DirectML.dll"])
                })
                .await;
            }
            let _ = fs::remove_file(&tmp_dml);
        }

        Ok(ort_dir.join("onnxruntime.dll"))
    }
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
