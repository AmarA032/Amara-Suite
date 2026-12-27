//! Native Real-ESRGAN and SPAN upscaler for photos and video.
//! - Opens official SHA-256 verified Real-ESRGAN `.pth` ZIP files with a strict, sandboxed pickle
//!   opcode reader (allowlists ONLY `collections.OrderedDict`, `torch.*Storage`, `_rebuild_tensor*`
//!   — zero arbitrary code execution!).
//! - Blends `realesr-general-x4v3.pth` + `realesr-general-wdn-x4v3.pth` when `denoise < 1.0`.
//! - Builds `SRVGGNetCompact` (32/16 conv + PReLU + PixelShuffle + nearest skip) and `RRDBNet`
//!   (23/6 RRDB blocks + two 2× nearest upsamples) directly in memory as ONNX opset 17 protobuf bytes
//!   with uint8 NHWC input/output (`Cast`/`Transpose`/`AveragePool` downscale right on GPU!).
//! - Runs whole-frame when memory permits, else in equal overlapped tiles (`PRE`, `OVERLAP`), with the
//!   session built for exactly that size. Video tiles whose pixels did not change keep their result.

use crate::ai_engine::require_model_file;
use crate::compress::{unique_output_path, JobProgressEvent};
use crate::ffmpeg::{clean_win_path, ext_lower, find_ffmpeg, probe_media, quiet_cmd};
use crate::media_jobs::{emit_log, emit_progress, MediaJobResult};
use crate::onnx_rt::{require_ort_dll, HeldSession};
use image::{ImageBuffer, ImageFormat, RgbImage};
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
            &[("kernel_shape", AttrVal::Ints(&[kh, kw])), ("pads", AttrVal::Ints(&[kh / 2, kw / 2, kh / 2, kw / 2]))],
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

/// `AveragePool(2)` after a 4x pixel shuffle, done on the weights: the last convolution then makes
/// the 12 channels of a 2x picture instead of the 48 of a 4x one, and the result is the same.
fn halve_shuffle(t: &TensorData) -> TensorData {
    let per = t.data.len() / 48;
    let mut data = vec![0f32; 12 * per];
    for (ch, src) in t.data.chunks_exact(per).enumerate() {
        let (rgb, y, x) = (ch / 16, ch / 4 % 4, ch % 4);
        let dst = (rgb * 4 + y / 2 * 2 + x / 2) * per;
        for (d, v) in data[dst..dst + per].iter_mut().zip(src) { *d += v / 4.0; }
    }
    let mut shape = t.shape.clone();
    shape[0] = 12;
    TensorData { shape, data }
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
    let (w, b) = (get_t(p, &format!("body.{last_k}.weight"))?, get_t(p, &format!("body.{last_k}.bias"))?);
    let up = if down == 2 { 2 } else { 4 };
    h = if up == 2 { g.conv(&h, &halve_shuffle(w), &halve_shuffle(b)) } else { g.conv(&h, w, b) };
    h = g.op("DepthToSpace", &[&h], &[("blocksize", AttrVal::Int(up)), ("mode", AttrVal::Str("CRD"))], "t");
    let sc = g.const_f32(&[4], &[1.0, 1.0, up as f32, up as f32], "sc");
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
    let out = g.epilogue(sum, 1);
    Ok(g.finish(&out))
}

// Compose the two pointwise convolutions, 3x3 kernel and residual branch
// from EMA weights. The checkpoint's cached eval_conv predates EMA updates.
fn span_kernel(p: &HashMap<String, TensorData>, name: &str) -> Result<(TensorData, TensorData), String> {
    use ndarray::{ArrayView2, Axis};
    let get = |key: &str| get_t(p, &format!("{name}.{key}"));
    let n = if name == "conv_1" { 3 } else { 48 };
    let matrix = |key: &str, rows, cols| {
        ArrayView2::from_shape((rows, cols), get(key)?.data.as_slice()).map_err(|e| e.to_string())
    };
    let a = matrix("conv.0.weight", 2*n, n)?;
    let b = matrix("conv.1.weight", 96, 2*n*9)?;
    let c = matrix("conv.2.weight", 48, 96)?;
    let skip = matrix("sk.weight", 48, n)?;
    let mut bias = matrix("conv.1.bias", 96, 1)?.to_owned();
    let ab = matrix("conv.0.bias", 2*n, 1)?;
    let mut kernel = ndarray::Array3::<f32>::zeros((48, n, 9));
    for k in 0..9 {
        let slice = b.slice(ndarray::s![.., k..;9]);
        bias += &slice.dot(&ab);
        let mut tap = kernel.index_axis_mut(Axis(2), k);
        tap.assign(&c.dot(&slice.dot(&a)));
        if k == 4 { tap += &skip; }
    }
    let bias = c.dot(&bias) + matrix("conv.2.bias", 48, 1)? + matrix("sk.bias", 48, 1)?;
    Ok((TensorData { shape: vec![48, n, 3, 3], data: kernel.into_raw_vec_and_offset().0 },
        TensorData { shape: vec![48], data: bias.iter().copied().collect() }))
}

// SPAN ch48, fused at graph construction.
// Architecture: https://github.com/hongyuanyu/SPAN (Apache-2.0).
fn build_span_onnx(p: &HashMap<String, TensorData>) -> Result<Vec<u8>, String> {
    let mut g = OnnxGraph::new();
    let conv = |g: &mut OnnxGraph, x: &str, name: &str| -> Result<String, String> {
        if let Some(prefix) = name.strip_suffix(".eval_conv") {
            let (w, b) = span_kernel(p, prefix)?;
            return Ok(g.conv(x, &w, &b));
        }
        Ok(g.conv(x, get_t(p, &format!("{name}.weight"))?, get_t(p, &format!("{name}.bias"))?))
    };
    let input = g.prologue();
    let mean = g.const_f32(&[1, 3, 1, 1], &[0.4488, 0.4371, 0.4040], "mean");
    let range = g.const_f32(&[], &[255.0], "range");
    let half = g.const_f32(&[], &[0.5], "half");
    let centered = g.op("Sub", &[&input, &mean], &[], "t");
    let x = g.op("Mul", &[&centered, &range], &[], "t");
    let first = conv(&mut g, &x, "conv_1.eval_conv")?;
    let mut h = first.clone();
    let mut b1 = String::new();
    let mut skip = String::new();
    for i in 1..=6 {
        let mut y = h.clone();
        for j in 1..=3 {
            y = conv(&mut g, &y, &format!("block_{i}.c{j}_r.eval_conv"))?;
            let sig = g.op("Sigmoid", &[&y], &[], "t");
            if j < 3 {
                y = g.op("Mul", &[&y, &sig], &[], "t");
                if i == 6 && j == 1 { skip = y.clone(); }
            } else {
                let att = g.op("Sub", &[&sig, &half], &[], "t");
                let sum = g.op("Add", &[&h, &y], &[], "t");
                h = g.op("Mul", &[&sum, &att], &[], "t");
            }
        }
        if i == 1 { b1 = h.clone(); }
    }
    let last = conv(&mut g, &h, "conv_2.eval_conv")?;
    let cat = g.op("Concat", &[&first, &last, &b1, &skip], &[("axis", AttrVal::Int(1))], "t");
    let fused = conv(&mut g, &cat, "conv_cat")?;
    let pix = conv(&mut g, &fused, "upsampler.0")?;
    let rgb = g.op("DepthToSpace", &[&pix], &[("blocksize", AttrVal::Int(2)), ("mode", AttrVal::Str("CRD"))], "t");
    let out = g.epilogue(rgb, 1);
    Ok(g.finish(&out))
}

