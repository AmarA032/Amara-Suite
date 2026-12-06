/**
 * Fun & Mini-Games (all 6 interactive pages, 1:1 Amara Suite editorial styling):
 *  - Love Match (`love`)
 *  - Coin Flip (`coin`)
 *  - Random Generator (`random`)
 *  - Decision Wheel (`wheel`)
 *  - Minesweeper (`mines`)
 *  - Snake (`snake`)
 */
import { sounds } from "../feel.js";
import { copyTextSafe } from "../ipc.js";
import { esc, hooks, pageWrapClass, primaryLabel, showToast, state, t } from "../core.js";

// Initialize local fun sub-state once
function funState() {
  if (!state.fun) {
    state.fun = {
      love: { a: "", b: "", pct: null },
      coin: { heads: 0, tails: 0, last: null, flipping: false, angle: 0 },
      rand: { mode: "num", min: 1, max: 100, count: 1, dice: 2, list: "Pizza\nBurger\nSushi\nDöner", passLen: 16, passSym: true, result: "—" },
      wheel: {
        raw: "Pizza\nBurger\nSushi\nPasta\nTacos\nSalad",
        items: ["Pizza", "Burger", "Sushi", "Pasta", "Tacos", "Salad"],
        removed: [],
        removeAfter: false,
        angle: 0,
        spinning: false,
        winner: "",
        lastWinnerIdx: -1,
        history: [],
      },
      mines: { level: "easy", rows: 9, cols: 9, mineCount: 10, board: [], state: "ready", firstClick: true, flags: 0, elapsed: 0, timer: 0 },
      snake: { speed: "normal", wrap: false, grid: 20, body: [], dir: [1, 0], nextDir: [1, 0], food: [12, 10], score: 0, best: 0, status: "ready", timer: 0 },
    };
    resetMines("easy", false);
    resetSnake(false);
  }
  return state.fun;
}

// ========================================================================= 1. LOVE MATCH
function computeLovePct(a, b) {
  const s1 = a.trim().toLowerCase();
  const s2 = b.trim().toLowerCase();
  const pair = s1 <= s2 ? `${s1}+${s2}` : `${s2}+${s1}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < pair.length; i++) {
    h ^= pair.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 101;
}

export function renderLove(ws) {
  const l = funState().love;
  const noteKey = l.pct == null ? "love.enter" : l.pct < 25 ? "love.l1" : l.pct < 45 ? "love.l2" : l.pct < 68 ? "love.l3" : l.pct < 88 ? "love.l4" : "love.l5";

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.love.title"))}</h1>
        <p class="page-sub">${esc(t("page.love.sub"))}</p>
      </header>
      <div class="card">
        <div class="form-grid" style="margin-bottom:20px">
          <div>
            <label class="field-label" for="lv-a">${esc(t("love.you"))}</label>
            <input type="text" id="lv-a" class="line-input" style="width:100%" value="${esc(l.a)}" />
          </div>
          <div>
            <label class="field-label" for="lv-b">${esc(t("love.them"))}</label>
            <input type="text" id="lv-b" class="line-input" style="width:100%" value="${esc(l.b)}" />
          </div>
        </div>
        <button type="button" class="btn-primary" id="lv-go">${esc(primaryLabel(t("love.calc")))}</button>

        <div style="text-align:center;padding:28px 0 10px">
          <div class="mono" id="lv-num" style="font-size:56px;font-weight:300;line-height:1.1">${l.pct == null ? "—" : `${l.pct}%`}</div>
          <div class="progress-track" style="max-width:340px;margin:14px auto 12px;height:4px">
            <div class="progress-fill" id="lv-bar" style="width:${l.pct ?? 0}%"></div>
          </div>
          <p class="muted-text" id="lv-msg" style="margin:0">${esc(t(noteKey))}</p>
        </div>
      </div>
    </div>
  `;

  const run = () => {
    const a = document.getElementById("lv-a").value;
    const b = document.getElementById("lv-b").value;
    l.a = a; l.b = b;
    if (!a.trim() || !b.trim()) { l.pct = null; hooks.renderPage(); return; }
    const target = computeLovePct(a, b);
    sounds.click();
    let cur = 0;
    const step = () => {
      cur = Math.min(target, cur + Math.max(1, Math.ceil((target - cur) * 0.18)));
      const nEl = document.getElementById("lv-num");
      const bEl = document.getElementById("lv-bar");
      if (nEl) nEl.textContent = `${cur}%`;
      if (bEl) bEl.style.width = `${cur}%`;
      if (cur < target) requestAnimationFrame(step);
      else {
        l.pct = target;
        const k = target < 25 ? "love.l1" : target < 45 ? "love.l2" : target < 68 ? "love.l3" : target < 88 ? "love.l4" : "love.l5";
        const mEl = document.getElementById("lv-msg");
        if (mEl) mEl.textContent = t(k);
        if (target >= 75) sounds.success();
      }
    };
    requestAnimationFrame(step);
  };
  document.getElementById("lv-go").addEventListener("click", run);
  document.getElementById("lv-b").addEventListener("keydown", (e) => { if (e.key === "Enter") run(); });
}

