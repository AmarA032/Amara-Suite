//! Runs the real tools from start to finish, without a window. Requests are the JSON the page sends:
//! AMARA_JOBS=<file with [{"tool": "cut", "req": {...}}, ...]> AMARA_OUT=<folder> cargo test run_jobs -- --ignored --nocapture
use super::*;
use std::sync::{mpsc, OnceLock};
use tauri::Listener;

fn app() -> AppHandle {
    static APP: OnceLock<AppHandle> = OnceLock::new();
    APP.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let app = tauri::Builder::default().any_thread().build(tauri::generate_context!()).unwrap();
            tx.send(app.handle().clone()).unwrap();
            loop { std::thread::park(); }
        });
        rx.recv().unwrap()
    }).clone()
}

#[test]
#[ignore = "driver for end-to-end runs, needs FFmpeg and the models"]
fn run_jobs() {
    let jobs: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(std::env::var("AMARA_JOBS").unwrap()).unwrap()).unwrap();
    let out = std::env::var("AMARA_OUT").unwrap();
    let app = app();
    if std::env::var_os("AMARA_LOG").is_some() {
        app.listen_any("job-log", |e| {
            let line = serde_json::from_str::<Value>(e.payload()).ok().and_then(|v| v["line"].as_str().map(str::to_string));
            println!("    | {}", line.unwrap_or_default());
        });
    }
    let hw = inspect_ffmpeg("").hw_encoder;
    let mut failed = 0;
    for (i, job) in jobs.into_iter().enumerate() {
        let tool = job["tool"].as_str().unwrap().to_string();
        let mut req = job["req"].clone();
        req["job_id"] = format!("test{i}").into();
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(sec) = job["cancel_after"].as_f64() {
            let flag = cancel.clone();
            std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_secs_f64(sec)); flag.store(true, Ordering::Relaxed); });
        }
        let own = job["out"].as_str().map(|dir| { std::fs::create_dir_all(dir).unwrap(); dir.to_string() });
        let (a, o, hw, ff) = (app.clone(), own.unwrap_or_else(|| out.clone()), hw.clone(), String::new());
        macro_rules! req { () => { serde_json::from_value(req).unwrap() } }
        fn done(r: Result<MediaJobResult, String>) -> Result<String, String> {
            r.map(|r| format!("{} | {} | {:.2} MB", r.output_name, r.summary, r.after_bytes as f64 / 1e6))
        }
        let t = Instant::now();
        let res = tauri::async_runtime::block_on(async move {
            match tool.as_str() {
                "convert" => done(run_convert(a, req!(), o, ff, hw, cancel).await),
                "cut" => done(run_cut(a, req!(), o, ff, cancel).await),
                "speed" => done(run_speed(a, req!(), o, ff, cancel).await),
                "vertical" => done(run_vertical(a, req!(), o, ff, cancel).await),
                "gif" => done(run_gif(a, req!(), o, ff, cancel).await),
                "normalize" => done(run_normalize(a, req!(), o, ff, cancel).await),
                "enhance" => done(run_enhance(a, req!(), o, ff, cancel).await),
                "subtitles" => done(run_subtitles(a, req!(), o, ff, cancel).await),
                "interpolate" => done(run_interpolate(a, req!(), o, ff, cancel).await),
                "onnx" => done(run_onnx_task(a, req!(), o, ff, cancel).await),
                "preview" => {
                    let before = |r: &OnnxPreviewResult| r.before_url.len() / 1024;
                    run_onnx_preview(a, req!(), 0.2, ff, cancel).await.map(|r| format!("{}×{} after, {} KB before", r.width, r.height, before(&r)))
                }
                "download" => done(run_download(a, req!(), o, ff, cancel).await),
                "lut" => done(rust_tools::run_lut_export(a, req!(), o, ff, hw, cancel).await),
                "encode" => done(run_advanced_encode(a, req!(), o, ff, hw, cancel).await),
                "compress" => run_compress_job(a, req!(), o, ff, hw, cancel).await
                    .map(|r| format!("{} | {} | {:.2} MB", r.output_name, r.encoder_used, r.after_bytes as f64 / 1e6)),
                "images" => run_batch_images(a, req!(), o, cancel).await
                    .map(|r| format!("{} ok, {} failed, {:.2} MB", r.ok_count, r.fail_count, r.after_total as f64 / 1e6)),
                "dedupe" => rust_tools::scan_duplicates(&req!(), &cancel)
                    .map(|r| format!("{} files, {} exact, {} similar groups", r.scanned_files, r.exact_groups.len(), r.similar_groups.len())),
                "strip" => media_jobs::grab_filmstrip_data_urls(req["path"].as_str().unwrap(), 12, 112, "").map(|v| format!("{} pictures", v.len())),
                "lookup" => fetch_video_meta(req["url"].as_str().unwrap()).map(|m| format!("{} ({:.0} s)", m.title, m.duration)),
                "waveform" => audio_dsp::fast_waveform(Path::new(req["path"].as_str().unwrap()), 400, "").map(|v| format!("{} peaks", v.len())),
                "qr" => {
                    let (code, png): (QrRequest, _) = (req!(), Path::new(&o).join(format!("qr{i}.png")));
                    build_qr_preview(&code).and_then(|p| save_qr_file(&code, &png, false).and_then(|_| save_qr_file(&code, &png.with_extension("svg"), true)).map(|_| format!("{} modules", p.modules)))
                }
                "exif" => rust_tools::strip_metadata_batch(&req!(), &o).map(|r| format!("{} ok, {} failed, {} B removed", r.ok_count, r.fail_count, r.saved_bytes)),
                "inspect" => rust_tools::inspect_metadata(Path::new(req["path"].as_str().unwrap()))
                    .map(|r| format!("exif {} gps {} xmp {} icc {}, {} tags", r.has_exif, r.has_gps, r.has_xmp, r.has_icc, r.tags.len())),
                "caption" => captions::render_caption_preview_jpeg(req["path"].as_str(), &serde_json::from_value(req["style"].clone()).unwrap(), "şığöçü test", "tr", "")
                    .and_then(|jpg| std::fs::write(Path::new(&o).join(format!("caption{i}.jpg")), &jpg).map(|_| format!("{} KB", jpg.len() / 1024)).map_err(|e| e.to_string())),
                "cube" => {
                    let file = Path::new(&o).join(format!("lut{i}.cube"));
                    std::fs::write(&file, rust_tools::generate_cube_text(&req!(), None, 33, "test")).unwrap();
                    rust_tools::parse_cube_file(&file).map(|l| format!("size {}, {} values", l.size, l.data.len()))
                }
                "analyze" => audio_dsp::analyze_audio_file(Path::new(req["path"].as_str().unwrap()), 200, "")
                    .map(|r| format!("{:.1} LUFS, peak {:.1}, {:?} BPM, key {:?}, {:.1} s", r.lufs_integrated, r.true_peak_dbtp, r.bpm, r.key, r.duration_sec)),
                "probe" => probe_media(req["path"].as_str().unwrap(), "").map(|m| format!("{} {} {}x{} {:.2}s {} {} subs {} tracks {}{}", m.kind, m.ext,
                    m.width, m.height, m.duration, m.vcodec, m.acodec, m.sub_tracks.len(), m.audio_tracks.len(), if m.hdr { " HDR" } else { "" })),
                "frame" => media_jobs::grab_video_frame_jpeg(req["path"].as_str().unwrap(), 1.0, 640, "").map(|v| format!("{} KB", v.len() / 1024)),
                "thumb" => imaging::render_fast_thumbnail(Path::new(req["path"].as_str().unwrap()), 512).map(|(b, m)| format!("{} KB {m}", b.len() / 1024)),
                "command" => encode::preview_encode_command(req["path"].as_str(), &serde_json::from_value(req["opts"].clone()).unwrap(), "", hw.as_deref()).map(|r| r.command),
                _ => Err(format!("unknown tool {tool}")),
            }
        });
        let name = job["name"].as_str().or(job["tool"].as_str()).unwrap_or("");
        failed += usize::from(res.is_err());
        println!("{name:<34} {:>7.2}s  {}", t.elapsed().as_secs_f64(), res.unwrap_or_else(|e| format!("ERROR {e}")));
    }
    assert_eq!(failed, 0);
}
