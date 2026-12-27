/**
 * Amara Suite v4.0 — Celestial Backdrop Engine (Static Ultra-Sharp NASA Scenes)
 * Powers the real NASA public-domain photographic Special Themes:
 *  - `earth`: NASA Artemis II Crescent Earth (`assets/themes/earth.webp`)
 *  - `moon`:  NASA LRO/LOLA Waxing Crescent Moon (`assets/themes/moon.webp`)
 *
 * Zero parallax motion and zero idle RAF loop (0% continuous CPU/GPU).
 */

const ASSETS = {
  earth: "assets/themes/earth.webp",
  moon: "assets/themes/moon.webp",
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class CelestialBackdrop {
  constructor() {
    this.root = document.getElementById("celestial-backdrop");
    this.starsCanvas = document.getElementById("celestial-stars");
    this.starsCtx = this.starsCanvas ? this.starsCanvas.getContext("2d") : null;
    this.img = document.getElementById("celestial-img");

    this.mode = null; // null | "earth" | "moon"
    this.rtl = false;
    this.stars = [];
    this.w = 1;
    this.h = 1;
    this.dpr = 1;

    if (!this.root) return;

    window.addEventListener("resize", () => {
      if (this.mode) this._resize();
    }, { passive: true });
  }

  configure({ mode = null, rtl = false } = {}) {
    if (!this.root) return;
    const nextMode = mode === "earth" || mode === "moon" ? mode : null;
    const changed = nextMode !== this.mode;
    this.rtl = Boolean(rtl);

    if (!nextMode) {
      this.mode = null;
      this.root.hidden = true;
      this.root.classList.remove("is-vis", "mode-earth", "mode-moon");
      return;
    }

    this.mode = nextMode;
    this.root.hidden = false;
    this.root.classList.toggle("mode-earth", nextMode === "earth");
    this.root.classList.toggle("mode-moon", nextMode === "moon");

    if (this.img) {
      if (this.img.dataset.scene !== nextMode) {
        this.img.dataset.scene = nextMode;
        this.img.src = ASSETS[nextMode];
      }
      this.img.style.transform = nextMode === "earth" && this.rtl ? "scaleX(-1)" : "";
    }

    if (changed) {
      this._seedStars(nextMode);
      this._resize();
      this.reveal();
    }
  }

  reveal(instant = false) {
    if (!this.root || !this.mode) return;
    if (instant) {
      this.root.classList.add("is-vis");
      return;
    }
    this.root.classList.remove("is-vis");
    void this.root.offsetWidth;
    requestAnimationFrame(() => {
      if (this.mode) this.root.classList.add("is-vis");
    });
  }

  /** Wait briefly for the active NASA space image to decode so first window paint never pops in. */
  waitReady(timeoutMs = 120) {
    if (!this.mode || !this.img || (this.img.complete && this.img.naturalWidth > 0)) {
      return Promise.resolve();
    }
    const dec = typeof this.img.decode === "function" ? this.img.decode().catch(() => {}) : Promise.resolve();
    return Promise.race([dec, new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  _resize() {
    if (!this.starsCanvas) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, window.innerWidth);
    this.h = Math.max(1, window.innerHeight);
    this.starsCanvas.width = Math.round(this.w * this.dpr);
    this.starsCanvas.height = Math.round(this.h * this.dpr);
    if (this.starsCtx) this.starsCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._drawStars();
  }

  _seedStars(mode) {
    const count = mode === "moon" ? 42 : 20;
    const rng = mulberry32(mode === "moon" ? 0x4d4f4f4e : 0x45415254);
    this.stars = [];
    let guard = 0;
    while (this.stars.length < count && guard++ < count * 8) {
      const x = rng();
      const y = mode === "moon" ? Math.pow(rng(), 1.15) * 0.64 : rng();
      if (mode === "moon") {
        const dx = (x - 0.56) * 1.45;
        const dy = y - 1.24;
        if (dx * dx + dy * dy < 0.44) continue;
      } else {
        const dx = (x - 0.84) * 1.45;
        const dy = y - 0.66;
        if (dx * dx + dy * dy < 0.34) continue;
      }
      const bright = rng() > 0.86;
      this.stars.push({
        x,
        y,
        r: bright ? 0.85 + rng() * 0.35 : 0.42 + rng() * 0.38,
        alpha: bright ? 0.24 + rng() * 0.18 : 0.08 + rng() * 0.13,
        tint: rng() > 0.76 ? "#cfe2ff" : rng() > 0.58 ? "#fff6e5" : "#f5f7fb",
      });
    }
  }

  _drawStars() {
    const ctx = this.starsCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.w, this.h);
    for (const s of this.stars) {
      ctx.globalAlpha = s.alpha;
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(s.x * this.w, s.y * this.h, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
