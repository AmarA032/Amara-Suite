import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";
import { processorDraws } from "./graphics.js";
/**
 * Literal WebGL2 port of `amara/widgets/ufuk.py` GLSL fragment shader (lines 622–828).
 * Preserves the exact sphere / planet / wave SDF, Follower cursor inertia + heat swell,
 * 8-wavelength chromatic dispersion glass-bevel refraction around `.glass-stage`,
 * 18-particle parallax dust, film grain, 16-band audio spectrum hook, shockwave,
 * startup ignition sweep, and horizontal prismatic completion flare.
 */

export const VS_SRC = `#version 300 es
in vec2 pos;
void main() {
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

export const FS_SRC = `#version 300 es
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
uniform vec4 u_box;
uniform float u_boxr;
uniform float u_boxk;
uniform vec2 u_mouse;
uniform vec3 u_warm;
uniform vec3 u_warmd;
uniform vec3 u_cool;
uniform vec3 u_coold;
uniform vec4 u_wave;
uniform vec3 u_flare;
uniform float u_boxm;
uniform float u_boxb;
uniform float u_boxa;
uniform vec4 u_drop;
uniform float u_live;

out vec4 fragColor;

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
  return H - (0.66 * H + 0.040 * H * sin(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * sin(6.2831853 * 2.2 * u + 2.4));
}