pub fn build_rrdb_onnx(p: &HashMap<String, TensorData>, num_block: usize, down: i64) -> Result<Vec<u8>, String> {
    let mut g = OnnxGraph::new();
    let k02 = g.const_f32(&[], &[0.2], "k");
    let up2 = g.const_f32(&[4], &[1.0, 1.0, 2.0, 2.0], "sc");

    let x0 = g.prologue();
    let first = get_t(p, "conv_first.weight")?;
    let bias = get_t(p, "conv_first.bias")?;
    let feat0 = if first.shape.get(1) == Some(&12) {
        // x2plus starts with PixelUnshuffle. ONNX packs offsets before RGB,
        // PyTorch packs RGB before offsets, so permute the kernels once.
        let packed = g.op("SpaceToDepth", &[&x0], &[("blocksize", AttrVal::Int(2))], "t");
        let mut weights = first.clone();
        for (src, dst) in first.data.chunks_exact(108).zip(weights.data.chunks_exact_mut(108)) {
            for k in 0..12 {
                let offset = ((k % 3) * 4 + k / 3) * 9;
                dst[k * 9..k * 9 + 9].copy_from_slice(&src[offset..offset + 9]);
            }
        }
        g.conv(&packed, &weights, bias)
    } else {
        g.conv(&x0, first, bias)
    };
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

/// Mirrored border around the picture, and the context a tile needs from its neighbours.
const PRE: usize = 10;
const OVERLAP: usize = 24;

/// A rectangle of a picture.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Area { x: usize, y: usize, w: usize, h: usize }

/// `area` of a picture that is `stride` pixels wide, with mirrored edges.
fn pad_reflect_rgb(src: &[u8], stride: usize, area: Area, pw: usize, ph: usize) -> Vec<u8> {
    let Area { w, h, .. } = area;
    let mut out = Vec::with_capacity(pw * ph * 3);
    for y in 0..ph {
        let sy = area.y + reflect_i(y as isize - PRE as isize, h);
        let row = &src[(sy * stride + area.x) * 3..(sy * stride + area.x + w) * 3];
        let mut mirrored = |xs: std::ops::Range<usize>| for x in xs {
            let sx = reflect_i(x as isize - PRE as isize, w) * 3;
            out.extend_from_slice(&row[sx..sx + 3]);
        };
        mirrored(0..PRE);
        out.extend_from_slice(row);
        let mut mirrored = |xs: std::ops::Range<usize>| for x in xs {
            let sx = reflect_i(x as isize - PRE as isize, w) * 3;
            out.extend_from_slice(&row[sx..sx + 3]);
        };
        mirrored(PRE + w..pw);
    }
    out
}

/// One axis of the tile grid: `len` is the padded picture, `tile` the size of every tile, and `spans`
/// holds where each tile starts and which part (`from..to`) of the picture it contributes.
#[derive(Debug, Clone, PartialEq)]
struct Axis { len: usize, tile: usize, spans: Vec<(usize, usize, usize)> }

/// GPUs run these networks up to 15 % faster when tile sides are multiples of 16.
fn tile_side(size: usize, n: usize) -> usize {
    let len = size.next_multiple_of(2) + 2 * PRE;
    (len + (n - 1) * 2 * OVERLAP).div_ceil(n).next_multiple_of(16)
}

impl Axis {
    fn new(size: usize, n: usize) -> Self { Self::with_tile(size, n, tile_side(size, n)) }

    /// As many tiles of a given size as it takes.
    fn covering(size: usize, tile: usize) -> Self {
        let len = size.next_multiple_of(2) + 2 * PRE;
        let n = if len <= tile { 1 } else { (len - 2 * OVERLAP).div_ceil(tile.saturating_sub(2 * OVERLAP).max(16)) };
        Self::with_tile(size, n, tile)
    }

    fn with_tile(size: usize, n: usize, tile: usize) -> Self {
        let len = (size.next_multiple_of(2) + 2 * PRE).max(tile);
        if len == tile { return Self { len, tile, spans: vec![(0, 0, len)] }; }
        // Even starts for PixelUnshuffle. Neighbours meet in the middle of what they share.
        let start = |i: usize| i * (len - tile) / (n - 1) & !1;
        let meet = |i: usize| (start(i - 1) + tile + start(i)) / 2;
        let spans = (0..n).map(|i| (
            start(i),
            if i == 0 { 0 } else { meet(i) },
            if i == n - 1 { len } else { meet(i + 1) },
        )).collect();
        Self { len, tile, spans }
    }
}

#[derive(Debug, Clone, PartialEq)]
struct TilePlan { x: Axis, y: Axis }

impl TilePlan {
    /// The whole picture when it has at most `whole` pixels, else the split with tiles of at most
    /// `tile_area` pixels that computes the fewest pixels twice.
    fn new(w: usize, h: usize, whole: usize, tile_area: usize) -> Self {
        let (mut nx, mut ny) = (1, 1);
        if tile_side(w, 1) * tile_side(h, 1) > whole {
            let most = |size: usize| size.div_ceil(64);
            (nx, ny) = (1..=most(w)).flat_map(|nx| (1..=most(h)).map(move |ny| (nx, ny)))
                .filter(|&(nx, ny)| tile_side(w, nx) * tile_side(h, ny) <= tile_area)
                .min_by_key(|&(nx, ny)| (tile_side(w, nx) * tile_side(h, ny) * nx * ny, nx * ny))
                .unwrap_or((most(w), most(h)));
        }
        Self { x: Axis::new(w, nx), y: Axis::new(h, ny) }
    }

    fn count(&self) -> usize { self.x.spans.len() * self.y.spans.len() }

    /// Pixels the network computes for one picture.
    fn work(&self) -> usize { self.x.tile * self.y.tile * self.count() }
}

/// Black bars: nothing in them is brighter than this. Compression leaves some noise.
const BAR_LEVEL: u8 = 12;

/// The part of a picture inside its black bars, or `None` for a picture that is all black.
fn inside_bars(rgb: &[u8], w: usize, h: usize) -> Option<Area> {
    let lit = |x: usize, y: usize| rgb[(y * w + x) * 3..][..3].iter().any(|&v| v > BAR_LEVEL);
    let row = |y: &usize| rgb[y * w * 3..(y + 1) * w * 3].iter().any(|&v| v > BAR_LEVEL);
    let top = (0..h).find(row)?;
    let bottom = (0..h).rev().find(row)?;
    let left = (0..w).find(|&x| (top..=bottom).any(|y| lit(x, y)))?;
    let right = (0..w).rev().find(|&x| (top..=bottom).any(|y| lit(x, y)))?;
    Some(Area { x: left, y: top, w: right + 1 - left, h: bottom + 1 - top })
}

/// True when everything around `area` is black.
fn only_bars_around(rgb: &[u8], w: usize, area: Area) -> bool {
    rgb.chunks_exact(w * 3).enumerate().all(|(y, row)| {
        let dark = |part: &[u8]| part.iter().all(|&v| v <= BAR_LEVEL);
        if y < area.y || y >= area.y + area.h { dark(row) } else { dark(&row[..area.x * 3]) && dark(&row[(area.x + area.w) * 3..]) }
    })
}

/// Looks at a few moments of a video for bars that are always there. Gives up when cancelled, or when
/// the file is slow to seek in.
fn find_bars(ff: &Path, src: &str, to_rgb: &str, duration: f64, w: usize, h: usize, limits: (usize, usize), cancel: &AtomicBool) -> Option<Area> {
    const MOMENTS: usize = 8;
    if duration < 2.0 { return None; }
    let mut children: Vec<_> = (0..MOMENTS).filter_map(|i| {
        quiet_cmd(ff).args(["-hide_banner", "-loglevel", "error", "-ss", &format!("{:.2}", duration * (i as f64 + 0.5) / MOMENTS as f64),
            "-i", src, "-an", "-sn", "-frames:v", "1", "-vf", to_rgb, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()
    }).collect();
    let started = Instant::now();
    let seen: Vec<Option<Area>> = std::thread::scope(|scope| {
        let grabs: Vec<_> = children.iter_mut().filter_map(|c| c.stdout.take()).map(|mut pipe| scope.spawn(move || {
            let mut rgb = Vec::with_capacity(w * h * 3);
            pipe.read_to_end(&mut rgb).ok()?;
            if rgb.len() == w * h * 3 { inside_bars(&rgb, w, h) } else { None }
        })).collect();
        while !grabs.iter().all(|g| g.is_finished()) {
            if cancel.load(Ordering::Relaxed) || started.elapsed().as_secs() >= 15 {
                for c in &mut children { let _ = c.kill(); }
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        grabs.into_iter().map(|g| g.join().ok().flatten()).collect()
    });
    for c in &mut children { let _ = c.wait(); }
    if seen.len() < MOMENTS || cancel.load(Ordering::Relaxed) || started.elapsed().as_secs() >= 15 { return None; }
    area_worth_cropping(&seen, w, h, limits)
}

/// What was lit in any of the samples, with a small margin, when leaving the rest out saves work.
fn area_worth_cropping(seen: &[Option<Area>], w: usize, h: usize, limits: (usize, usize)) -> Option<Area> {
    const MARGIN: usize = 8;
    // The tiles of this area also have to cover frames that are lit everywhere. Tiny ones would take
    // hundreds of runs for that, each with more context than picture.
    const LEAST: usize = 256;
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for a in seen.iter().flatten() {
        (x0, y0) = (x0.min(a.x), y0.min(a.y));
        (x1, y1) = (x1.max(a.x + a.w), y1.max(a.y + a.h));
    }
    if x1 <= x0 || y1 <= y0 { return None; }
    let grow = |from: usize, to: usize, size: usize| {
        let len = (to - from + 2 * MARGIN).max(LEAST).min(size);
        let start = ((from + to) / 2).saturating_sub(len / 2).min(size - len) & !1;
        (start, (start + len).max(to + MARGIN).min(size) - start)
    };
    let ((x, aw), (y, ah)) = (grow(x0, x1, w), grow(y0, y1, h));
    let area = Area { x, y, w: aw, h: ah };
    let plan = |w, h| TilePlan::new(w, h, limits.0, limits.1).work();
    (plan(area.w, area.h) * 100 < plan(w, h) * 95).then_some(area)
}

impl std::fmt::Display for TilePlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} × {}×{} px per frame", self.count(), self.x.tile, self.y.tile)
    }
}

// Conservative working-set estimates, including feature maps and attention.
fn tile_limits(mid: &str, use_gpu: bool) -> (usize, usize) {
    let (whole, tile) = match mid {
        "up_general" | "up_anime_video" => (2_600_000, 1_100_000),
        "up_span2" => (850_000, 640_000),
        "up_x2plus" => (520_000, 360_000),
        _ => (260_000, 160_000),
    };
    if !use_gpu { return (whole, tile); }
    let hw = crate::hwmon::sample_hw();
    if hw.gpu_vram_total_mb == 0 { return (whole, tile); }
    let free = hw.gpu_vram_total_mb.saturating_sub(hw.gpu_vram_used_mb) as usize;
    let budget = free.clamp(768, 4096);
    (whole * budget / 4096, tile * budget / 4096)
}

/// Takes the session lock and says how large the tiles may be. Free memory counts only once other jobs are
/// done and their model is gone. While the same model is still loaded, its limits still hold.
fn lock_with_limits(dll: &Path, key: &str, mid: &str, use_gpu: bool) -> Result<(HeldSession, (usize, usize)), String> {
    static LAST: std::sync::Mutex<Option<(String, (usize, usize))>> = std::sync::Mutex::new(None);
    let mut held = HeldSession::lock(dll)?;
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, limits)) = last.as_ref().filter(|(k, _)| k == key && held.has(key)) { return Ok((held, *limits)); }
    held.close();
    let limits = tile_limits(mid, use_gpu);
    *last = Some((key.into(), limits));
    Ok((held, limits))
}

