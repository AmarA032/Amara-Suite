/**
 * Amara Suite v4.0 — Zero-Framework Tauri 2 + Pure Rust Frontend
 * Mirrors the exact 29-page registry, accordion sidebar, spring GlowBar,
 * Ufuk WebGL2 optical glass drop box, 10 embedded languages (with RTL Arabic),
 * 15 themes + Ufuk mode, Ctrl+K command palette, and live Rust Compress engine.
 */
import { invoke, isTauri, listen, openExternal, pickFile, pickFolder, windowControls } from "./ipc.js";
import { UfukEngine } from "./ufuk-gl.js";

const CAT_ICONS = {
  video: "clapperboard",
  audio: "music",
  image: "image",
  tools: "wrench",
  fun: "party-popper",
};

const CATEGORIES = ["video", "audio", "image", "tools", "fun"];

// Exact order & icons from `amara/pages/__init__.py`
const PAGES = [
  { id: "home", cat: "top", icon: "house", phase: 1 },
  { id: "download", cat: "top", icon: "download", phase: 2 },
  { id: "convert", cat: "video", icon: "repeat-2", phase: 2 },
  { id: "compress", cat: "video", icon: "shrink", phase: 1 },
  { id: "cut", cat: "video", icon: "scissors", phase: 2 },
  { id: "speed", cat: "video", icon: "fast-forward", phase: 2 },
  { id: "vertical", cat: "video", icon: "smartphone", phase: 2 },
  { id: "gif", cat: "video", icon: "film", phase: 2 },
  { id: "interpolate", cat: "video", icon: "gauge", phase: 3 },
  { id: "upscale", cat: "video", icon: "image-upscale", phase: 3 },
  { id: "subtitles", cat: "video", icon: "captions", phase: 3 },
  { id: "normalize", cat: "audio", icon: "audio-lines", phase: 2 },
  { id: "vocals", cat: "audio", icon: "mic-vocal", phase: 3 },
  { id: "enhance", cat: "audio", icon: "sparkles", phase: 3 },
  { id: "images", cat: "image", icon: "image", phase: 2 },
  { id: "bgremove", cat: "image", icon: "eraser", phase: 3 },
  { id: "erase", cat: "image", icon: "wand-sparkles", phase: 3 },
  { id: "qr", cat: "image", icon: "qr-code", phase: 2 },
  { id: "clicker", cat: "tools", icon: "mouse-pointer-click", phase: 2 },
  { id: "pomodoro", cat: "tools", icon: "timer", phase: 2 },
  { id: "calculator", cat: "tools", icon: "calculator", phase: 2 },
  { id: "drive", cat: "tools", icon: "link", phase: 2 },
  { id: "love", cat: "fun", icon: "heart", phase: 4 },
  { id: "coin", cat: "fun", icon: "coins", phase: 4 },
  { id: "random", cat: "fun", icon: "dices", phase: 4 },
  { id: "wheel", cat: "fun", icon: "game-wheel", phase: 4 },
  { id: "mines", cat: "fun", icon: "game-mines", phase: 4 },
  { id: "snake", cat: "fun", icon: "game-snake", phase: 4 },
  { id: "settings", cat: null, icon: "settings", phase: 1 },
];