// ========================================================================= 2. COIN FLIP
function drawCoin(angle, showFace) {
  const cv = document.getElementById("coin-cv");
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const sz = 190;
  cv.width = sz * dpr; cv.height = sz * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sz, sz);

  const scaleX = Math.cos(angle);
  const absX = Math.max(0.06, Math.abs(scaleX));
  const isHeads = scaleX >= 0 ? showFace === "heads" : showFace !== "heads";

  ctx.save();
  ctx.translate(sz / 2, sz / 2);
  ctx.scale(absX, 1);

  const g = ctx.createRadialGradient(-22, -24, 12, 0, 0, 78);
  if (isHeads) {
    g.addColorStop(0, "#f5d796");
    g.addColorStop(0.55, "#c99642");
    g.addColorStop(1, "#6b4a18");
  } else {
    g.addColorStop(0, "#e5e8f0");
    g.addColorStop(0.55, "#8e96a8");
    g.addColorStop(1, "#3d4352");
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 74, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 64, 0, Math.PI * 2);
  ctx.stroke();

  if (absX > 0.25) {
    ctx.fillStyle = "rgba(15,12,8,0.85)";
    ctx.font = "600 18px AmaraDisplay, Georgia, serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((isHeads ? t("coin.heads") : t("coin.tails")).slice(0, 10), 0, 1);
  }
  ctx.restore();
}

