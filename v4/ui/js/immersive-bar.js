import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";

const count = 3;
const samples = 80;
const travelMs = 920;
let bar;

function noise(x) {
  const i = Math.floor(x), f = x - i;
  const hash = n => Math.sin(n * 127.1 + 311.7) * 43758.5453 % 1;
  return hash(i) + (hash(i + 1) - hash(i)) * f * f * (3 - 2 * f);
}

const clamp = x => Math.max(0, Math.min(1, x));
const ease = x => clamp(x) ** 2 * (3 - 2 * clamp(x));

// The head and tail ease independently. Leave enough initial movement to
// acknowledge a click, with the quickest part of the sweep in the middle.
export function travelProgress(elapsed) {
  const u = clamp(elapsed / travelMs);
  return .55 * u + .45 * ease(u);
}

// One continuous half ellipse. The outermost point is in the left margin;
// each strand gets its own radius and travelling ripple normal to the arc.
function bridge(from, to, i, t) {
  const dy = to.y - from.y;
  const lane = Math.min(from.x, to.x, 8 + i * 3.5);
  const points = [];
  const steps = Math.max(56, Math.ceil(Math.abs(dy) / 2));
  for (let j = 1; j < steps; j++) {
    const u = j / steps, angle = Math.PI * u;
    const side = Math.sin(angle);
    const along = (1 - Math.cos(angle)) / 2;
    const edge = from.x + (to.x - from.x) * along;
    const ripple = 2.8 * Math.sin(u * 14 - t * 4 + i * 2.1)
      + 1.2 * Math.sin(u * 23 - t * 2.5 + i);
    points.push({
      x: edge - (edge - lane) * side + side ** 3 * ripple,
      y: from.y + dy * along,
    });
  }
  return points;
}