const VIDEO_EXTS = new Set(["mp4", "mkv", "mov", "avi", "webm", "m4v", "flv", "wmv", "ts", "mts", "3gp"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma"]);
const IMG_EXTS = new Set(["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "gif", "ico", "tga", "ppm", "avif", "heic"]);

const state = {
  bootMs: 0,
  version: "4.0.0-alpha.1",
  dataDir: "",
  desktopDir: "",
  settings: {},
  themes: [],
  ufukTheme: null,
  locale: { lang: "en", rtl: false, strings: {}, available: [] },
  history: [],
  ffmpeg: null,
  activePage: "home",
  openCat: null,
  homeFile: null, // probed MediaInfo dropped on Home
  compress: {
    file: null,
    mode: "balanced", // light | balanced | strong | target
    targetMb: 10,
    encMode: "auto",
    running: false,
    jobId: null,
    pct: 0,
    statusText: "",
    etaText: "",
    state: "idle", // idle | run | ok | err
    result: null,
    error: "",
    logs: [],
  },
  palette: { open: false, query: "", idx: 0, results: [] },
};

const ufuk = new UfukEngine(document.getElementById("ufuk-canvas"));
const winApi = windowControls();

function t(key, vars = {}) {
  let s = state.locale.strings[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    s = s.replaceAll(`{${k}}`, String(v));
  }
  return s;
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function iconSpan(name, cls = "") {
  const safe = esc(name);
  return `<span class="svg-icon ${cls}" style="-webkit-mask-image:url('assets/icons/${safe}.svg');mask-image:url('assets/icons/${safe}.svg')"></span>`;
}

function fmtBytes(b) {
  const n = Number(b || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtMediaLine(info) {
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

function hexMix(a, b, f) {
  const p = (h) => {
    const x = h.replace("#", "");
    return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16)];
  };
  const ca = p(a), cb = p(b);
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * f);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * f);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * f);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bl.toString(16).padStart(2, "0")}`;
}

function hexRgba(h, a) {
  const x = h.replace("#", "");
  return `rgba(${parseInt(x.slice(0, 2), 16)},${parseInt(x.slice(2, 4), 16)},${parseInt(x.slice(4, 6), 16)},${a})`;
}

let toastTimer = 0;
function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/* --------------------------------------------------------------------------
   Theme & Locale Application
   -------------------------------------------------------------------------- */
function applyTheme() {
  const isUfuk = Boolean(state.settings.ufuk);
  const th = isUfuk
    ? state.ufukTheme
    : state.themes.find((x) => x.id === state.settings.theme) || state.themes[0] || state.ufukTheme;
  if (!th) return;

  const r = document.documentElement.style;
  const dark = th.dark;
  const glass = Boolean(state.settings.glass) && th.id !== "contrast";
  const isLightOnAccent = th.on_accent.toLowerCase() === "#ffffff";
  const accentHover = isLightOnAccent ? hexMix(th.accent, "#000000", 0.14) : hexMix(th.accent, "#ffffff", 0.14);

  r.setProperty("--bg", th.bg);
  r.setProperty("--side", th.side);
  r.setProperty("--surface", th.surface);
  r.setProperty("--surface2", th.surface2);
  r.setProperty("--border", th.border);
  r.setProperty("--text", th.text);
  r.setProperty("--muted", th.muted);
  r.setProperty("--accent", th.accent);
  r.setProperty("--accent-hover", accentHover);
  r.setProperty("--accent2", th.accent2);
  r.setProperty("--on-accent", th.on_accent);
  r.setProperty("--line", hexRgba(th.text, 0.13));
  r.setProperty("--line-hi", hexRgba(th.text, th.id === "contrast" ? 0.85 : 0.32));
  r.setProperty("--side-line", glass ? hexRgba(th.text, 0.055) : hexRgba(th.text, 0.13));

  if (isUfuk && glass) {
    r.setProperty("--card", "rgba(0,0,0,0.62)");
    r.setProperty("--card-border", "rgba(255,255,255,0.075)");
  } else if (glass) {
    r.setProperty("--card", dark ? "rgba(255,255,255,0.032)" : "rgba(255,255,255,0.62)");
    r.setProperty("--card-border", dark ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.9)");
  } else {
    r.setProperty("--card", th.surface);
    r.setProperty("--card-border", th.border);
  }

  r.setProperty(
    "--side-bg",
    glass && dark
      ? "linear-gradient(180deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.36) 55%, rgba(0,0,0,0.20) 100%)"
      : glass
        ? "rgba(255,255,255,0.48)"
        : th.side
  );

  r.setProperty("--success", dark ? "#4ade80" : "#107736");
  r.setProperty("--danger", dark ? "#f87171" : "#c82323");
  r.setProperty("--warning", dark ? "#fbbf24" : "#9a5404");
  r.setProperty(
    "--chunk",
    isUfuk
      ? "linear-gradient(90deg, #ff8c2e 0%, #ffffff 50%, #4d85ff 100%)"
      : th.accent
  );

  const g = th.glow || [];
  r.setProperty("--glow-1", g[0] ? hexRgba(g[0], dark ? 0.36 : 0.55) : "transparent");
  r.setProperty("--glow-2", g[1] ? hexRgba(g[1], dark ? 0.28 : 0.48) : "transparent");
  r.setProperty("--glow-3", g[2] ? hexRgba(g[2], dark ? 0.22 : 0.42) : "transparent");

  document.body.classList.toggle("ufuk-glass-on", isUfuk && Boolean(state.settings.glass_box));
  document.getElementById("theme-backdrop").hidden = isUfuk;

  ufuk.configure({
    enabled: isUfuk,
    shape: state.settings.ufuk_shape || "sphere",
    glassBox: Boolean(state.settings.glass_box),
    calm: Boolean(state.settings.calm),
    rtl: Boolean(state.locale.rtl),
    sidebarWidth: 220,
  });

  const calmBtn = document.getElementById("btn-calm");
  calmBtn.setAttribute("aria-pressed", String(Boolean(state.settings.calm)));
  calmBtn.title = t("set.calm");
}

function applyLocale() {
  document.documentElement.lang = state.locale.lang;
  document.documentElement.dir = state.locale.rtl ? "rtl" : "ltr";
  document.getElementById("side-search-label").textContent = t("side.search");
  document.getElementById("side-settings-label").textContent = t("nav.settings");
  document.getElementById("palette-input").placeholder = t("pal.ph");
  document.getElementById("palette-foot").innerHTML = `
    <span><span class="keycap">↑↓</span> ${esc(t("pal.k_move"))}</span>
    <span><span class="keycap">Enter</span> ${esc(t("pal.k_open"))}</span>
    <span><span class="keycap">Esc</span> ${esc(t("pal.k_close"))}</span>
  `;
  ufuk.configure({ rtl: Boolean(state.locale.rtl) });
}

async function patchSettings(patch) {
  state.settings = await invoke("save_settings", { patch });
  if ("language" in patch) {
    state.locale = await invoke("get_locale", { lang: patch.language || "" });
    applyLocale();
  }
  applyTheme();
  renderSidebar();
  renderPage();
}

/* --------------------------------------------------------------------------
   Sidebar & Spring GlowBar
   -------------------------------------------------------------------------- */
function renderSidebar() {
  const container = document.getElementById("side-items");
  const topPages = PAGES.filter((p) => p.cat === "top");
  let html = "";

  for (const p of topPages) {
    const active = state.activePage === p.id ? "is-active" : "";
    html += `
      <button type="button" class="nav-item ${active}" data-page="${p.id}">
        ${iconSpan(p.icon)}
        <span class="nav-text">${esc(t(`nav.${p.id}`))}</span>
      </button>
    `;
  }

  html += `<div class="nav-divider"></div>`;

  for (const cid of CATEGORIES) {
    const children = PAGES.filter((p) => p.cat === cid);
    const isOpen = state.openCat === cid;
    html += `
      <div class="cat-group">
        <button type="button" class="cat-btn" data-cat="${cid}" aria-expanded="${isOpen}">
          ${iconSpan(CAT_ICONS[cid])}
          <span class="cat-label">${esc(t(`cat.${cid}`))}</span>
          <span class="svg-icon chev" style="-webkit-mask-image:url('assets/icons/chevron-right.svg');mask-image:url('assets/icons/chevron-right.svg')"></span>
        </button>
        <div class="cat-tray ${isOpen ? "is-open" : ""}" data-tray="${cid}">
          ${children
            .map((p) => {
              const active = state.activePage === p.id ? "is-active" : "";
              const dot = p.phase === 1 ? `<span class="phase-dot" title="Rust native live"></span>` : "";
              return `
                <button type="button" class="nav-item child ${active}" data-page="${p.id}">
                  ${iconSpan(p.icon, "sm")}
                  <span class="nav-text">${esc(t(`nav.${p.id}`))}</span>
                  ${dot}
                </button>
              `;
            })
            .join("")}
        </div>
      </div>
    `;
  }

  container.innerHTML = html;

  container.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.page));
  });
  container.querySelectorAll("[data-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = btn.dataset.cat;
      state.openCat = state.openCat === cid ? null : cid;
      renderSidebar();
    });
  });

  const setBtn = document.getElementById("nav-settings");
  setBtn.classList.toggle("is-active", state.activePage === "settings");

  requestAnimationFrame(updateGlowBar);
}

function updateGlowBar() {
  const bar = document.getElementById("glow-bar");
  const nav = document.getElementById("side-nav");
  const active = nav.querySelector(".nav-item.is-active");
  if (!active || active.offsetHeight === 0) {
    bar.style.opacity = "0";
    return;
  }
  const navRect = nav.getBoundingClientRect();
  const r = active.getBoundingClientRect();
  if (r.height < 4) {
    bar.style.opacity = "0";
    return;
  }
  const y = r.top - navRect.top + nav.scrollTop + (r.height - 18) * 0.5;
  bar.style.transform = `translateY(${Math.round(y)}px)`;
  bar.style.opacity = "1";
}

function navigate(pageId) {
  const def = PAGES.find((p) => p.id === pageId);
  if (!def) return;
  state.activePage = pageId;
  if (def.cat && def.cat !== "top") {
    state.openCat = def.cat;
  }
  renderSidebar();
  renderPage();
  document.getElementById("workspace").scrollTop = 0;

  if (pageId === "settings" && !state.ffmpeg) {
    loadFfmpegStatus(false);
  }
}

async function loadFfmpegStatus(refresh = false) {
  try {
    state.ffmpeg = await invoke("get_ffmpeg_status", { refresh });
    if (state.activePage === "settings") renderPage();
  } catch (err) {
    console.warn("ffmpeg status error:", err);
  }
}

/* --------------------------------------------------------------------------
   File Handling & Drag-Drop
   -------------------------------------------------------------------------- */
async function handleDroppedPath(pathStr, clientX, clientY) {
  if (!pathStr) return;
  if (clientX !== undefined && clientY !== undefined) {
    ufuk.triggerWave(clientX, clientY);
  }
  try {
    const info = await invoke("cmd_probe_media", { path: pathStr });
    if (state.activePage === "compress") {
      if (info.kind === "video" || info.image_compressible) {
        loadFileIntoCompress(info);
      } else {
        showToast(t("drop.reject"));
      }
      return;
    }
    state.homeFile = info;
    if (state.activePage !== "home") {
      navigate("home");
    } else {
      renderPage();
    }
  } catch (err) {
    showToast(String(err));
  }
}

function loadFileIntoCompress(info) {
  state.compress.file = info;
  state.compress.state = "idle";
  state.compress.result = null;
  state.compress.error = "";
  state.compress.pct = 0;
  state.compress.logs = [t("files.loaded", { name: info.path })];
  if (state.activePage !== "compress") {
    navigate("compress");
  } else {
    renderPage();
  }
}

async function browseMediaForHome() {
  const p = await pickFile({
    title: t("drop.choose"),
    filters: [
      { name: t("drop.supported"), extensions: [...VIDEO_EXTS, ...AUDIO_EXTS, ...IMG_EXTS] },
      { name: t("drop.all_files"), extensions: ["*"] },
    ],
  });
  if (p) await handleDroppedPath(p);
  else if (!isTauri()) showToast("Desktop file dialog active inside native Tauri app.");
}

async function browseMediaForCompress() {
  const p = await pickFile({
    title: t("drop.choose"),
    filters: [
      { name: t("drop.supported"), extensions: [...VIDEO_EXTS, "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"] },
    ],
  });
  if (p) {
    const info = await invoke("cmd_probe_media", { path: p });
    loadFileIntoCompress(info);
  } else if (!isTauri()) {
    showToast("Desktop file dialog active inside native Tauri app.");
  }
}

/* --------------------------------------------------------------------------
   Page Renderers
   -------------------------------------------------------------------------- */
function renderPage() {
  const ws = document.getElementById("workspace");
  ufuk.setGlassTarget(null);

  if (state.activePage === "home") renderHome(ws);
  else if (state.activePage === "compress") renderCompress(ws);
  else if (state.activePage === "settings") renderSettings(ws);
  else renderPlaceholder(ws, state.activePage);
}

function renderHome(ws) {
  const f = state.homeFile;
  const recentHtml =
    state.history.length > 0
      ? `
      <section class="recent-section">
        <h2 class="section-title">${esc(t("pal.recent"))}</h2>
        <div class="recent-list">
          ${state.history
            .slice(0, 5)
            .map(
              (h) => `
            <div class="recent-row">
              <div class="recent-main">
                <span class="recent-name">${esc(h.output_name)}</span>
                <span class="recent-meta">${esc(fmtBytes(h.before_bytes))} → ${esc(fmtBytes(h.after_bytes))} · ${esc(h.summary)}</span>
              </div>
              <button type="button" class="btn-outline" data-reveal="${esc(h.output_path)}">${esc(t("job.show"))}</button>
            </div>
          `
            )
            .join("")}
        </div>
      </section>`
      : "";

  let droppedHtml = "";
  if (f) {
    const suggestions =
      f.kind === "video"
        ? ["compress", "convert", "cut", "speed", "gif", "subtitles"]
        : f.kind === "image"
          ? ["compress", "images", "bgremove", "erase"]
          : ["normalize", "vocals", "enhance"];
    droppedHtml = `
      <section class="home-dropped">
        <div class="file-chip">
          <div>
            <span class="file-chip-name">${esc(f.name)}</span>
            <span class="file-chip-meta">${esc(fmtMediaLine(f))}</span>
          </div>
          <button type="button" class="btn-ghost" id="home-clear-file">${esc(t("common.clear"))}</button>
        </div>
        <div class="suggest-grid">
          ${suggestions
            .map((pid) => {
              const def = PAGES.find((x) => x.id === pid);
              const badge = def.phase === 1 ? "Rust live" : `Faz ${def.phase}`;
              return `
                <button type="button" class="suggest-card" data-open-tool="${pid}">
                  ${iconSpan(def.icon)}
                  <div>
                    <span class="suggest-name">${esc(t(`nav.${pid}`))}</span>
                    <span class="suggest-desc">${esc(badge)}</span>
                  </div>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>
    `;
  }

  ws.innerHTML = `
    <div class="page-wrap home-wrap">
      <h1 class="home-greeting">${esc(t("home.ask"))}</h1>

      <div class="glass-stage" id="home-stage" tabindex="0" role="button" aria-label="${esc(t("home.drop"))}">
        <div class="stage-icon">${iconSpan("upload", "lg")}</div>
        <p class="stage-title">${esc(t("home.drop"))}</p>
        <p class="stage-sub">${esc(t("home.drop_kinds"))}</p>
        <input
          type="text"
          class="stage-link-input"
          id="home-link"
          placeholder="${esc(t("home.link_ph"))}"
          autocomplete="off"
        />
      </div>

      ${droppedHtml}
      ${recentHtml}
    </div>
  `;

  const stage = document.getElementById("home-stage");
  const linkInput = document.getElementById("home-link");
  ufuk.setGlassTarget(stage, { lens: 1.0, boost: 0.0 });

  stage.addEventListener("click", (e) => {
    if (e.target === linkInput) return;
    browseMediaForHome();
  });
  stage.addEventListener("keydown", (e) => {
    if (e.target === linkInput) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      browseMediaForHome();
    }
  });
  linkInput.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    const val = linkInput.value.trim();
    if (!val) return;
    const ok = await invoke("validate_url", { raw: val });
    if (!ok) {
      showToast(t("drop.unsupported"));
      return;
    }
    showToast(`${t("nav.download")} — Faz 2 (yt-dlp sidecar)`);
    navigate("download");
  });

  document.getElementById("home-clear-file")?.addEventListener("click", () => {
    state.homeFile = null;
    renderPage();
  });

  ws.querySelectorAll("[data-open-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.openTool;
      if (pid === "compress" && state.homeFile) {
        loadFileIntoCompress(state.homeFile);
      } else {
        navigate(pid);
      }
    });
  });

  ws.querySelectorAll("[data-reveal]").forEach((btn) => {
    btn.addEventListener("click", () => invoke("cmd_reveal_file", { path: btn.dataset.reveal }).catch((e) => showToast(String(e))));
  });
}

