/**
 * Amara Suite v4.0 — Full Tactile Feel, Motion, Particle Backdrop & UI Sound Engine
 * Exact 1:1 port of:
 *  - `sounds.py`     (Web Audio "new" cinematic / "classic" crisp clicks / success / error / bell / tick)
 *  - `backdrop.py`   (6 particle effects: stars | sakura | autumn | snow | hearts | network)
 *  - `feel.py`       (Ripple, 0.97 PressScale, SmoothScroll 260ms, ScrollFade, DragGlow, Burst confetti, error shake)
 *  - `focusring.py`  (Gliding 190ms animated prismatic Horizon keyboard focus ring on Tab / Shift+Tab)
 *  - `droplet.py`    (Liquid glass file droplet with velocity stretch -> feeds Ufuk shader `u_drop`!)
 *  - `glassknob.py`  (Refractive red/blue chromatic glass swell on switches & sliders while held/toggling)
 *  - `basic.py`      (Gliding 2px Segmented underline indicator)
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.08;
    this.style = "new";
  }

  configure({ enabled, volume, style }) {
    if (enabled !== undefined) this.enabled = Boolean(enabled);
    if (volume !== undefined) this.volume = Math.max(0, Math.min(1, Number(volume) / 100));
    if (style) this.style = style;
  }

  _ctx() {
    if (!this.enabled || this.volume <= 0.001) return null;
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return this.ctx;
    } catch {
      return null;
    }
  }

  _tone(freq, dur, { type = "sine", endFreq = null, gain = 1.0, delay = 0 } = {}) {
    const ctx = this._ctx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    }
    const peak = Math.max(0.0002, this.volume * gain * 0.45);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + Math.min(0.01, dur * 0.22));
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.025);
  }

  click() {
    if (this.style === "classic") {
      this._tone(680, 0.030, { type: "triangle", endFreq: 310, gain: 0.42 });
    } else {
      this._tone(410, 0.046, { type: "sine", endFreq: 205, gain: 0.52 });
      this._tone(820, 0.022, { type: "sine", endFreq: 520, gain: 0.16 });
    }
  }

  tick() {
    this._tone(920, 0.018, { type: "triangle", endFreq: 420, gain: 0.28 });
  }

  nav() {
    if (this.style === "classic") {
      this._tone(520, 0.035, { type: "sine", endFreq: 620, gain: 0.35 });
    } else {
      this._tone(295, 0.072, { type: "sine", endFreq: 455, gain: 0.42 });
      this._tone(590, 0.055, { type: "sine", endFreq: 720, gain: 0.14, delay: 0.012 });
    }
  }

  toggle(on) {
    this._tone(on ? 430 : 390, 0.062, {
      type: "sine",
      endFreq: on ? 670 : 255,
      gain: 0.46,
    });
  }

  drop() {
    this._tone(240, 0.11, { type: "sine", endFreq: 510, gain: 0.62 });
    this._tone(480, 0.08, { type: "sine", endFreq: 760, gain: 0.22, delay: 0.03 });
  }

  success() {
    this._tone(523.25, 0.18, { type: "sine", gain: 0.72, delay: 0 });
    this._tone(659.25, 0.22, { type: "sine", gain: 0.68, delay: 0.065 });
    this._tone(783.99, 0.34, { type: "sine", gain: 0.62, delay: 0.13 });
    this._tone(1046.5, 0.42, { type: "sine", gain: 0.28, delay: 0.19 });
  }

  error() {
    this._tone(250, 0.14, { type: "triangle", endFreq: 185, gain: 0.62, delay: 0 });
    this._tone(190, 0.18, { type: "triangle", endFreq: 140, gain: 0.52, delay: 0.1 });
  }

  bell() {
    this._tone(880, 0.55, { type: "sine", gain: 1.05, delay: 0 });
    this._tone(1318.5, 0.65, { type: "sine", gain: 0.68, delay: 0.11 });
    this._tone(1760, 0.85, { type: "sine", gain: 0.42, delay: 0.22 });
  }
}

class ParticleEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.enabled = false;
    this.style = "stars";
    this.calm = false;
    this.items = [];
    this.mx = -9999;
    this.my = -9999;
    this.raf = 0;
    this.last = 0;

    window.addEventListener("resize", () => this.resize(), { passive: true });
    window.addEventListener("pointermove", (e) => {
      this.mx = e.clientX;
      this.my = e.clientY;
    }, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (this.enabled) this.start();
    });
    this.resize();
  }

  configure({ enabled, style, calm }) {
    const needRebuild = style && style !== this.style;
    if (style) this.style = style;
    if (calm !== undefined) this.calm = Boolean(calm);
    if (enabled !== undefined) this.enabled = Boolean(enabled);

    this.canvas.hidden = !this.enabled;
    if (!this.enabled) {
      this.stop();
      this.ctx?.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    if (needRebuild || this.items.length === 0) this._seed();
    this.start();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, window.innerWidth);
    this.h = Math.max(1, window.innerHeight);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _seed() {
    const counts = { stars: 44, sakura: 26, autumn: 22, snow: 42, hearts: 20, network: 34 };
    const n = counts[this.style] || 30;
    const autumnCols = ["#d97736", "#c4452b", "#e0a53c", "#9e3b24"];
    const sakuraCols = ["#ffc7da", "#ff9ec2", "#ffe0ec"];
    this.items = Array.from({ length: n }, () => ({
      x: Math.random() * this.w,
      y: Math.random() * this.h,
      vx: this.style === "network" ? (Math.random() - 0.5) * 24 : (Math.random() - 0.5) * 18,
      vy: this.style === "network" ? (Math.random() - 0.5) * 24 : this.style === "hearts" ? -(14 + Math.random() * 22) : 14 + Math.random() * 28,
      r: this.style === "stars" ? 0.9 + Math.random() * 1.8 : 2.8 + Math.random() * 4.5,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 1.4,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.22 + Math.random() * 0.45,
      color:
        this.style === "autumn"
          ? autumnCols[Math.floor(Math.random() * autumnCols.length)]
          : this.style === "sakura"
            ? sakuraCols[Math.floor(Math.random() * sakuraCols.length)]
            : "#f5f5f7",
    }));
  }

  _drawHeart(ctx, r) {
    ctx.beginPath();
    ctx.moveTo(0, r * 0.35);
    ctx.bezierCurveTo(-r, -r * 0.45, -r * 0.55, -r * 1.15, 0, -r * 0.45);
    ctx.bezierCurveTo(r * 0.55, -r * 1.15, r, -r * 0.45, 0, r * 0.35);
    ctx.fill();
  }

  _step(dt, now) {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.w, this.h);
    const spd = this.calm ? 0.35 : 1.0;
    const t = now * 0.001;

    if (this.style === "network") {
      for (const p of this.items) {
        p.x += p.vx * dt * spd;
        p.y += p.vy * dt * spd;
        if (p.x < 0 || p.x > this.w) p.vx *= -1;
        if (p.y < 0 || p.y > this.h) p.vy *= -1;
      }
      ctx.strokeStyle = "rgba(245, 245, 247, 0.09)";
      ctx.lineWidth = 1;
      for (let i = 0; i < this.items.length; i++) {
        const a = this.items[i];
        for (let j = i + 1; j < this.items.length; j++) {
          const b = this.items[j];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < 135) {
            ctx.globalAlpha = (1 - d / 135) * 0.45;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          }
        }
        const dm = Math.hypot(a.x - this.mx, a.y - this.my);
        if (dm < 170) {
          ctx.globalAlpha = (1 - dm / 170) * 0.65;
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(this.mx, this.my); ctx.stroke();
        }
      }
      ctx.fillStyle = "rgba(245, 245, 247, 0.38)";
      for (const p of this.items) {
        ctx.globalAlpha = p.alpha;
        ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      return;
    }

    for (const p of this.items) {
      if (this.style === "stars") {
        p.x = (p.x + 2.5 * dt * spd + this.w) % this.w;
        p.y = (p.y - 1.5 * dt * spd + this.h) % this.h;
        ctx.globalAlpha = p.alpha * (0.4 + 0.6 * Math.sin(t * 1.4 + p.phase));
        ctx.fillStyle = "#f5f3ee";
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      } else {
        p.x += (p.vx + Math.sin(t * 1.1 + p.phase) * 14) * dt * spd;
        p.y += p.vy * dt * spd;
        p.rot += p.vrot * dt * spd;
        if (p.vy > 0 && p.y > this.h + 16) { p.y = -14; p.x = Math.random() * this.w; }
        if (p.vy < 0 && p.y < -16) { p.y = this.h + 14; p.x = Math.random() * this.w; }
        if (p.x > this.w + 20) p.x = -16;
        if (p.x < -20) p.x = this.w + 16;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = p.alpha * 0.72;
        if (this.style === "snow") {
          ctx.fillStyle = "#ffffff";
          ctx.beginPath(); ctx.arc(0, 0, p.r * 0.52, 0, Math.PI * 2); ctx.fill();
        } else if (this.style === "hearts") {
          ctx.fillStyle = "#ff82b8";
          this._drawHeart(ctx, p.r * 1.1);
        } else {
          ctx.fillStyle = p.color;
          ctx.beginPath(); ctx.ellipse(0, 0, p.r * 1.25, p.r * 0.62, 0, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }

  start() {
    if (this.raf || !this.enabled) return;
    this.last = performance.now();
    const tick = (now) => {
      this.raf = 0;
      if (!this.enabled || document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.last) / 1000));
      this.last = now;
      this._step(dt, now);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
  }
}

/* --------------------------------------------------------------------------
   Global Button Ripple (`feel.Ripple`, 380ms) + Liquid Glass Knobs (`glassknob.py`)
   -------------------------------------------------------------------------- */
