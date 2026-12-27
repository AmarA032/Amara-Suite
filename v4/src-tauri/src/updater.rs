//! Signed in-app auto-updater for Windows (NSIS `/S`) and Linux (atomic `.tar.gz` swap).
//!
//! Security contract (100% compatible with Amara Suite v3.0.0 Ed25519 keys):
//! - Public key `PUBLIC_KEY_HEX` is embedded at compile time; the private key NEVER enters the repo.
//! - Every downloaded package is verified against:
//!   1. Exact byte size (when reported by GitHub Releases),
//!   2. SHA-256 digest (when reported by GitHub Releases),
//!   3. Strict RFC 8032 Ed25519 signature over `b"AMARA-SUITE/UPDATE/v1" || sha256(file)` (`.ed25519` or `.sig`).
//! - Unsigned or tampered packages are deleted immediately and NEVER executed.

use crate::ffmpeg::clean_win_path;
use crate::settings::data_dir;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::env;
use std::fs;
use std::io::Read;
use std::path::Path;
#[cfg(not(target_os = "windows"))]
use std::path::PathBuf;
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::process::Command as AsyncCommand;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(not(target_os = "windows"))]
use std::os::unix::process::CommandExt;

pub const UPDATE_REPO: &str = "AmarA032/Amara-Suite";
pub const PUBLIC_KEY_HEX: &str =
    "fcc7ef9c654f0e8da0441033eacc66d649e95b21d586059f4ed3ad2f5376f885";
pub const UPDATE_DOMAIN: &[u8] = b"AMARA-SUITE/UPDATE/v1";
pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub notes: String,
    pub page_url: String,
    pub asset_name: String,
    pub asset_url: String,
    pub asset_size: u64,
    pub sha256: String,
    pub sig_url: String,
    pub can_self_update: bool,
    pub signed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateProgressEvent {
    pub pct: f64,
    pub got_bytes: u64,
    pub total_bytes: u64,
    pub speed: String,
    pub stage: String,
}

fn emit_update(app: &AppHandle, ev: UpdateProgressEvent) {
    let _ = app.emit("update-progress", ev);
}

fn curl_bin() -> &'static str {
    if cfg!(target_os = "windows") {
        "curl.exe"
    } else {
        "curl"
    }
}

fn format_speed(bytes_per_sec: f64) -> String {
    if !bytes_per_sec.is_finite() || bytes_per_sec <= 1.0 {
        return String::new();
    }
    if bytes_per_sec >= 1_048_576.0 {
        format!("{:.1} MB/s", bytes_per_sec / 1_048_576.0)
    } else {
        format!("{:.0} KB/s", bytes_per_sec / 1024.0)
    }
}

fn norm_name(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub fn parse_version(raw: &str) -> [u32; 4] {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut out = [0u32; 4];
    for (i, part) in core.split('.').take(4).enumerate() {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        out[i] = digits.parse::<u32>().unwrap_or(0);
    }
    out
}

pub fn is_newer(remote: &str, local: &str) -> bool {
    parse_version(remote) > parse_version(local)
}

fn decode_hex(hex: &str) -> Result<Vec<u8>, String> {
    let s = hex.trim();
    if s.len() % 2 != 0 {
        return Err("Invalid hex length".into());
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    let bytes = s.as_bytes();
    for i in (0..bytes.len()).step_by(2) {
        let pair = std::str::from_utf8(&bytes[i..i + 2]).map_err(|_| "Invalid UTF-8 hex")?;
        let val = u8::from_str_radix(pair, 16).map_err(|_| "Invalid hex character")?;
        out.push(val);
    }
    Ok(out)
}

pub fn sha256_file_bytes(path: &Path) -> Result<[u8; 32], String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&hasher.finalize());
    Ok(out)
}

pub fn verify_ed25519_digest(digest: &[u8; 32], sig_bytes: &[u8], pub_hex: &str) -> Result<bool, String> {
    if sig_bytes.len() != 64 {
        return Ok(false);
    }
    let pk_vec = decode_hex(pub_hex)?;
    let pk_arr: [u8; 32] = pk_vec
        .try_into()
        .map_err(|_| "Public key must be 32 bytes".to_string())?;
    let vk = VerifyingKey::from_bytes(&pk_arr).map_err(|e| format!("Invalid public key: {e}"))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "Signature must be 64 bytes".to_string())?;
    let sig = Signature::from_bytes(&sig_arr);

    let mut msg = Vec::with_capacity(UPDATE_DOMAIN.len() + digest.len());
    msg.extend_from_slice(UPDATE_DOMAIN);
    msg.extend_from_slice(digest);
    Ok(vk.verify_strict(&msg, &sig).is_ok())
}

