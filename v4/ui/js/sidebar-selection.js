import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";

export function activeBarStyle(settings) {
  if (settings.immersive_active_bar === false) return "off";
  const style = settings.active_bar_style;
  return ["silk", "strands", "off"].includes(style) ? style : "glass";
}

let surface, frame, shape;

export function stopSelection() {
  if (!surface) return;
  cancelEffectFrame(frame);
  surface.parentElement.classList.remove("is-flowing");
  surface.remove();
  surface = shape = null;
}

function instant() {
  return document.body.classList.contains("no-anim") ||
    document.documentElement.classList.contains("effects-paused") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const clamp = x => Math.max(0, Math.min(1, x));
const smooth = p => p * p * (3 - 2 * p);
const samples = 80;

// Each column follows its own delayed curve. Retain the painted profile so
// another click can redirect the cloth without snapping it back to a box.
export function silkProfile(from, target, t) {
  const wave = Math.sin(Math.PI * t);
  const centers = [], heights = [];
  const mix = smooth(t);
  const width = from.width + (target.width - from.width) * mix;
  const left = from.left + (target.left - from.left) * mix;
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const p = smooth(clamp((t - .125 * smooth(u)) / .875));
    const start = from.centers?.[i] ?? from.top + from.height / 2;
    const half = from.heights?.[i] ?? from.height / 2;
    centers.push(start + (target.top + target.height / 2 - start) * p
      + wave * 4.5 * Math.sin(7 * u - 6 * t));
    heights.push(half + (target.height / 2 - half) * p - wave * 3.4 * Math.sin(Math.PI * u));
  }
  const top = Math.min(...centers.map((c, i) => c - heights[i]));
  const bottom = Math.max(...centers.map((c, i) => c + heights[i]));
  return { left, width, centers, heights, top, bottom, height: bottom - top };
}

export function moveSelection(side, previous, current) {
  if (!previous || !current || instant()) return stopSelection();
  if (previous === current) return;
  const nav = side.querySelector("#side-nav");
  const bounds = nav.getBoundingClientRect();
  const footer = current.closest(".side-footer") || previous.closest(".side-footer");
  const bottom = footer ? side.getBoundingClientRect().bottom : bounds.bottom;
  const from = shape || previous.getBoundingClientRect();
  if (!from.height || from.bottom <= bounds.top || from.top >= bottom) return stopSelection();
  if (surface) {
    cancelEffectFrame(frame);
  } else {
    surface = document.createElement("div");
    surface.className = "selection-flow";
    surface.setAttribute("aria-hidden", "true");
    side.prepend(surface);
    side.classList.add("is-flowing");
  }

  const start = performance.now();
  function draw(now) {
    const t = Math.max(0, (now - start) / 650);
    if (t >= 1 || instant() || !current.isConnected) return stopSelection();
    const box = side.getBoundingClientRect();
    const viewport = nav.getBoundingClientRect();
    const target = current.getBoundingClientRect();
    const limit = footer ? box.bottom : viewport.bottom;
    if (target.bottom <= viewport.top || target.top >= limit) return stopSelection();
    shape = silkProfile(from, target, t);
    const { left, top, width, height, centers, heights } = shape;
    const upper = [], lower = [];
    for (let i = 0; i <= samples; i++) {
      const x = width * i / samples;
      const r = Math.max(0, 8 - Math.min(x, width - x));
      const half = heights[i] - 8 + Math.sqrt(Math.max(0, 64 - r * r));
      upper.push(x + " " + (Math.max(viewport.top, centers[i] - half) - top));
      lower.push(x + " " + (Math.min(limit, centers[i] + half) - top));
    }
    const style = surface.style;
    style.transform = `translate3d(${left - box.left - side.clientLeft}px, ${top - box.top - side.clientTop}px, 0)`;
    style.width = width + "px";
    style.height = height + "px";
    style.clipPath = 'path("M' + upper.concat(lower.reverse()).join(' L') + ' Z")';
    style.backgroundPosition = (100 - t * 100) + "% 0, 0 0";
    frame = requestEffectFrame(draw);
  }
  draw(start);
}
