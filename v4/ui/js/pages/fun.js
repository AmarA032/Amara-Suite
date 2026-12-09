/**
 * Amara Suite v4.0 — Exact 1:1 v3.0.0 Fun Mini-Games:
 *  - Love Match (`23_love.png`) — 2 stacked cards, pink heart divider, centered Calculate, giant serif `?` -> rolling %
 *  - Coin Flip (`24_coin.png`) — exact `amara/widgets/coin.py` brushed metallic gold coin + embossed double rim + Flip
 *  - Random & Dice (`25_random.png`) — 2 stacked cards (Random number + crisp vector Dice 1..6)
 *  - Name Wheel (`26_wheel.png`) — 2-col 3:2 lush HSV wheel, teardrop top pin, dark hub, radial bold text, Shuffle
 *  - Minesweeper (`27_mines.png`) — 2 stacked cards (Difficulty Easy/Medium/Hard/Custom + New game, raised dark tiles)
 *  - Snake (`28_snake.png`) — 2 stacked cards, capsule snake with 2 tiny dark eyes, glowing orb, serif overlay
 */
import { shakeError, sounds } from "../feel.js";
import {
  esc,
  hooks,
  iconSpan,
  pageHeaderHtml,
  pageWrapClass,
  primaryLabel,
  showToast,
  state,
  tOr,
  toggleRowHtml,
} from "../core.js";

function funState() {
  if (!state.fun) {
    state.fun = {
      love: { a: "", b: "", pct: null, shownPct: 0, msg: "" },
      coin: { heads: 0, tails: 0, angle: 0, lift: 0, flipping: false, side: "heads" },
      rand: { min: 1, max: 100, count: 1, noRepeat: true, result: "—", diceCount: 2, dice: [1, 6], rolling: false },
      wheel: {
        text: "Pizza\nBurger\nSushi\nTacos\nPasta\nSalad",
        rotation: 0,
        spinning: false,
        winner: "",
        removeWin: false,
        flap: 0,
      },
      mines: {
        diff: "easy",
        rows: 9,
        cols: 9,
        total: 10,
        grid: [],
        started: false,
        over: false,
        won: false,
        sec: 0,
        best: { easy: null, medium: null, hard: null, custom: null },
        timerId: 0,
      },
      snake: {
        speed: "normal",
        walls: true,
        grid: 20,
        body: [{ x: 10, y: 12 }, { x: 9, y: 12 }, { x: 8, y: 12 }],
        dir: { x: 1, y: 0 },
        nextDir: { x: 1, y: 0 },
        food: { x: 15, y: 12 },
        started: false,
        paused: false,
        over: false,
        score: 0,
        best: 0,
        timerId: 0,
      },
    };
  }
  return state.fun;
}

/* =========================================================================
   1. LOVE MATCH (`23_love.png`)
   ========================================================================= */
function loveHash(a, b) {
  const pair = [a.trim().toLowerCase(), b.trim().toLowerCase()].sort().join("|");
  let h = 2166136261;
  for (let i = 0; i < pair.length; i++) {
    h ^= pair.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 101);
}

function loveVerdict(pct) {
  if (pct >= 90) return tOr("love.l5", "Made for each other, sparks everywhere.");
  if (pct >= 75) return tOr("love.l4", "Strong chemistry and natural harmony.");
  if (pct >= 55) return tOr("love.l3", "Good match with plenty of fun potential.");
  if (pct >= 35) return tOr("love.l2", "Different vibes, opposites can still attract.");
  return tOr("love.l1", "Better as great friends.");
}

