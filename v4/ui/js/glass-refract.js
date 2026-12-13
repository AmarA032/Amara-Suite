/**
 * Amara Suite v4.0 — Real-Time WebGL2 Optical Glass Refraction Engine
 * Mounts an in-element WebGL2 optical glass slab canvas inside every file drop box
 * (Home `.glass-stage` + all tool `.drop-zone.is-glass-drop`) so it stays 1:1 locked
 * with scrolling (0px lag) while delivering:
 *  - True 3D rounded-rectangle bevel normals along left, right, top & bottom edges
 *  - 6-wavelength chromatic dispersion & Snell refraction sampling the live backdrop
 *    (real Moon / Earth NASA photos, live Ufuk horizon arc, or theme studio lighting)
 *  - Inertial mouse-tracking front Fresnel specular & deep rear-surface parallax reflection
 *  - Hover & drag-over optical bloom, zero idle work when animations are off or tab hidden
 */
import { state } from "./core.js";

const VS_SRC = `#version 300 es
in vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FS_SRC = `#version 300 es
precision highp float;

uniform vec2 u_size;        // canvas physical px (w, h)
uniform vec2 u_win;         // viewport CSS px (W, H)
uniform vec4 u_rect;        // element CSS rect (left, top, width, height)
uniform float u_dpr;
uniform float u_radius;     // corner radius in physical px
uniform float u_time;
uniform vec2 u_mouse;       // smoothed pointer in local physical px (origin bottom-left)
uniform float u_mouseNear;  // 0..1 proximity / hover energy
uniform float u_hover;      // 0..1 inside element
uniform float u_drag;       // 0..1 drag-over boost
uniform int u_mode;         // 0=theme studio, 1=celestial photo, 2=ufuk horizon
uniform float u_isLight;    // 0=dark, 1=light theme
uniform float u_live;       // 1=animated, 0=calm/static
uniform vec3 u_accent;
uniform vec3 u_bg;
uniform vec3 u_glow1;
uniform vec3 u_glow2;
uniform sampler2D u_bgTex;
uniform vec2 u_imgSize;     // celestial image natural (w, h)
uniform float u_imgFlip;    // 1.0 when RTL flipped Earth
// Ufuk live analytical horizon state (CSS px)
uniform vec4 u_ufukGeo;     // (cx, cy, r, shape)
uniform vec4 u_ufukDyn;     // (theta, heat, boost, audio)

out vec4 fragColor;

const float PI = 3.14159265;

float ss(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float adiff(float a, float b) {
  return mod(a - b + PI, 2.0 * PI) - PI;
}

float smax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 0.0001);
  return max(a, b) + h * h * k * 0.25;
}

float sdSmoothBox(vec2 rel, vec2 halfSize, float rad, float k) {
  vec2 q = abs(rel) - (halfSize - vec2(rad));
  float outD = length(max(q, vec2(0.0)));
  float inD = min(smax(q.x, q.y, k), 0.0);
  return outD + inD - rad;
}

