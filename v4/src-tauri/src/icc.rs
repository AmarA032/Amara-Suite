//! Photos in wider colors, brought to sRGB. iPhones save in Display P3 and many cameras in Adobe RGB, with a profile that
//! says so. The tools write files without one, so the same numbers would be shown paler than they are.
use image::DynamicImage;
use rayon::prelude::*;

type Matrix = [[f64; 3]; 3];

/// sRGB to the reference white of color profiles (D50), and back.
const SRGB: Matrix = [[0.4360747, 0.3850649, 0.1430804], [0.2225045, 0.7168786, 0.0606169], [0.0139322, 0.0971045, 0.7141733]];
const FROM_D50: Matrix = [[3.1338561, -1.6168667, -0.4906146], [-0.9787684, 1.9161415, 0.0334540], [0.0719453, -0.2289914, 1.4052427]];
const P3: Matrix = [[0.5151187, 0.2919778, 0.1571035], [0.2411892, 0.6922441, 0.0665668], [-0.0010505, 0.0418791, 0.7840713]];

/// What the numbers of a photo mean: how each channel becomes light, and which colors the channels are.
pub struct Wide {
    light: [Vec<f64>; 3],
    colors: Matrix,
}

fn srgb_light(v: f64) -> f64 { if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) } }
fn steps(curve: impl Fn(f64) -> f64) -> Vec<f64> { (0..256).map(|i| curve(i as f64 / 255.0)).collect() }

/// One channel of a profile: a formula, a single exponent, or a table.
fn curve(tag: &[u8]) -> Option<Vec<f64>> {
    let fixed = |at: usize| Some(i32::from_be_bytes(tag.get(at..at + 4)?.try_into().ok()?) as f64 / 65536.0);
    match tag.get(..4)? {
        b"para" => {
            let kind = u16::from_be_bytes(tag.get(8..10)?.try_into().ok()?);
            let p = |i: usize| fixed(12 + i * 4);
            let g = p(0)?;
            let (a, b, c, d, e, f) = match kind {
                0 => (1.0, 0.0, 0.0, -1.0, 0.0, 0.0),
                1 => (p(1)?, p(2)?, 0.0, -p(2)? / p(1)?, 0.0, 0.0),
                2 => (p(1)?, p(2)?, 0.0, -p(2)? / p(1)?, p(3)?, p(3)?),
                3 => (p(1)?, p(2)?, p(3)?, p(4)?, 0.0, 0.0),
                4 => (p(1)?, p(2)?, p(3)?, p(4)?, p(5)?, p(6)?),
                _ => return None,
            };
            Some(steps(|x| if x >= d { (a * x + b).max(0.0).powf(g) + e } else { c * x + f }))
        }
        b"curv" => {
            let count = u32::from_be_bytes(tag.get(8..12)?.try_into().ok()?) as usize;
            let value = |i: usize| Some(u16::from_be_bytes(tag.get(12 + i * 2..14 + i * 2)?.try_into().ok()?) as f64);
            match count {
                0 => Some(steps(|x| x)),
                1 => { let g = value(0)? / 256.0; Some(steps(|x| x.powf(g))) }
                _ => {
                    let table = (0..count).map(value).collect::<Option<Vec<_>>>()?;
                    Some(steps(|x| {
                        let at = x * (count - 1) as f64;
                        let (low, part) = (at as usize, at.fract());
                        (table[low] * (1.0 - part) + table[(low + 1).min(count - 1)] * part) / 65535.0
                    }))
                }
            }
        }
        _ => None,
    }
}

impl Wide {
    pub fn display_p3() -> Self { Self { light: [0; 3].map(|_| steps(srgb_light)), colors: P3 } }

    /// `None` for sRGB, where nothing has to be done, and for profiles that are more than three colors and three curves.
    pub fn from_profile(icc: &[u8]) -> Option<Self> {
        if icc.get(16..20)? != b"RGB " || icc.get(20..24)? != b"XYZ " || icc.get(36..40)? != b"acsp" { return None; }
        let number = |at: usize| Some(u32::from_be_bytes(icc.get(at..at + 4)?.try_into().ok()?) as usize);
        let tag = |name: &[u8; 4]| (0..number(128)?.min(200)).map(|i| 132 + i * 12).find(|&at| icc.get(at..at + 4) == Some(name))
            .and_then(|at| icc.get(number(at + 4)?..number(at + 4)?.checked_add(number(at + 8)?)?));
        let color = |name: &[u8; 4]| {
            let xyz = tag(name)?;
            let part = |at: usize| Some(i32::from_be_bytes(xyz.get(at..at + 4)?.try_into().ok()?) as f64 / 65536.0);
            Some([part(8)?, part(12)?, part(16)?])
        };
        let (r, g, b) = (color(b"rXYZ")?, color(b"gXYZ")?, color(b"bXYZ")?);
        let wide = Self {
            light: [curve(tag(b"rTRC")?)?, curve(tag(b"gTRC")?)?, curve(tag(b"bTRC")?)?],
            colors: [0, 1, 2].map(|i| [r[i], g[i], b[i]]),
        };
        let same_colors = wide.colors.iter().flatten().zip(SRGB.iter().flatten()).all(|(a, b)| (a - b).abs() < 0.004);
        let same_curves = wide.light.iter().all(|c| c.iter().enumerate().all(|(i, v)| (v - srgb_light(i as f64 / 255.0)).abs() < 0.006));
        (!(same_colors && same_curves)).then_some(wide)
    }