export function renderLove(ws) {
  const lv = funState().love;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("love")}

      <div class="card">
        <div class="love-input-row">
          <input type="text" id="lv-a" class="line-input" aria-label="${esc(tOr("love.you", "Your name"))}" value="${esc(lv.a)}" placeholder="${esc(tOr("love.you", "Your name"))}" autocomplete="off" />
          <svg class="love-heart-badge" width="22" height="22" viewBox="0 0 24 24" fill="#ff5d9e" aria-hidden="true">
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
          </svg>
          <input type="text" id="lv-b" class="line-input" aria-label="${esc(tOr("love.them", "Their name"))}" value="${esc(lv.b)}" placeholder="${esc(tOr("love.them", "Their name"))}" autocomplete="off" />
        </div>
        <div style="text-align:center">
          <button type="button" class="btn-primary" id="lv-go" data-morph="primary">${esc(primaryLabel(tOr("love.calc", "Calculate")))}</button>
        </div>
      </div>

      <div class="card love-result-card">
        <div class="love-hero-mark" id="lv-num" style="${lv.pct !== null ? "color:#ff6392" : ""}">
          ${lv.pct === null ? "?" : `${lv.shownPct}%`}
        </div>
        ${
          lv.pct !== null
            ? `<div class="progress-track" style="max-width:300px;margin:4px 0"><div class="progress-fill" id="lv-bar" style="width:${lv.shownPct}%;background:linear-gradient(90deg,#ff5d9e,#ff9472)"></div></div>`
            : `<div id="lv-bar" hidden></div>`
        }
        <p class="muted-text" id="lv-msg" style="margin:0;font-size:0.9333rem">
          ${lv.pct === null ? esc(tOr("love.empty", "Type both names to see the result…")) : esc(lv.msg)}
        </p>
      </div>
    </div>
  `;

  const inA = document.getElementById("lv-a");
  const inB = document.getElementById("lv-b");
  inA.addEventListener("input", () => { lv.a = inA.value; });
  inB.addEventListener("input", () => { lv.b = inB.value; });

  const runCalc = () => {
    if (!lv.a.trim() || !lv.b.trim()) {
      shakeError(!lv.a.trim() ? inA : inB);
      showToast("Type both names first.");
      return;
    }
    const target = loveHash(lv.a, lv.b);
    lv.pct = target;
    lv.msg = loveVerdict(target);
    sounds.click();
    if (state.settings.animations === false) {
      lv.shownPct = target;
      hooks.renderPage();
      return;
    }
    lv.shownPct = 0;
    hooks.renderPage();
    const start = performance.now();
    const DUR = 720;
    const step = (now) => {
      const k = Math.min(1, (now - start) / DUR);
      const e = 1 - Math.pow(1 - k, 3);
      lv.shownPct = Math.round(target * e);
      const numEl = document.getElementById("lv-num");
      const barEl = document.getElementById("lv-bar");
      if (numEl) numEl.textContent = `${lv.shownPct}%`;
      if (barEl) barEl.style.width = `${lv.shownPct}%`;
      if (k < 1) requestAnimationFrame(step);
      else if (target >= 75) sounds.success();
    };
    requestAnimationFrame(step);
  };

  document.getElementById("lv-go").addEventListener("click", runCalc);
  inA.addEventListener("keydown", (e) => { if (e.key === "Enter") inB.focus(); });
  inB.addEventListener("keydown", (e) => { if (e.key === "Enter") runCalc(); });
}

/* =========================================================================
   2. COIN FLIP (`24_coin.png`) — Exact `amara/widgets/coin.py` paint math
   ========================================================================= */
function drawCoinCanvas(cv, angle, lift) {
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = 320, h = 280;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const r = Math.min(w, h) * 0.34;
  const cx = w * 0.5;
  const cy = h * 0.52 - lift * h * 0.22;

  // Ground shadow
  const sh = 1 - lift * 0.6;
  ctx.fillStyle = `rgba(0,0,0,${(0.35 * sh).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, h * 0.52 + r + 18, r * 0.78 * sh, r * 0.14 * sh, 0, 0, Math.PI * 2);
  ctx.fill();

  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const squash = Math.abs(cos);
  const front = cos >= 0;
  const rx = r;
  const ry = Math.max(2.5, r * squash);

  // Edge thickness rim
  ctx.fillStyle = "#b8860b";
  ctx.beginPath();
  ctx.ellipse(cx, cy + 4 * (1 - squash) + 3.5, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();

  // Metallic gold face
  const g = ctx.createRadialGradient(cx - rx * 0.3, cy - ry * 0.4, 2, cx, cy, r * 1.38);
  g.addColorStop(0, "#fff3b0");
  g.addColorStop(0.5, front ? "#f6c945" : "#e9b73a");
  g.addColorStop(1, "#c99416");
  ctx.fillStyle = g;
  ctx.strokeStyle = "#a87808";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (squash > 0.14) {
    ctx.strokeStyle = "rgba(120, 80, 0, 0.62)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.82, ry * 0.82, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, squash);
    ctx.fillStyle = "rgb(110, 70, 0)";
    ctx.font = `400 ${Math.round(r * 0.31)}px "AmaraDisplay", Georgia, serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(front ? tOr("coin.heads", "HEADS").toUpperCase() : tOr("coin.tails", "TAILS").toUpperCase(), 0, 2);
    ctx.restore();
  }
}

export function renderCoin(ws) {
  const cn = funState().coin;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("coin")}

      <div class="card" style="display:flex;flex-direction:column;align-items:center;padding:34px 24px 22px">
        <canvas id="coin-cv" style="width:320px;max-width:100%;height:280px;cursor:pointer"></canvas>
        <p class="muted-text" id="coin-st" style="margin:6px 0 0;font-size:0.9185rem">
          ${esc(tOr("coin.stats", "Heads: {h} · Tails: {t}", { h: cn.heads, t: cn.tails }))}
        </p>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="coin-go" ${cn.flipping ? "disabled" : ""}>${esc(primaryLabel(tOr("coin.flip", "Flip")))}</button>
        ${cn.heads + cn.tails > 0 ? `<button type="button" class="btn-ghost" id="coin-rst">${esc(tOr("pomo.reset", "Reset"))}</button>` : ""}
      </div>
    </div>
  `;

  const cv = document.getElementById("coin-cv");
  drawCoinCanvas(cv, cn.angle, cn.lift);

  const flip = () => {
    if (cn.flipping) return;
    cn.flipping = true;
    sounds.click();
    const res = Math.random() < 0.5 ? "heads" : "tails";
    const spins = (4 + Math.floor(Math.random() * 3)) * 360;
    const base = ((cn.angle % 360) + 360) % 360;
    const target = res === "heads" ? 0 : 180;
    const to = base + spins + ((target - base + 360) % 360);
    const dur = state.settings.animations === false ? 80 : 1280;
    const start = performance.now();
    document.getElementById("coin-go").disabled = true;

    const step = (now) => {
      const v = Math.min(1, (now - start) / dur);
      const ease = 1 - Math.pow(1 - v, 3);
      cn.angle = base + (to - base) * ease;
      cn.lift = Math.sin(Math.PI * Math.min(1, v * 1.15));
      drawCoinCanvas(document.getElementById("coin-cv"), cn.angle, cn.lift);
      if (v < 1) requestAnimationFrame(step);
      else {
        cn.flipping = false;
        cn.lift = 0;
        cn.side = res;
        if (res === "heads") cn.heads += 1;
        else cn.tails += 1;
        sounds.success();
        if (state.activePage === "coin") hooks.renderPage();
      }
    };
    requestAnimationFrame(step);
  };

  cv.addEventListener("click", flip);
  document.getElementById("coin-go").addEventListener("click", flip);
  document.getElementById("coin-rst")?.addEventListener("click", () => { cn.heads = 0; cn.tails = 0; hooks.renderPage(); });
}

/* =========================================================================
   3. RANDOM & DICE (`25_random.png`) — Exact 2 stacked cards
   ========================================================================= */
const DIE_PIPS = {
  1: [[24, 24]],
  2: [[14, 14], [34, 34]],
  3: [[14, 14], [24, 24], [34, 34]],
  4: [[14, 14], [34, 14], [14, 34], [34, 34]],
  5: [[14, 14], [34, 14], [24, 24], [14, 34], [34, 34]],
  6: [[14, 13], [34, 13], [14, 24], [34, 24], [14, 35], [34, 35]],
};

function dieSvg(face) {
  const pips = DIE_PIPS[face] || DIE_PIPS[1];
  return `
    <svg class="die-svg-v3" viewBox="0 0 48 48" aria-label="Die ${face}">
      <rect x="4" y="4" width="40" height="40" rx="4" fill="none" stroke="var(--text)" stroke-width="3.4" />
      ${pips.map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="3.4" fill="var(--text)" />`).join("")}
    </svg>`;
}

export function renderRandom(ws) {
  const r = funState().rand;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("random")}

      <div class="card">
        <h2 class="section-title">${esc(tOr("rnd.number", "Random number"))}</h2>
        <div class="row-inline" style="gap:24px;margin-bottom:16px;flex-wrap:wrap">
          <div class="row-inline" style="gap:10px">
            <label for="rn-min" class="muted-text" style="font-size:0.9185rem">${esc(tOr("rnd.min", "Min"))}</label>
            <input type="number" id="rn-min" class="line-input mono" value="${r.min}" style="width:108px" />
          </div>
          <div class="row-inline" style="gap:10px">
            <label for="rn-max" class="muted-text" style="font-size:0.9185rem">${esc(tOr("rnd.max", "Max"))}</label>
            <input type="number" id="rn-max" class="line-input mono" value="${r.max}" style="width:108px" />
          </div>
          <div class="row-inline" style="gap:10px">
            <label for="rn-cnt" class="muted-text" style="font-size:0.9185rem">${esc(tOr("rnd.count", "Count"))}</label>
            <input type="number" id="rn-cnt" class="line-input mono" min="1" max="50" value="${r.count}" style="width:74px" />
          </div>
        </div>

        ${toggleRowHtml("rn-nr", tOr("rnd.unique", "No repeats"), r.noRepeat)}

        <div class="v3-big-num" id="rn-out" style="font-size:${r.result.length > 16 ? "24px" : "44px"};min-height:56px;margin:20px 0 22px">
          ${esc(r.result === "—" ? "–" : r.result)}
        </div>

        <button type="button" class="btn-primary" id="rn-go" data-morph="primary">${esc(primaryLabel(tOr("rnd.generate", "Generate")))}</button>
      </div>

      <div class="card">
        <h2 class="section-title">${esc(tOr("rnd.dice", "Dice"))}</h2>
        <div class="inline-seg-row">
          <span class="inline-lbl">${esc(tOr("rnd.dice_count", "Number of dice"))}</span>
          <div class="segmented" data-seg-key="rn-dc">
            ${[1, 2, 3, 4, 5, 6].map((n) => `<button type="button" class="seg-btn" data-dc="${n}" aria-pressed="${r.diceCount === n}">${n}</button>`).join("")}
          </div>
        </div>

        <div class="dice-row-v3" id="rn-dice-row">
          ${r.dice.slice(0, r.diceCount).map((f) => dieSvg(f)).join("")}
        </div>

        <button type="button" class="btn-primary" id="rn-roll">${esc(primaryLabel(tOr("rnd.roll", "Roll")))}</button>
      </div>
    </div>
  `;

  document.getElementById("rn-min").addEventListener("change", (e) => { r.min = parseInt(e.target.value, 10) || 0; });
  document.getElementById("rn-max").addEventListener("change", (e) => { r.max = parseInt(e.target.value, 10) || 100; });
  document.getElementById("rn-cnt").addEventListener("change", (e) => { r.count = Math.max(1, Math.min(50, parseInt(e.target.value, 10) || 1)); });
  document.getElementById("rn-nr").addEventListener("click", () => { r.noRepeat = !r.noRepeat; sounds.toggle(r.noRepeat); hooks.renderPage(); });

  document.getElementById("rn-go").addEventListener("click", () => {
    const lo = Math.min(r.min, r.max);
    const hi = Math.max(r.min, r.max);
    const span = hi - lo + 1;
    const n = r.noRepeat ? Math.min(r.count, span) : r.count;
    const out = [];
    const used = new Set();
    while (out.length < n) {
      const v = lo + Math.floor(Math.random() * span);
      if (r.noRepeat && used.has(v)) continue;
      used.add(v);
      out.push(v);
    }
    r.result = out.join(" · ");
    sounds.click();
    hooks.renderPage();
  });

  ws.querySelectorAll("[data-dc]").forEach((b) => {
    b.addEventListener("click", () => {
      r.diceCount = Number(b.dataset.dc);
      while (r.dice.length < r.diceCount) r.dice.push(1 + Math.floor(Math.random() * 6));
      sounds.click();
      hooks.renderPage();
    });
  });

  document.getElementById("rn-roll").addEventListener("click", () => {
    sounds.click();
    let ticks = state.settings.animations === false ? 1 : 9;
    const run = () => {
      r.dice = Array.from({ length: r.diceCount }, () => 1 + Math.floor(Math.random() * 6));
      const row = document.getElementById("rn-dice-row");
      if (row) row.innerHTML = r.dice.map((f) => dieSvg(f)).join("");
      ticks -= 1;
      if (ticks > 0) { sounds.tick(); setTimeout(run, 48); }
      else sounds.success();
    };
    run();
  });
}

