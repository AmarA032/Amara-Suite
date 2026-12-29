//! AVIF and HEIC pictures. Both are the same kind of box file around compressed pictures. The boxes are read and
//! written here, FFmpeg only turns the compressed pictures into pixels and back. So the old FFmpeg of some Linux
//! systems, which does not know these files, works as well.
use crate::icc::Wide;
use crate::ffmpeg::{find_ffmpeg, frame_timing_option, quiet_cmd};
use avif_serialize::constants::{ColorPrimaries, MatrixCoefficients, TransferCharacteristics};
use image::metadata::Orientation;
use image::{DynamicImage, GrayImage, RgbImage, RgbaImage};
use std::fs;
use std::io::{Read, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Condvar, Mutex};

/// A 24 megapixel photo needs about 500 MB while FFmpeg works on it, and batches use every core.
const AT_ONCE: usize = 4;
/// The same ceiling the `image` crate has for other formats: 512 MB of pixels.
const MAX_PIXELS: u64 = 512 * 1024 * 1024 / 4;
const DAMAGED: &str = "Failed to open image: this file is damaged or too large.";
const ALPHA: &[&[u8]] = &[b"urn:mpeg:mpegB:cicp:systems:auxiliary:alpha", b"urn:mpeg:hevc:2015:auxid:1"];

struct Gate(Mutex<usize>, Condvar);
struct Place;
static GATE: Gate = Gate(Mutex::new(0), Condvar::new());

fn wait_for_place() -> Place {
    let mut busy = GATE.0.lock().unwrap_or_else(|e| e.into_inner());
    while *busy >= AT_ONCE { busy = GATE.1.wait(busy).unwrap_or_else(|e| e.into_inner()); }
    *busy += 1;
    Place
}

impl Drop for Place {
    fn drop(&mut self) {
        *GATE.0.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        GATE.1.notify_one();
    }
}

pub fn ffmpeg() -> Result<PathBuf, String> {
    find_ffmpeg(&crate::settings::SettingsStore::load().get_str("ffmpeg_path"))
        .ok_or_else(|| "AVIF and HEIC pictures need FFmpeg. Install FFmpeg 8.0.1 or pick ffmpeg.exe in Settings.".into())
}

// ========================================================================= BOXES
fn be(data: &[u8], at: usize, bytes: usize) -> Option<u64> {
    Some(data.get(at..at.checked_add(bytes)?)?.iter().fold(0, |n, b| n << 8 | *b as u64))
}

/// Takes numbers from the front.
struct Cursor<'a>(&'a [u8]);
impl<'a> Cursor<'a> {
    fn bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let (now, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(now)
    }
    fn take(&mut self, len: usize) -> Option<u64> { be(self.bytes(len)?, 0, len) }
}

type Boxes<'a> = Vec<(&'a [u8], &'a [u8])>;

/// The boxes one after another: their type and what is in them.
fn boxes(mut data: &[u8]) -> Boxes<'_> {
    let mut found = Vec::new();
    while let Some(short) = be(data, 0, 4) {
        let (start, len) = match short {
            0 => (8, data.len() as u64),
            1 => (16, be(data, 8, 8).unwrap_or(0)),
            n => (8, n),
        };
        let Some(body) = usize::try_from(len).ok().and_then(|len| data.get(start..len)) else { break };
        found.push((&data[4..8], body));
        data = &data[len as usize..];
    }
    found
}

fn child<'a>(all: &[(&'a [u8], &'a [u8])], kind: &[u8; 4]) -> Option<&'a [u8]> {
    all.iter().find(|(k, _)| k == kind).map(|(_, body)| *body)
}

fn known_brand(start: &[u8]) -> bool {
    if start.get(4..8) != Some(b"ftyp") { return false; }
    let end = (be(start, 0, 4).unwrap_or(0) as usize).min(start.len());
    const BRANDS: [&[u8]; 10] = [b"avif", b"avis", b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"mif1", b"msf1"];
    start.get(8..end).is_some_and(|brands| brands.chunks_exact(4).any(|b| BRANDS.contains(&b)))
}

/// By content, like every other format: files saved from the web often carry the wrong extension.
pub fn is_heif(path: &Path) -> bool {
    let mut start = [0u8; 64];
    let read = fs::File::open(path).and_then(|mut f| f.read(&mut start)).unwrap_or(0);
    known_brand(&start[..read])
}

#[derive(Default)]
struct Item<'a> {
    id: u64,
    kind: &'a [u8],
    /// Only for `mime`: what is in it.
    mime: &'a [u8],
    props: Boxes<'a>,
    /// Pieces of the file, or of the `idat` box.
    inside: bool,
    pieces: Vec<Range<usize>>,
}

struct Pictures<'a> {
    file: &'a [u8],
    idat: Option<&'a [u8]>,
    items: Vec<Item<'a>>,
    /// Kind, from, to.
    links: Vec<(&'a [u8], u64, Vec<u64>)>,
    main: u64,
    moving: bool,
}

