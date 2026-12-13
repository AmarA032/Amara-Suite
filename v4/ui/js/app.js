/**
 * Amara Suite v4.0 — Main Orchestrator (1:1 v3.0.0 Parity)
 * Connects:
 *  - Ufuk WebGL2 (with gliding optical-glass bevel on Home AND every empty tool DropZone + `u_drop` droplet!)
 *  - Keynote Magic Move page transitions (`morph.js` — matched cards glide, title letters fly along arcs!)
 *  - Once-per-session Manim `WriteLabel` on Home's serif greeting
 *  - Persistent-DOM Sidebar with silky `grid-template-rows` accordion & rubber-stretching luminous `GlowBar`
 *  - 14 live procedural vector demos (`demos.js`)
 *  - Liquid Glass knobs (`glassknob`), Ripple, 0.97 PressScale, SmoothScroll, ScrollFade, FocusRing, DragGlow, Droplet, Burst
 *  - ALL 29 / 29 live Amara Suite pages, 10 embedded locales (incl. RTL Arabic), 15 themes + Ufuk + UwU mode
 */
import { invoke, isTauri, listen, openExternal, pickFile, pickFolder, windowControls } from "./ipc.js";
import { UfukEngine } from "./ufuk-gl.js";
import { CelestialBackdrop } from "./celestial.js";
import {
  bindCardRimLight,
  bindFocusRing,
  bindGlobalFeel,
  bindSmoothScroll,
  closeAllSelectMenus,
  createDragFX,
  createGlowBarPhysics,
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
import { captureMorph, flashCurtain, playMorph, playWriteLabel } from "./morph.js";
import { attachUfukSource, mountGlassDropZones, refreshGlassTheme } from "./glass-refract.js";
import {
  AUDIO_EXTS,
  CATEGORIES,
  CAT_ICONS,
  IMG_EXTS,
  PAGES,
  VIDEO_EXTS,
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
  showToast,
  state,
  t,
  tOr,
  toggleRowHtml,
  updateTaskIndicator,
} from "./core.js";
import {
  loadFileIntoCut,
  renderCompress,
  renderConvert,
  renderCut,
  renderDownload,
  renderGif,
  renderNormalize,
  renderSpeed,
  renderVertical,
} from "./pages/media.js";
import { addImagesToBatch, renderImages, renderQr } from "./pages/image_tools.js";
import { addFilesToExif, renderDedupe, renderExif, renderLut } from "./pages/pro_tools.js";
import { handleCalcKey, renderCalculator, renderClicker, renderDrive, renderPomodoro } from "./pages/tools.js";
import {
  handleSnakeKey,
  renderCoin,
  renderLove,
  renderMines,
  renderRandom,
  renderSnake,
  renderWheel,
} from "./pages/fun.js";
import {
  loadFileIntoAi,
  renderBgRemove,
  renderEnhance,
  renderErase,
  renderInterpolate,
  renderSubtitles,
  renderUpscale,
  renderVocals,
} from "./pages/ai.js";

const ufuk = new UfukEngine(document.getElementById("ufuk-canvas"));
attachUfukSource(ufuk);
const celestial = new CelestialBackdrop();
const particles = createParticles(document.getElementById("particle-canvas"));
const dragFx = createDragFX(ufuk);
const winApi = windowControls();

hooks.ufuk = ufuk;
hooks.celestial = celestial;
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
  if (sp === "none" || sp === "ufuk" || sp === "uwu" || sp === "earth" || sp === "moon") return sp;
  if (s.uwu) return "uwu";
  if (s.ufuk) return "ufuk";
  return "none";
}