/* =========================================================================
   4. NAME WHEEL (`26_wheel.png`) — Exact `amara/widgets/wheel.py` HSV palette + teardrop pin
   ========================================================================= */
function hsvToCss(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r, g, b;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
  return `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
}

function wheelPalette(n) {
  const h0 = 0.07; // exact Horizon warm orange anchor from `wheel.py`!
  const out = [];
  for (let k = 0; k < Math.max(1, n); k++) {
    const h = (h0 + k / Math.max(1, n)) % 1;
    const s = k % 2 === 0 ? 0.64 : 0.50;
    const v = k % 2 === 0 ? 0.84 : 0.74;
    out.push(hsvToCss(h, s, v));
  }
  return out;
}

function getWheelNames() {
  return funState().wheel.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

function drawWheelCanvas(cv, names, rotDeg, flap = 0) {
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = 370;
  cv.width = size * dpr;
  cv.height = size * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5, cy = size * 0.52, r = size * 0.415;

  // Soft outer luminous halo shadow matching `26_wheel.png`
  const halo = ctx.createRadialGradient(cx, cy, r * 0.85, cx, cy, r * 1.18);
  halo.addColorStop(0, "rgba(255,255,255,0.16)");
  halo.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 1.18, 0, Math.PI * 2);
  ctx.fill();

  const list = names.length ? names : ["Add names"];
  const n = list.length;
  const step = (Math.PI * 2) / n;
  const cols = wheelPalette(n);
  const startBase = -Math.PI * 0.5 + (rotDeg * Math.PI) / 180;

  for (let i = 0; i < n; i++) {
    const a0 = startBase + i * step;
    const a1 = a0 + step;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, a0, a1);
    ctx.closePath();
    ctx.fillStyle = cols[i];
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Bold readable radial dark/white label
    ctx.save();
    ctx.translate(cx, cy);
    const mid = (a0 + a1) * 0.5;
    ctx.rotate(mid);
    const isLeft = Math.cos(mid) < 0;
    const lbl = list[i].length > 16 ? `${list[i].slice(0, 15)}…` : list[i];
    const fsz = n <= 6 ? 17 : n <= 12 ? 13.5 : 10.5;
    ctx.font = `600 ${fsz}px "Montserrat", sans-serif`;
    ctx.fillStyle = i % 2 === 1 && n >= 4 && cols[i].includes("rgb(12") ? "#ffffff" : "#0e0e11";
    ctx.textBaseline = "middle";
    if (isLeft) {
      ctx.rotate(Math.PI);
      ctx.textAlign = "center";
      ctx.fillText(lbl, -r * 0.58, 0);
    } else {
      ctx.textAlign = "center";
      ctx.fillText(lbl, r * 0.58, 0);
    }
    ctx.restore();
  }

  // Dark center hub with crisp white dot
  ctx.fillStyle = "#1c1d21";
  ctx.beginPath(); ctx.arc(cx, cy, 19, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 1.2; ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2); ctx.fill();

  // Teardrop white top pin with dark eyelet (`26_wheel.png`)
  ctx.save();
  ctx.translate(cx, cy - r - 10);
  ctx.rotate((flap * Math.PI) / 180);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "rgba(0,0,0,0.5)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, 22);
  ctx.bezierCurveTo(-13, 6, -13, -10, 0, -10);
  ctx.bezierCurveTo(13, -10, 13, 6, 0, 22);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#18191c";
  ctx.beginPath(); ctx.arc(0, 0, 4.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export function renderWheel(ws) {
  const w = funState().wheel;
  const names = getWheelNames();

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("wheel")}

      <div class="two-col-32">
        <div class="card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 20px">
          <canvas id="wheel-cv" style="width:370px;height:370px;max-width:100%;cursor:pointer"></canvas>
          <p id="wh-win" style="margin:12px 0 0;font-size:${w.winner ? "22px" : "12.6px"};font-family:${w.winner ? "var(--f-display)" : "var(--f-body)"};color:${w.winner ? "var(--text)" : "var(--muted)"}">
            ${w.winner ? esc(w.winner) : esc(tOr("wheel.ready", "Spin the wheel to pick one"))}
          </p>
        </div>

        <div class="card" style="display:flex;flex-direction:column">
          <label for="wh-txt" class="section-title" style="display:block">${esc(tOr("wheel.names", "Names"))}</label>
          <textarea id="wh-txt" placeholder="${esc(tOr("wheel.placeholder", "One per line"))}" style="flex:1;min-height:270px;width:100%;background:rgba(255,255,255,0.025);border:1px solid var(--line);border-radius:var(--r-md, 10px);padding:12px;color:var(--text);font-size:0.9481rem;line-height:1.55;resize:none">${esc(w.text)}</textarea>
          <p class="muted-text" id="wh-cnt" style="margin:12px 0 10px;font-size:0.8889rem">${esc(tOr("wheel.count", "{n} on the wheel", { n: names.length }))}</p>
          ${toggleRowHtml("wh-rm", tOr("wheel.remove", "Remove the winner after each spin"), w.removeWin)}
          <div style="margin-top:10px">
            <button type="button" class="btn-ghost" id="wh-shuf" style="padding-inline-start:2px">${iconSpan("dices", "sm")}<span>${esc(tOr("wheel.shuffle", "Shuffle"))}</span></button>
          </div>
        </div>
      </div>

      <div class="page-primary-row" style="margin-top:18px" data-morph="primary">
        <button type="button" class="btn-primary" id="wh-spin" ${w.spinning ? "disabled" : ""}>${esc(primaryLabel(tOr("wheel.spin", "Spin")))}</button>
        <button type="button" class="btn-outline" id="wh-rst">${esc(tOr("wheel.reset", "Start over"))}</button>
      </div>
    </div>
  `;

  const cv = document.getElementById("wheel-cv");
  drawWheelCanvas(cv, names, w.rotation, 0);

  const spin = () => {
    const list = getWheelNames();
    if (w.spinning || list.length < 2) { showToast("Add at least 2 names."); return; }
    w.spinning = true;
    w.winner = "";
    document.getElementById("wh-spin").disabled = true;
    const winIdx = Math.floor(Math.random() * list.length);
    const sliceDeg = 360 / list.length;
    const targetSliceCenter = winIdx * sliceDeg + sliceDeg * (0.2 + Math.random() * 0.6);
    const from = ((w.rotation % 360) + 360) % 360;
    const turns = state.settings.animations === false ? 1 : 5;
    const align = (360 - targetSliceCenter - from + 720) % 360;
    const to = from + turns * 360 + align;
    const dur = state.settings.animations === false ? 300 : 4800;
    const start = performance.now();
    let lastSlice = -1;

    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const ease = 1 - Math.pow(1 - t, 4);
      w.rotation = from + (to - from) * ease;
      const curAngle = ((360 - (w.rotation % 360)) + 360) % 360;
      const curSlice = Math.floor(curAngle / sliceDeg) % list.length;
      if (curSlice !== lastSlice) {
        lastSlice = curSlice;
        w.flap = -16;
        if (t < 0.96) sounds.tick();
      } else {
        w.flap *= 0.82;
      }
      drawWheelCanvas(document.getElementById("wheel-cv"), list, w.rotation, w.flap);
      if (t < 1) requestAnimationFrame(step);
      else {
        w.spinning = false;
        w.flap = 0;
        w.winner = list[winIdx];
        sounds.success();
        if (w.removeWin) {
          list.splice(winIdx, 1);
          w.text = list.join("\n");
        }
        if (state.activePage === "wheel") hooks.renderPage();
      }
    };
    requestAnimationFrame(step);
  };

  cv.addEventListener("click", spin);
  document.getElementById("wh-spin").addEventListener("click", spin);
  document.getElementById("wh-rst").addEventListener("click", () => {
    w.text = "Pizza\nBurger\nSushi\nTacos\nPasta\nSalad";
    w.winner = "";
    w.rotation = 0;
    hooks.renderPage();
  });
  document.getElementById("wh-shuf").addEventListener("click", () => {
    const arr = getWheelNames();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    w.text = arr.join("\n");
    sounds.click();
    hooks.renderPage();
  });
  document.getElementById("wh-rm").addEventListener("click", () => { w.removeWin = !w.removeWin; sounds.toggle(w.removeWin); hooks.renderPage(); });
  document.getElementById("wh-txt").addEventListener("input", (e) => {
    w.text = e.target.value;
    const cur = getWheelNames();
    document.getElementById("wh-cnt").textContent = tOr("wheel.count", "{n} on the wheel", { n: cur.length });
    drawWheelCanvas(cv, cur, w.rotation, 0);
  });
}