export function bindGlobalFeel() {
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || document.body.classList.contains("no-anim")) return;
    const btn = e.target.closest?.(".btn-primary, .btn-outline, .btn-tool, .btn-danger, .calc-key, .preset-btn");
    if (btn && !btn.disabled) {
      const r = btn.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const far = Math.max(
        Math.hypot(x, y), Math.hypot(r.width - x, y),
        Math.hypot(x, r.height - y), Math.hypot(r.width - x, r.height - y)
      );
      const rip = document.createElement("span");
      rip.className = "btn-ripple";
      rip.style.left = `${x}px`;
      rip.style.top = `${y}px`;
      rip.style.width = `${far * 2}px`;
      rip.style.height = `${far * 2}px`;
      btn.appendChild(rip);
      setTimeout(() => rip.remove(), 410);
    }

    // Liquid glass slider knob swell
    const rng = e.target.closest?.("input.range-slider");
    if (rng) {
      rng.classList.add("is-glass");
      const up = () => { rng.classList.remove("is-glass"); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
      window.addEventListener("pointerup", up, { passive: true });
      window.addEventListener("pointercancel", up, { passive: true });
    }

    // Liquid glass switch bead swell while held or toggling
    const sw = e.target.closest?.(".switch");
    if (sw && !sw.disabled) {
      sw.classList.add("is-glass");
      const clear = () => setTimeout(() => sw.classList.remove("is-glass"), 220);
      window.addEventListener("pointerup", clear, { once: true, passive: true });
      window.addEventListener("pointercancel", clear, { once: true, passive: true });
    }
  }, { passive: true });

  // Dynamic filled sub-page track on range sliders (matches QSlider::sub-page:horizontal)
  const syncRange = (el) => {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const val = Number(el.value || 0);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    el.style.setProperty("--fill-pct", `${pct.toFixed(2)}%`);
  };
  document.addEventListener("input", (e) => {
    if (e.target?.matches?.("input.range-slider")) syncRange(e.target);
  });
  return syncRange;
}