export function renderCoin(ws) {
  const c = funState().coin;
  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.coin.title"))}</h1>
        <p class="page-sub">${esc(t("page.coin.sub"))}</p>
      </header>
      <div class="card" style="text-align:center;padding:34px 20px">
        <canvas id="coin-cv" style="width:190px;height:190px;display:block;margin:0 auto 18px;cursor:pointer"></canvas>
        <p id="coin-res" style="font-size:22px;font-family:var(--f-display);margin:0 0 18px;min-height:30px">
          ${c.last ? esc(t(`coin.${c.last}`)) : "—"}
        </p>
        <div class="row-inline" style="justify-content:center">
          <button type="button" class="btn-primary" id="coin-go" ${c.flipping ? "disabled" : ""}>${esc(primaryLabel(t("coin.flip")))}</button>
          <button type="button" class="btn-ghost" id="coin-rst">${esc(t("pomo.reset"))}</button>
        </div>
        <p class="muted-text mono" id="coin-st" style="margin:16px 0 0">${esc(t("coin.stats", { h: c.heads, t: c.tails }))}</p>
      </div>
    </div>
  `;

  drawCoin(0, c.last || "heads");

  const flip = () => {
    if (c.flipping) return;
    c.flipping = true;
    sounds.click();
    const outcome = Math.random() < 0.5 ? "heads" : "tails";
    const start = performance.now();
    const dur = 820;
    const spins = Math.PI * 10; // lands face-front
    const anim = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const ease = 1 - Math.pow(1 - p, 3);
      drawCoin(ease * spins, outcome);
      if (p < 1) requestAnimationFrame(anim);
      else {
        c.flipping = false;
        c.last = outcome;
        if (outcome === "heads") c.heads += 1; else c.tails += 1;
        sounds.success();
        const r = document.getElementById("coin-res");
        const st = document.getElementById("coin-st");
        if (r) r.textContent = t(`coin.${outcome}`);
        if (st) st.textContent = t("coin.stats", { h: c.heads, t: c.tails });
      }
    };
    requestAnimationFrame(anim);
  };
  document.getElementById("coin-go").addEventListener("click", flip);
  document.getElementById("coin-cv").addEventListener("click", flip);
  document.getElementById("coin-rst").addEventListener("click", () => { c.heads = 0; c.tails = 0; c.last = null; hooks.renderPage(); });
}

// ========================================================================= 3. RANDOM GENERATOR
export function renderRandom(ws) {
  const r = funState().rand;
  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.random.title"))}</h1>
        <p class="page-sub">${esc(t("page.random.sub"))}</p>
      </header>
      <div class="card">
        <div class="segmented">
          ${[["num", "Number"], ["dice", "Dice"], ["pick", "List picker"], ["pass", "Password"]]
            .map(([k, lbl]) => `<button type="button" class="seg-btn" data-rm="${k}" aria-pressed="${r.mode === k}">${lbl}</button>`)
            .join("")}
        </div>
        ${
          r.mode === "num"
            ? `<div class="form-grid">
                <div><label class="field-label" for="rn-min">Min</label><input type="number" id="rn-min" class="line-input mono" style="width:100%" value="${r.min}" /></div>
                <div><label class="field-label" for="rn-max">Max</label><input type="number" id="rn-max" class="line-input mono" style="width:100%" value="${r.max}" /></div>
                <div><label class="field-label" for="rn-cnt">Count</label><input type="number" id="rn-cnt" class="line-input mono" style="width:100%" min="1" max="50" value="${r.count}" /></div>
              </div>`
            : r.mode === "dice"
              ? `<div style="max-width:200px"><label class="field-label" for="rn-d">Dice (1–10)</label><input type="number" id="rn-d" class="line-input mono" style="width:100%" min="1" max="10" value="${r.dice}" /></div>`
              : r.mode === "pick"
                ? `<label class="field-label" for="rn-l">${esc(t("wheel.placeholder"))}</label>
                   <textarea id="rn-l" rows="4" style="width:100%;background:rgba(255,255,255,0.03);border:1px solid var(--line);border-radius:10px;padding:10px;color:var(--text)">${esc(r.list)}</textarea>`
                : `<div class="row-inline" style="gap:20px">
                     <div style="width:200px"><label class="field-label" for="rn-pl">Length (<span class="mono" id="rn-plv">${r.passLen}</span>)</label><input type="range" id="rn-pl" class="range-slider" min="8" max="64" value="${r.passLen}" /></div>
                     <label class="row-inline" style="gap:8px;font-size:12.5px"><input type="checkbox" id="rn-ps" ${r.passSym ? "checked" : ""} /> Symbols (!@#$%)</label>
                   </div>`
        }

        <div class="row-inline" style="margin-top:20px">
          <button type="button" class="btn-primary" id="rn-go">${esc(primaryLabel("Generate"))}</button>
          <button type="button" class="btn-outline" id="rn-copy">${esc(t("drive.copy"))}</button>
        </div>
        <div class="mono selectable" id="rn-out" style="margin-top:22px;padding:18px;border-radius:12px;background:rgba(0,0,0,0.3);font-size:24px;text-align:center;word-break:break-all">${esc(r.result)}</div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { sounds.click(); r.mode = b.dataset.rm; hooks.renderPage(); }));
  document.getElementById("rn-min")?.addEventListener("input", (e) => { r.min = Number(e.target.value) || 0; });
  document.getElementById("rn-max")?.addEventListener("input", (e) => { r.max = Number(e.target.value) || 100; });
  document.getElementById("rn-cnt")?.addEventListener("input", (e) => { r.count = Math.max(1, Math.min(50, Number(e.target.value) || 1)); });
  document.getElementById("rn-d")?.addEventListener("input", (e) => { r.dice = Math.max(1, Math.min(10, Number(e.target.value) || 1)); });
  document.getElementById("rn-l")?.addEventListener("input", (e) => { r.list = e.target.value; });
  document.getElementById("rn-pl")?.addEventListener("input", (e) => { r.passLen = Number(e.target.value); document.getElementById("rn-plv").textContent = String(r.passLen); });
  document.getElementById("rn-ps")?.addEventListener("change", (e) => { r.passSym = e.target.checked; });

  document.getElementById("rn-go").addEventListener("click", () => {
    sounds.click();
    if (r.mode === "num") {
      const lo = Math.min(r.min, r.max), hi = Math.max(r.min, r.max);
      const arr = Array.from({ length: r.count }, () => Math.floor(Math.random() * (hi - lo + 1)) + lo);
      r.result = arr.join(", ");
    } else if (r.mode === "dice") {
      const rolls = Array.from({ length: r.dice }, () => 1 + Math.floor(Math.random() * 6));
      r.result = `${rolls.join(" + ")} = ${rolls.reduce((a, b) => a + b, 0)}`;
    } else if (r.mode === "pick") {
      const items = r.list.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      r.result = items.length ? items[Math.floor(Math.random() * items.length)] : "—";
    } else {
      const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789" + (r.passSym ? "!@#$%^&*_-+=" : "");
      const bytes = new Uint32Array(r.passLen);
      crypto.getRandomValues(bytes);
      r.result = Array.from(bytes, (b) => chars[b % chars.length]).join("");
    }
    document.getElementById("rn-out").textContent = r.result;
  });
  document.getElementById("rn-copy").addEventListener("click", async () => {
    await copyTextSafe(r.result);
    showToast(t("job.copied"));
  });
}

// ========================================================================= 4. DECISION WHEEL
const WHEEL_COLORS = ["#c94c4c", "#3b6fd8", "#2d936c", "#c98a2e", "#7c52d8", "#b8457a", "#2e8b99", "#6d8c32"];

function drawWheel(w) {
  const cv = document.getElementById("wheel-cv");
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const sz = 290;
  cv.width = sz * dpr; cv.height = sz * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sz, sz);

  const cx = sz / 2, cy = sz / 2, r = 128;
  const n = w.items.length;
  if (!n) {
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    return;
  }

  const slice = (Math.PI * 2) / n;
  for (let i = 0; i < n; i++) {
    const a0 = w.angle + i * slice;
    const a1 = a0 + slice;
    ctx.fillStyle = WHEEL_COLORS[i % WHEEL_COLORS.length];
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, a0, a1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.45)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a0 + slice / 2);
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 12px Montserrat, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(w.items[i].slice(0, 14), r - 12, 0);
    ctx.restore();
  }

  // Center cap
  ctx.fillStyle = "#111113";
  ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.5)";
  ctx.lineWidth = 2; ctx.stroke();

  // Top pointer
  ctx.fillStyle = "#f5f5f7";
  ctx.beginPath();
  ctx.moveTo(cx - 9, cy - r - 8);
  ctx.lineTo(cx + 9, cy - r - 8);
  ctx.lineTo(cx, cy - r + 10);
  ctx.closePath();
  ctx.fill();
}

export function renderWheel(ws) {
  const w = funState().wheel;
  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.wheel.title"))}</h1>
        <p class="page-sub">${esc(t("page.wheel.sub"))}</p>
      </header>
      <div class="qr-layout" style="grid-template-columns:320px 1fr">
        <div class="card" style="text-align:center">
          <canvas id="wheel-cv" style="width:290px;height:290px;max-width:100%;display:block;margin:0 auto 12px;cursor:pointer"></canvas>
          <p id="wh-win" style="font-family:var(--f-display);font-size:21px;margin:4px 0 14px;min-height:28px">
            ${esc(w.winner || t("wheel.ready"))}
          </p>
          <div class="row-inline" style="justify-content:center">
            <button type="button" class="btn-primary" id="wh-spin" ${w.spinning || w.items.length < 2 ? "disabled" : ""}>${esc(primaryLabel("Spin"))}</button>
            <button type="button" class="btn-outline" id="wh-rst">${esc(t("wheel.reset"))}</button>
          </div>
        </div>
        <div class="card">
          <label class="field-label" for="wh-txt">${esc(t("wheel.names"))} (${esc(t("wheel.count", { n: w.items.length }))})</label>
          <textarea id="wh-txt" rows="9" placeholder="${esc(t("wheel.placeholder"))}" style="width:100%;background:rgba(255,255,255,0.03);border:1px solid var(--line);border-radius:10px;padding:10px;color:var(--text)">${esc(w.raw)}</textarea>
          <label class="row-inline" style="margin-top:12px;gap:8px;font-size:12.5px">
            <input type="checkbox" id="wh-rm" ${w.removeAfter ? "checked" : ""} />
            ${esc(t("wheel.remove"))}
          </label>
          ${w.history.length ? `<p class="muted-text" style="margin:12px 0 0;font-size:12px">${esc(t("wheel.history", { list: w.history.join(", ") }))}</p>` : ""}
        </div>
      </div>
    </div>
  `;

  drawWheel(w);

  document.getElementById("wh-txt").addEventListener("input", (e) => {
    w.raw = e.target.value;
    w.items = w.raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    drawWheel(w);
    document.getElementById("wh-spin").disabled = w.spinning || w.items.length < 2;
  });
  document.getElementById("wh-rm").addEventListener("change", (e) => { w.removeAfter = e.target.checked; });
  document.getElementById("wh-rst").addEventListener("click", () => {
    if (w.removed.length) {
      w.raw = [...w.items, ...w.removed].join("\n");
      w.items = w.raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    w.removed = []; w.history = []; w.winner = ""; w.lastWinnerIdx = -1;
    hooks.renderPage();
  });

  const spin = () => {
    if (w.spinning) return;
    if (w.removeAfter && w.lastWinnerIdx >= 0 && w.items.length > 1) {
      const [gone] = w.items.splice(w.lastWinnerIdx, 1);
      if (gone) w.removed.push(gone);
      w.raw = w.items.join("\n");
      w.lastWinnerIdx = -1;
    }
    if (w.items.length < 1) return;
    w.spinning = true;
    const startA = w.angle;
    const total = Math.PI * (8 + Math.random() * 6);
    const dur = 3200;
    const t0 = performance.now();
    let lastSlice = -1;

    const anim = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - p, 4);
      w.angle = startA + total * ease;
      const n = w.items.length;
      const ptr = (((-Math.PI / 2 - w.angle) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const curIdx = Math.floor(ptr / ((Math.PI * 2) / n)) % n;
      if (curIdx !== lastSlice) { lastSlice = curIdx; if (p < 0.96) sounds.click(); }
      drawWheel(w);
      if (p < 1) requestAnimationFrame(anim);
      else {
        w.spinning = false;
        w.lastWinnerIdx = curIdx;
        w.winner = w.items[curIdx];
        w.history.push(w.winner);
        sounds.success();
        if (state.activePage === "wheel") hooks.renderPage();
      }
    };
    requestAnimationFrame(anim);
  };
  document.getElementById("wh-spin").addEventListener("click", spin);
  document.getElementById("wheel-cv").addEventListener("click", spin);
}

// ========================================================================= 5. MINESWEEPER
function resetMines(level, rerender = true) {
  const m = state.fun.mines;
  clearInterval(m.timer); m.timer = 0;
  m.level = level;
  const presets = { easy: [9, 9, 10], medium: [12, 12, 22], hard: [14, 18, 42] };
  [m.rows, m.cols, m.mineCount] = presets[level] || presets.easy;
  m.board = Array.from({ length: m.rows * m.cols }, () => ({ mine: false, open: false, flag: false, adj: 0 }));
  m.state = "ready"; m.firstClick = true; m.flags = 0; m.elapsed = 0;
  if (rerender && state.activePage === "mines") hooks.renderPage();
}

function mineNeighbors(m, idx) {
  const r = Math.floor(idx / m.cols), c = idx % m.cols, out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < m.rows && nc >= 0 && nc < m.cols) out.push(nr * m.cols + nc);
    }
  }
  return out;
}