/// Upscales pictures of one size with one model, holding the global session while it lives.
struct Upscaler<B: Fn() -> Result<Vec<u8>, String>> {
    held: HeldSession,
    build: B,
    key: String,
    use_gpu: bool,
    device: String,
    input: String,
    w: usize,
    h: usize,
    scale: usize,
    plan: TilePlan,
    /// Picture between black bars. `plan` is for this part, `full` covers frames that are not black
    /// around it with tiles of the same size.
    inside: Option<Area>,
    full: Option<TilePlan>,
    /// Video only: area, padded input and output of the previous frame.
    prev: Option<(Area, Vec<u8>, Arc<Vec<u8>>)>,
    video: bool,
    /// Tiles sent to the network, and tiles that kept their previous result.
    ran: usize,
    reused: usize,
}

impl<B: Fn() -> Result<Vec<u8>, String>> Upscaler<B> {
    #[allow(clippy::too_many_arguments)]
    fn new(held: HeldSession, key: &str, use_gpu: bool, build: B, w: usize, h: usize, scale: usize,
           limits: (usize, usize), video: bool, inside: Option<Area>) -> Result<Self, String> {
        let (pw, ph) = inside.map_or((w, h), |a| (a.w, a.h));
        let mut up = Self {
            held, build, key: key.into(), use_gpu, device: String::new(), input: String::new(),
            w, h, scale, plan: TilePlan::new(pw, ph, limits.0, limits.1), inside, full: None, prev: None, video, ran: 0, reused: 0,
        };
        up.open()?;
        Ok(up)
    }

