import { state, hooks, t, anyJobRunning, showToast, updateTaskIndicator } from "./core.js";
import { invoke, isTauri } from "./ipc.js";

export const saving = () => state.powerMode === "saver" || state.powerMode === "ultra";
const controls = [];
let syncEffects;
let blackout;
let fade;
let counter, cancel;
let formatter;
function showCounter(job, message = "", countdown = false) {
  const value = job ? formatter.format((job.pct || 0) / 100) : message;
  if (value !== counter.textContent) counter.textContent = value;
  cancel.hidden = !countdown;
}
export function updateCounter(job) {
  if (state.powerMode === "saver" && job.jobId === tracked) showCounter(job);
}


// A modal keeps clicks and shortcuts away from the editor, even during the fade.
function dimWindow(dark) {
  if (!dark && !blackout.open) return;
  const root = document.documentElement;
  const from = blackout.open ? Number(getComputedStyle(blackout).opacity) : 0;
  fade?.cancel();
  root.classList.remove("screen-dark");
  if (dark && !blackout.open) {
    blackout.setAttribute("aria-label", t("power.normal"));
    blackout.showModal();
  }
  const end = dark ? 1 : 0;
  blackout.style.opacity = String(end);
  fade = blackout.animate([{ opacity: from }, { opacity: end }], {
    duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : (dark ? 480 : 280),
    easing: "cubic-bezier(.4,0,.2,1)",
  });
  fade.onfinish = event => {
    if (fade !== event.target) return;
    if (dark) root.classList.add("screen-dark");
    else blackout.close();
  };
}

function wake(event) {
  if (!blackout.open) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (state.powerMode === "saver") restorePower();
}

let tracked = null;
let result = "done";
let serial = Promise.resolve();
let generation = 0;

function refreshControls() {
  const active = anyJobRunning();
  for (const control of controls) {
    control.hidden = !active;
    if (!active) continue;
    const select = control.querySelector("select");
    if (select.lang !== state.locale.lang) {
      select.lang = state.locale.lang;
      select.setAttribute("aria-label", t("power.saver"));
      const modes = state.platform === "windows" ? ["normal", "saver", "ultra"] : ["normal", "saver"];
      select.replaceChildren(...modes.map(mode => new Option(t("power." + mode), mode)));
    }
    if (select.value !== state.powerMode) select.value = state.powerMode;
    const label = control.querySelector("span");
    const text = t(state.powerMode === "normal" ? "power.saver" : "power." + state.powerMode);
    if (label.textContent !== text) label.textContent = text;
    control.classList.toggle("enabled", saving());
  }
}

function setMode(mode) {
  const wasSaving = saving();
  state.powerMode = mode;
  dimWindow(saving());
  if (wasSaving !== saving()) {
    syncEffects();
    if (isTauri()) invoke("cmd_power_saver", { enabled: saving() }).catch(console.error);
  }
  refreshControls();
}

// Keep the selected tool until it finishes, then follow the oldest remaining job.
export function nextJob(jobs, tasks, preferred) {
  const running = Object.values(jobs).filter(j => j.running);
  return running.find(j => j.jobId === preferred) ||
    tasks.slice().reverse().map(task => running.find(j => j.jobId === task.jobId)).find(Boolean) ||
    running[0];
}

// Serialize the first show and later changes. Rust updates percentages directly.
function sendView(job, enter, message = "", countdown = false) {
  const session = generation;

  const view = {
    jobId: job?.jobId ?? null, pct: Math.round(job?.pct || 0), message, countdown,
    cancel: t("wd.cancel"),
  };
  serial = serial.then(async () => {
    if (session !== generation || state.powerMode !== "ultra") return;
    if (enter) {
      await fade.finished.catch(() => {});
      if (session !== generation || state.powerMode !== "ultra") return;
      view.pct = Math.round(job.pct || 0);
    }
    await invoke("cmd_mini", { view, enter });
  }).catch(() => {
    if (session !== generation) return;
    restorePower();

    showToast(t("power.failed"));
  });
}

function choose(mode) {
  if (!anyJobRunning() || state.powerMode === "ultra") return refreshControls();
  if (mode === "normal") return;
  const job = nextJob(state.jobs, state.tasks, state.jobs[state.activePage]?.jobId);
  if (mode === "ultra" && !isTauri()) { refreshControls(); showToast(t("power.failed")); return; }
  if (!job || (mode === "ultra" && state.platform !== "windows")) return refreshControls();
  generation++;
  tracked = job.jobId;
  result = "done";
  formatter = new Intl.NumberFormat(state.locale.lang, { style:"percent", maximumFractionDigits:1 });
  cancel.textContent = t("wd.cancel");
  showCounter(job);
  setMode(mode);
  if (mode === "ultra") sendView(job, true);
}

export function restorePower() {
  if (!saving()) return;
  generation++;
  tracked = null;
  setMode("normal");
  hooks.renderPage();
  updateTaskIndicator();
}

export function miniStatus(message = "", countdown = Boolean(message)) {
  if (!saving()) return;
  const label = message || t("power." + result);
  showCounter(null, label, countdown);
  if (state.powerMode === "ultra") sendView(null, false, label, countdown);
}

export function installPowerSaver(onEffects, onCancel) {
  state.powerMode = "normal";
  syncEffects = onEffects;
  blackout = document.createElement("dialog");
  blackout.id = "power-blackout";
  counter = document.createElement("output");
  counter.setAttribute("aria-live", "off");
  cancel = document.createElement("button");
  cancel.type = "button";
  cancel.hidden = true;
  cancel.onclick = event => { event.stopPropagation(); onCancel(); };
  blackout.append(counter, cancel);
  document.body.append(blackout);
  blackout.addEventListener("click", wake);
  blackout.addEventListener("cancel", wake);
  window.addEventListener("keydown", event => {
    if (blackout.open && !event.altKey && !event.metaKey) wake(event);
  }, true);
  for (const host of [document.querySelector(".job-overlay"), document.querySelector(".task-drawer-head")]) {
    const control = document.createElement("label");
    control.className = "power-choice";
    control.hidden = true;
    control.innerHTML = `<svg width="18" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
      <rect x="1" y="3" width="15" height="10" rx="2"/><path d="M18.5 6v4"/><path class="charge" d="M4 6h9v4H4z" fill="currentColor" stroke="none"/>
      </svg><span></span><svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path d="m1 1 4 4 4-4" stroke="currentColor" fill="none"/></svg>
      <select></select>`;
    control.querySelector("select").onchange = e => choose(e.target.value);
    if (host.matches(".job-overlay")) host.prepend(control);
    else host.after(control);
    controls.push(control);
  }
  hooks.syncPower = refreshControls;
  hooks.onJobSettled = (status, last) => {
    if (!saving()) return;
    result = status;
    if (last) return miniStatus();
    const job = nextJob(state.jobs, state.tasks, tracked);
    if (job && job.jobId !== tracked) {
      tracked = job.jobId;
      showCounter(job);
      if (state.powerMode === "ultra") sendView(job, false);
    }
  };
}