// Move the join continuously along the existing wave without moving its far end.
function roundedEntry(path, amount) {
  const index = Math.floor(amount);
  const a = path[index], b = path[index + 1];
  const u = amount - index;
  return [{ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, ...path.slice(index + 1)];
}

// Match points by distance, not array index. The two paths can have very
// different numbers of samples when a click interrupts an unfinished arc.
function samplePath(path, steps) {
  const lengths = [0];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    lengths.push(lengths[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  let k = 1;
  return Array.from({ length: steps + 1 }, (_, j) => {
    const d = lengths.at(-1) * (j / steps);
    while (k < path.length - 1 && lengths[k] < d) k++;
    const a = path[k - 1], b = path[k];
    const u = (d - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1);
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  });
}

export function steerStrand(previous, next, blend) {
  if (blend <= 0) return previous;
  if (blend >= 1) return next;
  const steps = 192;
  const from = samplePath(previous, steps);
  return samplePath(next, steps).map((point, k) => {
    const u = ease(blend * (1 + .28 * k / steps));
    return { x: from[k].x + (point.x - from[k].x) * u,
      y: from[k].y + (point.y - from[k].y) * u };
  });
}

// Advance two independent ends by distance along the actual polyline.
export function traceStrand(old, row, i, t, progress) {
  const p = clamp((progress - i * .033) / .934);
  if (!p) return old;
  if (p === 1) return row;
  // Round into each row before reaching its resting left endpoint.
  const rounding = ease(p / .18) * ease((1 - p) / .27);
  const span = Math.abs(old.at(-1).y - row[0].y);
  const trim = (12 + Math.min(13, span / 12) + i) * rounding;
  const incoming = roundedEntry(row, trim);
  const outgoing = old.length === samples + 1 && old.at(-1).x <= 32
    ? roundedEntry(old.slice().reverse(), trim).reverse() : old;
  const turn = bridge(outgoing.at(-1), incoming[0], i, t);
  const route = outgoing.concat(turn, incoming);
  const lengths = [0];
  for (let k = 1; k < route.length; k++) {
    const a = route[k - 1], b = route[k];
    lengths.push(lengths[k - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const end = lengths.at(-1);
  const origin = lengths[outgoing.length - 1];
  const tail = lengths[outgoing.length + turn.length] * ease((p - .46) / .54);
  const head = origin + (end - origin) * ease(p / .76);
  const visible = [];
  for (let k = 1; k < route.length; k++) {
    const lo = lengths[k - 1], hi = lengths[k];
    if (hi <= tail || hi === lo) continue;
    const a = route[k - 1], b = route[k];
    const at = d => {
      const u = (d - lo) / (hi - lo);
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    };
    if (!visible.length) visible.push(at(tail));
    if (hi >= head) {
      visible.push(at(head));
      break;
    }
    visible.push(b);
  }
  return visible;
}

// The two edges meet at both ends. Measure along the visible curve, since its
// endpoints can be moving vertically or even sharing the same x coordinate.
export function taperedRibbon(path) {
  const distance = [0];
  for (let j = 1; j < path.length; j++) {
    const a = path[j - 1], b = path[j];
    distance.push(distance[j - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const length = distance.at(-1);
  const fade = Math.min(44, length * .25);
  return path.map(({ x, y }, j) => {
    const a = path[Math.max(0, j - 1)], b = path[Math.min(path.length - 1, j + 1)];
    const dx = b.x - a.x, dy = b.y - a.y;
    const edge = Math.min(distance[j], length - distance[j]);
    const radius = .5 * ease(edge / fade) / (Math.hypot(dx, dy) || 1);
    return { x, y, nx: -dy * radius, ny: dx * radius, remaining: length - distance[j] };
  });
}

function outline(ctx, ribbon, thickness) {
  ctx.beginPath();
  for (const p of ribbon) ctx.lineTo(p.x + p.nx * thickness, p.y + p.ny * thickness);
  for (let k = ribbon.length - 1; k >= 0; k--) {
    const p = ribbon[k];
    ctx.lineTo(p.x - p.nx * thickness, p.y - p.ny * thickness);
  }
  ctx.closePath();
}

function paint(ctx, source, t, light, success, dest, start, progress, scale, redirect) {
  const { left, center, width } = dest;
  const paths = [];
  const rows = [];
  const travel = start && !redirect?.returning ? ease(progress / .16) * ease((1 - progress) / .16) : 0;
  // Keep the display canvas fixed. Only rasterize the strip occupied by the paths.
  let low = center, high = center;
  for (const group of [start, redirect?.paths]) {
    if (!group) continue;
    for (const path of group) for (const point of path) {
      low = Math.min(low, point.y);
      high = Math.max(high, point.y);
    }
  }
  const top = Math.max(0, Math.floor(low) - 16);
  const height = (Math.ceil(high - low) + 32) * scale;
  if (source.canvas.width !== ctx.canvas.width || source.canvas.height !== height) {
    source.canvas.width = ctx.canvas.width;
    source.canvas.height = height;
  }
  source.setTransform(scale, 0, 0, scale, 0, -top * scale);
  source.clearRect(0, top, source.canvas.width / scale, height / scale);
  const violet = light ? [106, 61, 188] : [186, 133, 255];
  const green = light ? [9, 124, 66] : [62, 255, 140];
  const color = violet.map((v, i) => Math.round(v + (green[i] - v) * success)).join(",");
  source.globalCompositeOperation = light ? "source-over" : "lighter";
  for (let i = 0; i < count; i++) {
    const seed = i * 3.83 + 1.2;
    const flow = t * (.92 + .11 * Math.sin(i * 1.85));
    const flicker = 1 + .045 * noise(t * 2.3 + i * 17.3) + .024 * noise(t * 6.8 + i * 31.7);
    const ink = source.createLinearGradient(left, 0, left + width, 0);
    // Stagger overlapping sweeps, then leave a quiet interval on all strands.
    const pass = Math.floor(t / 4.2);
    const order = (i + pass) % count;
    const delay = order * (.39 + .14 * Math.sin(pass * 2.3 + i));
    const phase = (t - pass * 4.2 - delay) / (1.58 + .19 * Math.sin(i * 2 + pass));
    const peak = .05 + .9 * phase;
    const flash = phase > 0 && phase < 1 ? (1 - success) * Math.sin(Math.PI * phase) ** 2 : 0;
    const glintAt = .5 + .18 * noise(pass + 5 + i * 13);
    const glint = Math.exp(-(((phase - glintAt) / .085) ** 2));
    const core = flash ? source.createLinearGradient(left, 0, left + width, 0) : null;
    const row = [];
    for (let j = 0; j <= samples; j++) {
      const u = j / samples, x = u * 3.2;
      const taper = Math.sin(Math.PI * u);
      const wave = Math.sin(x * 1.45 - flow * 1.25 + seed)
        + .38 * Math.sin(x * 2.65 - flow * 1.95 + seed * 1.6)
        + .45 * Math.cos(x * .82 - flow * .72 + seed * .7);
      const y = (i - (count - 1) / 2) * 3.55 + 2.25 * wave + .12 * noise(x * 9 - flow + seed);
      row.push({ x: left + u * width, y: center + y * (.35 + .65 * taper) });
      if (j % 4 === 0 || (flash && Math.abs(u - peak) < .08)) {
        const energy = .82 + .16 * Math.sin(x * 3.2 - flow * 3.4 + seed);
        const alpha = Math.min(1, flicker * energy);
        ink.addColorStop(u, `rgba(${color},${alpha})`);
        if (core) {
          const d = (u - peak) / .125;
          const shine = Math.min(1, flash * Math.exp(-d * d) * (1.25 + 1.45 * glint));
          core.addColorStop(u, `rgba(255,255,255,${shine})`);
        }
      }
    }
    rows.push(row);
    let path = row;
    if (redirect?.returning) {
      // Retract the existing arc toward its own row, without drawing back over it.
      path = steerStrand(redirect.paths[i], row.slice().reverse(), redirect.elapsed / 460);
    } else if (start) {
      path = traceStrand(start[i], row, i, t, progress);
      if (redirect) path = steerStrand(redirect.paths[i], path, redirect.elapsed / 290);
    }
    paths.push(path);
    const ribbon = taperedRibbon(path);
    outline(source, ribbon, 1);
    source.fillStyle = ink;
    source.fill();
    if (travel) {
      const tip = ribbon.find(p => p.remaining <= 35);
      const highlight = source.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 32);
      highlight.addColorStop(0, `rgba(255,255,255,${travel * .75})`);
      highlight.addColorStop(1, "rgba(255,255,255,0)");
      source.fillStyle = highlight;
      source.fill();
    }
    if (core) {
      outline(source, ribbon, 1.15 + glint * .65);
      source.fillStyle = core;
      source.fill();
    }
  }
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  // Keep the core unfiltered and boost its contrast separately from the bloom.
  for (const radius of [4.3, 1.45, 0]) {
    ctx.filter = radius ? `blur(${radius * scale}px)` : "contrast(125%)";
    ctx.globalAlpha = radius && light ? .58 : 1;
    ctx.drawImage(source.canvas, 0, top * scale);
  }
  return { paths, rows };
}

function createBar(side) {
  const nav = side.querySelector("#side-nav");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const source = document.createElement("canvas").getContext("2d");
  if (!ctx || !source) return null;
  canvas.className = "active-bar";
  canvas.setAttribute("aria-hidden", "true");
  side.prepend(canvas);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let target, origin, job, frame, paths, rows, start, redirect, last, time = 0, elapsed = 0;
  let speed = .34;

  function schedule() {
    if (!frame) frame = requestEffectFrame(draw);
  }

  function draw(now) {
    frame = 0;
    const animate = !reduced.matches && !document.body.classList.contains("no-anim");
    const rect = target.getBoundingClientRect();
    const rail = side.getBoundingClientRect();
    const bounds = nav.contains(target) ? nav.getBoundingClientRect() : rail;
    const y = rect.bottom - 12;
    if (!rect.width || y <= bounds.top || y >= bounds.bottom) {
      canvas.hidden = true;
      paths = start = redirect = null;
      last = null;
      return;
    }
    canvas.hidden = false;
    const bleed = Math.min(11, rect.left - rail.left, rail.right - rect.right);
    const inset = Math.min(24, rect.width * .14);
    const dest = {
      left: rect.left - rail.left - bleed + inset,
      center: y - rail.top,
      width: rect.width + 2 * bleed - inset,
    };
    // Keep the last rendered shape across slow page loads and minimize/restore.
    const delta = animate && last != null ? Math.min(now - last, 34) : 0;
    if (start) elapsed += delta;
    if (redirect) {
      redirect.elapsed += delta;
      if (redirect.returning && redirect.elapsed >= 460) start = redirect = null;
      else if (!redirect.returning && redirect.elapsed >= 290) redirect = null;
    }
    const progress = start && animate ? travelProgress(elapsed) : 1;
    if (progress === 1) start = redirect = null;
    const scale = Math.min(3, Math.max(2, Math.ceil(devicePixelRatio)));
    const width = Math.ceil(rail.width * scale), height = Math.ceil(rail.height * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const dt = delta / 1000;
    const goal = job?.running ? 1.65 : .34;
    speed += (goal - speed) * (1 - Math.exp(-dt * 5));
    time += dt * (speed + Math.sin(progress * Math.PI) ** 2 * 2.75);
    last = animate ? now : null;
    const age = animate && job?.succeededAt != null ? now - job.succeededAt : Infinity;
    const success = Math.max(0, Math.min(1, age / 110, (1350 - age) / 900));
    ({ paths, rows } = paint(ctx, source, time, document.body.classList.contains("theme-light"), success, dest, start, progress, scale, redirect));
    if (animate) schedule();
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(nav);
  observer.observe(side.querySelector("#side-items"));
  nav.addEventListener("scroll", schedule);
  reduced.addEventListener("change", schedule);
  return {
    follow(next, slot) {
      job = slot;
      if (target !== next) {
        // A redirect replaces the pending destination. Never append old loops.
        if (start && paths) {
          if (next === origin && travelProgress(elapsed) <= .67) {
            redirect = { paths, elapsed: 0, returning: true };
            elapsed = 0;
          } else if (travelProgress(elapsed) > .67) {
            // Once the heads have landed, depart from there without reviving
            // the previous row. The remaining tails curl into the new path.
            origin = target;
            start = rows.map(row => row.slice().reverse());
            redirect = { paths: paths.map(path => path.slice().reverse()), elapsed: 0 };
            elapsed = 0;
          } else {
            redirect = { paths, elapsed: 0 };
            elapsed = Math.min(elapsed, travelMs * .32);
          }
        } else {
          origin = target;
          start = paths?.map(path => path.slice().reverse());
          elapsed = 0;
        }
        last = null;
        target = next;
      }
      schedule();
    },
    destroy() {
      cancelEffectFrame(frame);
      observer.disconnect();
      nav.removeEventListener("scroll", schedule);
      reduced.removeEventListener("change", schedule);
      canvas.remove();
    }
  };
}

export function syncActiveBar(side, current, enabled, job) {
  if (enabled && current) {
    bar ??= createBar(side);
    bar?.follow(current, job);
  } else {
    bar?.destroy();
    bar = null;
  }
  side.classList.toggle("has-active-bar", Boolean(bar));
  return Boolean(bar);
}