    fn open(&mut self) -> Result<(), String> {
        let (tw, th) = (self.plan.x.tile, self.plan.y.tile);
        self.full = self.inside.map(|_| TilePlan { x: Axis::covering(self.w, tw), y: Axis::covering(self.h, th) });
        self.device = self.held.open(&self.key, self.use_gpu, Some((tw, th)), &self.build)?;
        self.input = self.held.session()?.inputs()[0].name().to_string();
        Ok(())
    }

    /// Under memory pressure: tiles of at most half the current size. False when that is not possible
    /// any more, or would move a job from the GPU to the CPU.
    fn shrink(&mut self) -> bool {
        let area = self.plan.x.tile * self.plan.y.tile;
        if area < 40_000 { return false; }
        let device = self.device.clone();
        let (w, h) = self.inside.map_or((self.w, self.h), |a| (a.w, a.h));
        self.plan = TilePlan::new(w, h, 0, area / 2);
        self.prev = None;
        self.plan.x.tile * self.plan.y.tile < area && self.open().is_ok() && self.device == device
    }

    fn frame(&mut self, src: &[u8], cancel: &AtomicBool, mut on_tile: impl FnMut(usize, usize)) -> Result<Arc<Vec<u8>>, String> {
        loop {
            match self.try_frame(src, cancel, &mut on_tile) {
                Err(e) if e == "CANCELLED" || !self.shrink() => return Err(e),
                Err(_) => {}
                done => return done,
            }
        }
    }

    fn try_frame(&mut self, src: &[u8], cancel: &AtomicBool, on_tile: &mut impl FnMut(usize, usize)) -> Result<Arc<Vec<u8>>, String> {
        let scale = self.scale;
        let whole = Area { x: 0, y: 0, w: self.w, h: self.h };
        let (area, plan) = match (self.inside, &self.full) {
            (Some(a), Some(full)) if !only_bars_around(src, self.w, a) => (whole, full),
            (inside, _) => (inside.unwrap_or(whole), &self.plan),
        };
        let Area { w, h, .. } = area;
        let TilePlan { x: ax, y: ay } = plan;
        let (pw, fw, fh) = (ax.len, ax.tile, ay.tile);
        let total = plan.count();
        let padded = pad_reflect_rgb(src, self.w, area, pw, ay.len);
        let prev = self.prev.as_ref().filter(|(a, ..)| *a == area);
        if let Some((_, _, out)) = prev.filter(|(_, input, _)| *input == padded) {
            self.reused += total;
            on_tile(total, total);
            return Ok(out.clone());
        }

        let stride = self.w * scale;
        let mut out = vec![0u8; self.h * scale * stride * 3];
        // Whatever is in the bars is only repeated. The tiles fill the rest.
        if area != whole {
            for (y, row) in out.chunks_exact_mut(stride * 3).enumerate() {
                let from = &src[y / scale * self.w * 3..][..self.w * 3];
                let mut repeat = |xs: std::ops::Range<usize>| for x in xs {
                    for px in row[x * scale * 3..(x + 1) * scale * 3].chunks_exact_mut(3) { px.copy_from_slice(&from[x * 3..x * 3 + 3]); }
                };
                if (area.y..area.y + area.h).contains(&(y / scale)) {
                    repeat(0..area.x);
                    repeat(area.x + area.w..self.w);
                } else {
                    repeat(0..self.w);
                }
            }
        }
        let mut patch = vec![0u8; fw * fh * 3];
        let mut done = 0usize;
        for &(py, y0, y1) in &ay.spans {
            for &(px, x0, x1) in &ax.spans {
                if cancel.load(Ordering::Relaxed) { return Err("CANCELLED".into()); }
                // The part of the finished picture that comes from this tile, without the mirrored border.
                let (left, right) = (x0.max(PRE), x1.min(w + PRE));
                let (top, bottom) = (y0.max(PRE), y1.min(h + PRE));
                let len = right.saturating_sub(left) * scale * 3;
                let at = |y: usize| ((y - PRE * scale + area.y * scale) * stride + (left - PRE + area.x) * scale) * 3;
                let row = |y: usize| (y * pw + px) * 3..(y * pw + px + fw) * 3;
                let same = prev.filter(|(_, input, _)| (py..py + fh).all(|y| input[row(y)] == padded[row(y)]));
                if let Some((_, _, old)) = same {
                    for y in top * scale..bottom * scale { out[at(y)..at(y) + len].copy_from_slice(&old[at(y)..at(y) + len]); }
                    self.reused += 1;
                } else {
                    for (dy, line) in patch.chunks_exact_mut(fw * 3).enumerate() { line.copy_from_slice(&padded[row(py + dy)]); }
                    let t = TensorRef::from_array_view(([1usize, fh, fw, 3], patch.as_slice())).map_err(|e| e.to_string())?;
                    let outs = self.held.session()?.run(ort::inputs![self.input.as_str() => t])
                        .map_err(|e| format!("Real-ESRGAN tile inference failed: {e}"))?;
                    let (_, tile) = outs[0].try_extract_tensor::<u8>().map_err(|e| e.to_string())?;
                    for y in top * scale..bottom * scale {
                        let from = ((y - py * scale) * fw + left - px) * scale * 3;
                        out[at(y)..at(y) + len].copy_from_slice(&tile[from..from + len]);
                    }
                    self.ran += 1;
                }
                done += 1;
                on_tile(done, total);
            }
        }
        let out = Arc::new(out);
        if self.video { self.prev = Some((area, padded, out.clone())); }
        Ok(out)
    }
}


fn output_size(w: u32, h: u32, scale: u32, target: Option<u32>, preview_short: Option<u32>) -> (u32, u32) {
    let ratio = match target {
        Some(px @ (1080 | 1440 | 2160)) => {
            let short = preview_short.unwrap_or(w.min(h)).max(1);
            (px as f64 / short as f64).clamp(1.0, 8.0)
        }
        _ => scale.clamp(2, 4) as f64,
    };
    let even = |v: u32| ((v as f64 * ratio / 2.0).round() as u32).max(1) * 2;
    (even(w), even(h))
}

/// Fast mode: the size of the picture the General model gets. The model doubles it, so for 1440p -> 4K the
/// whole source would be 5120×2880 worth of work, shrunk again afterwards. Half the target is enough.
/// Never below 3/4 of the source per side: that is as far as the results were compared.
fn fast_input(w: u32, h: u32, target: (u32, u32)) -> (u32, u32) {
    let side = |size: u32, target: u32| target.div_ceil(2).max((size * 3).div_ceil(4)).min(size);
    (side(w, target.0), side(h, target.1))
}

