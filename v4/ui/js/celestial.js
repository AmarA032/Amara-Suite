/**
 * Amara Suite v4.0 — Celestial Backdrop & Dual-Layer Parallax Engine
 * Powers the real NASA public-domain photographic Special Themes:
 *  - `earth`: NASA Artemis II Crescent Earth (`assets/themes/earth.webp`)
 *  - `moon`:  NASA LRO/LOLA Waxing Crescent Moon (`assets/themes/moon.webp`)
 *
 * Uses pure GPU `translate3d` spring-lerp mouse parallax + subtle workspace
 * scroll depth + an independent deep-space starfield depth layer. Sleeps at
 * 0% CPU/GPU whenever inactive or hidden.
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
    this.layer = document.getElementById("celestial-layer");
    this.img = document.getElementById("celestial-img");

    this.mode = null; // null | "earth" | "moon"
    this.calm = false;
    this.animOn = true;
    this.rtl = false;

    this.nx = 0; // normalized pointer [-1..1]
    this.ny = 0;
    this.scrollY = 0;
    this.cx = 0; // smoothed pointer [-1..1]
    this.cy = 0;
    this.cs = 0; // smoothed scroll px

    this.stars = [];
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    this.raf = 0;
    this.lastStarDraw = 0;

    if (!this.root) return;

    window.addEventListener("pointermove", (e) => {
      if (!this.mode || !this.animOn) return;
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      this.nx = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
      this.ny = Math.max(-1, Math.min(1, (e.clientY / h) * 2 - 1));
      this._ensureLoop();
    }, { passive: true });

    window.addEventListener("pointerleave", () => {
      this.nx = 0;
      this.ny = 0;
    }, { passive: true });

    window.addEventListener("resize", () => {
      if (this.mode) this._resize();
    }, { passive: true });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this._stop();
      else if (this.mode) this._ensureLoop();
    });

    const ws = document.getElementById("workspace");
    if (ws) {
      ws.addEventListener("scroll", () => {
        if (!this.mode || !this.animOn) return;
        this.scrollY = Math.min(560, ws.scrollTop || 0);
        this._ensureLoop();
      }, { passive: true });
    }
  }

  configure({ mode = null, calm = false, animOn = true, rtl = false } = {}) {
    if (!this.root) return;
    const nextMode = mode === "earth" || mode === "moon" ? mode : null;
    const changed = nextMode !== this.mode;
    this.calm = Boolean(calm);
    this.animOn = animOn !== false;
    this.rtl = Boolean(rtl);

    if (!nextMode) {
      this.mode = null;
      this._stop();
      this.root.hidden = true;
      this.root.classList.remove("is-vis", "mode-earth", "mode-moon");
      return;
    }

    this.mode = nextMode;
    this.root.hidden = false;
    this.root.classList.toggle("mode-earth", nextMode === "earth");
    this.root.classList.toggle("mode-moon", nextMode === "moon");

    if (this.img) {
      const targetSrc = ASSETS[nextMode];
      if (this.img.dataset.scene !== nextMode) {
        this.img.dataset.scene = nextMode;
        this.img.src = targetSrc;
      }
      this.img.style.transform = nextMode === "earth" && this.rtl ? "scaleX(-1)" : "";
    }

    if (changed) {
      this.cx = 0;
      this.cy = 0;
      this.cs = 0;
      this._seedStars(nextMode);
      this._resize();
      this._drawStars(performance.now());
      this._applyTransforms();
      this.reveal();
    } else if (!this.animOn) {
      this.cx = 0;
      this.cy = 0;
      this.cs = 0;
      this._applyTransforms();
      this._drawStars(0);
    }

    if (this.animOn) this._ensureLoop();
    else this._stop();
  }

  reveal() {
    if (!this.root || !this.mode) return;
    this.root.classList.remove("is-vis");
    void this.root.offsetWidth;
    requestAnimationFrame(() => {
      if (this.mode) this.root.classList.add("is-vis");
    });
  }

  _resize() {
    if (!this.starsCanvas) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, window.innerWidth + 40);
    this.h = Math.max(1, window.innerHeight + 40);
    this.starsCanvas.width = Math.round(this.w * this.dpr);
    this.starsCanvas.height = Math.round(this.h * this.dpr);
    if (this.starsCtx) this.starsCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._drawStars(performance.now());
  }

  _seedStars(mode) {
    // Rich deep-space starfield in the dark void (above lunar horizon for Moon; left/top sky for Earth)
    // Kept cleanly outside the planet/moon body so no star shines through the dark disc.
    const count = mode === "moon" ? 145 : 64;
    const rng = mulberry32(mode === "moon" ? 0x4d4f4f4e : 0x45415254);
    this.stars = [];
    let guard = 0;
    while (this.stars.length < count && guard++ < count * 6) {
      const x = rng();
      const y = mode === "moon" ? Math.pow(rng(), 1.15) * 0.64 : rng();
      if (mode === "moon") {
        // Exclude circular lunar body centered around (0.56, 1.32) with radius ~0.72
        const dx = (x - 0.56) * 1.45;
        const dy = y - 1.24;
        if (dx * dx + dy * dy < 0.44) continue;
      } else {
        // Exclude Earth sphere on right half centered around (0.86, 0.66)
        const dx = (x - 0.84) * 1.45;
        const dy = y - 0.66;
        if (dx * dx + dy * dy < 0.34) continue;
      }
      const bright = rng() > 0.84;
      this.stars.push({
        x,
        y,
        r: bright ? 1.0 + rng() * 0.65 : 0.48 + rng() * 0.55,
        baseA: bright ? 0.54 + rng() * 0.36 : 0.18 + rng() * 0.30,
        speed: 0.45 + rng() * 1.15,
        phase: rng() * Math.PI * 2,
        tint: rng() > 0.76 ? "#cfe2ff" : rng() > 0.58 ? "#fff6e5" : "#f5f7fb",
      });
    }
  }

  _drawStars(now) {
    const ctx = this.starsCtx;
    if (!ctx || !this.stars.length) return;
    ctx.clearRect(0, 0, this.w, this.h);
    const t = this.animOn ? now * 0.001 * (this.calm ? 0.35 : 1.0) : 0;
    for (const s of this.stars) {
      const tw = this.animOn ? 0.65 + 0.35 * Math.sin(t * s.speed + s.phase) : 0.88;
      ctx.globalAlpha = s.baseA * tw;
      ctx.fillStyle = s.tint;
      ctx.beginPath();
      ctx.arc(s.x * this.w, s.y * this.h, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  _applyTransforms() {
    const amp = this.calm ? 0.42 : 1.0;
    const px = -this.cx * 14 * amp;
    const py = -this.cy * 9.5 * amp - this.cs * 0.024 * amp;
    if (this.layer) {
      this.layer.style.transform = `translate3d(${px.toFixed(2)}px, ${py.toFixed(2)}px, 0)`;
    }
    if (this.starsCanvas) {
      // Far depth layer moves slower & slightly counter-scaled for authentic 3D parallax
      const sx = -this.cx * 5.2 * amp;
      const sy = -this.cy * 3.6 * amp - this.cs * 0.009 * amp;
      this.starsCanvas.style.transform = `translate3d(${sx.toFixed(2)}px, ${sy.toFixed(2)}px, 0)`;
    }
  }

  _ensureLoop() {
    if (this.raf || !this.mode || document.hidden || !this.animOn) return;
    const tick = (now) => {
      if (!this.mode || document.hidden || !this.animOn) {
        this.raf = 0;
        return;
      }
      const ease = 0.068;
      this.cx += (this.nx - this.cx) * ease;
      this.cy += (this.ny - this.cy) * ease;
      this.cs += (this.scrollY - this.cs) * 0.09;
      this._applyTransforms();

      // Gentle 20fps twinkle cadence keeps GPU almost completely idle
      if (now - this.lastStarDraw > 48) {
        this._drawStars(now);
        this.lastStarDraw = now;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  _stop() {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }
}
