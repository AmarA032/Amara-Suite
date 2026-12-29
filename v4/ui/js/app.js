/**
 * Amara Suite v4.0 — Main Orchestrator (1:1 v3.0.0 Parity)
 * Connects:
 *  - Ufuk WebGL2 (with gliding optical-glass bevel on Home AND every empty tool DropZone + `u_drop` droplet!)
 *  - Keynote Magic Move page transitions (`morph.js` — matched cards glide, title letters fly along arcs!)
 *  - Once-per-session Manim `WriteLabel` on Home's serif greeting
 *  - Persistent sidebar with animated category expansion
 *  - 14 live procedural vector demos (`demos.js`)
 *  - Liquid Glass knobs (`glassknob`), Ripple, 0.97 PressScale, SmoothScroll, ScrollFade, FocusRing, DragGlow, Droplet, Burst
 *  - ALL 29 / 29 live Amara Suite pages, 10 embedded locales (incl. RTL Arabic), 15 themes + Ufuk + UwU mode
 */
import { captureMotion, restoreMotion, rollNumber } from "./convert-motion.js";
import { invoke, isTauri, listen, openExternal, pickFile, pickFolder, windowControls } from "./ipc.js";
import { UfukEngine } from "./ufuk-gl.js";
import { JobOverlay } from "./job-overlay.js";
import { Snowfall } from "./snowfall.js";
import { CloudBackdrop } from "./clouds.js";
import { CelestialBackdrop } from "./celestial.js";
import {
  bindCardRimLight,
  bindFocusRing,
  bindGlobalFeel,
  bindSmoothScroll,
  closeAllSelectMenus,
  createDragFX,
  createParticles,
  refreshScrollbars,
  shakeError,
  sounds,
  spawnUwuBubble,
  syncAllRanges,
  syncSegmentedBars,
  upgradeNumberInputs,
  upgradeSelects,
  upgradeSmoothDetails,
} from "./feel.js";
import { pauseEffects } from "./effect-frames.js";
import { installPowerSaver, updateCounter, miniStatus, restorePower, saving } from "./power-saver.js";
import { activeBarStyle, moveSelection, stopSelection } from "./sidebar-selection.js";
import { syncActiveBar } from "./immersive-bar.js";
import { captureMorph, flashCurtain, playMorph, playWriteLabel } from "./morph.js";
import { attachUfukSource, mountGlassDropZones, refreshGlassTheme, releaseGlassDropZones } from "./glass-refract.js";
import {
  AUDIO_EXTS,
  CATEGORIES,
  CAT_ICONS,
  BATCH_IMAGE_EXTS,
  IMG_EXTS,
  PAGES,
  VIDEO_EXTS,
  anyJobRunning,
  appendJobLog,
  ensureDepsOrPrompt,
  esc,
  fileChipHtml,
  fmtBytes,
  fmtDur,
  hooks,
  iconSpan,
  logFileLoaded,
  pageHeaderHtml,
  pageWrapClass,
  showConfirmDialog,
  showToast,
  stopToolJob,
  state,
  t,
  tOr,
  toggleRowHtml,
  updateTaskIndicator,
} from "./core.js";

/* --------------------------------------------------------------------------
   Lazy Page Chunk Loader — boot loads ONLY the active startup page; all other
   menus preload quietly in the background after first paint ("şak şak şak").
   -------------------------------------------------------------------------- */
const PAGE_TO_CHUNK = {
  download: "media",
  compress: "media",
  convert: "media",
  cut: "media",
  speed: "media",
  vertical: "media",
  gif: "media",
  normalize: "media",
  enhance: "ai",
  subtitles: "ai",
  interpolate: "ai",
  upscale: "ai",
  vocals: "ai",
  bgremove: "ai",
  erase: "ai",
  lut: "pro_tools",
  exif: "pro_tools",
  dedupe: "pro_tools",
  images: "image_tools",
  qr: "image_tools",
  clicker: "tools",
  pomodoro: "tools",
  calculator: "tools",
  drive: "tools",
  love: "fun",
  coin: "fun",
  random: "fun",
  wheel: "fun",
  mines: "fun",
  snake: "fun",
};

const CHUNK_LOADERS = {
  media: () => import("./pages/media.js"),
  ai: () => import("./pages/ai.js"),
  pro_tools: () => import("./pages/pro_tools.js"),
  image_tools: () => import("./pages/image_tools.js"),
  tools: () => import("./pages/tools.js"),
  fun: () => import("./pages/fun.js"),
};

const loadedChunks = Object.create(null);
const pendingChunks = Object.create(null);
let preloadScheduled = false;

function ensureChunk(name) {
  if (!name || !CHUNK_LOADERS[name]) return Promise.resolve(null);
  if (loadedChunks[name]) return Promise.resolve(loadedChunks[name]);
  if (pendingChunks[name]) return pendingChunks[name];
  pendingChunks[name] = CHUNK_LOADERS[name]()
    .then((mod) => {
      loadedChunks[name] = mod;
      delete pendingChunks[name];
      return mod;
    })
    .catch((err) => {
      delete pendingChunks[name];
      console.error(`[lazy-chunk] Failed to load ${name}:`, err);
      return null;
    });
  return pendingChunks[name];
}

function ensureChunkForPage(pageId) {
  return ensureChunk(PAGE_TO_CHUNK[pageId]);
}

function scheduleBackgroundPreload() {
  if (preloadScheduled) return;
  preloadScheduled = true;
  const order = ["media", "ai", "pro_tools", "image_tools", "tools", "fun"];
  const queue = order.filter((k) => !loadedChunks[k]);
  if (!queue.length) return;

  const scheduleIdle = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn, { timeout: 140 })
    : (fn) => setTimeout(fn, 50);

  let idx = 0;
  const step = () => {
    if (idx >= queue.length) return;
    const name = queue[idx++];
    if (loadedChunks[name]) {
      step();
      return;
    }
    ensureChunk(name).finally(() => {
      if (idx < queue.length) setTimeout(() => scheduleIdle(step), 40);
    });
  };
  setTimeout(() => scheduleIdle(step), 220);
}

const ufuk = new UfukEngine(document.getElementById("ufuk-canvas"));
attachUfukSource(ufuk);
const celestial = new CelestialBackdrop();
const snow = new Snowfall(document.getElementById("win-snow"));
const clouds = new CloudBackdrop(document.getElementById("theme-backdrop"));
const jobOverlay = new JobOverlay();
installPowerSaver(() => { syncEffectVisibility(); if (!saving()) syncSidebarState(); }, cancelWhenDoneCountdown);
const particles = createParticles(document.getElementById("particle-canvas"));
const dragFx = createDragFX(ufuk);
const winApi = windowControls();

hooks.ufuk = ufuk;
hooks.celestial = celestial;
hooks.clouds = clouds;
hooks.particles = particles;
hooks.renderPage = () => renderPage(false);
hooks.renderDrawer = renderTaskDrawer;
hooks.navigate = navigate;
hooks.patchSettings = patchSettings;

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

/* --------------------------------------------------------------------------
   Theme, Font Size, Locale, Sounds & Particles Application
   -------------------------------------------------------------------------- */
function getSpecialTheme(s = state.settings) {
  if (!s) return "ufuk";
  const sp = s.special_theme;
  if (sp === "none" || sp === "ufuk" || sp === "uwu" || sp === "earth" || sp === "moon" || sp === "cloud") return sp;
  if (s.uwu) return "uwu";
  if (s.ufuk) return "ufuk";
  return "none";
}

function applyTheme() {
  const s = state.settings;
  const special = getSpecialTheme(s);
  const isUwu = special === "uwu";
  const isUfuk = special === "ufuk";
  const isCloud = special === "cloud";
  const isCelestial = special === "earth" || special === "moon";
  const targetId = isUwu ? "uwu" : s.theme;
  const th = isUfuk
    ? state.ufukTheme
    : isCelestial || isCloud
      ? state.specialThemes.find((x) => x.id === special) || state.ufukTheme
      : state.themes.find((x) => x.id === targetId) || state.themes[0] || state.ufukTheme;
  if (!th) return;

  const r = document.documentElement.style;
  const dark = th.dark;
  const glass = Boolean(s.glass) && th.id !== "contrast";
  document.body.classList.toggle("soft-edges", glass || isCelestial || isUfuk);
  const isLightOnAccent = th.on_accent.toLowerCase() === "#ffffff";
  const accentHover = isLightOnAccent ? hexMix(th.accent, "#000000", 0.14) : hexMix(th.accent, "#ffffff", 0.14);

  r.setProperty("--bg", th.bg);
  r.setProperty("--job-ink", hexMix(th.text, th.accent, dark ? .28 : .46));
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

  if ((isUfuk || isCelestial) && glass) {
    r.setProperty("--card", isCelestial ? "rgba(8,8,9,0.68)" : "rgba(6,6,7,0.66)");
    r.setProperty("--card-border", isCelestial ? "rgba(255,255,255,0.085)" : "rgba(255,255,255,0.072)");
  } else if (isCloud && glass) {
    r.setProperty("--card", "rgb(196 218 236 / 52%)");
    r.setProperty("--card-border", "rgb(79 116 146 / 23%)");
  } else if (glass) {
    r.setProperty(
      "--card",
      dark
        ? "rgba(255,255,255,0.044)"
        : isUwu
          ? "rgba(255,252,254,0.80)"
          : "rgba(255,255,255,0.82)"
    );
    r.setProperty(
      "--card-border",
      dark
        ? "rgba(255,255,255,0.07)"
        : isUwu
          ? "rgba(245,179,209,0.72)"
          : "rgba(217,212,205,0.85)"
    );
  } else {
    r.setProperty("--card", th.surface);
    r.setProperty("--card-border", th.border);
  }

  r.setProperty(
    "--popup-bg",
    isUfuk || isCelestial
      ? "rgba(12,13,17,0.93)"
      : dark
        ? hexRgba(hexMix(th.surface2, th.bg, 0.25), 0.92)
        : isUwu
          ? "rgba(255,248,252,0.94)"
          : "rgba(255,255,255,0.95)"
  );
  r.setProperty("--popup-hover", isUfuk ? "rgba(255,255,255,0.09)" : hexRgba(th.accent, dark ? 0.16 : 0.12));
  r.setProperty("--popup-sel", isUfuk ? "rgba(255,255,255,0.14)" : hexRgba(th.accent, dark ? 0.24 : 0.19));
  r.setProperty("--scroll-thumb", dark ? "rgba(245,245,247,0.28)" : hexRgba(th.text, 0.25));
  r.setProperty("--scroll-thumb-hi", dark ? "rgba(245,245,247,0.52)" : hexRgba(th.text, 0.44));
  r.setProperty("--success", dark ? "#4ade80" : "#107736");
  r.setProperty("--danger", dark ? "#f87171" : "#c82323");
  r.setProperty("--warning", dark ? "#fbbf24" : "#9a5404");
  r.setProperty(
    "--chunk",
    isUfuk
      ? "linear-gradient(90deg, #ff8c2e 0%, #ffffff 50%, #4d85ff 100%)"
      : special === "earth"
        ? "linear-gradient(90deg, #3b82f6 0%, #93c5fd 56%, #f5c97a 100%)"
        : special === "moon"
          ? "linear-gradient(90deg, #94a3b8 0%, #e2e8f0 56%, #f8fafc 100%)"
          : th.accent
  );

  const g = th.glow || [];
  r.setProperty("--glow-1", g[0] ? hexRgba(g[0], dark ? 0.50 : 0.78) : "transparent");
  r.setProperty("--glow-2", g[1] ? hexRgba(g[1], dark ? 0.40 : 0.68) : "transparent");
  r.setProperty("--glow-3", g[2] ? hexRgba(g[2], dark ? 0.32 : 0.60) : "transparent");

  // Optional body font & scale (all CSS & inline sizes use `rem` relative to 13.5px baseline;
  // default Normal=10 maps to 14.5px for cleaner, airier readability matching v3 10pt on Windows)
  const fsz = Number(s.font_size) || 10;
  const rootPx = fsz <= 9 ? 12.6 : fsz === 11 ? 16.0 : fsz >= 12 ? 17.6 : 14.5;
  document.documentElement.style.fontSize = `${rootPx}px`;
  r.setProperty("--fs-scale", (rootPx / 13.5).toFixed(4));
  const ff = s.font_family || "auto";
  r.setProperty(
    "--f-body",
    ff === "segoe"
      ? '"Segoe UI", system-ui, sans-serif'
      : ff === "system"
        ? 'system-ui, "Segoe UI", sans-serif'
        : '"Montserrat", "Segoe UI", system-ui, sans-serif'
  );

  document.body.classList.toggle("ufuk-on", isUfuk);
  document.body.classList.toggle("ufuk-glass-on", isUfuk && Boolean(s.glass_box));
  document.body.classList.toggle("celestial-on", isCelestial);
  document.body.classList.toggle("celestial-earth", special === "earth");
  document.body.classList.toggle("celestial-moon", special === "moon");
  document.body.classList.toggle("theme-cloud", isCloud);
  document.body.classList.toggle("theme-light", !dark);
  document.body.classList.toggle("theme-uwu", isUwu);
  document.body.classList.toggle("theme-contrast", th.id === "contrast");
  document.body.classList.toggle("is-calm", Boolean(s.calm));
  document.body.classList.toggle("no-anim", saving() || s.animations === false);

  const backdrop = document.getElementById("theme-backdrop");
  if (backdrop) {
    const hideStd = isUfuk || isCelestial;
    backdrop.hidden = hideStd;
    backdrop.style.display = hideStd ? "none" : "block";
  }

  const brandSub = document.getElementById("brand-sub");
  if (brandSub) brandSub.textContent = isUwu ? "UwU ✧" : "SUITE";

  ufuk.configure({
    enabled: isUfuk,
    shape: s.ufuk_shape || "sphere",
    glassBox: Boolean(s.glass_box),
    calm: Boolean(s.calm),
    rtl: Boolean(state.locale.rtl),
    sidebarWidth: 236,
    visualizer: s.visualizer !== false,
    vizSensitivity: s.viz_sensitivity ?? 70,
  });
  clouds.configure(isCloud, s.animations !== false && !s.calm, anyJobRunning());
  celestial.configure({ mode: isCelestial ? special : null, rtl: Boolean(state.locale.rtl) });
  syncAudioTap();

  particles.configure({
    enabled: Boolean(s.particles) || isUwu,
    style: isUwu ? "hearts" : s.particle_style || "stars",
    calm: Boolean(s.calm),
  });

  sounds.configure({
    enabled: s.ui_sounds !== false,
    volume: s.ui_volume ?? 8,
    style: s.sound_style || "new",
  });

  const pBtn = document.getElementById("btn-calm");
  const pOn = Boolean(s.particles) || isUwu;
  pBtn.setAttribute("aria-pressed", String(pOn));
  pBtn.title = pOn ? t("side.falling_on") : t("side.falling_off");

  snow.sync();
  refreshGlassTheme();
  if (isTauri()) {
    invoke("cmd_sync_window_frame", { bgHex: th.bg, isDark: Boolean(dark) }).catch(() => {});
  }
}

