/**
 * Amara Suite v4.0 — Exact 1:1 v3.0.0 Utility Tools:
 *  - Auto Clicker (`19_clicker.png`) — native Win32 SendInput + F6 global hotkey
 *  - Pomodoro (`20_pomodoro.png`) — 2-col 3:2 split, coral ring, 4 dots, duration + alert sound
 *  - Calculator (`21_calculator.png`) — 2-col 3:2 split, light editorial display + rounded keys + History
 *  - Drive Link Maker (`22_drive.png`) — clean 2-underline card + Copy button
 */
import { copyTextSafe, invoke } from "../ipc.js";
import { shakeError, sounds } from "../feel.js";
import {
  esc,
  hooks,
  iconSpan,
  pageHeaderHtml,
  pageWrapClass,
  primaryLabel,
  renderJobFooterHtml,
  showToast,
  state,
  t,
  tOr,
  toggleRowHtml,
} from "../core.js";

/* =========================================================================
   1. AUTO CLICKER (`19_clicker.png`)
   ========================================================================= */
function clickerCfg(c) {
  return {
    kind: c.kind,
    button: c.button,
    key: c.key,
    cps_min: Number(c.cpsMin) || 7.0,
    cps_max: Math.max(Number(c.cpsMin) || 7.0, Number(c.cpsMax) || 9.5),
    jitter_ms: Number(c.jitterMs) || 0,
    delay_3s: Boolean(c.delay3s),
    limit: Number(c.limit) || 0,
    hotkey: c.hotkey || "f6",
  };
}

