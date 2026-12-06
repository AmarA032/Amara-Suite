/**
 * Tauri 2 IPC Bridge (`withGlobalTauri: true`).
 * Includes a lightweight read-only preview fallback ONLY when opened outside Tauri
 * (e.g., headless browser visual comparison audit).
 */

const tauri = () => window.__TAURI__ || null;

export const isTauri = () => Boolean(tauri()?.core?.invoke);

export async function invoke(cmd, args = {}) {
  const api = tauri();
  if (api?.core?.invoke) {
    return api.core.invoke(cmd, args);
  }
  return mockInvoke(cmd, args);
}

export async function listen(eventName, handler) {
  const api = tauri();
  if (api?.event?.listen) {
    return api.event.listen(eventName, (ev) => handler(ev.payload));
  }
  return () => {};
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

export async function pickFolder({ title = "Pick a folder" } = {}) {
  const api = tauri();
  if (api?.dialog?.open) {
    const res = await api.dialog.open({ multiple: false, directory: true, title });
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

// --- Browser-only visual preview fallback (loads real root locales/*.json if served from repo root) ---
const MOCK_THEMES = [
  { id: "graphite", dark: true, bg: "#18191c", side: "#141518", surface: "#1f2125", surface2: "#272a2f", border: "#353940", text: "#ebe9e4", muted: "#9d9a94", accent: "#d8394e", accent2: "#a9bccf", on_accent: "#ffffff", glow: ["#2c3036", "#35232a", "#212b35"] },
  { id: "crimson", dark: true, bg: "#060203", side: "#0c0405", surface: "#150709", surface2: "#1f0b10", border: "#3a141d", text: "#f6ecee", muted: "#9c8086", accent: "#e0193f", accent2: "#ff5c77", on_accent: "#ffffff", glow: ["#7a0c22", "#b0102f", "#2a0409"] },
  { id: "bordo", dark: true, bg: "#080305", side: "#0e0508", surface: "#1a0910", surface2: "#260f18", border: "#45182a", text: "#f6ebe4", muted: "#a8928a", accent: "#a8173a", accent2: "#e6b35a", on_accent: "#ffffff", glow: ["#5e0f26", "#7c1a33", "#5a3a10"] },
  { id: "amara_dark", dark: true, bg: "#08080f", side: "#0f0f18", surface: "#15151f", surface2: "#1e1e2c", border: "#2b2b40", text: "#ecebf5", muted: "#8b8aa3", accent: "#7556f0", accent2: "#9cc0ff", on_accent: "#ffffff", glow: ["#4c1d95", "#1e3a8a", "#2e1065"] },
  { id: "ocean", dark: true, bg: "#040c14", side: "#081420", surface: "#0d1b29", surface2: "#142637", border: "#21405a", text: "#e6f4ff", muted: "#7fa4c0", accent: "#0ea5e9", accent2: "#5eead4", on_accent: "#021721", glow: ["#075985", "#115e59", "#1e3a8a"] },
  { id: "cobalt", dark: true, bg: "#04050a", side: "#07080f", surface: "#0d0f18", surface2: "#141725", border: "#252a40", text: "#eef1fb", muted: "#8a91ad", accent: "#4766ff", accent2: "#c9d3ea", on_accent: "#ffffff", glow: ["#1a2a9e", "#0b1240", "#3a3f5c"] },
  { id: "porcelain", dark: false, bg: "#f3f1ee", side: "#ebe8e4", surface: "#ffffff", surface2: "#f2f0ed", border: "#d9d4cd", text: "#141212", muted: "#6f6a66", accent: "#b3122f", accent2: "#141212", on_accent: "#ffffff", glow: ["#f6d5db", "#e7e2dc", "#fbe9d7"] },
  { id: "uwu", dark: false, bg: "#fff0f6", side: "#ffe3ee", surface: "#ffffff", surface2: "#ffeef5", border: "#f5c3d7", text: "#4a2340", muted: "#8c5f80", accent: "#ff5fa2", accent2: "#a86bff", on_accent: "#4a2340", glow: ["#ffbcd9", "#e2cfff", "#ffd9e8"] },
];
const MOCK_UFUK = { id: "ufuk", dark: true, bg: "#000000", side: "#050506", surface: "#111113", surface2: "#1a1a1d", border: "#2a2a2e", text: "#f5f5f7", muted: "#8e8e93", accent: "#f5f5f7", accent2: "#a1a1a6", on_accent: "#000000", glow: [] };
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
  ufuk_shape: "sphere",
  glass_box: true,
  calm: false,
  animations: true,
  output_dir: "",
  ffmpeg_path: "",
  open_folder_after: false,
  tool_use: {},
};

async function fetchMockLocale(code) {
  const lang = MOCK_LANGS.find((l) => l.code === code) ? code : "en";
  const load = async (c) => {
    try {
      const r = await fetch(`/locales/${c}.json`);
      return r.ok ? await r.json() : {};
    } catch {
      return {};
    }
  };
  const en = await load("en");
  const ov = lang === "en" ? {} : await load(lang);
  return {
    lang,
    rtl: lang === "ar",
    strings: { ...en, ...ov },
    available: MOCK_LANGS,
  };
}

async function mockInvoke(cmd, args) {
  if (cmd === "get_bootstrap") {
    return {
      version: "4.0.0-alpha.1",
      boot_ms: 4,
      platform: "windows",
      data_dir: "C:\\Users\\Demo\\AppData\\Roaming\\AmaraSuite",
      desktop_dir: "C:\\Users\\Demo\\Desktop",
      settings: { ...mockSettings },
      themes: MOCK_THEMES,
      ufuk_theme: MOCK_UFUK,
      locale: await fetchMockLocale(mockSettings.language),
      history: [],
    };
  }
  if (cmd === "get_locale") return fetchMockLocale(args.lang || "en");
  if (cmd === "save_settings") {
    Object.assign(mockSettings, args.patch || {});
    return { ...mockSettings };
  }
  if (cmd === "get_ffmpeg_status") {
    return {
      found: true,
      path: "C:\\ProgramData\\AmaraSuite\\ffmpeg\\ffmpeg.exe",
      version: "ffmpeg version 8.0.1-essentials_build-www.gyan.dev",
      hw_encoder: "h264_nvenc",
      hw_label: "NVIDIA NVENC",
      nvenc_driver_warning: false,
      pinned_url: "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip",
    };
  }
  if (cmd === "validate_url") {
    return /^https?:\/\/\S+\.\S+/.test((args.raw || "").trim());
  }
  if (cmd === "get_history") return [];
  return null;
}
