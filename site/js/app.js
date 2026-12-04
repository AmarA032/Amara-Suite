/**
 * Amara Suite — Interactive Studio Showcase Controller
 */
import { UfukHero } from "./ufuk-gl.js";
import { RELEASE_FALLBACK, AI_PACKS, TOOLS, SCENARIOS, COMPARE_DEMOS, COPY } from "./i18n.js";

const VIDEO_EXTS = new Set(["mp4", "mkv", "webm", "mov", "avi", "m4v", "flv", "wmv", "ts"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "flac", "aac", "ogg", "opus", "m4a", "wma"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "avif", "bmp", "tiff", "gif"]);

const state = {
  lang: detectInitialLang(),
  os: detectVisitorOS(), // { kind: "win" | "linux" | "other", label: string }
  release: { ...RELEASE_FALLBACK },
  scenarioId: "discord",
  customFile: null, // { name, sizeStr, kind, picks, shot }
  compareKey: "eraser",
  splitPct: 52,
  audioMode: "clean", // "noisy" | "clean"
  audioPlaying: false,
  selectedPacks: new Set(AI_PACKS.filter((p) => p.defaultSelected).map((p) => p.id)),
  activeCat: "all",
  paletteOpen: false,
  paletteIdx: 0,
  paletteFiltered: [],
};

function detectInitialLang() {
  try {
    const saved = localStorage.getItem("amara_site_lang");
    if (saved === "tr" || saved === "en") return saved;
  } catch {}
  const nav = (navigator.language || navigator.userLanguage || "en").toLowerCase();
  return nav.startsWith("tr") ? "tr" : "en";
}

function detectVisitorOS() {
  const ua = (navigator.userAgent || "").toLowerCase();
  const plat = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return { kind: "other", label: "iOS" };
  if (/android/.test(ua)) return { kind: "other", label: "Android" };
  if (plat.includes("win") || ua.includes("windows")) return { kind: "win", label: "Windows" };
  if (plat.includes("linux") || ua.includes("linux")) return { kind: "linux", label: "Linux" };
  if (plat.includes("mac") || ua.includes("mac os")) return { kind: "other", label: "macOS" };
  return { kind: "win", label: "Desktop" };
}

function t(key, vars = {}) {
  const dict = COPY[state.lang] || COPY.en;
  let str = dict[key] ?? COPY.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

// 1. Initialize Ufuk WebGL Hero
const heroCanvas = document.getElementById("ufuk-canvas");
const ufuk = new UfukHero(heroCanvas);

document.querySelectorAll(".shape-btn").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    document.querySelectorAll(".shape-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ufuk.setShape(btn.dataset.shape);
    ufuk.triggerPulse(e.clientX, e.clientY, false);
  });
});

// Subtle cursor radial highlight on glass cards
document.addEventListener(
  "pointermove",
  (e) => {
    document.querySelectorAll(".glass-card").forEach((card) => {
      const r = card.getBoundingClientRect();
      if (e.clientY >= r.top - 120 && e.clientY <= r.bottom + 120) {
        card.style.setProperty("--mx", `${e.clientX - r.left}px`);
        card.style.setProperty("--my", `${e.clientY - r.top}px`);
      }
    });
  },
  { passive: true }
);

// 2. Language Switcher & Full Copy Render
function applyLanguage(lang) {
  state.lang = lang;
  document.documentElement.lang = lang;
  try {
    localStorage.setItem("amara_site_lang", lang);
  } catch {}

  document.querySelectorAll(".lang-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.lang === lang);
  });

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    el.textContent = t(key);
  });

  document.getElementById("palette-input").placeholder = t("pal_placeholder");

  renderDownloadCluster();
  renderScenarioPills();
  renderWorkbench();
  renderCompare();
  renderAudioLabels();
  renderSizePacks();
  renderBento();
  if (state.paletteOpen) renderPaletteList();
}

document.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
});

