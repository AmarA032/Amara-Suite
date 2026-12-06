/**
 * Shared state, page registry, formatters, live job runner & task tracker.
 */
import { invoke } from "./ipc.js";
import { sounds } from "./feel.js";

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

// phase: 1/2 = LIVE in v4 right now! 3 = ONNX/Whisper AI, 4 = Mini-games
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
  { id: "bgremove", cat: "image", icon: "eraser", phase: 3, live: true },
  { id: "erase", cat: "image", icon: "wand-sparkles", phase: 3, live: true },
  { id: "qr", cat: "image", icon: "qr-code", phase: 2, live: true },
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
  };
}

export const state = {
  bootMs: 0,
  version: "4.0.0-alpha.2",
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
  tasks: [], // { jobId, tool, title, pct, status, outputPath, elapsed }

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
  },
  compress: { file: null, mode: "balanced", targetMb: 10, encMode: "auto" },
  download: { url: "", meta: null, fetching: false, quality: "best", h264: true, playlist: false, cookies: "none" },
  convert: { file: null, format: "h264", crf: 21, resolution: 0, fps: 0, abitrate: 192, encMode: "auto" },
  cut: { file: null, peaks: [], loadingPeaks: false, segments: [], selectedIdx: 0, playhead: 0, lossless: false, mute: false, fade: false, undoStack: [] },
  speed: { file: null, speed: 1.5, direction: "forward", loops: 1, keepPitch: true, mute: false },
  vertical: { file: null, mode: "center", pan: 0, height: 1920 },
  gif: { file: null, start: 0, end: 0, fps: 15, width: 480, dither: "floyd_steinberg" },
  normalize: { file: null, preset: "podcast" },
  images: { files: [], format: "webp", quality: 86, resizeMode: "none", resizeValue: 100, rotate: 0, flipH: false, flipV: false, grayscale: false, bgColor: "#ffffff" },
  qr: { kind: "link", link: "https://amara032.github.io/Amara-Suite/", text: "", ssid: "", pass: "", sec: "WPA", hidden: false, fg: "#000000", bg: "#ffffff", ecc: "M", sizePx: 512, svg: "", modules: 0, chars: 0 },
  clicker: { kind: "mouse", button: "left", key: "space", cpsMin: 8, cpsMax: 12, jitterMs: 35, delay3s: false, limit: 0, hotkey: "f6", running: false, count: 0, countdown: 0 },
  pomo: { phase: "work", running: false, leftSec: 25 * 60, totalSec: 25 * 60, doneCount: 0, timerId: 0 },
  calc: { expr: "", value: "0", justEvaluated: false },
  drive: { input: "", output: "", status: "" },
  palette: { open: false, query: "", idx: 0, results: [] },
};

// Registered by app.js during boot to avoid circular imports
export const hooks = {
  ufuk: null,
  particles: null,
  renderPage: () => {},
  renderDrawer: () => {},
  navigate: () => {},
  patchSettings: async () => {},
};

