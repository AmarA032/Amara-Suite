/**
 * Utility Tools: Native Win32 Auto Clicker, Pomodoro Timer, Calculator & Drive Link.
 */
import { copyTextSafe, invoke, openExternal } from "../ipc.js";
import { sounds } from "../feel.js";
import { esc, hooks, pageWrapClass, primaryLabel, showToast, state, t } from "../core.js";

// ========================================================================= AUTO CLICKER (Win32 SendInput)
function buildClickerCfg() {
  const c = state.clicker;
  return {
    kind: c.kind,
    button: c.button,
    key: c.key || "space",
    cps_min: Number(c.cpsMin) || 8,
    cps_max: Math.max(Number(c.cpsMin) || 8, Number(c.cpsMax) || 12),
    jitter_ms: Number(c.jitterMs) || 0,
    delay_3s: Boolean(c.delay3s),
    limit: Math.max(0, Math.floor(Number(c.limit) || 0)),
    hotkey: (c.hotkey || "f6").toLowerCase(),
  };
}

export function renderClicker(ws) {
  const c = state.clicker;
  const hkLabel = c.hotkey.toUpperCase();
  const statusLine = c.running
    ? c.countdown > 0
      ? `Starting in ${c.countdown}…`
      : `Active · ${c.count.toLocaleString()} clicks`
    : c.count > 0
      ? `Stopped · last run ${c.count.toLocaleString()} clicks`
      : `Idle · ready`;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.clicker.title"))}</h1>
        <p class="page-sub">${esc(t("page.clicker.sub"))}</p>
      </header>

      <div class="card">
        <div class="segmented" role="group">
          <button type="button" class="seg-btn" data-ckind="mouse" aria-pressed="${c.kind === "mouse"}" ${c.running ? "disabled" : ""}>${esc(t("clk.mouse"))}</button>
          <button type="button" class="seg-btn" data-ckind="key" aria-pressed="${c.kind === "key"}" ${c.running ? "disabled" : ""}>${esc(t("clk.keyboard"))}</button>
        </div>

        <div class="form-grid">
          ${
            c.kind === "mouse"
              ? `
            <div>
              <label class="field-label" for="clk-btn">${esc(t("clk.mouse"))}</label>
              <select id="clk-btn" class="line-select" style="width:100%" ${c.running ? "disabled" : ""}>
                <option value="left" ${c.button === "left" ? "selected" : ""}>${esc(t("clk.left"))}</option>
                <option value="right" ${c.button === "right" ? "selected" : ""}>${esc(t("clk.right"))}</option>
                <option value="middle" ${c.button === "middle" ? "selected" : ""}>${esc(t("clk.middle"))}</option>
              </select>
            </div>`
              : `
            <div>
              <label class="field-label" for="clk-key">${esc(t("clk.keyboard"))}</label>
              <input type="text" id="clk-key" class="line-input mono" style="width:100%" placeholder="${esc(t("clk.key_ph"))}" value="${esc(c.key)}" ${c.running ? "disabled" : ""} />
            </div>`
          }
          <div>
            <label class="field-label" for="clk-hk">Global hotkey</label>
            <select id="clk-hk" class="line-select mono" style="width:100%" ${c.running ? "disabled" : ""}>
              ${["f4", "f5", "f6", "f7", "f8", "f9", "f10", "insert", "pause"]
                .map((k) => `<option value="${k}" ${c.hotkey === k ? "selected" : ""}>${k.toUpperCase()}</option>`)
                .join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="clk-lo">${esc(t("clk.cps"))} — min</label>
            <input type="number" id="clk-lo" class="line-input mono" style="width:100%" min="0.2" max="60" step="0.5" value="${c.cpsMin}" ${c.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="clk-hi">${esc(t("clk.cps"))} — max</label>
            <input type="number" id="clk-hi" class="line-input mono" style="width:100%" min="0.2" max="60" step="0.5" value="${c.cpsMax}" ${c.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="clk-jit">${esc(t("clk.jitter"))} (<span class="mono" id="clk-jit-v">${c.jitterMs}</span> ms)</label>
            <input type="range" id="clk-jit" class="range-slider" min="0" max="150" value="${c.jitterMs}" ${c.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="clk-lim">${esc(t("clk.limit"))} (0 = ∞)</label>
            <input type="number" id="clk-lim" class="line-input mono" style="width:100%" min="0" max="1000000" value="${c.limit}" ${c.running ? "disabled" : ""} />
          </div>
        </div>

        <label class="row-inline" style="margin-top:16px;gap:8px;font-size:12.5px">
          <input type="checkbox" id="clk-del" ${c.delay3s ? "checked" : ""} ${c.running ? "disabled" : ""} />
          ${esc(t("clk.delay"))}
        </label>
        <p class="muted-text" style="margin:10px 0 0">${esc(t("clk.jitter_hint"))}</p>
        <p class="muted-text" style="margin:6px 0 0">${esc(t("clk.hotkey", { key: hkLabel }))}</p>
      </div>

      <div class="row-inline" style="justify-content:space-between">
        <div class="row-inline">
          ${
            c.running
              ? `<button type="button" class="btn-danger" id="clk-stop" style="padding:10px 26px">${esc(t("clk.stop"))}</button>`
              : `<button type="button" class="btn-primary" id="clk-start">${esc(primaryLabel(t("clk.start")))}</button>`
          }
          <span class="mono ${c.running ? "status-ok" : "muted-text"}" id="clk-status">${esc(statusLine)}</span>
        </div>
        <span class="muted-text mono" style="font-size:11px">Native Win32 SendInput</span>
      </div>
    </div>
  `;

  const sync = () => invoke("clicker_update", { cfg: buildClickerCfg() }).catch(() => {});

  ws.querySelectorAll("[data-ckind]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); c.kind = b.dataset.ckind; sync(); hooks.renderPage(); });
  });
  document.getElementById("clk-btn")?.addEventListener("change", (e) => { c.button = e.target.value; sync(); });
  document.getElementById("clk-key")?.addEventListener("input", (e) => { c.key = e.target.value; sync(); });
  document.getElementById("clk-hk").addEventListener("change", (e) => {
    c.hotkey = e.target.value;
    sync();
    hooks.patchSettings({ clicker_hotkey: c.hotkey });
  });
  document.getElementById("clk-lo").addEventListener("input", (e) => { c.cpsMin = parseFloat(e.target.value) || 1; sync(); });
  document.getElementById("clk-hi").addEventListener("input", (e) => { c.cpsMax = parseFloat(e.target.value) || 1; sync(); });
  document.getElementById("clk-jit").addEventListener("input", (e) => {
    c.jitterMs = Number(e.target.value);
    document.getElementById("clk-jit-v").textContent = String(c.jitterMs);
    sync();
  });
  document.getElementById("clk-lim").addEventListener("input", (e) => { c.limit = Math.max(0, Number(e.target.value) || 0); sync(); });
  document.getElementById("clk-del").addEventListener("change", (e) => { c.delay3s = e.target.checked; sync(); });

  document.getElementById("clk-start")?.addEventListener("click", () => {
    sounds.click();
    invoke("clicker_start", { cfg: buildClickerCfg() });
  });
  document.getElementById("clk-stop")?.addEventListener("click", () => {
    sounds.click();
    invoke("clicker_stop");
  });
}

// ========================================================================= POMODORO TIMER
function pomoDurationSec(phase) {
  const s = state.settings;
  if (phase === "short") return (Number(s.pomo_short) || 5) * 60;
  if (phase === "long") return (Number(s.pomo_long) || 15) * 60;
  return (Number(s.pomo_work) || 25) * 60;
}

function setPomoPhase(phase) {
  const p = state.pomo;
  p.running = false;
  clearInterval(p.timerId);
  p.timerId = 0;
  p.phase = phase;
  p.totalSec = pomoDurationSec(phase);
  p.leftSec = p.totalSec;
}

function drawPomoRing() {
  const cv = document.getElementById("pomo-ring");
  if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const sz = 228;
  cv.width = sz * dpr;
  cv.height = sz * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, sz, sz);

  const cx = sz / 2, cy = sz / 2, r = 98;
  const cs = getComputedStyle(document.documentElement);
  const line = cs.getPropertyValue("--line").trim() || "rgba(255,255,255,0.14)";
  const accent = cs.getPropertyValue("--accent").trim() || "#f5f5f7";

  ctx.lineWidth = 3;
  ctx.strokeStyle = line;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  const p = state.pomo;
  const frac = p.totalSec > 0 ? Math.max(0, Math.min(1, p.leftSec / p.totalSec)) : 0;
  ctx.lineWidth = 4;
  ctx.lineCap = "round";
  if (state.settings.ufuk) {
    const g = ctx.createLinearGradient(0, cy, sz, cy);
    g.addColorStop(0, "#ff8c2e");
    g.addColorStop(0.5, "#ffffff");
    g.addColorStop(1, "#4d85ff");
    ctx.strokeStyle = g;
  } else {
    ctx.strokeStyle = accent;
  }
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
  ctx.stroke();
}

function tickPomo() {
  const p = state.pomo;
  if (!p.running) return;
  p.leftSec -= 1;
  if (p.leftSec <= 0) {
    sounds.bell();
    const goal = Number(state.settings.pomo_goal) || 4;
    if (p.phase === "work") {
      p.doneCount += 1;
      const next = p.doneCount % goal === 0 ? "long" : "short";
      showToast(next === "long" ? t("pomo.n.long_title") : t("pomo.n.short_title"));
      setPomoPhase(next);
    } else {
      showToast(t("pomo.n.work_title"));
      setPomoPhase("work");
    }
    if (state.activePage === "pomodoro") hooks.renderPage();
    return;
  }
  const el = document.getElementById("pomo-clock");
  if (el) {
    const m = Math.floor(p.leftSec / 60);
    const s = p.leftSec % 60;
    el.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    drawPomoRing();
  }
}

export function renderPomodoro(ws) {
  const p = state.pomo;
  const s = state.settings;
  if (!p.running && p.leftSec === 25 * 60 && p.phase === "work" && Number(s.pomo_work) && Number(s.pomo_work) !== 25) {
    p.totalSec = pomoDurationSec("work");
    p.leftSec = p.totalSec;
  }
  const mm = String(Math.floor(p.leftSec / 60)).padStart(2, "0");
  const ss = String(p.leftSec % 60).padStart(2, "0");

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.pomodoro.title"))}</h1>
        <p class="page-sub">${esc(t("page.pomodoro.sub"))}</p>
      </header>

      <div class="card pomo-stage">
        <div class="segmented" style="justify-content:center">
          <button type="button" class="seg-btn" data-pphase="work" aria-pressed="${p.phase === "work"}">Focus</button>
          <button type="button" class="seg-btn" data-pphase="short" aria-pressed="${p.phase === "short"}">${esc(t("pomo.short") || "Short break")}</button>
          <button type="button" class="seg-btn" data-pphase="long" aria-pressed="${p.phase === "long"}">${esc(t("pomo.long"))}</button>
        </div>

        <div class="pomo-ring-wrap">
          <canvas id="pomo-ring"></canvas>
          <span class="pomo-time mono" id="pomo-clock">${mm}:${ss}</span>
        </div>

        <div class="row-inline" style="gap:10px">
          <button type="button" class="btn-primary" id="pomo-toggle">
            ${esc(primaryLabel(p.running ? t("pomo.pause") : t("clk.start")))}
          </button>
          <button type="button" class="btn-outline" id="pomo-reset">${esc(t("pomo.reset"))}</button>
        </div>
        <p class="muted-text" style="margin:14px 0 0">${esc(t("pomo.done", { n: p.doneCount }))}</p>
      </div>

      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="pm-w">Focus (${esc(t("pomo.min"))})</label>
            <input type="number" id="pm-w" class="line-input mono" style="width:100%" min="1" max="120" value="${Number(s.pomo_work) || 25}" />
          </div>
          <div>
            <label class="field-label" for="pm-s">Short break (${esc(t("pomo.min"))})</label>
            <input type="number" id="pm-s" class="line-input mono" style="width:100%" min="1" max="60" value="${Number(s.pomo_short) || 5}" />
          </div>
          <div>
            <label class="field-label" for="pm-l">${esc(t("pomo.long"))} (${esc(t("pomo.min"))})</label>
            <input type="number" id="pm-l" class="line-input mono" style="width:100%" min="1" max="90" value="${Number(s.pomo_long) || 15}" />
          </div>
          <div>
            <label class="field-label" for="pm-g">${esc(t("pomo.goal"))}</label>
            <input type="number" id="pm-g" class="line-input mono" style="width:100%" min="1" max="12" value="${Number(s.pomo_goal) || 4}" />
          </div>
        </div>
      </div>
    </div>
  `;

  drawPomoRing();

  ws.querySelectorAll("[data-pphase]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); setPomoPhase(b.dataset.pphase); hooks.renderPage(); });
  });
  document.getElementById("pomo-toggle").addEventListener("click", () => {
    sounds.click();
    if (p.running) {
      p.running = false;
      clearInterval(p.timerId);
      p.timerId = 0;
    } else {
      p.running = true;
      p.timerId = setInterval(tickPomo, 1000);
    }
    hooks.renderPage();
  });
  document.getElementById("pomo-reset").addEventListener("click", () => {
    sounds.click();
    setPomoPhase(p.phase);
    hooks.renderPage();
  });

  const bindDur = (id, key, phase) => {
    document.getElementById(id).addEventListener("change", async (e) => {
      const v = Math.max(1, Math.min(120, Math.floor(Number(e.target.value) || 1)));
      await hooks.patchSettings({ [key]: v });
      if (!p.running && p.phase === phase) {
        setPomoPhase(phase);
        hooks.renderPage();
      }
    });
  };
  bindDur("pm-w", "pomo_work", "work");
  bindDur("pm-s", "pomo_short", "short");
  bindDur("pm-l", "pomo_long", "long");
  document.getElementById("pm-g").addEventListener("change", (e) => {
    hooks.patchSettings({ pomo_goal: Math.max(1, Math.min(12, Math.floor(Number(e.target.value) || 4))) });
  });
}

// ========================================================================= CALCULATOR (Safe recursive descent parser — zero eval!)
function safeEvalExpr(raw) {
  const s = raw.replaceAll("×", "*").replaceAll("÷", "/").replaceAll("−", "-").replaceAll(" ", "");
  if (!s || !/^[0-9+\-*/().%]+$/.test(s)) throw new Error("INVALID");
  let pos = 0;
  const peek = () => s[pos];
  const eat = (ch) => { if (s[pos] === ch) { pos++; return true; } return false; };

  function parseExpr() {
    let v = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = s[pos++];
      const r = parseTerm();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function parseTerm() {
    let v = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const op = s[pos++];
      const r = parseUnary();
      if (op === "/") {
        if (Math.abs(r) < 1e-15) throw new Error("DIV0");
        v /= r;
      } else {
        v *= r;
      }
    }
    return v;
  }
  function parseUnary() {
    if (eat("+")) return parseUnary();
    if (eat("-")) return -parseUnary();
    let v = parsePrimary();
    while (eat("%")) v /= 100;
    return v;
  }
  function parsePrimary() {
    if (eat("(")) {
      const v = parseExpr();
      if (!eat(")")) throw new Error("INVALID");
      return v;
    }
    const start = pos;
    while (pos < s.length && ((s[pos] >= "0" && s[pos] <= "9") || s[pos] === ".")) pos++;
    if (pos === start) throw new Error("INVALID");
    const num = Number(s.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error("INVALID");
    return num;
  }

  const out = parseExpr();
  if (pos !== s.length || !Number.isFinite(out)) throw new Error("INVALID");
  return Number(out.toPrecision(12));
}

export function handleCalcKey(key) {
  if (state.activePage !== "calculator") return false;
  const c = state.calc;
  if (/^[0-9.()+\-*/%]$/.test(key)) {
    if (c.justEvaluated && /[0-9.]/.test(key)) c.expr = "";
    c.justEvaluated = false;
    c.expr += key;
    c.value = c.expr;
    updateCalcDom();
    return true;
  }
  if (key === "Backspace") {
    c.justEvaluated = false;
    c.expr = c.expr.slice(0, -1);
    c.value = c.expr || "0";
    updateCalcDom();
    return true;
  }
  if (key === "Escape") {
    c.expr = "";
    c.value = "0";
    c.justEvaluated = false;
    updateCalcDom();
    return true;
  }
  if (key === "Enter" || key === "=") {
    evalCalcNow();
    return true;
  }
  return false;
}

function updateCalcDom() {
  const e = document.getElementById("calc-expr");
  const v = document.getElementById("calc-val");
  if (e) e.textContent = state.calc.expr || " ";
  if (v) v.textContent = state.calc.value;
}

function evalCalcNow() {
  const c = state.calc;
  if (!c.expr.trim()) return;
  try {
    const res = safeEvalExpr(c.expr);
    const entry = `${c.expr} = ${res}`;
    c.value = String(res);
    c.expr = String(res);
    c.justEvaluated = true;
    const hist = Array.isArray(state.settings.calc_history) ? [...state.settings.calc_history] : [];
    hist.unshift(entry);
    if (hist.length > 20) hist.length = 20;
    sounds.click();
    hooks.patchSettings({ calc_history: hist });
  } catch (err) {
    sounds.error();
    c.value = err.message === "DIV0" ? t("calc.div_zero") : t("calc.invalid");
    c.justEvaluated = true;
    updateCalcDom();
  }
}

export function renderCalculator(ws) {
  const c = state.calc;
  const hist = Array.isArray(state.settings.calc_history) ? state.settings.calc_history : [];
  const keys = [
    ["C", "op"], ["(", "op"], [")", "op"], ["÷", "op"],
    ["7", "n"], ["8", "n"], ["9", "n"], ["×", "op"],
    ["4", "n"], ["5", "n"], ["6", "n"], ["−", "op"],
    ["1", "n"], ["2", "n"], ["3", "n"], ["+", "op"],
    ["0", "n"], [".", "n"], ["⌫", "op"], ["=", "eq"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.calculator.title"))}</h1>
        <p class="page-sub">${esc(t("page.calculator.sub"))}</p>
      </header>

      <div class="calc-layout">
        <div class="card">
          <div class="calc-screen">
            <div class="calc-expr" id="calc-expr">${esc(c.expr || " ")}</div>
            <div class="calc-val mono" id="calc-val">${esc(c.value)}</div>
          </div>
          <div class="calc-grid">
            ${keys
              .map(([k, kind]) => {
                const cls = kind === "eq" ? "calc-eq" : kind === "op" ? "calc-op" : "calc-btn";
                return `<button type="button" class="${cls}" data-ck="${esc(k)}">${esc(k)}</button>`;
              })
              .join("")}
          </div>
          <p class="muted-text" style="margin:14px 0 0;font-size:11.5px">${esc(t("calc.keys"))}</p>
        </div>

        <div class="card" style="min-height:320px;display:flex;flex-direction:column">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
            <span class="section-title" style="margin:0">${esc(t("calc.history"))}</span>
            ${hist.length ? `<button type="button" class="btn-ghost" id="calc-ch" style="font-size:11.5px">${esc(t("calc.clear_hist"))}</button>` : ""}
          </div>
          <div style="flex:1;overflow-y:auto;max-height:300px">
            ${
              hist.length
                ? hist.map((h) => `<button type="button" class="calc-hist-item" data-use="${esc(h.split("=").pop()?.trim() || "")}">${esc(h)}</button>`).join("")
                : `<span class="muted-text" style="font-size:12px">—</span>`
            }
          </div>
        </div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-ck]").forEach((b) => {
    b.addEventListener("click", () => {
      sounds.click();
      const k = b.dataset.ck;
      if (k === "C") handleCalcKey("Escape");
      else if (k === "⌫") handleCalcKey("Backspace");
      else if (k === "=") evalCalcNow();
      else if (k === "×") handleCalcKey("*");
      else if (k === "÷") handleCalcKey("/");
      else if (k === "−") handleCalcKey("-");
      else handleCalcKey(k);
    });
  });
  document.getElementById("calc-ch")?.addEventListener("click", () => hooks.patchSettings({ calc_history: [] }));
  ws.querySelectorAll("[data-use]").forEach((b) => {
    b.addEventListener("click", () => {
      c.expr = b.dataset.use;
      c.value = b.dataset.use;
      c.justEvaluated = false;
      updateCalcDom();
    });
  });
}

// ========================================================================= DRIVE LINK CONVERTER
function convertDriveUrl(raw) {
  const u = raw.trim();
  if (!u) return { out: "", msg: "" };
  const doc = u.match(/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]{20,})/);
  if (doc) {
    const ext = { document: "docx", spreadsheets: "xlsx", presentation: "pptx" }[doc[1]];
    return { out: `https://docs.google.com/${doc[1]}/d/${doc[2]}/export?format=${ext}`, msg: t("drive.ok"), ok: true };
  }
  if (u.includes("folders/")) return { out: "", msg: t("drive.folder"), ok: false };
  const file = u.match(/(?:file\/d\/|open\?id=|uc\?(?:[^#]*&)?id=|\/d\/)([a-zA-Z0-9_-]{20,})/);
  if (file) return { out: `https://drive.google.com/uc?export=download&id=${file[1]}`, msg: t("drive.ok"), ok: true };
  return { out: "", msg: t("drive.bad"), ok: false };
}

export function renderDrive(ws) {
  const d = state.drive;
  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.drive.title"))}</h1>
        <p class="page-sub">${esc(t("page.drive.sub"))}</p>
      </header>

      <div class="card">
        <label class="field-label" for="drv-in">${esc(t("drive.share"))}</label>
        <input type="text" id="drv-in" class="line-input" style="width:100%;margin-bottom:20px" placeholder="https://drive.google.com/file/d/…/view?usp=sharing" value="${esc(d.input)}" />

        <label class="field-label" for="drv-out">${esc(t("drive.direct"))}</label>
        <input type="text" id="drv-out" class="line-input mono" style="width:100%" readonly placeholder="${esc(t("drive.auto"))}" value="${esc(d.output)}" />

        <p class="muted-text" id="drv-st" style="margin:12px 0 0">${esc(d.status || t("drive.hint"))}</p>
        <p class="muted-text" style="margin:6px 0 0;font-size:11.5px">${esc(t("drive.types"))}</p>
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="drv-copy" ${!d.output ? "disabled" : ""}>${esc(primaryLabel(t("drive.copy")))}</button>
        <button type="button" class="btn-outline" id="drv-open" ${!d.output ? "disabled" : ""}>Open</button>
      </div>
    </div>
  `;

  document.getElementById("drv-in").addEventListener("input", (e) => {
    d.input = e.target.value;
    const r = convertDriveUrl(d.input);
    d.output = r.out;
    d.status = r.msg;
    document.getElementById("drv-out").value = d.output;
    const st = document.getElementById("drv-st");
    st.textContent = d.status || t("drive.hint");
    st.className = r.out ? "status-ok" : d.input.trim() ? "status-warn" : "muted-text";
    document.getElementById("drv-copy").disabled = !d.output;
    document.getElementById("drv-open").disabled = !d.output;
  });

  document.getElementById("drv-copy").addEventListener("click", async () => {
    if (!d.output) return;
    await copyTextSafe(d.output);
    sounds.success();
    showToast(t("drive.copied"));
  });
  document.getElementById("drv-open").addEventListener("click", () => {
    if (d.output) openExternal(d.output);
  });
}
