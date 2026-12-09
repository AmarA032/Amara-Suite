//! Pure-Rust 1:1 port of v3 `amara/captions.py` — animated Shorts-style ASS subtitles
//! (`pop`, `bounce`, `karaoke`, `typewriter`, `slide`, `none`) + single-frame FFmpeg preview.

use crate::ffmpeg::{clean_win_path, find_ffmpeg, probe_media};
#[cfg(target_os = "windows")]
use crate::ffmpeg::CREATE_NO_WINDOW;
use crate::settings::data_dir;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub const BUNDLED_FONTS: &[(&str, &str)] = &[
    ("Montserrat Black", "Montserrat-Black.ttf"),
    ("Montserrat ExtraBold", "Montserrat-ExtraBold.ttf"),
    ("Montserrat Bold", "Montserrat-Bold.ttf"),
    ("Amara Display Bold", "AmaraDisplay-Bold.ttf"),
];

pub const WINDOWS_FONTS: &[(&str, &str)] = &[
    ("Impact", "impact.ttf"),
    ("Arial Black", "ariblk.ttf"),
    ("Segoe UI Black", "seguibl.ttf"),
    ("Bahnschrift", "bahnschrift.ttf"),
    ("Comic Sans MS", "comicbd.ttf"),
];

const GAP_BREAK: f64 = 0.6;
const HOLD: f64 = 0.35;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CaptionStyle {
    pub anim: String,    // pop | bounce | karaoke | typewriter | slide | none
    pub font: String,    // Montserrat Black | ...
    pub size: f64,       // 5..=16 (% of min(w, h))
    pub pos: f64,        // 10..=90 (% top-to-bottom)
    pub words: usize,    // 1..=4
    pub color: String,   // #FFFFFF
    pub accent: String,  // #FFE14D
    pub outline: String, // none | thin | thick | box
    pub shadow: bool,
    pub upper: bool,
}

impl Default for CaptionStyle {
    fn default() -> Self {
        Self {
            anim: "pop".into(),
            font: "Montserrat Black".into(),
            size: 9.0,
            pos: 72.0,
            words: 3,
            color: "#FFFFFF".into(),
            accent: "#FFE14D".into(),
            outline: "thick".into(),
            shadow: true,
            upper: true,
        }
    }
}

fn is_no_space_lang(lang: &str) -> bool {
    matches!(lang, "zh" | "ja" | "th" | "lo" | "my" | "km")
}

const EMBEDDED_FONTS: &[(&str, &[u8])] = &[
    ("Montserrat-Black.ttf", include_bytes!("../../ui/assets/fonts/Montserrat-Black.ttf")),
    ("Montserrat-ExtraBold.ttf", include_bytes!("../../ui/assets/fonts/Montserrat-ExtraBold.ttf")),
    ("Montserrat-Bold.ttf", include_bytes!("../../ui/assets/fonts/Montserrat-Bold.ttf")),
    ("AmaraDisplay-Bold.ttf", include_bytes!("../../ui/assets/fonts/AmaraDisplay-Bold.ttf")),
];

/// Extract the embedded Shorts TTF fonts into `%APPDATA%\AmaraSuite\fonts` once so a
/// standalone single-file `amara-suite.exe` works on any PC without loose asset folders.
fn ensure_embedded_fonts_dir() -> Option<PathBuf> {
    let dst = data_dir().join("fonts");
    if fs::create_dir_all(&dst).is_err() {
        return None;
    }
    for &(file, bytes) in EMBEDDED_FONTS {
        let p = dst.join(file);
        let ok = fs::metadata(&p).map(|m| m.is_file() && m.len() == bytes.len() as u64).unwrap_or(false);
        if !ok {
            let _ = fs::write(&p, bytes);
        }
    }
    if EMBEDDED_FONTS.iter().any(|(f, _)| dst.join(f).is_file()) {
        Some(dst)
    } else {
        None
    }
}

