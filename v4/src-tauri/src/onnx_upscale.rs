//! 100% Pure Rust Real-ESRGAN Upscaler (`amara/upscale.py` exact port, ZERO PyTorch, ZERO Python!):
//! - Opens official SHA-256 verified Real-ESRGAN `.pth` ZIP files with a strict, sandboxed pickle
//!   opcode reader (allowlists ONLY `collections.OrderedDict`, `torch.*Storage`, `_rebuild_tensor*`
//!   — zero arbitrary code execution!).
//! - Blends `realesr-general-x4v3.pth` + `realesr-general-wdn-x4v3.pth` when `denoise < 1.0`.
//! - Builds `SRVGGNetCompact` (32/16 conv + PReLU + PixelShuffle + nearest skip) and `RRDBNet`
//!   (23/6 RRDB blocks + two 2× nearest upsamples) directly in memory as ONNX opset 17 protobuf bytes
//!   with uint8 NHWC input/output (`Cast`/`Transpose`/`AveragePool` downscale right on GPU!).
//! - Runs whole-frame when memory permits, falling back cleanly to overlapped equal-split tiles
//!   (`PRE = 10`, `OVERLAP = 16`) for both images and streaming FFmpeg videos!

use crate::ai_engine::download_model;
use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, find_ffmpeg, probe_media, quiet_cmd};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::onnx_rt::{ensure_ort_dll, with_memory_session};
use image::{ImageBuffer, ImageFormat, RgbImage};
use ort::session::Session;
use ort::value::TensorRef;
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Instant;
use tauri::AppHandle;

#[derive(Debug, Clone)]
pub struct TensorData {
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

// ========================================================================= 1. Safe PyTorch `.pth` Reader
#[derive(Debug, Clone, Copy)]
enum DType {
    F32,
    F16,
    F64,
    I64,
    I32,
    U8,
}

#[derive(Debug, Clone)]
enum PVal {
    None,
    Bool,
    Int(i64),
    Str(String),
    Tuple(Vec<PVal>),
    List(Vec<PVal>),
    Dict(Vec<(String, PVal)>),
    Global(String, String),
    Storage(DType, String),
    Tensor(TensorData),
    Mark,
}

fn f16_to_f32(bits: u16) -> f32 {
    let sign = ((bits >> 15) as u32) << 31;
    let exp = ((bits >> 10) & 0x1F) as u32;
    let frac = (bits & 0x03FF) as u32;
    if exp == 0 {
        if frac == 0 {
            return f32::from_bits(sign);
        }
        let mut e = -14i32;
        let mut m = frac;
        while (m & 0x0400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x03FF;
        let f_exp = ((e + 127) as u32) << 23;
        return f32::from_bits(sign | f_exp | (m << 13));
    }
    if exp == 31 {
        return f32::from_bits(sign | 0x7F80_0000 | (frac << 13));
    }
    let f_exp = (exp + 112) << 23;
    f32::from_bits(sign | f_exp | (frac << 13))
}

fn decode_storage_to_f32(raw: &[u8], dtype: DType) -> Vec<f32> {
    match dtype {
        DType::F32 => raw
            .chunks_exact(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect(),
        DType::F16 => raw
            .chunks_exact(2)
            .map(|c| f16_to_f32(u16::from_le_bytes([c[0], c[1]])))
            .collect(),
        DType::F64 => raw
            .chunks_exact(8)
            .map(|c| f64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) as f32)
            .collect(),
        DType::I64 => raw
            .chunks_exact(8)
            .map(|c| i64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) as f32)
            .collect(),
        DType::I32 => raw
            .chunks_exact(4)
            .map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]]) as f32)
            .collect(),
        DType::U8 => raw.iter().map(|&b| b as f32).collect(),
    }
}

fn as_usize_vec(v: &PVal) -> Result<Vec<usize>, String> {
    let items = match v {
        PVal::Tuple(xs) | PVal::List(xs) => xs,
        _ => return Err("Expected tuple/list of integers in tensor spec".into()),
    };
    let mut out = Vec::with_capacity(items.len());
    for it in items {
        match it {
            PVal::Int(n) => out.push((*n).max(0) as usize),
            _ => return Err("Non-integer dimension in tensor spec".into()),
        }
    }
    Ok(out)
}

fn rebuild_strided(flat: &[f32], offset: usize, shape: &[usize], strides: &[usize]) -> Result<TensorData, String> {
    if shape.is_empty() {
        let v = flat.get(offset).copied().unwrap_or(0.0);
        return Ok(TensorData { shape: vec![], data: vec![v] });
    }
    let total: usize = shape.iter().try_fold(1usize, |a, &b| a.checked_mul(b)).ok_or("Tensor overflow")?;
    if total == 0 {
        return Ok(TensorData { shape: shape.to_vec(), data: vec![] });
    }
    // Fast contiguous check
    let mut expected = 1usize;
    let mut contig = true;
    for (&d, &st) in shape.iter().rev().zip(strides.iter().rev()) {
        if d > 1 && st != expected {
            contig = false;
            break;
        }
        expected *= d;
    }
    if contig && offset + total <= flat.len() {
        return Ok(TensorData {
            shape: shape.to_vec(),
            data: flat[offset..offset + total].to_vec(),
        });
    }
    let mut out = vec![0.0f32; total];
    let mut coords = vec![0usize; shape.len()];
    for slot in &mut out {
        let mut idx = offset;
        for (c, &st) in coords.iter().zip(strides.iter()) {
            idx += c * st;
        }
        *slot = flat.get(idx).copied().unwrap_or(0.0);
        for ax in (0..shape.len()).rev() {
            coords[ax] += 1;
            if coords[ax] < shape[ax] {
                break;
            }
            coords[ax] = 0;
        }
    }
    Ok(TensorData { shape: shape.to_vec(), data: out })
}

