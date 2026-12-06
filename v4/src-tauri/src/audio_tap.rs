//! Pure-Rust system audio loopback listener for Ufuk's music-reactive horizon.
//!
//! Direct 1:1 port of v3 `amara/audio_tap.py` + `amara/widgets/visualizer.py` (`Bars.step`):
//! - Windows shared-mode WASAPI loopback via `ole32.dll` COM vtables (zero extra crates,
//!   zero microphone permission prompt, never records or writes audio to disk).
//! - Automatically recovers if the default output device changes (e.g. speakers <-> headset).
//! - 24 log-spaced FFT bands (40 Hz - 12 kHz) using `rustfft` (`opt-level = 3`), +3 dB/octave
//!   tilt, automatic gain (`PEAK_FALL_DB = 8.0`, `RANGE_DB = 45.0`), and per-band dynamic
//!   range tracking so compressed loud tracks still punch on every beat.
//! - Emits zero Tauri events during silence, and shuts down the capture thread completely
//!   when disabled, minimized to tray, or when Ufuk mode is turned off.

use rustfft::{num_complex::Complex, Fft, FftPlanner};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const BANDS: usize = 24;
const F_MIN: f64 = 40.0;
const F_MAX: f64 = 12_000.0;
const SILENT_RMS: f32 = 0.000_316_227_76; // 10^(-70/20) (-70 dBFS)
const RANGE_DB: f64 = 45.0;
const PEAK_FALL_DB: f64 = 8.0;

// Per-band dynamic range tracking from v3 `amara/widgets/visualizer.py` (`Bars`)
const HI_FALL: f64 = 0.6;
const LO_RISE: f64 = 0.3;
const DYN_MIN: f64 = 0.06;
const W_RAW: f64 = 0.30;
const W_BAND: f64 = 0.45;
const W_ALL: f64 = 0.12;
const BAR_ATTACK: f64 = 0.012;
const BAR_RELEASE: f64 = 0.07;

#[derive(Debug, Clone, Serialize)]
pub struct AudioVizFrame {
    pub bars: [f32; BANDS],
    pub bass: f32,
    pub alpha: f32,
}

/// 24-band log-spaced spectrum analyzer matching v3 `audio_tap.Analyzer`.
pub struct Analyzer {
    edges: [f64; BANDS + 1],
    rate: u32,
    n: usize,
    hop: usize,
    win: Vec<f32>,
    band_bins: Vec<Vec<usize>>,
    tilt: [f64; BANDS],
    ring: Vec<f32>,
    ring_pos: usize,
    filled: usize,
    since: usize,
    fft: Option<Arc<dyn Fft<f32>>>,
    fft_buf: Vec<Complex<f32>>,
    fft_scratch: Vec<Complex<f32>>,
    levels: [f64; BANDS],
    peak_db: f64,
    quiet_samples: u64,
}

impl Analyzer {
    pub fn new() -> Self {
        let mut edges = [0.0; BANDS + 1];
        let ratio = F_MAX / F_MIN;
        for (i, e) in edges.iter_mut().enumerate() {
            *e = F_MIN * ratio.powf(i as f64 / BANDS as f64);
        }
        Self {
            edges,
            rate: 0,
            n: 0,
            hop: 1,
            win: Vec::new(),
            band_bins: Vec::new(),
            tilt: [0.0; BANDS],
            ring: Vec::new(),
            ring_pos: 0,
            filled: 0,
            since: 0,
            fft: None,
            fft_buf: Vec::new(),
            fft_scratch: Vec::new(),
            levels: [0.0; BANDS],
            peak_db: -60.0,
            quiet_samples: 1_000_000_000,
        }
    }

    fn setup(&mut self, rate: u32) {
        let r = rate.max(8_000);
        self.rate = r;
        let min_len = ((r as f64) * 0.085).ceil().max(256.0) as usize;
        let n = min_len.next_power_of_two();
        self.n = n;
        self.hop = (r as usize / 40).max(1);

        let denom = (n.saturating_sub(1)).max(1) as f64;
        self.win = (0..n)
            .map(|i| (0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / denom).cos()) as f32)
            .collect();