export function t(key, vars = {}) {
  let s = state.locale.strings[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    s = s.replaceAll(`{${k}}`, String(v));
  }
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
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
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
  return `${String(m).padStart(2, "0")}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

export function fmtMediaLine(info) {
  if (!info) return "";
  const parts = [];
  if (info.width && info.height) parts.push(`${info.width}×${info.height}`);
  if (info.fps > 0.1) parts.push(`${info.fps >= 10 ? Math.round(info.fps) : info.fps.toFixed(1)} fps`);
  if (info.duration > 0.05) parts.push(fmtDur(info.duration));
  if (info.vcodec) parts.push(info.vcodec);
  if (info.hdr) parts.push("HDR");
  if (info.size_bytes) parts.push(fmtBytes(info.size_bytes));
  return parts.join(" · ");
}

export function pageWrapClass(extra = "") {
  const anim = state.settings.animations !== false;
  const morph = anim && state.settings.morph !== false ? "morph-in" : "";
  return `page-wrap ${morph} ${extra}`.trim();
}

export function primaryLabel(text) {
  return state.settings.uwu ? `${text} ♡` : text;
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

/** Shared async job lifecycle wrapper for all Rust backend tools. */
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
  slot.statusText = t("job.started");
  slot.etaText = "";
  slot.logs = [t("job.started")];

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
    slot.statusText = t("job.done_title", { name: t(`nav.${toolId}`) });
    slot.etaText = res?.elapsed_sec != null ? t("job.took", { s: res.elapsed_sec.toFixed(1) }) : "";

    taskRec.pct = 100;
    taskRec.status = "done";
    taskRec.outputPath = res?.output_path || res?.last_output || "";
    taskRec.summary = res?.summary || (res?.ok_count != null ? `${res.ok_count} ok` : slot.etaText);

    state.history = (await invoke("get_history")) || state.history;
    sounds.success();
    hooks.ufuk?.triggerFlare();

    if (res?.output_name && res?.after_bytes != null) {
      showToast(t("job.saved", { name: res.output_name, size: fmtBytes(res.after_bytes) }));
    } else if (res?.ok_count != null) {
      showToast(t("img.done", { ok: res.ok_count, fail: res.fail_count || 0 }));
    }
    const openPath = res?.output_path || res?.last_output;
    if (state.settings.open_folder_after && openPath) {
      invoke("cmd_reveal_file", { path: openPath }).catch(() => {});
    }
  } catch (err) {
    slot.running = false;
    const msg = String(err);
    if (msg.includes("CANCELLED")) {
      slot.state = "idle";
      slot.statusText = t("job.cancelled");
      taskRec.status = "cancelled";
      showToast(t("job.cancelled"));
    } else {
      slot.state = "err";
      slot.error = msg;
      slot.statusText = t("job.fail_title", { name: t(`nav.${toolId}`) });
      slot.logs.push(`ERROR: ${msg}`);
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
        <div class="progress-track">
          <div class="progress-fill ${slot.state === "ok" ? "ok" : slot.state === "err" ? "err" : ""}" id="pfill-${toolId}" style="width:${slot.pct.toFixed(1)}%"></div>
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
    if (r.output_path) {
      const hero =
        r.saved_pct != null
          ? t("comp.result", { before: fmtBytes(r.before_bytes), after: fmtBytes(r.after_bytes), pct: Math.round(r.saved_pct) })
          : `${r.output_name} (${fmtBytes(r.after_bytes)})`;
      const subParts = [r.summary || r.encoder_used || "", r.elapsed_sec != null ? t("job.took", { s: r.elapsed_sec.toFixed(1) }) : ""].filter(Boolean);
      resHtml = `
        <div class="result-card">
          <div>
            <p class="result-hero">${esc(hero)}</p>
            <p class="result-sub">${esc(subParts.join(" · "))}</p>
          </div>
          <button type="button" class="btn-outline" data-reveal-out="${esc(r.output_path)}">${esc(t("job.show"))}</button>
        </div>`;
    } else if (r.ok_count != null) {
      resHtml = `
        <div class="result-card">
          <div>
            <p class="result-hero">${esc(t("img.done", { ok: r.ok_count, fail: r.fail_count }))}</p>
            <p class="result-sub">${esc(fmtBytes(r.before_total))} → ${esc(fmtBytes(r.after_total))} · ${esc(t("job.took", { s: r.elapsed_sec.toFixed(1) }))}</p>
          </div>
          ${r.last_output ? `<button type="button" class="btn-outline" data-reveal-out="${esc(r.last_output)}">${esc(t("job.show"))}</button>` : ""}
        </div>`;
    }
  }

  const errHtml = slot.error ? `<p class="status-err" style="margin-top:12px;font-size:12.5px;white-space:pre-wrap">${esc(slot.error)}</p>` : "";
  const logHtml = `
    <details class="log-details" ${slot.logs.length > 1 && slot.state === "err" ? "open" : ""}>
      <summary>${esc(t("log.title"))} (${slot.logs.length})</summary>
      <pre class="log-box" id="plog-${toolId}">${esc(slot.logs.join("\n"))}</pre>
    </details>`;

  return `${prog}${resHtml}${errHtml}${logHtml}`;
}

export function bindJobFooter(ws, toolId) {
  ws.querySelectorAll("[data-reveal-out]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sounds.click();
      invoke("cmd_reveal_file", { path: btn.dataset.revealOut }).catch((e) => showToast(String(e)));
    });
  });
  document.getElementById(`cancel-${toolId}`)?.addEventListener("click", async () => {
    const slot = state.jobs[toolId];
    if (slot.jobId) {
      await invoke("cancel_job", { jobId: slot.jobId });
      slot.logs.push(t("job.cancelled"));
    }
  });
}