// 3. Smart OS Download Cluster + Live GitHub Release Sync
function renderDownloadCluster() {
  const primBtn = document.getElementById("primary-dl-btn");
  const primLabel = document.getElementById("primary-dl-label");
  const primSize = document.getElementById("primary-dl-size");
  const altLink = document.getElementById("alt-os-link");
  const mobileNote = document.getElementById("mobile-os-note");
  const navVer = document.getElementById("nav-version");

  navVer.textContent = `v${state.release.version}`;

  if (state.os.kind === "linux") {
    primBtn.href = state.release.linUrl;
    primLabel.textContent = t("dl_lin");
    primSize.textContent = `${state.release.linSizeMB} MB`;
    primSize.hidden = false;
    altLink.href = state.release.winUrl;
    altLink.textContent = t("dl_other_win", { mb: state.release.winSizeMB });
    mobileNote.hidden = true;
  } else if (state.os.kind === "other") {
    primBtn.href = state.release.releasePage;
    primLabel.textContent = t("dl_copy_link");
    primSize.hidden = true;
    altLink.href = state.release.winUrl;
    altLink.textContent = `Windows (${state.release.winSizeMB} MB) · Linux (${state.release.linSizeMB} MB)`;
    mobileNote.hidden = false;
    mobileNote.textContent = t("dl_mobile_sub", { os: state.os.label });
  } else {
    primBtn.href = state.release.winUrl;
    primLabel.textContent = t("dl_win");
    primSize.textContent = `${state.release.winSizeMB} MB`;
    primSize.hidden = false;
    altLink.href = state.release.linUrl;
    altLink.textContent = t("dl_other_lin", { mb: state.release.linSizeMB });
    mobileNote.hidden = true;
  }
}

document.getElementById("primary-dl-btn").addEventListener("click", (e) => {
  ufuk.triggerPulse(e.clientX, e.clientY, true);
  if (state.os.kind === "other") {
    e.preventDefault();
    navigator.clipboard?.writeText(window.location.href);
    const lbl = document.getElementById("primary-dl-label");
    lbl.textContent = t("dl_copied");
    setTimeout(() => renderDownloadCluster(), 2000);
  }
});

document.getElementById("copy-sha-btn").addEventListener("click", () => {
  const sha = state.os.kind === "linux" ? state.release.linSha256 : state.release.winSha256;
  navigator.clipboard?.writeText(sha);
  const btn = document.getElementById("copy-sha-btn");
  btn.textContent = t("dl_sha_copied");
  setTimeout(() => {
    btn.textContent = `${t("dl_sha_btn")} · ${sha.slice(0, 8)}…`;
  }, 1800);
});

async function hydrateFromGitHub() {
  const shaBtn = document.getElementById("copy-sha-btn");
  const curSha = state.os.kind === "linux" ? state.release.linSha256 : state.release.winSha256;
  shaBtn.textContent = `${t("dl_sha_btn")} · ${curSha.slice(0, 8)}…`;

  try {
    const cached = sessionStorage.getItem("amara_gh_meta_v1");
    let data = cached ? JSON.parse(cached) : null;
    if (!data) {
      const [repoRes, relRes] = await Promise.all([
        fetch("https://api.github.com/repos/AmarA032/Amara-Suite"),
        fetch("https://api.github.com/repos/AmarA032/Amara-Suite/releases/latest"),
      ]);
      if (repoRes.ok && relRes.ok) {
        const repoJson = await repoRes.json();
        const relJson = await relRes.json();
        data = { stars: repoJson.stargazers_count, rel: relJson };
        sessionStorage.setItem("amara_gh_meta_v1", JSON.stringify(data));
      }
    }
    if (!data) return;

    if (typeof data.stars === "number") {
      const stEl = document.getElementById("gh-stars");
      stEl.textContent = `★ ${data.stars}`;
      stEl.hidden = false;
    }

    const rel = data.rel;
    if (rel && rel.tag_name) {
      state.release.version = rel.tag_name.replace(/^v/i, "");
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const winAsset = assets.find((a) => a.name.endsWith(".exe") && !a.name.endsWith(".sig"));
      const linAsset = assets.find((a) => a.name.endsWith(".tar.gz") && !a.name.endsWith(".sig"));
      if (winAsset) {
        state.release.winUrl = winAsset.browser_download_url;
        state.release.winSizeMB = Math.round(winAsset.size / 1e6);
        if (winAsset.digest?.startsWith("sha256:")) {
          state.release.winSha256 = winAsset.digest.slice(7);
        }
      }
      if (linAsset) {
        state.release.linUrl = linAsset.browser_download_url;
        state.release.linSizeMB = Math.round(linAsset.size / 1e6);
        if (linAsset.digest?.startsWith("sha256:")) {
          state.release.linSha256 = linAsset.digest.slice(7);
        }
      }
      renderDownloadCluster();
      const updatedSha = state.os.kind === "linux" ? state.release.linSha256 : state.release.winSha256;
      shaBtn.textContent = `${t("dl_sha_btn")} · ${updatedSha.slice(0, 8)}…`;
    }
  } catch {
    // Graceful offline / rate-limit fallback
  }
}

