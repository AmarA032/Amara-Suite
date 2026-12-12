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

    const isLight = document.body.classList.contains("theme-light");

    if (this.style === "network") {
      for (const p of this.items) {
        p.x += p.vx * dt * spd;
        p.y += p.vy * dt * spd;
        if (p.x < 0 || p.x > this.w) p.vx *= -1;
        if (p.y < 0 || p.y > this.h) p.vy *= -1;
      }
      ctx.strokeStyle = isLight ? "rgba(96, 52, 82, 0.14)" : "rgba(245, 245, 247, 0.09)";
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
      ctx.fillStyle = isLight ? "rgba(120, 62, 98, 0.42)" : "rgba(245, 245, 247, 0.38)";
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
        ctx.fillStyle = isLight ? "#c76c98" : "#f5f3ee";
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
   Smooth Wheel Scroll (`feel._SmoothScroll`, 260ms) + Auto-Hiding Overlay
   Scrollbar (`feel._ScrollFade`: 170ms fade-in, 500ms hold, 480ms fade-out)
   -------------------------------------------------------------------------- */
const overlayScrollbars = [];

export function refreshScrollbars() {
  for (const sb of overlayScrollbars) sb.sync(false);
}

function bindOverlayScrollbar(el) {
  const track = document.createElement("div");
  track.className = "v3-scrollbar";
  track.setAttribute("aria-hidden", "true");
  const thumb = document.createElement("div");
  thumb.className = "v3-scrollbar-thumb";
  track.appendChild(thumb);
  document.body.appendChild(track);

  let holdTimer = 0;
  let edgeHover = false;
  let dragging = false;
  let dragStartY = 0;
  let dragStartScroll = 0;
  let lastTop = el.scrollTop;
  let trackPadTop = el.id === "workspace" ? 38 : 4;
  let trackPadBot = 8;

  const scheduleHide = () => {
    clearTimeout(holdTimer);
    if (edgeHover || dragging) return;
    holdTimer = setTimeout(() => {
      if (!edgeHover && !dragging) track.classList.remove("is-vis");
    }, 500);
  };

  const sync = (reveal = false) => {
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 1 || !el.isConnected) {
      track.classList.remove("is-vis");
      track.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.height < 24 || r.width < 24) {
      track.style.display = "none";
      return;
    }
    track.style.display = "block";
    const rtl = document.documentElement.dir === "rtl";
    const topY = r.top + trackPadTop;
    const availH = Math.max(24, r.height - trackPadTop - trackPadBot);
    track.style.top = `${topY.toFixed(1)}px`;
    track.style.height = `${availH.toFixed(1)}px`;
    track.style.left = rtl ? `${r.left.toFixed(1)}px` : `${(r.right - 14).toFixed(1)}px`;

    const ratio = el.clientHeight / Math.max(1, el.scrollHeight);
    const thumbH = Math.max(28, Math.min(availH - 4, availH * ratio));
    const maxY = Math.max(0, availH - thumbH);
    const thumbY = (el.scrollTop / max) * maxY;
    thumb.style.height = `${thumbH.toFixed(1)}px`;
    thumb.style.transform = `translate3d(0, ${thumbY.toFixed(1)}px, 0)`;

    if (reveal) {
      track.classList.add("is-vis");
      scheduleHide();
    }
  };

  el.addEventListener("scroll", () => {
    const moved = Math.abs(el.scrollTop - lastTop) > 0.5;
    lastTop = el.scrollTop;
    sync(moved);
  }, { passive: true });

  window.addEventListener("pointermove", (e) => {
    if (dragging) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 1) { edgeHover = false; return; }
    const r = el.getBoundingClientRect();
    const rtl = document.documentElement.dir === "rtl";
    const inY = e.clientY >= r.top + trackPadTop && e.clientY <= r.bottom - trackPadBot;
    const nearEdge = rtl
      ? e.clientX >= r.left && e.clientX <= r.left + 15
      : e.clientX <= r.right && e.clientX >= r.right - 15;
    const nowHover = inY && nearEdge;
    if (nowHover && !edgeHover) {
      edgeHover = true;
      sync(true);
    } else if (!nowHover && edgeHover) {
      edgeHover = false;
      scheduleHide();
    }
  }, { passive: true });

  thumb.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    dragStartY = e.clientY;
    dragStartScroll = el.scrollTop;
    track.classList.add("is-vis", "is-drag");
    clearTimeout(holdTimer);
    thumb.setPointerCapture?.(e.pointerId);
  });

  window.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) return;
    const tr = track.getBoundingClientRect();
    const thumbH = thumb.getBoundingClientRect().height;
    const span = Math.max(1, tr.height - thumbH);
    const dy = e.clientY - dragStartY;
    el.scrollTop = Math.max(0, Math.min(max, dragStartScroll + (dy / span) * max));
    lastTop = el.scrollTop;
    sync(false);
  }, { passive: true });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    track.classList.remove("is-drag");
    scheduleHide();
  };
  window.addEventListener("pointerup", endDrag, { passive: true });
  window.addEventListener("pointercancel", endDrag, { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => sync(false));
    ro.observe(el);
  }
  window.addEventListener("resize", () => sync(false), { passive: true });

  const api = {
    sync,
    poke() { sync(true); },
    resetTop() { lastTop = el.scrollTop; sync(false); },
  };
  overlayScrollbars.push(api);
  requestAnimationFrame(() => sync(false));
  return api;
}

export function bindSmoothScroll(el) {
  if (!el) return null;
  let target = null;
  let from = 0;
  let startTs = 0;
  let raf = 0;
  const DUR = 260;
  const sb = bindOverlayScrollbar(el);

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
    if (ev.target.closest?.("textarea, select, pre.log-box, .palette-list, .v3-select-menu, .cmp-wrap")) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) return;
    sb.poke();
    if (document.body.classList.contains("no-anim")) return;
    if (ev.ctrlKey || ev.shiftKey || ev.altKey || ev.metaKey) return;
    if (ev.deltaMode === 0 && Math.abs(ev.deltaY) < 48) return; // smooth touchpad gestures stay native
    ev.preventDefault();
    const delta = ev.deltaMode === 1 ? ev.deltaY * 36 : ev.deltaY * 1.15;
    const base = target !== null ? target : el.scrollTop;
    target = Math.max(0, Math.min(max, base + delta));
    from = el.scrollTop;
    startTs = performance.now();
    if (!raf) raf = requestAnimationFrame(step);
  }, { passive: false });

  return {
    ...sb,
    cancel() {
      target = null;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    },
    setTop(y) {
      target = null;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      el.scrollTop = Math.max(0, y);
      sb.resetTop();
    },
  };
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