function renderCompress(ws) {
  const c = state.compress;
  const f = c.file;
  const isImg = Boolean(f && f.image_compressible);
  const modes = ["light", "balanced", "strong", "target"];

  const tracksSummary =
    f && !isImg && (f.audio_tracks.length || f.sub_tracks.length)
      ? `<p class="muted-text" style="margin:-10px 0 14px">${esc(
          `${f.audio_tracks.length} audio · ${f.sub_tracks.length} subtitle${f.chapters ? ` · ${f.chapters} chapters` : ""}`
        )}</p>`
      : "";

  const progressHtml =
    c.state !== "idle"
      ? `
      <div class="progress-wrap">
        <div class="progress-track">
          <div class="progress-fill ${c.state === "ok" ? "ok" : c.state === "err" ? "err" : ""}" id="comp-pfill" style="width:${c.pct.toFixed(1)}%"></div>
        </div>
        <div class="progress-meta">
          <span id="comp-pstatus">${esc(c.statusText)}</span>
          <span class="mono" id="comp-peta">${esc(c.etaText)}</span>
        </div>
      </div>`
      : "";

  const resultHtml = c.result
    ? `
      <div class="result-card">
        <div>
          <p class="result-hero">${esc(
            t("comp.result", {
              before: fmtBytes(c.result.before_bytes),
              after: fmtBytes(c.result.after_bytes),
              pct: Math.round(c.result.saved_pct),
            })
          )}</p>
          <p class="result-sub">${esc(c.result.output_name)} · ${esc(c.result.encoder_used)} · ${esc(
            t("job.took", { s: c.result.elapsed_sec.toFixed(1) })
          )}${c.result.after_bytes >= c.result.before_bytes ? ` · ${esc(t("comp.not_smaller"))}` : ""}</p>
        </div>
        <button type="button" class="btn-outline" id="comp-reveal">${esc(t("job.show"))}</button>
      </div>`
    : "";

  const errHtml = c.error
    ? `<p class="status-err" style="margin-top:12px;font-size:12.5px">${esc(c.error)}</p>`
    : "";

  ws.innerHTML = `
    <div class="page-wrap">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.compress.title"))}</h1>
        <p class="page-sub">${esc(t("page.compress.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="comp-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video_image"))}
      </div>

      ${
        f
          ? `
        <div class="file-chip">
          <div>
            <span class="file-chip-name">${esc(f.name)}</span>
            <span class="file-chip-meta">${esc(fmtMediaLine(f))}${isImg ? " · Pure Rust" : ""}</span>
          </div>
          <button type="button" class="btn-ghost" id="comp-clear" ${c.running ? "disabled" : ""}>${esc(t("common.clear"))}</button>
        </div>
        ${tracksSummary}`
          : ""
      }

      <div class="card">
        <span class="field-label">${esc(t("comp.mode"))}</span>
        <div class="segmented" role="group" aria-label="${esc(t("comp.mode"))}">
          ${modes
            .map(
              (m) => `
            <button type="button" class="seg-btn" data-cmode="${m}" aria-pressed="${c.mode === m}" ${c.running ? "disabled" : ""}>
              ${esc(t(`comp.m.${m}`))}
            </button>
          `
            )
            .join("")}
        </div>
        <p class="level-hint">${esc(t(`comp.h.${c.mode}`))} ${
          c.mode !== "target" && !isImg ? `<span class="mono">(CRF ${c.mode === "light" ? 23 : c.mode === "strong" ? 30 : 26})</span>` : ""
        }</p>

        ${
          c.mode === "target"
            ? `
          <div class="row-inline" style="margin-bottom:4px">
            <label class="field-label" for="comp-mb" style="margin:0">${esc(t("comp.target"))}</label>
            <input type="number" id="comp-mb" class="line-input mono" min="0.5" max="4000" step="0.5" value="${esc(c.targetMb)}" style="width:92px" ${c.running ? "disabled" : ""} />
            <span class="muted-text">MB</span>
            ${[8, 10, 25, 50, 100]
              .map((v) => `<button type="button" class="btn-ghost mono" data-qmb="${v}" ${c.running ? "disabled" : ""}>${v} MB</button>`)
              .join("")}
          </div>`
            : !isImg
              ? `
          <div style="max-width:300px">
            <label class="field-label" for="comp-enc">${esc(t("conv.encoder_l"))}</label>
            <select id="comp-enc" class="line-select" style="width:100%" ${c.running ? "disabled" : ""}>
              <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(t("enc.auto"))}</option>
              <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>${esc(t("enc.cpu"))}</option>
            </select>
          </div>`
              : `<p class="muted-text" style="margin:0">Pure Rust image encoder · quality ${
                  c.mode === "light" ? 88 : c.mode === "strong" ? 62 : 76
                } · original resolution kept</p>`
        }
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="comp-start" ${!f || c.running ? "disabled" : ""}>
          ${esc(t("comp.start"))}
        </button>
        ${
          c.running
            ? `<button type="button" class="btn-danger" id="comp-cancel">${esc(t("job.cancel"))}</button>`
            : ""
        }
      </div>

      ${progressHtml}
      ${resultHtml}
      ${errHtml}

      <details class="log-details" ${c.logs.length > 1 ? "open" : ""}>
        <summary>${esc(t("log.title"))} (${c.logs.length})</summary>
        <pre class="log-box" id="comp-log">${esc(c.logs.join("\n"))}</pre>
      </details>
    </div>
  `;

  const drop = document.getElementById("comp-drop");
  drop.addEventListener("click", () => { if (!c.running) browseMediaForCompress(); });
  drop.addEventListener("keydown", (e) => {
    if (!c.running && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      browseMediaForCompress();
    }
  });

  document.getElementById("comp-clear")?.addEventListener("click", () => {
    c.file = null;
    c.result = null;
    c.error = "";
    c.state = "idle";
    c.logs = [];
    renderPage();
  });

  ws.querySelectorAll("[data-cmode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      c.mode = btn.dataset.cmode;
      renderPage();
    });
  });

  document.getElementById("comp-mb")?.addEventListener("input", (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v >= 0.5) c.targetMb = v;
  });

  ws.querySelectorAll("[data-qmb]").forEach((btn) => {
    btn.addEventListener("click", () => {
      c.targetMb = Number(btn.dataset.qmb);
      const inp = document.getElementById("comp-mb");
      if (inp) inp.value = String(c.targetMb);
    });
  });

  document.getElementById("comp-enc")?.addEventListener("change", (e) => {
    c.encMode = e.target.value;
  });

  document.getElementById("comp-start")?.addEventListener("click", startCompressJob);
  document.getElementById("comp-cancel")?.addEventListener("click", async () => {
    if (c.jobId) {
      await invoke("cancel_job", { jobId: c.jobId });
      c.logs.push(t("job.cancelled"));
    }
  });
  document.getElementById("comp-reveal")?.addEventListener("click", () => {
    if (c.result?.output_path) invoke("cmd_reveal_file", { path: c.result.output_path });
  });
}

