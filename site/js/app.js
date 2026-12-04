/**
 * Amara Suite — 5-Chapter Cinematic Scroll Controller
 * Connects native page scroll to Three.js Z-axis camera choreography,
 * manages chapter scrubber, OS-smart downloads, GitHub API verification,
 * EN/TR switching, mobile drawer, 3D pause toggle, and 27-tool filtering.
 */
import { StudioCinema3D } from "./scene3d.js";
import { RELEASE_FALLBACK, TOOLS, COPY } from "./i18n.js";

const state = {
  lang: detectInitialLang(),
  os: detectVisitorOS(),
  release: { ...RELEASE_FALLBACK },
  releaseState: "loading",
  activeCat: "all",
  query: "",
  paused3d: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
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
  const el = document.getElementById("live-announce");
  if (el) el.textContent = msg;
}

async function copyTextSafe(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {}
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

// 1. Boot Three.js Cinema Engine + Scroll Choreography
const cinema = new StudioCinema3D(document.getElementById("stage-3d"));
const chapters = Array.from(document.querySelectorAll(".chapter"));
const railBtns = Array.from(document.querySelectorAll(".rail-btn"));

function computeChapterProgress() {
  const last = chapters.length - 1;
  if (last <= 0) return 0;
  const y = window.scrollY;
  const tops = chapters.map((ch) => ch.offsetTop);
  if (y <= tops[0]) return 0;
  if (y >= tops[last]) return 1;
  for (let i = 0; i < last; i++) {
    if (y >= tops[i] && y <= tops[i + 1]) {
      const span = Math.max(1, tops[i + 1] - tops[i]);
      return (i + (y - tops[i]) / span) / last;
    }
  }
  return 1;
}

function updateScroll() {
  cinema.setScrollProgress(computeChapterProgress());

  // Highlight active chapter based on viewport center
  const mid = window.scrollY + window.innerHeight * 0.45;
  let activeIdx = 0;
  chapters.forEach((ch, idx) => {
    const top = ch.offsetTop;
    const bottom = top + ch.offsetHeight;
    const inView = mid >= top - window.innerHeight * 0.2 && mid <= bottom + window.innerHeight * 0.2;
    ch.classList.toggle("is-active", inView || (idx === 0 && window.scrollY < 40));
    if (mid >= top) activeIdx = idx;
  });

  railBtns.forEach((b, idx) => {
    if (idx === activeIdx) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
  });
}

window.addEventListener("scroll", updateScroll, { passive: true });
window.addEventListener("resize", updateScroll, { passive: true });

railBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = document.getElementById(btn.dataset.target);
    target?.scrollIntoView({ behavior: state.paused3d ? "auto" : "smooth", block: "start" });
  });
});

// 2. Motion Pause Control (R-39)
const motionBtn = document.getElementById("motion-toggle");
function renderMotionBtn() {
  motionBtn.setAttribute("aria-pressed", String(state.paused3d));
  motionBtn.textContent = state.paused3d ? t("motion_play") : t("motion_pause");
}
motionBtn.addEventListener("click", () => {
  state.paused3d = !state.paused3d;
  cinema.setPaused(state.paused3d);
  renderMotionBtn();
});

// 3. Mobile Navigation Drawer (R-03, R-26, R-32)
const menuToggle = document.getElementById("menu-toggle");
const mobileDrawer = document.getElementById("mobile-drawer");

function setMenuOpen(open, returnFocus = false) {
  state.menuOpen = Boolean(open);
  menuToggle.setAttribute("aria-expanded", String(state.menuOpen));
  menuToggle.textContent = state.menuOpen ? t("nav_close") : t("nav_menu");
  mobileDrawer.hidden = !state.menuOpen;
  if (!state.menuOpen && returnFocus) menuToggle.focus();
}

menuToggle.addEventListener("click", () => setMenuOpen(!state.menuOpen));
mobileDrawer.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenuOpen(false)));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.menuOpen) setMenuOpen(false, true);
});