export function renderClicker(ws) {
  const c = state.clicker;
  const hk = (c.hotkey || "f6").toUpperCase();

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("clicker")}

      <div class="card">
        <span class="field-label">${esc(tOr("clk.target", "Target"))}</span>
        <div class="segmented" data-seg-key="clk-k">
          <button type="button" class="seg-btn" data-ck="mouse" aria-pressed="${c.kind === "mouse"}">${esc(tOr("clk.mouse", "Mouse click"))}</button>
          <button type="button" class="seg-btn" data-ck="key" aria-pressed="${c.kind === "key"}">${esc(tOr("clk.keyboard", "Keyboard key"))}</button>
        </div>

        ${
          c.kind === "mouse"
            ? `<div class="segmented" data-seg-key="clk-b">
                 <button type="button" class="seg-btn" data-cb="left" aria-pressed="${c.button === "left"}">${esc(tOr("clk.left", "Left click"))}</button>
                 <button type="button" class="seg-btn" data-cb="right" aria-pressed="${c.button === "right"}">${esc(tOr("clk.right", "Right click"))}</button>
                 <button type="button" class="seg-btn" data-cb="middle" aria-pressed="${c.button === "middle"}">${esc(tOr("clk.middle", "Middle click"))}</button>
               </div>`
            : `<div style="margin-bottom:18px;max-width:240px">
                 <label class="field-label" for="clk-key">${esc(tOr("clk.key_name", "Key name"))}</label>
                 <input type="text" id="clk-key" class="line-input mono" value="${esc(c.key)}" placeholder="${esc(tOr("clk.key_ph", "space, enter, a, f5 …"))}" style="width:100%" />
               </div>`
        }

        <div class="row-inline" style="gap:34px;margin-bottom:20px;align-items:flex-end;flex-wrap:wrap">
          <div>
            <span class="field-label">${esc(tOr("clk.cps", "CPS (min – max)"))}</span>
            <div class="row-inline" style="gap:10px">
              <input type="number" id="clk-min" class="line-input mono" aria-label="CPS min" min="0.5" max="100" step="0.5" value="${Number(c.cpsMin).toFixed(1)}" style="width:86px" />
              <span class="muted-text">–</span>
              <input type="number" id="clk-max" class="line-input mono" aria-label="CPS max" min="0.5" max="100" step="0.5" value="${Number(c.cpsMax).toFixed(1)}" style="width:86px" />
            </div>
          </div>
          <div>
            <label class="field-label" for="clk-lim">${esc(tOr("clk.limit", "Click limit"))}</label>
            <input type="text" id="clk-lim" class="line-input" value="${c.limit > 0 ? c.limit : ""}" placeholder="${esc(tOr("clk.unlimited", "Unlimited"))}" style="width:116px" />
          </div>
        </div>

        <div class="row-inline" style="gap:18px;margin-bottom:16px">
          <span class="muted-text" style="font-size:0.9185rem">${esc(tOr("clk.jitter", "Jitter (random variation)"))}</span>
          <input type="range" id="clk-jit" class="range-slider" aria-label="${esc(tOr("clk.jitter", "Jitter (random variation)"))}" min="0" max="150" value="${c.jitterMs}" style="flex:1" />
          <span class="muted-text mono" id="clk-jitv" style="font-size:0.9037rem;min-width:44px;text-align:right">${c.jitterMs} ms</span>
        </div>

        <div style="display:flex;gap:16px 32px;flex-wrap:wrap">
        ${state.platform === "windows" ? toggleRowHtml("clk-arm", t("clk.hotkey", { key: hk }), Boolean(c.armed)) : ""}
        ${toggleRowHtml("clk-d3", tOr("clk.delay", "Wait 3 seconds before starting"), c.delay3s)}
        </div>
      </div>

      <div class="v3-big-num" id="clk-big">${c.countdown > 0 ? c.countdown : c.count.toLocaleString()}</div>
      <p class="muted-text" id="clk-status" style="text-align:center;margin:0 0 22px;font-size:0.9259rem">
        ${esc(
          c.running
            ? c.countdown > 0
              ? tOr("clk.starting", "Starting in {n}…", { n: c.countdown })
              : tOr("clk.running", "Running · press {key} to stop", { key: hk })
            : t(c.armed ? "clk.hotkey" : "clk.unarmed", { key: hk })
        )}
      </p>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="${c.running ? "btn-danger" : "btn-primary"}" id="clk-go">
          ${c.running ? `${iconSpan("pause", "sm")}<span>${esc(tOr("clk.stop", "Stop"))}</span>` : `${iconSpan("play", "sm")}<span>${esc(primaryLabel(tOr("clk.start", "Start")))}</span>`}
        </button>
      </div>

      <p style="color:var(--warning);font-size:0.8741rem;margin:16px 0 4px">
        ${esc(tOr("clk.warn", "Careful: misuse in games can get your account banned. Only use it where it's allowed, with human-like settings (jitter on, reasonable CPS)."))}
      </p>

      <details class="v3-details log-details">
        <summary><span>${esc(t("log.title"))}</span>${iconSpan("chevron-down", "xs det-chev")}</summary>
        <pre class="log-box">${esc(t(c.armed ? "clk.hotkey" : "clk.unarmed", { key: hk }))}</pre>
      </details>
    </div>
  `;

  const sync = () => invoke("clicker_update", { cfg: clickerCfg(c) }).catch(() => {});
  ws.querySelectorAll("[data-ck]").forEach((b) => b.addEventListener("click", () => { c.kind = b.dataset.ck; sounds.click(); sync(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-cb]").forEach((b) => b.addEventListener("click", () => { c.button = b.dataset.cb; sounds.click(); sync(); hooks.renderPage(); }));
  document.getElementById("clk-key")?.addEventListener("input", (e) => { c.key = e.target.value.trim() || "space"; sync(); });
  document.getElementById("clk-min").addEventListener("change", (e) => { c.cpsMin = Math.max(0.5, Number(e.target.value) || 7); sync(); });
  document.getElementById("clk-max").addEventListener("change", (e) => { c.cpsMax = Math.max(c.cpsMin, Number(e.target.value) || 9.5); sync(); });
  document.getElementById("clk-lim").addEventListener("input", (e) => { c.limit = Math.max(0, parseInt(e.target.value, 10) || 0); sync(); });
  document.getElementById("clk-jit").addEventListener("input", (e) => {
    c.jitterMs = Number(e.target.value);
    document.getElementById("clk-jitv").textContent = `${c.jitterMs} ms`;
    sync();
  });
  document.getElementById("clk-arm")?.addEventListener("click", async event => {
    const enabled = !c.armed;
    event.currentTarget.disabled = true;
    try {
      if (enabled) await invoke("clicker_update", { cfg: clickerCfg(c) });
      await invoke("clicker_shortcut", { enabled });
      c.armed = enabled;
    } catch (err) { showToast(String(err)); }
    hooks.renderPage();
  });
  document.getElementById("clk-d3").addEventListener("click", () => { c.delay3s = !c.delay3s; sounds.toggle(c.delay3s); sync(); hooks.renderPage(); });
  document.getElementById("clk-go").addEventListener("click", () => {
    if (c.running) invoke("clicker_stop").catch((e) => showToast(String(e)));
    else invoke("clicker_start", { cfg: clickerCfg(c) }).catch((e) => showToast(String(e)));
  });
}

/* =========================================================================
   2. POMODORO (`20_pomodoro.png`) — Exact 2-col 3:2 layout + coral ring + 4 dots
   ========================================================================= */
function pomoPhaseSec(phase) {
  const s = state.settings;
  if (phase === "short") return (Number(s.pomo_short) || 5) * 60;
  if (phase === "long") return (Number(s.pomo_long) || 15) * 60;
  return (Number(s.pomo_work) || 25) * 60;
}

function pomoFmt(sec) {
  const v = Math.max(0, Math.round(sec));
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${String(v % 60).padStart(2, "0")}`;
}

