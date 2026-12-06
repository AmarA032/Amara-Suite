/**
 * Shared state, page registry, formatters, live job runner, task tracker,
 * and exact 1:1 v3.0.0 shared UI builders (PageHeader + PresetButton,
 * optical-glass DropZone + live demo slot, 2px left-accent FileChip,
 * left-aligned liquid-glass Toggle rows, sleek chevron disclosures,
 * and bar-to-card ResultCard + CheckDraw SVG + Burst!).
 */
import { copyTextSafe, fileToUrl, invoke, isTauri, listen, thumbUrl } from "./ipc.js";
import { sounds, spawnBurst } from "./feel.js";
import { playBarToCard } from "./morph.js";

export const CAT_ICONS = {
  video: "clapperboard",
  audio: "music",
  image: "image",
  tools: "wrench",
  fun: "party-popper",
};

export const CATEGORIES = ["video", "audio", "image", "tools", "fun"];

export const VIDEO_EXTS = ["mp4", "mkv", "mov", "avi", "webm", "m4v", "flv", "wmv", "ts", "mts", "3gp"];
export const AUDIO_EXTS = ["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma"];
export const IMG_EXTS = ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico", "tga", "ppm", "avif", "heic"];
export const IMG_EDIT_EXTS = ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"];

export const PAGES = [
  { id: "home", cat: "top", icon: "house", phase: 1, live: true },
  { id: "download", cat: "top", icon: "download", phase: 2, live: true },
  { id: "convert", cat: "video", icon: "repeat-2", phase: 2, live: true },
  { id: "compress", cat: "video", icon: "shrink", phase: 1, live: true },
  { id: "cut", cat: "video", icon: "scissors", phase: 2, live: true },
  { id: "speed", cat: "video", icon: "fast-forward", phase: 2, live: true },
  { id: "vertical", cat: "video", icon: "smartphone", phase: 2, live: true },
  { id: "gif", cat: "video", icon: "film", phase: 2, live: true },
  { id: "interpolate", cat: "video", icon: "gauge", phase: 3, live: true },
  { id: "upscale", cat: "video", icon: "image-upscale", phase: 3, live: true },
  { id: "subtitles", cat: "video", icon: "captions", phase: 3, live: true },
  { id: "normalize", cat: "audio", icon: "audio-lines", phase: 2, live: true },
  { id: "vocals", cat: "audio", icon: "mic-vocal", phase: 3, live: true },
  { id: "enhance", cat: "audio", icon: "sparkles", phase: 3, live: true },
  { id: "images", cat: "image", icon: "image", phase: 2, live: true },
  { id: "lut", cat: "image", icon: "palette", phase: 5, live: true },
  { id: "exif", cat: "image", icon: "scan-eye", phase: 5, live: true },
  { id: "bgremove", cat: "image", icon: "eraser", phase: 3, live: true },
  { id: "erase", cat: "image", icon: "wand-sparkles", phase: 3, live: true },
  { id: "qr", cat: "image", icon: "qr-code", phase: 2, live: true },
  { id: "dedupe", cat: "tools", icon: "copy", phase: 5, live: true },
  { id: "clicker", cat: "tools", icon: "mouse-pointer-click", phase: 2, live: true },
  { id: "pomodoro", cat: "tools", icon: "timer", phase: 2, live: true },
  { id: "calculator", cat: "tools", icon: "calculator", phase: 2, live: true },
  { id: "drive", cat: "tools", icon: "link", phase: 2, live: true },
  { id: "love", cat: "fun", icon: "heart", phase: 4, live: true },
  { id: "coin", cat: "fun", icon: "coins", phase: 4, live: true },
  { id: "random", cat: "fun", icon: "dices", phase: 4, live: true },
  { id: "wheel", cat: "fun", icon: "game-wheel", phase: 4, live: true },
  { id: "mines", cat: "fun", icon: "game-mines", phase: 4, live: true },
  { id: "snake", cat: "fun", icon: "game-snake", phase: 4, live: true },
  { id: "settings", cat: null, icon: "settings", phase: 1, live: true },
];

export function makeJobSlot() {
  return {
    running: false,
    jobId: null,
    pct: 0,
    statusText: "",
    etaText: "",
    state: "idle", // idle | run | ok | err
    result: null,
    error: "",
    logs: [],
    justFinished: false,
  };
}

export const state = {
  bootMs: 0,
  version: "4.0.0-beta.1",
  dataDir: "",
  desktopDir: "",
  settings: {},
  themes: [],
  ufukTheme: null,
  locale: { lang: "en", rtl: false, strings: {}, available: [] },
  history: [],
  ffmpeg: null,
  ytdlp: null,
  activePage: "home",
  openCat: null,
  drawerOpen: false,
  homeFile: null,
  tasks: [],

  // Per-tool persistent state across page switches
  jobs: {
    compress: makeJobSlot(),
    download: makeJobSlot(),
    convert: makeJobSlot(),
    cut: makeJobSlot(),
    speed: makeJobSlot(),
    vertical: makeJobSlot(),
    gif: makeJobSlot(),
    normalize: makeJobSlot(),
    images: makeJobSlot(),
    enhance: makeJobSlot(),
    subtitles: makeJobSlot(),
    interpolate: makeJobSlot(),
    upscale: makeJobSlot(),
    vocals: makeJobSlot(),
    bgremove: makeJobSlot(),
    erase: makeJobSlot(),
    lut: makeJobSlot(),
  },
  compress: { file: null, uiMode: "classic", mode: "balanced", targetMb: 10, encMode: "auto", crf: 26, preset: "medium", audioK: 128 },
  download: { url: "", meta: null, fetching: false, quality: "1080p", h264: true, playlist: false, cookies: "none", advOpen: false },
  convert: { file: null, uiMode: "classic", format: "h264", crf: 23, resolution: 0, fps: 0, abitrate: 192, encMode: "auto", preset: "medium" },
  cut: { file: null, peaks: [], thumbs: [], loadingPeaks: false, segments: [], selectedIdx: 0, playhead: 0, volume: 0.85, muted: false, lossless: false, mute: false, fade: false, undoStack: [], redoStack: [] },
  speed: { file: null, speed: 2, direction: "forward", loops: 1, keepPitch: true, mute: false },
  vertical: { file: null, mode: "auto", pan: 0, height: 1920 },
  gif: { file: null, start: 0, end: 0, fps: 15, width: 480, discord: true, dither: "floyd_steinberg" },
  normalize: { file: null, preset: "youtube" },
  images: { files: [], format: "png", quality: 86, compression: 9, colors: "full", keepExif: false, resizeMode: "none", resizeValue: 100, rotate: 0, flipH: false, flipV: false, grayscale: false, bgColor: "#ffffff" },
  qr: { kind: "link", link: "", text: "", ssid: "", pass: "", sec: "WPA", hidden: false, fg: "#000000", colorName: "black", bg: "#ffffff", ecc: "M", sizePx: 512, svg: "", modules: 0, chars: 0 },
  clicker: { kind: "mouse", button: "left", key: "space", cpsMin: 7.0, cpsMax: 9.5, jitterMs: 40, delay3s: true, limit: 0, hotkey: "f6", running: false, count: 0, countdown: 0 },
  pomo: { phase: "work", running: false, leftSec: 25 * 60, totalSec: 25 * 60, doneCount: 0, timerId: 0, soundMode: "default" },
  calc: { expr: "", value: "0", justEvaluated: false },
  drive: { input: "", output: "", status: "" },
  palette: { open: false, query: "", idx: 0, results: [] },
};