function applyTheme() {
  const s = state.settings;
  const special = getSpecialTheme(s);
  const isUwu = special === "uwu";
  const isUfuk = special === "ufuk";
  const isCelestial = special === "earth" || special === "moon";
  const targetId = isUwu ? "uwu" : s.theme;
  const th = isUfuk
    ? state.ufukTheme
    : isCelestial
      ? state.specialThemes.find((x) => x.id === special) || state.ufukTheme
      : state.themes.find((x) => x.id === targetId) || state.themes[0] || state.ufukTheme;
  if (!th) return;

  const r = document.documentElement.style;
  const dark = th.dark;
  const glass = Boolean(s.glass) && th.id !== "contrast";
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

  if ((isUfuk || isCelestial) && glass) {
    r.setProperty("--card", isCelestial ? "rgba(8,8,9,0.68)" : "rgba(6,6,7,0.66)");
    r.setProperty("--card-border", isCelestial ? "rgba(255,255,255,0.085)" : "rgba(255,255,255,0.072)");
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
    "--side-bg",
    glass && dark
      ? isCelestial
        ? "linear-gradient(180deg, rgba(0,0,0,0.52) 0%, rgba(0,0,0,0.42) 55%, rgba(0,0,0,0.28) 100%)"
        : "linear-gradient(180deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.36) 55%, rgba(0,0,0,0.20) 100%)"
      : glass
        ? isUwu
          ? "rgba(255,240,247,0.78)"
          : "rgba(242,239,235,0.82)"
        : th.side
  );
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
  document.body.classList.toggle("theme-light", !dark);
  document.body.classList.toggle("theme-uwu", isUwu);
  document.body.classList.toggle("theme-contrast", th.id === "contrast");
  document.body.classList.toggle("is-calm", Boolean(s.calm));
  document.body.classList.toggle("no-anim", s.animations === false);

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
  celestial.configure({
    mode: isCelestial ? special : null,
    calm: Boolean(s.calm),
    animOn: s.animations !== false,
    rtl: Boolean(state.locale.rtl),
  });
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

  glowBar?.setIdle(pOn);
  glowBar?.sync(false);
  refreshGlassTheme();
  if (isTauri()) {
    invoke("cmd_sync_window_frame", { bgHex: th.bg, isDark: Boolean(dark) }).catch(() => {});
  }
}

function applyLocale() {
  document.documentElement.lang = state.locale.lang;
  document.documentElement.dir = state.locale.rtl ? "rtl" : "ltr";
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
  if (bigVisual) flashCurtain(state.settings.animations !== false);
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
   PERSISTENT Sidebar DOM — silky 60fps accordion & spring-physics GlowBar!
   -------------------------------------------------------------------------- */
let sidebarBuilt = false;
let glowBar = null;
let wsScrollbar = null;
let navScrollbar = null;
let introPending = true;

function buildSidebarDOM() {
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
      syncSidebarState(true);
      glowBar?.watch(0.42);
      setTimeout(() => refreshScrollbars(), 260);
    });
  });

  syncSidebarState(false);
}

function syncSidebarState(animateBar = true) {
  if (!sidebarBuilt) return buildSidebarDOM();
  const side = document.getElementById("sidebar");
  side.querySelectorAll("[data-page]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.page === state.activePage);
  });
  side.querySelectorAll("[data-cat]").forEach((btn) => {
    const open = btn.dataset.cat === state.openCat;
    btn.setAttribute("aria-expanded", String(open));
    const tray = side.querySelector(`[data-tray="${btn.dataset.cat}"]`);
    tray?.classList.toggle("is-open", open);
  });
  requestAnimationFrame(() => glowBar?.sync(animateBar));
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
  invoke("cmd_power_action", { action: "abort_shutdown" }).catch(() => {});
}

function runWhenDoneNow() {
  const act = whenDoneAction;
  whenDoneAction = "nothing";
  const sel = document.getElementById("wd-select");
  if (sel) { sel.value = "nothing"; sel.dispatchEvent(new Event("change")); }
  if (wdCountdownTimer) { clearInterval(wdCountdownTimer); wdCountdownTimer = 0; }
  document.getElementById("wd-banner").hidden = true;
  if (act && act !== "nothing") {
    invoke("cmd_power_action", { action: act }).catch((e) => showToast(String(e)));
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

hooks.onAllJobsIdle = triggerWhenDone;

/* --------------------------------------------------------------------------
   System Audio Loopback Sync (Windows WASAPI via Rust `audio_tap.rs`)
   -------------------------------------------------------------------------- */
let audioTapWanted = null;
function syncAudioTap() {
  const s = state.settings || {};
  const isUfuk = getSpecialTheme(s) === "ufuk";
  const want = isUfuk && s.visualizer !== false && !document.hidden;
  if (want === audioTapWanted) return;
  audioTapWanted = want;
  if (!want) ufuk.clearSystemAudio();
  invoke("cmd_set_audio_tap", { enabled: want }).catch(() => {});
}

let lastHwSnapshot = null;
let hwBusy = false;
function renderSettingsHw(s) {
  const txt = document.getElementById("set-hw-txt");
  const dot = document.getElementById("set-hw-dot");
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
  if (dot) {
    dot.classList.toggle("hot", s.gpu_available ? s.gpu_temp_c >= 80 : cpu >= 90);
    dot.classList.toggle("warm", s.gpu_available ? (s.gpu_temp_c >= 68 && s.gpu_temp_c < 80) : (cpu >= 70 && cpu < 90));
  }
}

async function pollSettingsHw() {
  if (hwBusy || document.hidden || state.activePage !== "settings") return;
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
        : isDone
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
      invoke("cancel_job", { jobId: b.dataset.tkCancel });
    });
  });
  body.querySelectorAll("[data-tk-rev]").forEach((b) => {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      invoke("cmd_reveal_file", { path: b.dataset.tkRev }).catch((err) => showToast(String(err)));
    });
  });
}

