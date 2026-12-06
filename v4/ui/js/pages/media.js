/**
 * Media Tools (FFmpeg + yt-dlp pure Rust backends):
 *  - Video Download (`download`)
 *  - Format Converter (`convert`)
 *  - File Compressor (`compress`)
 *  - Cut & Trim Studio with 60fps interactive Canvas waveform (`cut`)
 *  - Speed, Reverse & Loop (`speed`)
 *  - Vertical Video 9:16 with live frame preview (`vertical`)
 *  - GIF Studio 2-pass custom palette (`gif`)
 *  - Audio Normalize 2-pass EBU R128 (`normalize`)
 */
import { fileToUrl, invoke, isTauri, openExternal, pickFile } from "../ipc.js";
import { sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EDIT_EXTS,
  VIDEO_EXTS,
  bindJobFooter,
  esc,
  executeToolJob,
  fmtDur,
  fmtDurPrecise,
  fmtMediaLine,
  hooks,
  pageWrapClass,
  primaryLabel,
  renderJobFooterHtml,
  showToast,
  state,
  t,
} from "../core.js";

async function pickSingle(exts) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) {
    if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
    return null;
  }
  return invoke("cmd_probe_media", { path: p });
}

function fileChipHtml(info, clearId, running, extraTag = "") {
  return `
    <div class="file-chip">
      <div>
        <span class="file-chip-name">${esc(info.name)}</span>
        <span class="file-chip-meta">${esc(fmtMediaLine(info))}${extraTag}</span>
      </div>
      <button type="button" class="btn-ghost" id="${clearId}" ${running ? "disabled" : ""}>${esc(t("common.clear"))}</button>
    </div>`;
}

// ========================================================================= 1. VIDEO DOWNLOAD (yt-dlp)
export async function ensureYtdlpStatus() {
  if (state.ytdlp) return;
  try {
    state.ytdlp = await invoke("get_ytdlp_status");
    if (state.activePage === "download") hooks.renderPage();
  } catch {}
}