// 4. Scene 2: Smart Local File Drop & Scenario Workbench
function getToolById(id) {
  return TOOLS.find((x) => x.id === id);
}

function renderScenarioPills() {
  const wrap = document.getElementById("scenario-pills");
  wrap.innerHTML = "";
  for (const sc of SCENARIOS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `scen-pill ${!state.customFile && state.scenarioId === sc.id ? "active" : ""}`;
    b.textContent = sc[state.lang].chip;
    b.addEventListener("click", (e) => {
      state.customFile = null;
      state.scenarioId = sc.id;
      ufuk.setTint(sc.tint[0], sc.tint[1]);
      ufuk.triggerPulse(e.clientX, e.clientY, false);
      renderScenarioPills();
      renderWorkbench();
    });
    wrap.appendChild(b);
  }
}

function renderWorkbench() {
  const fnEl = document.getElementById("verdict-file-name");
  const metaEl = document.getElementById("verdict-file-meta");
  const headEl = document.getElementById("verdict-headline");
  const descEl = document.getElementById("verdict-desc");
  const toolsWrap = document.getElementById("verdict-tools");
  const shotEl = document.getElementById("workbench-shot");

  let picks = [];
  if (state.customFile) {
    const cf = state.customFile;
    fnEl.textContent = cf.name;
    metaEl.textContent = `${cf.sizeStr} · ${cf.ext.toUpperCase()}`;
    headEl.textContent = t("drop_custom_verdict", { kind: cf.kindLabel[state.lang], size: cf.sizeStr });
    descEl.textContent = t("drop_custom_detail", { name: cf.name });
    shotEl.src = cf.shot;
    picks = cf.picks;
  } else {
    const sc = SCENARIOS.find((s) => s.id === state.scenarioId) || SCENARIOS[0];
    fnEl.textContent = sc.file;
    metaEl.textContent = sc.meta;
    headEl.textContent = sc[state.lang].verdict;
    descEl.textContent = sc[state.lang].detail;
    shotEl.src = sc.shot;
    picks = sc.picks;
  }

  toolsWrap.innerHTML = "";
  for (const pid of picks) {
    const tool = getToolById(pid);
    if (!tool) continue;
    const div = document.createElement("div");
    div.className = "rec-tool-card";
    div.innerHTML = `
      <span>${tool[state.lang][0]}</span>
      <span class="rec-tool-badge">${tool.badge}</span>
    `;
    toolsWrap.appendChild(div);
  }
}

function inspectDroppedFile(file, clientX, clientY) {
  if (!file) return;
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();
  const sizeMB = file.size / (1024 * 1024);

  let picks = ["compress", "cut", "vertical", "enhance"];
  let shot = "assets/shots/02_actions.webp";
  let kindLabel = { en: "Video file", tr: "Video dosyası" };

  if (IMAGE_EXTS.has(ext) || mime.startsWith("image/")) {
    kindLabel = { en: "Image file", tr: "Görsel dosyası" };
    picks = ext === "gif" ? ["convert", "compress", "upscale", "bgremove"] : ["erase", "bgremove", "upscale", "images"];
    shot = "assets/shots/09_magic_eraser.webp";
    ufuk.setTint([1.0, 0.44, 0.24], [0.42, 0.56, 1.0]);
  } else if (AUDIO_EXTS.has(ext) || mime.startsWith("audio/")) {
    kindLabel = { en: "Audio track", tr: "Ses dosyası" };
    picks = ["enhance", "vocals", "normalize", "subtitles"];
    shot = "assets/shots/10_voice_enhance.webp";
    ufuk.setTint([0.98, 0.62, 0.20], [0.22, 0.72, 0.96]);
  } else if (VIDEO_EXTS.has(ext) || mime.startsWith("video/")) {
    kindLabel = { en: "Video clip", tr: "Video dosyası" };
    picks = sizeMB > 10 ? ["compress", "cut", "enhance", "vertical"] : ["cut", "vertical", "upscale", "subtitles"];
    shot = sizeMB > 10 ? "assets/shots/04_compressor.webp" : "assets/shots/05_cut_trim.webp";
    ufuk.setTint([1.0, 0.52, 0.16], [0.30, 0.55, 1.0]);
  } else {
    kindLabel = { en: "File", tr: "Dosya" };
    picks = ["convert", "compress", "qr", "drive"];
    shot = "assets/shots/01_home.webp";
  }

  state.customFile = {
    name: file.name,
    sizeStr: formatBytes(file.size),
    ext: ext || "file",
    kindLabel,
    picks,
    shot,
  };
  ufuk.triggerPulse(clientX, clientY, true);
  renderScenarioPills();
  renderWorkbench();
}