export const hooks = {
  ufuk: null,
  particles: null,
  renderPage: () => {},
  renderDrawer: () => {},
  navigate: () => {},
  patchSettings: async () => {},
};

const V4_I18N = {
  en: {
    "nav.dedupe": "Duplicate Finder",
    "page.dedupe.title": "Duplicate & Similar Finder",
    "page.dedupe.sub": "Find exact copies with BLAKE3 and visually similar photos via 64-bit dHash — safely moves selected copies to the Recycle Bin.",
    "nav.exif": "EXIF & Privacy",
    "page.exif.title": "EXIF & Privacy Cleaner",
    "page.exif.sub": "Inspect and remove GPS location, camera model, dates and metadata losslessly with zero re-encoding.",
    "nav.lut": "Color & 3D LUT",
    "page.lut.title": "Color & 3D LUT Studio",
    "page.lut.sub": "Live WebGL2 cinema grading with before/after split, .cube LUT import/export, 16-thread photo & NVENC video export.",
    "audio.analyzing": "Analyzing waveform · LUFS · BPM · Key…",
    "dep.title.one": "Download required component?",
    "dep.title.many": "Download required components?",
    "dep.sub": "Nothing is downloaded automatically. Only the files needed by this tool are extracted.",
    "dep.kind.tool": "Tool",
    "dep.kind.runtime": "Runtime",
    "dep.kind.model": "AI model",
    "dep.optional": "Optional",
    "dep.total": "Total download",
    "dep.folder": "Save location",
    "dep.source": "Source",
    "dep.download_btn": "Download ({size})",
    "dep.downloading": "Downloading…",
    "dep.retry": "Retry",
    "dep.skip_continue": "Skip & continue",
    "dep.cancel": "Cancel",
    "dep.cancelled": "Download cancelled.",
    "dep.done_toast": "Installed and ready.",
    "dep.already_ok": "Already installed on this PC.",
    "dep.ff_btn": "Download FFmpeg (~65 MB)",
    "dep.rife_btn": "Download RIFE (~22 MB)",
    "dep.yt_btn": "Download yt-dlp (~17 MB)",
    "dep.cuda_btn": "Add NVIDIA GPU (~280 MB)",
    "dep.note_ask": "Not downloaded yet ({size}). You will be asked before anything downloads.",
    "dep.remove_confirm": "Delete cached AI models? You'll be asked before downloading them again.",
  },
  tr: {
    "nav.dedupe": "Kopya Bulucu",
    "page.dedupe.title": "Kopya & Benzer Bulucu",
    "page.dedupe.sub": "BLAKE3 ile birebir kopyaları, 64-bit dHash ile görsel benzer fotoğrafları bulur; seçilenleri güvenle Geri Dönüşüm Kutusu'na taşır.",
    "nav.exif": "EXIF & Gizlilik",
    "page.exif.title": "EXIF & Gizlilik Temizleyici",
    "page.exif.sub": "Fotoğrafları yeniden sıkıştırmadan GPS konumu, kamera modeli, tarih ve gizli üstverileri kayıpsız temizler.",
    "nav.lut": "Renk & 3D LUT",
    "page.lut.title": "Renk & 3D LUT Stüdyosu",
    "page.lut.sub": "Canlı WebGL2 sinematik renk derecelendirme, öncesi/sonrası sürgüsü, .cube içe/dışa aktarma ve foto/video çıktı.",
    "audio.analyzing": "Dalga formu · LUFS · BPM · Ton analiz ediliyor…",
    "dep.title.one": "Gerekli bileşen indirilsin mi?",
    "dep.title.many": "Gerekli bileşenler indirilsin mi?",
    "dep.sub": "Otomatik indirme kapalıdır — onayınız olmadan hiçbir şey indirilmez. Yalnızca gerekli dosyalar çıkarılır.",
    "dep.kind.tool": "Araç",
    "dep.kind.runtime": "Motor",
    "dep.kind.model": "AI modeli",
    "dep.optional": "İsteğe bağlı",
    "dep.total": "Toplam indirme",
    "dep.folder": "Kayıt klasörü",
    "dep.source": "Kaynak",
    "dep.download_btn": "İndir ({size})",
    "dep.downloading": "İndiriliyor…",
    "dep.retry": "Tekrar dene",
    "dep.skip_continue": "Atla ve devam et",
    "dep.cancel": "Vazgeç",
    "dep.cancelled": "İndirme iptal edildi.",
    "dep.done_toast": "Kurulum tamamlandı, devam ediliyor.",
    "dep.already_ok": "Bu bilgisayarda zaten kurulu.",
    "dep.ff_btn": "FFmpeg 8.0.1 İndir (~65 MB)",
    "dep.rife_btn": "RIFE İndir (~22 MB)",
    "dep.yt_btn": "yt-dlp İndir (~17 MB)",
    "dep.cuda_btn": "NVIDIA GPU Ekle (~280 MB)",
    "dep.note_ask": "Henüz indirilmedi ({size}). Kullanırken indirmeden önce onay istenir.",
    "dep.remove_confirm": "İndirili AI modelleri silinsin mi? Tekrar kullanacağınızda indirmeden önce onay istenir.",
  },
  de: {
    "nav.dedupe": "Duplikat-Finder",
    "page.dedupe.title": "Duplikat- & Ähnlichkeitssuche",
    "page.dedupe.sub": "Exakte Kopien per BLAKE3 und ähnliche Fotos per 64-Bit-dHash finden — sicher in den Papierkorb verschieben.",
    "nav.exif": "EXIF & Datenschutz",
    "page.exif.title": "EXIF- & Datenschutz-Reiniger",
    "page.exif.sub": "GPS, Kamera und Metadaten verlustfrei ohne Neukodierung anzeigen und entfernen.",
    "nav.lut": "Farbe & 3D LUT",
    "page.lut.title": "Farb- & 3D-LUT-Studio",
    "page.lut.sub": "Live-WebGL2-Farbkorrektur mit Vorher/Nachher-Regler sowie .cube-Import und -Export.",
  },
  es: {
    "nav.dedupe": "Buscar duplicados",
    "page.dedupe.title": "Duplicados y fotos similares",
    "page.dedupe.sub": "Detecta copias exactas con BLAKE3 y fotos parecidas con dHash — envía a la Papelera con seguridad.",
    "nav.exif": "EXIF y privacidad",
    "page.exif.title": "Limpiador EXIF sin pérdida",
    "page.exif.sub": "Inspecciona y elimina GPS, cámara y metadatos sin recomprimir la imagen.",
    "nav.lut": "Color y 3D LUT",
    "page.lut.title": "Estudio de Color y 3D LUT",
    "page.lut.sub": "Etalonaje WebGL2 en vivo con comparador antes/después e importación/exportación .cube.",
  },
  fr: {
    "nav.dedupe": "Doublons",
    "page.dedupe.title": "Doublons et photos similaires",
    "page.dedupe.sub": "Trouve les copies exactes (BLAKE3) et photos proches (dHash) — envoi sûr vers la Corbeille.",
    "nav.exif": "EXIF & vie privée",
    "page.exif.title": "Nettoyeur EXIF sans perte",
    "page.exif.sub": "Inspecte et supprime GPS, appareil photo et métadonnées sans ré-encoder.",
    "nav.lut": "Couleur & 3D LUT",
    "page.lut.title": "Studio Couleur & 3D LUT",
    "page.lut.sub": "Étalonnage WebGL2 en direct avec comparateur avant/après et import/export .cube.",
  },
  ru: {
    "nav.dedupe": "Дубликаты",
    "page.dedupe.title": "Поиск дубликатов и похожих фото",
    "page.dedupe.sub": "Точные копии через BLAKE3 и похожие фото через dHash — безопасное удаление в Корзину.",
    "nav.exif": "EXIF и приватность",
    "page.exif.title": "Очистка EXIF без потерь",
    "page.exif.sub": "Просмотр и удаление GPS, камеры и метаданных без перекодирования.",
    "nav.lut": "Цвет и 3D LUT",
    "page.lut.title": "Студия цвета и 3D LUT",
    "page.lut.sub": "Живая цветокоррекция WebGL2 до/после, импорт и экспорт .cube.",
  },
  pt: {
    "nav.dedupe": "Duplicados",
    "page.dedupe.title": "Duplicados e fotos parecidas",
    "page.dedupe.sub": "Encontra cópias exatas com BLAKE3 e fotos similares com dHash — envia com segurança à Lixeira.",
    "nav.exif": "EXIF e privacidade",
    "page.exif.title": "Limpador EXIF sem perdas",
    "page.exif.sub": "Inspeciona e remove GPS, câmera e metadados sem recodificar.",
    "nav.lut": "Cor e 3D LUT",
    "page.lut.title": "Estúdio de Cor e 3D LUT",
    "page.lut.sub": "Color grading WebGL2 ao vivo com antes/depois e importação/exportação .cube.",
  },
  ar: {
    "nav.dedupe": "الملفات المكررة",
    "page.dedupe.title": "كاشف المكرر والصور المتشابهة",
    "page.dedupe.sub": "اكتشف النسخ المطابقة عبر BLAKE3 والصور المتشابهة عبر dHash ونقلها بأمان إلى سلة المحذوفات.",
    "nav.exif": "EXIF والخصوصية",
    "page.exif.title": "منظف بيانات EXIF بدون فقدان",
    "page.exif.sub": "اعرض واحذف موقع GPS ومعلومات الكاميرا والبيانات الوصفية دون إعادة ضغط الصورة.",
    "nav.lut": "الألوان و 3D LUT",
    "page.lut.title": "استوديو الألوان و 3D LUT",
    "page.lut.sub": "تلوين سينمائي فوري بـ WebGL2 مع مقارنة قبل/بعد واستيراد وتصدير ملفات .cube.",
  },
  ja: {
    "nav.dedupe": "重複検索",
    "page.dedupe.title": "重複・類似メディア検索",
    "page.dedupe.sub": "BLAKE3で完全一致、64bit dHashで類似画像を高速検出し安全にごみ箱へ移動します。",
    "nav.exif": "EXIF・プライバシー",
    "page.exif.title": "無劣化EXIFクリーナー",
    "page.exif.sub": "再圧縮なしでGPS位置情報・カメラ情報・メタデータを確認して削除します。",
    "nav.lut": "カラー & 3D LUT",
    "page.lut.title": "カラー & 3D LUT スタジオ",
    "page.lut.sub": "WebGL2リアルタイムグレーディング、前後比較スライダー、.cube入出力に対応。",
  },
  zh: {
    "nav.dedupe": "重复文件查找",
    "page.dedupe.title": "重复与相似媒体查找",
    "page.dedupe.sub": "使用 BLAKE3 查找完全重复文件，64 位 dHash 识别相似照片，安全移入回收站。",
    "nav.exif": "EXIF 与隐私",
    "page.exif.title": "无损 EXIF 隐私清理",
    "page.exif.sub": "无需重新编码即可查看并清除 GPS 定位、相机型号与隐藏元数据。",
    "nav.lut": "调色与 3D LUT",
    "page.lut.title": "调色与 3D LUT 工作室",
    "page.lut.sub": "实时 WebGL2 电影级调色、前后对比滑块以及 .cube 导入导出。",
  },
};