export function syncAllRanges(root) {
  root.querySelectorAll("input.range-slider").forEach((el) => {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const val = Number(el.value || 0);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    el.style.setProperty("--fill-pct", `${pct.toFixed(2)}%`);
  });
}

/* --------------------------------------------------------------------------
   Sliding Segmented Underline Indicator (`basic.Segmented`)
   -------------------------------------------------------------------------- */
const prevSegRects = new Map();

export function syncSegmentedBars(root) {
  root.querySelectorAll(".segmented").forEach((bar, idx) => {
    const active = bar.querySelector('.seg-btn[aria-pressed="true"]');
    if (!active) return;
    let ink = bar.querySelector(":scope > .seg-ink");
    if (!ink) {
      ink = document.createElement("span");
      ink.className = "seg-ink";
      bar.appendChild(ink);
    }
    const br = bar.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    if (!ar.width) return;
    const left = ar.left - br.left + bar.scrollLeft;
    const width = ar.width;
    const key = bar.id || bar.dataset.segKey || `seg_${idx}`;
    const prev = prevSegRects.get(key);
    prevSegRects.set(key, { left, width });

    if (prev && !document.body.classList.contains("no-anim") && (Math.abs(prev.left - left) > 1 || Math.abs(prev.width - width) > 1)) {
      ink.style.transition = "none";
      ink.style.transform = `translateX(${prev.left.toFixed(1)}px)`;
      ink.style.width = `${prev.width.toFixed(1)}px`;
      void ink.offsetWidth;
      ink.style.transition = "";
    }
    ink.style.transform = `translateX(${left.toFixed(1)}px)`;
    ink.style.width = `${width.toFixed(1)}px`;
  });
}

