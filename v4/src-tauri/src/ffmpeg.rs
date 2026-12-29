use crate::settings::data_dir;
use serde::Serialize;
use serde_json::Value;
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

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
    "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico", "tga", "ppm", "avif", "heic", "heif",
];
pub const IMG_COMPRESSIBLE_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "avif", "heic", "heif", "bmp", "tif", "tiff", "tga", "ppm",
];

pub fn ext_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// The usual ending of what is really in the file, told by its first bytes. Several endings can mean the same,
/// the first one is the usual.
fn endings_by_content(path: &Path) -> &'static [&'static str] {
    let mut start = [0u8; 600];
    let mut read = 0;
    if let Ok(mut f) = fs::File::open(path) {
        while let Ok(n) = f.read(&mut start[read..]) {
            if n == 0 { break; }
            read += n;
        }
    }
    let start = &start[..read];
    let has = |at: usize, text: &[u8]| start.get(at..).is_some_and(|rest| rest.starts_with(text));
    let every = |from: usize, step: usize| (0..3).all(|i| start.get(from + i * step) == Some(&0x47));
    match start {
        [0x89, b'P', b'N', b'G', ..] => &["png", "apng"],
        [0xff, 0xd8, 0xff, ..] => &["jpg", "jpeg"],
        [b'G', b'I', b'F', b'8', ..] => &["gif"],
        [b'I', b'I', 42, 0, ..] | [b'M', b'M', 0, 42, ..] => &["tif", "tiff"],
        [b'B', b'M', _, _, _, _, 0, 0, 0, 0, ..] => &["bmp"],
        [0, 0, 1, 0, n, 0, ..] if *n > 0 => &["ico"],
        [b'P', b'1'..=b'6', b' ' | b'\n' | b'\r' | b'\t', ..] => &["ppm", "pgm", "pbm", "pnm"],
        [b'R', b'I', b'F', b'F', ..] | [b'R', b'F', b'6', b'4', ..] if has(8, b"WAVE") => &["wav"],
        [b'R', b'I', b'F', b'F', ..] if has(8, b"WEBP") => &["webp"],
        [b'R', b'I', b'F', b'F', ..] if has(8, b"AVI ") => &["avi"],
        _ if has(4, b"ftyp") && crate::heif::is_heif(path) => {
            if has(8, b"avi") || start[..start.len().min(64)].windows(4).any(|w| w == b"avif") { &["avif"] } else { &["heic", "heif"] }
        }
        _ if has(4, b"ftypM4A") || has(4, b"ftypM4B") => &["m4a", "m4b", "mp4"],
        _ if has(4, b"ftypqt") => &["mov", "mp4", "m4v"],
        _ if has(4, b"ftyp") => &["mp4", "m4v", "mov", "3gp", "3g2", "m4a", "m4b"],
        _ if has(4, b"moov") || has(4, b"mdat") || has(4, b"wide") => &["mov", "mp4"],
        [0x1a, 0x45, 0xdf, 0xa3, ..] if start.windows(4).any(|w| w == b"webm") => &["webm", "mkv"],
        [0x1a, 0x45, 0xdf, 0xa3, ..] => &["mkv", "mka", "mk3d"],
        [b'f', b'L', b'a', b'C', ..] => &["flac"],
        [b'O', b'g', b'g', b'S', ..] if has(28, b"OpusHead") => &["opus", "ogg", "oga"],
        [b'O', b'g', b'g', b'S', ..] => &["ogg", "oga", "ogv", "spx"],
        [b'F', b'L', b'V', 1, ..] => &["flv"],
        [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, ..] => &["wmv", "wma", "asf"],
        [b'F', b'O', b'R', b'M', ..] if has(8, b"AIF") => &["aiff", "aif", "aifc"],
        [0, 0, 1, 0xba, ..] => &["mpg", "mpeg", "vob"],
        [0x0b, 0x77, ..] => &["ac3", "eac3"],
        _ if every(0, 188) => &["ts", "m2t", "mts"],
        _ if every(4, 192) => &["mts", "m2ts", "ts"],
        [b'I', b'D', b'3', ..] => &["mp3"],
        [0xff, b, ..] if b & 0xf6 == 0xf0 => &["aac"],
        [0xff, b, ..] if b & 0xe0 == 0xe0 && b & 6 != 0 => &["mp3", "mp2"],
        _ => &[],
    }
}