        let half = n / 2 + 1;
        let bin_hz = r as f64 / n as f64;
        self.band_bins.clear();
        for b in 0..BANDS {
            let lo = self.edges[b];
            let hi = self.edges[b + 1];
            let mut idx = Vec::new();
            for k in 0..half {
                let f = k as f64 * bin_hz;
                if f >= lo && f < hi {
                    idx.push(k);
                }
            }
            if idx.is_empty() {
                let center = (lo * hi).sqrt();
                let nearest = ((center / bin_hz).round() as usize).min(half - 1);
                idx.push(nearest);
            }
            self.band_bins.push(idx);
            let center = (lo * hi).sqrt();
            self.tilt[b] = 3.0 * (center / 1000.0).log2();
        }

        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(n);
        let scratch_len = fft.get_inplace_scratch_len();
        self.fft = Some(fft);
        self.fft_buf = vec![Complex::new(0.0, 0.0); n];
        self.fft_scratch = vec![Complex::new(0.0, 0.0); scratch_len];
        self.ring = vec![0.0; n];
        self.ring_pos = 0;
        self.filled = 0;
        self.since = 0;
    }

    /// Feed mono PCM samples in `[-1.0, 1.0]`. Returns `true` if a new FFT frame ran.
    pub fn feed(&mut self, samples: &[f32], rate: u32) -> bool {
        if samples.is_empty() || rate == 0 {
            return false;
        }
        if rate != self.rate {
            self.setup(rate);
        }
        let mut sq = 0.0f64;
        for &s in samples {
            let v = if s.is_finite() { s } else { 0.0 };
            sq += (v as f64) * (v as f64);
        }
        let rms = (sq / samples.len() as f64).sqrt() as f32;
        if rms < SILENT_RMS {
            self.quiet_samples = self.quiet_samples.saturating_add(samples.len() as u64);
        } else {
            self.quiet_samples = 0;
        }

        let n = self.n;
        if samples.len() >= n {
            let tail = &samples[samples.len() - n..];
            for (dst, &src) in self.ring.iter_mut().zip(tail.iter()) {
                *dst = if src.is_finite() { src } else { 0.0 };
            }
            self.ring_pos = 0;
            self.filled = n;
        } else {
            for &src in samples {
                self.ring[self.ring_pos] = if src.is_finite() { src } else { 0.0 };
                self.ring_pos += 1;
                if self.ring_pos == n {
                    self.ring_pos = 0;
                }
            }
            self.filled = (self.filled + samples.len()).min(n);
        }

        self.since += samples.len();
        if self.since >= self.hop && self.filled == n {
            let dt = self.since as f64 / self.rate as f64;
            self.analyze(dt);
            self.since = 0;
            return true;
        }
        false
    }

    fn analyze(&mut self, dt: f64) {
        let mut target = [0.0f64; BANDS];
        let silent_limit = (0.3 * self.rate as f64) as u64;
        if self.quiet_samples <= silent_limit {
            let n = self.n;
            let start = self.ring_pos;
            for i in 0..n {
                let s = self.ring[(start + i) % n];
                self.fft_buf[i] = Complex::new(s * self.win[i], 0.0);
            }
            if let Some(fft) = &self.fft {
                fft.process_with_scratch(&mut self.fft_buf, &mut self.fft_scratch);
            }
            let norm = (n as f64) * (n as f64);
            let mut db = [-200.0f64; BANDS];
            let mut db_max = -200.0f64;
            for b in 0..BANDS {
                let bins = &self.band_bins[b];
                let mut sum = 0.0f64;
                for &k in bins {
                    let c = self.fft_buf[k];
                    sum += ((c.re as f64) * (c.re as f64) + (c.im as f64) * (c.im as f64)) / norm;
                }
                let mean_p = sum / bins.len().max(1) as f64;
                let v = 10.0 * (mean_p + 1e-20).log10() + self.tilt[b];
                db[b] = v;
                if v > db_max {
                    db_max = v;
                }
            }
            self.peak_db = db_max
                .max(self.peak_db - PEAK_FALL_DB * dt)
                .max(-100.0);
            let floor = self.peak_db - RANGE_DB;
            for b in 0..BANDS {
                target[b] = ((db[b] - floor) / RANGE_DB).clamp(0.0, 1.0);
            }
        }
        let rise = 1.0 - (-dt / 0.015).exp();
        let fall = 1.0 - (-dt / 0.10).exp();
        for b in 0..BANDS {
            let k = if target[b] > self.levels[b] { rise } else { fall };
            self.levels[b] += (target[b] - self.levels[b]) * k;
        }
    }

    pub fn levels(&self) -> &[f64; BANDS] {
        &self.levels
    }

    pub fn loud(&self) -> bool {
        self.rate > 0 && self.quiet_samples < ((1.5 * self.rate as f64) as u64)
    }

    pub fn bass(&self) -> f32 {
        let mut m = 0.0f64;
        for &v in &self.levels[..5] {
            if v > m {
                m = v;
            }
        }
        m.clamp(0.0, 1.0) as f32
    }
}

