//! 100% Pure-Rust Streaming Audio DSP Engine (`symphonia` SIMD + `ebur128` + `rustfft`):
//! - Instant peak waveform generation (`MP3 / FLAC / WAV / OGG / AAC / M4A / MP4 / ALAC`)
//!   with zero FFmpeg spawn (automatic FFmpeg PCM pipe fallback for MKV / WebM / Opus / AVI).
//! - Single-pass streaming ITU-R BS.1770-4 loudness (`LUFS` integrated, max short-term, `LRA`,
//!   `True Peak dBTP`, `Sample Peak dBFS`, suggested YouTube `-14 LUFS` gain).
//! - Onset-envelope autocorrelation `BPM` estimator (`60..=180 BPM`).
//! - `rustfft` 4096-pt Hann chroma + Krumhansl-Schmuckler `Musical Key` & Camelot wheel detector.

use crate::ffmpeg::{find_ffmpeg, quiet_cmd};
use ebur128::{EbuR128, Mode};
use rustfft::num_complex::Complex;
use rustfft::FftPlanner;
use serde::Serialize;
use std::f32::consts::PI;
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Instant;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

#[derive(Debug, Clone, Serialize)]
pub struct AudioAnalysis {
    pub engine: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub duration_sec: f64,
    pub elapsed_ms: u64,
    pub lufs_integrated: f64,
    pub lufs_short_max: f64,
    pub lra: f64,
    pub true_peak_dbtp: f64,
    pub sample_peak_dbfs: f64,
    pub youtube_gain_db: f64,
    pub spotify_gain_db: f64,
    pub bpm: Option<f32>,
    pub bpm_confidence: f32,
    pub key: Option<String>,
    pub camelot: Option<String>,
    pub key_confidence: f32,
    pub peaks: Vec<f32>,
}