function applyLocale() {
  document.documentElement.lang = state.locale.lang;
  document.documentElement.dir = state.locale.rtl ? "rtl" : "ltr";
  snow.setLabel(t("side.snowfall"));
  document.getElementById("side-search-label").textContent = t("side.search");
  document.getElementById("side-settings-label").textContent = t("nav.settings");
  document.getElementById("task-drawer-title").textContent = t("tasks.title");
  document.getElementById("task-clear-btn").textContent = t("tasks.clear");
  syncWhenDoneLocale();
  document.getElementById("palette-input").placeholder = t("pal.ph");
  document.getElementById("palette-foot").innerHTML = `
    <span><span class="keycap">↑↓</span> ${esc(t("pal.k_move"))}</span>
    <span><span class="keycap">Enter</span> ${esc(t("pal.k_open"))}</span>
    <span><span class="keycap">Esc</span> ${esc(t("pal.k_close"))}</span>
  `;
  ufuk.configure({ rtl: Boolean(state.locale.rtl) });
  buildSidebarDOM(); // update text labels in new language
  syncUpdatePill();
}

async function patchSettings(patch) {
  const bigVisual = "theme" in patch || "ufuk" in patch || "uwu" in patch || "language" in patch || "glass" in patch;
  if (bigVisual && !saving()) flashCurtain(state.settings.animations !== false);
  state.settings = await invoke("save_settings", { patch });
  if ("language" in patch) {
    state.locale = await invoke("get_locale", { lang: patch.language || "" });
    applyLocale();
  }
  applyTheme();
  syncSidebarState();
  renderPage(false);
}

/* --------------------------------------------------------------------------
   Sidebar navigation
   -------------------------------------------------------------------------- */
let sidebarBuilt = false;
let wsScrollbar = null;
let navScrollbar = null;
let introPending = true;

function buildSidebarDOM() {
  stopSelection();
  const container = document.getElementById("side-items");
  const topPages = PAGES.filter((p) => p.cat === "top");
  let html = "";

  for (const p of topPages) {
    html += `
      <button type="button" class="nav-item" data-page="${p.id}">
        ${iconSpan(p.icon)}
        <span class="nav-text">${esc(t(`nav.${p.id}`))}</span>
      </button>`;
  }

  html += `<div class="nav-divider"></div>`;

  for (const cid of CATEGORIES) {
    const children = PAGES.filter((p) => p.cat === cid);
    html += `
      <div class="cat-group">
        <button type="button" class="cat-btn" data-cat="${cid}" aria-expanded="false">
          ${iconSpan(CAT_ICONS[cid])}
          <span class="cat-label">${esc(t(`cat.${cid}`))}</span>
          <span class="svg-icon chev" style="-webkit-mask-image:url('assets/icons/chevron-right.svg');mask-image:url('assets/icons/chevron-right.svg')"></span>
        </button>
        <div class="cat-tray" data-tray="${cid}">
          <div class="cat-tray-inner">
            ${children
              .map(
                (p) => `
              <button type="button" class="nav-item child" data-page="${p.id}">
                ${iconSpan(p.icon, "sm")}
                <span class="nav-text">${esc(t(`nav.${p.id}`))}</span>
              </button>`
              )
              .join("")}
          </div>
        </div>
      </div>`;
  }

  container.innerHTML = html;
  sidebarBuilt = true;

  container.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => { sounds.nav(); navigate(btn.dataset.page); });
  });
  container.querySelectorAll("[data-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sounds.click();
      const cid = btn.dataset.cat;
      state.openCat = state.openCat === cid ? null : cid;
      syncSidebarState();
      setTimeout(() => refreshScrollbars(), 260);
    });
  });

  syncSidebarState();
}

