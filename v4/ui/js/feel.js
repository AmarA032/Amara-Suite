/**
 * Amara Suite v4.0 — Feel, Motion, Particle Backdrop & UI Sound Engine
 * Ports the signature tactile polish from `sounds.py`, `feel.py`, `backdrop.py`,
 * `morph.py`, `network.py`, and `uwu.py`:
 *  - Subtle Web Audio UI sounds ("new" cinematic set / "classic" crisp clicks / success / error / pomodoro bell / uwu chime)
 *  - 6 background particle effects: stars | sakura | autumn | snow | hearts | network
 *  - Smooth morph-style directional page transition helper
 *  - Card subtle RimFollower light tracking CSS variables (--mx, --my)
 */

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.08;
    this.style = "new"; // "new" | "classic"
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
    g.gain.linearRampToValueAtTime(peak, now + Math.min(0.012, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  click() {
    if (this.style === "classic") {
      this._tone(680, 0.032, { type: "triangle", endFreq: 320, gain: 0.45 });
    } else {
      this._tone(420, 0.048, { type: "sine", endFreq: 210, gain: 0.55 });
    }
  }

  nav() {
    if (this.style === "classic") {
      this._tone(520, 0.035, { type: "sine", endFreq: 620, gain: 0.35 });
    } else {
      this._tone(310, 0.075, { type: "sine", endFreq: 465, gain: 0.48 });
    }
  }

  toggle(on) {
    this._tone(on ? 440 : 390, 0.06, {
      type: "sine",
      endFreq: on ? 660 : 270,
      gain: 0.45,
    });
  }

  drop() {
    this._tone(260, 0.11, { type: "sine", endFreq: 520, gain: 0.65 });
  }

  success() {
    this._tone(523.25, 0.18, { type: "sine", gain: 0.75, delay: 0 });
    this._tone(659.25, 0.22, { type: "sine", gain: 0.72, delay: 0.07 });
    this._tone(783.99, 0.34, { type: "sine", gain: 0.65, delay: 0.14 });
  }

  error() {
    this._tone(260, 0.14, { type: "triangle", endFreq: 190, gain: 0.65, delay: 0 });
    this._tone(195, 0.18, { type: "triangle", endFreq: 145, gain: 0.55, delay: 0.11 });
  }

  bell() {
    this._tone(880, 0.55, { type: "sine", gain: 1.1, delay: 0 });
    this._tone(1318.5, 0.65, { type: "sine", gain: 0.7, delay: 0.12 });
    this._tone(1760, 0.85, { type: "sine", gain: 0.45, delay: 0.24 });
  }
}

class ParticleEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.enabled = false;
    this.style = "stars"; // stars | sakura | autumn | snow | hearts | network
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
    if (needRebuild || this.items.length === 0) {
      this._seed();
    }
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
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
        const dm = Math.hypot(a.x - this.mx, a.y - this.my);
        if (dm < 170) {
          ctx.globalAlpha = (1 - dm / 170) * 0.65;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(this.mx, this.my);
          ctx.stroke();
        }
      }
      ctx.fillStyle = "rgba(245, 245, 247, 0.38)";
      for (const p of this.items) {
        ctx.globalAlpha = p.alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
        ctx.fill();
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
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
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
          ctx.beginPath();
          ctx.arc(0, 0, p.r * 0.52, 0, Math.PI * 2);
          ctx.fill();
        } else if (this.style === "hearts") {
          ctx.fillStyle = "#ff82b8";
          this._drawHeart(ctx, p.r * 1.1);
        } else {
          // sakura petal / autumn leaf ellipse
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.r * 1.25, p.r * 0.62, 0, 0, Math.PI * 2);
          ctx.fill();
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
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }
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
