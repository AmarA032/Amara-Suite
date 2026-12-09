/**
 * Shared v3-parity `CompareView` (before/after split divider, 1x-8x wheel zoom,
 * pan while zoomed, double-click reset, optional alpha checkerboard) + video `Scrubber`.
 */
import { esc, tOr } from "./core.js";

export function compareViewHtml(id, {
  beforeUrl = "",
  afterUrl = "",
  height = 320,
  checker = false,
  beforeLabel = "",
  afterLabel = "",
  busy = false,
  busyText = "",
  emptyText = "",
} = {}) {
  const bLbl = beforeLabel || tOr("cmp.before", "Before");
  const aLbl = afterLabel || tOr("cmp.after", "After");
  const hasAny = Boolean(beforeUrl || afterUrl);
  const hasBoth = Boolean(beforeUrl && afterUrl);
  return `
    <div class="cmp-wrap ${checker ? "is-checker" : ""}" id="${esc(id)}" style="height:${height}px" data-split="0.5" data-zoom="1" data-px="0" data-py="0">
      <div class="cmp-stage">
        ${
          hasAny
            ? `
          <div class="cmp-layer" data-cmp-after style="${hasBoth ? "" : "display:none"}">
            ${afterUrl ? `<img src="${esc(afterUrl)}" alt="${esc(aLbl)}" draggable="false" />` : ""}
          </div>
          <div class="cmp-layer" data-cmp-before style="${hasBoth ? "clip-path:inset(0 50% 0 0)" : ""}">
            ${beforeUrl ? `<img src="${esc(beforeUrl)}" alt="${esc(bLbl)}" draggable="false" />` : ""}
          </div>`
            : `<span class="muted-text" style="font-size:0.9rem;opacity:0.72">${esc(emptyText || tOr("cmp.empty", "Click Preview to compare before and after"))}</span>`
        }
      </div>
      ${hasBoth ? `<div class="cmp-divider" data-cmp-div style="left:50%"><span class="cmp-handle">⇄</span></div>` : ""}
      ${beforeUrl ? `<span class="cmp-tag is-before">${esc(bLbl)}</span>` : ""}
      ${afterUrl ? `<span class="cmp-tag is-after">${esc(aLbl)}</span>` : ""}
      <span class="cmp-zoom-tag mono" data-cmp-ztag hidden>1.0×</span>
      <div class="cmp-busy" data-cmp-busy ${busy ? "" : "hidden"}>${esc(busyText || tOr("compare.rendering", "Rendering preview…"))}</div>
    </div>`;
}