const dropZone = document.getElementById("local-drop-zone");
const fileInput = document.getElementById("local-file-input");

["dragenter", "dragover"].forEach((ev) => {
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((ev) => {
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
  });
});
dropZone.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) inspectDroppedFile(f, e.clientX, e.clientY);
});
fileInput.addEventListener("change", () => {
  const f = fileInput.files?.[0];
  if (f) inspectDroppedFile(f, window.innerWidth * 0.5, window.innerHeight * 0.5);
});

// Also allow dropping anywhere on the window for effortless delight!
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  if (e.target.closest("#local-drop-zone")) return;
  const f = e.dataTransfer?.files?.[0];
  if (f) {
    e.preventDefault();
    document.getElementById("smart-drop").scrollIntoView({ behavior: "smooth", block: "center" });
    inspectDroppedFile(f, e.clientX, e.clientY);
  }
});

// 5. Scene 3: Before/After Split Stage
const cmpStage = document.getElementById("compare-stage");
function setSplit(pct) {
  state.splitPct = Math.max(4, Math.min(96, pct));
  cmpStage.style.setProperty("--split", `${state.splitPct}%`);
  cmpStage.setAttribute("aria-valuenow", String(Math.round(state.splitPct)));
}

function renderCompare() {
  const d = COMPARE_DEMOS[state.compareKey];
  document.querySelectorAll("#compare-tabs .seg-btn").forEach((b) => {
    const k = b.dataset.cmp;
    b.textContent = COMPARE_DEMOS[k][state.lang].tab;
    b.classList.toggle("active", k === state.compareKey);
  });
  document.getElementById("cmp-before-img").src = d.before;
  document.getElementById("cmp-after-img").src = d.after;
  document.getElementById("cmp-before-tag").textContent = d[state.lang].beforeTag;
  document.getElementById("cmp-after-tag").textContent = d[state.lang].afterTag;
  document.getElementById("cmp-caption").textContent = d[state.lang].caption;
}

document.querySelectorAll("#compare-tabs .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.compareKey = btn.dataset.cmp;
    setSplit(50);
    renderCompare();
  });
});

let draggingSplit = false;
const updateSplitFromEvent = (e) => {
  const r = cmpStage.getBoundingClientRect();
  const pct = ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
  setSplit(pct);
};
cmpStage.addEventListener("pointerdown", (e) => {
  draggingSplit = true;
  cmpStage.setPointerCapture?.(e.pointerId);
  updateSplitFromEvent(e);
});
cmpStage.addEventListener("pointermove", (e) => {
  if (draggingSplit) updateSplitFromEvent(e);
});
["pointerup", "pointercancel"].forEach((ev) => {
  cmpStage.addEventListener(ev, () => {
    draggingSplit = false;
  });
});
cmpStage.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") {
    e.preventDefault();
    setSplit(state.splitPct - 5);
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    setSplit(state.splitPct + 5);
  }
});
setSplit(50);

// 6. Scene 3b: 48 kHz AI Voice Enhance Studio + WebAudio Horizon Link
const audNoisy = document.getElementById("aud-noisy");
const audClean = document.getElementById("aud-clean");
const playBtn = document.getElementById("audio-play-btn");
const waveCanvas = document.getElementById("audio-wave-canvas");
const wctx = waveCanvas.getContext("2d");

