use crate::compress::{unique_output_path, JobLogEvent, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, real_ext, find_ffmpeg, frame_timing_option, probe_media, quiet_cmd, use_available_av1, MediaInfo};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;

#[derive(Debug, Clone, Serialize)]
pub struct MediaJobResult {
    pub job_id: String,
    pub tool: String,
    pub output_path: String,
    pub output_name: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub elapsed_sec: f64,
    pub summary: String,
}

pub fn emit_log(app: &AppHandle, job_id: &str, line: impl Into<String>) {
    let _ = app.emit(
        "job-log",
        JobLogEvent {
            job_id: job_id.to_string(),
            line: line.into(),
        },
    );
}

pub fn emit_progress(app: &AppHandle, ev: JobProgressEvent) {
    crate::power_saver::progress(app, ev);
}

pub fn format_cmd_for_log(bin: &str, args: &[String]) -> String {
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(bin.to_string());
    let mut skip_next = false;
    for a in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        if a == "-progress" {
            skip_next = true;
            continue;
        }
        if a == "-hide_banner" || a == "-nostats" {
            continue;
        }
        if a.contains(' ') || a.contains('"') {
            parts.push(format!("\"{}\"", a.replace('"', "\\\"")));
        } else {
            parts.push(a.clone());
        }
    }
    let s = parts.join(" ");
    if s.len() > 620 {
        format!("{}…", &s[..620])
    } else {
        s
    }
}

pub fn fmt_clock(secs: f64) -> String {
    let s = secs.max(0.0);
    let total = s.floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let r = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{r:02}")
    } else {
        format!("{m:02}:{r:02}.{}", ((s - s.floor()) * 10.0) as u64)
    }
}

