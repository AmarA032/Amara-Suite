//! HandBrake-grade 6-tab Advanced Encoding Engine (`amara/encode.py` exact 1:1 Rust port).
//! Powers both **Converter** (`Advanced`) and **Compressor** (`Advanced`):
//! Video · Picture · Filters · Audio · Subtitles · Other + 12 built-in presets + live FFmpeg CLI preview
//! + 2-pass / Target MB bitrate calculation + auto `cropdetect` + NVENC H.264 4096px GPU guard.

use crate::compress::unique_output_path;
use crate::ffmpeg::{clean_win_path, find_ffmpeg, probe_media, quiet_cmd, use_available_av1, MediaInfo};
use crate::media_jobs::{emit_log, run_ffmpeg_progress, MediaJobResult};
use crate::reframe::escape_filter_path;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;

const SPEEDS: &[&str] = &[
    "ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow",
];
const NV_PRESETS: &[&str] = &["p1", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p7"];
const SVT_PRESETS: &[u8] = &[12, 11, 10, 9, 8, 6, 5, 4, 3];
const VPX_CPU: &[u8] = &[5, 5, 5, 4, 3, 2, 1, 1, 0];
const AMF_Q: &[&str] = &[
    "speed", "speed", "speed", "balanced", "balanced", "balanced", "quality", "quality", "quality",
];
const PRORES_NAMES: &[&str] = &["PROXY", "LT", "STANDARD", "HQ", "4444"];
const MP4_AUDIO_OK: &[&str] = &["aac", "mp3", "ac3", "eac3", "alac", "opus", "flac"];
const X264_TUNES: &[&str] = &["film", "animation", "grain", "stillimage", "fastdecode"];
const X265_TUNES: &[&str] = &["animation", "grain", "fastdecode"];
const TEXT_SUB_CODECS: &[&str] = &["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text", "utf8"];

fn speed_idx(sp: &str) -> usize {
    SPEEDS.iter().position(|&x| x == sp).unwrap_or(5)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct EncodeOptions {
    // Video tab
    pub container: String,      // mp4 | mkv | mov | webm
    pub vcodec: String,         // h264 | hevc | av1 | vp9 | prores | copy
    pub encoder: String,        // auto | cpu | nvenc | amf | qsv
    pub speed: String,          // ultrafast..veryslow
    pub tune: String,           // "" | film | animation | grain | stillimage | fastdecode
    pub profile: String,        // auto | baseline | main | high
    pub bitdepth: u8,           // 8 | 10
    pub prores_profile: u8,     // 0..=4
    pub rc: String,             // crf | abr | 2pass | size
    pub crf: u32,
    pub bitrate: u32,           // kbps
    pub target_mb: f64,
    pub maxrate: u32,           // kbps (0 = off)
    pub keyint: f64,            // seconds (0 = auto)
    pub fps: f64,               // 0 = same
    pub fps_mode: String,       // cfr | vfr
    // Picture tab
    pub res: i32,               // 0 = same, -1 = custom, else height (240..4320)
    pub width: u32,
    pub height: u32,
    pub pad: bool,
    pub no_upscale: bool,
    pub crop: String,           // none | auto | custom
    pub crop_l: u32,
    pub crop_r: u32,
    pub crop_t: u32,
    pub crop_b: u32,
    pub rotate: u16,            // 0 | 90 | 180 | 270
    pub hflip: bool,
    pub vflip: bool,
    // Filters tab
    pub deinterlace: String,    // off | yadif | bwdif
    pub denoise: String,        // off | light | medium | strong
    pub sharpen: String,        // off | light | medium
    pub brightness: i32,        // -50..=50
    pub contrast: i32,          // -50..=50
    pub saturation: i32,        // -100..=100
    pub tonemap: bool,
    // Audio tab
    pub audio_keep: Option<Vec<usize>>, // None = keep all tracks
    pub acodec: String,         // aac | opus | mp3 | flac | ac3 | pcm | copy
    pub abitrate: u32,          // 64..=640
    pub channels: u32,          // 0 | 1 | 2 | 6
    pub samplerate: u32,        // 0 | 44100 | 48000
    // Subtitles tab
    pub subs_keep: Option<Vec<usize>>, // None = keep all tracks
    pub sub_mode: String,       // soft | burn
    pub ext_subs: String,
    // Other tab
    pub metadata: bool,
    pub chapters: bool,
    pub faststart: bool,
    pub extra: String,
}

impl Default for EncodeOptions {
    fn default() -> Self {
        Self {
            container: "mp4".into(),
            vcodec: "h264".into(),
            encoder: "auto".into(),
            speed: "medium".into(),
            tune: String::new(),
            profile: "auto".into(),
            bitdepth: 8,
            prores_profile: 3,
            rc: "crf".into(),
            crf: 23,
            bitrate: 6000,
            target_mb: 50.0,
            maxrate: 0,
            keyint: 0.0,
            fps: 0.0,
            fps_mode: "cfr".into(),
            res: 0,
            width: 0,
            height: 0,
            pad: false,
            no_upscale: true,
            crop: "none".into(),
            crop_l: 0,
            crop_r: 0,
            crop_t: 0,
            crop_b: 0,
            rotate: 0,
            hflip: false,
            vflip: false,
            deinterlace: "off".into(),
            denoise: "off".into(),
            sharpen: "off".into(),
            brightness: 0,
            contrast: 0,
            saturation: 0,
            tonemap: false,
            audio_keep: None,
            acodec: "aac".into(),
            abitrate: 192,
            channels: 0,
            samplerate: 0,
            subs_keep: None,
            sub_mode: "soft".into(),
            ext_subs: String::new(),
            metadata: true,
            chapters: true,
            faststart: true,
            extra: String::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct AdvancedEncodeRequest {
    pub job_id: String,
    pub tool: String, // "convert" | "compress"
    pub path: String,
    pub opts: EncodeOptions,
}

#[derive(Debug, Clone, Serialize)]
pub struct EncodePreviewResult {
    pub command: String,
    pub encoder_label: String,
    pub notes: Vec<String>,
}

/// Safe shell-style token splitter (quotes respected, no command execution!).
pub fn split_extra_flags(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in text.trim().chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => cur.push(ch),
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch.is_whitespace() => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            None => cur.push(ch),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_text_sub(codec: &str) -> bool {
    let c = codec.to_ascii_lowercase();
    TEXT_SUB_CODECS.iter().any(|&t| c == t)
}

const AUDIO_CONTAINERS: &[&str] = &["mp3", "ogg", "opus", "m4a", "wav", "flac", "aiff", "wma", "ac3"];

pub fn is_audio_container(c: &str) -> bool {
    AUDIO_CONTAINERS.contains(&c)
}

pub fn normalize_options(raw: &EncodeOptions, info: Option<&MediaInfo>) -> (EncodeOptions, Vec<String>) {
    let mut o = raw.clone();
    let mut notes = Vec::new();

    if is_audio_container(&o.container) {
        o.vcodec = "none".into();
        match o.container.as_str() {
            "mp3" => o.acodec = "mp3".into(),
            "ogg" => {
                if !matches!(o.acodec.as_str(), "vorbis" | "opus" | "flac") {
                    o.acodec = "vorbis".into();
                }
            }
            "opus" => o.acodec = "opus".into(),
            "m4a" => {
                if !matches!(o.acodec.as_str(), "aac" | "alac") {
                    o.acodec = "aac".into();
                }
            }
            "wav" | "aiff" => o.acodec = "pcm".into(),
            "flac" => o.acodec = "flac".into(),
            "wma" => o.acodec = "wmav2".into(),
            "ac3" => o.acodec = "ac3".into(),
            _ => {}
        }
    } else if o.vcodec == "none" {
        o.container = match o.acodec.as_str() {
            "mp3" => "mp3",
            "vorbis" => "ogg",
            "opus" => "opus",
            "flac" => "flac",
            "pcm" => "wav",
            "wmav2" => "wma",
            "ac3" => "ac3",
            _ => "m4a",
        }
        .into();
    }

    if o.vcodec == "none" {
        o.res = 0; o.width = 0; o.height = 0; o.fps = 0.0; o.rotate = 0;
        o.brightness = 0; o.contrast = 0; o.saturation = 0;
        o.crop = "none".into(); o.hflip = false; o.vflip = false; o.tonemap = false;
        o.deinterlace = "off".into(); o.denoise = "off".into(); o.sharpen = "off".into();
        o.rc = "crf".into();
        o.sub_mode = "soft".into();
        return (o, notes);
    }

    if matches!(o.vcodec.as_str(), "prores" | "dnxhr") && !matches!(o.container.as_str(), "mov" | "mkv") {
        let lbl = if o.vcodec == "dnxhr" { "DNxHR" } else { "ProRes" };
        o.container = "mov".into();
        notes.push(format!("{lbl} requires MOV/MKV — switched container to MOV."));
    }
    if o.container == "webm" && !matches!(o.vcodec.as_str(), "vp9" | "av1") {
        o.container = "mkv".into();
        notes.push("WebM only accepts VP9/AV1 — switched container to MKV.".into());
    }
    if o.container == "avi" && matches!(o.vcodec.as_str(), "av1" | "vp9" | "prores" | "dnxhr") {
        o.vcodec = "h264".into();
        notes.push("AVI works best with H.264/MPEG-4 — switched video codec to H.264.".into());
    }
    if o.vcodec == "copy" {
        o.res = 0; o.width = 0; o.height = 0; o.fps = 0.0; o.rotate = 0;
        o.brightness = 0; o.contrast = 0; o.saturation = 0;
        o.crop = "none".into(); o.hflip = false; o.vflip = false; o.tonemap = false;
        o.deinterlace = "off".into(); o.denoise = "off".into(); o.sharpen = "off".into();
        o.rc = "crf".into();
        if o.sub_mode == "burn" {
            o.sub_mode = "soft".into();
        }
    }
    if matches!(o.acodec.as_str(), "pcm" | "vorbis" | "wmav2") && matches!(o.container.as_str(), "mp4" | "webm") {
        o.acodec = if o.container == "webm" { "opus".into() } else { "aac".into() };
    }
    if o.container == "webm" && !matches!(o.acodec.as_str(), "opus" | "vorbis") {
        o.acodec = "opus".into();
    }
    if let Some(inf) = info {
        if o.tonemap && !inf.hdr {
            o.tonemap = false;
        }
        // Eight bits are too few for HDR, the picture would come out gray.
        let ten = o.bitdepth == 10 && !matches!(o.vcodec.as_str(), "h264" | "mpeg4" | "dnxhr") || matches!(o.vcodec.as_str(), "copy" | "none" | "prores");
        if inf.hdr && !ten && !o.tonemap {
            o.tonemap = true;
            notes.push("HDR colors converted to SDR, because this format has 8 bits. Pick 10 bits to keep HDR.".into());
        }
        if o.acodec == "copy" && matches!(o.container.as_str(), "mp4" | "mov") {
            let bad = inf.audio_tracks.iter().any(|a| !MP4_AUDIO_OK.contains(&a.codec.to_ascii_lowercase().as_str()));
            if bad {
                o.acodec = "aac".into();
                notes.push("Audio stream not MP4-compatible for copy — re-encoding to AAC.".into());
            }
        }
        if o.rc == "size" && inf.duration <= 0.1 {
            o.rc = "crf".into();
        }
    }
    (o, notes)
}

fn estimate_out_size(o: &EncodeOptions, info: Option<&MediaInfo>) -> Option<(u32, u32)> {
    let inf = info?;
    if inf.width == 0 || inf.height == 0 {
        return None;
    }
    let mut w = inf.width as i64;
    let mut h = inf.height as i64;
    if o.crop == "custom" {
        w -= (o.crop_l + o.crop_r) as i64;
        h -= (o.crop_t + o.crop_b) as i64;
    }
    let rot = o.rotate % 360;
    if rot == 90 || rot == 270 {
        std::mem::swap(&mut w, &mut h);
    }
    if o.res == -1 && (o.width > 0 || o.height > 0) {
        if o.width > 0 && o.height > 0 {
            w = o.width as i64; h = o.height as i64;
        } else if o.width > 0 {
            h = ((h as f64 * o.width as f64) / w.max(1) as f64).round() as i64;
            w = o.width as i64;
        } else {
            w = ((w as f64 * o.height as f64) / h.max(1) as f64).round() as i64;
            h = o.height as i64;
        }
    } else if o.res > 0 {
        let src_h = if rot == 90 || rot == 270 { inf.width } else { inf.height } as i32;
        if !(o.no_upscale && src_h > 0 && src_h <= o.res) {
            w = ((w as f64 * o.res as f64) / h.max(1) as f64).round() as i64;
            h = o.res as i64;
        }
    }
    Some((w.max(2) as u32, h.max(2) as u32))
}

fn pick_video_encoder(
    o: &EncodeOptions,
    available_hw: Option<&str>,
    out_sz: Option<(u32, u32)>,
    notes: &mut Vec<String>,
) -> (String, String) {
    match o.vcodec.as_str() {
        "none" => ("none".into(), format!("Audio only ({})", o.container.to_uppercase())),
        "copy" => ("copy".into(), "Stream copy".into()),
        "prores" => {
            let p = (o.prores_profile as usize).min(4);
            ("prores_ks".into(), format!("ProRes {}", PRORES_NAMES[p]))
        }
        "dnxhr" => ("dnxhd".into(), "Avid DNxHR HQ".into()),
        "mpeg4" => ("mpeg4".into(), "MPEG-4 (AVI)".into()),
        "vp9" => ("libvpx-vp9".into(), "VP9 (CPU)".into()),
        "av1" => ("libsvtav1".into(), "SVT-AV1 (CPU)".into()),
        vc @ ("h264" | "hevc") => {
            let mode = o.encoder.as_str();
            let too_wide_h264 = vc == "h264" && out_sz.map(|(w, h)| w > 4096 || h > 4096).unwrap_or(false);
            let want_hw = match mode {
                "cpu" => None,
                "nvenc" => Some(format!("{vc}_nvenc")),
                "amf" => Some(format!("{vc}_amf")),
                "qsv" => Some(format!("{vc}_qsv")),
                _ => available_hw.map(|hw| {
                    if hw.ends_with("_nvenc") { format!("{vc}_nvenc") }
                    else if hw.ends_with("_amf") { format!("{vc}_amf") }
                    else if hw.ends_with("_qsv") { format!("{vc}_qsv") }
                    else { hw.to_string() }
                }),
            };
            if let Some(hw) = want_hw {
                if too_wide_h264 && hw.ends_with("_nvenc") {
                    notes.push("NVENC H.264 supports up to 4096 px — falling back to libx264 (tip: use HEVC for 8K).".into());
                } else {
                    let lbl = if hw.ends_with("_nvenc") { format!("{} NVENC", vc.to_uppercase()) }
                        else if hw.ends_with("_amf") { format!("{} AMF", vc.to_uppercase()) }
                        else { format!("{} QSV", vc.to_uppercase()) };
                    return (hw, lbl);
                }
            }
            if vc == "hevc" { ("libx265".into(), "x265 (CPU)".into()) } else { ("libx264".into(), "x264 (CPU)".into()) }
        }
        _ => ("libx264".into(), "x264 (CPU)".into()),
    }
}

fn build_vcodec_args(enc: &str, o: &EncodeOptions, kbps: Option<u32>) -> Vec<String> {
    let mut a = vec!["-c:v".into(), enc.to_string()];
    if enc == "copy" {
        return a;
    }
    let si = speed_idx(&o.speed);
    let sp = SPEEDS[si];
    let ten = o.bitdepth == 10;
    let crf_s = o.crf.to_string();
    let mut pix = if ten { "yuv420p10le" } else { "yuv420p" };

    if enc == "libx264" {
        a.extend(["-preset".into(), sp.into()]);
        if X264_TUNES.contains(&o.tune.as_str()) {
            a.extend(["-tune".into(), o.tune.clone()]);
        }
        if ten {
            a.extend(["-profile:v".into(), "high10".into()]);
        } else if matches!(o.profile.as_str(), "baseline" | "main" | "high") {
            a.extend(["-profile:v".into(), o.profile.clone()]);
        }
    } else if enc == "libx265" {
        a.extend(["-preset".into(), sp.into(), "-tag:v".into(), "hvc1".into()]);
        if X265_TUNES.contains(&o.tune.as_str()) {
            a.extend(["-tune".into(), o.tune.clone()]);
        }
        if ten {
            a.extend(["-profile:v".into(), "main10".into()]);
        }
    } else if enc.ends_with("_nvenc") {
        a.extend(["-preset".into(), NV_PRESETS[si].into(), "-tune".into(), "hq".into()]);
        if enc.starts_with("hevc") {
            a.extend(["-tag:v".into(), "hvc1".into()]);
            pix = if ten { "p010le" } else { "yuv420p" };
        } else {
            pix = "yuv420p";
            if matches!(o.profile.as_str(), "baseline" | "main" | "high") {
                a.extend(["-profile:v".into(), o.profile.clone()]);
            }
        }
    } else if enc.ends_with("_amf") {
        a.extend(["-quality".into(), AMF_Q[si].into()]);
        if enc.starts_with("hevc") {
            a.extend(["-tag:v".into(), "hvc1".into()]);
            pix = if ten { "p010le" } else { "yuv420p" };
        } else {
            pix = "yuv420p";
        }
    } else if enc.ends_with("_qsv") {
        let qsp = if matches!(sp, "ultrafast" | "superfast") { "veryfast" } else { sp };
        a.extend(["-preset".into(), qsp.into()]);
        pix = if ten && enc.starts_with("hevc") { "p010le" } else { "nv12" };
        if enc.starts_with("hevc") {
            a.extend(["-tag:v".into(), "hvc1".into()]);
        }
    } else if enc == "libsvtav1" {
        a.extend(["-preset".into(), SVT_PRESETS[si].to_string()]);
    } else if enc == "libvpx-vp9" {
        a.extend(["-deadline".into(), "good".into(), "-cpu-used".into(), VPX_CPU[si].to_string(), "-row-mt".into(), "1".into()]);
        if ten {
            a.extend(["-profile:v".into(), "2".into()]);
        }
    } else if enc == "prores_ks" {
        let prof = o.prores_profile % 5;
        a.extend(["-profile:v".into(), prof.to_string(), "-vendor".into(), "apl0".into()]);
        pix = if prof == 4 { "yuva444p10le" } else { "yuv422p10le" };
    } else if enc == "dnxhd" {
        a.extend(["-profile:v".into(), "dnxhr_hq".into()]);
        pix = "yuv422p";
    } else if enc == "mpeg4" {
        let qv = (((o.crf as i32) - 10).clamp(2, 24) / 2).clamp(2, 12);
        a.extend(["-q:v".into(), qv.to_string(), "-vtag".into(), "XVID".into()]);
        pix = "yuv420p";
    }

    if !matches!(enc, "prores_ks" | "dnxhd" | "mpeg4") {
        if o.rc == "crf" {
            if matches!(enc, "libx264" | "libx265" | "libsvtav1") {
                a.extend(["-crf".into(), crf_s]);
            } else if matches!(enc, "libvpx-vp9" | "libaom-av1") {
                a.extend(["-crf".into(), crf_s, "-b:v".into(), "0".into()]);
            } else if enc.ends_with("_nvenc") {
                a.extend(["-rc".into(), "vbr".into(), "-cq".into(), crf_s, "-b:v".into(), "0".into()]);
            } else if enc.ends_with("_amf") {
                a.extend(["-rc".into(), "cqp".into(), "-qp_i".into(), crf_s.clone(), "-qp_p".into(), crf_s]);
            } else if enc.ends_with("_qsv") {
                a.extend(["-global_quality".into(), crf_s]);
            }
        } else {
            let kb = kbps.unwrap_or(o.bitrate.max(100));
            a.extend(["-b:v".into(), format!("{kb}k")]);
            if enc.ends_with("_nvenc") {
                a.extend(["-rc".into(), "vbr".into()]);
                if matches!(o.rc.as_str(), "2pass" | "size") {
                    a.extend(["-multipass".into(), "fullres".into()]);
                }
            }
        }
        if o.maxrate > 0 {
            a.extend(["-maxrate".into(), format!("{}k", o.maxrate), "-bufsize".into(), format!("{}k", o.maxrate * 2)]);
        }
        if o.keyint > 0.0 {
            a.extend(["-force_key_frames".into(), format!("expr:gte(t,n_forced*{:.3})", o.keyint)]);
        }
        if enc == "libx265" {
            a.extend(["-x265-params".into(), "log-level=error".into()]);
        }
    }
    a.extend(["-pix_fmt".into(), pix.into()]);
    a
}

fn build_filters(o: &EncodeOptions, info: Option<&MediaInfo>, auto_crop: Option<&str>) -> Vec<String> {
    let mut vf = Vec::new();
    if matches!(o.deinterlace.as_str(), "yadif" | "bwdif") {
        vf.push(format!("{}=mode=send_frame", o.deinterlace));
    }
    if o.crop == "auto" {
        if let Some(c) = auto_crop {
            vf.push(c.to_string());
        }
    } else if o.crop == "custom" && (o.crop_l + o.crop_r + o.crop_t + o.crop_b) > 0 {
        vf.push(format!(
            "crop=iw-{}:ih-{}:{}:{}",
            o.crop_l + o.crop_r,
            o.crop_t + o.crop_b,
            o.crop_l,
            o.crop_t
        ));
    }
    match o.rotate % 360 {
        90 => vf.push("transpose=1".into()),
        180 => vf.push("hflip,vflip".into()),
        270 => vf.push("transpose=2".into()),
        _ => {}
    }
    if o.hflip { vf.push("hflip".into()); }
    if o.vflip { vf.push("vflip".into()); }
    if info.is_some_and(|i| i.width % 2 == 1 || i.height % 2 == 1) && o.vcodec != "copy" {
        vf.push("crop=trunc(iw/2)*2:trunc(ih/2)*2:0:0".into());
    }
    if let Some(hdr_filters) = info.filter(|_| o.tonemap).and_then(|i| crate::hdr::filters(&i.color_transfer).ok()) {
        vf.push(hdr_filters);
    }
    if o.res == -1 && (o.width > 0 || o.height > 0) {
        if o.pad && o.width > 0 && o.height > 0 {
            vf.push(format!(
                "scale={}:{}:force_original_aspect_ratio=decrease:flags=lanczos,pad={}:{}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1",
                o.width, o.height, o.width, o.height
            ));
        } else {
            let sw = if o.width > 0 { o.width.to_string() } else { "-2".into() };
            let sh = if o.height > 0 { o.height.to_string() } else { "-2".into() };
            vf.push(format!("scale={sw}:{sh}:flags=lanczos"));
        }
    } else if o.res > 0 {
        let rot = o.rotate % 360;
        let src_h = info.map(|i| if rot == 90 || rot == 270 { i.width } else { i.height } as i32).unwrap_or(0);
        if !(o.no_upscale && src_h > 0 && src_h <= o.res) {
            vf.push(format!("scale=-2:{}:flags=lanczos", o.res));
        }
    }
    if o.fps > 0.0 {
        vf.push(format!("fps={:.3}", o.fps).trim_end_matches('0').trim_end_matches('.').to_string());
    }
    match o.denoise.as_str() {
        "light" => vf.push("hqdn3d=2:1.5:3:2.25".into()),
        "medium" => vf.push("hqdn3d=4:3:6:4.5".into()),
        "strong" => vf.push("nlmeans=s=3:p=7:r=15".into()),
        _ => {}
    }
    match o.sharpen.as_str() {
        "light" => vf.push("unsharp=5:5:0.5:5:5:0.0".into()),
        "medium" => vf.push("unsharp=5:5:1.0:5:5:0.0".into()),
        _ => {}
    }
    if o.brightness != 0 || o.contrast != 0 || o.saturation != 0 {
        vf.push(format!(
            "eq=brightness={:.2}:contrast={:.2}:saturation={:.2}",
            o.brightness as f64 / 100.0,
            1.0 + o.contrast as f64 / 100.0,
            1.0 + o.saturation as f64 / 100.0
        ));
    }
    vf
}

fn detect_auto_crop(ff: &Path, src: &str, dur: f64) -> Option<String> {
    let ss = (dur * 0.25).min(60.0).max(0.0);
    let out = quiet_cmd(ff)
        .args([
            "-hide_banner", "-ss", &format!("{ss:.1}"), "-i", src,
            "-t", "2", "-vf", "cropdetect=24:2:0", "-f", "null",
            if cfg!(target_os = "windows") { "NUL" } else { "/dev/null" },
        ])
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    let mut last = None;
    for line in stderr.lines() {
        if let Some(pos) = line.rfind("crop=") {
            let tok = line[pos..].split_whitespace().next().unwrap_or("");
            if tok.starts_with("crop=") && tok.matches(':').count() == 3 {
                last = Some(tok.to_string());
            }
        }
    }
    last
}

pub fn build_encode_passes(
    src: &str,
    out: &str,
    raw: &EncodeOptions,
    info: Option<&MediaInfo>,
    available_hw: Option<&str>,
    auto_crop: Option<&str>,
    passlog: &str,
) -> Result<(Vec<Vec<String>>, String, Vec<String>), String> {
    let (o, mut notes) = normalize_options(raw, info);
    let out_sz = estimate_out_size(&o, info);
    let (enc, label) = pick_video_encoder(&o, available_hw, out_sz, &mut notes);

    // Keep audio tracks
    let kept_audio: Vec<usize> = if let Some(inf) = info {
        inf.audio_tracks
            .iter()
            .filter(|a| o.audio_keep.as_ref().map(|k| k.contains(&a.index)).unwrap_or(true))
            .map(|a| a.index)
            .collect()
    } else if o.audio_keep.as_ref().map(|k| k.is_empty()).unwrap_or(false) {
        Vec::new()
    } else {
        vec![0]
    };

    let kbps = if o.rc == "size" {
        let dur = info.map(|i| i.duration).unwrap_or(60.0).max(0.5);
        let per_a = match o.acodec.as_str() {
            "copy" => 192.0,
            "flac" | "pcm" => 1000.0,
            _ => o.abitrate as f64,
        };
        let ak = (kept_audio.len() as f64) * per_a;
        let vk = (o.target_mb.max(0.5) * 8192.0 * 0.96 / dur - ak).floor() as i64;
        if vk < 60 {
            return Err("Target file size is too small for this video duration and audio bitrate.".into());
        }
        Some(vk as u32)
    } else if matches!(o.rc.as_str(), "abr" | "2pass") {
        Some(o.bitrate.clamp(100, 200_000))
    } else {
        None
    };

    if o.vcodec == "none" {
        let mut p1 = vec!["-i".into(), src.to_string(), "-vn".into()];
        let ac_bin = match o.acodec.as_str() {
            "opus" => "libopus",
            "mp3" => "libmp3lame",
            "vorbis" => "libvorbis",
            "flac" => "flac",
            "alac" => "alac",
            "ac3" => "ac3",
            "wmav2" => "wmav2",
            "pcm" => if o.container == "aiff" { "pcm_s16be" } else { "pcm_s16le" },
            "copy" => "copy",
            _ => "aac",
        };
        p1.extend(["-c:a".into(), ac_bin.into()]);
        if matches!(o.acodec.as_str(), "aac" | "opus" | "mp3" | "vorbis" | "ac3" | "wmav2") {
            let br = if matches!(o.acodec.as_str(), "mp3" | "wmav2") {
                o.abitrate.min(320)
            } else {
                o.abitrate
            };
            p1.extend(["-b:a".into(), format!("{}k", br.clamp(32, 640))]);
        }
        if o.acodec != "copy" {
            if o.channels > 0 {
                p1.extend(["-ac".into(), o.channels.to_string()]);
            } else if matches!(o.acodec.as_str(), "mp3" | "wmav2") {
                p1.extend(["-ac".into(), "2".into()]);
            }
            if o.samplerate > 0 {
                p1.extend(["-ar".into(), o.samplerate.to_string()]);
            } else if o.acodec == "opus" {
                p1.extend(["-ar".into(), "48000".into()]);
            }
        }
        if !o.metadata {
            p1.extend(["-map_metadata:g".into(), "-1".into()]);
        }
        p1.extend(split_extra_flags(&o.extra));
        p1.push(out.to_string());
        return Ok((vec![p1], label, notes));
    }

    let mut inputs = vec!["-i".into(), src.to_string()];
    let ext_exists = !o.ext_subs.trim().is_empty() && Path::new(o.ext_subs.trim()).is_file();
    let ext_soft = o.sub_mode == "soft" && ext_exists;
    if ext_soft {
        inputs.extend(["-i".into(), o.ext_subs.trim().to_string()]);
    }

    let mut vf = build_filters(&o, info, auto_crop);
    let mut vfa = Vec::new();
    let mut vmap = vec!["-map".into(), "0:v:0".into()];

    if o.sub_mode == "burn" && enc != "copy" {
        if ext_exists {
            vf.push(format!("subtitles='{}'", escape_filter_path(o.ext_subs.trim())));
        } else if let Some(inf) = info {
            let first_sub = inf.sub_tracks.iter().find(|s| {
                o.subs_keep.as_ref().map(|k| k.contains(&s.index)).unwrap_or(true)
            });
            if let Some(sb) = first_sub {
                if is_text_sub(&sb.codec) {
                    vf.push(format!("subtitles='{}':si={}", escape_filter_path(src), sb.index));
                } else {
                    let chain = if vf.is_empty() { String::new() } else { format!(",{}", vf.join(",")) };
                    vfa = vec!["-filter_complex".into(), format!("[0:v:0][0:s:{}]overlay{chain}[vout]", sb.index)];
                    vmap = vec!["-map".into(), "[vout]".into()];
                    vf.clear();
                }
            }
        }
    }
    if vfa.is_empty() && !vf.is_empty() {
        vfa = vec!["-vf".into(), vf.join(",")];
    }
    if enc != "copy" && o.fps_mode == "vfr" && o.fps <= 0.0 {
        vfa.extend(["-fps_mode".into(), "passthrough".into()]);
    }

    let vargs = build_vcodec_args(&enc, &o, kbps);

    let mut maps = Vec::new();
    let mut aargs = Vec::new();
    if info.is_some() {
        for i in &kept_audio {
            maps.extend(["-map".into(), format!("0:a:{i}")]);
        }
    } else if !kept_audio.is_empty() {
        maps.extend(["-map".into(), "0:a?".into()]);
    }
    if !kept_audio.is_empty() {
        let ac_bin = match o.acodec.as_str() {
            "opus" => "libopus",
            "mp3" => "libmp3lame",
            "vorbis" => "libvorbis",
            "flac" => "flac",
            "alac" => "alac",
            "ac3" => "ac3",
            "wmav2" => "wmav2",
            "pcm" => "pcm_s16le",
            "copy" => "copy",
            _ => "aac",
        };
        aargs.extend(["-c:a".into(), ac_bin.into()]);
        if matches!(o.acodec.as_str(), "aac" | "opus" | "mp3" | "vorbis" | "ac3" | "wmav2") {
            let br = if matches!(o.acodec.as_str(), "mp3" | "wmav2") { o.abitrate.min(320) } else { o.abitrate };
            aargs.extend(["-b:a".into(), format!("{}k", br.clamp(32, 640))]);
        }
        if o.acodec != "copy" {
            if o.channels > 0 {
                aargs.extend(["-ac".into(), o.channels.to_string()]);
            } else if o.acodec == "mp3" {
                aargs.extend(["-ac".into(), "2".into()]);
            }
            if o.samplerate > 0 {
                aargs.extend(["-ar".into(), o.samplerate.to_string()]);
            } else if o.acodec == "opus" {
                aargs.extend(["-ar".into(), "48000".into()]);
            }
        }
    }

    let mut sargs = Vec::new();
    if o.sub_mode == "soft" {
        let mut any_sub = false;
        if let Some(inf) = info {
            for s in &inf.sub_tracks {
                if !o.subs_keep.as_ref().map(|k| k.contains(&s.index)).unwrap_or(true) {
                    continue;
                }
                if matches!(o.container.as_str(), "mp4" | "mov" | "webm") && !is_text_sub(&s.codec) {
                    notes.push(format!("Skipped image subtitle track #{} (unsupported in {}).", s.index + 1, o.container.to_uppercase()));
                    continue;
                }
                maps.extend(["-map".into(), format!("0:s:{}", s.index)]);
                any_sub = true;
            }
        }
        if ext_soft {
            maps.extend(["-map".into(), "1:0".into()]);
            any_sub = true;
        }
        if any_sub {
            let sc = match o.container.as_str() {
                "mp4" | "mov" => "mov_text",
                "webm" => "webvtt",
                _ => "copy",
            };
            sargs.extend(["-c:s".into(), sc.into()]);
        }
    }

    let mut meta = Vec::new();
    if !o.metadata {
        meta.extend(["-map_metadata:g".into(), "-1".into()]);
    }
    if !o.chapters {
        meta.extend(["-map_chapters".into(), "-1".into()]);
    }
    let mut tail = Vec::new();
    if o.faststart && matches!(o.container.as_str(), "mp4" | "mov") {
        tail.extend(["-movflags".into(), "+faststart".into()]);
    }
    let extra = split_extra_flags(&o.extra);
    let two_pass = matches!(o.rc.as_str(), "2pass" | "size")
        && matches!(enc.as_str(), "libx264" | "libx265" | "libvpx-vp9" | "libaom-av1");
    let null_dev = if cfg!(target_os = "windows") { "NUL" } else { "/dev/null" };

    let mut passes = Vec::new();
    if two_pass {
        let mut v_clean = vargs.clone();
        if enc == "libx265" {
            if let Some(pos) = v_clean.iter().position(|x| x == "-x265-params") {
                v_clean.drain(pos..=(pos + 1).min(v_clean.len() - 1));
            }
        }
        let pass_flags = |n: u8| -> Vec<String> {
            if enc == "libx265" {
                vec!["-x265-params".into(), format!("log-level=error:pass={n}:stats={passlog}.log")]
            } else {
                vec!["-pass".into(), n.to_string(), "-passlogfile".into(), passlog.to_string()]
            }
        };
        let sync: Vec<String> = if vfa.iter().any(|x| x == "-fps_mode") {
            Vec::new()
        } else {
            vec!["-fps_mode".into(), "cfr".into()]
        };
        let mut p1 = Vec::new();
        p1.extend(inputs.clone());
        p1.extend(vfa.clone());
        p1.extend(sync.clone());
        p1.extend(vmap.clone());
        p1.extend(v_clean.clone());
        p1.extend(pass_flags(1));
        p1.extend(["-an".into(), "-sn".into(), "-f".into(), "null".into(), null_dev.into()]);

        let mut p2 = Vec::new();
        p2.extend(inputs);
        p2.extend(vfa);
        p2.extend(sync);
        p2.extend(vmap);
        p2.extend(maps);
        p2.extend(v_clean);
        p2.extend(pass_flags(2));
        p2.extend(aargs);
        p2.extend(sargs);
        p2.extend(meta);
        p2.extend(tail);
        p2.extend(extra);
        p2.push(out.to_string());
        passes.push(p1);
        passes.push(p2);
    } else {
        let mut p1 = Vec::new();
        p1.extend(inputs);
        p1.extend(vfa);
        p1.extend(vmap);
        p1.extend(maps);
        p1.extend(vargs);
        p1.extend(aargs);
        p1.extend(sargs);
        p1.extend(meta);
        p1.extend(tail);
        p1.extend(extra);
        p1.push(out.to_string());
        passes.push(p1);
    }
    Ok((passes, label, notes))
}

fn fmt_cli(args: &[String]) -> String {
    let mut parts = vec!["ffmpeg".to_string()];
    for a in args {
        if a.contains(' ') || a.contains(';') || a.contains('\'') {
            parts.push(format!("\"{a}\""));
        } else {
            parts.push(a.clone());
        }
    }
    parts.join(" ")
}

fn fit_av1(ff: &Path, passes: &mut [Vec<String>], label: &mut String) {
    for args in passes {
        if use_available_av1(ff, args) { *label = "AV1 libaom (CPU)".into(); }
    }
}

pub fn preview_encode_command(
    path: Option<&str>,
    opts: &EncodeOptions,
    custom_ff: &str,
    hw_encoder: Option<&str>,
) -> Result<EncodePreviewResult, String> {
    let info = path.filter(|s| !s.trim().is_empty()).and_then(|p| probe_media(p, custom_ff).ok());
    let src = path.filter(|s| !s.trim().is_empty()).unwrap_or("input.mp4");
    let (norm, _) = normalize_options(opts, info.as_ref());
    let out = format!("output.{}", norm.container);
    let (mut passes, mut label, notes) = build_encode_passes(src, &out, opts, info.as_ref(), hw_encoder, None, "amara2pass")?;
    if let Some(ff) = find_ffmpeg(custom_ff) { fit_av1(&ff, &mut passes, &mut label); }
    let command = passes.iter().map(|p| fmt_cli(p)).collect::<Vec<_>>().join("\n\n");
    Ok(EncodePreviewResult { command, encoder_label: label, notes })
}

pub async fn run_advanced_encode(
    app: AppHandle,
    req: AdvancedEncodeRequest,
    out_dir: String,
    custom_ff: String,
    hw_encoder: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = find_ffmpeg(&custom_ff).ok_or("FFmpeg not found.")?;
    let src = PathBuf::from(&req.path);
    if !src.is_file() {
        return Err(format!("File not found: {}", req.path));
    }
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&req.path, &custom_ff)?;

    let auto_crop = if req.opts.crop == "auto" && req.opts.vcodec != "copy" {
        emit_log(&app, &req.job_id, "Detecting black bars (cropdetect)…");
        let ff_c = ff.clone();
        let src_s = clean_win_path(&src);
        let d = info.duration;
        tokio::task::spawn_blocking(move || detect_auto_crop(&ff_c, &src_s, d))
            .await
            .ok()
            .flatten()
    } else {
        None
    };

    let (norm, _) = normalize_options(&req.opts, Some(&info));
    let suffix = if req.tool == "compress" { "_compressed" } else { "_converted" };
    let out = unique_output_path(&src, &out_dir, suffix, &norm.container);
    let out_str = clean_win_path(&out);
    let tmp_log_dir = std::env::temp_dir().join(format!("amara_2p_{}", req.job_id));
    let _ = fs::create_dir_all(&tmp_log_dir);
    let passlog = clean_win_path(&tmp_log_dir.join("pass"));

    let (mut passes, mut label, notes) = build_encode_passes(
        &clean_win_path(&src),
        &out_str,
        &req.opts,
        Some(&info),
        hw_encoder.as_deref(),
        auto_crop.as_deref(),
        &passlog,
    )?;
    fit_av1(&ff, &mut passes, &mut label);
    for n in &notes {
        emit_log(&app, &req.job_id, format!("Note: {n}"));
    }
    if let Some(ref c) = auto_crop {
        emit_log(&app, &req.job_id, format!("Auto-crop: {c}"));
    }

    let total_p = passes.len() as u8;
    for (i, p_args) in passes.into_iter().enumerate() {
        let mut full = vec![
            "-y".into(), "-hide_banner".into(), "-loglevel".into(), "warning".into(),
            "-progress".into(), "pipe:1".into(), "-nostats".into(),
        ];
        full.extend(p_args);
        emit_log(&app, &req.job_id, format!("Pass {}/{total_p} · {label}…", i + 1));
        if let Err(e) = run_ffmpeg_progress(
            &app, &req.job_id, &ff, full, info.duration, (i + 1) as u8, total_p, cancel.clone(),
        ).await {
            let _ = fs::remove_dir_all(&tmp_log_dir);
            let _ = fs::remove_file(&out);
            return Err(e);
        }
    }
    let _ = fs::remove_dir_all(&tmp_log_dir);

    let after = fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    Ok(MediaJobResult {
        job_id: req.job_id,
        tool: req.tool,
        output_name: out.file_name().and_then(|s| s.to_str()).unwrap_or("output").to_string(),
        output_path: out_str,
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("{label} · {} · {}", norm.container.to_uppercase(), norm.rc.to_uppercase()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_guards_prores_and_webm_combinations() {
        let o = EncodeOptions { vcodec: "prores".into(), container: "mp4".into(), ..Default::default() };
        let (n, notes) = normalize_options(&o, None);
        assert_eq!(n.container, "mov");
        assert!(!notes.is_empty());

        let o2 = EncodeOptions { vcodec: "h264".into(), container: "webm".into(), ..Default::default() };
        let (n2, _) = normalize_options(&o2, None);
        assert_eq!(n2.container, "mkv");
    }

    #[test]
    fn builds_two_pass_and_filters_for_x264() {
        let o = EncodeOptions {
            vcodec: "h264".into(),
            encoder: "cpu".into(),
            rc: "2pass".into(),
            bitrate: 4500,
            deinterlace: "bwdif".into(),
            denoise: "light".into(),
            sharpen: "medium".into(),
            brightness: 10,
            extra: "-metadata title=\"My Clip\"".into(),
            ..Default::default()
        };
        let (passes, label, _) = build_encode_passes("in.mp4", "out.mp4", &o, None, None, None, "p").unwrap();
        assert_eq!(passes.len(), 2);
        assert_eq!(label, "x264 (CPU)");
        assert!(passes[0].iter().any(|x| x == "-pass"));
        assert!(passes[1].iter().any(|x| x.contains("bwdif=mode=send_frame") && x.contains("hqdn3d") && x.contains("unsharp")));
        assert!(passes[1].iter().any(|x| x == "title=My Clip"));
    }

    #[test]
    fn builds_audio_only_ogg_and_dnxhr_passes() {
        let ogg = EncodeOptions {
            container: "ogg".into(),
            vcodec: "none".into(),
            acodec: "vorbis".into(),
            abitrate: 192,
            ..Default::default()
        };
        let (p_ogg, lbl_ogg, _) = build_encode_passes("in.mp4", "out.ogg", &ogg, None, None, None, "p").unwrap();
        assert_eq!(p_ogg.len(), 1);
        assert!(lbl_ogg.contains("OGG"));
        assert!(p_ogg[0].iter().any(|x| x == "-vn"));
        assert!(p_ogg[0].iter().any(|x| x == "libvorbis"));

        let dnx = EncodeOptions {
            container: "mp4".into(),
            vcodec: "dnxhr".into(),
            acodec: "pcm".into(),
            ..Default::default()
        };
        let (norm, notes) = normalize_options(&dnx, None);
        assert_eq!(norm.container, "mov");
        assert!(!notes.is_empty());
        let (p_dnx, lbl_dnx, _) = build_encode_passes("in.mp4", "out.mov", &dnx, None, None, None, "p").unwrap();
        assert!(lbl_dnx.contains("DNxHR"));
        assert!(p_dnx[0].iter().any(|x| x == "dnxhr_hq"));
    }
}