function syncSidebarState() {
  if (!sidebarBuilt) return buildSidebarDOM();
  const side = document.getElementById("sidebar");
  const previous = side.querySelector(".is-current-group") || side.querySelector(".nav-item.is-active");
  side.querySelectorAll("[data-page]").forEach((btn) => {
    const active = btn.dataset.page === state.activePage;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  side.querySelectorAll("[data-cat]").forEach((btn) => {
    const open = btn.dataset.cat === state.openCat;
    btn.setAttribute("aria-expanded", String(open));
    const tray = side.querySelector(`[data-tray="${btn.dataset.cat}"]`);
    tray?.classList.toggle("is-open", open);
    btn.classList.toggle("is-current-group", !open && Boolean(tray?.querySelector(".is-active")));
  });
  const current = side.querySelector(".is-current-group") || side.querySelector(".nav-item.is-active");
  const style = saving() ? "off" : activeBarStyle(state.settings);
  side.dataset.focus = style;
  syncActiveBar(side, current, style === "strands", state.jobs[state.activePage]);
  if (style === "silk") moveSelection(side, previous, current);
  else stopSelection();
}

/* --------------------------------------------------------------------------
   WhenDone (post-job action: always resets to "nothing" on app startup!)
   -------------------------------------------------------------------------- */
let whenDoneAction = "nothing";
let wdCountdownTimer = 0;
let wdSecondsLeft = 0;

function syncWhenDoneLocale() {
  const lbl = document.getElementById("wd-label");
  if (lbl) lbl.textContent = tOr("wd.label", "When done");
  const foot = document.getElementById("task-drawer-foot");
  if (foot) foot.title = tOr("wd.tip", "What should happen when all jobs finish?");
  const sel = document.getElementById("wd-select");
  if (sel) {
    const names = {
      nothing: tOr("wd.nothing", "Nothing"),
      quit: tOr("wd.quit", "Close the app"),
      sleep: tOr("wd.sleep", "Sleep"),
      shutdown: tOr("wd.shutdown", "Shut down"),
    };
    Array.from(sel.options).forEach((o) => { if (names[o.value]) o.textContent = names[o.value]; });
    sel.value = whenDoneAction;
    sel.dispatchEvent(new Event("change"));
  }
  const bt = document.getElementById("wd-banner-title");
  if (bt) bt.textContent = tOr("wd.title", "All jobs are done");
  const bn = document.getElementById("wd-now-btn");
  if (bn) bn.textContent = tOr("wd.now", "Now");
  const bc = document.getElementById("wd-cancel-btn");
  if (bc) bc.textContent = tOr("wd.cancel", "Cancel");
}

function cancelWhenDoneCountdown() {
  if (wdCountdownTimer) { clearInterval(wdCountdownTimer); wdCountdownTimer = 0; }
  document.getElementById("wd-banner").hidden = true;
  // No shutdown has been submitted while the countdown is still visible.
  miniStatus();
  invoke("cmd_cancel_countdown").catch(console.error);
}

function runWhenDoneNow() {
  const act = whenDoneAction;
  whenDoneAction = "nothing";
  const sel = document.getElementById("wd-select");
  if (sel) { sel.value = "nothing"; sel.dispatchEvent(new Event("change")); }
  if (wdCountdownTimer) { clearInterval(wdCountdownTimer); wdCountdownTimer = 0; }
  document.getElementById("wd-banner").hidden = true;
  if (act && act !== "nothing") {
    invoke("cmd_power_action", { action: act }).then(() => miniStatus()).catch((e) => { miniStatus(t("tasks.failed"), false); showToast(String(e)); });
  }
}

function triggerWhenDone(hadSuccess) {
  if (!hadSuccess || whenDoneAction === "nothing") return;
  if (wdCountdownTimer) clearInterval(wdCountdownTimer);
  wdSecondsLeft = 15;
  const banner = document.getElementById("wd-banner");
  const sub = document.getElementById("wd-banner-sub");
  const key = whenDoneAction === "quit" ? "wd.in_quit" : whenDoneAction === "sleep" ? "wd.in_sleep" : "wd.in_shutdown";
  const paint = () => {
    miniStatus(t("power." + whenDoneAction) + " " + wdSecondsLeft + " s");
    if (sub) sub.textContent = tOr(key, `Action in ${wdSecondsLeft} s.`, { s: wdSecondsLeft });
  };
  paint();
  banner.hidden = false;
  wdCountdownTimer = setInterval(() => {
    wdSecondsLeft -= 1;
    if (wdSecondsLeft <= 0) {
      runWhenDoneNow();
    } else {
      paint();
    }
  }, 1000);
}

let idleTimer = 0;
function scheduleTrayIdle() {
  clearTimeout(idleTimer);
  if (!nativePaused || !isTauri() || state.platform !== "windows") return;
  idleTimer = setTimeout(() => {
    const idle = !saving() && !wdCountdownTimer && !anyJobRunning() && !state.pomo.running &&
      !state.clicker.running && !state.clicker.armed && !state.dedupe?.scanning && !state.dedupe?.recycling && !updateState.applying;
    if (nativePaused) invoke("tray_idle", { idle }).catch(console.error);
  }, 3000);
}
hooks.onAllJobsIdle = ok => { triggerWhenDone(ok); scheduleTrayIdle(); };
hooks.onJobStart = () => {
  if (!wdCountdownTimer) return;
  clearInterval(wdCountdownTimer);
  wdCountdownTimer = 0;
  document.getElementById("wd-banner").hidden = true;
};

/* --------------------------------------------------------------------------
   System Audio Loopback Sync (Windows WASAPI via Rust `audio_tap.rs`)
   -------------------------------------------------------------------------- */
let nativePaused = false;
let hwTimer = 0;
let audioTapWanted = null;
function syncEffectVisibility() {
  const paused = saving() || nativePaused || document.hidden;
  document.documentElement.classList.toggle("power-saving", saving());
  document.body.classList.toggle("no-anim", state.settings.animations === false);
  syncHardwareTimer();
  scheduleTrayIdle();
  if (paused) stopSelection();
  pauseEffects(paused);
  document.documentElement.classList.toggle("effects-paused", paused);
  snow.sync();
  syncAudioTap();
  if (!paused && state.activePage === "settings") pollSettingsHw();
}
function syncAudioTap() {
  const s = state.settings || {};
  const isUfuk = getSpecialTheme(s) === "ufuk";
  const want = !saving() && isUfuk && s.visualizer !== false && !nativePaused && !document.hidden;
  if (want === audioTapWanted) return;
  audioTapWanted = want;
  if (!want) ufuk.clearSystemAudio();
  invoke("cmd_set_audio_tap", { enabled: want }).catch(() => {});
}

let lastHwSnapshot = null;
let hwBusy = false;
function renderSettingsHw(s) {
  const txt = document.getElementById("set-hw-txt");
  if (!txt || !s) return;
  const cpu = Math.round(Number(s.cpu_pct || 0));
  const ramUsed = (Number(s.ram_used_mb || 0) / 1024).toFixed(1);
  const ramTot = (Number(s.ram_total_mb || 0) / 1024).toFixed(0);
  if (s.gpu_available) {
    const vramUsed = (Number(s.gpu_vram_used_mb || 0) / 1024).toFixed(1);
    const vramTot = (Number(s.gpu_vram_total_mb || 0) / 1024).toFixed(0);
    const pwr = s.gpu_power_w != null ? ` · ${Number(s.gpu_power_w).toFixed(0)}W` : "";
    const enc = Number(s.gpu_nvenc_pct || 0) > 0 ? ` · NVENC ${s.gpu_nvenc_pct}%` : "";
    txt.textContent = `CPU ${cpu}% (${s.cpu_threads}T) · RAM ${ramUsed}/${ramTot} GB · ${s.gpu_name} ${s.gpu_pct}% · ${s.gpu_temp_c}°C · ${vramUsed}/${vramTot} GB${enc}${pwr}`;
  } else {
    txt.textContent = `CPU ${cpu}% (${s.cpu_threads}T) · RAM ${ramUsed}/${ramTot} GB`;
  }

}

function syncHardwareTimer() {
  const need = state.activePage === "settings" && currentSettingsTab === "system" &&
    !saving() && !nativePaused && !document.hidden;
  if (!need && hwTimer) { clearInterval(hwTimer); hwTimer = 0; }
  if (need && !hwTimer) hwTimer = setInterval(pollSettingsHw, 1600);
}
async function pollSettingsHw() {
  if (saving() || currentSettingsTab !== "system" || hwBusy || nativePaused || document.hidden || state.activePage !== "settings") return;
  hwBusy = true;
  try {
    const snap = await invoke("cmd_hw_stats");
    if (snap) {
      lastHwSnapshot = snap;
      renderSettingsHw(snap);
    }
  } catch {}
  hwBusy = false;
}

/* --------------------------------------------------------------------------
   Task Drawer (Ctrl+J) — smooth slide in/out, minimalist v3 TaskPanel layout
   -------------------------------------------------------------------------- */
function setDrawerOpen(open) {
  const next = Boolean(open);
  state.drawerOpen = next;
  const el = document.getElementById("task-drawer");
  const btn = document.getElementById("btn-tasks");
  if (el) {
    el.classList.toggle("is-open", next);
    el.setAttribute("aria-hidden", String(!next));
    el.inert = !next;
  }
  if (btn) {
    btn.classList.toggle("is-drawer-open", next);
    btn.setAttribute("aria-expanded", String(next));
  }
  if (next) {
    renderTaskDrawer();
    upgradeSelects(document.getElementById("task-drawer-foot"));
  } else {
    closeAllSelectMenus();
  }
}

function renderTaskDrawer() {
  const body = document.getElementById("task-drawer-body");
  const clr = document.getElementById("task-clear-btn");
  if (clr) clr.hidden = !state.tasks.some((tk) => tk.status !== "running");
  if (!body || !state.drawerOpen) return;
  if (!state.tasks.length) {
    body.innerHTML = `<p class="task-empty">${esc(t("tasks.empty"))}</p>`;
    return;
  }
  body.innerHTML = state.tasks
    .map((tk) => {
      const def = PAGES.find((p) => p.id === tk.tool);
      const ic = def?.icon || "wrench";
      const isRun = tk.status === "running";
      const isDone = tk.status === "done";
      const isErr = tk.status === "error" || tk.status === "failed";
      const pct = Math.max(0, Math.min(100, Number(tk.pct || 0)));
      const subTxt = isRun
        ? `${esc(t(`nav.${tk.tool}`))} · ${Math.round(pct)}%`
        : isDone || (isErr && tk.outputPath)
          ? `${esc(t(`nav.${tk.tool}`))} · ${esc(tk.summary || "Done")}`
          : `${esc(t(`nav.${tk.tool}`))} · ${esc(tk.status === "cancelled" ? t("job.cancelled") : t("tasks.failed"))}`;
      const subCls = isDone ? "is-done" : isErr ? "is-err" : "";
      const act = isRun
        ? `<button type="button" class="icon-btn xs task-row-act" data-tk-cancel="${esc(tk.jobId)}" title="${esc(t("tasks.cancel"))}" aria-label="${esc(t("tasks.cancel"))}">${iconSpan("x", "xs")}</button>`
        : tk.outputPath
          ? `<button type="button" class="icon-btn xs task-row-act" data-tk-rev="${esc(tk.outputPath)}" title="${esc(t("job.show"))}" aria-label="${esc(t("job.show"))}">${iconSpan("folder-open", "xs")}</button>`
          : "";
      return `
      <div class="task-row" data-tk-page="${esc(tk.tool)}">
        <span class="task-row-ic">${iconSpan(ic, "xs")}</span>
        <div class="task-row-main">
          <span class="task-row-title" title="${esc(tk.title)}">${esc(tk.title)}</span>
          ${isRun ? `<div class="task-row-bar"><div class="task-row-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>` : ""}
          <span class="task-row-sub ${subCls}">${subTxt}</span>
        </div>
        ${act}
      </div>`;
    })
    .join("");

  body.querySelectorAll("[data-tk-page]").forEach((row) => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      const pid = row.dataset.tkPage;
      if (pid && pid !== state.activePage) {
        sounds.nav();
        navigate(pid);
      }
    });
  });
  body.querySelectorAll("[data-tk-cancel]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      const slot = Object.values(state.jobs).find(job => job.jobId === b.dataset.tkCancel);
      if (slot) {
        const request = stopToolJob(slot);
        jobOverlay.progress(slot);
        request.then(() => jobOverlay.progress(slot));
      }
    });
  });
  body.querySelectorAll("[data-tk-rev]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      invoke("cmd_reveal_file", { path: b.dataset.tkRev }).catch((err) => showToast(String(err)));
    });
  });
}

async function navigate(pageId) {
  const def = PAGES.find((p) => p.id === pageId);
  if (!def) return;
  const chunkName = PAGE_TO_CHUNK[pageId];
  if (chunkName && !loadedChunks[chunkName]) {
    await ensureChunk(chunkName);
  }
  const changed = pageId !== state.activePage;
  if (changed && state.activePage === "dedupe" && state.dedupe?.scanning && !state.dedupe.stopping) {
    state.dedupe.stopping = true;
    invoke("cancel_job", { jobId: state.dedupe.jobId }).catch(console.error);
  }
  const ws = document.getElementById("workspace");
  const shouldMorph = changed && !saving() && state.settings.animations !== false && state.settings.morph !== false;
  const oldSnap = shouldMorph ? captureMorph(ws.parentElement) : null;

  closeAllSelectMenus(false);
  state.activePage = pageId;
  syncHardwareTimer();
  if (def.cat && def.cat !== "top") state.openCat = def.cat;
  if (changed && pageId !== "settings") {
    state.settings.last_page = pageId;
    invoke("save_settings", { patch: { last_page: pageId } }).catch(() => {});
  }
  syncSidebarState();
  wsScrollbar?.setTop ? wsScrollbar.setTop(0) : (ws.scrollTop = 0);
  renderPage(changed);

  if (oldSnap) {
    const dur = Math.max(300, Math.min(1500, Number(state.settings.morph_ms) || 540));
    playMorph(oldSnap, ws.parentElement, dur);
  }
  if (pageId === "settings" && !state.ffmpeg) loadFfmpegStatus(false);
}

async function loadFfmpegStatus(refresh = false) {
  try {
    state.ffmpeg = await invoke("get_ffmpeg_status", { refresh });
    if (state.activePage === "settings") renderPage(false);
  } catch {}
}

/* --------------------------------------------------------------------------
   Global Drag-Drop Router
   -------------------------------------------------------------------------- */
async function handleDroppedPaths(paths, clientX, clientY) {
  if (!paths?.length || state.jobs[state.activePage]?.running) return;
  sounds.drop();
  if (clientX !== undefined && clientY !== undefined) ufuk.triggerWave(clientX, clientY);

  if (state.activePage === "images") {
    const mod = await ensureChunk("image_tools");
    mod?.addImagesToBatch(paths);
    return;
  }
  if (state.activePage === "exif") {
    const mod = await ensureChunk("pro_tools");
    mod?.addFilesToExif(paths);
    return;
  }

  try {
    const info = await invoke("cmd_probe_media", { path: paths[0] });
    const p = state.activePage;
    if (state.jobs[p]?.running) return;
    if (p === "compress" && (info.kind === "video" || info.image_compressible)) { state.compress.file = info; logFileLoaded("compress", info); renderPage(false); return; }
    if (p === "convert" && (info.kind === "video" || info.kind === "audio")) { state.convert.file = info; logFileLoaded("convert", info); renderPage(false); return; }
    if (p === "cut" && (info.kind === "video" || info.kind === "audio")) {
      const mod = await ensureChunk("media");
      logFileLoaded("cut", info);
      mod?.loadFileIntoCut(info);
      return;
    }
    if (p === "speed" && (info.kind === "video" || info.kind === "audio")) { state.speed.file = info; logFileLoaded("speed", info); renderPage(false); return; }
    if (p === "vertical" && info.kind === "video") { state.vertical.file = info; logFileLoaded("vertical", info); renderPage(false); return; }
    if (p === "gif" && info.kind === "video") { state.gif.file = info; state.gif.start = 0; state.gif.end = Math.min(10, Number((info.duration || 0).toFixed(1))); logFileLoaded("gif", info); renderPage(false); return; }
    if (p === "gif" && info.kind === "image") { state.gif.file = null; state.gif.photos = paths; logFileLoaded("gif", paths.map((x) => x.split(/[\\/]/).pop())); renderPage(false); return; }
    if (p === "normalize" && (info.kind === "video" || info.kind === "audio")) { state.normalize.file = info; logFileLoaded("normalize", info); renderPage(false); return; }
    if (p === "lut" && (info.kind === "video" || info.kind === "image")) { if (state.lut) state.lut.file = info; logFileLoaded("lut", info); renderPage(false); return; }
    if (PAGE_TO_CHUNK[p] === "ai") {
      const mod = await ensureChunk("ai");
      if (mod?.loadFileIntoAi(p, info)) { logFileLoaded(p, info); renderPage(false); return; }
    }

    state.homeFile = info;
    if (p !== "home") navigate("home");
    else renderPage(false);
  } catch (err) {
    showToast(String(err));
  }
}

/* --------------------------------------------------------------------------
   HOME (`01_home.webp`) + SETTINGS (`29_settings.png`)
   -------------------------------------------------------------------------- */
function renderHome(ws) {
  const f = state.homeFile;
  const recentHtml = state.history.length
    ? `
      <section class="recent-section">
        <div class="row-inline" style="justify-content:space-between">
          <h2 class="section-title">${esc(t("pal.recent"))}</h2>
          <button type="button" class="btn-ghost" id="clear-history">${esc(t("common.clear"))}</button>
        </div>
        <div class="recent-list">
          ${state.history.slice(0, 5).map((h) => `
            <div class="recent-row">
              <div class="recent-main">
                <span class="recent-name">${esc(h.output_name)}</span>
                <span class="recent-meta">${esc(fmtBytes(h.before_bytes))} → ${esc(fmtBytes(h.after_bytes))} · ${esc(h.summary)}</span>
              </div>
              <button type="button" class="btn-outline" data-reveal="${esc(h.output_path)}">${esc(t("job.show"))}</button>
            </div>`).join("")}
        </div>
      </section>`
    : "";

  let droppedHtml = "";
  if (f) {
    const suggestions =
      f.kind === "video"
        ? ["compress", "convert", "cut", "speed", "vertical", "gif", "normalize", "subtitles", "enhance", "interpolate", "upscale", "bgremove"]
        : f.kind === "image"
          ? [...(f.image_compressible ? ["compress"] : []), ...(BATCH_IMAGE_EXTS.includes(f.ext?.toLowerCase()) ? ["images"] : []), "upscale", "bgremove", "erase"]
          : ["normalize", "enhance", "vocals", "subtitles", "convert", "cut", "speed"];
    droppedHtml = `
      <section class="home-dropped">
        ${fileChipHtml(f, "home-clear-file", false)}
        <div class="suggest-grid">
          ${suggestions.map((pid) => {
            const def = PAGES.find((x) => x.id === pid);
            return `
              <button type="button" class="suggest-card" data-open-tool="${pid}">
                ${iconSpan(def.icon)}
                <div>
                  <span class="suggest-name">${esc(t(`nav.${pid}`))}</span>
                  <span class="suggest-desc">${esc(t(`page.${pid}.sub`))}</span>
                </div>
              </button>`;
          }).join("")}
        </div>
      </section>`;
  }

  ws.innerHTML = `
    <div class="${pageWrapClass("home-wrap")}">
      <h1 class="home-greeting" id="home-ask" data-morph="title">${esc(t("home.ask"))}</h1>

      <div class="glass-stage" id="home-stage" data-morph="drop" data-glass-box="1" tabindex="0" role="button" aria-label="${esc(t("home.drop"))}">
        <div class="stage-icon" aria-hidden="true">${iconSpan("upload", "xl")}</div>
        <p class="stage-title">${esc(t("home.drop"))}</p>
        <p class="stage-sub">${esc(t("home.drop_kinds"))}</p>
        <input type="text" class="stage-link-input" id="home-link" placeholder="${esc(t("home.link_ph"))}" aria-label="${esc(t("home.link_ph"))}" autocomplete="off" />
      </div>

      ${droppedHtml}
      ${recentHtml}
    </div>
  `;

  if (!introPending) {
    playWriteLabel(document.getElementById("home-ask"), !saving() && state.settings.animations !== false);
  }

  const stage = document.getElementById("home-stage");
  const linkInput = document.getElementById("home-link");

  const browse = async () => {
    const p = await pickFile({
      title: t("drop.choose"),
      filters: [{ name: t("drop.supported"), extensions: [...VIDEO_EXTS, ...AUDIO_EXTS, ...IMG_EXTS] }],
    });
    if (p) await handleDroppedPaths([p]);
    else if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
  };

  stage.addEventListener("click", (e) => { if (e.target !== linkInput) browse(); });
  stage.addEventListener("keydown", (e) => {
    if (e.target !== linkInput && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); browse(); }
  });
  linkInput.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    const val = linkInput.value.trim();
    if (!val) return;
    if (!(await invoke("validate_url", { raw: val }))) { shakeError(linkInput); showToast(t("dl.bad_url")); return; }
    state.download.url = val;
    state.download.meta = null;
    sounds.nav();
    navigate("download");
  });

  document.getElementById("clear-history")?.addEventListener("click", async () => {
    const confirmed = await showConfirmDialog({
      title: t("pal.recent"), message: t("history.confirm_clear"), confirmText: t("common.clear"),
    });
    if (!confirmed) return;
    try {
      await invoke("clear_history");
      state.history = [];
      if (state.activePage === "home") renderPage(false);
    } catch (err) { showToast(String(err)); }
  });
  document.getElementById("home-clear-file")?.addEventListener("click", () => { state.homeFile = null; renderPage(false); });
  ws.querySelectorAll("[data-open-tool]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.openTool;
      sounds.nav();
      if (f) {
        if (pid === "compress") state.compress.file = f;
        else if (pid === "convert") state.convert.file = f;
        else if (pid === "cut") {
          const mod = await ensureChunk("media");
          mod?.loadFileIntoCut(f);
          return;
        }
        else if (pid === "speed") state.speed.file = f;
        else if (pid === "vertical") state.vertical.file = f;
        else if (pid === "gif") { state.gif.file = f; state.gif.start = 0; state.gif.end = Math.min(10, Number((f.duration || 0).toFixed(1))); }
        else if (pid === "normalize") state.normalize.file = f;
        else if (pid === "images") state.images.files = [f.path];
        else if (PAGE_TO_CHUNK[pid] === "ai") {
          const mod = await ensureChunk("ai");
          mod?.loadFileIntoAi(pid, f);
        }
      }
      navigate(pid);
    });
  });
  ws.querySelectorAll("[data-reveal]").forEach((b) => {
    b.addEventListener("click", () => invoke("cmd_reveal_file", { path: b.dataset.reveal }).catch((e) => showToast(String(e))));
  });
}

const settingsTabs = [
  ["general", "set.general"], ["look", "set.look"], ["effects", "set.effects"],
  ["files", "set.files"], ["system", "set.system"], ["about", "set.about"],
];
let currentSettingsTab = "general";

function bindSettingsTabs(ws) {
  const bar = ws.querySelector(".pref-tabs");
  const tabs = [...bar.querySelectorAll("[role=tab]")];
  const select = (target, user = false) => {
    currentSettingsTab = target.dataset.pref;
    syncHardwareTimer();
    for (const tab of tabs) {
      const active = tab === target;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      panel.classList.toggle("pref-enter", active && user);
      panel.hidden = !active;
    }
    if (currentSettingsTab === "system") {
      if (lastHwSnapshot) renderSettingsHw(lastHwSnapshot);
      pollSettingsHw();
    }
    if (user) {
      closeAllSelectMenus(false);
      target.focus({ preventScroll: true });
      syncAllRanges(ws);
      alignPanelCorner(ws);
      syncSegmentedBars(ws);
    }
    const x = target.getBoundingClientRect(), bounds = bar.getBoundingClientRect();
    if (x.left < bounds.left || x.right > bounds.right) {
      bar.scrollLeft += x.left < bounds.left ? x.left - bounds.left : x.right - bounds.right;
    }
  };
  tabs.forEach((tab, i) => {
    tab.onclick = () => select(tab, true);
    tab.onkeydown = e => {
      const step = state.locale.rtl ? -1 : 1;
      const next = { ArrowRight: i + step, ArrowLeft: i - step, Home: 0, End: tabs.length - 1 }[e.key];
      if (next == null) return;
      e.preventDefault();
      e.stopPropagation();
      select(tabs[(next + tabs.length) % tabs.length], true);
    };
  });
  select(tabs.find(tab => tab.dataset.pref === currentSettingsTab) || tabs[0]);
}

function renderSettings(ws) {
  const s = state.settings;
  const ff = state.ffmpeg;
  const curOut = s.output_dir || state.desktopDir;
  const pStyles = [
    ["off", tOr("set.ps.none", "Off")],
    ["stars", tOr("set.ps.stars", "Stars")],
    ["sakura", tOr("set.ps.sakura", "Sakura petals")],
    ["autumn", tOr("set.ps.autumn", "Autumn leaves")],
    ["snow", tOr("set.ps.snow", "Snow")],
    ["hearts", tOr("set.ps.hearts", "Hearts")],
    ["network", tOr("set.ps.network", "Network")],
  ];
  const curP = s.particles ? (s.particle_style || "stars") : "off";
  const fontSz = Number(s.font_size) || 10;
  const special = getSpecialTheme(s);
  const isUfuk = special === "ufuk";
  const stdThemes = state.themes.filter((th) => th.id !== "uwu");
  const curStd = stdThemes.find((th) => th.id === s.theme) || stdThemes[0] || state.themes[0];
  const morphOn = s.animations !== false && s.morph !== false;
  const morphMs = Math.max(300, Math.min(1500, Number(s.morph_ms) || 540));

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("settings")}

      <div class="card preferences">
        <div class="pref-tabs" role="tablist" aria-label="${esc(t("nav.settings"))}">
          ${settingsTabs.map(([key, label]) => `<button type="button" role="tab" id="tab-${key}" data-pref="${key}" aria-controls="prefs-${key}">${esc(t(label))}</button>`).join("")}
        </div>
        <section class="pref-panel" id="prefs-general" role="tabpanel" aria-labelledby="tab-general">
        <h2 class="section-title">${esc(t("set.startup"))}</h2>
          <div class="pref-row">
            <label class="field-label" for="set-lang">${esc(t("set.language"))}</label>
            <select id="set-lang" class="line-select">
              <option value="" ${!s.language ? "selected" : ""}>${esc(tOr("set.sys_lang", "System ({code})", { code: state.locale.lang.toUpperCase() }))}</option>
              ${state.locale.available.map((l) => `<option value="${l.code}" ${s.language === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}
            </select>
          </div>
          <div class="pref-row">
            <label class="field-label" for="set-start">${esc(tOr("set.start_page", "On startup"))}</label>
            <select id="set-start" class="line-select">
              <option value="home" ${(s.start_page || "home") === "home" ? "selected" : ""}>${esc(tOr("set.sp.home", "Home"))}</option>
              <option value="last" ${s.start_page === "last" ? "selected" : ""}>${esc(tOr("set.sp.last", "Last tool I used"))}</option>
            </select>
          </div>
          ${toggleRowHtml("sw-autostart", tOr("set.autostart", "Start with the computer, quietly in the tray"), Boolean(s.autostart))}
          ${toggleRowHtml("sw-tray", tOr("set.tray", "Keep running in the tray when the window is closed"), Boolean(s.close_to_tray))}
        <h2 class="section-title">${esc(t("set.sound"))}</h2>
            ${toggleRowHtml("sw-snd", tOr("set.ui_sounds", "Interface sounds"), s.ui_sounds !== false)}
          <div class="pref-row">
            <label for="set-sstyle">${esc(t("set.sound_style"))}</label>
            <div class="pref-combo">
            <select id="set-sstyle" class="line-select" aria-label="${esc(tOr("set.ui_sounds", "Interface sounds"))}" style="min-width:96px">
              <option value="new" ${(s.sound_style || "new") === "new" ? "selected" : ""}>${esc(tOr("set.snd.new", "Cinematic"))}</option>
              <option value="classic" ${s.sound_style === "classic" ? "selected" : ""}>${esc(tOr("set.snd.classic", "Classic"))}</option>
            </select>
            <input type="range" id="set-svol" aria-label="${esc(t("set.volume"))}" class="range-slider" aria-label="${esc(tOr("set.ui_sounds", "Interface sounds"))}" min="0" max="40" value="${s.ui_volume ?? 8}" style="width:92px" />
            </div>
          </div>
          ${toggleRowHtml("sw-notify", tOr("set.system_notify", "Show a desktop notification when a job finishes in the background"), s.system_notify !== false)}
        </section>
        <section class="pref-panel" id="prefs-look" role="tabpanel" aria-labelledby="tab-look">
        <h2 class="section-title">${esc(t("set.theme"))}</h2>
          <div class="pref-row">
            <label class="field-label" for="set-theme">${esc(t("set.theme"))}</label>
            <select id="set-theme" class="line-select">
              ${stdThemes.map((th) => `<option value="${th.id}" ${(curStd?.id || s.theme) === th.id ? "selected" : ""}>${esc(t(`theme.${th.id}`))}</option>`).join("")}
            </select>
          </div>
          <div class="pref-row">
            <label class="field-label" for="set-special">${esc(tOr("set.special_theme", "Special theme"))}</label>
            <select id="set-special" class="line-select">
              <option value="none" ${special === "none" ? "selected" : ""}
                data-preview-kind="none"
                data-preview-bg="${esc(curStd?.bg || "#18191c")}"
                data-preview-accent="${esc(curStd?.accent || "#d8394e")}"
                data-preview-g1="${esc(curStd?.glow?.[0] ? hexRgba(curStd.glow[0], curStd.dark ? 0.65 : 0.85) : "transparent")}"
                data-preview-g2="${esc(curStd?.glow?.[1] ? hexRgba(curStd.glow[1], curStd.dark ? 0.55 : 0.75) : "transparent")}"
                data-preview-light="${curStd && !curStd.dark ? "1" : "0"}"
                data-preview-sub="${esc(tOr("theme.prev.none", "Uses your chosen standard color palette"))}">${esc(tOr("theme.special_none", "Off (Standard theme)"))}</option>
              <option value="ufuk" ${special === "ufuk" ? "selected" : ""}
                data-preview-kind="ufuk"
                data-preview-sub="${esc(tOr("theme.prev.ufuk", "Live horizon shader & music sync"))}">${esc(tOr("theme.ufuk", "Ufuk (Horizon)"))}</option>
              <option value="uwu" ${special === "uwu" ? "selected" : ""}
                data-preview-kind="uwu"
                data-preview-light="1"
                data-preview-sub="${esc(tOr("theme.prev.uwu", "Pastel pink theme & floating hearts"))}">${esc(t("theme.uwu"))}</option>
              <option value="cloud" ${special === "cloud" ? "selected" : ""}
                data-preview-kind="cloud" data-preview-light="1"
                data-preview-sub="${esc(t("theme.prev.cloud"))}">${esc(t("theme.cloud"))}</option>
              <option value="earth" ${special === "earth" ? "selected" : ""}
                data-preview-kind="earth"
                data-preview-img="assets/themes/earth.webp"
                data-preview-sub="${esc(tOr("theme.prev.earth", "Real NASA Artemis II photo"))}">${esc(tOr("theme.earth", "Earth"))}</option>
              <option value="moon" ${special === "moon" ? "selected" : ""}
                data-preview-kind="moon"
                data-preview-img="assets/themes/moon.webp"
                data-preview-sub="${esc(tOr("theme.prev.moon", "Real NASA LRO crater photo"))}">${esc(tOr("theme.moon", "Moon"))}</option>
            </select>
          </div>
        ${
          isUfuk
            ? `
            <div class="pref-row">
              <span class="muted-text" style="font-size:0.9333rem">${esc(t("set.ufuk_shape"))}</span>
              <select id="set-shape" class="line-select" style="min-width:128px">
                <option value="sphere" ${(s.ufuk_shape || "sphere") === "sphere" ? "selected" : ""}>${esc(tOr("set.us.sphere", "Sphere"))}</option>
                <option value="planet" ${s.ufuk_shape === "planet" ? "selected" : ""}>${esc(tOr("set.us.planet", "Planet"))}</option>
                <option value="wave" ${s.ufuk_shape === "wave" ? "selected" : ""}>${esc(tOr("set.us.wave", "Wave"))}</option>
              </select>
            </div>
              ${toggleRowHtml("sw-glassbox", t("set.glass_box"), Boolean(s.glass_box))}
            ` : ""}
        <h2 class="section-title">${esc(t("set.font"))}</h2>
          <div class="pref-row">
            <label class="field-label" for="set-font">${esc(tOr("set.font", "Font"))}</label>
            <select id="set-font" class="line-select">
              <option value="auto" ${(s.font_family || "auto") === "auto" ? "selected" : ""}>${esc(tOr("set.font_auto", "Automatic ({name})", { name: "Montserrat" }))}</option>
              <option value="segoe" ${s.font_family === "segoe" ? "selected" : ""}>Segoe UI</option>
              <option value="system" ${s.font_family === "system" ? "selected" : ""}>${esc(tOr("set.font_sys", "System default"))}</option>
            </select>
          </div>
          <div class="pref-row">
            <span class="field-label">${esc(tOr("set.font_size", "Text size"))}</span>
            <div class="segmented" data-seg-key="set-fsz" style="margin-bottom:0">
              ${[[9, tOr("set.size.s", "Small")], [10, tOr("set.size.m", "Normal")], [11, tOr("set.size.l", "Large")], [12, tOr("set.size.xl", "Extra large")]].map(([pt, lbl]) => `
                <button type="button" class="seg-btn" data-fsz="${pt}" aria-pressed="${fontSz === pt}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
        </section>
        <section class="pref-panel" id="prefs-effects" role="tabpanel" aria-labelledby="tab-effects">
        <h2 class="section-title">${esc(t("set.motion"))}</h2>
          ${toggleRowHtml("sw-calm", t("set.calm"), Boolean(s.calm))}
          ${toggleRowHtml("sw-anim", t("set.animations"), s.animations !== false)}
          <div class="pref-row">
            <label class="field-label" for="set-smooth">${esc(tOr("set.smooth", "Smoothness"))}</label>
            <select id="set-smooth" class="line-select">
              <option value="quality" ${(s.smoothness || "quality") === "quality" ? "selected" : ""}>${esc(tOr("set.sm.quality", "Quality (60 fps)"))}</option>
              <option value="native" ${s.smoothness === "native" ? "selected" : ""}>${esc(tOr("set.sm.natural", "Natural (native rate)"))}</option>
              <option value="eco" ${s.smoothness === "eco" ? "selected" : ""}>${esc(tOr("set.sm.eco", "Ultra performance"))}</option>
            </select>
          </div>
            ${toggleRowHtml("sw-morph", tOr("set.morph", "Morph between pages"), s.morph !== false)}
            <div class="pref-row morph-speed-ctrl ${morphOn ? "" : "is-dim"}" id="morph-speed-wrap" title="${esc(tOr("set.morph_speed", "Morph duration"))} (300–1500 ms)">
              <span class="muted-text" style="font-size:0.8889rem">${esc(tOr("set.morph_speed", "Speed"))}</span>
              <input type="range" id="set-morphms" class="range-slider" aria-label="${esc(tOr("set.morph_speed", "Morph duration"))}" min="300" max="1500" step="20" value="${morphMs}" ${morphOn ? "" : "disabled"} style="width:118px" />
              <span class="muted-text mono" id="set-morphv" style="font-size:0.8741rem;min-width:52px">${morphMs} ms</span>
            </div>
        <h2 class="section-title">${esc(t("set.visual_effects"))}</h2>
          <div class="pref-row">
            <label class="field-label" for="set-pstyle">${esc(t("set.bg_effect"))}</label>
            <select id="set-pstyle" class="line-select">
              ${pStyles.map(([k, lbl]) => `<option value="${k}" ${curP === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div class="pref-row">
            <label for="set-active-bar">${esc(tOr("set.immersive_active_bar", "Immersive Active Bar"))}</label>
            <select id="set-active-bar" class="line-select" aria-label="Immersive Active Bar">
              ${[["glass","Liquid Glass Focus"],["silk","Silk Transition"],["strands","Light Strands"],["off",tOr("set.ps.none","Off")]]
                .map(([id,name]) => `<option value="${id}" ${activeBarStyle(s) === id ? "selected" : ""}>${esc(name)}</option>`).join("")}
            </select>
          </div>
          ${toggleRowHtml("sw-halftone", tOr("set.moon_halftone", "Halftone during processing"), s.moon_halftone !== false)}
          ${isUfuk ? `
                ${toggleRowHtml("sw-viz", tOr("set.visualizer", "Music visualizer").split(/[（(]/)[0].trim(), s.visualizer !== false)}
                <div class="pref-row morph-speed-ctrl ${s.visualizer !== false ? "" : "is-dim"}" id="viz-sens-wrap" title="${esc(tOr("set.viz_sens", "Visualizer sensitivity"))}">
                  <label for="set-vizs">${esc(t("set.viz_sens"))}</label>
                  <input type="range" id="set-vizs" class="range-slider" aria-label="${esc(tOr("set.viz_sens", "Visualizer sensitivity"))}" min="0" max="100" value="${s.viz_sensitivity ?? 70}" ${s.visualizer !== false ? "" : "disabled"} style="width:118px" />
                  <span class="muted-text mono" id="set-vizv" style="font-size:0.8741rem;min-width:36px">${s.viz_sensitivity ?? 70}%</span>
                </div>
          ` : ""}
        </section>
        <section class="pref-panel" id="prefs-files" role="tabpanel" aria-labelledby="tab-files">
        <h2 class="section-title">${esc(t("set.output"))}</h2>
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div>
            <div class="mono" style="font-size:0.9481rem">${esc(curOut)}</div>
          </div>
          <div class="row-inline">
            <button type="button" class="btn-outline" id="btn-pick-out">${esc(t("drop.pick_folder"))}</button>
            ${s.output_dir ? `<button type="button" class="btn-ghost" id="btn-reset-out">${esc(t("common.clear"))}</button>` : ""}
          </div>
        </div>
          ${toggleRowHtml("sw-openafter", tOr("set.open_after", "Show the file in its folder when a task finishes"), Boolean(s.open_folder_after))}
        </section>
        <section class="pref-panel" id="prefs-system" role="tabpanel" aria-labelledby="tab-system">
        <h2 class="section-title">${esc(t("set.ffmpeg"))}</h2>
        ${
          !ff
            ? `<p class="muted-text">${esc(t("common.reading"))}</p>`
            : ff.found
              ? `<p class="status-ok" style="margin:0 0 4px;font-size:0.9481rem">${esc(t("set.ff_found", { path: ff.path }))}</p>
                 <p class="muted-text mono" style="margin:0 0 8px">${esc(ff.version)} · GPU: ${esc(ff.hw_label)}</p>
                 ${ff.nvenc_driver_warning ? `<p class="status-warn" style="font-size:0.8889rem;margin:0 0 10px">${esc(t("set.ff_nvenc_old", { need: "610+" }))}</p>` : ""}`
              : `<p class="status-err" style="margin:0 0 10px;font-size:0.9481rem">${esc(t("set.ff_missing"))}</p>`
        }
        <div class="row-inline" style="margin-top:8px;flex-wrap:wrap">
          ${!ff?.found ? `<button type="button" class="btn-primary" id="btn-ff-dl" style="padding:8px 16px">${iconSpan("download", "xs")}<span>${esc(t("dep.ff_btn"))}</span></button>` : ""}
          <button type="button" class="btn-outline" id="btn-pick-ff">${esc(t("set.ff_pick"))}</button>
          <button type="button" class="btn-ghost" id="btn-recheck-ff">${esc(tOr("set.recheck", "Re-check"))}</button>
          ${ff?.found ? `<button type="button" class="btn-ghost" id="btn-ff-url" style="font-size:0.86rem">${esc(tOr("set.ff_github", "FFmpeg 8.0.1 (GitHub)"))}</button>` : ""}
        </div>
        <h2 class="section-title">${esc(t("set.system"))}</h2>
        <p class="muted-text mono" style="margin:4px 0 0;font-size:0.8519rem">${esc(state.dataDir)} (settings_v4.json)</p>
          <div class="pref-hardware" id="set-hw-foot"><span id="set-hw-txt"></span></div>
        </section>
        <section class="pref-panel" id="prefs-about" role="tabpanel" aria-labelledby="tab-about">
          <div class="pref-version">
            <h2>Amara Suite <span>v${esc(state.version)}</span></h2>
          <button type="button" class="btn-outline" id="btn-check-upd">${iconSpan("refresh-cw", "sm")}<span>${esc(updateState.checking ? t("upd.checking") : t("upd.check"))}</span></button>
          </div>
          ${toggleRowHtml("sw-autoupd", tOr("set.auto_update", "Check for updates automatically"), s.auto_update !== false)}
        ${updateState.statusMsg ? `<p class="muted-text" id="upd-set-status" style="margin:0 0 10px;font-size:0.8889rem">${esc(updateState.statusMsg)}</p>` : ""}
        <h2 class="section-title">${esc(t("set.licenses"))}</h2>
        <p class="muted-text" style="margin:0 0 4px">${esc(tOr("set.oss_desc1", "Amara Suite is completely free and open source. Every tool is unlimited."))}</p>
          <div class="pref-links">
            <button type="button" id="set-license">GNU GPL v3${iconSpan("external-link", "xs")}</button>
            <button type="button" id="set-notices">${esc(t("set.third_party"))}${iconSpan("external-link", "xs")}</button>
            <button type="button" id="set-gh">GitHub${iconSpan("external-link", "xs")}</button>
          </div>
          <div class="pref-community">
            <button type="button" id="set-donate">${iconSpan("heart","sm")}${esc(t("set.support"))}${iconSpan("external-link","xs")}</button>
            <button type="button" id="set-report">${iconSpan("circle-alert","sm")}${esc(t("set.report_now"))}${iconSpan("external-link","xs")}</button>
          </div>
        </section>
      </div>
    </div>
  `;

  bindSettingsTabs(ws);
  const repo = "https://github.com/AmarA032/Amara-Suite";
  document.getElementById("set-license").onclick = () => openExternal(repo + "/blob/main/LICENSE");
  document.getElementById("set-notices").onclick = () => openExternal(repo + "/blob/main/licenses/THIRD_PARTY_NOTICES.txt");
  document.getElementById("set-report").onclick = () => openExternal(repo + "/issues/new");
  document.getElementById("set-donate")?.addEventListener("click", () => openExternal("https://buymeacoffee.com/Amara032"));
  document.getElementById("set-gh")?.addEventListener("click", () => openExternal(repo));
  document.getElementById("btn-check-upd")?.addEventListener("click", () => { sounds.click(); checkForUpdates(true); });
  document.getElementById("sw-autoupd")?.addEventListener("click", () => { const next = s.auto_update === false; sounds.toggle(next); patchSettings({ auto_update: next }); });
  document.getElementById("set-lang")?.addEventListener("change", (e) => patchSettings({ language: e.target.value }));
  document.getElementById("set-theme")?.addEventListener("change", (e) => patchSettings({ theme: e.target.value, special_theme: "none", uwu: false, ufuk: false }));
  document.getElementById("set-special")?.addEventListener("change", (e) => {
    const v = e.target.value;
    sounds.click();
    patchSettings({ special_theme: v, ufuk: v === "ufuk", uwu: v === "uwu" });
  });
  document.getElementById("set-font")?.addEventListener("change", (e) => patchSettings({ font_family: e.target.value }));
  ws.querySelectorAll("[data-fsz]").forEach((b) => b.addEventListener("click", () => { sounds.click(); patchSettings({ font_size: Number(b.dataset.fsz) }); }));
  document.getElementById("set-pstyle")?.addEventListener("change", (e) => {
    const v = e.target.value;
    patchSettings(v === "off" ? { particles: false } : { particles: true, particle_style: v });
  });
  document.getElementById("set-start")?.addEventListener("change", (e) => patchSettings({ start_page: e.target.value }));
  document.getElementById("set-smooth")?.addEventListener("change", (e) => patchSettings({ smoothness: e.target.value }));
  document.getElementById("set-shape")?.addEventListener("change", (e) => { sounds.click(); patchSettings({ ufuk_shape: e.target.value }); });

  document.getElementById("sw-glassbox")?.addEventListener("click", () => { sounds.toggle(!s.glass_box); patchSettings({ glass_box: !s.glass_box }); });
  document.getElementById("sw-viz")?.addEventListener("click", () => { const next = s.visualizer === false; sounds.toggle(next); patchSettings({ visualizer: next }); });
  document.getElementById("set-vizs")?.addEventListener("input", (e) => {
    const v = Number(e.target.value);
    const lbl = document.getElementById("set-vizv");
    if (lbl) lbl.textContent = `${v}%`;
    ufuk.configure({ vizSensitivity: v });
  });
  document.getElementById("set-vizs")?.addEventListener("change", (e) => patchSettings({ viz_sensitivity: Number(e.target.value) }));
  document.getElementById("sw-calm")?.addEventListener("click", () => { sounds.toggle(!s.calm); patchSettings({ calm: !s.calm }); });
  document.getElementById("sw-anim")?.addEventListener("click", () => { const next = s.animations === false; sounds.toggle(next); patchSettings({ animations: next }); });
  document.getElementById("set-active-bar")?.addEventListener("change", (e) => {
    const style = e.target.value;
    sounds.click();
    patchSettings({ immersive_active_bar: style !== "off", active_bar_style: style });
  });
  document.getElementById("sw-halftone")?.addEventListener("click", () => {
    const next = s.moon_halftone === false;
    sounds.toggle(next);
    patchSettings({ moon_halftone: next });
  });
  document.getElementById("sw-morph")?.addEventListener("click", () => { const next = s.morph === false; sounds.toggle(next); patchSettings({ morph: next }); });
  document.getElementById("set-morphms")?.addEventListener("input", (e) => {
    const v = Math.max(300, Math.min(1500, Number(e.target.value) || 540));
    const lbl = document.getElementById("set-morphv");
    if (lbl) lbl.textContent = `${v} ms`;
    state.settings.morph_ms = v;
  });
  document.getElementById("set-morphms")?.addEventListener("change", (e) => {
    const v = Math.max(300, Math.min(1500, Number(e.target.value) || 540));
    patchSettings({ morph_ms: v });
  });
  document.getElementById("sw-snd")?.addEventListener("click", () => { const next = s.ui_sounds === false; patchSettings({ ui_sounds: next }); if (next) sounds.toggle(true); });
  document.getElementById("set-sstyle")?.addEventListener("change", (e) => { patchSettings({ sound_style: e.target.value }); sounds.click(); });
  document.getElementById("set-svol")?.addEventListener("change", (e) => { patchSettings({ ui_volume: Number(e.target.value) }); sounds.click(); });
  document.getElementById("sw-notify")?.addEventListener("click", () => { const next = s.system_notify === false; sounds.toggle(next); patchSettings({ system_notify: next }); });
  document.getElementById("sw-openafter")?.addEventListener("click", () => { sounds.toggle(!s.open_folder_after); patchSettings({ open_folder_after: !s.open_folder_after }); });
  document.getElementById("sw-tray")?.addEventListener("click", () => { sounds.toggle(!s.close_to_tray); patchSettings({ close_to_tray: !s.close_to_tray }); });
  document.getElementById("sw-autostart")?.addEventListener("click", async () => {
    const next = !s.autostart;
    sounds.toggle(next);
    try {
      const actual = await invoke("cmd_set_autostart", { enabled: next });
      state.settings.autostart = Boolean(actual);
      renderPage(false);
    } catch (err) {
      showToast(String(err));
    }
  });

  document.getElementById("btn-pick-out")?.addEventListener("click", async () => {
    const dir = await pickFolder({ title: t("set.output") });
    if (dir) await patchSettings({ output_dir: dir });
  });
  document.getElementById("btn-reset-out")?.addEventListener("click", () => patchSettings({ output_dir: "" }));
  document.getElementById("btn-pick-ff")?.addEventListener("click", async () => {
    const f = await pickFile({ title: "ffmpeg.exe", filters: [{ name: "Executable", extensions: ["exe", "*"] }] });
    if (f) { await patchSettings({ ffmpeg_path: f }); state.ffmpeg = null; await loadFfmpegStatus(true); }
  });
  document.getElementById("btn-recheck-ff")?.addEventListener("click", async () => { state.ffmpeg = null; renderPage(false); await loadFfmpegStatus(true); });
  document.getElementById("btn-ff-dl")?.addEventListener("click", async () => {
    const ok = await ensureDepsOrPrompt({ tool: "ffmpeg" }, { toastIfReady: true });
    if (ok) await loadFfmpegStatus(true);
  });
  document.getElementById("btn-ff-url")?.addEventListener("click", () => {
    openExternal(state.ffmpeg?.pinned_url || "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip");
  });
}

function alignPanelCorner(ws) {
  const wrap = ws.querySelector(".page-wrap");
  const panel = wrap?.firstElementChild;
  if (!panel?.matches(".glass-stage, .drop-zone.is-glass-drop, .card")) return;
  // Use layout widths so a running Morph transform cannot skew the inset.
  const style = getComputedStyle(ws);
  const gutter = parseFloat(style.paddingInlineStart);
  const frame = parseFloat(style.borderStartStartRadius);
  const normal = parseFloat(getComputedStyle(panel).borderEndStartRadius);
  const gap = (ws.clientWidth - wrap.offsetWidth) / 2;
  // Stay concentric near the rail. Ease both the extra inset and the arc
  // back to their ordinary values as the centred panel moves away.
  const extra = Math.max(0, gap - gutter);
  const t = Math.min(1, Math.max(0, extra - 8) / 48);
  const weight = 1 - t * t * (3 - 2 * t);
  const radius = normal + Math.max(0, frame - gap - 1 - normal) * weight;
  wrap.style.setProperty("--corner-offset", extra * weight + "px");
  panel.style.borderStartStartRadius = weight ? radius + "px" : "";
}

function renderPage(isNavigation = false) {
  if (saving()) return;
  closeAllSelectMenus(false);
  const ws = document.getElementById("workspace");
  // On in-page updates, preserve scroll offset and open `<details>` boxes (prevents blink + jump-to-top!)
  const savedScroll = isNavigation ? 0 : ws.scrollTop;
  const openDetailsIds = new Set();
  if (!isNavigation) {
    wsScrollbar?.cancel?.();
    ws.querySelectorAll("details[id][open]").forEach((d) => openDetailsIds.add(d.id));
  }
  const reqChunk = PAGE_TO_CHUNK[state.activePage];
  if (reqChunk && !loadedChunks[reqChunk]) {
    const targetPage = state.activePage;
    ensureChunk(reqChunk).then(() => {
      if (state.activePage === targetPage) renderPage(isNavigation);
    });
    return;
  }
  // Keep WebGL2 glass slabs warm in pool BEFORE innerHTML replaces the workspace DOM (zero shader recompile!)
  // Remove the previous preset IDs before binding a freshly rendered page.
  const head = document.getElementById("studio-head");
  const previousMotion = captureMotion(ws, state.activePage);
  head.replaceChildren();
  releaseGlassDropZones(ws);
  const mMedia = loadedChunks.media;
  const mImg = loadedChunks.image_tools;
  const mPro = loadedChunks.pro_tools;
  const mAi = loadedChunks.ai;
  const mTools = loadedChunks.tools;
  const mFun = loadedChunks.fun;
  switch (state.activePage) {
    case "home": renderHome(ws); break;
    case "download": mMedia.renderDownload(ws); break;
    case "compress": mMedia.renderCompress(ws); break;
    case "convert": mMedia.renderConvert(ws); break;
    case "cut": mMedia.renderCut(ws); break;
    case "speed": mMedia.renderSpeed(ws); break;
    case "vertical": mMedia.renderVertical(ws); break;
    case "gif": mMedia.renderGif(ws); break;
    case "normalize": mMedia.renderNormalize(ws); break;
    case "images": mImg.renderImages(ws); break;
    case "lut": mPro.renderLut(ws); break;
    case "exif": mPro.renderExif(ws); break;
    case "qr": mImg.renderQr(ws); break;
    case "dedupe": mPro.renderDedupe(ws); break;
    case "enhance": mAi.renderEnhance(ws); break;
    case "subtitles": mAi.renderSubtitles(ws); break;
    case "interpolate": mAi.renderInterpolate(ws); break;
    case "upscale": mAi.renderUpscale(ws); break;
    case "vocals": mAi.renderVocals(ws); break;
    case "bgremove": mAi.renderBgRemove(ws); break;
    case "erase": mAi.renderErase(ws); break;
    case "clicker": mTools.renderClicker(ws); break;
    case "pomodoro": mTools.renderPomodoro(ws); break;
    case "calculator": mTools.renderCalculator(ws); break;
    case "drive": mTools.renderDrive(ws); break;
    case "love": mFun.renderLove(ws); break;
    case "coin": mFun.renderCoin(ws); break;
    case "random": mFun.renderRandom(ws); break;
    case "wheel": mFun.renderWheel(ws); break;
    case "mines": mFun.renderMines(ws); break;
    case "snake": mFun.renderSnake(ws); break;
    case "settings": renderSettings(ws); break;
    default: renderHome(ws); break;
  }

  // Keep the original nodes and their handlers while only the tool body scrolls.
  const heading = ws.querySelector(".page-header, .home-greeting");
  if (heading) head.append(heading);
  hooks.syncPower();
  jobOverlay.sync();
  alignPanelCorner(ws);

  // Skip page-entry fade/slide animation on in-page re-renders so clicking controls never flashes/reloads
  const wrap = ws.querySelector(".page-wrap");
  if (wrap && !isNavigation) {
    wrap.classList.add("no-enter");
  }
  if (!isNavigation && openDetailsIds.size > 0) {
    for (const id of openDetailsIds) {
      const det = document.getElementById(id);
      if (det && det.tagName === "DETAILS") det.open = true;
    }
  }

  // Mount in-element WebGL2 optical glass drop zones, custom dropdowns, smooth disclosures & sliders
  mountGlassDropZones(ws);
  upgradeSelects(ws);
  upgradeNumberInputs(ws);
  upgradeSmoothDetails(ws);
  syncAllRanges(ws);
  syncSegmentedBars(ws);
  restoreMotion(ws, previousMotion, state.jobs[state.activePage]?.result);
  snow.layout(state.activePage);

  // Restore exact scroll position synchronously (before browser paints) & re-clamp after layout
  if (!isNavigation && savedScroll > 0) {
    ws.scrollTop = savedScroll;
  }

  // Hand off optical glass refraction cleanly to in-element `glass-refract.js` (0px scroll lag on Home & all tools)
  ufuk.setGlassTarget(null, { lens: 0.0, boost: 0.0, glide: false });

  requestAnimationFrame(() => {
    if (!isNavigation && savedScroll > 0) {
      ws.scrollTop = Math.min(savedScroll, Math.max(0, ws.scrollHeight - ws.clientHeight));
      wsScrollbar?.resetTop?.();
    }
    refreshScrollbars();
  });
}

/* --------------------------------------------------------------------------
   Command Palette (Ctrl+K)
   -------------------------------------------------------------------------- */
function openPalette() {
  state.palette.open = true;
  state.palette.query = "";
  state.palette.idx = 0;
  document.getElementById("palette-overlay").hidden = false;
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
    return `${p.id} ${t(`nav.${p.id}`)} ${t(`page.${p.id}.title`)} ${t(`page.${p.id}.sub`)}`.toLowerCase().includes(q);
  });
  state.palette.results = list;
  if (state.palette.idx >= list.length) state.palette.idx = Math.max(0, list.length - 1);

  const el = document.getElementById("palette-list");
  if (!list.length) {
    el.innerHTML = `<div class="muted-text" style="padding:18px;text-align:center">${esc(t("pal.none"))}</div>`;
    return;
  }
  el.innerHTML = list.map((p, i) => `
    <button type="button" class="pal-item ${i === state.palette.idx ? "is-selected" : ""}" data-pal-idx="${i}">
      ${iconSpan(p.icon, "sm")}
      <div>
        <span>${esc(t(`nav.${p.id}`))}</span>
        <span class="pal-sub">${esc(t(`page.${p.id}.sub`))}</span>
      </div>
      <span class="pal-tag">${p.cat && p.cat !== "top" ? esc(t(`cat.${p.cat}`)) : ""}</span>
    </button>`).join("");

  el.querySelectorAll("[data-pal-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = list[Number(btn.dataset.palIdx)];
      closePalette();
      if (target) { sounds.nav(); navigate(target.id); }
    });
  });
}

/* --------------------------------------------------------------------------
   Global Chrome, Tactile Feel Hooks, Events & Boot
   -------------------------------------------------------------------------- */
function bindChrome() {
  document.getElementById("win-min").addEventListener("click", () => winApi.minimize());
  document.getElementById("win-max").addEventListener("click", () => winApi.toggleMaximize());
  document.getElementById("win-close").addEventListener("click", () => winApi.close());
  const drag = document.getElementById("drag-region");
  drag.addEventListener("mousedown", (e) => { if (e.buttons === 1 && e.detail === 1) winApi.startDragging(); });
  drag.addEventListener("dblclick", () => winApi.toggleMaximize());

  document.getElementById("brand-home").addEventListener("click", () => { sounds.nav(); navigate("home"); });
  document.getElementById("nav-settings").addEventListener("click", () => { sounds.nav(); navigate("settings"); });
  document.getElementById("open-palette").addEventListener("click", () => { sounds.click(); openPalette(); });
  document.getElementById("btn-tasks").addEventListener("click", () => { sounds.click(); setDrawerOpen(!state.drawerOpen); });
  document.getElementById("task-close-btn").addEventListener("click", () => setDrawerOpen(false));
  document.getElementById("task-clear-btn").addEventListener("click", () => {
    state.tasks = state.tasks.filter((x) => x.status === "running");
    renderTaskDrawer();
  });
  document.getElementById("wd-select")?.addEventListener("change", (e) => {
    whenDoneAction = e.target.value || "nothing";
  });
  document.getElementById("wd-now-btn")?.addEventListener("click", () => { sounds.click(); runWhenDoneNow(); });
  document.getElementById("wd-cancel-btn")?.addEventListener("click", () => { sounds.click(); cancelWhenDoneCountdown(); });
  document.getElementById("btn-calm").addEventListener("click", () => {
    const next = !state.settings.particles;
    sounds.toggle(next);
    patchSettings({ particles: next });
  });

  const ws = document.getElementById("workspace");
  const nav = document.getElementById("side-nav");
  bindGlobalFeel();
  bindFocusRing();
  const edge = document.querySelector(".edge-softness");
  new ResizeObserver(([entry]) => {
    const height = entry.borderBoxSize[0].blockSize;
    edge.style.setProperty("--cap", height + "px");
    document.getElementById("studio").style.setProperty("--heading-height", height + "px");
    document.getElementById("sidebar").style.setProperty("--heading-height", height + "px");
  }).observe(document.getElementById("studio-head"));
  wsScrollbar = bindSmoothScroll(ws);
  navScrollbar = bindSmoothScroll(nav);
  bindCardRimLight(ws);

  document.addEventListener("click", (e) => {
    if (!saving() && state.settings.uwu && e.clientX > 0 && e.clientY > 0) spawnUwuBubble(e.clientX, e.clientY);
  });

  ws.addEventListener("scroll", () => ufuk.snapGlass(), { passive: true });
  window.addEventListener("resize", () => {
    alignPanelCorner(ws);
    requestAnimationFrame(() => {
      syncSegmentedBars(ws);
      refreshScrollbars();
    });
  }, { passive: true });

  const ov = document.getElementById("palette-overlay");
  const inp = document.getElementById("palette-input");
  ov.addEventListener("click", (e) => { if (e.target === ov) closePalette(); });
  inp.addEventListener("input", () => { state.palette.query = inp.value; state.palette.idx = 0; renderPaletteList(); });

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      state.palette.open ? closePalette() : openPalette();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
      e.preventDefault();
      setDrawerOpen(!state.drawerOpen);
      return;
    }
    if (state.palette.open) {
      if (e.key === "Escape") { e.preventDefault(); closePalette(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); state.palette.idx = Math.min(state.palette.results.length - 1, state.palette.idx + 1); renderPaletteList(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); state.palette.idx = Math.max(0, state.palette.idx - 1); renderPaletteList(); }
      else if (e.key === "Enter") { e.preventDefault(); const tg = state.palette.results[state.palette.idx]; closePalette(); if (tg) { sounds.nav(); navigate(tg.id); } }
      return;
    }
    if (e.key === "Escape" && state.drawerOpen) { setDrawerOpen(false); return; }
    if (e.key === "Escape") {
      const menu = document.querySelector("#studio-head .preset-menu:not([hidden])");
      if (menu) {
        e.preventDefault();
        menu.hidden = true;
        menu.parentElement.querySelector(".preset-btn")?.focus();
        return;
      }
    }
    if (!e.target.closest?.("input, textarea, select")) {
      if (loadedChunks.fun?.handleSnakeKey?.(e.key)) { e.preventDefault(); return; }
      if (loadedChunks.tools?.handleCalcKey?.(e.key)) { e.preventDefault(); return; }
      // Cut & Trim Studio shortcuts (1:1 v3 `cut.py`: S, Del, Space, ↑/↓ cuts, ←/→ ±1s/5s, ,/. ±1 frame, Home/End)
      if (state.activePage === "cut" && state.cut.file && !state.jobs.cut.running) {
        if (e.key.toLowerCase() === "s") { document.getElementById("cut-split")?.click(); e.preventDefault(); return; }
        if (e.key === "Delete") { document.getElementById("cut-toggle")?.click(); e.preventDefault(); return; }
        if (e.key === " ") { document.getElementById("cut-play")?.click(); e.preventDefault(); return; }
        if (e.key === "ArrowUp" && hooks.cutAction?.("prev")) { e.preventDefault(); return; }
        if (e.key === "ArrowDown" && hooks.cutAction?.("next")) { e.preventDefault(); return; }
        if (e.key === "," && hooks.cutAction?.("fback")) { e.preventDefault(); return; }
        if (e.key === "." && hooks.cutAction?.("ffwd")) { e.preventDefault(); return; }
        if (e.key === "Home" && hooks.cutAction?.("home")) { e.preventDefault(); return; }
        if (e.key === "End" && hooks.cutAction?.("end")) { e.preventDefault(); return; }
        if (e.key === "ArrowLeft" && hooks.cutAction?.(e.shiftKey ? "left5" : "left")) { e.preventDefault(); return; }
        if (e.key === "ArrowRight" && hooks.cutAction?.(e.shiftKey ? "right5" : "right")) { e.preventDefault(); return; }
      }
    }
  });
}

/* --------------------------------------------------------------------------
   Fast Zero-Hitch Startup Choreography:
   - Window stays hidden until first real frame is painted on GPU, then fades
     in natively 0 -> 100% opacity (~185ms Win32 ease-out, zero flash/hitch).
   - Non-Ufuk themes: no launch curtain — full UI arrives in one crisp breath.
   - Ufuk theme: sleek 0.60s horizon ignition bar sweep with click/key skip.
   -------------------------------------------------------------------------- */
let windowRevealSent = false;
function revealNativeWindow(animate = true, durationMs = 185) {
  if (windowRevealSent) return;
  windowRevealSent = true;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      invoke("cmd_window_ready", { animate, durationMs }).catch(() => {});
      scheduleBackgroundPreload();
    });
  });
}

function runLaunchSequence() {
  const shell = document.getElementById("shell");
  if (!shell) {
    introPending = false;
    revealNativeWindow(true, 185);
    return;
  }
  const s = state.settings;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const animOn = s.animations !== false && !reduced;
  const isUfuk = getSpecialTheme(s) === "ufuk";

  const triggerGreetingAndBrand = (allowAnim) => {
    if (!allowAnim) return;
    playWriteLabel(document.getElementById("home-ask"), true);
    const brand = document.getElementById("brand-home");
    if (brand) {
      brand.classList.remove("is-pulse");
      void brand.offsetWidth;
      brand.classList.add("is-pulse");
      setTimeout(() => brand.classList.remove("is-pulse"), 1400);
    }
  };

  if (!animOn) {
    introPending = false;
    ufuk.finishReveal(true);
    shell.classList.remove("is-launching", "is-revealing");
    document.body.dataset.intro = "done";
    revealNativeWindow(false, 0);
    return;
  }

  if (!isUfuk) {
    // Non-Ufuk themes (Moon, Earth, Dark, Light, UwU): zero curtain delay —
    // UI & space photo are already painted before native 0 -> 100% OS window fade-in!
    introPending = false;
    ufuk.finishReveal(true);
    shell.classList.remove("is-launching", "is-revealing");
    celestial.reveal(true);
    document.body.dataset.intro = "done";
    celestial.waitReady(120).finally(() => {
      revealNativeWindow(true, 190);
      requestAnimationFrame(() => triggerGreetingAndBrand(true));
    });
    return;
  }

  // Ufuk (Horizon) opening scene: fast 0.60s left-to-right horizon bar sweep -> crisp UI rise
  let shown = false;
  let eatingClick = false;
  let fadeMs = 280;
  let safetyTimer = 0;

  const onPointerDown = (e) => {
    if (shown) return;
    if (e.target.closest?.(".title-strip")) return; // keep minimize/max/close/drag responsive!
    eatingClick = true;
    e.preventDefault();
    e.stopPropagation();
    skip();
  };
  const swallowRelease = (e) => {
    if (!eatingClick) return;
    if (e.type === "click" || e.type === "pointerup") {
      if (e.type === "click") eatingClick = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const onKeyDown = (e) => {
    if (shown) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
    e.preventDefault();
    e.stopPropagation();
    skip();
  };

  const detachSkip = () => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("keydown", onKeyDown, true);
    setTimeout(() => {
      eatingClick = false;
      window.removeEventListener("pointerup", swallowRelease, true);
      window.removeEventListener("click", swallowRelease, true);
    }, 350);
  };

  const showUi = () => {
    if (shown) return;
    shown = true;
    introPending = false;
    clearTimeout(safetyTimer);
    detachSkip();

    const ms = fadeMs;
    shell.style.setProperty("--intro-ms", `${ms}ms`);
    ufuk.setGlassReveal(1.0, ms <= 260);
    void shell.offsetWidth;
    shell.classList.remove("is-launching");
    shell.classList.add("is-revealing");
    triggerGreetingAndBrand(true);

    setTimeout(() => {
      shell.classList.remove("is-revealing");
      shell.style.removeProperty("--intro-ms");
      document.body.dataset.intro = "done";
    }, ms + 50);
  };

  const skip = () => {
    if (shown) return;
    fadeMs = 160;
    ufuk.finishReveal(false);
    showUi();
  };

  document.body.dataset.intro = "horizon";
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", swallowRelease, true);
  window.addEventListener("click", swallowRelease, true);
  window.addEventListener("keydown", onKeyDown, true);

  const dur = s.calm ? 0.42 : 0.60;
  ufuk.startReveal({ onRevealed: showUi, duration: dur, threshold: 0.52 });
  revealNativeWindow(true, 160);
  safetyTimer = setTimeout(() => {
    ufuk.finishReveal(false);
    showUi();
  }, 1800);
}

async function boot() {
  bindChrome();
  let receivedWindowEvent = false;
  await listen("effects-paused", (paused) => {
    receivedWindowEvent = true;
    nativePaused = Boolean(paused);
    syncEffectVisibility();
  });
  const b = await invoke("get_bootstrap");
  if (!receivedWindowEvent) nativePaused = Boolean(b.effects_paused);
  pauseEffects(nativePaused || document.hidden);
  state.platform = b.platform;
  state.version = b.version;
  state.bootMs = b.boot_ms;
  state.dataDir = b.data_dir;
  state.desktopDir = b.desktop_dir;
  state.settings = b.settings;
  state.themes = b.themes;
  state.ufukTheme = b.ufuk_theme;
  state.specialThemes = b.special_themes || [];
  state.locale = b.locale;
  state.history = b.history || [];
  state.download.h264 = state.settings.dl_h264 !== false;
  state.clicker.hotkey = state.settings.clicker_hotkey || "f6";

  if (state.settings.start_page === "last" && state.settings.last_page) {
    const def = PAGES.find((p) => p.id === state.settings.last_page);
    if (def && def.id !== "settings") {
      state.activePage = def.id;
      if (def.cat && def.cat !== "top") state.openCat = def.cat;
    }
  }

  // Load ONLY the active startup page's chunk before first paint (Home needs 0 extra chunks!)
  await ensureChunkForPage(state.activePage);

  applyLocale();
  applyTheme();
  syncSidebarState();
  renderPage(false);
  runLaunchSequence();

  async function openAtHome(paths) {
    if (!paths?.length) return;
    restorePower();
    await navigate("home");
    await handleDroppedPaths(paths);
  }
  const drainFiles = async () => openAtHome(await invoke("take_open_files"));

  let lastTaskbarTs = 0;
  await Promise.all([
    listen("mini-restored", restorePower),
    listen("mini-cancel-countdown", () => {
      if (wdCountdownTimer) cancelWhenDoneCountdown();
    }),
    listen("files-ready", drainFiles),
    listen("already-open", () => {
      showToast(tOr("app.already_open", "Amara Suite is already running."));
    }),
    // Route live Rust job-progress & job-log events to owning slot + Task Drawer + Windows taskbar
    listen("job-progress", (p) => {
      for (const [toolId, slot] of Object.entries(state.jobs)) {
        if (!slot.running || slot.jobId !== p.job_id) continue;
        slot.pct = p.pct;
        slot.statusText = `${p.pass > 1 ? `Pass ${p.pass} · ` : ""}${p.pct.toFixed(0)}%${p.speed ? ` · ${p.speed}` : ""}${p.fps ? ` · ${p.fps}` : ""}`;
        slot.etaText = p.eta_sec != null && p.eta_sec > 0.5 ? t("job.eta", { t: fmtDur(p.eta_sec) }) : "";
        const task = state.tasks.find(x => x.jobId === p.job_id);
        if (task) task.pct = p.pct;
        if (saving()) { updateCounter(slot); break; }
        jobOverlay.progress(slot);
        const fill = document.getElementById(`pfill-${toolId}`);
        const st = document.getElementById(`pstatus-${toolId}`);
        const eta = document.getElementById(`peta-${toolId}`);
        if (fill) fill.style.width = `${slot.pct.toFixed(1)}%`;
        const progress = st && state.settings.moon_halftone === false && /^(.*?)(\d+%)(.*)$/s.exec(slot.statusText);
        if (progress) {
          let percent = st.querySelector(".cv-percent");
          if (!percent) {
            percent = document.createElement("span");
            percent.className = "cv-percent";
            st.replaceChildren(document.createTextNode(""), percent, document.createTextNode(""));
          }
          const [, prefix, value, suffix] = progress;
          st.firstChild.data = prefix;
          st.lastChild.data = suffix;
          rollNumber(percent, value);
        } else if (st) st.textContent = slot.statusText;
        if (eta) eta.textContent = slot.etaText;

        const now = performance.now();
        if (now - lastTaskbarTs >= 300) { lastTaskbarTs = now; updateTaskIndicator(); }
      }
    }),
    listen("job-log", (ev) => {
      for (const [toolId, slot] of Object.entries(state.jobs)) {
        if (slot.jobId !== ev.job_id) continue;
        appendJobLog(toolId, ev.line);
      }
    }),
    listen("clicker-state", (cs) => {
      const prev = state.clicker.running;
      state.clicker.running = Boolean(cs.running);
      state.clicker.count = Number(cs.count || 0);
      state.clicker.countdown = Number(cs.countdown || 0);
      if (prev !== state.clicker.running) {
        scheduleTrayIdle();
        sounds.toggle(state.clicker.running);
        if (state.activePage === "clicker") renderPage(false);
      } else {
        const big = document.getElementById("clk-big");
        if (big) big.textContent = state.clicker.countdown > 0 ? String(state.clicker.countdown) : state.clicker.count.toLocaleString();
        const el = document.getElementById("clk-status");
        if (el) {
          const hk = (state.clicker.hotkey || "f6").toUpperCase();
          el.textContent = state.clicker.countdown > 0
            ? `Starting in ${state.clicker.countdown}…`
            : `Running · press ${hk} to stop`;
        }
      }
    }),
    // Live system audio loopback stream (Windows WASAPI via Rust `audio_tap.rs`)
    listen("audio-viz", (frame) => {
      ufuk.pushSystemAudio(frame);
    }),
    // Live signed auto-updater progress & UI triggers
    listen("update-progress", (p) => renderUpdateProgress(p)),
  ]);
  await openAtHome(b.initial_files);
  if (isTauri()) await drainFiles();
  document.getElementById("update-pill")?.addEventListener("click", () => {
    sounds.click();
    openUpdateModal();
  });
  document.getElementById("upd-later")?.addEventListener("click", () => {
    if (updateState.applying) {
      invoke("cancel_job", { jobId: "__app_update__" }).catch(() => {});
    }
    closeUpdateModal();
  });
  document.getElementById("upd-overlay")?.addEventListener("click", (e) => {
    if (e.target.id === "upd-overlay" && !updateState.applying) closeUpdateModal();
  });
  document.getElementById("upd-action")?.addEventListener("click", () => runSelectedUpdate());

  // Quiet background update check (max once every 20h, never delays startup)
  if (isTauri() && state.settings.auto_update !== false) {
    const lastChk = Number(state.settings.update_checked || 0);
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - lastChk > 20 * 3600) {
      setTimeout(() => checkForUpdates(false), 3500);
    }
  }
  document.addEventListener("visibilitychange", syncEffectVisibility);
  syncEffectVisibility();

  // Zero-spawn hardware telemetry poller (only queries NVML + Win32 while Settings page is open)


  // Native OS Drag-and-Drop -> drives liquid glass Droplet (`u_drop`) + pulsing window edge DragGlow!
  await winApi.onDragDrop((payload) => {
    const target = document.getElementById("home-stage") || document.querySelector(".drop-zone");
    const px = payload.position?.x;
    const py = payload.position?.y;
    if (payload.type === "enter" || payload.type === "over") {
      target?.classList.add("is-drag");
      dragFx.track(px, py);
    } else if (payload.type === "leave") {
      target?.classList.remove("is-drag");
      dragFx.leave();
    } else if (payload.type === "drop") {
      target?.classList.remove("is-drag");
      dragFx.drop();
      if (payload.paths?.length) handleDroppedPaths(payload.paths, px, py);
    }
  });
}

/* --------------------------------------------------------------------------
   Signed In-App Auto-Updater (Windows NSIS `/S` + Linux atomic swap)
   -------------------------------------------------------------------------- */
const updateState = {
  info: null,
  checking: false,
  applying: false,
  statusMsg: "",
};

function syncUpdatePill() {
  const pill = document.getElementById("update-pill");
  if (!pill) return;
  if (updateState.info?.available && updateState.info.latest_version) {
    pill.textContent = t("upd.pill", { v: updateState.info.latest_version });
    pill.hidden = false;
  } else {
    pill.hidden = true;
  }
}

function renderUpdateProgress(p) {
  const prog = document.getElementById("upd-prog");
  if (!prog) return;
  prog.hidden = false;
  const pct = Math.max(0, Math.min(100, Number(p?.pct || 0)));
  const fill = document.getElementById("upd-prog-fill");
  const pctEl = document.getElementById("upd-prog-pct");
  const stageEl = document.getElementById("upd-prog-stage");
  const bytesEl = document.getElementById("upd-prog-bytes");
  if (fill) fill.style.width = `${pct.toFixed(1)}%`;
  if (pctEl) pctEl.textContent = `${pct.toFixed(0)}%`;
  if (stageEl) stageEl.textContent = p?.stage || "";
  if (bytesEl) {
    const got = Number(p?.got_bytes || 0);
    const tot = Number(p?.total_bytes || 0);
    const parts = [];
    if (tot > 0) parts.push(`${fmtBytes(got)} / ${fmtBytes(tot)}`);
    if (p?.speed) parts.push(p.speed);
    bytesEl.textContent = parts.join(" · ");
  }
}

function openUpdateModal() {
  const info = updateState.info;
  if (!info || !info.available) return;
  const overlay = document.getElementById("upd-overlay");
  if (!overlay) return;
  document.getElementById("upd-title").textContent = t("upd.title");
  document.getElementById("upd-sub").textContent = t("upd.body", {
    v: info.latest_version,
    cur: info.current_version || state.version,
  });
  const notesWrap = document.getElementById("upd-notes-wrap");
  if (info.notes && info.notes.trim()) {
    document.getElementById("upd-notes-head").textContent = t("upd.notes");
    document.getElementById("upd-notes").textContent = info.notes.trim();
    notesWrap.hidden = false;
  } else {
    notesWrap.hidden = true;
  }
  document.getElementById("upd-prog").hidden = true;
  const errEl = document.getElementById("upd-err");
  errEl.hidden = true;
  errEl.textContent = "";
  const laterBtn = document.getElementById("upd-later");
  const actBtn = document.getElementById("upd-action");
  laterBtn.textContent = t("upd.later");
  laterBtn.disabled = false;
  const canAuto = Boolean(info.can_self_update && info.signed && info.asset_url);
  actBtn.textContent = canAuto ? t("upd.now") : t("upd.open_page");
  actBtn.disabled = false;
  overlay.hidden = false;
}

function closeUpdateModal() {
  const overlay = document.getElementById("upd-overlay");
  if (overlay) overlay.hidden = true;
}

async function runSelectedUpdate() {
  const info = updateState.info;
  if (!info || updateState.applying) return;
  const canAuto = Boolean(info.can_self_update && info.signed && info.asset_url);
  if (!canAuto) {
    openExternal(info.page_url || "https://github.com/AmarA032/Amara-Suite/releases/latest");
    closeUpdateModal();
    return;
  }
  updateState.applying = true;
  const actBtn = document.getElementById("upd-action");
  const laterBtn = document.getElementById("upd-later");
  const errEl = document.getElementById("upd-err");
  actBtn.disabled = true;
  laterBtn.textContent = tOr("common.cancel", "Cancel");
  errEl.hidden = true;
  document.getElementById("upd-prog-label").textContent = t("upd.downloading", { v: info.latest_version });
  renderUpdateProgress({ pct: 1, got_bytes: 0, total_bytes: info.asset_size || 0, speed: "", stage: t("upd.verifying") });
  try {
    await invoke("cmd_apply_update", { info });
    document.getElementById("upd-prog-label").textContent = t("upd.restarting");
  } catch (err) {
    updateState.applying = false;
    actBtn.disabled = false;
    laterBtn.textContent = t("upd.later");
    const msg = String(err || "");
    if (msg !== "CANCELLED") {
      errEl.textContent = msg || t("upd.failed");
      errEl.hidden = false;
    } else {
      document.getElementById("upd-prog").hidden = true;
    }
  }
}

async function checkForUpdates(manual = false) {
  if (!manual && state.settings.auto_update === false) return;
  if (updateState.checking) return;
  updateState.checking = true;
  if (manual && state.activePage === "settings") renderPage(false);
  try {
    const info = await invoke("cmd_check_update");
    updateState.info = info;
    syncUpdatePill();
    if (info?.available) {
      updateState.statusMsg = t("upd.pill", { v: info.latest_version });
      if (manual) openUpdateModal();
    } else if (manual) {
      updateState.statusMsg = t("upd.uptodate", { v: `v${state.version}` });
      showToast(updateState.statusMsg);
    }
  } catch (err) {
    if (manual) {
      updateState.statusMsg = t("upd.check_failed");
      showToast(updateState.statusMsg);
    }
  } finally {
    updateState.checking = false;
    if (state.activePage === "settings") renderPage(false);
  }
}

void tOr;
boot();