impl<'a> Pictures<'a> {
    fn read(file: &'a [u8]) -> Option<Self> {
        if !known_brand(file) { return None; }
        let top = boxes(file);
        let meta = boxes(child(&top, b"meta")?.get(4..)?);
        let pitm = child(&meta, b"pitm")?;
        let main = be(pitm, 4, if *pitm.first()? == 0 { 2 } else { 4 })?;

        let iinf = child(&meta, b"iinf")?;
        let mut items: Vec<Item> = boxes(iinf.get(if *iinf.first()? == 0 { 6 } else { 8 }..)?).into_iter().filter_map(|(_, infe)| {
            let mut at = Cursor(infe);
            let version = at.take(1)?;
            at.take(3)?;
            let id = at.take(match version { 2 => 2, 3 => 4, _ => return None })?;
            at.take(2)?;
            let kind = at.bytes(4)?;
            let mime = if kind == b"mime" { at.0.split(|b| *b == 0).nth(1).unwrap_or_default() } else { b"" };
            Some(Item { id, kind, mime, ..Default::default() })
        }).collect();

        let iprp = boxes(child(&meta, b"iprp")?);
        let props = boxes(child(&iprp, b"ipco")?);
        for (_, ipma) in iprp.iter().filter(|(k, _)| k == b"ipma") {
            let mut at = Cursor(ipma);
            let version = at.take(1)?;
            let wide = at.take(3)? & 1 == 1;
            for _ in 0..at.take(4)? {
                let id = at.take(if version == 0 { 2 } else { 4 })?;
                for _ in 0..at.take(1)? {
                    let index = if wide { at.take(2)? & 0x7fff } else { at.take(1)? & 0x7f } as usize;
                    let Some(prop) = index.checked_sub(1).and_then(|i| props.get(i)) else { continue };
                    if let Some(item) = items.iter_mut().find(|i| i.id == id) { item.props.push(*prop); }
                }
            }
        }

        let mut at = Cursor(child(&meta, b"iloc")?);
        let version = at.take(1)?;
        at.take(3)?;
        let sizes = at.take(2)? as usize;
        let (offset_len, length_len, base_len) = (sizes >> 12, sizes >> 8 & 15, sizes >> 4 & 15);
        let index_len = if version > 0 { sizes & 15 } else { 0 };
        for _ in 0..at.take(if version < 2 { 2 } else { 4 })? {
            let id = at.take(if version < 2 { 2 } else { 4 })?;
            let inside = version > 0 && at.take(2)? & 15 == 1;
            at.take(2)?;
            let base = at.take(base_len)?;
            let mut pieces = Vec::new();
            for _ in 0..at.take(2)? {
                at.take(index_len)?;
                let from = usize::try_from(base.checked_add(at.take(offset_len)?)?).ok()?;
                let len = usize::try_from(at.take(length_len)?).ok()?;
                pieces.push(from..from.checked_add(len)?);
            }
            if let Some(item) = items.iter_mut().find(|i| i.id == id) { (item.inside, item.pieces) = (inside, pieces); }
        }

        let mut links = Vec::new();
        if let Some(iref) = child(&meta, b"iref") {
            let id_len = if *iref.first()? == 0 { 2 } else { 4 };
            for (kind, body) in boxes(iref.get(4..)?) {
                let mut at = Cursor(body);
                let from = at.take(id_len)?;
                let to = (0..at.take(2)?).map(|_| at.take(id_len)).collect::<Option<Vec<_>>>()?;
                links.push((kind, from, to));
            }
        }
        Some(Self { file, idat: child(&meta, b"idat"), items, links, main, moving: child(&top, b"moov").is_some() })
    }

    fn item(&self, id: u64) -> Option<&Item<'a>> { self.items.iter().find(|i| i.id == id) }

    fn bytes(&self, item: &Item) -> Option<Vec<u8>> {
        let place = if item.inside { self.idat? } else { self.file };
        let mut all = Vec::new();
        for piece in &item.pieces { all.extend_from_slice(place.get(piece.clone())?); }
        Some(all)
    }

    fn alpha(&self) -> Option<&Item<'a>> {
        self.items.iter().find(|i| self.links.iter().any(|(kind, from, to)| *kind == b"auxl" && *from == i.id && to.contains(&self.main))
            && child(&i.props, b"auxC").and_then(|b| b.get(4..)).is_some_and(|name| ALPHA.iter().any(|a| name.starts_with(a))))
    }

    /// As it is shown: after cropping and turning.
    fn size(&self) -> Option<(u32, u32)> {
        let mut size = stored_size(self.item(self.main)?)?;
        for (kind, body) in &self.item(self.main)?.props {
            match *kind {
                b"clap" => { let (_, _, w, h) = crop(body, size)?; size = (w, h); }
                b"irot" if body.first()? & 1 == 1 => size = (size.1, size.0),
                _ => {}
            }
        }
        Some(size)
    }

    /// The TIFF block. The note which way is up is taken out: these files have their own way to say that.
    fn exif(&self) -> Option<Vec<u8>> {
        let raw = self.items.iter().filter(|i| i.kind == b"Exif").find_map(|i| self.bytes(i))?;
        let mut tiff = raw.get(4usize.checked_add(be(&raw, 0, 4)? as usize)?..)?.to_vec();
        let _ = Orientation::remove_from_exif_chunk(&mut tiff);
        (!is_blank(&tiff)).then_some(tiff)
    }
}

fn stored_size(item: &Item) -> Option<(u32, u32)> {
    let ispe = child(&item.props, b"ispe")?;
    let (w, h) = (be(ispe, 4, 4)?, be(ispe, 8, 4)?);
    (w > 0 && h > 0 && w.checked_mul(h)? <= MAX_PIXELS).then_some((w as u32, h as u32))
}

