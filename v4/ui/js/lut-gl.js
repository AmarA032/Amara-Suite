/**
 * Real-time WebGL2 3D LUT + Cinema Color Grading Preview Engine (`lut-gl.js`).
 * Matches `rust_tools.rs::evaluate_grade_rgb` + built-in presets + optional custom `.cube` 3D texture
 * (`gl.TEXTURE_3D` native hardware trilinear interpolation!) with interactive Before/After split slider.
 */

const VS_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos[3] = vec2[](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 p = pos[gl_VertexID];
  v_uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FS_SRC = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_img;
uniform sampler3D u_lut;
uniform int u_hasLut;
uniform float u_lutSize;
uniform int u_preset;
uniform float u_intensity;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_temp;
uniform float u_tint;
uniform float u_shadows;
uniform float u_highlights;
uniform float u_vignette;
uniform float u_grain;
uniform float u_split; // 0..1: left side original, right side graded

float sCurve(float x, float amt) {
  float c = clamp(x, 0.0, 1.0);
  float s = c * c * (3.0 - 2.0 * c);
  return mix(c, s, amt);
}

vec3 applyPreset(vec3 rgb, int id) {
  float r = rgb.r, g = rgb.g, b = rgb.b;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  if (id == 1) { // teal_orange
    float sh = pow(1.0 - luma, 1.5);
    float hi = pow(luma, 1.2);
    r = sCurve(r + 0.11 * hi - 0.06 * sh, 0.35);
    g = sCurve(g + 0.03 * sh + 0.02 * hi, 0.30);
    b = sCurve(b + 0.12 * sh - 0.09 * hi, 0.35);
  } else if (id == 2) { // kodak_2383
    float sh = pow(1.0 - luma, 1.8);
    r = sCurve(r * 1.04 + 0.02 * luma - 0.015 * sh, 0.48);
    g = sCurve(g * 1.01 + 0.008 * sh, 0.44);
    b = sCurve(b * 0.94 + 0.045 * sh, 0.42);
    float l2 = dot(vec3(r, g, b), vec3(0.2126, 0.7152, 0.0722));
    r = l2 + (r - l2) * 1.12;
    g = l2 + (g - l2) * 1.08;
    b = l2 + (b - l2) * 1.04;
  } else if (id == 3) { // fuji_eterna
    r = 0.03 + sCurve(r * 0.94, -0.10);
    g = 0.035 + sCurve(g * 0.97, -0.08);
    b = 0.04 + sCurve(b * 0.96, -0.08);
    float l2 = dot(vec3(r, g, b), vec3(0.2126, 0.7152, 0.0722));
    r = l2 + (r - l2) * 0.80;
    g = l2 + (g - l2) * 0.86;
    b = l2 + (b - l2) * 0.84;
  } else if (id == 4) { // noir_silver
    float bw = sCurve(clamp(dot(rgb, vec3(0.29, 0.59, 0.12)), 0.0, 1.0), 0.62);
    r = bw * 0.99; g = bw; b = min(1.0, bw * 1.03 + 0.008);
  } else if (id == 5) { // warm_vintage
    float fade = 0.055;
    r = fade + r * 0.93 + 0.04 * luma;
    g = fade * 0.85 + g * 0.90 + 0.015 * luma;
    b = fade * 0.65 + b * 0.80;
    float l2 = dot(vec3(r, g, b), vec3(0.2126, 0.7152, 0.0722));
    r = l2 + (r - l2) * 0.86;
    g = l2 + (g - l2) * 0.84;
    b = l2 + (b - l2) * 0.78;
  } else if (id == 6) { // cyber_neon
    float sh = pow(1.0 - luma, 1.4);
    float hi = pow(luma, 1.25);
    r = sCurve(r + 0.14 * hi + 0.04 * sh, 0.45);
    g = sCurve(g * 0.93 + 0.07 * sh, 0.35);
    b = sCurve(b + 0.16 * sh + 0.08 * hi, 0.45);
    float l2 = dot(vec3(r, g, b), vec3(0.2126, 0.7152, 0.0722));
    r = l2 + (r - l2) * 1.24;
    g = l2 + (g - l2) * 1.14;
    b = l2 + (b - l2) * 1.26;
  }
  return clamp(vec3(r, g, b), 0.0, 1.0);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z) * 2.0 - 1.0;
}