/// Per-band dynamic range tracker matching v3 `amara/widgets/visualizer.py` (`Bars.step`).
pub struct BarsEnv {
    shown: [f64; BANDS],
    hi: [f64; BANDS],
    lo: [f64; BANDS],
    alpha: f64,
}

impl BarsEnv {
    pub fn new() -> Self {
        Self {
            shown: [0.0; BANDS],
            hi: [0.0; BANDS],
            lo: [0.0; BANDS],
            alpha: 0.0,
        }
    }

    pub fn step(&mut self, dt: f64, levels: &[f64; BANDS], loud: bool) {
        let dt = dt.clamp(0.001, 0.1);
        if loud {
            self.alpha = (self.alpha + dt / 0.35).min(1.0);
        } else {
            self.alpha = (self.alpha - dt / 0.90).max(0.0);
        }
        let mut dyn_v = [0.0f64; BANDS];
        let mut dyn_sum = 0.0f64;
        for b in 0..BANDS {
            let lv = levels[b];
            self.hi[b] = lv.max(self.hi[b] - dt * HI_FALL);
            self.lo[b] = lv.min(self.lo[b] + dt * LO_RISE);
            let span = (self.hi[b] - self.lo[b]).max(DYN_MIN);
            let d = ((lv - self.lo[b]) / span).clamp(0.0, 1.0);
            dyn_v[b] = d;
            dyn_sum += d;
        }
        let dyn_mean = dyn_sum / BANDS as f64;
        let k_up = (dt / BAR_ATTACK).min(1.0);
        let k_dn = (dt / BAR_RELEASE).min(1.0);
        for b in 0..BANDS {
            let lv = levels[b];
            let target = (W_RAW * lv * lv + W_BAND * dyn_v[b] + W_ALL * dyn_mean).clamp(0.0, 1.0);
            let k = if target > self.shown[b] { k_up } else { k_dn };
            self.shown[b] += (target - self.shown[b]) * k;
        }
    }

    pub fn snapshot(&self, bass: f32) -> AudioVizFrame {
        let mut bars = [0.0f32; BANDS];
        for b in 0..BANDS {
            bars[b] = ((self.shown[b].clamp(0.0, 1.0) * 1000.0).round() / 1000.0) as f32;
        }
        AudioVizFrame {
            bars,
            bass: ((bass.clamp(0.0, 1.0) * 1000.0).round() / 1000.0),
            alpha: ((self.alpha.clamp(0.0, 1.0) * 1000.0).round() / 1000.0) as f32,
        }
    }

    pub fn is_idle(&self) -> bool {
        self.alpha <= 0.0005 && self.shown.iter().all(|&v| v <= 0.001)
    }
}

