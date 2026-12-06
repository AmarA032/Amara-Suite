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
import {
  bindCardRimLight,
  bindFocusRing,
  bindGlobalFeel,
  bindSmoothScroll,
  createDragFX,
  createParticles,
  shakeError,
  sounds,
  spawnUwuBubble,
  syncAllRanges,
  syncSegmentedBars,
} from "./feel.js";
import { captureMorph, flashCurtain, playMorph, playWriteLabel } from "./morph.js";
import { mountDemos, refreshDemoThemes } from "./demos.js";
import {
  AUDIO_EXTS,
  CATEGORIES,
  CAT_ICONS,
  IMG_EXTS,
  PAGES,
  VIDEO_EXTS,
  esc,
  fileChipHtml,
  fmtBytes,
  fmtDur,
  hooks,
  iconSpan,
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
const particles = createParticles(document.getElementById("particle-canvas"));
const dragFx = createDragFX(ufuk);
const winApi = windowControls();

hooks.ufuk = ufuk;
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
function applyTheme() {
  const s = state.settings;
  const isUwu = Boolean(s.uwu);
  const isUfuk = Boolean(s.ufuk) && !isUwu;
  const targetId = isUwu ? "uwu" : s.theme;
  const th = isUfuk
    ? state.ufukTheme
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

  if (isUfuk && glass) {
    r.setProperty("--card", "rgba(0,0,0,0.62)");
    r.setProperty("--card-border", "rgba(255,255,255,0.072)");
  } else if (glass) {
    r.setProperty("--card", dark ? "rgba(255,255,255,0.032)" : "rgba(255,255,255,0.65)");
    r.setProperty("--card-border", dark ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.92)");
  } else {
    r.setProperty("--card", th.surface);
    r.setProperty("--card-border", th.border);
  }

  r.setProperty(
    "--side-bg",
    glass && dark
      ? "linear-gradient(180deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.36) 55%, rgba(0,0,0,0.20) 100%)"
      : glass
        ? "rgba(255,255,255,0.52)"
        : th.side
  );
  r.setProperty("--success", dark ? "#4ade80" : "#107736");
  r.setProperty("--danger", dark ? "#f87171" : "#c82323");
  r.setProperty("--warning", dark ? "#fbbf24" : "#9a5404");
  r.setProperty("--chunk", isUfuk ? "linear-gradient(90deg, #ff8c2e 0%, #ffffff 50%, #4d85ff 100%)" : th.accent);

  const g = th.glow || [];
  r.setProperty("--glow-1", g[0] ? hexRgba(g[0], dark ? 0.36 : 0.55) : "transparent");
  r.setProperty("--glow-2", g[1] ? hexRgba(g[1], dark ? 0.28 : 0.48) : "transparent");
  r.setProperty("--glow-3", g[2] ? hexRgba(g[2], dark ? 0.22 : 0.42) : "transparent");

  // Optional body font & scale
  const fsz = Number(s.font_size) || 10;
  document.documentElement.style.fontSize = fsz === 9 ? "12.5px" : fsz === 11 ? "14.5px" : fsz === 12 ? "15.5px" : "13.5px";
  const ff = s.font_family || "auto";
  r.setProperty(
    "--f-body",
    ff === "segoe"
      ? '"Segoe UI", system-ui, sans-serif'
      : ff === "system"
        ? 'system-ui, "Segoe UI", sans-serif'
        : '"Montserrat", "Segoe UI", system-ui, sans-serif'
  );

  document.body.classList.toggle("ufuk-glass-on", isUfuk && Boolean(s.glass_box));
  document.body.classList.toggle("no-anim", s.animations === false);
  document.getElementById("theme-backdrop").hidden = isUfuk;

  ufuk.configure({
    enabled: isUfuk,
    shape: s.ufuk_shape || "sphere",
    glassBox: Boolean(s.glass_box),
    calm: Boolean(s.calm),
    rtl: Boolean(state.locale.rtl),
    sidebarWidth: 220,
    visualizer: s.visualizer !== false,
    vizSensitivity: s.viz_sensitivity ?? 70,
  });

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

  refreshDemoThemes();
}

function applyLocale() {
  document.documentElement.lang = state.locale.lang;
  document.documentElement.dir = state.locale.rtl ? "rtl" : "ltr";
  document.getElementById("side-search-label").textContent = t("side.search");
  document.getElementById("side-settings-label").textContent = t("nav.settings");
  document.getElementById("task-drawer-title").textContent = t("tasks.title");
  document.getElementById("task-clear-btn").textContent = t("tasks.clear");
  document.getElementById("palette-input").placeholder = t("pal.ph");
  document.getElementById("palette-foot").innerHTML = `
    <span><span class="keycap">↑↓</span> ${esc(t("pal.k_move"))}</span>
    <span><span class="keycap">Enter</span> ${esc(t("pal.k_open"))}</span>
    <span><span class="keycap">Esc</span> ${esc(t("pal.k_close"))}</span>
  `;
  ufuk.configure({ rtl: Boolean(state.locale.rtl) });
  buildSidebarDOM(); // update text labels in new language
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
   PERSISTENT Sidebar DOM — silky 60fps accordion & liquid-stretching GlowBar!
   -------------------------------------------------------------------------- */
let sidebarBuilt = false;
let prevGlowY = null;
let glowStretchTimer = 0;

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
      syncSidebarState();
      // Keep GlowBar tracking smoothly throughout the 240ms accordion slide
      let framesLeft = 18;
      const track = () => { updateGlowBar(false); if (--framesLeft > 0) requestAnimationFrame(track); };
      requestAnimationFrame(track);
    });
  });

  syncSidebarState();
}