function navigate(pageId) {
  const def = PAGES.find((p) => p.id === pageId);
  if (!def) return;
  const changed = pageId !== state.activePage;
  const ws = document.getElementById("workspace");
  const shouldMorph = changed && state.settings.animations !== false && state.settings.morph !== false;
  const oldSnap = shouldMorph ? captureMorph(ws) : null;

  closeAllSelectMenus(false);
  state.activePage = pageId;
  if (def.cat && def.cat !== "top") state.openCat = def.cat;
  if (changed && pageId !== "settings") {
    state.settings.last_page = pageId;
    invoke("save_settings", { patch: { last_page: pageId } }).catch(() => {});
  }
  syncSidebarState(changed);
  wsScrollbar?.setTop ? wsScrollbar.setTop(0) : (ws.scrollTop = 0);
  renderPage(changed);

  if (oldSnap) {
    const dur = Math.max(300, Math.min(1500, Number(state.settings.morph_ms) || 540));
    playMorph(oldSnap, ws, dur);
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
  if (!paths?.length) return;
  sounds.drop();
  if (clientX !== undefined && clientY !== undefined) ufuk.triggerWave(clientX, clientY);

  if (state.activePage === "images") {
    addImagesToBatch(paths);
    return;
  }
  if (state.activePage === "exif") {
    addFilesToExif(paths);
    return;
  }

  try {
    const info = await invoke("cmd_probe_media", { path: paths[0] });
    const p = state.activePage;
    if (p === "compress" && (info.kind === "video" || info.image_compressible)) { state.compress.file = info; logFileLoaded("compress", info); renderPage(false); return; }
    if (p === "convert" && (info.kind === "video" || info.kind === "audio")) { state.convert.file = info; logFileLoaded("convert", info); renderPage(false); return; }
    if (p === "cut" && (info.kind === "video" || info.kind === "audio")) { logFileLoaded("cut", info); loadFileIntoCut(info); return; }
    if (p === "speed" && (info.kind === "video" || info.kind === "audio")) { state.speed.file = info; logFileLoaded("speed", info); renderPage(false); return; }
    if (p === "vertical" && info.kind === "video") { state.vertical.file = info; logFileLoaded("vertical", info); renderPage(false); return; }
    if (p === "gif" && info.kind === "video") { state.gif.file = info; state.gif.start = 0; state.gif.end = Math.min(10, Number((info.duration || 0).toFixed(1))); logFileLoaded("gif", info); renderPage(false); return; }
    if (p === "normalize" && (info.kind === "video" || info.kind === "audio")) { state.normalize.file = info; logFileLoaded("normalize", info); renderPage(false); return; }
    if (p === "lut" && (info.kind === "video" || info.kind === "image")) { if (state.lut) state.lut.file = info; logFileLoaded("lut", info); renderPage(false); return; }
    if (loadFileIntoAi(p, info)) { logFileLoaded(p, info); renderPage(false); return; }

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
        <h2 class="section-title">${esc(t("pal.recent"))}</h2>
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
          ? ["compress", "images", "upscale", "bgremove", "erase"]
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
    playWriteLabel(document.getElementById("home-ask"), state.settings.animations !== false);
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

  document.getElementById("home-clear-file")?.addEventListener("click", () => { state.homeFile = null; renderPage(false); });
  ws.querySelectorAll("[data-open-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.openTool;
      sounds.nav();
      if (f) {
        if (pid === "compress") state.compress.file = f;
        else if (pid === "convert") state.convert.file = f;
        else if (pid === "cut") { loadFileIntoCut(f); return; }
        else if (pid === "speed") state.speed.file = f;
        else if (pid === "vertical") state.vertical.file = f;
        else if (pid === "gif") { state.gif.file = f; state.gif.start = 0; state.gif.end = Math.min(10, Number((f.duration || 0).toFixed(1))); }
        else if (pid === "normalize") state.normalize.file = f;
        else if (pid === "images") state.images.files = [f.path];
        else loadFileIntoAi(pid, f);
      }
      navigate(pid);
    });
  });
  ws.querySelectorAll("[data-reveal]").forEach((b) => {
    b.addEventListener("click", () => invoke("cmd_reveal_file", { path: b.dataset.reveal }).catch((e) => showToast(String(e))));
  });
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

      <!-- 2-column Appearance card -->
      <div class="card">
        <h2 class="section-title" style="margin-bottom:16px">${esc(t("set.look"))}</h2>

        <div class="form-grid-2" style="margin-bottom:20px">
          <div>
            <label class="field-label" for="set-lang">${esc(t("set.language"))}</label>
            <select id="set-lang" class="line-select" style="width:100%">
              <option value="" ${!s.language ? "selected" : ""}>${esc(tOr("set.sys_lang", "System ({code})", { code: state.locale.lang.toUpperCase() }))}</option>
              ${state.locale.available.map((l) => `<option value="${l.code}" ${s.language === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-start">${esc(tOr("set.start_page", "On startup"))}</label>
            <select id="set-start" class="line-select" style="width:100%">
              <option value="home" ${(s.start_page || "home") === "home" ? "selected" : ""}>${esc(tOr("set.sp.home", "Home"))}</option>
              <option value="last" ${s.start_page === "last" ? "selected" : ""}>${esc(tOr("set.sp.last", "Last tool I used"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="set-theme">${esc(t("set.theme"))}</label>
            <select id="set-theme" class="line-select" style="width:100%">
              ${stdThemes.map((th) => `<option value="${th.id}" ${(curStd?.id || s.theme) === th.id ? "selected" : ""}>${esc(t(`theme.${th.id}`))}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-special">${esc(tOr("set.special_theme", "Special theme"))}</label>
            <select id="set-special" class="line-select" style="width:100%">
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
          <div>
            <label class="field-label" for="set-font">${esc(tOr("set.font", "Font"))}</label>
            <select id="set-font" class="line-select" style="width:100%">
              <option value="auto" ${(s.font_family || "auto") === "auto" ? "selected" : ""}>${esc(tOr("set.font_auto", "Automatic ({name})", { name: "Montserrat" }))}</option>
              <option value="segoe" ${s.font_family === "segoe" ? "selected" : ""}>Segoe UI</option>
              <option value="system" ${s.font_family === "system" ? "selected" : ""}>${esc(tOr("set.font_sys", "System default"))}</option>
            </select>
          </div>
          <div>
            <span class="field-label">${esc(tOr("set.font_size", "Text size"))}</span>
            <div class="segmented" data-seg-key="set-fsz" style="margin-bottom:0">
              ${[[9, tOr("set.size.s", "Small")], [10, tOr("set.size.m", "Normal")], [11, tOr("set.size.l", "Large")], [12, tOr("set.size.xl", "Extra large")]].map(([pt, lbl]) => `
                <button type="button" class="seg-btn" data-fsz="${pt}" aria-pressed="${fontSz === pt}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <div>
            <label class="field-label" for="set-pstyle">${esc(t("set.bg_effect"))}</label>
            <select id="set-pstyle" class="line-select" style="width:100%">
              ${pStyles.map(([k, lbl]) => `<option value="${k}" ${curP === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-smooth">${esc(tOr("set.smooth", "Smoothness"))}</label>
            <select id="set-smooth" class="line-select" style="width:100%">
              <option value="quality" ${(s.smoothness || "quality") === "quality" ? "selected" : ""}>${esc(tOr("set.sm.quality", "Quality (60 fps)"))}</option>
              <option value="native" ${s.smoothness === "native" ? "selected" : ""}>${esc(tOr("set.sm.natural", "Natural (native rate)"))}</option>
              <option value="eco" ${s.smoothness === "eco" ? "selected" : ""}>${esc(tOr("set.sm.eco", "Ultra performance"))}</option>
            </select>
          </div>
        </div>

        ${
          isUfuk
            ? `
            <div class="row-inline" style="gap:14px;margin:4px 0 12px">
              <span class="muted-text" style="font-size:0.9333rem">${esc(t("set.ufuk_shape"))}</span>
              <select id="set-shape" class="line-select" style="min-width:128px">
                <option value="sphere" ${(s.ufuk_shape || "sphere") === "sphere" ? "selected" : ""}>${esc(tOr("set.us.sphere", "Sphere"))}</option>
                <option value="planet" ${s.ufuk_shape === "planet" ? "selected" : ""}>${esc(tOr("set.us.planet", "Planet"))}</option>
                <option value="wave" ${s.ufuk_shape === "wave" ? "selected" : ""}>${esc(tOr("set.us.wave", "Wave"))}</option>
              </select>
            </div>
            <div class="v3-toggle-stack">
              ${toggleRowHtml("sw-glassbox", t("set.glass_box"), Boolean(s.glass_box))}
              <div class="row-inline" style="gap:16px;flex-wrap:wrap">
                ${toggleRowHtml("sw-viz", tOr("set.visualizer", "Music visualizer").split(/[（(]/)[0].trim(), s.visualizer !== false)}
                <div class="morph-speed-ctrl ${s.visualizer !== false ? "" : "is-dim"}" id="viz-sens-wrap" title="${esc(tOr("set.viz_sens", "Visualizer sensitivity"))}">
                  <input type="range" id="set-vizs" class="range-slider" aria-label="${esc(tOr("set.viz_sens", "Visualizer sensitivity"))}" min="0" max="100" value="${s.viz_sensitivity ?? 70}" ${s.visualizer !== false ? "" : "disabled"} style="width:118px" />
                  <span class="muted-text mono" id="set-vizv" style="font-size:0.8741rem;min-width:36px">${s.viz_sensitivity ?? 70}%</span>
                </div>
              </div>
            </div>`
            : ""
        }

        <div class="v3-toggle-stack" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--side-line)">
          ${toggleRowHtml("sw-calm", t("set.calm"), Boolean(s.calm))}
          ${toggleRowHtml("sw-anim", t("set.animations"), s.animations !== false)}
          <div class="row-inline" style="gap:16px;flex-wrap:wrap">
            ${toggleRowHtml("sw-morph", tOr("set.morph", "Morph between pages"), s.morph !== false)}
            <div class="morph-speed-ctrl ${morphOn ? "" : "is-dim"}" id="morph-speed-wrap" title="${esc(tOr("set.morph_speed", "Morph duration"))} (300–1500 ms)">
              <span class="muted-text" style="font-size:0.8889rem">${esc(tOr("set.morph_speed", "Speed"))}</span>
              <input type="range" id="set-morphms" class="range-slider" aria-label="${esc(tOr("set.morph_speed", "Morph duration"))}" min="300" max="1500" step="20" value="${morphMs}" ${morphOn ? "" : "disabled"} style="width:118px" />
              <span class="muted-text mono" id="set-morphv" style="font-size:0.8741rem;min-width:52px">${morphMs} ms</span>
            </div>
          </div>
          <div class="row-inline" style="gap:14px">
            ${toggleRowHtml("sw-snd", tOr("set.ui_sounds", "Interface sounds"), s.ui_sounds !== false)}
            <select id="set-sstyle" class="line-select" aria-label="${esc(tOr("set.ui_sounds", "Interface sounds"))}" style="min-width:96px">
              <option value="new" ${(s.sound_style || "new") === "new" ? "selected" : ""}>${esc(tOr("set.snd.new", "Cinematic"))}</option>
              <option value="classic" ${s.sound_style === "classic" ? "selected" : ""}>${esc(tOr("set.snd.classic", "Classic"))}</option>
            </select>
            <input type="range" id="set-svol" class="range-slider" aria-label="${esc(tOr("set.ui_sounds", "Interface sounds"))}" min="0" max="40" value="${s.ui_volume ?? 8}" style="width:92px" />
          </div>
          ${toggleRowHtml("sw-notify", tOr("set.system_notify", "Show a desktop notification when a job finishes in the background"), s.system_notify !== false)}
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.output"))}</h2>
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div>
            <div class="mono" style="font-size:0.9481rem">${esc(curOut)}</div>
            <div class="muted-text" style="font-size:0.8889rem">${esc(t("set.output_now", { path: curOut }))}</div>
          </div>
          <div class="row-inline">
            <button type="button" class="btn-outline" id="btn-pick-out">${esc(t("drop.pick_folder"))}</button>
            ${s.output_dir ? `<button type="button" class="btn-ghost" id="btn-reset-out">${esc(t("common.clear"))}</button>` : ""}
          </div>
        </div>
        <div class="v3-toggle-stack">
          ${toggleRowHtml("sw-openafter", tOr("set.open_after", "Show the file in its folder when a task finishes"), Boolean(s.open_folder_after))}
          ${toggleRowHtml("sw-tray", tOr("set.tray", "Keep running in the tray when the window is closed"), Boolean(s.close_to_tray))}
          ${toggleRowHtml("sw-autostart", tOr("set.autostart", "Start with the computer, quietly in the tray"), Boolean(s.autostart))}
        </div>
      </div>

      <div class="card">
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
      </div>

      <div class="card">
        <h2 class="section-title" style="margin-bottom:8px">${esc(tOr("set.oss_title", "Open source · GPL-3.0"))}</h2>
        <p class="muted-text" style="margin:0 0 4px">${esc(tOr("set.oss_desc1", "Amara Suite is completely free and open source. Every tool is unlimited."))}</p>
        <p class="muted-text" style="margin:0 0 14px">${esc(tOr("set.oss_desc2", "If you find it useful, you can support the project with an optional donation or star it on GitHub."))}</p>
        <div class="row-inline" style="gap:14px;margin-bottom:14px;flex-wrap:wrap">
          <button type="button" class="btn-outline" id="btn-check-upd">${iconSpan("refresh-cw", "sm")}<span>${esc(updateState.checking ? t("upd.checking") : t("upd.check"))}</span></button>
          <button type="button" class="btn-outline" id="set-donate">${iconSpan("heart", "sm")}<span>${esc(tOr("set.donate", "Support / Donate"))}</span></button>
          <button type="button" class="btn-ghost" id="set-gh">${iconSpan("external-link", "sm")}<span>GitHub</span></button>
        </div>
        <div class="v3-toggle-stack" style="margin-bottom:12px">
          ${toggleRowHtml("sw-autoupd", tOr("set.auto_update", "Check for updates automatically"), s.auto_update !== false)}
        </div>
        ${updateState.statusMsg ? `<p class="muted-text" id="upd-set-status" style="margin:0 0 10px;font-size:0.8889rem">${esc(updateState.statusMsg)}</p>` : ""}
        <p class="muted-text" style="margin:0;padding-top:12px;border-top:1px solid var(--side-line);font-size:0.8889rem">
          Amara Suite <span class="mono">v${esc(state.version)}</span> · Rust + Tauri 2 ·
          ${PAGES.length}/${PAGES.length} · <span class="mono">${state.bootMs} ms</span>
        </p>
        <p class="muted-text mono" style="margin:4px 0 0;font-size:0.8519rem">${esc(state.dataDir)} (settings_v4.json)</p>
      </div>

      <div class="set-hw-foot" id="set-hw-foot" aria-label="System telemetry">
        <span class="hw-dot" id="set-hw-dot"></span>
        <span id="set-hw-txt">CPU · RAM</span>
      </div>
    </div>
  `;

  if (lastHwSnapshot) renderSettingsHw(lastHwSnapshot);
  pollSettingsHw();

  document.getElementById("set-donate")?.addEventListener("click", () => openExternal("https://buymeacoffee.com/Amara032"));
  document.getElementById("set-gh")?.addEventListener("click", () => openExternal("https://github.com/AmarA032/Amara-Suite"));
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

function renderPage(isNavigation = false) {
  closeAllSelectMenus(false);
  const ws = document.getElementById("workspace");
  // On in-page updates, preserve scroll offset and open `<details>` boxes (prevents blink + jump-to-top!)
  const savedScroll = isNavigation ? 0 : ws.scrollTop;
  const openDetailsIds = new Set();
  if (!isNavigation) {
    wsScrollbar?.cancel?.();
    ws.querySelectorAll("details[id][open]").forEach((d) => openDetailsIds.add(d.id));
  }
  switch (state.activePage) {
    case "home": renderHome(ws); break;
    case "download": renderDownload(ws); break;
    case "compress": renderCompress(ws); break;
    case "convert": renderConvert(ws); break;
    case "cut": renderCut(ws); break;
    case "speed": renderSpeed(ws); break;
    case "vertical": renderVertical(ws); break;
    case "gif": renderGif(ws); break;
    case "normalize": renderNormalize(ws); break;
    case "images": renderImages(ws); break;
    case "lut": renderLut(ws); break;
    case "exif": renderExif(ws); break;
    case "qr": renderQr(ws); break;
    case "dedupe": renderDedupe(ws); break;
    case "enhance": renderEnhance(ws); break;
    case "subtitles": renderSubtitles(ws); break;
    case "interpolate": renderInterpolate(ws); break;
    case "upscale": renderUpscale(ws); break;
    case "vocals": renderVocals(ws); break;
    case "bgremove": renderBgRemove(ws); break;
    case "erase": renderErase(ws); break;
    case "clicker": renderClicker(ws); break;
    case "pomodoro": renderPomodoro(ws); break;
    case "calculator": renderCalculator(ws); break;
    case "drive": renderDrive(ws); break;
    case "love": renderLove(ws); break;
    case "coin": renderCoin(ws); break;
    case "random": renderRandom(ws); break;
    case "wheel": renderWheel(ws); break;
    case "mines": renderMines(ws); break;
    case "snake": renderSnake(ws); break;
    case "settings": renderSettings(ws); break;
    default: renderHome(ws); break;
  }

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
    syncSegmentedBars(ws);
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
  const side = document.getElementById("sidebar");
  glowBar = createGlowBarPhysics(document.getElementById("glow-bar-canvas"), side, nav);
  bindGlobalFeel();
  bindFocusRing();
  wsScrollbar = bindSmoothScroll(ws);
  navScrollbar = bindSmoothScroll(nav);
  bindCardRimLight(ws);

  document.addEventListener("click", (e) => {
    if (state.settings.uwu && e.clientX > 0 && e.clientY > 0) spawnUwuBubble(e.clientX, e.clientY);
  });

  nav.addEventListener("scroll", () => glowBar?.follow(), { passive: true });
  ws.addEventListener("scroll", () => ufuk.snapGlass(), { passive: true });
  window.addEventListener("resize", () => {
    requestAnimationFrame(() => {
      glowBar?.resize();
      glowBar?.sync(false);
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
    if (!e.target.closest?.("input, textarea, select")) {
      if (handleSnakeKey(e.key)) { e.preventDefault(); return; }
      if (handleCalcKey(e.key)) { e.preventDefault(); return; }
      // Cut & Trim Studio shortcuts (1:1 v3 `cut.py`: S, Del, Space, ↑/↓ cuts, ←/→ ±1s/5s, ,/. ±1 frame, Home/End)
      if (state.activePage === "cut" && state.cut.file) {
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
   Exact v3 Startup Choreography (`main_window.py` _launch / _launch_ufuk /
   _SceneSkip + `backdrop.py` start_reveal: black -> left-to-right horizon
   ignition over 2.2s -> UI fades in at 62% over 900ms + WriteLabel draws!)
   -------------------------------------------------------------------------- */
function runLaunchSequence() {
  const shell = document.getElementById("shell");
  if (!shell) {
    introPending = false;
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
      setTimeout(() => brand.classList.remove("is-pulse"), 1600);
    }
  };

  if (!animOn) {
    introPending = false;
    ufuk.finishReveal(true);
    shell.classList.remove("is-launching", "is-revealing");
    glowBar?.sync(false);
    return;
  }

  if (!isUfuk) {
    // Non-Ufuk themes (including UwU & Porcelain): v3 520ms theme-colored Curtain lift
    ufuk.finishReveal(true);
    const curtain = document.createElement("div");
    curtain.className = "launch-curtain";
    document.body.appendChild(curtain);

    introPending = false;
    shell.style.setProperty("--intro-ms", "520ms");
    void shell.offsetWidth;
    requestAnimationFrame(() => {
      shell.classList.remove("is-launching");
      shell.classList.add("is-revealing");
      curtain.classList.add("is-out");
      celestial.reveal();
      triggerGreetingAndBrand(true);
      glowBar?.sync(false);
    });
    setTimeout(() => {
      curtain.remove();
      shell.classList.remove("is-revealing");
      shell.style.removeProperty("--intro-ms");
    }, 600);
    return;
  }

  // Ufuk (Horizon) opening scene: pure black -> horizon burns left-to-right -> UI rises at 62%
  let shown = false;
  let eatingClick = false;
  let fadeMs = 900;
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
    requestAnimationFrame(() => glowBar?.sync(false));

    setTimeout(() => {
      shell.classList.remove("is-revealing");
      shell.style.removeProperty("--intro-ms");
      document.body.dataset.intro = "done";
    }, ms + 60);
  };

  const skip = () => {
    if (shown) return;
    fadeMs = 260;
    ufuk.finishReveal(false);
    showUi();
  };

  document.body.dataset.intro = "horizon";
  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointerup", swallowRelease, true);
  window.addEventListener("click", swallowRelease, true);
  window.addEventListener("keydown", onKeyDown, true);

  const dur = s.calm ? 1.15 : 2.2;
  ufuk.startReveal({ onRevealed: showUi, duration: dur, threshold: 0.62 });
  safetyTimer = setTimeout(() => {
    ufuk.finishReveal(false);
    showUi();
  }, 5200);
}

async function boot() {
  bindChrome();
  const b = await invoke("get_bootstrap");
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

  applyLocale();
  applyTheme();
  syncSidebarState(false);
  renderPage(false);
  runLaunchSequence();

  if (Array.isArray(b.initial_files) && b.initial_files.length) {
    handleDroppedPaths(b.initial_files);
  }
  await listen("open-files", (paths) => {
    if (Array.isArray(paths) && paths.length) handleDroppedPaths(paths);
  });
  await listen("already-open", () => {
    showToast(tOr("app.already_open", "Amara Suite is already running."));
  });

  // Route live Rust job-progress & job-log events to owning slot + Task Drawer + Windows taskbar
  let lastTaskbarTs = 0;
  await listen("job-progress", (p) => {
    for (const [toolId, slot] of Object.entries(state.jobs)) {
      if (!slot.running || slot.jobId !== p.job_id) continue;
      slot.pct = p.pct;
      slot.statusText = `${p.pass > 1 ? `Pass ${p.pass} · ` : ""}${p.pct.toFixed(0)}%${p.speed ? ` · ${p.speed}` : ""}${p.fps ? ` · ${p.fps}` : ""}`;
      slot.etaText = p.eta_sec != null && p.eta_sec > 0.5 ? t("job.eta", { t: fmtDur(p.eta_sec) }) : "";
      const fill = document.getElementById(`pfill-${toolId}`);
      const st = document.getElementById(`pstatus-${toolId}`);
      const eta = document.getElementById(`peta-${toolId}`);
      if (fill) fill.style.width = `${slot.pct.toFixed(1)}%`;
      if (st) st.textContent = slot.statusText;
      if (eta) eta.textContent = slot.etaText;
      const tk = state.tasks.find((x) => x.jobId === p.job_id);
      if (tk) { tk.pct = p.pct; if (state.drawerOpen) renderTaskDrawer(); }
      const now = performance.now();
      if (now - lastTaskbarTs >= 300) { lastTaskbarTs = now; updateTaskIndicator(); }
    }
  });

  await listen("job-log", (ev) => {
    for (const [toolId, slot] of Object.entries(state.jobs)) {
      if (slot.jobId !== ev.job_id) continue;
      appendJobLog(toolId, ev.line);
    }
  });

  await listen("clicker-state", (cs) => {
    const prev = state.clicker.running;
    state.clicker.running = Boolean(cs.running);
    state.clicker.count = Number(cs.count || 0);
    state.clicker.countdown = Number(cs.countdown || 0);
    if (prev !== state.clicker.running) {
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
  });

  // Live system audio loopback stream (Windows WASAPI via Rust `audio_tap.rs`)
  await listen("audio-viz", (frame) => {
    ufuk.pushSystemAudio(frame);
  });

  // Live signed auto-updater progress & UI triggers
  await listen("update-progress", (p) => renderUpdateProgress(p));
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
  document.addEventListener("visibilitychange", () => {
    syncAudioTap();
    if (!document.hidden && state.activePage === "settings") pollSettingsHw();
  });
  syncAudioTap();

  // Zero-spawn hardware telemetry poller (only queries NVML + Win32 while Settings page is open)
  setInterval(pollSettingsHw, 1600);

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