function placeMinesSafe(m, safeIdx) {
  const banned = new Set([safeIdx, ...mineNeighbors(m, safeIdx)]);
  let placed = 0;
  while (placed < m.mineCount) {
    const k = Math.floor(Math.random() * m.board.length);
    if (!banned.has(k) && !m.board[k].mine) { m.board[k].mine = true; placed++; }
  }
  for (let i = 0; i < m.board.length; i++) {
    if (!m.board[i].mine) m.board[i].adj = mineNeighbors(m, i).filter((j) => m.board[j].mine).length;
  }
}

function openMineCell(m, idx) {
  if (m.state === "won" || m.state === "lost") return;
  const cell = m.board[idx];
  if (cell.flag) return;
  if (m.firstClick) {
    m.firstClick = false;
    m.state = "play";
    placeMinesSafe(m, idx);
    m.timer = setInterval(() => {
      if (m.state !== "play") return;
      m.elapsed += 1;
      const el = document.getElementById("mn-time");
      if (el) el.textContent = `${m.elapsed}s`;
    }, 1000);
  }
  if (cell.open) {
    // Chord reveal if matching flag count
    const ns = mineNeighbors(m, idx);
    if (cell.adj > 0 && ns.filter((j) => m.board[j].flag).length === cell.adj) {
      for (const j of ns) if (!m.board[j].open && !m.board[j].flag) openMineCell(m, j);
    }
    return;
  }
  if (cell.mine) {
    cell.open = true;
    m.state = "lost";
    clearInterval(m.timer);
    m.board.forEach((c) => { if (c.mine) c.open = true; });
    sounds.error();
    return;
  }
  const stack = [idx];
  while (stack.length) {
    const cur = stack.pop();
    const cc = m.board[cur];
    if (cc.open || cc.flag) continue;
    cc.open = true;
    if (cc.adj === 0) for (const j of mineNeighbors(m, cur)) if (!m.board[j].open) stack.push(j);
  }
  const closedSafe = m.board.filter((c) => !c.mine && !c.open).length;
  if (closedSafe === 0) {
    m.state = "won";
    clearInterval(m.timer);
    sounds.success();
    showToast(`Cleared in ${m.elapsed}s!`);
  } else {
    sounds.click();
  }
}

