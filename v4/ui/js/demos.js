/**
 * Amara Suite v4.0 — Exact 1:1 port of `amara/widgets/demos.py`
 * 14 live procedural vector demos rendered inside empty optical-glass DropZones
 * (plus centered DownloadDemo inside Video Download).
 *  - Zero external images: cached theme-aware postcard landscape (sky, stars, sun, 2 mountain ranges, pines, lake).
 *  - Respects `animations` (renders representative crisp still frame when off), `calm` (0.35x speed), and `document.hidden`.
 */
import { state } from "./core.js";

const sceneCache = new Map();
const activeLoops = new Set();
let rafId = 0;
let lastNow = 0;

function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const g = (v, fb) => (cs.getPropertyValue(v) || "").trim() || fb;
  const bg = g("--bg", "#000000");
  const isLight = bg.toLowerCase() === "#f3f1ee" || bg.toLowerCase() === "#fff0f6";
  return {
    bg,
    accent: g("--accent", "#f5f5f7"),
    accent2: g("--accent2", "#a1a1a6"),
    surface2: g("--surface2", "#1a1a1d"),
    text: g("--text", "#f5f5f7"),
    muted: g("--muted", "#8e8e93"),
    onAccent: g("--on-accent", "#000000"),
    dark: !isLight,
  };
}

function parseHex(c) {
  const raw = String(c || "#ffffff").trim();
  const rm = raw.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rm) return [Math.round(Number(rm[1])), Math.round(Number(rm[2])), Math.round(Number(rm[3]))];
  const s = raw.replace("#", "");
  if (s.length === 3) {
    return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)];
  }
  if (s.length >= 6) {
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  return [245, 245, 247];
}

function mixCol(a, b, f) {
  const ca = parseHex(a), cb = parseHex(b);
  const k = Math.max(0, Math.min(1, f));
  return `rgb(${Math.round(ca[0] + (cb[0] - ca[0]) * k)},${Math.round(ca[1] + (cb[1] - ca[1]) * k)},${Math.round(ca[2] + (cb[2] - ca[2]) * k)})`;
}

function rgba(c, a) {
  const [r, g, b] = parseHex(c);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}

function ease(x) {
  const k = Math.max(0, Math.min(1, x));
  return k * k * (3 - 2 * k);
}

function seg(ph, a, b) {
  return b <= a ? (ph >= b ? 1 : 0) : Math.max(0, Math.min(1, (ph - a) / (b - a)));
}

function rrect(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
}

function getScene(w, h, th) {
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  const key = `sc:${iw}x${ih}:${th.bg}:${th.accent}:${th.accent2}:${th.dark}`;
  if (sceneCache.has(key)) return sceneCache.get(key);
  if (sceneCache.size > 48) sceneCache.clear();

  const off = document.createElement("canvas");
  off.width = iw * 2;
  off.height = ih * 2;
  const ctx = off.getContext("2d");
  ctx.scale(2, 2);

  const base = th.dark ? th.bg : "#ffffff";
  const isMono = th.accent.toLowerCase() === "#f5f5f7";
  const tint = isMono ? "#9b9ca2" : th.accent;
  const horizon = th.dark ? mixCol(base, tint, isMono ? 0.52 : 0.72) : mixCol(base, tint, 0.45);
  const sky = ctx.createLinearGradient(0, 0, 0, ih * 0.8);
  sky.addColorStop(0, th.dark ? mixCol(base, th.accent2, 0.14) : mixCol(base, tint, 0.08));
  sky.addColorStop(1, horizon);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, iw, ih);

  if (th.dark) {
    ctx.fillStyle = "rgba(255,255,255,0.72)";
    for (let i = 0; i < 16; i++) {
      ctx.fillRect((i * 97 + 13) % iw, (i * 53 + 5) % Math.max(1, ih * 0.4), 1.3, 1.3);
    }
  }

  const sx = iw * 0.68, sy = ih * 0.5, sr = ih * 0.14;
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr * 3.1);
  glow.addColorStop(0, "rgba(255,242,216,0.48)");
  glow.addColorStop(1, "rgba(255,242,216,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(sx, sy, sr * 3.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#fff2d8";
  ctx.beginPath();
  ctx.arc(sx, sy, sr, 0, Math.PI * 2);
  ctx.fill();

  const far = th.dark ? mixCol(base, tint, 0.36) : mixCol(tint, "#000000", 0.12);
  const near = th.dark ? mixCol(base, tint, 0.12) : mixCol(tint, "#000000", 0.58);
  const drawRange = (col, pts) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(px * iw, py * ih) : ctx.lineTo(px * iw, py * ih)));
    ctx.lineTo(iw, ih * 0.81);
    ctx.lineTo(0, ih * 0.81);
    ctx.closePath();
    ctx.fill();
  };
  drawRange(far, [[0, 0.6], [0.17, 0.4], [0.32, 0.55], [0.49, 0.34], [0.66, 0.57], [0.83, 0.43], [1, 0.58]]);
  drawRange(near, [[0, 0.73], [0.24, 0.65], [0.5, 0.72], [0.76, 0.67], [1, 0.72]]);

  ctx.fillStyle = near;
  for (const [x, s] of [[0.05, 1.0], [0.09, 0.75], [0.13, 0.9], [0.86, 0.85], [0.9, 1.05], [0.95, 0.7]]) {
    const bx = x * iw, by = ih * 0.79, ph = ih * 0.2 * s, pw = ih * 0.08 * s;
    ctx.beginPath();
    ctx.moveTo(bx, by - ph);
    ctx.lineTo(bx - pw * 0.5, by);
    ctx.lineTo(bx + pw * 0.5, by);
    ctx.closePath();
    ctx.fill();
  }

  const lake = ctx.createLinearGradient(0, ih * 0.8, 0, ih);
  lake.addColorStop(0, mixCol(horizon, near, 0.35));
  lake.addColorStop(1, mixCol(horizon, near, 0.75));
  ctx.fillStyle = lake;
  ctx.fillRect(0, ih * 0.8, iw, ih * 0.2 + 1);

  ctx.fillStyle = "rgba(255,242,216,0.72)";
  [1.5, 1.1, 0.75, 0.45].forEach((k, i) => {
    rrect(ctx, sx - sr * k, ih * (0.835 + i * 0.045), sr * 2 * k, Math.max(1.1, ih * 0.017), 1);
    ctx.fill();
  });

  sceneCache.set(key, off);
  return off;
}