/* --------------------------------------------------------------------------
   Smooth Wheel Scroll (`feel._SmoothScroll`, 260ms ease-out) + ScrollFade
   -------------------------------------------------------------------------- */
export function bindSmoothScroll(el) {
  if (!el) return;
  let target = null;
  let from = 0;
  let startTs = 0;
  let raf = 0;
  let fadeTimer = 0;
  const DUR = 260;

  const pokeScrollbar = () => {
    el.classList.add("is-scrolling");
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => el.classList.remove("is-scrolling"), 560);
  };
  el.addEventListener("scroll", pokeScrollbar, { passive: true });

  const step = (now) => {
    raf = 0;
    if (target === null) return;
    const t = Math.min(1, (now - startTs) / DUR);
    const e = 1 - Math.pow(1 - t, 3);
    el.scrollTop = from + (target - from) * e;
    if (t < 1) raf = requestAnimationFrame(step);
    else target = null;
  };

  el.addEventListener("wheel", (ev) => {
    if (document.body.classList.contains("no-anim")) return;
    if (ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey) return;
    if (ev.target.closest?.("textarea, select, pre.log-box, .palette-list")) return;
    if (ev.deltaMode === 0 && Math.abs(ev.deltaY) < 48) return; // smooth touchpad gestures stay native
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) return;
    ev.preventDefault();
    pokeScrollbar();
    const delta = ev.deltaMode === 1 ? ev.deltaY * 36 : ev.deltaY * 1.15;
    const base = target !== null ? target : el.scrollTop;
    target = Math.max(0, Math.min(max, base + delta));
    from = el.scrollTop;
    startTs = performance.now();
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: false });
}

/* --------------------------------------------------------------------------
   Gliding Keyboard Focus Ring (`amara/widgets/focusring.py`, 190ms)
   -------------------------------------------------------------------------- */
