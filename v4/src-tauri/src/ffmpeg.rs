use crate::settings::data_dir;
use serde::Serialize;
use serde_json::Value;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Pinned FFmpeg 8.0.1 for GTX 10-series (Pascal / driver 58x) NVENC compatibility.
pub const FFMPEG_PINNED_URL: &str =
    "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip";

pub const VIDEO_EXTS: &[&str] = &[
    "mp4", "mkv", "mov", "avi", "webm", "m4v", "flv", "wmv", "ts", "mts", "3gp",
];
pub const AUDIO_EXTS: &[&str] = &[
    "mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma",
];
pub const IMAGE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico", "tga", "ppm", "avif", "heic",
];
pub const IMG_COMPRESSIBLE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff",
];

pub fn ext_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

pub fn classify_ext(ext: &str) -> &'static str {
    if VIDEO_EXTS.contains(&ext) {
        "video"
    } else if AUDIO_EXTS.contains(&ext) {
        "audio"
    } else if IMAGE_EXTS.contains(&ext) {
        "image"
    } else {
        "other"
    }
}

fn exe_name(stem: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

fn candidate_dirs(custom_ffmpeg: &str) -> Vec<PathBuf> {
    let mut list = Vec::new();
    let trimmed = custom_ffmpeg.trim();
    if !trimmed.is_empty() {
        let p = PathBuf::from(trimmed);
        if p.is_file() {
            list.push(p);
        } else {
            list.push(p.join(exe_name("ffmpeg")));
        }
    }

    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            list.push(dir.join(exe_name("ffmpeg")));
            list.push(dir.join("ffmpeg").join(exe_name("ffmpeg")));
            list.push(dir.join("ffmpeg").join("bin").join(exe_name("ffmpeg")));
        }
    }

    list.push(data_dir().join("ffmpeg").join(exe_name("ffmpeg")));
    list.push(data_dir().join("ffmpeg").join("bin").join(exe_name("ffmpeg")));

    // Also inspect Windows Store Python LocalCache location where v3.0.0 may have placed FFmpeg 8.0.1
    #[cfg(target_os = "windows")]
    if let Some(local) = dirs::data_local_dir() {
        let pkgs = local.join("Packages");
        if let Ok(entries) = fs::read_dir(&pkgs) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("PythonSoftwareFoundation.Python.") {
                    let ff = entry
                        .path()
                        .join("LocalCache")
                        .join("Roaming")
                        .join("AmaraSuite")
                        .join("ffmpeg")
                        .join("ffmpeg.exe");
                    list.push(ff);
                }
            }
        }
    }

    list
}

fn which_bin(name: &str) -> Option<PathBuf> {
    let target = exe_name(name);
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let full = dir.join(&target);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

pub fn find_ffmpeg(custom_ffmpeg: &str) -> Option<PathBuf> {
    for c in candidate_dirs(custom_ffmpeg) {
        if c.is_file() {
            return Some(fs::canonicalize(&c).unwrap_or(c));
        }
    }
    which_bin("ffmpeg")
}

pub fn find_ffprobe(custom_ffmpeg: &str) -> Option<PathBuf> {
    if let Some(ff) = find_ffmpeg(custom_ffmpeg) {
        let sib = ff.with_file_name(exe_name("ffprobe"));
        if sib.is_file() {
            return Some(sib);
        }
    }
    which_bin("ffprobe")
}

pub fn quiet_cmd(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    cmd.stdin(Stdio::null());
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[derive(Debug, Clone, Serialize)]
pub struct FfmpegStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: String,
    pub hw_encoder: Option<String>,
    pub hw_label: String,
    pub nvenc_driver_warning: bool,
    pub pinned_url: &'static str,
}

fn test_hw_encoder(ffmpeg: &Path, encoder: &str) -> (bool, bool) {
    let out = quiet_cmd(ffmpeg)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x144:d=0.04:r=25",
            "-frames:v",
            "1",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ])
        .output();
    match out {
        Ok(o) if o.status.success() => (true, false),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).to_ascii_lowercase();
            let old_drv = encoder.contains("nvenc")
                && (err.contains("minimum required nvidia driver") || err.contains("does not support the required nvenc api"));
            (false, old_drv)
        }
        Err(_) => (false, false),
    }
}

pub fn inspect_ffmpeg(custom_ffmpeg: &str) -> FfmpegStatus {
    let Some(ff) = find_ffmpeg(custom_ffmpeg) else {
        return FfmpegStatus {
            found: false,
            path: None,
            version: String::new(),
            hw_encoder: None,
            hw_label: "CPU (libx264)".into(),
            nvenc_driver_warning: false,
            pinned_url: FFMPEG_PINNED_URL,
        };
    };

    let version = quiet_cmd(&ff)
        .args(["-version"])
        .output()
        .ok()
        .and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .map(|l| l.trim().to_string())
        })
        .unwrap_or_default();

    let mut hw_encoder = None;
    let mut hw_label = "CPU (libx264)".to_string();
    let mut nvenc_warn = false;

    for (enc, label) in [
        ("h264_nvenc", "NVIDIA NVENC"),
        ("h264_amf", "AMD AMF"),
        ("h264_qsv", "Intel QSV"),
    ] {
        let (ok, old_drv) = test_hw_encoder(&ff, enc);
        if old_drv {
            nvenc_warn = true;
        }
        if ok {
            hw_encoder = Some(enc.to_string());
            hw_label = label.to_string();
            break;
        }
    }

    FfmpegStatus {
        found: true,
        path: Some(clean_win_path(&ff)),
        version,
        hw_encoder,
        hw_label,
        nvenc_driver_warning: nvenc_warn,
        pinned_url: FFMPEG_PINNED_URL,
    }
}