/* =========================================================================
   5. MINESWEEPER (`27_mines.png`) — Exact 2 stacked cards
   ========================================================================= */
const MN_DIFFS = { easy: [9, 9, 10], medium: [12, 14, 26], hard: [14, 20, 48] };
const MN_COLORS = ["", "#60a5fa", "#4ade80", "#f87171", "#a78bfa", "#fbbf24", "#2dd4bf", "#f472b6", "#e5e7eb"];

function resetMines(m, diff = m.diff) {
  clearInterval(m.timerId);
  m.timerId = 0;
  m.diff = diff;
  if (MN_DIFFS[diff]) [m.rows, m.cols, m.total] = MN_DIFFS[diff];
  m.grid = Array.from({ length: m.rows * m.cols }, () => ({ mine: false, open: false, flag: false, adj: 0 }));
  m.started = false;
  m.over = false;
  m.won = false;
  m.sec = 0;
}

function fmtMinesTime(sec) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

export function renderMines(ws) {
  const m = funState().mines;
  if (!m.grid.length) resetMines(m);
  const flags = m.grid.filter((c) => c.flag).length;
  const best = m.best[m.diff];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("mines")}

      <div class="card" style="padding:18px 26px">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:10px">
          <div class="inline-seg-row" style="margin-bottom:0">
            <span class="inline-lbl">${esc(tOr("mines.level", "Difficulty"))}</span>
            <div class="segmented" data-seg-key="mn-d">
              ${[["easy", tOr("mines.easy", "Easy")], ["medium", tOr("mines.medium", "Medium")], ["hard", tOr("mines.hard", "Hard")], ["custom", tOr("mines.custom", "Custom")]].map(([k, lbl]) => `
                <button type="button" class="seg-btn" data-md="${k}" aria-pressed="${m.diff === k}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <button type="button" class="btn-ghost" id="mn-new">${iconSpan("rotate-ccw", "sm")}<span>${esc(tOr("mines.new", "New game"))}</span></button>
        </div>

        ${
          m.diff === "custom"
            ? `<div class="row-inline" style="gap:16px;margin:8px 0 10px;flex-wrap:wrap">
                 <label for="mn-r" class="muted-text" style="font-size:0.8889rem">${esc(tOr("mines.height", "Rows"))} <input type="number" id="mn-r" class="line-input mono" min="5" max="20" value="${m.rows}" style="width:48px" /></label>
                 <label for="mn-c" class="muted-text" style="font-size:0.8889rem">${esc(tOr("mines.width", "Cols"))} <input type="number" id="mn-c" class="line-input mono" min="5" max="24" value="${m.cols}" style="width:48px" /></label>
                 <label for="mn-m" class="muted-text" style="font-size:0.8889rem">${esc(tOr("mines.count", "Mines"))} <input type="number" id="mn-m" class="line-input mono" min="1" max="120" value="${m.total}" style="width:54px" /></label>
               </div>`
            : ""
        }

        <div class="row-inline" style="gap:24px;font-size:0.9333rem;flex-wrap:wrap">
          <span>${esc(tOr("mines.left", "Mines left: {n}", { n: Math.max(0, m.total - flags) }))}</span>
          <span><span id="mn-time">${esc(tOr("mines.time", "Time: {t}", { t: fmtMinesTime(m.sec) }))}</span></span>
          <span class="muted-text">${esc(tOr("mines.best", "Best: {t}", { t: best != null ? fmtMinesTime(best) : "–" }))}</span>
          ${m.won ? `<span class="status-ok" style="font-weight:600">${esc(tOr("mines.won", "You win!", { t: fmtMinesTime(m.sec) }))}</span>` : m.over ? `<span class="status-err" style="font-weight:600">${esc(tOr("mines.lost", "Boom!"))}</span>` : ""}
        </div>
      </div>

      <div class="card" style="display:flex;justify-content:center;padding:24px;overflow-x:auto;max-width:100%">
        <div id="mn-grid" style="display:grid;grid-template-columns:repeat(${m.cols},30px);gap:4px">
          ${m.grid.map((c, idx) => {
            const r = Math.floor(idx / m.cols) + 1;
            const colIdx = (idx % m.cols) + 1;
            const cls = `mn-tile-v3 ${c.open ? "is-open" : ""} ${c.open && c.mine ? "is-mine" : ""}`;
            const txt = c.open ? (c.mine ? "✕" : c.adj > 0 ? c.adj : "") : c.flag ? "⚑" : "";
            const col = c.open && c.adj > 0 ? `color:${MN_COLORS[c.adj]}` : c.flag ? "color:#fbbf24" : "";
            const aria = tOr("mines.tile_aria", "Row {r}, column {c}", { r, c: colIdx });
            return `<button type="button" class="${cls}" data-mc="${idx}" aria-label="${esc(aria)}" style="${col}">${txt}</button>`;
          }).join("")}
        </div>
      </div>

      <p class="muted-text" style="font-size:0.8889rem;margin:2px 0 0">
        ${esc(tOr("mines.hint", "Left click opens a square, right click puts a flag. Click a number whose flags are all placed to open the squares around it."))}
      </p>
    </div>
  `;

  const nbrs = (idx) => {
    const r = Math.floor(idx / m.cols), c = idx % m.cols, out = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < m.rows && nc >= 0 && nc < m.cols) out.push(nr * m.cols + nc);
    }
    return out;
  };

  const plant = (safeIdx) => {
    const forbid = new Set([safeIdx, ...nbrs(safeIdx)]);
    const pool = [];
    for (let i = 0; i < m.grid.length; i++) if (!forbid.has(i)) pool.push(i);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const want = Math.min(m.total, pool.length);
    for (let i = 0; i < want; i++) m.grid[pool[i]].mine = true;
    for (let i = 0; i < m.grid.length; i++) m.grid[i].adj = nbrs(i).filter((k) => m.grid[k].mine).length;
    m.started = true;
    m.timerId = setInterval(() => {
      if (m.over || m.won) return;
      m.sec += 1;
      const el = document.getElementById("mn-time");
      if (el) el.textContent = tOr("mines.time", "Time: {t}", { t: fmtMinesTime(m.sec) });
    }, 1000);
  };

  const reveal = (idx) => {
    const q = [idx];
    while (q.length) {
      const cur = q.pop();
      const cell = m.grid[cur];
      if (cell.open || cell.flag) continue;
      cell.open = true;
      if (cell.mine) {
        m.over = true;
        clearInterval(m.timerId);
        m.grid.forEach((x) => { if (x.mine) x.open = true; });
        sounds.error();
        return;
      }
      if (cell.adj === 0) nbrs(cur).forEach((n) => { if (!m.grid[n].open) q.push(n); });
    }
    const unopened = m.grid.filter((x) => !x.open).length;
    if (unopened === m.grid.filter((x) => x.mine).length) {
      m.won = true;
      clearInterval(m.timerId);
      if (m.best[m.diff] == null || m.sec < m.best[m.diff]) m.best[m.diff] = m.sec;
      sounds.success();
    }
  };

  ws.querySelectorAll("[data-md]").forEach((b) => b.addEventListener("click", () => { sounds.click(); resetMines(m, b.dataset.md); hooks.renderPage(); }));
  document.getElementById("mn-new").addEventListener("click", () => { sounds.click(); resetMines(m, m.diff); hooks.renderPage(); });
  document.getElementById("mn-r")?.addEventListener("change", (e) => { m.rows = Math.max(5, Math.min(20, parseInt(e.target.value, 10) || 9)); resetMines(m, "custom"); hooks.renderPage(); });
  document.getElementById("mn-c")?.addEventListener("change", (e) => { m.cols = Math.max(5, Math.min(24, parseInt(e.target.value, 10) || 9)); resetMines(m, "custom"); hooks.renderPage(); });
  document.getElementById("mn-m")?.addEventListener("change", (e) => { m.total = Math.max(1, Math.min(m.rows * m.cols - 9, parseInt(e.target.value, 10) || 10)); resetMines(m, "custom"); hooks.renderPage(); });

  const gridEl = document.getElementById("mn-grid");
  gridEl.addEventListener("contextmenu", (e) => e.preventDefault());
  gridEl.querySelectorAll("[data-mc]").forEach((b) => {
    const idx = Number(b.dataset.mc);
    b.addEventListener("click", () => {
      if (m.over || m.won) return;
      if (!m.started) plant(idx);
      const cell = m.grid[idx];
      if (cell.open && cell.adj > 0) {
        const ns = nbrs(idx);
        if (ns.filter((k) => m.grid[k].flag).length === cell.adj) ns.forEach((k) => reveal(k));
      } else {
        reveal(idx);
      }
      sounds.tick();
      hooks.renderPage();
    });
    b.addEventListener("mousedown", (e) => {
      if (e.button !== 2 || m.over || m.won) return;
      const cell = m.grid[idx];
      if (!cell.open) { cell.flag = !cell.flag; sounds.tick(); hooks.renderPage(); }
    });
  });
}