// ------------------------------------------------------------------------- Windows WASAPI loopback
#[cfg(target_os = "windows")]
mod win_wasapi {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    const CLSCTX_ALL: u32 = 0x17;
    const AUDCLNT_SHAREMODE_SHARED: i32 = 0;
    const AUDCLNT_STREAMFLAGS_LOOPBACK: u32 = 0x0002_0000;
    const AUDCLNT_BUFFERFLAGS_SILENT: u32 = 0x2;
    const COINIT_MULTITHREADED: u32 = 0x0;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const CLSID_MM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xBCDE_0395,
        data2: 0xE52F,
        data3: 0x467C,
        data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
    };
    const IID_IMM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xA956_64D2,
        data2: 0x9614,
        data3: 0x4F35,
        data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
    };
    const IID_IAUDIO_CLIENT: Guid = Guid {
        data1: 0x1CB9_AD4C,
        data2: 0xDBFA,
        data3: 0x4C32,
        data4: [0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2],
    };
    const IID_IAUDIO_CAPTURE_CLIENT: Guid = Guid {
        data1: 0xC8AD_BD64,
        data2: 0xE71E,
        data3: 0x48A0,
        data4: [0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17],
    };

    #[repr(C, packed)]
    #[derive(Clone, Copy)]
    struct WaveFormatEx {
        w_format_tag: u16,
        n_channels: u16,
        n_samples_per_sec: u32,
        n_avg_bytes_per_sec: u32,
        n_block_align: u16,
        w_bits_per_sample: u16,
        cb_size: u16,
    }

    #[repr(C, packed)]
    #[derive(Clone, Copy)]
    struct WaveFormatExtensible {
        format: WaveFormatEx,
        w_valid_bits_per_sample: u16,
        dw_channel_mask: u32,
        sub_format: Guid,
    }

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
        fn CoTaskMemFree(pv: *mut c_void);
    }

    #[inline]
    unsafe fn vtbl_entry(obj: *mut c_void, index: usize) -> *const c_void {
        let vtbl = *(obj as *const *const *const c_void);
        *vtbl.add(index)
    }

    #[inline]
    fn check_hr(hr: i32) -> Result<(), i32> {
        if hr < 0 { Err(hr) } else { Ok(()) }
    }

    #[derive(Clone, Copy)]
    enum SampleFmt {
        F32,
        I16,
        I32,
    }

    pub struct WasapiLoopback {
        com_init: bool,
        objs: Vec<*mut c_void>,
        client: *mut c_void,
        cap: *mut c_void,
        started: bool,
        pub rate: u32,
        channels: usize,
        block_align: usize,
        fmt: SampleFmt,
    }

    impl WasapiLoopback {
        pub fn open() -> Result<Self, String> {
            unsafe {
                let hr_com = CoInitializeEx(null_mut(), COINIT_MULTITHREADED);
                let com_init = hr_com >= 0;
                let mut me = Self {
                    com_init,
                    objs: Vec::with_capacity(4),
                    client: null_mut(),
                    cap: null_mut(),
                    started: false,
                    rate: 48_000,
                    channels: 2,
                    block_align: 8,
                    fmt: SampleFmt::F32,
                };

                let mut enumerator: *mut c_void = null_mut();
                check_hr(CoCreateInstance(
                    &CLSID_MM_DEVICE_ENUMERATOR,
                    null_mut(),
                    CLSCTX_ALL,
                    &IID_IMM_DEVICE_ENUMERATOR,
                    &mut enumerator,
                ))
                .map_err(|h| format!("CoCreateInstance 0x{:08X}", h as u32))?;
                me.objs.push(enumerator);

                type FnGetDefault =
                    unsafe extern "system" fn(*mut c_void, i32, i32, *mut *mut c_void) -> i32;
                let get_default: FnGetDefault = std::mem::transmute(vtbl_entry(enumerator, 4));
                let mut dev: *mut c_void = null_mut();
                check_hr(get_default(enumerator, 0, 0, &mut dev))
                    .map_err(|h| format!("GetDefaultAudioEndpoint 0x{:08X}", h as u32))?;
                me.objs.push(dev);

                type FnActivate = unsafe extern "system" fn(
                    *mut c_void,
                    *const Guid,
                    u32,
                    *mut c_void,
                    *mut *mut c_void,
                ) -> i32;
                let activate: FnActivate = std::mem::transmute(vtbl_entry(dev, 3));
                let mut client: *mut c_void = null_mut();
                check_hr(activate(dev, &IID_IAUDIO_CLIENT, CLSCTX_ALL, null_mut(), &mut client))
                    .map_err(|h| format!("Activate(IAudioClient) 0x{:08X}", h as u32))?;
                me.objs.push(client);
                me.client = client;

                type FnGetMixFormat =
                    unsafe extern "system" fn(*mut c_void, *mut *mut WaveFormatEx) -> i32;
                let get_mix: FnGetMixFormat = std::mem::transmute(vtbl_entry(client, 8));
                let mut pwfx: *mut WaveFormatEx = null_mut();
                check_hr(get_mix(client, &mut pwfx))
                    .map_err(|h| format!("GetMixFormat 0x{:08X}", h as u32))?;
                if pwfx.is_null() {
                    return Err("GetMixFormat returned null".into());
                }

                let wf = std::ptr::read_unaligned(pwfx);
                let rate = wf.n_samples_per_sec;
                let channels = (wf.n_channels as usize).max(1);
                let block_align = wf.n_block_align as usize;
                let bits = wf.w_bits_per_sample;
                let tag = wf.w_format_tag;
                let is_float = if tag == 3 {
                    true
                } else if tag == 0xFFFE {
                    let wfe = std::ptr::read_unaligned(pwfx as *const WaveFormatExtensible);
                    let d1 = wfe.sub_format.data1;
                    d1 == 3
                } else {
                    false
                };

                type FnInitialize = unsafe extern "system" fn(
                    *mut c_void,
                    i32,
                    u32,
                    i64,
                    i64,
                    *const WaveFormatEx,
                    *const Guid,
                ) -> i32;
                let init_fn: FnInitialize = std::mem::transmute(vtbl_entry(client, 3));
                let hr_init = init_fn(
                    client,
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK,
                    2_000_000, // 200 ms shared loopback buffer
                    0,
                    pwfx,
                    null(),
                );
                CoTaskMemFree(pwfx as *mut c_void);
                check_hr(hr_init).map_err(|h| format!("Initialize 0x{:08X}", h as u32))?;

                let fmt = if is_float && bits == 32 {
                    SampleFmt::F32
                } else if bits == 16 {
                    SampleFmt::I16
                } else if bits == 32 {
                    SampleFmt::I32
                } else {
                    return Err(format!("Unsupported WASAPI mix format ({bits}-bit)"));
                };
                if block_align < channels * (bits as usize / 8) {
                    return Err("Invalid WASAPI block align".into());
                }

                type FnGetService = unsafe extern "system" fn(
                    *mut c_void,
                    *const Guid,
                    *mut *mut c_void,
                ) -> i32;
                let get_svc: FnGetService = std::mem::transmute(vtbl_entry(client, 14));
                let mut cap: *mut c_void = null_mut();
                check_hr(get_svc(client, &IID_IAUDIO_CAPTURE_CLIENT, &mut cap))
                    .map_err(|h| format!("GetService 0x{:08X}", h as u32))?;
                me.objs.push(cap);
                me.cap = cap;

                type FnStart = unsafe extern "system" fn(*mut c_void) -> i32;
                let start_fn: FnStart = std::mem::transmute(vtbl_entry(client, 10));
                check_hr(start_fn(client)).map_err(|h| format!("Start 0x{:08X}", h as u32))?;

                me.started = true;
                me.rate = rate;
                me.channels = channels;
                me.block_align = block_align;
                me.fmt = fmt;
                Ok(me)
            }
        }

        /// Drain all available WASAPI loopback packets into mono `f32` samples.
        pub fn read_into(&mut self, out: &mut Vec<f32>) -> Result<usize, i32> {
            out.clear();
            unsafe {
                type FnNext = unsafe extern "system" fn(*mut c_void, *mut u32) -> i32;
                type FnGet = unsafe extern "system" fn(
                    *mut c_void,
                    *mut *const u8,
                    *mut u32,
                    *mut u32,
                    *mut u64,
                    *mut u64,
                ) -> i32;
                type FnRel = unsafe extern "system" fn(*mut c_void, u32) -> i32;

                let next_fn: FnNext = std::mem::transmute(vtbl_entry(self.cap, 5));
                let get_fn: FnGet = std::mem::transmute(vtbl_entry(self.cap, 3));
                let rel_fn: FnRel = std::mem::transmute(vtbl_entry(self.cap, 4));

                let mut pkt: u32 = 0;
                check_hr(next_fn(self.cap, &mut pkt))?;
                let inv_ch = 1.0f32 / self.channels as f32;

                while pkt > 0 {
                    let mut data: *const u8 = null();
                    let mut frames: u32 = 0;
                    let mut flags: u32 = 0;
                    check_hr(get_fn(
                        self.cap,
                        &mut data,
                        &mut frames,
                        &mut flags,
                        null_mut(),
                        null_mut(),
                    ))?;
                    let f = frames as usize;
                    if f > 0 {
                        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data.is_null() {
                            out.resize(out.len() + f, 0.0);
                        } else {
                            let bytes = std::slice::from_raw_parts(data, f * self.block_align);
                            out.reserve(f);
                            for frame in bytes.chunks_exact(self.block_align) {
                                let mut acc = 0.0f32;
                                match self.fmt {
                                    SampleFmt::F32 => {
                                        for ch in 0..self.channels {
                                            let off = ch * 4;
                                            acc += f32::from_le_bytes([
                                                frame[off],
                                                frame[off + 1],
                                                frame[off + 2],
                                                frame[off + 3],
                                            ]);
                                        }
                                    }
                                    SampleFmt::I16 => {
                                        for ch in 0..self.channels {
                                            let off = ch * 2;
                                            let s = i16::from_le_bytes([frame[off], frame[off + 1]]);
                                            acc += s as f32 * (1.0 / 32_768.0);
                                        }
                                    }
                                    SampleFmt::I32 => {
                                        for ch in 0..self.channels {
                                            let off = ch * 4;
                                            let s = i32::from_le_bytes([
                                                frame[off],
                                                frame[off + 1],
                                                frame[off + 2],
                                                frame[off + 3],
                                            ]);
                                            acc += s as f32 * (1.0 / 2_147_483_648.0);
                                        }
                                    }
                                }
                                out.push(acc * inv_ch);
                            }
                        }
                    }
                    check_hr(rel_fn(self.cap, frames))?;
                    pkt = 0;
                    check_hr(next_fn(self.cap, &mut pkt))?;
                }
            }
            Ok(out.len())
        }
    }

    impl Drop for WasapiLoopback {
        fn drop(&mut self) {
            unsafe {
                if self.started && !self.client.is_null() {
                    type FnStop = unsafe extern "system" fn(*mut c_void) -> i32;
                    let stop_fn: FnStop = std::mem::transmute(vtbl_entry(self.client, 11));
                    let _ = stop_fn(self.client);
                }
                type FnRelease = unsafe extern "system" fn(*mut c_void) -> u32;
                for obj in self.objs.drain(..).rev() {
                    if !obj.is_null() {
                        let rel: FnRelease = std::mem::transmute(vtbl_entry(obj, 2));
                        let _ = rel(obj);
                    }
                }
                if self.com_init {
                    CoUninitialize();
                    self.com_init = false;
                }
            }
        }
    }
}