#[derive(Clone)]
pub struct UpscaleParams {
    pub job_id: String,
    pub path: String,
    /// up_span2 | up_x2plus | up_general | up_anime_video | up_x4plus | up_anime_6b
    pub model: String,
    pub target_short: Option<u32>,
    pub preview_short: Option<u32>,
    pub scale: u32,
    /// natural | cinematic | anime | grain | detail
    pub preset: String,
    pub denoise: Option<f32>,   // 0.0..=1.0 override (`up_general` + `up_general_wdn` blend)
    pub grain: Option<u32>,     // 0..=15 override
    pub img_fmt: String,        // same | png | jpg | webp
    pub vcodec: String,         // h264 | hevc
    pub speed: String,          // quality | fast (video only)
    pub video_frame: bool,      // `path` is a picture of a video, for the preview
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
        "up_x2plus" => "up_x2plus",
        "up_span2" => "up_span2",
        "up_anime_6b" => "up_anime_6b",
        _ => "up_general",
    };
    let denoise = if mid == "up_general" {
        params.denoise.map(|d| d.clamp(0.0, 1.0)).unwrap_or_else(|| preset_denoise(&params.preset))
    } else {
        1.0
    };
    let use_gpu = params.use_gpu;
    let fast_mode = params.speed == "fast" && (is_video || params.video_frame);
    let target_scale = params.scale.clamp(2, 4);
    let video_info = if is_video { Some(probe_media(&params.path, &params.custom_ff)?) } else { None };
    let (iw, ih) = match &video_info {
        Some(info) => (info.width, info.height),
        None => crate::imaging::photo_size(&src)?,
    };
    if iw == 0 || ih == 0 { return Err("Missing source dimensions".into()); }
    let (fin_w, fin_h) = output_size(iw, ih, target_scale, params.target_short, params.preview_short);
    let suffix = if params.target_short.is_some() { format!("_{fin_w}x{fin_h}") } else { format!("_{target_scale}x") };
    let native = if matches!(mid, "up_x2plus" | "up_span2") { 2 } else { 4 };
    let down = if native == 4 && fin_w <= iw * 2 && fin_h <= ih * 2 { 2i64 } else { 1 };
    let net_scale = native / down as usize;
    let (in_w, in_h) = if fast_mode && mid == "up_general" { fast_input(iw, ih, (fin_w, fin_h)) } else { (iw, ih) };

    let dll = require_ort_dll()?;
    let pth_main = require_model_file(mid)?;
    let pth_wdn = if mid == "up_general" && denoise < 0.999 {
        Some(require_model_file("up_general_wdn")?)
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
            "up_span2" => build_span_onnx(&weights),
            "up_general" => build_srvgg_onnx(&weights, 32, down),
            "up_anime_video" => build_srvgg_onnx(&weights, 16, down),
            "up_anime_6b" => build_rrdb_onnx(&weights, 6, down),
            _ => build_rrdb_onnx(&weights, 23, down),
        }
    };

    let skey = format!("up:{mid}:{:.2}:{down}:{}", denoise, if use_gpu { "gpu" } else { "cpu" });
    emit_log(&app, &params.job_id, format!("Building in-memory ONNX graph for {mid} ({iw}×{ih} → {fin_w}×{fin_h}, {net_scale}× AI)…"));
    if (in_w, in_h) != (iw, ih) { emit_log(&app, &params.job_id, format!("Fast · the model gets {in_w}×{in_h}")); }

    if !is_video {
        let app_c = app.clone();
        let jid = params.job_id.clone();
        let cancel_c = cancel.clone();
        let src_c = src.clone();
        let od = params.out_dir.clone();

        let (out_p, dev_lbl, dims) = tokio::task::spawn_blocking(move || -> Result<(PathBuf, String, (u32, u32)), String> {
            let mut img = crate::imaging::open_photo(&src_c)?.to_rgb8();
            if img.dimensions() != (in_w, in_h) { img = crate::imaging::fast_resize_rgb(&img, in_w, in_h, true); }
            let (w, h) = (img.width() as usize, img.height() as usize);
            let (held, limits) = lock_with_limits(&dll, &skey, mid, use_gpu)?;
            let mut up = Upscaler::new(held, &skey, use_gpu, build_onnx, w, h, net_scale, limits, false, None)?;
            let dev = up.device.clone();
            emit_log(&app_c, &jid, format!("{mid} · {dev} · {}", up.plan));
            if use_gpu && dev == "CPU" {
                emit_log(&app_c, &jid, "GPU session unavailable. Running AI on CPU.");
            }
            let raw_up = up.frame(img.as_raw(), &cancel_c, |done, total| {
                let pct = 15.0 + (done as f64 / total.max(1) as f64) * 80.0;
                emit_progress(&app_c, JobProgressEvent {
                    job_id: jid.clone(), pct, speed: format!("Tile {done}/{total} · {dev}"),
                    fps: String::new(), eta_sec: None, pass: 1,
                });
            })?;
            drop(up); // The rest is CPU work: let the next job have the session.
            let raw_up = Arc::try_unwrap(raw_up).unwrap_or_else(|shared| shared.to_vec());

            let mut out_img: RgbImage = ImageBuffer::from_raw((w * net_scale) as u32, (h * net_scale) as u32, raw_up)
                .ok_or("Upscaled RGB buffer")?;
            let tw = fin_w;
            let th = fin_h;
            if out_img.width() != tw || out_img.height() != th {
                out_img = crate::imaging::fast_resize_rgb(&out_img, tw, th, true);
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
            let out_p = unique_output_path(&src_c, &od, &suffix, out_ext);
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
    let info = video_info.ok_or("Missing video metadata")?;
    if !info.has_video || info.width == 0 || info.height == 0 {
        return Err("This file has no valid video stream.".into());
    }
    let (w, h) = (in_w as usize, in_h as usize);
    let fps = if (1.0..=240.0).contains(&info.fps) { info.fps } else { 30.0 };
    let total_frames = ((info.duration * fps).round() as usize).max(1);
    let net_w = w * net_scale;
    let net_h = h * net_scale;
    let out_p = unique_output_path(&src, &params.out_dir, &suffix, "mp4");

    // One pass resizes and returns to the YUV matrix of the source. The looks below work on YUV.
    let to_yuv = info.from_frames_opts(false);
    let mut vf_parts = vec![
        if net_w as u32 != fin_w || net_h as u32 != fin_h {
            format!("scale={fin_w}:{fin_h}:{to_yuv}")
        } else {
            format!("scale={to_yuv}")
        },
        "format=yuv420p".to_string(),
    ];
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
    let shrink = if (in_w, in_h) == (iw, ih) { String::new() } else { format!("{in_w}:{in_h}:") };
    let to_rgb = format!("scale={shrink}{}", info.to_frames_opts(false));

    let res = tokio::task::spawn_blocking(move || -> Result<String, String> {
        {
            let (held, limits) = lock_with_limits(&dll, &skey, mid, use_gpu)?;
            let inside = find_bars(&ff, &clean_win_path(&src_c), &to_rgb, info.duration, w, h, limits, &cancel_c);
            if cancel_c.load(Ordering::Relaxed) { return Err("CANCELLED".into()); }
            if let Some(a) = inside {
                emit_log(&app_c, &jid, format!("Black bars found: upscaling only the {}×{} picture between them.", a.w, a.h));
            }
            let mut up = Upscaler::new(held, &skey, use_gpu, build_onnx, w, h, net_scale, limits, true, inside)?;
            let dev_s = up.device.clone();
            emit_log(&app_c, &jid, format!("{mid} · {dev_s} · {}", up.plan));
            if use_gpu && dev_s == "CPU" {
                emit_log(&app_c, &jid, "GPU session unavailable. Running AI on CPU.");
            }

            let mut dec = quiet_cmd(&ff)
                .args([
                    "-hide_banner", "-loglevel", "error",
                    "-i", &clean_win_path(&src_c),
                    "-an", "-sn", "-vf", &to_rgb, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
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
                enc_args.extend(["-i".into(), clean_win_path(&src_c), "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into()]);
                enc_args.extend(info.mp4_audio());
            } else {
                enc_args.extend(["-map".into(), "0:v:0".into()]);
            }
            enc_args.extend(["-vf".into(), vf_parts.join(",")]);
            let enc_preset = if fast_mode { "veryfast" } else { "medium" };
            let nv = if vcodec_sel == "hevc" { "hevc_nvenc" } else { "h264_nvenc" };
            let nv_args = ["-c:v", nv, "-preset", "p5", "-cq", "16", "-b:v", "0"];
            // Probe the selected FFmpeg build, driver and actual output dimensions.
            let nv_ok = fast_mode && use_gpu && fin_w <= 8192 && fin_h <= 8192 &&
                quiet_cmd(&ff).args(["-v", "error", "-f", "lavfi", "-i", &format!("color=s={fin_w}x{fin_h}"),
                    "-frames:v", "1"]).args(nv_args).args(["-pix_fmt", "yuv420p", "-f", "null", "-"])
                    .stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
            if fast_mode && !nv_ok {
                emit_log(&app_c, &jid, "Fast · CPU encoding (veryfast)");
            }
            if nv_ok {
                emit_log(&app_c, &jid, format!("Fast · {nv} · CQ 16"));
                enc_args.extend(nv_args.iter().map(|s| s.to_string()));
                if vcodec_sel == "hevc" { enc_args.extend(["-tag:v".into(), "hvc1".into()]); }
            } else if vcodec_sel == "hevc" {
                enc_args.extend(["-c:v".into(), "libx265".into(), "-tag:v".into(), "hvc1".into(), "-preset".into(), enc_preset.into(), "-crf".into(), "20".into(), "-x265-params".into(), "log-level=error".into()]);
            } else {
                enc_args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), enc_preset.into(), "-crf".into(), "18".into()]);
            }
            enc_args.extend([
                "-pix_fmt".into(), "yuv420p".into(),
                "-movflags".into(), "+faststart".into(),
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
            let (tx_out, rx_out) = mpsc::sync_channel::<Arc<Vec<u8>>>(2);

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

            let mut steady_start = Instant::now();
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
                match up.frame(&buf, &cancel_c, |_, _| {}) {
                    Ok(frame) => {
                        if tx_out.send(frame).is_err() {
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
                // DirectML compiles kernels on the first frame. Do not extrapolate
                // that one-off cost over the rest of a 60 fps clip.
                if idx == 1 { steady_start = Instant::now(); }
                let el = steady_start.elapsed().as_secs_f64().max(0.001);
                let fps_v = (idx - 1) as f64 / el;
                let rem = total_frames.saturating_sub(idx) as f64;
                let eta = (idx > 1).then(|| rem / fps_v);
                let pct = ((idx as f64 / total_frames.max(1) as f64) * 98.0).clamp(1.0, 99.0);
                emit_progress(&app_c, JobProgressEvent {
                    job_id: jid.clone(),
                    pct,
                    speed: format!("{idx}/{total_frames} · {dev_s}"),
                    fps: if idx == 1 { String::new() } else { format!("{fps_v:.2} fps") },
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
            if up.reused > 0 {
                emit_log(&app_c, &jid, format!("Reused {} of {} tiles that did not change.", up.reused, up.reused + up.ran));
            }
            Ok(dev_s)
        }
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
    fn absolute_targets_match_preview_and_preserve_orientation() {
        assert_eq!(output_size(2560,1440,4,Some(2160),None), (3840,2160));
        assert_eq!(output_size(1440,2560,4,Some(2160),None), (2160,3840));
        assert_eq!(output_size(960,540,4,Some(2160),Some(1440)), (1440,810));
        assert_eq!(output_size(1920,1080,2,Some(1440),None), (2560,1440));
        assert_eq!(output_size(1920,1080,2,Some(1080),None), (1920,1080));
        assert_eq!(output_size(1920,1080,4,None,None), (7680,4320));
        assert_eq!(output_size(321,181,3,None,None), (964,544));
    }

    #[test]
    fn fast_mode_doubles_half_the_target() {
        let input = |w, h, px| fast_input(w, h, output_size(w, h, 2, Some(px), None));
        assert_eq!(input(2560, 1440, 2160), (1920, 1080));
        assert_eq!(input(1440, 2560, 2160), (1080, 1920));
        assert_eq!(input(2560, 1066, 1440), (1920, 800));
        // Never below 3/4 of the source, however small the step is.
        assert_eq!(input(1920, 1080, 1440), (1440, 810));
        assert_eq!(input(1920, 1080, 1080), (1440, 810));
        // From 2x on there is nothing to save.
        assert_eq!(input(1920, 1080, 2160), (1920, 1080));
        assert_eq!(input(1280, 720, 2160), (1280, 720));
        assert_eq!(fast_input(321, 181, output_size(321, 181, 3, None, None)), (321, 181));
        // The preview works on a small copy of the frame and has to shrink it by the same share.
        assert_eq!(fast_input(960, 540, output_size(960, 540, 2, Some(2160), Some(1440))), (720, 405));
    }

    #[test]
    fn tile_plan_covers_the_picture_with_context() {
        for (w, h) in [(2560, 1440), (1440, 2560), (1920, 1080), (3840, 2160), (321, 181), (64, 64), (1, 1), (8000, 37)] {
            for (whole, tile) in [(2_600_000, 1_100_000), (0, 1_100_000), (0, 160_000), (0, 40_000), (0, 1)] {
                let plan = TilePlan::new(w, h, whole, tile);
                for (axis, size) in [(&plan.x, w), (&plan.y, h)] {
                    assert_eq!(axis.tile % 16, 0);
                    assert!(axis.len >= size + 2 * PRE);
                    let mut at = 0;
                    for &(start, from, to) in &axis.spans {
                        assert_eq!((start % 2, from), (0, at), "{w}x{h} {plan}");
                        assert!(start + axis.tile <= axis.len);
                        // Every pixel sees its surroundings, unless the picture itself ends there.
                        assert!(from == 0 || from - start >= OVERLAP - 1, "{w}x{h} {axis:?}");
                        assert!(to == axis.len || start + axis.tile - to >= OVERLAP - 1, "{w}x{h} {axis:?}");
                        at = to;
                    }
                    assert_eq!(at, axis.len);
                }
                if tile >= 160_000 && plan.count() > 1 { assert!(plan.x.tile * plan.y.tile <= tile); }
            }
        }
        let plan = TilePlan::new(2560, 1440, 2_600_000, 1_100_000);
        let work = plan.x.tile * plan.y.tile * plan.count();
        assert!(work < 2560 * 1440 * 113 / 100, "{plan}");
        assert_eq!(TilePlan::new(1920, 1080, 2_600_000, 1_100_000).count(), 1);
    }

    #[test]
    fn padding_mirrors_the_edges() {
        let (w, h) = (5usize, 3usize);
        let src: Vec<u8> = (0..w * h * 3).map(|v| v as u8).collect();
        let (pw, ph) = (32usize, 32usize);
        let out = pad_reflect_rgb(&src, w, Area { x: 0, y: 0, w, h }, pw, ph);
        assert_eq!(out.len(), pw * ph * 3);
        for y in 0..ph {
            for x in 0..pw {
                let (sx, sy) = (reflect_i(x as isize - PRE as isize, w), reflect_i(y as isize - PRE as isize, h));
                assert_eq!(out[(y * pw + x) * 3..][..3], src[(sy * w + sx) * 3..][..3]);
            }
        }
    }

    #[test]
    fn bars_are_found_and_bright_pixels_in_them_noticed() {
        let (w, h) = (64usize, 48usize);
        let area = Area { x: 0, y: 6, w, h: 36 };
        let mut rgb: Vec<u8> = (0..w * h * 3).map(|i| if (6 * w..42 * w).contains(&(i / 3)) { 90 } else { (i % 5) as u8 }).collect();
        assert_eq!(inside_bars(&rgb, w, h), Some(area));
        assert!(only_bars_around(&rgb, w, area));
        assert!(!only_bars_around(&rgb, w, Area { x: 2, ..area }));
        rgb[(45 * w + 30) * 3 + 1] = 200; // A subtitle in the lower bar.
        assert!(!only_bars_around(&rgb, w, area));
        assert_eq!(inside_bars(&rgb, w, h), Some(Area { h: 40, ..area }));
        assert_eq!(inside_bars(&vec![3; w * h * 3], w, h), None);
    }

    /// A flat waveform line or a small logo on black: the area must stay large enough for sensible tiles,
    /// which also have to cover frames that are lit everywhere.
    #[test]
    fn a_tiny_lit_area_still_gets_useful_tiles() {
        let limits = (2_600_000, 1_100_000);
        for (w, h) in [(1920usize, 1080usize), (1080, 1920), (320, 180), (640, 40), (64, 64)] {
            for lit in [Area { x: 0, y: h / 2, w, h: 2 }, Area { x: w / 2, y: h / 2, w: 4, h: 4 }, Area { x: w - 2, y: h - 2, w: 2, h: 2 }, Area { x: 0, y: 0, w: 1, h }] {
                let Some(a) = area_worth_cropping(&[None, Some(lit)], w, h, limits) else { continue };
                assert!(a.x % 2 == 0 && a.y % 2 == 0 && a.x + a.w <= w && a.y + a.h <= h, "{a:?}");
                assert!(a.x <= lit.x && a.y <= lit.y && a.x + a.w >= lit.x + lit.w && a.y + a.h >= lit.y + lit.h, "{lit:?} {a:?}");
                let plan = TilePlan::new(a.w, a.h, limits.0, limits.1);
                let full = TilePlan { x: Axis::covering(w, plan.x.tile), y: Axis::covering(h, plan.y.tile) };
                assert!(full.work() <= TilePlan::new(w, h, limits.0, limits.1).work() * 2, "{w}x{h} {lit:?} {full}");
            }
        }
        let film = Area { x: 0, y: 138, w: 1920, h: 804 };
        assert_eq!(area_worth_cropping(&[Some(film)], 1920, 1080, limits), Some(Area { x: 0, y: 130, w: 1920, h: 820 }));
        assert_eq!(area_worth_cropping(&[None, None], 1920, 1080, limits), None);
        for tile in [16, 32, 48, 64] { assert!(!Axis::covering(1080, tile).spans.is_empty()); }
    }

    #[test]
    fn covering_uses_the_given_tile() {
        for (size, tile) in [(1440, 768), (2560, 896), (300, 768), (1080, 1104), (4320, 64)] {
            let a = Axis::covering(size, tile);
            assert_eq!(a.tile, tile);
            let mut at = 0;
            for &(start, from, to) in &a.spans {
                assert_eq!(from, at);
                assert!(from == 0 || from - start >= OVERLAP - 1, "{a:?}");
                assert!(to == a.len || start + tile - to >= OVERLAP - 1, "{a:?}");
                at = to;
            }
            assert_eq!(at, a.len);
        }
    }

    #[test]
    fn halved_shuffle_averages_each_2x2_block() {
        // One value per channel: 48 channels, 4x4 sub-pixels per colour.
        let t = TensorData { shape: vec![48, 1, 1, 1], data: (0..48).map(|v| (v * v) as f32).collect() };
        let half = halve_shuffle(&t);
        assert_eq!(half.shape, [12, 1, 1, 1]);
        for rgb in 0..3 { for y in 0..2 { for x in 0..2 {
            let sum: f32 = [(0, 0), (0, 1), (1, 0), (1, 1)].iter()
                .map(|(dy, dx)| t.data[rgb * 16 + (y * 2 + dy) * 4 + x * 2 + dx]).sum();
            assert_eq!(half.data[rgb * 4 + y * 2 + x], sum / 4.0);
        } } }
    }

    /// Weights from the app folder, or from AMARA_TEST_MODELS for the models it does not have.
    fn test_graph(mid: &str) -> Result<Vec<u8>, String> {
        let file = require_model_file(mid).or_else(|_| {
            let name = match mid { "up_span2" => "spanx2_ch48.pth", "up_x2plus" => "RealESRGAN_x2plus.pth", _ => return Err(format!("no {mid}")) };
            Ok(Path::new(&std::env::var("AMARA_TEST_MODELS").map_err(|e| e.to_string())?).join(name))
        })?;
        let p = load_pth(&file)?;
        match mid {
            "up_span2" => build_span_onnx(&p),
            "up_general" => build_srvgg_onnx(&p, 32, 2),
            "up_anime_video" => build_srvgg_onnx(&p, 16, 2),
            "up_x4plus" => build_rrdb_onnx(&p, 23, 2),
            "up_anime_6b" => build_rrdb_onnx(&p, 6, 2),
            _ => build_rrdb_onnx(&p, 23, 1),
        }
    }

    #[test]
    #[ignore = "requires local weights and ORT"]
    fn compare_native_models() {
        let dll = require_ort_dll().unwrap();
        let (w, h) = (320usize, 180usize);
        let src: Vec<u8> = (0..h).flat_map(|y| (0..w).flat_map(move |x| {
            let cell = if x > 240 { 4 } else { 12 };
            let v = if x < 160 { 100 } else if (x/cell+y/cell)%2 == 0 { 210 } else { 40 };
            [v,v,v]
        })).collect();
        let reference = image::open("../ui/assets/themes/moon.webp").unwrap().crop_imm(960, 900, 640, 360).to_rgb8();
        let input = crate::imaging::fast_resize_rgb(&reference, 320, 180, true);
        let cancel = AtomicBool::new(false);
        for mid in ["up_span2", "up_general", "up_x2plus"] {
            let open = |limits, video| Upscaler::new(HeldSession::lock(&dll).unwrap(), &format!("test:{mid}"), true, || test_graph(mid), w, h, 2, limits, video, None).unwrap();
            let mut up = open(tile_limits(mid, true), false);
            let out = up.frame(&src, &cancel, |_,_|{}).unwrap();
            let sample = |x| out[(108*w*2+x)*3];
            println!("{mid} {} gray={} checker={}/{}", up.device, sample(80usize), sample(396), sample(420));
            assert_eq!(out.len(), w*h*12);
            assert!(sample(80).abs_diff(100) < 20);
            assert!(sample(396).abs_diff(sample(420)) > 80);
            let whole = up.frame(&input, &cancel, |_,_|{}).unwrap();
            drop(up);
            let mut up = open((0, 16_384), true);
            assert!(up.plan.count() > 3);
            let tiled = up.frame(&input, &cancel, |_,_|{}).unwrap();
            let mae = |a: &[u8], b: &[u8]| a.iter().zip(b).map(|(x,y)| x.abs_diff(*y) as f64).sum::<f64>() / a.len() as f64;
            let (seam, err) = (mae(&whole, &tiled), mae(&whole, &reference));
            println!("{mid} moon MAE={err:.3} tiled delta={seam:.3}");
            assert!(seam < 2.0 && err < 20.0);

            // An unchanged frame costs nothing, a changed corner costs its own tiles, and neither differs
            // from computing the frame from scratch.
            let count = up.plan.count();
            assert_eq!((up.ran, up.reused), (count, 0));
            assert_eq!(up.frame(&input, &cancel, |_,_|{}).unwrap(), tiled);
            assert_eq!((up.ran, up.reused), (count, count));
            let mut edited = input.to_vec();
            for v in &mut edited[..30] { *v = 255 - *v; }
            let reused = up.frame(&edited, &cancel, |_,_|{}).unwrap();
            assert!(up.ran > count && up.reused > count, "{} {}", up.ran, up.reused);
            up.prev = None;
            assert_eq!(up.frame(&edited, &cancel, |_,_|{}).unwrap(), reused);

            // Bars stay black, the picture between them stays the same, a bright bar is upscaled again.
            drop(up);
            let mut barred = input.to_vec();
            let area = Area { x: 0, y: 24, w, h: 132 };
            for (i, px) in barred.chunks_exact_mut(3).enumerate() {
                if i / w < area.y || i / w >= area.y + area.h { px.fill((i % 4) as u8); }
            }
            let run = |frames: &[&[u8]], inside| {
                let mut up = Upscaler::new(HeldSession::lock(&dll).unwrap(), &format!("test:{mid}"), true, || test_graph(mid), w, h, 2, (0, 16_384), true, inside).unwrap();
                let work = up.plan.work();
                let out: Vec<_> = frames.iter().map(|f| up.frame(f, &cancel, |_,_|{}).unwrap()).collect();
                (out, work)
            };
            let mut bright = barred.clone();
            bright[(170 * w + 100) * 3] = 255;
            let (fast, few) = run(&[&barred, &bright], Some(area));
            let (slow, many) = run(&[&barred, &bright], None);
            assert!(few * 100 < many * 95, "{few} {many}");
            let core = |v: &[u8]| v[(area.y + 8) * 2 * w * 2 * 3..(area.y + area.h - 8) * 2 * w * 2 * 3].to_vec();
            println!("{mid} between bars delta={:.3}, bright bar delta={:.3}", mae(&core(&fast[0]), &core(&slow[0])), mae(&fast[1], &slow[1]));
            assert!(mae(&core(&fast[0]), &core(&slow[0])) < 1.5 && mae(&fast[1], &slow[1]) < 1.5);
            for (x, px) in fast[0][w * 2 * 3 * 11..][..w * 2 * 3].chunks_exact(3).enumerate() {
                assert_eq!(px, &barred[(5 * w + x / 2) * 3..][..3]);
            }

            // Memory pressure: smaller tiles in a new session, same picture.
            let mut up = open((1_000_000, 160_000), true);
            let before = up.plan.clone();
            assert!(up.shrink());
            assert!(up.plan.x.tile * up.plan.y.tile < before.x.tile * before.y.tile);
            assert!(mae(&whole, &up.frame(&input, &cancel, |_,_|{}).unwrap()) < 2.0);
        }
    }

    /// Whole frames through the real loop: AMARA_BENCH_MODEL=up_general, AMARA_BENCH_SIZE=2560x1440.
    /// Run in release, with no other GPU load.
    #[test]
    #[ignore = "GPU benchmark, requires local weights and ORT"]
    fn bench_frames() {
        let env = |name: &str, or: &str| std::env::var(name).unwrap_or(or.into());
        let dll = require_ort_dll().unwrap();
        let size = env("AMARA_BENCH_SIZE", "2560x1440");
        let (w, h) = size.split_once('x').map(|(w, h)| (w.parse::<usize>().unwrap(), h.parse::<usize>().unwrap())).unwrap();
        for mid in env("AMARA_BENCH_MODEL", "up_general,up_span2").split(',') {
            let t = Instant::now();
            let mut up = Upscaler::new(HeldSession::lock(&dll).unwrap(), &format!("bench:{mid}"), true, || test_graph(mid), w, h, 2, tile_limits(mid, true), true, None).unwrap();
            let load = t.elapsed().as_millis();
            let cancel = AtomicBool::new(false);
            let mut ms = Vec::new();
            for i in 0..6usize {
                let src: Vec<u8> = (0..w * h * 3).map(|v| ((v + i) * 2_654_435_761 >> 13) as u8).collect();
                let t = Instant::now();
                let out = up.frame(&src, &cancel, |_,_|{}).unwrap();
                ms.push(t.elapsed().as_secs_f64() * 1000.0);
                assert_eq!(out.len(), w * h * 12);
            }
            let first = ms.remove(0);
            ms.sort_by(f64::total_cmp);
            println!("{mid} {w}x{h} {} · {} · load={load}ms first={first:.0}ms median={:.0}ms vram={}MB",
                up.device, up.plan, ms[2], crate::hwmon::sample_hw().gpu_vram_used_mb);
        }
    }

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