/// Left, top, width and height inside a picture of the given size.
fn crop(clap: &[u8], (w, h): (u32, u32)) -> Option<(u32, u32, u32, u32)> {
    let part = |at| Some(be(clap, at, 4)? as u32 as i32 as f64 / (be(clap, at + 4, 4)?.max(1) as f64));
    let (cw, ch) = (part(0)?.round().clamp(1., w as f64), part(8)?.round().clamp(1., h as f64));
    let x = ((w as f64 - cw) / 2. + part(16)?).round().clamp(0., w as f64 - cw);
    let y = ((h as f64 - ch) / 2. + part(24)?).round().clamp(0., h as f64 - ch);
    Some((x as u32, y as u32, cw as u32, ch as u32))
}

fn with_pictures<T>(path: &Path, use_it: impl FnOnce(&Pictures) -> Result<T, String>) -> Result<T, String> {
    let file = fs::read(path).map_err(|e| e.to_string())?;
    use_it(&Pictures::read(&file).ok_or(DAMAGED)?)
}

/// Size of the upright picture. Needs no FFmpeg.
pub fn size(path: &Path) -> Result<(u32, u32), String> { with_pictures(path, |p| p.size().ok_or_else(|| DAMAGED.into())) }

pub fn is_moving(path: &Path) -> bool { is_heif(path) && with_pictures(path, |p| Ok(p.moving)).unwrap_or(false) }

// ========================================================================= PIXELS
fn what_went_wrong(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    lines.clone().find(|l| ["rror", "nvalid", "nknown", "nrecognized"].iter().any(|w| l.contains(w)))
        .or_else(|| lines.next_back()).unwrap_or("no details").to_string()
}

/// Feeds FFmpeg while reading its answer, neither can wait for the other. Also returns what it said about the input.
fn through_ffmpeg(ff: &Path, args: &[&str], input: &[u8]) -> Result<(Vec<u8>, String), String> {
    let _place = wait_for_place();
    let mut child = quiet_cmd(ff).args(["-hide_banner", "-nostats", "-loglevel", "info"]).args(args)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("No FFmpeg stdin")?;
    let done = std::thread::scope(|s| {
        // It fails when FFmpeg gives up early. FFmpeg says why.
        s.spawn(move || { let _ = stdin.write_all(input); });
        child.wait_with_output()
    }).map_err(|e| e.to_string())?;
    if done.status.success() && !done.stdout.is_empty() {
        Ok((done.stdout, String::from_utf8_lossy(&done.stderr).into_owned()))
    } else { Err(what_went_wrong(&done.stderr)) }
}

/// The plainest container for AV1, every FFmpeg knows it.
fn ivf(frames: &[Vec<u8>], w: u32, h: u32) -> Vec<u8> {
    let mut out = [b"DKIF\0\0\x20\0AV01", &(w as u16).to_le_bytes()[..], &(h as u16).to_le_bytes(), &25u32.to_le_bytes(),
        &1u32.to_le_bytes(), &(frames.len() as u32).to_le_bytes(), &[0; 4]].concat();
    for (i, frame) in frames.iter().enumerate() {
        out.extend((frame.len() as u32).to_le_bytes());
        out.extend((i as u64).to_le_bytes());
        out.extend(frame);
    }
    out
}

/// HEVC as a plain stream: the settings from the header first, and start codes instead of lengths.
fn annex_b(hvcc: &[u8], frame: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(frame.len() + 200);
    let mut add = |unit: &[u8]| { out.extend([0, 0, 0, 1]); out.extend(unit); };
    let length_len = (*hvcc.get(21)? & 3) as usize + 1;
    let mut at = Cursor(hvcc.get(22..)?);
    for _ in 0..at.take(1)? {
        at.take(1)?;
        for _ in 0..at.take(2)? {
            let len = at.take(2)? as usize;
            add(at.bytes(len)?);
        }
    }
    let mut at = Cursor(frame);
    while !at.0.is_empty() {
        let len = at.take(length_len)? as usize;
        add(at.bytes(len)?);
    }
    Some(out)
}