export function renderDownload(ws) {
  const d = state.download;
  const slot = state.jobs.download;
  const yt = state.ytdlp;
  ensureYtdlpStatus();

  const qualities = [
    ["best", "Best MP4"],
    ["1080", "1080p"],
    ["720", "720p"],
    ["480", "480p"],
    ["mp3", "MP3"],
    ["m4a", "M4A"],
    ["opus", "Opus"],
    ["wav", "WAV"],
  ];
  const isAudio = ["mp3", "m4a", "opus", "wav"].includes(d.quality);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.download.title"))}</h1>
        <p class="page-sub">${esc(t("page.download.sub"))}</p>
      </header>

      ${
        yt && !yt.found
          ? `
        <div class="card" style="border-color:color-mix(in srgb, var(--warning) 45%, transparent)">
          <p class="status-warn" style="margin:0 0 8px;font-size:12.8px">yt-dlp binary not found. Place <span class="mono">yt-dlp.exe</span> next to the app, in <span class="mono">%APPDATA%\\AmaraSuite</span>, or in PATH.</p>
          <div class="row-inline">
            <button type="button" class="btn-outline" id="dl-get-yt">Download yt-dlp.exe</button>
            <button type="button" class="btn-ghost" id="dl-recheck">Re-check</button>
          </div>
        </div>`
          : ""
      }

      <div class="card">
        <label class="field-label" for="dl-url">URL</label>
        <div class="row-inline" style="align-items:flex-end;gap:12px">
          <input type="url" id="dl-url" class="line-input" style="flex:1;min-width:220px" placeholder="https://…" value="${esc(d.url)}" ${slot.running ? "disabled" : ""} />
          <button type="button" class="btn-outline" id="dl-fetch" ${!d.url.trim() || d.fetching || slot.running ? "disabled" : ""}>
            ${d.fetching ? esc(t("dl.fetching")) : "Check"}
          </button>
        </div>

        ${
          d.meta
            ? `
          <div class="meta-banner">
            <div style="min-width:0">
              <span class="file-chip-name">${esc(d.meta.title)}</span>
              <span class="file-chip-meta">${esc([d.meta.uploader, d.meta.extractor, d.meta.is_playlist ? `${d.meta.entry_count} items` : d.meta.duration ? fmtDur(d.meta.duration) : ""].filter(Boolean).join(" · "))}</span>
            </div>
            <button type="button" class="btn-ghost" id="dl-clear-meta">×</button>
          </div>`
            : ""
        }

        <div style="margin-top:20px">
          <span class="field-label">${esc(t("conv.codec"))}</span>
          <div class="segmented" style="gap:16px">
            ${qualities
              .map(([k, lbl]) => `<button type="button" class="seg-btn" data-dq="${k}" aria-pressed="${d.quality === k}" ${slot.running ? "disabled" : ""}>${esc(lbl)}</button>`)
              .join("")}
          </div>
        </div>

        <div class="form-grid" style="margin-top:10px;align-items:end">
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="dl-h264" ${d.h264 ? "checked" : ""} ${isAudio || slot.running ? "disabled" : ""} />
            H.264 + AAC (Premiere / After Effects safe)
          </label>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="dl-pl" ${d.playlist ? "checked" : ""} ${slot.running ? "disabled" : ""} />
            Playlist
          </label>
          <div>
            <label class="field-label" for="dl-ck">${esc(t("dl.cookies"))}</label>
            <select id="dl-ck" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              <option value="none" ${d.cookies === "none" ? "selected" : ""}>${esc(t("dl.ck.none"))}</option>
              <option value="firefox" ${d.cookies === "firefox" ? "selected" : ""}>Firefox</option>
              <option value="brave" ${d.cookies === "brave" ? "selected" : ""}>Brave</option>
              <option value="chrome" ${d.cookies === "chrome" ? "selected" : ""}>Chrome</option>
              <option value="edge" ${d.cookies === "edge" ? "selected" : ""}>Edge</option>
            </select>
          </div>
        </div>
        ${yt?.found ? `<p class="muted-text mono" style="margin:14px 0 0;font-size:11px">yt-dlp ${esc(yt.version)}</p>` : ""}
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="dl-start" ${!d.url.trim() || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("home.clip_go")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-download">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("download")}
    </div>
  `;

  document.getElementById("dl-get-yt")?.addEventListener("click", () => openExternal(yt.download_url));
  document.getElementById("dl-recheck")?.addEventListener("click", async () => {
    state.ytdlp = await invoke("get_ytdlp_status");
    hooks.renderPage();
  });

  const urlInp = document.getElementById("dl-url");
  urlInp.addEventListener("input", (e) => {
    d.url = e.target.value;
    document.getElementById("dl-start").disabled = !d.url.trim() || slot.running;
    document.getElementById("dl-fetch").disabled = !d.url.trim() || d.fetching || slot.running;
  });
  document.getElementById("dl-clear-meta")?.addEventListener("click", () => { d.meta = null; hooks.renderPage(); });
  document.getElementById("dl-fetch").addEventListener("click", async () => {
    const u = d.url.trim();
    if (!(await invoke("validate_url", { raw: u }))) { showToast(t("dl.bad_url")); return; }
    d.fetching = true;
    hooks.renderPage();
    try {
      d.meta = await invoke("cmd_fetch_video_meta", { url: u });
      sounds.click();
    } catch (err) {
      showToast(String(err));
    } finally {
      d.fetching = false;
      if (state.activePage === "download") hooks.renderPage();
    }
  });

  ws.querySelectorAll("[data-dq]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); d.quality = b.dataset.dq; hooks.renderPage(); });
  });
  document.getElementById("dl-h264").addEventListener("change", (e) => { d.h264 = e.target.checked; });
  document.getElementById("dl-pl").addEventListener("change", (e) => { d.playlist = e.target.checked; });
  document.getElementById("dl-ck").addEventListener("change", (e) => { d.cookies = e.target.value; });

  document.getElementById("dl-start").addEventListener("click", async () => {
    const u = d.url.trim();
    if (!(await invoke("validate_url", { raw: u }))) { showToast(t("dl.bad_url")); return; }
    executeToolJob("download", d.meta?.title || u, "start_download", (jid) => ({
      req: { job_id: jid, url: u, quality: d.quality, h264: d.h264, playlist: d.playlist, cookies: d.cookies },
    }));
  });
  bindJobFooter(ws, "download");
}

// ========================================================================= 2. FILE COMPRESSOR
export function renderCompress(ws) {
  const c = state.compress;
  const slot = state.jobs.compress;
  const f = c.file;
  const isImg = Boolean(f && f.image_compressible);
  const modes = ["light", "balanced", "strong", "target"];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.compress.title"))}</h1>
        <p class="page-sub">${esc(t("page.compress.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="comp-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video_image"))}
      </div>

      ${f ? fileChipHtml(f, "comp-clear", slot.running, isImg ? " · Pure Rust" : "") : ""}

      <div class="card">
        <span class="field-label">${esc(t("comp.mode"))}</span>
        <div class="segmented" role="group">
          ${modes
            .map((m) => `<button type="button" class="seg-btn" data-cmode="${m}" aria-pressed="${c.mode === m}" ${slot.running ? "disabled" : ""}>${esc(t(`comp.m.${m}`))}</button>`)
            .join("")}
        </div>
        <p class="level-hint">${esc(t(`comp.h.${c.mode}`))} ${
          c.mode !== "target" && !isImg ? `<span class="mono">(CRF ${c.mode === "light" ? 23 : c.mode === "strong" ? 30 : 26})</span>` : ""
        }</p>

        ${
          c.mode === "target"
            ? `
          <div class="row-inline">
            <label class="field-label" for="comp-mb" style="margin:0">${esc(t("comp.target"))}</label>
            <input type="number" id="comp-mb" class="line-input mono" min="0.5" max="4000" step="0.5" value="${esc(c.targetMb)}" style="width:92px" ${slot.running ? "disabled" : ""} />
            <span class="muted-text">MB</span>
            ${[8, 10, 25, 50, 100].map((v) => `<button type="button" class="btn-ghost mono" data-qmb="${v}" ${slot.running ? "disabled" : ""}>${v} MB</button>`).join("")}
          </div>`
            : !isImg
              ? `
          <div style="max-width:300px">
            <label class="field-label" for="comp-enc">${esc(t("conv.encoder_l"))}</label>
            <select id="comp-enc" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(t("enc.auto"))}</option>
              <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>${esc(t("enc.cpu"))}</option>
            </select>
          </div>`
              : `<p class="muted-text" style="margin:0">Pure Rust image encoder · quality ${c.mode === "light" ? 88 : c.mode === "strong" ? 62 : 76} · original resolution kept</p>`
        }
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="comp-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("comp.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-compress">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("compress")}
    </div>
  `;

  document.getElementById("comp-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle([...VIDEO_EXTS, ...IMG_EDIT_EXTS]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("comp-clear")?.addEventListener("click", () => { c.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-cmode]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); c.mode = b.dataset.cmode; hooks.renderPage(); });
  });
  document.getElementById("comp-mb")?.addEventListener("input", (e) => {
    const v = parseFloat(e.target.value);
    if (!Number.isNaN(v) && v >= 0.5) c.targetMb = v;
  });
  ws.querySelectorAll("[data-qmb]").forEach((b) => {
    b.addEventListener("click", () => {
      sounds.click();
      c.targetMb = Number(b.dataset.qmb);
      const inp = document.getElementById("comp-mb");
      if (inp) inp.value = String(c.targetMb);
    });
  });
  document.getElementById("comp-enc")?.addEventListener("change", (e) => { c.encMode = e.target.value; });
  document.getElementById("comp-start").addEventListener("click", () => {
    executeToolJob("compress", f.name, "start_compress", (jid) => ({
      req: { job_id: jid, path: f.path, mode: c.mode, target_mb: c.targetMb, enc_mode: c.encMode },
    }));
  });
  bindJobFooter(ws, "compress");
}