async function startCompressJob() {
  const c = state.compress;
  if (!c.file || c.running) return;
  const jid = `comp_${Date.now()}`;
  c.running = true;
  c.jobId = jid;
  c.state = "run";
  c.pct = 2;
  c.result = null;
  c.error = "";
  c.statusText = t("job.started");
  c.etaText = "";
  c.logs = [t("files.loaded", { name: c.file.path }), t("job.started")];
  ufuk.setJobActive(true);
  renderPage();

  try {
    const res = await invoke("start_compress", {
      req: {
        job_id: jid,
        path: c.file.path,
        mode: c.mode,
        target_mb: c.targetMb,
        enc_mode: c.encMode,
      },
    });
    c.running = false;
    c.state = "ok";
    c.pct = 100;
    c.result = res;
    c.statusText = t("job.done_title", { name: t("nav.compress") });
    c.etaText = t("job.took", { s: res.elapsed_sec.toFixed(1) });
    state.history = await invoke("get_history");
    ufuk.setJobActive(false);
    ufuk.triggerFlare();
    showToast(t("job.saved", { name: res.output_name, size: fmtBytes(res.after_bytes) }));
    if (state.settings.open_folder_after && res.output_path) {
      invoke("cmd_reveal_file", { path: res.output_path }).catch(() => {});
    }
  } catch (err) {
    c.running = false;
    ufuk.setJobActive(false);
    const msg = String(err);
    if (msg.includes("CANCELLED")) {
      c.state = "idle";
      c.statusText = t("job.cancelled");
      showToast(t("job.cancelled"));
    } else {
      c.state = "err";
      c.error = msg;
      c.statusText = t("job.fail_title", { name: t("nav.compress") });
      c.logs.push(`ERROR: ${msg}`);
    }
  }
  if (state.activePage === "compress") renderPage();
}