const KEY_NAMES: [&str; 12] = [
    "C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B",
];
const CAMELOT_MAJOR: [&str; 12] = [
    "8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B",
];
const CAMELOT_MINOR: [&str; 12] = [
    "5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A",
];
// Krumhansl-Schmuckler tonal pitch-class profiles
const KS_MAJOR: [f64; 12] = [
    6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const KS_MINOR: [f64; 12] = [
    6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

fn linear_to_db(x: f64) -> f64 {
    if x <= 1e-9 {
        -90.0
    } else {
        (20.0 * x.log10()).max(-90.0)
    }
}

fn round1(v: f64) -> f64 {
    if !v.is_finite() {
        return -70.0;
    }
    (v * 10.0).round() / 10.0
}

fn pearson_corr(a: &[f64; 12], b: &[f64; 12], shift: usize) -> f64 {
    let ma = a.iter().sum::<f64>() / 12.0;
    let mb = b.iter().sum::<f64>() / 12.0;
    let mut num = 0.0;
    let mut da = 0.0;
    let mut db = 0.0;
    for i in 0..12 {
        let xa = a[(i + shift) % 12] - ma;
        let xb = b[i] - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
    }
    let den = (da * db).sqrt();
    if den > 1e-12 { num / den } else { 0.0 }
}

fn estimate_key(chroma: &[f64; 12]) -> (Option<String>, Option<String>, f32) {
    let energy: f64 = chroma.iter().sum();
    if energy <= 1e-6 {
        return (None, None, 0.0);
    }
    let mut best_score = -2.0f64;
    let mut second_score = -2.0f64;
    let mut best_idx = 0usize;
    let mut best_minor = false;

    for root in 0..12 {
        let smaj = pearson_corr(chroma, &KS_MAJOR, root);
        if smaj > best_score {
            second_score = best_score;
            best_score = smaj;
            best_idx = root;
            best_minor = false;
        } else if smaj > second_score {
            second_score = smaj;
        }
        let smin = pearson_corr(chroma, &KS_MINOR, root);
        if smin > best_score {
            second_score = best_score;
            best_score = smin;
            best_idx = root;
            best_minor = true;
        } else if smin > second_score {
            second_score = smin;
        }
    }

    if best_score < 0.22 {
        return (None, None, 0.0);
    }
    let label = if best_minor {
        format!("{} minor", KEY_NAMES[best_idx])
    } else {
        format!("{} major", KEY_NAMES[best_idx])
    };
    let cam = if best_minor {
        CAMELOT_MINOR[best_idx].to_string()
    } else {
        CAMELOT_MAJOR[best_idx].to_string()
    };
    let margin = (best_score - second_score).clamp(0.0, 0.4) / 0.4;
    let conf = (best_score.clamp(0.0, 1.0) * 0.7 + margin * 0.3) as f32;
    (Some(label), Some(cam), (conf * 100.0).round() / 100.0)
}

fn estimate_bpm(env: &[f32], env_hz: f64) -> (Option<f32>, f32) {
    // Need at least ~3 seconds of envelope to estimate tempo reliably
    if env.len() < (env_hz * 3.0) as usize {
        return (None, 0.0);
    }
    // Half-wave rectified positive energy flux (log-compressed for transients)
    let mut flux = Vec::with_capacity(env.len());
    let mut prev = 0.0f32;
    for &e in env {
        let le = (1.0 + 18.0 * e).ln();
        let d = (le - prev).max(0.0);
        flux.push(d);
        prev = le;
    }
    let mean = flux.iter().sum::<f32>() / flux.len() as f32;
    let mut energy = 0.0f64;
    for v in &mut flux {
        *v -= mean;
        energy += (*v as f64) * (*v as f64);
    }
    if energy < 1e-4 {
        return (None, 0.0);
    }

    // Search lags corresponding to 60..=180 BPM
    let min_lag = ((env_hz * 60.0) / 180.0).floor().max(4.0) as usize;
    let max_lag = ((env_hz * 60.0) / 60.0).ceil() as usize;
    if max_lag + 2 >= flux.len() {
        return (None, 0.0);
    }

    let n = flux.len();
    let mut raw_ac = vec![0.0f64; max_lag + 2];
    for lag in min_lag..=max_lag {
        let len = n - lag;
        let mut s = 0.0f64;
        for i in 0..len {
            s += (flux[i] as f64) * (flux[i + lag] as f64);
        }
        raw_ac[lag] = s / (energy * (len as f64 / n as f64)).max(1e-9);
    }

    let mut best_lag = min_lag;
    let mut best_w = -1.0f64;
    let mut best_raw = 0.0f64;
    for lag in min_lag..=max_lag {
        let bpm = (env_hz * 60.0) / lag as f64;
        // Mild tempo prior centered around ~118 BPM to prefer primary pulse over sub-harmonics
        let prior = (-0.5 * ((bpm / 118.0).ln() / 0.55).powi(2)).exp();
        let w = raw_ac[lag] * (0.72 + 0.28 * prior);
        if w > best_w {
            best_w = w;
            best_raw = raw_ac[lag];
            best_lag = lag;
        }
    }

    if best_raw < 0.09 {
        return (None, 0.0);
    }

    // Parabolic sub-bin interpolation around `best_lag`
    let refined_lag = if best_lag > min_lag && best_lag < max_lag {
        let y0 = raw_ac[best_lag - 1];
        let y1 = raw_ac[best_lag];
        let y2 = raw_ac[best_lag + 1];
        let denom = 2.0 * (y0 - 2.0 * y1 + y2);
        let delta = if denom.abs() > 1e-12 {
            ((y0 - y2) / denom).clamp(-0.5, 0.5)
        } else {
            0.0
        };
        best_lag as f64 + delta
    } else {
        best_lag as f64
    };

    let bpm = ((env_hz * 60.0) / refined_lag) as f32;
    let bpm_r = (bpm * 2.0).round() / 2.0; // nearest 0.5 BPM
    let conf = (best_raw.clamp(0.0, 1.0) as f32 * 100.0).round() / 100.0;
    (Some(bpm_r), conf)
}

fn downsample_peaks(fine: &[f32], buckets: usize) -> Vec<f32> {
    let b = buckets.clamp(16, 2048);
    if fine.is_empty() {
        return vec![0.0; b];
    }
    let mut out = vec![0.0f32; b];
    let n = fine.len();
    for i in 0..b {
        let lo = (i * n) / b;
        let hi = (((i + 1) * n) / b).max(lo + 1).min(n);
        let mut pk = 0.0f32;
        for &v in &fine[lo..hi] {
            if v > pk {
                pk = v;
            }
        }
        out[i] = pk;
    }
    let max_v = out.iter().copied().fold(0.0f32, f32::max);
    if max_v > 1e-6 {
        let inv = 1.0 / max_v;
        for v in &mut out {
            *v = (*v * inv).clamp(0.0, 1.0);
        }
    }
    out
}

/// Single-pass streaming accumulator for waveform peaks, BS.1770-4 loudness, BPM envelope, and FFT chroma.
struct StreamAnalyzer {
    sr: u32,
    ch: usize,
    full_dsp: bool,
    total_frames: u64,
    eb: Option<EbuR128>,
    max_shortterm: f64,
    st_acc: usize,
    st_step: usize,

    // Fine waveform peaks (capped to ~4096 bins by merging on overflow -> tiny constant RAM!)
    fine_peaks: Vec<f32>,
    fine_cur_max: f32,
    fine_cur_cnt: usize,
    fine_stride: usize,

    // 100 Hz onset envelope for BPM (first 180 seconds)
    env_stride: usize,
    env_acc: f32,
    env_cnt: usize,
    env_vals: Vec<f32>,
    env_cap: usize,

    // 4096-pt Hann FFT chroma for Key detection (first ~120 seconds)
    fft_n: usize,
    fft_buf: Vec<f32>,
    fft_frames_done: usize,
    fft_max_frames: usize,
    fft_plan: Option<Arc<dyn rustfft::Fft<f32>>>,
    hann: Vec<f32>,
    fft_work: Vec<Complex<f32>>,
    chroma: [f64; 12],
}

impl StreamAnalyzer {
    fn new(sr: u32, ch: usize, full_dsp: bool, target_buckets: usize) -> Self {
        let sr = sr.max(8000);
        let ch = ch.clamp(1, 8);
        let eb = if full_dsp {
            EbuR128::new(
                ch as u32,
                sr,
                Mode::I | Mode::S | Mode::LRA | Mode::TRUE_PEAK | Mode::SAMPLE_PEAK,
            )
            .ok()
        } else {
            None
        };
        let env_stride = (sr as usize / 100).max(64);
        let fft_n = 4096usize;
        let (fft_plan, hann, fft_work) = if full_dsp {
            let mut planner = FftPlanner::<f32>::new();
            let plan = planner.plan_fft_forward(fft_n);
            let h: Vec<f32> = (0..fft_n)
                .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / fft_n as f32).cos()))
                .collect();
            (Some(plan), h, vec![Complex::new(0.0, 0.0); fft_n])
        } else {
            (None, Vec::new(), Vec::new())
        };
        let init_stride = ((sr as usize) / 80).max(target_buckets.min(64)).max(64);
        Self {
            sr,
            ch,
            full_dsp,
            total_frames: 0,
            eb,
            max_shortterm: -90.0,
            st_acc: 0,
            st_step: (sr as usize) / 2, // check short-term loudness every 0.5s
            fine_peaks: Vec::with_capacity(4096),
            fine_cur_max: 0.0,
            fine_cur_cnt: 0,
            fine_stride: init_stride,
            env_stride,
            env_acc: 0.0,
            env_cnt: 0,
            env_vals: Vec::with_capacity(if full_dsp { 18_000 } else { 0 }),
            env_cap: 18_000, // 180s at 100 Hz
            fft_n,
            fft_buf: Vec::with_capacity(if full_dsp { fft_n } else { 0 }),
            fft_frames_done: 0,
            fft_max_frames: ((sr as usize * 120) / fft_n).max(24),
            fft_plan,
            hann,
            fft_work,
            chroma: [0.0; 12],
        }
    }

    fn push_interleaved(&mut self, samples: &[f32]) {
        let frames = samples.len() / self.ch;
        if frames == 0 {
            return;
        }
        let usable = &samples[..frames * self.ch];
        self.total_frames += frames as u64;

        if let Some(ref mut eb) = self.eb {
            let _ = eb.add_frames_f32(usable);
            self.st_acc += frames;
            if self.st_acc >= self.st_step {
                self.st_acc = 0;
                if let Ok(st) = eb.loudness_shortterm() {
                    if st.is_finite() && st > self.max_shortterm {
                        self.max_shortterm = st;
                    }
                }
            }
        }

        let inv_ch = 1.0 / self.ch as f32;
        for f in usable.chunks_exact(self.ch) {
            let mut pk = 0.0f32;
            let mut mono = 0.0f32;
            for &s in f {
                let a = s.abs();
                if a > pk { pk = a; }
                mono += s;
            }
            mono *= inv_ch;

            if pk > self.fine_cur_max {
                self.fine_cur_max = pk;
            }
            self.fine_cur_cnt += 1;
            if self.fine_cur_cnt >= self.fine_stride {
                self.fine_peaks.push(self.fine_cur_max);
                self.fine_cur_max = 0.0;
                self.fine_cur_cnt = 0;
                if self.fine_peaks.len() >= 8192 {
                    // Fold pairs in-place so arbitrary 3-hour files stay under 32 KB!
                    let half = self.fine_peaks.len() / 2;
                    for i in 0..half {
                        self.fine_peaks[i] = self.fine_peaks[i * 2].max(self.fine_peaks[i * 2 + 1]);
                    }
                    self.fine_peaks.truncate(half);
                    self.fine_stride *= 2;
                }
            }

            if self.full_dsp {
                if self.env_vals.len() < self.env_cap {
                    self.env_acc += mono * mono;
                    self.env_cnt += 1;
                    if self.env_cnt >= self.env_stride {
                        self.env_vals.push((self.env_acc / self.env_cnt as f32).sqrt());
                        self.env_acc = 0.0;
                        self.env_cnt = 0;
                    }
                }
                if self.fft_frames_done < self.fft_max_frames {
                    self.fft_buf.push(mono);
                    if self.fft_buf.len() == self.fft_n {
                        self.accumulate_chroma();
                        self.fft_buf.clear();
                        self.fft_frames_done += 1;
                    }
                }
            }
        }
    }

    fn accumulate_chroma(&mut self) {
        let Some(ref plan) = self.fft_plan else { return; };
        for i in 0..self.fft_n {
            self.fft_work[i] = Complex::new(self.fft_buf[i] * self.hann[i], 0.0);
        }
        plan.process(&mut self.fft_work);
        let sr = self.sr as f64;
        let n = self.fft_n as f64;
        let half = self.fft_n / 2;
        let min_bin = ((65.0 * n) / sr).ceil().max(1.0) as usize;
        let max_bin = ((2100.0 * n) / sr).floor().min((half - 1) as f64) as usize;
        for bin in min_bin..=max_bin {
            let c = self.fft_work[bin];
            let mag2 = (c.re as f64) * (c.re as f64) + (c.im as f64) * (c.im as f64);
            if mag2 < 1e-8 { continue; }
            let freq = (bin as f64) * sr / n;
            let midi = 69.0 + 12.0 * (freq / 440.0).log2();
            let nearest = midi.round();
            // Reject heavily detuned inter-bin noise
            if (midi - nearest).abs() > 0.42 { continue; }
            let pc = ((nearest as i32).rem_euclid(12)) as usize;
            self.chroma[pc] += mag2.sqrt();
        }
    }

    fn finish(mut self, buckets: usize, engine: &str, started: Instant) -> AudioAnalysis {
        if self.fine_cur_cnt > 0 {
            self.fine_peaks.push(self.fine_cur_max);
        }
        let peaks = downsample_peaks(&self.fine_peaks, buckets);
        let dur = self.total_frames as f64 / self.sr as f64;

        let (lufs_i, lufs_s, lra, tp, sp) = if let Some(ref eb) = self.eb {
            let li = eb.loudness_global().unwrap_or(-70.0);
            let ls = if self.max_shortterm > -89.0 {
                self.max_shortterm
            } else {
                eb.loudness_shortterm().unwrap_or(li)
            };
            let lr = eb.loudness_range().unwrap_or(0.0);
            let mut max_tp = 0.0f64;
            let mut max_sp = 0.0f64;
            for c in 0..self.ch as u32 {
                if let Ok(v) = eb.true_peak(c) {
                    if v > max_tp { max_tp = v; }
                }
                if let Ok(v) = eb.sample_peak(c) {
                    if v > max_sp { max_sp = v; }
                }
            }
            (round1(li), round1(ls), round1(lr.max(0.0)), round1(linear_to_db(max_tp)), round1(linear_to_db(max_sp)))
        } else {
            (-70.0, -70.0, 0.0, -90.0, -90.0)
        };

        let env_hz = self.sr as f64 / self.env_stride as f64;
        let (bpm, bpm_conf) = if self.full_dsp {
            estimate_bpm(&self.env_vals, env_hz)
        } else {
            (None, 0.0)
        };
        let (key, camelot, key_conf) = if self.full_dsp {
            estimate_key(&self.chroma)
        } else {
            (None, None, 0.0)
        };

        let yt_gain = if lufs_i > -65.0 { round1(-14.0 - lufs_i) } else { 0.0 };
        let sp_gain = if lufs_i > -65.0 { round1(-16.0 - lufs_i) } else { 0.0 };

        AudioAnalysis {
            engine: engine.to_string(),
            sample_rate: self.sr,
            channels: self.ch as u32,
            duration_sec: (dur * 100.0).round() / 100.0,
            elapsed_ms: started.elapsed().as_millis() as u64,
            lufs_integrated: lufs_i,
            lufs_short_max: lufs_s,
            lra,
            true_peak_dbtp: tp,
            sample_peak_dbfs: sp,
            youtube_gain_db: yt_gain,
            spotify_gain_db: sp_gain,
            bpm,
            bpm_confidence: bpm_conf,
            key,
            camelot,
            key_confidence: key_conf,
            peaks,
        }
    }
}