function getPixelated(w, h, th) {
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  const key = `px:${iw}x${ih}:${th.bg}:${th.accent}:${th.accent2}:${th.dark}`;
  if (sceneCache.has(key)) return sceneCache.get(key);
  const src = getScene(iw, ih, th);
  const tiny = document.createElement("canvas");
  tiny.width = Math.max(8, Math.round(iw / 11));
  tiny.height = Math.max(6, Math.round(ih / 11));
  tiny.getContext("2d").drawImage(src, 0, 0, tiny.width, tiny.height);
  const out = document.createElement("canvas");
  out.width = iw * 2;
  out.height = ih * 2;
  const ctx = out.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tiny, 0, 0, out.width, out.height);
  sceneCache.set(key, out);
  return out;
}

function drawPanel(ctx, w, h, th) {
  ctx.save();
  const r = 11;
  rrect(ctx, 0.5, 0.5, w - 1, h - 1, r);

  if (th.dark) {
    // Luminous crystalline frosted ice-glass base
    const base = ctx.createLinearGradient(0, 0, w, h);
    base.addColorStop(0, "rgba(220, 238, 255, 0.21)");
    base.addColorStop(0.46, "rgba(176, 210, 246, 0.10)");
    base.addColorStop(1, "rgba(204, 230, 254, 0.16)");
    ctx.fillStyle = base;
    ctx.fill();

    // Internal glacial frost bloom & diagonal crystal refraction sheen
    ctx.save();
    ctx.clip();

    const tlGlow = ctx.createRadialGradient(w * 0.16, h * 0.08, 2, w * 0.16, h * 0.08, w * 0.68);
    tlGlow.addColorStop(0, "rgba(242, 250, 255, 0.22)");
    tlGlow.addColorStop(0.45, "rgba(196, 226, 255, 0.07)");
    tlGlow.addColorStop(1, "rgba(180, 215, 255, 0)");
    ctx.fillStyle = tlGlow;
    ctx.fillRect(0, 0, w, h);

    const sheen = ctx.createLinearGradient(w * 0.08, 0, w * 0.84, h);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0)");
    sheen.addColorStop(0.36, "rgba(235, 247, 255, 0.09)");
    sheen.addColorStop(0.50, "rgba(255, 255, 255, 0.13)");
    sheen.addColorStop(0.64, "rgba(190, 226, 255, 0.04)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);

    const brGlow = ctx.createRadialGradient(w * 0.86, h * 0.92, 2, w * 0.86, h * 0.92, w * 0.56);
    brGlow.addColorStop(0, "rgba(172, 216, 255, 0.13)");
    brGlow.addColorStop(1, "rgba(172, 216, 255, 0)");
    ctx.fillStyle = brGlow;
    ctx.fillRect(0, 0, w, h);

    // Top inner specular frost highlight
    const topGlint = ctx.createLinearGradient(w * 0.12, 0, w * 0.88, 0);
    topGlint.addColorStop(0, "rgba(255, 255, 255, 0)");
    topGlint.addColorStop(0.35, "rgba(245, 251, 255, 0.42)");
    topGlint.addColorStop(0.65, "rgba(225, 242, 255, 0.28)");
    topGlint.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = topGlint;
    ctx.fillRect(10, 1, w - 20, 1.3);
    ctx.restore();

    // Beveled crystalline rim
    const rim = ctx.createLinearGradient(0, 0, w, h);
    rim.addColorStop(0, "rgba(240, 248, 255, 0.36)");
    rim.addColorStop(0.5, "rgba(190, 222, 255, 0.11)");
    rim.addColorStop(1, "rgba(220, 238, 255, 0.22)");
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1;
    ctx.stroke();
  } else {
    const base = ctx.createLinearGradient(0, 0, w, h);
    base.addColorStop(0, "rgba(255, 255, 255, 0.88)");
    base.addColorStop(0.5, "rgba(228, 240, 252, 0.66)");
    base.addColorStop(1, "rgba(246, 251, 255, 0.84)");
    ctx.fillStyle = base;
    ctx.fill();

    ctx.save();
    ctx.clip();
    const sheen = ctx.createLinearGradient(w * 0.08, 0, w * 0.82, h);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0)");
    sheen.addColorStop(0.45, "rgba(255, 255, 255, 0.55)");
    sheen.addColorStop(0.7, "rgba(210, 232, 255, 0.12)");
    sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    const rim = ctx.createLinearGradient(0, 0, w, h);
    rim.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    rim.addColorStop(1, "rgba(130, 165, 205, 0.30)");
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

function drawPlayBadge(ctx, cx, cy, r) {
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.52)";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.28, cy - r * 0.42);
  ctx.lineTo(cx + r * 0.48, cy);
  ctx.lineTo(cx - r * 0.28, cy + r * 0.42);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawPerson(ctx, cx, h, th) {
  ctx.save();
  ctx.fillStyle = th.dark ? "#f5f5f7" : "#18191c";
  const headR = h * 0.16;
  ctx.beginPath();
  ctx.arc(cx, h * 0.42, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(cx - h * 0.30, h * 0.62, h * 0.60, h * 0.48, [h * 0.28, h * 0.28, 0, 0]);
  ctx.fill();
  ctx.restore();
}

function drawChecker(ctx, w, h, cell = 9) {
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      ctx.fillStyle = ((x / cell + y / cell) & 1) ? "#2c2d32" : "#3a3b42";
      ctx.fillRect(x, y, cell, cell);
    }
  }
}

