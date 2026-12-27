/**
 * Tauri 2 IPC Bridge (`withGlobalTauri: true`) + multi-file / save dialogs + asset URL conversion.
 */

const tauri = () => window.__TAURI__ || null;

export const isTauri = () => Boolean(tauri()?.core?.invoke);

export function fileToUrl(pathStr) {
  const api = tauri();
  if (api?.core?.convertFileSrc && pathStr) {
    return api.core.convertFileSrc(pathStr);
  }
  return "";
}

/** Zero-copy AVX2 downscaled image preview URL via Rust `amara://` custom protocol. */
export function thumbUrl(pathStr, maxSide = 640) {
  if (!pathStr) return "";
  if (isTauri()) {
    const q = `p=${encodeURIComponent(pathStr)}&max=${Math.max(64, Math.min(2048, maxSide | 0))}`;
    const isWin = /Windows/i.test(navigator.userAgent || "");
    return isWin ? `http://amara.localhost/thumb?${q}` : `amara://localhost/thumb?${q}`;
  }
  return "";
}

/** Convert Tauri binary `ipc::Response` (ArrayBuffer / Uint8Array / number[]) into `Uint8Array`. */
export function asBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array(0);
}

export async function invoke(cmd, args = {}) {
  const api = tauri();
  if (api?.core?.invoke) {
    return api.core.invoke(cmd, args);
  }
  return mockInvoke(cmd, args);
}

const mockListeners = new Map();

export async function listen(eventName, handler) {
  const api = tauri();
  if (api?.event?.listen) {
    return api.event.listen(eventName, (ev) => handler(ev.payload));
  }
  if (!mockListeners.has(eventName)) mockListeners.set(eventName, new Set());
  mockListeners.get(eventName).add(handler);
  return () => mockListeners.get(eventName)?.delete(handler);
}

function emitMock(eventName, payload) {
  const set = mockListeners.get(eventName);
  if (set) set.forEach((fn) => { try { fn(payload); } catch {} });
}

export function windowControls() {
  const api = tauri();
  const win = api?.window?.getCurrentWindow?.();
  return {
    minimize: () => win?.minimize?.(),
    toggleMaximize: () => win?.toggleMaximize?.(),
    close: () => win?.close?.(),
    startDragging: () => win?.startDragging?.(),
    onDragDrop: async (cb) => {
      if (win?.onDragDropEvent) {
        return win.onDragDropEvent((ev) => cb(ev.payload));
      }
      return () => {};
    },
  };
}

export async function pickFile({ title = "Choose a file", filters = [] } = {}) {
  const api = tauri();
  if (api?.dialog?.open) {
    const res = await api.dialog.open({ multiple: false, directory: false, title, filters });
    return typeof res === "string" ? res : null;
  }
  return null;
}

export async function pickFiles({ title = "Choose files", filters = [] } = {}) {
  const api = tauri();
  if (api?.dialog?.open) {
    const res = await api.dialog.open({ multiple: true, directory: false, title, filters });
    if (Array.isArray(res)) return res;
    if (typeof res === "string") return [res];
    return [];
  }
  return [];
}

export async function pickFolder({ title = "Pick a folder" } = {}) {
  const api = tauri();
  if (api?.dialog?.open) {
    const res = await api.dialog.open({ multiple: false, directory: true, title });
    return typeof res === "string" ? res : null;
  }
  return null;
}

export async function saveFileDialog({ title = "Save file", defaultPath = "", filters = [] } = {}) {
  const api = tauri();
  if (api?.dialog?.save) {
    const res = await api.dialog.save({ title, defaultPath, filters });
    return typeof res === "string" ? res : null;
  }
  return null;
}

export async function openExternal(url) {
  const api = tauri();
  if (api?.opener?.openUrl) {
    return api.opener.openUrl(url);
  }
  window.open(url, "_blank", "noopener");
}

export async function copyTextSafe(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    return true;
  } catch {
    return false;
  }
}