function lookupV4(key) {
  const lang = state.locale?.lang || "en";
  return V4_I18N[lang]?.[key] ?? V4_I18N.en[key];
}

export function t(key, vars = {}) {
  let s = state.locale.strings[key] ?? lookupV4(key) ?? key;
  for (const [k, v] of Object.entries(vars)) {
    s = s.replaceAll(`{${k}}`, String(v));
  }
  return s;
}

export function tOr(key, fallback, vars = {}) {
  if (key in state.locale.strings || lookupV4(key) !== undefined) return t(key, vars);
  let s = fallback;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

export function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function iconSpan(name, cls = "") {
  const safe = esc(name);
  return `<span class="svg-icon ${cls}" style="-webkit-mask-image:url('assets/icons/${safe}.svg');mask-image:url('assets/icons/${safe}.svg')"></span>`;
}

export function fmtBytes(b) {
  const n = Number(b || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function fmtDurPrecise(sec) {
  const v = Math.max(0, Number(sec || 0));
  const m = Math.floor(v / 60);
  const s = v - m * 60;
  return `${String(m).padStart(2, "0")}:${s < 10 ? "0" : ""}${s.toFixed(2)}`;
}

export function fmtMediaLine(info) {
  if (!info) return "";
  const parts = [];
  if (info.size_bytes) parts.push(fmtBytes(info.size_bytes));
  if (info.width && info.height) parts.push(`${info.width}×${info.height}`);
  if (info.fps > 0.1) parts.push(`${info.fps >= 10 ? Math.round(info.fps) : info.fps.toFixed(1)} fps`);
  if (info.duration > 0.05) parts.push(fmtDur(info.duration));
  if (info.vcodec) parts.push(info.vcodec);
  else if (info.ext) parts.push(String(info.ext).toUpperCase().replace(".", ""));
  if (info.hdr) parts.push("HDR");
  return parts.join(" · ");
}

export function pageWrapClass(extra = "") {
  return `page-wrap ${extra}`.trim();
}

export function primaryLabel(text) {
  const clean = String(text || "").replace(/\s*→\s*$/u, "").trim();
  return state.settings.uwu ? `${clean} ♡` : clean;
}

/* --------------------------------------------------------------------------
   Exact 1:1 v3.0.0 Shared UI Component Builders
   -------------------------------------------------------------------------- */

/** PageHeader with optional right-aligned `Saved settings v` PresetButton (`amara/widgets/presets.py`). */
export function pageHeaderHtml(pid, { presets = false } = {}) {
  const presetBtn = presets
    ? `
      <div class="preset-btn-wrap" data-morph="action">
        <button type="button" class="btn-outline preset-btn" id="preset-btn-${pid}">
          ${iconSpan("save", "sm")}
          <span>${esc(tOr("preset.btn", "Saved settings"))}</span>
          ${iconSpan("chevron-down", "xs muted-ic")}
        </button>
        <div class="preset-menu" id="preset-menu-${pid}" hidden></div>
      </div>`
    : "";
  return `
    <header class="page-header ${presets ? "has-action" : ""}">
      <div class="page-header-text">
        <h1 class="page-title" data-morph="title">${esc(t(`page.${pid}.title`))}</h1>
        <p class="page-sub" data-morph="sub">${esc(t(`page.${pid}.sub`))} </p>
      </div>
      ${presetBtn}
    </header>`;
}

export function bindPresetMenu(ws, pid, getSnapshot, applySnapshot) {
  const btn = document.getElementById(`preset-btn-${pid}`);
  const menu = document.getElementById(`preset-menu-${pid}`);
  if (!btn || !menu) return;

  const renderMenu = () => {
    const all = state.settings.presets || {};
    const list = all[pid] || {};
    const names = Object.keys(list);
    menu.innerHTML = `
      <div class="preset-save-row">
        <input type="text" class="preset-name-in" id="preset-in-${pid}" placeholder="${esc(tOr("preset.name_ph", "Preset name…"))}" />
        <button type="button" class="btn-ghost" id="preset-save-${pid}" style="font-size:0.8519rem;color:var(--text)">${esc(tOr("preset.save", "Save"))}</button>
      </div>
      ${
        names.length
          ? `<div class="preset-sep"></div>` +
            names
              .map(
                (nm) => `
              <div class="preset-item-row">
                <button type="button" class="preset-load-btn" data-pload="${esc(nm)}">${esc(nm)}</button>
                <button type="button" class="icon-btn xs" data-pdel="${esc(nm)}" aria-label="Delete">${iconSpan("x", "xs")}</button>
              </div>`
              )
              .join("")
          : `<div class="muted-text" style="font-size:0.8519rem;padding:8px 10px">${esc(tOr("preset.empty", "No saved settings yet"))}</div>`
      }`;

    document.getElementById(`preset-save-${pid}`)?.addEventListener("click", async () => {
      const inp = document.getElementById(`preset-in-${pid}`);
      const nm = (inp?.value || "").trim();
      if (!nm) return;
      const next = { ...(state.settings.presets || {}) };
      next[pid] = { ...(next[pid] || {}), [nm]: getSnapshot() };
      state.settings = await invoke("save_settings", { patch: { presets: next } });
      sounds.click();
      showToast(`${tOr("preset.saved", "Saved")}: ${nm}`);
      menu.hidden = true;
    });
    document.getElementById(`preset-in-${pid}`)?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") document.getElementById(`preset-save-${pid}`)?.click();
    });
    menu.querySelectorAll("[data-pload]").forEach((b) => {
      b.addEventListener("click", () => {
        const snap = (state.settings.presets?.[pid] || {})[b.dataset.pload];
        if (snap) {
          applySnapshot(snap);
          sounds.click();
          showToast(b.dataset.pload);
          menu.hidden = true;
          hooks.renderPage();
        }
      });
    });
    menu.querySelectorAll("[data-pdel]").forEach((b) => {
      b.addEventListener("click", async (e) => {
        e.stopPropagation();
        const next = { ...(state.settings.presets || {}) };
        const copy = { ...(next[pid] || {}) };
        delete copy[b.dataset.pdel];
        next[pid] = copy;
        state.settings = await invoke("save_settings", { patch: { presets: next } });
        renderMenu();
      });
    });
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    sounds.click();
    const willOpen = menu.hidden;
    menu.hidden = !willOpen;
    if (willOpen) {
      renderMenu();
      requestAnimationFrame(() => document.getElementById(`preset-in-${pid}`)?.focus());
    }
  });

  const closeOutside = (e) => {
    if (!menu.isConnected) { document.removeEventListener("click", closeOutside); return; }
    if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) menu.hidden = true;
  };
  document.addEventListener("click", closeOutside);
  void ws;
}