/// The ending a file should have. Files from the web and from phones often carry a wrong one, or none.
pub fn real_ext(path: &Path) -> String {
    let named = ext_lower(path);
    match endings_by_content(path) {
        [] => named,
        known if known.contains(&named.as_str()) => named,
        known => known[0].into(),
    }
}

pub fn is_image(path: &Path) -> bool { classify_ext(&real_ext(path)) == "image" }

/// Files the page explains in the language of the user. It looks for these words.
const EMPTY: &str = "FILE_EMPTY: the file has no content";
const UNKNOWN: &str = "FILE_UNKNOWN: this is no video, sound or picture";
const BROKEN: &str = "FILE_BROKEN: the file is damaged or incomplete";

/// Why a file cannot be used.
pub fn problem_with(path: &Path) -> String {
    if fs::metadata(path).is_ok_and(|m| m.len() == 0) { return EMPTY.into(); }
    if endings_by_content(path).is_empty() { UNKNOWN.into() } else { BROKEN.into() }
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
    /// Average. Phones and screen recorders do not keep it steady.
    pub fps: f64,
    /// The rate the frames are timed for, where it differs from the average.
    pub beat: f64,
    pub vcodec: String,
    pub acodec: String,
    pub hdr: bool,
    /// ffprobe names, empty when the file does not say.
    pub color_space: String,
    pub color_primaries: String,
    pub color_transfer: String,
    /// Width/height of one pixel, "" when square.
    pub pixel_aspect: String,
    /// Where the picture ends on the clock of the file, in seconds. 0 when the file does not say.
    pub picture_end: f64,
    pub has_video: bool,
    pub has_audio: bool,
    pub audio_tracks: Vec<TrackInfo>,
    pub sub_tracks: Vec<TrackInfo>,
    pub chapters: usize,
    pub image_compressible: bool,
}

/// Without accurate rounding every conversion darkens the picture by one or two levels. Full chroma
/// matters for RGB only: between JPEG and video it changes nothing and takes half as long again.
const RGB_FLAGS: &str = "flags=lanczos+accurate_rnd+full_chroma_int";
const JPEG_FLAGS: &str = "flags=lanczos+accurate_rnd";

/// Tools that hand frames to a model go YUV -> RGB or JPEG -> YUV. FFmpeg converts back with
/// BT.601 unless told otherwise, which shifts the colours of every HD video, so both directions
/// name the matrix. Append these to a `scale` filter, more filters may follow after a comma.
/// "00:01:02.345000000", as Matroska files write it.
fn clock_seconds(text: &str) -> Option<f64> {
    text.split(':').try_fold(0.0, |sum, part| part.trim().parse::<f64>().ok().map(|v| sum * 60.0 + v))
}

impl MediaInfo {
    /// Length of the picture. The sound may go on longer.
    pub fn video_end(&self) -> f64 {
        if self.picture_end > 0.0 { self.picture_end.min(self.duration.max(0.1)) } else { self.duration }
    }

    /// Sound for an MP4: untouched when players expect every track there, otherwise AAC (TrueHD, WMA and others). Raw
    /// PCM fits into the file, but hardly a phone or browser plays it.
    pub fn mp4_audio(&self) -> Vec<String> {
        const FITS: [&str; 10] = ["aac", "mp3", "mp2", "ac3", "eac3", "alac", "flac", "opus", "vorbis", "dts"];
        let copy = self.audio_tracks.iter().all(|t| FITS.contains(&t.codec.as_str()));
        (if copy { &["-c:a", "copy"][..] } else { &["-c:a", "aac", "-b:a", "320k"] }).iter().map(|s| s.to_string()).collect()
    }

    /// What nearly every output here needs: an even size, and ordinary colors instead of HDR. Returns the filters for
    /// it, ready to stand in front of others, and describes the video as it is behind them.
    pub fn make_plain(&mut self) -> String {
        let mut first = String::new();
        if (self.width % 2 == 1 || self.height % 2 == 1) && self.width.min(self.height) > 1 {
            (self.width, self.height) = (self.width & !1, self.height & !1);
            first += &format!("crop={}:{}:0:0,", self.width, self.height);
        }
        if let Some(filters) = self.hdr.then(|| crate::hdr::filters(&self.color_transfer)).and_then(Result::ok) {
            first += &filters;
            first.push(',');
            self.hdr = false;
            for tag in [&mut self.color_space, &mut self.color_primaries, &mut self.color_transfer] { *tag = "bt709".into(); }
        }
        first
    }

