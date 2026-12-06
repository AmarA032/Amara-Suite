//! 100% Pure Rust MDX-Net Audio ONNX Engine (`rustfft`, ZERO Python!).
//!
//! Exact 1:1 port of `amara/ai.py` (`stft`, `istft`, `MdxStream`):
//! - 44.1 kHz stereo float32 streaming over FFmpeg raw `f32le` pipes (handles hour-long tracks with low RAM)
//! - Periodic Hann window, `HOP = 1024`, `center = True` reflect padding, exact `w^2` overlap-add
//! - Optional `denoise = true` phase-inversion cancellation `(y(x) - y(-x)) * 0.5` ("Best quality")
//! - Powers BOTH:
//!   - **Vocals Stem Splitter** (2-stem `Kim_Vocal_2` / `Inst_HQ_3` + 4-stem `vocals/drums/bass/other`)
//!   - **Voice Enhance De-Reverb & Studio** (`Reverb_HQ_By_FoxJoy.onnx` → clean dry audio!)

use crate::ai_engine::download_model;
use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, find_ffmpeg, probe_media, quiet_cmd};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::onnx_rt::{ensure_ort_dll, with_file_session};
use ort::session::Session;
use ort::value::TensorRef;
use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use std::f32::consts::PI;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::AppHandle;

pub const SR: u32 = 44100;
pub const HOP: usize = 1024;

#[derive(Debug, Clone, Copy)]
pub struct MdxSpec {
    pub id: &'static str,
    pub n_fft: usize,
    pub dim_f: usize,
    pub dim_t: usize,
    pub comp: f32,
    /// Name of the primary output stem (`vocals | instrumental | drums | bass | reverb`).
    pub primary_is_vocals: bool,
}

pub fn mdx_spec(id: &str) -> MdxSpec {
    match id {
        "instrumental" => MdxSpec {
            id: "instrumental", n_fft: 6144, dim_f: 3072, dim_t: 256, comp: 1.022, primary_is_vocals: false,
        },
        "drums" => MdxSpec {
            id: "drums", n_fft: 4096, dim_f: 2048, dim_t: 512, comp: 1.0, primary_is_vocals: false,
        },
        "bass" => MdxSpec {
            id: "bass", n_fft: 16384, dim_f: 2048, dim_t: 512, comp: 1.0, primary_is_vocals: false,
        },
        "reverb" => MdxSpec {
            id: "reverb", n_fft: 6144, dim_f: 3072, dim_t: 512, comp: 1.035, primary_is_vocals: false,
        },
        _ => MdxSpec {
            id: "vocals", n_fft: 7680, dim_f: 3072, dim_t: 256, comp: 1.009, primary_is_vocals: true,
        },
    }
}

fn periodic_hann(n_fft: usize) -> Vec<f32> {
    (0..n_fft)
        .map(|i| 0.5 - 0.5 * (2.0 * PI * i as f32 / n_fft as f32).cos())
        .collect()
}

#[inline]
fn reflect_sample(i: isize, len: usize) -> usize {
    if len <= 1 {
        return 0;
    }
    let m = (len - 1) as isize;
    let mut x = i;
    while x < 0 || x > m {
        if x < 0 {
            x = -x;
        }
        if x > m {
            x = 2 * m - x;
        }
    }
    x as usize
}

/// Reusable STFT / iSTFT engine using `rustfft` (exact match to `numpy.fft.rfft` / `irfft`).
pub struct StftEngine {
    pub n_fft: usize,
    pub win: Vec<f32>,
    pub win2: Vec<f32>,
    fwd: Arc<dyn Fft<f32>>,
    inv: Arc<dyn Fft<f32>>,
    scratch_fwd: Vec<Complex<f32>>,
    scratch_inv: Vec<Complex<f32>>,
    buf: Vec<Complex<f32>>,
}