#[allow(dead_code)]
pub fn verify_ed25519_file(path: &Path, sig_bytes: &[u8], pub_hex: &str) -> Result<bool, String> {
    let digest = sha256_file_bytes(path)?;
    verify_ed25519_digest(&digest, sig_bytes, pub_hex)
}

#[cfg(not(target_os = "windows"))]
fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".amara_rw_probe_{}", std::process::id()));
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// True when running from an installed copy (Windows NSIS install or Linux `install.sh` dir)
/// that supports silent in-place self-updating. Portable zips, `.deb`, and `.AppImage` return false
/// and gracefully show a direct download button instead.
pub fn can_self_update() -> bool {
    let Ok(exe) = env::current_exe() else {
        return false;
    };
    let Some(dir) = exe.parent() else {
        return false;
    };
    #[cfg(target_os = "windows")]
    {
        dir.join("uninstall.exe").is_file() || dir.join(".amara_install").is_file()
    }
    #[cfg(not(target_os = "windows"))]
    {
        if !dir.join(".amara_install").is_file() {
            return false;
        }
        let Some(parent) = dir.parent() else {
            return false;
        };
        is_dir_writable(dir) && is_dir_writable(parent)
    }
}

/// What a signature file is called: the package's name plus one of these.
/// Versions 4.0.1 and 4.0.2 only know ".sig", and on Windows they download an update without ever installing it.
/// Windows packages are therefore signed as ".ed25519": those versions then offer the download page instead.
const SIGNATURE_ENDINGS: [&str; 2] = [".ed25519", ".sig"];

#[derive(Debug, Clone)]
struct AssetPick {
    name: String,
    url: String,
    size: u64,
    sha256: String,
    sig_url: String,
}

