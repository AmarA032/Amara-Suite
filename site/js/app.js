/**
 * Amara Suite — Minimal Architectural Page Controller
 * Handles OS detection, live GitHub Release verification (loading/ready/error),
 * EN/TR switching, real screenshot tabs, Horizon pause toggle, mobile nav drawer,
 * and keyboard-accessible 27-tool filtering.
 */
import { HorizonCanvas } from "./ufuk-gl.js";
import { RELEASE_FALLBACK, SCREENSHOTS, TOOLS, COPY } from "./i18n.js";

const state = {
  lang: detectInitialLang(),
  os: detectVisitorOS(),
  release: { ...RELEASE_FALLBACK },
  releaseState: "loading", // "loading" | "ready" | "error"
  activeShot: "home",
  activeCat: "all",
  query: "",
  horizonPaused: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  menuOpen: false,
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
  return { kind: "win", label: "Windows" };
}

function t(key, vars = {}) {
  const dict = COPY[state.lang] || COPY.en;
  let str = dict[key] ?? COPY.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}

function announce(msg) {
  const live = document.getElementById("live-announce");
  if (live) live.textContent = msg;
}

// 1. Subtle Horizon WebGL Motif + Accessible Pause Control (R-39)
const horizon = new HorizonCanvas(document.getElementById("horizon-canvas"));
const motionBtn = document.getElementById("motion-toggle");

function renderMotionToggle() {
  motionBtn.setAttribute("aria-pressed", String(state.horizonPaused));
  motionBtn.textContent = state.horizonPaused ? t("motion_play") : t("motion_pause");
}

motionBtn.addEventListener("click", () => {
  state.horizonPaused = !state.horizonPaused;
  horizon.setPaused(state.horizonPaused);
  renderMotionToggle();
});

// 2. Mobile Navigation Drawer (R-03, R-26, R-32)
const menuToggle = document.getElementById("menu-toggle");
const mobileDrawer = document.getElementById("mobile-drawer");

function setMenuOpen(open, returnFocus = false) {
  state.menuOpen = Boolean(open);
  menuToggle.setAttribute("aria-expanded", String(state.menuOpen));
  menuToggle.textContent = state.menuOpen ? t("nav_close") : t("nav_menu");
  mobileDrawer.hidden = !state.menuOpen;
  if (!state.menuOpen && returnFocus) {
    menuToggle.focus();
  }
}

menuToggle.addEventListener("click", () => setMenuOpen(!state.menuOpen));

mobileDrawer.querySelectorAll("a").forEach((link) => {
  link.addEventListener("click", () => setMenuOpen(false));
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.menuOpen) {
    setMenuOpen(false, true);
  }
});

// 3. Real Application Screenshot Switcher (3 real screens, explicit dimensions)
function renderShotTabs() {
  const wrap = document.getElementById("shot-tabs");
  wrap.innerHTML = "";
  const active = SCREENSHOTS.find((s) => s.id === state.activeShot) || SCREENSHOTS[0];
  const img = document.getElementById("hero-shot");
  if (img.getAttribute("src") !== active.src) {
    img.src = active.src;
  }
  img.alt = state.lang === "tr" ? active.altTr : active.altEn;

  SCREENSHOTS.forEach((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    btn.className = "shot-tab";
    btn.setAttribute("aria-selected", String(s.id === state.activeShot));
    btn.textContent = state.lang === "tr" ? s.tr : s.en;
    btn.addEventListener("click", () => {
      state.activeShot = s.id;
      renderShotTabs();
    });
    wrap.appendChild(btn);
  });
}

// 4. Smart OS Download & Verification UI
function activeChecksum() {
  return state.os.kind === "linux"
    ? { sha: state.release.linSha256, label: "Linux" }
    : { sha: state.release.winSha256, label: "Windows" };
}

function renderReleaseInfo() {
  const verEl = document.getElementById("header-version");
  const dlLink = document.getElementById("primary-dl");
  const dlText = document.getElementById("primary-dl-text");
  const dlSize = document.getElementById("primary-dl-size");
  const altLink = document.getElementById("alt-dl-link");
  const osNote = document.getElementById("mobile-os-note");
  const statusEl = document.getElementById("release-status");
  const { sha, label } = activeChecksum();

  verEl.textContent = `v${state.release.version}`;
  document.getElementById("spec-win-size").textContent = `${state.release.winSizeMB} MB (.exe, x64)`;
  document.getElementById("spec-lin-size").textContent = `${state.release.linSizeMB} MB (.tar.gz, x64)`;
  document.getElementById("sha-os-label").textContent = t("sha_label", { os: label });
  document.getElementById("sha-full-code").textContent = sha;

  if (state.releaseState === "loading") {
    statusEl.textContent = t("rel_status_loading");
  } else if (state.releaseState === "ready") {
    statusEl.textContent = t("rel_status_ready", { v: state.release.version });
  } else {
    statusEl.textContent = t("rel_status_err", { v: state.release.version });
  }

  if (state.os.kind === "linux") {
    dlLink.href = state.release.linUrl;
    dlText.textContent = t("dl_lin");
    dlSize.textContent = `${state.release.linSizeMB} MB`;
    dlSize.hidden = false;
    altLink.href = state.release.winUrl;
    altLink.textContent = t("dl_alt_win", { mb: state.release.winSizeMB });
    osNote.hidden = true;
  } else if (state.os.kind === "other") {
    dlLink.href = state.release.releasePage;
    dlText.textContent = t("dl_mobile_cta");
    dlSize.hidden = true;
    altLink.href = state.release.winUrl;
    altLink.textContent = `Windows (${state.release.winSizeMB} MB) / Linux (${state.release.linSizeMB} MB)`;
    osNote.textContent = t("dl_mobile_note", { os: state.os.label });
    osNote.hidden = false;
  } else {
    dlLink.href = state.release.winUrl;
    dlText.textContent = t("dl_win");
    dlSize.textContent = `${state.release.winSizeMB} MB`;
    dlSize.hidden = false;
    altLink.href = state.release.linUrl;
    altLink.textContent = t("dl_alt_lin", { mb: state.release.linSizeMB });
    osNote.hidden = true;
  }
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fallback when clipboard permission is unavailable
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch {}
}