let audioCtx = null;
let analyser = null;
let gainNoisy = null;
let gainClean = null;
let freqBuf = null;
let waveRaf = 0;

function ensureAudioGraph() {
  if (audioCtx) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctx();
    const srcNoisy = audioCtx.createMediaElementSource(audNoisy);
    const srcClean = audioCtx.createMediaElementSource(audClean);
    gainNoisy = audioCtx.createGain();
    gainClean = audioCtx.createGain();
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    freqBuf = new Uint8Array(analyser.frequencyBinCount);

    srcNoisy.connect(gainNoisy);
    srcClean.connect(gainClean);
    gainNoisy.connect(analyser);
    gainClean.connect(analyser);
    analyser.connect(audioCtx.destination);
    syncAudioModeGains();
  } catch {
    // Fallback to direct element volume if WebAudio blocked
    audioCtx = null;
    syncAudioModeGains();
  }
}

function syncAudioModeGains() {
  const cleanOn = state.audioMode === "clean";
  if (audioCtx && gainNoisy && gainClean) {
    const now = audioCtx.currentTime;
    gainNoisy.gain.setTargetAtTime(cleanOn ? 0.0 : 1.0, now, 0.025);
    gainClean.gain.setTargetAtTime(cleanOn ? 1.0 : 0.0, now, 0.025);
  } else {
    audNoisy.muted = cleanOn;
    audClean.muted = !cleanOn;
  }
}

function renderAudioLabels() {
  document.getElementById("audio-play-icon").textContent = state.audioPlaying ? "❚❚" : "▶";
  document.getElementById("audio-play-label").textContent = state.audioPlaying ? t("aud_pause") : t("aud_play");
  playBtn.classList.toggle("playing", state.audioPlaying);
}

function drawIdleWave() {
  const w = waveCanvas.width;
  const h = waveCanvas.height;
  wctx.clearRect(0, 0, w, h);
  const bars = 44;
  const gap = w / bars;
  const cleanOn = state.audioMode === "clean";
  for (let i = 0; i < bars; i++) {
    const u = i / (bars - 1);
    const env = Math.sin(u * Math.PI);
    const noiseFloor = cleanOn ? 0.04 : 0.22 + 0.08 * Math.sin(i * 3.1);
    const amp = Math.max(0.06, env * (0.28 + 0.26 * Math.abs(Math.sin(i * 0.72))) + noiseFloor);
    const bh = amp * (h * 0.78);
    wctx.fillStyle = cleanOn ? "rgba(92, 224, 165, 0.65)" : "rgba(242, 139, 57, 0.55)";
    wctx.beginPath();
    wctx.roundRect(i * gap + 2, (h - bh) / 2, Math.max(3, gap - 4), bh, 3);
    wctx.fill();
  }
}

function loopAudioWave() {
  if (!state.audioPlaying) {
    ufuk.setAudioSpectrum(null, 0);
    drawIdleWave();
    return;
  }
  const w = waveCanvas.width;
  const h = waveCanvas.height;
  wctx.clearRect(0, 0, w, h);

  const bars = 44;
  const gap = w / bars;
  const cleanOn = state.audioMode === "clean";
  const bands16 = new Float32Array(16);
  let sum = 0;

  if (analyser && freqBuf) {
    analyser.getByteFrequencyData(freqBuf);
    for (let i = 0; i < bars; i++) {
      const bi = Math.min(freqBuf.length - 1, Math.floor((i / bars) * (freqBuf.length * 0.72)));
      const v = freqBuf[bi] / 255.0;
      sum += v;
      const b16 = Math.min(15, Math.floor((i / bars) * 16));
      bands16[b16] = Math.max(bands16[b16], v);

      const bh = Math.max(5, v * (h * 0.86));
      wctx.fillStyle = cleanOn ? "#5ce0a5" : "#f28b39";
      wctx.beginPath();
      wctx.roundRect(i * gap + 2, (h - bh) / 2, Math.max(3, gap - 4), bh, 3);
      wctx.fill();
    }
    ufuk.setAudioSpectrum(bands16, Math.min(1.0, (sum / bars) * 1.9));
  } else {
    const now = performance.now() * 0.006;
    for (let i = 0; i < bars; i++) {
      const v = 0.2 + 0.55 * Math.abs(Math.sin(now + i * 0.45));
      const bh = v * (h * 0.8);
      wctx.fillStyle = cleanOn ? "#5ce0a5" : "#f28b39";
      wctx.beginPath();
      wctx.roundRect(i * gap + 2, (h - bh) / 2, Math.max(3, gap - 4), bh, 3);
      wctx.fill();
    }
  }
  waveRaf = requestAnimationFrame(loopAudioWave);
}