function renderSettings(ws) {
  const s = state.settings;
  const ff = state.ffmpeg;
  const shapes = ["sphere", "planet", "wave"];
  const curOut = s.output_dir || state.desktopDir;

  ws.innerHTML = `
    <div class="page-wrap">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.settings.title"))}</h1>
        <p class="page-sub">${esc(t("page.settings.sub"))}</p>
      </header>

      <div class="card">
        <h2 class="section-title">${esc(t("set.look"))}</h2>

        <div class="setting-row">
          <div>
            <div class="setting-title">${esc(t("set.language"))}</div>
            <div class="setting-desc">10 embedded languages (with RTL Arabic)</div>
          </div>
          <select id="set-lang" class="line-select">
            <option value="" ${!s.language ? "selected" : ""}>System (${esc(state.locale.lang.toUpperCase())})</option>
            ${state.locale.available
              .map((l) => `<option value="${l.code}" ${s.language === l.code ? "selected" : ""}>${esc(l.label)}</option>`)
              .join("")}
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-title">Horizon (Ufuk)</div>
            <div class="setting-desc">${esc(t("set.ufuk"))}</div>
          </div>
          <button type="button" class="switch" id="sw-ufuk" role="switch" aria-checked="${Boolean(s.ufuk)}"></button>
        </div>

        ${
          s.ufuk
            ? `
          <div class="setting-row">
            <div class="setting-title">${esc(t("set.ufuk_shape"))}</div>
            <div class="row-inline">
              ${shapes
                .map(
                  (sh) => `
                <button type="button" class="btn-outline" data-shape="${sh}" style="${
                    (s.ufuk_shape || "sphere") === sh ? "border-color:var(--accent);color:var(--text)" : "color:var(--muted)"
                  }">${esc(sh.charAt(0).toUpperCase() + sh.slice(1))}</button>
              `
                )
                .join("")}
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-title">${esc(t("set.glass_box"))}</div>
            <button type="button" class="switch" id="sw-glassbox" role="switch" aria-checked="${Boolean(s.glass_box)}"></button>
          </div>

          <div class="setting-row">
            <div class="setting-title">${esc(t("set.calm"))}</div>
            <button type="button" class="switch" id="sw-calm" role="switch" aria-checked="${Boolean(s.calm)}"></button>
          </div>`
            : `
          <div style="padding-top:12px">
            <span class="field-label">${esc(t("set.theme"))}</span>
            <div class="theme-grid">
              ${state.themes
                .map(
                  (th) => `
                <button type="button" class="theme-swatch" data-theme="${th.id}" aria-pressed="${s.theme === th.id}">
                  <span class="swatch-dots">
                    <i style="background:${th.bg}"></i>
                    <i style="background:${th.accent}"></i>
                    <i style="background:${th.accent2}"></i>
                  </span>
                  <span>${esc(t(`theme.${th.id}`))}</span>
                </button>
              `
                )
                .join("")}
            </div>
          </div>`
        }
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.output"))}</h2>
        <div class="setting-row">
          <div>
            <div class="setting-title mono">${esc(curOut)}</div>
            <div class="setting-desc">${esc(t("set.output_now", { path: curOut }))}</div>
          </div>
          <div class="row-inline">
            <button type="button" class="btn-outline" id="btn-pick-out">${esc(t("drop.pick_folder"))}</button>
            ${s.output_dir ? `<button type="button" class="btn-ghost" id="btn-reset-out">${esc(t("common.clear"))}</button>` : ""}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-title">Open folder after export</div>
          <button type="button" class="switch" id="sw-openafter" role="switch" aria-checked="${Boolean(s.open_folder_after)}"></button>
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.ffmpeg"))}</h2>
        ${
          !ff
            ? `<p class="muted-text">${esc(t("common.reading"))}</p>`
            : ff.found
              ? `
            <p class="status-ok" style="margin:0 0 4px;font-size:12.8px">${esc(t("set.ff_found", { path: ff.path }))}</p>
            <p class="muted-text mono" style="margin:0 0 8px">${esc(ff.version)} · GPU: ${esc(ff.hw_label)}</p>
            ${
              ff.nvenc_driver_warning
                ? `<p class="status-warn" style="font-size:12px;margin:0 0 10px">${esc(
                    t("set.ff_nvenc_old", { need: "610+" })
                  )}</p>`
                : ""
            }`
              : `<p class="status-err" style="margin:0 0 10px;font-size:12.8px">${esc(t("set.ff_missing"))}</p>`
        }
        <div class="row-inline" style="margin-top:8px">
          <button type="button" class="btn-outline" id="btn-pick-ff">${esc(t("set.ff_pick"))}</button>
          <button type="button" class="btn-ghost" id="btn-recheck-ff">Re-check</button>
          <button type="button" class="btn-ghost" id="btn-ff-url">FFmpeg 8.0.1 (GTX 10-series safe)</button>
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.about"))}</h2>
        <p class="muted-text" style="margin:0">
          Amara Suite <span class="mono">v${esc(state.version)}</span> · Pure Rust + Tauri 2 ·
          Core boot <span class="mono">${state.bootMs} ms</span> ·
          GNU GPL v3.0
        </p>
        <p class="muted-text mono" style="margin:6px 0 0;font-size:11.5px">${esc(state.dataDir)} (settings_v4.json — v3.0.0 untouched)</p>
      </div>
    </div>
  `;

  document.getElementById("set-lang")?.addEventListener("change", (e) => patchSettings({ language: e.target.value }));
  document.getElementById("sw-ufuk")?.addEventListener("click", () => patchSettings({ ufuk: !s.ufuk }));
  document.getElementById("sw-glassbox")?.addEventListener("click", () => patchSettings({ glass_box: !s.glass_box }));
  document.getElementById("sw-calm")?.addEventListener("click", () => patchSettings({ calm: !s.calm }));
  document.getElementById("sw-openafter")?.addEventListener("click", () => patchSettings({ open_folder_after: !s.open_folder_after }));

  ws.querySelectorAll("[data-shape]").forEach((b) => {
    b.addEventListener("click", () => patchSettings({ ufuk_shape: b.dataset.shape }));
  });
  ws.querySelectorAll("[data-theme]").forEach((b) => {
    b.addEventListener("click", () => patchSettings({ theme: b.dataset.theme }));
  });

  document.getElementById("btn-pick-out")?.addEventListener("click", async () => {
    const dir = await pickFolder({ title: t("set.output") });
    if (dir) await patchSettings({ output_dir: dir });
  });
  document.getElementById("btn-reset-out")?.addEventListener("click", () => patchSettings({ output_dir: "" }));

  document.getElementById("btn-pick-ff")?.addEventListener("click", async () => {
    const f = await pickFile({ title: "ffmpeg.exe", filters: [{ name: "Executable", extensions: ["exe", "*"] }] });
    if (f) {
      await patchSettings({ ffmpeg_path: f });
      state.ffmpeg = null;
      await loadFfmpegStatus(true);
    }
  });
  document.getElementById("btn-recheck-ff")?.addEventListener("click", async () => {
    state.ffmpeg = null;
    renderPage();
    await loadFfmpegStatus(true);
  });
  document.getElementById("btn-ff-url")?.addEventListener("click", () => {
    openExternal(state.ffmpeg?.pinned_url || "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip");
  });
}