export function bindCompareView(root, id, { initialSplit = 0.5 } = {}) {
  const wrap = root.querySelector(`#${id}`) || document.getElementById(id);
  if (!wrap) return null;

  let split = Math.max(0.02, Math.min(0.98, initialSplit));
  let zoom = 1.0;
  let px = 0;
  let py = 0;
  let dragMode = ""; // "split" | "pan"
  let sx = 0, sy = 0, spx = 0, spy = 0;

  const apply = () => {
    const b = wrap.querySelector("[data-cmp-before]");
    const a = wrap.querySelector("[data-cmp-after]");
    const div = wrap.querySelector("[data-cmp-div]");
    const ztag = wrap.querySelector("[data-cmp-ztag]");
    const hasBoth = Boolean(div);
    const tf = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) scale(${zoom.toFixed(3)})`;
    if (a) a.style.transform = tf;
    if (b) {
      b.style.transform = tf;
      if (hasBoth) {
        // Compute clip-path in element space so divider always lines up with the vertical line even when zoomed/panned
        const w = wrap.clientWidth || 1;
        const cutScreen = split * w;
        const localX = (cutScreen - w * 0.5 - px) / zoom + w * 0.5;
        const pctRight = Math.max(0, Math.min(100, (1 - localX / w) * 100));
        b.style.clipPath = `inset(0 ${pctRight.toFixed(2)}% 0 0)`;
      } else {
        b.style.clipPath = "";
      }
    }
    if (div) div.style.left = `${(split * 100).toFixed(2)}%`;
    if (ztag) {
      ztag.hidden = zoom <= 1.01;
      ztag.textContent = `${zoom.toFixed(1)}×`;
    }
    wrap.style.cursor = dragMode === "pan" ? "grabbing" : zoom > 1.05 ? "grab" : hasBoth ? "ew-resize" : "default";
  };

  wrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const r = wrap.getBoundingClientRect();
    const divX = r.left + split * r.width;
    const nearDiv = wrap.querySelector("[data-cmp-div]") && Math.abs(e.clientX - divX) <= 26;
    if (e.button === 1 || (zoom > 1.05 && !nearDiv)) {
      dragMode = "pan";
      sx = e.clientX; sy = e.clientY; spx = px; spy = py;
    } else if (wrap.querySelector("[data-cmp-div]")) {
      dragMode = "split";
      split = Math.max(0.01, Math.min(0.99, (e.clientX - r.left) / Math.max(1, r.width)));
    } else {
      return;
    }
    wrap.setPointerCapture?.(e.pointerId);
    apply();
  });

  wrap.addEventListener("pointermove", (e) => {
    if (!dragMode) return;
    const r = wrap.getBoundingClientRect();
    if (dragMode === "split") {
      split = Math.max(0.01, Math.min(0.99, (e.clientX - r.left) / Math.max(1, r.width)));
    } else if (dragMode === "pan") {
      const limX = (r.width * (zoom - 1)) * 0.55;
      const limY = (r.height * (zoom - 1)) * 0.55;
      px = Math.max(-limX, Math.min(limX, spx + (e.clientX - sx)));
      py = Math.max(-limY, Math.min(limY, spy + (e.clientY - sy)));
    }
    apply();
  });

  const endDrag = () => { dragMode = ""; apply(); };
  wrap.addEventListener("pointerup", endDrag);
  wrap.addEventListener("pointercancel", endDrag);

  wrap.addEventListener("wheel", (e) => {
    if (!wrap.querySelector("img")) return;
    e.preventDefault();
    e.stopPropagation();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const next = Math.max(1.0, Math.min(8.0, zoom * factor));
    if (next <= 1.02) {
      zoom = 1.0; px = 0; py = 0;
    } else {
      const r = wrap.getBoundingClientRect();
      const ox = e.clientX - (r.left + r.width * 0.5);
      const oy = e.clientY - (r.top + r.height * 0.5);
      const k = next / zoom;
      px = ox - (ox - px) * k;
      py = oy - (oy - py) * k;
      zoom = next;
    }
    apply();
  }, { passive: false });

  wrap.addEventListener("dblclick", () => {
    zoom = 1.0; px = 0; py = 0; split = 0.5;
    apply();
  });

  apply();
  return {
    setBusy(on, text) {
      const el = wrap.querySelector("[data-cmp-busy]");
      if (!el) return;
      el.hidden = !on;
      if (text) el.textContent = text;
    },
    resetView() { zoom = 1; px = 0; py = 0; split = 0.5; apply(); },
  };
}

/** Compute exact v3 `upscale.out_size(w, h, scaleKey)` even output dimensions. */
export function computeUpscaleOutSize(w, h, scaleKey) {
  if (!w || !h || w <= 0 || h <= 0) return null;
  const s = String(scaleKey || "2x");
  let mult = 2.0;
  if (s === "2" || s === "2x") mult = 2.0;
  else if (s === "3" || s === "3x") mult = 3.0;
  else if (s === "4" || s === "4x") mult = 4.0;
  else if (s === "1080" || s === "1440" || s === "2160") {
    const target = Number(s);
    const shortSide = Math.min(w, h);
    mult = Math.max(1.0, Math.min(8.0, target / shortSide));
  }
  const even = (v) => Math.max(2, Math.round(v / 2) * 2);
  return { w2: even(w * mult), h2: even(h * mult) };
}
