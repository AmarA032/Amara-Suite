// The glass sculpture: one form, ray marched in a fragment shader, that turns into a different object for every
// chapter. The big chapter titles are drawn here too, so the glass can really bend them.

const VERT = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

// The wall and the titles are cheap and cover the page. The glass is expensive, so it gets its own program that only
// runs inside a small square around the sculpture.
const COMMON = `#version 300 es
precision highp float;
out vec4 o;
uniform vec2 uRes, uAt, uTilt;       // canvas size, sculpture centre (px, y down), pointer tilt
uniform float uSize, uTime, uMix, uSpin, uShow, uPulse, uBars[5];
uniform int uA, uB;                  // shapes being blended (only ever two: a third makes some drivers compile for minutes)
uniform vec2 uFace;                  // the cat's eyes: size, how open
uniform vec3 uPale, uDeep, uGlass, uInk, uWarm;
uniform vec4 uText[2];               // two titles can be on screen: x, y, w, h (px, y down)
uniform vec3 uRow[2];                // where each one sits in the title texture: top, height, strength
uniform sampler2D uTitle;

// Studio: pale wall, deep corner, one big window, one strip and a warm reflector
vec3 wall(vec2 px) {
  vec2 u = px / uRes; float d = distance(u * vec2(1.25, 1.), vec2(uAt.x / uRes.x * 1.25, uAt.y / uRes.y));
  float n = fract(sin(dot(px, vec2(12.9898, 78.233))) * 43758.5453);
  return mix(uDeep, uPale, smoothstep(-.12, .98, d)) + (n - .5) * .009;
}
vec3 studio(vec3 d) {
  vec3 c = mix(uDeep, uPale, smoothstep(-.9, .9, d.y));
  float w = smoothstep(.34, .26, abs(d.x + .46)) * smoothstep(.3, .22, abs(d.y - .55)) * step(0., d.z + .55);
  float s = smoothstep(.09, .04, abs(d.x - .78)) * smoothstep(.75, .55, abs(d.y - .05));
  float f = smoothstep(.55, 1., -d.y);
  return c + vec3(2.1) * w + vec3(1.25) * s + uWarm * f * .55;
}
// spread: how many page dots this dot covers, so small or squeezed letters are read from a smaller copy and stay smooth
vec3 behind(vec2 px, float spread) {
  vec3 c = wall(px);
  vec2 s = (px - uAt) / uSize; float sh = exp(-pow(abs(s.x) * 1.05, 2.) - pow((s.y - 1.36) * 5.2, 2.)) * uShow;
  c = mix(c, c * mix(uGlass, vec3(1.), .3) * .8, sh * .55);
  c += uGlass * exp(-pow((s.x - .22) * 2.4, 2.) - pow((s.y - 1.35) * 9., 2.)) * .22 * uShow;     // light that came through
  for (int i = 0; i < 2; i++) {
    vec2 t = (px - uText[i].xy) / uText[i].zw;
    if (uRow[i].z > 0. && t.x > 0. && t.x < 1. && t.y > 0. && t.y < 1.) c = mix(c, uInk, textureLod(uTitle, vec2(t.x, uRow[i].x + t.y * uRow[i].y), log2(spread * float(textureSize(uTitle, 0).x) / uText[i].z) - .35).r * uRow[i].z);
  }
  return c;
}

`;
const WALL = COMMON + `
void main() { o = vec4(behind(vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y), 1.), 1.); }`;
// Lays the sheet with the glass over the page
const LAY = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uSheet; uniform vec3 uFrom;
void main() { o = textureLod(uSheet, (gl_FragCoord.xy - uFrom.xy) * uFrom.z, 0.); }`;

const GLASS = COMMON + `
uniform vec3 uView;                  // where this sheet lies on the page, and how many page dots one of its dots covers
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float box(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r; }
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }

// 0 ring: a rounded band that twists once on its way round
float ring(vec3 p) {
  float a = atan(p.y, p.x); vec2 q = vec2(length(p.xy) - .74, p.z); q *= rot(a);
  vec2 d = abs(q) - vec2(.27, .085) + .08; return (length(max(d, 0.)) + min(max(d.x, d.y), 0.) - .08) * .72;
}
// 1 play: a soft triangle with real thickness
float tri(vec2 p, vec2 a, vec2 b, vec2 c) {
  vec2 e0 = b - a, e1 = c - b, e2 = a - c, v0 = p - a, v1 = p - b, v2 = p - c;
  vec2 q0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0., 1.), q1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0., 1.), q2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0., 1.);
  float s = sign(e0.x * e2.y - e0.y * e2.x);
  vec2 d = min(min(vec2(dot(q0, q0), s * (v0.x * e0.y - v0.y * e0.x)), vec2(dot(q1, q1), s * (v1.x * e1.y - v1.y * e1.x))), vec2(dot(q2, q2), s * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}
float play(vec3 p) {
  float t = tri(p.xy, vec2(-.46, .6), vec2(-.46, -.6), vec2(.62, 0.)) - .1;
  vec2 w = vec2(t, abs(p.z) - .2); return min(max(w.x, w.y), 0.) + length(max(w, 0.)) - .16;
}
// 2 sound: five bars that move
float bar(vec3 p, int i) { p.x -= (float(i) - 2.) * .4; float h = uBars[i]; p.y -= clamp(p.y, -h, h); return length(p) - .165; }
float sound(vec3 p) { int i = int(clamp(floor(p.x / .4 + 2.), 0., 3.)); return min(bar(p, i), bar(p, i + 1)); }
// 3 pictures: three sheets, one behind the other
float sheets(vec3 p) {
  float d = 9.;
  for (int i = 0; i < 3; i++) { float f = float(i) - 1.; vec3 q = p - vec3(f * .3, f * -.2, f * .36); q.xy *= rot(f * -.13); d = min(d, box(q, vec3(.62, .62, .062), .06)); }
  return d;
}
float slab(float d, float z, float h, float r) { vec2 w = vec2(d + r, abs(z) - h + r); return min(max(w.x, w.y), 0.) + length(max(w, 0.)) - r; }
float seg(vec2 p, vec2 a, vec2 b) { vec2 v = p - a, e = b - a; return length(v - e * clamp(dot(v, e) / dot(e, e), 0., 1.)); }
// 4 cat
float cat(vec3 p) {
  float d = (length((p + vec3(0., .12, 0.)) / vec3(.86, .72, .52)) - 1.) * .5;
  return smin(d, slab(tri(vec2(abs(p.x), p.y), vec2(.2, .4), vec2(.72, .16), vec2(.63, .82)) - .07, p.z, .2, .15), .16);
}
// 5 plus
float plus(vec3 p) { p.xy *= rot(.2); float d = smin(seg(p.xy, vec2(-.6, 0.), vec2(.6, 0.)), seg(p.xy, vec2(0., -.6), vec2(0., .6)), .16) - .27; return slab(d, p.z, .29, .17); }
// 6 padlock, with a keyhole you can see through
float lock(vec3 p) {
  float b = box(p - vec3(0., -.3, 0.), vec3(.66, .52, .27), .16);
  vec3 q = p - vec3(0., .2, 0.); q.y -= clamp(q.y, 0., .26); float s = p.y > .2 ? length(vec2(length(q.xy) - .4, q.z)) - .115 : 9.;
  float h = smin(length(p.xy - vec2(0., -.2)) - .115, seg(p.xy, vec2(0., -.24), vec2(0., -.46)) - .05, .06);
  return smax(smin(b, s, .05), -h, .09);
}
// 7 download arrow
float arrow(vec3 p) {
  vec2 q = vec2(abs(p.x), p.y); float d = smin(seg(q, vec2(0., -.72), vec2(.56, -.16)), seg(p.xy, vec2(0., .74), vec2(0., -.66)), .1) - .2;
  return slab(d, p.z, .23, .14);
}
// 8 two notes under one beam
float note(vec3 p) {
  vec2 q = p.xy, a = (q - vec2(-.6, -.62)) * rot(.35), b = (q - vec2(.4, -.44)) * rot(.35);
  float d = (min(length(a / vec2(.3, .22)), length(b / vec2(.3, .22))) - 1.) * .22;
  d = smin(d, min(seg(q, vec2(-.36, -.6), vec2(-.36, .6)), seg(q, vec2(.64, -.42), vec2(.64, .78))) - .085, .1);
  return slab(smin(d, seg(q, vec2(-.34, .56), vec2(.62, .74)) - .16, .08), p.z, .24, .13) * .9;
}
float shape(int i, vec3 p) {
  if (i == 0) return ring(p); if (i == 1) return play(p); if (i == 2) return sound(p); if (i == 3) return sheets(p);
  if (i == 4) return cat(p); if (i == 5) return plus(p); if (i == 6) return lock(p); if (i == 7) return arrow(p); return note(p);
}
float map(vec3 p) {
  float a = shape(uA, p); if (uMix <= .001) return a;
  float b = shape(uB, p), m = uMix, w = sin(m * 3.14159);
  // In between it is liquid: both forms melt into a soft drop before the next one sets.
  float drop = length(p) - .74 - .05 * sin(p.x * 5. + uTime * 2.) * sin(p.y * 4. - uTime);
  return mix(mix(a, b, smoothstep(.15, .85, m)), drop, w * .62) * .82;
}
vec3 nrm(vec3 p) {                    // a loop the compiler cannot unroll, so map() is only built in once
  vec3 n = vec3(0.);
  for (int i = min(uA, 0); i < 4; i++) { vec3 e = .5773 * (2. * vec3(((i + 3) >> 1) & 1, (i >> 1) & 1, i & 1) - 1.); n += e * map(p + e * .002); }
  return normalize(n);
}

void main() {
  vec2 px = gl_FragCoord.xy * uView.z + uView.xy; px.y = uRes.y - px.y;
  float g = 1. / mix(.55, 1., uShow) / (1. + uPulse * .06);
  vec2 uv = (px - uAt) / uSize * vec2(1., -1.) * g;
  vec3 ro = vec3(0., 0., 5.2), rd = normalize(vec3(uv, 0.) - ro);
  float h = dot(ro, rd), k = h * h - dot(ro, ro) + 1.69;       // the sculpture lives in a ball of radius 1.3
  if (k < 0.) discard;
  float cy = cos(uSpin + uTilt.x), sy = sin(uSpin + uTilt.x), cx = cos(uTilt.y), sx = sin(uTilt.y);
  mat3 M = mat3(cy, 0., -sy, 0., 1., 0., sy, 0., cy) * mat3(1., 0., 0., 0., cx, sx, 0., -sx, cx);
  vec3 O = M * ro, D = M * rd; float t = -h - sqrt(k), end = -h + sqrt(k), d = 0., near = 1e3, px1 = g / uSize * 1.25 * uView.z; bool hit = false;
  for (int i = 0; i < 52; i++) { d = map(O + D * t); near = min(near, d / px1); if (d < .0016) { hit = true; break; } t += d; if (t > end) break; }
  if (!hit && near >= 1.) discard;
  vec3 p = O + D * t, n = nrm(p); float f = pow(1. - clamp(-dot(n, D), 0., 1.), 4.);
  vec3 q = p - n * .016, r = refract(D, n, 1. / 1.42); float s = .03;
  for (int i = 0; i < 22; i++) { float e = -map(q + r * s); if (e < .0025) break; s += max(e, .012); if (s > 2.6) break; }
  vec3 x = q + r * s, m = -nrm(x), T = vec3(0.); mat3 I = transpose(M); vec3 xw = I * x;
  vec3 w1 = I * refract(r, m, 1.4); vec2 z1 = (xw.xy - w1.xy / min(w1.z, -.12) * .95) / g * uSize;
  float spread = clamp(max(length(dFdx(z1)), length(dFdy(z1))), 1., 40.);
  for (int c = 0; c < 3; c++) {                       // red, green and blue leave at slightly different angles
    vec3 e = refract(r, m, 1.38 + .035 * float(c)); bool back = dot(e, e) < .01; if (back) e = reflect(r, m);
    vec3 w = I * e;
    T[c] = (w.z < -.12 && !back) ? behind(uAt + (xw.xy + w.xy / -w.z * .95) * vec2(1., -1.) / g * uSize, spread)[c] : studio(w)[c];
  }
  vec3 W = I * reflect(D, n), nw = I * n, glass = T * exp(-(1. - uGlass) * s * 1.55) + uGlass * .1 * smoothstep(0., 1.4, s);
  vec3 c = mix(glass, studio(W), .05 + .72 * f) + pow(max(dot(W, normalize(vec3(-.5, .72, .5))), 0.), 90.) * .8;
  c += uWarm * pow(1. - abs(nw.z), 3.) * .16;
  if (uFace.x > 0. && n.z > .1) {                     // the cat looks back, and blinks
    vec2 e = vec2(abs(p.x), p.y), s2 = vec2(.078, .115 * uFace.y) * uFace.x; float aa = 1.6 / uSize * g * uView.z;
    float eye = (length((e - vec2(.3, -.08)) / s2) - 1.) * min(s2.x, s2.y), nose = (length((e - vec2(0., -.27)) / vec2(.06, .04) / uFace.x) - 1.) * .04 * uFace.x;
    float shine = length(p.xy - vec2(p.x < 0. ? -.275 : .325, -.035)) - .026 * uFace.x * step(.6, uFace.y);
    c = mix(c, mix(vec3(1.), uInk, smoothstep(-aa, aa, shine)), 1. - smoothstep(-aa, aa, min(eye, nose)));
  }
  c = c / (1. + max(max(c.r, max(c.g, c.b)) - 1., 0.) * .55);
  float cover = (hit ? 1. : clamp(1. - near, 0., 1.)) * smoothstep(0., .35, uShow);
  o = vec4(c * cover, cover);
}`;

const NAMES = ["uRes", "uAt", "uTilt", "uSize", "uTime", "uMix", "uSpin", "uShow", "uPulse", "uBars", "uA", "uB", "uFace", "uPale", "uDeep", "uGlass", "uInk", "uWarm", "uText", "uRow", "uTitle", "uView"];

export function createGlass(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance", failIfMajorPerformanceCaveat: true });
  if (!gl) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const make = (frag) => {
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(prog, s); }
    gl.bindAttribLocation(prog, 0, "p"); gl.linkProgram(prog);
    return prog;
  };
  // Building the sculpture takes the driver a few seconds the first time. Both start here, but only the wall is waited
  // for, so the page and its words are there straight away and the glass follows when it is done.
  const aside = gl.getExtension("KHR_parallel_shader_compile"), built = [WALL, GLASS].map(make), programs = [];
  const finish = (n) => {
    const prog = built[n];
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl.getAttachedShaders(prog).forEach((s) => console.error(gl.getShaderInfoLog(s))); return false; }
    programs[n] = { prog, u: Object.fromEntries(NAMES.map((name) => [name, gl.getUniformLocation(prog, name)])) };
    return true;
  };
  const lay = make(LAY);
  if (!finish(0) || !gl.getProgramParameter(lay, gl.LINK_STATUS)) return null;
  let sheet = 0, stale = false;
  const paper = gl.createTexture(), frame = gl.createFramebuffer();
  const cut = (n) => {                                   // the sheet, made larger when it is too small
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    if (n <= sheet) return;
    sheet = Math.ceil(n * 1.1);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, paper);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sheet, sheet, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, paper, 0);
    gl.activeTexture(gl.TEXTURE0);
  };
  const over = (x, y, side) => { gl.enable(gl.SCISSOR_TEST); gl.enable(gl.BLEND); gl.scissor(x, y, side, side); };
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.clearColor(0, 0, 0, 0);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  return {
    gl,
    // "wait" while the sculpture is being built, then "ready" or "failed"
    state() {
      if (programs[1]) return "ready";
      if (aside && !gl.getProgramParameter(built[1], aside.COMPLETION_STATUS_KHR) && !gl.isContextLost()) return "wait";
      return finish(1) ? "ready" : "failed";
    },
    titles(w, h) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null); },
    row(y, source) { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, gl.RED, gl.UNSIGNED_BYTE, source); stale = true; },
    draw(s) {
      const W = canvas.width, H = canvas.height, r = s.size * 1.45, x = Math.floor(s.at[0] - r), y = Math.floor(H - s.at[1] - r), side = Math.ceil(r * 2);
      const n = s.fine < 1 ? Math.ceil(side * s.fine) : 0;                // the glass on a coarser sheet of its own, 0: straight onto the page
      if (stale) { gl.generateMipmap(gl.TEXTURE_2D); stale = false; }
      gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND);
      programs.forEach(({ prog, u }, i) => {
        gl.useProgram(prog);
        gl.uniform2f(u.uRes, W, H);
        gl.uniform2fv(u.uAt, s.at); gl.uniform1f(u.uSize, s.size); gl.uniform1f(u.uShow, s.show);
        gl.uniform3fv(u.uPale, s.pale); gl.uniform3fv(u.uDeep, s.deep); gl.uniform3fv(u.uGlass, s.glass); gl.uniform3fv(u.uInk, s.ink);
        gl.uniform4fv(u.uText, s.text); gl.uniform3fv(u.uRow, s.row); gl.uniform1i(u.uTitle, 0);
        if (i) {
          gl.uniform2fv(u.uTilt, s.tilt); gl.uniform1f(u.uTime, s.time); gl.uniform1i(u.uA, s.a); gl.uniform1i(u.uB, s.b); gl.uniform1f(u.uMix, s.mix); gl.uniform2fv(u.uFace, s.face);
          gl.uniform1f(u.uSpin, s.spin); gl.uniform1f(u.uPulse, s.pulse); gl.uniform1fv(u.uBars, s.bars); gl.uniform3fv(u.uWarm, s.warm);
          gl.uniform3f(u.uView, n ? x : 0, n ? y : 0, n ? side / n : 1);
          if (n) { cut(n); gl.viewport(0, 0, n, n); gl.clear(gl.COLOR_BUFFER_BIT); } else over(x, y, side);
        } else gl.viewport(0, 0, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      });
      if (!n || !programs[1]) return;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
      gl.useProgram(lay); gl.uniform1i(gl.getUniformLocation(lay, "uSheet"), 1); gl.uniform3f(gl.getUniformLocation(lay, "uFrom"), x, y, n / side / sheet);
      over(x, y, side); gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