function renderPlaceholder(ws, pageId) {
  const def = PAGES.find((p) => p.id === pageId);
  const phaseNotes = {
    2: "Faz 2 — FFmpeg, yt-dlp sidecar & pure Rust utilities",
    3: "Faz 3 — ONNX Runtime (ort / DirectML) & whisper-rs GPU engines",
    4: "Faz 4 — Mini-games & bonus tools",
  };
  ws.innerHTML = `
    <div class="page-wrap">
      <header class="page-header">
        <h1 class="page-title">${esc(t(`page.${pageId}.title`))}</h1>
        <p class="page-sub">${esc(t(`page.${pageId}.sub`))}</p>
      </header>
      <div class="card">
        <p style="margin:0 0 8px;font-weight:500">${esc(phaseNotes[def?.phase] || "Planned")}</p>
        <p class="muted-text" style="margin:0 0 18px">
          Amara Suite v4.0 (Rust + Tauri 2) is being ported phase by phase on branch <span class="mono">v4-rust</span>.
          Home, Compressor (video + pure Rust image), and Settings (10 languages, 15 themes, Ufuk WebGL2) are live in Faz 1.
        </p>
        <div class="row-inline">
          <button type="button" class="btn-primary" id="ph-go-comp">${esc(t("nav.compress"))}</button>
          <button type="button" class="btn-outline" id="ph-go-home">${esc(t("nav.home"))}</button>
        </div>
      </div>
    </div>
  `;
  document.getElementById("ph-go-comp").addEventListener("click", () => navigate("compress"));
  document.getElementById("ph-go-home").addEventListener("click", () => navigate("home"));
}