export function renderMines(ws) {
  const m = funState().mines;
  const numColors = ["", "#60a5fa", "#4ade80", "#f87171", "#a78bfa", "#fbbf24", "#2dd4bf", "#f472b6", "#e5e7eb"];
  const cellSz = m.cols > 14 ? 29 : 34;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.mines.title"))}</h1>
        <p class="page-sub">${esc(t("page.mines.sub"))}</p>
      </header>
      <div class="card">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div class="row-inline" style="gap:6px">
            ${[["easy", t("mines.easy")], ["medium", "Medium"], ["hard", t("mines.hard")]]
              .map(([k, lbl]) => `<button type="button" class="btn-outline" data-mlvl="${k}" style="${m.level === k ? "border-color:var(--accent)" : "color:var(--muted)"}">${esc(lbl)}</button>`)
              .join("")}
          </div>
          <div class="row-inline mono" style="gap:16px;font-size:12.5px">
            <span>${esc(t("mines.left", { n: m.mineCount - m.flags }))}</span>
            <span id="mn-time">${m.elapsed}s</span>
            <button type="button" class="btn-ghost" id="mn-new">${esc(t("snake.new"))}</button>
          </div>
        </div>

        <div style="overflow-x:auto;text-align:center;padding:6px 0">
          <div id="mn-grid" style="display:inline-grid;grid-template-columns:repeat(${m.cols}, ${cellSz}px);gap:3px">
            ${m.board
              .map((c, i) => {
                const bg = c.open ? (c.mine ? "rgba(248,113,113,0.35)" : "rgba(255,255,255,0.03)") : "rgba(255,255,255,0.11)";
                const label = c.open ? (c.mine ? "×" : c.adj || "") : c.flag ? "⚑" : "";
                const col = c.open ? (c.mine ? "#f87171" : numColors[c.adj] || "var(--text)") : "#fbbf24";
                return `<button type="button" data-mc="${i}" style="width:${cellSz}px;height:${cellSz}px;border-radius:5px;border:1px solid rgba(255,255,255,0.08);background:${bg};color:${col};font-family:var(--f-mono);font-size:13px;font-weight:700;padding:0">${label}</button>`;
              })
              .join("")}
          </div>
        </div>
        ${m.state === "lost" ? `<p class="status-err" style="text-align:center;margin:12px 0 0">${esc(t("mines.lost"))}</p>` : m.state === "won" ? `<p class="status-ok" style="text-align:center;margin:12px 0 0">You won in ${m.elapsed}s!</p>` : ""}
        <p class="muted-text" style="margin:12px 0 0;font-size:11.5px;text-align:center">${esc(t("mines.hint"))}</p>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-mlvl]").forEach((b) => b.addEventListener("click", () => resetMines(b.dataset.mlvl)));
  document.getElementById("mn-new").addEventListener("click", () => resetMines(m.level));
  const grid = document.getElementById("mn-grid");
  grid.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mc]");
    if (!btn) return;
    openMineCell(m, Number(btn.dataset.mc));
    hooks.renderPage();
  });
  grid.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const btn = e.target.closest("[data-mc]");
    if (!btn || m.state === "won" || m.state === "lost") return;
    const c = m.board[Number(btn.dataset.mc)];
    if (c.open) return;
    c.flag = !c.flag;
    m.flags += c.flag ? 1 : -1;
    hooks.renderPage();
  });
}