float waveY(float x) {
  float u = x / max(1.0, u_win.x);
  float H = u_win.y;
  return H - (0.66 * H + 0.040 * H * sin(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * sin(6.2831853 * 2.2 * u + 2.4));
}

float waveSlope(float x) {
  float u = x / max(1.0, u_win.x);
  float H = u_win.y;
  float k = 6.2831853 / max(1.0, u_win.x);
  return -(0.040 * H * k * 1.05 * cos(6.2831853 * 1.05 * u + 0.9) + 0.026 * H * k * 2.2 * cos(6.2831853 * 2.2 * u + 2.4));
}

// Convert local fragment coord (bottom-left physical px) -> viewport CSS coord (top-left origin)
vec2 toScreenCss(vec2 localPx) {
  vec2 locCss = localPx / u_dpr;
  return vec2(u_rect.x + locCss.x, u_rect.y + (u_rect.w - locCss.y));
}

// Sample real object-fit:cover background photo (Moon / Earth) at CSS screen point
vec3 sampleCelestial(vec2 sc) {
  vec2 vw = max(u_win, vec2(1.0));
  vec2 img = max(u_imgSize, vec2(1.0));
  float sRatio = vw.x / vw.y;
  float iRatio = img.x / img.y;
  vec2 uv = sc / vw;
  if (iRatio > sRatio) {
    float scale = sRatio / iRatio;
    uv.x = (uv.x - 0.5) * scale + 0.5;
  } else {
    float scale = iRatio / sRatio;
    uv.y = (uv.y - 0.5) * scale + 0.5;
  }
  if (u_imgFlip > 0.5) uv.x = 1.0 - uv.x;
  return texture(u_bgTex, clamp(uv, 0.002, 0.998)).rgb * 0.68;
}

// Sample Ufuk horizon light field analytically at CSS screen point
vec3 sampleUfuk(vec2 sc) {
  vec2 p = vec2(sc.x, u_win.y - sc.y); // bottom-left CSS px matching ufuk-gl
  float d, s;
  if (u_ufukGeo.w > 0.5) {
    float sl = waveSlope(p.x);
    d = (p.y - waveY(p.x)) / sqrt(1.0 + sl * sl);
    s = p.x - u_ufukDyn.x;
  } else {
    vec2 c = vec2(u_ufukGeo.x, u_win.y - u_ufukGeo.y);
    vec2 v = p - c;
    float r = max(1.0, u_ufukGeo.z);
    d = length(v) - r;
    s = adiff(atan(v.y, v.x), u_ufukDyn.x) * r;
  }
  float e = clamp((u_ufukDyn.y - 0.30) / 0.55, 0.0, 1.15);
  float lw = 120.0 + 110.0 * e;
  float tmax = (3.0 + 26.0 * pow(e, 1.4)) * (1.0 + 0.3 * u_ufukDyn.z);
  float u2 = (s / lw) * (s / lw);
  float L = exp(-u2);
  float T = tmax * exp(-1.5 * u2) + 18.0 * u_ufukDyn.w;
  float side = ss(-0.9 * lw, 0.1 * lw, s);

  vec3 warm = vec3(1.0, 0.52, 0.16);
  vec3 warmd = vec3(0.85, 0.14, 0.04);
  vec3 cool = vec3(0.30, 0.55, 1.0);
  vec3 coold = vec3(0.07, 0.22, 0.85);
  vec3 tip = mix(cool, warm, side);
  vec3 deep = mix(coold, warmd, side);
  vec3 top = mix(tip * 1.25, vec3(1.0, 0.97, 0.92), ss(0.30, 0.90, L));
  float inside = clamp(0.5 - d, 0.0, 1.0);
  float q = max(-d, 0.0);
  float dp = max(d, 0.0);
  float inner = 1.0 - ss(0.45 * T, 1.3 * T + 1.5, q);
  float dm = ss(0.25 * T, 0.95 * T + 0.5, q);
  float swell = T / (T + 4.0);

  vec3 add = mix(top, deep, dm) * (2.5 * exp(-0.35 * u2) * (1.0 - ss(5.76, 10.24, u2)) * inner * inside)
           + deep * (L * swell * inside * (0.55 * exp(-q / (1.4 * T + 5.0)) + 0.12 * exp(-q / (2.0 * T + 20.0))))
           + (cool * 0.6 + tip * 0.4) * (0.55 * sqrt(L) * exp(-dp / 1.8) * (1.0 - inside))
           + top * (0.34 * L * swell * (exp(-dp / (2.8 + 0.28 * T)) + 0.42 * exp(-dp / (9.0 + 0.9 * T))) * (1.0 - inside))
           + (vec3(0.16) + (tip * 0.65 + vec3(0.35)) * (0.9 * exp(-u2 / 6.76))) * exp(-(d / 1.05) * (d / 1.05));
  return vec3(1.0) - exp(-add * 1.15);
}

// Sample studio theme ambient field for Standard Dark / Light / UwU themes
vec3 sampleStudio(vec2 sc) {
  vec2 uv = sc / max(u_win, vec2(1.0));
  vec3 c = u_bg;
  float g1 = exp(-dot((uv - vec2(0.24, 0.18)) * vec2(1.5, 1.7), (uv - vec2(0.24, 0.18)) * vec2(1.5, 1.7)));
  float g2 = exp(-dot((uv - vec2(0.84, 0.78)) * vec2(1.6, 1.8), (uv - vec2(0.84, 0.78)) * vec2(1.6, 1.8)));
  c += u_glow1 * (g1 * (u_isLight > 0.5 ? 0.55 : 0.48));
  c += u_glow2 * (g2 * (u_isLight > 0.5 ? 0.48 : 0.42));
  // Subtle overhead studio softbox band so curved glass edges always catch real light
  float by = (uv.y - 0.14) * 3.6;
  float bx = (uv.x - 0.85) * 3.2;
  float band = exp(-(by * by)) * 0.16 + exp(-(bx * bx)) * 0.10;
  c += mix(vec3(0.76, 0.85, 0.98), vec3(1.0, 0.99, 0.97), u_isLight) * band;
  return c;
}

vec3 sampleBackdrop(vec2 localPx) {
  vec2 sc = toScreenCss(localPx);
  if (u_mode == 1) return sampleCelestial(sc);
  if (u_mode == 2) return sampleUfuk(sc);
  return sampleStudio(sc);
}

void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 halfSize = u_size * 0.5;
  vec2 rel = p - halfSize;
  float rad = min(u_radius, min(halfSize.x, halfSize.y) - 1.0);
  vec2 q = abs(rel) - (halfSize - vec2(rad));
  float sd = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - rad;

  // Anti-aliased inside mask of the rounded glass slab
  float mask = clamp(0.5 - sd, 0.0, 1.0);
  if (mask <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }

  float dIn = max(0.0, -sd);

  // C1-continuous smooth bevel distance & gradient (completely eliminates 45-degree corner miter seams!)
  float smoothK = 26.0 * u_dpr;
  float sdS = sdSmoothBox(rel, halfSize, rad, smoothK);
  float dSmooth = max(0.0, -sdS);
  float eps = 1.25 * u_dpr;
  vec2 gradS = vec2(
    sdSmoothBox(rel + vec2(eps, 0.0), halfSize, rad, smoothK) - sdSmoothBox(rel - vec2(eps, 0.0), halfSize, rad, smoothK),
    sdSmoothBox(rel + vec2(0.0, eps), halfSize, rad, smoothK) - sdSmoothBox(rel - vec2(0.0, eps), halfSize, rad, smoothK)
  );
  vec2 n2 = length(gradS) > 1e-4 ? normalize(gradS) : vec2(0.0, 1.0);

  // Side-edge emphasis: slightly richer bevel thickness on left & right walls (now 100% smooth around corners!)
  float sideWeight = n2.x * n2.x;
  float bevelPx = mix(28.0, 38.0, sideWeight) * u_dpr;
  float tBevel = clamp(1.0 - dSmooth / bevelPx, 0.0, 1.0); // 1 at outer rim, 0 in flat interior
  float bevelCurve = pow(tBevel, 1.55);

  // Smooth 3D surface normal of curved glass bevel (quarter-cylinder lens edge)
  float slope = bevelCurve * 1.45;
  vec3 N = normalize(vec3(n2 * slope, 1.0));
  vec3 V = vec3(0.0, 0.0, 1.0);
  float fresnel = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.4);

  // Smooth mouse light vector & proximity
  vec2 mRel = u_mouse - p;
  float prox = exp(-dot(mRel, mRel) / pow(260.0 * u_dpr, 2.0)) * u_mouseNear;
  float edgeProx = exp(-dot(mRel, mRel) / pow(195.0 * u_dpr, 2.0)) * u_mouseNear;

  // Continuous smooth micro-undulation along the thick crystal rim (no corner phase jump)
  vec2 tg = vec2(-n2.y, n2.x);
  float along = (rel.x + rel.y) / u_dpr;
  float microWave = (0.28 * sin(along * 0.020 + u_time * 0.55) + 0.16 * sin((rel.x - rel.y) / u_dpr * 0.042 - u_time * 0.72 + 1.4)) * u_live;
  float wob = 1.0 + microWave * 0.32 + 0.55 * edgeProx + 0.45 * u_drag;

  // ------------------------------------------------------------------------
  // 1) 6-WAVELENGTH SNELL OPTICAL REFRACTION & CHROMATIC DISPERSION ON BEVEL
  // ------------------------------------------------------------------------
  vec3 refrCol = vec3(0.0);
  vec3 wSum = vec3(0.0);
  float refrStrength = (26.0 + 18.0 * sideWeight) * u_dpr * bevelCurve * wob;
  vec2 turb = (tg * sin(along * 0.028 + u_time * 0.65 + dSmooth * 0.04) + n2 * cos(along * 0.022 - u_time * 0.45))
            * ((4.2 * u_live + 5.6 * edgeProx) * u_dpr * pow(tBevel, 0.85));

  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float lam = -1.0 + 2.0 * fi / 5.0; // -1 (warm red) .. +1 (cool violet-blue)
    float disp = 1.0 + 0.24 * lam;
    vec2 samplePos = p + (n2 * refrStrength + turb) * disp;
    vec3 sc = sampleBackdrop(samplePos);
    vec3 wv = vec3(
      clamp(-lam * 1.25 + 0.18, 0.0, 1.0),
      clamp(1.0 - abs(lam) * 1.32, 0.0, 1.0),
      clamp(lam * 1.25 + 0.18, 0.0, 1.0)
    );
    refrCol += sc * wv;
    wSum += wv;
  }
  refrCol /= max(wSum, vec3(0.001));

  // Interior subtle glass tint + optical thickness body
  vec3 baseGlass = u_isLight > 0.5
    ? mix(vec3(0.985, 0.992, 1.0), vec3(0.84, 0.90, 0.97), bevelCurve * 0.82)
    : mix(vec3(0.055, 0.072, 0.10), vec3(0.14, 0.185, 0.255), bevelCurve * 0.72);

  // Blend real refracted light strongly into the thick left/right/top/bottom bevels
  float bevelRefrMix = clamp(bevelCurve * 1.4, 0.0, 1.0);
  vec3 col = mix(baseGlass, refrCol * (u_isLight > 0.5 ? 0.96 : 1.38) + baseGlass * (u_isLight > 0.5 ? 0.18 : 0.24), bevelRefrMix);

  // ------------------------------------------------------------------------
  // 2) CHROMATIC EDGE CAUSTICS (LEFT/RIGHT/TOP/BOTTOM PRISMATIC CRYSTAL RIM)
  // ------------------------------------------------------------------------
  float dl = dIn / u_dpr;
  float faceMouse = clamp(dot(n2, normalize(mRel + vec2(0.001))) * 0.5 + 0.5, 0.0, 1.0);
  // Natural studio directional catch (upper-left & rich left/right optical side walls) + cursor light
  float studioCatch = clamp(dot(n2, normalize(vec2(-0.62, 0.78))) * 0.5 + 0.5, 0.0, 1.0);
  float sideCatch = sideWeight * (0.58 + 0.42 * abs(sin(rel.y / max(1.0, halfSize.y) * 1.35 + u_time * 0.25 * u_live)));
  float edgeEnergy = (0.20 + 0.28 * studioCatch + 0.42 * sideCatch)
                   + edgeProx * (0.68 + 1.02 * faceMouse)
                   + u_drag * 0.58;

  // Crisp silvery-white outer crystal rim + delicate internal prism caustic inside thick side bevels
  float dlSmooth = dSmooth / u_dpr;
  vec3 lamOff = vec3(-0.95, 0.0, 0.95);
  vec3 a1 = (vec3(dl) - (vec3(1.0) + 0.18 * lamOff)) / 0.85;
  vec3 a2 = (vec3(dlSmooth) - (vec3(8.5) + 1.9 * lamOff)) / 3.4;
  vec3 cRing1 = exp(-(a1 * a1));
  vec3 cRing2 = exp(-(a2 * a2));
  vec3 prismTint = u_isLight > 0.5 ? vec3(0.56, 0.72, 0.94) : vec3(0.95, 0.975, 1.0);

  if (u_isLight > 0.5) {
    // On Porcelain Light: cool refractive bevel depth + crisp bright specular edge
    col -= vec3(0.11, 0.08, 0.04) * (bevelCurve * (0.55 + 0.45 * sideWeight));
    col += cRing1 * (edgeEnergy * 0.48) * vec3(1.0, 1.0, 1.0);
    col += cRing2 * (edgeEnergy * (0.24 + 0.34 * sideWeight) * 0.34) * prismTint;
  } else {
    col += cRing1 * (edgeEnergy * 0.64) * prismTint;
    col += cRing2 * (edgeEnergy * (0.24 + 0.36 * sideWeight) * 0.46) * vec3(0.92, 0.96, 1.0);
  }

  // ------------------------------------------------------------------------
  // 3) FRONT FRESNEL SPECULAR + DEEP REAR-SURFACE PARALLAX REFLECTION ("ARKADA YANSIMA")
  // ------------------------------------------------------------------------
  // Virtual light above cursor (front pane reflection)
  vec3 Lfront = normalize(vec3(mRel / max(1.0, u_dpr), 175.0));
  vec3 Hfront = normalize(Lfront + V);
  float frontSpec = pow(max(dot(N, Hfront), 0.0), 38.0) * (0.48 + 1.05 * bevelCurve) * u_mouseNear;

  // Rear-plane parallax internal reflection:
  // Cursor offset relative to box center shifts the deep interior reflection OPPOSITE (-0.42x)
  // simulating a thick double-sided optical glass plate with internal reflection!
  vec2 mNorm = (u_mouse - halfSize) / max(halfSize, vec2(1.0));
  vec2 backCenter = halfSize - mNorm * halfSize * 0.42;
  vec2 backDelta = (p - backCenter) / vec2(max(1.0, halfSize.x * 0.78), max(1.0, halfSize.y * 0.92));
  float backPool = exp(-dot(backDelta, backDelta) * 2.05) * (0.22 + 0.78 * u_mouseNear);

  // Diagonal glass reflection streak gliding across the rear glass face with mouse parallax
  vec2 pN = rel / max(halfSize, vec2(1.0));
  float diagCoord = pN.x * 0.72 + pN.y * 0.55 + (mNorm.x * 0.45 + mNorm.y * 0.30);
  float d1 = diagCoord * 2.45;
  float d2 = (diagCoord - 0.50) * 5.0;
  float backStreak = exp(-(d1 * d1)) * (0.38 + 0.62 * u_mouseNear);
  float backStreak2 = exp(-(d2 * d2)) * (0.22 + 0.48 * u_mouseNear);

  // Opposite-edge internal total reflection (when mouse moves left, right inner bevel reflects back!)
  vec2 oppMouse = halfSize * 2.0 - u_mouse;
  vec2 oppRel = oppMouse - p;
  float oppProx = exp(-dot(oppRel, oppRel) / pow(220.0 * u_dpr, 2.0)) * u_mouseNear;
  float oppBounce = oppProx * bevelCurve * (0.34 + 0.56 * sideWeight);

  vec3 reflTint = mix(vec3(0.84, 0.92, 1.0), vec3(1.0, 0.985, 0.96), 0.35);
  vec3 warmTint = u_mode == 2 ? vec3(1.0, 0.74, 0.46) : mix(u_accent, vec3(0.86, 0.93, 1.0), 0.65);

  float frontGlow = frontSpec * (u_isLight > 0.5 ? 0.55 : 0.84) + fresnel * (0.14 + 0.26 * prox);
  float backGlow = (backPool * 0.16 + backStreak * 0.095 + backStreak2 * 0.06) * (1.0 + 0.45 * u_hover);

  col += reflTint * frontGlow;
  col += mix(reflTint, warmTint, 0.30) * backGlow * (u_isLight > 0.5 ? 0.55 : 1.05);
  col += mix(vec3(0.76, 0.88, 1.0), warmTint, 0.40) * (oppBounce * (u_isLight > 0.5 ? 0.32 : 0.56));

  // Subtle drag-over accent luminescence along bevel
  col += u_accent * (u_drag * (0.28 * bevelCurve + 0.06));

  // Clean glass opacity: crystalline translucent center + richer refractive beveled walls
  float centerAlpha = u_isLight > 0.5
    ? mix(0.46, 0.56, u_hover * 0.6 + u_drag * 0.4)
    : mix(0.20, 0.30, u_hover * 0.5 + u_drag * 0.5);
  float bevelAlpha = u_isLight > 0.5
    ? mix(0.82, 0.94, clamp(edgeProx + u_drag, 0.0, 1.0))
    : mix(0.68, 0.90, clamp(edgeProx * 0.8 + u_drag * 0.8, 0.0, 1.0));
  float alpha = mix(centerAlpha, bevelAlpha, clamp(bevelCurve * 1.18 + fresnel * 0.45 + backGlow * 1.35, 0.0, 1.0));
  alpha = clamp(alpha + cRing1.g * 0.30, 0.0, 0.96) * mask;

  fragColor = vec4(clamp(col, 0.0, 1.4), alpha);
}
`;

function parseCssColor(raw, fallback = [0.95, 0.95, 0.97]) {
  const s = String(raw || "").trim();
  if (!s || s === "transparent") return fallback;
  const rm = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rm) return [Number(rm[1]) / 255, Number(rm[2]) / 255, Number(rm[3]) / 255];
  const h = s.replace("#", "");
  if (h.length === 3) {
    return [parseInt(h[0] + h[0], 16) / 255, parseInt(h[1] + h[1], 16) / 255, parseInt(h[2] + h[2], 16) / 255];
  }
  if (h.length >= 6) {
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  return fallback;
}

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn("glass-refract shader:", gl.getShaderInfoLog(sh));
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

const instances = new Set();
let rafId = 0;
let lastTs = 0;
let ufukRef = null;
let pointerX = -9999;
let pointerY = -9999;
let pointerSeen = false;
let globalBound = false;

// Shared cached NASA Earth/Moon HTMLImageElements so textures load once
const texImgCache = {
  moon: { src: "assets/themes/moon.webp", img: null, ready: false },
  earth: { src: "assets/themes/earth.webp", img: null, ready: false },
};

function ensureCelestialImg(kind) {
  const entry = texImgCache[kind];
  if (!entry) return null;
  if (!entry.img) {
    const im = new Image();
    im.decoding = "async";
    im.onload = () => {
      entry.ready = true;
      for (const inst of instances) inst.dirtyTex = true;
      requestStaticRedraw();
    };
    im.src = entry.src;
    entry.img = im;
  }
  return entry;
}

function bindGlobalPointer() {
  if (globalBound) return;
  globalBound = true;
  window.addEventListener(
    "pointermove",
    (e) => {
      pointerX = e.clientX;
      pointerY = e.clientY;
      pointerSeen = true;
      if (state.settings.animations === false) requestStaticRedraw();
    },
    { passive: true }
  );
  window.addEventListener(
    "pointerleave",
    () => {
      pointerSeen = false;
    },
    { passive: true }
  );
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && instances.size > 0) startLoop();
  });
}

function readThemeState() {
  const cs = getComputedStyle(document.documentElement);
  const g = (v, fb) => (cs.getPropertyValue(v) || "").trim() || fb;
  const b = document.body;
  const isLight = b.classList.contains("theme-light") ? 1.0 : 0.0;
  const isMoon = b.classList.contains("celestial-moon");
  const isEarth = b.classList.contains("celestial-earth");
  const isUfuk = b.classList.contains("ufuk-on");
  const mode = isMoon || isEarth ? 1 : isUfuk ? 2 : 0;
  const celestialKind = isMoon ? "moon" : isEarth ? "earth" : "";
  return {
    mode,
    celestialKind,
    isLight,
    rtl: document.documentElement.dir === "rtl",
    bg: parseCssColor(g("--bg", "#000000"), [0, 0, 0]),
    accent: parseCssColor(g("--accent", "#f5f5f7"), [0.95, 0.95, 0.97]),
    glow1: parseCssColor(g("--glow-1", "transparent"), [0.22, 0.34, 0.56]),
    glow2: parseCssColor(g("--glow-2", "transparent"), [0.36, 0.24, 0.48]),
  };
}

class GlassSlab {
  constructor(host) {
    this.host = host;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "glass-refract-cv";
    this.canvas.setAttribute("aria-hidden", "true");
    host.prepend(this.canvas);

    this.gl = this.canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: "low-power",
    });

    this.mx = 0;
    this.my = 0;
    this.mouseNear = 0;
    this.hover = 0;
    this.drag = 0;
    this.time = Math.random() * 10;
    this.dirtyTex = true;
    this.texKind = "";
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.theme = readThemeState();

    if (this.gl) {
      this._initGl();
    } else {
      this.canvas.remove();
    }
  }

  _initGl() {
    const gl = this.gl;
    const vs = compileShader(gl, gl.VERTEX_SHADER, VS_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FS_SRC);
    if (!vs || !fs) {
      this.gl = null;
      this.canvas.remove();
      return;
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("glass-refract link:", gl.getProgramInfoLog(prog));
      this.gl = null;
      this.canvas.remove();
      return;
    }
    this.prog = prog;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;
    this.buf = buf;

    // 1x1 dark fallback texture
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.tex = tex;
    this.imgW = 1;
    this.imgH = 1;

    const names = [
      "u_size", "u_win", "u_rect", "u_dpr", "u_radius", "u_time",
      "u_mouse", "u_mouseNear", "u_hover", "u_drag", "u_mode",
      "u_isLight", "u_live", "u_accent", "u_bg", "u_glow1", "u_glow2",
      "u_bgTex", "u_imgSize", "u_imgFlip", "u_ufukGeo", "u_ufukDyn",
    ];
    this.u = {};
    for (const n of names) this.u[n] = gl.getUniformLocation(prog, n);
  }

  _syncTexture() {
    if (!this.gl || this.theme.mode !== 1) return;
    const kind = this.theme.celestialKind;
    if (!kind) return;
    const entry = ensureCelestialImg(kind);
    if (!entry?.ready || (!this.dirtyTex && this.texKind === kind)) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, entry.img);
    this.imgW = entry.img.naturalWidth || 1920;
    this.imgH = entry.img.naturalHeight || 1080;
    this.texKind = kind;
    this.dirtyTex = false;
  }

  render(dt) {
    if (!this.gl || !this.host.isConnected) return;
    const rect = this.host.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pw = Math.max(1, Math.round(rect.width * dpr));
    const ph = Math.max(1, Math.round(rect.height * dpr));
    if (this.w !== pw || this.h !== ph || this.dpr !== dpr) {
      this.w = pw;
      this.h = ph;
      this.dpr = dpr;
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.mx = pw * 0.5;
      this.my = ph * 0.62;
    }

    this._syncTexture();

    const animOn = state.settings.animations !== false;
    const calm = Boolean(state.settings.calm);
    const live = animOn ? (calm ? 0.35 : 1.0) : 0.0;
    this.time += dt * (calm ? 0.45 : 1.0);

    const isDrag = this.host.classList.contains("is-drag") ? 1 : 0;
    const inside =
      pointerSeen &&
      pointerX >= rect.left &&
      pointerX <= rect.right &&
      pointerY >= rect.top &&
      pointerY <= rect.bottom;

    // Proximity falls off smoothly outside the box up to 240px away
    const cx = Math.max(rect.left, Math.min(rect.right, pointerX));
    const cy = Math.max(rect.top, Math.min(rect.bottom, pointerY));
    const distOut = pointerSeen ? Math.hypot(pointerX - cx, pointerY - cy) : 9999;
    const targetNear = pointerSeen ? Math.max(0, 1 - distOut / 240) : 0;
    const targetHover = inside ? 1 : 0;

    const tmx = pointerSeen ? (pointerX - rect.left) * dpr : pw * 0.32;
    const tmy = pointerSeen ? (rect.height - (pointerY - rect.top)) * dpr : ph * 0.72;
    const k = animOn ? 1 - Math.exp(-dt * 10.5) : 1.0;

    this.mx += (tmx - this.mx) * k;
    this.my += (tmy - this.my) * k;
    this.mouseNear += (targetNear - this.mouseNear) * (animOn ? 1 - Math.exp(-dt * 7.5) : 1.0);
    this.hover += (targetHover - this.hover) * (animOn ? 1 - Math.exp(-dt * 8.0) : 1.0);
    this.drag += (isDrag - this.drag) * (animOn ? 1 - Math.exp(-dt * 12.0) : 1.0);

    const radiusCss = this.host.classList.contains("glass-stage") ? 16 : 14;
    const th = this.theme;
    const uf = th.mode === 2 && ufukRef?.getOpticalState ? ufukRef.getOpticalState() : null;

    const gl = this.gl;
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(this.u.u_bgTex, 0);

    gl.uniform2f(this.u.u_size, pw, ph);
    gl.uniform2f(this.u.u_win, Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
    gl.uniform4f(this.u.u_rect, rect.left, rect.top, rect.width, rect.height);
    gl.uniform1f(this.u.u_dpr, dpr);
    gl.uniform1f(this.u.u_radius, radiusCss * dpr);
    gl.uniform1f(this.u.u_time, this.time);
    gl.uniform2f(this.u.u_mouse, this.mx, this.my);
    gl.uniform1f(this.u.u_mouseNear, this.mouseNear);
    gl.uniform1f(this.u.u_hover, this.hover);
    gl.uniform1f(this.u.u_drag, this.drag);
    gl.uniform1i(this.u.u_mode, th.mode);
    gl.uniform1f(this.u.u_isLight, th.isLight);
    gl.uniform1f(this.u.u_live, live);
    gl.uniform3f(this.u.u_accent, th.accent[0], th.accent[1], th.accent[2]);
    gl.uniform3f(this.u.u_bg, th.bg[0], th.bg[1], th.bg[2]);
    gl.uniform3f(this.u.u_glow1, th.glow1[0], th.glow1[1], th.glow1[2]);
    gl.uniform3f(this.u.u_glow2, th.glow2[0], th.glow2[1], th.glow2[2]);
    gl.uniform2f(this.u.u_imgSize, this.imgW, this.imgH);
    gl.uniform1f(this.u.u_imgFlip, th.celestialKind === "earth" && th.rtl ? 1.0 : 0.0);
    if (uf) {
      gl.uniform4f(this.u.u_ufukGeo, uf.cx, uf.cy, uf.r, uf.shape);
      gl.uniform4f(this.u.u_ufukDyn, uf.theta, uf.heat, uf.boost, uf.audio);
    } else {
      gl.uniform4f(this.u.u_ufukGeo, window.innerWidth * 0.6, window.innerHeight * 1.15, window.innerHeight * 0.6, 0);
      gl.uniform4f(this.u.u_ufukDyn, -1.57, 0.35, 0, 0);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  destroy() {
    if (this.gl) {
      try {
        if (this.tex) this.gl.deleteTexture(this.tex);
        if (this.buf) this.gl.deleteBuffer(this.buf);
        if (this.vao) this.gl.deleteVertexArray(this.vao);
        if (this.prog) this.gl.deleteProgram(this.prog);
        this.gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
      this.gl = null;
    }
    this.canvas?.remove();
  }
}

function tickAll(now) {
  rafId = 0;
  const dt = lastTs ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 0.016;
  lastTs = now;

  for (const inst of Array.from(instances)) {
    if (!inst.host.isConnected) {
      inst.destroy();
      instances.delete(inst);
      continue;
    }
    inst.render(dt);
  }

  if (instances.size > 0 && !document.hidden && state.settings.animations !== false) {
    rafId = requestAnimationFrame(tickAll);
  }
}

function startLoop() {
  if (rafId || instances.size === 0) return;
  lastTs = performance.now();
  rafId = requestAnimationFrame(tickAll);
}

function requestStaticRedraw() {
  for (const inst of instances) {
    if (inst.host.isConnected) inst.render(0.016);
  }
}

export function attachUfukSource(ufukEngine) {
  ufukRef = ufukEngine || null;
}

export function mountGlassDropZones(root) {
  bindGlobalPointer();
  for (const inst of Array.from(instances)) {
    if (!inst.host.isConnected) {
      inst.destroy();
      instances.delete(inst);
    }
  }
  const hosts = (root || document).querySelectorAll(".glass-stage[data-glass-box='1'], .drop-zone.is-glass-drop[data-glass-box='1']");
  const theme = readThemeState();
  hosts.forEach((host) => {
    if (host.querySelector(":scope > .glass-refract-cv")) return;
    const slab = new GlassSlab(host);
    if (slab.gl) {
      slab.theme = theme;
      instances.add(slab);
      slab.render(0.016);
    }
  });
  if (instances.size > 0) startLoop();
}

export function refreshGlassTheme() {
  const theme = readThemeState();
  for (const inst of Array.from(instances)) {
    if (!inst.host.isConnected) {
      inst.destroy();
      instances.delete(inst);
      continue;
    }
    inst.theme = theme;
    inst.dirtyTex = true;
    inst.render(0.016);
  }
  if (instances.size > 0 && state.settings.animations !== false) startLoop();
}
