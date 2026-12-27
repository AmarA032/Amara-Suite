use crate::compress::JobProgressEvent;
use crate::ffmpeg::{clean_win_path, find_ffmpeg, quiet_cmd};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::settings::{data_dir, desktop_dir};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

fn exe_name(stem: &str) -> String {
    if cfg!(target_os = "windows") { format!("{stem}.exe") } else { stem.into() }
}

pub fn find_ytdlp() -> Option<PathBuf> {
    let bin = exe_name("yt-dlp");
    // The user's in-app update must supersede stale portable and Python copies.
    let mut cands = vec![data_dir().join("bin").join(&bin)];

    if let Ok(exe) = env::current_exe() {
        if let Some(d) = exe.parent() {
            cands.push(d.join(&bin));
            cands.push(d.join("bin").join(&bin));
            // Also check dev workspace `.venv/Scripts/yt-dlp.exe`
            for anc in d.ancestors().take(5) {
                cands.push(anc.join(".venv").join("Scripts").join(&bin));
            }
        }
    }
    cands.push(data_dir().join(&bin));

    #[cfg(target_os = "windows")]
    if let Some(local) = dirs::data_local_dir() {
        let pkgs = local.join("Packages");
        if let Ok(entries) = fs::read_dir(&pkgs) {
            for e in entries.flatten() {
                let n = e.file_name().to_string_lossy().to_string();
                if n.starts_with("PythonSoftwareFoundation.Python.") {
                    cands.push(e.path().join("LocalCache").join("local-packages").join("Python312").join("Scripts").join(&bin));
                    cands.push(e.path().join("LocalCache").join("local-packages").join("Python313").join("Scripts").join(&bin));
                    cands.push(e.path().join("LocalCache").join("local-packages").join("Python311").join("Scripts").join(&bin));
                }
            }
        }
    }

    for c in cands {
        if c.is_file() {
            return Some(fs::canonicalize(&c).unwrap_or(c));
        }
    }

    if let Some(path_var) = env::var_os("PATH") {
        for d in env::split_paths(&path_var) {
            let full = d.join(&bin);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
pub struct YtdlpStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: String,
    pub download_url: &'static str,
}

pub fn inspect_ytdlp() -> YtdlpStatus {
    let url = if cfg!(target_os = "windows") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    };
    let Some(bin) = find_ytdlp() else {
        return YtdlpStatus {
            found: false,
            path: None,
            version: String::new(),
            download_url: url,
        };
    };
    let ver = quiet_cmd(&bin)
        .args(["--ignore-config", "--version"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    YtdlpStatus {
        found: true,
        path: Some(clean_win_path(&bin)),
        version: ver,
        download_url: url,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct VideoMeta {
    pub title: String,
    pub uploader: String,
    pub duration: f64,
    pub extractor: String,
    pub is_playlist: bool,
    pub entry_count: usize,
    pub thumbnail: String,
}

/// What yt-dlp said about the last single video that was looked up. A download that follows soon uses
/// it instead of asking the site everything a second time, which saves about three seconds.
static LAST_LOOKUP: Mutex<Option<(String, Instant, Vec<u8>)>> = Mutex::new(None);

fn remember_lookup(url: &str, json: Vec<u8>) {
    *LAST_LOOKUP.lock().unwrap_or_else(|e| e.into_inner()) = Some((url.trim().into(), Instant::now(), json));
}

/// Media addresses go stale, so only what was looked up in the last ten minutes counts.
fn recent_lookup(url: &str) -> Option<Vec<u8>> {
    let last = LAST_LOOKUP.lock().unwrap_or_else(|e| e.into_inner());
    last.as_ref().filter(|(u, at, _)| u == url.trim() && at.elapsed() < Duration::from_secs(600)).map(|(.., json)| json.clone())
}

pub fn fetch_video_meta(url: &str) -> Result<VideoMeta, String> {
    let bin = find_ytdlp().ok_or("yt-dlp not found. Place yt-dlp.exe next to the app or in PATH.")?;
    let mut args: Vec<String> = vec![
        "--ignore-config".into(), "--encoding".into(), "utf-8".into(),
        "--dump-single-json".into(),
        "--flat-playlist".into(),
        "--no-warnings".into(),
    ];
    if let Some(deno) = find_deno() {
        args.extend(["--js-runtimes".into(), format!("deno:{}", clean_win_path(&deno))]);
    }
    args.push("--".into());
    args.push(url.into());
    let out = quiet_cmd(&bin)
        .args(&args)
        .output()
        .map_err(|e| format!("Failed to run yt-dlp: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { "Could not fetch video info.".into() } else { err });
    }
    let val: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let entries = val.get("entries").and_then(Value::as_array);
    if entries.is_none() && val.get("formats").is_some() { remember_lookup(url, out.stdout); }
    Ok(VideoMeta {
        title: val.get("title").and_then(Value::as_str).unwrap_or("Untitled").into(),
        uploader: val.get("uploader").or_else(|| val.get("channel")).and_then(Value::as_str).unwrap_or("").into(),
        duration: val.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
        extractor: val.get("extractor_key").and_then(Value::as_str).unwrap_or("").into(),
        is_playlist: entries.is_some(),
        entry_count: entries.map(|e| e.len()).unwrap_or(1),
        thumbnail: val.get("thumbnail").and_then(Value::as_str).unwrap_or("").into(),
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct DownloadRequest {
    pub job_id: String,
    pub url: String,
    /// best | 4k | 1440 | 1080 | 720 | 480 | mp3 | m4a | wav | opus
    pub quality: String,
    pub h264: bool,
    pub playlist: bool,
    pub cookies: Option<String>, // "" | "firefox" | "chrome" | "edge" | "brave" | "opera"
    // Full v3 Advanced options (all optional with clean defaults)
    #[serde(default)]
    pub container: Option<String>,   // mp4 | mkv | webm
    #[serde(default)]
    pub vcodec: Option<String>,      // auto | h264 | vp9 | av1
    #[serde(default)]
    pub max_fps: Option<u32>,        // 0 | 60 | 30
    #[serde(default)]
    pub out_fps: Option<u32>,        // 0 | 24 | 30 | 60
    #[serde(default)]
    pub audio_fmt: Option<String>,   // same | mp3 | m4a | opus | flac | wav | vorbis | aac | alac
    #[serde(default)]
    pub abitrate: Option<u32>,       // 96 | 128 | 160 | 192 | 256 | 320
    #[serde(default)]
    pub subs: Option<String>,        // none | embed | file | both
    #[serde(default)]
    pub sub_langs: Option<String>,   // e.g. "tr,en"
    #[serde(default)]
    pub auto_subs: Option<bool>,
    #[serde(default)]
    pub thumb: Option<bool>,
    #[serde(default)]
    pub metadata: Option<bool>,
    #[serde(default)]
    pub chapters: Option<bool>,
    #[serde(default)]
    pub sponsorblock: Option<bool>,
    #[serde(default)]
    pub start: Option<String>,       // e.g. "0:30"
    #[serde(default)]
    pub end: Option<String>,         // e.g. "1:45"
    #[serde(default)]
    pub ratelimit: Option<u32>,      // MB/s (0 = unlimited)
    #[serde(default)]
    pub template: Option<String>,    // title | uploader_title | date_title | playlist_index
}

pub fn find_deno() -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") { "deno.exe" } else { "deno" };
    for root in crate::ai_engine::data_roots() {
        let p = root.join("deno").join(exe_name);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(path_var) = env::var_os("PATH") {
        for d in env::split_paths(&path_var) {
            let full = d.join(exe_name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

/// What the user asked for. 0 and "" mean no preference, the codec is spelled like ffprobe does.
#[derive(Debug, Clone, Copy)]
struct VideoAsk {
    height: u32,
    max_fps: u32,
    codec: &'static str,
}

impl VideoAsk {
    fn size_label(&self) -> String {
        match self.height {
            0 => "Best".into(),
            2160 => "4K".into(),
            h => format!("{h}p"),
        }
    }

    fn codec_label(&self) -> &'static str {
        match self.codec { "h264" => "H.264", "vp9" => "VP9", "av1" => "AV1", _ => "" }
    }

    /// yt-dlp's -f and -S. The limits are filters: FPS is given up before height, height only at the very end.
    fn format_args(&self) -> (String, Option<String>) {
        // "+h264" ranks H.265 and VP9 next, "vp9.2" keeps HDR VP9 ahead of plain VP9 as yt-dlp does by default.
        let (codecs, codec_sort): (&[&str], &str) = match self.codec {
            "h264" => (&["[vcodec~='^(avc|h264)']", ""], ",+vcodec:h264"),
            "vp9" => (&["[vcodec~='^vp0?9']", ""], ",vcodec:vp9.2"),
            "av1" => (&["[vcodec^=av01]", ""], ",vcodec:av01"),
            _ => (&[""], ""),
        };
        let (h, fps) = (self.height, self.max_fps);
        // An upright 1080x1920 video is 1080p too, but its height is 1920. Only upright formats can match the
        // first filter (width <= h < height), so landscape videos always use the second one.
        let sizes = if h > 0 {
            vec![format!("[width<={h}][height>{h}]"), format!("[height<={h}]")]
        } else {
            vec![String::new()]
        };
        let rates = if fps > 0 { vec![format!("[fps<={fps}]"), String::new()] } else { vec![String::new()] };

        let mut alts: Vec<String> = Vec::new();
        for rate in &rates {
            for codec in codecs {
                alts.extend(sizes.iter().map(|size| format!("bv*{size}{rate}{codec}+ba")));
            }
            alts.extend(sizes.iter().map(|size| format!("b{size}{rate}")));
        }
        if h > 0 {
            alts.extend(["bv*+ba".into(), "b".into()]);
        }

        // With a limit, "best" means the largest format below it, else the smallest above it, so the last
        // alternative takes the closest quality. Only video fields: they are equal for all audio formats,
        // so the choice of audio stays yt-dlp's own.
        let sort = (h > 0 || fps > 0).then(|| {
            let limit = |name: &str, v: u32| if v > 0 { format!("{name}:{v}") } else { name.to_string() };
            format!("{},{}{codec_sort}", limit("res", h), limit("fps", fps))
        });
        (alts.join("/"), sort)
    }

    /// Log line with what really arrived and, if it is not what was asked for, the difference.
    /// `fps_changed`: the Output FPS option set the rate, so it says nothing about the source.
    fn report(&self, w: u32, h: u32, fps: f64, vcodec: &str, fps_changed: bool) -> String {
        let rate = (fps * 100.0).round() / 100.0;
        let mut line = format!("Downloaded: {w}x{h}");
        if rate > 0.0 { line += &format!(", {rate} fps"); }
        if !vcodec.is_empty() { line += &format!(", {vcodec}"); }

        let (short, long) = (w.min(h), w.max(h));
        let same_codec = !self.codec.is_empty() && vcodec == self.codec;
        let mut diff: Vec<String> = Vec::new();
        if self.height > 0 && short > 0 {
            // Wide films count by their long side (1920x800 is 1080p). Encoders round by a few pixels.
            if short + 8 < self.height && (long + 8) * 9 < self.height * 16 {
                // Safe to say: the filters and the sorting take the largest one that fits.
                let codec = if same_codec { format!("{} ", self.codec_label()) } else { String::new() };
                let limit = if self.max_fps > 0 { format!(" up to {} fps", self.max_fps) } else { String::new() };
                diff.push(format!("no larger {codec}version{limit} was available"));
            } else if short > self.height + 8 {
                diff.push(format!("this is larger than {}", self.size_label()));
            }
        }
        if !self.codec.is_empty() && !vcodec.is_empty() && !same_codec {
            diff.push(format!("got {vcodec} instead of {}", self.codec_label()));
        }
        if self.max_fps > 0 && !fps_changed && fps > f64::from(self.max_fps) + 1.0 {
            diff.push(format!("{rate} fps is above the limit"));
        }
        if !diff.is_empty() {
            let mut ask: Vec<String> = Vec::new();
            if self.height > 0 { ask.push(self.size_label()); }
            if !self.codec.is_empty() { ask.push(self.codec_label().into()); }
            if self.max_fps > 0 { ask.push(format!("up to {} fps", self.max_fps)); }
            line += &format!(". Asked for {}: {}.", ask.join(" "), diff.join(", "));
        }
        line
    }
}

struct YtdlpRun {
    ok: bool,
    errors: String,
    files: Vec<String>,
}

/// Lower-case names in a folder. Taken before a job, it tells which files yt-dlp only found.
fn names_in(dir: &Path) -> HashSet<String> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().to_lowercase()).collect()
}

fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to).or_else(|_| fs::copy(from, to).and_then(|_| fs::remove_file(from)))
}

/// Where finished files end up. For sound, yt-dlp works in a folder of its own: next to a video of the same
/// name it would take that for its source and delete it after the conversion.
struct Shelf {
    workshop: Option<tempfile::TempDir>,
    folder: PathBuf,
    playlist: bool,
}

impl Shelf {
    fn work_dir(&self) -> &Path { self.workshop.as_ref().map_or(&self.folder, |d| d.path()) }

    /// Moves a finished file and its subtitles or cover out of the workshop. Returns where it is now.
    fn take(&self, reported: &str) -> String {
        let from = Path::new(reported);
        let (Some(shop), Some(stem), Some(ext)) = (&self.workshop, from.file_stem().and_then(|s| s.to_str()), from.extension().and_then(|s| s.to_str())) else {
            return reported.into();
        };
        let mut name = stem.to_string();
        let mut to = self.folder.join(format!("{name}.{ext}"));
        if to.exists() {
            if self.playlist {
                let _ = fs::remove_file(from); // Already there from an earlier run of the same list.
                return clean_win_path(&to);
            }
            name = format!("{stem} ({})", free_number(&self.folder, stem));
            to = self.folder.join(format!("{name}.{ext}"));
        }
        if move_file(from, &to).is_err() { return reported.into(); }
        for extra in fs::read_dir(shop.path()).into_iter().flatten().flatten() {
            let file = extra.file_name().to_string_lossy().into_owned();
            let Some(rest) = file.strip_prefix(stem).filter(|r| r.starts_with('.')) else { continue };
            let kind = rest.rsplit('.').next().unwrap_or_default().to_ascii_lowercase();
            if matches!(kind.as_str(), "srt" | "vtt" | "ass" | "lrc" | "jpg" | "jpeg" | "png" | "webp") {
                let _ = move_file(&extra.path(), &self.folder.join(format!("{name}{rest}")));
            }
        }
        clean_win_path(&to)
    }
}

/// The first number from 2 on for which no "stem (n).anything" exists in the folder.
fn free_number(folder: &Path, stem: &str) -> usize {
    let names = names_in(folder);
    (2..).find(|n| { let start = format!("{stem} ({n}).").to_lowercase(); !names.iter().any(|f| f.starts_with(&start)) }).unwrap_or(2)
}

/// The output template for a second file next to `old`.
fn free_copy_name(template: &str, old: &Path) -> String {
    let stem = old.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    let n = free_number(old.parent().unwrap_or(Path::new(".")), stem);
    template.replace(".%(ext)s", &format!(" ({n}).%(ext)s"))
}

/// One download: from what the lookup found, if there is any, else or when that fails from the link.
/// YouTube sometimes refuses a request that works a moment later, so a 403 is tried again.
async fn fetch(app: &AppHandle, req: &DownloadRequest, bin: &Path, args: &[String], known: Option<&[u8]>, shelf: &Shelf, cancel: &AtomicBool) -> Result<YtdlpRun, String> {
    if let Some(json) = known {
        let from_lookup = [args, &["--load-info-json".into(), "-".into()]].concat();
        let run = run_ytdlp(app, &req.job_id, bin, &from_lookup, Some(json), shelf, cancel).await?;
        if !run.files.is_empty() { return Ok(run); }
        emit_log(app, &req.job_id, "Asking the site again…");
    }
    let from_link = [args, &["--".into(), req.url.trim().to_string()]].concat();
    let mut tries = 0;
    loop {
        let run = run_ytdlp(app, &req.job_id, bin, &from_link, None, shelf, cancel).await?;
        tries += 1;
        if tries == 3 || !run.files.is_empty() || !run.errors.contains("HTTP Error 403") { return Ok(run); }
        emit_log(app, &req.job_id, "The site refused, trying again…");
        tokio::time::sleep(Duration::from_millis(1500)).await;
    }
}

/// Runs yt-dlp once, passing its progress on. An error only when it could not run or was cancelled.
async fn run_ytdlp(app: &AppHandle, job_id: &str, bin: &Path, args: &[String], input: Option<&[u8]>, shelf: &Shelf, cancel: &AtomicBool) -> Result<YtdlpRun, String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .kill_on_drop(true)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start yt-dlp: {e}"))?;
    if let (Some(bytes), Some(mut pipe)) = (input.map(<[u8]>::to_vec), child.stdin.take()) {
        tokio::spawn(async move { let _ = pipe.write_all(&bytes).await; });
    }
    let stdout = child.stdout.take().ok_or("Missing yt-dlp stdout")?;
    let stderr = child.stderr.take().ok_or("Missing yt-dlp stderr")?;

    let app_e = app.clone();
    let jid_e = job_id.to_string();
    let err_task = tokio::spawn(async move {
        let mut ls = BufReader::new(stderr).lines();
        let mut tail = Vec::new();
        while let Ok(Some(l)) = ls.next_line().await {
            let t = l.trim().to_string();
            if !t.is_empty() {
                if tail.len() >= 10 { tail.remove(0); }
                tail.push(t.clone());
                emit_log(&app_e, &jid_e, t);
            }
        }
        tail.join("\n")
    });

    let mut ls = BufReader::new(stdout).lines();
    let mut files: Vec<String> = Vec::new();

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err("CANCELLED".into());
        }
        match tokio::time::timeout(Duration::from_millis(120), ls.next_line()).await {
            Ok(Ok(Some(line))) => {
                let s = line.trim();
                if let Some(rest) = s.strip_prefix("AMARA_PROG:") {
                    let parts: Vec<&str> = rest.split('|').collect();
                    let pct_str = parts.first().copied().unwrap_or("0").trim().trim_end_matches('%');
                    if let Ok(pct) = pct_str.parse::<f64>() {
                        let spd = parts.get(1).copied().unwrap_or("").trim().to_string();
                        emit_progress(
                            app,
                            JobProgressEvent {
                                job_id: job_id.to_string(),
                                pct: pct.clamp(0.0, 99.5),
                                speed: spd,
                                fps: String::new(),
                                eta_sec: None,
                                pass: 1,
                            },
                        );
                    }
                } else if let Some(fp) = s.strip_prefix("AMARA_FILE:") {
                    let file = shelf.take(fp.trim());
                    emit_log(app, job_id, format!("Saved: {file}"));
                    files.push(file);
                } else if !s.is_empty() {
                    emit_log(app, job_id, s.to_string());
                }
            }
            Ok(Ok(None)) | Ok(Err(_)) => break,
            Err(_) => {}
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let err_tail = err_task.await.unwrap_or_default();

    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }
    Ok(YtdlpRun { ok: status.success(), errors: err_tail, files })
}

pub async fn run_download(
    app: AppHandle,
    req: DownloadRequest,
    out_dir_setting: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let bin = find_ytdlp().ok_or("yt-dlp not found. Install yt-dlp.exe to use Video Download.")?;

    let base_dir = if !out_dir_setting.trim().is_empty() {
        let p = PathBuf::from(out_dir_setting.trim());
        let _ = fs::create_dir_all(&p);
        p
    } else {
        desktop_dir()
    };

    let is_audio_q = matches!(req.quality.as_str(), "mp3" | "m4a" | "wav" | "opus" | "flac");
    let afmt_adv = req.audio_fmt.as_deref().unwrap_or("same");
    let sound_only = is_audio_q || (afmt_adv != "same" && !afmt_adv.is_empty() && req.quality == "audio");
    let workshop = if sound_only { Some(tempfile::Builder::new().prefix("amara_v4_dl_").tempdir().map_err(|e| e.to_string())?) } else { None };
    let there_before = names_in(&base_dir);
    let shelf = Shelf { workshop, folder: base_dir.clone(), playlist: req.playlist };

    let tpl = match req.template.as_deref().unwrap_or("title") {
        "uploader_title" => "%(uploader,channel|Unknown).60B - %(title).110B.%(ext)s",
        "date_title" => "%(upload_date>%Y-%m-%d|undated)s - %(title).110B.%(ext)s",
        "playlist_index" => "%(playlist_index&{:02d} - |)s%(title).120B.%(ext)s",
        "id_title" => "%(title).120B [%(id)s].%(ext)s",
        _ => "%(title).140B.%(ext)s",
    };

    let mut args: Vec<String> = vec![
        "--ignore-config".into(), "--encoding".into(), "utf-8".into(),
        "--progress".into(), "--newline".into(),
        "--no-colors".into(),
        "--progress-template".into(),
        "AMARA_PROG:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s".into(),
        "--print".into(),
        "after_move:AMARA_FILE:%(filepath)s".into(),
        "-P".into(),
        clean_win_path(shelf.work_dir()),
        "-o".into(),
        tpl.into(),
    ];

    if let Some(ff) = find_ffmpeg(&custom_ff) {
        if let Some(dir) = ff.parent() {
            args.extend(["--ffmpeg-location".into(), clean_win_path(dir)]);
        }
    }
    if let Some(deno) = find_deno() {
        args.extend(["--js-runtimes".into(), format!("deno:{}", clean_win_path(&deno))]);
    }

    if !req.playlist {
        args.push("--no-playlist".into());
    }
    if let Some(ck) = req.cookies.as_deref() {
        if !ck.trim().is_empty() && ck != "none" {
            args.extend(["--cookies-from-browser".into(), ck.trim().to_string()]);
        }
    }

    let summary: String;
    let mut video_ask: Option<VideoAsk> = None;
    let ab_k = req.abitrate.unwrap_or(0);
    let cont = match req.container.as_deref().unwrap_or("mp4") {
        "mkv" => "mkv",
        "webm" => "webm",
        _ => "mp4",
    };

    if sound_only {
        let af = if afmt_adv != "same" && !afmt_adv.is_empty() { afmt_adv } else { req.quality.as_str() };
        summary = format!("Audio ({})", af.to_uppercase());
        args.extend(["-x".into(), "--audio-format".into(), af.into()]);
        if ab_k > 0 {
            args.extend(["--audio-quality".into(), format!("{ab_k}K")]);
        } else {
            args.extend(["--audio-quality".into(), "0".into()]);
        }
    } else {
        let ask = VideoAsk {
            height: match req.quality.as_str() {
                "4k" | "2160" => 2160,
                "1440" => 1440,
                "1080" => 1080,
                "720" => 720,
                "480" => 480,
                _ => 0,
            },
            max_fps: req.max_fps.unwrap_or(0),
            codec: match req.vcodec.as_deref().unwrap_or("auto") {
                "h264" => "h264",
                "vp9" => "vp9",
                "av1" => "av1",
                _ => if req.h264 { "h264" } else { "" },
            },
        };
        let vc_lbl = if ask.codec.is_empty() { String::new() } else { format!(" {}", ask.codec_label()) };
        summary = format!("Video {}{vc_lbl} ({})", ask.size_label(), cont.to_uppercase());
        let (fmt, sort) = ask.format_args();
        args.extend(["-f".into(), fmt, "--merge-output-format".into(), cont.into()]);
        if let Some(sort) = sort {
            args.extend(["-S".into(), sort]);
        }
        video_ask = Some(ask);

        if let Some(ofps) = req.out_fps.filter(|&f| f > 0) {
            args.extend(["--postprocessor-args".into(), format!("Merger+ffmpeg:-r {ofps}")]);
        }
    }

    // Subtitles
    let sub_mode = req.subs.as_deref().unwrap_or("none");
    if sub_mode != "none" {
        let langs = req.sub_langs.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("tr,en");
        args.extend(["--sub-langs".into(), langs.into(), "--convert-subs".into(), "srt".into()]);
        if matches!(sub_mode, "file" | "both" | "embed") {
            args.push("--write-subs".into());
            if req.auto_subs.unwrap_or(false) {
                args.push("--write-auto-subs".into());
            }
        }
        if matches!(sub_mode, "embed" | "both") && !is_audio_q {
            args.push("--embed-subs".into());
        }
    }
    if req.thumb.unwrap_or(false) { args.push("--embed-thumbnail".into()); }
    if req.metadata.unwrap_or(false) { args.push("--embed-metadata".into()); }
    if req.chapters.unwrap_or(false) && !is_audio_q { args.push("--embed-chapters".into()); }
    if req.sponsorblock.unwrap_or(false) {
        args.extend(["--sponsorblock-remove".into(), "sponsor,selfpromo,interaction".into()]);
    }
    let st = req.start.as_deref().unwrap_or("").trim();
    let en = req.end.as_deref().unwrap_or("").trim();
    if !st.is_empty() || !en.is_empty() {
        let s_tok = if st.is_empty() { "0:00" } else { st };
        let e_tok = if en.is_empty() { "inf" } else { en };
        args.extend(["--download-sections".into(), format!("*{s_tok}-{e_tok}"), "--force-keyframes-at-cuts".into()]);
    }
    if let Some(rl) = req.ratelimit.filter(|&r| r > 0) {
        args.extend(["-r".into(), format!("{rl}M")]);
    } else {
        // Videos that come in many small pieces, several at a time. More would look like an attack.
        args.extend(["-N".into(), "5".into()]);
    }

    emit_log(&app, &req.job_id, format!("Starting yt-dlp ({summary})…"));
    // The lookup runs without cookies, and some sites list subtitles only when asked. A playlist has no formats.
    let plain = !req.playlist && sub_mode == "none" && req.cookies.as_deref().is_none_or(|c| c.trim().is_empty() || c == "none");
    let known = recent_lookup(&req.url).filter(|_| plain);
    let mut run = fetch(&app, &req, &bin, &args, known.as_deref(), &shelf, &cancel).await?;
    // The name does not say which quality or part it is. Keep the old file, but do not pass it off as the
    // new one. In a playlist, skipping what is already there is the point.
    if let (false, [only]) = (req.playlist, run.files.as_slice()) {
        let old = Path::new(only);
        let name = old.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if shelf.workshop.is_none() && there_before.contains(&name) {
            emit_log(&app, &req.job_id, "A file with this name is already there. Downloading next to it…");
            if let Some(at) = args.iter().position(|a| a == tpl) { args[at] = free_copy_name(tpl, old); }
            run = fetch(&app, &req, &bin, &args, known.as_deref(), &shelf, &cancel).await?;
        }
    }
    let YtdlpRun { ok, errors: err_tail, files } = run;
    if !ok {
        return Err(if err_tail.is_empty() {
            "Download failed. Check the link and try again.".into()
        } else {
            err_tail
        });
    }

    let out_path = PathBuf::from(files.last().cloned().unwrap_or_default());
    if !out_path.is_file() {
        return Err("yt-dlp finished without a media file. Check the link and selected format.".into());
    }
    let after = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    let output_name = out_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Downloaded")
        .to_string();

    if let Some(ask) = video_ask {
        // Only a log line: a failing or slow ffprobe must not spoil the download, nor a long playlist hold it up.
        const MAX_CHECKED: usize = 20;
        let total = files.len();
        let fps_changed = req.out_fps.unwrap_or(0) > 0;
        let check = tokio::task::spawn_blocking(move || {
            files.iter().take(MAX_CHECKED).filter_map(|f| {
                let m = crate::ffmpeg::probe_media(f, &custom_ff).ok().filter(|m| m.has_video)?;
                let line = ask.report(m.width, m.height, m.fps, &m.vcodec, fps_changed);
                Some(if total > 1 { format!("{}: {line}", m.name) } else { line })
            }).collect::<Vec<_>>()
        });
        if let Ok(Ok(lines)) = tokio::time::timeout(Duration::from_secs(20), check).await {
            for line in lines { emit_log(&app, &req.job_id, line); }
            if total > MAX_CHECKED {
                emit_log(&app, &req.job_id, format!("Checked the first {MAX_CHECKED} of {total} files."));
            }
        }
    }

    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: "download".into(),
        output_path: clean_win_path(&out_path),
        output_name,
        before_bytes: after,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(height: u32, max_fps: u32, codec: &'static str) -> VideoAsk {
        VideoAsk { height, max_fps, codec }
    }

    fn check(ask: VideoAsk, format: &str, sort: Option<&str>) {
        let (f, s) = ask.format_args();
        assert_eq!(f, format);
        assert_eq!(s.as_deref(), sort);
    }

    #[test]
    fn a_second_download_gets_a_free_name() {
        let dir = tempfile::tempdir().unwrap();
        let tpl = "%(title).140B.%(ext)s";
        let old = dir.path().join("My clip 1.5.mp4");
        fs::write(&old, "").unwrap();
        assert_eq!(free_copy_name(tpl, &old), "%(title).140B (2).%(ext)s");
        fs::write(dir.path().join("My clip 1.5 (2).mkv"), "").unwrap();
        fs::write(dir.path().join("my CLIP 1.5 (3).mp4"), "").unwrap();
        assert_eq!(free_copy_name(tpl, &old), "%(title).140B (4).%(ext)s");
        assert!(names_in(dir.path()).contains("my clip 1.5.mp4"));
    }

    #[test]
    fn sound_leaves_the_workshop_without_touching_older_files() {
        let (home, shop) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let shop_path = shop.path().to_path_buf();
        let mut shelf = Shelf { workshop: Some(shop), folder: home.path().into(), playlist: false };
        let put = |name: &str, text: &str| { let p = shop_path.join(name); fs::write(&p, text).unwrap(); p.to_string_lossy().into_owned() };
        let read = |name: &str| fs::read_to_string(home.path().join(name)).ok();
        fs::write(home.path().join("Song.mp4"), "video").unwrap();
        put("Song.tr.srt", "subs");
        put("Song.f251.webm.part", "rest");
        assert!(shelf.take(&put("Song.mp3", "one")).ends_with("Song.mp3"));
        assert!(shelf.take(&put("Song.mp3", "two")).ends_with("Song (2).mp3"));
        assert_eq!((read("Song.mp4"), read("Song.mp3"), read("Song (2).mp3")), (Some("video".into()), Some("one".into()), Some("two".into())));
        assert_eq!(read("Song.tr.srt").as_deref(), Some("subs"));
        assert_eq!(read("Song.f251.webm.part"), None);
        // The same list again: what is there stays, nothing is doubled.
        shelf.playlist = true;
        assert!(shelf.take(&put("Song.mp3", "three")).ends_with("Song.mp3"));
        assert_eq!((read("Song.mp3").as_deref(), read("Song (3).mp3")), (Some("one"), None));
        // Videos are written in place.
        shelf.workshop = None;
        assert_eq!(shelf.take("C:/x/Clip.mp4"), "C:/x/Clip.mp4");
    }

    #[test]
    fn only_a_fresh_lookup_of_the_same_link_is_reused() {
        remember_lookup(" https://a.example/1 ", b"{}".to_vec());
        assert_eq!(recent_lookup("https://a.example/1").as_deref(), Some(&b"{}"[..]));
        assert_eq!(recent_lookup("https://a.example/2"), None);
        if let Some(old) = Instant::now().checked_sub(Duration::from_secs(601)) {
            LAST_LOOKUP.lock().unwrap().as_mut().unwrap().1 = old;
            assert_eq!(recent_lookup("https://a.example/1"), None);
        }
    }

    #[test]
    fn unlimited_download_keeps_default_sorting() {
        check(ask(0, 0, ""), "bv*+ba/b", None);
        check(ask(0, 0, "h264"), "bv*[vcodec~='^(avc|h264)']+ba/bv*+ba/b", None);
    }

    #[test]
    fn format_args_for_common_requests() {
        check(
            ask(1080, 0, ""),
            "bv*[width<=1080][height>1080]+ba/bv*[height<=1080]+ba\
             /b[width<=1080][height>1080]/b[height<=1080]\
             /bv*+ba/b",
            Some("res:1080,fps"),
        );
        check(
            ask(1080, 30, ""),
            "bv*[width<=1080][height>1080][fps<=30]+ba/bv*[height<=1080][fps<=30]+ba\
             /b[width<=1080][height>1080][fps<=30]/b[height<=1080][fps<=30]\
             /bv*[width<=1080][height>1080]+ba/bv*[height<=1080]+ba\
             /b[width<=1080][height>1080]/b[height<=1080]\
             /bv*+ba/b",
            Some("res:1080,fps:30"),
        );
        check(
            ask(2160, 0, "h264"),
            "bv*[width<=2160][height>2160][vcodec~='^(avc|h264)']+ba/bv*[height<=2160][vcodec~='^(avc|h264)']+ba\
             /bv*[width<=2160][height>2160]+ba/bv*[height<=2160]+ba\
             /b[width<=2160][height>2160]/b[height<=2160]\
             /bv*+ba/b",
            Some("res:2160,fps,+vcodec:h264"),
        );
        check(ask(0, 30, ""), "bv*[fps<=30]+ba/b[fps<=30]/bv*+ba/b", Some("res,fps:30"));
        assert_eq!(ask(1440, 60, "vp9").format_args().1.as_deref(), Some("res:1440,fps:60,vcodec:vp9.2"));
        assert_eq!(ask(1440, 60, "av1").format_args().1.as_deref(), Some("res:1440,fps:60,vcodec:av01"));
    }

    #[test]
    fn only_the_last_resort_drops_the_height_limit() {
        for h in [480, 720, 1080, 1440, 2160] {
            for fps in [0, 30, 60] {
                for codec in ["", "h264", "vp9", "av1"] {
                    let (f, s) = ask(h, fps, codec).format_args();
                    let alts: Vec<&str> = f.split('/').collect();
                    let (limited, last) = alts.split_at(alts.len() - 2);
                    assert_eq!(last, ["bv*+ba", "b"]);
                    let (wide, upright) = (format!("[height<={h}]"), format!("[width<={h}]"));
                    assert!(limited.iter().all(|a| a.contains(&wide) || a.contains(&upright)), "{f}");
                    // FPS is given up once and does not come back.
                    let with_fps = limited.iter().take_while(|a| a.contains("[fps<=")).count();
                    assert!(limited[with_fps..].iter().all(|a| !a.contains("[fps<=")), "{f}");
                    assert_eq!(with_fps > 0, fps > 0, "{f}");
                    assert!(s.is_some_and(|s| s.starts_with(&format!("res:{h},fps"))));
                }
            }
        }
    }

    #[test]
    fn report_is_plain_when_the_request_was_met() {
        assert_eq!(ask(1080, 60, "h264").report(1920, 1080, 60.0, "h264", false), "Downloaded: 1920x1080, 60 fps, h264");
        assert_eq!(ask(1080, 30, "").report(1920, 1080, 30000.0 / 1001.0, "vp9", false), "Downloaded: 1920x1080, 29.97 fps, vp9");
        // Nothing asked, wide film, rounded size.
        assert_eq!(ask(0, 0, "").report(640, 360, 25.0, "av1", false), "Downloaded: 640x360, 25 fps, av1");
        assert_eq!(ask(1080, 0, "").report(1920, 800, 24.0, "av1", false), "Downloaded: 1920x800, 24 fps, av1");
        assert_eq!(ask(480, 0, "").report(854, 480, 0.0, "av1", false), "Downloaded: 854x480, av1");
    }

    #[test]
    fn report_counts_upright_video_by_its_short_side() {
        assert_eq!(ask(1080, 0, "").report(1080, 1920, 30.0, "vp9", false), "Downloaded: 1080x1920, 30 fps, vp9");
        assert_eq!(
            ask(1080, 0, "").report(480, 854, 30.0, "vp9", false),
            "Downloaded: 480x854, 30 fps, vp9. Asked for 1080p: no larger version was available.",
        );
    }

    #[test]
    fn report_names_every_difference() {
        assert_eq!(
            ask(2160, 0, "h264").report(1920, 1080, 60.0, "h264", false),
            "Downloaded: 1920x1080, 60 fps, h264. Asked for 4K H.264: no larger H.264 version was available.",
        );
        assert_eq!(
            ask(1080, 30, "").report(854, 480, 30.0, "vp9", false),
            "Downloaded: 854x480, 30 fps, vp9. Asked for 1080p up to 30 fps: no larger version up to 30 fps was available.",
        );
        assert_eq!(
            ask(1080, 0, "h264").report(1920, 1080, 30.0, "vp9", false),
            "Downloaded: 1920x1080, 30 fps, vp9. Asked for 1080p H.264: got vp9 instead of H.264.",
        );
        assert_eq!(
            ask(1080, 30, "").report(3840, 2160, 59.94, "av1", false),
            "Downloaded: 3840x2160, 59.94 fps, av1. Asked for 1080p up to 30 fps: this is larger than 1080p, 59.94 fps is above the limit.",
        );
    }

    #[test]
    fn report_ignores_a_rate_set_by_output_fps() {
        assert_eq!(ask(1080, 30, "").report(1920, 1080, 60.0, "h264", true), "Downloaded: 1920x1080, 60 fps, h264");
    }
}
