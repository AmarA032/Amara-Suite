import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";
import { processorDraws } from "./graphics.js";

// Adapted from the supplied Halftone Studio flow. Evaluate the field once per
// dot in the vertex shader, keeping the image and application content untouched.
const vertex = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform float time, spacing;
out float intensity, diameter;
// --- Hızlı 3D Simplex Noise (Ashima / Gustavson) ---
vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;

  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));

  float n_ = 1.0 / 7.0;
  vec3 ns = n_ * D.wyz - D.xzx;

  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;

  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

void main() {
  int columns = int(ceil(resolution.x / spacing));
  vec2 pos = (vec2(gl_VertexID % columns, gl_VertexID / columns) + .5) * spacing;
  vec2 uv = (pos - .5 * resolution) / resolution.y;
  float t = time;
  vec2 flow = uv * 1.39;
  float n1 = snoise(vec3(flow + vec2(t*.16, -t*.11), t*.22));
  float n2 = snoise(vec3(flow*2.1 - vec2(t*.24,t*.19), t*.34+7.3));
  vec2 b1 = uv - vec2(sin(t*.52)*.38, cos(t*.41)*.28);
  vec2 b2 = uv - vec2(cos(t*.37+2.1)*.42, sin(t*.49+1.4)*.32);
  float energy = .30 + .34*n1 + .18*n2 + .35*(exp(-dot(b1,b1)*2.4)+exp(-dot(b2,b2)*2.4));
  intensity = clamp((energy-.5)*1.35+.5, .04, 1.);
  pos += vec2(n1,n2)*spacing*.16;
  gl_Position = vec4(2.*pos/resolution-1., 0., 1.);
  diameter = spacing*.57*intensity;
  gl_PointSize = ceil(diameter+2.);
}`;

const fragment = `#version 300 es
precision highp float;
in float intensity, diameter;
uniform vec3 ink;
out vec4 color;
void main() {
  float radius = length(gl_PointCoord-.5)*ceil(diameter+2.);
  float coverage = 1.-smoothstep(diameter*.5-.65,diameter*.5+.65,radius);
  float alpha = coverage * intensity;
  color = vec4(ink * alpha, alpha);
}`;

function renderer(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl || processorDraws(gl)) return null;
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("Job halftone", gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const uniform = name => gl.getUniformLocation(program, name);
  const resolution = uniform("resolution"), spacing = uniform("spacing"), time = uniform("time");
  const ink = uniform("ink");
  return (seconds, step, rgb) => {
    gl.uniform3fv(ink, rgb);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(resolution, canvas.width, canvas.height);
    gl.uniform1f(spacing, step);
    gl.uniform1f(time, seconds);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, Math.ceil(canvas.width / step) * Math.ceil(canvas.height / step));
  };
}

export class JobHalftone {
  constructor(layer) {
    this.layer = layer;
    this.motion = matchMedia("(prefers-reduced-motion: reduce)");
    this.motion.addEventListener("change", () => this.sync());
    this.seconds = 2;
    this.tick = this.tick.bind(this);
  }

  configure(enabled) {
    this.enabled = enabled;
    const hex = this.layer.ownerDocument?.documentElement.style.getPropertyValue("--job-ink").trim();
    this.ink = /^#[a-f0-9]{6}$/i.test(hex)
      ? [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      : [.86, .88, .94];
    this.sync();
  }

  setBusy(value) {
    if (this.busy === value) return;
    this.busy = value;
    this.sync();
  }

  sync() {
    if (!this.enabled || !this.busy || !this.layer || this.motion.matches) {
      cancelEffectFrame(this.frame);
      this.frame = this.last = this.next = 0;
      this.canvas?.classList.remove("is-running");
      return;
    }
    if (!this.canvas) {
      this.canvas = document.createElement("canvas");
      this.canvas.className = "job-halftone";
      this.layer.append(this.canvas);
      this.canvas.addEventListener("webglcontextlost", e => {
        e.preventDefault();
        cancelEffectFrame(this.frame);
        this.frame = this.render = null;
      });
      this.canvas.addEventListener("webglcontextrestored", () => this.sync());
    }
    if (!this.frame) this.frame = requestEffectFrame(this.tick);
  }

  tick(now) {
    this.frame = 0;
    if (!this.next || now >= this.next - .5) {
      this.render ??= renderer(this.canvas);
      if (!this.render) return; // The standard progress UI remains available.
      const { clientWidth: w, clientHeight: h } = this.canvas;
      if (w && h) {
        const scale = Math.min(devicePixelRatio, 1.5, 1800 / w);
        const width = Math.round(w * scale), height = Math.round(h * scale);
        if (this.canvas.width !== width || this.canvas.height !== height) {
          this.canvas.width = width;
          this.canvas.height = height;
        }
        if (this.last) this.seconds += Math.min(now - this.last, 66) * .00085;
        this.render(this.seconds, 8 * scale, this.ink);
        this.canvas.classList.add("is-running");
      }
      this.last = now;
      this.next = now + 1000 / 30;
    }
    this.frame = requestEffectFrame(this.tick);
  }
}