// ------------------------------------------------------------------------- Controller
struct RunningTap {
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

/// Manages the lifecycle of the background WASAPI loopback thread.
pub struct AudioTapController {
    inner: Mutex<Option<RunningTap>>,
}

impl AudioTapController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn set_enabled(&self, app: &AppHandle, enabled: bool) {
        let mut guard = self.inner.lock().unwrap();
        if enabled {
            if let Some(cur) = guard.as_ref() {
                if !cur.handle.is_finished() {
                    return;
                }
            }
            if let Some(old) = guard.take() {
                old.stop.store(true, Ordering::Relaxed);
                let _ = old.handle.join();
            }
            #[cfg(target_os = "windows")]
            {
                let stop = Arc::new(AtomicBool::new(false));
                let stop_t = stop.clone();
                let app_t = app.clone();
                if let Ok(handle) = thread::Builder::new()
                    .name("audio-tap".into())
                    .spawn(move || run_loop(app_t, stop_t))
                {
                    *guard = Some(RunningTap { stop, handle });
                }
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = app;
            }
        } else if let Some(old) = guard.take() {
            old.stop.store(true, Ordering::Relaxed);
            drop(guard);
            let _ = old.handle.join();
            let _ = app.emit(
                "audio-viz",
                AudioVizFrame {
                    bars: [0.0; BANDS],
                    bass: 0.0,
                    alpha: 0.0,
                },
            );
        }
    }