/**
 * Exact 1:1 v3 DropZone:
 *  - Empty: optical glass box (`is-glass-drop` -> synced to `ufuk.setGlassTarget`!) with optional left live canvas demo.
 *  - Loaded (`slim: true`): compact dashed 44px swap bar matching `05_cut_trim.webp` & `09_magic_eraser.webp`.
 */
export function dropZoneHtml({
  id,
  demo = "",
  multiple = false,
  exts = "MP4, MKV, MOV, WEBM, AVI +14",
  pickFolderId = "",
  slim = false,
}) {
  if (slim) {
    return `
      <div class="drop-zone compact" id="${esc(id)}" data-morph="drop" tabindex="0" role="button">
        <span>${esc(tOr("drop.swap", "Drop another file here or click to swap"))}</span>
      </div>`;
  }
  const title = multiple
    ? tOr("drop.files_here", "Drop files here")
    : tOr("drop.file_here", "Drop a file here");
  const orClick = tOr("drop.or_click", "or click");
  const folderBtn = pickFolderId
    ? `<button type="button" class="drop-folder-link" id="${esc(pickFolderId)}">${esc(tOr("drop.pick_folder", "Pick a folder"))}</button>`
    : "";

  return `
    <div class="drop-zone is-glass-drop ${demo ? "has-demo" : "is-centered"}" id="${esc(id)}" data-morph="drop" data-glass-box="1" tabindex="0" role="button">
      ${demo ? `<canvas class="drop-demo-cv" data-demo="${esc(demo)}" data-w="222" data-h="116" aria-hidden="true"></canvas>` : ""}
      <div class="drop-copy">
        <span class="drop-title">${esc(title)}</span>
        <span class="drop-sub-row"><span>${esc(orClick)}</span>${folderBtn}</span>
        <span class="drop-exts">${esc(exts)}</span>
      </div>
    </div>`;
}

/** Exact editorial `FileChip` with 2px left accent bar + right `×` icon (no grey box!). */
export function fileChipHtml(info, clearId, disabled = false) {
  return `
    <div class="file-chip" data-morph="chip">
      <div style="min-width:0">
        <span class="file-chip-name">${esc(info.name)}</span>
        <span class="file-chip-meta">${esc(fmtMediaLine(info))}</span>
      </div>
      <button type="button" class="icon-btn chip-close" id="${esc(clearId)}" ${disabled ? "disabled" : ""} aria-label="${esc(t("common.clear"))}">
        ${iconSpan("x", "sm")}
      </button>
    </div>`;
}

/** Exact LEFT-aligned v3 Toggle switch row (`[●  ] Label`). */
export function toggleRowHtml(id, labelText, checked, { extraStyle = "" } = {}) {
  return `
    <label class="v3-toggle-row" ${extraStyle ? `style="${extraStyle}"` : ""}>
      <button type="button" class="switch" id="${esc(id)}" role="switch" aria-checked="${Boolean(checked)}"></button>
      <span class="v3-toggle-label">${esc(labelText)}</span>
    </label>`;
}

/** Sleek `Advanced v` disclosure without browser triangle (matches every v3 screenshot!). */
export function advDetailsHtml(labelText, innerHtml, opts = {}) {
  const open = typeof opts === "boolean" ? opts : Boolean(opts?.open);
  const cls = typeof opts === "object" && opts?.cls ? opts.cls : "v3-details";
  return `
    <details class="${cls} adv-details" ${open ? "open" : ""}>
      <summary><span>${esc(labelText)}</span>${iconSpan("chevron-down", "xs det-chev")}</summary>
      <div class="v3-details-body">${innerHtml}</div>
    </details>`;
}