fn pick_release_asset(assets: &[Value], version: &str, for_windows: bool) -> Option<AssetPick> {
    let mut by_norm: Vec<(String, String, String, u64, String)> = Vec::new();
    for a in assets {
        let name = a.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let url = a
            .get("browser_download_url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let size = a.get("size").and_then(Value::as_u64).unwrap_or(0);
        let digest = a.get("digest").and_then(Value::as_str).unwrap_or("");
        let sha = digest
            .strip_prefix("sha256:")
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !name.is_empty() && !url.is_empty() {
            by_norm.push((norm_name(&name), name, url, size, sha));
        }
    }

    let find_sig = |asset_name: &str| -> String {
        SIGNATURE_ENDINGS
            .iter()
            .map(|ending| norm_name(&format!("{asset_name}{ending}")))
            .find_map(|want| by_norm.iter().find(|(n, _, _, _, _)| *n == want))
            .map(|(_, _, u, _, _)| u.clone())
            .unwrap_or_default()
    };

    let picked = if for_windows {
        let exact = norm_name("Amara Suite Setup.exe");
        by_norm
            .iter()
            .find(|(n, _, _, _, _)| *n == exact)
            .or_else(|| {
                by_norm.iter().find(|(_, name, _, _, _)| {
                    let lo = name.to_ascii_lowercase();
                    lo.ends_with(".exe") && !lo.ends_with(".sig") && lo.contains("setup")
                })
            })
            .or_else(|| {
                by_norm.iter().find(|(_, name, _, _, _)| {
                    let lo = name.to_ascii_lowercase();
                    lo.ends_with(".exe") && !lo.ends_with(".sig")
                })
            })
    } else {
        let exact = norm_name(&format!("Amara-Suite-{version}-linux-x64.tar.gz"));
        by_norm
            .iter()
            .find(|(n, _, _, _, _)| *n == exact)
            .or_else(|| {
                by_norm.iter().find(|(_, name, _, _, _)| {
                    let lo = name.to_ascii_lowercase();
                    lo.ends_with(".tar.gz") && !lo.ends_with(".sig")
                })
            })
    }?;

    let sig_url = find_sig(&picked.1);
    Some(AssetPick {
        name: picked.1.clone(),
        url: picked.2.clone(),
        size: picked.3,
        sha256: picked.4.clone(),
        sig_url,
    })
}

fn fetch_bytes_sync(url: &str, max_time: &str) -> Result<Vec<u8>, String> {
    let mut cmd = StdCommand::new(curl_bin());
    cmd.args([
        "-sSL",
        "--fail",
        "--connect-timeout",
        "12",
        "--max-time",
        max_time,
        "-A",
        &format!("AmaraSuite/{CURRENT_VERSION}"),
        "-H",
        "Accept: application/vnd.github+json",
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().map_err(|e| format!("Failed to run curl: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("Network error (curl exit {:?})", out.status.code())
        } else {
            err
        });
    }
    Ok(out.stdout)
}

/// Query GitHub Releases `/latest` and return structured update status (never installs anything).
pub async fn check_for_update() -> Result<UpdateInfo, String> {
    let api_url = env::var("AMARA_UPDATE_API")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("https://api.github.com/repos/{UPDATE_REPO}/releases/latest"));

    let raw = tokio::task::spawn_blocking(move || fetch_bytes_sync(&api_url, "18"))
        .await
        .map_err(|e| e.to_string())??;

    let data: Value = serde_json::from_slice(&raw)
        .map_err(|e| format!("Invalid GitHub Releases response: {e}"))?;
    let latest_version = data
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let notes = data
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let page_url = data
        .get("html_url")
        .and_then(Value::as_str)
        .unwrap_or("https://github.com/AmarA032/Amara-Suite/releases/latest")
        .to_string();
    let assets = data
        .get("assets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let picked = pick_release_asset(&assets, &latest_version, cfg!(target_os = "windows"));
    let (asset_name, asset_url, asset_size, sha256, sig_url) = match picked {
        Some(p) => (p.name, p.url, p.size, p.sha256, p.sig_url),
        None => (String::new(), String::new(), 0, String::new(), String::new()),
    };

    let newer = !latest_version.is_empty() && is_newer(&latest_version, CURRENT_VERSION);
    let has_pkg = !asset_url.is_empty();
    let signed = !sig_url.is_empty();

    Ok(UpdateInfo {
        available: newer && has_pkg,
        current_version: CURRENT_VERSION.to_string(),
        latest_version,
        notes,
        page_url,
        asset_name,
        asset_url,
        asset_size,
        sha256,
        sig_url,
        can_self_update: can_self_update(),
        signed,
    })
}

async fn download_stream(
    app: &AppHandle,
    url: &str,
    dest_part: &Path,
    expected_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<u64, String> {
    if let Some(parent) = dest_part.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_file(dest_part);
    emit_update(
        app,
        UpdateProgressEvent {
            pct: 2.0,
            got_bytes: 0,
            total_bytes: expected_bytes,
            speed: String::new(),
            stage: "Downloading update…".into(),
        },
    );

    let mut cmd = AsyncCommand::new(curl_bin());
    cmd.args([
        "-L",
        "--fail",
        "--retry",
        "3",
        "--connect-timeout",
        "15",
        "-A",
        &format!("AmaraSuite/{CURRENT_VERSION}"),
        "-o",
        &clean_win_path(dest_part),
        url,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start curl: {e}"))?;
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = fs::remove_file(dest_part);
            return Err("CANCELLED".into());
        }
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() {
                let _ = fs::remove_file(dest_part);
                return Err(format!("Update download failed (curl exit {:?}).", status.code()));
            }
            let final_len = fs::metadata(dest_part).map(|m| m.len()).unwrap_or(0);
            return Ok(final_len);
        }
        if let Ok(meta) = fs::metadata(dest_part) {
            let got = meta.len();
            let elapsed = started.elapsed().as_secs_f64().max(0.1);
            let denom = expected_bytes.max(got).max(1) as f64;
            let pct = (got as f64 / denom * 88.0).clamp(2.0, 88.0);
            emit_update(
                app,
                UpdateProgressEvent {
                    pct,
                    got_bytes: got,
                    total_bytes: expected_bytes.max(got),
                    speed: format_speed(got as f64 / elapsed),
                    stage: "Downloading update…".into(),
                },
            );
        }
        tokio::time::sleep(Duration::from_millis(160)).await;
    }
}

/// Download, Ed25519-verify, and launch the signed update installer, then cleanly exit the app.
pub async fn download_and_apply_update(
    app: AppHandle,
    info: UpdateInfo,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    if !can_self_update() {
        return Err("This build is portable/packaged externally — download the new release from GitHub Releases.".into());
    }
    if info.asset_url.is_empty() || info.sig_url.is_empty() {
        return Err("This release is missing a signed update package (.sig). Please update manually from GitHub Releases.".into());
    }

    // 1. Fetch 64-byte Ed25519 signature first
    emit_update(
        &app,
        UpdateProgressEvent {
            pct: 1.0,
            got_bytes: 0,
            total_bytes: info.asset_size,
            speed: String::new(),
            stage: "Fetching Ed25519 signature…".into(),
        },
    );
    let sig_url = info.sig_url.clone();
    let sig_bytes = tokio::task::spawn_blocking(move || fetch_bytes_sync(&sig_url, "20"))
        .await
        .map_err(|e| e.to_string())??;
    if sig_bytes.len() != 64 {
        return Err("Invalid update signature length — update aborted.".into());
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }

    // 2. Prepare temp update directory & clean previous partial files
    let upd_dir = data_dir().join("temp").join("update");
    fs::create_dir_all(&upd_dir).map_err(|e| e.to_string())?;
    if let Ok(entries) = fs::read_dir(&upd_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() {
                let _ = fs::remove_file(&p);
            }
        }
    }

    let safe_name = if info.asset_name.is_empty() {
        if cfg!(target_os = "windows") {
            format!("AmaraSuite-{}-Setup.exe", info.latest_version)
        } else {
            format!("Amara-Suite-{}-linux-x64.tar.gz", info.latest_version)
        }
    } else {
        Path::new(&info.asset_name)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("update.bin")
            .to_string()
    };
    let dest_path = upd_dir.join(&safe_name);
    let part_path = upd_dir.join(format!("{safe_name}.part"));

    // 3. Stream package download
    let got_len = download_stream(&app, &info.asset_url, &part_path, info.asset_size, &cancel).await?;
    if info.asset_size > 0 && got_len != info.asset_size {
        let _ = fs::remove_file(&part_path);
        return Err(format!(
            "Downloaded file size mismatch ({got_len} != {} bytes).",
            info.asset_size
        ));
    }

    // 4. Verify SHA-256 (if provided) + strict Ed25519 signature
    emit_update(
        &app,
        UpdateProgressEvent {
            pct: 92.0,
            got_bytes: got_len,
            total_bytes: got_len,
            speed: String::new(),
            stage: "Verifying Ed25519 signature…".into(),
        },
    );

    let p_verify = part_path.clone();
    let exp_sha = info.sha256.clone();
    let sig_c = sig_bytes.clone();
    let verified = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let digest = sha256_file_bytes(&p_verify)?;
        if !exp_sha.is_empty() {
            let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
            if !hex.eq_ignore_ascii_case(&exp_sha) {
                return Err("SHA-256 checksum mismatch — download removed.".into());
            }
        }
        let ok = verify_ed25519_digest(&digest, &sig_c, PUBLIC_KEY_HEX)?;
        if !ok {
            return Err("Ed25519 signature verification FAILED — untrusted update rejected.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    if let Err(e) = verified {
        let _ = fs::remove_file(&part_path);
        return Err(e);
    }

    fs::rename(&part_path, &dest_path).map_err(|e| e.to_string())?;

    // 5. Launch platform installer / atomic swap and exit cleanly
    emit_update(
        &app,
        UpdateProgressEvent {
            pct: 98.0,
            got_bytes: got_len,
            total_bytes: got_len,
            speed: String::new(),
            stage: "Installing update & restarting…".into(),
        },
    );

    #[cfg(target_os = "windows")]
    tokio::task::spawn_blocking(move || spawn_windows_silent_update(&dest_path, &upd_dir))
        .await
        .map_err(|e| e.to_string())??;

    #[cfg(not(target_os = "windows"))]
    spawn_linux_atomic_update(&dest_path, &info.latest_version)?;

    emit_update(
        &app,
        UpdateProgressEvent {
            pct: 100.0,
            got_bytes: got_len,
            total_bytes: got_len,
            speed: String::new(),
            stage: "Restarting…".into(),
        },
    );

    let app_exit = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300));
        app_exit.exit(0);
    });

    Ok(format!("Updating to v{}…", info.latest_version))
}