export function bindFocusRing() {
  const ring = document.createElement("div");
  ring.className = "focus-ring";
  ring.setAttribute("aria-hidden", "true");
  document.body.appendChild(ring);

  let kbMode = false;
  let activeEl = null;

  const place = (el) => {
    if (!el || !el.isConnected) { ring.classList.remove("is-on"); activeEl = null; return; }
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) { ring.classList.remove("is-on"); return; }
    const pad = 4;
    ring.style.left = `${(r.left - pad).toFixed(1)}px`;
    ring.style.top = `${(r.top - pad).toFixed(1)}px`;
    ring.style.width = `${(r.width + pad * 2).toFixed(1)}px`;
    ring.style.height = `${(r.height + pad * 2).toFixed(1)}px`;
    ring.style.borderRadius = `${r.height >= 30 ? 12 : 9}px`;
    ring.classList.add("is-on");
  };

  window.addEventListener("keydown", (e) => {
    if (e.key === "Tab" || e.key.startsWith("Arrow")) kbMode = true;
  }, true);
  window.addEventListener("pointerdown", () => {
    kbMode = false;
    activeEl = null;
    ring.classList.remove("is-on");
  }, true);
  document.addEventListener("focusin", (e) => {
    if (!kbMode || e.target?.matches?.(".stage-link-input, .palette-input")) {
      ring.classList.remove("is-on");
      return;
    }
    activeEl = e.target;
    place(activeEl);
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) {
        activeEl = null;
        ring.classList.remove("is-on");
      }
    }, 0);
  });
  window.addEventListener("scroll", () => { if (activeEl) place(activeEl); }, true);
  window.addEventListener("resize", () => { if (activeEl) place(activeEl); }, { passive: true });
}

/* --------------------------------------------------------------------------
   Liquid Glass File Drag Droplet (`droplet.py` -> `u_drop`) + `DragGlow`
   -------------------------------------------------------------------------- */
export function createDragFX(ufuk) {
  const glow = document.createElement("div");
  glow.className = "drag-glow";
  glow.setAttribute("aria-hidden", "true");
  document.body.appendChild(glow);

  const bead = document.createElement("div");
  bead.className = "drag-droplet";
  bead.setAttribute("aria-hidden", "true");
  document.body.appendChild(bead);

  let mode = "idle"; // idle | follow | leave | drop
  let gx = 0, gy = 0, cx = 0, cy = 0, vx = 0, vy = 0, r = 0, a = 0;
  let raf = 0, last = 0;
  const R = 30;

  const tick = (now) => {
    raf = 0;
    const dt = Math.min(0.05, Math.max(0.004, (now - last) / 1000));
    last = now;
    const px = cx, py = cy;
    if (mode !== "drop") {
      const k = Math.min(1, dt / 0.055);
      cx += (gx - cx) * k;
      cy += (gy - cy) * k;
    }
    vx += ((cx - px) / dt - vx) * Math.min(1, dt / 0.06);
    vy += ((cy - py) / dt - vy) * Math.min(1, dt / 0.06);
    if (mode === "follow") {
      r += (1 - r) * Math.min(1, dt / 0.10);
      a += (1 - a) * Math.min(1, dt / 0.08);
    } else if (mode === "leave") {
      a += (0 - a) * Math.min(1, dt / 0.09);
    } else if (mode === "drop") {
      r = Math.max(0, r - dt / 0.22);
    }
    if (a < 0.01 || r < 0.01) {
      mode = "idle"; a = 0; r = 0;
      bead.style.opacity = "0";
      ufuk?.setDrop?.(0, 0, 0, 0);
      return;
    }
    const sp = Math.hypot(vx, vy);
    const st = Math.min(0.28, sp / 3200);
    const ang = sp > 1 ? Math.atan2(vy, vx) : 0;
    const sx = r * (1 + st);
    const sy = r * (1 - 0.55 * st);
    bead.style.opacity = a.toFixed(3);
    bead.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%,-50%) rotate(${ang.toFixed(3)}rad) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    ufuk?.setDrop?.(cx, cy, R * r, a);
    raf = requestAnimationFrame(tick);
  };

  return {
    track(x, y) {
      glow.classList.add("is-on");
      if (document.body.classList.contains("no-anim") || x == null || y == null) return;
      if (mode === "idle" || mode === "drop") { cx = x; cy = y; vx = 0; vy = 0; }
      gx = x; gy = y; mode = "follow";
      if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
    },
    leave() {
      glow.classList.remove("is-on");
      if (mode === "follow") mode = "leave";
    },
    drop() {
      glow.classList.remove("is-on");
      if (mode === "follow" || mode === "leave") mode = "drop";
    },
  };
}