/// Strictly sandboxed PyTorch ZIP `.pth` loader — executes zero Python code.
pub fn load_pth(path: &Path) -> Result<HashMap<String, TensorData>, String> {
    let f = fs::File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let mut zf = zip::ZipArchive::new(f).map_err(|e| format!("Not a PyTorch ZIP archive: {e}"))?;

    let mut pkl_name = None;
    for i in 0..zf.len() {
        if let Ok(ent) = zf.by_index(i) {
            if ent.name().ends_with("data.pkl") {
                pkl_name = Some(ent.name().to_string());
                break;
            }
        }
    }
    let pkl_name = pkl_name.ok_or("Missing data.pkl inside .pth archive")?;
    let prefix = pkl_name[..pkl_name.len() - "data.pkl".len()].to_string();

    let mut pkl = Vec::new();
    zf.by_name(&pkl_name)
        .map_err(|e| e.to_string())?
        .read_to_end(&mut pkl)
        .map_err(|e| e.to_string())?;

    let mut storage_cache: HashMap<String, Vec<f32>> = HashMap::new();
    let mut stack: Vec<PVal> = Vec::with_capacity(256);
    let mut memo: HashMap<u32, PVal> = HashMap::new();
    let mut next_memo: u32 = 0;
    let mut pos: usize = 0;

    let read_u8 = |p: &mut usize| -> Result<u8, String> {
        let b = *pkl.get(*p).ok_or("Unexpected EOF in pickle")?;
        *p += 1;
        Ok(b)
    };
    let read_slice = |p: &mut usize, n: usize| -> Result<&[u8], String> {
        if *p + n > pkl.len() {
            return Err("Unexpected EOF reading pickle slice".into());
        }
        let s = &pkl[*p..*p + n];
        *p += n;
        Ok(s)
    };
    let read_line = |p: &mut usize| -> Result<String, String> {
        let start = *p;
        while *p < pkl.len() && pkl[*p] != b'\n' {
            *p += 1;
        }
        let s = String::from_utf8_lossy(&pkl[start..*p]).trim_end_matches('\r').to_string();
        if *p < pkl.len() {
            *p += 1;
        }
        Ok(s)
    };

    let pop_mark = |st: &mut Vec<PVal>| -> Result<Vec<PVal>, String> {
        let idx = st.iter().rposition(|v| matches!(v, PVal::Mark)).ok_or("Missing pickle MARK")?;
        let tail = st.split_off(idx + 1);
        st.pop(); // remove Mark
        Ok(tail)
    };

    while pos < pkl.len() {
        let op = read_u8(&mut pos)?;
        match op {
            0x80 => { let _proto = read_u8(&mut pos)?; } // PROTO
            0x95 => { let _ = read_slice(&mut pos, 8)?; } // FRAME
            b'(' => stack.push(PVal::Mark),
            b'.' => break, // STOP
            b'N' => stack.push(PVal::None),
            0x88 | 0x89 => stack.push(PVal::Bool), // NEWTRUE / NEWFALSE
            b'0' => { stack.pop(); } // POP
            b'1' => { let _ = pop_mark(&mut stack)?; } // POP_MARK
            b'2' => {
                let top = stack.last().cloned().ok_or("DUP empty")?;
                stack.push(top);
            }
            b'K' => stack.push(PVal::Int(read_u8(&mut pos)? as i64)), // BININT1
            b'M' => {
                let s = read_slice(&mut pos, 2)?;
                stack.push(PVal::Int(u16::from_le_bytes([s[0], s[1]]) as i64));
            }
            b'J' => {
                let s = read_slice(&mut pos, 4)?;
                stack.push(PVal::Int(i32::from_le_bytes([s[0], s[1], s[2], s[3]]) as i64));
            }
            0x8A => {
                // LONG1
                let n = read_u8(&mut pos)? as usize;
                let s = read_slice(&mut pos, n)?;
                let mut v = 0i64;
                for (i, &b) in s.iter().take(8).enumerate() {
                    v |= (b as i64) << (i * 8);
                }
                if n > 0 && n < 8 && (s[n - 1] & 0x80) != 0 {
                    v |= !0i64 << (n * 8);
                }
                stack.push(PVal::Int(v));
            }
            0x8C => {
                // SHORT_BINUNICODE
                let n = read_u8(&mut pos)? as usize;
                let s = read_slice(&mut pos, n)?;
                stack.push(PVal::Str(String::from_utf8_lossy(s).to_string()));
            }
            b'X' | b'T' => {
                // BINUNICODE / BINSTRING
                let ls = read_slice(&mut pos, 4)?;
                let n = u32::from_le_bytes([ls[0], ls[1], ls[2], ls[3]]) as usize;
                let s = read_slice(&mut pos, n)?;
                stack.push(PVal::Str(String::from_utf8_lossy(s).to_string()));
            }
            b'U' => {
                // SHORT_BINSTRING
                let n = read_u8(&mut pos)? as usize;
                let s = read_slice(&mut pos, n)?;
                stack.push(PVal::Str(String::from_utf8_lossy(s).to_string()));
            }
            b'q' => {
                // BINPUT
                let id = read_u8(&mut pos)? as u32;
                let top = stack.last().cloned().ok_or("BINPUT empty")?;
                memo.insert(id, top);
                next_memo = next_memo.max(id + 1);
            }
            b'r' => {
                // LONG_BINPUT
                let s = read_slice(&mut pos, 4)?;
                let id = u32::from_le_bytes([s[0], s[1], s[2], s[3]]);
                let top = stack.last().cloned().ok_or("LONG_BINPUT empty")?;
                memo.insert(id, top);
                next_memo = next_memo.max(id + 1);
            }
            0x94 => {
                // MEMOIZE
                let top = stack.last().cloned().ok_or("MEMOIZE empty")?;
                memo.insert(next_memo, top);
                next_memo += 1;
            }
            b'h' => {
                // BINGET
                let id = read_u8(&mut pos)? as u32;
                stack.push(memo.get(&id).cloned().ok_or("Missing BINGET memo")?);
            }
            b'j' => {
                // LONG_BINGET
                let s = read_slice(&mut pos, 4)?;
                let id = u32::from_le_bytes([s[0], s[1], s[2], s[3]]);
                stack.push(memo.get(&id).cloned().ok_or("Missing LONG_BINGET memo")?);
            }
            b'}' => stack.push(PVal::Dict(Vec::new())),
            b']' => stack.push(PVal::List(Vec::new())),
            b')' => stack.push(PVal::Tuple(Vec::new())),
            b't' => {
                let items = pop_mark(&mut stack)?;
                stack.push(PVal::Tuple(items));
            }
            0x85 => {
                let a = stack.pop().ok_or("TUPLE1")?;
                stack.push(PVal::Tuple(vec![a]));
            }
            0x86 => {
                let b = stack.pop().ok_or("TUPLE2")?;
                let a = stack.pop().ok_or("TUPLE2")?;
                stack.push(PVal::Tuple(vec![a, b]));
            }
            0x87 => {
                let c = stack.pop().ok_or("TUPLE3")?;
                let b = stack.pop().ok_or("TUPLE3")?;
                let a = stack.pop().ok_or("TUPLE3")?;
                stack.push(PVal::Tuple(vec![a, b, c]));
            }
            b'a' => {
                let v = stack.pop().ok_or("APPEND")?;
                if let Some(PVal::List(xs)) = stack.last_mut() {
                    xs.push(v);
                }
            }
            b'e' => {
                let items = pop_mark(&mut stack)?;
                if let Some(PVal::List(xs)) = stack.last_mut() {
                    xs.extend(items);
                }
            }
            b's' => {
                let val = stack.pop().ok_or("SETITEM")?;
                let key = stack.pop().ok_or("SETITEM")?;
                if let (PVal::Str(k), Some(PVal::Dict(d))) = (key, stack.last_mut()) {
                    d.push((k, val));
                }
            }
            b'u' => {
                let items = pop_mark(&mut stack)?;
                if let Some(PVal::Dict(d)) = stack.last_mut() {
                    let mut it = items.into_iter();
                    while let (Some(k), Some(v)) = (it.next(), it.next()) {
                        if let PVal::Str(ks) = k {
                            d.push((ks, v));
                        }
                    }
                }
            }
            b'c' => {
                // GLOBAL
                let m = read_line(&mut pos)?;
                let n = read_line(&mut pos)?;
                stack.push(validate_global(m, n)?);
            }
            0x93 => {
                // STACK_GLOBAL
                let n = match stack.pop() { Some(PVal::Str(s)) => s, _ => return Err("Bad STACK_GLOBAL name".into()) };
                let m = match stack.pop() { Some(PVal::Str(s)) => s, _ => return Err("Bad STACK_GLOBAL mod".into()) };
                stack.push(validate_global(m, n)?);
            }
            b'Q' => {
                // BINPERSID -> ('storage', storage_type, key, location, numel)
                let pid = stack.pop().ok_or("BINPERSID empty")?;
                let PVal::Tuple(items) = pid else { return Err("Expected tuple for BINPERSID".into()); };
                if items.len() < 3 {
                    return Err("Short BINPERSID tuple".into());
                }
                let dtype = match &items[1] {
                    PVal::Global(m, n) if m == "torch" => match n.as_str() {
                        "HalfStorage" => DType::F16,
                        "DoubleStorage" => DType::F64,
                        "LongStorage" => DType::I64,
                        "IntStorage" => DType::I32,
                        "ByteStorage" | "BoolStorage" => DType::U8,
                        _ => DType::F32,
                    },
                    _ => DType::F32,
                };
                let key = match &items[2] {
                    PVal::Str(s) => s.clone(),
                    PVal::Int(i) => i.to_string(),
                    _ => return Err("Invalid storage key".into()),
                };
                stack.push(PVal::Storage(dtype, key));
            }
            b'R' => {
                // REDUCE(func, args)
                let args = stack.pop().ok_or("REDUCE args")?;
                let func = stack.pop().ok_or("REDUCE func")?;
                match func {
                    PVal::Global(ref m, ref n) if m == "collections" && n == "OrderedDict" => {
                        stack.push(PVal::Dict(Vec::new()));
                    }
                    PVal::Global(ref m, ref n)
                        if m == "torch._utils" && (n == "_rebuild_tensor_v2" || n == "_rebuild_tensor") =>
                    {
                        let PVal::Tuple(a) = args else { return Err("Bad tensor args".into()); };
                        if a.len() < 4 {
                            return Err("Short _rebuild_tensor args".into());
                        }
                        let PVal::Storage(dt, ref key) = a[0] else {
                            return Err("Expected storage in _rebuild_tensor".into());
                        };
                        let offset = match a[1] { PVal::Int(i) => i.max(0) as usize, _ => 0 };
                        let shape = as_usize_vec(&a[2])?;
                        let strides = as_usize_vec(&a[3])?;
                        if !storage_cache.contains_key(key) {
                            let entry_name = format!("{prefix}data/{key}");
                            let mut raw = Vec::new();
                            zf.by_name(&entry_name)
                                .map_err(|e| format!("Missing storage {entry_name}: {e}"))?
                                .read_to_end(&mut raw)
                                .map_err(|e| e.to_string())?;
                            storage_cache.insert(key.clone(), decode_storage_to_f32(&raw, dt));
                        }
                        let flat = &storage_cache[key];
                        let td = rebuild_strided(flat, offset, &shape, &strides)?;
                        stack.push(PVal::Tensor(td));
                    }
                    other => {
                        return Err(format!("Blocked unpickled callable: {other:?}"));
                    }
                }
            }
            b'b' => {
                // BUILD (OrderedDict metadata — ignore safely)
                let _state = stack.pop();
            }
            b'I' => {
                let line = read_line(&mut pos)?;
                let v = if line == "01" { 1 } else if line == "00" { 0 } else { line.parse::<i64>().unwrap_or(0) };
                stack.push(PVal::Int(v));
            }
            b'G' => { let _ = read_slice(&mut pos, 8)?; stack.push(PVal::None); }
            other => {
                return Err(format!("Unsupported pickle opcode 0x{other:02x} at byte {pos}"));
            }
        }
    }

    let root = stack.pop().ok_or("Empty pickle root")?;
    let mut dict_entries = match root {
        PVal::Dict(d) => d,
        _ => return Err("Expected dict at root of .pth file".into()),
    };

    // Unwrap `params_ema` or `params` dict if present (standard Real-ESRGAN checkpoints)
    for key in ["params_ema", "params"] {
        if let Some(pos) = dict_entries.iter().position(|(k, v)| k == key && matches!(v, PVal::Dict(_))) {
            let (_, val) = dict_entries.swap_remove(pos);
            if let PVal::Dict(inner) = val {
                dict_entries = inner;
                break;
            }
        }
    }

    let mut out = HashMap::with_capacity(dict_entries.len());
    for (k, v) in dict_entries {
        if let PVal::Tensor(td) = v {
            out.insert(k, td);
        }
    }
    if out.is_empty() {
        return Err("No weight tensors found in .pth file".into());
    }
    Ok(out)
}