/* --------------------------------------------------------------------------
   14 Individual Procedural Demo Painters (exact match to v3 screenshots!)
   -------------------------------------------------------------------------- */
const PAINTERS = {
  download(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const ph = (t % 4.4) / 4.4;
    const urlW = w - 28;
    const barY = h * 0.60;
    const cardA = ease(seg(ph, 0.72, 0.84)) * (1 - ease(seg(ph, 0.94, 1.0)));

    if (cardA < 0.99) {
      ctx.save();
      ctx.globalAlpha = 1 - cardA;
      // URL pill (frosted deep obsidian capsule inside the clear ice glass)
      rrect(ctx, 14, h * 0.28, urlW, 24, 12);
      ctx.fillStyle = th.dark ? "rgba(8, 12, 20, 0.54)" : "rgba(255, 255, 255, 0.88)";
      ctx.fill();
      ctx.strokeStyle = th.dark ? "rgba(225, 240, 255, 0.18)" : "rgba(110, 145, 185, 0.22)";
      ctx.lineWidth = 0.85;
      ctx.stroke();
      ctx.fillStyle = th.accent;
      ctx.beginPath();
      ctx.arc(26, h * 0.28 + 12, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = th.onAccent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(26, h * 0.28 + 8.5);
      ctx.lineTo(26, h * 0.28 + 15.5);
      ctx.moveTo(23, h * 0.28 + 12.8);
      ctx.lineTo(26, h * 0.28 + 15.8);
      ctx.lineTo(29, h * 0.28 + 12.8);
      ctx.stroke();

      const fullUrl = "https://.../video/48213";
      const chars = Math.round(fullUrl.length * ease(seg(ph, 0.0, 0.24)));
      ctx.fillStyle = th.dark ? "rgba(232, 242, 255, 0.86)" : th.muted;
      ctx.font = '500 9.5px "Montserrat", sans-serif';
      ctx.textBaseline = "middle";
      ctx.fillText(fullUrl.slice(0, Math.max(10, chars)), 40, h * 0.28 + 12.5);

      const prog = ease(seg(ph, 0.24, 0.72));
      rrect(ctx, 14, barY, urlW, 4, 2);
      ctx.fillStyle = th.dark ? "rgba(225, 240, 255, 0.22)" : rgba(th.text, 0.14);
      ctx.fill();
      rrect(ctx, 14, barY, Math.max(6, urlW * prog), 4, 2);
      ctx.fillStyle = th.accent;
      ctx.fill();

      ctx.fillStyle = th.dark ? "rgba(232, 242, 255, 0.84)" : th.muted;
      ctx.font = '500 9px "Cascadia Mono", monospace';
      ctx.textAlign = "right";
      ctx.fillText(`${Math.round(prog * 100)}%`, w - 14, barY + 15);
      ctx.textAlign = "left";
      ctx.restore();
    }

    if (cardA > 0.01) {
      ctx.save();
      ctx.globalAlpha = cardA;
      const sc = getScene(82, 54, th);
      const rx = 18, ry = (h - 54) * 0.5;
      rrect(ctx, rx, ry, 82, 54, 7);
      ctx.save();
      ctx.clip();
      ctx.drawImage(sc, rx, ry, 82, 54);
      ctx.restore();
      drawPlayBadge(ctx, rx + 41, ry + 27, 10);
      ctx.fillStyle = th.text;
      ctx.font = '600 10.5px "Montserrat", sans-serif';
      ctx.fillText("video_48213.mp4", rx + 94, ry + 18);
      ctx.fillStyle = "#4ade80";
      ctx.font = '500 9.5px "Montserrat", sans-serif';
      ctx.fillText("1080p · Saved", rx + 94, ry + 35);
      ctx.restore();
    }
  },

  convert(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const fmts = ["MP4", "MKV", "MOV", "WEBM"];
    const step = (t / 1.25) % fmts.length;
    const idx = Math.floor(step);
    const rot = ease(seg(step - idx, 0.55, 0.98)) * Math.PI;
    const cx = w * 0.5, cy = h * 0.45;

    // Document card
    ctx.save();
    rrect(ctx, cx - 26, cy - 30, 52, 60, 6);
    ctx.fillStyle = th.dark ? "#16171b" : "#ffffff";
    ctx.fill();
    // Folded corner hint
    ctx.fillStyle = rgba(th.text, 0.14);
    ctx.beginPath();
    ctx.moveTo(cx + 12, cy - 30);
    ctx.lineTo(cx + 26, cy - 16);
    ctx.lineTo(cx + 12, cy - 16);
    ctx.closePath();
    ctx.fill();
    // Play triangle
    ctx.fillStyle = rgba(th.text, 0.75);
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy - 12);
    ctx.lineTo(cx + 9, cy - 4);
    ctx.lineTo(cx - 5, cy + 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Two rotating curved arrows
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.strokeStyle = rgba(th.text, 0.42);
    ctx.lineWidth = 1.6;
    ctx.lineCap = "round";
    for (const a0 of [-Math.PI * 0.82, Math.PI * 0.18]) {
      ctx.beginPath();
      ctx.arc(0, 0, 39, a0, a0 + Math.PI * 0.62);
      ctx.stroke();
      const ea = a0 + Math.PI * 0.62;
      const ex = Math.cos(ea) * 39, ey = Math.sin(ea) * 39;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(ea - 0.5) * 5, ey - Math.sin(ea - 0.5) * 5);
      ctx.stroke();
    }
    ctx.restore();

    // Format pill
    const pw = 48, ph = 18;
    const scaleX = Math.max(0.15, Math.abs(Math.cos(rot)));
    ctx.save();
    ctx.translate(cx, cy + 20);
    ctx.scale(scaleX, 1);
    rrect(ctx, -pw * 0.5, -ph * 0.5, pw, ph, 9);
    ctx.fillStyle = th.accent;
    ctx.fill();
    ctx.fillStyle = th.onAccent;
    ctx.font = '700 9.5px "Montserrat", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fmts[rot > Math.PI * 0.5 ? (idx + 1) % fmts.length : idx], 0, 0.5);
    ctx.restore();

    // 4 dots
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i === idx ? th.text : rgba(th.text, 0.25);
      ctx.beginPath();
      ctx.arc(cx + (i - 1.5) * 9, h - 11, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  },

  compress(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const ph = (t % 3.8) / 3.8;
    const k = ease(seg(ph, 0.12, 0.58)) * (1 - ease(seg(ph, 0.88, 1.0)));
    const mb = 240 - (240 - 31) * k;
    const pct = Math.round(((240 - mb) / 240) * 100);
    const tw = 74, thh = 56;
    const tx = 18, ty = (h - thh) * 0.5;
    const sc = getScene(tw, thh, th);

    rrect(ctx, tx, ty, tw, thh, 7);
    ctx.save();
    ctx.clip();
    ctx.drawImage(sc, tx, ty, tw, thh);
    ctx.restore();
    drawPlayBadge(ctx, tx + tw * 0.5, ty + thh * 0.5, 9.5);

    const rx = tx + tw + 16;
    ctx.fillStyle = th.text;
    ctx.font = '600 17px "Montserrat", sans-serif';
    ctx.textBaseline = "alphabetic";
    ctx.fillText(`${mb.toFixed(1)} MB`, rx, ty + 20);

    const bw = w - rx - 18;
    rrect(ctx, rx, ty + 31, bw, 5, 2.5);
    ctx.fillStyle = rgba(th.text, 0.16);
    ctx.fill();
    rrect(ctx, rx, ty + 31, Math.max(8, bw * (1 - k * 0.84)), 5, 2.5);
    ctx.fillStyle = th.accent;
    ctx.fill();

    ctx.fillStyle = k > 0.1 ? th.text : th.muted;
    ctx.font = '600 10px "Montserrat", sans-serif';
    ctx.fillText(pct > 0 ? `-${pct}%` : "240 MB", rx, ty + 52);
  },

  cut(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const ph = (t % 3.6) / 3.6;
    const lift = ease(seg(ph, 0.22, 0.55)) * (1 - ease(seg(ph, 0.82, 1.0)));

    // Time ruler ticks
    ctx.strokeStyle = rgba(th.text, 0.25);
    ctx.lineWidth = 1;
    for (let x = 14; x <= w - 14; x += 8) {
      const tall = (x - 14) % 32 === 0 ? 7 : 3.5;
      ctx.beginPath();
      ctx.moveTo(x, 16);
      ctx.lineTo(x, 16 + tall);
      ctx.stroke();
    }

    const n = 5;
    const gap = 3;
    const totalW = w - 24;
    const cw = (totalW - gap * (n - 1)) / n;
    const ch = 46;
    const by = h * 0.5 - ch * 0.5 + 8;
    const sc = getScene(totalW, ch, th);

    for (let i = 0; i < n; i++) {
      const cx = 12 + i * (cw + gap);
      const isMid = i === 2;
      const dy = isMid ? -lift * 18 : 0;
      const alpha = isMid ? 1 - lift * 0.35 : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      rrect(ctx, cx, by + dy, cw, ch, 4);
      ctx.save();
      ctx.clip();
      ctx.drawImage(sc, (i * cw * 2), 0, cw * 2, ch * 2, cx, by + dy, cw, ch);
      ctx.restore();
      if (isMid && lift > 0.05) {
        ctx.strokeStyle = rgba(th.text, 0.55);
        ctx.lineWidth = 1.1;
        rrect(ctx, cx, by + dy, cw, ch, 4);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Dashed cut lines around middle clip
    if (lift > 0.04) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = rgba(th.text, 0.45 * lift);
      const x1 = 12 + 2 * (cw + gap) - 1.5;
      const x2 = x1 + cw + 3;
      ctx.beginPath();
      ctx.moveTo(x1, 24); ctx.lineTo(x1, h - 10);
      ctx.moveTo(x2, 24); ctx.lineTo(x2, h - 10);
      ctx.stroke();
      ctx.restore();
    }
  },

  speed(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const sx = 16, sy = 16, sw = w - 32, sh = h - 46;
    const sc = getScene(sw, sh, th);
    rrect(ctx, sx, sy, sw, sh, 7);
    ctx.save();
    ctx.clip();
    ctx.drawImage(sc, sx, sy, sw, sh);
    ctx.restore();

    const fast = Math.floor(t / 1.8) % 2 === 1;
    const label = fast ? "4×" : "2×";
    const pos = ((t * (fast ? 1.15 : 0.6)) % 1);

    // Pill badge top-right
    rrect(ctx, sx + sw - 40, sy + 7, 33, 19, 9.5);
    ctx.fillStyle = th.accent;
    ctx.fill();
    ctx.fillStyle = th.onAccent;
    ctx.font = '700 10px "Montserrat", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, sx + sw - 23.5, sy + 17);
    ctx.textAlign = "left";

    // Track & white bead
    const ty = h - 16;
    rrect(ctx, sx, ty - 1.5, sw, 3, 1.5);
    ctx.fillStyle = rgba(th.text, 0.22);
    ctx.fill();
    rrect(ctx, sx, ty - 1.5, sw * pos, 3, 1.5);
    ctx.fillStyle = th.accent;
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(sx + sw * pos, ty, 5, 0, Math.PI * 2);
    ctx.fill();
  },

  vertical(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const sx = 12, sy = 12, sw = w - 24, sh = h - 24;
    const sc = getScene(sw, sh, th);
    const px = sx + sw * (0.5 + 0.22 * Math.sin(t * 1.4));
    const fw = sh * (9 / 16) * 0.92;
    const fx = Math.max(sx + 6, Math.min(sx + sw - fw - 6, px - fw * 0.5));

    ctx.save();
    rrect(ctx, sx, sy, sw, sh, 7);
    ctx.clip();
    ctx.drawImage(sc, sx, sy, sw, sh);
    // Dim outside 9:16
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(sx, sy, sw, sh);
    // Faint full silhouette
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.translate(0, sy);
    drawPerson(ctx, px, sh, th);
    ctx.restore();

    // Bright inside 9:16 frame
    ctx.save();
    rrect(ctx, fx, sy + 2, fw, sh - 4, 5);
    ctx.clip();
    ctx.drawImage(sc, sx, sy, sw, sh);
    ctx.translate(0, sy);
    drawPerson(ctx, px, sh, th);
    ctx.restore();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    rrect(ctx, fx, sy + 2, fw, sh - 4, 5);
    ctx.stroke();
    ctx.restore();
  },

  gif(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const sy = 22, sh = h - 44;
    ctx.save();
    rrect(ctx, 0, sy, w, sh, 2);
    ctx.fillStyle = "#111215";
    ctx.fill();
    ctx.clip();

    const fw = 52, gap = 6, stride = fw + gap;
    const shift = (t * 28) % stride;
    const sc = getScene(fw, sh - 16, th);
    for (let x = -stride; x < w + stride; x += stride) {
      const fx = x - shift;
      ctx.drawImage(sc, fx, sy + 8, fw, sh - 16);
      // Sprocket holes top & bottom
      ctx.fillStyle = "rgba(255,255,255,0.22)";
      for (let hx = 4; hx < fw - 4; hx += 11) {
        ctx.fillRect(fx + hx, sy + 2.2, 6, 3.4);
        ctx.fillRect(fx + hx, sy + sh - 5.6, 6, 3.4);
      }
    }
    ctx.restore();

    // White circular loop badge top-right
    const bx = w - 20, by = 22;
    ctx.fillStyle = th.accent;
    ctx.beginPath();
    ctx.arc(bx, by, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(t * 1.4);
    ctx.strokeStyle = th.onAccent;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(0, 0, 5.5, -Math.PI * 0.25, Math.PI * 1.45);
    ctx.stroke();
    ctx.fillStyle = th.onAccent;
    ctx.beginPath();
    ctx.moveTo(4.2, -7.2); ctx.lineTo(7.2, -3.2); ctx.lineTo(2.4, -2.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  },

  interpolate(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const x0 = 60, x1 = w - 18, span = x1 - x0;
    const yTop = h * 0.36, yBot = h * 0.68;

    ctx.font = '500 9.5px "Montserrat", sans-serif';
    ctx.textBaseline = "middle";
    ctx.fillStyle = th.muted;
    ctx.fillText("30 fps", 14, yTop);
    ctx.fillStyle = th.text;
    ctx.font = '600 9.5px "Montserrat", sans-serif';
    ctx.fillText("120 fps", 14, yBot);

    ctx.strokeStyle = rgba(th.text, 0.16);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x0, yTop); ctx.lineTo(x1, yTop);
    ctx.moveTo(x0, yBot); ctx.lineTo(x1, yBot);
    ctx.stroke();

    // Top choppy quantized motion
    const qt = Math.floor(t * 5) / 5;
    const pTop = 0.5 + 0.44 * Math.sin(qt * 2.2);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(x0 + span * pTop, yTop, 5.5, 0, Math.PI * 2);
    ctx.fill();

    // Bottom silky smooth motion + ghost trail
    for (let g = 4; g >= 0; g--) {
      const pg = 0.5 + 0.44 * Math.sin((t - g * 0.032) * 2.2);
      ctx.fillStyle = rgba("#ffffff", g === 0 ? 1 : 0.22 * (1 - g / 5));
      ctx.beginPath();
      ctx.arc(x0 + span * pg, yBot, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
  },

  upscale(ctx, w, h, t, th) {
    ctx.save();
    rrect(ctx, 0, 0, w, h, 10);
    ctx.clip();
    const sharp = getScene(w, h, th);
    const low = getPixelated(w, h, th);
    const split = w * (0.5 + 0.34 * Math.sin(t * 1.15));

    ctx.drawImage(low, 0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(split, 0, w - split, h);
    ctx.clip();
    ctx.drawImage(sharp, 0, 0, w, h);
    ctx.restore();

    // Crisp vertical split bar + handle
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(split - 1, 0, 2, h);
    ctx.beginPath();
    ctx.arc(split, h * 0.5, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111";
    ctx.beginPath();
    ctx.moveTo(split - 4, h * 0.5); ctx.lineTo(split - 1, h * 0.5 - 3); ctx.lineTo(split - 1, h * 0.5 + 3);
    ctx.moveTo(split + 4, h * 0.5); ctx.lineTo(split + 1, h * 0.5 - 3); ctx.lineTo(split + 1, h * 0.5 + 3);
    ctx.fill();
    ctx.restore();
  },

  subtitles(ctx, w, h, t, th) {
    ctx.save();
    rrect(ctx, 0, 0, w, h, 10);
    ctx.clip();
    const sc = getScene(w, h, th);
    ctx.drawImage(sc, 0, 0, w, h);

    // Top-left voice waveform pill
    rrect(ctx, 10, 10, 56, 20, 10);
    ctx.fillStyle = "rgba(0,0,0,0.62)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 9; i++) {
      const amp = 3 + 5.5 * Math.abs(Math.sin(t * 6.5 + i * 0.9));
      rrect(ctx, 17 + i * 4.8, 20 - amp * 0.5, 2.2, amp, 1);
      ctx.fill();
    }

    // Bottom animated caption pill
    const line = Math.floor(t / 2.2) % 2 === 0 ? "Hey, welcome back!" : "Offline & accurate.";
    const pw = 128, ph = 22;
    rrect(ctx, (w - pw) * 0.5, h - ph - 11, pw, ph, 7);
    ctx.fillStyle = "rgba(0,0,0,0.78)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = '600 10px "Montserrat", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(line, w * 0.5, h - ph * 0.5 - 10.5);
    ctx.textAlign = "left";
    ctx.restore();
  },

  normalize(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const ph = (t % 3.4) / 3.4;
    const leveled = ease(seg(ph, 0.25, 0.65)) * (1 - ease(seg(ph, 0.88, 1.0)));
    const targetY = h * 0.54;
    const n = 16;
    const bw = (w - 28 - (n - 1) * 4) / n;

    // Dashed target LUFS line
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = rgba(th.text, 0.55);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(12, targetY);
    ctx.lineTo(w - 12, targetY);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = th.text;
    ctx.font = '600 8.5px "Montserrat", sans-serif';
    ctx.textAlign = "right";
    ctx.fillText("-14 LUFS", w - 12, targetY - 6);
    ctx.textAlign = "left";

    const raw = [0.35, 0.85, 0.42, 0.92, 0.28, 0.68, 0.95, 0.38, 0.78, 0.44, 0.88, 0.32, 0.74, 0.62, 0.90, 0.48];
    const baseLine = h - 14;
    const maxH = baseLine - 18;
    const tgtH = baseLine - targetY;

    ctx.fillStyle = th.accent;
    for (let i = 0; i < n; i++) {
      const jitter = 0.04 * Math.sin(t * 4 + i);
      const rh = maxH * raw[i];
      const lh = tgtH * (0.90 + 0.08 * Math.sin(i * 1.7 + t * 2));
      const bh = Math.max(6, rh + (lh - rh) * leveled + jitter * 12);
      rrect(ctx, 14 + i * (bw + 4), baseLine - bh, bw, bh, 2);
      ctx.fill();
    }
  },

  vocals(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const n = 42;
    const sep = 0.55 + 0.45 * ease(0.5 + 0.5 * Math.sin(t * 1.2));
    const step = (w - 18) / n;
    const mid = h * 0.5;

    ctx.font = '600 8.5px "Montserrat", sans-serif';
    ctx.textAlign = "right";
    ctx.fillStyle = th.text;
    ctx.fillText("Vocals", w - 10, 16);
    ctx.fillStyle = th.muted;
    ctx.fillText("Music", w - 10, h - 8);
    ctx.textAlign = "left";

    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const split = ease(seg(u, 0.28, 0.62)) * sep;
      const x = 9 + i * step;
      const vAmp = 6 + 11 * Math.abs(Math.sin(i * 0.45 + t * 3.2));
      const mAmp = 5 + 12 * Math.abs(Math.cos(i * 0.72 - t * 2.4));

      // Upper vocals
      const vy = mid - split * (h * 0.22);
      ctx.fillStyle = rgba(th.text, 0.92);
      rrect(ctx, x, vy - vAmp * 0.5, 2.2, vAmp, 1);
      ctx.fill();

      // Lower music
      if (split > 0.02) {
        const my = mid + split * (h * 0.22);
        ctx.fillStyle = rgba(th.text, 0.36);
        rrect(ctx, x, my - mAmp * 0.5, 2.2, mAmp, 1);
        ctx.fill();
      }
    }
  },

  images(ctx, w, h, t, th) {
    drawPanel(ctx, w, h, th);
    const fmts = ["WEBP", "PNG", "JPG", "AVIF"];
    const fIdx = Math.floor(t / 1.5) % fmts.length;
    const sc = getScene(34, 28, th);
    const cy = h * 0.5;

    for (let i = 0; i < 3; i++) {
      const fx = 12 + i * 40;
      const fy = cy - 19;
      ctx.save();
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = rgba(th.text, 0.38);
      ctx.lineWidth = 1;
      rrect(ctx, fx, fy, 36, 38, 6);
      ctx.stroke();
      ctx.restore();

      const pulse = 0.6 + 0.4 * Math.sin(t * 2.6 - i * 0.7);
      ctx.save();
      ctx.globalAlpha = 0.55 + 0.45 * pulse;
      rrect(ctx, fx + 3, fy + 5, 30, 28, 4);
      ctx.clip();
      ctx.drawImage(sc, fx + 3, fy + 5, 30, 28);
      ctx.restore();
    }

    // Tiny arrow
    ctx.fillStyle = rgba(th.text, 0.55);
    ctx.beginPath();
    ctx.moveTo(136, cy - 4); ctx.lineTo(142, cy); ctx.lineTo(136, cy + 4);
    ctx.closePath();
    ctx.fill();

    // Target format pill
    rrect(ctx, 146, cy - 11, 48, 22, 11);
    ctx.fillStyle = th.accent;
    ctx.fill();
    ctx.fillStyle = th.onAccent;
    ctx.font = '700 9.5px "Montserrat", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fmts[fIdx], 170, cy + 0.5);
    ctx.textAlign = "left";
  },

  bgremove(ctx, w, h, t, th) {
    ctx.save();
    rrect(ctx, 0, 0, w, h, 10);
    ctx.clip();
    drawChecker(ctx, w, h, 10);

    const split = w * (0.5 + 0.42 * Math.sin(t * 1.1));
    const sc = getScene(w, h, th);
    ctx.save();
    ctx.beginPath();
    ctx.rect(split, 0, w - split, h);
    ctx.clip();
    ctx.drawImage(sc, 0, 0, w, h);
    ctx.restore();

    // Crisp foreground subject unaffected by bg wipe!
    drawPerson(ctx, w * 0.34, h, th);

    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.fillRect(split - 0.75, 0, 1.5, h);
    ctx.restore();
  },
};

const STILL_T = {
  download: 2.05,
  convert: 0.1,
  compress: 2.3,
  cut: 1.9,
  speed: 0.88,
  vertical: 0.28,
  gif: 0.4,
  interpolate: 0.18,
  upscale: 0.82,
  subtitles: 0.5,
  normalize: 2.2,
  vocals: 1.1,
  images: 0.3,
  bgremove: -1.35,
};

function tickAll(now) {
  rafId = 0;
  if (document.hidden || activeLoops.size === 0) return;
  const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;
  const animOn = state.settings.animations !== false;
  const spd = state.settings.calm ? 0.35 : 1.0;

  for (const entry of Array.from(activeLoops)) {
    if (!entry.canvas.isConnected) {
      activeLoops.delete(entry);
      continue;
    }
    if (animOn) entry.t += dt * spd;
    else entry.t = STILL_T[entry.kind] ?? 1.0;

    const { ctx, w, h, kind } = entry;
    ctx.clearRect(0, 0, w, h);
    PAINTERS[kind]?.(ctx, w, h, entry.t, entry.theme);
  }

  if (animOn && activeLoops.size > 0) {
    rafId = requestAnimationFrame(tickAll);
  }
}

export function mountDemos(root) {
  // Prune detached canvases
  for (const e of Array.from(activeLoops)) {
    if (!e.canvas.isConnected) activeLoops.delete(e);
  }
  const nodes = root.querySelectorAll("canvas[data-demo]");
  if (!nodes.length) return;
  const th = readTheme();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const animOn = state.settings.animations !== false;

  nodes.forEach((cv) => {
    const kind = cv.dataset.demo;
    if (!PAINTERS[kind]) return;
    const w = Number(cv.dataset.w || 212);
    const h = Number(cv.dataset.h || 112);
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const entry = { canvas: cv, ctx, w, h, kind, t: STILL_T[kind] ?? 1.0, theme: th };
    PAINTERS[kind](ctx, w, h, entry.t, th);
    activeLoops.add(entry);
  });

  if (animOn && activeLoops.size > 0 && !rafId && !document.hidden) {
    lastNow = performance.now();
    rafId = requestAnimationFrame(tickAll);
  }
}

export function refreshDemoThemes() {
  sceneCache.clear();
  const th = readTheme();
  for (const e of activeLoops) {
    if (e.canvas.isConnected) {
      e.theme = th;
      e.ctx.clearRect(0, 0, e.w, e.h);
      PAINTERS[e.kind]?.(e.ctx, e.w, e.h, e.t, th);
    }
  }
}

export function hasDemo(kind) {
  return Boolean(PAINTERS[kind]);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && activeLoops.size > 0 && state.settings.animations !== false && !rafId) {
    lastNow = performance.now();
    rafId = requestAnimationFrame(tickAll);
  }
});
