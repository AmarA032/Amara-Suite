//! HDR video in ordinary colors. Left as it is, an 8-bit copy looks gray: white arrives as 147 of 255.
//! FFmpeg's own `zscale` and `tonemap` are slower, darker, and give up when a tag is missing. This is a color table
//! after the standards (BT.2100 for the light, BT.2408 for white at 203 nits), used with `lut3d`.
use crate::ffmpeg::clean_win_path;
use rayon::prelude::*;
use std::fs;

const NODES: usize = 33;
const WHITE: f64 = 203.0;
/// Up to here (white is 1) nothing changes. Everything brighter is pressed into the rest.
const KNEE: f64 = 0.6;
const PEAK: f64 = 1000.0 / WHITE;

/// Light in nits of one PQ value.
fn pq(v: f64) -> f64 {
    let (m1, m2, c1, c2, c3) = (2610.0 / 16384.0, 2523.0 / 32.0, 3424.0 / 4096.0, 2413.0 / 128.0, 2392.0 / 128.0);
    let p = v.clamp(0.0, 1.0).powf(1.0 / m2);
    10000.0 * ((p - c1).max(0.0) / (c2 - c3 * p)).powf(1.0 / m1)
}

/// Light in nits of an HLG color on a 1000 nit screen.
fn hlg(rgb: [f64; 3]) -> [f64; 3] {
    let scene = rgb.map(|v| if v <= 0.5 { v * v / 3.0 } else { (((v - 0.55991073) / 0.17883277).exp() + 0.28466892) / 12.0 });
    let luma = 0.2627 * scene[0] + 0.6780 * scene[1] + 0.0593 * scene[2];
    scene.map(|v| 1000.0 * luma.max(1e-9).powf(0.2) * v)
}

fn press(x: f64) -> f64 {
    if x <= KNEE { return x; }
    let (u, top) = ((x - KNEE) / (1.0 - KNEE), (PEAK - KNEE) / (1.0 - KNEE));
    KNEE + (1.0 - KNEE) * (u * (1.0 + u / (top * top)) / (1.0 + u)).min(1.0)
}

/// HDR color (0 to 1, BT.2020) to an ordinary one (0 to 1, BT.709).
fn ordinary(rgb: [f64; 3], is_hlg: bool) -> [f64; 3] {
    let [r, g, b] = if is_hlg { hlg(rgb) } else { rgb.map(pq) }.map(|n| n / WHITE);
    let narrow = [
        1.660491 * r - 0.587641 * g - 0.072850 * b,
        -0.124550 * r + 1.132900 * g - 0.008349 * b,
        -0.018151 * r - 0.100579 * g + 1.118730 * b,
    ].map(|v| v.max(0.0));
    // All three together, or bright colors would change their hue.
    let brightest = narrow.iter().fold(1e-9f64, |a, v| a.max(*v));
    narrow.map(|v| (v * press(brightest) / brightest).clamp(0.0, 1.0).powf(1.0 / 2.4))
}

/// Filters that turn HDR into ordinary colors, without a comma at the end. The table is written once and then reused.
pub fn filters(transfer: &str) -> Result<String, String> {
    let is_hlg = transfer == "arib-std-b67";
    let file = std::env::temp_dir().join(if is_hlg { "amara_hlg_1.cube" } else { "amara_pq_1.cube" });
    const LINE: usize = 27;
    let head = format!("LUT_3D_SIZE {NODES}\n");
    let size = (head.len() + LINE * NODES.pow(3)) as u64;
    if fs::metadata(&file).map(|m| m.len()).ok() != Some(size) {
        let step = |i: usize| i as f64 / (NODES - 1) as f64;
        let rows: String = (0..NODES.pow(3)).into_par_iter().map(|i| {
            let [r, g, b] = ordinary([step(i % NODES), step(i / NODES % NODES), step(i / NODES / NODES)], is_hlg);
            format!("{r:.6} {g:.6} {b:.6}\n")
        }).collect();
        // Several jobs can get here at once. Each writes its own file, and the last one stays.
        let part = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        fs::write(part.path(), head + &rows).map_err(|e| e.to_string())?;
        if part.persist(&file).is_err() && !file.is_file() { return Err("The HDR color table could not be written".into()); }
    }
    let path = crate::reframe::escape_filter_path(&clean_win_path(&file));
    Ok(format!("scale=in_color_matrix=bt2020:flags=accurate_rnd+full_chroma_int,format=gbrp10le,lut3d=file='{path}':interp=tetrahedral,\
        scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,\
        setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(got: [f64; 3], want: [f64; 3], by: f64) -> bool { got.iter().zip(want).all(|(a, b)| (a * 255.0 - b).abs() <= by) }

    #[test]
    fn known_hdr_values_become_the_colors_they_stand_for() {
        // BT.2408: white is 58 % in PQ and 75 % in HLG, the 18 % gray card 38 % in both.
        assert!(close(ordinary([0.58; 3], false), [232.0; 3], 3.0), "{:?}", ordinary([0.58; 3], false));
        assert!(close(ordinary([0.75; 3], true), [232.0; 3], 3.0), "{:?}", ordinary([0.75; 3], true));
        assert!(close(ordinary([0.38; 3], false), [109.0; 3], 6.0), "{:?}", ordinary([0.38; 3], false));
        assert!(close(ordinary([0.38; 3], true), [109.0; 3], 6.0), "{:?}", ordinary([0.38; 3], true));
        for hlg in [false, true] {
            assert_eq!(ordinary([0.0; 3], hlg), [0.0; 3]);
            assert!(close(ordinary([1.0; 3], hlg), [255.0; 3], 1.0));
            // Brighter stays brighter, all the way up.
            let gray: Vec<f64> = (0..=100).map(|i| ordinary([i as f64 / 100.0; 3], hlg)[0]).collect();
            assert!(gray.windows(2).all(|w| w[0] <= w[1] + 1e-9), "{gray:?}");
        }
    }

    #[test]
    fn the_table_is_complete() {
        let chain = filters("smpte2084").unwrap();
        assert!(chain.contains("amara_pq_1.cube") && !chain.ends_with(','));
        let text = fs::read_to_string(std::env::temp_dir().join("amara_pq_1.cube")).unwrap();
        assert_eq!(text.lines().count(), 1 + NODES.pow(3));
        assert_eq!(text.lines().nth(1), Some("0.000000 0.000000 0.000000"));
        assert_eq!(text.lines().last(), Some("1.000000 1.000000 1.000000"));
        // Same table again, without writing it.
        assert_eq!(filters("smpte2084").unwrap(), chain);
    }
}