fn validate_global(module: String, name: String) -> Result<PVal, String> {
    let allowed = (module == "collections" && name == "OrderedDict")
        || (module == "torch._utils" && (name == "_rebuild_tensor_v2" || name == "_rebuild_tensor"))
        || (module == "torch"
            && matches!(
                name.as_str(),
                "FloatStorage" | "HalfStorage" | "DoubleStorage" | "LongStorage" | "IntStorage" | "ByteStorage" | "BoolStorage"
            ));
    if !allowed {
        return Err(format!("Disallowed object inside .pth pickle: {module}.{name}"));
    }
    Ok(PVal::Global(module, name))
}

// ========================================================================= 2. Minimal ONNX Protobuf Builder
fn pb_varint(out: &mut Vec<u8>, mut n: u64) {
    loop {
        let b = (n & 0x7F) as u8;
        n >>= 7;
        if n != 0 {
            out.push(b | 0x80);
        } else {
            out.push(b);
            break;
        }
    }
}

fn pb_key(out: &mut Vec<u8>, field: u64, wire: u64) {
    pb_varint(out, (field << 3) | wire);
}

fn pb_bytes(out: &mut Vec<u8>, field: u64, data: &[u8]) {
    pb_key(out, field, 2);
    pb_varint(out, data.len() as u64);
    out.extend_from_slice(data);
}

fn pb_str(out: &mut Vec<u8>, field: u64, s: &str) {
    pb_bytes(out, field, s.as_bytes());
}

fn pb_int(out: &mut Vec<u8>, field: u64, v: i64) {
    pb_key(out, field, 0);
    pb_varint(out, v as u64);
}

fn pb_float(out: &mut Vec<u8>, field: u64, v: f32) {
    pb_key(out, field, 5);
    out.extend_from_slice(&v.to_le_bytes());
}