#[cfg(target_os = "windows")]
fn spawn_windows_silent_update(setup_path: &Path, upd_dir: &Path) -> Result<(), String> {
    let pid = std::process::id();
    let cur_exe = env::current_exe().map_err(|e| e.to_string())?;
    let script_path = upd_dir.join("apply_update.ps1");

    let script = r#"param([int]$WaitPid, [string]$SetupPath, [string]$AppExe)
$ErrorActionPreference = 'SilentlyContinue'
$started = [IO.Path]::ChangeExtension($MyInvocation.MyCommand.Path, 'started')
Set-Content -LiteralPath $started -Value $PID
try { Wait-Process -Id $WaitPid -Timeout 30 -ErrorAction SilentlyContinue } catch {}
Start-Sleep -Milliseconds 400
Start-Process -FilePath $SetupPath -ArgumentList '/S' -Wait
Start-Sleep -Milliseconds 500
$target = ''
if ($AppExe -and (Test-Path -LiteralPath $AppExe)) {
    $target = $AppExe
} elseif (Test-Path -LiteralPath "$env:LOCALAPPDATA\Amara Suite\amara-suite.exe") {
    $target = "$env:LOCALAPPDATA\Amara Suite\amara-suite.exe"
}
if ($target) {
    Start-Process -FilePath $target
}
Remove-Item -LiteralPath $started -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $SetupPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
"#;
    fs::write(&script_path, script).map_err(|e| e.to_string())?;

    start_helper(
        &script_path,
        &[
            "-WaitPid",
            &pid.to_string(),
            "-SetupPath",
            &clean_win_path(setup_path),
            "-AppExe",
            &clean_win_path(&cur_exe),
        ],
    )
}

