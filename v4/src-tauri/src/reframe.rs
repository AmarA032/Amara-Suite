//! Exact 1:1 pure-Rust port of `amara/reframe.py` — smart 9:16 Auto-Follow camera path.
//!
//! Computes horizontal column saliency profiles across sampled grayscale frames (motion diff +
//! horizontal edge detail + subtle Gaussian center prior, optional AI person mask), splits across
//! hard scene cuts (`CUT_DIFF = 38.0`), smooths with a median filter + zero-lag forward-backward
//! exponential filter (`TAU = 0.7 s`), and emits an FFmpeg `sendcmd` crop timeline.

pub const CUT_DIFF: f32 = 38.0;
pub const PERSON_MIN: f32 = 0.012;
pub const TAU: f64 = 0.7;
pub const MEDIAN_K: usize = 5;

fn normalize(v: &mut [f32]) {
    let s: f32 = v.iter().copied().sum();
    if s > 1e-9 {
        for x in v.iter_mut() {
            *x /= s;
        }
    } else {
        v.fill(0.0);
    }
}

/// Column saliency profile `[w]` + scene cut flag + whether a person mask drove tracking.
pub fn compute_profile(
    gray: &[u8],
    prev_gray: Option<&[u8]>,
    mask: Option<&[f32]>,
    w: usize,
    h: usize,
) -> (Vec<f32>, bool, bool) {
    let mut cut = false;
    let mut motion = vec![0.0f32; w];
    if let Some(prev) = prev_gray {
        if prev.len() == gray.len() && !gray.is_empty() {
            let mut sum_diff = 0.0f64;
            for y in 0..h {
                let row = y * w;
                for x in 0..w {
                    let d = (gray[row + x] as f32 - prev[row + x] as f32).abs();
                    sum_diff += d as f64;
                    motion[x] += d;
                }
            }
            if (sum_diff / gray.len() as f64) as f32 > CUT_DIFF {
                cut = true;
                motion.fill(0.0);
            }
        }
    }

    let mut detail = vec![0.0f32; w];
    for y in 0..h {
        let row = y * w;
        for x in 1..w {
            detail[x] += (gray[row + x] as f32 - gray[row + x - 1] as f32).abs();
        }
    }

    let mut prior = vec![0.0f32; w];
    let denom = (w.saturating_sub(1)).max(1) as f32;
    for (x, p) in prior.iter_mut().enumerate() {
        let u = -1.0 + 2.0 * (x as f32 / denom);
        *p = (-(u * u) / 0.5).exp();
    }

    normalize(&mut motion);
    normalize(&mut detail);
    normalize(&mut prior);

    let mut prof = vec![0.0f32; w];
    if let Some(m) = mask {
        if m.len() == w * h && !m.is_empty() {
            let mean: f32 = m.iter().copied().sum::<f32>() / m.len() as f32;
            if mean > PERSON_MIN {
                let mut mcol = vec![0.0f32; w];
                for y in 0..h {
                    let row = y * w;
                    for x in 0..w {
                        mcol[x] += m[row + x];
                    }
                }
                normalize(&mut mcol);
                for x in 0..w {
                    prof[x] = mcol[x] + 0.15 * motion[x] + 0.03 * prior[x];
                }
                return (prof, cut, true);
            }
        }
    }

    for x in 0..w {
        prof[x] = motion[x] + 0.35 * detail[x] + 0.12 * prior[x];
    }
    (prof, cut, false)
}

/// Center `[0.0 .. 1.0]` of the densest `win`-wide slice, gently biased toward `prev` to prevent jitter.
pub fn best_window(profile: &[f32], win: usize, prev: Option<f64>) -> f64 {
    let w = profile.len();
    if w == 0 {
        return 0.5;
    }
    let win = win.clamp(1, w);
    if w == win {
        return 0.5;
    }
    let mut cum = vec![0.0f64; w + 1];
    for (i, &v) in profile.iter().enumerate() {
        cum[i + 1] = cum[i] + v as f64;
    }
    let n = w - win + 1;
    let mut sums = vec![0.0f64; n];
    let mut max_s = 0.0f64;
    for i in 0..n {
        let s = cum[i + win] - cum[i];
        sums[i] = s;
        if s > max_s {
            max_s = s;
        }
    }
    if max_s <= 1e-12 {
        return prev.unwrap_or(0.5);
    }
    if let Some(p) = prev {
        let px = p * w as f64 - win as f64 * 0.5;
        for (i, s) in sums.iter_mut().enumerate() {
            *s -= 0.04 * max_s * ((i as f64 - px).abs() / w as f64);
        }
    }
    let mut best_x = 0usize;
    let mut best_v = f64::NEG_INFINITY;
    for (i, &s) in sums.iter().enumerate() {
        if s > best_v {
            best_v = s;
            best_x = i;
        }
    }
    let mut tot = 0.0f64;
    let mut wsum = 0.0f64;
    for j in 0..win {
        let v = profile[best_x + j] as f64;
        tot += v;
        wsum += v * j as f64;
    }
    let local = if tot > 1e-12 { wsum / tot } else { win as f64 * 0.5 };
    let c = (best_x as f64 + local).clamp(win as f64 * 0.5, w as f64 - win as f64 * 0.5);
    c / w as f64
}