/* --------------------------------------------------------------------------
   Command Palette (Ctrl+K)
   -------------------------------------------------------------------------- */
function openPalette() {
  state.palette.open = true;
  state.palette.query = "";
  state.palette.idx = 0;
  const ov = document.getElementById("palette-overlay");
  ov.hidden = false;
  const inp = document.getElementById("palette-input");
  inp.value = "";
  renderPaletteList();
  requestAnimationFrame(() => inp.focus());
}

function closePalette() {
  state.palette.open = false;
  document.getElementById("palette-overlay").hidden = true;
}

function renderPaletteList() {
  const q = state.palette.query.trim().toLowerCase();
  const list = PAGES.filter((p) => {
    if (!q) return true;
    const hay = `${p.id} ${t(`nav.${p.id}`)} ${t(`page.${p.id}.title`)} ${t(`page.${p.id}.sub`)}`.toLowerCase();
    return hay.includes(q);
  });
  state.palette.results = list;
  if (state.palette.idx >= list.length) state.palette.idx = Math.max(0, list.length - 1);

  const el = document.getElementById("palette-list");
  if (!list.length) {
    el.innerHTML = `<div class="muted-text" style="padding:18px;text-align:center">${esc(t("pal.none"))}</div>`;
    return;
  }
  el.innerHTML = list
    .map(
      (p, i) => `
      <button type="button" class="pal-item ${i === state.palette.idx ? "is-selected" : ""}" data-pal-idx="${i}">
        ${iconSpan(p.icon, "sm")}
        <div>
          <span>${esc(t(`nav.${p.id}`))}</span>
          <span class="pal-sub">${esc(t(`page.${p.id}.sub`))}</span>
        </div>
        <span class="pal-tag">${p.phase === 1 ? "live" : `faz ${p.phase}`}</span>
      </button>
    `
    )
    .join("");

  el.querySelectorAll("[data-pal-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = list[Number(btn.dataset.palIdx)];
      closePalette();
      if (target) navigate(target.id);
    });
  });
}

