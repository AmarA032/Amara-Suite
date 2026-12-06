/**
 * Phase 3 GPU & AI Tools (all 7 pages, 1:1 Amara Suite styling):
 *  - Voice Enhance (`enhance` — DeepFilterNet 3 native 48 kHz Rust CLI)
 *  - Offline Subtitles (`subtitles` — whisper.cpp native CLI + SHA-256 GGML models)
 *  - FPS Booster (`interpolate` — RIFE Vulkan GPU + CPU minterpolate)
 *  - AI Upscaler (`upscale` — Real-ESRGAN 2x/4x)
 *  - Vocal & Stem Splitter (`vocals` — UVR MDX-Net 2 / 4 stems)
 *  - Background Remover (`bgremove` — RVM / MODNet / IS-Net / BiRefNet)
 *  - Magic Eraser (`erase` — LaMa Inpainting + interactive HTML5 Canvas brush mask painter!)
 */
import { fileToUrl, invoke, isTauri, pickFile } from "../ipc.js";
import { sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EDIT_EXTS,
  VIDEO_EXTS,
  bindJobFooter,
  esc,
  executeToolJob,
  fmtBytes,
  fmtMediaLine,
  hooks,
  pageWrapClass,
  primaryLabel,
  renderJobFooterHtml,
  showToast,
  state,
  t,
} from "../core.js";

function aiState() {
  if (!state.ai) {
    state.ai = {
      inv: null,
      downloadingModel: null,
      enhance: { file: null, strength: "balanced", format: "wav", normalize: true },
      subtitles: { file: null, model: "whisper_small", lang: "auto", outMode: "srt", translate: false, useGpu: true },
      interpolate: { file: null, targetFps: 60, engine: "rife", model: "rife-v4.6" },
      upscale: { file: null, model: "up_general", scale: 2 },
      vocals: { file: null, stems: "2" },
      bgremove: { file: null, model: "isnet", bgMode: "transparent", bgColor: "#00ff00" },
      erase: { file: null, brushSize: 34, mode: "paint", imgW: 0, imgH: 0, strokes: [], loadedImg: null },
    };
  }
  return state.ai;
}

export function loadFileIntoAi(pageId, info) {
  const ai = aiState();
  if (!ai[pageId] || !info) return false;
  if ((pageId === "enhance" || pageId === "subtitles" || pageId === "vocals") && info.kind !== "video" && info.kind !== "audio") return false;
  if (pageId === "interpolate" && info.kind !== "video") return false;
  if ((pageId === "upscale" || pageId === "bgremove") && info.kind !== "video" && info.kind !== "image") return false;
  if (pageId === "erase" && info.kind !== "image") return false;
  ai[pageId].file = info;
  if (pageId === "erase") {
    ai.erase.strokes = [];
    ai.erase.loadedImg = null;
    if (isTauri()) {
      const img = new Image();
      img.onload = () => { ai.erase.loadedImg = img; redrawEraseCanvas(); };
      img.src = fileToUrl(info.path);
    }
  }
  return true;
}

export async function refreshAiInventory(rerender = true) {
  try {
    aiState().inv = await invoke("get_ai_inventory");
    if (rerender && ["enhance", "subtitles", "interpolate", "upscale", "vocals", "bgremove", "erase"].includes(state.activePage)) {
      hooks.renderPage();
    }
  } catch {}
}

async function pickSingle(exts) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) { if (!isTauri()) showToast("Desktop file dialog active in native Tauri app."); return null; }
  return invoke("cmd_probe_media", { path: p });
}