/// One picture of the file, put together from its tiles. `depth`: 3 for color, 1 for transparency.
fn pixels(all: &Pictures, item: &Item, depth: usize, ff: &Path) -> Result<Vec<u8>, String> {
    let (w, h) = stored_size(item).ok_or(DAMAGED)?;
    let (tiles, across): (Vec<&Item>, usize) = if item.kind == b"grid" {
        let grid = all.bytes(item).ok_or(DAMAGED)?;
        let (rows, columns) = (*grid.get(2).ok_or(DAMAGED)? as usize + 1, *grid.get(3).ok_or(DAMAGED)? as usize + 1);
        let ids = all.links.iter().find(|(kind, from, _)| *kind == b"dimg" && *from == item.id).map(|l| &l.2[..]).unwrap_or_default();
        let tiles: Vec<_> = ids.iter().filter_map(|id| all.item(*id)).collect();
        if tiles.len() != rows * columns { return Err(DAMAGED.into()); }
        (tiles, columns)
    } else {
        (vec![item], 1)
    };
    let first = tiles[0];
    let (tw, th) = stored_size(first).ok_or(DAMAGED)?;
    if tiles.iter().any(|t| t.kind != first.kind || stored_size(t) != Some((tw, th)))
        || tw as u64 * th as u64 * tiles.len() as u64 > MAX_PIXELS * 2 { return Err(DAMAGED.into()); }

    let (format, input) = match first.kind {
        b"av01" => {
            let frames = tiles.iter().map(|t| all.bytes(t)).collect::<Option<Vec<_>>>().ok_or(DAMAGED)?;
            ("ivf", ivf(&frames, tw, th))
        }
        b"hvc1" | b"hev1" => {
            let frames = tiles.iter().map(|t| annex_b(child(&t.props, b"hvcC")?, &all.bytes(t)?)).collect::<Option<Vec<_>>>().ok_or(DAMAGED)?;
            ("hevc", frames.concat())
        }
        other => return Err(format!("Failed to open image: pictures stored as \"{}\" are not supported.", String::from_utf8_lossy(other))),
    };

    let mut filter = String::from("scale=flags=bicubic+accurate_rnd+full_chroma_int");
    // The header has the last word about the colors.
    let colr = [item, first].into_iter().flat_map(|i| &i.props).find(|(k, b)| *k == b"colr" && b.starts_with(b"nclx"));
    if let Some((_, nclx)) = colr.filter(|_| depth == 3) {
        let matrix = match be(nclx, 8, 2) { Some(1) => "bt709", Some(5 | 6) => "smpte170m", Some(9) => "bt2020", _ => "" };
        if !matrix.is_empty() { filter += &format!(":in_color_matrix={matrix}"); }
        if let Some(full) = nclx.get(10) { filter += if full >> 7 == 1 { ":in_range=pc" } else { ":in_range=tv" }; }
    }
    let shape = format!(",format={},crop={tw}:{th}:0:0", if depth == 3 { "rgb24" } else { "gray" });
    let read = |filter: String| through_ffmpeg(ff, &["-f", format, "-i", "pipe:0", "-an", "-vf", &filter, frame_timing_option(ff), "passthrough",
        "-f", "rawvideo", "pipe:1"], &input).map_err(|e| format!("Failed to open image: FFmpeg could not read this picture ({e})."));
    let (mut raw, said) = read(filter.clone() + &shape)?;
    // The encoder of Windows forgets to write down which matrix it used. It is the one that belongs to its other two answers.
    if depth == 3 && colr.is_none() && said.contains("unknown/bt709/") {
        raw = read(filter + ":in_color_matrix=bt709" + &shape)?.0;
    }
    let (tile_row, tile_size) = (tw as usize * depth, tw as usize * th as usize * depth);
    if raw.len() != tile_size * tiles.len() { return Err(DAMAGED.into()); }
    if tiles.len() == 1 && (w, h) == (tw, th) { return Ok(raw); }

    let row = w as usize * depth;
    let mut whole = vec![0; row * h as usize];
    for (i, tile) in raw.chunks_exact(tile_size).enumerate() {
        let (left, top) = (i % across * tile_row, i / across * th as usize);
        let len = tile_row.min(row.saturating_sub(left));
        if len == 0 { continue; }
        for (y, line) in tile.chunks_exact(tile_row).enumerate().take((h as usize).saturating_sub(top)) {
            let to = (top + y) * row + left;
            whole[to..to + len].copy_from_slice(&line[..len]);
        }
    }
    Ok(whole)
}

/// The upright picture and its EXIF data. Of a moving file only the still picture is read.
pub fn open(path: &Path) -> Result<(DynamicImage, Option<Vec<u8>>), String> {
    let ff = ffmpeg()?;
    with_pictures(path, |all| {
        let main = all.item(all.main).ok_or(DAMAGED)?;
        let (w, h) = stored_size(main).ok_or(DAMAGED)?;
        let color = RgbImage::from_raw(w, h, pixels(all, main, 3, &ff)?).ok_or(DAMAGED)?;
        let mut img = match all.alpha() {
            None => DynamicImage::ImageRgb8(color),
            Some(item) => {
                let (aw, ah) = stored_size(item).ok_or(DAMAGED)?;
                let mask = GrayImage::from_raw(aw, ah, pixels(all, item, 1, &ff)?).ok_or(DAMAGED)?;
                let mask = crate::imaging::fast_resize_luma(&mask, w, h, true);
                let mut both = DynamicImage::ImageRgb8(color).into_rgba8();
                for (p, a) in both.pixels_mut().zip(mask.into_raw()) { p[3] = a; }
                DynamicImage::ImageRgba8(both)
            }
        };
        // A profile says it best. Without one, 12 stands for Display P3.
        let colors: Vec<&[u8]> = main.props.iter().filter(|(k, _)| *k == b"colr").map(|(_, b)| *b).collect();
        let wide = match colors.iter().find(|b| is_icc(b"colr", b)) {
            Some(profile) => Wide::from_profile(&profile[4..]),
            None => colors.iter().any(|b| b.starts_with(b"nclx") && be(b, 4, 2) == Some(12)).then(Wide::display_p3),
        };
        if let Some(wide) = wide { wide.apply(&mut img); }
        for (kind, body) in &main.props {
            let how = body.first().copied().unwrap_or(0);
            match *kind {
                b"clap" => {
                    let (x, y, cw, ch) = crop(body, (img.width(), img.height())).ok_or(DAMAGED)?;
                    img = img.crop_imm(x, y, cw, ch);
                }
                // Counted against the clock.
                b"irot" => img = match how & 3 { 1 => img.rotate270(), 2 => img.rotate180(), 3 => img.rotate90(), _ => img },
                b"imir" => img = if how & 1 == 0 { img.flipv() } else { img.fliph() },
                _ => {}
            }
        }
        Ok((img, all.exif()))
    })
}

