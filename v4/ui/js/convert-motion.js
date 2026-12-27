import { requestEffectFrame, cancelEffectFrame } from "./effect-frames.js";

export const motionEnabled = () => !document.body.matches(".no-anim, .is-calm") &&
  !document.documentElement.matches(".effects-paused, .power-saving") &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches;
const spring = "cubic-bezier(.22,1.24,.34,1)";
const switches = new Map();
let frame, previousTime, endDrag;

export function advanceSwitch(s, seconds) {
  // A damped spring retains velocity when a second click reverses the target.
  for (let left = Math.min(seconds, .064); left > 0; left -= .008) {
    const dt = Math.min(.008, left);
    s.velocity += (490 * (s.goal - s.x) - 31 * s.velocity) * dt;
    s.x += s.velocity * dt;
  }
  return Math.abs(s.goal - s.x) > .001 || Math.abs(s.velocity) > .025;
}

function drawSwitch(s) {
  const stretch = Math.min(.31, Math.abs(s.velocity) * .031, Math.max(0, Math.min(s.x, 1 - s.x)) * 1.4);
  s.node.style.setProperty("--cv-bead", "translateX(" + (15*s.x) + "px) scale(" +
    (1 + stretch) + "," + (1 - stretch * .27) + ")");
}
function tick(now) {
  frame = 0;
  const dt = previousTime ? (now - previousTime) / 1000 : .016;
  previousTime = now;
  const active = motionEnabled();
  for (const [id, s] of switches) {
    if (s.node.isConnected && active && advanceSwitch(s, dt)) drawSwitch(s);
    else {
      s.node.style.removeProperty("--cv-bead");
      switches.delete(id);
    }
  }
  if (switches.size) frame = requestEffectFrame(tick);
  else previousTime = 0;
}

export function dragValue(value, dx, width, min, max, fine, rtl) {
  const delta = dx * (rtl ? -1 : 1) * (max - min) / Math.max(1, width - 15);
  return Math.min(max, Math.max(min, value + delta * (fine ? .2 : 1)));
}

// Delegate once so dynamically inserted controls work without per-render listeners.
export function bindControlMotion() {
  document.addEventListener("focusout", e => e.target.classList?.remove("cv-pointer"));
  document.addEventListener("keydown", e => {
    if (!e.target.classList?.contains("cv-drag") && /^(Arrow|Page|Home|End)/.test(e.key))
      e.target.classList?.remove("cv-pointer");
    if (e.key === " " || e.key === "Enter") e.target.closest?.("button")?.style.removeProperty("transform-origin");
  }, true);
  document.addEventListener("pointerdown", e => {
    if (e.target.matches?.("input.range-slider")) return startRange(e.target, e);
    const b = e.target.closest?.("button:is(.btn-primary,.btn-outline,.btn-danger,.btn-ghost,.btn-tool,.calc-key,.preset-btn,.seg-btn,.v3-select-trigger,.icon-btn,.v3-select-opt),.pref-tabs button");
    if (!b || b.disabled || e.button !== 0 || !motionEnabled()) return;
    const r = b.getBoundingClientRect();
    b.style.transformOrigin = (e.clientX-r.left) + "px " + (e.clientY-r.top) + "px";
  }, true);
}

