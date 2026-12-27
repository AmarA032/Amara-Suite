//! Run with cargo test --release --lib live_quality -- --ignored --nocapture.
//! No network or user media. Timings include input preparation and session creation on run 1.
use crate::{ai_engine, onnx_audio, onnx_rt, onnx_vision};
use image::{GrayImage, Luma, Rgb, RgbImage};
use std::time::Instant;

#[test]
#[ignore = "requires local ONNX runtime and all five model files"]
fn local_models() -> Result<(), String> {
    let dll = onnx_rt::find_ort_dll().ok_or("ONNX Runtime missing")?;
    let mut failures = Vec::new();
    for id in ["vocals", "drums", "bass", "lama", "birefnet"] {
        let path = ai_engine::require_model_file(id)?;
        let gpu = matches!(id, "vocals" | "drums" | "bass");
        onnx_rt::drop_cached_session();
        for pass in 1..=2 {
            let start = Instant::now();
            let result = onnx_rt::with_file_session(&dll, id, &path, gpu, |sess, device| {
                let metric = match id {
                    "lama" => {
                        let mut rgb = RgbImage::from_pixel(512, 512, Rgb([90, 140, 200]));
                        let mut mask = GrayImage::new(512, 512);
                        for y in 224..288 {
                            for x in 224..288 {
                                rgb.put_pixel(x, y, Rgb([255, 0, 0]));
                                mask.put_pixel(x, y, Luma([255]));
                            }
                        }
                        let out = onnx_vision::inpaint_lama_sync(&rgb, &mask, sess)?;
                        let mut error = 0u64;
                        for (x, y, px) in out.enumerate_pixels() {
                            if mask.get_pixel(x, y)[0] != 0 {
                                for (v, target) in px.0.into_iter().zip([90, 140, 200]) {
                                    error += v.abs_diff(target) as u64;
                                }
                            } else if !(210..302).contains(&x) || !(210..302).contains(&y) {
                                if px != rgb.get_pixel(x, y) {
                                    return Err("Outside crop changed".into());
                                }
                            }
                        }
                        format!("masked_mae={:.3}/255", error as f64 / (64. * 64. * 3.))
                    }
                    "birefnet" => {
                        let mut rgb = RgbImage::from_pixel(256, 256, Rgb([240, 240, 240]));
                        for y in 64..192 {
                            for x in 88..168 {
                                rgb.put_pixel(x, y, Rgb([40, 60, 120]));
                            }
                        }
                        let a = onnx_vision::infer_image_mask_sync(&rgb, id, sess, false)?;
                        let mut intersection = 0;
                        let mut union = 0;
                        for (i, v) in a.iter().enumerate() {
                            if !(0.0..=1.0).contains(v) {
                                return Err("Invalid mask".into());
                            }
                            let expected =
                                (88..168).contains(&(i % 256)) && (64..192).contains(&(i / 256));
                            intersection += (expected && *v >= 0.5) as usize;
                            union += (expected || *v >= 0.5) as usize;
                        }
                        format!(
                            "rectangle_iou={:.4}",
                            intersection as f64 / union.max(1) as f64
                        )
                    }
                    _ => {
                        let signal: Vec<_> = (0..44100 * 5)
                            .map(|i| {
                                let t = std::f32::consts::TAU * i as f32 / 44100.;
                                0.2 * (110. * t).sin() + 0.1 * (440. * t).sin()
                            })
                            .collect();
                        let mut stream = onnx_audio::MdxStream::new(
                            id,
                            sess.inputs()[0].name().to_owned(),
                            false,
                        );
                        let mut pos = 0;
                        let mut max_err = 0.0f32;
                        let mut check = |l: &[f32], r: &[f32], l2: &[f32], r2: &[f32]| {
                            for i in 0..l.len() {
                                for sum in [l[i] + l2[i], r[i] + r2[i]] {
                                    if !sum.is_finite() {
                                        return Err("Nonfinite audio".into());
                                    }
                                    max_err = max_err.max((sum - signal[pos]).abs());
                                }
                                pos += 1;
                            }
                            Ok(())
                        };
                        stream.feed(&signal, &signal, sess, &mut check)?;
                        stream.flush(sess, &mut check)?;
                        if pos != signal.len() || max_err > 0.0001 {
                            return Err("Bad reconstruction".into());
                        }
                        format!("samples={pos} max_reconstruction_error={max_err:e}")
                    }
                };
                Ok(format!("{device} {metric}"))
            });
            println!(
                "{id} pass={pass} ms={} {result:?}",
                start.elapsed().as_millis()
            );
            if let Err(e) = result {
                failures.push(format!("{id}: {e}"));
                break;
            }
        }
    }
    onnx_rt::drop_cached_session();
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join(", "))
    }
}
