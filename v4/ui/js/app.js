/**
 * Amara Suite v4.0 — Main Orchestrator
 * Connects Ufuk WebGL2, 6 particle backdrops, Web Audio UI sounds, morph page transitions,
 * spring GlowBar sidebar, Ctrl+K Command Palette, Ctrl+J slide-out Task Drawer,
 * 10 embedded languages (incl. RTL Arabic), 15 themes + Ufuk + UwU mode,
 * and ALL 29 / 29 live Amara Suite pages!
 */
import { invoke, isTauri, listen, openExternal, pickFile, pickFolder, windowControls } from "./ipc.js";
import { UfukEngine } from "./ufuk-gl.js";
import { bindCardRimLight, createParticles, sounds, spawnUwuBubble } from "./feel.js";
import {
  AUDIO_EXTS,
  CATEGORIES,
  CAT_ICONS,
  IMG_EXTS,
  PAGES,
  VIDEO_EXTS,
  esc,
  fmtBytes,
  fmtDur,
  fmtMediaLine,
  hooks,
  iconSpan,
  pageWrapClass,
  showToast,
  state,
  t,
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
const winApi = windowControls();

hooks.ufuk = ufuk;
hooks.particles = particles;
hooks.renderPage = renderPage;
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
   Theme, Locale, Sounds & Particles Application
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
    r.setProperty("--card-border", "rgba(255,255,255,0.075)");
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
   Sidebar, GlowBar & Task Drawer (Ctrl+J)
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
      </button>`;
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
              const dim = p.live ? "" : ' style="opacity:0.52"';
              return `
                <button type="button" class="nav-item child ${active}" data-page="${p.id}"${dim}>
                  ${iconSpan(p.icon, "sm")}
                  <span class="nav-text">${esc(t(`nav.${p.id}`))}</span>
                </button>`;
            })
            .join("")}
        </div>
      </div>`;
  }

  container.innerHTML = html;
  container.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => { sounds.nav(); navigate(btn.dataset.page); });
  });
  container.querySelectorAll("[data-cat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      sounds.click();
      const cid = btn.dataset.cat;
      state.openCat = state.openCat === cid ? null : cid;
      renderSidebar();
    });
  });

  document.getElementById("nav-settings").classList.toggle("is-active", state.activePage === "settings");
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
  if (r.height < 4) { bar.style.opacity = "0"; return; }
  const y = r.top - navRect.top + nav.scrollTop + (r.height - 18) * 0.5;
  bar.style.transform = `translateY(${Math.round(y)}px)`;
  bar.style.opacity = "1";
}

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
            ? `<div class="progress-track" style="margin-top:8px"><div class="progress-fill" style="width:${tk.pct.toFixed(1)}%"></div></div>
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
  state.activePage = pageId;
  if (def.cat && def.cat !== "top") state.openCat = def.cat;
  renderSidebar();
  renderPage();
  document.getElementById("workspace").scrollTop = 0;
  if (pageId === "settings" && !state.ffmpeg) loadFfmpegStatus(false);
}

async function loadFfmpegStatus(refresh = false) {
  try {
    state.ffmpeg = await invoke("get_ffmpeg_status", { refresh });
    if (state.activePage === "settings") renderPage();
  } catch {}
}

/* --------------------------------------------------------------------------
   Global Drag-Drop Router (routes files into whichever tool is open!)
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
    if (p === "compress" && (info.kind === "video" || info.image_compressible)) { state.compress.file = info; renderPage(); return; }
    if (p === "convert" && (info.kind === "video" || info.kind === "audio")) { state.convert.file = info; renderPage(); return; }
    if (p === "cut" && (info.kind === "video" || info.kind === "audio")) { loadFileIntoCut(info); return; }
    if (p === "speed" && (info.kind === "video" || info.kind === "audio")) { state.speed.file = info; renderPage(); return; }
    if (p === "vertical" && info.kind === "video") { state.vertical.file = info; renderPage(); return; }
    if (p === "gif" && info.kind === "video") { state.gif.file = info; state.gif.start = 0; state.gif.end = Math.min(10, Number((info.duration || 0).toFixed(1))); renderPage(); return; }
    if (p === "normalize" && (info.kind === "video" || info.kind === "audio")) { state.normalize.file = info; renderPage(); return; }
    if (loadFileIntoAi(p, info)) { renderPage(); return; }

    state.homeFile = info;
    if (p !== "home") navigate("home");
    else renderPage();
  } catch (err) {
    showToast(String(err));
  }
}

/* --------------------------------------------------------------------------
   Home, Settings & Placeholder Renderers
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
        <div class="file-chip">
          <div>
            <span class="file-chip-name">${esc(f.name)}</span>
            <span class="file-chip-meta">${esc(fmtMediaLine(f))}</span>
          </div>
          <button type="button" class="btn-ghost" id="home-clear-file">${esc(t("common.clear"))}</button>
        </div>
        <div class="suggest-grid">
          ${suggestions.map((pid) => {
            const def = PAGES.find((x) => x.id === pid);
            return `
              <button type="button" class="suggest-card" data-open-tool="${pid}">
                ${iconSpan(def.icon)}
                <div>
                  <span class="suggest-name">${esc(t(`nav.${pid}`))}</span>
                  <span class="suggest-desc">${def.live ? "Rust live" : `Faz ${def.phase}`}</span>
                </div>
              </button>`;
          }).join("")}
        </div>
      </section>`;
  }

  ws.innerHTML = `
    <div class="${pageWrapClass("home-wrap")}">
      <h1 class="home-greeting">${esc(t("home.ask"))}</h1>

      <div class="glass-stage" id="home-stage" tabindex="0" role="button" aria-label="${esc(t("home.drop"))}">
        <div class="stage-icon">${iconSpan("upload", "lg")}</div>
        <p class="stage-title">${esc(t("home.drop"))}</p>
        <p class="stage-sub">${esc(t("home.drop_kinds"))}</p>
        <input type="text" class="stage-link-input" id="home-link" placeholder="${esc(t("home.link_ph"))}" autocomplete="off" />
      </div>

      ${droppedHtml}
      ${recentHtml}
    </div>
  `;

  const stage = document.getElementById("home-stage");
  const linkInput = document.getElementById("home-link");
  ufuk.setGlassTarget(stage, { lens: 1.0, boost: 0.0 });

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
    if (!(await invoke("validate_url", { raw: val }))) { showToast(t("dl.bad_url")); return; }
    state.download.url = val;
    state.download.meta = null;
    sounds.nav();
    navigate("download");
  });

  document.getElementById("home-clear-file")?.addEventListener("click", () => { state.homeFile = null; renderPage(); });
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
  const shapes = ["sphere", "planet", "wave"];
  const pStyles = ["stars", "sakura", "autumn", "snow", "hearts", "network"];
  const curOut = s.output_dir || state.desktopDir;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.settings.title"))}</h1>
        <p class="page-sub">${esc(t("page.settings.sub"))}</p>
      </header>

      <div class="card">
        <h2 class="section-title">${esc(t("set.look"))}</h2>

        <div class="setting-row">
          <div>
            <div class="setting-title">${esc(t("set.language"))}</div>
            <div class="setting-desc">10 embedded languages (incl. RTL Arabic)</div>
          </div>
          <select id="set-lang" class="line-select">
            <option value="" ${!s.language ? "selected" : ""}>System (${esc(state.locale.lang.toUpperCase())})</option>
            ${state.locale.available.map((l) => `<option value="${l.code}" ${s.language === l.code ? "selected" : ""}>${esc(l.label)}</option>`).join("")}
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-title">Horizon (Ufuk)</div>
            <div class="setting-desc">${esc(t("set.ufuk"))}</div>
          </div>
          <button type="button" class="switch" id="sw-ufuk" role="switch" aria-checked="${Boolean(s.ufuk) && !s.uwu}"></button>
        </div>

        ${
          s.ufuk && !s.uwu
            ? `
          <div class="setting-row">
            <div class="setting-title">${esc(t("set.ufuk_shape"))}</div>
            <div class="row-inline">
              ${shapes.map((sh) => `<button type="button" class="btn-outline" data-shape="${sh}" style="${(s.ufuk_shape || "sphere") === sh ? "border-color:var(--accent);color:var(--text)" : "color:var(--muted)"}">${esc(sh.charAt(0).toUpperCase() + sh.slice(1))}</button>`).join("")}
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-title">${esc(t("set.glass_box"))}</div>
            <button type="button" class="switch" id="sw-glassbox" role="switch" aria-checked="${Boolean(s.glass_box)}"></button>
          </div>
          <div class="setting-row">
            <div>
              <div class="setting-title">Horizon audio visualizer</div>
              <div class="setting-desc">Subtle rim reaction during audio/video playback · <span class="mono" id="set-vizv">${s.viz_sensitivity ?? 70}%</span></div>
            </div>
            <div class="row-inline">
              <input type="range" id="set-vizs" class="range-slider" min="0" max="100" value="${s.viz_sensitivity ?? 70}" style="width:96px" />
              <button type="button" class="switch" id="sw-viz" role="switch" aria-checked="${s.visualizer !== false}"></button>
            </div>
          </div>`
            : `
          <div style="padding:12px 0;border-bottom:1px solid var(--side-line)">
            <span class="field-label">${esc(t("set.theme"))}</span>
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

        <div class="setting-row">
          <div>
            <div class="setting-title">${esc(t("set.bg_effect"))}</div>
            <div class="setting-desc">stars · sakura · autumn · snow · hearts · network</div>
          </div>
          <div class="row-inline">
            <select id="set-pstyle" class="line-select">
              ${pStyles.map((ps) => `<option value="${ps}" ${(s.particle_style || "stars") === ps ? "selected" : ""}>${esc(ps)}</option>`).join("")}
            </select>
            <button type="button" class="switch" id="sw-part" role="switch" aria-checked="${Boolean(s.particles)}"></button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-title">${esc(t("set.calm"))}</div>
          <button type="button" class="switch" id="sw-calm" role="switch" aria-checked="${Boolean(s.calm)}"></button>
        </div>

        <div class="setting-row">
          <div class="setting-title">${esc(t("set.animations"))}</div>
          <button type="button" class="switch" id="sw-anim" role="switch" aria-checked="${s.animations !== false}"></button>
        </div>

        <div class="setting-row">
          <div class="setting-title">Page morph transitions</div>
          <button type="button" class="switch" id="sw-morph" role="switch" aria-checked="${s.morph !== false}"></button>
        </div>

        <div class="setting-row">
          <div class="setting-title">UI sounds</div>
          <div class="row-inline">
            <select id="set-sstyle" class="line-select" style="min-width:90px">
              <option value="new" ${(s.sound_style || "new") === "new" ? "selected" : ""}>Cinematic</option>
              <option value="classic" ${s.sound_style === "classic" ? "selected" : ""}>Classic</option>
            </select>
            <input type="range" id="set-svol" class="range-slider" min="0" max="40" value="${s.ui_volume ?? 8}" style="width:90px" />
            <button type="button" class="switch" id="sw-snd" role="switch" aria-checked="${s.ui_sounds !== false}"></button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-title">UwU mode</div>
          <button type="button" class="switch" id="sw-uwu" role="switch" aria-checked="${Boolean(s.uwu)}"></button>
        </div>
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
        <div class="setting-row">
          <div>
            <div class="setting-title">Close to system tray</div>
            <div class="setting-desc">Keep running in the Windows notification area when closing the window</div>
          </div>
          <button type="button" class="switch" id="sw-tray" role="switch" aria-checked="${Boolean(s.close_to_tray)}"></button>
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

  document.getElementById("set-lang")?.addEventListener("change", (e) => patchSettings({ language: e.target.value }));
  document.getElementById("sw-ufuk")?.addEventListener("click", () => { sounds.toggle(!s.ufuk); patchSettings({ ufuk: !s.ufuk, uwu: false }); });
  document.getElementById("sw-glassbox")?.addEventListener("click", () => { sounds.toggle(!s.glass_box); patchSettings({ glass_box: !s.glass_box }); });
  document.getElementById("sw-viz")?.addEventListener("click", () => { const next = s.visualizer === false; sounds.toggle(next); patchSettings({ visualizer: next }); });
  document.getElementById("set-vizs")?.addEventListener("input", (e) => {
    const v = Number(e.target.value);
    const lbl = document.getElementById("set-vizv");
    if (lbl) lbl.textContent = `${v}%`;
    ufuk.configure({ vizSensitivity: v });
  });
  document.getElementById("set-vizs")?.addEventListener("change", (e) => patchSettings({ viz_sensitivity: Number(e.target.value) }));
  document.getElementById("sw-part")?.addEventListener("click", () => { sounds.toggle(!s.particles); patchSettings({ particles: !s.particles }); });
  document.getElementById("set-pstyle")?.addEventListener("change", (e) => patchSettings({ particle_style: e.target.value, particles: true }));
  document.getElementById("sw-calm")?.addEventListener("click", () => { sounds.toggle(!s.calm); patchSettings({ calm: !s.calm }); });
  document.getElementById("sw-anim")?.addEventListener("click", () => patchSettings({ animations: s.animations === false }));
  document.getElementById("sw-morph")?.addEventListener("click", () => patchSettings({ morph: s.morph === false }));
  document.getElementById("sw-snd")?.addEventListener("click", () => { const next = s.ui_sounds === false; patchSettings({ ui_sounds: next }); if (next) sounds.toggle(true); });
  document.getElementById("set-sstyle")?.addEventListener("change", (e) => { patchSettings({ sound_style: e.target.value }); sounds.click(); });
  document.getElementById("set-svol")?.addEventListener("change", (e) => { patchSettings({ ui_volume: Number(e.target.value) }); sounds.click(); });
  document.getElementById("sw-uwu")?.addEventListener("click", () => { sounds.toggle(!s.uwu); patchSettings({ uwu: !s.uwu }); });
  document.getElementById("sw-openafter")?.addEventListener("click", () => { sounds.toggle(!s.open_folder_after); patchSettings({ open_folder_after: !s.open_folder_after }); });
  document.getElementById("sw-tray")?.addEventListener("click", () => { sounds.toggle(!s.close_to_tray); patchSettings({ close_to_tray: !s.close_to_tray }); });

  ws.querySelectorAll("[data-shape]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); patchSettings({ ufuk_shape: b.dataset.shape }); });
  });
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
  document.getElementById("btn-recheck-ff")?.addEventListener("click", async () => { state.ffmpeg = null; renderPage(); await loadFfmpegStatus(true); });
  document.getElementById("btn-ff-url")?.addEventListener("click", () => {
    openExternal(state.ffmpeg?.pinned_url || "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip");
  });
}

function renderPage() {
  const ws = document.getElementById("workspace");
  ufuk.setGlassTarget(null);
  switch (state.activePage) {
    case "home": return renderHome(ws);
    case "download": return renderDownload(ws);
    case "compress": return renderCompress(ws);
    case "convert": return renderConvert(ws);
    case "cut": return renderCut(ws);
    case "speed": return renderSpeed(ws);
    case "vertical": return renderVertical(ws);
    case "gif": return renderGif(ws);
    case "normalize": return renderNormalize(ws);
    case "images": return renderImages(ws);
    case "qr": return renderQr(ws);
    case "enhance": return renderEnhance(ws);
    case "subtitles": return renderSubtitles(ws);
    case "interpolate": return renderInterpolate(ws);
    case "upscale": return renderUpscale(ws);
    case "vocals": return renderVocals(ws);
    case "bgremove": return renderBgRemove(ws);
    case "erase": return renderErase(ws);
    case "clicker": return renderClicker(ws);
    case "pomodoro": return renderPomodoro(ws);
    case "calculator": return renderCalculator(ws);
    case "drive": return renderDrive(ws);
    case "love": return renderLove(ws);
    case "coin": return renderCoin(ws);
    case "random": return renderRandom(ws);
    case "wheel": return renderWheel(ws);
    case "mines": return renderMines(ws);
    case "snake": return renderSnake(ws);
    case "settings": return renderSettings(ws);
    default: return renderHome(ws);
  }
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
      <span class="pal-tag">${p.live ? "live" : `faz ${p.phase}`}</span>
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
   Global Chrome, Events & Boot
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

  bindCardRimLight(document.getElementById("workspace"));
  document.addEventListener("click", (e) => {
    if (state.settings.uwu && e.clientX > 0 && e.clientY > 0) spawnUwuBubble(e.clientX, e.clientY);
  });

  document.getElementById("side-nav").addEventListener("scroll", updateGlowBar, { passive: true });
  window.addEventListener("resize", () => requestAnimationFrame(updateGlowBar), { passive: true });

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
    if (e.key === "Escape" && state.drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (!e.target.closest?.("input, textarea, select")) {
      if (handleSnakeKey(e.key)) { e.preventDefault(); return; }
      if (handleCalcKey(e.key)) { e.preventDefault(); return; }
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
  renderSidebar();
  renderPage();

  // Route live Rust job-progress & job-log events to the owning tool slot + Task Drawer + Windows taskbar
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
      if (now - lastTaskbarTs >= 300) {
        lastTaskbarTs = now;
        updateTaskIndicator();
      }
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

  // Live Win32 Auto Clicker events (including background F6 hotkey toggles!)
  await listen("clicker-state", (cs) => {
    const prev = state.clicker.running;
    state.clicker.running = Boolean(cs.running);
    state.clicker.count = Number(cs.count || 0);
    state.clicker.countdown = Number(cs.countdown || 0);
    if (prev !== state.clicker.running) {
      sounds.toggle(state.clicker.running);
      if (state.activePage === "clicker") renderPage();
    } else {
      const el = document.getElementById("clk-status");
      if (el) {
        el.textContent = state.clicker.countdown > 0
          ? `Starting in ${state.clicker.countdown}…`
          : `Active · ${state.clicker.count.toLocaleString()} clicks`;
      }
    }
  });

  // Native OS Drag-and-Drop
  await winApi.onDragDrop((payload) => {
    const target = document.getElementById("home-stage") || document.querySelector(".drop-zone");
    if (payload.type === "enter" || payload.type === "over") {
      target?.classList.add("is-drag");
      if (state.activePage === "home" && target) ufuk.setGlassTarget(target, { lens: 1.0, boost: 1.0 });
    } else if (payload.type === "leave") {
      target?.classList.remove("is-drag");
      if (state.activePage === "home" && target) ufuk.setGlassTarget(target, { lens: 1.0, boost: 0.0 });
    } else if (payload.type === "drop") {
      target?.classList.remove("is-drag");
      if (state.activePage === "home" && target) ufuk.setGlassTarget(target, { lens: 1.0, boost: 0.0 });
      if (payload.paths?.length) handleDroppedPaths(payload.paths, payload.position?.x, payload.position?.y);
    }
  });
}

boot();