/* --------------------------------------------------------------------------
   Exact v3 Ufuk Prismatic Edge Rim Glow (`amara/widgets/ufuk.py` paint_rim +
   `basic.py` Card / DropZone / HomePage.Stage + `focusring.py`)
   -------------------------------------------------------------------------- */
export function bindCardRimLight(root) {
  let mx = -9999;
  let my = -9999;
  let prevMx = null;
  let prevMy = null;
  let speed = 0;
  let inside = false;
  let raf = 0;
  let lastTs = performance.now();
  let t = 0;
  const mem = new WeakMap();

  const adiff = (a, b) => ((((a - b + 180) % 360) + 360) % 360) - 180;

  window.addEventListener("pointermove", (e) => {
    const now = performance.now();
    const dt = Math.max(0.008, (now - lastTs) / 1000);
    if (prevMx !== null) {
      speed = Math.min(2000, Math.hypot(e.clientX - prevMx, e.clientY - prevMy) / dt);
    }
    prevMx = mx = e.clientX;
    prevMy = my = e.clientY;
    inside = true;
    const card = e.target?.closest?.(".card, .suggest-card");
    if (card) {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--mx", `${(e.clientX - r.left).toFixed(0)}px`);
      card.style.setProperty("--my", `${(e.clientY - r.top).toFixed(0)}px`);
    }
  }, { passive: true });

  document.addEventListener("pointerleave", () => {
    inside = false;
    prevMx = prevMy = null;
  });

  const tick = (now) => {
    raf = requestAnimationFrame(tick);
    if (document.hidden || !document.body.classList.contains("ufuk-on")) return;
    const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
    lastTs = now;
    const calm = document.body.classList.contains("is-calm");
    const noAnim = document.body.classList.contains("no-anim");
    t += dt * (calm ? 0.45 : 1.0);
    speed *= Math.exp(-dt * 8.0);

    // Oscillating Ufuk FocusRing angle (`focusring.py:115`)
    const fRing = document.querySelector(".focus-ring.is-on");
    if (fRing) {
      const fa = (0 + Math.sin(t * 0.9) * 22 + 360) % 360;
      fRing.style.setProperty("--rim-ang", `${fa.toFixed(1)}deg`);
    }

    const vh = window.innerHeight || 900;
    const els = root.querySelectorAll(".page-wrap:not(.home-wrap) .card, .page-wrap:not(.home-wrap) .drop-zone, .page-wrap:not(.home-wrap) .suggest-card, .page-wrap:not(.home-wrap) .result-card");
    const kAng = noAnim ? 1 : 1 - Math.exp(-dt / 0.22);
    const kFade = noAnim ? 1 : Math.min(1, dt / 0.16);
    const sway = (noAnim ? 0 : (calm ? 2.5 : 6.0)) * Math.sin(t * 0.9);

    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 16 || r.bottom < -90 || r.top > vh + 90) continue;
      let st = mem.get(el);
      const isStage = el.classList.contains("drop-zone");
      if (!st) {
        st = { ang: isStage ? 180 : 20, alpha: isStage ? 0.65 : 0.16, heat: 0.42 };
        mem.set(el, st);
      }
      const cx = r.left + r.width * 0.5;
      const cy = r.top + r.height * 0.5;

      // Signed outside distance to rect (0 when cursor is inside box)
      const dx = Math.max(r.left - mx, 0, mx - r.right);
      const dy = Math.max(r.top - my, 0, my - r.bottom);
      const out = inside ? Math.hypot(dx, dy) : 9999;

      // Nearest distance to box perimeter (for heat swell)
      const edgeDist = inside
        ? (out > 0
            ? out
            : Math.min(mx - r.left, r.right - mx, my - r.top, r.bottom - my))
        : 9999;

      if (inside && (isStage || out < 180)) {
        // CSS conic-gradient 0deg is top (12 o'clock), clockwise
        const targetAng = ((Math.atan2(my - cy, mx - cx) * 180) / Math.PI + 90 + 360) % 360;
        st.ang = (st.ang + adiff(targetAng, st.ang) * kAng + 360) % 360;
      } else if (!noAnim) {
        st.ang = (st.ang + (isStage ? 6.0 : 3.2) * dt * (calm ? 0.4 : 1.0)) % 360;
      }

      const proxHeat = Math.max(0, 1 - edgeDist / 140);
      const targetHeat = inside
        ? Math.min(isStage ? 1.15 : 0.72, 0.30 + 0.55 * proxHeat + 0.18 * Math.min(1, speed / 1600))
        : 0.36;
      st.heat += (targetHeat - st.heat) * Math.min(1, dt / (targetHeat > st.heat ? 0.12 : 0.7));

      // v3: DropZone/Stage stays glowing softly; Card flares up when within 85px + subtle resting tint
      const proxCard = Math.max(0, 1 - out / 95);
      const rest = isStage ? (calm ? 0.46 : 0.68) : (calm ? 0.12 : 0.20);
      const peak = isStage ? 1.0 : (calm ? 0.48 : 0.76);
      const targetA = rest + (peak - rest) * (isStage ? Math.max(0, 1 - out / 260) : proxCard);
      st.alpha += (targetA - st.alpha) * kFade;

      const shownAng = (st.ang + sway + 360) % 360;
      const e = Math.min(1.15, Math.max(0, (st.heat - 0.30) / 0.55));
      const arc = (28 + 26 * e).toFixed(1);
      el.style.setProperty("--rim-ang", `${shownAng.toFixed(1)}deg`);
      el.style.setProperty("--rim-op", st.alpha.toFixed(3));
      el.style.setProperty("--rim-arc", `${arc}deg`);
    }
  };
  raf = requestAnimationFrame(tick);
  return () => { if (raf) cancelAnimationFrame(raf); };
}