float waveSlope(float x) {
  float u = x / u_res.x;
  float H = u_res.y;
  float k = 6.2831853 / u_res.x;
  return -(0.040 * H * k * 1.05 * cos(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * k * 2.2 * cos(6.2831853 * 2.2 * u + 2.4));
}

vec3 tone(vec3 c) {
  return vec3(1.0) - exp(-c * 1.1);
}

float specAt(float t) {
  float f = clamp(t, 0.0, 1.0) * 15.0;
  int i0 = int(f);
  int i1 = i0 < 15 ? i0 + 1 : 15;
  return mix(u_spec[i0], u_spec[i1], f - float(i0));
}

vec3 scene(vec2 p) {
  if (u_wave.w > 0.0) {
    vec2 dv = p - u_wave.xy;
    float rr = length(dv) + 0.001;
    float kw = (rr - u_wave.z) / (46.0 * u_px);
    p += dv / rr * (u_wave.w * 16.0 * u_px * kw * exp(-kw * kw));
  }

  float d, s;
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
  if (u_audio > 0.0) {
    float xa = abs(p.x / u_res.x - 0.5 * (u_span.x + u_span.y)) * 2.0 / max(0.05, u_span.y - u_span.x);
    float xl = p.x / u_px;
    float rip = 0.80 + 0.20 * sin(xl * 0.021 + u_time * 1.9) + 0.14 * sin(xl * 0.057 - u_time * 2.7 + 1.7);
    lvl = specAt(xa) * rip * (1.0 - ss(0.86, 1.0, xa)) * u_audio * (0.45 + 0.55 * u_live);
    d -= 13.0 * lvl * lvl + 4.0 * lvl;
  }

  float la = ss(0.02, 0.30, lvl);
  float e = clamp((u_heat - 0.30) / 0.55, 0.0, 1.15);
  float lw = 120.0 + 110.0 * e;
  float tmax = (2.4 + 26.0 * pow(e, 1.4)) * (1.0 + 0.3 * u_boost);
  float gain = (0.9 + 0.2 * e) * (1.0 + 0.4 * u_boost);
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
    float kk = clamp(-d / (0.6 * u_res.y / u_px), 0.0, 1.0);
    body = mix(vec3(0.028), vec3(0.004), kk) * inside;
  }

  float xn = p.x / u_res.x;
  float front = u_span.x - 0.02 + u_reveal * (u_span.y - u_span.x + 0.16);
  float vis = u_reveal >= 1.0 ? 1.0 : 1.0 - ss(front - 0.10, front, xn);
  float headEnv = u_reveal >= 1.0 ? 0.0 : ss(0.0, 0.06, u_reveal) * (1.0 - ss(0.92, 1.0, u_reveal));
  float hx = (xn - front + 0.02) / 0.035;
  add = add * vis + WHITE * (2.6 * headEnv * exp(-hx * hx) * exp(-(d / 1.65) * (d / 1.65)));

  vec3 col = body * vis + tone(add);

  // Subtle animated film grain inside body (~14 Hz)
  vec2 gp = floor(p / max(1.0, floor(u_px + 0.5)));
  float n = fract(sin(dot(gp + vec2(37.0, 17.0) * floor(u_time * 14.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += vec3(n) * (0.020 + 0.10 * max(col.r, max(col.g, col.b))) * (d < 0.0 ? inside : 0.0);

  // 18 parallax micro-dust motes
  for (int i = 0; i < 18; i++) {
    vec2 q2 = p - u_dust[i].xy;
    col += vec3(0.957, 0.945, 0.925) * (u_dust[i].w * u_reveal * exp(-dot(q2, q2) / (u_dust[i].z * u_dust[i].z)));
  }
  return col;
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec3 col;
  float dIn = -1e6;
  vec2 n = vec2(0.0);

  if (u_box.z > 0.0) {
    vec2 rel = p - u_box.xy;
    vec2 q = abs(rel) - (u_box.zw - vec2(u_boxr));
    dIn = -(length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - u_boxr);
    vec2 sg = vec2(rel.x < 0.0 ? -1.0 : 1.0, rel.y < 0.0 ? -1.0 : 1.0);
    if (q.x > 0.0 && q.y > 0.0) n = normalize(q) * sg;
    else if (q.x > q.y) n = vec2(sg.x, 0.0);
    else n = vec2(0.0, sg.y);
  }

  float bevel = u_boxb * u_px;
  vec2 md = u_mouse - p;

  if (dIn > -0.5 && dIn < bevel && u_boxa > 0.005) {
    float fall = pow(1.0 - clamp(dIn / bevel, 0.0, 1.0), 1.7);
    vec2 tg = vec2(-n.y, n.x);
    float along = dot(p, tg) / u_px;
    float prox = max(exp(-dot(md, md) / pow(250.0 * u_px, 2.0)) * u_boxm, u_boxk);
    float wob = 1.0 + (0.40 * sin(along * 0.018 + u_time * 0.55) + 0.25 * sin(along * 0.043 - u_time * 0.8 + 2.0)) * u_live + 0.9 * prox;
    vec2 turb = (tg * sin(along * 0.031 + u_time * 0.7 + dIn * 0.05) + n * sin(along * 0.024 - u_time * 0.5 + 1.1))
              * ((9.0 * u_live + 10.0 * prox) * u_px * pow(fall, 0.7));
    vec3 acc = vec3(0.0);
    vec3 wsum = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      float lam = -1.0 + 2.0 * fi / 7.0;
      float ang = fi * 2.39996 + 0.7;
      vec2 jit = vec2(cos(ang), sin(ang)) * (sqrt((fi + 0.5) / 8.0) * 7.0 * u_px * fall);
      vec3 c = scene(p + (n * (62.0 * u_px * fall * wob) + turb) * (1.0 + 0.30 * lam) + jit);
      vec3 wv = vec3(
        clamp(-lam * 1.25 + 0.15, 0.0, 1.0),
        clamp(1.0 - abs(lam) * 1.35, 0.0, 1.0),
        clamp(lam * 1.25 + 0.15, 0.0, 1.0)
      );
      acc += c * wv;
      wsum += wv;
    }
    vec3 g = acc / wsum * (1.0 - 0.10 * fall * fall);
    float dl = dIn / u_px;
    float face = clamp(dot(n, normalize(md + vec2(0.001))) * 0.5 + 0.5, 0.0, 1.0);
    float hi = 0.10 + prox * (0.45 + 0.75 * face);
    vec3 lamc = vec3(-0.8, 0.0, 0.8);
    vec3 a1 = (vec3(dl) - (vec3(1.0) + 1.3 * lamc)) / 0.9;
    vec3 a2 = (vec3(dl) - (vec3(u_boxb * 0.20) + 3.2 * lamc)) / 1.4;
    g += exp(-a1 * a1) * hi * vec3(1.0, 0.985, 0.96) + exp(-a2 * a2) * (0.30 * hi * hi);
    col = mix(scene(p), g, clamp(dIn + 0.5, 0.0, 1.0) * u_boxa);
  } else {
    col = scene(p);
  }

  if (u_drop.w > 0.003 && u_drop.z > 1.0) {
    vec2 dv = p - u_drop.xy;
    float dl = length(dv);
    float rr = dl / u_drop.z;
    if (rr < 1.0) {
      vec2 nd = dv / max(dl, 0.001);
      float push = (1.0 - sqrt(max(0.0, 1.0 - rr * rr))) * u_drop.z * 0.85;
      vec3 acc = vec3(0.0);
      vec3 ws = vec3(0.0);
      for (int i = 0; i < 4; i++) {
        float lam = -1.0 + 2.0 * float(i) / 3.0;
        vec3 c = scene(p - dv * 0.30 + nd * (push * (1.0 + 0.22 * lam)));
        vec3 wv = vec3(
          clamp(-lam * 1.25 + 0.15, 0.0, 1.0),
          clamp(1.0 - abs(lam) * 1.35, 0.0, 1.0),
          clamp(lam * 1.25 + 0.15, 0.0, 1.0)
        );
        acc += c * wv;
        ws += wv;
      }
      float er = (1.0 - rr) * u_drop.z / (1.6 * u_px);
      vec3 dc = acc / ws + WHITE * (0.30 * exp(-er * er));
      col = mix(col, dc, clamp((1.0 - rr) * u_drop.z / u_px, 0.0, 1.0) * u_drop.w);
    }
  }

  if (u_box.z > 0.0 && u_boxa > 0.005) {
    float px2 = max(exp(-dot(md, md) / pow(170.0 * u_px, 2.0)) * u_boxm, 0.6 * u_boxk);
    col += WHITE * (0.16 * px2 * exp(-abs(dIn) / (9.0 * u_px)) * u_boxa);
  }

  if (u_flare.z > 0.0) {
    vec2 fv = (p - u_flare.xy) / u_px;
    float ax = abs(fv.x);
    float core = exp(-(fv.y * fv.y) / 1.7) * exp(-ax / 420.0) + 0.22 * exp(-(fv.y * fv.y) / 60.0) * exp(-ax / 190.0);
    col += mix(WHITE, fv.x < 0.0 ? u_warm : u_cool, 1.0 - exp(-ax / 260.0)) * (core * u_flare.z)
         + WHITE * (0.5 * u_flare.z * exp(-dot(fv, fv) / 500.0));
  }

  fragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function adiffDeg(a, b) {
  return ((((a - b + 180) % 360) + 360) % 360) - 180;
}

export class UfukEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.enabled = true;
    this.shape = "sphere"; // sphere | planet | wave
    this.glassBox = true;
    this.calm = false;
    this.rtl = false;
    this.sidebarWidth = 220;
    this.glassEl = null;
    this.glassLens = 1.0;
    this.glassBoost = 0.0;
    this._boxCur = { x: 0, y: 0, hw: 0, hh: 0, a: 0, init: false };
    this._boxGlideUntil = 0;
    this._drop = { x: 0, y: 0, r: 0, a: 0 };
    this.jobActive = false;

    this.time = 0;
    this.reveal = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1.0 : 0.0;
    this._revealActive = false;
    this._revealDur = 2.2;
    this._revealThreshold = 0.62;
    this._revealNotified = false;
    this._onRevealed = null;
    this._glassReveal = this.reveal >= 1.0 ? 1.0 : 0.0;
    this._glassRevealGoal = this._glassReveal;
    this.theta = 78.0; // degrees (sphere/planet) or logical px (wave)
    this.heat = 0.72;  // warm luminous presence on initial load matching 01_home.webp
    this.boost = 0.0;
    this.mx = 0;
    this.my = 0;
    this.mouseX = -9999;
    this.mouseY = -9999;
    this.prevMouseX = null;
    this.prevMouseY = null;
    this.cursorInside = false;
    this.wave = null;
    this.flare = null;
    this.spec = new Float32Array(16);
    this._goalBuf = new Float32Array(16);
    this._sysBars = new Float32Array(24);
    this._sysBass = 0.0;
    this._sysAlpha = 0.0;
    this._sysTs = 0;
    this._musicBoost = 0.0;
    this._jobBoost = 0.0;
    this.audioLevel = 0.0;
    this.visualizer = true;
    this.vizSensitivity = 70;
    this._audioCtx = null;
    this._analyser = null;
    this._freqBuf = null;
    this._connectedMedia = new WeakSet();
    this._activeMediaEl = null;
    this.dustBuf = new Float32Array(18 * 4);

    // Seeded 18 micro-dust motes matching ufuk.py seed=7
    const rnd = mulberry32(7);
    this.dustSeeds = Array.from({ length: 18 }, () => ({
      x: rnd(),
      y: rnd(),
      depth: 0.25 + rnd() * 0.75,
      phase: rnd() * Math.PI * 2,
      freq: 0.35 + rnd() * 0.55,
      vx: 1.5 + rnd() * 3.5,
      vy: -(1.2 + rnd() * 2.8),
      r: 0.9 + rnd() * 1.4,
      amp: 0.07 + rnd() * 0.16,
    }));

    this.enabled = false;
    this.gl = null;
    this.program = null;
    this.u = {};
    this.raf = 0;
    this.lastTs = 0;
    this._glAttempted = false;
    this._eventsBound = false;
    this.canvas.hidden = true;
    this.canvas.style.display = "none";

    // Lazy WebGL2: never create a context or compile the 300-line GLSL shader until Ufuk is actually enabled!
    this._optical = { cx: 640, cy: 900, r: 500, shape: 0, theta: -Math.PI * 0.5, heat: 0.35, boost: 0, audio: 0 };
  }

  _ensureGL() {
    if (this._glAttempted) return;
    this._glAttempted = true;
    this._initGL();
    if (!this._eventsBound) {
      this._eventsBound = true;
      this._bindEvents();
    }
  }

  _compile(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`Shader compile error: ${log}`);
    }
    return sh;
  }

  _initGL() {
    try {
      const gl = this.canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
      if (!gl) throw new Error("WebGL2 unavailable");
      this.gl = gl;
      this.coarse = processorDraws(gl);

      const vs = this._compile(gl.VERTEX_SHADER, VS_SRC);
      const fs = this._compile(gl.FRAGMENT_SHADER, FS_SRC);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(prog));
      }
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      this.program = prog;

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "pos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const names = [
        "u_res", "u_c", "u_r", "u_shape", "u_theta", "u_heat", "u_boost", "u_px", "u_time",
        "u_reveal", "u_span", "u_dust", "u_spec", "u_audio", "u_box", "u_boxr", "u_boxk",
        "u_mouse", "u_warm", "u_warmd", "u_cool", "u_coold", "u_wave", "u_flare",
        "u_boxm", "u_boxb", "u_boxa", "u_drop", "u_live",
      ];
      for (const n of names) {
        this.u[n] = gl.getUniformLocation(prog, n);
      }
    } catch (err) {
      console.warn("[ufuk-gl] Falling back to CSS backdrop:", err);
      this.canvas.classList.add("ufuk-fallback");
      this.gl = null;
    }
  }

  _bindEvents() {
    window.addEventListener("pointermove", (e) => {
      this.cursorInside = true;
      this.mouseX = e.clientX;
      this.mouseY = e.clientY;
    }, { passive: true });
    document.addEventListener("pointerleave", () => {
      this.cursorInside = false;
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (this.enabled) this.start();
    });
  }

  configure({ enabled, shape, glassBox, calm, rtl, sidebarWidth, visualizer, vizSensitivity }) {
    if (shape && shape !== this.shape) {
      this.shape = shape;
      const w = window.innerWidth || 1240;
      this.theta = shape === "wave" ? this._contentCenterX(w) : shape === "planet" ? 88.0 : 78.0;
    }
    if (glassBox !== undefined) this.glassBox = Boolean(glassBox);
    if (calm !== undefined) this.calm = Boolean(calm);
    if (rtl !== undefined) this.rtl = Boolean(rtl);
    if (sidebarWidth !== undefined) this.sidebarWidth = sidebarWidth;
    if (visualizer !== undefined) {
      this.visualizer = Boolean(visualizer);
      if (!this.visualizer) this.clearSystemAudio();
    }
    if (vizSensitivity !== undefined) this.vizSensitivity = Math.max(0, Math.min(100, Number(vizSensitivity) || 0));
    if (enabled !== undefined) {
      this.enabled = Boolean(enabled);
      this.canvas.hidden = !this.enabled;
      this.canvas.style.display = this.enabled ? "block" : "none";
      if (this.enabled) {
        this._ensureGL();
        this.renderFrame(0.016);
        this.start();
      } else {
        this.stop();
      }
    }
  }

  /** Feed a 24-band WASAPI loopback frame emitted by Rust `audio_tap.rs`. */
  pushSystemAudio(frame) {
    if (!frame || !Array.isArray(frame.bars) || frame.bars.length < 24) return;
    for (let i = 0; i < 24; i++) {
      const v = Number(frame.bars[i]);
      this._sysBars[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
    const bass = Number(frame.bass);
    const alpha = Number(frame.alpha);
    this._sysBass = Number.isFinite(bass) ? Math.max(0, Math.min(1, bass)) : 0;
    this._sysAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 0;
    this._sysTs = performance.now();
  }

  clearSystemAudio() {
    this._sysBars.fill(0);
    this._sysBass = 0.0;
    this._sysAlpha = 0.0;
    this._sysTs = 0;
  }

  connectAudioElement(el) {
    if (!el || this._connectedMedia.has(el)) {
      if (el) this._activeMediaEl = el;
      if (this._audioCtx?.state === "suspended") this._audioCtx.resume().catch(() => {});
      return;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this._audioCtx) {
        this._audioCtx = new Ctx();
        this._analyser = this._audioCtx.createAnalyser();
        this._analyser.fftSize = 128;
        this._analyser.smoothingTimeConstant = 0.78;
        this._freqBuf = new Uint8Array(this._analyser.frequencyBinCount);
        this._analyser.connect(this._audioCtx.destination);
      }
      if (this._audioCtx.state === "suspended") this._audioCtx.resume().catch(() => {});
      const src = this._audioCtx.createMediaElementSource(el);
      src.connect(this._analyser);
      this._connectedMedia.add(el);
      this._activeMediaEl = el;
    } catch {
      // Ignore CORS / already-bound audio stream errors gracefully
    }
  }

  _updateAudio(dt) {
    const goal = this._goalBuf;
    goal.fill(0);
    let amt = 0.0;
    let rawBass = 0.0;

    // Exact v3 `backdrop.viz_gain_for`: 50% -> 1.0, 0% -> 0.5, 100% -> 2.0 (default 70% -> ~1.32x)
    const sens = Math.max(0, Math.min(100, this.vizSensitivity));
    const gain = Math.pow(2.0, (sens - 50.0) / 50.0);

    const sysFresh = this.visualizer && this._sysTs > 0 && performance.now() - this._sysTs < 450;
    if (sysFresh && (this._sysAlpha > 0.001 || this._sysBass > 0.001)) {
      // Exact v3 `backdrop.py` 24 -> 16 projection with threshold + expansion so quiet parts stay razor thin
      const n = 24;
      for (let i = 0; i < 16; i++) {
        const i0 = Math.floor((i * n) / 16);
        const i1 = Math.max(i0 + 1, Math.floor(((i + 1) * n) / 16));
        let sum = 0;
        for (let j = i0; j < i1; j++) {
          sum += Math.min(1.0, this._sysBars[j] * gain);
        }
        const g = sum / (i1 - i0);
        const lifted = Math.max(0.0, Math.min(1.0, (g - 0.38) / 0.44));
        goal[i] = Math.pow(lifted, 1.5);
      }
      amt = this._sysAlpha;
      // Scale bass boost gently in Calm mode matching shader's `u_live` curve
      rawBass = this._sysBass * (this.calm ? 0.45 : 1.0);
    } else {
      if (!sysFresh && (this._sysAlpha > 0 || this._sysBass > 0)) {
        this._sysAlpha = 0.0;
        this._sysBass = 0.0;
      }
      // Fallback: in-app <video>/<audio> element (e.g. Cut preview outside Windows WASAPI)
      const elemActive =
        this.visualizer &&
        this._analyser &&
        this._freqBuf &&
        this._activeMediaEl &&
        this._activeMediaEl.isConnected &&
        !this._activeMediaEl.paused &&
        !this._activeMediaEl.muted;
      if (elemActive) {
        this._analyser.getByteFrequencyData(this._freqBuf);
        const binCount = this._freqBuf.length;
        let sum = 0;
        for (let i = 0; i < 16; i++) {
          const f0 = Math.floor(Math.pow(binCount, i / 16)) - 1;
          const f1 = Math.max(f0 + 1, Math.floor(Math.pow(binCount, (i + 1) / 16)));
          let peak = 0;
          for (let b = Math.max(0, f0); b < Math.min(binCount, f1); b++) {
            if (this._freqBuf[b] > peak) peak = this._freqBuf[b];
          }
          const g = Math.min(1.0, (peak / 255) * gain * 0.85);
          const lifted = Math.max(0.0, Math.min(1.0, (g - 0.38) / 0.44));
          goal[i] = Math.pow(lifted, 1.5);
          sum += goal[i];
          if (i < 4 && g > rawBass) rawBass = g;
        }
        amt = sum > 0.01 ? 1.0 : 0.0;
        rawBass *= this.calm ? 0.45 : 0.75;
      }
    }

    // Exact v3 attack / release smoothing (`backdrop.py` lines 856, 887-889)
    const ku = 1.0 - Math.exp(-dt / 0.022);
    const kd = 1.0 - Math.exp(-dt / 0.20);
    let rem = 0;
    for (let i = 0; i < 16; i++) {
      const g = goal[i];
      const v = this.spec[i] + (g - this.spec[i]) * (g > this.spec[i] ? ku : kd);
      this.spec[i] = v < 0.0005 && g === 0 ? 0.0 : v;
      rem += this.spec[i];
    }
    this.audioLevel += (amt - this.audioLevel) * Math.min(1.0, dt / 0.25);
    if (amt === 0 && this.audioLevel < 0.001 && rem === 0) this.audioLevel = 0.0;

    const kb = Math.min(1.0, dt / (rawBass > this._musicBoost ? 0.05 : 0.18));
    this._musicBoost += (rawBass - this._musicBoost) * kb;
    if (rawBass === 0 && this._musicBoost < 0.001) this._musicBoost = 0.0;
  }

  setGlassTarget(el, { lens = 1.0, boost = 0.0, glide = false } = {}) {
    const changed = el !== this.glassEl;
    this.glassEl = el || null;
    this.glassLens = lens;
    this.glassBoost = boost;
    if (glide && changed && el && this._boxCur.init && this._boxCur.a > 0.08) {
      this._boxGlideUntil = performance.now() + 340;
    } else if (!glide) {
      this._boxGlideUntil = 0;
    }
  }

  /** Lock optical glass bevel 1:1 to DOM rect immediately (prevents scroll lag). */
  snapGlass() {
    this._boxGlideUntil = 0;
    if (!this.glassBox || !this.glassEl || !this.glassEl.isConnected) return;
    const rect = this.glassEl.getBoundingClientRect();
    const dpr = this.dpr || 1;
    const h = this.h || window.innerHeight || 1;
    if (rect.width > 10 && rect.height > 10) {
      this._boxCur.x = (rect.left + rect.width * 0.5) * dpr;
      this._boxCur.y = (h - (rect.top + rect.height * 0.5)) * dpr;
      this._boxCur.hw = rect.width * 0.5 * dpr;
      this._boxCur.hh = rect.height * 0.5 * dpr;
      this._boxCur.init = true;
    }
  }

  /** Hold or release the optical glass DropZone bevel alpha (0 during dark Ufuk startup ignition, 1 once UI emerges). */
  setGlassReveal(goal, instant = false) {
    this._glassRevealGoal = Math.max(0, Math.min(1, Number(goal) || 0));
    if (instant) this._glassReveal = this._glassRevealGoal;
  }

  /**
   * Exact v3 `backdrop.start_reveal()`: screen starts deep black (`u_reveal = 0`), horizon burns left-to-right
   * with a white-hot leading flare over `duration` seconds (`2.2s` default), firing `onRevealed` at `threshold` (`0.62`).
   */
  startReveal({ onRevealed = null, duration = 2.2, threshold = 0.62 } = {}) {
    if (!this.gl || !this.enabled) {
      this.reveal = 1.0;
      this._revealActive = false;
      this._glassReveal = 1.0;
      this._glassRevealGoal = 1.0;
      this._revealNotified = true;
      onRevealed?.();
      return;
    }
    this.reveal = 0.0;
    this._revealDur = Math.max(0.25, duration);
    this._revealThreshold = Math.max(0.1, Math.min(0.98, threshold));
    this._revealActive = true;
    this._revealNotified = false;
    this._onRevealed = onRevealed;
    this._glassReveal = 0.0;
    this._glassRevealGoal = 0.0;
    this._ensureGL();
    if (this.coarse) { this.finishReveal(true); this.start(); return; }
    this.renderFrame(0.001);
    this.start();
  }

  /** Immediately finish the startup ignition sweep (used by click/key skip or animations-off). */
  finishReveal(instantGlass = false) {
    this.reveal = 1.0;
    this._revealActive = false;
    this._glassRevealGoal = 1.0;
    if (instantGlass) this._glassReveal = 1.0;
    if (!this._revealNotified) {
      this._revealNotified = true;
      const cb = this._onRevealed;
      this._onRevealed = null;
      cb?.();
    }
    if (this.gl && this.enabled) this.renderFrame(0.001);
  }

  setDrop(x, y, r, a) {
    this._drop.x = x || 0;
    this._drop.y = y || 0;
    this._drop.r = r || 0;
    this._drop.a = a || 0;
  }

  setJobActive(active) {
    this.jobActive = Boolean(active);
  }

  triggerWave(clientX, clientY) {
    if (this.calm) return;
    this.wave = { x: clientX, y: clientY, age: 0 };
  }

  triggerFlare(clientX, clientY) {
    if (!this.enabled) return;
    const w = window.innerWidth || 1240;
    const h = window.innerHeight || 780;
    this.flare = {
      x: clientX ?? this._contentCenterX(w),
      y: clientY ?? h * 0.50,
      age: 0,
    };
  }

  _contentCenterX(w) {
    const sw = w < 780 ? 0 : this.sidebarWidth;
    return this.rtl ? (w - sw) * 0.5 : sw + (w - sw) * 0.5;
  }

  _geometry(w, h) {
    const cx = this._contentCenterX(w);
    if (this.shape === "planet") {
      return { cx, cy: h * 2.95, r: h * 2.4 };
    }
    return { cx, cy: h * 1.06, r: h * 0.56 };
  }

  _syncDrawingBuffer() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * (this.coarse ? 0.4 : 1);
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    const width = Math.round(w * dpr);
    const height = Math.round(h * dpr);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);
  }

  renderFrame(dt) {
    const gl = this.gl;
    if (!gl || !this.enabled) return;

    // Changing either canvas dimension clears WebGL. Keep the old image scaled
    // by CSS until the next effect frame can resize and draw in one paint.
    this._syncDrawingBuffer();
    const w = this.w;
    const h = this.h;
    const dpr = this.dpr;
    const live = this.calm ? 0.32 : 1.0;

    this.time += dt;
    if (this._revealActive && this.reveal < 1.0) {
      const prev = this.reveal;
      this.reveal = Math.min(1.0, this.reveal + dt / this._revealDur);
      if (!this._revealNotified && prev < this._revealThreshold && this.reveal >= this._revealThreshold) {
        this._revealNotified = true;
        const cb = this._onRevealed;
        this._onRevealed = null;
        cb?.();
      }
      if (this.reveal >= 1.0) {
        this._revealActive = false;
        if (!this._revealNotified) {
          this._revealNotified = true;
          const cb = this._onRevealed;
          this._onRevealed = null;
          cb?.();
        }
      }
    }
    this._glassReveal += (this._glassRevealGoal - this._glassReveal) * Math.min(1, dt * 3.8);
    if (Math.abs(this._glassRevealGoal - this._glassReveal) < 0.003) {
      this._glassReveal = this._glassRevealGoal;
    }

    // Cursor speed & parallax
    let speed = 0;
    if (this.cursorInside) {
      if (this.prevMouseX !== null) {
        speed = Math.hypot(this.mouseX - this.prevMouseX, this.mouseY - this.prevMouseY) / Math.max(0.004, dt);
      }
      this.prevMouseX = this.mouseX;
      this.prevMouseY = this.mouseY;
      const tmx = (this.mouseX / w - 0.5) * 2;
      const tmy = (this.mouseY / h - 0.5) * 2;
      const km = 1 - Math.exp(-dt * 4.0);
      this.mx += (tmx - this.mx) * km;
      this.my += (tmy - this.my) * km;
    } else {
      this.prevMouseX = null;
      this.prevMouseY = null;
      const km = 1 - Math.exp(-dt * 1.8);
      this.mx *= 1 - km;
      this.my *= 1 - km;
    }

    const isWave = this.shape === "wave";
    const geo = this._geometry(w, h);
    let shownTheta = this.theta;

    if (isWave) {
      const targetX = this.cursorInside ? this.mouseX : this._contentCenterX(w) + Math.sin(this.time * 0.35) * (w * 0.12);
      const u = (this.cursorInside ? this.mouseX : targetX) / w;
      const wy = 0.66 * h + 0.04 * h * Math.sin(Math.PI * 2 * 1.05 * u + 0.9) + 0.026 * h * Math.sin(Math.PI * 2 * 2.2 * u + 2.4);
      const prox = this.cursorInside ? Math.max(0, 1 - Math.abs(this.mouseY - wy) / 260) : 0.45;
      this.theta += (targetX - this.theta) * (1 - Math.exp(-dt / 0.24));
      const ht = this.cursorInside
        ? Math.min(1.15, 0.38 + 0.55 * prox + 0.18 * Math.min(1, speed / 1600))
        : 0.68;
      this.heat += (ht - this.heat) * Math.min(1, dt / (ht > this.heat ? 0.14 : 0.7));
      shownTheta = this.theta * dpr;
    } else {
      const sway = this.shape === "planet" ? 1.8 : 4.2;
      if (this.cursorInside) {
        let ang = (Math.atan2(-(this.mouseY - geo.cy), this.mouseX - geo.cx) * 180) / Math.PI;
        if (this.shape === "planet") {
          ang = Math.max(74, Math.min(106, ang));
        }
        const distRim = Math.abs(Math.hypot(this.mouseX - geo.cx, this.mouseY - geo.cy) - geo.r);
        const prox = Math.max(0, 1 - distRim / 280);
        const diff = adiffDeg(ang, this.theta);
        this.theta = (this.theta + diff * (1 - Math.exp(-dt / 0.22)) + 360) % 360;
        const ht = Math.min(1.18, 0.42 + 0.56 * prox + 0.18 * Math.min(1, speed / 1600));
        this.heat += (ht - this.heat) * Math.min(1, dt / (ht > this.heat ? 0.14 : 0.7));
      } else {
        // Gentle idle sweep centered near the upper arc matching 01_home.webp
        const homeAng = this.shape === "planet"
          ? 90 + Math.sin(this.time * 0.22 * live) * 8.0
          : 78 + Math.sin(this.time * 0.24 * live) * 10.0;
        const diff = adiffDeg(homeAng, this.theta);
        this.theta = (this.theta + diff * (1 - Math.exp(-dt * 1.1)) + 360) % 360;
        const ht = 0.72 + (this.jobActive ? 0.22 * (0.5 + 0.5 * Math.sin(this.time * 2.4)) : 0);
        this.heat += (ht - this.heat) * Math.min(1, dt / 0.5);
      }
      shownTheta = ((this.theta + sway * live * Math.sin(this.time * 0.85)) * Math.PI) / 180;
    }

    this._updateAudio(dt);

    const targetJobBoost = this.jobActive ? 0.35 + 0.20 * Math.sin(this.time * 3.0) : 0.0;
    this._jobBoost += (targetJobBoost - this._jobBoost) * Math.min(1, dt * 4.0);
    this.boost = Math.max(this._musicBoost, this._jobBoost);

    // Update 18 parallax micro-dust motes
    for (let i = 0; i < 18; i++) {
      const m = this.dustSeeds[i];
      const lx = (((m.x * w + this.time * m.vx * live - this.mx * 22 * m.depth) % w) + w) % w;
      const ly = (((m.y * h + this.time * m.vy * live - this.my * 16 * m.depth) % h) + h) % h;
      const tw = 0.55 + 0.45 * Math.sin(this.time * m.freq * 2.0 + m.phase);
      const off = i * 4;
      this.dustBuf[off] = lx * dpr;
      this.dustBuf[off + 1] = (h - ly) * dpr;
      this.dustBuf[off + 2] = m.r * dpr;
      this.dustBuf[off + 3] = m.amp * tw;
    }

    // Active optical glass box (DOM -> GL device pixels, smoothly interpolated between pages!)
    let tx = 0, ty = 0, thw = 0, thh = 0, ta = 0;
    if (this.glassBox && this.glassEl && this.glassEl.isConnected) {
      const rect = this.glassEl.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10 && rect.bottom > 0 && rect.top < h) {
        tx = (rect.left + rect.width * 0.5) * dpr;
        ty = (h - (rect.top + rect.height * 0.5)) * dpr;
        thw = rect.width * 0.5 * dpr;
        thh = rect.height * 0.5 * dpr;
        ta = 1.0;
      }
    }
    const bc = this._boxCur;
    const smoothGlass = !document.body.classList.contains("no-anim");
    const isGliding = smoothGlass && this._boxGlideUntil > 0 && performance.now() < this._boxGlideUntil;
    if (ta > 0.5) {
      if (!bc.init || bc.a < 0.05 || !isGliding) {
        // Lock 1:1 to the DOM rect during scroll, resize, and in-page updates (0 ms lag!)
        bc.x = tx; bc.y = ty; bc.hw = thw; bc.hh = thh; bc.init = true;
        this._boxGlideUntil = 0;
      } else {
        const kb = 1 - Math.exp(-dt * 16.0);
        bc.x += (tx - bc.x) * kb;
        bc.y += (ty - bc.y) * kb;
        bc.hw += (thw - bc.hw) * kb;
        bc.hh += (thh - bc.hh) * kb;
      }
      bc.a += (1.0 - bc.a) * (smoothGlass ? Math.min(1, dt * 14.0) : 1.0);
    } else {
      bc.a *= smoothGlass ? Math.exp(-dt * 16.0) : 0.0;
      if (bc.a < 0.004) bc.a = 0;
      this._boxGlideUntil = 0;
    }
    const bx = bc.x, by = bc.y, bhw = bc.hw, bhh = bc.hh, ba = bc.a * this._glassReveal;

    // Horizontal span of shape on screen (0..1)
    let sp0 = 0.0, sp1 = 1.0;
    if (!isWave) {
      const sw = w < 780 ? 0 : this.sidebarWidth;
      sp0 = Math.max(this.rtl ? 0 : sw / w, (geo.cx - geo.r) / w);
      sp1 = Math.min(this.rtl ? (w - sw) / w : 1.0, (geo.cx + geo.r) / w);
    }

    // Shockwave decay
    let wx = 0, wy = 0, wr = 0, ww = 0;
    if (this.wave) {
      this.wave.age += dt;
      if (this.wave.age < 1.1) {
        wx = this.wave.x * dpr;
        wy = (h - this.wave.y) * dpr;
        wr = this.wave.age * 760 * dpr;
        ww = Math.pow(1 - this.wave.age / 1.1, 2.0);
      } else {
        this.wave = null;
      }
    }

    // Completion flare decay
    let fx = 0, fy = 0, fw = 0;
    if (this.flare) {
      this.flare.age += dt;
      if (this.flare.age < 1.4) {
        fx = this.flare.x * dpr;
        fy = (h - this.flare.y) * dpr;
        const p = this.flare.age / 1.4;
        fw = Math.sin(Math.min(1, p * 4) * Math.PI * 0.5) * Math.pow(1 - p, 1.8) * 1.4;
      } else {
        this.flare = null;
      }
    }

    this._optical = {
      cx: geo.cx,
      cy: geo.cy,
      r: geo.r,
      shape: isWave ? 1 : 0,
      theta: shownTheta,
      heat: this.heat,
      boost: this.boost,
      audio: this.audioLevel,
    };

    gl.useProgram(this.program);
    gl.uniform2f(this.u.u_res, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.u.u_c, geo.cx * dpr, (h - geo.cy) * dpr);
    gl.uniform1f(this.u.u_r, geo.r * dpr);
    gl.uniform1i(this.u.u_shape, isWave ? 1 : 0);
    gl.uniform1f(this.u.u_theta, shownTheta);
    gl.uniform1f(this.u.u_heat, this.heat);
    gl.uniform1f(this.u.u_boost, this.boost);
    gl.uniform1f(this.u.u_px, dpr);
    gl.uniform1f(this.u.u_time, this.time);
    gl.uniform1f(this.u.u_reveal, this.reveal);
    gl.uniform2f(this.u.u_span, sp0, sp1);
    gl.uniform4fv(this.u.u_dust, this.dustBuf);
    gl.uniform1fv(this.u.u_spec, this.spec);
    gl.uniform1f(this.u.u_audio, this.audioLevel);
    gl.uniform4f(this.u.u_box, bx, by, bhw, bhh);
    gl.uniform1f(this.u.u_boxr, 16.0 * dpr);
    gl.uniform1f(this.u.u_boxk, this.glassBoost);
    gl.uniform2f(
      this.u.u_mouse,
      this.cursorInside ? this.mouseX * dpr : -99999,
      this.cursorInside ? (h - this.mouseY) * dpr : -99999
    );
    gl.uniform3f(this.u.u_warm, 1.0, 0.52, 0.16);
    gl.uniform3f(this.u.u_warmd, 0.85, 0.14, 0.04);
    gl.uniform3f(this.u.u_cool, 0.30, 0.55, 1.0);
    gl.uniform3f(this.u.u_coold, 0.07, 0.22, 0.85);
    gl.uniform4f(this.u.u_wave, wx, wy, wr, ww);
    gl.uniform3f(this.u.u_flare, fx, fy, fw);
    gl.uniform1f(this.u.u_boxm, this.glassLens);
    gl.uniform1f(this.u.u_boxb, 46.0);
    gl.uniform1f(this.u.u_boxa, ba);
    gl.uniform4f(
      this.u.u_drop,
      this._drop.x * dpr,
      (h - this._drop.y) * dpr,
      this._drop.r * dpr,
      this._drop.a
    );
    gl.uniform1f(this.u.u_live, live);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  getOpticalState() {
    return this._optical;
  }

  start() {
    if (this.raf || !this.gl || !this.enabled) return;
    this.lastTs = performance.now();
    const tick = (now) => {
      this.raf = 0;
      if (!this.enabled || document.hidden) return;
      // Drawn on the processor one picture takes a second of it: a new one now and then has to do.
      if (this.coarse && now - this.lastTs < 3000 && this.w === window.innerWidth && this.h === window.innerHeight) {
        this.raf = requestEffectFrame(tick);
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.renderFrame(dt);
      this.raf = requestEffectFrame(tick);
    };
    this.raf = requestEffectFrame(tick);
  }

  stop() {
    if (this.raf) {
      cancelEffectFrame(this.raf);
      this.raf = 0;
    }
  }
}
