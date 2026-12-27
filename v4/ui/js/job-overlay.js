import { rollNumber } from "./convert-motion.js";
import { state, t, iconSpan, showConfirmDialog, stopToolJob } from "./core.js";
import { JobHalftone } from "./job-halftone.js";

// A single layer above the scrolling editor. Jobs are owned by their tools,
// so leaving a page only detaches the visual effect, never the actual job.
export class JobOverlay {
  constructor() {
    this.ws = document.getElementById("workspace");
    this.head = document.getElementById("studio-head");
    const layer = this.layer = document.createElement("section");
    layer.className = "job-overlay";
    layer.inert = true;
    layer.setAttribute("aria-labelledby", "job-file");
    layer.innerHTML = `
      <div class="job-field" aria-hidden="true"></div>
      <div class="job-readout">
        <div id="job-file" dir="auto"></div>
        <div class="job-value"></div>
        <div class="job-meter" role="progressbar" aria-labelledby="job-file" aria-valuemin="0" aria-valuemax="100"><div></div></div>
        <div class="job-detail"></div>
      </div>
      <div class="job-actions">
        <div class="job-log"></div>
        <button type="button" class="job-remove">${iconSpan("x", "sm")}<span></span></button>
        <button type="button" class="job-stop">${iconSpan("circle-x", "sm")}<span></span></button>
      </div>`;
    document.getElementById("studio").append(layer);
    this.field = new JobHalftone(layer.querySelector(".job-field"));
    this.remove = layer.querySelector(".job-remove");
    this.stop = layer.querySelector(".job-stop");
    this.stop.onclick = () => this.cancel(false);
    this.remove.onclick = () => this.cancel(true);
    this.meter = layer.querySelector(".job-meter");
    this.value = layer.querySelector(".job-value");
    this.detail = layer.querySelector(".job-detail");
  }

  sync() {
    const key = state.activePage;
    const job = state.jobs[key];
    const active = !!job?.running && state.settings.moon_halftone !== false;
    if (this.slot !== job) this.value.replaceChildren();
    this.slot = active ? job : null;
    this.ws.inert = this.head.inert = active;
    this.layer.inert = !active;
    this.layer.classList.toggle("is-visible", active);
    this.field.configure(!state.settings.calm && state.settings.animations !== false);
    this.field.setBusy(active);
    const logs = this.layer.querySelector(".job-log");
    logs.replaceChildren();
    if (!active) return;
    const log = this.ws.querySelector(".log-details");
    if (log) logs.append(log);
    const file = job.input?.file;
    this.layer.querySelector("#job-file").textContent = file?.name || t("nav." + key);
    this.remove.hidden = !file;
    this.remove.lastElementChild.textContent = t(file?.kind === "video" ? "job.remove_clip" : "job.remove_file");
    this.stopLabel = t(file?.kind === "video" ? "job.stop_render" : "clk.stop");
    this.progress(job);
  }

  progress(job) {
    if (!job || this.slot !== job) return;
    const pct = Math.max(0, Math.min(100, Number(job.pct) || 0));
    const label = new Intl.NumberFormat(state.locale.lang || "en",
      { style: "percent", maximumFractionDigits: 1 }).format(pct / 100);
    rollNumber(this.value, label);
    this.meter.setAttribute("aria-valuenow", pct.toFixed(1));
    this.meter.firstElementChild.style.width = pct + "%";
    const status = job.statusText.replace(/\s*·?\s*\d+(?:\.\d+)?%/, "").replace(/^\s*·\s*/, "");
    this.detail.textContent = [status, job.etaText].filter(Boolean).join(" · ");
    this.remove.disabled = this.stop.disabled = job.stopping;
    this.stop.lastElementChild.textContent = job.stopping ? t("job.stopping") : this.stopLabel;
  }

  async cancel(remove) {
    const slot = this.slot;
    if (!slot?.running || slot.stopping) return;
    const id = slot.jobId;
    if (remove) {
      const label = this.remove.textContent.trim();
      const ok = await showConfirmDialog({ title: label, message: t("job.confirm_remove"), confirmText: label });
      if (!ok || this.slot !== slot || slot.jobId !== id || !slot.running) return;
    }
    const request = stopToolJob(slot, remove);
    this.progress(slot);
    await request;
    this.progress(slot);
  }
}