/* --------------------------------------------------------------------------
   Job Completion Burst (`amara/widgets/feel.py` Burst — 26 particles + ring)
   -------------------------------------------------------------------------- */
export function spawnBurst(anchorEl) {
  if (!anchorEl || document.body.classList.contains("no-anim")) return;
  const r = anchorEl.getBoundingClientRect();
  if (!r.width) return;
  const ox = r.right - 4;
  const oy = r.top + r.height * 0.5;
  const PAD = 115;

  const cv = document.createElement("canvas");
  cv.width = PAD * 2 * 2;
  cv.height = PAD * 2 * 2;
  cv.style.cssText = `position:fixed;left:${ox - PAD}px;top:${oy - PAD}px;width:${PAD * 2}px;height:${PAD * 2}px;pointer-events:none;z-index:85`;
  document.body.appendChild(cv);
  const ctx = cv.getContext("2d");
  ctx.scale(2, 2);

  const cs = getComputedStyle(document.documentElement);
  const cols = [
    (cs.getPropertyValue("--accent") || "#f5f5f7").trim(),
    (cs.getPropertyValue("--accent2") || "#a1a1a6").trim(),
    (cs.getPropertyValue("--success") || "#4ade80").trim(),
  ];
  const parts = Array.from({ length: 26 }, (_, i) => {
    const ang = ((200 + Math.random() * 140) * Math.PI) / 180;
    const sp = 110 + Math.random() * 190;
    return { vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, sz: 1.6 + Math.random() * 1.9, col: cols[i % 3] };
  });

  const LIFE = 0.92;
  const start = performance.now();
  const step = (now) => {
    const t = (now - start) / 1000;
    if (t >= LIFE) { cv.remove(); return; }
    const k = t / LIFE;
    const fade = Math.pow(Math.max(0, 1 - k), 1.2);
    ctx.clearRect(0, 0, PAD * 2, PAD * 2);

    ctx.save();
    ctx.globalAlpha = 0.52 * fade;
    ctx.strokeStyle = cols[0];
    ctx.lineWidth = 2;
    const rr = 8 + 68 * (1 - Math.pow(1 - Math.min(1, k * 1.6), 3));
    ctx.beginPath(); ctx.arc(PAD, PAD, rr, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();

    for (const p of parts) {
      const x = PAD + p.vx * t;
      const y = PAD + p.vy * t + 0.5 * 520 * t * t;
      ctx.globalAlpha = fade;
      ctx.fillStyle = p.col;
      ctx.beginPath(); ctx.arc(x, y, p.sz * (1 - 0.4 * k), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* --------------------------------------------------------------------------
   Damped Sinusoidal Validation Shake + Red Flash (`feel.shake`, 420ms)
   -------------------------------------------------------------------------- */
export function shakeError(el) {
  if (!el) return;
  sounds.error();
  if (document.body.classList.contains("no-anim")) return;
  el.classList.remove("is-error-flash");
  void el.offsetWidth;
  el.classList.add("is-error-flash");
  const frames = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const dx = Math.round(9 * Math.exp(-4.5 * t) * Math.sin(2 * Math.PI * 4 * t));
    frames.push({ transform: `translateX(${dx}px)` });
  }
  el.animate(frames, { duration: 420, easing: "linear" });
  setTimeout(() => el.classList.remove("is-error-flash"), 650);
}

export function bindCardRimLight(root) {
  root.addEventListener("pointermove", (e) => {
    const card = e.target.closest?.(".card, .suggest-card");
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
    card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
  }, { passive: true });
}

export function spawnUwuBubble(x, y) {
  const words = ["nya~", "uwu", "♡", "purr~"];
  const el = document.createElement("span");
  el.className = "uwu-bubble";
  el.textContent = words[Math.floor(Math.random() * words.length)];
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 750);
}

export const sounds = new SoundEngine();
export function createParticles(canvas) {
  return new ParticleEngine(canvas);
}