document.querySelectorAll(".aud-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.audioMode = btn.dataset.mode;
    document.querySelectorAll(".aud-mode-btn").forEach((b) => b.classList.toggle("active", b === btn));
    if (Math.abs(audClean.currentTime - audNoisy.currentTime) > 0.06) {
      audClean.currentTime = audNoisy.currentTime;
    }
    syncAudioModeGains();
    if (!state.audioPlaying) drawIdleWave();
  });
});

playBtn.addEventListener("click", async () => {
  ensureAudioGraph();
  if (audioCtx?.state === "suspended") await audioCtx.resume();

  if (state.audioPlaying) {
    audNoisy.pause();
    audClean.pause();
    state.audioPlaying = false;
    cancelAnimationFrame(waveRaf);
    ufuk.setAudioSpectrum(null, 0);
    renderAudioLabels();
    drawIdleWave();
  } else {
    audClean.currentTime = audNoisy.currentTime;
    syncAudioModeGains();
    try {
      await Promise.all([audNoisy.play(), audClean.play()]);
      state.audioPlaying = true;
      renderAudioLabels();
      loopAudioWave();
    } catch {
      state.audioPlaying = false;
      renderAudioLabels();
    }
  }
});

drawIdleWave();

// 7. Scene 4: "Why 151 MB?" Modular Size Bar
function renderSizePacks() {
  const coreMB = state.os.kind === "linux" ? state.release.linSizeMB : state.release.winSizeMB;
  const maxRefMB = 850;
  let optMB = 0;

  const grid = document.getElementById("pack-grid");
  grid.innerHTML = "";

  for (const p of AI_PACKS) {
    const on = state.selectedPacks.has(p.id);
    if (on) optMB += p.mb;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `pack-item ${on ? "selected" : ""}`;
    btn.setAttribute("aria-pressed", String(on));
    btn.innerHTML = `
      <div class="pack-top">
        <span class="pack-name">${on ? "✓ " : "+ "}${p.name}</span>
        <span class="pack-mb">+${p.mb} MB</span>
      </div>
      <div class="pack-role">${state.lang === "tr" ? p.roleTr : p.roleEn}</div>
      <div class="pack-lic">${p.license}</div>
    `;
    btn.addEventListener("click", () => {
      if (state.selectedPacks.has(p.id)) state.selectedPacks.delete(p.id);
      else state.selectedPacks.add(p.id);
      renderSizePacks();
    });
    grid.appendChild(btn);
  }

  const totalMB = coreMB + optMB;
  document.getElementById("total-mb-num").textContent = `${totalMB} MB`;
  document.getElementById("opt-mb-breakdown").textContent =
    state.lang === "tr"
      ? `(${coreMB} MB çekirdek + ${optMB} MB isteğe bağlı AI)`
      : `(${coreMB} MB core + ${optMB} MB optional AI)`;

  document.getElementById("bar-core").style.width = `${Math.min(100, (coreMB / maxRefMB) * 100).toFixed(1)}%`;
  document.getElementById("bar-opt").style.width = `${Math.min(78, (optMB / maxRefMB) * 100).toFixed(1)}%`;
}

document.getElementById("reset-size-btn").addEventListener("click", () => {
  state.selectedPacks.clear();
  renderSizePacks();
});

// 8. Scene 5: 27-Tool Bento Grid + Screenshot Modal + Ctrl+K Palette
const shotModal = document.getElementById("shot-modal");
function openToolPreview(tool) {
  document.getElementById("shot-modal-title").textContent = tool[state.lang][0];
  document.getElementById("shot-modal-badge").textContent = tool.badge;
  document.getElementById("shot-modal-img").src = tool.shot;
  shotModal.classList.add("open");
  shotModal.setAttribute("aria-hidden", "false");
}