// ========================================================================= 3. FORMAT CONVERTER
export function renderConvert(ws) {
  const c = state.convert;
  const slot = state.jobs.convert;
  const f = c.file;
  const isAudio = ["mp3", "wav", "flac", "m4a", "ogg", "opus"].includes(c.format);
  const isCopy = c.format === "mkv_copy";

  const formats = [
    ["h264", t("conv.codec.h264")],
    ["hevc", t("conv.codec.hevc")],
    ["vp9", t("conv.codec.vp9")],
    ["av1", t("conv.codec.av1")],
    ["prores", t("conv.codec.prores")],
    ["mkv_copy", "MKV lossless remux (copy)"],
    ["mp3", t("conv.codec.mp3")],
    ["wav", "WAV (uncompressed PCM)"],
    ["flac", "FLAC (lossless audio)"],
    ["m4a", "M4A (AAC audio)"],
    ["opus", "Opus audio"],
    ["ogg", "OGG Vorbis audio"],
    ["gif", t("conv.codec.gif")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.convert.title"))}</h1>
        <p class="page-sub">${esc(t("page.convert.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="conv-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video_audio"))}
      </div>

      ${f ? fileChipHtml(f, "conv-clear", slot.running) : ""}

      <div class="card">
        <div class="form-grid">
          <div style="grid-column:1 / -1">
            <label class="field-label" for="conv-fmt">${esc(t("conv.codec"))}</label>
            <select id="conv-fmt" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              ${formats.map(([k, lbl]) => `<option value="${k}" ${c.format === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>

          ${
            !isAudio && !isCopy
              ? `
            <div>
              <label class="field-label" for="conv-res">${esc(t("conv.resolution"))}</label>
              <select id="conv-res" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
                <option value="0" ${c.resolution === 0 ? "selected" : ""}>${esc(t("conv.same"))}</option>
                ${[2160, 1440, 1080, 720, 480].map((r) => `<option value="${r}" ${c.resolution === r ? "selected" : ""}>${r}p</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="conv-fps">${esc(t("conv.fps"))}</label>
              <select id="conv-fps" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
                <option value="0" ${c.fps === 0 ? "selected" : ""}>${esc(t("conv.same"))}</option>
                ${[24, 30, 60].map((v) => `<option value="${v}" ${c.fps === v ? "selected" : ""}>${v} fps</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="conv-crf">CRF (<span class="mono" id="conv-crfv">${c.crf}</span>)</label>
              <input type="range" id="conv-crf" class="range-slider" min="14" max="36" value="${c.crf}" ${slot.running ? "disabled" : ""} />
            </div>
            <div>
              <label class="field-label" for="conv-enc">${esc(t("conv.encoder_l"))}</label>
              <select id="conv-enc" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
                <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(t("enc.auto"))}</option>
                <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>${esc(t("enc.cpu"))}</option>
              </select>
            </div>`
              : ""
          }

          ${
            !isCopy && c.format !== "wav" && c.format !== "flac" && c.format !== "gif"
              ? `
            <div>
              <label class="field-label" for="conv-ab">${esc(t("enc.abitrate"))}</label>
              <select id="conv-ab" class="line-select mono" style="width:100%" ${slot.running ? "disabled" : ""}>
                ${[96, 128, 160, 192, 256, 320].map((b) => `<option value="${b}" ${c.abitrate === b ? "selected" : ""}>${b} kbps</option>`).join("")}
              </select>
            </div>`
              : ""
          }
        </div>
        ${!isAudio && !isCopy ? `<p class="muted-text" style="margin:12px 0 0;font-size:11.8px">${esc(t("conv.crf_hint"))}</p>` : ""}
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="conv-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("conv.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-convert">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("convert")}
    </div>
  `;

  document.getElementById("conv-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("conv-clear")?.addEventListener("click", () => { c.file = null; hooks.renderPage(); });
  document.getElementById("conv-fmt").addEventListener("change", (e) => { c.format = e.target.value; hooks.renderPage(); });
  document.getElementById("conv-res")?.addEventListener("change", (e) => { c.resolution = Number(e.target.value); });
  document.getElementById("conv-fps")?.addEventListener("change", (e) => { c.fps = Number(e.target.value); });
  document.getElementById("conv-crf")?.addEventListener("input", (e) => {
    c.crf = Number(e.target.value);
    document.getElementById("conv-crfv").textContent = String(c.crf);
  });
  document.getElementById("conv-enc")?.addEventListener("change", (e) => { c.encMode = e.target.value; });
  document.getElementById("conv-ab")?.addEventListener("change", (e) => { c.abitrate = Number(e.target.value); });

  document.getElementById("conv-start").addEventListener("click", () => {
    executeToolJob("convert", `${f.name} -> ${c.format.toUpperCase()}`, "start_convert", (jid) => ({
      req: { job_id: jid, path: f.path, format: c.format, crf: c.crf, resolution: c.resolution, fps: c.fps, abitrate: c.abitrate, enc_mode: c.encMode },
    }));
  });
  bindJobFooter(ws, "convert");
}

// ========================================================================= 4. CUT & TRIM STUDIO (Waveform Canvas)
export async function loadFileIntoCut(info) {
  const c = state.cut;
  c.file = info;
  c.peaks = [];
  c.loadingPeaks = true;
  c.playhead = 0;
  c.undoStack = [];
  const dur = Math.max(0.2, info.duration || 10);
  c.segments = [{ start: 0, end: dur, kept: true }];
  c.selectedIdx = 0;
  if (state.activePage !== "cut") hooks.navigate("cut");
  else hooks.renderPage();

  try {
    c.peaks = await invoke("cmd_waveform", { path: info.path, buckets: 300 });
  } catch {
    c.peaks = Array.from({ length: 160 }, () => 0.14);
  }
  c.loadingPeaks = false;
  if (state.activePage === "cut") drawTimeline();
}

function drawTimeline() {
  const cv = document.getElementById("cut-timeline");
  const c = state.cut;
  if (!cv || !c.file) return;
  const rect = cv.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(200, Math.round(rect.width));
  const h = 92;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const dur = Math.max(0.1, c.file.duration || 1);
  const cs = getComputedStyle(document.documentElement);
  const accent = cs.getPropertyValue("--accent").trim() || "#f5f5f7";

  // Segment fills
  c.segments.forEach((seg, i) => {
    const x0 = (seg.start / dur) * w;
    const x1 = (seg.end / dur) * w;
    if (!seg.kept) {
      ctx.fillStyle = "rgba(248, 113, 113, 0.16)";
      ctx.fillRect(x0, 0, x1 - x0, h);
    } else if (i === c.selectedIdx) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
      ctx.fillRect(x0, 0, x1 - x0, h);
    }
    if (i > 0) {
      ctx.strokeStyle = "rgba(255, 140, 46, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0, h);
      ctx.stroke();
    }
  });

  // Waveform peaks
  const peaks = c.peaks.length ? c.peaks : [];
  if (peaks.length) {
    const bw = w / peaks.length;
    for (let i = 0; i < peaks.length; i++) {
      const tPos = (i / peaks.length) * dur;
      const seg = c.segments.find((s) => tPos >= s.start && tPos <= s.end);
      const bh = Math.max(3, peaks[i] * (h - 22));
      ctx.fillStyle = seg && !seg.kept ? "rgba(255,255,255,0.12)" : "rgba(245,245,247,0.48)";
      ctx.fillRect(i * bw, (h - bh) / 2, Math.max(1, bw - 0.8), bh);
    }
  } else {
    ctx.fillStyle = "rgba(245,245,247,0.28)";
    ctx.font = "11px sans-serif";
    ctx.fillText(c.loadingPeaks ? "Loading waveform…" : "", 14, h / 2 + 4);
  }

  // Playhead
  const px = (c.playhead / dur) * w;
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, h);
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.moveTo(px - 5, 0);
  ctx.lineTo(px + 5, 0);
  ctx.lineTo(px, 7);
  ctx.closePath();
  ctx.fill();
}

export function renderCut(ws) {
  const c = state.cut;
  const slot = state.jobs.cut;
  const f = c.file;
  const keptSegs = c.segments.filter((s) => s.kept);
  const keptDur = keptSegs.reduce((a, s) => a + (s.end - s.start), 0);
  const mediaUrl = f && isTauri() ? fileToUrl(f.path) : "";

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.cut.title"))}</h1>
        <p class="page-sub">${esc(t("page.cut.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="cut-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video_audio"))}
      </div>

      ${f ? fileChipHtml(f, "cut-clear", slot.running) : ""}

      ${
        f
          ? `
        <div class="card">
          ${
            mediaUrl && f.has_video
              ? `<video id="cut-player" class="video-stage" src="${esc(mediaUrl)}" crossorigin="anonymous" preload="metadata"></video>`
              : mediaUrl
                ? `<audio id="cut-player" src="${esc(mediaUrl)}" crossorigin="anonymous" controls style="width:100%;margin-bottom:14px"></audio>`
                : ""
          }

          <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
            <div class="row-inline">
              <button type="button" class="btn-outline" id="cut-play">Play / Pause</button>
              <span class="mono" id="cut-time">${esc(fmtDurPrecise(c.playhead))} / ${esc(fmtDurPrecise(f.duration))}</span>
            </div>
            <span class="muted-text mono">Kept: ${esc(fmtDurPrecise(keptDur))} (${keptSegs.length})</span>
          </div>

          <canvas id="cut-timeline" class="timeline-canvas"></canvas>

          <div class="row-inline" style="margin-top:12px;justify-content:space-between">
            <div class="row-inline" style="gap:6px">
              <button type="button" class="btn-outline" id="cut-split" title="${esc(t("cut.h.split"))}">Split</button>
              <button type="button" class="btn-outline" id="cut-toggle" title="${esc(t("cut.h.remove"))}">Remove / Keep</button>
              <button type="button" class="btn-ghost" id="cut-trim-s">Trim start</button>
              <button type="button" class="btn-ghost" id="cut-trim-e">Trim end</button>
            </div>
            <button type="button" class="btn-ghost" id="cut-undo" ${!c.undoStack.length ? "disabled" : ""}>${esc(t("common.undo"))}</button>
          </div>

          <div class="seg-pill-row">
            ${c.segments
              .map(
                (s, i) => `
              <button type="button" class="seg-chip ${i === c.selectedIdx ? "is-selected" : ""} ${!s.kept ? "is-removed" : ""}" data-seg="${i}">
                #${i + 1} ${fmtDurPrecise(s.start)}–${fmtDurPrecise(s.end)}
              </button>`
              )
              .join("")}
          </div>

          <div class="row-inline" style="margin-top:16px;gap:18px">
            <label class="row-inline" style="gap:8px;font-size:12.5px">
              <input type="checkbox" id="cut-lossless" ${c.lossless ? "checked" : ""} ${keptSegs.length > 1 || c.fade ? "disabled" : ""} />
              Lossless stream copy (single segment)
            </label>
            <label class="row-inline" style="gap:8px;font-size:12.5px">
              <input type="checkbox" id="cut-fade" ${c.fade ? "checked" : ""} />
              Fade in / out
            </label>
            <label class="row-inline" style="gap:8px;font-size:12.5px">
              <input type="checkbox" id="cut-mute" ${c.mute ? "checked" : ""} />
              Mute audio
            </label>
          </div>
        </div>`
          : ""
      }

      <div class="row-inline">
        <button type="button" class="btn-primary" id="cut-start" ${!f || !keptSegs.length || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("conv.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-cut">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("cut")}
    </div>
  `;

  document.getElementById("cut-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { sounds.drop(); loadFileIntoCut(info); }
  });
  document.getElementById("cut-clear")?.addEventListener("click", () => { c.file = null; c.segments = []; hooks.renderPage(); });

  if (f) {
    const player = document.getElementById("cut-player");
    const cv = document.getElementById("cut-timeline");
    const dur = Math.max(0.1, f.duration || 1);
    const pushUndo = () => { c.undoStack.push(c.segments.map((x) => ({ ...x }))); if (c.undoStack.length > 25) c.undoStack.shift(); };

    const seekTo = (sec) => {
      c.playhead = Math.max(0, Math.min(dur, sec));
      const idx = c.segments.findIndex((s) => c.playhead >= s.start && c.playhead <= s.end);
      if (idx >= 0) c.selectedIdx = idx;
      if (player && Math.abs((player.currentTime || 0) - c.playhead) > 0.08) player.currentTime = c.playhead;
      const tEl = document.getElementById("cut-time");
      if (tEl) tEl.textContent = `${fmtDurPrecise(c.playhead)} / ${fmtDurPrecise(dur)}`;
      drawTimeline();
    };

    let scrubbing = false;
    const scrubEv = (e) => {
      const r = cv.getBoundingClientRect();
      seekTo(((e.clientX - r.left) / Math.max(1, r.width)) * dur);
    };
    cv.addEventListener("pointerdown", (e) => { scrubbing = true; cv.setPointerCapture(e.pointerId); scrubEv(e); });
    cv.addEventListener("pointermove", (e) => { if (scrubbing) scrubEv(e); });
    cv.addEventListener("pointerup", () => { scrubbing = false; });

    player?.addEventListener("timeupdate", () => {
      if (!scrubbing) {
        c.playhead = player.currentTime || 0;
        const tEl = document.getElementById("cut-time");
        if (tEl) tEl.textContent = `${fmtDurPrecise(c.playhead)} / ${fmtDurPrecise(dur)}`;
        drawTimeline();
      }
    });

    player?.addEventListener("play", () => {
      if (state.settings.visualizer !== false) hooks.ufuk?.connectAudioElement(player);
    });

    document.getElementById("cut-play").addEventListener("click", () => {
      if (!player) return;
      if (player.paused) {
        if (state.settings.visualizer !== false) hooks.ufuk?.connectAudioElement(player);
        player.play().catch(() => {});
      } else player.pause();
    });
    document.getElementById("cut-split").addEventListener("click", () => {
      const idx = c.segments.findIndex((s) => c.playhead > s.start + 0.1 && c.playhead < s.end - 0.1);
      if (idx < 0) return;
      pushUndo();
      const s = c.segments[idx];
      c.segments.splice(idx, 1, { start: s.start, end: c.playhead, kept: s.kept }, { start: c.playhead, end: s.end, kept: s.kept });
      c.selectedIdx = idx + 1;
      sounds.click();
      hooks.renderPage();
    });
    document.getElementById("cut-toggle").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s) return;
      pushUndo();
      s.kept = !s.kept;
      sounds.click();
      hooks.renderPage();
    });
    document.getElementById("cut-trim-s").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s || c.playhead >= s.end - 0.1 || c.playhead <= s.start) return;
      pushUndo();
      s.start = c.playhead;
      sounds.click();
      hooks.renderPage();
    });
    document.getElementById("cut-trim-e").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s || c.playhead <= s.start + 0.1 || c.playhead >= s.end) return;
      pushUndo();
      s.end = c.playhead;
      sounds.click();
      hooks.renderPage();
    });
    document.getElementById("cut-undo")?.addEventListener("click", () => {
      const prev = c.undoStack.pop();
      if (prev) { c.segments = prev; c.selectedIdx = Math.min(c.selectedIdx, prev.length - 1); hooks.renderPage(); }
    });
    ws.querySelectorAll("[data-seg]").forEach((b) => {
      b.addEventListener("click", () => { c.selectedIdx = Number(b.dataset.seg); seekTo(c.segments[c.selectedIdx].start); hooks.renderPage(); });
    });
    document.getElementById("cut-lossless").addEventListener("change", (e) => { c.lossless = e.target.checked; });
    document.getElementById("cut-fade").addEventListener("change", (e) => { c.fade = e.target.checked; if (c.fade) c.lossless = false; hooks.renderPage(); });
    document.getElementById("cut-mute").addEventListener("change", (e) => { c.mute = e.target.checked; });
    requestAnimationFrame(drawTimeline);
  }

  document.getElementById("cut-start").addEventListener("click", () => {
    const kept = c.segments.filter((s) => s.kept).map((s) => ({ start: s.start, end: s.end }));
    executeToolJob("cut", f.name, "start_cut", (jid) => ({
      req: { job_id: jid, path: f.path, segments: kept, lossless: c.lossless && kept.length === 1 && !c.fade, mute: c.mute, fade: c.fade },
    }));
  });
  bindJobFooter(ws, "cut");
}

// ========================================================================= 5. SPEED / REVERSE / LOOP
export function renderSpeed(ws) {
  const s = state.speed;
  const slot = state.jobs.speed;
  const f = s.file;
  const mult = (s.direction === "boomerang" ? 2 : 1) * s.loops;
  const newDur = f && f.duration > 0 ? (f.duration / s.speed) * mult : 0;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.speed.title"))}</h1>
        <p class="page-sub">${esc(t("page.speed.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="spd-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("speed.drop"))}
      </div>

      ${f ? fileChipHtml(f, "spd-clear", slot.running) : ""}

      <div class="card">
        <label class="field-label" for="spd-rng">${esc(t("speed.speed"))} — <span class="mono" id="spd-val">${s.speed.toFixed(2)}×</span></label>
        <input type="range" id="spd-rng" class="range-slider" min="0.25" max="4" step="0.05" value="${s.speed}" ${slot.running ? "disabled" : ""} />
        <div class="row-inline" style="gap:4px;margin-bottom:18px">
          ${[0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0]
            .map((v) => `<button type="button" class="btn-ghost mono" data-qspd="${v}" ${slot.running ? "disabled" : ""}>${v}×</button>`)
            .join("")}
        </div>

        <span class="field-label">${esc(t("speed.direction"))}</span>
        <div class="segmented">
          ${["forward", "reverse", "boomerang"]
            .map((d) => `<button type="button" class="seg-btn" data-sdir="${d}" aria-pressed="${s.direction === d}" ${slot.running ? "disabled" : ""}>${esc(t(`speed.dir.${d}`))}</button>`)
            .join("")}
        </div>

        <div class="form-grid" style="align-items:end">
          <div>
            <label class="field-label" for="spd-loop">${esc(t("speed.loops"))}</label>
            <input type="number" id="spd-loop" class="line-input mono" style="width:100px" min="1" max="10" value="${s.loops}" ${slot.running ? "disabled" : ""} />
          </div>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="spd-pitch" ${s.keepPitch ? "checked" : ""} ${s.mute ? "disabled" : ""} />
            ${esc(t("speed.keep_pitch"))}
          </label>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="spd-mute" ${s.mute ? "checked" : ""} />
            ${esc(t("speed.mute"))}
          </label>
        </div>

        ${f && f.duration > 0 ? `<p class="muted-text mono" id="spd-sum" style="margin:14px 0 0">${esc(t("speed.summary", { a: fmtDurPrecise(f.duration), b: fmtDurPrecise(newDur) }))}</p>` : ""}
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="spd-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("speed.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-speed">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("speed")}
    </div>
  `;

  const updateSum = () => {
    document.getElementById("spd-val").textContent = `${s.speed.toFixed(2)}×`;
    const sum = document.getElementById("spd-sum");
    if (sum && f?.duration) {
      const m = (s.direction === "boomerang" ? 2 : 1) * s.loops;
      sum.textContent = t("speed.summary", { a: fmtDurPrecise(f.duration), b: fmtDurPrecise((f.duration / s.speed) * m) });
    }
  };

  document.getElementById("spd-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { s.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("spd-clear")?.addEventListener("click", () => { s.file = null; hooks.renderPage(); });
  document.getElementById("spd-rng").addEventListener("input", (e) => { s.speed = parseFloat(e.target.value); updateSum(); });
  ws.querySelectorAll("[data-qspd]").forEach((b) => {
    b.addEventListener("click", () => {
      sounds.click();
      s.speed = Number(b.dataset.qspd);
      document.getElementById("spd-rng").value = String(s.speed);
      updateSum();
    });
  });
  ws.querySelectorAll("[data-sdir]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); s.direction = b.dataset.sdir; hooks.renderPage(); });
  });
  document.getElementById("spd-loop").addEventListener("input", (e) => { s.loops = Math.max(1, Math.min(10, Math.floor(Number(e.target.value) || 1))); updateSum(); });
  document.getElementById("spd-pitch").addEventListener("change", (e) => { s.keepPitch = e.target.checked; });
  document.getElementById("spd-mute").addEventListener("change", (e) => { s.mute = e.target.checked; hooks.renderPage(); });
  document.getElementById("spd-start").addEventListener("click", () => {
    executeToolJob("speed", f.name, "start_speed", (jid) => ({
      req: { job_id: jid, path: f.path, speed: s.speed, direction: s.direction, loops: s.loops, keep_pitch: s.keepPitch, mute: s.mute },
    }));
  });
  bindJobFooter(ws, "speed");
}

// ========================================================================= 6. VERTICAL VIDEO 9:16
export function renderVertical(ws) {
  const v = state.vertical;
  const slot = state.jobs.vertical;
  const f = v.file;
  const objPos = v.mode === "manual" ? `${((v.pan + 1) * 50).toFixed(0)}% 50%` : "50% 50%";
  const videoUrl = f && isTauri() ? fileToUrl(f.path) : "";

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.vertical.title"))}</h1>
        <p class="page-sub">${esc(t("page.vertical.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="vert-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("vert.drop"))}
      </div>

      ${f ? fileChipHtml(f, "vert-clear", slot.running) : ""}

      <div class="vert-layout">
        <div class="card">
          <span class="field-label">${esc(t("vert.mode"))}</span>
          <div class="segmented">
            ${["center", "manual", "fit"]
              .map((m) => `<button type="button" class="seg-btn" data-vmode="${m}" aria-pressed="${v.mode === m}" ${slot.running ? "disabled" : ""}>${esc(t(`vert.mode.${m}`))}</button>`)
              .join("")}
          </div>
          <p class="level-hint">${esc(t(`vert.h.${v.mode}`))}</p>

          ${
            v.mode === "manual"
              ? `
            <div style="margin-bottom:16px">
              <label class="field-label" for="vert-pan">Horizontal focus (<span class="mono" id="vert-panv">${Math.round(v.pan * 100)}%</span>)</label>
              <input type="range" id="vert-pan" class="range-slider" min="-1" max="1" step="0.02" value="${v.pan}" />
            </div>`
              : ""
          }

          <div style="max-width:220px">
            <label class="field-label" for="vert-h">${esc(t("conv.resolution"))}</label>
            <select id="vert-h" class="line-select mono" style="width:100%" ${slot.running ? "disabled" : ""}>
              <option value="1920" ${v.height === 1920 ? "selected" : ""}>1080×1920 (Full HD)</option>
              <option value="1280" ${v.height === 1280 ? "selected" : ""}>720×1280 (HD)</option>
            </select>
          </div>
        </div>

        <div class="vert-preview" id="vert-box">
          ${
            videoUrl
              ? v.mode === "fit"
                ? `<video src="${esc(videoUrl)}" muted playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(14px) brightness(0.6);transform:scale(1.1)"></video>
                   <video src="${esc(videoUrl)}" muted playsinline style="position:relative;width:100%;height:100%;object-fit:contain"></video>`
                : `<video id="vert-vid" src="${esc(videoUrl)}" muted playsinline style="width:100%;height:100%;object-fit:cover;object-position:${objPos}"></video>`
              : `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px" class="mono">9 : 16</div>`
          }
        </div>
      </div>

      <div class="row-inline" style="margin-top:4px">
        <button type="button" class="btn-primary" id="vert-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("speed.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vertical">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("vertical")}
    </div>
  `;

  document.getElementById("vert-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle(VIDEO_EXTS);
    if (info) { v.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("vert-clear")?.addEventListener("click", () => { v.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-vmode]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); v.mode = b.dataset.vmode; hooks.renderPage(); });
  });
  document.getElementById("vert-pan")?.addEventListener("input", (e) => {
    v.pan = parseFloat(e.target.value);
    document.getElementById("vert-panv").textContent = `${Math.round(v.pan * 100)}%`;
    const vid = document.getElementById("vert-vid");
    if (vid) vid.style.objectPosition = `${((v.pan + 1) * 50).toFixed(0)}% 50%`;
  });
  document.getElementById("vert-h").addEventListener("change", (e) => { v.height = Number(e.target.value); });
  document.getElementById("vert-start").addEventListener("click", () => {
    executeToolJob("vertical", f.name, "start_vertical", (jid) => ({
      req: { job_id: jid, path: f.path, mode: v.mode, pan: v.pan, height: v.height },
    }));
  });
  bindJobFooter(ws, "vertical");
}

// ========================================================================= 7. GIF STUDIO (2-pass palette)
export function renderGif(ws) {
  const g = state.gif;
  const slot = state.jobs.gif;
  const f = g.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.gif.title"))}</h1>
        <p class="page-sub">${esc(t("page.gif.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="gif-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video"))}
      </div>

      ${f ? fileChipHtml(f, "gif-clear", slot.running) : ""}

      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="gif-s">Start (sec)</label>
            <input type="number" id="gif-s" class="line-input mono" style="width:100%" min="0" step="0.1" value="${g.start}" ${slot.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="gif-e">End (sec, 0 = full)</label>
            <input type="number" id="gif-e" class="line-input mono" style="width:100%" min="0" step="0.1" value="${g.end}" ${slot.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="gif-fps">FPS (<span class="mono" id="gif-fpsv">${g.fps}</span>)</label>
            <input type="range" id="gif-fps" class="range-slider" min="6" max="30" value="${g.fps}" ${slot.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="gif-w">Width (px)</label>
            <select id="gif-w" class="line-select mono" style="width:100%" ${slot.running ? "disabled" : ""}>
              ${[320, 480, 640, 800, 1080].map((w) => `<option value="${w}" ${g.width === w ? "selected" : ""}>${w} px</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="gif-d">Dither (2-pass 256-color)</label>
            <select id="gif-d" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              <option value="floyd_steinberg" ${g.dither === "floyd_steinberg" ? "selected" : ""}>Floyd-Steinberg (smooth)</option>
              <option value="sierra2_4a" ${g.dither === "sierra2_4a" ? "selected" : ""}>Sierra2 (balanced)</option>
              <option value="bayer" ${g.dither === "bayer" ? "selected" : ""}>Bayer (smaller file)</option>
              <option value="none" ${g.dither === "none" ? "selected" : ""}>None (crisp UI/anime)</option>
            </select>
          </div>
        </div>
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="gif-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("speed.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-gif">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("gif")}
    </div>
  `;

  document.getElementById("gif-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle(VIDEO_EXTS);
    if (info) { g.file = info; g.start = 0; g.end = Math.min(10, Number((info.duration || 0).toFixed(1))); sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("gif-clear")?.addEventListener("click", () => { g.file = null; hooks.renderPage(); });
  document.getElementById("gif-s").addEventListener("input", (e) => { g.start = Math.max(0, parseFloat(e.target.value) || 0); });
  document.getElementById("gif-e").addEventListener("input", (e) => { g.end = Math.max(0, parseFloat(e.target.value) || 0); });
  document.getElementById("gif-fps").addEventListener("input", (e) => {
    g.fps = Number(e.target.value);
    document.getElementById("gif-fpsv").textContent = String(g.fps);
  });
  document.getElementById("gif-w").addEventListener("change", (e) => { g.width = Number(e.target.value); });
  document.getElementById("gif-d").addEventListener("change", (e) => { g.dither = e.target.value; });
  document.getElementById("gif-start").addEventListener("click", () => {
    executeToolJob("gif", f.name, "start_gif", (jid) => ({
      req: { job_id: jid, path: f.path, start: g.start, end: g.end, fps: g.fps, width: g.width, dither: g.dither },
    }));
  });
  bindJobFooter(ws, "gif");
}

// ========================================================================= 8. AUDIO NORMALIZE (2-pass EBU R128)
export function renderNormalize(ws) {
  const n = state.normalize;
  const slot = state.jobs.normalize;
  const f = n.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.normalize.title"))}</h1>
        <p class="page-sub">${esc(t("page.normalize.sub"))}</p>
      </header>

      <div class="drop-zone ${f ? "compact" : ""}" id="norm-drop" tabindex="0" role="button">
        ${f ? esc(t("drop.swap")) : esc(t("drop.video_audio"))}
      </div>

      ${f ? fileChipHtml(f, "norm-clear", slot.running) : ""}

      <div class="card">
        <span class="field-label">${esc(t("norm.target"))}</span>
        <div class="segmented">
          ${["youtube", "podcast", "broadcast"]
            .map((p) => `<button type="button" class="seg-btn" data-np="${p}" aria-pressed="${n.preset === p}" ${slot.running ? "disabled" : ""}>${esc(t(`norm.p.${p}`))}</button>`)
            .join("")}
        </div>
        <p class="muted-text" style="margin:0;font-size:12px">True 2-pass linear EBU R128 loudnorm. Video streams are copied losslessly.</p>
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="norm-start" ${!f || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(t("norm.start")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-normalize">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("normalize")}
    </div>
  `;

  document.getElementById("norm-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { n.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("norm-clear")?.addEventListener("click", () => { n.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-np]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); n.preset = b.dataset.np; hooks.renderPage(); });
  });
  document.getElementById("norm-start").addEventListener("click", () => {
    executeToolJob("normalize", f.name, "start_normalize", (jid) => ({
      req: { job_id: jid, path: f.path, preset: n.preset },
    }));
  });
  bindJobFooter(ws, "normalize");
}