// --- Lightweight browser-only visual preview fallback ---
const MOCK_THEMES = [
  { id: "graphite", dark: true, bg: "#18191c", side: "#141518", surface: "#1f2125", surface2: "#272a2f", border: "#353940", text: "#ebe9e4", muted: "#9d9a94", accent: "#d8394e", accent2: "#a9bccf", on_accent: "#ffffff", glow: ["#2c3036", "#35232a", "#212b35"] },
  { id: "crimson", dark: true, bg: "#060203", side: "#0c0405", surface: "#150709", surface2: "#1f0b10", border: "#3a141d", text: "#f6ecee", muted: "#9c8086", accent: "#e0193f", accent2: "#ff5c77", on_accent: "#ffffff", glow: ["#7a0c22", "#b0102f", "#2a0409"] },
  { id: "bordo", dark: true, bg: "#080305", side: "#0e0508", surface: "#1a0910", surface2: "#260f18", border: "#45182a", text: "#f6ebe4", muted: "#a8928a", accent: "#d1234d", accent2: "#e6b35a", on_accent: "#ffffff", glow: ["#5e0f26", "#7c1a33", "#5a3a10"] },
  { id: "amara_dark", dark: true, bg: "#08080f", side: "#0f0f18", surface: "#15151f", surface2: "#1e1e2c", border: "#2b2b40", text: "#ecebf5", muted: "#8b8aa3", accent: "#7556f0", accent2: "#9cc0ff", on_accent: "#ffffff", glow: ["#4c1d95", "#1e3a8a", "#2e1065"] },
  { id: "ocean", dark: true, bg: "#040c14", side: "#081420", surface: "#0d1b29", surface2: "#142637", border: "#21405a", text: "#e6f4ff", muted: "#7fa4c0", accent: "#0ea5e9", accent2: "#5eead4", on_accent: "#021721", glow: ["#075985", "#115e59", "#1e3a8a"] },
  { id: "porcelain", dark: false, bg: "#f3f1ee", side: "#ebe8e4", surface: "#ffffff", surface2: "#f2f0ed", border: "#d9d4cd", text: "#141212", muted: "#6f6a66", accent: "#b3122f", accent2: "#141212", on_accent: "#ffffff", glow: ["#f6d5db", "#e7e2dc", "#fbe9d7"] },
  { id: "uwu", dark: false, bg: "#fff0f6", side: "#ffe3ee", surface: "#ffffff", surface2: "#ffeef5", border: "#f5c3d7", text: "#4a2340", muted: "#8c5f80", accent: "#d12a74", accent2: "#7c3aed", on_accent: "#ffffff", glow: ["#ffbcd9", "#e2cfff", "#ffd9e8"] },
];
const MOCK_UFUK = { id: "ufuk", dark: true, bg: "#000000", side: "#050506", surface: "#111113", surface2: "#1a1a1d", border: "#2a2a2e", text: "#f5f5f7", muted: "#8e8e93", accent: "#f5f5f7", accent2: "#a1a1a6", on_accent: "#000000", glow: [] };
const MOCK_SPECIAL_THEMES = [
  { id: "cloud", dark: false, bg: "#cee3f4", side: "#dcecf8", surface: "#eef6fc", surface2: "#e1f0fa", border: "#adc8dd", text: "#203c54", muted: "#435e76", accent: "#326990", accent2: "#527fa0", on_accent: "#ffffff", glow: [] },
  { id: "earth", dark: true, bg: "#000000", side: "#04060a", surface: "#0d1118", surface2: "#141a24", border: "#222c3c", text: "#f2f6fb", muted: "#8b98ab", accent: "#60a5fa", accent2: "#fbbf64", on_accent: "#030b16", glow: [] },
  { id: "moon", dark: true, bg: "#000000", side: "#050507", surface: "#101114", surface2: "#181a1f", border: "#2a2d35", text: "#f4f6fa", muted: "#9095a0", accent: "#d6deec", accent2: "#8fa1be", on_accent: "#07080b", glow: [] },
];
const MOCK_LANGS = [
  { code: "en", label: "English", rtl: false },
  { code: "tr", label: "Türkçe", rtl: false },
  { code: "de", label: "Deutsch", rtl: false },
  { code: "es", label: "Español", rtl: false },
  { code: "fr", label: "Français", rtl: false },
  { code: "ru", label: "Русский", rtl: false },
  { code: "ar", label: "العربية", rtl: true },
  { code: "ja", label: "日本語", rtl: false },
  { code: "ko", label: "한국어", rtl: false },
  { code: "zh", label: "中文", rtl: false },
];
const mockSettings = {
  language: "en",
  theme: "graphite",
  glass: true,
  ufuk: true,
  special_theme: "ufuk",
  ufuk_shape: "sphere",
  glass_box: true,
  calm: false,
  visualizer: true,
  viz_sensitivity: 70,
  particles: false,
  particle_style: "stars",
  uwu: false,
  animations: true,
  immersive_active_bar: true,
  active_bar_style: "glass",
  moon_halftone: true,
  morph: true,
  morph_ms: 540,
  font_size: 10,
  font_family: "auto",
  smoothness: "quality",
  presets: {},
  ui_sounds: true,
  ui_volume: 8,
  sound_style: "new",
  dl_h264: true,
  output_dir: "",
  ffmpeg_path: "",
  open_folder_after: false,
  close_to_tray: false,
  pomo_work: 25,
  pomo_short: 5,
  pomo_long: 15,
  pomo_goal: 4,
  clicker_hotkey: "f6",
  calc_history: [],
  tool_use: {},
};