// ========================================================================= 6. SNAKE
function spawnSnakeFood(s) {
  const occupied = new Set(s.body.map(([x, y]) => `${x},${y}`));
  for (let i = 0; i < 400; i++) {
    const x = Math.floor(Math.random() * s.grid);
    const y = Math.floor(Math.random() * s.grid);
    if (!occupied.has(`${x},${y}`)) { s.food = [x, y]; return; }
  }
}

function resetSnake(rerender = true) {
  const s = state.fun.snake;
  clearInterval(s.timer); s.timer = 0;
  s.body = [[9, 10], [8, 10], [7, 10]];
  s.dir = [1, 0]; s.nextDir = [1, 0];
  s.score = 0; s.status = "ready";
  spawnSnakeFood(s);
  if (rerender && state.activePage === "snake") hooks.renderPage();
}

function startSnakeLoop() {
  const s = state.fun.snake;
  clearInterval(s.timer);
  const ms = s.speed === "fast" ? 82 : s.speed === "slow" ? 155 : 112;
  s.status = "play";
  s.timer = setInterval(() => {
    if (s.status !== "play" || state.activePage !== "snake") return;
    s.dir = s.nextDir;
    let nx = s.body[0][0] + s.dir[0];
    let ny = s.body[0][1] + s.dir[1];
    if (s.wrap) {
      nx = (nx + s.grid) % s.grid;
      ny = (ny + s.grid) % s.grid;
    } else if (nx < 0 || ny < 0 || nx >= s.grid || ny >= s.grid) {
      s.status = "over"; clearInterval(s.timer); sounds.error(); hooks.renderPage(); return;
    }
    if (s.body.some(([bx, by]) => bx === nx && by === ny)) {
      s.status = "over"; clearInterval(s.timer); sounds.error(); hooks.renderPage(); return;
    }
    s.body.unshift([nx, ny]);
    if (nx === s.food[0] && ny === s.food[1]) {
      s.score += 1;
      if (s.score > s.best) s.best = s.score;
      sounds.click();
      spawnSnakeFood(s);
      const sc = document.getElementById("sn-score");
      const bs = document.getElementById("sn-best");
      if (sc) sc.textContent = String(s.score);
      if (bs) bs.textContent = t("snake.best", { n: s.best });
    } else {
      s.body.pop();
    }
    drawSnake();
  }, ms);
}