function startRange(input, e) {
  if (e.button !== 0 || !e.isPrimary || input.disabled) return;
  e.preventDefault();
  endDrag?.();
  input.classList.add("cv-pointer");
  input.focus({ preventScroll: true });
  input.setPointerCapture(e.pointerId);
  const min = Number(input.min || 0), max = Number(input.max || 100);
  const start = input.value;
  // Reuse the tool's formatted units (GIF speed, percentages, LUT values).
  const readoutId = input.dataset.lk ? "lv-" + input.dataset.lk : input.id + "v";
  const readout = input.id ? document.getElementById(readoutId) : null;
  const rtl = getComputedStyle(input).direction === "rtl";
  const tip = document.createElement("div");
  tip.className = "cv-range-tip";
  tip.setAttribute("aria-hidden", "true");
  document.body.append(tip);
  input.classList.add("cv-drag");
  const events = new AbortController();
  const opts = { signal: events.signal };
  let last = e.clientX, value = input.valueAsNumber;
  // Measure text once per drag, not on every pointer move. A field-label
  // can fill its entire row while its text only occupies the first few pixels.
  let leftInset, rightInset;
  const measure = () => {
    const r = input.getBoundingClientRect();
    leftInset = rightInset = 0;
    const above = input.previousElementSibling || input.parentElement.previousElementSibling;
    if (!above || !above.matches(".field-label, .row-inline, label, .muted-text, .mono")) return;
    const range = document.createRange();
    range.selectNodeContents(above);
    for (const box of range.getClientRects()) {
      if (box.bottom < r.top - 28 || box.top >= r.top || box.width > r.width * .45) continue;
      if (box.left <= r.left + 8 && box.right > r.left) leftInset = Math.max(leftInset, box.right - r.left);
      if (box.right >= r.right - 8 && box.left < r.right) rightInset = Math.max(rightInset, r.right - box.left);
    }
  };
  measure();
  const paint = () => {
    const r = input.getBoundingClientRect();
    const ratio = (input.valueAsNumber - min) / (max - min || 1);
    const center = r.left + 7.5 + (rtl ? 1 - ratio : ratio) * (r.width - 15);
    tip.textContent = readout?.textContent?.trim().replace(/^CRF\s+/, "") || input.value;
    const pad = 12 + tip.textContent.length * 4;
    const lo = leftInset ? r.left + leftInset + pad : pad;
    const hi = rightInset ? r.right - rightInset - pad : innerWidth - pad;
    tip.style.left = Math.max(lo, Math.min(hi, center)) + "px";
    tip.style.top = (r.top > 42 ? r.top - 1 : r.bottom + 32) + "px";
  };
  const update = (ev, first) => {
    if (ev.pointerId !== e.pointerId) return;
    if (!input.isConnected || input.disabled) return finish();
    const r = input.getBoundingClientRect();
    const old = input.value;
    const grip = (value-min)/(max-min || 1);
    const center = r.left + 7.5 + (rtl ? 1-grip : grip) * (r.width-15);
    const dx = first && !ev.ctrlKey && Math.abs(center-ev.clientX)>9
      ? ev.clientX-center : ev.clientX-last;
    last = ev.clientX;
    // Accumulate sub-step deltas; the native input rounds to its own step.
    value = dragValue(value, dx, r.width, min, max, ev.ctrlKey, rtl);
    input.value = String(value);
    if (input.value !== old) input.dispatchEvent(new Event("input", { bubbles:true }));
    if (!events.signal.aborted && (first || input.value !== old)) paint();
  };
  const finish = endDrag = () => {
    events.abort();
    endDrag = null;
    if (input.hasPointerCapture(e.pointerId)) input.releasePointerCapture(e.pointerId);
    input.classList.remove("cv-drag");
    tip.remove();
    if (input.isConnected && input.value !== start) input.dispatchEvent(new Event("change", { bubbles:true }));
  };
  input.addEventListener("pointermove", ev => update(ev, false), opts);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    input.addEventListener(name, ev => { if (ev.pointerId === e.pointerId) finish(); }, opts);
  window.addEventListener("blur", finish, opts);
  window.addEventListener("scroll", paint, { ...opts, capture:true });
  window.addEventListener("resize", () => { measure(); paint(); }, opts);
  update(e, true);
}

// A page rebuild replaces the switches. Preserve their velocity only within
// that page, even if navigation finishes after a lazy chunk has loaded.
export function captureMotion(ws, page) {
  endDrag?.();
  const same = ws.dataset.motionPage === page;
  ws.dataset.motionPage = page;
  if (!same || !motionEnabled()) {
    switches.clear();
    cancelEffectFrame(frame);
    frame = previousTime = 0;
    return null;
  }
  const toggles = new Map();
  for (const b of ws.querySelectorAll(".switch[id]")) {
    toggles.set(b.id, { x:checked(b), color:getComputedStyle(b).backgroundColor });
  }
  return {
    toggles,
    focus: ws.contains(document.activeElement) && document.activeElement.matches("button.switch") ? document.activeElement.id : "",
    file: fileLabel(ws),
    cardTop: ws.querySelector(".card")?.offsetTop,
    result: !!ws.querySelector(".result-card"),
  };
}

const checked = b => Number(b.getAttribute("aria-checked") === "true");
const fileLabel = ws => ws.querySelector(".file-chip-name, .batch-row")?.textContent;

function moveBead(b, x, goal) {
  const s = switches.get(b.id) || { x, velocity:0 };
  Object.assign(s, { node:b, goal });
  switches.set(b.id, s);
  drawSwitch(s);
  if (!frame) frame = requestEffectFrame(tick);
}