impl StftEngine {
    pub fn new(n_fft: usize) -> Self {
        let win = periodic_hann(n_fft);
        let win2: Vec<f32> = win.iter().map(|&w| w * w).collect();
        let mut planner = FftPlanner::<f32>::new();
        let fwd = planner.plan_fft_forward(n_fft);
        let inv = planner.plan_fft_inverse(n_fft);
        let scratch_fwd = vec![Complex::new(0.0, 0.0); fwd.get_inplace_scratch_len()];
        let scratch_inv = vec![Complex::new(0.0, 0.0); inv.get_inplace_scratch_len()];
        let buf = vec![Complex::new(0.0, 0.0); n_fft];
        Self { n_fft, win, win2, fwd, inv, scratch_fwd, scratch_inv, buf }
    }

    /// Compute truncated complex STFT for stereo `[L, R]` (`len = chunk`) directly into MDX-Net
    /// `[1, 4, dim_f, n_frames]` layout: ch0=L.re, ch1=L.im, ch2=R.re, ch3=R.im.
    pub fn stft_mdx(&mut self, left: &[f32], right: &[f32], dim_f: usize) -> (usize, Vec<f32>) {
        let len = left.len();
        let pad = self.n_fft / 2;
        let padded_len = len + 2 * pad;
        let n_frames = 1 + (padded_len - self.n_fft) / HOP;
        let plane = dim_f * n_frames;
        let mut out = vec![0.0f32; 4 * plane];

        for (ch, sig) in [left, right].iter().enumerate() {
            let re_base = (ch * 2) * plane;
            let im_base = (ch * 2 + 1) * plane;
            for t in 0..n_frames {
                let start = (t * HOP) as isize - pad as isize;
                for i in 0..self.n_fft {
                    let s = sig[reflect_sample(start + i as isize, len)];
                    self.buf[i] = Complex::new(s * self.win[i], 0.0);
                }
                self.fwd.process_with_scratch(&mut self.buf, &mut self.scratch_fwd);
                for f in 0..dim_f {
                    let c = self.buf[f];
                    out[re_base + f * n_frames + t] = c.re;
                    out[im_base + f * n_frames + t] = c.im;
                }
            }
        }
        (n_frames, out)
    }

    /// Invert MDX-Net `[4, dim_f, n_frames]` spectrum back into stereo `(L, R)` of exact `length`
    /// using Hermitian symmetry so full-size complex IFFT reproduces `numpy.fft.irfft` identically.
    pub fn istft_mdx(&mut self, y: &[f32], dim_f: usize, n_frames: usize, length: usize) -> (Vec<f32>, Vec<f32>) {
        let total = self.n_fft + HOP * n_frames.saturating_sub(1);
        let plane = dim_f * n_frames;
        let inv_n = 1.0 / self.n_fft as f32;
        let half = self.n_fft / 2;
        let mut norm = vec![0.0f32; total];
        for t in 0..n_frames {
            let off = t * HOP;
            for i in 0..self.n_fft {
                norm[off + i] += self.win2[i];
            }
        }
        let mut out_l = vec![0.0f32; total];
        let mut out_r = vec![0.0f32; total];

        for (ch, dst) in [&mut out_l, &mut out_r].into_iter().enumerate() {
            let re_base = (ch * 2) * plane;
            let im_base = (ch * 2 + 1) * plane;
            for t in 0..n_frames {
                self.buf.fill(Complex::new(0.0, 0.0));
                for f in 0..dim_f.min(half + 1) {
                    let re = y[re_base + f * n_frames + t];
                    let im = y[im_base + f * n_frames + t];
                    self.buf[f] = Complex::new(re, im);
                    if f > 0 && f < half {
                        self.buf[self.n_fft - f] = Complex::new(re, -im);
                    }
                }
                self.buf[0].im = 0.0;
                if half < self.n_fft {
                    self.buf[half].im = 0.0;
                }
                self.inv.process_with_scratch(&mut self.buf, &mut self.scratch_inv);
                let off = t * HOP;
                for i in 0..self.n_fft {
                    dst[off + i] += (self.buf[i].re * inv_n) * self.win[i];
                }
            }
        }

        let pad = self.n_fft / 2;
        let mut l = vec![0.0f32; length];
        let mut r = vec![0.0f32; length];
        for i in 0..length {
            let d = norm[pad + i].max(1e-8);
            l[i] = out_l[pad + i] / d;
            r[i] = out_r[pad + i] / d;
        }
        (l, r)
    }
}