void main() {
  vec4 tex = texture(u_img, v_uv);
  if (v_uv.x < u_split) {
    outColor = tex;
    return;
  }
  vec3 c = tex.rgb * pow(2.0, clamp(u_exposure, -2.5, 2.5));
  float tmp = clamp(u_temp, -1.0, 1.0) * 0.16;
  float tnt = clamp(u_tint, -1.0, 1.0) * 0.12;
  c *= vec3(1.0 + tmp + tnt * 0.5, 1.0 - tnt, 1.0 - tmp + tnt * 0.5);
  c = clamp(c, 0.0, 1.0);

  float l0 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float lift = clamp(u_shadows, -1.0, 1.0) * 0.24 * pow(1.0 - l0, 2.0)
             + clamp(u_highlights, -1.0, 1.0) * 0.24 * (l0 * l0);
  c = clamp(c + lift, 0.0, 1.0);

  float cf = 1.0 + clamp(u_contrast, -1.0, 1.0) * 0.75;
  c = clamp((c - 0.5) * cf + 0.5, 0.0, 1.0);

  float l1 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float sat = max(0.0, 1.0 + clamp(u_saturation, -1.0, 1.0));
  vec3 base = clamp(vec3(l1) + (c - vec3(l1)) * sat, 0.0, 1.0);

  vec3 looked = applyPreset(base, u_preset);
  if (u_hasLut == 1) {
    float scale = (u_lutSize - 1.0) / u_lutSize;
    float offset = 0.5 / u_lutSize;
    looked = texture(u_lut, looked * scale + offset).rgb;
  }
  c = clamp(mix(base, looked, clamp(u_intensity, 0.0, 1.0)), 0.0, 1.0);

  if (u_vignette > 0.001) {
    vec2 np = v_uv * 2.0 - 1.0;
    float vf = clamp(1.0 - u_vignette * 0.58 * max(0.0, dot(np, np) - 0.25), 0.22, 1.0);
    c *= vf;
  }
  if (u_grain > 0.001) {
    c = clamp(c + hash12(gl_FragCoord.xy) * (u_grain * 0.085), 0.0, 1.0);
  }
  outColor = vec4(c, tex.a);
}`;

const PRESET_MAP = {
  none: 0,
  teal_orange: 1,
  kodak_2383: 2,
  fuji_eterna: 3,
  noir_silver: 4,
  warm_vintage: 5,
  cyber_neon: 6,
};

export function createLutPreview(canvas) {
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: false, antialias: false });
  if (!gl) return null;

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
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

  const vao = gl.createVertexArray();
  const imgTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, imgTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const lutTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_3D, lutTex);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  // Seed 2x2x2 identity 3D texture
  const idLut = new Uint8Array([
    0,0,0, 255,0,0, 0,255,0, 255,255,0,
    0,0,255, 255,0,255, 0,255,255, 255,255,255,
  ]);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, 2, 2, 2, 0, gl.RGB, gl.UNSIGNED_BYTE, idLut);

  const u = (name) => gl.getUniformLocation(prog, name);
  const locs = {
    img: u("u_img"), lut: u("u_lut"), hasLut: u("u_hasLut"), lutSize: u("u_lutSize"),
    preset: u("u_preset"), intensity: u("u_intensity"), exposure: u("u_exposure"),
    contrast: u("u_contrast"), saturation: u("u_saturation"), temp: u("u_temp"),
    tint: u("u_tint"), shadows: u("u_shadows"), highlights: u("u_highlights"),
    vignette: u("u_vignette"), grain: u("u_grain"), split: u("u_split"),
  };

  let hasImage = false;
  let hasLut = false;
  let lutSize = 2;

  return {
    setSource(el) {
      if (!el) return;
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
      hasImage = true;
    },
    setDemoGradient() {
      const c = document.createElement("canvas");
      c.width = 640; c.height = 360;
      const ctx = c.getContext("2d");
      const sky = ctx.createLinearGradient(0, 0, 0, 230);
      sky.addColorStop(0, "#101b33");
      sky.addColorStop(0.55, "#46587b");
      sky.addColorStop(0.88, "#e68a5c");
      sky.addColorStop(1, "#ffd39c");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, 640, 235);
      const sun = ctx.createRadialGradient(410, 195, 8, 410, 195, 110);
      sun.addColorStop(0, "rgba(255,244,214,0.98)");
      sun.addColorStop(0.35, "rgba(255,176,108,0.45)");
      sun.addColorStop(1, "rgba(255,140,80,0)");
      ctx.fillStyle = sun; ctx.fillRect(280, 70, 260, 200);
      const sea = ctx.createLinearGradient(0, 230, 0, 360);
      sea.addColorStop(0, "#23364b"); sea.addColorStop(1, "#090f18");
      ctx.fillStyle = sea; ctx.fillRect(0, 230, 640, 130);
      ctx.fillStyle = "#121822";
      ctx.beginPath();
      ctx.moveTo(0, 235); ctx.lineTo(130, 170); ctx.lineTo(255, 222);
      ctx.lineTo(340, 192); ctx.lineTo(445, 235); ctx.closePath(); ctx.fill();
      this.setSource(c);
    },
    setCube(size, floatRgb) {
      if (!size || !floatRgb?.length) {
        hasLut = false;
        return;
      }
      const u8 = new Uint8Array(floatRgb.length);
      for (let i = 0; i < floatRgb.length; i++) {
        u8[i] = Math.max(0, Math.min(255, Math.round(floatRgb[i] * 255)));
      }
      gl.bindTexture(gl.TEXTURE_3D, lutTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, size, size, size, 0, gl.RGB, gl.UNSIGNED_BYTE, u8);
      hasLut = true;
      lutSize = size;
    },
    render(g, split = 0) {
      if (!hasImage) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.uniform1i(locs.img, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, lutTex);
      gl.uniform1i(locs.lut, 1);
      gl.uniform1i(locs.hasLut, hasLut ? 1 : 0);
      gl.uniform1f(locs.lutSize, lutSize);
      gl.uniform1i(locs.preset, PRESET_MAP[g.preset] ?? 0);
      gl.uniform1f(locs.intensity, Number(g.intensity ?? 1));
      gl.uniform1f(locs.exposure, Number(g.exposure ?? 0));
      gl.uniform1f(locs.contrast, Number(g.contrast ?? 0));
      gl.uniform1f(locs.saturation, Number(g.saturation ?? 0));
      gl.uniform1f(locs.temp, Number(g.temperature ?? 0));
      gl.uniform1f(locs.tint, Number(g.tint ?? 0));
      gl.uniform1f(locs.shadows, Number(g.shadows ?? 0));
      gl.uniform1f(locs.highlights, Number(g.highlights ?? 0));
      gl.uniform1f(locs.vignette, Number(g.vignette ?? 0));
      gl.uniform1f(locs.grain, Number(g.grain ?? 0));
      gl.uniform1f(locs.split, Math.max(0, Math.min(1, Number(split || 0))));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