pub async fn run_ffmpeg_progress(
    app: &AppHandle,
    job_id: &str,
    ffmpeg_bin: &Path,
    mut args: Vec<String>,
    duration: f64,
    pass_idx: u8,
    total_passes: u8,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    let pass_started = Instant::now();
    for a in args.iter_mut().filter(|a| *a == "-fps_mode") { *a = frame_timing_option(ffmpeg_bin).into(); }
    let pass_tag = if total_passes > 1 {
        format!("[Pass {pass_idx}/{total_passes}] ")
    } else {
        String::new()
    };
    emit_log(app, job_id, format!("{pass_tag}$ {}", format_cmd_for_log("ffmpeg", &args)));

    let mut cmd = Command::new(ffmpeg_bin);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start FFmpeg: {e}"))?;

    let stdout = child.stdout.take().ok_or("Missing FFmpeg stdout pipe")?;
    let stderr = child.stderr.take().ok_or("Missing FFmpeg stderr pipe")?;

    let app_err = app.clone();
    let jid_err = job_id.to_string();
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut all_lines = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let t = line.trim().to_string();
            if !t.is_empty() {
                if all_lines.len() >= 120 {
                    all_lines.remove(0);
                }
                all_lines.push(t.clone());
                emit_log(&app_err, &jid_err, t);
            }
        }
        all_lines.join("\n")
    });

    let mut lines = BufReader::new(stdout).lines();
    let mut out_us: f64 = 0.0;
    let mut speed = String::new();
    let mut fps = String::new();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut last_log_pct: i32 = -1;
    let mut last_log_ts = Instant::now();
    let pass_base = if total_passes > 1 {
        ((pass_idx - 1) as f64) * (100.0 / total_passes as f64)
    } else {
        0.0
    };
    let pass_span = 100.0 / (total_passes.max(1) as f64);

    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err("CANCELLED".into());
        }
        match tokio::time::timeout(Duration::from_millis(120), lines.next_line()).await {
            Ok(Ok(Some(line))) => {
                if let Some((k, v)) = line.split_once('=') {
                    match k.trim() {
                        "out_time_us" | "out_time_ms" => {
                            if let Ok(p) = v.trim().parse::<f64>() {
                                out_us = p.max(0.0);
                            }
                        }
                        "fps" => fps = v.trim().to_string(),
                        "speed" => speed = v.trim().to_string(),
                        "progress" => {
                            let done_pass = v.trim() == "end";
                            if done_pass || last_emit.elapsed() >= Duration::from_millis(90) {
                                let frac = if done_pass {
                                    1.0
                                } else if duration > 0.05 {
                                    ((out_us / 1_000_000.0) / duration).clamp(0.0, 0.995)
                                } else {
                                    0.0
                                };
                                let spd_num = speed.trim_end_matches('x').parse::<f64>().unwrap_or(0.0);
                                let eta = if !done_pass && duration > 0.05 && spd_num > 0.01 {
                                    Some(((duration - out_us / 1_000_000.0).max(0.0)) / spd_num)
                                } else {
                                    None
                                };
                                let total_pct = (pass_base + frac * pass_span).clamp(0.0, 100.0);
                                emit_progress(
                                    app,
                                    JobProgressEvent {
                                        job_id: job_id.to_string(),
                                        pct: total_pct,
                                        speed: speed.clone(),
                                        fps: fps.clone(),
                                        eta_sec: eta,
                                        pass: pass_idx,
                                    },
                                );
                                let bucket = ((frac * 100.0) as i32 / 20) * 20;
                                if !done_pass
                                    && ((bucket >= 20 && bucket > last_log_pct)
                                        || (last_log_ts.elapsed() >= Duration::from_secs(6) && out_us > 0.0))
                                {
                                    last_log_pct = bucket.max(last_log_pct);
                                    last_log_ts = Instant::now();
                                    let pct_i = (frac * 100.0).round() as i32;
                                    let sp_s = if speed.is_empty() { String::new() } else { format!(" · speed {speed}") };
                                    let fps_s = if fps.is_empty() || fps == "0.0" { String::new() } else { format!(" · {fps} fps") };
                                    emit_log(
                                        app,
                                        job_id,
                                        format!("{pass_tag}{pct_i}% · t={}{sp_s}{fps_s}", fmt_clock(out_us / 1_000_000.0)),
                                    );
                                }
                                last_emit = Instant::now();
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Ok(None)) | Ok(Err(_)) => break,
            Err(_) => {}
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr_all = stderr_task.await.unwrap_or_default();

    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }
    if !status.success() {
        let tail: Vec<&str> = stderr_all.lines().rev().take(8).collect();
        let msg = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        return Err(if msg.is_empty() {
            format!("FFmpeg exited with code {:?}", status.code())
        } else {
            msg
        });
    }
    if total_passes > 1 {
        emit_log(app, job_id, format!("Pass {pass_idx}/{total_passes} finished in {:.1}s", pass_started.elapsed().as_secs_f64()));
    } else {
        emit_log(app, job_id, format!("FFmpeg finished in {:.1}s", pass_started.elapsed().as_secs_f64()));
    }
    Ok(stderr_all)
}

fn require_ffmpeg(custom: &str) -> Result<PathBuf, String> {
    find_ffmpeg(custom).ok_or_else(|| {
        "FFmpeg not found. Install FFmpeg 8.0.1 or pick ffmpeg.exe in Settings.".to_string()
    })
}

fn finish_result(
    job_id: String,
    tool: &str,
    out: &Path,
    before: u64,
    started: Instant,
    summary: String,
) -> Result<MediaJobResult, String> {
    let after = fs::metadata(out).map_err(|e| e.to_string())?.len();
    if after == 0 {
        let _ = fs::remove_file(out);
        return Err("Nothing came out: this part of the file has no picture or sound.".into());
    }
    let output_name = out
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output")
        .to_string();
    Ok(MediaJobResult {
        job_id,
        tool: tool.into(),
        output_path: clean_win_path(out),
        output_name,
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary,
    })
}

/// Chains `atempo` filters cleanly so any factor in `0.25..=4.0` is valid in FFmpeg (`0.5..=2.0` per stage).
pub fn build_atempo_chain(speed: f64) -> String {
    let mut parts = Vec::new();
    let mut rem = speed.clamp(0.25, 4.0);
    while rem > 2.0 {
        parts.push("atempo=2.0".to_string());
        rem /= 2.0;
    }
    while rem < 0.5 {
        parts.push("atempo=0.5".to_string());
        rem /= 0.5;
    }
    parts.push(format!("atempo={rem:.4}"));
    parts.join(",")
}

// ========================================================================= 1. CONVERT
#[derive(Debug, Clone, Deserialize)]
pub struct ConvertRequest {
    pub job_id: String,
    pub path: String,
    /// h264 | hevc | vp9 | av1 | prores | mkv_copy | mp3 | wav | flac | m4a | ogg | opus | gif
    pub format: String,
    pub crf: Option<u8>,
    pub resolution: Option<u32>, // 0 = same, 2160, 1440, 1080, 720, 480
    pub fps: Option<u32>,        // 0 = same
    pub abitrate: Option<u32>,   // 128, 192, 256, 320
    pub enc_mode: Option<String>, // auto | cpu
}

pub async fn run_convert(
    app: AppHandle,
    req: ConvertRequest,
    out_dir: String,
    custom_ff: String,
    hw_encoder: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    let src_str = clean_win_path(&src);
    let sound_only = matches!(req.format.as_str(), "mp3" | "wav" | "flac" | "m4a" | "alac" | "ogg" | "opus" | "aiff" | "wma" | "ac3");
    if sound_only && !info.has_audio { return Err(SILENT.into()); }

    let crf = req.crf.unwrap_or(21).clamp(12, 42);
    let res = req.resolution.unwrap_or(0);
    let fps = req.fps.unwrap_or(0);
    let ab = req.abitrate.unwrap_or(192);
    let auto_hw = req.enc_mode.as_deref().unwrap_or("auto") != "cpu";

    let ext = match req.format.as_str() {
        "h264" | "hevc" | "av1" | "mp4_copy" => "mp4",
        "vp9" => "webm",
        "prores" | "dnxhr" | "mov_h264" => "mov",
        "mkv_copy" | "mkv_h264" | "mkv_hevc" => "mkv",
        "avi" => "avi",
        "ts" => "ts",
        "mp3" => "mp3",
        "wav" => "wav",
        "flac" => "flac",
        "m4a" | "alac" => "m4a",
        "ogg" => "ogg",
        "opus" => "opus",
        "aiff" => "aiff",
        "wma" => "wma",
        "ac3" => "ac3",
        "gif" => "gif",
        _ => "mp4",
    };

    let out = unique_output_path(&src, &out_dir, "_converted", ext);
    let out_str = clean_win_path(&out);

    let mut args = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str,
    ];

    let mut vf: Vec<String> = Vec::new();
    // These keep 10 bits, and with them HDR.
    let stays_hdr = matches!(req.format.as_str(), "hevc" | "mkv_hevc" | "av1" | "vp9" | "prores");
    let hdr = info.hdr && stays_hdr;
    if !sound_only && !req.format.ends_with("_copy") {
        if hdr { info.hdr = false; }
        let plain = info.make_plain();
        if !plain.is_empty() { vf.push(plain.trim_end_matches(',').into()); }
        if matches!(req.format.as_str(), "h264" | "mkv_h264" | "mov_h264" | "hevc" | "mkv_hevc" | "av1" | "ts") {
            args.extend(info.keep_tracks(ext));
        }
    }
    if res > 0 {
        vf.push(format!("scale=-2:min(ih\\,{res})"));
    }
    if fps > 0 {
        vf.push(format!("fps={fps}"));
    }

    let summary: String;
    match req.format.as_str() {
        "mp3" => {
            summary = format!("MP3 {ab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "libmp3lame".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "wav" => {
            summary = "WAV PCM 16-bit".into();
            args.extend(["-vn".into(), "-c:a".into(), "pcm_s16le".into()]);
        }
        "flac" => {
            summary = "FLAC lossless".into();
            args.extend(["-vn".into(), "-c:a".into(), "flac".into()]);
        }
        "m4a" => {
            summary = format!("AAC M4A {ab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "aac".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "ogg" => {
            summary = format!("OGG Vorbis {ab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "libvorbis".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "opus" => {
            summary = format!("Opus {ab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "libopus".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "alac" => {
            summary = "ALAC Apple Lossless (M4A)".into();
            args.extend(["-vn".into(), "-c:a".into(), "alac".into()]);
        }
        "aiff" => {
            summary = "AIFF PCM 16-bit".into();
            args.extend(["-vn".into(), "-c:a".into(), "pcm_s16be".into()]);
        }
        "wma" => {
            let wab = ab.min(320);
            summary = format!("WMA {wab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "wmav2".into(), "-b:a".into(), format!("{wab}k"), "-ac".into(), "2".into()]);
        }
        "ac3" => {
            summary = format!("AC3 Dolby Digital {ab} kbps");
            args.extend(["-vn".into(), "-c:a".into(), "ac3".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "mkv_copy" => {
            summary = "MKV lossless remux".into();
            args.extend(["0:v?", "0:a?", "0:s?", "0:t?"].iter().flat_map(|m| ["-map".to_string(), m.to_string()]));
            args.extend(["-c".into(), "copy".into()]);
            args.extend(info.mkv_subtitles());
        }
        "mp4_copy" => {
            let sound = info.mp4_audio();
            let kept = sound.iter().any(|a| a == "copy");
            summary = if kept { "MP4 lossless remux" } else { "MP4 remux, sound converted to AAC" }.into();
            if info.has_video && !info.video_fits_mp4() {
                return Err(format!("An MP4 cannot hold {} video as it is. Pick H.264 instead.", info.vcodec));
            }
            args.extend(["-map".into(), "0:V:0?".into(), "-map".into(), "0:a?".into(), "-c".into(), "copy".into(), "-movflags".into(), "+faststart".into()]);
            args.extend(sound);
            args.extend(info.keep_tracks("mp4").into_iter().skip(4));
        }
        "dnxhr" => {
            summary = "Avid DNxHR HQ MOV".into();
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-c:v".into(), "dnxhd".into(), "-profile:v".into(), "dnxhr_hq".into(), "-pix_fmt".into(), "yuv422p".into(), "-c:a".into(), "pcm_s16le".into()]);
        }
        "avi" => {
            summary = format!("AVI MPEG-4 (CRF {crf})");
            let qv = ((crf as i32) - 10).clamp(2, 24) / 2;
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-c:v".into(), "mpeg4".into(), "-vtag".into(), "XVID".into(), "-q:v".into(), qv.clamp(2, 12).to_string(), "-c:a".into(), "libmp3lame".into(), "-b:a".into(), format!("{}k", ab.min(320))]);
        }
        "hevc" | "mkv_hevc" => {
            let gpu = auto_hw && hw_encoder.as_deref() == Some("h264_nvenc") && (!hdr || nvenc_takes_10_bits(&ff));
            if gpu {
                summary = format!("HEVC NVENC (CQ {crf})");
                args.extend(["-c:v".into(), "hevc_nvenc".into(), "-preset".into(), "p4".into(), "-rc".into(), "vbr".into(), "-cq".into(), crf.to_string(), "-b:v".into(), "0".into(), "-tag:v".into(), "hvc1".into()]);
            } else {
                summary = format!("HEVC x265 (CRF {crf})");
                args.extend(["-c:v".into(), "libx265".into(), "-preset".into(), "medium".into(), "-crf".into(), crf.to_string(), "-tag:v".into(), "hvc1".into()]);
            }
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            let pix = match (hdr, gpu) { (false, _) => "yuv420p", (true, true) => "p010le", (true, false) => "yuv420p10le" };
            args.extend(["-pix_fmt".into(), pix.into(), "-c:a".into(), "aac".into(), "-b:a".into(), format!("{ab}k")]);
            if matches!(ext, "mp4" | "mov") {
                args.extend(["-movflags".into(), "+faststart".into()]);
            }
        }
        "vp9" => {
            let vq = (crf + 8).min(45);
            summary = format!("VP9 WebM (CRF {vq})");
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-c:v".into(), "libvpx-vp9".into(), "-crf".into(), vq.to_string(), "-b:v".into(), "0".into(), "-row-mt".into(), "1".into(), "-c:a".into(), "libopus".into(), "-b:a".into(), format!("{ab}k")]);
        }
        "av1" => {
            let aq = (crf + 10).min(50);
            summary = format!("AV1 SVT (CRF {aq})");
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-c:v".into(), "libsvtav1".into(), "-crf".into(), aq.to_string(), "-preset".into(), "6".into(), "-c:a".into(), "aac".into(), "-b:a".into(), format!("{ab}k"), "-movflags".into(), "+faststart".into()]);
        }
        "prores" => {
            summary = "ProRes 422 MOV".into();
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-c:v".into(), "prores_ks".into(), "-profile:v".into(), "2".into(), "-pix_fmt".into(), "yuv422p10le".into(), "-c:a".into(), "pcm_s16le".into()]);
        }
        "gif" => {
            let g_fps = if fps > 0 { fps.min(30) } else { 12 };
            let g_w = if res > 0 { res } else { 480 };
            summary = format!("GIF {g_w}px {g_fps} fps");
            args.extend([
                "-vf".into(),
                format!("{}fps={g_fps},scale={g_w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse", vf.first().filter(|f| f.contains("lut3d")).map(|f| format!("{f},")).unwrap_or_default()),
            ]);
        }
        _ => {
            // h264 -> mp4
            if auto_hw && hw_encoder.as_deref() == Some("h264_nvenc") {
                summary = format!("H.264 NVENC (CQ {crf})");
                args.extend(["-c:v".into(), "h264_nvenc".into(), "-preset".into(), "p4".into(), "-rc".into(), "vbr".into(), "-cq".into(), crf.to_string(), "-b:v".into(), "0".into()]);
            } else {
                summary = format!("H.264 x264 (CRF {crf})");
                args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), crf.to_string()]);
            }
            if !vf.is_empty() { args.extend(["-vf".into(), vf.join(",")]); }
            args.extend(["-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "-b:a".into(), format!("{ab}k")]);
            if matches!(ext, "mp4" | "mov") {
                args.extend(["-movflags".into(), "+faststart".into()]);
            }
        }
    }

    args.push(out_str.clone());
    let summary = if use_available_av1(&ff, &mut args) { summary.replace("SVT", "libaom") } else { summary };
    emit_log(&app, &req.job_id, format!("Converting -> {summary}"));

    if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, info.duration, 1, 1, cancel).await {
        let _ = fs::remove_file(&out);
        return Err(e);
    }
    emit_log(&app, &req.job_id, format!("Saved: {out_str}"));
    finish_result(req.job_id, "convert", &out, before, started, summary)
}

// ========================================================================= 2. WAVEFORM & CUT
/// Extracts normalized `0.0..=1.0` audio amplitude peaks using FFmpeg low-rate mono PCM (super fast!).
#[allow(dead_code)]
pub fn extract_waveform(path_str: &str, buckets: usize, custom_ff: &str) -> Result<Vec<f32>, String> {
    let ff = require_ffmpeg(custom_ff)?;
    let count = buckets.clamp(60, 600);
    let out = quiet_cmd(&ff)
        .args([
            "-v", "error",
            "-i", path_str,
            "-vn", "-ac", "1", "-ar", "4000",
            "-f", "s16le", "-",
        ])
        .output()
        .map_err(|e| e.to_string())?;

    let raw = &out.stdout;
    let total_samples = raw.len() / 2;
    if total_samples == 0 {
        return Ok(vec![0.08; count]);
    }

    let step = (total_samples as f64) / (count as f64);
    let mut peaks = vec![0.0f32; count];
    let mut max_p = 0.0001f32;

    for (b, slot) in peaks.iter_mut().enumerate() {
        let s0 = (b as f64 * step) as usize;
        let s1 = (((b + 1) as f64 * step) as usize).max(s0 + 1).min(total_samples);
        let mut p = 0.0f32;
        for i in s0..s1 {
            let sample = i16::from_le_bytes([raw[i * 2], raw[i * 2 + 1]]) as f32 / 32768.0;
            let a = sample.abs();
            if a > p { p = a; }
        }
        *slot = p;
        if p > max_p { max_p = p; }
    }

    for v in &mut peaks {
        *v = (*v / max_p).powf(0.78).clamp(0.03, 1.0);
    }
    Ok(peaks)
}

#[derive(Debug, Clone, Deserialize)]
pub struct CutSegment {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CutRequest {
    pub job_id: String,
    pub path: String,
    pub segments: Vec<CutSegment>,
    pub lossless: bool,
    pub mute: bool,
    pub fade: bool,
}

/// For sound that has to be encoded again: the same kind of file where that is possible, with a codec it can hold.
fn sound_like(ext: &str, codec: &str) -> (&'static str, Vec<String>) {
    let (ext, args): (_, &[&str]) = match ext {
        "wav" => ("wav", if codec == "pcm_s16le" { &["-c:a", "pcm_s16le"] } else { &["-c:a", "pcm_s24le"] }),
        "aiff" | "aif" => ("aiff", &["-c:a", "pcm_s16be"]),
        "flac" => ("flac", &["-c:a", "flac"]),
        "m4a" | "m4b" | "mp4" if codec == "alac" => ("m4a", &["-c:a", "alac"]),
        "m4a" | "m4b" | "mp4" | "mov" | "3gp" => ("m4a", &["-c:a", "aac", "-b:a", "192k"]),
        "aac" => ("aac", &["-c:a", "aac", "-b:a", "192k"]),
        "ogg" | "oga" if codec != "opus" => ("ogg", &["-c:a", "libvorbis", "-b:a", "192k"]),
        "ogg" | "oga" | "opus" => ("opus", &["-c:a", "libopus", "-b:a", "160k"]),
        "wma" => ("wma", &["-c:a", "wmav2", "-b:a", "192k"]),
        "ac3" => ("ac3", &["-c:a", "ac3", "-b:a", "384k"]),
        _ => ("mp3", &["-c:a", "libmp3lame", "-b:a", "192k"]),
    };
    (ext, args.iter().map(|s| s.to_string()).collect())
}

/// Older NVIDIA cards make HEVC, but not with the 10 bits HDR needs.
fn nvenc_takes_10_bits(ff: &Path) -> bool {
    quiet_cmd(ff).args(["-v", "error", "-f", "lavfi", "-i", "color=s=640x360", "-frames:v", "1", "-c:v", "hevc_nvenc", "-pix_fmt", "p010le", "-f", "null", "-"])
        .stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
}

/// The page explains it in the language of the user, see `core.js`.
pub const SILENT: &str = "FILE_SILENT: there is no sound in this file";

/// Filters that show any video in ordinary colors, for the small pictures of the pages. They ask often, so it is remembered.
pub fn preview_filters(path: &str, custom_ff: &str) -> String {
    static SEEN: std::sync::Mutex<Vec<(String, u64, String)>> = std::sync::Mutex::new(Vec::new());
    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let known = |list: &Vec<(String, u64, String)>| list.iter().find(|(p, s, _)| p == path && *s == size).map(|(_, _, f)| f.clone());
    if let Some(found) = known(&SEEN.lock().unwrap_or_else(|e| e.into_inner())) { return found; }
    let filters = probe_media(path, custom_ff).map(|mut i| i.make_plain()).unwrap_or_default();
    let mut list = SEEN.lock().unwrap_or_else(|e| e.into_inner());
    if list.len() >= 16 { list.remove(0); }
    list.push((path.into(), size, filters.clone()));
    filters
}

/// Containers with an index, where `-ss` before `-i` lands on the exact frame. In others (TS, MPG...)
/// FFmpeg seeks by guessing and starts at the wrong picture.
fn seeks_exactly(ext: &str) -> bool {
    matches!(ext, "mp4" | "m4v" | "mov" | "mkv" | "webm")
}

/// Opens a video from `start` on: arguments before `-i`, and filters that drop what came along too early. Camera files
/// (MTS) gave no picture at all when asked for the middle, and FLV lost the first half second.
fn open_from(ext: &str, start: f64, length: f64) -> (Vec<String>, String) {
    const LEAD: f64 = 6.0; // There is a whole picture to start from at least this often.
    let lead = if seeks_exactly(ext) { 0.0 } else { start.min(LEAD) };
    let mut args = Vec::new();
    if start - lead > 0.0 { args.extend(["-ss".into(), format!("{:.3}", start - lead)]); }
    args.extend(["-t".into(), format!("{:.3}", length + lead)]);
    (args, if lead > 0.0 { format!("trim=start={lead:.3},setpts=PTS-STARTPTS,") } else { String::new() })
}

/// Input arguments that open a video only around the wanted parts, instead of decoding all of it, and
/// for every part which input it is in and how far that input is shifted.
fn cut_inputs(src: &str, ext: &str, segs: &[CutSegment]) -> (Vec<String>, Vec<(usize, f64)>) {
    const MAX_INPUTS: usize = 8; // Each one is a decoder of its own.
    if !seeks_exactly(ext) {
        return (vec!["-i".into(), src.into()], vec![(0, 0.0); segs.len()]);
    }
    let windows: Vec<(f64, f64)> = if segs.len() <= MAX_INPUTS {
        segs.iter().map(|s| (s.start.max(0.0), s.end)).collect()
    } else {
        vec![segs.iter().fold((f64::MAX, 0.0), |(a, b), s| (s.start.max(0.0).min(a), s.end.max(b)))]
    };
    let args = windows.iter().flat_map(|(a, b)| [
        "-ss".into(), format!("{a:.3}"), "-t".into(), format!("{:.3}", b - a), "-i".into(), src.to_string(),
    ]).collect();
    let single = windows.len() == 1;
    (args, (0..segs.len()).map(|i| if single { (0, windows[0].0) } else { (i, windows[i].0) }).collect())
}

pub async fn run_cut(
    app: AppHandle,
    req: CutRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    let segs: Vec<CutSegment> = req
        .segments
        .into_iter()
        .filter(|s| s.end - s.start >= 0.05)
        .collect();
    if segs.is_empty() {
        return Err("Keep at least one segment (0.05 s or longer).".into());
    }

    let total_kept: f64 = segs.iter().map(|s| s.end - s.start).sum();
    let src_ext = real_ext(&src);
    let is_audio_only = !info.has_video;
    // One piece can be copied as it is. Everything else is encoded again, and then the file type has to suit H.264.
    let as_it_is = segs.len() == 1 && req.lossless && !req.fade && !src_ext.is_empty();
    let (sound_ext, sound_codec) = sound_like(&src_ext, &info.acodec);
    let out_ext = if is_audio_only && !as_it_is { sound_ext } else if as_it_is { src_ext.as_str() } else if src_ext == "mkv" { "mkv" } else { "mp4" };
    let out = unique_output_path(&src, &out_dir, "_cut", out_ext);
    let out_str = clean_win_path(&out);
    let src_str = clean_win_path(&src);

    // Fast single-segment stream copy when no fade/mute re-encode required
    if as_it_is {
        let s = &segs[0];
        let mut args = vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
            "-ss".into(), format!("{:.3}", s.start),
            "-i".into(), src_str,
            "-t".into(), format!("{:.3}", s.end - s.start),
            "-map".into(), "0:v?".into(), "-map".into(), "0:a?".into(), "-map".into(), "0:s?".into(), "-map".into(), "0:t?".into(),
            "-c".into(), "copy".into(),
        ];
        // A copied FLAC still claims the old length. Packed again it is just as lossless.
        if src_ext == "flac" { args.extend(["-c:a".into(), "flac".into()]); }
        if req.mute { args.push("-an".into()); }
        if out_ext == "mp4" { args.extend(["-movflags".into(), "+faststart".into()]); }
        args.push(out_str.clone());
        emit_log(&app, &req.job_id, format!("Lossless cut {:.2}s – {:.2}s", s.start, s.end));
        if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, total_kept, 1, 1, cancel).await {
            let _ = fs::remove_file(&out);
            return Err(e);
        }
        return finish_result(
            req.job_id,
            "cut",
            &out,
            before,
            started,
            format!("Lossless trim ({total_kept:.1} s)"),
        );
    }

    // Frame-accurate multi-segment filter_complex trim + concat
    let plain = info.make_plain();
    let mut fc = Vec::new();
    let mut concat_in = String::new();
    let keep_audio = info.has_audio && !req.mute;
    let (inputs, places) = cut_inputs(&src_str, if is_audio_only { "" } else { &src_ext }, &segs);

    for (i, s) in segs.iter().enumerate() {
        let (input, shift) = places[i];
        let (start, end) = ((s.start - shift).max(0.0), s.end - shift);
        if !is_audio_only {
            fc.push(format!("[{input}:V]trim=start={start:.3}:end={end:.3},{plain}setpts=PTS-STARTPTS[v{i}]"));
            concat_in.push_str(&format!("[v{i}]"));
        }
        if keep_audio {
            let d = (s.end - s.start).max(0.05);
            let declick = if segs.len() > 1 && d > 0.08 {
                format!(",afade=t=in:d=0.012,afade=t=out:st={:.3}:d=0.012", d - 0.012)
            } else {
                String::new()
            };
            fc.push(format!("[{input}:a]atrim=start={start:.3}:end={end:.3},asetpts=PTS-STARTPTS{declick}[a{i}]"));
            concat_in.push_str(&format!("[a{i}]"));
        }
    }

    let v_out = if is_audio_only { 0 } else { 1 };
    let a_out = if keep_audio { 1 } else { 0 };
    let mut maps = Vec::new();
    let mut c_out = String::new();
    if v_out == 1 { c_out.push_str("[vcat]"); }
    if a_out == 1 { c_out.push_str("[acat]"); }
    fc.push(format!("{concat_in}concat=n={}:v={v_out}:a={a_out}{c_out}", segs.len()));

    if v_out == 1 {
        if req.fade && total_kept > 1.2 {
            fc.push(format!("[vcat]fade=t=in:st=0:d=0.4,fade=t=out:st={:.3}:d=0.4[vf]", total_kept - 0.4));
            maps.extend(["-map".into(), "[vf]".into()]);
        } else {
            maps.extend(["-map".into(), "[vcat]".into()]);
        }
    }
    if a_out == 1 {
        if req.fade && total_kept > 1.2 {
            fc.push(format!("[acat]afade=t=in:st=0:d=0.4,afade=t=out:st={:.3}:d=0.4[af]", total_kept - 0.4));
            maps.extend(["-map".into(), "[af]".into()]);
        } else {
            maps.extend(["-map".into(), "[acat]".into()]);
        }
    }

    let mut args = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
    ];
    args.extend(inputs);
    args.extend(["-filter_complex".into(), fc.join(";")]);
    args.extend(maps);
    if v_out == 1 {
        args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "20".into(), "-pix_fmt".into(), "yuv420p".into()]);
    }
    if a_out == 1 {
        if is_audio_only { args.extend(sound_codec); } else {
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
        }
    }
    if out_ext == "mp4" { args.extend(["-movflags".into(), "+faststart".into()]); }
    args.push(out_str.clone());

    emit_log(&app, &req.job_id, format!("Precise cut: {} segment(s), {:.1} s total", segs.len(), total_kept));
    if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, total_kept, 1, 1, cancel).await {
        let _ = fs::remove_file(&out);
        return Err(e);
    }
    finish_result(
        req.job_id,
        "cut",
        &out,
        before,
        started,
        format!("{} part(s) · {total_kept:.1} s", segs.len()),
    )
}

// ========================================================================= 3. SPEED / REVERSE / LOOP
#[derive(Debug, Clone, Deserialize)]
pub struct SpeedRequest {
    pub job_id: String,
    pub path: String,
    pub speed: f64,         // 0.25..4.0
    pub direction: String,  // forward | reverse | boomerang
    pub loops: u32,         // 1..10
    pub keep_pitch: bool,
    pub mute: bool,
}

/// Raw picture data one `reverse` may hold.
const PIECE_BYTES: f64 = 2e9;

fn speed_audio_filter(spd: f64, keep_pitch: bool) -> String {
    if keep_pitch {
        build_atempo_chain(spd)
    } else {
        // The first resample makes the assumed rate true, whatever the source has.
        format!("aresample=48000,asetrate=48000*{spd:.5},aresample=48000")
    }
}

/// The frame rate as FFmpeg should get it and as a number: 29.97 is really 30000/1001.
pub fn exact_rate(fps: f64) -> (String, f64) {
    let ntsc = (fps * 1.001).round();
    if (fps - fps.round()).abs() > 0.004 && (fps * 1.001 - ntsc).abs() < 0.002 {
        return (format!("{}/1001", ntsc * 1000.0), ntsc * 1000.0 / 1001.0);
    }
    (format!("{fps:.6}"), fps)
}

/// `-ss` value and filter for output frames `from..to` of a video played at `spd`, at a constant `rate`.
/// Always exactly that many frames: a gap at the start or end repeats the nearest one. So pieces neither
/// overlap nor drift, whatever the source does.
fn piece_filter(from: u64, to: u64, spd: f64, rate: &(String, f64), backwards: bool) -> (f64, String) {
    let at = from as f64 * spd / rate.1;
    // Half a frame early, or seeking could drop the first one.
    let seek = if from == 0 { 0.0 } else { (at - 0.5 / rate.1).max(0.0) };
    let turn = if backwards { ",setpts=PTS-STARTPTS,reverse" } else { "" };
    (seek, format!("setpts=(PTS-{:.6}/TB)/{spd:.5},fps={}:start_time=0,tpad=stop=-1:stop_mode=clone,trim=end_frame={}{turn}", at - seek, rate.0, to - from))
}

/// One round of the result as short files, last part of the source first where it plays backwards, then
/// a stream copy of that list `loops` times. `parts` is how many files the backwards half is made of.
#[allow(clippy::too_many_arguments)]
async fn speed_in_pieces(
    app: &AppHandle, req: &SpeedRequest, ff: &Path, custom_ff: &str, src: &str, out: &str,
    spd: f64, loops: u32, parts: u64, keep_audio: bool, info: &MediaInfo, plain: &str, cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let scratch = tempfile::Builder::new().prefix("amara_v4_speed_").tempdir().map_err(|e| e.to_string())?;
    let at = |name: &str| clean_win_path(&scratch.path().join(name));
    let rate = exact_rate(info.fps.clamp(1.0, 240.0));
    let frames = ((info.video_end() * rate.1 / spd).round() as u64).max(1);
    let parts = parts.min(frames);
    let mut pieces: Vec<(u64, u64, bool)> = (0..parts).rev().map(|k| (k * frames / parts, (k + 1) * frames / parts, true)).collect();
    if req.direction != "reverse" { pieces.insert(0, (0, frames, false)); }

    let total = (pieces.len() + usize::from(keep_audio) + 1) as u8;
    let base: Vec<String> = ["-y", "-hide_banner", "-loglevel", "warning", "-progress", "pipe:1", "-nostats"].map(String::from).into();
    let mut pass = 0u8;
    let mut names = Vec::new();
    for (i, &(from, to, backwards)) in pieces.iter().enumerate() {
        let name = format!("{i}.mp4");
        let (seek, vf) = piece_filter(from, to, spd, &rate, backwards);
        let vf = format!("{plain}{vf}");
        let mut args = base.clone();
        if seek > 0.0 { args.extend(["-ss".into(), format!("{seek:.6}")]); }
        args.extend(["-i", src, "-map", "0:v:0", "-vf", &vf, "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "21", "-pix_fmt", "yuv420p"].map(String::from));
        args.push(at(&name));
        pass += 1;
        run_ffmpeg_progress(app, &req.job_id, ff, args, (to - from) as f64 / rate.1, pass, total, cancel.clone()).await?;
        // Nothing there: the header promised more picture than the file has.
        if !probe_media(&at(&name), custom_ff)?.has_video { return Err(format!("part {} is empty", i + 1)); }
        names.push(name);
    }

    let round = pieces.iter().map(|(from, to, _)| to - from).sum::<u64>() as f64 / rate.1;
    let mut join = base.clone();
    let list = |files: &[String]| files.iter().map(|f| format!("file '{f}'\n")).collect::<String>().repeat(loops as usize);
    fs::write(scratch.path().join("video.txt"), list(&names)).map_err(|e| e.to_string())?;
    join.extend(["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), at("video.txt")]);
    if keep_audio {
        // On the same clock as the picture: silence where the sound starts later, cut or filled to the
        // same length, and only then turned around.
        let lined_up = format!("[0:a:0]aresample=async=1:first_pts=0,apad,atrim=end={:.6},{}", frames as f64 * spd / rate.1, speed_audio_filter(spd, req.keep_pitch));
        let once = format!("apad,atrim=end={:.6}", frames as f64 / rate.1);
        let af = match req.direction.as_str() {
            "reverse" => format!("{lined_up},{once},areverse"),
            "boomerang" => format!("{lined_up},{once},asplit[f][r];[r]areverse[b];[f][b]concat=n=2:v=0:a=1"),
            _ => format!("{lined_up},{once}"),
        };
        let mut args = base;
        args.extend(["-i".into(), src.into(), "-filter_complex".into(), format!("{af}[a]"),
            "-map".into(), "[a]".into(), "-ar".into(), "48000".into(), "-c:a".into(), "pcm_s16le".into(), at("a.wav")]);
        pass += 1;
        run_ffmpeg_progress(app, &req.job_id, ff, args, round, pass, total, cancel.clone()).await?;
        fs::write(scratch.path().join("audio.txt"), list(&["a.wav".into()])).map_err(|e| e.to_string())?;
        join.extend(["-f".into(), "concat".into(), "-safe".into(), "0".into(), "-i".into(), at("audio.txt"),
            "-map".into(), "1:a".into(), "-c:a".into(), "aac".into(), "-b:a".into(), "160k".into()]);
    }
    join.extend(["-map".into(), "0:v".into(), "-c:v".into(), "copy".into(), "-movflags".into(), "+faststart".into(), out.into()]);
    run_ffmpeg_progress(app, &req.job_id, ff, join, round * loops as f64, pass + 1, total, cancel).await.map(|_| ())
}

pub async fn run_speed(
    app: AppHandle,
    req: SpeedRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    let plain = info.make_plain();
    let spd = req.speed.clamp(0.25, 4.0);
    let loops = req.loops.clamp(1, 10);
    let keep_audio = info.has_audio && !req.mute;
    let is_video = info.has_video;

    let out_ext = if is_video { "mp4" } else { "mp3" };
    let out = unique_output_path(&src, &out_dir, "_speed", out_ext);
    let out_str = clean_win_path(&out);
    let src_str = clean_win_path(&src);

    // `reverse` and repeating inside one filter graph keep every raw frame in memory: 11 GB for a minute
    // of 1080p60. Long or repeated videos are encoded once in pieces and joined without encoding again.
    let raw_bytes = info.width as f64 * info.height as f64 * 1.5 * info.fps.clamp(1.0, 240.0) * info.video_end() / spd.min(1.0);
    let backwards = req.direction == "reverse" || req.direction == "boomerang";
    let too_big = backwards && raw_bytes > PIECE_BYTES;
    if is_video && info.duration > 0.1 && (loops > 1 || too_big) && (!too_big || seeks_exactly(&real_ext(&src))) {
        let parts = if backwards { (raw_bytes / PIECE_BYTES).ceil().clamp(1.0, 200.0) as u64 } else { 0 };
        let summary = format!("{spd:.2}x · {} · ×{loops}", req.direction);
        emit_log(&app, &req.job_id, format!("Speed/Loop -> {summary}"));
        match speed_in_pieces(&app, &req, &ff, &custom_ff, &src_str, &out_str, spd, loops, parts, keep_audio, &info, &plain, cancel.clone()).await {
            Ok(()) => return finish_result(req.job_id, "speed", &out, before, started, summary),
            Err(e) => {
                let _ = fs::remove_file(&out);
                if e == "CANCELLED" { return Err(e); }
                emit_log(&app, &req.job_id, format!("Joining pieces failed ({e}), trying in one go…"));
            }
        }
    }

    let mut fc = Vec::new();
    let mut v_label = String::new();
    let mut a_label = String::new();

    if is_video {
        let pts = format!("setpts=PTS/{spd:.5}");
        match req.direction.as_str() {
            "reverse" => fc.push(format!("[0:V]{plain}{pts},reverse[vb]")),
            "boomerang" => fc.push(format!("[0:V]{plain}{pts},split[vf0][vr0];[vr0]reverse[vr1];[vf0][vr1]concat=n=2:v=1:a=0[vb]")),
            _ => fc.push(format!("[0:V]{plain}{pts}[vb]")),
        }
        v_label = "[vb]".into();
    }

    if keep_audio {
        let af = speed_audio_filter(spd, req.keep_pitch);
        match req.direction.as_str() {
            "reverse" => fc.push(format!("[0:a]{af},areverse[ab]")),
            "boomerang" => fc.push(format!("[0:a]{af},asplit[af0][ar0];[ar0]areverse[ar1];[af0][ar1]concat=n=2:v=0:a=1[ab]")),
            _ => fc.push(format!("[0:a]{af}[ab]")),
        }
        a_label = "[ab]".into();
    }

    if loops > 1 {
        let mut cin = String::new();
        if is_video {
            let split_outs: String = (0..loops).map(|i| format!("[vl{i}]")).collect();
            fc.push(format!("[vb]split={loops}{split_outs}"));
        }
        if keep_audio {
            let split_outs: String = (0..loops).map(|i| format!("[al{i}]")).collect();
            fc.push(format!("[ab]asplit={loops}{split_outs}"));
        }
        for i in 0..loops {
            if is_video { cin.push_str(&format!("[vl{i}]")); }
            if keep_audio { cin.push_str(&format!("[al{i}]")); }
        }
        let vo = if is_video { 1 } else { 0 };
        let ao = if keep_audio { 1 } else { 0 };
        let mut co = String::new();
        if is_video { co.push_str("[vout]"); v_label = "[vout]".into(); }
        if keep_audio { co.push_str("[aout]"); a_label = "[aout]".into(); }
        fc.push(format!("{cin}concat=n={loops}:v={vo}:a={ao}{co}"));
    }

    let mult = if req.direction == "boomerang" { 2.0 } else { 1.0 } * (loops as f64);
    let expected_dur = (info.duration / spd) * mult;

    let mut args = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str,
        "-filter_complex".into(), fc.join(";"),
    ];
    if is_video {
        args.extend(["-map".into(), v_label, "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "21".into(), "-pix_fmt".into(), "yuv420p".into()]);
    }
    if keep_audio {
        args.extend(["-map".into(), a_label]);
        if is_video {
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "160k".into()]);
        } else {
            args.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into()]);
        }
    }
    if is_video { args.extend(["-movflags".into(), "+faststart".into()]); }
    args.push(out_str);

    let summary = format!("{spd:.2}x · {} · ×{loops}", req.direction);
    emit_log(&app, &req.job_id, format!("Speed/Loop -> {summary}"));
    if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, expected_dur, 1, 1, cancel).await {
        let _ = fs::remove_file(&out);
        return Err(e);
    }
    finish_result(req.job_id, "speed", &out, before, started, summary)
}

// ========================================================================= 4. VERTICAL 9:16
#[derive(Debug, Clone, Deserialize)]
pub struct VerticalRequest {
    pub job_id: String,
    pub path: String,
    /// center | manual | fit (blurred backdrop)
    pub mode: String,
    /// -1.0 (left) .. 0.0 (center) .. +1.0 (right)
    pub pan: f64,
    pub height: Option<u32>, // 1920 default or 1280
}

pub async fn run_vertical(
    app: AppHandle,
    req: VerticalRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    if !info.has_video {
        return Err("This file has no video.".into());
    }
    let plain = info.make_plain();

    let out_h = req.height.unwrap_or(1920);
    let out_w = ((out_h * 9) / 16) & !1;
    let pan = req.pan.clamp(-1.0, 1.0);
    let out = unique_output_path(&src, &out_dir, "_vertical", "mp4");
    let out_str = clean_win_path(&out);
    let src_str = clean_win_path(&src);

    let mut args = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str.clone(),
    ];

    let mut tmp_cmd: Option<PathBuf> = None;
    let summary: String;
    if req.mode == "fit" {
        summary = format!("9:16 blur fit ({out_w}×{out_h})");
        // Blurring a quarter-size copy looks the same (59 dB) and takes half the time.
        let (bg_w, bg_h) = (out_w / 4 & !1, out_h / 4 & !1);
        let fc = format!(
            "[0:V]{plain}split[one][two];[one]scale={bg_w}:{bg_h}:force_original_aspect_ratio=increase:flags=area,crop={bg_w}:{bg_h},gblur=sigma=7,scale={out_w}:{out_h}:flags=bicubic[bg];\
             [two]scale={out_w}:{out_h}:force_original_aspect_ratio=decrease[fg];\
             [bg][fg]overlay=(W-w)/2:(H-h)/2[v]"
        );
        args.extend(["-filter_complex".into(), fc, "-map".into(), "[v]".into(), "-map".into(), "0:a?".into()]);
    } else if req.mode == "auto" && info.width > 0 && info.height > 0 && (info.width * out_h > info.height * out_w + 4) {
        // Smart motion + edge saliency auto-follow (exact port of `amara/reframe.py`)
        let sample_w: u32 = 160;
        let sample_h: u32 = (((info.height as f64 / info.width as f64) * sample_w as f64).round() as u32).clamp(16, 240) & !1;
        let sample_fps = 4.0f64;
        emit_log(&app, &req.job_id, format!("1/2 · Analyzing motion & scene cuts ({sample_w}×{sample_h} @ {sample_fps} fps)…"));
        emit_progress(&app, JobProgressEvent { job_id: req.job_id.clone(), pct: 8.0, speed: "Analyzing".into(), fps: String::new(), eta_sec: None, pass: 1 });

        let ff_c = ff.clone();
        let src_c = src_str.clone();
        let cancel_c = cancel.clone();
        let scaled_w = (((info.width as f64 * out_h as f64) / info.height as f64).round() as u32).max(out_w) & !1;
        let crop_win = (((out_w as f64 / scaled_w as f64) * sample_w as f64).round() as usize).clamp(4, sample_w as usize);

        let track_res = tokio::task::spawn_blocking(move || -> Result<(u32, String, usize), String> {
            use std::io::Read;
            let mut probe_cmd = quiet_cmd(&ff_c);
            probe_cmd
                .args([
                    "-hide_banner", "-loglevel", "error",
                    "-i", &src_c,
                    "-an", "-sn",
                    "-vf", &format!("fps={sample_fps},scale={sample_w}:{sample_h},format=gray"),
                    "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            let mut child = probe_cmd.spawn().map_err(|e| format!("Auto-follow FFmpeg failed: {e}"))?;
            let mut stdout = child.stdout.take().ok_or("Missing stdout pipe")?;
            let frame_bytes = (sample_w * sample_h) as usize;
            let mut buf = vec![0u8; frame_bytes];
            let mut prev: Option<Vec<u8>> = None;
            let mut prev_center: Option<f64> = None;
            let mut times = Vec::new();
            let mut centers = Vec::new();
            let mut cuts = Vec::new();
            let mut idx = 0usize;

            loop {
                if cancel_c.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("CANCELLED".into());
                }
                let mut got = 0usize;
                while got < frame_bytes {
                    let n = stdout.read(&mut buf[got..]).map_err(|e| e.to_string())?;
                    if n == 0 { break; }
                    got += n;
                }
                if got < frame_bytes { break; }
                let (prof, cut, _person) = crate::reframe::compute_profile(
                    &buf,
                    prev.as_deref(),
                    None,
                    sample_w as usize,
                    sample_h as usize,
                );
                if cut { prev_center = None; }
                let c = crate::reframe::best_window(&prof, crop_win, prev_center);
                times.push(idx as f64 / sample_fps);
                centers.push(c);
                cuts.push(cut);
                prev_center = Some(c);
                prev = Some(buf.clone());
                idx += 1;
            }
            let _ = child.wait();
            let segs = crate::reframe::smooth_segments(&times, &centers, &cuts, crate::reframe::TAU);
            let cut_cnt = cuts.iter().filter(|&&x| x).count();
            let dur = if info.duration > 0.1 { info.duration } else { (idx as f64 / sample_fps).max(1.0) };
            let (ix, script) = crate::reframe::build_sendcmd(&segs, dur, info.fps, scaled_w, out_w);
            Ok((ix, script, cut_cnt))
        }).await.map_err(|e| e.to_string())??;

        let (init_x, script, cut_cnt) = track_res;
        let cmd_path = std::env::temp_dir().join(format!("amara_v4_reframe_{}.cmd", req.job_id));
        fs::write(&cmd_path, script).map_err(|e| e.to_string())?;
        let esc_p = crate::reframe::escape_filter_path(&clean_win_path(&cmd_path));
        tmp_cmd = Some(cmd_path);

        summary = format!("9:16 auto-follow ({out_w}×{out_h}, {cut_cnt} cuts)");
        emit_log(&app, &req.job_id, format!("2/2 · Rendering dynamic crop ({cut_cnt} scene cut(s) detected)…"));
        let vf = format!(
            "{plain}scale={scaled_w}:{out_h},sendcmd=f='{esc_p}',crop={out_w}:{out_h}:{init_x}:0"
        );
        args.extend(["-vf".into(), vf]);
    } else {
        let frac = if req.mode == "manual" { (pan + 1.0) * 0.5 } else { 0.5 };
        summary = format!("9:16 {} crop ({out_w}×{out_h})", req.mode);
        let vf = format!(
            "{plain}scale={out_w}:{out_h}:force_original_aspect_ratio=increase,crop={out_w}:{out_h}:(iw-{out_w})*{frac:.4}:(ih-{out_h})/2"
        );
        args.extend(["-vf".into(), vf]);
    }

    args.extend([
        "-c:v".into(), "libx264".into(), "-preset".into(), "medium".into(), "-crf".into(), "20".into(),
        "-pix_fmt".into(), "yuv420p".into(),
        "-c:a".into(), "aac".into(), "-b:a".into(), "160k".into(),
        "-movflags".into(), "+faststart".into(),
        out_str,
    ]);

    emit_log(&app, &req.job_id, format!("Reframing -> {summary}"));
    let run_res = run_ffmpeg_progress(&app, &req.job_id, &ff, args, info.duration, 1, 1, cancel).await;
    if let Some(p) = tmp_cmd {
        let _ = fs::remove_file(p);
    }
    if let Err(e) = run_res {
        let _ = fs::remove_file(&out);
        return Err(e);
    }
    finish_result(req.job_id, "vertical", &out, before, started, summary)
}

// ========================================================================= 5. GIF STUDIO (2-pass palette)
#[derive(Debug, Clone, Deserialize)]
pub struct GifRequest {
    pub job_id: String,
    pub path: String,
    pub start: f64,
    pub end: f64, // 0 = full
    pub fps: u32,
    pub width: u32,
    pub dither: String, // floyd_steinberg | bayer | sierra2_4a | none
    #[serde(default)]
    pub colors: Option<u32>, // 64 | 128 | 256
    #[serde(default)]
    pub loop_mode: Option<String>, // forever | once | boomerang
    #[serde(default)]
    pub speed: Option<f64>, // 0.5 .. 2.0
    #[serde(default)]
    pub format: Option<String>, // gif | webp
    #[serde(default)]
    pub discord: Option<bool>, // auto-shrink below 9.8 MB (<= 20s)
    #[serde(default)]
    pub stats_mode: Option<String>, // diff | full
    #[serde(default)]
    pub photos: Option<Vec<String>>,
    #[serde(default)]
    pub per_photo_sec: Option<f64>,
}

/// FFmpeg's list reader takes every photo for the same kind as the first one: a PNG after a JPG was garbage, and a gray
/// or portrait photo after an ordinary one ended the job or lost its colors. So all of them are put on equal pages first.
/// The first photo gives the shape. What cannot be opened here is left to FFmpeg.
fn equal_pages(photos: Vec<String>, width: u32, dir: &Path) -> Vec<String> {
    use rayon::prelude::*;
    let fit = |(w, h): (u32, u32), (to_w, to_h): (u32, u32)| {
        let scale = (to_w as f64 / w.max(1) as f64).min(to_h as f64 / h.max(1) as f64);
        (((w as f64 * scale).round() as u32).clamp(1, to_w), ((h as f64 * scale).round() as u32).clamp(1, to_h))
    };
    let shape = photos.iter().find_map(|p| crate::imaging::photo_size(Path::new(p)).ok()).unwrap_or((width, width));
    let page = (width, fit(shape, (width, width * 4)).1.div_ceil(2) * 2);
    photos.into_par_iter().enumerate().map(|(i, p)| {
        let copy = dir.join(format!("{i:04}.png"));
        let ready = crate::imaging::open_photo(Path::new(&p)).ok().and_then(|img| {
            let (w, h) = fit((img.width(), img.height()), page);
            let small = crate::imaging::fast_resize_dynamic(&img, w, h, true).to_rgba8();
            let mut sheet = image::RgbaImage::from_pixel(page.0, page.1, image::Rgba([0, 0, 0, 255]));
            image::imageops::overlay(&mut sheet, &small, ((page.0 - w) / 2) as i64, ((page.1 - h) / 2) as i64);
            image::DynamicImage::ImageRgba8(sheet).to_rgb8().save(&copy).ok()
        });
        if ready.is_some() { clean_win_path(&copy) } else { p }
    }).collect()
}

pub async fn run_gif(
    app: AppHandle,
    req: GifRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;

    let out_fmt = match req.format.as_deref() {
        Some("webp") => "webp",
        _ => "gif",
    };
    let loop_mode = req.loop_mode.as_deref().unwrap_or("forever");
    let loop_flag = if loop_mode == "once" { "1" } else { "0" };
    let boomerang = loop_mode == "boomerang";
    let speed = req.speed.unwrap_or(1.0).clamp(0.25, 4.0);
    let colors = req.colors.unwrap_or(256).clamp(16, 256);
    let stats_mode = match req.stats_mode.as_deref() {
        Some("full") => "full",
        _ => "diff",
    };
    let discord = req.discord.unwrap_or(false);
    let dither = match req.dither.as_str() {
        "bayer" => "bayer:bayer_scale=3",
        "sierra2_4a" => "sierra2_4a",
        "none" => "none",
        _ => "floyd_steinberg",
    };

    // Multi-photo / single-photo slideshow mode (exact v3 `gif.py`)
    let photo_list: Vec<String> = req.photos.clone().unwrap_or_default().into_iter().filter(|s| !s.is_empty()).collect();
    if !photo_list.is_empty() {
        let first = PathBuf::from(&photo_list[0]);
        let before: u64 = photo_list.iter().filter_map(|p| fs::metadata(p).ok().map(|m| m.len())).sum();
        let per_s = req.per_photo_sec.unwrap_or(1.0).clamp(0.08, 10.0);
        let width = req.width.clamp(160, 1280);
        let out = unique_output_path(&first, &out_dir, "_anim", out_fmt);
        let out_str = clean_win_path(&out);
        let copies = tempfile::Builder::new().prefix("amara_gif_").tempdir().map_err(|e| e.to_string())?;
        let copies_dir = copies.path().to_path_buf();
        let photo_list = tokio::task::spawn_blocking(move || equal_pages(photo_list, width, &copies_dir))
            .await.map_err(|e| e.to_string())?;
        let list_path = std::env::temp_dir().join(format!("amara_v4_giflist_{}.txt", req.job_id));
        let mut list_txt = String::new();
        for p in &photo_list {
            let esc = p.replace('\\', "/").replace('\'', "'\\''");
            list_txt.push_str(&format!("file '{esc}'\nduration {per_s:.3}\n"));
        }
        if let Some(last) = photo_list.last() {
            let esc = last.replace('\\', "/").replace('\'', "'\\''");
            list_txt.push_str(&format!("file '{esc}'\n"));
        }
        fs::write(&list_path, &list_txt).map_err(|e| e.to_string())?;
        let total_dur = (photo_list.len() as f64 * per_s).max(0.2);
        let scale_vf = format!("scale={width}:-2:flags=lanczos:force_original_aspect_ratio=decrease,pad={width}:ceil(ih/2)*2:(ow-iw)/2:0:color=black@0");
        emit_log(&app, &req.job_id, format!("Building {} from {} photos ({per_s:.2}s each, {width}px)…", out_fmt.to_uppercase(), photo_list.len()));
        let res = if out_fmt == "webp" {
            let args = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-f".into(), "concat".into(), "-safe".into(), "0".into(),
                "-i".into(), clean_win_path(&list_path),
                "-vf".into(), scale_vf,
                "-c:v".into(), "libwebp".into(), "-lossless".into(), "0".into(), "-q:v".into(), "78".into(),
                "-loop".into(), loop_flag.into(), "-an".into(), out_str,
            ];
            run_ffmpeg_progress(&app, &req.job_id, &ff, args, total_dur, 1, 1, cancel).await
        } else {
            let pal = std::env::temp_dir().join(format!("amara_v4_pal_{}.png", req.job_id));
            let pal_str = clean_win_path(&pal);
            let p1 = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-f".into(), "concat".into(), "-safe".into(), "0".into(),
                "-i".into(), clean_win_path(&list_path),
                "-vf".into(), format!("{scale_vf},palettegen=max_colors={colors}:stats_mode={stats_mode}"),
                pal_str.clone(),
            ];
            let r1 = run_ffmpeg_progress(&app, &req.job_id, &ff, p1, total_dur, 1, 2, cancel.clone()).await;
            if let Err(e) = r1 {
                let _ = fs::remove_file(&list_path);
                let _ = fs::remove_file(&pal);
                return Err(e);
            }
            let p2 = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
                "-f".into(), "concat".into(), "-safe".into(), "0".into(),
                "-i".into(), clean_win_path(&list_path),
                "-i".into(), pal_str,
                "-lavfi".into(), format!("{scale_vf}[x];[x][1:v]paletteuse=dither={dither}"),
                "-loop".into(), loop_flag.into(), out_str,
            ];
            let r2 = run_ffmpeg_progress(&app, &req.job_id, &ff, p2, total_dur, 2, 2, cancel).await;
            let _ = fs::remove_file(&pal);
            r2
        };
        let _ = fs::remove_file(&list_path);
        if let Err(e) = res {
            let _ = fs::remove_file(&out);
            return Err(e);
        }
        return finish_result(
            req.job_id,
            "gif",
            &out,
            before,
            started,
            format!("{} {width}px · {} photos", out_fmt.to_uppercase(), photo_list.len()),
        );
    }

    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let mut info = probe_media(&req.path, &custom_ff)?;
    let plain = info.make_plain();

    let mut fps = req.fps.clamp(5, 30);
    let mut width = req.width.clamp(160, 1280);
    let start = req.start.max(0.0);
    let raw_end = if req.end > start + 0.05 { req.end } else { info.duration.max(start + 1.0) };
    let mut clip_dur = (raw_end - start).max(0.1);
    if discord && clip_dur > 20.0 {
        emit_log(&app, &req.job_id, format!("Discord mode: capping clip from {clip_dur:.1}s to 20.0s."));
        clip_dur = 20.0;
    }

    let out = unique_output_path(&src, &out_dir, "", out_fmt);
    let out_str = clean_win_path(&out);
    let src_str = clean_win_path(&src);
    let (from, skip) = open_from(&real_ext(&src), start, clip_dur);
    let max_attempts = if discord { 4 } else { 1 };
    let discord_limit: u64 = 9_950_000; // safely below Discord's 10 MB cap

    for attempt in 1..=max_attempts {
        if attempt > 1 {
            width = ((width as f64 * 0.80).round() as u32).max(160);
            width = (width / 2) * 2;
            fps = fps.saturating_sub(3).max(6);
            emit_log(&app, &req.job_id, format!("Discord retry {attempt}/{max_attempts}: shrinking to {width}px · {fps} fps…"));
        }
        let speed_vf = if (speed - 1.0).abs() > 0.01 {
            format!("setpts=PTS/{speed:.4},")
        } else {
            String::new()
        };
        let eff_dur = (clip_dur / speed) * if boomerang { 2.0 } else { 1.0 };
        let core_chain = if boomerang {
            format!("{skip}{speed_vf}fps={fps},{plain}scale={width}:-2:flags=lanczos,split[gf][gr];[gr]reverse[grv];[gf][grv]concat=n=2:v=1:a=0")
        } else {
            format!("{skip}{speed_vf}fps={fps},{plain}scale={width}:-2:flags=lanczos")
        };

        if out_fmt == "webp" {
            let q = match attempt { 1 => 76, 2 => 64, 3 => 52, _ => 42 };
            emit_log(&app, &req.job_id, format!("Encoding animated WebP ({width}px · {fps} fps · q={q})…"));
            let vf_flag = if boomerang { "-filter_complex" } else { "-vf" };
            let args = [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
            ], from.clone(), vec![
                "-i".into(), src_str.clone(),
                vf_flag.into(), core_chain,
                "-c:v".into(), "libwebp".into(), "-lossless".into(), "0".into(), "-q:v".into(), q.to_string(),
                "-preset".into(), "picture".into(), "-loop".into(), loop_flag.into(), "-an".into(),
                out_str.clone(),
            ]].concat();
            if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, eff_dur, 1, 1, cancel.clone()).await {
                let _ = fs::remove_file(&out);
                return Err(e);
            }
        } else {
            let height = width as f64 * info.height as f64 / info.width.max(1) as f64;
            // Palette and picture in one go gives the same file without reading the video twice, but it
            // keeps every small frame in memory until the palette is ready.
            if eff_dur * fps as f64 * width as f64 * height * 4.0 < 1e9 {
                emit_log(&app, &req.job_id, format!("Rendering GIF ({colors} colors, {stats_mode}, {width}px · {fps} fps, dither={dither}, loop={loop_mode})…"));
                let args = [vec![
                    "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                    "-progress".into(), "pipe:1".into(), "-nostats".into(),
                ], from.clone(), vec![
                    "-i".into(), src_str.clone(),
                    "-lavfi".into(), format!("{core_chain},split[pa][pb];[pa]palettegen=max_colors={colors}:stats_mode={stats_mode}[pal];[pb][pal]paletteuse=dither={dither}"),
                    "-loop".into(), loop_flag.into(),
                    out_str.clone(),
                ]].concat();
                if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, args, eff_dur, 1, 1, cancel.clone()).await {
                    let _ = fs::remove_file(&out);
                    return Err(e);
                }
            } else {
            let palette = std::env::temp_dir().join(format!("amara_v4_pal_{}_{attempt}.png", req.job_id));
            let pal_str = clean_win_path(&palette);
            emit_log(&app, &req.job_id, format!("1/2 · Generating {colors}-color palette ({stats_mode}, {width}px · {fps} fps)…"));
            let p1_filter = if boomerang {
                format!("{core_chain}[gb];[gb]palettegen=max_colors={colors}:stats_mode={stats_mode}")
            } else {
                format!("{core_chain},palettegen=max_colors={colors}:stats_mode={stats_mode}")
            };
            let p1 = [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
            ], from.clone(), vec![
                "-i".into(), src_str.clone(),
                if boomerang { "-lavfi" } else { "-vf" }.into(), p1_filter,
                pal_str.clone(),
            ]].concat();
            if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, p1, eff_dur, 1, 2, cancel.clone()).await {
                let _ = fs::remove_file(&palette);
                return Err(e);
            }

            emit_log(&app, &req.job_id, format!("2/2 · Rendering GIF (dither={dither}, loop={loop_mode})…"));
            let p2 = [vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
                "-progress".into(), "pipe:1".into(), "-nostats".into(),
            ], from.clone(), vec![
                "-i".into(), src_str.clone(),
                "-i".into(), pal_str,
                "-lavfi".into(), format!("{core_chain}[x];[x][1:v]paletteuse=dither={dither}"),
                "-loop".into(), loop_flag.into(),
                out_str.clone(),
            ]].concat();
            let r2 = run_ffmpeg_progress(&app, &req.job_id, &ff, p2, eff_dur, 2, 2, cancel.clone()).await;
            let _ = fs::remove_file(&palette);
            if let Err(e) = r2 {
                let _ = fs::remove_file(&out);
                return Err(e);
            }
            }
        }

        let sz = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
        if !discord || sz <= discord_limit || attempt == max_attempts {
            if discord && sz <= discord_limit {
                emit_log(&app, &req.job_id, format!("Discord OK: {:.2} MB (under 10 MB).", sz as f64 / 1_048_576.0));
            }
            break;
        }
        emit_log(&app, &req.job_id, format!("Output {:.2} MB > 10 MB Discord cap, retrying smaller…", sz as f64 / 1_048_576.0));
    }

    finish_result(
        req.job_id,
        "gif",
        &out,
        before,
        started,
        format!("{} {width}px · {fps} fps{}", out_fmt.to_uppercase(), if out_fmt == "gif" { format!(" · {colors} colors") } else { String::new() }),
    )
}