function setPomoPhase(phase, stop = true) {
  const p = state.pomo;
  if (stop && p.timerId) { clearInterval(p.timerId); p.timerId = 0; p.running = false; }
  p.phase = phase;
  p.totalSec = pomoPhaseSec(phase);
  p.leftSec = p.totalSec;
}

function tickPomo() {
  const p = state.pomo;
  if (!p.running) return;
  p.leftSec = Math.max(0, p.leftSec - 1);
  if (p.leftSec <= 0) {
    if (p.soundMode !== "off") sounds.bell();
    const goal = Number(state.settings.pomo_goal) || 4;
    if (p.phase === "work") {
      p.doneCount += 1;
      setPomoPhase(p.doneCount % goal === 0 ? "long" : "short", true);
      showToast(tOr("pomo.n.short_title", "Short break!"));
    } else {
      setPomoPhase("work", true);
      showToast(tOr("pomo.n.work_title", "Back to focus!"));
    }
    if (state.activePage === "pomodoro") hooks.renderPage();
    return;
  }
  const timeEl = document.getElementById("pm-time");
  const arcEl = document.getElementById("pm-arc");
  if (timeEl) timeEl.textContent = pomoFmt(p.leftSec);
  if (arcEl) {
    const C = 2 * Math.PI * 102;
    const frac = p.totalSec > 0 ? p.leftSec / p.totalSec : 1;
    arcEl.style.strokeDashoffset = (C * (1 - frac)).toFixed(2);
  }
}

