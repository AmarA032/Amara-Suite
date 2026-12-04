/**
 * Amara Suite — Subtle Horizon ("Ufuk") WebGL Motif
 * Derived from amara/widgets/ufuk.py. Renders a restrained orbital light rim
 * along the bottom edge of the hero only, away from headline text so WCAG AA
 * contrast is preserved across the entire canvas.
 * Supports explicit user pause control (R-39) and prefers-reduced-motion.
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
uniform float u_theta;
uniform float u_heat;
uniform float u_px;
uniform float u_time;
uniform float u_reveal;

const float PI = 3.14159265;
const vec3 WHITE = vec3(1.0, 0.96, 0.91);
const vec3 WARM = vec3(0.96, 0.46, 0.18);
const vec3 WARM_DEEP = vec3(0.84, 0.21, 0.08);
const vec3 COOL = vec3(0.28, 0.50, 0.92);
const vec3 COOL_DEEP = vec3(0.10, 0.24, 0.85);
const vec3 SILVER = vec3(0.65, 0.67, 0.72);

float adiff(float a, float b) {
  return mod(a - b + PI, 2.0 * PI) - PI;
}

float ss(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 tone(vec3 c) {
  return vec3(1.0) - exp(-c * 0.95);
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 v = p - u_c;
  float d = (length(v) - u_r) / u_px;
  float s = adiff(atan(v.y, v.x), u_theta) * u_r / u_px;

  float e = clamp((u_heat - 0.30) / 0.55, 0.0, 0.85);
  float lw = 150.0 + 100.0 * e;
  float tmax = 2.2 + 16.0 * pow(e + 0.0001, 1.4);
  float gain = 0.62 + 0.18 * e;
  float u2 = (s / lw) * (s / lw);
  float L = exp(-u2);
  float T = tmax * exp(-1.5 * u2);
  float q = max(-d, 0.0);
  float dp = max(d, 0.0);
  float side = ss(-0.9 * lw, 0.1 * lw, s);

  vec3 tip = mix(COOL, WARM, side);
  vec3 deep = mix(COOL_DEEP, WARM_DEEP, side);
  vec3 top = mix(tip * 1.15, WHITE, ss(0.35, 0.92, L));

  float inside = clamp(0.5 - d * u_px, 0.0, 1.0);
  float inner = 1.0 - ss(0.45 * T, 1.3 * T + 1.5, q);
  float dm = ss(0.25 * T, 0.95 * T + 0.5, q);
  float swell = T / (T + 4.0);

  vec3 add = mix(top, deep, dm) * (2.2 * gain * exp(-0.35 * u2) * (1.0 - ss(5.76, 10.24, u2)) * inner * inside)
           + deep * (gain * L * swell * inside * (0.48 * exp(-q / (1.4 * T + 5.0)) + 0.08 * exp(-q / (2.0 * T + 20.0))))
           + (COOL * 0.55 + tip * 0.45) * (0.42 * gain * sqrt(L) * exp(-dp / 1.5) * (1.0 - inside))
           + top * (0.20 * gain * L * swell * (exp(-dp / (2.5 + 0.25 * T)) + 0.30 * exp(-dp / (8.0 + 0.7 * T))) * (1.0 - inside))
           + (SILVER * 0.16 + (tip * 0.60 + WHITE * 0.40) * (0.75 * exp(-u2 / 6.76))) * exp(-(d / 0.85) * (d / 0.85));

  float xn = p.x / u_res.x;
  float front = 0.02 + u_reveal * 1.12;
  float vis = u_reveal >= 1.0 ? 1.0 : 1.0 - ss(front - 0.10, front, xn);

  // Base studio obsidian ground (#0b0c0e = 0.043, 0.047, 0.055)
  vec3 bg = vec3(0.043, 0.047, 0.055);
  // Subtle fade near top so headline area remains pure flat #0b0c0e
  float maskY = 1.0 - ss(0.32, 0.78, p.y / u_res.y);
  vec3 col = bg + tone(add * vis) * maskY * 0.82;

  gl_FragColor = vec4(col, 1.0);
}
`;

function adiffDeg(a, b) {
  return ((a - b + 540.0) % 360.0) - 180.0;
}

export class HorizonCanvas {
  constructor(canvas) {
    this.canvas = canvas;
    this.reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.userPaused = this.reduced;
    this.theta = 92.0;
    this.heat = 0.42;
    this.reveal = this.reduced ? 1.0 : 0.0;
    this.time = 0.0;
    this.lastTs = 0;

    this.pointerIn = false;
    this.px = 0;
    this.py = 0;
    this.visible = true;
    this.rafId = 0;
    this.gl = null;
    this.u = {};

    this._initGL();
    this._bindEvents();
    this.resize();
    this._draw();
    if (!this.userPaused) {
      this.start();
    }
  }

  _initGL() {
    const gl =
      this.canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "low-power" }) ||
      this.canvas.getContext("experimental-webgl", { alpha: false, antialias: false });
    if (!gl) return;

    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VS_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    for (const n of ["u_res", "u_c", "u_r", "u_theta", "u_heat", "u_px", "u_time", "u_reveal"]) {
      this.u[n] = gl.getUniformLocation(prog, n);
    }
    this.gl = gl;
  }

  _bindEvents() {
    window.addEventListener("resize", () => {
      this.resize();
      this._draw();
    }, { passive: true });

    window.addEventListener("pointermove", (e) => {
      if (this.userPaused) return;
      const r = this.canvas.getBoundingClientRect();
      if (e.clientY <= r.bottom + 80 && e.clientY >= r.top) {
        this.pointerIn = true;
        this.px = e.clientX - r.left;
        this.py = e.clientY - r.top;
      } else {
        this.pointerIn = false;
      }
    }, { passive: true });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.stop();
      else if (this.visible && !this.userPaused) this.start();
    });

    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((entries) => {
        this.visible = entries[0]?.isIntersecting ?? true;
        if (this.visible && !document.hidden && !this.userPaused) this.start();
        else this.stop();
      }, { threshold: 0.01 });
      io.observe(this.canvas);
    }
  }

  setPaused(paused) {
    this.userPaused = Boolean(paused);
    if (this.userPaused) {
      this.stop();
      this.reveal = 1.0;
      this._draw();
    } else if (this.visible && !document.hidden) {
      this.start();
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

  _geometry() {
    const cx = this.w * 0.5;
    const R = Math.max(this.w * 1.4, this.h * 2.4);
    return { cx, cy: this.h * 0.88 + R, R };
  }

  _step(dt) {
    this.time += dt;
    if (this.reveal < 1.0) {
      this.reveal = Math.min(1.0, this.reveal + dt / 1.1);
    }
    const geom = this._geometry();
    let ht = 0.40;
    if (this.pointerIn) {
      const ang = (Math.atan2(-(this.py - geom.cy), this.px - geom.cx) * 180.0) / Math.PI;
      const clamped = Math.max(74.0, Math.min(106.0, ang));
      const diff = adiffDeg(clamped, this.theta);
      this.theta = (this.theta + diff * (1.0 - Math.exp(-dt / 0.25)) + 360.0) % 360.0;
      const dist = Math.abs(Math.hypot(this.px - geom.cx, this.py - geom.cy) - geom.R);
      const prox = Math.max(0.0, 1.0 - dist / 220.0);
      ht = Math.min(0.92, 0.38 + 0.45 * prox);
    } else {
      const idle = 90.0 + 7.5 * Math.sin(this.time * 0.22);
      const diff = adiffDeg(idle, this.theta);
      this.theta = (this.theta + diff * Math.min(1.0, dt * 1.5) + 360.0) % 360.0;
    }
    this.heat += (ht - this.heat) * Math.min(1.0, dt * 3.0);
  }

  _draw() {
    const gl = this.gl;
    if (!gl) return;
    const dpr = this.dpr;
    const geom = this._geometry();
    const rev = 1.0 - Math.pow(1.0 - this.reveal, 3.0);

    gl.uniform2f(this.u.u_res, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.u.u_c, geom.cx * dpr, (this.h - geom.cy) * dpr);
    gl.uniform1f(this.u.u_r, geom.R * dpr);
    gl.uniform1f(this.u.u_theta, (this.theta * Math.PI) / 180.0);
    gl.uniform1f(this.u.u_heat, this.heat);
    gl.uniform1f(this.u.u_px, dpr);
    gl.uniform1f(this.u.u_time, this.time);
    gl.uniform1f(this.u.u_reveal, rev);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  start() {
    if (this.rafId || !this.gl || this.userPaused) return;
    this.lastTs = performance.now();
    const loop = (now) => {
      this.rafId = 0;
      if (!this.visible || document.hidden || this.userPaused) return;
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