function syncSidebarState() {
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
  requestAnimationFrame(() => updateGlowBar(true));
}

function updateGlowBar(stretch = false) {
  const bar = document.getElementById("glow-bar");
  const nav = document.getElementById("side-nav");
  const active = nav.querySelector(".nav-item.is-active");
  if (!active) {
    bar.style.opacity = "0";
    prevGlowY = null;
    return;
  }
  const tray = active.closest(".cat-tray");
  if (tray && !tray.classList.contains("is-open")) {
    bar.style.opacity = "0";
    return;
  }
  const navRect = nav.getBoundingClientRect();
  const r = active.getBoundingClientRect();
  if (r.height < 8) { bar.style.opacity = "0"; return; }
  const y = r.top - navRect.top + nav.scrollTop + (r.height - 18) * 0.5;

  // Rubber-band vertical stretch between old active item & new active item (`sidebar.py` GlowBar!)
  if (stretch && prevGlowY !== null && Math.abs(y - prevGlowY) > 12 && state.settings.animations !== false) {
    const dist = Math.min(34, Math.abs(y - prevGlowY) * 0.32);
    const midY = y > prevGlowY ? y - dist * 0.45 : y - dist * 0.15;
    bar.style.height = `${Math.round(18 + dist)}px`;
    bar.style.transform = `translateY(${Math.round(midY)}px)`;
    clearTimeout(glowStretchTimer);
    glowStretchTimer = setTimeout(() => {
      bar.style.height = "18px";
      bar.style.transform = `translateY(${Math.round(y)}px)`;
    }, 115);
  } else {
    bar.style.height = "18px";
    bar.style.transform = `translateY(${Math.round(y)}px)`;
  }
  bar.style.opacity = "1";
  prevGlowY = y;
}

/* --------------------------------------------------------------------------
   Task Drawer (Ctrl+J)
   -------------------------------------------------------------------------- */
function setDrawerOpen(open) {
  state.drawerOpen = Boolean(open);
  document.getElementById("task-drawer").hidden = !state.drawerOpen;
  if (state.drawerOpen) renderTaskDrawer();
}

