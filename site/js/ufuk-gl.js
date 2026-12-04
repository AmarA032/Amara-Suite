/**
 * Amara Suite — Authentic "Ufuk" (Horizon) WebGL Engine
 * Ported 1:1 from amara/widgets/ufuk.py:
 * - Molten glass horizon rim (sharp outer edge, warm-amber / cool-sapphire inner melt)
 * - Left-to-right ignite reveal on load
 * - Cursor-following Follower physics + proximity heat swell
 * - 18 depth-parallax micro-dust particles + subtle 14fps film grain
 * - Shockwave distortion + horizontal anamorphic flare on file drop / action
 * - Live 16-band audio spectrum ripple on the horizon line
 * - Zero GPU usage when offscreen or tab hidden; graceful 2D fallback if WebGL unavailable
 */

const VS_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FS_SRC = `
precision highp float;

uniform vec2 u_res;
uniform vec2 u_c;
uniform float u_r;
uniform int u_shape;
uniform float u_theta;
uniform float u_heat;
uniform float u_boost;
uniform float u_px;
uniform float u_time;
uniform float u_reveal;
uniform vec2 u_span;
uniform vec4 u_dust[18];
uniform float u_spec[16];
uniform float u_audio;
uniform vec3 u_warm;
uniform vec3 u_warmd;
uniform vec3 u_cool;
uniform vec3 u_coold;
uniform vec4 u_wave;
uniform vec3 u_flare;
uniform float u_live;

const float PI = 3.14159265;
const vec3 WHITE = vec3(1.0, 0.97, 0.92);
const vec3 SILVER = vec3(0.72, 0.74, 0.80);

float adiff(float a, float b) {
  return mod(a - b + PI, 2.0 * PI) - PI;
}

float ss(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float waveY(float x) {
  float u = x / u_res.x;
  float H = u_res.y;
  return H - (0.62 * H + 0.036 * H * sin(6.2831853 * 1.05 * u + 0.9) + 0.022 * H * sin(6.2831853 * 2.2 * u + 2.4));
}

float waveSlope(float x) {
  float u = x / u_res.x;
  float H = u_res.y;
  float k = 6.2831853 / u_res.x;
  return -(0.036 * H * k * 1.05 * cos(6.2831853 * 1.05 * u + 0.9) + 0.022 * H * k * 2.2 * cos(6.2831853 * 2.2 * u + 2.4));
}

vec3 tone(vec3 c) {
  return vec3(1.0) - exp(-c * 1.1);
}

float specAt(float t) {
  float f = clamp(t, 0.0, 1.0) * 15.0;
  int i0 = int(floor(f));
  float fr = f - float(i0);
  float v0 = 0.0;
  float v1 = 0.0;
  for (int k = 0; k < 16; k++) {
    if (k == i0) v0 = u_spec[k];
    if (k == i0 + 1 || (i0 >= 15 && k == 15)) v1 = u_spec[k];
  }
  return mix(v0, v1, fr);
}

void main() {
  vec2 p = gl_FragCoord.xy;

  if (u_wave.w > 0.001) {
    vec2 dv = p - u_wave.xy;
    float rr = length(dv) + 0.001;
    float kw = (rr - u_wave.z) / (46.0 * u_px);
    p += dv / rr * (u_wave.w * 16.0 * u_px * kw * exp(-kw * kw));
  }

  float d;
  float s;
  if (u_shape == 1) {
    float sl = waveSlope(p.x);
    d = (p.y - waveY(p.x)) / sqrt(1.0 + sl * sl) / u_px;
    s = (p.x - u_theta) / u_px;
  } else {
    vec2 v = p - u_c;
    d = (length(v) - u_r) / u_px;
    s = adiff(atan(v.y, v.x), u_theta) * u_r / u_px;
  }

  float lvl = 0.0;
  if (u_audio > 0.002) {
    float xa = abs(p.x / u_res.x - 0.5 * (u_span.x + u_span.y)) * 2.0 / max(0.05, u_span.y - u_span.x);
    float xl = p.x / u_px;
    float rip = 0.80 + 0.20 * sin(xl * 0.021 + u_time * 1.9) + 0.14 * sin(xl * 0.057 - u_time * 2.7 + 1.7);
    lvl = specAt(xa) * rip * (1.0 - ss(0.86, 1.0, xa)) * u_audio * (0.45 + 0.55 * u_live);
    d -= 13.0 * lvl * lvl + 4.0 * lvl;
  }
  float la = ss(0.02, 0.30, lvl);

  float e = clamp((u_heat - 0.30) / 0.55, 0.0, 1.15);
  float lw = 140.0 + 130.0 * e;
  float tmax = (2.8 + 28.0 * pow(e + 0.0001, 1.4)) * (1.0 + 0.3 * u_boost);
  float gain = (0.94 + 0.22 * e) * (1.0 + 0.4 * u_boost);
  float u2 = (s / lw) * (s / lw);
  float L = exp(-u2);
  float T = tmax * exp(-1.5 * u2) + 24.0 * lvl;
  float q = max(-d, 0.0);
  float dp = max(d, 0.0);
  float side = ss(-0.9 * lw, 0.1 * lw, s);

  vec3 tip = mix(u_cool, u_warm, side);
  vec3 deep = mix(u_coold, u_warmd, side);
  vec3 top = mix(tip * 1.25, WHITE, max(ss(0.30, 0.90, L), 0.85 * la));
  float Lg = L + 0.8 * la;

  float inside = clamp(0.5 - d * u_px, 0.0, 1.0);
  float inner = 1.0 - ss(0.45 * T, 1.3 * T + 1.5, q);
  float dm = ss(0.25 * T, 0.95 * T + 0.5, q);
  float swell = T / (T + 4.0);

  vec3 add = mix(top, deep, dm) * ((2.6 * gain * exp(-0.35 * u2) * (1.0 - ss(5.76, 10.24, u2)) + 2.3 * la) * inner * inside)
           + deep * (gain * Lg * swell * inside * (0.55 * exp(-q / (1.4 * T + 5.0)) + 0.10 * exp(-q / (2.0 * T + 20.0))))
           + (u_cool * 0.6 + tip * 0.4) * (0.55 * gain * sqrt(L) * exp(-dp / 1.5) * (1.0 - inside))
           + top * (0.30 * gain * Lg * swell * (exp(-dp / (2.5 + 0.28 * T)) + 0.40 * exp(-dp / (8.0 + 0.9 * T))) * (1.0 - inside))
           + (SILVER * 0.20 + (tip * 0.65 + WHITE * 0.35) * (0.9 * exp(-u2 / 6.76))) * exp(-(d / 0.85) * (d / 0.85));

  vec3 body = vec3(0.0);
  if (d < 0.0) {
    float kk = clamp(-d / (0.62 * u_res.y / u_px), 0.0, 1.0);
    body = mix(vec3(0.026, 0.026, 0.030), vec3(0.004, 0.004, 0.006), kk) * inside;
  }

  float xn = p.x / u_res.x;
  float front = u_span.x - 0.02 + u_reveal * (u_span.y - u_span.x + 0.16);
  float vis = u_reveal >= 1.0 ? 1.0 : 1.0 - ss(front - 0.10, front, xn);
  float hx = (xn - front + 0.02) / 0.035;
  add = add * vis + WHITE * ((u_reveal >= 1.0 ? 0.0 : 2.4 * exp(-hx * hx)) * exp(-(d / 1.6) * (d / 1.6)));

  vec3 col = body * vis + tone(add);

  vec2 gp = floor(p / max(1.0, floor(u_px + 0.5)));
  float n = fract(sin(dot(gp + vec2(37.0, 17.0) * floor(u_time * 14.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += vec3(n) * (0.018 + 0.09 * max(col.r, max(col.g, col.b))) * (d < 0.0 ? inside : 0.0);

  for (int i = 0; i < 18; i++) {
    vec2 q2 = p - u_dust[i].xy;
    float rz = max(0.8, u_dust[i].z);
    col += vec3(0.957, 0.945, 0.925) * (u_dust[i].w * u_reveal * exp(-dot(q2, q2) / (rz * rz)));
  }

  if (u_flare.z > 0.002) {
    vec2 fv = (p - u_flare.xy) / u_px;
    float ax = abs(fv.x);
    float core = exp(-(fv.y * fv.y) / 1.7) * exp(-ax / 420.0) + 0.22 * exp(-(fv.y * fv.y) / 60.0) * exp(-ax / 190.0);
    col += mix(WHITE, fv.x < 0.0 ? u_warm : u_cool, 1.0 - exp(-ax / 260.0)) * (core * u_flare.z)
         + WHITE * (0.5 * u_flare.z * exp(-dot(fv, fv) / 500.0));
  }

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// Deterministic PRNG matching ufuk.py dust seed
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deepOf(c) {
  const sq = [c[0] * c[0], c[1] * c[1], c[2] * c[2]];
  const m = Math.max(sq[0], sq[1], sq[2], 1e-5);
  return [sq[0] / m, sq[1] / m, sq[2] / m];
}

function adiffDeg(a, b) {
  return ((a - b + 540.0) % 360.0) - 180.0;
}

export class UfukHero {
  constructor(canvas) {
    this.canvas = canvas;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.shape = "planet"; // "planet" | "sphere" | "wave"
    this.theta = 94.0;
    this.heat = 0.46;
    this.boost = 0.0;
    this.reveal = this.reduced ? 1.0 : 0.0;
    this.time = 0.0;
    this.lastTs = 0;

    // Cursor state (logical CSS px relative to canvas)
    this.pointerIn = false;
    this.px = 0;
    this.py = 0;
    this.lastPx = 0;
    this.lastPy = 0;
    this.speed = 0;
    this.mx = 0;
    this.my = 0;

    // Colors (smoothly interpolated)
    this.warm = [1.0, 0.52, 0.16];
    this.cool = [0.30, 0.55, 1.0];
    this.targetWarm = [1.0, 0.52, 0.16];
    this.targetCool = [0.30, 0.55, 1.0];

    // Shockwave & Flare
    this.wave = null;  // { x, y, t }
    this.flare = null; // { x, y, t }

    // Audio spectrum (16 bands)
    this.spec = new Float32Array(16);
    this.audioLevel = 0.0;

    // 18 dust particles
    const rnd = mulberry32(7032);
    this.dustSeeds = Array.from({ length: 18 }, () => ({
      ux: rnd(),
      uy: rnd() * 0.85,
      z: 0.25 + rnd() * 0.75,
      ph: rnd() * Math.PI * 2,
      sp: 0.35 + rnd() * 0.55,
      vx: 1.5 + rnd() * 3.5,
      vy: -(2.2 + rnd() * 4.5),
    }));
    this.dustFlat = new Float32Array(18 * 4);

    this.visible = true;
    this.rafId = 0;
    this.gl = null;
    this.u = {};

    this._initGL();
    this._bindEvents();
    this.resize();
    this.start();
  }

  _initGL() {
    const gl =
      this.canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "high-performance" }) ||
      this.canvas.getContext("experimental-webgl", { alpha: false, antialias: false });
    if (!gl) {
      this._initFallback2D();
      return;
    }

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.warn("Ufuk shader compile warning:", gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VS_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) {
      this._initFallback2D();
      return;
    }

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      this._initFallback2D();
      return;
    }

    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const names = [
      "u_res", "u_c", "u_r", "u_shape", "u_theta", "u_heat", "u_boost",
      "u_px", "u_time", "u_reveal", "u_span", "u_dust", "u_spec", "u_audio",
      "u_warm", "u_warmd", "u_cool", "u_coold", "u_wave", "u_flare", "u_live",
    ];
    for (const n of names) {
      this.u[n] = gl.getUniformLocation(prog, n);
    }
    this.gl = gl;
  }

  _initFallback2D() {
    this.canvas.classList.add("ufuk-fallback");
  }

  _bindEvents() {
    window.addEventListener("resize", () => this.resize(), { passive: true });

    window.addEventListener(
      "pointermove",
      (e) => {
        const r = this.canvas.getBoundingClientRect();
        if (e.clientY <= r.bottom + 180 && e.clientY >= r.top - 80) {
          this.pointerIn = true;
          this.px = e.clientX - r.left;
          this.py = e.clientY - r.top;
        } else {
          this.pointerIn = false;
        }
      },
      { passive: true }
    );

    window.addEventListener("pointerleave", () => {
      this.pointerIn = false;
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stop();
      } else if (this.visible) {
        this.start();
      }
    });

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (entries) => {
          this.visible = entries[0]?.isIntersecting ?? true;
          if (this.visible && !document.hidden) this.start();
          else this.stop();
        },
        { threshold: 0.01 }
      );
      io.observe(this.canvas);
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    this.dpr = dpr;
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    const cw = Math.max(1, Math.round(this.w * dpr));
    const ch = Math.max(1, Math.round(this.h * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      if (this.gl) this.gl.viewport(0, 0, cw, ch);
    }
  }

  setShape(shape) {
    if (shape === "planet" || shape === "sphere" || shape === "wave") {
      this.shape = shape;
      if (shape === "wave") this.theta = this.w * 0.52;
      else this.theta = 92.0;
    }
  }

  setTint(warmRGB, coolRGB) {
    this.targetWarm = warmRGB || [1.0, 0.52, 0.16];
    this.targetCool = coolRGB || [0.30, 0.55, 1.0];
  }

  triggerPulse(clientX, clientY, withFlare = true) {
    if (this.reduced) return;
    const r = this.canvas.getBoundingClientRect();
    const lx = clientX != null ? clientX - r.left : this.w * 0.5;
    const ly = clientY != null ? clientY - r.top : this.h * 0.56;
    this.wave = { x: lx, y: ly, t: 0 };
    if (withFlare) {
      const geom = this._geometry();
      const fy = this.shape === "wave" ? this.h * 0.62 : geom.cy - geom.R;
      this.flare = { x: lx, y: fy, t: 0 };
    }
  }

  setAudioSpectrum(bands16, level) {
    if (bands16 && bands16.length >= 16) {
      for (let i = 0; i < 16; i++) {
        this.spec[i] = this.spec[i] * 0.55 + bands16[i] * 0.45;
      }
    }
    this.audioLevel = level;
  }

  _geometry() {
    const cx = this.w * 0.5;
    if (this.shape === "sphere") {
      return { cx, cy: this.h * 1.06, R: Math.max(this.h * 0.54, Math.min(this.w * 0.44, this.h * 0.64)) };
    }
    // Wide, serene planetary horizon positioned cleanly beneath hero CTA
    const R = Math.max(this.w * 1.15, this.h * 2.05);
    return { cx, cy: this.h * 0.58 + R, R };
  }

  _step(dt) {
    this.time += dt;
    if (this.reveal < 1.0) {
      this.reveal = Math.min(1.0, this.reveal + dt / 1.35);
    }

    // Smooth color tint transitions
    const ck = Math.min(1.0, dt * 3.2);
    for (let i = 0; i < 3; i++) {
      this.warm[i] += (this.targetWarm[i] - this.warm[i]) * ck;
      this.cool[i] += (this.targetCool[i] - this.cool[i]) * ck;
    }

    // Cursor speed & parallax
    const dxp = this.px - this.lastPx;
    const dyp = this.py - this.lastPy;
    this.lastPx = this.px;
    this.lastPy = this.py;
    const instSpeed = dt > 0.001 ? Math.hypot(dxp, dyp) / dt : 0;
    this.speed = this.speed * 0.82 + instSpeed * 0.18;

    const targetMx = this.pointerIn ? (this.px / Math.max(1, this.w) - 0.5) * 2.0 : 0.0;
    const targetMy = this.pointerIn ? (this.py / Math.max(1, this.h) - 0.5) * 2.0 : 0.0;
    this.mx += (targetMx - this.mx) * Math.min(1.0, dt * 3.5);
    this.my += (targetMy - this.my) * Math.min(1.0, dt * 3.5);

    const geom = this._geometry();

    // Follower angular / linear tracking + proximity heat swell
    let ht = 0.42;
    if (this.shape === "wave") {
      const targetX = this.pointerIn ? this.px : this.w * (0.5 + 0.22 * Math.sin(this.time * 0.28));
      this.theta += (targetX - this.theta) * (1.0 - Math.exp(-dt / 0.24));
      if (this.pointerIn) {
        const dist = Math.abs(this.py - this.h * 0.62);
        const prox = Math.max(0.0, 1.0 - dist / 240.0);
        ht = Math.min(1.15, 0.36 + 0.55 * prox + 0.18 * Math.min(1.0, this.speed / 1600.0));
      }
    } else {
      if (this.pointerIn) {
        const ang = (Math.atan2(-(this.py - geom.cy), this.px - geom.cx) * 180.0) / Math.PI;
        const clampedAng = this.shape === "planet" ? Math.max(66.0, Math.min(114.0, ang)) : ang;
        const diff = adiffDeg(clampedAng, this.theta);
        this.theta = (this.theta + diff * (1.0 - Math.exp(-dt / 0.22)) + 360.0) % 360.0;
        const dist = Math.abs(Math.hypot(this.px - geom.cx, this.py - geom.cy) - geom.R);
        const prox = Math.max(0.0, 1.0 - dist / 240.0);
        ht = Math.min(1.18, 0.38 + 0.56 * prox + 0.20 * Math.min(1.0, this.speed / 1600.0));
      } else {
        // Gentle idle horizon sweep
        const idleCenter = 90.0 + (this.shape === "planet" ? 11.5 * Math.sin(this.time * 0.26) : (this.time * 6.0) % 360.0);
        const diff = adiffDeg(idleCenter, this.theta);
        this.theta = (this.theta + diff * Math.min(1.0, dt * 1.8) + 360.0) % 360.0;
        ht = 0.44 + 0.06 * Math.sin(this.time * 0.7);
      }
    }

    const hk = dt / (ht > this.heat ? 0.14 : 0.68);
    this.heat += (ht - this.heat) * Math.min(1.0, hk);
    this.boost = this.audioLevel * 0.85;

    // Update shockwave & flare timers
    if (this.wave) {
      this.wave.t += dt;
      if (this.wave.t > 1.25) this.wave = null;
    }
    if (this.flare) {
      this.flare.t += dt;
      if (this.flare.t > 1.1) this.flare = null;
    }

    // Decay audio gracefully when paused
    if (this.audioLevel <= 0.005) {
      for (let i = 0; i < 16; i++) this.spec[i] *= 0.88;
    }

    // Update 18 dust particles in GL device pixel coordinates (bottom-left origin)
    const live = this.reduced ? 0.15 : 1.0;
    for (let i = 0; i < 18; i++) {
      const s = this.dustSeeds[i];
      const x0 = (((s.ux * this.w + s.vx * this.time * live) % (this.w + 80)) + (this.w + 80)) % (this.w + 80) - 40;
      const y0 = (((s.uy * this.h + s.vy * this.time * live) % (this.h + 80)) + (this.h + 80)) % (this.h + 80) - 40;
      const x = x0 + (Math.sin(this.time * s.sp + s.ph) * 6.0 * s.z - this.mx * 24.0 * s.z) * live;
      const y = y0 + (Math.cos(this.time * s.sp * 0.8 + s.ph * 1.7) * 5.0 * s.z - this.my * 18.0 * s.z) * live;
      const edge = Math.min(x, this.w - x, y, this.h - y);
      let a = (0.10 + 0.25 * s.z) * (0.78 + 0.22 * Math.sin(this.time * 0.55 + s.ph * 3.0)) * Math.max(0.0, Math.min(1.0, edge / 40.0));
      const r0 = 0.55 + 0.95 * s.z;
      const dz = Math.max(0.0, (s.z - 0.55) / 0.45);
      const r = 0.5 + 0.5 * s.z + 3.6 * dz * dz;
      a *= Math.pow(r0 / r, 1.2);

      const idx = i * 4;
      this.dustFlat[idx] = x * this.dpr;
      this.dustFlat[idx + 1] = (this.h - y) * this.dpr;
      this.dustFlat[idx + 2] = r * this.dpr * 1.65;
      this.dustFlat[idx + 3] = a;
    }
  }

  _draw() {
    const gl = this.gl;
    if (!gl) return;

    const dpr = this.dpr;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const geom = this._geometry();

    gl.uniform2f(this.u.u_res, W, H);
    gl.uniform2f(this.u.u_c, geom.cx * dpr, (this.h - geom.cy) * dpr);
    gl.uniform1f(this.u.u_r, geom.R * dpr);
    gl.uniform1i(this.u.u_shape, this.shape === "wave" ? 1 : 0);

    const swayDeg = this.shape === "planet" ? 1.4 : 4.5;
    const shownDeg = this.theta + (this.reduced ? 0 : swayDeg * Math.sin(this.time * 0.9));
    const thetaVal = this.shape === "wave" ? this.theta * dpr : (shownDeg * Math.PI) / 180.0;
    gl.uniform1f(this.u.u_theta, thetaVal);

    gl.uniform1f(this.u.u_heat, this.heat);
    gl.uniform1f(this.u.u_boost, this.boost);
    gl.uniform1f(this.u.u_px, dpr);
    gl.uniform1f(this.u.u_time, this.time);

    // Cubic ease-out reveal
    const rev = 1.0 - Math.pow(1.0 - this.reveal, 3.0);
    gl.uniform1f(this.u.u_reveal, rev);
    gl.uniform2f(this.u.u_span, 0.04, 0.96);

    gl.uniform4fv(this.u.u_dust, this.dustFlat);
    gl.uniform1fv(this.u.u_spec, this.spec);
    gl.uniform1f(this.u.u_audio, this.audioLevel);

    const warmd = deepOf(this.warm);
    const coold = deepOf(this.cool);
    gl.uniform3f(this.u.u_warm, this.warm[0], this.warm[1], this.warm[2]);
    gl.uniform3f(this.u.u_warmd, warmd[0], warmd[1], warmd[2]);
    gl.uniform3f(this.u.u_cool, this.cool[0], this.cool[1], this.cool[2]);
    gl.uniform3f(this.u.u_coold, coold[0], coold[1], coold[2]);

    if (this.wave) {
      const p = this.wave.t / 1.25;
      const rad = (24.0 + 680.0 * Math.pow(p, 0.72)) * dpr;
      const amp = (1.0 - p) * (1.0 - p);
      gl.uniform4f(this.u.u_wave, this.wave.x * dpr, (this.h - this.wave.y) * dpr, rad, amp);
    } else {
      gl.uniform4f(this.u.u_wave, 0, 0, 0, 0);
    }

    if (this.flare) {
      const p = this.flare.t / 1.1;
      const amp = Math.sin(Math.min(1.0, p * 4.5) * (Math.PI / 2)) * Math.pow(1.0 - p, 1.8);
      gl.uniform3f(this.u.u_flare, this.flare.x * dpr, (this.h - this.flare.y) * dpr, amp * 0.95);
    } else {
      gl.uniform3f(this.u.u_flare, 0, 0, 0);
    }

    gl.uniform1f(this.u.u_live, this.reduced ? 0.15 : 1.0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  start() {
    if (this.rafId || !this.gl) return;
    this.lastTs = performance.now();
    const loop = (now) => {
      this.rafId = 0;
      if (!this.visible || document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000.0));
      this.lastTs = now;
      this._step(dt);
      this._draw();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }
}