/// Core streaming MDX-Net separator (`amara/ai.py::MdxStream`), callable from tests & pipes.
pub struct MdxStream {
    spec: MdxSpec,
    chunk: usize,
    trim: usize,
    gen: usize,
    denoise: bool,
    stft: StftEngine,
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    fed: usize,
    emitted: usize,
    in_name: String,
}

impl MdxStream {
    pub fn new(model_id: &str, in_name: String, denoise: bool) -> Self {
        let spec = mdx_spec(model_id);
        let chunk = HOP * (spec.dim_t - 1);
        let trim = spec.n_fft / 2;
        let gen = chunk - 2 * trim;
        Self {
            spec,
            chunk,
            trim,
            gen,
            denoise,
            stft: StftEngine::new(spec.n_fft),
            buf_l: vec![0.0f32; trim],
            buf_r: vec![0.0f32; trim],
            fed: 0,
            emitted: 0,
            in_name,
        }
    }

    fn run_chunk(&mut self, sess: &mut Session) -> Result<([Vec<f32>; 2], [Vec<f32>; 2]), String> {
        let seg_l = &self.buf_l[..self.chunk];
        let seg_r = &self.buf_r[..self.chunk];
        let (n_frames, x) = self.stft.stft_mdx(seg_l, seg_r, self.spec.dim_f);
        let shape = [1usize, 4, self.spec.dim_f, n_frames];

        let mut y = {
            let t = TensorRef::from_array_view((shape, x.as_slice())).map_err(|e| format!("MDX tensor: {e}"))?;
            let outs = sess
                .run(ort::inputs![self.in_name.as_str() => t])
                .map_err(|e| format!("MDX inference failed ({}): {e}", self.spec.id))?;
            let (_sh, sl) = outs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            sl.to_vec()
        };

        if self.denoise {
            let neg_x: Vec<f32> = x.iter().map(|&v| -v).collect();
            let t_neg = TensorRef::from_array_view((shape, neg_x.as_slice())).map_err(|e| e.to_string())?;
            let outs = sess
                .run(ort::inputs![self.in_name.as_str() => t_neg])
                .map_err(|e| format!("MDX denoise pass failed: {e}"))?;
            let (_sh, sl) = outs[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            for (dst, &nv) in y.iter_mut().zip(sl.iter()) {
                *dst = (*dst - nv) * 0.5;
            }
        }

        let (wl, wr) = self.stft.istft_mdx(&y, self.spec.dim_f, n_frames, self.chunk);
        let comp = self.spec.comp;
        let mut pl = Vec::with_capacity(self.gen);
        let mut pr = Vec::with_capacity(self.gen);
        let mut sl = Vec::with_capacity(self.gen);
        let mut sr = Vec::with_capacity(self.gen);
        for i in 0..self.gen {
            let idx = self.trim + i;
            let pv_l = wl[idx] * comp;
            let pv_r = wr[idx] * comp;
            pl.push(pv_l);
            pr.push(pv_r);
            sl.push(seg_l[idx] - pv_l);
            sr.push(seg_r[idx] - pv_r);
        }
        Ok(([pl, pr], [sl, sr]))
    }

    pub fn feed<F>(&mut self, left: &[f32], right: &[f32], sess: &mut Session, mut on_block: F) -> Result<(), String>
    where
        F: FnMut(&[f32], &[f32], &[f32], &[f32]) -> Result<(), String>,
    {
        self.buf_l.extend_from_slice(left);
        self.buf_r.extend_from_slice(right);
        self.fed += left.len();
        self.drain(sess, false, &mut on_block)
    }

    pub fn flush<F>(&mut self, sess: &mut Session, mut on_block: F) -> Result<(), String>
    where
        F: FnMut(&[f32], &[f32], &[f32], &[f32]) -> Result<(), String>,
    {
        let rem = self.buf_l.len().saturating_sub(self.trim);
        let need = self.trim + self.gen - (rem % self.gen) + self.chunk;
        self.buf_l.resize(self.buf_l.len() + need, 0.0);
        self.buf_r.resize(self.buf_r.len() + need, 0.0);
        self.drain(sess, true, &mut on_block)
    }

    fn drain<F>(&mut self, sess: &mut Session, final_pass: bool, on_block: &mut F) -> Result<(), String>
    where
        F: FnMut(&[f32], &[f32], &[f32], &[f32]) -> Result<(), String>,
    {
        while self.buf_l.len() >= self.chunk {
            let ([pl, pr], [sl, sr]) = self.run_chunk(sess)?;
            let keep = self.gen.min(self.fed.saturating_sub(self.emitted));
            if keep > 0 {
                on_block(&pl[..keep], &pr[..keep], &sl[..keep], &sr[..keep])?;
                self.emitted += keep;
            }
            self.buf_l.drain(..self.gen);
            self.buf_r.drain(..self.gen);
            if final_pass && self.emitted >= self.fed {
                break;
            }
        }
        Ok(())
    }
}

fn write_interleaved_f32(w: &mut impl Write, l: &[f32], r: &[f32], scratch: &mut Vec<u8>) -> Result<(), String> {
    scratch.clear();
    scratch.reserve(l.len() * 8);
    for (&lv, &rv) in l.iter().zip(r.iter()) {
        scratch.extend_from_slice(&lv.to_le_bytes());
        scratch.extend_from_slice(&rv.to_le_bytes());
    }
    w.write_all(scratch).map_err(|e| format!("Audio pipe write error: {e}"))
}

fn audio_enc_args(fmt: &str) -> (&'static str, Vec<String>) {
    match fmt {
        "flac" => ("flac", vec!["-c:a".into(), "flac".into()]),
        "mp3" => ("mp3", vec!["-c:a".into(), "libmp3lame".into(), "-b:a".into(), "320k".into()]),
        _ => ("wav", vec!["-c:a".into(), "pcm_s16le".into()]),
    }
}

/// Stream `src` through one MDX-Net ONNX model, optionally writing primary and/or secondary WAV/FLAC/MP3.
#[allow(clippy::too_many_arguments)]
fn stream_single_mdx_blocking(
    ff: &Path,
    dll: &Path,
    model_id: &str,
    model_path: &Path,
    src: &Path,
    prim_out: Option<(&Path, &[String])>,
    sec_out: Option<(&Path, &[String])>,
    denoise: bool,
    dur: f64,
    pct_base: f64,
    pct_span: f64,
    use_gpu: bool,
    app: &AppHandle,
    job_id: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    let skey = format!("mdx:{model_id}:{}", if use_gpu { "gpu" } else { "cpu" });
    with_file_session(dll, &skey, model_path, use_gpu, |sess, dev| {
        let dev_lbl = dev.to_string();
        let in_name = sess.inputs()[0].name().to_string();
        let mut dec = quiet_cmd(ff)
            .args([
                "-hide_banner", "-loglevel", "error",
                "-i", &clean_win_path(src),
                "-vn", "-ac", "2", "-ar", &SR.to_string(),
                "-f", "f32le", "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Audio decoder failed: {e}"))?;

        let spawn_enc = |target: Option<(&Path, &[String])>| -> Result<Option<std::process::Child>, String> {
            let Some((path, enc_a)) = target else { return Ok(None); };
            let mut a = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
                "-f".into(), "f32le".into(), "-ar".into(), SR.to_string(), "-ac".into(), "2".into(),
                "-i".into(), "pipe:0".into(),
            ];
            a.extend(enc_a.iter().cloned());
            a.push(clean_win_path(path));
            let c = quiet_cmd(ff)
                .args(&a)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Audio encoder failed: {e}"))?;
            Ok(Some(c))
        };

        let mut enc_p = spawn_enc(prim_out)?;
        let mut enc_s = spawn_enc(sec_out)?;
        let mut stdin_p = enc_p.as_mut().and_then(|c| c.stdin.take());
        let mut stdin_s = enc_s.as_mut().and_then(|c| c.stdin.take());
        let mut stdout = dec.stdout.take().ok_or("Missing decoder stdout")?;

        let mut stream = MdxStream::new(model_id, in_name, denoise);
        let block_samples = SR as usize * 4;
        let mut raw_buf = vec![0u8; block_samples * 8];
        let mut left = Vec::with_capacity(block_samples);
        let mut right = Vec::with_capacity(block_samples);
        let mut w_scratch = Vec::new();
        let total_samples = if dur > 0.1 { (dur * SR as f64) as usize } else { 0 };
        let mut done_samples = 0usize;

        let res = (|| -> Result<(), String> {
            let mut carry = Vec::<u8>::new();
            loop {
                if cancel.load(Ordering::Relaxed) {
                    return Err("CANCELLED".into());
                }
                let n = stdout.read(&mut raw_buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                carry.extend_from_slice(&raw_buf[..n]);
                let usable = (carry.len() / 8) * 8;
                if usable == 0 {
                    continue;
                }
                left.clear();
                right.clear();
                for frame in carry[..usable].chunks_exact(8) {
                    left.push(f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]));
                    right.push(f32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]));
                }
                carry.drain(..usable);
                let n_smp = left.len();
                stream.feed(&left, &right, sess, |pl, pr, sl, sr| {
                    if cancel.load(Ordering::Relaxed) {
                        return Err("CANCELLED".into());
                    }
                    if let Some(wp) = stdin_p.as_mut() {
                        write_interleaved_f32(wp, pl, pr, &mut w_scratch)?;
                    }
                    if let Some(ws) = stdin_s.as_mut() {
                        write_interleaved_f32(ws, sl, sr, &mut w_scratch)?;
                    }
                    Ok(())
                })?;
                done_samples += n_smp;
                if total_samples > 0 {
                    let frac = (done_samples as f64 / total_samples as f64).min(0.96);
                    emit_progress(app, JobProgressEvent {
                        job_id: job_id.to_string(),
                        pct: (pct_base + frac * pct_span).clamp(0.0, 99.5),
                        speed: format!("{model_id} · {dev_lbl}"),
                        fps: String::new(),
                        eta_sec: None,
                        pass: 1,
                    });
                }
            }
            stream.flush(sess, |pl, pr, sl, sr| {
                if cancel.load(Ordering::Relaxed) {
                    return Err("CANCELLED".into());
                }
                if let Some(wp) = stdin_p.as_mut() {
                    write_interleaved_f32(wp, pl, pr, &mut w_scratch)?;
                }
                if let Some(ws) = stdin_s.as_mut() {
                    write_interleaved_f32(ws, sl, sr, &mut w_scratch)?;
                }
                Ok(())
            })
        })();

        drop(stdin_p);
        drop(stdin_s);
        if res.is_err() {
            let _ = dec.kill();
            if let Some(ref mut c) = enc_p { let _ = c.kill(); }
            if let Some(ref mut c) = enc_s { let _ = c.kill(); }
        }
        let _ = dec.wait();
        if let Some(mut c) = enc_p {
            let st = c.wait().map_err(|e| e.to_string())?;
            if res.is_ok() && !st.success() {
                return Err(format!("Primary stem encode failed ({:?}).", st.code()));
            }
        }
        if let Some(mut c) = enc_s {
            let st = c.wait().map_err(|e| e.to_string())?;
            if res.is_ok() && !st.success() {
                return Err(format!("Secondary stem encode failed ({:?}).", st.code()));
            }
        }
        res?;
        Ok(dev_lbl)
    })
}