function renderTaskDrawer() {
  const body = document.getElementById("task-drawer-body");
  if (!body || !state.drawerOpen) return;
  if (!state.tasks.length) {
    body.innerHTML = `<p class="muted-text" style="font-size:12px;padding:12px 4px">${esc(t("tasks.empty"))}</p>`;
    return;
  }
  body.innerHTML = state.tasks
    .map(
      (tk) => `
      <div class="task-row">
        <span class="task-row-title">${esc(tk.title)}</span>
        <span class="task-row-sub">${esc(t(`nav.${tk.tool}`))} · ${
          tk.status === "running"
            ? `${Math.round(tk.pct)}%`
            : tk.status === "done"
              ? tk.summary || "Done"
              : tk.status
        }</span>
        ${
          tk.status === "running"
            ? `<div class="progress-track" style="margin-top:8px"><div class="progress-fill is-shimmer" style="width:${tk.pct.toFixed(1)}%"></div></div>
               <div class="row-inline" style="margin-top:6px;justify-content:flex-end">
                 <button type="button" class="btn-ghost" data-tk-cancel="${esc(tk.jobId)}" style="font-size:11px;color:var(--danger)">${esc(t("tasks.cancel"))}</button>
               </div>`
            : tk.outputPath
              ? `<div class="row-inline" style="margin-top:6px;justify-content:flex-end">
                   <button type="button" class="btn-ghost" data-tk-rev="${esc(tk.outputPath)}" style="font-size:11px">${esc(t("job.show"))}</button>
                 </div>`
              : ""
        }
      </div>`
    )
    .join("");

  body.querySelectorAll("[data-tk-cancel]").forEach((b) => {
    b.addEventListener("click", () => invoke("cancel_job", { jobId: b.dataset.tkCancel }));
  });
  body.querySelectorAll("[data-tk-rev]").forEach((b) => {
    b.addEventListener("click", () => invoke("cmd_reveal_file", { path: b.dataset.tkRev }).catch((e) => showToast(String(e))));
  });
}