/** Self-drawing CheckDraw SVG (`amara/widgets/rise.py`). */
export function checkDrawSvg(animate = true) {
  return `
    <svg class="check-draw ${animate ? "is-anim" : ""}" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle class="cd-fill" cx="12" cy="12" r="10" />
      <circle class="cd-ring" cx="12" cy="12" r="10" pathLength="100" />
      <path class="cd-tick" d="M7.2 12.4 L10.6 15.8 L17.0 8.9" pathLength="100" />
    </svg>`;
}

let toastTimer = 0;
export function showToast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

export function anyJobRunning() {
  return Object.values(state.jobs).some((j) => j.running);
}

export function updateTaskIndicator() {
  const running = Object.values(state.jobs).filter((j) => j.running);
  const active = running.length > 0;
  hooks.ufuk?.setJobActive(active);
  document.getElementById("btn-tasks")?.classList.toggle("has-active", active);
  if (active) {
    const avg = Math.round(running.reduce((a, j) => a + j.pct, 0) / running.length);
    invoke("set_taskbar_progress", { pct: avg, mode: "normal" }).catch(() => {});
  } else {
    invoke("set_taskbar_progress", { pct: null, mode: "none" }).catch(() => {});
  }
  hooks.renderDrawer();
}

export function fmtLogTime() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function scrubHomePath(text) {
  return String(text || "")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "~")
    .replace(/\/home\/[^/\s"']+/g, "~")
    .replace(/\/Users\/[^/\s"']+/g, "~");
}

/** Exact v3 `LogPanel.append()`: `[HH:MM:SS] <msg>`, 600-line cap, live auto-scroll. */
export function appendJobLog(toolId, rawMsg) {
  const slot = state.jobs[toolId];
  if (!slot) return;
  const text = String(rawMsg ?? "").replace(/\r?\n$/, "");
  if (!text.trim()) return;
  const lines = text.split(/\r?\n/);
  const stamp = fmtLogTime();
  for (const ln of lines) {
    const clean = ln.trimEnd();
    if (!clean) continue;
    const formatted = /^\[\d{2}:\d{2}:\d{2}\]/.test(clean) ? clean : `[${stamp}] ${clean}`;
    slot.logs.push(formatted);
    if (slot.logs.length > 600) slot.logs.shift();
  }
  const box = document.getElementById(`plog-${toolId}`);
  if (box) {
    box.textContent = slot.logs.join("\n");
    box.scrollTop = box.scrollHeight;
  }
  const cnt = document.getElementById(`plog-cnt-${toolId}`);
  if (cnt) cnt.textContent = slot.logs.length > 0 ? ` (${slot.logs.length})` : "";
}

/** Match v3 `pages/base.py`: record dropped/loaded file(s) right into the tool's task log. */
export function logFileLoaded(toolId, infoOrNames) {
  if (!state.jobs[toolId] || !infoOrNames) return;
  if (Array.isArray(infoOrNames)) {
    if (!infoOrNames.length) return;
    if (infoOrNames.length === 1) {
      const n = typeof infoOrNames[0] === "string" ? infoOrNames[0] : infoOrNames[0]?.name;
      if (n) appendJobLog(toolId, tOr("files.loaded", `File loaded: ${n}`).replace("{name}", n));
    } else {
      const msg = tOr("files.count", `${infoOrNames.length} files loaded`).replace("{n}", String(infoOrNames.length));
      appendJobLog(toolId, msg);
    }
    return;
  }
  const n = typeof infoOrNames === "string" ? infoOrNames : infoOrNames?.name;
  if (!n) return;
  const dims = infoOrNames?.width && infoOrNames?.height ? ` · ${infoOrNames.width}×${infoOrNames.height}` : "";
  const dur = infoOrNames?.duration > 0 ? ` · ${fmtDur(infoOrNames.duration)}` : "";
  const sz = infoOrNames?.size_bytes > 0 ? ` · ${fmtBytes(infoOrNames.size_bytes)}` : "";
  const base = t("files.loaded", { name: n });
  const label = base === "files.loaded" ? `File loaded: ${n}` : base;
  appendJobLog(toolId, `${label}${dims}${dur}${sz}`);
}

export async function executeToolJob(toolId, title, command, buildPayload) {
  const slot = state.jobs[toolId];
  if (slot.running) return;
  const jid = `${toolId}_${Date.now()}`;
  slot.running = true;
  slot.jobId = jid;
  slot.state = "run";
  slot.pct = 2;
  slot.result = null;
  slot.error = "";
  slot.justFinished = false;
  slot.statusText = t("job.started");
  slot.etaText = "";
  appendJobLog(toolId, `${t("job.started")}${title ? ` (${title})` : ""}`);

  const taskRec = { jobId: jid, tool: toolId, title, pct: 2, status: "running", outputPath: "", summary: "" };
  state.tasks.unshift(taskRec);
  if (state.tasks.length > 20) state.tasks.pop();

  sounds.click();
  updateTaskIndicator();
  if (state.activePage === toolId) hooks.renderPage();

  try {
    const res = await invoke(command, buildPayload(jid));
    slot.running = false;
    slot.state = "ok";
    slot.pct = 100;
    slot.result = res;
    slot.justFinished = true;
    slot.statusText = t("job.done_title", { name: t(`nav.${toolId}`) });
    slot.etaText = res?.elapsed_sec != null ? t("job.took", { s: res.elapsed_sec.toFixed(1) }) : "";

    taskRec.pct = 100;
    taskRec.status = "done";
    taskRec.outputPath = res?.output_path || res?.last_output || "";
    taskRec.summary = res?.summary || (res?.ok_count != null ? `${res.ok_count} ok` : slot.etaText);

    state.history = (await invoke("get_history")) || state.history;
    sounds.success();
    hooks.ufuk?.triggerFlare();
    hooks.ufuk?.triggerWave(window.innerWidth * 0.62, window.innerHeight * 0.56);

    let toastMsg = "";
    if (res?.output_name && res?.after_bytes != null) {
      toastMsg = t("job.saved", { name: res.output_name, size: fmtBytes(res.after_bytes) });
      showToast(toastMsg);
    } else if (res?.ok_count != null) {
      toastMsg = t("img.done", { ok: res.ok_count, fail: res.fail_count || 0 });
      showToast(toastMsg);
    }
    const doneDetail = [toastMsg || taskRec.summary || title, res?.encoder_used || "", slot.etaText].filter(Boolean).join(" · ");
    appendJobLog(toolId, `✓ ${doneDetail}`);
    if (state.settings.system_notify !== false && (!document.hasFocus() || document.hidden)) {
      invoke("cmd_notify", {
        title: t("job.done_title", { name: t(`nav.${toolId}`) }),
        body: toastMsg || taskRec.summary || title,
      }).catch(() => {});
    }
    const openPath = res?.output_path || res?.last_output;
    if (state.settings.open_folder_after && openPath) {
      invoke("cmd_reveal_file", { path: openPath }).catch(() => {});
    }
    const stillRunning = Object.values(state.jobs).some((j) => j.running);
    if (!stillRunning) hooks.onAllJobsIdle?.(true);
  } catch (err) {
    slot.running = false;
    const msg = String(err);
    if (msg.includes("CANCELLED")) {
      slot.state = "idle";
      slot.statusText = t("job.cancelled");
      appendJobLog(toolId, `✕ ${t("job.cancelled")}`);
      taskRec.status = "cancelled";
      showToast(t("job.cancelled"));
    } else {
      slot.state = "err";
      slot.error = msg;
      slot.statusText = t("job.fail_title", { name: t(`nav.${toolId}`) });
      appendJobLog(toolId, `✕ ${msg}`);
      taskRec.status = "error";
      taskRec.summary = msg.slice(0, 80);
      sounds.error();
    }
  }

  updateTaskIndicator();
  if (state.activePage === toolId) hooks.renderPage();
}

export function renderJobFooterHtml(toolId) {
  const slot = state.jobs[toolId];
  const prog =
    slot.state !== "idle"
      ? `
      <div class="progress-wrap">
        <div class="progress-track" id="ptrack-${toolId}">
          <div class="progress-fill ${slot.state === "run" ? "is-shimmer" : ""} ${slot.state === "ok" ? "ok" : slot.state === "err" ? "err" : ""}" id="pfill-${toolId}" style="width:${slot.pct.toFixed(1)}%"></div>
        </div>
        <div class="progress-meta">
          <span id="pstatus-${toolId}">${esc(slot.statusText)}</span>
          <span class="mono" id="peta-${toolId}">${esc(slot.etaText)}</span>
        </div>
      </div>`
      : "";

  let resHtml = "";
  if (slot.result) {
    const r = slot.result;
    const anim = slot.justFinished && state.settings.animations !== false;
    if (r.output_path) {
      const hero =
        r.saved_pct != null
          ? t("comp.result", { before: fmtBytes(r.before_bytes), after: fmtBytes(r.after_bytes), pct: Math.round(r.saved_pct) })
          : `${r.output_name} (${fmtBytes(r.after_bytes)})`;
      const subParts = [r.summary || r.encoder_used || "", r.elapsed_sec != null ? t("job.took", { s: r.elapsed_sec.toFixed(1) }) : ""].filter(Boolean);
      const canCmp = !["interpolate", "convert", "cut", "enhance", "vocals", "normalize", "subtitles", "download", "exif", "dedupe"].includes(toolId);
      const outExt = (r.output_path.split(".").pop() || "").toLowerCase();
      const isMediaCmp = canCmp && [...IMG_EXTS, ...VIDEO_EXTS].includes(outExt);
      resHtml = `
        <div class="result-card" id="rescard-${toolId}">
          <div class="result-card-left">
            ${checkDrawSvg(anim)}
            <div>
              <p class="result-hero">${esc(hero)}</p>
              <p class="result-sub">${esc(subParts.join(" · "))}</p>
            </div>
          </div>
          <div class="row-inline" style="gap:8px;flex:0 0 auto">
            ${isMediaCmp ? `<button type="button" class="btn-ghost" id="rescmp-btn-${toolId}" data-res-out="${esc(r.output_path)}">${iconSpan("scan-eye", "sm")}<span>${esc(tOr("common.preview", "Preview"))}</span></button>` : ""}
            <button type="button" class="btn-outline" data-reveal-out="${esc(r.output_path)}">${iconSpan("folder-open", "sm")}<span>${esc(t("job.show"))}</span></button>
          </div>
        </div>
        ${isMediaCmp ? `<div id="rescmp-slot-${toolId}" hidden style="margin-top:10px"></div>` : ""}`;
    } else if (r.ok_count != null) {
      resHtml = `
        <div class="result-card" id="rescard-${toolId}">
          <div class="result-card-left">
            ${checkDrawSvg(anim)}
            <div>
              <p class="result-hero">${esc(t("img.done", { ok: r.ok_count, fail: r.fail_count }))}</p>
              <p class="result-sub">${esc(fmtBytes(r.before_total))} → ${esc(fmtBytes(r.after_total))} · ${esc(t("job.took", { s: r.elapsed_sec.toFixed(1) }))}</p>
            </div>
          </div>
          ${r.last_output ? `<button type="button" class="btn-outline" data-reveal-out="${esc(r.last_output)}">${iconSpan("folder-open", "sm")}<span>${esc(t("job.show"))}</span></button>` : ""}
        </div>`;
    }
  }

  const errHtml = slot.error
    ? `<div class="job-err-row" style="margin-top:12px">
         <p class="status-err" style="margin:0;font-size:0.9259rem;white-space:pre-wrap;flex:1">${esc(slot.error)}</p>
         <button type="button" class="btn-ghost" id="copy-err-${toolId}" style="font-size:0.8519rem;flex:0 0 auto">${iconSpan("copy", "xs")}<span>${esc(tOr("job.copy_error", "Copy error details"))}</span></button>
       </div>`
    : "";
  const countSuffix = slot.logs.length > 0 ? ` (${slot.logs.length})` : "";
  const logHtml = `
    <details class="v3-details log-details" id="logdet-${toolId}" ${slot.logs.length > 1 && slot.state === "err" ? "open" : ""}>
      <summary><span>${esc(t("log.title"))}<span id="plog-cnt-${toolId}">${countSuffix}</span></span>${iconSpan("chevron-down", "xs det-chev")}</summary>
      <pre class="log-box" id="plog-${toolId}">${esc(slot.logs.join("\n") || tOr("log.empty", "No activity yet."))}</pre>
    </details>`;

  return `${prog}${resHtml}${errHtml}${logHtml}`;
}

export function bindJobFooter(ws, toolId) {
  const slot = state.jobs[toolId];
  if (slot?.justFinished) {
    slot.justFinished = false;
    const animOn = state.settings.animations !== false;
    const track = document.getElementById(`ptrack-${toolId}`);
    const card = document.getElementById(`rescard-${toolId}`);
    if (track && animOn) spawnBurst(track);
    if (card && animOn) playBarToCard(track, card, true);
  }
  ws.querySelectorAll("[data-reveal-out]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sounds.click();
      invoke("cmd_reveal_file", { path: btn.dataset.revealOut }).catch((e) => showToast(String(e)));
    });
  });
  const resCmpBtn = document.getElementById(`rescmp-btn-${toolId}`);
  const resCmpSlot = document.getElementById(`rescmp-slot-${toolId}`);
  if (resCmpBtn && resCmpSlot) {
    resCmpBtn.addEventListener("click", async () => {
      sounds.click();
      if (!resCmpSlot.hidden) { resCmpSlot.hidden = true; return; }
      const outPath = resCmpBtn.dataset.resOut || "";
      const outExt = (outPath.split(".").pop() || "").toLowerCase();
      const srcFile =
        state[toolId]?.file ||
        state.ai?.[toolId]?.file ||
        null;
      const srcPath = srcFile?.path || "";
      resCmpSlot.hidden = false;
      resCmpSlot.innerHTML = `<div class="card" style="padding:14px"><span class="muted-text" style="font-size:0.86rem">${esc(tOr("cmp.rendering", "Rendering preview…"))}</span></div>`;
      try {
        const { compareViewHtml, bindCompareView } = await import("./compare.js");
        const isImgOut = IMG_EXTS.includes(outExt);
        const beforeUrl = srcPath
          ? (IMG_EXTS.includes((srcPath.split(".").pop() || "").toLowerCase())
              ? (isTauri() ? (thumbUrl(srcPath, 1400) || fileToUrl(srcPath)) : "")
              : await invoke("cmd_grab_frame", { path: srcPath, timeSec: Math.max(0, (srcFile?.duration || 2) * 0.25), maxW: 960 }).catch(() => ""))
          : "";
        const afterUrl = isImgOut
          ? (isTauri() ? (outExt === "png" || outExt === "webp" || outExt === "gif" ? fileToUrl(outPath) : (thumbUrl(outPath, 1400) || fileToUrl(outPath))) : "")
          : await invoke("cmd_grab_frame", { path: outPath, timeSec: Math.max(0, (srcFile?.duration || 2) * 0.25), maxW: 960 }).catch(() => "");
        if (outExt === "gif" && isTauri()) {
          resCmpSlot.innerHTML = `<div class="card adv-panel-enter" style="padding:14px;text-align:center"><img src="${esc(fileToUrl(outPath))}" alt="GIF preview" style="max-width:100%;max-height:340px;border-radius:10px" /></div>`;
        } else {
          resCmpSlot.innerHTML = `<div class="card adv-panel-enter" style="padding:14px">${compareViewHtml(`rcmp-${toolId}`, { beforeUrl, afterUrl, height: 320, checker: toolId === "bgremove" })}</div>`;
          bindCompareView(resCmpSlot, `rcmp-${toolId}`);
        }
      } catch (e) {
        resCmpSlot.innerHTML = `<p class="muted-text" style="font-size:0.84rem">${esc(String(e))}</p>`;
      }
    });
  }
  const logBox = document.getElementById(`plog-${toolId}`);
  if (logBox) logBox.scrollTop = logBox.scrollHeight;
  document.getElementById(`copy-err-${toolId}`)?.addEventListener("click", async () => {
    const tail = (slot.logs || []).filter((l) => l.trim()).slice(-40).join("\n");
    const report = scrubHomePath(
      `Amara Suite v${state.version} (Rust + Tauri 2)\n` +
      `Tool: ${t(`page.${toolId}.title`)}\n` +
      `Platform: ${navigator.userAgent}\n` +
      `Error: ${slot.error}\n\n` +
      `--- Task log (last 40 lines) ---\n${tail}`
    );
    const ok = await copyTextSafe(report);
    sounds.click();
    showToast(ok ? tOr("common.copied", "Copied!") : "Copy failed");
  });
  document.getElementById(`cancel-${toolId}`)?.addEventListener("click", async () => {
    if (slot.jobId) {
      await invoke("cancel_job", { jobId: slot.jobId });
      appendJobLog(toolId, t("job.cancelled"));
    }
  });
}