/// Remove room reverb from `src` into a clean 44.1 kHz stereo PCM WAV (`dst`) using `Reverb_HQ_By_FoxJoy.onnx`.
pub async fn run_dereverb_wav(
    app: &AppHandle,
    job_id: &str,
    ff: &Path,
    src: &Path,
    dst: &Path,
    dur: f64,
    pct_base: f64,
    pct_span: f64,
    use_gpu: bool,
    cancel: &Arc<AtomicBool>,
) -> Result<String, String> {
    let dll = ensure_ort_dll(app, job_id, cancel).await?;
    let rev_model = PathBuf::from(download_model(app.clone(), job_id.to_string(), "reverb".into(), cancel.clone()).await?);
    emit_log(app, job_id, "Running UVR De-Reverb HQ (pure Rust MDX-Net)…");

    let ff_c = ff.to_path_buf();
    let src_c = src.to_path_buf();
    let dst_c = dst.to_path_buf();
    let app_c = app.clone();
    let jid_c = job_id.to_string();
    let cancel_c = cancel.clone();

    tokio::task::spawn_blocking(move || {
        let pcm = vec!["-c:a".to_string(), "pcm_s16le".to_string()];
        // `Reverb_HQ_By_FoxJoy`: primary = reverb tail, secondary (mix - reverb) = clean dry voice!
        stream_single_mdx_blocking(
            &ff_c, &dll, "reverb", &rev_model, &src_c,
            None, Some((&dst_c, &pcm)),
            false, dur, pct_base, pct_span, use_gpu, &app_c, &jid_c, &cancel_c,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone)]
pub struct VocalsParams {
    pub job_id: String,
    pub path: String,
    /// "2" | "4"
    pub stems: String,
    /// vocals | instrumental (for 2-stem mode)
    pub model: String,
    /// both | vocals | inst
    pub save_which: String,
    /// wav | flac | mp3
    pub format: String,
    /// Phase-inversion denoise pass ("Best quality")
    pub best_quality: bool,
    /// When source is a video, also mux instrumental audio back into a lossless karaoke video
    pub karaoke: bool,
    pub use_gpu: bool,
    pub out_dir: String,
    pub custom_ff: String,
}

pub async fn run_vocals_native(
    app: AppHandle,
    params: VocalsParams,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let ff = find_ffmpeg(&params.custom_ff).ok_or("FFmpeg not found.")?;
    let src = PathBuf::from(&params.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let info = probe_media(&params.path, &params.custom_ff)?;
    if !info.has_audio {
        return Err("This file has no audio.".into());
    }

    let dll = ensure_ort_dll(&app, &params.job_id, &cancel).await?;
    let (ext, enc_args) = audio_enc_args(&params.format);

    if params.stems == "4" {
        // 4-stem: vocals (Kim_Vocal_2) -> drums (kuielab_a_drums) -> bass (kuielab_a_bass) -> other = residual!
        let m_voc = PathBuf::from(download_model(app.clone(), params.job_id.clone(), "vocals".into(), cancel.clone()).await?);
        let m_drm = PathBuf::from(download_model(app.clone(), params.job_id.clone(), "drums".into(), cancel.clone()).await?);
        let m_bas = PathBuf::from(download_model(app.clone(), params.job_id.clone(), "bass".into(), cancel.clone()).await?);

        let stem_name = src.file_stem().and_then(|s| s.to_str()).unwrap_or("track");
        let base_dir = if !params.out_dir.trim().is_empty() {
            PathBuf::from(params.out_dir.trim())
        } else {
            crate::settings::desktop_dir()
        };
        let mut folder = base_dir.join(format!("{stem_name}_stems"));
        let mut idx = 2usize;
        while folder.exists() {
            folder = base_dir.join(format!("{stem_name}_stems_{idx}"));
            idx += 1;
        }
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;

        let tmp = std::env::temp_dir().join(format!("amara_v4_stems_{}", params.job_id));
        let _ = fs::create_dir_all(&tmp);
        let rem1 = tmp.join("no_vocals.wav");
        let rem2 = tmp.join("no_voc_drums.wav");
        let out_voc = folder.join(format!("vocals.{ext}"));
        let out_drm = folder.join(format!("drums.{ext}"));
        let out_bas = folder.join(format!("bass.{ext}"));
        let out_oth = folder.join(format!("other.{ext}"));

        let pcm = vec!["-c:a".to_string(), "pcm_s16le".to_string()];
        let app_c = app.clone();
        let jid = params.job_id.clone();
        let cancel_c = cancel.clone();
        let best = params.best_quality;
        let dur = info.duration;

        emit_log(&app, &params.job_id, "1/3 · Separating vocals (Kim_Vocal_2)…");
        let ov_c = out_voc.clone();
        let od_c = out_drm.clone();
        let ob_c = out_bas.clone();
        let oo_c = out_oth.clone();
        let r1_c = rem1.clone();
        let r2_c = rem2.clone();
        let use_gpu = params.use_gpu;
        let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
            let dev = stream_single_mdx_blocking(
                &ff, &dll, "vocals", &m_voc, &src,
                Some((&ov_c, &enc_args)), Some((&r1_c, &pcm)),
                best, dur, 2.0, 32.0, use_gpu, &app_c, &jid, &cancel_c,
            )?;
            emit_log(&app_c, &jid, "2/3 · Separating drums (kuielab_a_drums)…");
            stream_single_mdx_blocking(
                &ff, &dll, "drums", &m_drm, &r1_c,
                Some((&od_c, &enc_args)), Some((&r2_c, &pcm)),
                best, dur, 34.0, 32.0, use_gpu, &app_c, &jid, &cancel_c,
            )?;
            emit_log(&app_c, &jid, "3/3 · Separating bass & other (kuielab_a_bass)…");
            stream_single_mdx_blocking(
                &ff, &dll, "bass", &m_bas, &r2_c,
                Some((&ob_c, &enc_args)), Some((&oo_c, &enc_args)),
                best, dur, 66.0, 33.0, use_gpu, &app_c, &jid, &cancel_c,
            )?;
            Ok(dev)
        })
        .await
        .map_err(|e| e.to_string())?;
        let _ = fs::remove_dir_all(&tmp);
        let dev_lbl = match res {
            Ok(d) => d,
            Err(e) => {
                let _ = fs::remove_dir_all(&folder);
                return Err(e);
            }
        };

        let after: u64 = [&out_voc, &out_drm, &out_bas, &out_oth]
            .iter()
            .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
            .sum();
        emit_progress(&app, JobProgressEvent {
            job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
        });
        return Ok(MediaJobResult {
            job_id: params.job_id,
            tool: "vocals".into(),
            output_name: out_voc.file_name().and_then(|n| n.to_str()).unwrap_or("vocals").into(),
            output_path: clean_win_path(&out_voc),
            before_bytes: before,
            after_bytes: after,
            elapsed_sec: started.elapsed().as_secs_f64(),
            summary: format!("4 stems ({}) · {dev_lbl}", ext.to_uppercase()),
        });
    }

    // 2-stem separation (`vocals` Kim_Vocal_2 or `instrumental` Inst_HQ_3)
    let mid = if params.model == "instrumental" { "instrumental" } else { "vocals" };
    let sp = mdx_spec(mid);
    let m_path = PathBuf::from(download_model(app.clone(), params.job_id.clone(), mid.into(), cancel.clone()).await?);

    let want_voc = !matches!(params.save_which.as_str(), "inst" | "music");
    let want_inst = params.save_which != "vocals" || (params.karaoke && info.has_video);
    let out_voc = unique_output_path(&src, &params.out_dir, "_vocals", ext);
    let out_inst = unique_output_path(&src, &params.out_dir, "_instrumental", ext);

    emit_log(&app, &params.job_id, format!("Separating 2 stems with {mid} (pure Rust MDX-Net)…"));
    let app_c = app.clone();
    let jid = params.job_id.clone();
    let cancel_c = cancel.clone();
    let ov_c = out_voc.clone();
    let oi_c = out_inst.clone();
    let ff_c = ff.clone();
    let src_c = src.clone();
    let best = params.best_quality;
    let use_gpu = params.use_gpu;
    let dur = info.duration;
    let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let (p_opt, s_opt) = if sp.primary_is_vocals {
            (
                if want_voc { Some((ov_c.as_path(), enc_args.as_slice())) } else { None },
                if want_inst { Some((oi_c.as_path(), enc_args.as_slice())) } else { None },
            )
        } else {
            (
                if want_inst { Some((oi_c.as_path(), enc_args.as_slice())) } else { None },
                if want_voc { Some((ov_c.as_path(), enc_args.as_slice())) } else { None },
            )
        };
        stream_single_mdx_blocking(
            &ff_c, &dll, mid, &m_path, &src_c,
            p_opt, s_opt,
            best, dur, 2.0, 92.0, use_gpu, &app_c, &jid, &cancel_c,
        )
    })
    .await
    .map_err(|e| e.to_string())?;

    let dev_lbl = match res {
        Ok(d) => d,
        Err(e) => {
            if want_voc { let _ = fs::remove_file(&out_voc); }
            if want_inst { let _ = fs::remove_file(&out_inst); }
            return Err(e);
        }
    };

    let mut karaoke_out: Option<PathBuf> = None;
    if params.karaoke && info.has_video && out_inst.is_file() {
        let k_path = unique_output_path(&src, &params.out_dir, "_karaoke", "mp4");
        emit_log(&app, &params.job_id, "Muxing lossless karaoke video…");
        let st = quiet_cmd(&ff)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", &clean_win_path(&src),
                "-i", &clean_win_path(&out_inst),
                "-map", "0:v:0", "-map", "1:a:0",
                "-c:v", "copy", "-c:a", "aac", "-b:a", "256k",
                "-movflags", "+faststart", "-shortest",
                &clean_win_path(&k_path),
            ])
            .status();
        if st.map(|s| s.success()).unwrap_or(false) && k_path.is_file() {
            karaoke_out = Some(k_path);
        }
    }

    let primary_file = karaoke_out.as_ref().unwrap_or(if want_voc { &out_voc } else { &out_inst });
    let after = (if want_voc { fs::metadata(&out_voc).map(|m| m.len()).unwrap_or(0) } else { 0 })
        + (if want_inst { fs::metadata(&out_inst).map(|m| m.len()).unwrap_or(0) } else { 0 });
    let count_lbl = if want_voc && want_inst { "2 stems" } else if want_voc { "Vocals" } else { "Instrumental" };
    emit_progress(&app, JobProgressEvent {
        job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
    });
    Ok(MediaJobResult {
        job_id: params.job_id,
        tool: "vocals".into(),
        output_name: primary_file.file_name().and_then(|n| n.to_str()).unwrap_or("stems").into(),
        output_path: clean_win_path(primary_file),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("{count_lbl} ({}) · {dev_lbl}", ext.to_uppercase()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stft_istft_roundtrips_stereo_sine_wave() {
        let n_fft = 4096;
        let len = HOP * 15;
        let left: Vec<f32> = (0..len).map(|i| (2.0 * PI * 440.0 * i as f32 / SR as f32).sin() * 0.6).collect();
        let right: Vec<f32> = (0..len).map(|i| (2.0 * PI * 660.0 * i as f32 / SR as f32).cos() * 0.4).collect();
        let mut eng = StftEngine::new(n_fft);
        let (nf, spec) = eng.stft_mdx(&left, &right, n_fft / 2 + 1);
        let (rl, rr) = eng.istft_mdx(&spec, n_fft / 2 + 1, nf, len);
        let mut max_err = 0.0f32;
        for i in 1024..(len - 1024) {
            max_err = max_err.max((left[i] - rl[i]).abs()).max((right[i] - rr[i]).abs());
        }
        assert!(max_err < 1e-4, "STFT/iSTFT roundtrip error too high: {max_err}");
    }
}
