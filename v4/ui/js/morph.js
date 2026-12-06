/**
 * Amara Suite v4.0 — Exact 1:1 port of:
 *  - `amara/widgets/morph.py` ("Keynote Magic Move / Manim TransformMatchingShapes", 650ms)
 *  - `amara/widgets/write.py` ("Manim Write" self-drawing greeting title, once per session)
 *  - `amara/widgets/rise.py`  ("bar_to_card" spring ResultCard emergence + self-drawing CheckDraw)
 *  - `amara/widgets/feel.py`  ("crossfade" smooth theme/language curtain)
 */

const MOVE = 0.80;
const STAGGER = 0.045;
const STEADY_PX = 6.0;
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

function easeIO(t) {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function easeOut(t) {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

function smooth(a, b, t) {
  if (b <= a) return t >= b ? 1 : 0;
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

export function spring(t, w = 7.5) {
  const x = Math.max(0, Math.min(1, t));
  const end = 1 - (1 + w) * Math.exp(-w);
  return (1 - (1 + w * x) * Math.exp(-w * x)) / end;
}

function measureGlyphs(el) {
  if (!el || !el.isConnected) return null;
  const text = (el.textContent || "").trim();
  if (!text || RTL_RE.test(text) || document.documentElement.dir === "rtl") return null;
  const node = el.firstChild;
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const raw = node.textContent || "";
  const fullRect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
  if (fullRect.height > lineH * 1.65) return null; // wrapped multi-line title

  const range = document.createRange();
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/\s/.test(ch)) continue;
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const r = range.getBoundingClientRect();
    if (r.width > 0.1 && r.height > 0.1) {
      out.push({ ch, x: r.left, y: r.top, w: r.width, h: r.height });
    }
  }
  return out.length ? { glyphs: out, font: `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, color: cs.color, size: parseFloat(cs.fontSize) } : null;
}

function matchLetters(oldG, newG) {
  const used = new Set();
  const out = [];
  const nOld = Math.max(1, oldG.length);
  const nNew = Math.max(1, newG.length);
  for (let j = 0; j < newG.length; j++) {
    const ch = newG[j].ch;
    const want = j / nNew;
    let best = null, bestD = 9;
    for (const exact of [true, false]) {
      for (let i = 0; i < oldG.length; i++) {
        if (used.has(i)) continue;
        const ok = exact ? oldG[i].ch === ch : oldG[i].ch.toLowerCase() === ch.toLowerCase();
        if (ok) {
          const d = Math.abs(i / nOld - want);
          if (d < bestD) { best = i; bestD = d; }
        }
      }
      if (best !== null) break;
    }
    if (best !== null) used.add(best);
    out.push([best, j]);
  }
  const leftoverOld = [];
  for (let i = 0; i < oldG.length; i++) if (!used.has(i)) leftoverOld.push(i);
  return { pairs: out, leftoverOld };
}

function collectParts(ws) {
  const wsRect = ws.getBoundingClientRect();
  const els = ws.querySelectorAll(
    ".page-title, .home-greeting, .page-sub, .preset-btn-wrap, .glass-stage, .drop-zone, .file-chip, .mode-row, .card, .btn-primary[data-morph='primary'], .page-primary-row"
  );
  const parts = [];
  els.forEach((el) => {
    // Skip nested cards inside another card
    if (el.classList.contains("card") && el.parentElement?.closest(".card")) return;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    if (r.bottom < wsRect.top - 40 || r.top > wsRect.bottom + 40) return;

    let kind = el.dataset.morph || "";
    if (!kind) {
      if (el.classList.contains("page-title") || el.classList.contains("home-greeting")) kind = "title";
      else if (el.classList.contains("page-sub")) kind = "sub";
      else if (el.classList.contains("preset-btn-wrap")) kind = "action";
      else if (el.classList.contains("glass-stage") || el.classList.contains("drop-zone")) kind = "drop";
      else if (el.classList.contains("file-chip")) kind = "chip";
      else if (el.classList.contains("mode-row")) kind = "mode";
      else if (el.classList.contains("card")) kind = "card";
      else if (el.classList.contains("page-primary-row") || el.classList.contains("btn-primary")) kind = "primary";
    }
    if (!kind) return;

    const item = {
      kind,
      el,
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      glyphInfo: kind === "title" ? measureGlyphs(el) : null,
      text: kind === "title" || kind === "sub" ? el.textContent : "",
    };
    parts.push(item);
  });
  parts.sort((a, b) => Math.round(a.rect.top / 8) - Math.round(b.rect.top / 8) || a.rect.left - b.rect.left);
  return parts;
}

let activeMorphCleanup = null;

export function captureMorph(ws) {
  if (activeMorphCleanup) {
    activeMorphCleanup();
    activeMorphCleanup = null;
  }
  const parts = collectParts(ws);
  if (!parts.length) return null;
  const clones = parts.map((p) => ({
    kind: p.kind,
    rect: p.rect,
    glyphInfo: p.glyphInfo,
    isGlassDrop: p.el.classList.contains("glass-stage") || p.el.classList.contains("is-glass-drop"),
    bg: getComputedStyle(p.el).backgroundColor,
    border: getComputedStyle(p.el).borderColor,
    radius: getComputedStyle(p.el).borderRadius,
    text: p.text,
  }));
  return clones;
}

function nearRect(a, b, px = STEADY_PX) {
  return (
    Math.abs(a.left - b.left) <= px &&
    Math.abs(a.top - b.top) <= px &&
    Math.abs(a.width - b.width) <= px &&
    Math.abs(a.height - b.height) <= px
  );
}

/**
 * Play Keynote Magic Move / Manim TransformMatchingShapes transition between captured old page and new DOM.
 */
export function playMorph(oldParts, ws, durationMs = 540) {
  if (!oldParts || !oldParts.length) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const newParts = collectParts(ws);
  if (!newParts.length) return;

  const usedOld = new Set();
  const pairs = [];
  const onlyNew = [];

  for (const b of newParts) {
    let found = -1;
    for (let i = 0; i < oldParts.length; i++) {
      if (!usedOld.has(i) && oldParts[i].kind === b.kind) {
        found = i;
        break;
      }
    }
    if (found >= 0) {
      usedOld.add(found);
      pairs.push([oldParts[found], b]);
    } else {
      onlyNew.push(b);
    }
  }

  // Create lightweight overlay layer for flying title glyphs + exiting ghosts
  const layer = document.createElement("div");
  layer.className = "morph-layer";
  document.body.appendChild(layer);

  const animatedEls = [];
  const start = performance.now();
  let titleJob = null;

  // 1. Handle matched pairs
  pairs.forEach(([a, b], idx) => {
    const el = b.el;
    const delayFrac = Math.min(0.18, idx * STAGGER);
    const delayMs = delayFrac * durationMs;
    const durMs = Math.max(180, durationMs * MOVE);

    // Individual flying title glyphs (exact `morph.py` match_letters!)
    if (a.kind === "title" && a.glyphInfo && b.glyphInfo && a.text !== b.text) {
      const { pairs: gPairs, leftoverOld } = matchLetters(a.glyphInfo.glyphs, b.glyphInfo.glyphs);
      el.style.visibility = "hidden";
      animatedEls.push(() => { el.style.visibility = ""; });

      const nodes = [];
      const mkSpan = (ch, info) => {
        const sp = document.createElement("span");
        sp.className = "morph-glyph";
        sp.textContent = ch;
        sp.style.font = info.font;
        sp.style.color = info.color;
        layer.appendChild(sp);
        return sp;
      };

      const totalG = Math.max(1, gPairs.length);
      for (const [oi, nj] of gPairs) {
        const ng = b.glyphInfo.glyphs[nj];
        if (oi !== null) {
          const og = a.glyphInfo.glyphs[oi];
          const sp = mkSpan(ng.ch, b.glyphInfo);
          const lag = (nj / totalG) * 0.18;
          const arc = Math.min(18, Math.abs(ng.x - og.x) * 0.08) * (nj % 2 === 0 ? -1 : 1);
          nodes.push({ type: "fly", sp, ox: og.x, oy: og.y, nx: ng.x, ny: ng.y, lag, arc });
        } else {
          const sp = mkSpan(ng.ch, b.glyphInfo);
          nodes.push({ type: "in", sp, nx: ng.x, ny: ng.y, lag: 0.25 + (nj / totalG) * 0.22 });
        }
      }
      for (const oi of leftoverOld) {
        const og = a.glyphInfo.glyphs[oi];
        const sp = mkSpan(og.ch, a.glyphInfo);
        nodes.push({ type: "out", sp, ox: og.x, oy: og.y, lag: (oi / Math.max(1, a.glyphInfo.glyphs.length)) * 0.1 });
      }
      titleJob = { el, nodes, dur: durationMs * 0.92 };
      return;
    }

    // Steady DropZone: box does not move, only inner demo/text crossfades smoothly!
    if (a.kind === "drop" && nearRect(a.rect, b.rect)) {
      const anim = el.animate([{ opacity: 0.35 }, { opacity: 1 }], {
        duration: 240,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      });
      animatedEls.push(() => anim.cancel());
      return;
    }

    // FLIP spatial glide & subtle scale from old rect -> new rect
    const dx = a.rect.left - b.rect.left;
    const dy = a.rect.top - b.rect.top;
    const sx = Math.max(0.72, Math.min(1.38, a.rect.width / Math.max(1, b.rect.width)));
    const sy = Math.max(0.58, Math.min(1.55, a.rect.height / Math.max(1, b.rect.height)));

    if (a.kind === "card" || a.kind === "drop") {
      // Box shell morphs smoothly via ghost frame if size differs noticeably, while new interior fades in cleanly
      const ghost = document.createElement("div");
      ghost.className = "morph-box-ghost";
      ghost.style.left = `${a.rect.left}px`;
      ghost.style.top = `${a.rect.top}px`;
      ghost.style.width = `${a.rect.width}px`;
      ghost.style.height = `${a.rect.height}px`;
      ghost.style.borderRadius = a.kind === "drop" ? "16px" : "18px";
      ghost.style.background = a.isGlassDrop ? "transparent" : (a.bg || "rgba(0,0,0,0.62)");
      ghost.style.border = `1px solid ${a.isGlassDrop ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.08)"}`;
      layer.appendChild(ghost);

      const gAnim = ghost.animate(
        [
          { left: `${a.rect.left}px`, top: `${a.rect.top}px`, width: `${a.rect.width}px`, height: `${a.rect.height}px`, opacity: 0.92 },
          { left: `${b.rect.left}px`, top: `${b.rect.top}px`, width: `${b.rect.width}px`, height: `${b.rect.height}px`, opacity: 0.0 },
        ],
        { duration: durMs, delay: delayMs, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "forwards" }
      );
      animatedEls.push(() => gAnim.cancel());

      const cAnim = el.animate(
        [
          { opacity: 0, transform: `translate(${Math.round(dx * 0.25)}px, ${Math.round(dy * 0.25 + 6)}px)` },
          { opacity: 0, offset: 0.22 },
          { opacity: 1, transform: "translate(0px, 0px)" },
        ],
        { duration: durMs, delay: delayMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" }
      );
      animatedEls.push(() => cAnim.cancel());
    } else {
      const anim = el.animate(
        [
          { opacity: 0.15, transformOrigin: "top left", transform: `translate(${Math.round(dx * 0.55)}px, ${Math.round(dy * 0.55)}px) scale(${a.kind === "primary" ? 1 : (1 + (sx - 1) * 0.12)}, ${a.kind === "primary" ? 1 : (1 + (sy - 1) * 0.12)})` },
          { opacity: 1, transformOrigin: "top left", transform: "translate(0px, 0px) scale(1, 1)" },
        ],
        { duration: durMs * 0.85, delay: delayMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" }
      );
      animatedEls.push(() => anim.cancel());
    }
  });

  // 2. Unmatched new elements rise gently from below with stagger
  onlyNew.forEach((b, i) => {
    const anim = b.el.animate(
      [
        { opacity: 0, transform: "translateY(14px) scale(0.985)" },
        { opacity: 1, transform: "translateY(0px) scale(1)" },
      ],
      {
        duration: Math.round(durationMs * 0.62),
        delay: Math.min(200, 50 + i * 42),
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      }
    );
    animatedEls.push(() => anim.cancel());
  });

  // 3. Drive per-frame flying title letters along parabolic arcs
  let raf = 0;
  let timer = 0;
  const finish = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    clearTimeout(timer);
    if (titleJob) titleJob.el.style.visibility = "";
    animatedEls.forEach((fn) => { try { fn(); } catch {} });
    layer.remove();
    if (activeMorphCleanup === finish) activeMorphCleanup = null;
  };
  activeMorphCleanup = finish;

  if (titleJob) {
    const step = (now) => {
      const t = Math.min(1, (now - start) / titleJob.dur);
      for (const n of titleJob.nodes) {
        if (n.type === "fly") {
          const lt = Math.max(0, Math.min(1, (t - n.lag) / Math.max(0.2, 1 - n.lag)));
          const k = easeIO(lt);
          const x = n.ox + (n.nx - n.ox) * k;
          const y = n.oy + (n.ny - n.oy) * k + Math.sin(k * Math.PI) * n.arc;
          n.sp.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
          n.sp.style.opacity = "1";
        } else if (n.type === "in") {
          const a = smooth(n.lag, Math.min(1, n.lag + 0.36), t);
          const y = n.ny + (1 - easeOut(a)) * 8;
          n.sp.style.transform = `translate3d(${n.nx.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
          n.sp.style.opacity = a.toFixed(3);
        } else {
          const a = 1 - smooth(n.lag, n.lag + 0.32, t);
          const y = n.oy - (1 - a) * 8;
          n.sp.style.transform = `translate3d(${n.ox.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
          n.sp.style.opacity = a.toFixed(3);
        }
      }
      if (t < 1) {
        raf = requestAnimationFrame(step);
      } else {
        titleJob.el.style.visibility = "";
        titleJob.nodes.forEach((n) => n.sp.remove());
      }
    };
    raf = requestAnimationFrame(step);
  }

  timer = setTimeout(finish, durationMs + 140);
}

/**
 * Manim `Write` greeting animation (`amara/widgets/write.py`):
 * Once per session, reveals each letter of Home's serif question via stroke outline -> ink fill.
 */
let writePlayed = false;
export function playWriteLabel(el, enabled = true) {
  if (!el || writePlayed || !enabled) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (document.documentElement.dir === "rtl") return;
  const text = (el.textContent || "").trim();
  if (!text || RTL_RE.test(text)) return;
  writePlayed = true;

  const chars = Array.from(text);
  el.textContent = "";
  const total = Math.max(1, chars.length);
  const frag = document.createDocumentFragment();

  chars.forEach((ch, i) => {
    if (ch === " ") {
      frag.appendChild(document.createTextNode(" "));
      return;
    }
    const sp = document.createElement("span");
    sp.className = "write-ch";
    sp.textContent = ch;
    sp.style.animationDelay = `${Math.round((i / total) * 620 + 80)}ms`;
    frag.appendChild(sp);
  });
  el.appendChild(frag);

  // Restore single clean text node once animation finishes so Magic Move glyph matching works cleanly!
  setTimeout(() => {
    if (el.isConnected) el.textContent = text;
  }, 1550);
}

/**
 * Exact `amara/widgets/rise.py` bar_to_card emergence + self-drawing circular CheckDraw SVG!
 */
export function playBarToCard(barEl, cardEl, enabled = true) {
  if (!cardEl || !enabled) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const br = barEl?.getBoundingClientRect();
  const cr = cardEl.getBoundingClientRect();
  if (!cr.width || !cr.height) return;

  if (br && br.width > 10) {
    const pill = document.createElement("div");
    pill.className = "rise-pill";
    document.body.appendChild(pill);
    const start = performance.now();
    const MS = 680;
    const cs = getComputedStyle(document.documentElement);
    const green = (cs.getPropertyValue("--success") || "#4ade80").trim();
    const cardBg = (cs.getPropertyValue("--card") || "rgba(0,0,0,0.62)").trim();

    cardEl.style.opacity = "0";
    const step = (now) => {
      const t = Math.min(1, (now - start) / MS);
      const gy = spring(Math.min(1, t / 0.55));
      const gh = spring(Math.max(0, (t - 0.12) / 0.88));
      const gw = spring(t);
      const x = br.left + (cr.left - br.left) * gw;
      const y = br.top + (cr.top - br.top) * gy;
      const w = br.width + (cr.width - br.width) * gw;
      const h = Math.max(3, br.height + (cr.height - br.height) * gh);
      const rad = Math.min(h * 0.5, 14);
      const c = smooth(0, 0.28, t);
      const alpha = 1 - smooth(0.76, 1.0, t);

      pill.style.left = `${x.toFixed(1)}px`;
      pill.style.top = `${y.toFixed(1)}px`;
      pill.style.width = `${w.toFixed(1)}px`;
      pill.style.height = `${h.toFixed(1)}px`;
      pill.style.borderRadius = `${rad.toFixed(1)}px`;
      pill.style.opacity = alpha.toFixed(3);
      pill.style.background = c < 0.5 ? green : cardBg;
      pill.style.boxShadow = c < 0.35 ? `0 0 18px rgba(74,222,128,${(0.32 * (1 - c * 2.8)).toFixed(2)})` : "none";
      cardEl.style.opacity = smooth(0.22, 0.68, t).toFixed(3);

      if (t < 1) requestAnimationFrame(step);
      else {
        pill.remove();
        cardEl.style.opacity = "";
      }
    };
    requestAnimationFrame(step);
  } else {
    cardEl.animate(
      [{ opacity: 0, transform: "translateY(10px) scale(0.98)" }, { opacity: 1, transform: "none" }],
      { duration: 360, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }
}

/**
 * Smooth full-window curtain dissolve (`feel.crossfade`) for theme / Ufuk / language changes.
 */
export function flashCurtain(enabled = true) {
  if (!enabled || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const bg = (getComputedStyle(document.documentElement).getPropertyValue("--bg") || "#000000").trim();
  const c = document.createElement("div");
  c.className = "theme-curtain";
  c.style.background = bg;
  document.body.appendChild(c);
  const a = c.animate([{ opacity: 0.42 }, { opacity: 0 }], {
    duration: 280,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    fill: "forwards",
  });
  a.onfinish = () => c.remove();
}