function drawSnake() {
  const cv = document.getElementById("snake-cv");
  const s = state.fun?.snake;
  if (!cv || !s) return;
  const sz = 380;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = sz * dpr; cv.height = sz * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "rgba(6,6,8,0.92)";
  ctx.fillRect(0, 0, sz, sz);

  const cell = sz / s.grid;
  ctx.strokeStyle = "rgba(255,255,255,0.035)";
  ctx.lineWidth = 1;
  for (let i = 1; i < s.grid; i++) {
    ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, sz); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(sz, i * cell); ctx.stroke();
  }

  // Food
  ctx.fillStyle = "#ff8c2e";
  ctx.beginPath();
  ctx.arc(s.food[0] * cell + cell / 2, s.food[1] * cell + cell / 2, cell * 0.36, 0, Math.PI * 2);
  ctx.fill();

  // Snake segments
  s.body.forEach(([x, y], i) => {
    const a = Math.max(0.35, 1 - i * 0.03);
    ctx.fillStyle = i === 0 ? "#f5f5f7" : `rgba(245,245,247,${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.roundRect(x * cell + 1.5, y * cell + 1.5, cell - 3, cell - 3, i === 0 ? 5 : 4);
    ctx.fill();
  });
}

export function handleSnakeKey(key) {
  if (state.activePage !== "snake") return false;
  const s = funState().snake;
  const map = { ArrowUp: [0, -1], w: [0, -1], W: [0, -1], ArrowDown: [0, 1], s: [0, 1], S: [0, 1], ArrowLeft: [-1, 0], a: [-1, 0], A: [-1, 0], ArrowRight: [1, 0], d: [1, 0], D: [1, 0] };
  if (map[key]) {
    const [dx, dy] = map[key];
    if (s.dir[0] + dx !== 0 || s.dir[1] + dy !== 0) s.nextDir = [dx, dy];
    if (s.status === "ready") { startSnakeLoop(); const st = document.getElementById("sn-st"); if (st) st.textContent = ""; }
    return true;
  }
  if (key === " ") {
    if (s.status === "play") { s.status = "paused"; hooks.renderPage(); }
    else if (s.status === "paused") { s.status = "play"; hooks.renderPage(); }
    return true;
  }
  if (key === "Enter" && s.status === "over") {
    resetSnake(true);
    return true;
  }
  return false;
}

export function renderSnake(ws) {
  const s = funState().snake;
  const msg = s.status === "ready" ? t("snake.ready") : s.status === "paused" ? t("snake.paused") : s.status === "over" ? `${t("snake.over", { n: s.score })} · ${t("snake.again")}` : "";

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.snake.title"))}</h1>
        <p class="page-sub">${esc(t("page.snake.sub"))}</p>
      </header>
      <div class="card" style="text-align:center">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div class="row-inline" style="gap:6px">
            ${[["slow", "Slow"], ["normal", t("snake.normal")], ["fast", t("snake.fast")]]
              .map(([k, lbl]) => `<button type="button" class="btn-outline" data-sspd="${k}" style="${s.speed === k ? "border-color:var(--accent)" : "color:var(--muted)"}">${esc(lbl)}</button>`)
              .join("")}
            <label class="row-inline" style="gap:6px;margin-inline-start:8px;font-size:12px">
              <input type="checkbox" id="sn-wrap" ${s.wrap ? "checked" : ""} /> Wrap walls
            </label>
          </div>
          <div class="row-inline mono" style="gap:14px;font-size:12.5px">
            <span>Score: <strong id="sn-score">${s.score}</strong></span>
            <span id="sn-best" class="muted-text">${esc(t("snake.best", { n: s.best }))}</span>
            <button type="button" class="btn-ghost" id="sn-new">${esc(t("snake.new"))}</button>
          </div>
        </div>
        <canvas id="snake-cv" style="width:380px;height:380px;max-width:100%;border-radius:12px;border:1px solid var(--line);display:block;margin:0 auto"></canvas>
        <p id="sn-st" class="muted-text" style="margin:12px 0 0;min-height:18px">${esc(msg)}</p>
        <p class="muted-text" style="margin:6px 0 0;font-size:11.5px">${esc(t("snake.hint"))}</p>
      </div>
    </div>
  `;

  drawSnake();
  ws.querySelectorAll("[data-sspd]").forEach((b) => b.addEventListener("click", () => { s.speed = b.dataset.sspd; if (s.status === "play") startSnakeLoop(); hooks.renderPage(); }));
  document.getElementById("sn-wrap").addEventListener("change", (e) => { s.wrap = e.target.checked; });
  document.getElementById("sn-new").addEventListener("click", () => resetSnake(true));
}