export function renderPomodoro(ws) {
  const p = state.pomo;
  const s = state.settings;
  const workMin = Number(s.pomo_work) || 25;
  const goal = Math.max(1, Math.min(8, Number(s.pomo_goal) || 4));
  const C = 2 * Math.PI * 102;
  const frac = p.totalSec > 0 ? p.leftSec / p.totalSec : 1;
  const ringCol = p.phase === "work" ? "#f26b7a" : p.phase === "short" ? "#4ade80" : "#60a5fa";
  const phaseLbl = (p.phase === "work" ? tOr("pomo.work", "Focus") : p.phase === "short" ? tOr("pomo.short", "Short break") : tOr("pomo.long", "Long break")).toLocaleUpperCase();
  const minUnit = tOr("pomo.min", "min");

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("pomodoro")}

      <div class="two-col-32">
        <div class="card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:30px 24px">
          <div style="position:relative;width:232px;height:232px;display:grid;place-items:center;margin-bottom:24px">
            <svg viewBox="0 0 232 232" width="232" height="232" style="transform:rotate(-90deg)" aria-hidden="true">
              <circle cx="116" cy="116" r="102" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="3" />
              <circle id="pm-arc" cx="116" cy="116" r="102" fill="none" stroke="${ringCol}" stroke-width="3.2"
                stroke-linecap="round" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - frac)).toFixed(2)}"
                style="transition:stroke-dashoffset 0.35s linear, stroke 0.25s ease" />
            </svg>
            <div style="position:absolute;text-align:center">
              <div id="pm-time" style="font-size:3.1111rem;font-weight:300;letter-spacing:0.02em;line-height:1.05">${pomoFmt(p.leftSec)}</div>
              <div style="font-size:0.8148rem;font-weight:500;letter-spacing:0.16em;color:${ringCol};margin-top:6px">${esc(phaseLbl)}</div>
            </div>
          </div>

          <div class="segmented" data-seg-key="pm-ph" style="margin-bottom:18px;border-bottom:0">
            <button type="button" class="seg-btn" data-pp="work" aria-pressed="${p.phase === "work"}">${esc(tOr("pomo.work", "Focus"))}</button>
            <button type="button" class="seg-btn" data-pp="short" aria-pressed="${p.phase === "short"}">${esc(tOr("pomo.short", "Short break"))}</button>
            <button type="button" class="seg-btn" data-pp="long" aria-pressed="${p.phase === "long"}">${esc(tOr("pomo.long", "Long break"))}</button>
          </div>

          <div class="row-inline" style="gap:12px;flex-wrap:wrap;justify-content:center">
            <button type="button" class="btn-primary" id="pm-go" style="min-width:136px" data-morph="primary">
              ${p.running ? `${iconSpan("pause", "sm")}<span>${esc(tOr("pomo.pause", "Pause"))}</span>` : `${iconSpan("play", "sm")}<span>${esc(primaryLabel(tOr("pomo.start", "Start")))}</span>`}
            </button>
            <button type="button" class="btn-outline" id="pm-rst" style="min-width:118px;padding:10px 18px">
              ${iconSpan("rotate-ccw", "sm")}<span>${esc(tOr("pomo.reset", "Reset"))}</span>
            </button>
            <button type="button" class="btn-ghost" id="pm-skip">${iconSpan("chevrons-right", "xs")}<span>${esc(tOr("pomo.skip", "Skip"))}</span></button>
          </div>

          <div class="pomo-dots">
            ${Array.from({ length: goal }, (_, i) => `<span class="pomo-dot ${i < (p.doneCount % goal) || (p.doneCount > 0 && p.doneCount % goal === 0) ? "is-done" : ""}"></span>`).join("")}
          </div>
          <p class="muted-text" style="margin:8px 0 0;font-size:0.8889rem">${esc(tOr("pomo.done", "{n} pomodoros completed", { n: p.doneCount }))}</p>
        </div>

        <div class="card">
          <h2 class="section-title">${esc(tOr("pomo.duration", "Duration"))}</h2>
          <div class="segmented" data-seg-key="pm-dur">
            ${[15, 25, 50].map((m) => `<button type="button" class="seg-btn" data-pm="${m}" aria-pressed="${workMin === m}">${m} ${esc(minUnit)}</button>`).join("")}
          </div>

          <div class="row-inline" style="gap:16px;margin-bottom:16px">
            <label for="pm-cust" class="muted-text" style="font-size:0.9185rem;min-width:108px">${esc(tOr("pomo.custom", "Custom duration"))}</label>
            <input type="number" id="pm-cust" class="line-input mono" min="1" max="120" value="${workMin}" style="width:94px" />
          </div>
          <div class="row-inline" style="gap:16px;margin-bottom:26px">
            <label for="pm-goal" class="muted-text" style="font-size:0.9185rem;min-width:108px">${esc(tOr("pomo.goal", "Until long break"))}</label>
            <input type="number" id="pm-goal" class="line-input mono" min="1" max="8" value="${goal}" style="width:72px" />
          </div>

          <h2 class="section-title">${esc(tOr("pomo.sound", "Alert sound"))}</h2>
          <div class="segmented" data-seg-key="pm-snd">
            <button type="button" class="seg-btn" data-ps="default" aria-pressed="${(p.soundMode || "default") === "default"}">${esc(tOr("pomo.s.default", "Default"))}</button>
            <button type="button" class="seg-btn" data-ps="custom" aria-pressed="${p.soundMode === "custom"}">${esc(tOr("pomo.s.file", "My own file"))}</button>
            <button type="button" class="seg-btn" data-ps="off" aria-pressed="${p.soundMode === "off"}">${esc(tOr("pomo.s.off", "Off"))}</button>
          </div>
          <button type="button" class="btn-outline" id="pm-test" style="width:100%;padding:9px 14px">${iconSpan("play", "sm")}<span>${esc(tOr("pomo.test", "Test sound"))}</span></button>
        </div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-pp]").forEach((b) => b.addEventListener("click", () => { setPomoPhase(b.dataset.pp, true); sounds.click(); hooks.renderPage(); }));
  document.getElementById("pm-go").addEventListener("click", () => {
    p.running = !p.running;
    if (p.running) { clearInterval(p.timerId); p.timerId = setInterval(tickPomo, 1000); }
    else { clearInterval(p.timerId); p.timerId = 0; }
    sounds.toggle(p.running);
    hooks.renderPage();
  });
  document.getElementById("pm-rst").addEventListener("click", () => { setPomoPhase(p.phase, true); sounds.click(); hooks.renderPage(); });
  document.getElementById("pm-skip").addEventListener("click", () => {
    setPomoPhase(p.phase === "work" ? "short" : "work", true);
    sounds.click();
    hooks.renderPage();
  });

  const applyWork = async (m) => {
    state.settings = await invoke("save_settings", { patch: { pomo_work: m } });
    if (p.phase === "work" && !p.running) setPomoPhase("work", true);
    hooks.renderPage();
  };
  ws.querySelectorAll("[data-pm]").forEach((b) => b.addEventListener("click", () => { sounds.click(); applyWork(Number(b.dataset.pm)); }));
  document.getElementById("pm-cust").addEventListener("change", (e) => applyWork(Math.max(1, Math.min(120, Number(e.target.value) || 25))));
  document.getElementById("pm-goal").addEventListener("change", async (e) => {
    const g = Math.max(1, Math.min(8, Number(e.target.value) || 4));
    state.settings = await invoke("save_settings", { patch: { pomo_goal: g } });
    hooks.renderPage();
  });
  ws.querySelectorAll("[data-ps]").forEach((b) => b.addEventListener("click", () => { p.soundMode = b.dataset.ps; sounds.click(); hooks.renderPage(); }));
  document.getElementById("pm-test").addEventListener("click", () => sounds.bell());
}