/// Locate a directory holding bundled `.ttf` fonts (extracts embedded fonts if running standalone).
pub fn find_fonts_dir() -> Option<PathBuf> {
    let mut cands = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(p) = exe.parent() {
            cands.push(p.join("fonts"));
            cands.push(p.join("resources").join("fonts"));
            if let Some(up) = p.parent().and_then(|x| x.parent()).and_then(|x| x.parent()) {
                cands.push(up.join("ui").join("assets").join("fonts"));
                cands.push(up.join("fonts"));
                if let Some(root) = up.parent() {
                    cands.push(root.join("v4").join("ui").join("assets").join("fonts"));
                    cands.push(root.join("fonts"));
                }
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        cands.push(cwd.join("fonts"));
        cands.push(cwd.join("v4").join("ui").join("assets").join("fonts"));
        cands.push(cwd.join("ui").join("assets").join("fonts"));
        if let Some(p) = cwd.parent() {
            cands.push(p.join("ui").join("assets").join("fonts"));
            cands.push(p.join("fonts"));
        }
    }
    cands.push(data_dir().join("fonts"));
    if let Some(found) = cands.into_iter().find(|d| {
        d.is_dir() && BUNDLED_FONTS.iter().any(|(_, f)| d.join(f).is_file())
    }) {
        return Some(found);
    }
    ensure_embedded_fonts_dir()
}

/// Return caption font names installed on this machine.
pub fn available_fonts() -> Vec<String> {
    let mut out = Vec::new();
    if let Some(fd) = find_fonts_dir() {
        for &(name, file) in BUNDLED_FONTS {
            if fd.join(file).is_file() {
                out.push(name.to_string());
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let win = Path::new(r"C:\Windows\Fonts");
        for &(name, file) in WINDOWS_FONTS {
            let alt = file.replace("bd.ttf", ".ttf");
            if win.join(file).is_file() || win.join(&alt).is_file() {
                out.push(name.to_string());
            }
        }
    }
    if out.is_empty() {
        for &(name, _) in BUNDLED_FONTS {
            out.push(name.to_string());
        }
    }
    out
}

pub fn upper_locale(text: &str, lang: &str) -> String {
    if matches!(lang, "tr" | "az") {
        let mut s = String::with_capacity(text.len() + 4);
        for ch in text.chars() {
            match ch {
                'i' => s.push('İ'),
                'ı' => s.push('I'),
                _ => {
                    for u in ch.to_uppercase() {
                        s.push(u);
                    }
                }
            }
        }
        s
    } else {
        text.to_uppercase()
    }
}

fn clean_hex(hex_rgb: &str) -> String {
    let h: String = hex_rgb.trim().trim_start_matches('#').chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if h.len() == 6 {
        h.to_ascii_uppercase()
    } else {
        "FFFFFF".to_string()
    }
}

pub fn ass_color(hex_rgb: &str, alpha: u8) -> String {
    let h = clean_hex(hex_rgb);
    format!("&H{alpha:02X}{}{}{}", &h[4..6], &h[2..4], &h[0..2])
}

fn inline_color(hex_rgb: &str) -> String {
    let h = clean_hex(hex_rgb);
    format!("&H{}{}{}&", &h[4..6], &h[2..4], &h[0..2])
}

fn fmt_ts(sec: f64) -> String {
    let cs = (sec * 100.0).round().max(0.0) as u64;
    let h = cs / 360_000;
    let rem = cs % 360_000;
    let m = rem / 6_000;
    let rem = rem % 6_000;
    let s = rem / 100;
    let c = rem % 100;
    format!("{h}:{m:02}:{s:02}.{c:02}")
}

fn esc_ass(text: &str) -> String {
    text.replace('\\', "/")
        .replace('{', "(")
        .replace('}', ")")
        .replace('\n', " ")
}

/// Split SRT timecode `HH:MM:SS,mmm` (or `.mmm`) into seconds.
fn parse_srt_ts(raw: &str) -> Option<f64> {
    let t = raw.trim().replace(',', ".");
    let mut parts = t.split(':');
    let h: f64 = parts.next()?.trim().parse().ok()?;
    let m: f64 = parts.next()?.trim().parse().ok()?;
    let s: f64 = parts.next()?.trim().parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Parse an `.srt` file produced by `whisper-cli` into `(start_s, end_s, text)` tuples.
pub fn parse_srt_entries(srt: &str) -> Vec<(f64, f64, String)> {
    let mut out = Vec::new();
    let normalized = srt.replace("\r\n", "\n").replace('\r', "\n");
    for block in normalized.split("\n\n") {
        let lines: Vec<&str> = block.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.is_empty() {
            continue;
        }
        let Some(arrow_idx) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let Some((lhs, rhs)) = lines[arrow_idx].split_once("-->") else {
            continue;
        };
        let rhs_clean = rhs.split_whitespace().next().unwrap_or(rhs);
        let (Some(a), Some(b)) = (parse_srt_ts(lhs), parse_srt_ts(rhs_clean)) else {
            continue;
        };
        let text = lines[arrow_idx + 1..].join(" ").trim().to_string();
        if !text.is_empty() {
            out.push((a, b.max(a + 0.05), text));
        }
    }
    out
}

pub fn words_from_entries(entries: &[(f64, f64, String)]) -> Vec<(f64, f64, String)> {
    let mut out = Vec::new();
    for (a, b, text) in entries {
        let parts: Vec<&str> = text.split_whitespace().filter(|p| !p.is_empty()).collect();
        if parts.is_empty() {
            continue;
        }
        let total: usize = parts.iter().map(|p| p.chars().count()).sum::<usize>().max(1);
        let mut t = *a;
        let dur = (b - a).max(0.02);
        for p in parts {
            let d = dur * (p.chars().count() as f64) / (total as f64);
            out.push((t, t + d, p.to_string()));
            t += d;
        }
    }
    out
}

pub fn group_words(words: &[(f64, f64, String)], per_line: usize, lang: &str) -> Vec<Vec<(f64, f64, String)>> {
    let per = per_line.clamp(1, 6);
    let no_space = is_no_space_lang(lang);
    let max_chars = per * 3;
    let mut groups: Vec<Vec<(f64, f64, String)>> = Vec::new();
    let mut cur: Vec<(f64, f64, String)> = Vec::new();
    for w in words {
        if let Some(prev) = cur.last() {
            let gap = w.0 - prev.1;
            let char_sum: usize = cur.iter().map(|x| x.2.chars().count()).sum::<usize>() + w.2.chars().count();
            let ends = prev
                .2
                .chars()
                .last()
                .map(|c| matches!(c, '.' | '!' | '?' | '…' | '。' | '！' | '？'))
                .unwrap_or(false);
            let full = if no_space { char_sum > max_chars } else { cur.len() >= per };
            if full || gap > GAP_BREAK || ends {
                groups.push(std::mem::take(&mut cur));
            }
        }
        cur.push(w.clone());
    }
    if !cur.is_empty() {
        groups.push(cur);
    }
    groups
}

fn fit_tag(texts: &[String], fs: i32, bord: f64, avail: f64, anim: &str, per: f64) -> String {
    if texts.is_empty() || avail <= 0.0 {
        return String::new();
    }
    let grow = match anim {
        "pop" => 1.18,
        "bounce" => 1.12,
        _ => 1.0,
    };
    let max_len = texts.iter().map(|s| s.chars().count()).max().unwrap_or(0) as f64;
    let need = max_len * (fs as f64) * per * grow + 2.0 * bord;
    if need <= avail {
        return String::new();
    }
    let shrunk = ((fs as f64) * avail / need).floor() as i32;
    format!("\\fs{}", shrunk.max(8))
}

pub fn build_ass(groups: &[Vec<(f64, f64, String)>], style: &CaptionStyle, w: u32, h: u32, lang: &str) -> String {
    let anim = match style.anim.as_str() {
        "pop" | "bounce" | "karaoke" | "typewriter" | "slide" | "none" => style.anim.as_str(),
        _ => "pop",
    };
    let w_i = w.max(64) as i32;
    let h_i = h.max(64) as i32;
    let short = w_i.min(h_i).max(1) as f64;
    let fs = ((short * style.size.clamp(4.0, 24.0) / 100.0).round() as i32).max(8);
    let x = ((w_i as f64) / 2.0).round() as i32;
    let y = ((h_i as f64) * style.pos.clamp(5.0, 95.0) / 100.0).round() as i32;

    let outline = match style.outline.as_str() {
        "none" | "thin" | "thick" | "box" => style.outline.as_str(),
        _ => "thick",
    };
    let bord = (fs as f64)
        * match outline {
            "none" => 0.0,
            "thin" => 0.06,
            "box" => 0.22,
            _ => 0.12,
        };
    let out_col = ass_color("#000000", 0);
    let (border_style, back_col) = if outline == "box" {
        (4, ass_color("#000000", 0x50))
    } else {
        (1, ass_color("#000000", 0x70))
    };
    let shadow = if style.shadow && outline != "box" {
        ((fs as f64 * 0.05) * 10.0).round() / 10.0
    } else {
        0.0
    };
    let base = inline_color(&style.color);
    let acc = inline_color(&style.accent);
    let cjk = is_no_space_lang(lang);
    let sep = if cjk { "" } else { " " };
    let margin = ((w_i as f64) * 0.06).round() as i32;
    let font_clean = style.font.replace(',', " ").trim().to_string();
    let font_name = if font_clean.is_empty() { "Montserrat Black" } else { &font_clean };

    let mut out = format!(
        "[Script Info]\nScriptType: v4.00+\n\
         PlayResX: {w_i}\nPlayResY: {h_i}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n\
         [V4+ Styles]\n\
         Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, \
         Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, \
         MarginR, MarginV, Encoding\n\
         Style: Cap,{font_name},{fs},{},{},{out_col},{back_col},0,0,0,0,100,100,0,0,{border_style},{bord:.1},{shadow},5,{margin},{margin},0,1\n\n\
         [Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
        ass_color(&style.color, 0),
        ass_color(&style.color, 0),
    );

    let per = if cjk { 0.72 } else if style.upper { 0.52 } else { 0.44 };
    let avail = (w_i - 2 * margin) as f64;

    for (gi, g) in groups.iter().enumerate() {
        if g.is_empty() {
            continue;
        }
        let g_start = g[0].0;
        let last_end = g.last().unwrap().1;
        let nxt = groups.get(gi + 1).and_then(|ng| ng.first()).map(|w| w.0);
        let mut g_end = last_end + HOLD;
        if let Some(nx) = nxt {
            g_end = if nx > last_end { g_end.min(nx) } else { last_end };
        }
        let texts: Vec<String> = g
            .iter()
            .map(|wd| {
                let s = esc_ass(&wd.2);
                if style.upper { upper_locale(&s, lang) } else { s }
            })
            .collect();
        let fit_in: Vec<String> = if cjk { vec![texts.join("")] } else { texts.clone() };
        let fit = fit_tag(&fit_in, fs, bord, avail, anim, per);
        let pos = format!("\\pos({x},{y}){fit}");

        if anim == "karaoke" {
            let mut parts = Vec::with_capacity(g.len());
            for (k, wd) in g.iter().enumerate() {
                let end_k = g.get(k + 1).map(|nw| nw.0).unwrap_or(wd.1);
                let cs = (((end_k - wd.0) * 100.0).round() as i64).max(1);
                parts.push(format!("{{\\kf{cs}}}{}", texts[k]));
            }
            out.push_str(&format!(
                "Dialogue: 0,{},{},Cap,,0,0,0,,{{{pos}\\1c{acc}\\2c{base}}}{}\n",
                fmt_ts(g_start),
                fmt_ts(g_end),
                parts.join(sep)
            ));
            continue;
        }

        for (k, wd) in g.iter().enumerate() {
            let t0 = if k == 0 { g_start } else { wd.0 };
            let t1 = g.get(k + 1).map(|nw| nw.0).unwrap_or(g_end);
            if t1 - t0 < 0.01 {
                continue;
            }
            let lead = if k == 0 && anim == "bounce" {
                format!(
                    "{pos}\\fscx40\\fscy40\\t(0,110,\\fscx112\\fscy112)\\t(110,190,\\fscx95\\fscy95)\\t(190,250,\\fscx100\\fscy100)"
                )
            } else if k == 0 && anim == "slide" {
                let d = ((fs as f64) * 0.6).round() as i32;
                format!("\\move({x},{},{x},{y},0,170)\\fad(170,0){fit}", y + d)
            } else {
                pos.clone()
            };
            let mut segs = Vec::with_capacity(texts.len());
            for (j, txt) in texts.iter().enumerate() {
                if j < k {
                    segs.push(txt.clone());
                } else if j == k {
                    if anim == "pop" {
                        segs.push(format!(
                            "{{\\c{acc}\\fscx118\\fscy118\\t(0,140,\\fscx100\\fscy100)}}{txt}{{\\c{base}\\fscx100\\fscy100}}"
                        ));
                    } else if anim == "typewriter" {
                        let chars_v: Vec<char> = txt.chars().collect();
                        let n = chars_v.len().max(1) as f64;
                        let span = (0.5 * (t1 - t0)).min(0.35) * 1000.0;
                        let mut buf = format!("{{\\c{acc}}}");
                        for (ci, ch) in chars_v.into_iter().enumerate() {
                            let ms = ((span * ci as f64) / n).round() as i64;
                            buf.push_str(&format!("{{\\alpha&HFF&\\t({ms},{},\\alpha&H00&)}}{ch}", ms + 1));
                        }
                        buf.push_str(&format!("{{\\c{base}}}"));
                        segs.push(buf);
                    } else {
                        segs.push(format!("{{\\c{acc}}}{txt}{{\\c{base}}}"));
                    }
                } else if anim == "typewriter" {
                    segs.push(format!("{{\\alpha&HFF&}}{txt}{{\\alpha&H00&}}"));
                } else {
                    segs.push(txt.clone());
                }
            }
            out.push_str(&format!(
                "Dialogue: 0,{},{},Cap,,0,0,0,,{{{lead}}}{}\n",
                fmt_ts(t0),
                fmt_ts(t1),
                segs.join(sep)
            ));
        }
    }
    out
}

pub fn sample_groups(text: &str, per_line: usize, lang: &str) -> Vec<Vec<(f64, f64, String)>> {
    let word_dur = 0.45;
    let mut t = 0.0;
    let mut words = Vec::new();
    if is_no_space_lang(lang) {
        for ch in text.chars().filter(|c| !c.is_whitespace()) {
            words.push((t, t + word_dur, ch.to_string()));
            t += word_dur;
        }
    } else {
        for p in text.split_whitespace() {
            words.push((t, t + word_dur, p.to_string()));
            t += word_dur;
        }
    }
    group_words(&words, per_line, lang)
}

pub fn escape_ass_filter_path(p: &Path) -> String {
    clean_win_path(p)
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'")
}

/// Render a single still preview frame (JPEG bytes) with FFmpeg libass for Shorts captions.
pub fn render_caption_preview_jpeg(
    video_path: Option<&str>,
    style: &CaptionStyle,
    sample_text: &str,
    lang: &str,
    custom_ff: &str,
) -> Result<Vec<u8>, String> {
    let ff = find_ffmpeg(custom_ff).ok_or("FFmpeg not found.")?;
    let tmp = std::env::temp_dir().join(format!(
        "amara_v4_cappv_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    let _ = fs::create_dir_all(&tmp);
    let bg_jpg = tmp.join("bg.jpg");
    let ass_path = tmp.join("pv.ass");

    let (mut w, mut h) = (405u32, 720u32);
    let mut have_bg = false;
    if let Some(vp) = video_path.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(info) = probe_media(vp, custom_ff) {
            if info.has_video {
                let ts = (info.duration * 0.3).max(0.0);
                if let Ok(bytes) = crate::media_jobs::grab_video_frame_jpeg(vp, ts, 540, custom_ff) {
                    if let Ok(img) = image::load_from_memory(&bytes) {
                        w = img.width().max(64);
                        h = img.height().max(64);
                        if fs::write(&bg_jpg, &bytes).is_ok() {
                            have_bg = true;
                        }
                    }
                }
            }
        }
    }

    let txt = if sample_text.trim().is_empty() {
        "This looks amazing!"
    } else {
        sample_text.trim()
    };
    let groups = sample_groups(txt, style.words, lang);
    let ass_text = build_ass(&groups, style, w, h, lang);
    let _ = fs::write(&ass_path, ass_text);

    let esc_ass_p = escape_ass_filter_path(&ass_path);
    let fonts_opt = find_fonts_dir()
        .map(|d| format!(":fontsdir='{}'", escape_ass_filter_path(&d)))
        .unwrap_or_default();
    let vf = format!("ass='{esc_ass_p}'{fonts_opt}");

    let mut args = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if have_bg {
        args.extend([
            "-loop".into(), "1".into(), "-i".into(), clean_win_path(&bg_jpg),
            "-t".into(), "1.0".into(),
        ]);
    } else {
        args.extend([
            "-f".into(), "lavfi".into(),
            "-i".into(), format!("color=c=#141822:s={w}x{h}:r=25:d=1.0,geq=r='clip(18+28*Y/H,0,255)':g='clip(22+18*Y/H,0,255)':b='clip(34+36*(1-Y/H),0,255)'"),
        ]);
    }
    args.extend([
        "-vf".into(), vf,
        "-ss".into(), "0.52".into(),
        "-frames:v".into(), "1".into(),
        "-f".into(), "image2pipe".into(),
        "-vcodec".into(), "mjpeg".into(),
        "-q:v".into(), "4".into(),
        "pipe:1".into(),
    ]);

    let mut cmd = std::process::Command::new(&ff);
    cmd.args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output();
    let _ = fs::remove_dir_all(&tmp);
    let out = out.map_err(|e| format!("Caption preview failed: {e}"))?;
    if !out.status.success() || out.stdout.is_empty() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { "Failed to render caption preview.".into() } else { err });
    }
    Ok(out.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captions_builds_turkish_upper_and_all_anims() {
        assert_eq!(upper_locale("istanbul ılık", "tr"), "İSTANBUL ILIK");
        let srt = "1\n00:00:00,000 --> 00:00:00,800\nmerhaba dünya\n\n2\n00:00:00,850 --> 00:00:01,400\nnasılsın!\n";
        let entries = parse_srt_entries(srt);
        assert_eq!(entries.len(), 2);
        let words = words_from_entries(&entries);
        assert_eq!(words.len(), 3);
        let groups = group_words(&words, 3, "tr");
        assert_eq!(groups.len(), 1);

        for anim in ["pop", "bounce", "karaoke", "typewriter", "slide", "none"] {
            let st = CaptionStyle { anim: anim.into(), outline: "box".into(), ..Default::default() };
            let ass = build_ass(&groups, &st, 1080, 1920, "tr");
            assert!(ass.contains("PlayResX: 1080"));
            assert!(ass.contains(",4,"), "box outline should emit libass BorderStyle=4");
            assert!(ass.contains("Dialogue: 0,"));
        }
    }
}