// ========================================================================= WRITING AVIF
/// AVIF looks as good as a JPEG with a much lower number. The slider means the same for both.
fn quantizer(quality: u8) -> u8 {
    const SAME_LOOK: [(f64, f64); 7] = [(10., 20.), (50., 48.), (60., 51.), (70., 56.), (80., 64.), (90., 77.), (100., 98.)];
    let q = (quality as f64).clamp(10., 100.);
    let i = SAME_LOOK.windows(2).position(|p| q <= p[1].0).unwrap_or(SAME_LOOK.len() - 2);
    let ((x0, y0), (x1, y1)) = (SAME_LOOK[i], SAME_LOOK[i + 1]);
    (63. - (y0 + (y1 - y0) * (q - x0) / (x1 - x0)) * 0.63).round() as u8
}

/// One compressed picture, without a file around it.
fn av1(ff: &Path, raw: &[u8], (w, h): (u32, u32), from: &str, to: &str, crf: u8) -> Result<Vec<u8>, String> {
    let filter = if from == "gray" { format!("format={to},setparams=range=pc:colorspace=smpte170m") } else {
        format!("scale=out_color_matrix=smpte170m:out_range=pc:flags=bicubic+accurate_rnd+full_chroma_int,format={to}")
    };
    let (size, crf) = (format!("{w}x{h}"), crf.to_string());
    let done = through_ffmpeg(ff, &["-f", "rawvideo", "-pix_fmt", from, "-s", &size, "-i", "pipe:0", "-vf", &filter, "-frames:v", "1",
        "-c:v", "libaom-av1", "-cpu-used", "6", "-row-mt", "1", "-crf", &crf, "-b:v", "0", "-g", "1", "-color_range", "pc",
        "-colorspace", "smpte170m", "-color_primaries", "bt709", "-color_trc", "iec61966-2-1", "-f", "ivf", "pipe:1"], raw)
        .map_err(|e| format!("AVIF encoding failed: {e}"))?.0;
    // 32 bytes about the file, then the size of the picture and its time.
    let len = done.get(32..36).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or("AVIF encoding failed")?;
    let frame = done.get(44..44 + len).ok_or("AVIF encoding failed")?;
    // Video marks where a picture starts, AVIF does not want that.
    Ok(frame.strip_prefix(&[0x12, 0]).unwrap_or(frame).to_vec())
}

pub fn encode(img: &RgbaImage, quality: u8, exif: Option<Vec<u8>>) -> Result<Vec<u8>, String> {
    let ff = ffmpeg()?;
    let crf = quantizer(quality);
    let fine = quality >= 90;
    let color = av1(&ff, img.as_raw(), img.dimensions(), "rgba", if fine { "yuv444p" } else { "yuv420p" }, crf)?;
    let alpha = if img.as_raw().chunks_exact(4).any(|p| p[3] != 255) {
        let mask: Vec<u8> = img.as_raw().chunks_exact(4).map(|p| p[3]).collect();
        Some(av1(&ff, &mask, img.dimensions(), "gray", "gray", crf.min(18))?)
    } else { None };
    let mut file = avif_serialize::Aviffy::new();
    file.set_full_color_range(true).set_matrix_coefficients(MatrixCoefficients::Bt601)
        .set_color_primaries(ColorPrimaries::Bt709).set_transfer_characteristics(TransferCharacteristics::Srgb)
        .set_chroma_subsampling((!fine, !fine)).set_seq_profile(fine as u8);
    if let Some(exif) = exif { file.set_exif(exif); }
    let mut out = Vec::new();
    file.write(&mut out, &color, alpha.as_deref(), img.width(), img.height(), 8).map_err(|e| format!("AVIF encoding failed: {e}"))?;
    Ok(out)
}

// ========================================================================= METADATA
const EMPTY_TIFF: &[u8] = b"MM\0*\0\0\0\x08\0\0\0\0\0\0";

fn is_blank(text: &[u8]) -> bool {
    text.strip_prefix(EMPTY_TIFF).unwrap_or(text).iter().all(|b| matches!(b, 0 | b' '))
}

#[derive(Debug, Default)]
pub struct Notes {
    pub format: &'static str,
    /// The TIFF block, and how many bytes it takes in the file.
    pub exif: Option<(Vec<u8>, usize)>,
    pub xmp: Option<usize>,
    pub icc: Option<usize>,
}

fn is_xmp(item: &Item) -> bool { item.kind == b"mime" && item.mime.starts_with(b"application/rdf+xml") }
fn is_icc(kind: &[u8], body: &[u8]) -> bool { kind == b"colr" && (body.starts_with(b"prof") || body.starts_with(b"rICC")) }