async function fetchMockLocale(code) {
  const lang = MOCK_LANGS.find((l) => l.code === code) ? code : "en";
  const load = async (c) => {
    try { const r = await fetch(`/locales/${c}.json`); return r.ok ? await r.json() : {}; }
    catch { return {}; }
  };
  const en = await load("en");
  const ov = lang === "en" ? {} : await load(lang);
  return { lang, rtl: lang === "ar", strings: { ...en, ...ov }, available: MOCK_LANGS };
}

async function mockInvoke(cmd, args) {
  if (cmd === "get_bootstrap") {
    return {
      version: "4.0.3",
      boot_ms: 4,
      platform: "windows",
      data_dir: "C:\\Users\\Demo\\AppData\\Roaming\\AmaraSuite",
      desktop_dir: "C:\\Users\\Demo\\Desktop",
      settings: { ...mockSettings },
      themes: MOCK_THEMES,
      ufuk_theme: MOCK_UFUK,
      special_themes: MOCK_SPECIAL_THEMES,
      locale: await fetchMockLocale(mockSettings.language),
      history: [],
    };
  }
  if (cmd === "get_locale") return fetchMockLocale(args.lang || "en");
  if (cmd === "save_settings") { Object.assign(mockSettings, args.patch || {}); return { ...mockSettings }; }
  if (cmd === "cmd_set_autostart") { mockSettings.autostart = Boolean(args.enabled); return mockSettings.autostart; }
  if (cmd === "cmd_cancel_countdown" || cmd === "cmd_power_action" || cmd === "cmd_notify" || cmd === "cmd_window_ready") return null;
  if (cmd === "cmd_check_update") {
    return {
      available: false,
      current_version: "4.0.3",
      latest_version: "4.0.3",
      notes: "",
      page_url: "https://github.com/AmarA032/Amara-Suite/releases/latest",
      asset_name: "",
      asset_url: "",
      asset_size: 0,
      sha256: "",
      sig_url: "",
      can_self_update: false,
      signed: false,
    };
  }
  if (cmd === "get_ffmpeg_status") {
    return { found: true, path: "C:\\AmaraSuite\\ffmpeg.exe", version: "ffmpeg version 8.0.1", hw_encoder: "h264_nvenc", hw_label: "NVIDIA NVENC", nvenc_driver_warning: false, pinned_url: "" };
  }
  if (cmd === "get_ytdlp_status") {
    return { found: true, path: "C:\\AmaraSuite\\yt-dlp.exe", version: "2026.10.26", download_url: "" };
  }
  if (cmd === "cmd_qr_preview") {
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" width="240" height="240"><rect width="29" height="29" fill="${args.req?.bg || "#ffffff"}"/><rect x="3" y="3" width="7" height="7" fill="${args.req?.fg || "#000000"}"/><rect x="19" y="3" width="7" height="7" fill="${args.req?.fg || "#000000"}"/><rect x="3" y="19" width="7" height="7" fill="${args.req?.fg || "#000000"}"/><rect x="13" y="13" width="4" height="4" fill="${args.req?.fg || "#000000"}"/></svg>`,
      modules: 29,
      chars: (args.req?.content || "").length,
    };
  }
  if (cmd === "get_ai_inventory") {
    return {
      rife_found: true,
      rife_models: ["rife-v4.6", "rife-v4"],
      whisper_cuda: true,
      whisper_cpu: true,
      deepfilter_found: true,
      onnx_bridge: true,
      models: [
        { id: "deepfilter", tool: "enhance", label: "DeepFilterNet 3 (48 kHz voice cleanup CLI)", size_bytes: 26912256, installed: true },
        { id: "reverb", tool: "enhance", label: "UVR De-Reverb HQ", size_bytes: 66780123, installed: false },
        { id: "whisper_base", tool: "subtitles", label: "Whisper Base (fast)", size_bytes: 147951465, installed: true },
        { id: "whisper_small", tool: "subtitles", label: "Whisper Small Q5 (balanced)", size_bytes: 190085487, installed: true },
        { id: "whisper_medium", tool: "subtitles", label: "Whisper Medium Q5 (accurate)", size_bytes: 539212467, installed: false },
        { id: "whisper_turbo", tool: "subtitles", label: "Whisper Large-v3 Turbo Q5", size_bytes: 574041195, installed: false },
        { id: "up_general", tool: "upscale", label: "Real-ESRGAN General x4v3", size_bytes: 4885111, installed: true },
        { id: "up_x4plus", tool: "upscale", label: "Real-ESRGAN x4plus (photo)", size_bytes: 67040989, installed: false },
        { id: "vocals", tool: "vocals", label: "UVR Kim Vocal 2 (vocals)", size_bytes: 66759214, installed: true },
        { id: "instrumental", tool: "vocals", label: "UVR Inst HQ 3 (instrumental)", size_bytes: 66759214, installed: true },
        { id: "drums", tool: "vocals", label: "KUIELab Drums stem", size_bytes: 29703204, installed: false },
        { id: "bass", tool: "vocals", label: "KUIELab Bass stem", size_bytes: 29703204, installed: false },
        { id: "isnet", tool: "bgremove", label: "IS-Net General", size_bytes: 178594000, installed: true },
        { id: "birefnet", tool: "bgremove", label: "BiRefNet Lite", size_bytes: 218000000, installed: false },
        { id: "modnet", tool: "bgremove", label: "MODNet (portraits)", size_bytes: 25900000, installed: true },
        { id: "rvm", tool: "bgremove", label: "RVM MobileNetV3 (video matting)", size_bytes: 15025000, installed: true },
        { id: "lama", tool: "erase", label: "LaMa Inpainting (Magic Eraser)", size_bytes: 207000000, installed: true },
      ],
    };
  }
  if (cmd === "set_taskbar_progress") return null;
  if (cmd === "clicker_status") return { running: false, count: 0, countdown: 0, hotkey: mockSettings.clicker_hotkey };
  if (cmd === "validate_url") return /^https?:\/\/\S+\.\S+/.test((args.raw || "").trim());
  if (cmd === "clear_history") return null;
  if (cmd === "get_history") return [];
  if (cmd === "cmd_preview_encode") {
    const o = args.opts || {};
    const cont = o.container || "mp4";
    const vc = o.vcodec === "hevc" ? "hevc_nvenc" : o.vcodec === "copy" ? "copy" : o.vcodec === "prores" ? "prores_ks" : "h264_nvenc";
    return {
      command: `ffmpeg -i "${args.path || "input.mp4"}" -c:v ${vc} -cq ${o.crf ?? 23} -c:a ${o.acodec || "aac"} -b:a ${o.abitrate || 192}k -movflags +faststart output.${cont}`,
      encoder_label: vc,
      notes: [],
    };
  }
  if (cmd === "cmd_dedupe_scan") {
    return {
      scanned_files: 1248,
      hashed_files: 6,
      images_fingerprinted: 412,
      elapsed_ms: 84,
      threads: 16,
      total_wasted_bytes: 14200000,
      exact_groups: [
        {
          kind: "exact",
          signature: "a4f9c012e8b10477",
          similarity_pct: 100,
          wasted_bytes: 14200000,
          files: [
            { path: "C:\\Demo\\clip_final.mp4", name: "clip_final.mp4", rel_dir: "", size: 14200000, modified: 1700000000, is_image: false, width: 0, height: 0 },
            { path: "C:\\Demo\\backup\\clip_final_copy.mp4", name: "clip_final_copy.mp4", rel_dir: "backup", size: 14200000, modified: 1700001000, is_image: false, width: 0, height: 0 },
          ],
        },
      ],
      similar_groups: !args.req.include_similar ? [] : [
        {
          kind: "similar",
          signature: "8f3c1e9a4b207d11",
          similarity_pct: 94,
          wasted_bytes: 4220000,
          files: [
            { path: "C:\\Demo\\sunset_4k.png", name: "sunset_4k.png", rel_dir: "", size: 8450000, modified: 1700000000, is_image: true, width: 3840, height: 2160 },
            { path: "C:\\Demo\\whatsapp\\sunset_wa.jpg", name: "sunset_wa.jpg", rel_dir: "whatsapp", size: 4220000, modified: 1700002000, is_image: true, width: 1600, height: 900 },
          ],
        },
      ],
    };
  }
  if (cmd === "cmd_trash_files") return { moved: (args.copies || []).length, failed: 0, freed_bytes: 14200000 };
  if (cmd === "cmd_inspect_exif") {
    return {
      path: args.path, name: String(args.path || "").split(/[\\/]/).pop(), format: "JPEG", size_bytes: 4280000,
      has_exif: true, has_gps: true, has_xmp: true, has_icc: true, removable_bytes: 38420,
      chunks: ["EXIF APP1 (32040 B)", "XMP (6380 B)"],
      tags: [
        { key: "GPS Location", value: "41.00820, 28.97840 (N/E)", sensitive: true },
        { key: "Camera Model", value: "Demo Camera Pro", sensitive: true },
        { key: "Date Taken", value: "2026:12:06 14:22:10", sensitive: true },
      ],
    };
  }
  if (cmd === "cmd_strip_exif") return { ok_count: (args.req?.paths || []).length, fail_count: 0, saved_bytes: 38420, last_output: "C:\\Demo\\photo_clean.jpg", elapsed_ms: 9, items: [] };
  if (cmd === "cmd_parse_cube_lut") return { title: "Demo LUT", size: 2, path: args.path, data: [0,0,0,1,0,0,0,1,0,1,1,0,0,0,1,1,0,1,0,1,1,1,1,1] };
  if (cmd === "cmd_export_cube_lut") return args.outPath || "grade.cube";
  if (cmd === "cmd_analyze_audio") {
    const n = args.buckets || 200;
    const peaks = Array.from({ length: n }, (_, i) => {
      const env = Math.sin((i / n) * Math.PI);
      return Number((0.15 + 0.8 * env * (0.45 + 0.55 * Math.abs(Math.sin(i * 0.42)))).toFixed(3));
    });
    return {
      engine: "Rust Symphonia",
      sample_rate: 48000,
      channels: 2,
      duration_sec: 142.4,
      elapsed_ms: 28,
      lufs_integrated: -13.6,
      lufs_short_max: -9.8,
      lra: 6.2,
      true_peak_dbtp: -0.7,
      sample_peak_dbfs: -0.9,
      youtube_gain_db: -0.4,
      spotify_gain_db: -2.4,
      bpm: 124,
      bpm_confidence: 0.78,
      key: "A minor",
      camelot: "8A",
      key_confidence: 0.81,
      peaks,
    };
  }
  if (cmd === "cmd_waveform") {
    const n = args.buckets || 240;
    return Array.from({ length: n }, (_, i) => Number((0.18 + 0.75 * Math.abs(Math.sin(i * 0.27))).toFixed(3)));
  }
  if (cmd === "cmd_set_audio_tap") {
    return null;
  }
  if (cmd === "cmd_delete_all_models") {
    return 128_000_000;
  }
  if (cmd === "cmd_remove_rife") {
    return true;
  }
  if (cmd === "cmd_caption_fonts") {
    return ["Montserrat Black", "Montserrat ExtraBold", "Montserrat Bold", "Amara Display Bold", "Impact", "Arial Black"];
  }
  if (cmd === "cmd_preview_caption" || cmd === "cmd_grab_frame") {
    return "data:image/svg+xml;utf8," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="405" height="720"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#1b2436"/><stop offset="100%" stop-color="#0e1018"/></linearGradient></defs><rect width="405" height="720" fill="url(#g)"/><text x="202" y="510" text-anchor="middle" font-family="Montserrat,sans-serif" font-weight="900" font-size="34" fill="#FFE14D" stroke="#000" stroke-width="5" paint-order="stroke">PREVIEW</text></svg>`
    );
  }
  if (cmd === "cmd_grab_filmstrip") {
    const n = args.count || 12;
    return Array.from({ length: n }, () =>
      "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="54"><rect width="96" height="54" fill="#1a1d24"/></svg>`)
    );
  }
  if (cmd === "cmd_preview_onnx") {
    const svgA = "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#191c24"/><text x="320" y="188" text-anchor="middle" fill="#8e94a4" font-family="sans-serif" font-size="22">Before</text></svg>`);
    const svgB = "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#21293a"/><text x="320" y="188" text-anchor="middle" fill="#f5f5f7" font-family="sans-serif" font-size="22">After (AI)</text></svg>`);
    return { before_url: svgA, after_url: svgB, width: 640, height: 360 };
  }
  if (cmd === "cmd_check_missing_deps") {
    if (Array.isArray(window.__AMARA_MOCK_MISSING__)) {
      return window.__AMARA_MOCK_MISSING__.map((x) => ({ ...x }));
    }
    return [];
  }
  if (cmd === "cmd_install_component") {
    const id = args.componentId || "component";
    const jobId = args.jobId || "mock_inst";
    for (const p of [18, 52, 86, 100]) {
      emitMock("install-progress", {
        job_id: jobId,
        id,
        pct: p,
        got_bytes: Math.round((p / 100) * 68_157_440),
        total_bytes: 68_157_440,
        speed: p < 100 ? "18.4 MB/s" : "",
        stage: p < 90 ? `Downloading ${id}…` : p < 100 ? "Verifying…" : "Installed",
      });
      await new Promise((r) => setTimeout(r, 90));
    }
    if (Array.isArray(window.__AMARA_MOCK_MISSING__)) {
      window.__AMARA_MOCK_MISSING__ = window.__AMARA_MOCK_MISSING__.filter((x) => x.id !== id);
    }
    return `C:\\Users\\Demo\\AppData\\Roaming\\AmaraSuite\\${id}`;
  }
  if (cmd === "cmd_hw_stats") {
    return {
      cpu_pct: 8.4,
      cpu_threads: 16,
      ram_used_mb: 12800,
      ram_total_mb: 49152,
      ram_pct: 26.0,
      gpu_available: true,
      gpu_name: "GTX 1080 Ti",
      gpu_pct: 6,
      gpu_temp_c: 42,
      gpu_vram_used_mb: 1640,
      gpu_vram_total_mb: 11264,
      gpu_nvenc_pct: 0,
      gpu_power_w: 38.5,
    };
  }
  return null;
}