/// Strips Windows `\\?\` verbatim prefix produced by `fs::canonicalize` for clean display & explorer commands.
pub fn clean_win_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    s
}

#[derive(Debug, Clone, Serialize)]
pub struct TrackInfo {
    pub index: usize,
    pub codec: String,
    pub lang: String,
    pub title: String,
    pub channels: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaInfo {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub kind: String,
    pub size_bytes: u64,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub vcodec: String,
    pub acodec: String,
    pub hdr: bool,
    pub has_video: bool,
    pub has_audio: bool,
    pub audio_tracks: Vec<TrackInfo>,
    pub sub_tracks: Vec<TrackInfo>,
    pub chapters: usize,
    pub image_compressible: bool,
}

fn parse_ratio(raw: &str) -> f64 {
    let mut parts = raw.split('/');
    let num: f64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let den: f64 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1.0);
    if den > 0.0 && num > 0.0 {
        num / den
    } else {
        0.0
    }
}

pub fn probe_media(path_str: &str, custom_ffmpeg: &str) -> Result<MediaInfo, String> {
    let p = PathBuf::from(path_str);
    if !p.is_file() {
        return Err(format!("File not found: {path_str}"));
    }
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    let ext = ext_lower(&p);
    let kind = classify_ext(&ext).to_string();
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path_str)
        .to_string();

    let mut info = MediaInfo {
        path: clean_win_path(&p),
        name,
        ext: ext.clone(),
        kind: kind.clone(),
        size_bytes: meta.len(),
        duration: 0.0,
        width: 0,
        height: 0,
        fps: 0.0,
        vcodec: String::new(),
        acodec: String::new(),
        hdr: false,
        has_video: false,
        has_audio: false,
        audio_tracks: Vec::new(),
        sub_tracks: Vec::new(),
        chapters: 0,
        image_compressible: IMG_COMPRESSIBLE_EXTS.contains(&ext.as_str()),
    };

    if kind == "image" {
        if let Ok((w, h)) = image::image_dimensions(&p) {
            info.width = w;
            info.height = h;
        }
        return Ok(info);
    }

    let Some(fp) = find_ffprobe(custom_ffmpeg) else {
        return Ok(info);
    };

    let output = quiet_cmd(&fp)
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
            path_str,
        ])
        .output()
        .map_err(|e| e.to_string())?;

    if !output.status.success() {
        return Ok(info);
    }

    let Ok(val) = serde_json::from_slice::<Value>(&output.stdout) else {
        return Ok(info);
    };

    info.chapters = val
        .get("chapters")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);

    info.duration = val
        .pointer("/format/duration")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    if let Some(streams) = val.get("streams").and_then(Value::as_array) {
        for s in streams {
            let ctype = s.get("codec_type").and_then(Value::as_str).unwrap_or("");
            let codec = s.get("codec_name").and_then(Value::as_str).unwrap_or("").to_string();
            let lang = s.pointer("/tags/language").and_then(Value::as_str).unwrap_or("").to_string();
            let title = s.pointer("/tags/title").and_then(Value::as_str).unwrap_or("").to_string();

            match ctype {
                "video" if !info.has_video => {
                    let attached = s.pointer("/disposition/attached_pic").and_then(Value::as_i64).unwrap_or(0);
                    if attached != 0 {
                        continue;
                    }
                    info.has_video = true;
                    info.vcodec = codec;
                    info.width = s.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
                    info.height = s.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
                    let transfer = s.get("color_transfer").and_then(Value::as_str).unwrap_or("");
                    info.hdr = matches!(transfer, "smpte2084" | "arib-std-b67");
                    let avg = s.get("avg_frame_rate").and_then(Value::as_str).unwrap_or("0/1");
                    let raw = if avg == "0/0" || avg == "0/1" {
                        s.get("r_frame_rate").and_then(Value::as_str).unwrap_or("0/1")
                    } else {
                        avg
                    };
                    info.fps = parse_ratio(raw);
                }
                "audio" => {
                    if !info.has_audio {
                        info.has_audio = true;
                        info.acodec = codec.clone();
                    }
                    info.audio_tracks.push(TrackInfo {
                        index: info.audio_tracks.len(),
                        codec,
                        lang,
                        title,
                        channels: s.get("channels").and_then(Value::as_u64).unwrap_or(0) as u32,
                    });
                }
                "subtitle" => {
                    info.sub_tracks.push(TrackInfo {
                        index: info.sub_tracks.len(),
                        codec,
                        lang,
                        title,
                        channels: 0,
                    });
                }
                _ => {}
            }
        }
    }

    Ok(info)
}