    /// For tools that take the video apart into frames and put them together again at one steady rate. Without it a
    /// video of 4 seconds came back with 6, and its sound ran away.
    pub fn make_steady(&mut self) -> String {
        if self.beat <= 0.0 { return String::new(); }
        self.fps = std::mem::take(&mut self.beat);
        format!("fps={},", crate::media_jobs::exact_rate(self.fps).0)
    }

    /// Every sound track, and the subtitles the file type can hold. Left alone, FFmpeg takes one of each, or none.
    pub fn keep_tracks(&self, ext: &str) -> Vec<String> {
        let mut args: Vec<String> = ["-map", "0:V:0?", "-map", "0:a?"].map(String::from).into();
        match ext {
            "mkv" => {
                args.extend(["-map", "0:s?", "-map", "0:t?", "-c:s", "copy"].map(String::from));
                args.extend(self.mkv_subtitles());
            }
            "mp4" | "mov" => {
                let text = |t: &&TrackInfo| matches!(t.codec.as_str(), "subrip" | "srt" | "ass" | "ssa" | "mov_text" | "webvtt" | "text");
                for t in self.sub_tracks.iter().filter(text) { args.extend(["-map".into(), format!("0:s:{}", t.index)]); }
                if self.sub_tracks.iter().any(|t| text(&t)) { args.extend(["-c:s".into(), "mov_text".into()]); }
            }
            _ => {}
        }
        args
    }

    /// Whether an MP4 can hold the picture without encoding it again.
    pub fn video_fits_mp4(&self) -> bool {
        matches!(self.vcodec.as_str(), "h264" | "hevc" | "av1" | "vp9" | "mpeg4" | "mpeg2video" | "mpeg1video" | "mjpeg")
    }

    /// Matroska takes every subtitle except the MP4 kind, which becomes SRT.
    pub fn mkv_subtitles(&self) -> Vec<String> {
        self.sub_tracks.iter().enumerate().filter(|(_, t)| t.codec == "mov_text")
            .flat_map(|(i, _)| [format!("-c:s:{i}"), "srt".into()]).collect()
    }

    /// (`scale` filter name, stream tag). Untagged video follows the usual rule: HD is BT.709.
    fn yuv_matrix(&self) -> (&'static str, &'static str) {
        match self.color_space.as_str() {
            "bt709" => ("bt709", "bt709"),
            "bt470bg" => ("bt470", "bt470bg"),
            "smpte170m" => ("smpte170m", "smpte170m"),
            "smpte240m" => ("smpte240m", "smpte240m"),
            "fcc" => ("fcc", "fcc"),
            "bt2020nc" | "bt2020c" => ("bt2020", "bt2020nc"),
            _ if self.width.max(self.height) >= 1280 || self.width.min(self.height) >= 720 => ("bt709", "bt709"),
            _ => ("smpte170m", "smpte170m"),
        }
    }

    /// Source video -> frames. JPEG files are always BT.601 full range, RGB has no matrix.
    pub fn to_frames_opts(&self, jpeg: bool) -> String {
        let m = self.yuv_matrix().0;
        if jpeg {
            format!("in_color_matrix={m}:out_color_matrix=bt601:out_range=pc:{JPEG_FLAGS}")
        } else {
            format!("in_color_matrix={m}:{RGB_FLAGS}")
        }
    }

    /// Processed frames -> video with the matrix of the source. Ends with the tags players read:
    /// FFmpeg takes them from the frames and ignores -color_primaries and -color_trc.
    pub fn from_frames_opts(&self, jpeg: bool) -> String {
        let (m, tag) = self.yuv_matrix();
        let (source, flags) = if jpeg { ("in_color_matrix=bt601:in_range=pc:", JPEG_FLAGS) } else { ("", RGB_FLAGS) };
        let mut opts = format!("{source}out_color_matrix={m}:out_range=tv:{flags},setparams=colorspace={tag}");
        for (key, value) in [("color_primaries", &self.color_primaries), ("color_trc", &self.color_transfer)] {
            let value = if value.is_empty() && tag == "bt709" { tag } else { value.as_str() };
            if !value.is_empty() { opts += &format!(":{key}={value}"); }
        }
        if !self.pixel_aspect.is_empty() { opts += &format!(",setsar={}", self.pixel_aspect); }
        opts
    }
}