/// Fast single video frame grabber (JPEG bytes) for live previews (`upscale`, `bgremove`, `vertical`, `subtitles`).
pub fn grab_video_frame_jpeg(path_str: &str, time_sec: f64, max_w: u32, custom_ff: &str) -> Result<Vec<u8>, String> {
    let ff = require_ffmpeg(custom_ff)?;
    let mw = max_w.clamp(120, 1920);
    let plain = preview_filters(path_str, custom_ff);
    let ts = time_sec.max(0.0);
    let (from, skip) = open_from(&real_ext(Path::new(path_str)), ts, 3.0);
    let mut cmd = std::process::Command::new(&ff);
    cmd.args(["-hide_banner", "-loglevel", "error"]).args(from).args([
        "-i", path_str,
        "-frames:v", "1",
        "-vf", &format!("{skip}{plain}scale='min({mw},iw)':-2:flags=bilinear"),
        "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "4", "pipe:1",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("FFmpeg frame grab failed: {e}"))?;
    if !out.status.success() || out.stdout.is_empty() {
        // Fallback: seek from start (0.0s) for very short clips or odd containers
        let mut cmd2 = std::process::Command::new(&ff);
        cmd2.args([
            "-hide_banner", "-loglevel", "error",
            "-i", path_str, "-frames:v", "1",
            "-vf", &format!("{plain}scale='min({mw},iw)':-2:flags=bilinear"),
            "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "4", "pipe:1",
        ])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd2.creation_flags(CREATE_NO_WINDOW);
        }
        let out2 = cmd2.output().map_err(|e| format!("FFmpeg frame grab failed: {e}"))?;
        if !out2.status.success() || out2.stdout.is_empty() {
            return Err("Could not decode a video frame for preview.".into());
        }
        return Ok(out2.stdout);
    }
    Ok(out.stdout)
}

/// Extract `count` evenly-spaced JPEG thumbnail data URLs for video scrubber / GIF RangeBar in one fast call.
pub fn grab_filmstrip_data_urls(path_str: &str, count: u32, thumb_w: u32, custom_ff: &str) -> Result<Vec<String>, String> {
    use base64::Engine;
    let ff = require_ffmpeg(custom_ff)?;
    let mut info = probe_media(path_str, custom_ff)?;
    let plain = info.make_plain();
    let dur = info.duration.max(0.2);
    let n = count.clamp(4, 24);
    let tw = thumb_w.clamp(64, 240);
    let tmp = std::env::temp_dir().join(format!(
        "amara_v4_strip_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    let _ = fs::create_dir_all(&tmp);
    let picture = |i: u32| tmp.join(format!("f_{i:03}.jpg"));
    // Far apart, the keyframe before each point is close enough, and nothing in between is decoded.
    let step = dur / n as f64;
    if step >= 5.0 {
        const PROCESSES: u32 = 4;
        std::thread::scope(|scope| for first in 0..PROCESSES {
            let mut cmd = quiet_cmd(&ff);
            cmd.args(["-hide_banner", "-loglevel", "error", "-y"]);
            for i in (first..n).step_by(PROCESSES as usize) {
                cmd.args(["-skip_frame", "nokey", "-noaccurate_seek", "-threads", "1", "-ss", &format!("{:.3}", (i as f64 + 0.5) * step), "-i", path_str]);
            }
            for (input, i) in (first..n).step_by(PROCESSES as usize).enumerate() {
                cmd.args(["-map", &format!("{input}:v:0"), "-frames:v", "1", "-vf", &format!("{plain}scale={tw}:-2:flags=fast_bilinear"),
                    // Its time is before the point asked for. Without passthrough FFmpeg would drop it for that.
                    frame_timing_option(&ff), "passthrough", "-q:v", "7", "-update", "1", &clean_win_path(&picture(i + 1))]);
            }
            scope.spawn(move || cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status());
        });
    }
    let complete = (1..=n).all(|i| fs::metadata(picture(i)).is_ok_and(|m| m.len() > 0));
    let rate = (n as f64 / dur).max(0.01);
    let pattern = tmp.join("f_%03d.jpg");
    let mut cmd = std::process::Command::new(&ff);
    cmd.args([
        "-hide_banner", "-loglevel", "error", "-y",
        "-i", path_str,
        "-vf", &format!("fps={rate:.5},{plain}scale={tw}:-2:flags=fast_bilinear"),
        "-frames:v", &n.to_string(),
        "-q:v", "7",
        &clean_win_path(&pattern),
    ])
    .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    if !complete { let _ = cmd.status(); }
    let mut urls = Vec::new();
    for i in 1..=n {
        if let Ok(bytes) = fs::read(picture(i)) {
            if !bytes.is_empty() {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                urls.push(format!("data:image/jpeg;base64,{b64}"));
            }
        }
    }
    let _ = fs::remove_dir_all(&tmp);
    Ok(urls)
}

// ========================================================================= 6. AUDIO NORMALIZE (2-pass EBU R128)
#[derive(Debug, Clone, Deserialize)]
pub struct NormalizeRequest {
    pub job_id: String,
    pub path: String,
    /// youtube (-14) | podcast (-16) | broadcast (-23)
    pub preset: String,
}

fn extract_loudnorm_json(stderr: &str) -> Option<Value> {
    let start = stderr.rfind('{')?;
    let end = stderr.rfind('}')?;
    if end <= start { return None; }
    serde_json::from_str(&stderr[start..=end]).ok()
}

#[derive(Debug, PartialEq)]
struct Loudness { integrated: f64, threshold: f64, range: f64, peak: f64 }

/// The summary FFmpeg's `ebur128` filter prints at the end.
fn loudness_summary(stderr: &str) -> Option<Loudness> {
    let text = &stderr[stderr.rfind("Integrated loudness:")?..];
    let value = |after: &str, key: &str| {
        let part = &text[text.find(after)?..];
        part[part.find(key)? + key.len()..].split_whitespace().next()?.parse::<f64>().ok().filter(|v| v.is_finite())
    };
    Some(Loudness {
        integrated: value("Integrated loudness:", "I:")?, threshold: value("Integrated loudness:", "Threshold:")?,
        range: value("Loudness range:", "LRA:")?, peak: value("True peak:", "Peak:")?,
    })
}

impl Loudness {
    /// The condition of loudnorm's linear mode, with a little room for the rounded numbers.
    fn one_gain_is_enough(&self, target: f64, max_peak: f64, max_range: f64) -> bool {
        self.integrated > -69.0 && self.range > 0.0 && self.range < max_range - 0.1
            && self.peak + (target - self.integrated) < max_peak - 0.1
    }
}

pub async fn run_normalize(
    app: AppHandle,
    req: NormalizeRequest,
    out_dir: String,
    custom_ff: String,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = require_ffmpeg(&custom_ff)?;
    let src = PathBuf::from(&req.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&req.path, &custom_ff)?;
    if !info.has_audio {
        return Err(SILENT.into());
    }

    let (target_i, target_tp, target_lra) = match req.preset.as_str() {
        "youtube" => (-14.0, -1.0, 11.0),
        "broadcast" => (-23.0, -2.0, 7.0),
        _ => (-16.0, -1.5, 11.0), // podcast
    };

    let src_str = clean_win_path(&src);
    let null_sink = if cfg!(target_os = "windows") { "NUL" } else { "/dev/null" };

    // Pass 1: measure. When one fixed gain reaches the target, the plain meter is enough and six times
    // faster. Only a file that needs its dynamics touched is measured by loudnorm itself.
    emit_log(&app, &req.job_id, format!("1/2 · Measuring EBU R128 loudness (target {target_i} LUFS)…"));
    let meter = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "info".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str.clone(),
        "-vn".into(),
        "-af".into(), "ebur128=peak=true:framelog=verbose".into(),
        "-f".into(), "null".into(), null_sink.into(),
    ];
    let metered = run_ffmpeg_progress(&app, &req.job_id, &ff, meter, info.duration, 1, 3, cancel.clone()).await?;
    let quick = loudness_summary(&metered).filter(|m| m.one_gain_is_enough(target_i, target_tp, target_lra));
    let p1 = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "info".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str.clone(),
        "-vn".into(),
        "-af".into(), format!("loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json"),
        "-f".into(), "null".into(), null_sink.into(),
    ];
    let meas = match quick {
        Some(m) => serde_json::json!({
            "input_i": format!("{:.2}", m.integrated), "input_tp": format!("{:.2}", m.peak),
            "input_lra": format!("{:.2}", m.range), "input_thresh": format!("{:.2}", m.threshold), "target_offset": "0.00",
        }),
        None => {
            let stderr1 = run_ffmpeg_progress(&app, &req.job_id, &ff, p1, info.duration, 2, 3, cancel.clone()).await?;
            extract_loudnorm_json(&stderr1)
                .ok_or_else(|| "Could not measure loudness (the file may be silent).".to_string())?
        }
    };

    let mi = meas.get("input_i").and_then(Value::as_str).unwrap_or("-24.0");
    let mtp = meas.get("input_tp").and_then(Value::as_str).unwrap_or("-2.0");
    let mlra = meas.get("input_lra").and_then(Value::as_str).unwrap_or("7.0");
    let mth = meas.get("input_thresh").and_then(Value::as_str).unwrap_or("-34.0");
    let off = meas.get("target_offset").and_then(Value::as_str).unwrap_or("0.0");
    emit_log(&app, &req.job_id, format!("Measured: {mi} LUFS, peak {mtp} dB"));

    // Pass 2: apply linear loudnorm (copy video losslessly if input has video!)
    let src_ext = real_ext(&src);
    let out_ext = if info.has_video {
        if src_ext == "mkv" || !info.video_fits_mp4() { "mkv" } else { "mp4" }
    } else if matches!(src_ext.as_str(), "wav" | "flac" | "mp3" | "m4a" | "ogg" | "opus") {
        src_ext.as_str()
    } else {
        "mp3"
    };
    let out = unique_output_path(&src, &out_dir, "_normalized", out_ext);
    let out_str = clean_win_path(&out);

    let af = format!(
        "loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:\
         measured_I={mi}:measured_TP={mtp}:measured_LRA={mlra}:measured_thresh={mth}:offset={off}:linear=true"
    );

    let mut p2 = vec![
        "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
        "-progress".into(), "pipe:1".into(), "-nostats".into(),
        "-i".into(), src_str,
    ];
    if info.has_video {
        p2.extend(["-c:v".into(), "copy".into()]);
    } else if matches!(out_ext, "mp3" | "m4a" | "flac") {
        // The cover picture comes along as it is.
        p2.extend(["-map", "0:a:0", "-map", "0:v?", "-c:v", "copy", "-disposition:v", "attached_pic"].map(String::from));
    } else {
        p2.push("-vn".into());
    }
    p2.extend(["-af".into(), af, "-ar".into(), "48000".into()]);
    match out_ext {
        "wav" => p2.extend(["-c:a".into(), "pcm_s16le".into()]),
        "flac" => p2.extend(["-c:a".into(), "flac".into()]),
        "mp3" => p2.extend(["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "192k".into()]),
        "opus" => p2.extend(["-c:a".into(), "libopus".into(), "-b:a".into(), "160k".into()]),
        "ogg" => p2.extend(["-c:a".into(), "libvorbis".into(), "-b:a".into(), "192k".into()]),
        _ => p2.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
    }
    if out_ext == "mp4" { p2.extend(["-movflags".into(), "+faststart".into()]); }
    p2.push(out_str);

    emit_log(&app, &req.job_id, "2/2 · Applying linear normalization…");
    if let Err(e) = run_ffmpeg_progress(&app, &req.job_id, &ff, p2, info.duration, 3, 3, cancel).await {
        let _ = fs::remove_file(&out);
        return Err(e);
    }
    finish_result(
        req.job_id,
        "normalize",
        &out,
        before,
        started,
        format!("{mi} → {target_i:.0} LUFS (EBU R128)"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camera_files_are_opened_a_little_early() {
        let joined = |ext, start, length| { let (args, skip) = open_from(ext, start, length); (args.join(" "), skip) };
        assert_eq!(joined("mp4", 0.0, 2.0), ("-t 2.000".into(), String::new()));
        assert_eq!(joined("mp4", 90.5, 2.0), ("-ss 90.500 -t 2.000".into(), String::new()));
        assert_eq!(joined("mts", 90.5, 2.0), ("-ss 84.500 -t 8.000".into(), "trim=start=6.000,setpts=PTS-STARTPTS,".into()));
        assert_eq!(joined("mts", 1.5, 2.0), ("-t 3.500".into(), "trim=start=1.500,setpts=PTS-STARTPTS,".into()));
        assert_eq!(joined("flv", 0.0, 2.0), ("-t 2.000".into(), String::new()));
    }

    #[test]
    fn sound_is_packed_the_way_its_file_type_needs() {
        for (ext, codec, want_ext, want) in [("flac", "flac", "flac", "flac"), ("ogg", "vorbis", "ogg", "libvorbis"), ("ogg", "opus", "opus", "libopus"),
            ("opus", "opus", "opus", "libopus"), ("m4a", "alac", "m4a", "alac"), ("mp4", "aac", "m4a", "aac"), ("wav", "pcm_f32le", "wav", "pcm_s24le"),
            ("wma", "wmav2", "wma", "wmav2"), ("mka", "dts", "mp3", "libmp3lame")] {
            let (got, args) = sound_like(ext, codec);
            assert_eq!((got, args[1].as_str()), (want_ext, want), "{ext} {codec}");
        }
    }

    #[test]
    fn unlike_photos_are_put_on_equal_pages_before_the_gif() {
        let dir = tempfile::tempdir().unwrap();
        let photo = |name: &str, w: u32, h: u32| {
            let path = dir.path().join(name);
            image::RgbImage::from_pixel(w, h, image::Rgb([200, 40, 40])).save(&path).unwrap();
            path.to_string_lossy().to_string()
        };
        let (a, b, c) = (photo("a.jpg", 400, 300), photo("b.png", 400, 300), photo("c.jpeg", 400, 300));
        let tall = photo("tall.jpg", 300, 600);
        for list in [vec![a.clone(), c], vec![a.clone(), b], vec![a.clone(), tall], vec![a, "testdata/phone.heic".into()]] {
            let ready = equal_pages(list, 320, dir.path());
            // HEIC needs FFmpeg, which is not everywhere.
            for (i, p) in ready.iter().enumerate().filter(|(_, p)| !p.ends_with(".heic")) {
                let img = image::open(p).unwrap().to_rgb8();
                assert_eq!(img.dimensions(), (320, 240));
                if i == 0 { assert_eq!(img.get_pixel(160, 120)[0] / 100, 2); }
            }
        }
        let ready = equal_pages(vec!["no such file.webp".into(), "testdata/plain.avif".into()], 320, dir.path());
        assert_eq!(ready[0], "no such file.webp");
    }

    #[test]
    fn atempo_chain_handles_extremes() {
        assert_eq!(build_atempo_chain(0.25), "atempo=0.5,atempo=0.5000");
        assert_eq!(build_atempo_chain(4.0), "atempo=2.0,atempo=2.0000");
        assert_eq!(build_atempo_chain(1.5), "atempo=1.5000");
    }

    #[test]
    fn pieces_have_exact_frames_at_the_real_rate() {
        assert_eq!(exact_rate(30000.0 / 1001.0), ("30000/1001".into(), 30000.0 / 1001.0));
        assert_eq!(exact_rate(23.976).0, "24000/1001");
        assert_eq!(exact_rate(59.94006).0, "60000/1001");
        assert_eq!(exact_rate(30.0), ("30.000000".into(), 30.0));
        assert_eq!(exact_rate(57.3).0, "57.300000");
        let rate = exact_rate(25.0);
        assert_eq!(piece_filter(0, 50, 2.0, &rate, false), (0.0, "setpts=(PTS-0.000000/TB)/2.00000,fps=25.000000:start_time=0,tpad=stop=-1:stop_mode=clone,trim=end_frame=50".into()));
        // Frame 50 at double speed is second 4 of the source.
        let (seek, vf) = piece_filter(50, 80, 2.0, &rate, true);
        assert!((seek - 3.98).abs() < 1e-9 && vf.contains("PTS-0.020000/TB") && vf.ends_with("trim=end_frame=30,setpts=PTS-STARTPTS,reverse"), "{seek} {vf}");
    }

    #[test]
    fn loudness_summary_decides_when_one_gain_is_enough() {
        let text = "junk I: 5\n[Parsed_ebur128_0 @ 0] Summary:\n  Integrated loudness:\n    I:         -21.8 LUFS\n    Threshold: -32.0 LUFS\n\n  \
                    Loudness range:\n    LRA:         5.6 LU\n    Threshold: -41.9 LUFS\n    LRA low:   -25.0 LUFS\n\n  True peak:\n    Peak:       -9.3 dBFS\n";
        let m = loudness_summary(text).unwrap();
        assert_eq!(m, Loudness { integrated: -21.8, threshold: -32.0, range: 5.6, peak: -9.3 });
        assert!(m.one_gain_is_enough(-14.0, -1.0, 11.0)); // -9.3 + 7.8 = -1.5
        assert!(!m.one_gain_is_enough(-14.0, -1.5, 11.0)); // Would clip.
        assert!(!m.one_gain_is_enough(-14.0, -1.0, 5.6)); // Too wide a range.
        assert_eq!(loudness_summary(&text.replace("-21.8", "-inf")), None); // Silence.
        assert_eq!(loudness_summary("nothing here"), None);
    }

    #[test]
    fn cut_opens_only_what_it_needs() {
        let segs = |v: &[(f64, f64)]| v.iter().map(|&(start, end)| CutSegment { start, end }).collect::<Vec<_>>();
        let (args, places) = cut_inputs("a.mp4", "mp4", &segs(&[(50.0, 55.0), (3.21, 4.5)]));
        assert_eq!(args.join(" "), "-ss 50.000 -t 5.000 -i a.mp4 -ss 3.210 -t 1.290 -i a.mp4");
        assert_eq!(places, [(0, 50.0), (1, 3.21)]);
        // Many parts share one input that starts at the first of them.
        let many: Vec<(f64, f64)> = (0..20).map(|i| (100.0 + i as f64, 100.5 + i as f64)).collect();
        let (args, places) = cut_inputs("a.mkv", "mkv", &segs(&many));
        assert_eq!(args.join(" "), "-ss 100.000 -t 19.500 -i a.mkv");
        assert!(places.iter().all(|&p| p == (0, 100.0)));
        // No index, no seeking.
        let (args, places) = cut_inputs("a.ts", "ts", &segs(&[(50.0, 55.0)]));
        assert_eq!(args.join(" "), "-i a.ts");
        assert_eq!(places, [(0, 0.0)]);
    }

    #[test]
    fn loudnorm_json_parser_extracts_tail_object() {
        let sample = "some ffmpeg noise\n{\n  \"input_i\" : \"-18.42\",\n  \"input_tp\" : \"-1.10\"\n}\n";
        let v = extract_loudnorm_json(sample).unwrap();
        assert_eq!(v["input_i"], "-18.42");
    }
}