document.getElementById("primary-dl").addEventListener("click", (e) => {
  if (state.os.kind === "other") {
    e.preventDefault();
    copyTextSafe(window.location.href);
    const dlText = document.getElementById("primary-dl-text");
    dlText.textContent = t("dl_copied");
    announce(t("dl_copied"));
    setTimeout(() => renderReleaseInfo(), 1800);
  }
});

function wireCopySha(btn) {
  btn.addEventListener("click", () => {
    const { sha } = activeChecksum();
    copyTextSafe(sha);
    btn.textContent = t("dl_sha_copied");
    announce(t("dl_sha_copied"));
    setTimeout(() => {
      btn.textContent = t("dl_sha");
    }, 1800);
  });
}
wireCopySha(document.getElementById("hero-sha-btn"));
wireCopySha(document.getElementById("spec-sha-btn"));

async function fetchLatestRelease() {
  state.releaseState = "loading";
  renderReleaseInfo();

  try {
    const cached = sessionStorage.getItem("amara_rel_v3");
    let rel = cached ? JSON.parse(cached) : null;
    if (!rel) {
      const res = await fetch("https://api.github.com/repos/AmarA032/Amara-Suite/releases/latest");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rel = await res.json();
      sessionStorage.setItem("amara_rel_v3", JSON.stringify(rel));
    }
    if (rel?.tag_name) {
      state.release.version = rel.tag_name.replace(/^v/i, "");
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const winA = assets.find((a) => a.name.endsWith(".exe") && !a.name.endsWith(".sig"));
      const linA = assets.find((a) => a.name.endsWith(".tar.gz") && !a.name.endsWith(".sig"));
      if (winA) {
        state.release.winUrl = winA.browser_download_url;
        state.release.winSizeMB = Math.round(winA.size / 1e6);
        if (winA.digest?.startsWith("sha256:")) state.release.winSha256 = winA.digest.slice(7);
      }
      if (linA) {
        state.release.linUrl = linA.browser_download_url;
        state.release.linSizeMB = Math.round(linA.size / 1e6);
        if (linA.digest?.startsWith("sha256:")) state.release.linSha256 = linA.digest.slice(7);
      }
    }
    state.releaseState = "ready";
  } catch {
    state.releaseState = "error";
  }
  renderReleaseInfo();
}

// 5. 27-Tool Architectural Index + Filter + Empty State (R-27)
const searchInput = document.getElementById("tool-search");
const toolsList = document.getElementById("tools-list");
const emptyBox = document.getElementById("tools-empty");
const emptyText = document.getElementById("tools-empty-text");

function renderTools() {
  const q = state.query.trim().toLowerCase();
  const filtered = TOOLS.filter((tool) => {
    if (state.activeCat !== "all" && tool.cat !== state.activeCat) return false;
    if (!q) return true;
    const [name, desc] = tool[state.lang];
    const hay = `${tool.id} ${tool.engine} ${name} ${desc}`.toLowerCase();
    return q.split(/\s+/).every((tok) => hay.includes(tok));
  });

  toolsList.innerHTML = "";
  if (!filtered.length) {
    emptyText.textContent = t("empty_title", { q: state.query.trim() });
    emptyBox.hidden = false;
    return;
  }

  emptyBox.hidden = true;
  const frag = document.createDocumentFragment();
  for (const tool of filtered) {
    const [name, desc] = tool[state.lang];
    const li = document.createElement("li");
    li.className = "tool-row";
    li.innerHTML = `
      <span class="tool-name"></span>
      <span class="tool-desc"></span>
      <span class="tool-engine"></span>
    `;
    li.querySelector(".tool-name").textContent = name;
    li.querySelector(".tool-desc").textContent = desc;
    li.querySelector(".tool-engine").textContent = tool.engine;
    frag.appendChild(li);
  }
  toolsList.appendChild(frag);
}

searchInput.addEventListener("input", () => {
  state.query = searchInput.value;
  renderTools();
});

document.querySelectorAll("#cat-list .cat-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.activeCat = btn.dataset.cat;
    document.querySelectorAll("#cat-list .cat-btn").forEach((b) => {
      b.setAttribute("aria-pressed", String(b === btn));
    });
    renderTools();
  });
});

document.getElementById("clear-filter-btn").addEventListener("click", () => {
  state.query = "";
  state.activeCat = "all";
  searchInput.value = "";
  document.querySelectorAll("#cat-list .cat-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.cat === "all"));
  });
  renderTools();
  searchInput.focus();
});

// 6. Bilingual Instant Switch
function applyLanguage(lang) {
  state.lang = lang;
  document.documentElement.lang = lang;
  try {
    localStorage.setItem("amara_site_lang", lang);
  } catch {}

  document.querySelectorAll(".lang-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
  });

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });

  searchInput.placeholder = t("search_placeholder");
  document.getElementById("hero-sha-btn").textContent = t("dl_sha");
  menuToggle.textContent = state.menuOpen ? t("nav_close") : t("nav_menu");

  renderMotionToggle();
  renderShotTabs();
  renderReleaseInfo();
  renderTools();
}

document.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
});

// Boot
applyLanguage(state.lang);
fetchLatestRelease();