fn run_symphonia(path: &Path, buckets: usize, full_dsp: bool, started: Instant) -> Result<AudioAnalysis, String> {
    let file = File::open(path).map_err(|e| format!("Open failed: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("Probe unsupported: {e}"))?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "No decodable audio track found".to_string())?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("Codec unsupported: {e}"))?;

    let mut analyzer: Option<StreamAnalyzer> = None;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let pkt = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(ref e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };
        if pkt.track_id() != track_id {
            continue;
        }
        match decoder.decode(&pkt) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let frames = decoded.frames();
                if frames == 0 {
                    continue;
                }
                let az = analyzer.get_or_insert_with(|| {
                    StreamAnalyzer::new(spec.rate, spec.channels.count(), full_dsp, buckets)
                });
                let need_realloc = match &sample_buf {
                    None => true,
                    Some(sb) => sb.capacity() < decoded.capacity() * spec.channels.count(),
                };
                if need_realloc {
                    sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
                }
                if let Some(ref mut sb) = sample_buf {
                    sb.copy_interleaved_ref(decoded);
                    az.push_interleaved(sb.samples());
                }
            }
            Err(SymError::DecodeError(_)) => continue,
            Err(SymError::IoError(ref e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(_) => break,
        }
    }

    let az = analyzer.ok_or_else(|| "No audio frames decoded".to_string())?;
    if az.total_frames == 0 {
        return Err("Empty audio stream".into());
    }
    Ok(az.finish(buckets, "Rust Symphonia", started))
}

fn run_ffmpeg_pipe(
    path: &Path,
    custom_ffmpeg: &str,
    buckets: usize,
    full_dsp: bool,
    started: Instant,
) -> Result<AudioAnalysis, String> {
    let ff = find_ffmpeg(custom_ffmpeg)
        .ok_or_else(|| "Unsupported format and FFmpeg not found for fallback".to_string())?;
    let mut child = quiet_cmd(&ff)
        .args([
            "-v", "error", "-nostdin", "-i",
            &path.to_string_lossy(),
            "-vn", "-ac", "2", "-ar", "44100", "-f", "f32le", "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("FFmpeg fallback spawn failed: {e}"))?;

    let mut out = child.stdout.take().ok_or("Missing FFmpeg stdout")?;
    let mut az = StreamAnalyzer::new(44100, 2, full_dsp, buckets);
    let mut raw = vec![0u8; 65_536];
    let mut rem = Vec::with_capacity(8);
    let mut floats = Vec::with_capacity(16_384);

    loop {
        let n = out.read(&mut raw).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        let slice = &raw[..n];
        floats.clear();
        let start = if !rem.is_empty() {
            let need = (8 - rem.len()).min(slice.len());
            rem.extend_from_slice(&slice[..need]);
            if rem.len() == 8 {
                floats.push(f32::from_le_bytes([rem[0], rem[1], rem[2], rem[3]]));
                floats.push(f32::from_le_bytes([rem[4], rem[5], rem[6], rem[7]]));
                rem.clear();
            }
            need
        } else {
            0
        };
        let body = &slice[start..];
        let aligned = (body.len() / 8) * 8;
        for chunk in body[..aligned].chunks_exact(4) {
            floats.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        if aligned < body.len() {
            rem.extend_from_slice(&body[aligned..]);
        }
        if !floats.is_empty() {
            az.push_interleaved(&floats);
        }
    }
    let _ = child.wait();
    if az.total_frames == 0 {
        return Err("No audio stream found in file".into());
    }
    Ok(az.finish(buckets, "FFmpeg pipe + Rust DSP", started))
}

/// Instant pure-Rust waveform peak extraction (with automatic FFmpeg fallback for MKV/WebM/Opus).
pub fn fast_waveform(path: &Path, buckets: usize, custom_ffmpeg: &str) -> Result<Vec<f32>, String> {
    let t0 = Instant::now();
    if let Ok(a) = run_symphonia(path, buckets, false, t0) {
        return Ok(a.peaks);
    }
    run_ffmpeg_pipe(path, custom_ffmpeg, buckets, false, t0).map(|a| a.peaks)
}

/// Full pure-Rust single-pass audio intelligence (`LUFS`, `True Peak`, `LRA`, `BPM`, `Key/Camelot`, `peaks`).
pub fn analyze_audio_file(
    path: &Path,
    buckets: usize,
    custom_ffmpeg: &str,
) -> Result<AudioAnalysis, String> {
    let t0 = Instant::now();
    if let Ok(a) = run_symphonia(path, buckets, true, t0) {
        return Ok(a);
    }
    run_ffmpeg_pipe(path, custom_ffmpeg, buckets, true, t0)
}

/// Convert a `Vec<f32>` peak array into compact raw little-endian bytes for zero-copy IPC (`Float32Array`).
pub fn peaks_to_le_bytes(peaks: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(peaks.len() * 4);
    for &p in peaks {
        out.extend_from_slice(&p.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write_test_wav(path: &Path, sr: u32, mono: &[f32]) {
        let mut f = File::create(path).unwrap();
        let data_bytes = (mono.len() * 2) as u32;
        f.write_all(b"RIFF").unwrap();
        f.write_all(&(36 + data_bytes).to_le_bytes()).unwrap();
        f.write_all(b"WAVEfmt ").unwrap();
        f.write_all(&16u32.to_le_bytes()).unwrap();
        f.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
        f.write_all(&1u16.to_le_bytes()).unwrap(); // mono
        f.write_all(&sr.to_le_bytes()).unwrap();
        f.write_all(&(sr * 2).to_le_bytes()).unwrap();
        f.write_all(&2u16.to_le_bytes()).unwrap();
        f.write_all(&16u16.to_le_bytes()).unwrap();
        f.write_all(b"data").unwrap();
        f.write_all(&data_bytes.to_le_bytes()).unwrap();
        for &s in mono {
            let v = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
            f.write_all(&v.to_le_bytes()).unwrap();
        }
    }

    #[test]
    fn analyzes_a_major_chord_loudness_and_key_in_pure_rust() {
        let sr = 44_100u32;
        let len = (sr * 3) as usize;
        let mut pcm = Vec::with_capacity(len);
        for i in 0..len {
            let t = i as f32 / sr as f32;
            // A major triad: A3 (220), C#4 (277.18), E4 (329.63), A4 (440)
            let s = 0.20 * (2.0 * PI * 220.0 * t).sin()
                + 0.16 * (2.0 * PI * 277.18 * t).sin()
                + 0.16 * (2.0 * PI * 329.63 * t).sin()
                + 0.12 * (2.0 * PI * 440.0 * t).sin();
            pcm.push(s);
        }
        let tmp = std::env::temp_dir().join("amara_v4_test_amaj.wav");
        write_test_wav(&tmp, sr, &pcm);
        let res = analyze_audio_file(&tmp, 120, "").unwrap();
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(res.engine, "Rust Symphonia");
        assert_eq!(res.peaks.len(), 120);
        assert!(res.lufs_integrated > -25.0 && res.lufs_integrated < -5.0, "lufs={}", res.lufs_integrated);
        assert!(res.true_peak_dbtp > -10.0 && res.true_peak_dbtp <= 0.5, "tp={}", res.true_peak_dbtp);
        assert_eq!(res.key.as_deref(), Some("A major"));
        assert_eq!(res.camelot.as_deref(), Some("11B"));
    }

    #[test]
    fn detects_120_bpm_pulse_train() {
        let sr = 22_050u32;
        let dur_s = 8usize;
        let len = sr as usize * dur_s;
        let mut pcm = vec![0.0f32; len];
        let beat_samp = (sr as f64 * 0.5) as usize; // 120 BPM = 0.5s period
        for b in 0..(dur_s * 2) {
            let start = b * beat_samp;
            for k in 0..800 {
                if start + k >= len { break; }
                let env = (-(k as f32) / 140.0).exp();
                pcm[start + k] += 0.85 * env * (2.0 * PI * 180.0 * k as f32 / sr as f32).sin();
            }
        }
        let tmp = std::env::temp_dir().join("amara_v4_test_120bpm.wav");
        write_test_wav(&tmp, sr, &pcm);
        let res = analyze_audio_file(&tmp, 64, "").unwrap();
        let _ = std::fs::remove_file(&tmp);

        let bpm = res.bpm.expect("Expected BPM detection");
        assert!((bpm - 120.0).abs() <= 2.5, "got bpm={bpm}");
        assert_eq!(peaks_to_le_bytes(&res.peaks).len(), 64 * 4);
    }
}
