use crate::ffmpeg::{clean_win_path, ext_lower, find_ffmpeg, probe_media, IMG_COMPRESSIBLE_EXTS};
use crate::settings::desktop_dir;
use image::codecs::jpeg::JpegEncoder;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Cursor;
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

#[derive(Debug, Clone, Deserialize)]
pub struct CompressRequest {
    pub job_id: String,
    pub path: String,
    /// "light" | "balanced" | "strong" | "target"
    pub mode: String,
    pub target_mb: Option<f64>,
    /// "auto" | "cpu"
    pub enc_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct JobProgressEvent {
    pub job_id: String,
    pub pct: f64,
    pub speed: String,
    pub fps: String,
    pub eta_sec: Option<f64>,
    pub pass: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct JobLogEvent {
    pub job_id: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompressResult {
    pub job_id: String,
    pub output_path: String,
    pub output_name: String,
    pub before_bytes: u64,
    pub after_bytes: u64,
    pub saved_pct: f64,
    pub elapsed_sec: f64,
    pub encoder_used: String,
}

/// Classic compression levels change CRF ONLY (never lower resolution, fps, or audio).
pub fn classic_crf(mode: &str) -> u8 {
    match mode {
        "light" => 23,
        "strong" => 30,
        _ => 26, // balanced
    }
}

/// Classic image quality levels change quality ONLY (original resolution preserved).
pub fn classic_img_quality(mode: &str) -> u8 {
    match mode {
        "light" => 88,
        "strong" => 62,
        _ => 76, // balanced
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TargetPlan {
    pub video_kbps: u32,
    pub audio_kbps: u32,
    pub max_height: u32,
}

/// Exact target-size bitrate calculation ported from `amara/workers.py::CompressJob._classic_opts`.
pub fn compute_target_plan(target_mb: f64, duration_sec: f64, audio_tracks: usize) -> Result<TargetPlan, String> {
    if duration_sec <= 0.05 {
        return Err("Could not read the video duration.".into());
    }
    let total_kbits = target_mb.max(0.5) * 8192.0 * 0.96;
    let n_audio = audio_tracks.max(1) as f64;
    let audio_kbps: u32 = if total_kbits / duration_sec > 700.0 * n_audio {
        128
    } else {
        64
    };
    let total_kbps = total_kbits / duration_sec;
    let audio_total = (audio_kbps as f64) * n_audio;
    let video_kbps = (total_kbps - audio_total).floor();
    if video_kbps < 60.0 {
        return Err("This target size is too small for a video this long.".into());
    }
    let vk = video_kbps as u32;
    let max_height = if vk < 450 {
        480
    } else if vk < 1200 {
        720
    } else if vk < 3000 {
        1080
    } else {
        0
    };
    Ok(TargetPlan {
        video_kbps: vk,
        audio_kbps,
        max_height,
    })
}

pub fn unique_output_path(src: &Path, out_dir_setting: &str, suffix: &str, ext: &str) -> PathBuf {
    let base_dir = if !out_dir_setting.trim().is_empty() {
        let p = PathBuf::from(out_dir_setting.trim());
        let _ = fs::create_dir_all(&p);
        p
    } else {
        desktop_dir()
    };
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    let first = base_dir.join(format!("{stem}{suffix}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..9999 {
        let candidate = base_dir.join(format!("{stem}{suffix}_{n}.{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    first
}

fn emit_log(app: &AppHandle, job_id: &str, line: impl Into<String>) {
    let _ = app.emit(
        "job-log",
        JobLogEvent {
            job_id: job_id.to_string(),
            line: line.into(),
        },
    );
}

fn emit_progress(app: &AppHandle, ev: JobProgressEvent) {
    let _ = app.emit("job-progress", ev);
}

/// Pure Rust image compression (zero Pillow, zero FFmpeg).
pub fn compress_image_file(
    src: &Path,
    out_dir_setting: &str,
    mode: &str,
    target_mb: f64,
) -> Result<(PathBuf, u64, u64, String), String> {
    let before = fs::metadata(src).map_err(|e| e.to_string())?.len();
    let img = image::open(src).map_err(|e| format!("Failed to decode image: {e}"))?;
    let src_ext = ext_lower(src);
    let target_ext = match src_ext.as_str() {
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        "tif" | "tiff" => "tiff",
        "bmp" | "png" => "png",
        _ => "jpg",
    };
    let out = unique_output_path(src, out_dir_setting, "_compressed", target_ext);

    let label = match target_ext {
        "jpg" => {
            let rgb = img.to_rgb8();
            let (w, h) = rgb.dimensions();
            let encode_q = |q: u8| -> Result<Vec<u8>, String> {
                let mut buf = Vec::new();
                let mut enc = JpegEncoder::new_with_quality(&mut buf, q);
                enc.encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
                    .map_err(|e| e.to_string())?;
                Ok(buf)
            };

            let (bytes, q_used) = if mode == "target" {
                let limit = (target_mb.max(0.05) * 1024.0 * 1024.0) as usize;
                let mut lo: u8 = 15;
                let mut hi: u8 = 94;
                let mut best = encode_q(lo)?;
                let mut best_q = lo;
                while lo <= hi {
                    let mid = lo + (hi - lo) / 2;
                    let attempt = encode_q(mid)?;
                    if attempt.len() <= limit {
                        best = attempt;
                        best_q = mid;
                        if mid == 94 {
                            break;
                        }
                        lo = mid + 1;
                    } else {
                        if mid <= 15 {
                            break;
                        }
                        hi = mid - 1;
                    }
                }
                (best, best_q)
            } else {
                let q = classic_img_quality(mode);
                (encode_q(q)?, q)
            };
            fs::write(&out, &bytes).map_err(|e| e.to_string())?;
            format!("Rust JPEG (q={q_used})")
        }
        "png" => {
            let rgba = img.to_rgba8();
            let (w, h) = rgba.dimensions();
            let preset = match mode {
                "tiny" | "small" => 4,
                "balanced" => 3,
                _ => 2,
            };
            let bytes = crate::imaging::encode_png_oxipng(rgba.as_raw(), w, h, preset)?;
            fs::write(&out, &bytes).map_err(|e| e.to_string())?;
            format!("Rust PNG (p{preset}, lossless parallel)")
        }
        "webp" => {
            let mut buf = Cursor::new(Vec::new());
            img.write_to(&mut buf, image::ImageFormat::WebP)
                .map_err(|e| e.to_string())?;
            fs::write(&out, buf.into_inner()).map_err(|e| e.to_string())?;
            "Rust WebP".to_string()
        }
        _ => {
            img.save(&out).map_err(|e| e.to_string())?;
            format!("Rust {}", target_ext.to_uppercase())
        }
    };

    let after = fs::metadata(&out).map_err(|e| e.to_string())?.len();
    Ok((out, before, after, label))
}

async fn run_ffmpeg_pass(
    app: &AppHandle,
    job_id: &str,
    ffmpeg_bin: &Path,
    args: Vec<String>,
    duration: f64,
    pass_idx: u8,
    total_passes: u8,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let pass_started = Instant::now();
    let pass_tag = if total_passes > 1 {
        format!("[Pass {pass_idx}/{total_passes}] ")
    } else {
        String::new()
    };
    emit_log(app, job_id, format!("{pass_tag}$ {}", crate::media_jobs::format_cmd_for_log("ffmpeg", &args)));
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

    // Drain stderr asynchronously so buffer never deadlocks
    let app_err = app.clone();
    let jid_err = job_id.to_string();
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut tail = Vec::new();
        while let Ok(Some(line)) = lines.next_line().await {
            let t = line.trim().to_string();
            if !t.is_empty() {
                if tail.len() >= 12 {
                    tail.remove(0);
                }
                tail.push(t.clone());
                emit_log(&app_err, &jid_err, t);
            }
        }
        tail.join("\n")
    });

    let mut lines = BufReader::new(stdout).lines();
    let mut out_us: f64 = 0.0;
    let mut speed = String::new();
    let mut fps = String::new();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut last_log_pct: i32 = -1;
    let mut last_log_ts = Instant::now();
    let pass_base = if total_passes == 2 { (pass_idx - 1) as f64 * 50.0 } else { 0.0 };
    let pass_span = if total_passes == 2 { 50.0 } else { 100.0 };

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
                            if let Ok(parsed) = v.trim().parse::<f64>() {
                                out_us = parsed.max(0.0);
                            }
                        }
                        "fps" => fps = v.trim().to_string(),
                        "speed" => speed = v.trim().to_string(),
                        "progress" => {
                            let done_pass = v.trim() == "end";
                            if done_pass || last_emit.elapsed() >= Duration::from_millis(90) {
                                let frac = if done_pass {
                                    1.0
                                } else if duration > 0.0 {
                                    ((out_us / 1_000_000.0) / duration).clamp(0.0, 0.995)
                                } else {
                                    0.0
                                };
                                let spd_num = speed.trim_end_matches('x').parse::<f64>().unwrap_or(0.0);
                                let eta = if !done_pass && duration > 0.0 && spd_num > 0.01 {
                                    let rem = (duration - out_us / 1_000_000.0).max(0.0);
                                    Some(rem / spd_num)
                                } else {
                                    None
                                };
                                emit_progress(
                                    app,
                                    JobProgressEvent {
                                        job_id: job_id.to_string(),
                                        pct: (pass_base + frac * pass_span).clamp(0.0, 100.0),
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
                                        format!("{pass_tag}{pct_i}% · t={}{sp_s}{fps_s}", crate::media_jobs::fmt_clock(out_us / 1_000_000.0)),
                                    );
                                }
                                last_emit = Instant::now();
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Ok(None)) => break,
            Ok(Err(_)) => break,
            Err(_) => {
                // timeout tick -> loop around to check cancel flag
            }
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    let err_tail = stderr_task.await.unwrap_or_default();

    if cancel.load(Ordering::Relaxed) {
        return Err("CANCELLED".into());
    }
    if !status.success() {
        return Err(if err_tail.is_empty() {
            format!("FFmpeg exited with code {:?}", status.code())
        } else {
            err_tail
        });
    }
    emit_log(
        app,
        job_id,
        format!("{pass_tag}Pass finished in {:.1}s", pass_started.elapsed().as_secs_f64()),
    );
    Ok(())
}

pub async fn run_compress_job(
    app: AppHandle,
    req: CompressRequest,
    out_dir_setting: String,
    custom_ffmpeg: String,
    hw_encoder: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<CompressResult, String> {
    let started = Instant::now();
    let src = PathBuf::from(&req.path);
    if !src.is_file() {
        return Err(format!("File not found: {}", req.path));
    }

    let ext = ext_lower(&src);
    let target_mb = req.target_mb.unwrap_or(10.0);

    // Pure Rust image path (instant, no FFmpeg!)
    if IMG_COMPRESSIBLE_EXTS.contains(&ext.as_str()) {
        emit_log(&app, &req.job_id, format!("Pure Rust image encoder ({})…", req.mode));
        emit_progress(
            &app,
            JobProgressEvent {
                job_id: req.job_id.clone(),
                pct: 22.0,
                speed: "native".into(),
                fps: String::new(),
                eta_sec: None,
                pass: 1,
            },
        );
        let src_c = src.clone();
        let out_dir_c = out_dir_setting.clone();
        let mode_c = req.mode.clone();
        let (out, before, after, enc_label) =
            tokio::task::spawn_blocking(move || compress_image_file(&src_c, &out_dir_c, &mode_c, target_mb))
                .await
                .map_err(|e| e.to_string())??;

        let saved_pct = if before > 0 {
            (1.0 - (after as f64 / before as f64)) * 100.0
        } else {
            0.0
        };
        emit_progress(
            &app,
            JobProgressEvent {
                job_id: req.job_id.clone(),
                pct: 100.0,
                speed: "done".into(),
                fps: String::new(),
                eta_sec: Some(0.0),
                pass: 1,
            },
        );
        let output_name = out
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("output")
            .to_string();
        emit_log(&app, &req.job_id, format!("Saved: {}", clean_win_path(&out)));
        return Ok(CompressResult {
            job_id: req.job_id,
            output_path: clean_win_path(&out),
            output_name,
            before_bytes: before,
            after_bytes: after,
            saved_pct,
            elapsed_sec: started.elapsed().as_secs_f64(),
            encoder_used: enc_label,
        });
    }

    // Video compression via FFmpeg
    let ffmpeg_bin = find_ffmpeg(&custom_ffmpeg)
        .ok_or_else(|| "FFmpeg not found. Install FFmpeg 8.0.1 or select ffmpeg.exe in Settings.".to_string())?;
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&req.path, &custom_ffmpeg)?;
    if info.duration <= 0.05 {
        return Err("Could not read the video duration.".into());
    }

    let container = if ext == "mkv" { "mkv" } else { "mp4" };
    let out = unique_output_path(&src, &out_dir_setting, "_compressed", container);
    let out_str = clean_win_path(&out);
    let src_str = clean_win_path(&src);

    let encoder_used: String;

    if req.mode == "target" {
        let plan = compute_target_plan(target_mb, info.duration, info.audio_tracks.len())?;
        encoder_used = format!("libx264 2-pass ({} kbps)", plan.video_kbps);
        emit_log(
            &app,
            &req.job_id,
            format!(
                "Target {target_mb:.1} MB -> video {} kbps + audio {} kbps{}",
                plan.video_kbps,
                plan.audio_kbps,
                if plan.max_height > 0 { format!(" (cap {}p)", plan.max_height) } else { String::new() }
            ),
        );

        let passlog_dir = std::env::temp_dir().join(format!("amara_v4_pass_{}", req.job_id));
        let _ = fs::create_dir_all(&passlog_dir);
        let passlog = passlog_dir.join("ffmpeg2pass");
        let passlog_str = clean_win_path(&passlog);
        let null_sink = if cfg!(target_os = "windows") { "NUL" } else { "/dev/null" };

        let mut vf_args: Vec<String> = Vec::new();
        if plan.max_height > 0 && info.height > plan.max_height {
            vf_args.push("-vf".into());
            vf_args.push(format!("scale=-2:min(ih\\,{})", plan.max_height));
        }

        // Pass 1
        emit_log(&app, &req.job_id, "Pass 1/2…");
        let mut p1 = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "warning".into(),
            "-progress".into(),
            "pipe:1".into(),
            "-nostats".into(),
            "-i".into(),
            src_str.clone(),
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "medium".into(),
            "-b:v".into(),
            format!("{}k", plan.video_kbps),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-pass".into(),
            "1".into(),
            "-passlogfile".into(),
            passlog_str.clone(),
            "-an".into(),
            "-f".into(),
            "mp4".into(),
        ];
        p1.extend(vf_args.clone());
        p1.push(null_sink.into());

        let r1 = run_ffmpeg_pass(&app, &req.job_id, &ffmpeg_bin, p1, info.duration, 1, 2, cancel.clone()).await;
        if let Err(e) = r1 {
            let _ = fs::remove_dir_all(&passlog_dir);
            let _ = fs::remove_file(&out);
            return Err(e);
        }

        // Pass 2
        emit_log(&app, &req.job_id, "Pass 2/2…");
        let mut p2 = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "warning".into(),
            "-progress".into(),
            "pipe:1".into(),
            "-nostats".into(),
            "-i".into(),
            src_str,
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "0:a?".into(),
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "medium".into(),
            "-b:v".into(),
            format!("{}k", plan.video_kbps),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-pass".into(),
            "2".into(),
            "-passlogfile".into(),
            passlog_str,
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            format!("{}k", plan.audio_kbps),
        ];
        p2.extend(vf_args);
        if container == "mp4" {
            p2.extend(["-movflags".into(), "+faststart".into()]);
        } else {
            p2.extend(["-map".into(), "0:s?".into(), "-c:s".into(), "copy".into()]);
        }
        p2.push(out_str.clone());

        let r2 = run_ffmpeg_pass(&app, &req.job_id, &ffmpeg_bin, p2, info.duration, 2, 2, cancel).await;
        let _ = fs::remove_dir_all(&passlog_dir);
        if let Err(e) = r2 {
            let _ = fs::remove_file(&out);
            return Err(e);
        }
    } else {
        // Classic CRF-only mode: NEVER changes resolution, fps, or audio quality
        let crf = classic_crf(&req.mode);
        let want_auto = req.enc_mode.as_deref().unwrap_or("auto") != "cpu";
        let chosen_hw = if want_auto { hw_encoder } else { None };

        let mut args = vec![
            "-y".into(),
            "-hide_banner".into(),
            "-loglevel".into(),
            "warning".into(),
            "-progress".into(),
            "pipe:1".into(),
            "-nostats".into(),
            "-i".into(),
            src_str,
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "0:a?".into(),
        ];

        match chosen_hw.as_deref() {
            Some("h264_nvenc") => {
                encoder_used = format!("h264_nvenc (CQ {crf})");
                args.extend([
                    "-c:v".into(), "h264_nvenc".into(),
                    "-preset".into(), "p4".into(),
                    "-rc".into(), "vbr".into(),
                    "-cq".into(), crf.to_string(),
                    "-b:v".into(), "0".into(),
                    "-pix_fmt".into(), "yuv420p".into(),
                ]);
            }
            Some("h264_amf") => {
                encoder_used = format!("h264_amf (QP {crf})");
                args.extend([
                    "-c:v".into(), "h264_amf".into(),
                    "-rc".into(), "cqp".into(),
                    "-qp_i".into(), crf.to_string(),
                    "-qp_p".into(), crf.to_string(),
                    "-pix_fmt".into(), "yuv420p".into(),
                ]);
            }
            Some("h264_qsv") => {
                encoder_used = format!("h264_qsv (ICQ {crf})");
                args.extend([
                    "-c:v".into(), "h264_qsv".into(),
                    "-global_quality".into(), crf.to_string(),
                    "-pix_fmt".into(), "nv12".into(),
                ]);
            }
            _ => {
                encoder_used = format!("libx264 (CRF {crf})");
                args.extend([
                    "-c:v".into(), "libx264".into(),
                    "-preset".into(), "medium".into(),
                    "-crf".into(), crf.to_string(),
                    "-pix_fmt".into(), "yuv420p".into(),
                ]);
            }
        }

        args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "128k".into()]);
        if container == "mp4" {
            args.extend(["-movflags".into(), "+faststart".into()]);
        } else {
            args.extend(["-map".into(), "0:s?".into(), "-c:s".into(), "copy".into()]);
        }
        args.push(out_str.clone());

        emit_log(&app, &req.job_id, format!("Encoder: {encoder_used}"));
        if let Err(e) = run_ffmpeg_pass(&app, &req.job_id, &ffmpeg_bin, args, info.duration, 1, 1, cancel).await {
            let _ = fs::remove_file(&out);
            return Err(e);
        }
    }

    let after = fs::metadata(&out).map_err(|e| e.to_string())?.len();
    let saved_pct = if before > 0 {
        (1.0 - (after as f64 / before as f64)) * 100.0
    } else {
        0.0
    };
    let output_name = out
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output")
        .to_string();
    emit_log(&app, &req.job_id, format!("Saved: {out_str}"));

    Ok(CompressResult {
        job_id: req.job_id,
        output_path: out_str,
        output_name,
        before_bytes: before,
        after_bytes: after,
        saved_pct,
        elapsed_sec: started.elapsed().as_secs_f64(),
        encoder_used,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classic_crf_matches_contract() {
        assert_eq!(classic_crf("light"), 23);
        assert_eq!(classic_crf("balanced"), 26);
        assert_eq!(classic_crf("strong"), 30);
    }

    #[test]
    fn target_plan_discord_10mb_60s() {
        let p = compute_target_plan(10.0, 60.0, 1).expect("valid plan");
        assert_eq!(p.audio_kbps, 128);
        assert!(p.video_kbps > 1000 && p.video_kbps < 1300);
        assert_eq!(p.max_height, 720);
    }

    #[test]
    fn target_plan_rejects_impossible_size() {
        let err = compute_target_plan(1.0, 3600.0, 1).unwrap_err();
        assert!(err.contains("too small"));
    }

    #[test]
    fn pure_rust_jpeg_compress_preserves_resolution_and_shrinks() {
        let dir = std::env::temp_dir().join("amara_v4_test_img");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("sample.jpg");

        // Build a 320x200 gradient photo saved at quality 98
        let mut buf = image::RgbImage::new(320, 200);
        for (x, y, px) in buf.enumerate_pixels_mut() {
            *px = image::Rgb([
                ((x * 255) / 320) as u8,
                ((y * 255) / 200) as u8,
                (((x + y) * 127) / 520) as u8,
            ]);
        }
        let mut raw = Vec::new();
        JpegEncoder::new_with_quality(&mut raw, 98)
            .encode(&buf, 320, 200, image::ExtendedColorType::Rgb8)
            .unwrap();
        fs::write(&src, &raw).unwrap();

        let (out, before, after, label) =
            compress_image_file(&src, &dir.to_string_lossy(), "strong", 1.0).unwrap();
        assert!(out.is_file());
        assert!(after < before, "Expected compressed ({after}) < original ({before})");
        assert_eq!(image::image_dimensions(&out).unwrap(), (320, 200));
        assert!(label.contains("62"));

        let _ = fs::remove_dir_all(&dir);
    }
}