// 4. Smart OS Downloads + GitHub Releases Sync (loading / ready / error states)
function activeSha() {
  return state.os.kind === "linux" ? state.release.linSha256 : state.release.winSha256;
}

function renderReleaseInfo() {
  document.getElementById("header-version").textContent = `v${state.release.version}`;
  document.getElementById("sha-full-code").textContent = activeSha();

  const statusEl = document.getElementById("release-status");
  if (state.releaseState === "loading") statusEl.textContent = t("rel_loading");
  else if (state.releaseState === "ready") statusEl.textContent = t("rel_ready", { v: state.release.version });
  else statusEl.textContent = t("rel_err", { v: state.release.version });

  const pairs = [
    [document.getElementById("hero-dl"), document.getElementById("hero-dl-text"), document.getElementById("hero-dl-size")],
    [document.getElementById("final-dl"), document.getElementById("final-dl-text"), document.getElementById("final-dl-size")],
  ];
  const altLink = document.getElementById("hero-alt-dl");
  const osNote = document.getElementById("mobile-os-note");

  for (const [link, txt, sz] of pairs) {
    if (state.os.kind === "linux") {
      link.href = state.release.linUrl;
      txt.textContent = t("dl_lin");
      sz.textContent = `${state.release.linSizeMB} MB`;
      sz.hidden = false;
    } else if (state.os.kind === "other") {
      link.href = state.release.releasePage;
      txt.textContent = t("dl_mobile_cta");
      sz.hidden = true;
    } else {
      link.href = state.release.winUrl;
      txt.textContent = t("dl_win");
      sz.textContent = `${state.release.winSizeMB} MB`;
      sz.hidden = false;
    }
  }

  if (state.os.kind === "linux") {
    altLink.href = state.release.winUrl;
    altLink.textContent = t("dl_alt_win", { mb: state.release.winSizeMB });
    osNote.hidden = true;
  } else if (state.os.kind === "other") {
    altLink.href = state.release.winUrl;
    altLink.textContent = `Windows (${state.release.winSizeMB} MB) / Linux (${state.release.linSizeMB} MB)`;
    osNote.textContent = t("dl_mobile_note", { os: state.os.label });
    osNote.hidden = false;
  } else {
    altLink.href = state.release.linUrl;
    altLink.textContent = t("dl_alt_lin", { mb: state.release.linSizeMB });
    osNote.hidden = true;
  }
}

for (const id of ["hero-dl", "final-dl"]) {
  document.getElementById(id).addEventListener("click", (e) => {
    if (state.os.kind === "other") {
      e.preventDefault();
      copyTextSafe(window.location.href);
      document.getElementById(`${id}-text`).textContent = t("dl_copied");
      announce(t("dl_copied"));
      setTimeout(() => renderReleaseInfo(), 1800);
    }
  });
}

for (const id of ["hero-sha-btn", "final-sha-btn"]) {
  const btn = document.getElementById(id);
  btn.addEventListener("click", () => {
    copyTextSafe(activeSha());
    btn.textContent = t("dl_sha_copied");
    announce(t("dl_sha_copied"));
    setTimeout(() => {
      btn.textContent = t("dl_sha");
    }, 1800);
  });
}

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

// 5. Chapter 04: 27-Tool Compact Index + Search + Empty State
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
    li.className = "tool-item";
    li.innerHTML = `
      <div class="tool-main">
        <span class="tool-name"></span>
        <span class="tool-desc"></span>
      </div>
      <span class="tool-eng"></span>
    `;
    li.querySelector(".tool-name").textContent = name;
    li.querySelector(".tool-desc").textContent = desc;
    li.querySelector(".tool-eng").textContent = tool.engine;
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

// 6. Bilingual Instant Switch (EN <-> TR)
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

  renderMotionBtn();
  renderReleaseInfo();
  renderTools();
}

document.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyLanguage(btn.dataset.lang));
});

// Boot
applyLanguage(state.lang);
updateScroll();
fetchLatestRelease();