// Cut & Trim updates the same nodes while keeping its timeline mounted.
export function setSwitchChecked(b, value) {
  if (!b) return;
  const x = checked(b), goal = Number(Boolean(value));
  if (x === goal) return;
  b.setAttribute("aria-checked", String(Boolean(value)));
  if (motionEnabled()) moveBead(b, x, goal);
}

export function restoreMotion(root, old, result) {
  if (!old || !motionEnabled()) return;
  if (old.focus) document.getElementById(old.focus)?.focus({ preventScroll:true });
  for (const b of root.querySelectorAll(".switch[id]")) {
    const prior = old.toggles.get(b.id);
    const goal = checked(b);
    if (!prior || (prior.x === goal && !switches.has(b.id))) continue;
    moveBead(b, prior.x, goal);
    if (prior.x !== goal) {
      b.animate([{ backgroundColor:prior.color }, { backgroundColor:getComputedStyle(b).backgroundColor }], { duration:185 });
    }
  }

  const chip = root.querySelector(".file-chip, .batch-row");
  const drop = root.querySelector('[data-morph="drop"]');
  if (old.file !== fileLabel(root) && drop) {
    const opts = { duration:320, easing:spring };
    const card = root.querySelector(".card");
    if (card && old.cardTop != null && !root.querySelector(".batch-row") && !card.querySelector("canvas,video")) {
      const delta = old.cardTop - card.offsetTop;
      for (let el = card; delta && el; el = el.nextElementSibling) {
        el.animate([{ translate:"0 " + delta + "px" }, { translate:"0 0" }], opts);
      }
    }
    (chip || drop).animate([{opacity:.15, translate:"0 -6px"},{opacity:1, translate:"0 0"}],opts);
  }
  const hero = root.querySelector(".result-card .result-hero");
  if (!hero || old.result || !result) return;
  // The output name may contain numbers or extensions such as .mp4.
  const summary = result.saved_pct != null || result.ok_count != null;
  const text = hero.textContent;
  const start = summary ? 0 : text.lastIndexOf("(");
  if (start < 0) return;
  const parts = [text.slice(0, start)];
  let cursor = start;
  for (const match of text.slice(start).matchAll(/\p{Nd}+(?:[.,٫]\p{Nd}+)?/gu)) {
    const offset = start + match.index;
    const number = document.createElement("span");
    parts.push(text.slice(cursor, offset), number);
    rollNumber(number, match[0], true);
    cursor = offset + match[0].length;
  }
  hero.replaceChildren(...parts, text.slice(cursor));
}

// Index digit positions from the decimal mark so unchanged columns stay put.
export function rollNumber(host, text, reveal = false) {
  if (!motionEnabled()) { host.textContent = text; return; }
  if (!reveal && host.dataset.cvText === text && host.querySelector(".cv-digit")) return;
  host.dataset.cvText = text;
  const prior = new Map([...host.querySelectorAll(".cv-digit")].map(n => [n.dataset.place,n]));
  const chars = Array.from(text);
  const point = chars.findIndex(c => /[.,٫]/.test(c));
  const digits = chars.filter(c => /\p{Nd}/u.test(c)).length;
  let place = point < 0 ? digits : chars.slice(0,point).filter(c => /\p{Nd}/u.test(c)).length;
  const nodes = chars.map(c => {
    if (!/\p{Nd}/u.test(c)) return c;
    const key = String(--place);
    const prev = prior.get(key);
    if (prev?.dataset.value === c) return prev;
    const el = document.createElement("span");
    el.className = "cv-digit";
    el.dataset.place = key;
    el.dataset.value = c;
    const next = document.createElement("span");
    next.textContent = c;
    el.append(next);
    if (prev || reveal) {
      if (prev) {
        const out = document.createElement("span");
        out.className = "cv-out";
        out.setAttribute("aria-hidden","true");
        out.textContent = prev.dataset.value;
        el.append(out);
        out.animate([{translate:"0 0"},{translate:"0 -100%"}], { duration:175, easing:"ease-out" }).onfinish = () => out.remove();
      }
      next.animate([{translate:"0 100%"},{translate:"0 0"}], {duration:175,easing:"ease-out"});
    }
    return el;
  });
  host.replaceChildren(...nodes);
}
