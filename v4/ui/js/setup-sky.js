// The sky of the setup and remove screens: the Horizon of the app, with a sun that can be moved.
// Installing lets it rise along the edge, removing lets it set. The way it has travelled is the progress.
import { processorDraws } from "./graphics.js";
import { VS_SRC, FS_SRC, mulberry32 } from "./ufuk-gl.js";

export const PATHS = {
  // angle on the edge in degrees (90 is the top), brightness, height of the edge as a part of the window
  rise: { from: { angle: 129, heat: 0.5, top: 0.735 }, to: { angle: 90, heat: 0.98, top: 0.69 } },
  set: { from: { angle: 90, heat: 0.86, top: 0.725 }, to: { angle: 47, heat: 0.3, top: 0.78 } },
};

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export function sunAt(path, progress) {
  const t = ease(Math.max(0, Math.min(1, progress)));
  const mix = (key) => path.from[key] + (path.to[key] - path.from[key]) * t;
  return { angle: mix("angle"), heat: mix("heat"), top: mix("top") };
}

export class SetupSky {
  constructor(canvas, path, still = false) {
    this.canvas = canvas;
    this.path = path;
    this.still = still;
    this.progress = 0;
    this.time = 0;
    this.reveal = still ? 1 : 0;
    this.flareAge = Infinity;
    this.lean = 0;
    this.pointer = 0;
    const random = mulberry32(7);
    this.motes = Array.from({ length: 18 }, () => ({
      x: random(), y: random(), vx: 1.5 + random() * 3.5, vy: -(1.2 + random() * 2.8),
      r: 0.9 + random() * 1.4, amp: 0.07 + random() * 0.16, phase: random() * 6.283, freq: 0.35 + random() * 0.55,
    }));
    this.dust = new Float32Array(18 * 4);
    this.ready = this.open();
  }

  open() {
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) return false;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VS_SRC], [gl.FRAGMENT_SHADER, FS_SRC]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, "pos");
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    const places = {};
    this.set = (kind, name, ...values) => gl[`uniform${kind}`]((places[name] ??= gl.getUniformLocation(program, name)), ...values);
    this.gl = gl;
    this.light = processorDraws(gl);
    this.set("1i", "u_shape", 0);
    this.set("3f", "u_warm", 1.0, 0.52, 0.16);
    this.set("3f", "u_warmd", 0.85, 0.14, 0.04);
    this.set("3f", "u_cool", 0.3, 0.55, 1.0);
    this.set("3f", "u_coold", 0.07, 0.22, 0.85);
    this.set("2f", "u_mouse", -99999, -99999);
    this.set("1f", "u_live", 1);
    return true;
  }

  point(x) {
    this.pointer = x;
  }

  flash() {
    if (!this.still) this.flareAge = 0;
  }

  draw(dt) {
    if (!this.ready) return;
    const { gl, set } = this;
    const w = window.innerWidth, h = window.innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2) * (this.light ? 0.5 : 1);
    const width = Math.round(w * dpr), height = Math.round(h * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    if (!this.still) this.time += dt;
    this.reveal = Math.min(1, this.reveal + dt / 1.5);
    this.lean += (this.pointer - this.lean) * (1 - Math.exp(-dt * 3));

    const sun = sunAt(this.path, this.progress);
    const radius = h * 0.95, cx = w / 2, cy = h * sun.top + radius;
    const sway = this.still ? 0 : 1.6 * Math.sin(this.time * 0.6) - this.lean * 5;
    const angle = ((sun.angle + sway) * Math.PI) / 180;
    this.motes.forEach((m, i) => {
      const x = (((m.x * w + this.time * m.vx - this.lean * 14) % w) + w) % w;
      const y = (((m.y * h + this.time * m.vy) % h) + h) % h;
      this.dust.set([x * dpr, (h - y) * dpr, m.r * dpr, m.amp * (0.55 + 0.45 * Math.sin(this.time * m.freq * 2 + m.phase))], i * 4);
    });

    this.flareAge += dt;
    const f = this.flareAge / 1.5;
    const flare = f < 1 ? Math.sin(Math.min(1, f * 4) * Math.PI * 0.5) * (1 - f) ** 1.8 * 1.3 : 0;
    const reach = Math.sqrt(Math.max(0, radius * radius - (cy - h) ** 2));
    set("2f", "u_res", width, height);
    set("2f", "u_c", cx * dpr, (h - cy) * dpr);
    set("1f", "u_r", radius * dpr);
    set("1f", "u_theta", angle);
    set("1f", "u_heat", sun.heat);
    set("1f", "u_boost", flare * 0.8);
    set("1f", "u_px", dpr);
    set("1f", "u_time", this.time);
    set("1f", "u_reveal", this.reveal);
    set("2f", "u_span", (cx - reach) / w, (cx + reach) / w);
    set("4fv", "u_dust", this.dust);
    set("3f", "u_flare", (cx + Math.cos(angle) * radius) * dpr, (h - cy + Math.sin(angle) * radius) * dpr, flare);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  run() {
    let last = this.light ? -Infinity : performance.now();
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (this.light) {
        // One picture costs half a second of a processor here, and unpacking needs it too. So the sun moves in steps.
        const seen = `${this.progress.toFixed(2)} ${innerWidth} ${innerHeight}`;
        if (now - last < 1000 || seen === this.seen) return;
        this.seen = seen;
        this.reveal = 1;
      }
      this.draw(this.light ? 0 : Math.min(0.05, (now - last) / 1000));
      last = now;
    };
    requestAnimationFrame(tick);
  }
}