function modelStripHtml(toolId) {
  const inv = aiState().inv;
  if (!inv) return `<p class="muted-text" style="font-size:11.5px;margin:12px 0 0">Scanning local AI models…</p>`;
  const list = inv.models.filter((m) => m.tool === toolId);
  if (!list.length) return "";
  const dlId = aiState().downloadingModel;
  return `
    <details class="log-details" style="margin-top:16px">
      <summary>SHA-256 verified models (${list.filter((x) => x.installed).length}/${list.length} installed)</summary>
      <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
        ${list.map((m) => `
          <div class="batch-row">
            <div style="min-width:0">
              <span style="font-weight:500">${esc(m.label)}</span>
              <span class="muted-text mono" style="font-size:11px;margin-inline-start:8px">${esc(fmtBytes(m.size_bytes))}</span>
            </div>
            ${
              m.installed
                ? `<div class="row-inline" style="gap:6px">
                     <span class="status-ok mono" style="font-size:11px">ready</span>
                     <button type="button" class="btn-ghost" data-del-model="${esc(m.id)}" style="font-size:11px;padding:2px 6px">Delete</button>
                   </div>`
                : `<button type="button" class="btn-outline" data-dl-model="${esc(m.id)}" ${dlId ? "disabled" : ""} style="padding:4px 10px;font-size:11.5px">${dlId === m.id ? "Downloading…" : "Download"}</button>`
            }
          </div>`).join("")}
      </div>
    </details>`;
}

function bindModelStrip(ws, toolId) {
  ws.querySelectorAll("[data-dl-model]").forEach((b) => {
    b.addEventListener("click", async () => {
      const mid = b.dataset.dlModel;
      aiState().downloadingModel = mid;
      hooks.renderPage();
      const jid = `mdl_${Date.now()}`;
      try {
        await invoke("cmd_download_model", { jobId: jid, modelId: mid });
        sounds.success();
        showToast(`Verified & saved: ${mid}`);
      } catch (e) {
        sounds.error();
        showToast(String(e));
      } finally {
        aiState().downloadingModel = null;
        await refreshAiInventory(true);
      }
    });
  });
  ws.querySelectorAll("[data-del-model]").forEach((b) => {
    b.addEventListener("click", async () => {
      await invoke("cmd_delete_model", { modelId: b.dataset.delModel }).catch((e) => showToast(String(e)));
      await refreshAiInventory(true);
    });
  });
  if (!aiState().inv) refreshAiInventory(true);
  void toolId;
}

function chipHtml(f, id, running) {
  return `<div class="file-chip"><div><span class="file-chip-name">${esc(f.name)}</span><span class="file-chip-meta">${esc(fmtMediaLine(f))}</span></div><button type="button" class="btn-ghost" id="${id}" ${running ? "disabled" : ""}>${esc(t("common.clear"))}</button></div>`;
}