fn has_encoder(ff: &Path, name: &str) -> bool {
    static LISTS: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());
    let mut lists = LISTS.lock().unwrap_or_else(|e| e.into_inner());
    if !lists.iter().any(|(p, _)| p == ff) {
        let text = quiet_cmd(ff).args(["-hide_banner", "-encoders"]).output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        lists.push((ff.to_path_buf(), text));
    }
    lists.iter().any(|(p, text)| p == ff && text.split_whitespace().any(|w| w == name))
}

/// "ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright ..." -> (4, 4). Builds named after a commit or a day
/// have no number and are taken for new ones.
fn release_number(text: &str) -> Option<(u32, u32)> {
    let word = text.split_whitespace().nth(2)?.trim_start_matches('n');
    let mut parts = word.split(|c: char| !c.is_ascii_digit());
    let (major, minor) = (parts.next()?.parse().ok()?, parts.next().and_then(|p| p.parse().ok()).unwrap_or(0));
    (major < 100 && word.contains('.')).then_some((major, minor))
}

/// On Linux the app uses the FFmpeg of the system, and Ubuntu 22.04 still ships 4.4. The option for frame
/// timing got its present name in 5.1.
pub fn frame_timing_option(ff: &Path) -> &'static str {
    static KNOWN: Mutex<Vec<(PathBuf, bool)>> = Mutex::new(Vec::new());
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    if !known.iter().any(|(p, _)| p == ff) {
        let text = quiet_cmd(ff).arg("-version").output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        known.push((ff.to_path_buf(), release_number(&text).is_some_and(|v| v < (5, 1))));
    }
    if known.iter().any(|(p, old)| p == ff && *old) { "-vsync" } else { "-fps_mode" }
}

/// The FFmpeg build this app installs has no SVT-AV1. Turns such arguments into libaom ones, which it
/// does have. Returns whether anything changed.
pub fn use_available_av1(ff: &Path, args: &mut Vec<String>) -> bool {
    let Some(at) = args.iter().position(|a| a == "libsvtav1").filter(|_| !has_encoder(ff, "libsvtav1")) else { return false };
    aom_instead_of_svt(args, at);
    true
}