/* =========================================================================
   3. CALCULATOR (`21_calculator.png`) — Exact safe recursive-descent parser
   ========================================================================= */
function evalExprSafe(raw) {
  const s = String(raw || "")
    .replaceAll("×", "*")
    .replaceAll("÷", "/")
    .replaceAll("−", "-")
    .replaceAll(",", ".")
    .replace(/\s+/g, "");
  if (!s) return 0;
  let i = 0;
  const peek = () => s[i];
  const parseExpr = () => {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const r = parseTerm();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const parseTerm = () => {
    let v = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const op = s[i++];
      const r = parseUnary();
      if (op === "/" && r === 0) throw new Error("Division by zero");
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const parseUnary = () => {
    if (peek() === "-") { i++; return -parseUnary(); }
    if (peek() === "+") { i++; return parseUnary(); }
    return parsePrimary();
  };
  const parsePrimary = () => {
    let v;
    if (peek() === "(") {
      i++;
      v = parseExpr();
      if (peek() !== ")") throw new Error("Unclosed paren");
      i++;
    } else {
      const start = i;
      while (i < s.length && ((s[i] >= "0" && s[i] <= "9") || s[i] === ".")) i++;
      if (i === start) throw new Error("Invalid syntax");
      v = Number(s.slice(start, i));
      if (!Number.isFinite(v)) throw new Error("Invalid number");
    }
    while (peek() === "%") { i++; v /= 100; }
    return v;
  };
  const res = parseExpr();
  if (i !== s.length) throw new Error("Unexpected token");
  return res;
}

function fmtCalcNum(n) {
  if (!Number.isFinite(n)) return "Error";
  const rounded = Math.abs(n) < 1e-12 ? 0 : Number(n.toPrecision(12));
  return String(rounded);
}

function calcPress(tok) {
  const c = state.calc;
  if (tok === "C") { c.expr = ""; c.value = "0"; c.justEvaluated = false; }
  else if (tok === "BS") {
    c.expr = c.expr.slice(0, -1);
    c.value = c.expr || "0";
    c.justEvaluated = false;
  } else if (tok === "()") {
    const opens = (c.expr.match(/\(/g) || []).length;
    const closes = (c.expr.match(/\)/g) || []).length;
    const last = c.expr.slice(-1);
    c.expr += opens > closes && /[\d)%]/.test(last) ? ")" : "(";
    c.value = c.expr;
    c.justEvaluated = false;
  } else if (tok === "=") {
    if (!c.expr.trim()) return;
    try {
      const out = fmtCalcNum(evalExprSafe(c.expr));
      const hist = Array.isArray(state.settings.calc_history) ? [...state.settings.calc_history] : [];
      hist.unshift(`${c.expr} = ${out}`);
      if (hist.length > 30) hist.pop();
      state.settings.calc_history = hist;
      invoke("save_settings", { patch: { calc_history: hist } }).catch(() => {});
      c.value = out;
      c.expr = out === "Error" ? "" : out;
      c.justEvaluated = true;
    } catch {
      c.value = "Error";
      c.justEvaluated = true;
    }
  } else {
    const isOp = ["+", "−", "×", "÷", "%"].includes(tok);
    if (c.justEvaluated && !isOp && tok !== "(" && tok !== ")") c.expr = "";
    c.justEvaluated = false;
    c.expr += tok;
    c.value = c.expr;
  }
  if (state.activePage === "calculator") hooks.renderPage();
}

export function handleCalcKey(key) {
  if (state.activePage !== "calculator") return false;
  if (/^[0-9.()%]$/.test(key)) { calcPress(key); return true; }
  if (key === "+") { calcPress("+"); return true; }
  if (key === "-") { calcPress("−"); return true; }
  if (key === "*") { calcPress("×"); return true; }
  if (key === "/") { calcPress("÷"); return true; }
  if (key === "Enter" || key === "=") { calcPress("="); return true; }
  if (key === "Backspace") { calcPress("BS"); return true; }
  if (key === "Escape" || key.toLowerCase() === "c") { calcPress("C"); return true; }
  return false;
}

export function renderCalculator(ws) {
  const c = state.calc;
  const hist = Array.isArray(state.settings.calc_history) ? state.settings.calc_history : [];
  const keys = [
    ["C", "op"], ["BS", "op", "⌫"], ["()", "op"], ["÷", "op"],
    ["7", ""], ["8", ""], ["9", ""], ["×", "op"],
    ["4", ""], ["5", ""], ["6", ""], ["−", "op"],
    ["1", ""], ["2", ""], ["3", ""], ["+", "op"],
    ["%", ""], ["0", ""], [".", ""], ["=", "eq"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("calculator")}

      <div class="two-col-32">
        <div class="card">
          <div class="calc-display-v3">
            <div class="calc-expr-v3">${c.justEvaluated ? "" : esc(c.expr && c.expr !== c.value ? c.expr : "")}</div>
            <div class="calc-val-v3" id="calc-val">${esc(c.value || "0")}</div>
          </div>
          <div class="calc-grid-v3">
            ${keys.map(([tok, cls, lbl]) => `<button type="button" class="calc-key calc-key-v3 ${cls}" data-ckey="${esc(tok)}">${esc(lbl || tok)}</button>`).join("")}
          </div>
        </div>

        <div class="card" style="display:flex;flex-direction:column">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:10px">
            <h2 class="section-title" style="margin:0">${esc(tOr("calc.history", "History"))}</h2>
            <button type="button" class="btn-ghost" id="calc-hclr" style="font-size:0.8889rem">${esc(t("common.clear"))}</button>
          </div>
          <div style="flex:1;overflow-y:auto;max-height:360px">
            ${
              hist.length
                ? hist.map((line) => `<button type="button" class="calc-hist-item" data-ch="${esc(line)}">${esc(line)}</button>`).join("")
                : ""
            }
          </div>
        </div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-ckey]").forEach((b) => {
    b.addEventListener("click", () => { sounds.tick(); calcPress(b.dataset.ckey); });
  });
  ws.querySelectorAll("[data-ch]").forEach((b) => {
    b.addEventListener("click", () => {
      const rhs = (b.dataset.ch.split("=")[1] || "").trim();
      if (rhs) { c.expr = rhs; c.value = rhs; c.justEvaluated = false; hooks.renderPage(); }
    });
  });
  document.getElementById("calc-hclr").addEventListener("click", () => {
    state.settings.calc_history = [];
    invoke("save_settings", { patch: { calc_history: [] } }).catch(() => {});
    hooks.renderPage();
  });
}

