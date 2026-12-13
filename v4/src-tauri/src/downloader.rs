use crate::compress::JobProgressEvent;
use crate::ffmpeg::{clean_win_path, find_ffmpeg, quiet_cmd};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::settings::{data_dir, desktop_dir};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

fn exe_name(stem: &str) -> String {
    if cfg!(target_os = "windows") { format!("{stem}.exe") } else { stem.into() }
}

pub fn find_ytdlp() -> Option<PathBuf> {
    let bin = exe_name("yt-dlp");
    let mut cands = Vec::new();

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
    cands.push(data_dir().join("bin").join(&bin));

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
        .arg("--version")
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

pub fn fetch_video_meta(url: &str) -> Result<VideoMeta, String> {
    let bin = find_ytdlp().ok_or("yt-dlp not found. Place yt-dlp.exe next to the app or in PATH.")?;
    let out = quiet_cmd(&bin)
        .args(["--dump-single-json", "--flat-playlist", "--no-warnings", url])
        .output()
        .map_err(|e| format!("Failed to run yt-dlp: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { "Could not fetch video info.".into() } else { err });
    }
    let val: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let entries = val.get("entries").and_then(Value::as_array);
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

    let tpl = match req.template.as_deref().unwrap_or("title") {
        "uploader_title" => "%(uploader,channel|Unknown).60B - %(title).110B.%(ext)s",
        "date_title" => "%(upload_date>%Y-%m-%d|undated)s - %(title).110B.%(ext)s",
        "playlist_index" => "%(playlist_index&{:02d} - |)s%(title).120B.%(ext)s",
        "id_title" => "%(title).120B [%(id)s].%(ext)s",
        _ => "%(title).140B.%(ext)s",
    };

    let mut args: Vec<String> = vec![
        "--newline".into(),
        "--no-colors".into(),
        "--progress-template".into(),
        "AMARA_PROG:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s".into(),
        "--print".into(),
        "after_move:AMARA_FILE:%(filepath)s".into(),
        "-P".into(),
        clean_win_path(&base_dir),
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
    let is_audio_q = matches!(req.quality.as_str(), "mp3" | "m4a" | "wav" | "opus" | "flac");
    let afmt_adv = req.audio_fmt.as_deref().unwrap_or("same");
    let ab_k = req.abitrate.unwrap_or(0);
    let cont = match req.container.as_deref().unwrap_or("mp4") {
        "mkv" => "mkv",
        "webm" => "webm",
        _ => "mp4",
    };
    let pref_vc = match req.vcodec.as_deref().unwrap_or("auto") {
        "h264" => Some("vcodec^=avc1"),
        "vp9" => Some("vcodec^=vp0?9"),
        "av1" => Some("vcodec^=av01"),
        _ => if req.h264 { Some("vcodec^=avc1") } else { None },
    };
    let max_fps = req.max_fps.unwrap_or(0);
    let fps_sel = if max_fps > 0 { format!("[fps<={max_fps}]") } else { String::new() };

    if is_audio_q || (afmt_adv != "same" && !afmt_adv.is_empty() && req.quality == "audio") {
        let af = if afmt_adv != "same" && !afmt_adv.is_empty() { afmt_adv } else { req.quality.as_str() };
        summary = format!("Audio ({})", af.to_uppercase());
        args.extend(["-x".into(), "--audio-format".into(), af.into()]);
        if ab_k > 0 {
            args.extend(["--audio-quality".into(), format!("{ab_k}K")]);
        } else {
            args.extend(["--audio-quality".into(), "0".into()]);
        }
    } else {
        let h_opt = match req.quality.as_str() {
            "4k" | "2160" => Some("2160"),
            "1440" => Some("1440"),
            "1080" => Some("1080"),
            "720" => Some("720"),
            "480" => Some("480"),
            _ => None,
        };
        let h_sel = h_opt.map(|h| format!("[height<={h}]")).unwrap_or_default();
        let tag = match h_opt {
            Some("2160") => "4K".to_string(),
            Some(h) => format!("{h}p"),
            None => "Best".to_string(),
        };
        let vc_lbl = if let Some(v) = pref_vc {
            if v.contains("avc1") { " H.264" } else if v.contains("vp") { " VP9" } else { " AV1" }
        } else { "" };
        summary = format!("Video {tag}{vc_lbl} ({})", cont.to_uppercase());
        let fmt = if let Some(vc) = pref_vc {
            format!("bv*{h_sel}{fps_sel}[{vc}]+ba/bv*{h_sel}{fps_sel}+ba/b{h_sel}/bv*+ba/b")
        } else {
            format!("bv*{h_sel}{fps_sel}+ba/b{h_sel}/bv*+ba/b")
        };
        args.extend(["-f".into(), fmt, "--merge-output-format".into(), cont.into()]);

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
    }

    args.push(req.url.trim().to_string());
    emit_log(&app, &req.job_id, format!("Starting yt-dlp ({summary})…"));
    emit_log(&app, &req.job_id, format!("$ {}", crate::media_jobs::format_cmd_for_log("yt-dlp", &args)));

    let mut cmd = Command::new(&bin);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start yt-dlp: {e}"))?;
    let stdout = child.stdout.take().ok_or("Missing yt-dlp stdout")?;
    let stderr = child.stderr.take().ok_or("Missing yt-dlp stderr")?;

    let app_e = app.clone();
    let jid_e = req.job_id.clone();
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
    let mut final_file = String::new();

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
                            &app,
                            JobProgressEvent {
                                job_id: req.job_id.clone(),
                                pct: pct.clamp(0.0, 99.5),
                                speed: spd,
                                fps: String::new(),
                                eta_sec: None,
                                pass: 1,
                            },
                        );
                    }
                } else if let Some(fp) = s.strip_prefix("AMARA_FILE:") {
                    final_file = fp.trim().to_string();
                    emit_log(&app, &req.job_id, format!("Saved: {final_file}"));
                } else if !s.is_empty() {
                    emit_log(&app, &req.job_id, s.to_string());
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
    if !status.success() {
        return Err(if err_tail.is_empty() {
            "Download failed. Check the link and try again.".into()
        } else {
            err_tail
        });
    }

    let out_path = if !final_file.is_empty() {
        PathBuf::from(&final_file)
    } else {
        base_dir
    };
    let after = fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    let output_name = out_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Downloaded")
        .to_string();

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