    /// Turns the colors of an 8-bit photo into sRGB. What sRGB cannot show becomes the nearest it can.
    pub fn apply(&self, img: &mut DynamicImage) {
        let m = [0, 1, 2].map(|i| [0, 1, 2].map(|j| (0..3).map(|k| FROM_D50[i][k] * self.colors[k][j]).sum::<f64>() as f32));
        let light = self.light.each_ref().map(|c| c.iter().map(|v| *v as f32).collect::<Vec<_>>());
        const FINE: usize = 4096;
        let back: Vec<u8> = (0..=FINE).map(|i| {
            let v = i as f64 / FINE as f64;
            ((if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }) * 255.0).round() as u8
        }).collect();
        let (pixels, step): (&mut [u8], usize) = match img {
            DynamicImage::ImageRgb8(i) => (i, 3),
            DynamicImage::ImageRgba8(i) => (i, 4),
            _ => return,
        };
        pixels.par_chunks_exact_mut(step).for_each(|p| {
            let from = [light[0][p[0] as usize], light[1][p[1] as usize], light[2][p[2] as usize]];
            for i in 0..3 {
                let v = m[i][0] * from[0] + m[i][1] * from[1] + m[i][2] * from[2];
                p[i] = back[(v.clamp(0.0, 1.0) * FINE as f32 + 0.5) as usize];
            }
        });
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A small but complete profile.
    pub fn profile(colors: Matrix, curve: &[u8]) -> Vec<u8> {
        let mut tags: Vec<([u8; 4], Vec<u8>)> = Vec::new();
        for (i, name) in [b"rXYZ", b"gXYZ", b"bXYZ"].into_iter().enumerate() {
            let xyz = (0..3).flat_map(|k| ((colors[k][i] * 65536.0).round() as i32).to_be_bytes());
            tags.push((*name, b"XYZ \0\0\0\0".iter().copied().chain(xyz).collect()));
        }
        for name in [b"rTRC", b"gTRC", b"bTRC"] { tags.push((*name, curve.to_vec())); }
        let mut head = vec![0u8; 128];
        head[8..12].copy_from_slice(&[4, 0, 0, 0]);
        head[12..24].copy_from_slice(b"mntrRGB XYZ ");
        head[36..40].copy_from_slice(b"acsp");
        for (at, v) in [(68, 0.9642f64), (72, 1.0), (76, 0.8249)] { head[at..at + 4].copy_from_slice(&((v * 65536.0) as i32).to_be_bytes()); }
        let (mut table, mut data) = ((tags.len() as u32).to_be_bytes().to_vec(), Vec::new());
        let start = 128 + 4 + tags.len() * 12;
        for (name, body) in &tags {
            table.extend(name);
            table.extend(((start + data.len()) as u32).to_be_bytes());
            table.extend((body.len() as u32).to_be_bytes());
            data.extend(body);
        }
        let mut all = [head, table, data].concat();
        let len = (all.len() as u32).to_be_bytes();
        all[..4].copy_from_slice(&len);
        all
    }

    pub fn srgb_curve() -> Vec<u8> {
        let mut tag = b"para\0\0\0\0\0\x03\0\0".to_vec();
        for v in [2.4, 1.0 / 1.055, 0.055 / 1.055, 1.0 / 12.92, 0.04045] { tag.extend(((v * 65536.0f64).round() as i32).to_be_bytes()); }
        tag
    }

    pub fn p3_profile() -> Vec<u8> { profile(P3, &srgb_curve()) }

    fn seen(wide: &Wide, rgb: [u8; 3]) -> [u8; 3] {
        let mut img = DynamicImage::ImageRgb8(image::RgbImage::from_pixel(1, 1, image::Rgb(rgb)));
        wide.apply(&mut img);
        img.to_rgb8().get_pixel(0, 0).0
    }

    fn near(a: [u8; 3], b: [u8; 3]) -> bool { a.iter().zip(b).all(|(a, b)| a.abs_diff(b) <= 3) }

    #[test]
    fn iphone_and_camera_colors_become_what_they_look_like() {
        let gamma = |g: u16| [b"curv\0\0\0\0\0\0\0\x01".to_vec(), g.to_be_bytes().to_vec()].concat();
        const ADOBE: Matrix = [[0.60974, 0.20528, 0.14919], [0.31111, 0.62567, 0.06322], [0.01947, 0.06087, 0.74457]];
        for wide in [Wide::display_p3(), Wide::from_profile(&p3_profile()).unwrap()] {
            // The well known P3 numbers of pure sRGB red, green and blue.
            for (p3, srgb) in [([234, 51, 35], [255, 0, 0]), ([117, 251, 76], [0, 255, 0]), ([0, 0, 245], [0, 0, 255]), ([128; 3], [128; 3]), ([255; 3], [255; 3])] {
                assert!(near(seen(&wide, p3), srgb), "{p3:?} -> {:?}", seen(&wide, p3));
            }
        }
        let adobe = Wide::from_profile(&profile(ADOBE, &gamma(563))).unwrap();
        for (from, srgb) in [([219, 0, 0], [255, 0, 0]), ([144, 255, 60], [0, 255, 0]), ([128; 3], [128; 3])] {
            assert!(near(seen(&adobe, from), srgb), "{from:?} -> {:?}", seen(&adobe, from));
        }
    }

    #[test]
    fn ordinary_and_broken_profiles_change_nothing() {
        assert!(Wide::from_profile(&profile(SRGB, &srgb_curve())).is_none());
        let whole = p3_profile();
        for end in 0..whole.len() { let _ = Wide::from_profile(&whole[..end]); }
        for at in 0..whole.len() { for v in [0, 255] { let mut bad = whole.clone(); bad[at] = v; let _ = Wide::from_profile(&bad); } }
    }
}