function navigate(pageId) {
  const def = PAGES.find((p) => p.id === pageId);
  if (!def) return;
  const changed = pageId !== state.activePage;
  const ws = document.getElementById("workspace");
  const shouldMorph = changed && state.settings.animations !== false && state.settings.morph !== false;
  const oldSnap = shouldMorph ? captureMorph(ws) : null;

  state.activePage = pageId;
  if (def.cat && def.cat !== "top") state.openCat = def.cat;
  syncSidebarState();
  ws.scrollTop = 0;
  renderPage(false);

  if (oldSnap) {
    const dur = Number(state.settings.morph_ms) || 540;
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

  try {
    const info = await invoke("cmd_probe_media", { path: paths[0] });
    const p = state.activePage;
    if (p === "compress" && (info.kind === "video" || info.image_compressible)) { state.compress.file = info; renderPage(false); return; }
    if (p === "convert" && (info.kind === "video" || info.kind === "audio")) { state.convert.file = info; renderPage(false); return; }
    if (p === "cut" && (info.kind === "video" || info.kind === "audio")) { loadFileIntoCut(info); return; }
    if (p === "speed" && (info.kind === "video" || info.kind === "audio")) { state.speed.file = info; renderPage(false); return; }
    if (p === "vertical" && info.kind === "video") { state.vertical.file = info; renderPage(false); return; }
    if (p === "gif" && info.kind === "video") { state.gif.file = info; state.gif.start = 0; state.gif.end = Math.min(10, Number((info.duration || 0).toFixed(1))); renderPage(false); return; }
    if (p === "normalize" && (info.kind === "video" || info.kind === "audio")) { state.normalize.file = info; renderPage(false); return; }
    if (loadFileIntoAi(p, info)) { renderPage(false); return; }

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
        <div class="stage-icon">${iconSpan("upload", "lg")}</div>
        <p class="stage-title">${esc(t("home.drop"))}</p>
        <p class="stage-sub">${esc(t("home.drop_kinds"))}</p>
        <input type="text" class="stage-link-input" id="home-link" placeholder="${esc(t("home.link_ph"))}" autocomplete="off" />
      </div>

      ${droppedHtml}
      ${recentHtml}
    </div>
  `;

  playWriteLabel(document.getElementById("home-ask"), state.settings.animations !== false);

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
    ["off", "Off"],
    ["stars", "Stars"],
    ["sakura", "Sakura petals"],
    ["autumn", "Autumn leaves"],
    ["snow", "Snow"],
    ["hearts", "Hearts"],
    ["network", "Network"],
  ];
  const curP = s.particles ? (s.particle_style || "stars") : "off";
  const fontSz = Number(s.font_size) || 10;
  const isUfuk = Boolean(s.ufuk) && !s.uwu;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("settings")}

      <!-- Open Source card -->
      <div class="card">
        <h2 class="section-title" style="margin-bottom:8px">Open source · GPL-3.0</h2>
        <p class="muted-text" style="margin:0 0 4px">Amara Suite is completely free and open source. Every tool is unlimited.</p>
        <p class="muted-text" style="margin:0 0 16px">If you find it useful, you can support the project with an optional donation or star it on GitHub.</p>
        <div class="row-inline" style="gap:14px">
          <button type="button" class="btn-outline" id="set-donate">${iconSpan("heart", "sm")}<span>Support / Donate</span></button>
          <button type="button" class="btn-ghost" id="set-gh">${iconSpan("external-link", "sm")}<span>GitHub</span></button>
        </div>
      </div>

      <!-- 2-column Appearance card -->
      <div class="card">
        <h2 class="section-title" style="margin-bottom:16px">${esc(t("set.look"))}</h2>

        <div class="form-grid-2" style="margin-bottom:20px">
          <div>
            <label class="field-label" for="set-lang">${esc(t("set.language"))}</label>
            <select id="set-lang" class="line-select" style="width:100%">
              <option value="" ${!s.language ? "selected" : ""}>System (${esc(state.locale.lang.toUpperCase())})</option>
              ${state.locale.available.map((l) => `<option value="${l.code}" ${s.language === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-theme">${esc(t("set.theme"))}</label>
            <select id="set-theme" class="line-select" style="width:100%" ${isUfuk ? "disabled" : ""}>
              ${state.themes.map((th) => `<option value="${th.id}" ${(s.uwu ? "uwu" : s.theme) === th.id ? "selected" : ""}>${esc(t(`theme.${th.id}`))}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-font">Font</label>
            <select id="set-font" class="line-select" style="width:100%">
              <option value="auto" ${(s.font_family || "auto") === "auto" ? "selected" : ""}>Automatic (Montserrat)</option>
              <option value="segoe" ${s.font_family === "segoe" ? "selected" : ""}>Segoe UI</option>
              <option value="system" ${s.font_family === "system" ? "selected" : ""}>System default</option>
            </select>
          </div>
          <div>
            <span class="field-label">Text size</span>
            <div class="segmented" data-seg-key="set-fsz" style="margin-bottom:0">
              ${[[9, "Small"], [10, "Normal"], [11, "Large"], [12, "Extra large"]].map(([pt, lbl]) => `
                <button type="button" class="seg-btn" data-fsz="${pt}" aria-pressed="${fontSz === pt}">${lbl}</button>`).join("")}
            </div>
          </div>
          <div>
            <label class="field-label" for="set-pstyle">${esc(t("set.bg_effect"))}</label>
            <select id="set-pstyle" class="line-select" style="width:100%">
              ${pStyles.map(([k, lbl]) => `<option value="${k}" ${curP === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="set-start">On startup</label>
            <select id="set-start" class="line-select" style="width:100%">
              <option value="home" ${(s.start_page || "home") === "home" ? "selected" : ""}>Home</option>
              <option value="last" ${s.start_page === "last" ? "selected" : ""}>Reopen last tool</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="set-smooth">Smoothness</label>
            <select id="set-smooth" class="line-select" style="width:100%">
              <option value="quality" ${(s.smoothness || "quality") === "quality" ? "selected" : ""}>Quality (60 fps)</option>
              <option value="native" ${s.smoothness === "native" ? "selected" : ""}>Native display rate</option>
              <option value="eco" ${s.smoothness === "eco" ? "selected" : ""}>Battery saver</option>
            </select>
          </div>
          <div></div>
        </div>

        <div class="v3-toggle-stack">
          ${toggleRowHtml("sw-uwu", "UwU mode ✧", Boolean(s.uwu))}
          ${toggleRowHtml("sw-ufuk", t("set.ufuk"), isUfuk)}
        </div>

        ${
          isUfuk
            ? `
            <div class="row-inline" style="gap:14px;margin:14px 0 12px">
              <span class="muted-text" style="font-size:12.6px">${esc(t("set.ufuk_shape"))}</span>
              <select id="set-shape" class="line-select" style="min-width:128px">
                <option value="sphere" ${(s.ufuk_shape || "sphere") === "sphere" ? "selected" : ""}>Sphere</option>
                <option value="planet" ${s.ufuk_shape === "planet" ? "selected" : ""}>Planet</option>
                <option value="wave" ${s.ufuk_shape === "wave" ? "selected" : ""}>Wave</option>
              </select>
            </div>
            <div class="v3-toggle-stack">
              ${toggleRowHtml("sw-glassbox", t("set.glass_box"), Boolean(s.glass_box))}
              <div class="row-inline" style="gap:16px">
                ${toggleRowHtml("sw-viz", "Horizon audio visualizer", s.visualizer !== false)}
                <input type="range" id="set-vizs" class="range-slider" min="0" max="100" value="${s.viz_sensitivity ?? 70}" style="width:110px" />
                <span class="muted-text mono" id="set-vizv" style="font-size:11.8px">${s.viz_sensitivity ?? 70}%</span>
              </div>
            </div>`
            : `
            <div style="margin-top:16px">
              <span class="field-label">Quick theme swatches</span>
              <div class="theme-grid">
                ${state.themes.map((th) => `
                  <button type="button" class="theme-swatch" data-theme="${th.id}" aria-pressed="${(s.uwu ? "uwu" : s.theme) === th.id}">
                    <span class="swatch-dots">
                      <i style="background:${th.bg}"></i><i style="background:${th.accent}"></i><i style="background:${th.accent2}"></i>
                    </span>
                    <span>${esc(t(`theme.${th.id}`))}</span>
                  </button>`).join("")}
              </div>
            </div>`
        }

        <div class="v3-toggle-stack" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--side-line)">
          ${toggleRowHtml("sw-calm", t("set.calm"), Boolean(s.calm))}
          ${toggleRowHtml("sw-anim", t("set.animations"), s.animations !== false)}
          ${toggleRowHtml("sw-morph", "Magic Move page morph transitions (flying letters & gliding cards)", s.morph !== false)}
          <div class="row-inline" style="gap:14px">
            ${toggleRowHtml("sw-snd", "UI sounds", s.ui_sounds !== false)}
            <select id="set-sstyle" class="line-select" style="min-width:96px">
              <option value="new" ${(s.sound_style || "new") === "new" ? "selected" : ""}>Cinematic</option>
              <option value="classic" ${s.sound_style === "classic" ? "selected" : ""}>Classic</option>
            </select>
            <input type="range" id="set-svol" class="range-slider" min="0" max="40" value="${s.ui_volume ?? 8}" style="width:92px" />
          </div>
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.output"))}</h2>
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div>
            <div class="mono" style="font-size:12.8px">${esc(curOut)}</div>
            <div class="muted-text" style="font-size:12px">${esc(t("set.output_now", { path: curOut }))}</div>
          </div>
          <div class="row-inline">
            <button type="button" class="btn-outline" id="btn-pick-out">${esc(t("drop.pick_folder"))}</button>
            ${s.output_dir ? `<button type="button" class="btn-ghost" id="btn-reset-out">${esc(t("common.clear"))}</button>` : ""}
          </div>
        </div>
        <div class="v3-toggle-stack">
          ${toggleRowHtml("sw-openafter", "Open folder after export", Boolean(s.open_folder_after))}
          ${toggleRowHtml("sw-tray", "Close to system tray (keep running in notification area)", Boolean(s.close_to_tray))}
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(t("set.ffmpeg"))}</h2>
        ${
          !ff
            ? `<p class="muted-text">${esc(t("common.reading"))}</p>`
            : ff.found
              ? `<p class="status-ok" style="margin:0 0 4px;font-size:12.8px">${esc(t("set.ff_found", { path: ff.path }))}</p>
                 <p class="muted-text mono" style="margin:0 0 8px">${esc(ff.version)} · GPU: ${esc(ff.hw_label)}</p>
                 ${ff.nvenc_driver_warning ? `<p class="status-warn" style="font-size:12px;margin:0 0 10px">${esc(t("set.ff_nvenc_old", { need: "610+" }))}</p>` : ""}`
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
          29 / 29 pages live · Core boot <span class="mono">${state.bootMs} ms</span> · GNU GPL v3.0
        </p>
        <p class="muted-text mono" style="margin:6px 0 0;font-size:11.5px">${esc(state.dataDir)} (settings_v4.json)</p>
      </div>
    </div>
  `;

  document.getElementById("set-donate")?.addEventListener("click", () => openExternal("https://buymeacoffee.com/Amara032"));
  document.getElementById("set-gh")?.addEventListener("click", () => openExternal("https://github.com/AmarA032/Amara-Suite"));
  document.getElementById("set-lang")?.addEventListener("change", (e) => patchSettings({ language: e.target.value }));
  document.getElementById("set-theme")?.addEventListener("change", (e) => patchSettings({ theme: e.target.value, uwu: e.target.value === "uwu" }));
  document.getElementById("set-font")?.addEventListener("change", (e) => patchSettings({ font_family: e.target.value }));
  ws.querySelectorAll("[data-fsz]").forEach((b) => b.addEventListener("click", () => { sounds.click(); patchSettings({ font_size: Number(b.dataset.fsz) }); }));
  document.getElementById("set-pstyle")?.addEventListener("change", (e) => {
    const v = e.target.value;
    patchSettings(v === "off" ? { particles: false } : { particles: true, particle_style: v });
  });
  document.getElementById("set-start")?.addEventListener("change", (e) => patchSettings({ start_page: e.target.value }));
  document.getElementById("set-smooth")?.addEventListener("change", (e) => patchSettings({ smoothness: e.target.value }));
  document.getElementById("set-shape")?.addEventListener("change", (e) => { sounds.click(); patchSettings({ ufuk_shape: e.target.value }); });

  document.getElementById("sw-ufuk")?.addEventListener("click", () => { sounds.toggle(!isUfuk); patchSettings({ ufuk: !isUfuk, uwu: false }); });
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
  document.getElementById("sw-anim")?.addEventListener("click", () => patchSettings({ animations: s.animations === false }));
  document.getElementById("sw-morph")?.addEventListener("click", () => patchSettings({ morph: s.morph === false }));
  document.getElementById("sw-snd")?.addEventListener("click", () => { const next = s.ui_sounds === false; patchSettings({ ui_sounds: next }); if (next) sounds.toggle(true); });
  document.getElementById("set-sstyle")?.addEventListener("change", (e) => { patchSettings({ sound_style: e.target.value }); sounds.click(); });
  document.getElementById("set-svol")?.addEventListener("change", (e) => { patchSettings({ ui_volume: Number(e.target.value) }); sounds.click(); });
  document.getElementById("sw-uwu")?.addEventListener("click", () => { sounds.toggle(!s.uwu); patchSettings({ uwu: !s.uwu }); });
  document.getElementById("sw-openafter")?.addEventListener("click", () => { sounds.toggle(!s.open_folder_after); patchSettings({ open_folder_after: !s.open_folder_after }); });
  document.getElementById("sw-tray")?.addEventListener("click", () => { sounds.toggle(!s.close_to_tray); patchSettings({ close_to_tray: !s.close_to_tray }); });

  ws.querySelectorAll("[data-theme]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); patchSettings({ theme: b.dataset.theme, uwu: b.dataset.theme === "uwu" }); });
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
  document.getElementById("btn-ff-url")?.addEventListener("click", () => {
    openExternal(state.ffmpeg?.pinned_url || "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip");
  });
}

function renderPage() {
  const ws = document.getElementById("workspace");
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
    case "qr": renderQr(ws); break;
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

  // Bind real WebGL2 8-wavelength optical glass bevel to Home OR any empty tool DropZone!
  const glassTarget = ws.querySelector("[data-glass-box='1']");
  ufuk.setGlassTarget(glassTarget || null, { lens: 1.0, boost: 0.0 });

  // Mount live procedural vector demos, gliding Segmented underlines & filled slider tracks
  mountDemos(ws);
  syncAllRanges(ws);
  requestAnimationFrame(() => syncSegmentedBars(ws));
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
  document.getElementById("btn-calm").addEventListener("click", () => {
    const next = !state.settings.particles;
    sounds.toggle(next);
    patchSettings({ particles: next });
  });

  const ws = document.getElementById("workspace");
  const nav = document.getElementById("side-nav");
  bindGlobalFeel();
  bindFocusRing();
  bindSmoothScroll(ws);
  bindSmoothScroll(nav);
  bindCardRimLight(ws);

  document.addEventListener("click", (e) => {
    if (state.settings.uwu && e.clientX > 0 && e.clientY > 0) spawnUwuBubble(e.clientX, e.clientY);
  });

  nav.addEventListener("scroll", () => updateGlowBar(false), { passive: true });
  window.addEventListener("resize", () => {
    requestAnimationFrame(() => {
      updateGlowBar(false);
      syncSegmentedBars(ws);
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
      // Cut & Trim Studio shortcuts (`S` = split, `Delete` = remove)
      if (state.activePage === "cut" && state.cut.file) {
        if (e.key.toLowerCase() === "s") { document.getElementById("cut-split")?.click(); e.preventDefault(); return; }
        if (e.key === "Delete") { document.getElementById("cut-toggle")?.click(); e.preventDefault(); return; }
        if (e.key === " ") { document.getElementById("cut-play")?.click(); e.preventDefault(); return; }
      }
    }
  });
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
  state.locale = b.locale;
  state.history = b.history || [];
  state.download.h264 = state.settings.dl_h264 !== false;
  state.clicker.hotkey = state.settings.clicker_hotkey || "f6";

  applyLocale();
  applyTheme();
  syncSidebarState();
  renderPage(false);

  // Route live Rust job-progress & job-log events to owning slot + Task Drawer + Windows taskbar
  let lastTaskbarTs = 0;
  await listen("job-progress", (p) => {
    for (const [toolId, slot] of Object.entries(state.jobs)) {
      if (!slot.running || slot.jobId !== p.job_id) continue;
      slot.pct = p.pct;
      slot.statusText = `${p.pass > 1 ? `Pass ${p.pass} · ` : ""}${p.pct.toFixed(0)}%${p.speed ? ` · ${p.speed}` : ""}`;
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
      slot.logs.push(ev.line);
      if (slot.logs.length > 300) slot.logs.shift();
      const box = document.getElementById(`plog-${toolId}`);
      if (box) { box.textContent = slot.logs.join("\n"); box.scrollTop = box.scrollHeight; }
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

  // Native OS Drag-and-Drop -> drives liquid glass Droplet (`u_drop`) + pulsing window edge DragGlow!
  await winApi.onDragDrop((payload) => {
    const target = document.getElementById("home-stage") || document.querySelector(".drop-zone");
    const px = payload.position?.x;
    const py = payload.position?.y;
    if (payload.type === "enter" || payload.type === "over") {
      target?.classList.add("is-drag");
      if (target?.dataset.glassBox === "1") ufuk.setGlassTarget(target, { lens: 1.0, boost: 1.0 });
      dragFx.track(px, py);
    } else if (payload.type === "leave") {
      target?.classList.remove("is-drag");
      if (target?.dataset.glassBox === "1") ufuk.setGlassTarget(target, { lens: 1.0, boost: 0.0 });
      dragFx.leave();
    } else if (payload.type === "drop") {
      target?.classList.remove("is-drag");
      if (target?.dataset.glassBox === "1") ufuk.setGlassTarget(target, { lens: 1.0, boost: 0.0 });
      dragFx.drop();
      if (payload.paths?.length) handleDroppedPaths(payload.paths, px, py);
    }
  });
}

void tOr;
boot();