pub fn notes(file: &[u8]) -> Result<Notes, String> {
    let all = Pictures::read(file).ok_or(DAMAGED)?;
    let first = all.item(all.main).ok_or(DAMAGED)?;
    let av1 = file[8..].starts_with(b"avi") || first.kind == b"av01";
    let size = |i: &Item| i.pieces.iter().map(|p| p.len()).sum::<usize>();
    Ok(Notes {
        format: if av1 { "AVIF" } else { "HEIC" },
        exif: all.exif().map(|tiff| (tiff, all.items.iter().filter(|i| i.kind == b"Exif").map(size).sum())),
        xmp: all.items.iter().filter(|i| is_xmp(i) && all.bytes(i).is_some_and(|b| !is_blank(&b))).map(size).reduce(|a, b| a + b),
        icc: all.items.iter().flat_map(|i| &i.props).find(|(k, b)| is_icc(k, b)).map(|(_, b)| b.len()),
    })
}

/// Overwrites the notes in place. Nothing moves, so the picture itself stays bit for bit the same, and so does the size.
pub fn clean(mut file: Vec<u8>, keep_icc: bool) -> Result<(Vec<u8>, usize), String> {
    let all = Pictures::read(&file).ok_or(DAMAGED)?;
    if all.moving { return Err("Animated AVIF and HEIC files cannot be cleaned yet.".into()); }
    let start = file.as_ptr() as usize;
    // Everything in here points into the file itself.
    let place = |part: &[u8]| part.as_ptr() as usize - start;
    let mut work: Vec<(Vec<Range<usize>>, Vec<u8>)> = Vec::new();
    for item in all.items.iter().filter(|i| i.kind == b"Exif" || is_xmp(i)) {
        if all.bytes(item).is_none_or(|b| is_blank(b.get(4..).unwrap_or_default()) && item.kind == b"Exif" || is_blank(&b)) { continue; }
        let base = if item.inside { all.idat.map(place).unwrap_or(0) } else { 0 };
        let pieces: Vec<_> = item.pieces.iter().map(|p| p.start + base..p.end + base).collect();
        let len: usize = pieces.iter().map(|p| p.len()).sum();
        let mut empty = if item.kind == b"Exif" { [&[0; 4], EMPTY_TIFF].concat() } else { Vec::new() };
        if empty.len() > len { empty.clear(); }
        empty.resize(len, if item.kind == b"Exif" { 0 } else { b' ' });
        work.push((pieces, empty));
    }
    if !keep_icc {
        let mut seen = Vec::new();
        for (kind, body) in all.items.iter().flat_map(|i| &i.props).filter(|(k, b)| is_icc(k, b)) {
            if seen.contains(&place(kind)) { continue; }
            seen.push(place(kind));
            // An empty box in its place: the others are counted, none may go missing.
            work.push((vec![place(kind)..place(kind) + 4, place(body)..place(body) + body.len()], [&b"free"[..], &vec![0; body.len()]].concat()));
        }
    }
    drop(all);
    for (pieces, with) in &work {
        let mut done = 0;
        for piece in pieces {
            let len = piece.len();
            file.get_mut(piece.clone()).ok_or(DAMAGED)?.copy_from_slice(&with[done..done + len]);
            done += len;
        }
    }
    Ok((file, work.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compress::compress_image_file;
    use crate::imaging::{open_photo, photo_size, process_single_image, render_fast_thumbnail, BatchImageRequest};

    // Written by libavif, not by this app. 60x40: red, green, blue and light gray quarters.
    fn sample(name: &str) -> PathBuf { Path::new("testdata").join(name) }

    fn near(p: image::Rgba<u8>, [r, g, b]: [u8; 3]) -> bool {
        p[0].abs_diff(r) < 14 && p[1].abs_diff(g) < 14 && p[2].abs_diff(b) < 14
    }
    const RED: [u8; 3] = [220, 30, 30];
    const GREEN: [u8; 3] = [30, 180, 60];
    const BLUE: [u8; 3] = [30, 60, 220];
    const LIGHT: [u8; 3] = [240, 240, 240];

    /// Which colors sit top left, top right, bottom left and bottom right after each EXIF turn.
    const TURNS: [(&str, [[u8; 3]; 4]); 8] = [
        ("plain", [RED, GREEN, BLUE, LIGHT]), ("up2", [GREEN, RED, LIGHT, BLUE]),
        ("up3", [LIGHT, BLUE, GREEN, RED]), ("up4", [BLUE, LIGHT, RED, GREEN]),
        ("up5", [RED, BLUE, GREEN, LIGHT]), ("up6", [BLUE, RED, LIGHT, GREEN]),
        ("up7", [LIGHT, GREEN, BLUE, RED]), ("up8", [GREEN, LIGHT, RED, BLUE]),
    ];

    fn request(format: &str) -> BatchImageRequest {
        BatchImageRequest {
            job_id: "t".into(), paths: vec![], format: format.into(), quality: 90, compression: Some(1), keep_exif: true,
            resize_mode: "none".into(), resize_value: 0, rotate: 0, flip_h: false, flip_v: false, grayscale: false, bg_color: None,
        }
    }

    #[test]
    fn the_header_tells_size_turn_transparency_and_exif() {
        for (name, _) in TURNS {
            let path = sample(&format!("{name}.avif"));
            let sideways = name.starts_with("up") && name.as_bytes()[2] >= b'5';
            assert_eq!(photo_size(&path).unwrap(), if sideways { (40, 60) } else { (60, 40) }, "{name}");
            let file = fs::read(&path).unwrap();
            let head = Pictures::read(&file).unwrap();
            assert!(head.alpha().is_none() && !head.moving, "{name}");
            assert_eq!(head.exif().is_some(), name != "plain", "{name}");
            if let Some(exif) = head.exif() { assert!(exif.starts_with(b"MM\0*") && exif.windows(5).any(|w| w == b"Amara")); }
        }
        assert!(Pictures::read(&fs::read(sample("clear-corner.avif")).unwrap()).unwrap().alpha().is_some());
        assert!(is_moving(&sample("moving.avif")) && !is_moving(&sample("plain.avif")));
    }

    #[test]
    fn a_broken_file_is_an_error_and_never_a_crash() {
        let look = |file: &[u8]| { let _ = (Pictures::read(file).map(|p| (p.size(), p.exif())), notes(file), clean(file.to_vec(), false)); };
        let whole = fs::read(sample("up6.avif")).unwrap();
        for end in 0..whole.len() { look(&whole[..end]); }
        for at in 0..whole.len() {
            for value in [0, 1, 0x7f, 0xff] {
                let mut bad = whole.clone();
                bad[at] = value;
                look(&bad);
            }
        }
        assert!(!known_brand(b"") && !known_brand(b"\x89PNG\r\n\x1a\n") && Pictures::read(b"\0\0\0\x20ftypavif").is_none());
    }

    #[test]
    fn the_quality_number_only_goes_one_way() {
        let all: Vec<u8> = (10..=100).map(quantizer).collect();
        assert!(all.windows(2).all(|w| w[0] >= w[1]), "{all:?}");
        assert!(all[0] <= 63 && *all.last().unwrap() <= 2, "{all:?}");
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn avif_opens_upright_with_the_right_colors() {
        for (name, colors) in TURNS {
            let img = open_photo(&sample(&format!("{name}.avif"))).unwrap().to_rgba8();
            let (w, h) = img.dimensions();
            for (i, want) in colors.into_iter().enumerate() {
                let p = *img.get_pixel(w / 4 + (i as u32 % 2) * w / 2, h / 4 + (i as u32 / 2) * h / 2);
                assert!(near(p, want), "{name}, quarter {i}: {p:?} is not {want:?}");
            }
        }
        let img = open_photo(&sample("clear-corner.avif")).unwrap();
        assert!(img.color().has_alpha());
        assert_eq!((img.to_rgba8().get_pixel(5, 5)[3], img.to_rgba8().get_pixel(50, 35)[3]), (255, 0));
        assert_eq!(render_fast_thumbnail(&sample("clear-corner.avif"), 512).unwrap().1, "image/png");
        assert_eq!(render_fast_thumbnail(&sample("moving.avif"), 512).unwrap().1, "image/jpeg");
        // Saved from the web under the wrong name.
        let dir = tempfile::tempdir().unwrap();
        let wrong = dir.path().join("Işık & kar's [1] %d.jpg");
        fs::copy(sample("up6.avif"), &wrong).unwrap();
        assert_eq!(open_photo(&wrong).unwrap().width(), 40);
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn pictures_are_written_as_avif_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let out_dir = dir.path().to_str().unwrap();
        for (from, clear) in [("plain.avif", false), ("clear-corner.avif", true)] {
            let png = process_single_image(&sample(from), out_dir, &request("png")).unwrap().output_path;
            let done = process_single_image(Path::new(&png), out_dir, &request("avif")).unwrap();
            assert!(done.output_path.ends_with(".avif") && (done.width, done.height) == (60, 40));
            let file = fs::read(&done.output_path).unwrap();
            let head = Pictures::read(&file).unwrap();
            assert_eq!((head.size(), head.alpha().is_some()), (Some((60, 40)), clear), "{from}");
            let img = open_photo(Path::new(&done.output_path)).unwrap().to_rgba8();
            assert!(near(*img.get_pixel(10, 10), RED) && near(*img.get_pixel(50, 10), GREEN) && near(*img.get_pixel(10, 30), BLUE));
            assert_eq!(img.get_pixel(55, 35)[3], if clear { 0 } else { 255 });
        }
        // Odd sizes, down to one pixel. There, and at the lowest quality, old versions of FFmpeg hardly keep the color.
        for (w, h) in [(1, 1), (1, 50), (33, 17), (301, 201)] {
            for quality in [10, 80] {
                let bytes = encode(&RgbaImage::from_pixel(w, h, image::Rgba([200, 90, 20, 255])), quality, None).unwrap();
                let path = dir.path().join("odd.avif");
                fs::write(&path, bytes).unwrap();
                let img = open_photo(&path).unwrap().to_rgba8();
                assert_eq!(img.dimensions(), (w, h));
                let middle = *img.get_pixel(w / 2, h / 2);
                assert!(quality == 10 || w == 1 || near(middle, [200, 90, 20]), "{w}x{h}: {middle:?}");
            }
        }
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn the_camera_data_of_an_avif_survives_only_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        for (format, keep) in [("jpg", true), ("jpg", false), ("avif", true), ("avif", false), ("webp", true)] {
            let mut req = request(format);
            req.keep_exif = keep;
            let out = process_single_image(&sample("up6.avif"), dir.path().to_str().unwrap(), &req).unwrap().output_path;
            assert_eq!(photo_size(Path::new(&out)).unwrap(), (40, 60));
            assert_eq!(fs::read(&out).unwrap().windows(5).any(|w| w == b"Amara"), keep, "{format}");
        }
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn an_avif_gets_smaller_and_stays_an_avif() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.avif");
        let art = RgbaImage::from_fn(300, 200, |x, y| image::Rgba([(x * y % 251) as u8, (x * 7 % 200) as u8, 90, if x < 100 { 0 } else { 255 }]));
        fs::write(&src, encode(&art, 100, None).unwrap()).unwrap();
        let sizes = ["light", "balanced", "strong"].map(|mode| {
            let (out, before, after, _) = compress_image_file(&src, dir.path().to_str().unwrap(), mode, 1.0, "").unwrap();
            assert_eq!(out.extension().unwrap(), "avif");
            let img = open_photo(&out).unwrap().to_rgba8();
            assert_eq!((img.dimensions(), img.get_pixel(10, 10)[3], img.get_pixel(200, 10)[3]), ((300, 200), 0, 255));
            assert!(after < before, "{mode}: {before} -> {after}");
            after
        });
        assert!(sizes[0] > sizes[1] && sizes[1] > sizes[2], "{sizes:?}");
        let (_, _, after, _) = compress_image_file(&src, dir.path().to_str().unwrap(), "target", 0.05, "").unwrap();
        assert!(after <= 52_429, "{after}");
        assert!(compress_image_file(&sample("moving.avif"), dir.path().to_str().unwrap(), "light", 1.0, "").unwrap_err().contains("Animated"));
    }

    #[test]
    fn cleaning_takes_the_notes_and_leaves_the_picture() {
        use crate::rust_tools::{inspect_metadata, strip_single_lossless};
        let dir = tempfile::tempdir().unwrap();
        for name in ["up6.avif", "phone.heic"] {
            let src = sample(name);
            let before = inspect_metadata(&src).unwrap();
            assert!(before.has_exif && before.tags.iter().any(|t| t.value == "Amara"), "{name}: {before:?}");
            assert_eq!(before.format, if name.ends_with("heic") { "HEIC" } else { "AVIF" });
            let done = strip_single_lossless(&src, dir.path().to_str().unwrap(), true, false).unwrap();
            assert_eq!((done.removed_chunks > 0, done.before_bytes), (true, done.after_bytes));
            let after = inspect_metadata(Path::new(&done.output_path)).unwrap();
            assert!(!after.has_exif && !after.has_gps && !after.has_xmp && after.tags.is_empty(), "{name}: {after:?}");
            let (old, new) = (fs::read(&src).unwrap(), fs::read(&done.output_path).unwrap());
            assert!(!new.windows(5).any(|w| w == b"Amara"));
            let (a, b) = (Pictures::read(&old).unwrap(), Pictures::read(&new).unwrap());
            assert_eq!((a.size(), a.bytes(a.item(a.main).unwrap())), (b.size(), b.bytes(b.item(b.main).unwrap())), "{name}");
            // A second time there is nothing left to do.
            assert_eq!(clean(new.clone(), true).unwrap(), (new, 0));
        }
        assert!(clean(fs::read(sample("moving.avif")).unwrap(), true).is_err());
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn scans_stored_like_video_open_too() {
        let path = tempfile::tempdir().unwrap().keep().join("scan.tif");
        let made = quiet_cmd(&ffmpeg().unwrap()).args(["-v", "error", "-f", "lavfi", "-i", "color=red:s=90x60", "-frames:v", "1", "-pix_fmt", "yuv420p"]).arg(&path).status().unwrap();
        assert!(made.success());
        assert_eq!(photo_size(&path).unwrap(), (90, 60));
        assert!(open_photo(&path).unwrap().to_rgb8().get_pixel(9, 9)[0] > 240);
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    #[ignore = "requires FFmpeg"]
    fn heic_photos_open_like_the_others() {
        // windows.heic is from the encoder of Windows, phone.heic is made of tiles, turned, and has camera data, as phones do it.
        for (name, size, colors) in [("windows.heic", (60, 40), [RED, GREEN, BLUE, LIGHT]), ("phone.heic", (400, 600), [BLUE, RED, LIGHT, GREEN]),
            ("tiles.avif", (600, 400), [RED, GREEN, BLUE, LIGHT])] {
            assert_eq!(photo_size(&sample(name)).unwrap(), size, "{name}");
            let img = open_photo(&sample(name)).unwrap().to_rgba8();
            assert_eq!(img.dimensions(), size, "{name}");
            for (i, want) in colors.into_iter().enumerate() {
                let p = *img.get_pixel(size.0 / 4 + (i as u32 % 2) * size.0 / 2, size.1 / 4 + (i as u32 / 2) * size.1 / 2);
                assert!(near(p, want), "{name}, quarter {i}: {p:?} is not {want:?}");
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let out = process_single_image(&sample("phone.heic"), dir.path().to_str().unwrap(), &request("same")).unwrap().output_path;
        assert!(out.ends_with(".jpg"));
        assert_eq!(photo_size(Path::new(&out)).unwrap(), (400, 600));
        let (small, _, _, _) = compress_image_file(&sample("phone.heic"), dir.path().to_str().unwrap(), "balanced", 1.0, "").unwrap();
        assert_eq!((small.extension().unwrap().to_str(), photo_size(&small).unwrap()), (Some("avif"), (400, 600)));
    }
}