// ========================================================================= 1. VOICE ENHANCE (Native DeepFilterNet 3)
export function renderEnhance(ws) {
  const e = aiState().enhance;
  const slot = state.jobs.enhance;
  const f = e.file;
  const isVid = Boolean(f?.has_video);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.enhance.title"))}</h1>
        <p class="page-sub">${esc(t("page.enhance.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="enh-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("enh.drop"))}</div>
      ${f ? chipHtml(f, "enh-clr", slot.running) : ""}
      <div class="card">
        <span class="field-label">Noise reduction strength (DeepFilterNet 3 · 48 kHz native Rust CLI)</span>
        <div class="segmented">
          ${[["light", "Light (12 dB)"], ["balanced", "Balanced (30 dB)"], ["strong", "Strong (100 dB)"]]
            .map(([k, lbl]) => `<button type="button" class="seg-btn" data-es="${k}" aria-pressed="${e.strength === k}" ${slot.running ? "disabled" : ""}>${lbl}</button>`)
            .join("")}
        </div>
        <p class="level-hint">${esc(t("enh.h.strength"))}</p>
        <div class="row-inline" style="gap:24px;align-items:end">
          ${
            !isVid
              ? `<div style="width:180px">
                   <label class="field-label" for="enh-fmt">Output format</label>
                   <select id="enh-fmt" class="line-select mono" style="width:100%" ${slot.running ? "disabled" : ""}>
                     <option value="wav" ${e.format === "wav" ? "selected" : ""}>WAV (lossless)</option>
                     <option value="flac" ${e.format === "flac" ? "selected" : ""}>FLAC (lossless)</option>
                     <option value="mp3" ${e.format === "mp3" ? "selected" : ""}>MP3 (320 kbps)</option>
                   </select>
                 </div>`
              : `<span class="muted-text">Video stream will be copied losslessly.</span>`
          }
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="enh-norm" ${e.normalize ? "checked" : ""} /> Normalize to -16 LUFS
          </label>
        </div>
        ${modelStripHtml("enhance")}
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="enh-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("enh.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-enhance">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("enhance")}
    </div>
  `;
  document.getElementById("enh-drop").addEventListener("click", async () => { const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS]); if (info) { e.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("enh-clr")?.addEventListener("click", () => { e.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-es]").forEach((b) => b.addEventListener("click", () => { sounds.click(); e.strength = b.dataset.es; hooks.renderPage(); }));
  document.getElementById("enh-fmt")?.addEventListener("change", (ev) => { e.format = ev.target.value; });
  document.getElementById("enh-norm").addEventListener("change", (ev) => { e.normalize = ev.target.checked; });
  document.getElementById("enh-go").addEventListener("click", () => {
    executeToolJob("enhance", f.name, "start_enhance", (jid) => ({ req: { job_id: jid, path: f.path, strength: e.strength, format: e.format, normalize: e.normalize } }));
  });
  bindModelStrip(ws, "enhance");
  bindJobFooter(ws, "enhance");
}

// ========================================================================= 2. OFFLINE SUBTITLES (whisper.cpp CLI)
export function renderSubtitles(ws) {
  const s = aiState().subtitles;
  const inv = aiState().inv;
  const slot = state.jobs.subtitles;
  const f = s.file;
  const langs = [
    ["auto", "Auto-detect"], ["tr", "Türkçe"], ["en", "English"], ["de", "Deutsch"], ["es", "Español"],
    ["fr", "Français"], ["ru", "Русский"], ["ar", "العربية"], ["ja", "日本語"], ["ko", "한국어"],
    ["zh", "中文"], ["it", "Italiano"], ["pt", "Português"], ["nl", "Nederlands"], ["pl", "Polski"], ["uk", "Українська"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.subtitles.title"))}</h1>
        <p class="page-sub">${esc(t("page.subtitles.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="sub-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("drop.video_audio"))}</div>
      ${f ? chipHtml(f, "sub-clr", slot.running) : ""}
      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="sub-m">Whisper model</label>
            <select id="sub-m" class="line-select" style="width:100%">
              <option value="whisper_base" ${s.model === "whisper_base" ? "selected" : ""}>Base (~141 MB, fastest)</option>
              <option value="whisper_small" ${s.model === "whisper_small" ? "selected" : ""}>Small Q5 (~181 MB, balanced)</option>
              <option value="whisper_medium" ${s.model === "whisper_medium" ? "selected" : ""}>Medium Q5 (~514 MB, accurate)</option>
              <option value="whisper_turbo" ${s.model === "whisper_turbo" ? "selected" : ""}>Large-v3 Turbo Q5 (~547 MB)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-l">${esc(t("set.language"))}</label>
            <select id="sub-l" class="line-select" style="width:100%">
              ${langs.map(([c, lbl]) => `<option value="${c}" ${s.lang === c ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-o">Output</label>
            <select id="sub-o" class="line-select" style="width:100%">
              <option value="srt" ${s.outMode === "srt" ? "selected" : ""}>SRT subtitle file</option>
              <option value="vtt" ${s.outMode === "vtt" ? "selected" : ""}>WebVTT (.vtt)</option>
              <option value="txt" ${s.outMode === "txt" ? "selected" : ""}>Plain text (.txt)</option>
              <option value="burn" ${s.outMode === "burn" ? "selected" : ""}>Burn into video (MP4)</option>
            </select>
          </div>
        </div>
        <div class="row-inline" style="margin-top:16px;gap:20px">
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="sub-gpu" ${s.useGpu ? "checked" : ""} /> ${esc(t("sub.dev.auto"))}
          </label>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="sub-tr" ${s.translate ? "checked" : ""} ${s.model === "whisper_turbo" ? "disabled" : ""} /> Translate to English
          </label>
        </div>
        ${inv ? `<p class="muted-text mono" style="margin:12px 0 0;font-size:11px">whisper.cpp engine: ${inv.whisper_cuda ? "CUDA GPU ready" : inv.whisper_cpu ? "CPU ready" : "not found yet"}</p>` : ""}
        ${modelStripHtml("subtitles")}
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="sub-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("sub.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-subtitles">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("subtitles")}
    </div>
  `;
  document.getElementById("sub-drop").addEventListener("click", async () => { const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]); if (info) { s.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("sub-clr")?.addEventListener("click", () => { s.file = null; hooks.renderPage(); });
  document.getElementById("sub-m").addEventListener("change", (ev) => { s.model = ev.target.value; hooks.renderPage(); });
  document.getElementById("sub-l").addEventListener("change", (ev) => { s.lang = ev.target.value; });
  document.getElementById("sub-o").addEventListener("change", (ev) => { s.outMode = ev.target.value; });
  document.getElementById("sub-gpu").addEventListener("change", (ev) => { s.useGpu = ev.target.checked; });
  document.getElementById("sub-tr").addEventListener("change", (ev) => { s.translate = ev.target.checked; });
  document.getElementById("sub-go").addEventListener("click", () => {
    executeToolJob("subtitles", f.name, "start_subtitles", (jid) => ({
      req: { job_id: jid, path: f.path, model_id: s.model, language: s.lang, output_mode: s.outMode, translate: s.translate, use_gpu: s.useGpu },
    }));
  });
  bindModelStrip(ws, "subtitles");
  bindJobFooter(ws, "subtitles");
}

// ========================================================================= 3. FPS BOOSTER (RIFE Vulkan + CPU)
export function renderInterpolate(ws) {
  const ip = aiState().interpolate;
  const inv = aiState().inv;
  const slot = state.jobs.interpolate;
  const f = ip.file;
  if (!inv) refreshAiInventory(true);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.interpolate.title"))}</h1>
        <p class="page-sub">${esc(t("page.interpolate.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="ip-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("drop.video"))}</div>
      ${f ? chipHtml(f, "ip-clr", slot.running) : ""}
      <div class="card">
        <span class="field-label">${esc(t("interp.engine"))}</span>
        <div class="segmented">
          <button type="button" class="seg-btn" data-ie="rife" aria-pressed="${ip.engine === "rife"}">${esc(t("interp.e.rife"))}</button>
          <button type="button" class="seg-btn" data-ie="cpu" aria-pressed="${ip.engine === "cpu"}">${esc(t("interp.e.cpu"))}</button>
        </div>
        <div class="form-grid">
          <div>
            <label class="field-label" for="ip-fps">Target FPS</label>
            <select id="ip-fps" class="line-select mono" style="width:100%">
              ${[48, 60, 90, 120, 144].map((v) => `<option value="${v}" ${ip.targetFps === v ? "selected" : ""}>${v} fps</option>`).join("")}
            </select>
          </div>
          ${
            ip.engine === "rife"
              ? `<div>
                   <label class="field-label" for="ip-m">RIFE model</label>
                   <select id="ip-m" class="line-select mono" style="width:100%">
                     <option value="rife-v4.6" ${ip.model === "rife-v4.6" ? "selected" : ""}>rife-v4.6</option>
                     <option value="rife-v4" ${ip.model === "rife-v4" ? "selected" : ""}>rife-v4</option>
                   </select>
                 </div>`
              : ""
          }
        </div>
        <p class="muted-text mono" style="margin:14px 0 0;font-size:11.5px">
          ${inv?.rife_found ? `RIFE Vulkan detected (${inv.rife_models.join(", ")})` : inv ? "RIFE binary not found — CPU minterpolate will be used automatically." : "Checking Vulkan RIFE…"}
        </p>
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="ip-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("interp.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-interpolate">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("interpolate")}
    </div>
  `;
  document.getElementById("ip-drop").addEventListener("click", async () => { const info = await pickSingle(VIDEO_EXTS); if (info) { ip.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("ip-clr")?.addEventListener("click", () => { ip.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-ie]").forEach((b) => b.addEventListener("click", () => { sounds.click(); ip.engine = b.dataset.ie; hooks.renderPage(); }));
  document.getElementById("ip-fps").addEventListener("change", (ev) => { ip.targetFps = Number(ev.target.value); });
  document.getElementById("ip-m")?.addEventListener("change", (ev) => { ip.model = ev.target.value; });
  document.getElementById("ip-go").addEventListener("click", () => {
    executeToolJob("interpolate", f.name, "start_interpolate", (jid) => ({ req: { job_id: jid, path: f.path, target_fps: ip.targetFps, engine: ip.engine, model: ip.model } }));
  });
  bindJobFooter(ws, "interpolate");
}

// ========================================================================= 4. AI UPSCALER (Real-ESRGAN)
export function renderUpscale(ws) {
  const u = aiState().upscale;
  const slot = state.jobs.upscale;
  const f = u.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.upscale.title"))}</h1>
        <p class="page-sub">${esc(t("page.upscale.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="up-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("drop.video_image"))}</div>
      ${f ? chipHtml(f, "up-clr", slot.running) : ""}
      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="up-m">Real-ESRGAN model</label>
            <select id="up-m" class="line-select" style="width:100%">
              <option value="up_general" ${u.model === "up_general" ? "selected" : ""}>General x4v3 (fast photo/video)</option>
              <option value="up_x4plus" ${u.model === "up_x4plus" ? "selected" : ""}>x4plus (highest photo detail)</option>
              <option value="up_anime_video" ${u.model === "up_anime_video" ? "selected" : ""}>AnimeVideo v3 (fast anime)</option>
              <option value="up_anime_6b" ${u.model === "up_anime_6b" ? "selected" : ""}>Anime 6B (illustration)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="up-s">Scale</label>
            <select id="up-s" class="line-select mono" style="width:100%">
              <option value="2" ${u.scale === 2 ? "selected" : ""}>2×</option>
              <option value="4" ${u.scale === 4 ? "selected" : ""}>4×</option>
            </select>
          </div>
        </div>
        ${modelStripHtml("upscale")}
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="up-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("up.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-upscale">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("upscale")}
    </div>
  `;
  document.getElementById("up-drop").addEventListener("click", async () => { const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS]); if (info) { u.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("up-clr")?.addEventListener("click", () => { u.file = null; hooks.renderPage(); });
  document.getElementById("up-m").addEventListener("change", (ev) => { u.model = ev.target.value; });
  document.getElementById("up-s").addEventListener("change", (ev) => { u.scale = Number(ev.target.value); });
  document.getElementById("up-go").addEventListener("click", () => {
    executeToolJob("upscale", f.name, "start_onnx_task", (jid) => ({ req: { job_id: jid, tool: "upscale", path: f.path, model: u.model, scale: u.scale } }));
  });
  bindModelStrip(ws, "upscale");
  bindJobFooter(ws, "upscale");
}

// ========================================================================= 5. VOCAL & STEM SPLITTER (UVR MDX-Net)
export function renderVocals(ws) {
  const v = aiState().vocals;
  const slot = state.jobs.vocals;
  const f = v.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.vocals.title"))}</h1>
        <p class="page-sub">${esc(t("page.vocals.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="voc-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("voc.drop"))}</div>
      ${f ? chipHtml(f, "voc-clr", slot.running) : ""}
      <div class="card">
        <span class="field-label">Split mode (UVR MDX-Net · DirectML)</span>
        <div class="segmented">
          <button type="button" class="seg-btn" data-vs="2" aria-pressed="${v.stems === "2"}">2 stems (${esc(t("voc.file.vocals"))} + ${esc(t("voc.file.instrumental"))})</button>
          <button type="button" class="seg-btn" data-vs="4" aria-pressed="${v.stems === "4"}">4 stems (${esc(t("voc.file.vocals"))}, ${esc(t("voc.file.drums"))}, ${esc(t("voc.file.bass"))}, ${esc(t("voc.file.other"))})</button>
        </div>
        ${modelStripHtml("vocals")}
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="voc-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("voc.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vocals">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("vocals")}
    </div>
  `;
  document.getElementById("voc-drop").addEventListener("click", async () => { const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS]); if (info) { v.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("voc-clr")?.addEventListener("click", () => { v.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-vs]").forEach((b) => b.addEventListener("click", () => { sounds.click(); v.stems = b.dataset.vs; hooks.renderPage(); }));
  document.getElementById("voc-go").addEventListener("click", () => {
    executeToolJob("vocals", f.name, "start_onnx_task", (jid) => ({ req: { job_id: jid, tool: "vocals", path: f.path, model: "vocals", stems: v.stems } }));
  });
  bindModelStrip(ws, "vocals");
  bindJobFooter(ws, "vocals");
}

// ========================================================================= 6. BACKGROUND REMOVER (RVM / MODNet / IS-Net / BiRefNet)
export function renderBgRemove(ws) {
  const b = aiState().bgremove;
  const slot = state.jobs.bgremove;
  const f = b.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.bgremove.title"))}</h1>
        <p class="page-sub">${esc(t("page.bgremove.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="bg-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("drop.video_image"))}</div>
      ${f ? chipHtml(f, "bg-clr", slot.running) : ""}
      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="bg-m">AI model</label>
            <select id="bg-m" class="line-select" style="width:100%">
              <option value="birefnet" ${b.model === "birefnet" ? "selected" : ""}>BiRefNet Lite (best hair / photo)</option>
              <option value="isnet" ${b.model === "isnet" ? "selected" : ""}>IS-Net General (objects & people)</option>
              <option value="modnet" ${b.model === "modnet" ? "selected" : ""}>MODNet (fast portrait)</option>
              <option value="rvm" ${b.model === "rvm" ? "selected" : ""}>RVM MobileNetV3 (smooth video)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="bg-bg">${esc(t("bg.background"))}</label>
            <select id="bg-bg" class="line-select" style="width:100%">
              <option value="transparent" ${b.bgMode === "transparent" ? "selected" : ""}>${esc(t("bg.b.transparent"))}</option>
              <option value="color" ${b.bgMode === "color" ? "selected" : ""}>${esc(t("bg.b.color"))}</option>
              <option value="blur" ${b.bgMode === "blur" ? "selected" : ""}>${esc(t("bg.b.blur"))}</option>
            </select>
          </div>
          ${b.bgMode === "color" ? `<div><label class="field-label" for="bg-col">${esc(t("bg.color"))}</label><input type="color" id="bg-col" value="${esc(b.bgColor)}" style="width:48px;height:30px;border:1px solid var(--line);background:transparent;border-radius:6px" /></div>` : ""}
        </div>
        ${modelStripHtml("bgremove")}
      </div>
      <div class="row-inline">
        <button type="button" class="btn-primary" id="bg-go" ${!f || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("bg.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-bgremove">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("bgremove")}
    </div>
  `;
  document.getElementById("bg-drop").addEventListener("click", async () => { const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS]); if (info) { b.file = info; sounds.drop(); hooks.renderPage(); } });
  document.getElementById("bg-clr")?.addEventListener("click", () => { b.file = null; hooks.renderPage(); });
  document.getElementById("bg-m").addEventListener("change", (ev) => { b.model = ev.target.value; });
  document.getElementById("bg-bg").addEventListener("change", (ev) => { b.bgMode = ev.target.value; hooks.renderPage(); });
  document.getElementById("bg-col")?.addEventListener("input", (ev) => { b.bgColor = ev.target.value; });
  document.getElementById("bg-go").addEventListener("click", () => {
    executeToolJob("bgremove", f.name, "start_onnx_task", (jid) => ({ req: { job_id: jid, tool: "bgremove", path: f.path, model: b.model, bg_mode: b.bgMode, bg_color: b.bgColor } }));
  });
  bindModelStrip(ws, "bgremove");
  bindJobFooter(ws, "bgremove");
}

// ========================================================================= 7. MAGIC ERASER (LaMa + Interactive Brush Mask Canvas!)
function redrawEraseCanvas() {
  const cv = document.getElementById("erase-cv");
  const er = aiState().erase;
  if (!cv || !er.loadedImg) return;
  const img = er.loadedImg;
  const maxW = Math.min(760, cv.parentElement?.clientWidth || 720);
  const scale = Math.min(1, maxW / img.naturalWidth, 400 / img.naturalHeight);
  const w = Math.max(100, Math.round(img.naturalWidth * scale));
  const h = Math.max(80, Math.round(img.naturalHeight * scale));
  cv.width = w; cv.height = h;
  cv.style.width = `${w}px`; cv.style.height = `${h}px`;

  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  // Offscreen crisp mask composited as translucent crimson (matching 09_magic_eraser.webp!)
  const ov = document.createElement("canvas");
  ov.width = w; ov.height = h;
  const octx = ov.getContext("2d");
  octx.lineCap = "round"; octx.lineJoin = "round";
  for (const st of er.strokes) {
    octx.globalCompositeOperation = st.erase ? "destination-out" : "source-over";
    octx.strokeStyle = "#e0193f";
    octx.lineWidth = st.r * 2 * scale;
    octx.beginPath();
    st.pts.forEach(([nx, ny], i) => {
      if (i === 0) octx.moveTo(nx * w, ny * h);
      else octx.lineTo(nx * w, ny * h);
    });
    octx.stroke();
  }
  ctx.globalAlpha = 0.56;
  ctx.drawImage(ov, 0, 0);
  ctx.globalAlpha = 1;
}

function exportMaskDataUrl() {
  const er = aiState().erase;
  const img = er.loadedImg;
  if (!img || !er.strokes.length) return null;
  const w = img.naturalWidth, h = img.naturalHeight;
  const mc = document.createElement("canvas");
  mc.width = w; mc.height = h;
  const ctx = mc.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const st of er.strokes) {
    ctx.strokeStyle = st.erase ? "#000000" : "#ffffff";
    ctx.lineWidth = st.r * 2;
    ctx.beginPath();
    st.pts.forEach(([nx, ny], i) => {
      if (i === 0) ctx.moveTo(nx * w, ny * h);
      else ctx.lineTo(nx * w, ny * h);
    });
    ctx.stroke();
  }
  return mc.toDataURL("image/png");
}

export function renderErase(ws) {
  const er = aiState().erase;
  const slot = state.jobs.erase;
  const f = er.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.erase.title"))}</h1>
        <p class="page-sub">${esc(t("page.erase.sub"))}</p>
      </header>
      <div class="drop-zone ${f ? "compact" : ""}" id="er-drop" tabindex="0" role="button">${f ? esc(t("drop.swap")) : esc(t("er.drop"))}</div>
      ${f ? chipHtml(f, "er-clr", slot.running) : ""}

      <div class="card">
        <div class="row-inline" style="justify-content:space-between;margin-bottom:14px">
          <div class="row-inline" style="gap:10px">
            <button type="button" class="seg-btn" data-em="paint" aria-pressed="${er.mode === "paint"}" style="padding:4px 0">Brush</button>
            <button type="button" class="seg-btn" data-em="erase" aria-pressed="${er.mode === "erase"}" style="padding:4px 0">Erase mask</button>
            <span class="muted-text" style="margin-inline-start:8px;font-size:12px">Size: <span class="mono" id="er-bsv">${er.brushSize} px</span></span>
            <input type="range" id="er-bs" class="range-slider" min="6" max="120" value="${er.brushSize}" style="width:120px" />
          </div>
          <div class="row-inline" style="gap:6px">
            <button type="button" class="btn-ghost" id="er-undo" ${!er.strokes.length ? "disabled" : ""}>${esc(t("common.undo"))}</button>
            <button type="button" class="btn-ghost" id="er-clrm" ${!er.strokes.length ? "disabled" : ""}>${esc(t("common.clear"))}</button>
          </div>
        </div>

        <div style="text-align:center;min-height:140px;display:flex;align-items:center;justify-content:center;border-radius:10px;background:rgba(0,0,0,0.28);padding:10px">
          ${f ? `<canvas id="erase-cv" style="border-radius:8px;cursor:crosshair;max-width:100%"></canvas>` : `<span class="muted-text" style="font-size:12.5px">Left-drag to paint the object to remove, right-drag to erase the mask.</span>`}
        </div>
        ${modelStripHtml("erase")}
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="er-go" ${!f || !er.strokes.length || slot.running ? "disabled" : ""}>${esc(primaryLabel(t("er.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-erase">${esc(t("job.cancel"))}</button>` : ""}
      </div>
      ${renderJobFooterHtml("erase")}
    </div>
  `;

  document.getElementById("er-drop").addEventListener("click", async () => {
    const info = await pickSingle(IMG_EDIT_EXTS);
    if (!info) return;
    er.file = info; er.strokes = []; er.loadedImg = null;
    if (isTauri()) {
      const img = new Image();
      img.onload = () => { er.loadedImg = img; redrawEraseCanvas(); };
      img.src = fileToUrl(info.path);
    }
    sounds.drop();
    hooks.renderPage();
  });
  document.getElementById("er-clr")?.addEventListener("click", () => { er.file = null; er.strokes = []; er.loadedImg = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-em]").forEach((b) => b.addEventListener("click", () => { er.mode = b.dataset.em; hooks.renderPage(); }));
  document.getElementById("er-bs").addEventListener("input", (ev) => { er.brushSize = Number(ev.target.value); document.getElementById("er-bsv").textContent = `${er.brushSize} px`; });
  document.getElementById("er-undo").addEventListener("click", () => { er.strokes.pop(); redrawEraseCanvas(); hooks.renderPage(); });
  document.getElementById("er-clrm").addEventListener("click", () => { er.strokes = []; redrawEraseCanvas(); hooks.renderPage(); });

  const cv = document.getElementById("erase-cv");
  if (cv) {
    if (er.loadedImg) requestAnimationFrame(redrawEraseCanvas);
    let cur = null;
    const pt = (e) => {
      const r = cv.getBoundingClientRect();
      return [(e.clientX - r.left) / Math.max(1, r.width), (e.clientY - r.top) / Math.max(1, r.height)];
    };
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    cv.addEventListener("pointerdown", (e) => {
      if (!er.loadedImg) return;
      cv.setPointerCapture(e.pointerId);
      const isRight = e.button === 2;
      const scaleInv = er.loadedImg.naturalWidth / Math.max(1, cv.width);
      cur = { erase: isRight || er.mode === "erase", r: (er.brushSize * 0.5) * scaleInv, pts: [pt(e)] };
      er.strokes.push(cur);
      redrawEraseCanvas();
      document.getElementById("er-go").disabled = false;
      document.getElementById("er-undo").disabled = false;
      document.getElementById("er-clrm").disabled = false;
    });
    cv.addEventListener("pointermove", (e) => {
      if (!cur) return;
      cur.pts.push(pt(e));
      redrawEraseCanvas();
    });
    cv.addEventListener("pointerup", () => { cur = null; });
  }

  document.getElementById("er-go").addEventListener("click", () => {
    const maskUrl = exportMaskDataUrl();
    if (!maskUrl) { showToast("Paint a mask over the area to remove first."); return; }
    executeToolJob("erase", f.name, "start_onnx_task", (jid) => ({
      req: { job_id: jid, tool: "erase", path: f.path, model: "lama", mask_data_url: maskUrl },
    }));
  });
  bindModelStrip(ws, "erase");
  bindJobFooter(ws, "erase");
}