fn aom_instead_of_svt(args: &mut Vec<String>, at: usize) {
    args[at] = "libaom-av1".into();
    if let Some(p) = args.iter().position(|a| a == "-preset") {
        // SVT counts 0..13, libaom 0..6, both from slow to fast.
        let speed = args[p + 1].parse::<u8>().unwrap_or(6).min(6);
        args.splice(p..p + 2, ["-cpu-used".into(), speed.to_string(), "-row-mt".into(), "1".into(), "-tiles".into(), "2x1".into()]);
    }
    let mut more = Vec::new();
    if args.iter().any(|a| a == "-crf") && !args.iter().any(|a| a == "-b:v") {
        // Constant quality, or quality up to a cap. libaom refuses a cap without a bitrate.
        let cap = args.iter().position(|a| a == "-maxrate").map_or("0".into(), |m| args[m + 1].clone());
        more.extend(["-b:v".into(), cap]);
    }
    // Left alone it writes one keyframe in two minutes, and seeking crawls.
    if !args.iter().any(|a| a == "-g") { more.extend(["-g".into(), "240".into()]); }
    args.splice(at + 1..at + 1, more);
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
    if meta.len() == 0 { return Err(EMPTY.into()); }
    let ext = real_ext(&p);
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
        beat: 0.0,
        vcodec: String::new(),
        acodec: String::new(),
        hdr: false,
        color_space: String::new(),
        color_primaries: String::new(),
        color_transfer: String::new(),
        pixel_aspect: String::new(),
        picture_end: 0.0,
        has_video: false,
        has_audio: false,
        audio_tracks: Vec::new(),
        sub_tracks: Vec::new(),
        chapters: 0,
        image_compressible: IMG_COMPRESSIBLE_EXTS.contains(&ext.as_str()),
    };

    if kind == "image" {
        (info.width, info.height) = crate::imaging::photo_size(&p).map_err(|_| problem_with(&p))?;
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

    let val = Some(&output.stdout).filter(|_| output.status.success())
        .and_then(|raw| serde_json::from_slice::<Value>(raw).ok()).ok_or_else(|| problem_with(&p))?;

    // Kinds of pictures the app does not know, but FFmpeg does. As videos of no length they would only confuse.
    let format = val.pointer("/format/format_name").and_then(Value::as_str).unwrap_or("");
    if format.ends_with("_pipe") || format == "image2" { return Err(UNKNOWN.into()); }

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
                    // FFmpeg turns phone videos upright before anything else sees them. This is that size.
                    let turn = s.get("side_data_list").and_then(Value::as_array).into_iter().flatten()
                        .find_map(|d| d.get("rotation").and_then(Value::as_f64)).unwrap_or(0.0);
                    let sideways = (turn / 90.0).round() as i64 % 2 != 0;
                    if sideways { std::mem::swap(&mut info.width, &mut info.height); }
                    let aspect = s.get("sample_aspect_ratio").and_then(Value::as_str).unwrap_or("").replace(':', "/");
                    // Turned videos often say something like 23895/23897. That is square.
                    if (parse_ratio(&aspect) - 1.0).abs() > 0.01 && parse_ratio(&aspect) > 0.0 {
                        info.pixel_aspect = match aspect.split_once('/') {
                            Some((a, b)) if sideways => format!("{b}/{a}"),
                            _ => aspect,
                        };
                    }
                    let number = |v: &Value, key: &str| v.pointer(key).and_then(Value::as_str).and_then(|t| t.parse::<f64>().ok());
                    let length = number(s, "/duration").or_else(|| s.pointer("/tags/DURATION").and_then(Value::as_str).and_then(clock_seconds));
                    if let Some(length) = length {
                        let start = number(s, "/start_time").unwrap_or(0.0) - number(&val, "/format/start_time").unwrap_or(0.0);
                        info.picture_end = start.max(0.0) + length;
                    }
                    let color = |key: &str| match s.get(key).and_then(Value::as_str) {
                        Some(v) if !matches!(v, "unknown" | "reserved") => v.to_string(),
                        _ => String::new(),
                    };
                    info.color_space = color("color_space");
                    info.color_primaries = color("color_primaries");
                    info.color_transfer = color("color_transfer");
                    info.hdr = matches!(info.color_transfer.as_str(), "smpte2084" | "arib-std-b67");
                    let avg = s.get("avg_frame_rate").and_then(Value::as_str).unwrap_or("0/1");
                    let raw = if avg == "0/0" || avg == "0/1" {
                        s.get("r_frame_rate").and_then(Value::as_str).unwrap_or("0/1")
                    } else {
                        avg
                    };
                    info.fps = parse_ratio(raw);
                    let beat = parse_ratio(s.get("r_frame_rate").and_then(Value::as_str).unwrap_or(""));
                    let fields = matches!(s.get("field_order").and_then(Value::as_str), Some("tt" | "bb" | "tb" | "bt"));
                    if (beat / info.fps.max(0.01) - 1.0).abs() > 0.01 {
                        // Interlaced video counts its half pictures. Others say 90000 and mean "whenever".
                        info.beat = if beat > info.fps && beat <= 120.0 && !fields { beat } else { info.fps };
                    }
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
    // What is in it counts, not what it is called: an .mp4 can be sound only.
    info.kind = match (info.has_video && info.width > 0, info.has_audio) {
        (true, _) => "video".into(),
        (false, true) => "audio".into(),
        _ => return Err(problem_with(&p)),
    };

    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(width: u32, height: u32, color_space: &str) -> MediaInfo {
        MediaInfo {
            path: String::new(), name: String::new(), ext: String::new(), kind: "video".into(),
            size_bytes: 0, duration: 1.0, width, height, fps: 30.0, beat: 0.0, vcodec: String::new(), acodec: String::new(),
            hdr: false, color_space: color_space.into(), color_primaries: String::new(), color_transfer: String::new(),
            pixel_aspect: String::new(), picture_end: 0.0, has_video: true, has_audio: false, audio_tracks: Vec::new(), sub_tracks: Vec::new(), chapters: 0,
            image_compressible: false,
        }
    }

    #[test]
    fn files_are_known_by_what_is_in_them() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, start: &[u8]| {
            let path = dir.path().join(name);
            fs::write(&path, [start, &[0; 700]].concat()).unwrap();
            real_ext(&path)
        };
        let mkv = |kind: &str| [b"\x1a\x45\xdf\xa3\x01\0\0\0\0\0\0\x1f\x42\x82\x84", kind.as_bytes()].concat();
        for (name, start, want) in [
            ("a.png", &b"\xff\xd8\xff\xe0"[..], "jpg"), ("a.jpeg", b"\xff\xd8\xff\xe0", "jpeg"), ("no ending", b"\x89PNG\r\n\x1a\n", "png"),
            ("a.jpg", b"RIFF\0\0\0\0WEBPVP8 ", "webp"), ("a.mp3", b"RIFF\0\0\0\0WAVEfmt ", "wav"), ("a.wav", b"ID3\x04", "mp3"),
            ("a.jpg", b"\0\0\0\x18ftypheic\0\0\0\0mif1heic", "heic"), ("a.heif", b"\0\0\0\x18ftypheic\0\0\0\0mif1heic", "heif"),
            ("a.avi", b"\0\0\0\x20ftypisom", "mp4"), ("a.mov", b"\0\0\0\x20ftypisom", "mov"), ("a.mp3", b"\0\0\0\x20ftypM4A ", "m4a"),
            ("a.mp4", &mkv("matroska"), "mkv"), ("a.webm", &mkv("matroska"), "mkv"), ("a.mkv", &mkv("webm"), "mkv"), ("a.mp4", &mkv("webm"), "webm"),
            ("a.wma", b"\x30\x26\xb2\x75\x8e\x66\xcf\x11", "wma"), ("a.ogg", b"OggS", "ogg"), ("a.mp3", b"fLaC", "flac"),
            ("a.tga", b"\0\0\x02\0\0", "tga"), ("a.txt", b"hello", "txt"), ("a.jpg", b"hello", "jpg"), ("a.mp4", b"", "mp4"),
        ] { assert_eq!(file(name, start), want, "{name} {start:?}"); }
    }

    #[test]
    fn unusable_files_say_why() {
        let dir = tempfile::tempdir().unwrap();
        let why = |name: &str, content: &[u8]| {
            let path = dir.path().join(name);
            fs::write(&path, content).unwrap();
            probe_media(path.to_str().unwrap(), "").map(|i| i.kind).unwrap_or_else(|e| e.split(':').next().unwrap().to_string())
        };
        assert_eq!(why("a.mp4", b""), "FILE_EMPTY");
        assert_eq!(why("a.jpg", b"only text"), "FILE_UNKNOWN");
        assert_eq!(why("a.png", b"\x89PNG\r\n\x1a\nand then nothing"), "FILE_BROKEN");
        assert_eq!(why("a.heic", &fs::read("testdata/phone.heic").unwrap()[..300]), "FILE_BROKEN");
    }

    #[test]
    fn odd_sizes_uneven_rates_and_hdr_are_put_in_order_first() {
        let mut fine = info(1920, 1080, "bt709");
        assert_eq!((fine.make_plain(), fine.make_steady()), (String::new(), String::new()));
        let mut odd = MediaInfo { beat: 60000.0 / 1001.0, ..info(1921, 1081, "bt709") };
        assert_eq!((odd.make_steady(), odd.make_plain()), ("fps=60000/1001,".into(), "crop=1920:1080:0:0,".into()));
        assert_eq!((odd.width, odd.height, odd.fps.round()), (1920, 1080, 60.0));
        let mut hdr = MediaInfo { hdr: true, color_transfer: "smpte2084".into(), ..info(3840, 2160, "bt2020nc") };
        let filters = hdr.make_plain();
        assert!(filters.contains("lut3d") && filters.ends_with(','));
        assert!(!hdr.hdr && hdr.to_frames_opts(false).starts_with("in_color_matrix=bt709"));
    }

    #[test]
    fn nothing_is_lost_on_the_way_into_another_file_type() {
        let track = |index: usize, codec: &str| TrackInfo { index, codec: codec.into(), lang: String::new(), title: String::new(), channels: 0 };
        let film = MediaInfo { sub_tracks: vec![track(0, "hdmv_pgs_subtitle"), track(1, "subrip"), track(2, "ass")], ..info(1920, 1080, "") };
        assert_eq!(film.keep_tracks("mp4").join(" "), "-map 0:V:0? -map 0:a? -map 0:s:1 -map 0:s:2 -c:s mov_text");
        assert_eq!(film.keep_tracks("mkv").join(" "), "-map 0:V:0? -map 0:a? -map 0:s? -map 0:t? -c:s copy");
        assert_eq!(film.keep_tracks("ts").join(" "), "-map 0:V:0? -map 0:a?");
    }

    #[test]
    fn ffmpeg_release_numbers() {
        assert_eq!(release_number("ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021"), Some((4, 4)));
        assert_eq!(release_number("ffmpeg version 8.0.1-essentials_build-www.gyan.dev Copyright"), Some((8, 0)));
        assert_eq!(release_number("ffmpeg version n7.1 Copyright"), Some((7, 1)));
        assert_eq!(release_number("ffmpeg version 5.1.6-0+deb12u1 Copyright"), Some((5, 1)));
        for new in ["ffmpeg version N-118193-g5f38c82 Copyright", "ffmpeg version 2026-11-02-git-1234567 Copyright", ""] {
            assert_eq!(release_number(new), None);
        }
    }

    #[test]
    fn sound_is_copied_only_when_mp4_takes_it() {
        let with = |codecs: &[&str]| {
            let track = |c: &&str| TrackInfo { index: 0, codec: c.to_string(), lang: String::new(), title: String::new(), channels: 2 };
            MediaInfo { audio_tracks: codecs.iter().map(track).collect(), ..info(1920, 1080, "") }.mp4_audio().join(" ")
        };
        for ok in [&["aac"][..], &["ac3", "dts"], &[]] { assert_eq!(with(ok), "-c:a copy"); }
        for no in [&["truehd"][..], &["wmav2"], &["pcm_s24le"], &["aac", "truehd"]] { assert_eq!(with(no), "-c:a aac -b:a 320k"); }
    }

    #[test]
    fn clock_text_becomes_seconds() {
        assert_eq!(clock_seconds("00:01:02.500000000"), Some(62.5));
        assert_eq!(clock_seconds("7.25"), Some(7.25));
        assert_eq!(clock_seconds("N/A"), None);
    }

    #[test]
    fn av1_arguments_fit_libaom() {
        let mut a: Vec<String> = "-i a -c:v libsvtav1 -crf 31 -preset 10 -c:a aac o.mp4".split(' ').map(String::from).collect();
        aom_instead_of_svt(&mut a, 3);
        assert_eq!(a.join(" "), "-i a -c:v libaom-av1 -b:v 0 -g 240 -crf 31 -cpu-used 6 -row-mt 1 -tiles 2x1 -c:a aac o.mp4");
        let mut a: Vec<String> = "-c:v libsvtav1 -preset 4 -b:v 900k o.mp4".split(' ').map(String::from).collect();
        aom_instead_of_svt(&mut a, 1);
        assert_eq!(a.join(" "), "-c:v libaom-av1 -g 240 -cpu-used 4 -row-mt 1 -tiles 2x1 -b:v 900k o.mp4");
        let mut a: Vec<String> = "-c:v libsvtav1 -crf 30 -maxrate 2000k -bufsize 4000k -g 60 o.mp4".split(' ').map(String::from).collect();
        aom_instead_of_svt(&mut a, 1);
        assert_eq!(a.join(" "), "-c:v libaom-av1 -b:v 2000k -crf 30 -maxrate 2000k -bufsize 4000k -g 60 o.mp4");
    }

    /// Phone videos are stored lying down with a note to turn them, DVDs with pixels that are not square.
    #[test]
    #[ignore = "requires FFmpeg"]
    fn probe_reports_the_picture_as_it_is_shown() {
        let ff = find_ffmpeg("").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (flat, turned) = (dir.path().join("a.mp4"), dir.path().join("b.mp4"));
        let run = |args: &[&str], out: &Path| assert!(quiet_cmd(&ff).args(["-y", "-v", "error"]).args(args).arg(out).status().unwrap().success());
        run(&["-f", "lavfi", "-i", "testsrc2=s=640x360:d=0.2,setsar=4/3"], &flat);
        run(&["-display_rotation", "90", "-i", flat.to_str().unwrap(), "-c", "copy"], &turned);
        let get = |p: &Path| { let m = probe_media(p.to_str().unwrap(), "").unwrap(); (m.width, m.height, m.pixel_aspect) };
        assert_eq!(get(&flat), (640, 360, "4/3".into()));
        assert_eq!(get(&turned), (360, 640, "3/4".into()));
        let frames = quiet_cmd(&ff).args(["-v", "error", "-i", turned.to_str().unwrap(), "-frames:v", "1", "-vf", "showinfo", "-f", "null", "-"])
            .args(["-loglevel", "info"]).output().unwrap();
        assert!(String::from_utf8_lossy(&frames.stderr).contains("s:360x640"));
    }

    #[test]
    fn colour_matrix_follows_tag_then_size() {
        assert_eq!(info(1920, 1080, "").yuv_matrix().1, "bt709");
        assert_eq!(info(720, 1280, "").yuv_matrix().1, "bt709");
        assert_eq!(info(720, 576, "").yuv_matrix().1, "smpte170m");
        assert_eq!(info(1920, 1080, "smpte170m").yuv_matrix().1, "smpte170m");
        assert_eq!(info(640, 360, "bt709").yuv_matrix().1, "bt709");
        assert_eq!(info(3840, 2160, "bt2020nc").yuv_matrix(), ("bt2020", "bt2020nc"));
        assert!(info(720, 576, "").from_frames_opts(false).ends_with(",setparams=colorspace=smpte170m"));
        assert!(info(1280, 720, "").from_frames_opts(false).ends_with("colorspace=bt709:color_primaries=bt709:color_trc=bt709"));
    }

    /// First pixel (Y, U, V) and the colour tag of a video after one trip through frames.
    fn round_trip(ff: &Path, dir: &Path, source_tag: &str, size: &str, jpeg: bool) -> ([i32; 3], [i32; 3], MediaInfo) {
        let run = |args: &[&str]| {
            let out = quiet_cmd(ff).args(["-y", "-v", "error"]).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            out.stdout
        };
        let src = dir.join("src.mkv");
        let mid = dir.join(if jpeg { "f.jpg" } else { "f.png" });
        let dst = dir.join("dst.mp4");
        let (src_s, mid_s, dst_s) = (clean_win_path(&src), clean_win_path(&mid), clean_win_path(&dst));
        let vf = format!("scale=out_color_matrix={}:out_range=tv,format=yuv420p", info(0, 0, source_tag).yuv_matrix().0);
        run(&["-f", "lavfi", "-i", &format!("color=c=0xD02020:s={size}:r=30"), "-frames:v", "2", "-vf", &vf,
            "-colorspace", source_tag, "-c:v", "libx264", "-crf", "1", &src_s]);
        let info = probe_media(&src_s, "").unwrap();
        run(&["-i", &src_s, "-vf", &format!("scale={}", info.to_frames_opts(jpeg)), "-frames:v", "1", "-qscale:v", "2", "-update", "1", &mid_s]);
        let mut enc: Vec<String> = ["-i", &mid_s, "-vf"].map(String::from).to_vec();
        enc.push(format!("scale={}", info.from_frames_opts(jpeg)));
        enc.extend(["-c:v", "libx264", "-crf", "1", "-pix_fmt", "yuv420p"].map(String::from));
        enc.push(dst_s.clone());
        run(&enc.iter().map(String::as_str).collect::<Vec<_>>());
        let px = |file: &str| {
            let raw = run(&["-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"]);
            let n = raw.len() * 2 / 3;
            [raw[0] as i32, raw[n] as i32, raw[n + n / 4] as i32]
        };
        (px(&src_s), px(&dst_s), probe_media(&dst_s, "").unwrap())
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn colours_survive_the_trip_through_frames() {
        let ff = find_ffmpeg("").unwrap();
        let dir = tempfile::tempdir().unwrap();
        for (tag, size) in [("bt709", "1280x720"), ("smpte170m", "640x480"), ("bt2020nc", "1280x720")] {
            for jpeg in [true, false] {
                let (before, after, out) = round_trip(&ff, dir.path(), tag, size, jpeg);
                println!("{tag} jpeg={jpeg} {before:?} -> {after:?} tag={}", out.color_space);
                assert_eq!(out.color_space, tag);
                if tag == "bt709" { assert_eq!((out.color_primaries.as_str(), out.color_transfer.as_str()), (tag, tag)); }
                for (a, b) in before.iter().zip(after) { assert!((a - b).abs() <= 2, "{tag} jpeg={jpeg} {before:?} {after:?}"); }
            }
        }
    }
}