/* =========================================================================
   Explicit-Consent Component & AI Model Downloader Modal
   ========================================================================= */
let activeDepPrompt = null;

function fmtDepSize(bytes, approx) {
  return `${approx ? "~" : ""}${fmtBytes(bytes || 0)}`;
}

function commonInstallRoot(items) {
  const dirs = [...new Set(items.map((x) => x.install_dir).filter(Boolean))];
  if (!dirs.length) return state.dataDir || "";
  if (dirs.length === 1) return dirs[0];
  return state.dataDir || dirs[0];
}

function localizeFilesNote(item) {
  const isTr = (state.locale?.lang || "en") === "tr";
  if (!isTr) return item.files_note || "";
  return String(item.files_note || "")
    .replace("skips ffplay & docs · max ~97 MB zip", "ffplay ve belgeler atlanır · maks. ~97 MB arşiv")
    .replace("skips ~409 MB legacy models", "~409 MB eski modeller atlanır")
    .replace("SHA-256 verified", "SHA-256 doğrulamalı")
    .replace("+ required DLLs", "+ gerekli DLL'ler")
    .replace("+ CUDA 11.8 runtime DLLs", "+ CUDA 11.8 DLL'leri");
}

function localizeCompDetail(item) {
  const isTr = (state.locale?.lang || "en") === "tr";
  if (!isTr) return item.name;
  if (item.id === "rife") return "RIFE GPU Motoru (Vulkan)";
  if (item.id === "deno") return "Deno 2.9.8 (YouTube JS motoru)";
  if (item.id === "ort") return "ONNX Runtime 1.24 + DirectML";
  return item.name;
}