/* =========================================================================
   6. SNAKE (`28_snake.png`) — Exact rounded capsule snake + tiny dark eyes + glowing orb
   ========================================================================= */
function resetSnake(sn) {
  clearInterval(sn.timerId);
  sn.timerId = 0;
  sn.body = [{ x: 10, y: 11 }, { x: 9, y: 11 }, { x: 8, y: 11 }];
  sn.dir = { x: 1, y: 0 };
  sn.nextDir = { x: 1, y: 0 };
  sn.food = { x: 15, y: 11 };
  sn.started = false;
  sn.paused = false;
  sn.over = false;
  sn.score = 0;
}

function drawSnakeCanvas() {
  const cv = document.getElementById("snake-cv");
  if (!cv) return;
  const sn = funState().snake;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = 640, h = 380;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const cell = 24;
  const cols = Math.floor(w / cell);
  const rows = Math.floor(h / cell);
  sn.cols = cols;
  sn.rows = rows;
  const ox = (w - cols * cell) * 0.5;
  const oy = (h - rows * cell) * 0.5;

  // Glowing warm orange food orb matching `28_snake.png`
  const fx = ox + (sn.food.x + 0.5) * cell;
  const fy = oy + (sn.food.y + 0.5) * cell;
  const glow = ctx.createRadialGradient(fx, fy, 2, fx, fy, 22);
  glow.addColorStop(0, "rgba(255, 146, 56, 0.55)");
  glow.addColorStop(1, "rgba(255, 146, 56, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(fx, fy, 22, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = sn.started ? "#ff8c2e" : "rgba(255, 140, 46, 0.65)";
  ctx.beginPath(); ctx.arc(fx, fy, 7.5, 0, Math.PI * 2); ctx.fill();

  // Continuous sleek rounded capsule body matching `28_snake.png`
  if (sn.body.length > 1) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = cell - 5;
    ctx.strokeStyle = sn.started ? "rgba(180, 182, 190, 0.58)" : "rgba(140, 142, 150, 0.48)";
    ctx.beginPath();
    sn.body.forEach((seg, idx) => {
      const px = ox + (seg.x + 0.5) * cell;
      const py = oy + (seg.y + 0.5) * cell;
      if (idx === 0) ctx.moveTo(px, py);
      else if (Math.abs(seg.x - sn.body[idx - 1].x) <= 1 && Math.abs(seg.y - sn.body[idx - 1].y) <= 1) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }
  const head = sn.body[0];
  if (head) {
    const cx = ox + (head.x + 0.5) * cell;
    const cy = oy + (head.y + 0.5) * cell;
    const r = cell * 0.45;
    ctx.fillStyle = sn.started ? "rgba(236, 237, 242, 0.96)" : "rgba(195, 196, 204, 0.78)";
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    if (sn.body[1] && Math.abs(head.x - sn.body[1].x) <= 1 && Math.abs(head.y - sn.body[1].y) <= 1) {
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = r * 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx - sn.dir.x * (cell * 0.48), cy - sn.dir.y * (cell * 0.48));
      ctx.stroke();
    }
    const hcx = cx + sn.dir.x * 3.8;
    const hcy = cy + sn.dir.y * 3.8;
    const px = -sn.dir.y * 3.8;
    const py = sn.dir.x * 3.8;
    ctx.fillStyle = "#111215";
    ctx.beginPath(); ctx.arc(hcx + px, hcy + py, 1.8, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(hcx - px, hcy - py, 1.8, 0, Math.PI * 2); ctx.fill();
  }
}

function stepSnake() {
  const sn = funState().snake;
  if (!sn.started || sn.paused || sn.over || state.activePage !== "snake") return;
  sn.dir = sn.nextDir;
  const cols = sn.cols || 26;
  const rows = sn.rows || 15;
  let nx = sn.body[0].x + sn.dir.x;
  let ny = sn.body[0].y + sn.dir.y;

  if (sn.walls) {
    if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) {
      sn.over = true; clearInterval(sn.timerId); sn.timerId = 0; sounds.error(); hooks.renderPage(); return;
    }
  } else {
    nx = (nx + cols) % cols;
    ny = (ny + rows) % rows;
  }

  if (sn.body.some((s) => s.x === nx && s.y === ny)) {
    sn.over = true; clearInterval(sn.timerId); sn.timerId = 0; sounds.error(); hooks.renderPage(); return;
  }
  sn.body.unshift({ x: nx, y: ny });
  if (nx === sn.food.x && ny === sn.food.y) {
    sn.score += 1;
    if (sn.score > sn.best) sn.best = sn.score;
    sounds.tick();
    const scEl = document.getElementById("sn-score");
    const bsEl = document.getElementById("sn-best");
    if (scEl) scEl.textContent = String(sn.score);
    if (bsEl) bsEl.textContent = String(sn.best);
    for (let tries = 0; tries < 200; tries++) {
      const fx = Math.floor(Math.random() * cols);
      const fy = Math.floor(Math.random() * rows);
      if (!sn.body.some((s) => s.x === fx && s.y === fy)) { sn.food = { x: fx, y: fy }; break; }
    }
  } else {
    sn.body.pop();
  }
  drawSnakeCanvas();
}

function startSnakeLoop(sn) {
  clearInterval(sn.timerId);
  const ms = sn.speed === "slow" ? 145 : sn.speed === "fast" ? 72 : 104;
  sn.timerId = setInterval(stepSnake, ms);
}

export function handleSnakeKey(key) {
  if (state.activePage !== "snake") return false;
  const sn = funState().snake;
  const map = {
    ArrowUp: { x: 0, y: -1 }, w: { x: 0, y: -1 }, W: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 }, s: { x: 0, y: 1 }, S: { x: 0, y: 1 },
    ArrowLeft: { x: -1, y: 0 }, a: { x: -1, y: 0 }, A: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 }, d: { x: 1, y: 0 }, D: { x: 1, y: 0 },
  };
  if (key === " ") {
    if (sn.started && !sn.over) { sn.paused = !sn.paused; hooks.renderPage(); }
    return true;
  }
  if (key === "Enter" && sn.over) {
    resetSnake(sn); hooks.renderPage(); return true;
  }
  const nd = map[key];
  if (!nd) return false;
  if (!sn.started && !sn.over) {
    sn.started = true;
    sn.nextDir = nd.x === -1 ? { x: 1, y: 0 } : nd;
    startSnakeLoop(sn);
    const ov = document.getElementById("sn-ov");
    if (ov) ov.hidden = true;
    const st = document.getElementById("sn-st");
    if (st) st.textContent = tOr("snake.playing", "Playing");
    return true;
  }
  if (nd.x !== -sn.dir.x || nd.y !== -sn.dir.y) sn.nextDir = nd;
  return true;
}