/* --------------------------------------------------------------------------
   Global Wiring & Boot
   -------------------------------------------------------------------------- */
function bindChrome() {
  document.getElementById("win-min").addEventListener("click", () => winApi.minimize());
  document.getElementById("win-max").addEventListener("click", () => winApi.toggleMaximize());
  document.getElementById("win-close").addEventListener("click", () => winApi.close());
  const drag = document.getElementById("drag-region");
  drag.addEventListener("mousedown", (e) => {
    if (e.buttons === 1 && e.detail === 1) winApi.startDragging();
  });
  drag.addEventListener("dblclick", () => winApi.toggleMaximize());

  document.getElementById("brand-home").addEventListener("click", () => navigate("home"));
  document.getElementById("nav-settings").addEventListener("click", () => navigate("settings"));
  document.getElementById("open-palette").addEventListener("click", openPalette);
  document.getElementById("btn-calm").addEventListener("click", () => patchSettings({ calm: !state.settings.calm }));
  document.getElementById("btn-tasks").addEventListener("click", () => {
    if (state.compress.running) navigate("compress");
    else showToast(state.history.length ? `${state.history.length} recent task(s)` : "No active tasks");
  });

  document.getElementById("side-nav").addEventListener("scroll", updateGlowBar, { passive: true });
  window.addEventListener("resize", () => requestAnimationFrame(updateGlowBar), { passive: true });

  // Palette keyboard shortcuts
  const ov = document.getElementById("palette-overlay");
  const inp = document.getElementById("palette-input");
  ov.addEventListener("click", (e) => { if (e.target === ov) closePalette(); });
  inp.addEventListener("input", () => {
    state.palette.query = inp.value;
    state.palette.idx = 0;
    renderPaletteList();
  });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (state.palette.open) closePalette();
      else openPalette();
      return;
    }
    if (!state.palette.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closePalette();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      state.palette.idx = Math.min(state.palette.results.length - 1, state.palette.idx + 1);
      renderPaletteList();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      state.palette.idx = Math.max(0, state.palette.idx - 1);
      renderPaletteList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = state.palette.results[state.palette.idx];
      closePalette();
      if (target) navigate(target.id);
    }
  });
}

async function boot() {
  bindChrome();
  const boot = await invoke("get_bootstrap");
  state.version = boot.version;
  state.bootMs = boot.boot_ms;
  state.dataDir = boot.data_dir;
  state.desktopDir = boot.desktop_dir;
  state.settings = boot.settings;
  state.themes = boot.themes;
  state.ufukTheme = boot.ufuk_theme;
  state.locale = boot.locale;
  state.history = boot.history || [];

  applyLocale();
  applyTheme();
  renderSidebar();
  renderPage();

  // Live Rust job progress & log events
  await listen("job-progress", (p) => {
    const c = state.compress;
    if (!c.running || p.job_id !== c.jobId) return;
    c.pct = p.pct;
    c.statusText = p.pass === 2 ? `${t("comp.pass", { n: 2 })} ${p.pct.toFixed(0)}%` : `${p.pct.toFixed(0)}%${p.speed ? ` · ${p.speed}` : ""}`;
    c.etaText = p.eta_sec != null && p.eta_sec > 0.5 ? t("job.eta", { t: fmtDur(p.eta_sec) }) : "";
    const fill = document.getElementById("comp-pfill");
    const st = document.getElementById("comp-pstatus");
    const eta = document.getElementById("comp-peta");
    if (fill) fill.style.width = `${c.pct.toFixed(1)}%`;
    if (st) st.textContent = c.statusText;
    if (eta) eta.textContent = c.etaText;
  });

  await listen("job-log", (ev) => {
    const c = state.compress;
    if (ev.job_id !== c.jobId) return;
    c.logs.push(ev.line);
    if (c.logs.length > 300) c.logs.shift();
    const box = document.getElementById("comp-log");
    if (box) {
      box.textContent = c.logs.join("\n");
      box.scrollTop = box.scrollHeight;
    }
  });

  // Native Tauri OS drag-and-drop file handler
  await winApi.onDragDrop((payload) => {
    const stage = document.getElementById("home-stage") || document.getElementById("comp-drop");
    if (payload.type === "enter" || payload.type === "over") {
      stage?.classList.add("is-drag");
      if (state.activePage === "home" && stage) ufuk.setGlassTarget(stage, { lens: 1.0, boost: 1.0 });
    } else if (payload.type === "leave") {
      stage?.classList.remove("is-drag");
      if (state.activePage === "home" && stage) ufuk.setGlassTarget(stage, { lens: 1.0, boost: 0.0 });
    } else if (payload.type === "drop") {
      stage?.classList.remove("is-drag");
      if (state.activePage === "home" && stage) ufuk.setGlassTarget(stage, { lens: 1.0, boost: 0.0 });
      const first = payload.paths?.[0];
      if (first) handleDroppedPath(first, payload.position?.x, payload.position?.y);
    }
  });
}

boot();