/* --------------------------------------------------------------------------
   Smooth expand / collapse for `<details class="v3-details">` (Advanced / Logs)
   Uses Web Animations API so menus glide open & closed instead of popping.
   -------------------------------------------------------------------------- */
export function upgradeSmoothDetails(root = document) {
  root.querySelectorAll("details.v3-details").forEach((det) => {
    if (det.dataset.smoothBound === "1") return;
    const sum = det.querySelector(":scope > summary");
    const body = det.querySelector(":scope > .v3-details-body, :scope > .log-box, :scope > pre");
    if (!sum || !body) return;
    det.dataset.smoothBound = "1";

    let anim = null;
    let bodyAnim = null;
    let stateMode = ""; // "opening" | "closing" | ""

    const cleanup = () => {
      anim = null;
      bodyAnim = null;
      stateMode = "";
      det.style.height = "";
      det.style.overflow = "";
      det.classList.remove("is-anim-open", "is-anim-close");
    };

    sum.addEventListener("click", (e) => {
      if (document.body.classList.contains("no-anim") || typeof det.animate !== "function") return;
      e.preventDefault();
      if (anim) { anim.cancel(); anim = null; }
      if (bodyAnim) { bodyAnim.cancel(); bodyAnim = null; }

      const shouldOpen = !det.open || stateMode === "closing";
      det.style.overflow = "hidden";

      if (shouldOpen) {
        stateMode = "opening";
        det.classList.remove("is-anim-close");
        det.classList.add("is-anim-open");
        const startH = det.offsetHeight;
        det.open = true;
        // Measure natural full height including margins/padding
        const endH = det.scrollHeight;
        det.style.height = `${startH}px`;
        anim = det.animate(
          [{ height: `${startH}px` }, { height: `${endH}px` }],
          { duration: 250, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        bodyAnim = body.animate(
          [
            { opacity: 0, transform: "translateY(-6px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 230, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        anim.onfinish = () => {
          cleanup();
          // Auto-scroll log box to bottom when opened
          if (body.classList.contains("log-box")) body.scrollTop = body.scrollHeight;
          refreshScrollbars();
        };
      } else {
        stateMode = "closing";
        det.classList.remove("is-anim-open");
        det.classList.add("is-anim-close");
        const startH = det.offsetHeight;
        const endH = sum.offsetHeight;
        anim = det.animate(
          [{ height: `${startH}px` }, { height: `${endH}px` }],
          { duration: 200, easing: "cubic-bezier(0.4, 0, 0.2, 1)" }
        );
        bodyAnim = body.animate(
          [
            { opacity: 1, transform: "translateY(0)" },
            { opacity: 0, transform: "translateY(-4px)" },
          ],
          { duration: 150, easing: "ease-out" }
        );
        anim.onfinish = () => {
          det.open = false;
          cleanup();
          refreshScrollbars();
        };
      }
    });
  });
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

/* --------------------------------------------------------------------------
   Custom Themed Glass Dropdown (`upgradeSelects`) — replaces ugly flat grey
   native OS <select> menus across all 29 pages while keeping hidden <select>
   100% synchronized with every existing `change` event listener.
   -------------------------------------------------------------------------- */
let activeSelectMenu = null;
let selectGlobalsBound = false;

export function closeAllSelectMenus(returnFocus = false) {
  if (!activeSelectMenu) return;
  const { menu, trigger, previewEl } = activeSelectMenu;
  activeSelectMenu = null;
  trigger.classList.remove("is-open");
  trigger.setAttribute("aria-expanded", "false");
  menu.classList.remove("is-open");
  if (previewEl) {
    previewEl.classList.remove("is-open");
    setTimeout(() => previewEl.remove(), 170);
  }
  const dead = menu;
  setTimeout(() => dead.remove(), 170);
  if (returnFocus && trigger.isConnected) trigger.focus();
}

function bindSelectGlobals() {
  if (selectGlobalsBound) return;
  selectGlobalsBound = true;

  document.addEventListener("pointerdown", (e) => {
    if (!activeSelectMenu) return;
    if (activeSelectMenu.menu.contains(e.target) || activeSelectMenu.trigger.contains(e.target)) return;
    closeAllSelectMenus(false);
  }, true);

  window.addEventListener("keydown", (e) => {
    if (!activeSelectMenu) return;
    const { menu, opts, select, syncLabel } = activeSelectMenu;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAllSelectMenus(true);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const enabledIdx = opts.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);
      if (!enabledIdx.length) return;
      let cur = enabledIdx.indexOf(activeSelectMenu.hi);
      if (e.key === "ArrowDown") cur = (cur + 1) % enabledIdx.length;
      else if (e.key === "ArrowUp") cur = (cur - 1 + enabledIdx.length) % enabledIdx.length;
      else if (e.key === "Home") cur = 0;
      else cur = enabledIdx.length - 1;
      activeSelectMenu.hi = enabledIdx[cur];
      opts.forEach((b, i) => b.classList.toggle("is-hi", i === activeSelectMenu.hi));
      opts[activeSelectMenu.hi]?.scrollIntoView({ block: "nearest" });
      activeSelectMenu.onHighlight?.(activeSelectMenu.hi);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const pick = opts[activeSelectMenu.hi];
      if (pick && !pick.disabled) {
        const prev = select.value;
        select.value = pick.dataset.val;
        syncLabel();
        sounds.click();
        closeAllSelectMenus(true);
        if (select.value !== prev) select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ch = e.key.toLowerCase();
      const found = opts.findIndex((b) => !b.disabled && b.textContent.trim().toLowerCase().startsWith(ch));
      if (found >= 0) {
        activeSelectMenu.hi = found;
        opts.forEach((b, i) => b.classList.toggle("is-hi", i === found));
        opts[found]?.scrollIntoView({ block: "nearest" });
      }
    }
    void menu;
  }, true);

  window.addEventListener("resize", () => closeAllSelectMenus(false), { passive: true });
  window.addEventListener("scroll", (e) => {
    if (!activeSelectMenu) return;
    if (activeSelectMenu.menu.contains(e.target)) return;
    closeAllSelectMenus(false);
  }, true);
}

export function upgradeSelects(root) {
  if (!root) return;
  bindSelectGlobals();

  root.querySelectorAll("select.line-select").forEach((select) => {
    if (select.dataset.v3Upgraded === "1") return;
    select.dataset.v3Upgraded = "1";

    const wrap = document.createElement("div");
    wrap.className = "v3-select";
    if (select.style.width) wrap.style.width = select.style.width;
    if (select.style.minWidth) wrap.style.minWidth = select.style.minWidth;
    if (select.style.maxWidth) wrap.style.maxWidth = select.style.maxWidth;
    if (select.style.flex) wrap.style.flex = select.style.flex;
    if (select.style.margin) wrap.style.margin = select.style.margin;

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "v3-select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");
    if (select.id) trigger.dataset.forSelect = select.id;
    trigger.disabled = select.disabled;

    const valSpan = document.createElement("span");
    valSpan.className = "v3-select-val";
    trigger.appendChild(valSpan);
    trigger.insertAdjacentHTML(
      "beforeend",
      `<svg class="v3-select-chev" viewBox="0 0 12 8" aria-hidden="true"><path d="M1.5 1.5L6 6l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`
    );

    const syncLabel = () => {
      const opt = select.options[select.selectedIndex] || select.options[0];
      valSpan.textContent = opt ? opt.textContent : "";
      trigger.disabled = select.disabled;
    };
    syncLabel();

    select.classList.add("v3-select-native");
    select.tabIndex = -1;
    select.setAttribute("aria-hidden", "true");
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    wrap.appendChild(trigger);

    select.addEventListener("change", syncLabel);

    if (select.id) {
      const lbl = root.querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (lbl) {
        if (!lbl.id) lbl.id = `${select.id}-lbl`;
        trigger.setAttribute("aria-labelledby", lbl.id);
        if (!lbl.dataset.v3LblBound) {
          lbl.dataset.v3LblBound = "1";
          lbl.addEventListener("click", (ev) => {
            ev.preventDefault();
            if (!trigger.disabled) { trigger.focus(); trigger.click(); }
          });
        }
      }
    }
    if (!trigger.hasAttribute("aria-labelledby")) {
      const fallbackLbl =
        select.getAttribute("aria-label") ||
        select.title ||
        wrap.previousElementSibling?.textContent?.trim() ||
        select.options[select.selectedIndex]?.textContent?.trim() ||
        "";
      if (fallbackLbl) trigger.setAttribute("aria-label", fallbackLbl);
    }

    const openMenu = () => {
      if (trigger.disabled) return;
      if (activeSelectMenu?.trigger === trigger) {
        closeAllSelectMenus(true);
        return;
      }
      closeAllSelectMenus(false);
      sounds.click();

      const menu = document.createElement("div");
      menu.className = "v3-select-menu";
      menu.setAttribute("role", "listbox");
      if (select.id) menu.dataset.forSelect = select.id;

      const opts = [];
      const rawOpts = Array.from(select.options);
      const hasPreview = rawOpts.some((o) => o.dataset.previewKind || o.dataset.previewImg);
      let previewEl = null;
      let showPreview = null;
      if (hasPreview) {
        previewEl = document.createElement("div");
        previewEl.className = "v3-select-preview";
        previewEl.setAttribute("aria-hidden", "true");
        previewEl.innerHTML = `
          <div class="v3-prev-stage">
            <div class="v3-prev-art"></div>
            <div class="v3-prev-chrome">
              <span class="v3-prev-side"></span>
              <span class="v3-prev-main"><i></i><i></i></span>
            </div>
          </div>
          <div class="v3-prev-cap">
            <div class="v3-prev-title"></div>
            <div class="v3-prev-sub"></div>
          </div>
        `;
        document.body.appendChild(previewEl);
        const artEl = previewEl.querySelector(".v3-prev-art");
        const titleEl = previewEl.querySelector(".v3-prev-title");
        const subEl = previewEl.querySelector(".v3-prev-sub");

        showPreview = (idx) => {
          const opt = rawOpts[idx];
          const btn = opts[idx];
          if (!opt || !btn || (!opt.dataset.previewKind && !opt.dataset.previewImg)) {
            previewEl.classList.remove("is-open");
            return;
          }
          const kind = opt.dataset.previewKind || "img";
          const img = opt.dataset.previewImg || "";
          previewEl.dataset.kind = kind;
          previewEl.classList.toggle("is-light", opt.dataset.previewLight === "1");
          if (img) {
            artEl.style.backgroundImage = `url("${img}")`;
          } else {
            artEl.style.backgroundImage = "";
          }
          if (opt.dataset.previewBg) previewEl.style.setProperty("--prev-bg", opt.dataset.previewBg);
          if (opt.dataset.previewAccent) previewEl.style.setProperty("--prev-acc", opt.dataset.previewAccent);
          if (opt.dataset.previewG1) previewEl.style.setProperty("--prev-g1", opt.dataset.previewG1);
          if (opt.dataset.previewG2) previewEl.style.setProperty("--prev-g2", opt.dataset.previewG2);
          titleEl.textContent = opt.textContent || "";
          subEl.textContent = opt.dataset.previewSub || "";

          const mr = menu.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          const vwNow = window.innerWidth;
          const vhNow = window.innerHeight;
          const pw = 252;
          const ph = previewEl.offsetHeight || 196;
          const isRtl = document.documentElement.dir === "rtl";
          const canRight = mr.right + 12 + pw <= vwNow - 10;
          const canLeft = mr.left - 12 - pw >= 10;
          let pLeft;
          if (isRtl) {
            pLeft = canLeft ? mr.left - 12 - pw : canRight ? mr.right + 12 : Math.max(10, vwNow - pw - 10);
          } else {
            pLeft = canRight ? mr.right + 12 : canLeft ? mr.left - 12 - pw : Math.max(10, vwNow - pw - 10);
          }
          const pTop = Math.max(10, Math.min(vhNow - ph - 10, br.top + br.height / 2 - ph / 2));
          previewEl.style.left = `${pLeft.toFixed(1)}px`;
          previewEl.style.top = `${pTop.toFixed(1)}px`;
          previewEl.classList.add("is-open");
        };

        menu.addEventListener("pointerleave", () => {
          previewEl?.classList.remove("is-open");
        });
      }

      let hi = Math.max(0, select.selectedIndex);
      let lastGrp = null;
      rawOpts.forEach((o, idx) => {
        const grp = o.parentElement?.tagName === "OPTGROUP" ? o.parentElement.label : null;
        if (grp && grp !== lastGrp) {
          lastGrp = grp;
          const gh = document.createElement("div");
          gh.className = "v3-select-grp";
          gh.textContent = grp;
          menu.appendChild(gh);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "v3-select-opt";
        btn.setAttribute("role", "option");
        btn.dataset.val = o.value;
        btn.disabled = o.disabled;
        const isSel = idx === select.selectedIndex;
        if (isSel) {
          btn.classList.add("is-selected", "is-hi");
          btn.setAttribute("aria-selected", "true");
        } else {
          btn.setAttribute("aria-selected", "false");
        }
        const lbl = document.createElement("span");
        lbl.className = "v3-select-opt-lbl";
        lbl.textContent = o.textContent;
        btn.appendChild(lbl);
        btn.insertAdjacentHTML(
          "beforeend",
          `<svg class="v3-select-chk" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.6 7.4L5.6 10.4L11.4 3.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`
        );
        btn.addEventListener("pointerenter", () => {
          if (!activeSelectMenu) return;
          activeSelectMenu.hi = idx;
          opts.forEach((x, j) => x.classList.toggle("is-hi", j === idx));
          showPreview?.(idx);
        });
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (o.disabled) return;
          const prev = select.value;
          select.value = o.value;
          syncLabel();
          sounds.click();
          closeAllSelectMenus(true);
          if (select.value !== prev) select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        menu.appendChild(btn);
        opts.push(btn);
      });

      document.body.appendChild(menu);

      // Measure & position cleanly with smart upward flip
      const tr = trigger.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = Math.max(tr.width, 168);
      menu.style.width = `${Math.min(w, vw - 20).toFixed(1)}px`;

      const spaceBelow = vh - tr.bottom - 12;
      const spaceAbove = tr.top - 12;
      const maxH = Math.min(310, Math.max(spaceBelow, spaceAbove, 120));
      menu.style.maxHeight = `${maxH.toFixed(0)}px`;
      const mh = Math.min(menu.scrollHeight + 12, maxH);

      const flipUp = spaceBelow < mh && spaceAbove > spaceBelow;
      let upGap = 6;
      if (flipUp) {
        const prevLbl = wrap.previousElementSibling;
        if (prevLbl && prevLbl.classList.contains("field-label")) {
          const lr = prevLbl.getBoundingClientRect();
          if (lr.height > 0 && tr.top - lr.top < 44 && lr.top - mh - 6 >= 8) {
            upGap = (tr.top - lr.top) + 6;
          }
        }
      }
      const top = flipUp ? Math.max(8, tr.top - mh - upGap) : Math.min(vh - mh - 8, tr.bottom + 6);
      const rtl = document.documentElement.dir === "rtl";
      let left = rtl ? tr.right - Math.min(w, vw - 20) : tr.left;
      left = Math.max(8, Math.min(vw - Math.min(w, vw - 20) - 8, left));

      menu.style.left = `${left.toFixed(1)}px`;
      menu.style.top = `${top.toFixed(1)}px`;
      if (flipUp) menu.classList.add("is-up");

      trigger.classList.add("is-open");
      trigger.setAttribute("aria-expanded", "true");
      activeSelectMenu = { menu, trigger, select, opts, hi, syncLabel, previewEl, onHighlight: showPreview };

      requestAnimationFrame(() => {
        menu.classList.add("is-open");
        opts[hi]?.scrollIntoView({ block: "nearest" });
      });
    };

    trigger.addEventListener("click", openMenu);
    trigger.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openMenu();
      }
    });
  });
}

/* --------------------------------------------------------------------------
   Custom Monochrome Up/Down Hairline Stepper (`upgradeNumberInputs`) —
   replaces Chromium's bright-white native `<input type="number">` spin box
   across every page while keeping keyboard ↑/↓, direct typing, min/max/step,
   and all existing `input`/`change` listeners 100% intact.
   -------------------------------------------------------------------------- */
export function upgradeNumberInputs(root) {
  if (!root) return;
  root.querySelectorAll('input[type="number"].line-input').forEach((input) => {
    if (input.dataset.numUpgraded === "1" || input.closest(".v3-num-wrap")) return;
    input.dataset.numUpgraded = "1";

    const wrap = document.createElement("span");
    wrap.className = "v3-num-wrap";
    if (input.disabled) wrap.classList.add("is-disabled");

    const rawW = (input.style.width || "").trim();
    const rawMaxW = (input.style.maxWidth || "").trim();
    const rawFlex = (input.style.flex || "").trim();
    if (rawW === "100%") {
      wrap.style.width = "100%";
      wrap.style.display = "inline-flex";
    } else if (rawW) {
      const px = parseFloat(rawW);
      wrap.style.width = Number.isFinite(px) && rawW.endsWith("px") ? `${Math.max(px, 68)}px` : rawW;
    }
    if (rawMaxW) wrap.style.maxWidth = rawMaxW;
    if (rawFlex) wrap.style.flex = rawFlex;

    input.style.width = "100%";
    input.style.maxWidth = "";
    input.style.flex = "";

    const unit = (input.dataset.unit || "").trim();
    if (unit) wrap.classList.add("has-unit");

    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    if (unit) {
      const uEl = document.createElement("span");
      uEl.className = "v3-num-unit mono";
      uEl.textContent = unit;
      uEl.setAttribute("aria-hidden", "true");
      wrap.appendChild(uEl);
    }

    const spin = document.createElement("span");
    spin.className = "v3-num-spin";
    spin.setAttribute("aria-hidden", "true");
    spin.innerHTML =
      `<span class="v3-num-btn is-up" role="presentation"><svg viewBox="0 0 8 5" aria-hidden="true"><path d="M1.2 3.8L4 1.2L6.8 3.8" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg></span>` +
      `<span class="v3-num-btn is-down" role="presentation"><svg viewBox="0 0 8 5" aria-hidden="true"><path d="M1.2 1.2L4 3.8L6.8 1.2" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
    wrap.appendChild(spin);

    const stepVal = (dir) => {
      if (input.disabled || input.readOnly) return;
      const before = input.value;
      try {
        if (dir > 0) input.stepUp();
        else input.stepDown();
      } catch {
        const cur = Number(input.value) || 0;
        const st = Number(input.step) || 1;
        let nxt = cur + dir * st;
        if (input.min !== "") nxt = Math.max(Number(input.min), nxt);
        if (input.max !== "") nxt = Math.min(Number(input.max), nxt);
        const dec = (String(input.step || "").split(".")[1] || "").length;
        input.value = dec > 0 ? nxt.toFixed(dec) : String(nxt);
      }
      if (input.value !== before) {
        sounds.tick();
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    };

    let holdTimer = null;
    let holdIv = null;
    const stopHold = (fireChange) => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (holdIv) { clearInterval(holdIv); holdIv = null; }
      if (fireChange) input.dispatchEvent(new Event("change", { bubbles: true }));
    };

    spin.querySelectorAll(".v3-num-btn").forEach((btn) => {
      const dir = btn.classList.contains("is-up") ? 1 : -1;
      btn.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || input.disabled) return;
        e.preventDefault();
        input.focus({ preventScroll: true });
        stepVal(dir);
        holdTimer = setTimeout(() => {
          holdIv = setInterval(() => stepVal(dir), 68);
        }, 360);
      });
      btn.addEventListener("pointerup", () => stopHold(true));
      btn.addEventListener("pointerleave", () => stopHold(false));
      btn.addEventListener("pointercancel", () => stopHold(false));
    });
  });
}

/* --------------------------------------------------------------------------
   Physics-Based Sidebar GlowBar (`amara/widgets/sidebar.py` GlowBar + organic
   outward curved whip/recoil spring, volume-conserving squash & stretch,
   velocity sparks trail & arrival burst fan, 0% idle CPU when settled!)
   -------------------------------------------------------------------------- */
function parseCssColor(str, fallback = [245, 245, 247]) {
  const s = (str || "").trim();
  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (h.length === 3) {
      return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16)];
    }
    if (h.length >= 6) {
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return fallback;
}

function rgbMix(a, b, f) {
  const k = Math.max(0, Math.min(1, f));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function createGlowBarPhysics(canvas, sidebar, nav) {
  if (!canvas || !sidebar || !nav) {
    return { sync() {}, follow() {}, setIdle() {}, resize() {}, watch() {} };
  }
  const ctx = canvas.getContext("2d");
  const BAR_W = 3.0;
  const LEAD = [640.0, 0.48];   // fast snappy leading edge — overshoots & rebounds
  const TRAIL = [175.0, 0.49];  // elastic trailing edge — dramatic liquid stretch & juicy landing squash
  const SIDE = [360.0, 0.62];   // horizontal glide between top-level and indented child items
  const BOW = [265.0, 0.42];    // outward horizontal arc recoil — swings outside the straight line!
  const MAX_SPARKS = 88;
  const WHITE = [255, 246, 242];

  const mkSpring = (x = 0) => ({ x, v: 0 });
  const stepSpring = (s, target, k, zeta, dt) => {
    s.v += (k * (target - s.x) - 2.0 * zeta * Math.sqrt(k) * s.v) * dt;
    s.x += s.v * dt;
  };

  const topS = mkSpring();
  const botS = mkSpring();
  const xS = mkSpring();
  const bowS = mkSpring();

  let w = 220, h = 700, dpr = 1;
  let alpha = 0;
  let activeWidget = null;
  let prevWidget = null;
  let targetRect = null;
  let baseLen = 18;
  let leadDir = 1;
  let traveling = false;
  let burstPending = false;
  let idleFx = false;
  let watchLeft = 0;
  let moteIn = 0.45;
  let time = 0;
  let sparks = [];
  let raf = 0;
  let lastTs = 0;

  const isAnimated = () => !document.body.classList.contains("no-anim");
  const isRtl = () => document.documentElement.dir === "rtl";

  const resize = () => {
    const r = sidebar.getBoundingClientRect();
    w = Math.max(1, r.width);
    h = Math.max(1, r.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  };

  const pickWidget = () => {
    const active = sidebar.querySelector(".nav-item.is-active");
    if (!active) return null;
    const tray = active.closest(".cat-tray");
    if (tray && !tray.classList.contains("is-open")) {
      const catBtn = tray.closest(".cat-group")?.querySelector(".cat-btn");
      return catBtn || null;
    }
    return active;
  };

  const rectFor = (el) => {
    if (!el || !el.isConnected) return null;
    const sr = sidebar.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.height < 6 || r.width < 10) return null;
    const isChild = el.classList.contains("child");
    const inset = isChild ? 18 : 4;
    const left = isRtl()
      ? (r.right - sr.left) - inset - BAR_W
      : (r.left - sr.left) + inset;
    const len = 18;
    const top = (r.top - sr.top) + (r.height - len) * 0.5;
    return { left, top, bot: top + len, len, inFooter: Boolean(el.closest(".side-footer")) };
  };

  const snap = (r) => {
    topS.x = r.top; botS.x = r.bot; xS.x = r.left; bowS.x = 0;
    topS.v = botS.v = xS.v = bowS.v = 0;
    traveling = false;
    burstPending = false;
    if (!isAnimated()) alpha = 1;
  };

  const shift = (dx, dy) => {
    if (!dx && !dy) return;
    topS.x += dy;
    botS.x += dy;
    xS.x += dx;
    for (const s of sparks) { s.x += dx; s.y += dy; }
  };

  const explode = (x, y) => {
    if (!isAnimated()) return;
    const dir = isRtl() ? -1 : 1;
    const base = leadDir > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
    for (let i = 0; i < 10; i++) {
      const a = base + (Math.random() - 0.5) * 2.5;
      const sp = 42 + Math.random() * 135;
      sparks.push({
        x, y,
        vx: -Math.abs(Math.cos(a)) * sp * dir,
        vy: Math.sin(a) * sp,
        life: 0,
        maxLife: 0.24 + Math.random() * 0.30,
        size: 0.8 + Math.random() * 1.15,
        flt: false,
      });
    }
    if (sparks.length > MAX_SPARKS) sparks.splice(0, sparks.length - MAX_SPARKS);
  };

  const spawnTrail = (dt, speed) => {
    let n = 130.0 * Math.min(1, speed / 880) * dt;
    n = Math.floor(n) + (Math.random() < n - Math.floor(n) ? 1 : 0);
    const dir = isRtl() ? -1 : 1;
    const leadS = leadDir > 0 ? botS : topS;
    const top = Math.min(topS.x, botS.x);
    const bot = Math.max(topS.x, botS.x);
    const span = Math.max(1, bot - top);
    for (let i = 0; i < n && sparks.length < MAX_SPARKS; i++) {
      const u = Math.random();
      const y = top + u * span;
      // Place spark directly on the curved quadratic spine!
      const curveOff = 2 * u * (1 - u) * bowS.x;
      const cx = xS.x + BAR_W * 0.5 + curveOff;
      sparks.push({
        x: cx + (Math.random() - 0.5) * 2,
        y,
        vx: dir * (-62 + Math.random() * 82),
        vy: leadS.v * (Math.random() * 0.12) + (Math.random() - 0.5) * 44,
        life: 0,
        maxLife: 0.26 + Math.random() * 0.44,
        size: 0.7 + Math.random() * 1.1,
        flt: false,
      });
    }
  };

  const draw = () => {
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (alpha <= 0.005 && !sparks.length) return;

    const cs = getComputedStyle(document.documentElement);
    const acc = parseCssColor(cs.getPropertyValue("--accent"));
    const dark = !document.body.classList.contains("theme-light");

    const sr = sidebar.getBoundingClientRect();
    const nr = nav.getBoundingClientRect();
    const clipTop = Math.max(0, nr.top - sr.top - 4);
    const crossingFooter =
      targetRect?.inFooter ||
      prevWidget?.closest?.(".side-footer") ||
      (traveling && Math.max(topS.x, botS.x) > nr.bottom - sr.top);
    const clipBot = crossingFooter ? h : (nr.bottom - sr.top + 4);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, clipTop, w, Math.max(0, clipBot - clipTop));
    ctx.clip();

    const top = Math.min(topS.x, botS.x);
    const bot = Math.max(topS.x, botS.x);
    const length = Math.max(2, bot - top);
    const speed = Math.max(Math.abs(topS.v), Math.abs(botS.v));
    const boost = Math.min(1, speed / 1200);
    const breathe = idleFx ? 0.5 + 0.5 * Math.sin(time * 1.7) : 0.5;

    // Volume-conserving squash & stretch (`sidebar.py`: thins when stretched, puffs wide on compression!)
    const barW = BAR_W * Math.max(0.54, Math.min(1.85, Math.sqrt(baseLen / length)));
    const baseCx = xS.x + BAR_W * 0.5;
    const midY = (top + bot) * 0.5;
    const bow = bowS.x;
    const midCx = baseCx + bow * 0.5;

    // Soft elongated radial bloom halo
    if (alpha > 0.01) {
      const glowA = Math.min(1, alpha * (0.32 + 0.30 * boost + 0.08 * breathe) * (dark ? 1.0 : 0.58));
      const rx = 12 + 10 * boost + Math.abs(bow) * 0.45;
      const ry = length * 0.5 + 13;
      ctx.save();
      ctx.translate(midCx, midY);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, `rgba(${acc[0]},${acc[1]},${acc[2]},${glowA.toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(${acc[0]},${acc[1]},${acc[2]},${(glowA * 0.34).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${acc[0]},${acc[1]},${acc[2]},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Main luminous capsule — curves outward organically via quadratic spine while bowing!
      const capR = barW * 0.5;
      const y0 = top + Math.min(capR, length * 0.35);
      const y1 = bot - Math.min(capR, length * 0.35);

      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = `rgba(${acc[0]},${acc[1]},${acc[2]},${alpha.toFixed(3)})`;
      ctx.lineWidth = barW;
      ctx.beginPath();
      ctx.moveTo(baseCx, y0);
      if (Math.abs(bow) > 0.12) {
        ctx.quadraticCurveTo(baseCx + bow, midY, baseCx, y1);
      } else {
        ctx.lineTo(baseCx, y1);
      }
      ctx.stroke();

      // Hot luminous pearl inner core
      if (length > 5) {
        const hot = rgbMix(acc, WHITE, dark ? 0.65 : 0.38);
        const hotA = alpha * (0.58 + 0.42 * boost);
        const iy0 = top + Math.min(capR + 1.5, length * 0.42);
        const iy1 = bot - Math.min(capR + 1.5, length * 0.42);
        ctx.strokeStyle = `rgba(${hot[0]},${hot[1]},${hot[2]},${hotA.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.85, barW * 0.38);
        ctx.beginPath();
        ctx.moveTo(baseCx, iy0);
        if (Math.abs(bow) > 0.12) {
          ctx.quadraticCurveTo(baseCx + bow, midY, baseCx, iy1);
        } else {
          ctx.lineTo(baseCx, iy1);
        }
        ctx.stroke();
      }
    }

    // Sparks trail + arrival burst + gentle idle floating motes
    for (const s of sparks) {
      const p = s.life / s.maxLife;
      const k = s.flt ? Math.sin(Math.PI * p) * 0.72 : 1 - p;
      const col = rgbMix(acc, WHITE, k * (dark ? 0.85 : 0.42));
      const sa = Math.max(0, Math.min(1, k * (dark ? 0.92 : 0.78)));
      const rad = s.size * (0.55 + 0.45 * k);
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${sa.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
    canvas.dataset.state = traveling ? "traveling" : "resting";
    canvas.dataset.y = midY.toFixed(1);
    canvas.dataset.len = length.toFixed(1);
    canvas.dataset.bow = bow.toFixed(2);
    canvas.dataset.w = barW.toFixed(2);
  };

  const advance = (dt) => {
    time += dt;
    watchLeft = Math.max(0, watchLeft - dt);
    const r = rectFor(activeWidget);
    if (r && targetRect && !traveling) {
      shift(r.left - targetRect.left, r.top - targetRect.top);
    }
    targetRect = r;
    const goalA = r ? 1 : 0;
    alpha += (goalA - alpha) * Math.min(1, dt * 11);
    if (Math.abs(goalA - alpha) < 0.01) alpha = goalA;

    if (r) {
      if (traveling && isAnimated()) {
        const leadS = leadDir > 0 ? botS : topS;
        const trailS = leadDir > 0 ? topS : botS;
        const leadT = leadDir > 0 ? r.bot : r.top;
        const trailT = leadDir > 0 ? r.top : r.bot;
        const steps = Math.max(1, Math.ceil(dt / 0.004));
        const sub = dt / steps;
        const minLen = baseLen * 0.42;
        const over = baseLen * 0.65;
        let speed = 0;

        for (let i = 0; i < steps; i++) {
          stepSpring(leadS, leadT, LEAD[0], LEAD[1], sub);
          stepSpring(trailS, trailT, TRAIL[0], TRAIL[1], sub);
          stepSpring(xS, r.left, SIDE[0], SIDE[1], sub);
          stepSpring(bowS, 0, BOW[0], BOW[1], sub);

          if ((leadS.x - leadT) * leadDir > over) {
            leadS.x = leadT + over * leadDir;
            leadS.v *= -0.32;
            // Subtle crisp side bounce when leading edge slaps overshoot stop!
            const outDir = isRtl() ? 1 : -1;
            bowS.v += outDir * -85;
          }
          if (botS.x - topS.x < minLen) {
            if (leadDir > 0) topS.x = botS.x - minLen;
            else botS.x = topS.x + minLen;
            trailS.v = leadS.v + (trailS.v - leadS.v) * -0.38;
          }
          speed = Math.max(Math.abs(topS.v), Math.abs(botS.v));
        }

        if (burstPending && Math.abs(leadS.x - leadT) < 3.0) {
          burstPending = false;
          explode(xS.x + BAR_W * 0.5, leadS.x);
        }
        if (speed > 55) spawnTrail(dt, speed);

        const settled =
          Math.abs(topS.x - r.top) < 0.35 &&
          Math.abs(botS.x - r.bot) < 0.35 &&
          Math.abs(xS.x - r.left) < 0.35 &&
          Math.abs(bowS.x) < 0.25 &&
          Math.max(Math.abs(topS.v), Math.abs(botS.v), Math.abs(xS.v), Math.abs(bowS.v)) < 8;
        if (settled) {
          topS.x = r.top; botS.x = r.bot; xS.x = r.left; bowS.x = 0;
          topS.v = botS.v = xS.v = bowS.v = 0;
          traveling = false;
          prevWidget = activeWidget;
        }
      } else {
        snap(r);
        prevWidget = activeWidget;
      }
    }

    if (idleFx && targetRect && !traveling && alpha > 0.5 && isAnimated()) {
      moteIn -= dt;
      if (moteIn <= 0) {
        moteIn = 0.38 + Math.random() * 0.55;
        const dir = isRtl() ? -1 : 1;
        sparks.push({
          x: xS.x + BAR_W * 0.5,
          y: topS.x + 2 + Math.random() * Math.max(1, botS.x - topS.x - 4),
          vx: -dir * Math.random() * 7,
          vy: -(7 + Math.random() * 11),
          life: 0,
          maxLife: 1.1 + Math.random() * 0.85,
          size: 0.6 + Math.random() * 0.65,
          flt: true,
        });
      }
    }

    if (sparks.length) {
      const drag = Math.exp(-3.2 * dt);
      const alive = [];
      for (const s of sparks) {
        s.life += dt;
        if (s.life >= s.maxLife) continue;
        s.vx *= drag;
        s.vy = s.vy * drag - (s.flt ? 24 : 14) * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        alive.push(s);
      }
      sparks = alive;
    }
  };

  const needsLoop = () =>
    traveling ||
    watchLeft > 0 ||
    (alpha > 0.01 && alpha < 0.99) ||
    sparks.length > 0 ||
    (idleFx && targetRect !== null && isAnimated());

  const wake = () => {
    if (raf || document.hidden) return;
    if (!needsLoop()) { draw(); return; }
    lastTs = performance.now();
    const tick = (now) => {
      raf = 0;
      if (document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      advance(dt);
      draw();
      if (needsLoop()) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  };

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => resize()).observe(sidebar);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wake();
  });
  resize();

  return {
    sync(animate = true) {
      const next = pickWidget();
      const r = rectFor(next);
      const moving = animate && isAnimated();
      if (r && (!moving || alpha < 0.05 || !targetRect)) {
        snap(r);
        alpha = 1;
        prevWidget = next;
      } else if (r && next !== activeWidget) {
        const prevMid = (topS.x + botS.x) * 0.5;
        const nextMid = (r.top + r.bot) * 0.5;
        const dist = Math.abs(nextMid - prevMid);
        leadDir = nextMid >= prevMid ? 1 : -1;
        traveling = true;
        burstPending = dist > 14;
        prevWidget = activeWidget;
        // Launch an outward arc velocity proportional to jump distance (curves gracefully outside the line!)
        const outDir = isRtl() ? 1 : -1;
        const arcStrength = Math.min(1.0, Math.sqrt(dist / 220));
        bowS.v = outDir * (140 + 210 * arcStrength);
        // Subtle sideways kick on x as well when hopping straight vertically so it feels buoyant
        if (Math.abs(r.left - xS.x) < 2 && dist > 18) {
          xS.v += outDir * (28 + 38 * arcStrength);
        }
      }
      activeWidget = next;
      targetRect = r;
      if (r) baseLen = r.len;
      if (!moving) sparks = [];
      watchLeft = 0.45;
      canvas.dataset.target = next?.dataset?.page || next?.dataset?.cat || "";
      wake();
    },
    follow() {
      const r = rectFor(activeWidget);
      if (r && targetRect) {
        shift(r.left - targetRect.left, r.top - targetRect.top);
        targetRect = r;
      }
      draw();
    },
    watch(sec = 0.36) {
      watchLeft = Math.max(watchLeft, sec);
      wake();
    },
    setIdle(on) {
      idleFx = Boolean(on);
      if (!idleFx) sparks = sparks.filter((s) => !s.flt);
      wake();
    },
    resize,
  };
}

export const sounds = new SoundEngine();
export function createParticles(canvas) {
  return new ParticleEngine(canvas);
}