export function renderSnake(ws) {
  const sn = funState().snake;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("snake")}

      <div class="card" style="padding:18px 26px">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:10px">
          <div class="inline-seg-row" style="margin-bottom:0">
            <span class="inline-lbl">${esc(tOr("snake.speed", "Speed"))}</span>
            <div class="segmented" data-seg-key="sn-sp">
              ${[["slow", tOr("snake.slow", "Slow")], ["normal", tOr("snake.normal", "Normal")], ["fast", tOr("snake.fast", "Fast")]].map(([k, lbl]) => `
                <button type="button" class="seg-btn" data-ssp="${k}" aria-pressed="${sn.speed === k}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <button type="button" class="btn-ghost" id="sn-new">${iconSpan("rotate-ccw", "sm")}<span>${esc(tOr("snake.new", "New game"))}</span></button>
        </div>

        <div style="margin-bottom:12px">
          ${toggleRowHtml("sn-walls", tOr("snake.walls", "Walls (hitting the edge ends the game)"), sn.walls)}
        </div>

        <div class="row-inline" style="gap:24px;font-size:0.9333rem;flex-wrap:wrap">
          <span>${esc(tOr("snake.score", "Score: {n}", { n: "" }).replace(/\s*$/, ""))} <strong class="mono" id="sn-score">${sn.score}</strong></span>
          <span class="muted-text">${esc(tOr("snake.best", "Best: {n}", { n: "" }).replace(/\s*$/, ""))} <span class="mono" id="sn-best">${sn.best}</span></span>
          <span class="muted-text" id="sn-st" style="font-size:0.8889rem">${esc(sn.over ? tOr("snake.again", "Press Enter to play again") : sn.paused ? tOr("snake.paused", "Paused") : sn.started ? tOr("snake.playing", "Playing") : "")}</span>
        </div>
      </div>

      <div class="card" style="padding:20px">
        <div class="snake-arena-wrap">
          <canvas id="snake-cv" style="width:640px;height:380px;max-width:100%;display:block"></canvas>
          <div class="snake-overlay-title" id="sn-ov" ${sn.started && !sn.over && !sn.paused ? "hidden" : ""}>
            ${esc(sn.over ? tOr("snake.over_short", "Game over · {n}", { n: sn.score }) : sn.paused ? tOr("snake.paused", "Paused") : tOr("snake.ready", "Press an arrow key to start"))}
          </div>
        </div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-ssp]").forEach((b) => {
    b.addEventListener("click", () => {
      sn.speed = b.dataset.ssp;
      sounds.click();
      if (sn.started && !sn.over) startSnakeLoop(sn);
      hooks.renderPage();
    });
  });
  document.getElementById("sn-walls").addEventListener("click", () => { sn.walls = !sn.walls; sounds.toggle(sn.walls); hooks.renderPage(); });
  document.getElementById("sn-new").addEventListener("click", () => { sounds.click(); resetSnake(sn); hooks.renderPage(); });
  requestAnimationFrame(drawSnakeCanvas);
}