function closeShotModal() {
  shotModal.classList.remove("open");
  shotModal.setAttribute("aria-hidden", "true");
}

document.getElementById("shot-modal-close").addEventListener("click", closeShotModal);
shotModal.addEventListener("click", (e) => {
  if (e.target === shotModal) closeShotModal();
});

function renderBento() {
  const grid = document.getElementById("bento-grid");
  grid.innerHTML = "";
  const list = state.activeCat === "all" ? TOOLS : TOOLS.filter((x) => x.cat === state.activeCat);

  for (const tool of list) {
    const [title, desc] = tool[state.lang];
    const isNew = tool.badge.includes("3.0");
    const card = document.createElement("article");
    card.className = "tool-card";
    card.tabIndex = 0;
    card.innerHTML = `
      <div class="tool-card-top">
        <span class="tool-title">${title}</span>
        <span class="tool-badge ${isNew ? "is-new" : ""}">${tool.badge}</span>
      </div>
      <p class="tool-desc">${desc}</p>
    `;
    card.addEventListener("click", () => openToolPreview(tool));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openToolPreview(tool);
      }
    });
    grid.appendChild(card);
  }
}

document.querySelectorAll("#cat-tabs .seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.activeCat = btn.dataset.cat;
    document.querySelectorAll("#cat-tabs .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderBento();
  });
});

// Ctrl+K Command Palette
const palModal = document.getElementById("palette-modal");
const palInput = document.getElementById("palette-input");
const palList = document.getElementById("palette-list");

function openPalette() {
  state.paletteOpen = true;
  palModal.classList.add("open");
  palModal.setAttribute("aria-hidden", "false");
  palInput.value = "";
  state.paletteIdx = 0;
  renderPaletteList();
  requestAnimationFrame(() => palInput.focus());
}

function closePalette() {
  state.paletteOpen = false;
  palModal.classList.remove("open");
  palModal.setAttribute("aria-hidden", "true");
}

function renderPaletteList() {
  const q = palInput.value.trim().toLowerCase();
  state.paletteFiltered = TOOLS.filter((tool) => {
    if (!q) return true;
    const hay = `${tool.id} ${tool.badge} ${tool.en[0]} ${tool.en[1]} ${tool.tr[0]} ${tool.tr[1]}`.toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  });

  state.paletteIdx = Math.min(state.paletteIdx, Math.max(0, state.paletteFiltered.length - 1));
  palList.innerHTML = "";

  if (!state.paletteFiltered.length) {
    const empty = document.createElement("div");
    empty.style.padding = "18px 14px";
    empty.style.color = "var(--muted)";
    empty.style.fontSize = "0.86rem";
    empty.textContent = t("pal_empty");
    palList.appendChild(empty);
    return;
  }

  state.paletteFiltered.forEach((tool, idx) => {
    const [title, desc] = tool[state.lang];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `palette-item ${idx === state.paletteIdx ? "active" : ""}`;
    btn.innerHTML = `
      <div>
        <strong>${title}</strong>
        <span class="palette-item-sub">${desc}</span>
      </div>
      <span class="tool-badge">${tool.badge}</span>
    `;
    btn.addEventListener("click", () => {
      closePalette();
      openToolPreview(tool);
    });
    palList.appendChild(btn);
  });
}

document.getElementById("open-palette-btn").addEventListener("click", openPalette);
palModal.addEventListener("click", (e) => {
  if (e.target === palModal) closePalette();
});
palInput.addEventListener("input", () => {
  state.paletteIdx = 0;
  renderPaletteList();
});

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (state.paletteOpen) closePalette();
    else openPalette();
    return;
  }
  if (e.key === "Escape") {
    if (state.paletteOpen) closePalette();
    closeShotModal();
    return;
  }
  if (state.paletteOpen && state.paletteFiltered.length) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      state.paletteIdx = (state.paletteIdx + 1) % state.paletteFiltered.length;
      renderPaletteList();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      state.paletteIdx = (state.paletteIdx - 1 + state.paletteFiltered.length) % state.paletteFiltered.length;
      renderPaletteList();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = state.paletteFiltered[state.paletteIdx];
      if (chosen) {
        closePalette();
        openToolPreview(chosen);
      }
    }
  }
});

// Boot
applyLanguage(state.lang);
hydrateFromGitHub();