    pub fn stop(&self) {
        let old = self.inner.lock().unwrap().take();
        if let Some(t) = old {
            t.stop.store(true, Ordering::Relaxed);
            let _ = t.handle.join();
        }
    }
}

impl Drop for AudioTapController {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(target_os = "windows")]
fn sleep_interruptible(stop: &AtomicBool, dur: Duration) {
    let deadline = Instant::now() + dur;
    while !stop.load(Ordering::Relaxed) {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        thread::sleep((deadline - now).min(Duration::from_millis(80)));
    }
}

#[cfg(target_os = "windows")]
fn run_loop(app: AppHandle, stop: Arc<AtomicBool>) {
    let mut analyzer = Analyzer::new();
    let mut env = BarsEnv::new();
    let mut pcm = Vec::<f32>::with_capacity(4096);
    let mut silence = Vec::<f32>::with_capacity(2048);
    let mut fails: u32 = 0;
    let mut was_active = false;
    let mut last_emit = Instant::now();
    let mut last_step = Instant::now();

    while !stop.load(Ordering::Relaxed) {
        let mut src = match win_wasapi::WasapiLoopback::open() {
            Ok(s) => s,
            Err(_) => {
                fails = fails.saturating_add(1);
                let wait_s = (10.0 * 2.0f64.powi((fails - 1).min(5) as i32)).min(300.0);
                sleep_interruptible(&stop, Duration::from_secs_f64(wait_s));
                continue;
            }
        };

        let opened = Instant::now();
        let mut last_read = opened;
        let rate = src.rate;

        while !stop.load(Ordering::Relaxed) {
            match src.read_into(&mut pcm) {
                Ok(n) => {
                    let now = Instant::now();
                    if n == 0 {
                        // Nothing playing: advance silence clock matching v3 `audio_tap.py`
                        thread::sleep(Duration::from_millis(12));
                        let now2 = Instant::now();
                        let dt_s = (now2 - last_read).as_secs_f64().min(0.15);
                        last_read = now2;
                        let sil_n = ((dt_s * rate as f64) as usize).clamp(1, 8192);
                        silence.clear();
                        silence.resize(sil_n, 0.0);
                        analyzer.feed(&silence, rate);
                    } else {
                        last_read = now;
                        analyzer.feed(&pcm, rate);
                    }

                    let step_now = Instant::now();
                    let emit_due = step_now.duration_since(last_emit) >= Duration::from_millis(30);
                    if emit_due {
                        let dt = step_now.duration_since(last_step).as_secs_f64();
                        last_step = step_now;
                        last_emit = step_now;
                        let loud = analyzer.loud();
                        if loud || was_active {
                            env.step(dt, analyzer.levels(), loud);
                            let bass = if loud { analyzer.bass() } else { 0.0 };
                            if env.is_idle() && !loud {
                                was_active = false;
                                let _ = app.emit(
                                    "audio-viz",
                                    AudioVizFrame {
                                        bars: [0.0; BANDS],
                                        bass: 0.0,
                                        alpha: 0.0,
                                    },
                                );
                            } else {
                                was_active = true;
                                let _ = app.emit("audio-viz", env.snapshot(bass));
                            }
                        }
                    }
                }
                Err(_) => break, // Default device changed or audio engine restarted
            }
        }
        drop(src);

        if stop.load(Ordering::Relaxed) {
            break;
        }
        let quick = opened.elapsed() < Duration::from_secs(2);
        fails = if quick { fails.saturating_add(1) } else { 0 };
        let wait_s = if quick {
            (10.0 * 2.0f64.powi((fails - 1).min(5) as i32)).min(300.0)
        } else {
            1.0
        };
        sleep_interruptible(&stop, Duration::from_secs_f64(wait_s));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine_wave(freq_hz: f32, rate: u32, amp: f32, secs: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        (0..n)
            .map(|i| amp * (std::f32::consts::TAU * freq_hz * i as f32 / rate as f32).sin())
            .collect()
    }

    #[test]
    fn analyzer_detects_bass_and_treble_and_returns_to_silence() {
        let rate = 48_000;
        let mut an = Analyzer::new();

        // Feed quiet silence -> must stay silent
        let zero = vec![0.0f32; 2400];
        for _ in 0..8 {
            an.feed(&zero, rate);
        }
        assert!(!an.loud());
        assert_eq!(an.bass(), 0.0);

        // Feed a quiet 85 Hz bass tone (-30 dBFS) -> AGC should lift it clearly in low bands
        let bass_sig = sine_wave(85.0, rate, 0.03, 0.35);
        for chunk in bass_sig.chunks(1200) {
            an.feed(chunk, rate);
        }
        assert!(an.loud());
        let peak_bass = an
            .levels()
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0;
        assert!(peak_bass <= 5, "expected low band peak for 85 Hz, got {peak_bass}");
        assert!(an.bass() > 0.6, "expected strong bass AGC response, got {}", an.bass());

        // Feed a 5 kHz treble tone -> peak should jump to high bands
        let hi_sig = sine_wave(5_000.0, rate, 0.05, 0.45);
        for chunk in hi_sig.chunks(1200) {
            an.feed(chunk, rate);
        }
        let peak_hi = an
            .levels()
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0;
        assert!(peak_hi >= 17, "expected high band peak for 5 kHz, got {peak_hi}");

        // Dynamic tracker should fade in when loud and decay cleanly on silence
        let mut env = BarsEnv::new();
        for _ in 0..15 {
            env.step(0.033, an.levels(), true);
        }
        let snap = env.snapshot(an.bass());
        assert!(snap.alpha > 0.9);
        assert!(snap.bars[peak_hi] > 0.25);

        let silent_lv = [0.0f64; BANDS];
        for _ in 0..60 {
            env.step(0.033, &silent_lv, false);
        }
        assert!(env.is_idle(), "expected BarsEnv to become idle after silence");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn wasapi_loopback_opens_and_reads_safely() {
        match win_wasapi::WasapiLoopback::open() {
            Ok(mut cap) => {
                let mut buf = Vec::new();
                let n = cap.read_into(&mut buf).expect("WASAPI read_into failed");
                println!("WASAPI_LIVE_OK rate={} initial_frames={n}", cap.rate);
                assert!(cap.rate >= 8_000);
            }
            Err(e) => {
                println!("WASAPI_SKIPPED_NO_DEVICE err={e}");
            }
        }
    }
}