enum AttrVal<'a> {
    Float(f32),
    Int(i64),
    Str(&'a str),
    Ints(&'a [i64]),
}

fn encode_attr(name: &str, val: AttrVal<'_>) -> Vec<u8> {
    let mut b = Vec::new();
    pb_str(&mut b, 1, name);
    match val {
        AttrVal::Float(f) => { pb_float(&mut b, 2, f); pb_int(&mut b, 20, 1); }
        AttrVal::Int(i) => { pb_int(&mut b, 3, i); pb_int(&mut b, 20, 2); }
        AttrVal::Str(s) => { pb_bytes(&mut b, 4, s.as_bytes()); pb_int(&mut b, 20, 3); }
        AttrVal::Ints(xs) => {
            for &x in xs { pb_int(&mut b, 8, x); }
            pb_int(&mut b, 20, 7);
        }
    }
    b
}

struct OnnxGraph {
    nodes: Vec<Vec<u8>>,
    inits: Vec<Vec<u8>>,
    seq: usize,
}

impl OnnxGraph {
    fn new() -> Self {
        Self { nodes: Vec::new(), inits: Vec::new(), seq: 0 }
    }

    fn next_name(&mut self, base: &str) -> String {
        self.seq += 1;
        format!("{base}{}", self.seq)
    }

    fn const_f32(&mut self, shape: &[usize], data: &[f32], base: &str) -> String {
        let name = self.next_name(base);
        let mut t = Vec::with_capacity(32 + data.len() * 4);
        for &d in shape {
            pb_int(&mut t, 1, d as i64);
        }
        pb_int(&mut t, 2, 1); // TensorProto.FLOAT
        pb_str(&mut t, 8, &name);
        let mut raw = Vec::with_capacity(data.len() * 4);
        for &v in data {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        pb_bytes(&mut t, 9, &raw);
        self.inits.push(t);
        name
    }

    fn op(&mut self, op_type: &str, inputs: &[&str], attrs: &[(&str, AttrVal<'_>)], base: &str) -> String {
        let out = self.next_name(base);
        let mut b = Vec::new();
        for &i in inputs {
            pb_str(&mut b, 1, i);
        }
        pb_str(&mut b, 2, &out);
        pb_str(&mut b, 3, &format!("{out}_op"));
        pb_str(&mut b, 4, op_type);
        for (k, v) in attrs {
            let av = match *v {
                AttrVal::Float(f) => AttrVal::Float(f),
                AttrVal::Int(i) => AttrVal::Int(i),
                AttrVal::Str(s) => AttrVal::Str(s),
                AttrVal::Ints(xs) => AttrVal::Ints(xs),
            };
            pb_bytes(&mut b, 5, &encode_attr(k, av));
        }
        self.nodes.push(b);
        out
    }

    fn conv(&mut self, x: &str, w: &TensorData, bias: &TensorData) -> String {
        let wn = self.const_f32(&w.shape, &w.data, "w");
        let bn = self.const_f32(&bias.shape, &bias.data, "b");
        let kh = w.shape.get(2).copied().unwrap_or(3) as i64;
        let kw = w.shape.get(3).copied().unwrap_or(3) as i64;
        self.op(
            "Conv",
            &[x, &wn, &bn],
            &[("kernel_shape", AttrVal::Ints(&[kh, kw])), ("pads", AttrVal::Ints(&[1, 1, 1, 1]))],
            "t",
        )
    }

    /// `uint8 [1,H,W,3] -> float32 [1,3,H,W] (0..1)`
    fn prologue(&mut self) -> String {
        let c = self.op("Cast", &["input"], &[("to", AttrVal::Int(1))], "t");
        let tr = self.op("Transpose", &[&c], &[("perm", AttrVal::Ints(&[0, 3, 1, 2]))], "t");
        let k = self.const_f32(&[], &[1.0 / 255.0], "k");
        self.op("Mul", &[&tr, &k], &[], "t")
    }

    /// `float32 [1,3,4H,4W] -> optional AveragePool(down) -> uint8 [1,H',W',3]`
    fn epilogue(&mut self, mut t: String, down: i64) -> String {
        if down > 1 {
            t = self.op(
                "AveragePool",
                &[&t],
                &[("kernel_shape", AttrVal::Ints(&[down, down])), ("strides", AttrVal::Ints(&[down, down]))],
                "t",
            );
        }
        let c0 = self.const_f32(&[], &[0.0], "k");
        let c1 = self.const_f32(&[], &[1.0], "k");
        let c255 = self.const_f32(&[], &[255.0], "k");
        let chalf = self.const_f32(&[], &[0.5], "k");
        t = self.op("Clip", &[&t, &c0, &c1], &[], "t");
        t = self.op("Mul", &[&t, &c255], &[], "t");
        t = self.op("Add", &[&t, &chalf], &[], "t");
        t = self.op("Cast", &[&t], &[("to", AttrVal::Int(2))], "t"); // UINT8
        self.op("Transpose", &[&t], &[("perm", AttrVal::Ints(&[0, 2, 3, 1]))], "output")
    }

    fn finish(self, out_name: &str) -> Vec<u8> {
        let mk_vi = |name: &str, h_sym: &str, w_sym: &str| -> Vec<u8> {
            let mut dims = Vec::new();
            for item in [Ok(1i64), Err(h_sym), Err(w_sym), Ok(3i64)] {
                let mut d = Vec::new();
                match item {
                    Ok(v) => pb_int(&mut d, 1, v),
                    Err(s) => pb_str(&mut d, 2, s),
                }
                pb_bytes(&mut dims, 1, &d);
            }
            let mut tensor = Vec::new();
            pb_int(&mut tensor, 1, 2); // UINT8
            pb_bytes(&mut tensor, 2, &dims);
            let mut tp = Vec::new();
            pb_bytes(&mut tp, 1, &tensor);
            let mut vi = Vec::new();
            pb_str(&mut vi, 1, name);
            pb_bytes(&mut vi, 2, &tp);
            vi
        };

        let mut g = Vec::new();
        for n in &self.nodes { pb_bytes(&mut g, 1, n); }
        pb_str(&mut g, 2, "upscaler");
        for init in &self.inits { pb_bytes(&mut g, 5, init); }
        pb_bytes(&mut g, 11, &mk_vi("input", "h", "w"));
        pb_bytes(&mut g, 12, &mk_vi(out_name, "H", "W"));

        let mut opset = Vec::new();
        pb_str(&mut opset, 1, "");
        pb_int(&mut opset, 2, 17);

        let mut model = Vec::with_capacity(g.len() + 64);
        pb_int(&mut model, 1, 8); // IR version 8
        pb_str(&mut model, 2, "amara");
        pb_bytes(&mut model, 7, &g);
        pb_bytes(&mut model, 8, &opset);
        model
    }
}

fn get_t<'a>(p: &'a HashMap<String, TensorData>, k: &str) -> Result<&'a TensorData, String> {
    p.get(k).ok_or_else(|| format!("Missing Real-ESRGAN weight tensor: {k}"))
}

pub fn build_srvgg_onnx(p: &HashMap<String, TensorData>, num_conv: usize, down: i64) -> Result<Vec<u8>, String> {
    let mut g = OnnxGraph::new();
    let x = g.prologue();
    let mut h = g.conv(&x, get_t(p, "body.0.weight")?, get_t(p, "body.0.bias")?);
    let sl0 = get_t(p, "body.1.weight")?;
    let s0n = g.const_f32(&[sl0.data.len(), 1, 1], &sl0.data, "w");
    h = g.op("PRelu", &[&h, &s0n], &[], "t");
    for i in 0..num_conv {
        let k = 2 + 2 * i;
        h = g.conv(&h, get_t(p, &format!("body.{k}.weight"))?, get_t(p, &format!("body.{k}.bias"))?);
        let sl = get_t(p, &format!("body.{}.weight", k + 1))?;
        let sn = g.const_f32(&[sl.data.len(), 1, 1], &sl.data, "w");
        h = g.op("PRelu", &[&h, &sn], &[], "t");
    }
    let last_k = 2 + 2 * num_conv;
    h = g.conv(&h, get_t(p, &format!("body.{last_k}.weight"))?, get_t(p, &format!("body.{last_k}.bias"))?);
    h = g.op("DepthToSpace", &[&h], &[("blocksize", AttrVal::Int(4)), ("mode", AttrVal::Str("CRD"))], "t");
    let sc = g.const_f32(&[4], &[1.0, 1.0, 4.0, 4.0], "sc");
    let base = g.op(
        "Resize",
        &[&x, "", &sc],
        &[
            ("mode", AttrVal::Str("nearest")),
            ("coordinate_transformation_mode", AttrVal::Str("asymmetric")),
            ("nearest_mode", AttrVal::Str("floor")),
        ],
        "t",
    );
    let sum = g.op("Add", &[&h, &base], &[], "t");
    let out = g.epilogue(sum, down);
    Ok(g.finish(&out))
}

pub fn build_rrdb_onnx(p: &HashMap<String, TensorData>, num_block: usize, down: i64) -> Result<Vec<u8>, String> {
    let mut g = OnnxGraph::new();
    let k02 = g.const_f32(&[], &[0.2], "k");
    let up2 = g.const_f32(&[4], &[1.0, 1.0, 2.0, 2.0], "sc");

    let x0 = g.prologue();
    let feat0 = g.conv(&x0, get_t(p, "conv_first.weight")?, get_t(p, "conv_first.bias")?);
    let mut body = feat0.clone();

    for i in 0..num_block {
        let mut r = body.clone();
        for j in 1..=3 {
            let pre = format!("body.{i}.rdb{j}");
            let c1 = g.conv(&r, get_t(p, &format!("{pre}.conv1.weight"))?, get_t(p, &format!("{pre}.conv1.bias"))?);
            let x1 = g.op("LeakyRelu", &[&c1], &[("alpha", AttrVal::Float(0.2))], "t");
            let cat1 = g.op("Concat", &[&r, &x1], &[("axis", AttrVal::Int(1))], "t");
            let c2 = g.conv(&cat1, get_t(p, &format!("{pre}.conv2.weight"))?, get_t(p, &format!("{pre}.conv2.bias"))?);
            let x2 = g.op("LeakyRelu", &[&c2], &[("alpha", AttrVal::Float(0.2))], "t");
            let cat2 = g.op("Concat", &[&r, &x1, &x2], &[("axis", AttrVal::Int(1))], "t");
            let c3 = g.conv(&cat2, get_t(p, &format!("{pre}.conv3.weight"))?, get_t(p, &format!("{pre}.conv3.bias"))?);
            let x3 = g.op("LeakyRelu", &[&c3], &[("alpha", AttrVal::Float(0.2))], "t");
            let cat3 = g.op("Concat", &[&r, &x1, &x2, &x3], &[("axis", AttrVal::Int(1))], "t");
            let c4 = g.conv(&cat3, get_t(p, &format!("{pre}.conv4.weight"))?, get_t(p, &format!("{pre}.conv4.bias"))?);
            let x4 = g.op("LeakyRelu", &[&c4], &[("alpha", AttrVal::Float(0.2))], "t");
            let cat4 = g.op("Concat", &[&r, &x1, &x2, &x3, &x4], &[("axis", AttrVal::Int(1))], "t");
            let x5 = g.conv(&cat4, get_t(p, &format!("{pre}.conv5.weight"))?, get_t(p, &format!("{pre}.conv5.bias"))?);
            let sc = g.op("Mul", &[&x5, &k02], &[], "t");
            r = g.op("Add", &[&sc, &r], &[], "t");
        }
        let sc = g.op("Mul", &[&r, &k02], &[], "t");
        body = g.op("Add", &[&sc, &body], &[], "t");
    }

    let cb = g.conv(&body, get_t(p, "conv_body.weight")?, get_t(p, "conv_body.bias")?);
    let mut feat = g.op("Add", &[&feat0, &cb], &[], "t");
    for up_name in ["conv_up1", "conv_up2"] {
        let u = g.op(
            "Resize",
            &[&feat, "", &up2],
            &[
                ("mode", AttrVal::Str("nearest")),
                ("coordinate_transformation_mode", AttrVal::Str("asymmetric")),
                ("nearest_mode", AttrVal::Str("floor")),
            ],
            "t",
        );
        let c = g.conv(&u, get_t(p, &format!("{up_name}.weight"))?, get_t(p, &format!("{up_name}.bias"))?);
        feat = g.op("LeakyRelu", &[&c], &[("alpha", AttrVal::Float(0.2))], "t");
    }
    let hr = g.conv(&feat, get_t(p, "conv_hr.weight")?, get_t(p, "conv_hr.bias")?);
    let hr_a = g.op("LeakyRelu", &[&hr], &[("alpha", AttrVal::Float(0.2))], "t");
    let last = g.conv(&hr_a, get_t(p, "conv_last.weight")?, get_t(p, "conv_last.bias")?);
    let out = g.epilogue(last, down);
    Ok(g.finish(&out))
}

// ========================================================================= 3. Overlapped Tiled Runner
fn reflect_i(i: isize, n: usize) -> usize {
    if n <= 1 { return 0; }
    let m = (n - 1) as isize;
    let mut x = i;
    while x < 0 || x > m {
        if x < 0 { x = -x; }
        if x > m { x = 2 * m - x; }
    }
    x as usize
}

fn pad_reflect_rgb(src: &[u8], w: usize, h: usize, pad: usize) -> (usize, usize, Vec<u8>) {
    let nw = w + 2 * pad;
    let nh = h + 2 * pad;
    let mut out = vec![0u8; nw * nh * 3];
    for y in 0..nh {
        let sy = reflect_i(y as isize - pad as isize, h);
        for x in 0..nw {
            let sx = reflect_i(x as isize - pad as isize, w);
            let si = (sy * w + sx) * 3;
            let di = (y * nw + x) * 3;
            out[di] = src[si];
            out[di + 1] = src[si + 1];
            out[di + 2] = src[si + 2];
        }
    }
    (nw, nh, out)
}

fn upscale_frame_rgb(
    sess: &mut Session,
    in_name: &str,
    src: &[u8],
    w: usize,
    h: usize,
    scale: usize,
    is_srvgg: bool,
    whole_cap: &mut usize,
    cancel: &Arc<AtomicBool>,
    mut on_tile: impl FnMut(usize, usize),
) -> Result<Vec<u8>, String> {
    const PRE: usize = 10;
    const OVERLAP: usize = 16;

    let (pw, ph, padded) = pad_reflect_rgb(src, w, h, PRE);
    let mut full_out: Option<Vec<u8>> = None;

    if pw * ph <= *whole_cap {
        let t = TensorRef::from_array_view(([1usize, ph, pw, 3], padded.as_slice())).map_err(|e| e.to_string())?;
        match sess.run(ort::inputs![in_name => t]) {
            Ok(outs) => {
                let (_, sl) = outs[0].try_extract_tensor::<u8>().map_err(|e| e.to_string())?;
                full_out = Some(sl.to_vec());
                on_tile(1, 1);
            }
            Err(_) => {
                // GPU VRAM pressure: gracefully fall back to tiles for this and subsequent frames
                *whole_cap = 0;
            }
        }
    }

    let y_buf = if let Some(fo) = full_out {
        fo
    } else {
        let tile_area = if is_srvgg { 1_100_000usize } else { 160_000usize };
        let side = (tile_area as f64).sqrt() as usize;
        let ny = ph.div_ceil(side.max(64));
        let nx = pw.div_ceil(side.max(64));
        let th = ph.div_ceil(ny);
        let tw = pw.div_ceil(nx);
        let fh = th + 2 * OVERLAP;
        let fw = tw + 2 * OVERLAP;
        let total = ny * nx;
        let mut done = 0usize;
        let mut out = vec![0u8; (ph * scale) * (pw * scale) * 3];
        let mut patch = vec![0u8; fh * fw * 3];

        for y0 in (0..ph).step_by(th) {
            for x0 in (0..pw).step_by(tw) {
                if cancel.load(Ordering::Relaxed) {
                    return Err("CANCELLED".into());
                }
                let y1 = (y0 + th).min(ph);
                let x1 = (x0 + tw).min(pw);
                let py0 = y0.saturating_sub(OVERLAP);
                let px0 = x0.saturating_sub(OVERLAP);
                let sub_h = (y1 + OVERLAP).min(ph) - py0;
                let sub_w = (x1 + OVERLAP).min(pw) - px0;

                for dy in 0..fh {
                    let sy = py0 + reflect_i(dy as isize, sub_h);
                    for dx in 0..fw {
                        let sx = px0 + reflect_i(dx as isize, sub_w);
                        let si = (sy * pw + sx) * 3;
                        let di = (dy * fw + dx) * 3;
                        patch[di] = padded[si];
                        patch[di + 1] = padded[si + 1];
                        patch[di + 2] = padded[si + 2];
                    }
                }
                let t = TensorRef::from_array_view(([1usize, fh, fw, 3], patch.as_slice())).map_err(|e| e.to_string())?;
                let outs = sess
                    .run(ort::inputs![in_name => t])
                    .map_err(|e| format!("Real-ESRGAN tile inference failed: {e}"))?;
                let (_, r) = outs[0].try_extract_tensor::<u8>().map_err(|e| e.to_string())?;

                let oy = (y0 - py0) * scale;
                let ox = (x0 - px0) * scale;
                let copy_h = (y1 - y0) * scale;
                let copy_w = (x1 - x0) * scale;
                let out_stride = pw * scale * 3;
                let r_stride = fw * scale * 3;
                for row in 0..copy_h {
                    let dst_off = (y0 * scale + row) * out_stride + (x0 * scale) * 3;
                    let src_off = (oy + row) * r_stride + ox * 3;
                    out[dst_off..dst_off + copy_w * 3].copy_from_slice(&r[src_off..src_off + copy_w * 3]);
                }
                done += 1;
                on_tile(done, total);
            }
        }
        out
    };

    // Strip the `PRE * scale` reflect padding
    let ow = w * scale;
    let oh = h * scale;
    let pad_s = PRE * scale;
    let stride = pw * scale * 3;
    let mut cropped = vec![0u8; ow * oh * 3];
    for row in 0..oh {
        let src_off = (pad_s + row) * stride + pad_s * 3;
        let dst_off = row * ow * 3;
        cropped[dst_off..dst_off + ow * 3].copy_from_slice(&y_buf[src_off..src_off + ow * 3]);
    }
    Ok(cropped)
}

#[derive(Clone)]
pub struct UpscaleParams {
    pub job_id: String,
    pub path: String,
    /// up_general | up_anime_video | up_x4plus | up_anime_6b
    pub model: String,
    /// 2 | 3 | 4 (or string "2x"|"3x"|"4x"|"1080"|"1440"|"2160")
    pub scale: u32,
    /// natural | cinematic | anime | grain | detail
    pub preset: String,
    pub denoise: Option<f32>,   // 0.0..=1.0 override (`up_general` + `up_general_wdn` blend)
    pub grain: Option<u32>,     // 0..=15 override
    pub img_fmt: String,        // same | png | jpg | webp
    pub vcodec: String,         // h264 | hevc
    pub speed: String,          // quality | fast
    pub use_gpu: bool,
    pub out_dir: String,
    pub custom_ff: String,
}

fn preset_denoise(preset: &str) -> f32 {
    match preset {
        "cinematic" => 0.7,
        "anime" => 1.0,
        "grain" => 0.0,
        "detail" => 0.6,
        _ => 0.5,
    }
}

pub async fn run_upscale_native(
    app: AppHandle,
    params: UpscaleParams,
    cancel: Arc<AtomicBool>,
) -> Result<MediaJobResult, String> {
    let started = Instant::now();
    let src = PathBuf::from(&params.path);
    let before = fs::metadata(&src).map_err(|e| e.to_string())?.len();
    let ext = ext_lower(&src);
    let is_video = matches!(
        ext.as_str(),
        "mp4" | "mkv" | "mov" | "webm" | "avi" | "flv" | "wmv" | "m4v" | "ts" | "mpg" | "mpeg"
    );

    let mid = match params.model.as_str() {
        "up_anime_video" => "up_anime_video",
        "up_x4plus" => "up_x4plus",
        "up_anime_6b" => "up_anime_6b",
        _ => "up_general",
    };
    let is_srvgg = matches!(mid, "up_general" | "up_anime_video");
    let denoise = if mid == "up_general" {
        params.denoise.map(|d| d.clamp(0.0, 1.0)).unwrap_or_else(|| preset_denoise(&params.preset))
    } else {
        1.0
    };
    let use_gpu = params.use_gpu;
    let fast_mode = params.speed == "fast";
    let target_scale = params.scale.clamp(2, 4);
    let down: i64 = if target_scale <= 2 { 2 } else { 1 };
    let net_scale: usize = (4 / down) as usize;

    let dll = ensure_ort_dll(&app, &params.job_id, &cancel).await?;
    let pth_main = PathBuf::from(download_model(app.clone(), params.job_id.clone(), mid.into(), cancel.clone()).await?);
    let pth_wdn = if mid == "up_general" && denoise < 0.999 {
        Some(PathBuf::from(download_model(app.clone(), params.job_id.clone(), "up_general_wdn".into(), cancel.clone()).await?))
    } else {
        None
    };

    let build_onnx = move || -> Result<Vec<u8>, String> {
        let mut weights = load_pth(&pth_main)?;
        if let Some(ref wp) = pth_wdn {
            let wdn = load_pth(wp)?;
            let s = denoise.clamp(0.0, 1.0);
            for (k, v) in &mut weights {
                if let Some(wv) = wdn.get(k) {
                    for (a, &b) in v.data.iter_mut().zip(wv.data.iter()) {
                        *a = s * *a + (1.0 - s) * b;
                    }
                }
            }
        }
        match mid {
            "up_general" => build_srvgg_onnx(&weights, 32, down),
            "up_anime_video" => build_srvgg_onnx(&weights, 16, down),
            "up_anime_6b" => build_rrdb_onnx(&weights, 6, down),
            _ => build_rrdb_onnx(&weights, 23, down),
        }
    };

    let skey = format!("up:{mid}:{:.2}:{down}:{}", denoise, if use_gpu { "gpu" } else { "cpu" });
    emit_log(&app, &params.job_id, format!("Building in-memory ONNX graph for {mid} ({target_scale}×, pure Rust)…"));

    if !is_video {
        let app_c = app.clone();
        let jid = params.job_id.clone();
        let cancel_c = cancel.clone();
        let src_c = src.clone();
        let od = params.out_dir.clone();

        let (out_p, dev_lbl, dims) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String, (u32, u32)), String> {
            let img = image::open(&src_c).map_err(|e| format!("Failed to open image: {e}"))?.to_rgb8();
            let (w, h) = (img.width() as usize, img.height() as usize);
            let mut whole = if is_srvgg { 2_600_000 } else { 260_000 };

            let (raw_up, dev) = with_memory_session(&dll, &skey, use_gpu, build_onnx, |sess, dev| {
                let in_name = sess.inputs()[0].name().to_string();
                let r = upscale_frame_rgb(
                    sess, &in_name, img.as_raw(), w, h, net_scale, is_srvgg, &mut whole, &cancel_c,
                    |done, total| {
                        let pct = 15.0 + (done as f64 / total.max(1) as f64) * 80.0;
                        emit_progress(&app_c, JobProgressEvent {
                            job_id: jid.clone(), pct, speed: format!("Tile {done}/{total} · {dev}"),
                            fps: String::new(), eta_sec: None, pass: 1,
                        });
                    },
                )?;
                Ok((r, dev.to_string()))
            })?;

            let mut out_img: RgbImage = ImageBuffer::from_raw((w * net_scale) as u32, (h * net_scale) as u32, raw_up)
                .ok_or("Upscaled RGB buffer")?;
            let tw = (w as u32) * target_scale;
            let th = (h as u32) * target_scale;
            if out_img.width() != tw || out_img.height() != th {
                out_img = crate::imaging::fast_resize_rgb(&out_img, tw, th, !fast_mode);
            }
            if let Some(g_amt) = params.grain.filter(|&g| g > 0) {
                let amp = (g_amt.min(15) as f32) * 1.45;
                let (iw, _ih) = out_img.dimensions();
                let raw = out_img.as_mut();
                for (i, px) in raw.chunks_exact_mut(3).enumerate() {
                    let x = (i as u32) % iw.max(1);
                    let y = (i as u32) / iw.max(1);
                    let mut h = x.wrapping_mul(374_761_393).wrapping_add(y.wrapping_mul(668_265_263));
                    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
                    h ^= h >> 16;
                    let n = (((h & 0xFFFF) as f32 / 32767.5) - 1.0) * amp;
                    px[0] = (px[0] as f32 + n).clamp(0.0, 255.0) as u8;
                    px[1] = (px[1] as f32 + n).clamp(0.0, 255.0) as u8;
                    px[2] = (px[2] as f32 + n).clamp(0.0, 255.0) as u8;
                }
            }
            let out_ext = match params.img_fmt.as_str() {
                "png" => "png",
                "jpg" | "jpeg" => "jpg",
                "webp" => "webp",
                _ => match ext_lower(&src_c).as_str() {
                    "jpg" | "jpeg" => "jpg",
                    "webp" => "webp",
                    _ => "png",
                },
            };
            let out_p = unique_output_path(&src_c, &od, &format!("_{target_scale}x"), out_ext);
            let fmt = match out_ext {
                "jpg" => ImageFormat::Jpeg,
                "webp" => ImageFormat::WebP,
                _ => ImageFormat::Png,
            };
            out_img.save_with_format(&out_p, fmt).map_err(|e| format!("Save failed: {e}"))?;
            Ok((out_p, dev, (tw, th)))
        })
        .await
        .map_err(|e| e.to_string())??;

        let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
        emit_progress(&app, JobProgressEvent {
            job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
        });
        return Ok(MediaJobResult {
            job_id: params.job_id,
            tool: "upscale".into(),
            output_name: out_p.file_name().and_then(|n| n.to_str()).unwrap_or("upscaled.png").into(),
            output_path: clean_win_path(&out_p),
            before_bytes: before,
            after_bytes: after,
            elapsed_sec: started.elapsed().as_secs_f64(),
            summary: format!("{}×{} ({mid}) · {dev_lbl}", dims.0, dims.1),
        });
    }

    // ---- VIDEO STREAMING REAL-ESRGAN UPSCALER ----
    let ff = find_ffmpeg(&params.custom_ff).ok_or("FFmpeg not found.")?;
    let info = probe_media(&params.path, &params.custom_ff)?;
    if !info.has_video || info.width == 0 || info.height == 0 {
        return Err("This file has no valid video stream.".into());
    }
    let w = info.width as usize;
    let h = info.height as usize;
    let fps = if (1.0..=240.0).contains(&info.fps) { info.fps } else { 30.0 };
    let total_frames = ((info.duration * fps).round() as usize).max(1);
    let net_w = w * net_scale;
    let net_h = h * net_scale;
    let fin_w = ((info.width * target_scale) & !1).max(2);
    let fin_h = ((info.height * target_scale) & !1).max(2);
    let out_p = unique_output_path(&src, &params.out_dir, &format!("_{target_scale}x"), "mp4");

    let mut vf_parts: Vec<String> = Vec::new();
    if net_w as u32 != fin_w || net_h as u32 != fin_h {
        vf_parts.push(format!("scale={fin_w}:{fin_h}:flags=lanczos"));
    }
    match params.preset.as_str() {
        "cinematic" => {
            vf_parts.push("eq=contrast=1.05:saturation=0.94:gamma=0.98".into());
            if params.grain.is_none() { vf_parts.push("noise=alls=5:allf=t+u".into()); }
        }
        "grain" => {
            if params.grain.is_none() { vf_parts.push("noise=alls=7:allf=t+u".into()); }
        }
        "detail" => vf_parts.push("unsharp=5:5:0.35:5:5:0".into()),
        _ => {}
    }
    if let Some(g) = params.grain.filter(|&v| v > 0) {
        vf_parts.push(format!("noise=alls={}:allf=t+u", g.min(15)));
    }
    let vcodec_sel = params.vcodec.clone();

    let app_c = app.clone();
    let jid = params.job_id.clone();
    let cancel_c = cancel.clone();
    let src_c = src.clone();
    let out_c = out_p.clone();
    let has_audio = info.has_audio;

    let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        with_memory_session(&dll, &skey, use_gpu, build_onnx, |sess, dev| {
            let dev_s = dev.to_string();
            let in_name = sess.inputs()[0].name().to_string();
            let mut whole = if is_srvgg { 2_600_000 } else { 260_000 };

            let mut dec = quiet_cmd(&ff)
                .args([
                    "-hide_banner", "-loglevel", "error",
                    "-i", &clean_win_path(&src_c),
                    "-an", "-sn", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Decoder FFmpeg failed: {e}"))?;

            let mut enc_args = vec![
                "-y".into(), "-hide_banner".into(), "-loglevel".into(), "error".into(),
                "-f".into(), "rawvideo".into(), "-pix_fmt".into(), "rgb24".into(),
                "-s".into(), format!("{net_w}x{net_h}"), "-r".into(), format!("{fps:.4}"),
                "-i".into(), "pipe:0".into(),
            ];
            if has_audio {
                enc_args.extend(["-i".into(), clean_win_path(&src_c), "-map".into(), "0:v:0".into(), "-map".into(), "1:a:0?".into()]);
            } else {
                enc_args.extend(["-map".into(), "0:v:0".into()]);
            }
            if !vf_parts.is_empty() {
                enc_args.extend(["-vf".into(), vf_parts.join(",")]);
            }
            let enc_preset = if fast_mode { "veryfast" } else { "medium" };
            if vcodec_sel == "hevc" {
                enc_args.extend(["-c:v".into(), "libx265".into(), "-tag:v".into(), "hvc1".into(), "-preset".into(), enc_preset.into(), "-crf".into(), "20".into(), "-x265-params".into(), "log-level=error".into()]);
            } else {
                enc_args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), enc_preset.into(), "-crf".into(), "18".into()]);
            }
            enc_args.extend([
                "-pix_fmt".into(), "yuv420p".into(),
                "-c:a".into(), "copy".into(),
                "-movflags".into(), "+faststart".into(),
                "-shortest".into(),
                clean_win_path(&out_c),
            ]);

            let mut enc = quiet_cmd(&ff)
                .args(&enc_args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("Encoder FFmpeg failed: {e}"))?;

            let mut stdout = dec.stdout.take().ok_or("No decoder stdout")?;
            let mut stdin = enc.stdin.take().ok_or("No encoder stdin")?;
            let frame_bytes = w * h * 3;

            // 3-stage concurrent video pipeline (`FFmpeg decode` -> `DirectML GPU upscale` -> `FFmpeg encode`)
            // Bounded `sync_channel(2)` caps 4K output frame RAM (~50 MB) while keeping the GPU continuously fed.
            let stop = Arc::new(AtomicBool::new(false));
            let (tx_in, rx_in) = mpsc::sync_channel::<Result<Vec<u8>, String>>(2);
            let (tx_out, rx_out) = mpsc::sync_channel::<Vec<u8>>(2);

            let stop_dec = stop.clone();
            let cancel_dec = cancel_c.clone();
            let dec_thread = std::thread::spawn(move || {
                loop {
                    if stop_dec.load(Ordering::Relaxed) || cancel_dec.load(Ordering::Relaxed) {
                        break;
                    }
                    let mut buf = vec![0u8; frame_bytes];
                    let mut got = 0usize;
                    let mut err = None;
                    while got < frame_bytes {
                        match stdout.read(&mut buf[got..]) {
                            Ok(0) => break,
                            Ok(n) => got += n,
                            Err(e) => {
                                err = Some(e.to_string());
                                break;
                            }
                        }
                    }
                    if let Some(e) = err {
                        let _ = tx_in.send(Err(e));
                        break;
                    }
                    if got < frame_bytes {
                        break;
                    }
                    if tx_in.send(Ok(buf)).is_err() {
                        break;
                    }
                }
            });

            let stop_enc = stop.clone();
            let enc_thread = std::thread::spawn(move || -> Result<(), String> {
                while let Ok(up) = rx_out.recv() {
                    if stop_enc.load(Ordering::Relaxed) {
                        break;
                    }
                    if let Err(e) = stdin.write_all(&up) {
                        stop_enc.store(true, Ordering::Relaxed);
                        return Err(format!("Encoder write failed: {e}"));
                    }
                }
                let _ = stdin.flush();
                drop(stdin);
                Ok(())
            });

            let t0 = Instant::now();
            let mut idx = 0usize;
            let mut mid_res: Result<(), String> = Ok(());
            while let Ok(pkt) = rx_in.recv() {
                if cancel_c.load(Ordering::Relaxed) {
                    mid_res = Err("CANCELLED".into());
                    break;
                }
                let buf = match pkt {
                    Ok(b) => b,
                    Err(e) => {
                        mid_res = Err(e);
                        break;
                    }
                };
                match upscale_frame_rgb(
                    sess, &in_name, &buf, w, h, net_scale, is_srvgg, &mut whole, &cancel_c, |_, _| {},
                ) {
                    Ok(up) => {
                        if tx_out.send(up).is_err() {
                            mid_res = Err("Encoder thread stopped early".into());
                            break;
                        }
                    }
                    Err(e) => {
                        mid_res = Err(e);
                        break;
                    }
                }
                idx += 1;
                let el = t0.elapsed().as_secs_f64().max(0.05);
                let fps_v = idx as f64 / el;
                let rem = total_frames.saturating_sub(idx) as f64;
                let eta = if fps_v > 0.02 && total_frames > 0 { Some(rem / fps_v) } else { None };
                let pct = ((idx as f64 / total_frames.max(1) as f64) * 98.0).clamp(1.0, 99.0);
                emit_progress(&app_c, JobProgressEvent {
                    job_id: jid.clone(),
                    pct,
                    speed: format!("{idx}/{total_frames} · {dev_s}"),
                    fps: format!("{fps_v:.2} fps"),
                    eta_sec: eta,
                    pass: 1,
                });
            }

            if mid_res.is_err() {
                stop.store(true, Ordering::Relaxed);
            }
            drop(tx_out);
            drop(rx_in);
            let _ = dec_thread.join();
            let enc_res = enc_thread
                .join()
                .map_err(|_| "Encoder pipeline thread panicked".to_string())?;
            let loop_res = mid_res.and(enc_res);

            if loop_res.is_err() {
                let _ = dec.kill();
                let _ = enc.kill();
            }
            let _ = dec.wait();
            let st = enc.wait().map_err(|e| e.to_string())?;
            loop_res?;
            if !st.success() || !out_c.is_file() {
                return Err(format!("Video encoder failed ({:?}).", st.code()));
            }
            Ok(dev_s)
        })
    })
    .await
    .map_err(|e| e.to_string())?;

    let dev_lbl = match res {
        Ok(d) => d,
        Err(e) => {
            let _ = fs::remove_file(&out_p);
            return Err(e);
        }
    };
    let after = fs::metadata(&out_p).map(|m| m.len()).unwrap_or(0);
    emit_progress(&app, JobProgressEvent {
        job_id: params.job_id.clone(), pct: 100.0, speed: "done".into(), fps: String::new(), eta_sec: Some(0.0), pass: 1,
    });
    Ok(MediaJobResult {
        job_id: params.job_id,
        tool: "upscale".into(),
        output_name: out_p.file_name().and_then(|n| n.to_str()).unwrap_or("upscaled.mp4").into(),
        output_path: clean_win_path(&out_p),
        before_bytes: before,
        after_bytes: after,
        elapsed_sec: started.elapsed().as_secs_f64(),
        summary: format!("{fin_w}×{fin_h} ({mid}) · {dev_lbl}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f16_decoder_handles_common_values() {
        assert_eq!(f16_to_f32(0x0000), 0.0);
        assert!((f16_to_f32(0x3C00) - 1.0).abs() < 1e-6);
        assert!((f16_to_f32(0xC000) + 2.0).abs() < 1e-6);
        assert!((f16_to_f32(0x3800) - 0.5).abs() < 1e-6);
    }

    #[test]
    fn pickle_allowlist_rejects_arbitrary_code() {
        assert!(validate_global("os".into(), "system".into()).is_err());
        assert!(validate_global("builtins".into(), "eval".into()).is_err());
        assert!(validate_global("collections".into(), "OrderedDict".into()).is_ok());
        assert!(validate_global("torch._utils".into(), "_rebuild_tensor_v2".into()).is_ok());
    }

    #[test]
    fn builds_valid_tiny_srvgg_onnx_bytes() {
        let mut p = HashMap::new();
        // Minimal 1-body-conv SRVGGNetCompact (num_conv = 0): 3->4->48 (3*4*4)
        p.insert("body.0.weight".into(), TensorData { shape: vec![4, 3, 3, 3], data: vec![0.01; 4 * 3 * 9] });
        p.insert("body.0.bias".into(), TensorData { shape: vec![4], data: vec![0.0; 4] });
        p.insert("body.1.weight".into(), TensorData { shape: vec![4], data: vec![0.1; 4] });
        p.insert("body.2.weight".into(), TensorData { shape: vec![48, 4, 3, 3], data: vec![0.01; 48 * 4 * 9] });
        p.insert("body.2.bias".into(), TensorData { shape: vec![48], data: vec![0.0; 48] });
        let bytes = build_srvgg_onnx(&p, 0, 2).unwrap();
        assert!(bytes.len() > 200);
        // IR version 8 varint tag (field 1 wire 0 -> 0x08, val 0x08)
        assert_eq!(&bytes[0..2], &[0x08, 0x08]);
    }
}