/**
 * Checks required binaries/runtimes/models via Rust `cmd_check_missing_deps`.
 * If anything is missing, opens an explicit confirmation modal showing exact names,
 * minimal extracted files, download sizes, source host, and destination folder.
 * Never downloads anything unless the user clicks Download.
 *
 * Returns `true` when safe to proceed (all required items installed), `false` if cancelled/failed.
 */
export async function ensureDepsOrPrompt(spec, { toastIfReady = false, forceToast = false } = {}) {
  if (activeDepPrompt) return activeDepPrompt;

  const run = async () => {
    let missing = [];
    try {
      missing = await invoke("cmd_check_missing_deps", { req: spec }) || [];
    } catch (err) {
      showToast(String(err));
      return false;
    }
    if (!missing.length) {
      if (toastIfReady) showToast(t("dep.already_ok"));
      return true;
    }

    const overlay = document.getElementById("dep-overlay");
    if (!overlay) return true;

    const titleEl = document.getElementById("dep-title");
    const subEl = document.getElementById("dep-sub");
    const listEl = document.getElementById("dep-list");
    const metaEl = document.getElementById("dep-meta");
    const progEl = document.getElementById("dep-prog");
    const progLbl = document.getElementById("dep-prog-label");
    const progPct = document.getElementById("dep-prog-pct");
    const progFill = document.getElementById("dep-prog-fill");
    const progStage = document.getElementById("dep-prog-stage");
    const progBytes = document.getElementById("dep-prog-bytes");
    const errEl = document.getElementById("dep-err");
    const btnCancel = document.getElementById("dep-cancel");
    const btnConfirm = document.getElementById("dep-confirm");

    const selected = new Map(missing.map((m) => [m.id, true]));
    const doneIds = new Set();
    let activeId = null;
    let activeJobId = null;
    let busy = false;
    let cancelled = false;
    let unlisten = null;

    const kindLabel = (k) =>
      k === "tool" ? t("dep.kind.tool") : k === "runtime" ? t("dep.kind.runtime") : t("dep.kind.model");
    const kindIcon = (k) =>
      k === "tool" ? "wrench" : k === "runtime" ? "gauge" : "sparkles";

    const chosenPending = () => missing.filter((m) => selected.get(m.id) && !doneIds.has(m.id));
    const calcTotals = () => {
      const items = chosenPending();
      const total = items.reduce((acc, m) => acc + Number(m.size_bytes || 0), 0);
      const approx = items.some((m) => m.approx);
      return { items, total, approx };
    };

    const paint = () => {
      titleEl.textContent = missing.length === 1 ? t("dep.title.one") : t("dep.title.many");
      subEl.textContent = t("dep.sub");

      listEl.innerHTML = missing.map((m) => {
        const isDone = doneIds.has(m.id);
        const isAct = activeId === m.id;
        const isChk = Boolean(selected.get(m.id));
        const rowCls = ["dep-row", isAct ? "is-active" : "", isDone ? "is-done" : "", !isChk ? "is-skipped" : ""].filter(Boolean).join(" ");
        const lead = isDone
          ? iconSpan("check", "xs")
          : m.optional
            ? `<input type="checkbox" data-dep-opt="${esc(m.id)}" ${isChk ? "checked" : ""} ${busy ? "disabled" : ""} />`
            : iconSpan(kindIcon(m.kind), "xs");
        const sizeTxt = isDone ? "✓" : fmtDepSize(m.size_bytes, m.approx);
        return `
          <div class="${rowCls}" data-dep-row="${esc(m.id)}">
            <div class="dep-row-lead">${lead}</div>
            <div class="dep-row-body">
              <div class="dep-row-top">
                <span class="dep-row-name">${esc(localizeCompDetail(m))}</span>
                <span class="dep-tag">${esc(kindLabel(m.kind))}</span>
                ${m.optional ? `<span class="dep-tag">${esc(t("dep.optional"))}</span>` : ""}
              </div>
              <p class="dep-row-files">${esc(localizeFilesNote(m))}</p>
              <p class="dep-row-src">${esc(t("dep.source"))}: ${esc(m.source_host)}</p>
            </div>
            <span class="dep-row-size">${esc(sizeTxt)}</span>
          </div>`;
      }).join("");

      listEl.querySelectorAll("[data-dep-opt]").forEach((cb) => {
        cb.addEventListener("change", () => {
          selected.set(cb.dataset.depOpt, cb.checked);
          paintSummary();
          cb.closest(".dep-row")?.classList.toggle("is-skipped", !cb.checked);
        });
      });

      paintSummary();
    };

    const paintSummary = () => {
      const { items, total, approx } = calcTotals();
      const folder = commonInstallRoot(items.length ? items : missing);
      metaEl.innerHTML = `
        <div class="dep-meta-row">
          <span>${esc(t("dep.total"))}</span>
          <strong class="mono" style="color:var(--text)">${esc(items.length ? fmtDepSize(total, approx) : "0 MB")}</strong>
        </div>
        <div class="dep-meta-row">
          <span>${esc(t("dep.folder"))}</span>
          <span class="dep-meta-path" title="${esc(folder)}">${esc(folder)}</span>
        </div>`;

      btnCancel.textContent = t("dep.cancel");
      if (busy) {
        btnConfirm.disabled = true;
        btnConfirm.textContent = t("dep.downloading");
      } else if (!items.length) {
        btnConfirm.disabled = false;
        btnConfirm.textContent = t("dep.skip_continue");
      } else {
        btnConfirm.disabled = false;
        const sizeLbl = fmtDepSize(total, approx);
        btnConfirm.textContent = errEl.hidden ? t("dep.download_btn", { size: sizeLbl }) : `${t("dep.retry")} (${sizeLbl})`;
      }
    };

    return new Promise((resolve) => {
      const finish = (ok) => {
        overlay.hidden = true;
        document.removeEventListener("keydown", onKey, true);
        overlay.removeEventListener("click", onBackdrop);
        btnCancel.onclick = null;
        btnConfirm.onclick = null;
        if (unlisten) { try { unlisten(); } catch {} unlisten = null; }
        invoke("set_taskbar_progress", { pct: null, mode: "none" }).catch(() => {});
        resolve(ok);
      };

      const doCancel = async () => {
        if (busy) {
          cancelled = true;
          btnCancel.disabled = true;
          if (activeJobId) {
            await invoke("cancel_job", { jobId: activeJobId }).catch(() => {});
          }
          return;
        }
        sounds.click();
        finish(false);
      };

      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          doCancel();
        }
      };
      const onBackdrop = (e) => {
        if (e.target === overlay && !busy) doCancel();
      };

      btnCancel.disabled = false;
      errEl.hidden = true;
      errEl.textContent = "";
      progEl.hidden = true;
      progFill.style.width = "0%";
      progPct.textContent = "0%";
      progStage.textContent = "";
      progBytes.textContent = "";

      paint();
      overlay.hidden = false;
      document.addEventListener("keydown", onKey, true);
      overlay.addEventListener("click", onBackdrop);
      btnCancel.onclick = doCancel;

      btnConfirm.onclick = async () => {
        if (busy) return;
        const queue = chosenPending();
        if (!queue.length) {
          sounds.click();
          finish(true);
          return;
        }
        sounds.click();
        busy = true;
        cancelled = false;
        errEl.hidden = true;
        errEl.textContent = "";
        progEl.hidden = false;
        btnCancel.disabled = false;
        paint();

        const installedIds = [];
        try {
          if (!unlisten) {
            unlisten = await listen("install-progress", (p) => {
              if (!p || p.job_id !== activeJobId) return;
              const pct = Math.max(0, Math.min(100, Number(p.pct || 0)));
              progFill.style.width = `${pct.toFixed(1)}%`;
              progPct.textContent = `${Math.round(pct)}%`;
              if (p.stage) progStage.textContent = p.stage;
              const parts = [];
              if (p.total_bytes > 0) parts.push(`${fmtBytes(p.got_bytes || 0)} / ${fmtBytes(p.total_bytes)}`);
              else if (p.got_bytes > 0) parts.push(fmtBytes(p.got_bytes));
              if (p.speed) parts.push(p.speed);
              progBytes.textContent = parts.join(" · ");
              invoke("set_taskbar_progress", { pct: Math.round(pct), mode: "normal" }).catch(() => {});
            });
          }

          for (let i = 0; i < queue.length; i++) {
            if (cancelled) throw new Error("CANCELLED");
            const item = queue[i];
            activeId = item.id;
            activeJobId = `inst_${item.id}_${Date.now()}`;
            progLbl.textContent = `${i + 1}/${queue.length} · ${localizeCompDetail(item)}`;
            progFill.style.width = "0%";
            progPct.textContent = "0%";
            progStage.textContent = t("dep.downloading");
            progBytes.textContent = fmtDepSize(item.size_bytes, item.approx);
            paint();

            await invoke("cmd_install_component", { jobId: activeJobId, componentId: item.id });
            doneIds.add(item.id);
            installedIds.push(item.id);
            activeId = null;
            activeJobId = null;
            paint();
          }

          // Refresh cached statuses for anything just installed
          if (installedIds.includes("ffmpeg")) {
            state.ffmpeg = await invoke("get_ffmpeg_status", { refresh: true }).catch(() => state.ffmpeg);
          }
          if (installedIds.includes("ytdlp") || installedIds.includes("deno")) {
            state.ytdlp = await invoke("get_ytdlp_status").catch(() => state.ytdlp);
          }
          if (installedIds.some((id) => !["ffmpeg", "ytdlp", "deno"].includes(id))) {
            const inv = await invoke("get_ai_inventory").catch(() => null);
            if (inv && state.ai) state.ai.inv = inv;
          }
          hooks.renderPage();
          sounds.success();
          if (forceToast || installedIds.length > 0) showToast(t("dep.done_toast"));
          finish(true);
        } catch (err) {
          const msg = String(err || "");
          activeId = null;
          activeJobId = null;
          busy = false;
          btnCancel.disabled = false;
          if (cancelled || msg.includes("CANCELLED")) {
            showToast(t("dep.cancelled"));
            finish(false);
            return;
          }
          sounds.error();
          errEl.textContent = msg;
          errEl.hidden = false;
          paint();
        }
      };
    });
  };

  activeDepPrompt = run().finally(() => { activeDepPrompt = null; });
  return activeDepPrompt;
}

if (typeof window !== "undefined") {
  window.__amaraEnsureDeps = ensureDepsOrPrompt;
}