/// Runs a script that outlives this app. It has to create `<script name>.started` first; without that file
/// the app must stay open, or it would close and nothing would ever install the update.
#[cfg(target_os = "windows")]
fn start_helper(script: &Path, args: &[&str]) -> Result<(), String> {
    // Never add DETACHED_PROCESS: powershell.exe then ends at once without running the script, and reports success.
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    let started = script.with_extension("started");
    let _ = fs::remove_file(&started);
    let mut child = StdCommand::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &clean_win_path(script),
        ])
        .args(args)
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to start silent installer helper: {e}"))?;

    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let ended = !matches!(child.try_wait(), Ok(None));
        if started.is_file() {
            return Ok(());
        }
        if ended || Instant::now() > until {
            let _ = child.kill();
            return Err("The installer could not be started, nothing was changed. Please download the new version from GitHub Releases.".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(not(target_os = "windows"))]
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

#[cfg(not(target_os = "windows"))]
fn spawn_linux_atomic_update(tar_path: &Path, new_ver: &str) -> Result<(), String> {
    let cur_exe = env::current_exe().map_err(|e| e.to_string())?;
    swap_linux_install(tar_path, new_ver, &cur_exe, std::process::id())
}

/// Unpacks the archive next to the installed folder and swaps the two once process `pid` has ended.
#[cfg(not(target_os = "windows"))]
fn swap_linux_install(tar_path: &Path, new_ver: &str, cur_exe: &Path, pid: u32) -> Result<(), String> {
    let dest = cur_exe
        .parent()
        .ok_or("Cannot resolve install folder")?
        .to_path_buf();
    let parent = dest.parent().ok_or("Cannot resolve parent folder")?;
    let dir_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("amara-suite");
    let bin_name = cur_exe
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("amara-suite");

    let stage = parent.join(format!(".{dir_name}-update"));
    let old = parent.join(format!(".{dir_name}-old"));
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;

    let st = StdCommand::new("tar")
        .args(["-xzf", &tar_path.to_string_lossy(), "-C", &stage.to_string_lossy()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .status()
        .map_err(|e| format!("Failed to extract Linux update archive: {e}"))?;
    let _ = fs::remove_file(tar_path);
    if !st.success() {
        let _ = fs::remove_dir_all(&stage);
        return Err(format!("tar extraction failed (exit {:?}).", st.code()));
    }

    let mut tops: Vec<PathBuf> = Vec::new();
    if let Ok(entries) = fs::read_dir(&stage) {
        for e in entries.flatten() {
            if e.path().is_dir() {
                tops.push(e.path());
            }
        }
    }
    if tops.len() != 1 || !tops[0].join(bin_name).is_file() {
        let _ = fs::remove_dir_all(&stage);
        return Err("Linux update archive layout invalid (missing amara-suite binary).".into());
    }
    let new_dir = &tops[0];
    crate::installer::make_executable(&new_dir.join(bin_name));
    let _ = fs::write(new_dir.join(".amara_install"), new_ver);

    let script_path = stage.join("swap.sh");
    let q_old = sh_quote(&old.to_string_lossy());
    let q_dest = sh_quote(&dest.to_string_lossy());
    let q_new = sh_quote(&new_dir.to_string_lossy());
    let q_stage = sh_quote(&stage.to_string_lossy());
    let q_bin = sh_quote(bin_name);

    let script = format!(
        "#!/bin/sh\n\
         while kill -0 {pid} 2>/dev/null; do sleep 0.2; done\n\
         rm -rf {q_old}\n\
         if mv {q_dest} {q_old}; then\n\
           if mv {q_new} {q_dest}; then\n\
             rm -rf {q_old}\n\
           else\n\
             mv {q_old} {q_dest}\n\
           fi\n\
         fi\n\
         cd {q_dest} && nohup ./{q_bin} >/dev/null 2>&1 &\n\
         rm -rf {q_stage}\n"
    );
    fs::write(&script_path, script).map_err(|e| e.to_string())?;
    crate::installer::make_executable(&script_path);

    StdCommand::new("/bin/sh")
        .arg(&script_path)
        // Its own group: closing the terminal the app was started from must not stop the swap halfway.
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to start Linux update swap script: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn version_comparison_handles_semver_and_v_prefix() {
        assert!(is_newer("4.0.1", "4.0.0"));
        assert!(is_newer("v4.1.0", "4.0.1"));
        assert!(is_newer("4.0.1", "3.0.0"));
        assert!(!is_newer("4.0.1", "4.0.1"));
        assert!(!is_newer("4.0.0", "4.0.1"));
        assert!(!is_newer("4.0.1-beta.1", "4.0.1"));
    }

    #[test]
    fn embedded_public_key_is_valid_ed25519() {
        let pk = decode_hex(PUBLIC_KEY_HEX).expect("hex decode");
        let arr: [u8; 32] = pk.try_into().expect("32 bytes");
        VerifyingKey::from_bytes(&arr).expect("valid Ed25519 public key");
    }

    #[test]
    fn ed25519_verification_matches_v3_domain_and_rejects_tamper() {
        let seed = [0x42u8; 32];
        let sk = SigningKey::from_bytes(&seed);
        let pub_hex: String = sk
            .verifying_key()
            .as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();

        let payload = b"Amara Suite v4.0.1 test release binary";
        let mut digest = [0u8; 32];
        digest.copy_from_slice(&Sha256::digest(payload));

        let mut msg = Vec::new();
        msg.extend_from_slice(UPDATE_DOMAIN);
        msg.extend_from_slice(&digest);
        let sig = sk.sign(&msg).to_bytes();

        assert!(verify_ed25519_digest(&digest, &sig, &pub_hex).unwrap());

        // Tamper 1 bit in digest -> MUST reject
        let mut bad_digest = digest;
        bad_digest[0] ^= 1;
        assert!(!verify_ed25519_digest(&bad_digest, &sig, &pub_hex).unwrap());

        // Tamper 1 bit in signature -> MUST reject
        let mut bad_sig = sig;
        bad_sig[63] ^= 1;
        assert!(!verify_ed25519_digest(&digest, &bad_sig, &pub_hex).unwrap());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn update_helper_really_runs_its_script() {
        let dir = env::temp_dir().join(format!("amara helper test {}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("helper.ps1");
        fs::write(
            &script,
            "param([int]$WaitPid, [string]$SetupPath)\r\n\
             Set-Content -LiteralPath ([IO.Path]::ChangeExtension($MyInvocation.MyCommand.Path, 'started')) -Value \"$WaitPid $SetupPath\"\r\n",
        )
        .unwrap();
        let result = start_helper(&script, &["-WaitPid", "7", "-SetupPath", "C:\\a b\\Setup.exe"]);
        let mut said = String::new();
        for _ in 0..40 {
            said = fs::read_to_string(dir.join("helper.started")).unwrap_or_default();
            if said.contains("Setup.exe") {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }

        // A script that cannot run must be reported, so the app stays open.
        fs::write(&script, "exit 1\r\n").unwrap();
        let refused = start_helper(&script, &[]);
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(result, Ok(()));
        assert_eq!(said.trim(), "7 C:\\a b\\Setup.exe");
        assert!(refused.is_err());
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn linux_update_swaps_the_folder_and_starts_the_new_app() {
        let root = env::temp_dir().join(format!("amara swap test {}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let installed = root.join("amara-suite");
        let packed = root.join("pack").join("Amara-Suite-9.9.9");
        fs::create_dir_all(&installed).unwrap();
        fs::create_dir_all(&packed).unwrap();
        fs::write(installed.join("amara-suite"), "#!/bin/sh\n").unwrap();
        fs::write(installed.join("only-in-the-old-one"), "").unwrap();
        fs::write(packed.join("amara-suite"), "#!/bin/sh\necho new > started\n").unwrap();
        let tar = root.join("update.tar.gz");
        let packing = StdCommand::new("tar")
            .arg("-czf")
            .arg(&tar)
            .arg("-C")
            .arg(root.join("pack"))
            .arg("Amara-Suite-9.9.9")
            .status()
            .unwrap();
        assert!(packing.success());

        let mut old_app = StdCommand::new("sleep").arg("1").spawn().unwrap();
        swap_linux_install(&tar, "9.9.9", &installed.join("amara-suite"), old_app.id()).unwrap();
        let waited_for_the_old_app = installed.join("only-in-the-old-one").is_file();
        old_app.wait().unwrap();
        for _ in 0..200 {
            if installed.join("started").is_file() && !root.join(".amara-suite-update").exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let started = fs::read_to_string(installed.join("started")).unwrap_or_default();
        let version = fs::read_to_string(installed.join(".amara_install")).unwrap_or_default();
        let old_file_left = installed.join("only-in-the-old-one").exists();
        let leftovers = root.join(".amara-suite-update").exists() || root.join(".amara-suite-old").exists();
        let _ = fs::remove_dir_all(&root);

        assert!(waited_for_the_old_app);
        assert_eq!(started.trim(), "new");
        assert_eq!(version, "9.9.9");
        assert!(!old_file_left && !leftovers);
    }

    #[test]
    fn windows_signature_is_found_under_its_new_name() {
        let asset = |name: &str| serde_json::json!({ "name": name, "browser_download_url": format!("https://example.com/{name}"), "size": 64 });
        let assets = [asset("Amara.Suite.Setup.exe"), asset("Amara.Suite.Setup.exe.ed25519")];
        let w = pick_release_asset(&assets, "4.0.3", true).expect("win asset");
        assert_eq!(w.name, "Amara.Suite.Setup.exe");
        assert_eq!(w.sig_url, "https://example.com/Amara.Suite.Setup.exe.ed25519");
    }

    #[test]
    fn asset_matcher_finds_windows_and_linux_packages_with_sigs() {
        let assets = vec![
            serde_json::json!({
                "name": "Amara.Suite.Setup.exe",
                "browser_download_url": "https://example.com/Amara.Suite.Setup.exe",
                "size": 10240000,
                "digest": "sha256:abcdef012345"
            }),
            serde_json::json!({
                "name": "Amara.Suite.Setup.exe.sig",
                "browser_download_url": "https://example.com/Amara.Suite.Setup.exe.sig",
                "size": 64
            }),
            serde_json::json!({
                "name": "Amara-Suite-4.0.1-linux-x64.tar.gz",
                "browser_download_url": "https://example.com/Amara-Suite-4.0.1-linux-x64.tar.gz",
                "size": 11500000
            }),
            serde_json::json!({
                "name": "Amara-Suite-4.0.1-linux-x64.tar.gz.sig",
                "browser_download_url": "https://example.com/Amara-Suite-4.0.1-linux-x64.tar.gz.sig",
                "size": 64
            }),
        ];

        let w = pick_release_asset(&assets, "4.0.1", true).expect("win asset");
        assert_eq!(w.name, "Amara.Suite.Setup.exe");
        assert_eq!(w.sig_url, "https://example.com/Amara.Suite.Setup.exe.sig");
        assert_eq!(w.sha256, "abcdef012345");

        let l = pick_release_asset(&assets, "4.0.1", false).expect("linux asset");
        assert_eq!(l.name, "Amara-Suite-4.0.1-linux-x64.tar.gz");
        assert_eq!(l.sig_url, "https://example.com/Amara-Suite-4.0.1-linux-x64.tar.gz.sig");
    }
}