fn median_filter(v: &[f64], k: usize) -> Vec<f64> {
    if v.len() < 3 || k < 3 {
        return v.to_vec();
    }
    let r = k / 2;
    let mut out = Vec::with_capacity(v.len());
    let mut win = Vec::with_capacity(k);
    for i in 0..v.len() {
        win.clear();
        for d in 0..k {
            let idx = (i + d).saturating_sub(r).min(v.len() - 1);
            win.push(v[idx]);
        }
        win.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        out.push(win[win.len() / 2]);
    }
    out
}

/// Smooths camera centers per scene segment (resets cleanly on hard cuts — no slow drift across cuts).
pub fn smooth_segments(times: &[f64], centers: &[f64], cuts: &[bool], tau: f64) -> Vec<(Vec<f64>, Vec<f64>)> {
    if times.is_empty() {
        return vec![(vec![0.0], vec![0.5])];
    }
    let mut starts = vec![0usize];
    for (i, &c) in cuts.iter().enumerate() {
        if c && i > 0 {
            starts.push(i);
        }
    }
    starts.push(times.len());

    let mut segs = Vec::new();
    for pair in starts.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let ts = times[a..b].to_vec();
        let mut cs = median_filter(&centers[a..b], MEDIAN_K);
        if cs.len() > 1 {
            let mut dts: Vec<f64> = ts.windows(2).map(|p| (p[1] - p[0]).max(1e-4)).collect();
            dts.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
            let dt = dts.get(dts.len() / 2).copied().unwrap_or(0.25);
            let al = 1.0 - (-dt / tau.max(1e-3)).exp();
            for i in 1..cs.len() {
                cs[i] = cs[i - 1] + al * (cs[i] - cs[i - 1]);
            }
            for i in (0..cs.len() - 1).rev() {
                cs[i] = cs[i + 1] + al * (cs[i] - cs[i + 1]);
            }
        }
        segs.push((ts, cs));
    }
    segs
}

pub fn center_at(segs: &[(Vec<f64>, Vec<f64>)], t: f64) -> f64 {
    let mut k = 0usize;
    for (i, (ts, _)) in segs.iter().enumerate() {
        if let Some(&t0) = ts.first() {
            if t >= t0 - 1e-9 {
                k = i;
            }
        }
    }
    let (ts, cs) = &segs[k];
    if ts.len() <= 1 || t <= ts[0] {
        return cs.first().copied().unwrap_or(0.5);
    }
    if t >= *ts.last().unwrap() {
        return *cs.last().unwrap();
    }
    let pos = ts.partition_point(|&v| v < t).clamp(1, ts.len() - 1);
    let f = (t - ts[pos - 1]) / (ts[pos] - ts[pos - 1]).max(1e-9);
    cs[pos - 1] + f * (cs[pos] - cs[pos - 1])
}

/// Generates an FFmpeg `sendcmd` file driving even `crop x` coordinates frame-by-frame.
pub fn build_sendcmd(
    segs: &[(Vec<f64>, Vec<f64>)],
    duration: f64,
    fps: f64,
    scaled_w: u32,
    crop_w: u32,
) -> (u32, String) {
    let fps = if (1.0..=240.0).contains(&fps) { fps } else { 30.0 };
    let n = (duration * fps).ceil().max(1.0) as usize;
    let span = scaled_w.saturating_sub(crop_w) as i64;
    let init_x = ((center_at(segs, 0.0) * scaled_w as f64 - crop_w as f64 * 0.5).round() as i64)
        .clamp(0, span)
        & !1;

    let mut out = String::new();
    let mut last: Option<i64> = None;
    for i in 0..=n {
        let t = i as f64 / fps;
        let x = ((center_at(segs, t) * scaled_w as f64 - crop_w as f64 * 0.5).round() as i64)
            .clamp(0, span)
            & !1;
        if last != Some(x) {
            out.push_str(&format!("{t:.4} crop x {x};\n"));
            last = Some(x);
        }
    }
    (init_x as u32, out)
}

/// Escape a Windows file path for FFmpeg's `sendcmd=f='...'` filtergraph option.
pub fn escape_filter_path(p: &str) -> String {
    p.replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_moving_subject_and_resets_on_scene_cut() {
        let (w, h) = (64, 36);
        let mk_frame = |cx: usize, base: u8| {
            let mut g = vec![base; w * h];
            for y in 8..28 {
                for x in cx.saturating_sub(4)..(cx + 4).min(w) {
                    g[y * w + x] = base.wrapping_add(160);
                }
            }
            g
        };
        let f0 = mk_frame(12, 20);
        let f1 = mk_frame(14, 20);
        let (p1, cut1, _) = compute_profile(&f1, Some(&f0), None, w, h);
        assert!(!cut1);
        let c1 = best_window(&p1, 20, None);
        assert!(c1 < 0.4, "expected left subject, got {c1}");

        // Bright hard cut -> should detect scene cut
        let f2 = mk_frame(52, 210);
        let (_p2, cut2, _) = compute_profile(&f2, Some(&f1), None, w, h);
        assert!(cut2);

        let segs = smooth_segments(&[0.0, 0.25, 0.5, 0.75], &[0.2, 0.22, 0.8, 0.82], &[false, false, true, false], TAU);
        assert_eq!(segs.len(), 2);
        assert!(center_at(&segs, 0.1) < 0.35);
        assert!(center_at(&segs, 0.6) > 0.65);

        let (ix, script) = build_sendcmd(&segs, 1.0, 10.0, 1920, 1080);
        assert_eq!(ix % 2, 0);
        assert!(script.contains("crop x"));
    }
}