/* =========================================================================
   4. DRIVE LINK MAKER (`22_drive.png`)
   ========================================================================= */
function convertDriveUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const doc = s.match(/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (doc) return `https://docs.google.com/document/d/${doc[1]}/export?format=docx`;
  const sheet = s.match(/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (sheet) return `https://docs.google.com/spreadsheets/d/${sheet[1]}/export?format=xlsx`;
  const slide = s.match(/docs\.google\.com\/presentation\/d\/([a-zA-Z0-9_-]+)/);
  if (slide) return `https://docs.google.com/presentation/d/${slide[1]}/export/pptx`;
  const file = s.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (file) return `https://drive.google.com/uc?export=download&id=${file[1]}`;
  return "";
}

export function renderDrive(ws) {
  const d = state.drive;
  const out = convertDriveUrl(d.input);
  d.output = out;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("drive")}

      <div class="card">
        <div style="margin-bottom:22px">
          <label class="field-label" for="drv-in">${esc(tOr("drive.share", "Share link"))}</label>
          <input type="text" id="drv-in" class="line-input" value="${esc(d.input)}"
            placeholder="https://drive.google.com/file/d/…/view?usp=sharing" style="width:100%" autocomplete="off" />
        </div>
        <div>
          <label class="field-label" for="drv-out">${esc(tOr("drive.direct", "Direct download link"))}</label>
          <input type="text" id="drv-out" class="line-input mono" value="${esc(out)}" readonly
            placeholder="${esc(tOr("drive.auto", "Appears here automatically…"))}" style="width:100%" />
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="drv-copy" ${!out ? "disabled" : ""}>${esc(primaryLabel(tOr("drive.copy", "Copy")))}</button>
      </div>
    </div>
  `;

  document.getElementById("drv-in").addEventListener("input", (e) => {
    d.input = e.target.value;
    d.output = convertDriveUrl(d.input);
    const outEl = document.getElementById("drv-out");
    const cpBtn = document.getElementById("drv-copy");
    if (outEl) outEl.value = d.output;
    if (cpBtn) cpBtn.disabled = !d.output;
  });
  document.getElementById("drv-copy").addEventListener("click", async () => {
    if (!d.output) { shakeError(document.getElementById("drv-in")); return; }
    await copyTextSafe(d.output);
    sounds.success();
    showToast(tOr("drive.copied", "Direct link copied!"));
  });
}

void renderJobFooterHtml;
