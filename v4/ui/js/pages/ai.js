/**
 * Amara Suite v4.0 — Exact 1:1 v3.0.0 GPU & AI Pages:
 *  - FPS Booster (`09_interpolate.png`) — RIFE Vulkan GPU + CPU minterpolate
 *  - AI Upscaler (`10_upscale.png`) — Real-ESRGAN (Look presets + Size + Advanced SHA-256 models)
 *  - AI Subtitles (`11_subtitles.png`) — whisper.cpp native CLI + Speech engine card
 *  - Vocal Splitter (`13_vocals.png`) — UVR MDX-Net 2 / 4 stems
 *  - AI Voice Enhance (`14_enhance.png`) — DeepFilterNet 3 native 48 kHz Rust CLI
 *  - Background Remover (`16_bgremove.png`) — Method + AI photo/video models + Preview card
 *  - Magic Eraser (`17_erase.png` + `09_magic_eraser.webp`) — LaMa + interactive Canvas brush mask
 */
import { fileToUrl, invoke, isTauri, pickFile, thumbUrl } from "../ipc.js";
import { bindCompareView, compareViewHtml, computeUpscaleOutSize } from "../compare.js";
import { audioCardSlotHtml, mountAudioCard } from "../waveform.js";
import { shakeError, sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EDIT_EXTS,
  VIDEO_EXTS,
  readFile,
  advDetailsHtml,
  bindJobFooter,
  bindJobInput,
  bindPresetMenu,
  dropZoneHtml,
  ensureDepsOrPrompt,
  esc,
  executeToolJob,
  fileChipHtml,
  fmtBytes,
  fmtDur,
  hooks,
  iconSpan,
  logFileLoaded,
  pageHeaderHtml,
  pageWrapClass,
  primaryLabel,
  renderJobFooterHtml,
  showConfirmDialog,
  showToast,
  state,
  t,
  tOr,
  toggleRowHtml,
} from "../core.js";

const CAP_COLORS = ["#FFFFFF", "#FFE14D", "#3DF57A", "#3CD3FF", "#FF5CA8", "#FF8A3D", "#FF4545", "#141414"];
const CAP_DEFAULT = { anim: "pop", font: "Montserrat Black", size: 9, pos: 72, words: 3, color: "#FFFFFF", accent: "#FFE14D", outline: "thick", shadow: true, upper: true };
let cachedCapFonts = null;
let capPvTimer = 0;
let capPvSeq = 0;

function ensureCapFonts() {
  if (cachedCapFonts) return;
  cachedCapFonts = ["Montserrat Black", "Montserrat ExtraBold", "Montserrat Bold", "Amara Display Bold", "Impact", "Arial Black"];
  invoke("cmd_caption_fonts").then((list) => {
    if (Array.isArray(list) && list.length) {
      cachedCapFonts = list;
      if (state.activePage === "subtitles" && state.ai?.subtitles?.outMode === "shorts") {
        hooks.renderPage();
      }
    }
  }).catch(() => {});
}

function aiState() {
  if (!state.ai) {
    state.ai = {
      inv: null,
      downloadingModel: null,
      enhance: { file: null, cleanMode: "denoise", strength: "balanced", format: "wav", normalize: true, device: "auto", advOpen: false },
      subtitles: { file: null, model: "whisper_small", lang: "auto", subLen: "natural", outMode: "srt", translate: false, useGpu: true, vad: false, alsoVtt: false, alsoTxt: false, prompt: "", audioTrack: 0, advOpen: false, cap: { ...CAP_DEFAULT }, capPvUrl: "", capPvKey: "" },
      interpolate: { file: null, engine: "rife", model: "rife-v4.6", mult: 2, targetFps: 0, output: "h264", crf: 18, sensitivity: 15, gpu: "auto", frameFmt: "jpg", tta: false, stream: true, cpuQuality: "balanced", advOpen: false },
      upscale: { file: null, look: "natural", size: "2x", model: "auto", scale: 2, denoise: 50, denoiseCustom: false, grain: 0, grainCustom: false, imgFmt: "same", vcodec: "h264", speed: "quality", device: "auto", advOpen: false, pvTime: 0, pvBefore: "", pvAfter: "", pvBusy: false, pvPath: "", pvStrip: [] },
      vocals: { file: null, stems: "2", aiModel: "vocals", saveWhich: "both", format: "wav", best: false, karaoke: false, device: "auto", advOpen: false },
      bgremove: { file: null, method: "ai", model: "silueta", vmodel: "rvm", bgMode: "transparent", bgColor: "#ffffff", keyColor: "#00ff00", similarity: 30, blend: 10, device: "auto", vfmt: "mov", advOpen: false, pvBefore: "", pvAfter: "", pvBusy: false, pvPath: "" },
      erase: { file: null, brushSize: 36, mode: "paint", outFmt: "same", strokes: [], loadedImg: null, pvBefore: "", pvAfter: "", pvBusy: false },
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
  if (pageId === "upscale") {
    ai.upscale.pvBefore = ""; ai.upscale.pvAfter = ""; ai.upscale.pvStrip = []; ai.upscale.pvPath = "";
    ai.upscale.pvTime = info.kind === "video" && info.duration > 0 ? Number((info.duration * 0.1).toFixed(2)) : 0;
  } else if (pageId === "bgremove") {
    ai.bgremove.pvBefore = ""; ai.bgremove.pvAfter = ""; ai.bgremove.pvPath = "";
  } else if (pageId === "subtitles") {
    ai.subtitles.capPvKey = "";
  } else if (pageId === "erase") {
    ai.erase.strokes = [];
    ai.erase.loadedImg = null;
    ai.erase.pvBefore = "";
    ai.erase.pvAfter = "";
    if (isTauri()) {
      const img = new Image();
      img.onload = () => { ai.erase.loadedImg = img; redrawEraseCanvas(); };
      img.onerror = () => {
        if (!img.dataset.fb) { img.dataset.fb = "1"; img.src = fileToUrl(info.path); }
      };
      img.src = thumbUrl(info.path, 1600) || fileToUrl(info.path);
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

async function pickSingle(exts, kinds) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) {
    if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
    return null;
  }
  return readFile(p, kinds);
}

/** Exact v3 minimal model cleanup button (`× Delete AI models`) — no bulky model card lists. */
function modelListHtml(toolId) {
  const inv = aiState().inv;
  if (!inv) return "";
  const list = (inv.models || []).filter((m) => m.tool === toolId);
  const installed = list.filter((m) => m.installed);
  if (!installed.length) return "";
  const used = installed.reduce((acc, m) => acc + Number(m.size_bytes || 0), 0);
  const sizeNote = used > 0 ? ` (${fmtBytes(used)})` : "";
  return `
    <div class="row-inline" style="margin-top:8px;justify-content:flex-start">
      <button type="button" class="btn-ghost" data-del-tool-models="${esc(toolId)}" aria-label="${esc(tOr("ai.remove", "Delete AI models"))}" style="font-size:0.86rem;color:var(--muted)">
        ${iconSpan("x", "xs")}<span>${esc(tOr("ai.remove", "Delete AI models"))}${esc(sizeNote)}</span>
      </button>
    </div>`;
}

function bindModelActions(ws) {
  ws.querySelectorAll("[data-dl-model]").forEach((b) => {
    b.addEventListener("click", async () => {
      const mid = b.dataset.dlModel;
      const spec = mid === "lama" ? { tool: "erase" } : { explicit_ids: [mid] };
      const ok = await ensureDepsOrPrompt(spec, { toastIfReady: true });
      if (ok) await refreshAiInventory(true);
    });
  });
  ws.querySelectorAll("[data-del-model]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!(await showConfirmDialog({ title: tOr("ai.remove", "Delete AI models"), message: t("dep.remove_confirm"), danger: true }))) return;
      await invoke("cmd_delete_model", { modelId: b.dataset.delModel }).catch((e) => showToast(String(e)));
      sounds.click();
      showToast(tOr("ai.removed", "AI models deleted."));
      await refreshAiInventory(true);
    });
  });
  ws.querySelectorAll("[data-del-tool-models]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!(await showConfirmDialog({ title: tOr("ai.remove", "Delete AI models"), message: t("dep.remove_confirm"), danger: true }))) return;
      const freed = await invoke("cmd_delete_all_models", { tool: b.dataset.delToolModels }).catch((e) => { showToast(String(e)); return null; });
      if (freed != null) {
        sounds.click();
        showToast(`${tOr("ai.removed", "AI models deleted.")}${freed > 0 ? ` (${fmtBytes(freed)})` : ""}`);
        await refreshAiInventory(true);
      }
    });
  });
  ws.querySelectorAll("[data-remove-rife]").forEach((b) => {
    b.addEventListener("click", async () => {
      if (!(await showConfirmDialog({ title: tOr("ai.remove", "Delete AI models"), message: tOr("rife.remove_confirm", "Remove RIFE Vulkan files?"), danger: true }))) return;
      await invoke("cmd_remove_rife").catch((e) => showToast(String(e)));
      sounds.click();
      showToast(tOr("rife.removed", "RIFE removed."));
      await refreshAiInventory(true);
    });
  });
  if (!aiState().inv) refreshAiInventory(true);
}

/* =========================================================================
   1. FPS BOOSTER (`09_interpolate.png`)
   ========================================================================= */
export function renderInterpolate(ws) {
  const ip = aiState().interpolate;
  const inv = aiState().inv;
  const slot = state.jobs.interpolate;
  const f = ip.file;
  const mults = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const rifeOk = Boolean(inv?.rife_found);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("interpolate", { presets: true })}

      ${dropZoneHtml({ id: "ip-drop", demo: "interpolate", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "ip-clr", slot.running) : ""}

      <div class="card">
        <span class="field-label">${esc(tOr("interp.engine", "Engine"))}</span>
        <div class="segmented" data-seg-key="ip-eng">
          <button type="button" class="seg-btn" data-ie="rife" aria-pressed="${ip.engine === "rife"}">${esc(tOr("interp.rife_label", "RIFE · AI (GPU)"))}</button>
          <button type="button" class="seg-btn" data-ie="cpu" aria-pressed="${ip.engine === "cpu"}">${esc(tOr("interp.cpu_label", "Basic (CPU)"))}</button>
        </div>
        <div class="row-inline" style="justify-content:space-between">
          <span class="muted-text" style="font-size:0.9037rem">${
            rifeOk
              ? esc(t("rife.installed", { gpu: "Vulkan" }) !== "rife.installed" ? t("rife.installed", { gpu: "Vulkan" }) : `RIFE ready · Vulkan (${(inv.rife_models || ["rife-v4.6"]).join(", ")})`)
              : esc(tOr("rife.missing", "RIFE isn't installed yet (~22 MB). Much higher quality than basic mode.").replace("{mb}", "22"))
          }</span>
          ${
            rifeOk
              ? (!slot.running ? `<button type="button" class="btn-ghost" data-remove-rife style="font-size:0.8519rem;color:var(--muted)">${iconSpan("x", "xs")}<span>${esc(tOr("rife.remove", "Remove RIFE"))}</span></button>` : "")
              : `<button type="button" class="btn-ghost" id="ip-info" style="font-size:0.8889rem">${iconSpan("download", "xs")}<span>${esc(t("dep.rife_btn"))}</span></button>`
          }
        </div>
      </div>

      <div class="card">
        <span class="field-label">${esc(tOr("interp.mult", "Multiplier"))}</span>
        <div class="segmented compact-gap" data-seg-key="ip-mult">
          ${mults.map((m) => `<button type="button" class="seg-btn" data-im="${m}" aria-pressed="${ip.mult === m}">${m}×</button>`).join("")}
        </div>

        <div class="form-grid-2" style="margin-bottom:20px">
          <div>
            <label class="field-label" for="ip-tfps">${esc(tOr("interp.or_fps", "Or target FPS"))}</label>
            <select id="ip-tfps" class="line-select" style="width:100%">
              <option value="0" ${ip.targetFps === 0 ? "selected" : ""}>${esc(tOr("interp.t.mult", "Use multiplier"))}</option>
              ${[48, 50, 60, 90, 100, 120, 144, 165, 240].map((fv) => `<option value="${fv}" ${ip.targetFps === fv ? "selected" : ""}>${fv} fps</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="ip-out">${esc(tOr("interp.output", "Output"))}</label>
            <select id="ip-out" class="line-select" style="width:100%">
              <option value="h264" ${ip.output === "h264" ? "selected" : ""}>MP4 · H.264</option>
              <option value="hevc" ${ip.output === "hevc" ? "selected" : ""}>MP4 · H.265 / HEVC</option>
              <option value="prores" ${ip.output === "prores" ? "selected" : ""}>MOV · Apple ProRes 422 HQ</option>
              <option value="vp9" ${ip.output === "vp9" ? "selected" : ""}>WebM · VP9</option>
            </select>
          </div>
        </div>

        ${ip.output !== "prores" ? `
          <span class="field-label">${esc(tOr("interp.quality", "Quality"))}</span>
          <div class="row-inline" style="gap:20px">
            <input type="range" id="ip-crf" class="range-slider" aria-label="${esc(tOr("interp.quality", "Quality"))}" min="10" max="32" value="${ip.crf}" style="flex:0 1 320px" />
            <span class="muted-text mono" id="ip-crfv" style="font-size:0.9037rem">CRF ${ip.crf}</span>
          </div>` : `<p class="muted-text" style="margin:0;font-size:0.8741rem">ProRes 422 HQ uses constant visually lossless bitrate (no CRF).</p>`}

        ${f ? (() => {
          const sf = f.fps > 1 ? f.fps : 30;
          const tf = ip.targetFps > 0 ? ip.targetFps : Math.min(240, Math.round(sf * ip.mult));
          const estF = f.duration > 0 ? Math.round(f.duration * tf) : 0;
          return `<p class="muted-text mono" style="margin:12px 0 0;font-size:0.8593rem">${sf.toFixed(1).replace(/\.0$/, "")} fps → ${tf} fps${estF ? ` · ~${estF.toLocaleString()} frames` : ""}</p>`;
        })() : ""}

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          ip.engine === "rife" ? `
            <div class="form-grid-2" style="margin-bottom:14px">
              <div>
                <label class="field-label" for="ip-mdl">${esc(tOr("interp.model", "RIFE model"))}</label>
                <select id="ip-mdl" class="line-select" style="width:100%">
                  <option value="rife-v4.6" ${ip.model === "rife-v4.6" ? "selected" : ""}>${esc(tOr("interp.m.v46", "RIFE v4.6 (recommended, cleanest)"))}</option>
                  <option value="rife-v4" ${ip.model === "rife-v4" ? "selected" : ""}>${esc(tOr("interp.m.v4", "RIFE v4 (fast classic)"))}</option>
                  ${(inv?.rife_models || []).filter((m) => m !== "rife-v4.6" && m !== "rife-v4").map((m) => `<option value="${esc(m)}" ${ip.model === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
                </select>
              </div>
              <div>
                <label class="field-label" for="ip-gpu">${esc(tOr("interp.gpu", "Vulkan device"))}</label>
                <select id="ip-gpu" class="line-select" style="width:100%">
                  <option value="auto" ${ip.gpu === "auto" ? "selected" : ""}>${esc(tOr("enc.auto_short", "Auto"))}</option>
                  <option value="0" ${ip.gpu === "0" ? "selected" : ""}>GPU 0 (primary)</option>
                  <option value="1" ${ip.gpu === "1" ? "selected" : ""}>GPU 1 (secondary)</option>
                  <option value="-1" ${ip.gpu === "-1" ? "selected" : ""}>${esc(tOr("interp.gpu_cpu", "CPU fallback (-1)"))}</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="ip-ffmt">${esc(tOr("interp.frames", "Temp frame format"))}</label>
                <select id="ip-ffmt" class="line-select" style="width:100%">
                  <option value="jpg" ${ip.frameFmt === "jpg" ? "selected" : ""}>${esc(tOr("interp.ff.jpg", "JPG (fast, smaller temp)"))}</option>
                  <option value="png" ${ip.frameFmt === "png" ? "selected" : ""}>${esc(tOr("interp.ff.png", "PNG (lossless, larger temp)"))}</option>
                </select>
              </div>
              <div>
                <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                  <span class="field-label" style="margin:0">${esc(tOr("interp.sens", "Scene cut sensitivity"))}</span>
                  <span class="mono muted-text" id="ip-sensv" style="font-size:0.8593rem">${ip.sensitivity === 0 ? esc(tOr("interp.sens_off", "Off")) : `${ip.sensitivity}%`}</span>
                </div>
                <input type="range" id="ip-sens" class="range-slider" aria-label="${esc(tOr("interp.sens", "Scene cut sensitivity"))}" min="0" max="100" value="${ip.sensitivity}" style="width:100%" />
              </div>
            </div>
            <div class="v3-toggle-stack">
              <div title="${esc(tOr("interp.h.stream", "Each generated frame is encoded and deleted right away, so the video is ready when RIFE finishes and temporary files stay small even at 10×."))}">
                ${toggleRowHtml("ip-stream", tOr("interp.stream", "Encode while frames are generated (faster, far less disk)"), ip.stream !== false)}
              </div>
              ${toggleRowHtml("ip-tta", tOr("interp.tta", "TTA quality ensemble (-x · sharper, ~2× slower)"), Boolean(ip.tta))}
            </div>
          ` : `
            <div style="max-width:320px">
              <label class="field-label" for="ip-cq">${esc(tOr("interp.cpu_quality", "CPU interpolation quality"))}</label>
              <select id="ip-cq" class="line-select" style="width:100%">
                <option value="fast" ${ip.cpuQuality === "fast" ? "selected" : ""}>${esc(tOr("interp.cq.fast", "Fast (frame blend)"))}</option>
                <option value="balanced" ${ip.cpuQuality === "balanced" ? "selected" : ""}>${esc(tOr("interp.cq.balanced", "Balanced (MCI bidirectional)"))}</option>
                <option value="best" ${ip.cpuQuality === "best" ? "selected" : ""}>${esc(tOr("interp.cq.best", "Best (8px fine search, slow)"))}</option>
              </select>
            </div>
          `,
          Boolean(ip.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="ip-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("interp.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-interpolate">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("interpolate")}
    </div>
  `;

  const dropEl = document.getElementById("ip-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle(VIDEO_EXTS, ["video"]);
    if (info) { ip.file = info; logFileLoaded("interpolate", info); sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("interpolate", "ip-clr", ip, () => { ip.file = null; });
  ws.querySelectorAll("[data-ie]").forEach((b) => b.addEventListener("click", () => { ip.engine = b.dataset.ie; sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-im]").forEach((b) => b.addEventListener("click", () => { ip.mult = Number(b.dataset.im); ip.targetFps = 0; sounds.click(); hooks.renderPage(); }));
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { ip.advOpen = e.target.open; });
  document.getElementById("ip-tfps").addEventListener("change", (e) => { ip.targetFps = Number(e.target.value); hooks.renderPage(); });
  document.getElementById("ip-out").addEventListener("change", (e) => { ip.output = e.target.value; hooks.renderPage(); });
  document.getElementById("ip-crf")?.addEventListener("input", (e) => {
    ip.crf = Number(e.target.value);
    const el = document.getElementById("ip-crfv");
    if (el) el.textContent = `CRF ${ip.crf}`;
  });
  document.getElementById("ip-mdl")?.addEventListener("change", (e) => { ip.model = e.target.value; });
  document.getElementById("ip-gpu")?.addEventListener("change", (e) => { ip.gpu = e.target.value; });
  document.getElementById("ip-ffmt")?.addEventListener("change", (e) => { ip.frameFmt = e.target.value; });
  document.getElementById("ip-cq")?.addEventListener("change", (e) => { ip.cpuQuality = e.target.value; });
  document.getElementById("ip-sens")?.addEventListener("input", (e) => {
    ip.sensitivity = Number(e.target.value);
    const el = document.getElementById("ip-sensv");
    if (el) el.textContent = ip.sensitivity === 0 ? tOr("interp.sens_off", "Off") : `${ip.sensitivity}%`;
  });
  document.getElementById("ip-stream")?.addEventListener("click", () => { ip.stream = ip.stream === false; ip.advOpen = true; sounds.toggle(ip.stream); hooks.renderPage(); });
  document.getElementById("ip-tta")?.addEventListener("click", () => { ip.tta = !ip.tta; ip.advOpen = true; sounds.toggle(ip.tta); hooks.renderPage(); });
  document.getElementById("ip-info")?.addEventListener("click", async () => {
    const ok = await ensureDepsOrPrompt({ tool: "rife" }, { toastIfReady: true });
    if (ok) await refreshAiInventory(true);
  });
  document.getElementById("ip-go").addEventListener("click", async () => {
    if (!ip.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "interpolate", engine: ip.engine }))) return;
    const srcFps = ip.file.fps > 1 ? ip.file.fps : 30;
    const tfps = ip.targetFps > 0 ? ip.targetFps : Math.min(240, Math.round(srcFps * ip.mult));
    executeToolJob("interpolate", ip.file.name, "start_interpolate", (jid) => ({
      req: {
        job_id: jid, path: ip.file.path, target_fps: tfps, engine: ip.engine, model: ip.model,
        output: ip.output, crf: ip.crf,
        gpu: ip.gpu === "auto" ? null : Number(ip.gpu),
        frame_fmt: ip.frameFmt, tta: Boolean(ip.tta),
        stream: ip.stream !== false,
        sensitivity: ip.sensitivity, cpu_quality: ip.cpuQuality,
      },
    }));
  });

  bindPresetMenu(ws, "interpolate", () => ({ engine: ip.engine, mult: ip.mult, targetFps: ip.targetFps, crf: ip.crf }), (x) => Object.assign(ip, x));
  bindModelActions(ws);
  bindJobFooter(ws, "interpolate");
}

/* =========================================================================
   2. AI UPSCALER (`10_upscale.png`)
   ========================================================================= */
const upscaleSizes = {
  "2x": "2x", "3x": "3x", "4x": "4x", "1080p": "1080", "1440p": "1440", "4K": "2160",
};

// Keep the size hint, consent prompt, preview and export on one resolution/model plan.
export function upscalePlan(u) {
  const f = u.file;
  const key = Object.hasOwn(upscaleSizes, u.size) ? upscaleSizes[u.size] : "2x";
  const outDim = computeUpscaleOutSize(f?.width, f?.height, key);
  const within2x = Boolean(outDim && outDim.w2 <= 2 * f.width && outDim.h2 <= 2 * f.height);
  const video = f?.kind === "video";
  let automatic = "up_general";
  if (u.look === "anime") automatic = video ? "up_anime_video" : "up_anime_6b";
  if (u.look === "detail" && !video) automatic = "up_x4plus";
  const request = {
    model: u.model === "auto" ? automatic : u.model,
    scale: key.endsWith("x") ? Number(key[0]) : 2,
    target_short: key.endsWith("x") ? null : Number(key),
  };
  return { outDim, within2x, automatic, request };
}

export function renderUpscale(ws) {
  const u = aiState().upscale;
  const slot = state.jobs.upscale;
  const f = u.file;
  const looks = [
    ["natural", tOr("up.p.natural", "Natural"), "up_general", tOr("up.ph.natural", "Balanced cleanup that keeps faces and textures looking real. A good start for most videos and photos.")],
    ["cinematic", tOr("up.p.cinematic", "Cinematic"), "up_general", tOr("up.ph.cinematic", "Smooth film-like texture with gentle sharpening and natural shadow contrast.")],
    ["anime", tOr("up.p.anime", "Anime"), "up_anime_6b", tOr("up.ph.anime", "Razor-sharp line art and clean flat color fills built for animation and illustration.")],
    ["grain", tOr("up.p.grain", "Film grain"), "up_general", tOr("up.ph.grain", "Adds subtle organic grain after upscaling so images avoid looking overly plastic.")],
    ["detail", tOr("up.p.detail", "Detail"), "up_x4plus", tOr("up.ph.detail", "Maximum micro-texture sharpness via Real-ESRGAN x4plus (heavier on GPU).")],
  ];
  const curLook = looks.find((x) => x[0] === u.look) || looks[0];
  const { outDim, within2x, automatic, request } = upscalePlan(u);
  const effModel = request.model;
  const sizeHint = outDim ? `${f.width}×${f.height} → ${outDim.w2}×${outDim.h2}` : "";
  const modelName = { up_general: "General", up_anime_video: "AnimeVideo v3", up_anime_6b: "Anime 6B", up_x4plus: "x4plus" };
  const resizeNote = outDim && !within2x ? " + Lanczos" : "";
  const required = [effModel];
  if (effModel === "up_general" && u.denoise < 100) required.push("up_general_wdn");
  const inventory = aiState().inv?.models || [];
  const missing = required.map(id => inventory.find(m => m.id === id)).filter(m => !m?.installed);
  const modelNote = !missing.length ? t("ai.model_ready") : missing.every(Boolean)
    ? t("dep.note_ask", { size: fmtBytes(missing.reduce((sum, m) => sum + m.size_bytes, 0)) }) : "";
  const upBeforeSrc = u.pvBefore || (f && f.kind === "image" && isTauri() ? (thumbUrl(f.path, 1200) || fileToUrl(f.path)) : "");

  ws.innerHTML = `
    <div class="${pageWrapClass("wide-wrap")}">
      ${pageHeaderHtml("upscale", { presets: true })}

      ${dropZoneHtml({ id: "up-drop", demo: "upscale", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI +16", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "up-clr", slot.running) : ""}

      <div class="card">
        <div class="inline-seg-row">
          <span class="inline-lbl">${esc(tOr("up.preset", "Look"))}</span>
          <div class="segmented" data-seg-key="up-look">
            ${looks.map(([k, lbl]) => `<button type="button" class="seg-btn" data-ul="${k}" aria-pressed="${u.look === k}">${esc(lbl)}</button>`).join("")}
          </div>
        </div>
        <p class="muted-text" style="margin:0 0 18px;font-size:0.9037rem">${esc(curLook[3])}</p>

        <div class="inline-seg-row" style="flex-wrap:wrap">
          <span class="inline-lbl">${esc(tOr("up.scale", "Size"))}</span>
          <div class="segmented" data-seg-key="up-sz">
            ${Object.keys(upscaleSizes).map((k) => `<button type="button" class="seg-btn" data-us="${k}" aria-pressed="${u.size === k}">${esc(k.replace("x", "×"))}</button>`).join("")}
          </div>
          ${sizeHint ? `<span class="size-hint-inline" id="up-szhint">${esc(sizeHint)}</span>` : ""}
        </div>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `
          <div class="form-grid-2" style="margin-bottom:14px">
            <div>
              <label class="field-label" for="up-m">${esc(tOr("up.model", "AI model"))}</label>
              <select id="up-m" title="${esc(t("up.h.model"))}" class="line-select" style="width:100%">
                <option value="auto" ${u.model === "auto" ? "selected" : ""}>${esc(tOr("up.m.auto", "Automatic (from look preset)"))} · ${esc(modelName[automatic])}</option>
                <option value="up_general" ${u.model === "up_general" ? "selected" : ""}>${esc(tOr("up.m.up_general", "General x4v3 (fast photo/video)"))}</option>
                <option value="up_anime_video" ${u.model === "up_anime_video" ? "selected" : ""}>${esc(tOr("up.m.up_anime_video", "AnimeVideo v3 (fast anime)"))}</option>
                <option value="up_span2" ${u.model === "up_span2" ? "selected" : ""}>SPAN 2× (48ch)${resizeNote}</option>
                <option value="up_x2plus" ${u.model === "up_x2plus" ? "selected" : ""}>Real-ESRGAN x2plus${resizeNote}</option>
                <option value="up_x4plus" ${u.model === "up_x4plus" ? "selected" : ""}>${esc(tOr("up.m.up_x4plus", "x4plus (highest photo detail)"))}</option>
                <option value="up_anime_6b" ${u.model === "up_anime_6b" ? "selected" : ""}>${esc(tOr("up.m.up_anime_6b", "Anime 6B (illustration)"))}</option>
              </select>
            </div>
            <div ${f?.kind === "image" ? "hidden" : ""}>
              <label class="field-label" for="up-spd">${esc(tOr("up.speed", "Speed / quality"))}</label>
              <select id="up-spd" title="${esc(t("up.h.speed"))}" class="line-select" style="width:100%">
                <option value="quality" ${(u.speed || "quality") === "quality" ? "selected" : ""}>${esc(tOr("up.sp.quality", "Best quality (Lanczos + medium)"))}</option>
                <option value="fast" ${u.speed === "fast" ? "selected" : ""}>${esc(tOr("up.sp.fast", "Fast"))}</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="up-ifmt">${esc(tOr("up.img_fmt", "Image format"))}</label>
              <select id="up-ifmt" class="line-select" style="width:100%">
                <option value="same" ${(u.imgFmt || "same") === "same" ? "selected" : ""}>${esc(tOr("up.f.same", "Same as input"))}</option>
                <option value="png" ${u.imgFmt === "png" ? "selected" : ""}>PNG</option>
                <option value="jpg" ${u.imgFmt === "jpg" ? "selected" : ""}>JPG</option>
                <option value="webp" ${u.imgFmt === "webp" ? "selected" : ""}>WebP</option>
                <option value="avif" ${u.imgFmt === "avif" ? "selected" : ""}>AVIF</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="up-vc">${esc(tOr("up.vcodec", "Video codec"))}</label>
              <select id="up-vc" class="line-select" style="width:100%">
                <option value="h264" ${(u.vcodec || "h264") === "h264" ? "selected" : ""}>H.264 (MP4)</option>
                <option value="hevc" ${u.vcodec === "hevc" ? "selected" : ""}>H.265 / HEVC (MP4)</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="up-dev">${esc(tOr("sub.device", "Device"))}</label>
              <select id="up-dev" class="line-select" style="width:100%">
                <option value="auto" ${(u.device || "auto") === "auto" ? "selected" : ""}>${esc(tOr("sub.dev.auto", "Automatic (GPU DirectML)"))}</option>
                <option value="cpu" ${u.device === "cpu" ? "selected" : ""}>${esc(tOr("sub.dev.cpu", "CPU only"))}</option>
              </select>
            </div>
          </div>

          <div class="lut-sliders" style="margin-bottom:14px">
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:0.8741rem">${esc(tOr("up.denoise", "Denoise strength (wdn blend)"))}</span>
                <span class="mono" id="up-dnv" style="font-size:0.8296rem">${u.denoise ?? 50}%</span>
              </div>
              <input type="range" id="up-dn" ${effModel === "up_general" ? "" : "disabled"} class="range-slider" aria-label="${esc(tOr("up.denoise", "Denoise strength"))}" min="0" max="100" value="${u.denoise ?? 50}" style="width:100%" />
            </div>
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:0.8741rem">${esc(tOr("up.grain", "Film grain"))}</span>
                <span class="mono" id="up-grv" style="font-size:0.8296rem">${u.grain ?? 0}</span>
              </div>
              <input type="range" id="up-gr" class="range-slider" aria-label="${esc(tOr("up.grain", "Film grain"))}" min="0" max="15" value="${u.grain ?? 0}" style="width:100%" />
            </div>
          </div>
          ${modelListHtml("upscale")}`,
          Boolean(u.advOpen)
        )}

        ${modelNote ? `<p class="muted-text" style="margin:14px 0 0;font-size:0.8889rem">${esc(modelNote)}</p>` : ""}
      </div>

      ${f ? `
        <div class="card" id="up-pv-card">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:12px">
            <div>
              <span class="field-label" style="margin:0">${esc(tOr("common.preview", "Preview"))}</span>
              <span class="muted-text" style="display:block;font-size:0.82rem;margin-top:2px;opacity:0.75">${esc(tOr("up.preview_hint", "Scroll to zoom (1×–8×), double-click to fit"))}</span>
            </div>
            <div class="row-inline" style="gap:10px">
              ${f.kind === "video" && f.duration > 0 ? `<span class="muted-text mono" id="up-pv-ts" style="font-size:0.82rem">${esc(fmtDur(u.pvTime || 0))} / ${esc(fmtDur(f.duration))}</span>` : ""}
              <button type="button" class="btn-outline" id="up-pv-btn" ${u.pvBusy || slot.running ? "disabled" : ""}>${iconSpan("scan-eye", "sm")}<span>${esc(u.pvBusy ? tOr("compare.rendering", "Rendering…") : tOr("common.preview", "Preview"))}</span></button>
            </div>
          </div>
          ${compareViewHtml("up-cmp", {
            beforeUrl: upBeforeSrc,
            afterUrl: u.pvAfter || "",
            height: 360,
            busy: Boolean(u.pvBusy),
            emptyText: tOr("up.pv_empty", "Click Preview to run AI upscale on this frame"),
          })}
          ${f.kind === "video" && f.duration > 0.2 ? `
            <div class="scrubber-strip" id="up-scrub" title="${esc(tOr("up.scrub_tip", "Click or drag to pick a video frame"))}">
              ${(u.pvStrip || []).map((url) => `<img src="${esc(url)}" alt="" />`).join("")}
              <div class="scrubber-head" id="up-scrub-head" style="left:${((Math.min(u.pvTime || 0, f.duration) / f.duration) * 100).toFixed(2)}%"></div>
            </div>` : ""}
        </div>` : ""}

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="up-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("up.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-upscale">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("upscale")}
    </div>
  `;

  const dropEl = document.getElementById("up-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS], ["video", "image"]);
    if (info) { loadFileIntoAi("upscale", info); logFileLoaded("upscale", info); sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("upscale", "up-clr", u, () => { u.file = null; u.pvBefore = ""; u.pvAfter = ""; u.pvStrip = []; u.pvPath = ""; });
  if (f) {
    const cmp = bindCompareView(ws, "up-cmp");
    if (f.kind === "video" && u.pvPath !== f.path) {
      u.pvPath = f.path;
      const grabT = u.pvTime || (f.duration > 0 ? f.duration * 0.1 : 0);
      invoke("cmd_grab_frame", { path: f.path, timeSec: grabT, maxW: 960 }).then((url) => {
        if (u.file?.path === f.path && url) { u.pvBefore = url; if (state.activePage === "upscale") hooks.renderPage(); }
      }).catch(() => {});
      if (f.duration > 0.2) {
        invoke("cmd_grab_filmstrip", { path: f.path, count: 12, thumbW: 112 }).then((arr) => {
          if (u.file?.path === f.path && Array.isArray(arr) && arr.length) { u.pvStrip = arr; if (state.activePage === "upscale") hooks.renderPage(); }
        }).catch(() => {});
      }
    }
    const scrub = document.getElementById("up-scrub");
    if (scrub && f.kind === "video" && f.duration > 0.2) {
      const seekAt = (clientX, fetchFrame) => {
        const r = scrub.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
        u.pvTime = Number((frac * f.duration).toFixed(2));
        const hd = document.getElementById("up-scrub-head");
        if (hd) hd.style.left = `${(frac * 100).toFixed(2)}%`;
        const tsEl = document.getElementById("up-pv-ts");
        if (tsEl) tsEl.textContent = `${fmtDur(u.pvTime)} / ${fmtDur(f.duration)}`;
        if (fetchFrame) {
          invoke("cmd_grab_frame", { path: f.path, timeSec: u.pvTime, maxW: 960 }).then((url) => {
            if (u.file?.path === f.path && url) { u.pvBefore = url; u.pvAfter = ""; if (state.activePage === "upscale") hooks.renderPage(); }
          }).catch(() => {});
        }
      };
      let dragging = false;
      scrub.addEventListener("pointerdown", (e) => { dragging = true; scrub.setPointerCapture?.(e.pointerId); seekAt(e.clientX, false); });
      scrub.addEventListener("pointermove", (e) => { if (dragging) seekAt(e.clientX, false); });
      scrub.addEventListener("pointerup", (e) => { if (dragging) { dragging = false; seekAt(e.clientX, true); } });
    }
    document.getElementById("up-pv-btn")?.addEventListener("click", async () => {
      if (u.pvBusy || !u.file) return;
      const denoiseArg = u.denoiseCustom ? (u.denoise / 100) : null;
      if (!(await ensureDepsOrPrompt({
        tool: "upscale",
        is_video: u.file.kind === "video",
        is_image: u.file.kind !== "video",
        model: effModel,
        preset: u.look,
        denoise: denoiseArg,
      }))) return;
      const previewKey = () => [u.file?.path, u.pvTime, u.size, u.look, u.model, u.speed, u.grain, u.denoise].join("|");
      const requested = previewKey();
      u.pvBusy = true;
      cmp?.setBusy(true, tOr("compare.rendering", "Rendering preview…"));
      const btn = document.getElementById("up-pv-btn");
      if (btn) btn.disabled = true;
      sounds.click();
      try {
        const res = await invoke("cmd_preview_onnx", {
          timeSec: u.pvTime || 0,
          req: {
            job_id: "pv", tool: "upscale", path: u.file.path, ...request, preset: u.look,
            denoise: denoiseArg,
            grain: u.grainCustom ? u.grain : null,
            out_fmt: "png", vcodec: "h264", speed: u.speed || "quality", device: u.device || "auto",
          },
        });
        if (res?.after_url && requested === previewKey()) {
          u.pvBefore = res.before_url || u.pvBefore;
          u.pvAfter = res.after_url;
        }
      } catch (err) {
        showToast(String(err));
      } finally {
        u.pvBusy = false;
        if (state.activePage === "upscale") hooks.renderPage();
      }
    });
  }
  const lookDefaults = { natural: [50, 0], cinematic: [70, 5], anime: [100, 0], grain: [0, 7], detail: [60, 0] };
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { u.advOpen = e.target.open; });
  ws.querySelectorAll("[data-ul]").forEach((b) => {
    b.addEventListener("click", () => {
      u.pvAfter = "";
      u.look = b.dataset.ul;
      const [dd, dg] = lookDefaults[u.look] || [50, 0];
      if (!u.denoiseCustom) u.denoise = dd;
      if (!u.grainCustom) u.grain = dg;
      sounds.click();
      hooks.renderPage();
    });
  });
  ws.querySelectorAll("[data-us]").forEach((b) => {
    b.addEventListener("click", () => {
      u.pvAfter = "";
      u.size = b.dataset.us;
      u.scale = upscalePlan(u).request.scale;
      sounds.click();
      hooks.renderPage();
    });
  });
  document.getElementById("up-m")?.addEventListener("change", (e) => { u.model = e.target.value; u.pvAfter = ""; hooks.renderPage(); });
  document.getElementById("up-spd")?.addEventListener("change", (e) => { u.speed = e.target.value; u.pvAfter = ""; hooks.renderPage(); });
  document.getElementById("up-ifmt")?.addEventListener("change", (e) => { u.imgFmt = e.target.value; });
  document.getElementById("up-vc")?.addEventListener("change", (e) => { u.vcodec = e.target.value; });
  document.getElementById("up-dev")?.addEventListener("change", (e) => { u.device = e.target.value; });
  document.getElementById("up-dn")?.addEventListener("input", (e) => {
    u.denoise = Number(e.target.value); u.denoiseCustom = true;
    const el = document.getElementById("up-dnv"); if (el) el.textContent = `${u.denoise}%`;
  });
  document.getElementById("up-dn")?.addEventListener("change", () => { u.pvAfter = ""; hooks.renderPage(); });
  document.getElementById("up-gr")?.addEventListener("input", (e) => {
    u.grain = Number(e.target.value); u.grainCustom = true;
    const el = document.getElementById("up-grv"); if (el) el.textContent = String(u.grain);
  });
  document.getElementById("up-go").addEventListener("click", async () => {
    if (!u.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const denoiseArg = u.denoiseCustom ? (u.denoise / 100) : null;
    if (!(await ensureDepsOrPrompt({
      tool: "upscale",
      is_video: u.file.kind === "video",
      is_image: u.file.kind !== "video",
      model: effModel,
      preset: u.look,
      denoise: denoiseArg,
    }))) return;
    executeToolJob("upscale", u.file.name, "start_onnx_task", (jid) => ({
      req: {
        job_id: jid, tool: "upscale", path: u.file.path, ...request, preset: u.look,
        denoise: u.denoiseCustom ? (u.denoise / 100) : null,
        grain: u.grainCustom ? u.grain : null,
        out_fmt: u.imgFmt || "same",
        vcodec: u.vcodec || "h264",
        speed: u.speed || "quality",
        device: u.device || "auto",
      },
    }));
  });

  bindPresetMenu(ws, "upscale", () => ({ look: u.look, size: u.size, model: u.model, scale: u.scale, speed: u.speed }), (x) => Object.assign(u, x, { pvAfter: "" }));
  bindModelActions(ws);
  bindJobFooter(ws, "upscale");
}

/* =========================================================================
   3. AI SUBTITLES (`11_subtitles.png`)
   ========================================================================= */
export function renderSubtitles(ws) {
  const s = aiState().subtitles;
  const inv = aiState().inv;
  const slot = state.jobs.subtitles;
  const f = s.file;
  const sizeLabels = {
    whisper_base: "141.1 MB",
    whisper_small: "181.3 MB",
    whisper_medium: "514.2 MB",
    whisper_turbo: "547.4 MB",
  };
  const langs = [
    ["auto", tOr("sub.lang_auto", "Detect automatically")],
    ["tr", "Türkçe"], ["en", "English"], ["de", "Deutsch"], ["es", "Español"],
    ["fr", "Français"], ["ru", "Русский"], ["ar", "العربية"], ["ja", "日本語"],
    ["ko", "한국어"], ["zh", "中文"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("subtitles", { presets: true })}

      ${dropZoneHtml({ id: "sub-drop", demo: "subtitles", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "sub-clr", slot.running) : ""}

      <div class="card">
        <div class="sub-engine-bar">
          <div>
            <span class="field-label" style="margin-bottom:4px">${esc(tOr("sub.engine", "Speech engine"))}</span>
            <span class="muted-text" style="font-size:0.9037rem">${
              s.useGpu && inv?.whisper_needs_cublas
                ? esc(t("sub.cuda_missing"))
                : s.useGpu && inv?.whisper_cuda
                  ? esc(t("sub.eng_cuda"))
                : inv?.whisper_cpu
                  ? esc(tOr("sub.eng_cpu", "whisper.cpp ready (CPU)."))
                  : esc(t("dep.note_ask", { size: "~4.2 MB" }))
            }</span>
          </div>
          ${
            s.useGpu && !inv?.whisper_cuda
              ? `<button type="button" class="btn-ghost" id="sub-dl-cuda" style="font-size:0.86rem">${iconSpan("download", "xs")}<span>${esc(t(inv?.whisper_needs_cublas ? "sub.cuda_repair" : "sub.cuda_add"))}</span></button>`
              : ""
          }
        </div>

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="sub-m">${esc(tOr("sub.model", "Model"))}</label>
            <select id="sub-m" class="line-select" style="width:100%">
              <option value="whisper_base" ${s.model === "whisper_base" ? "selected" : ""}>${esc(tOr("sub.m.base", "Fast ({size})", { size: "141.1 MB" }))}</option>
              <option value="whisper_small" ${s.model === "whisper_small" ? "selected" : ""}>${esc(tOr("sub.m.small", "Balanced ({size})", { size: "181.3 MB" }))}</option>
              <option value="whisper_medium" ${s.model === "whisper_medium" ? "selected" : ""}>${esc(tOr("sub.m.medium", "Accurate ({size})", { size: "514.2 MB" }))}</option>
              <option value="whisper_turbo" ${s.model === "whisper_turbo" ? "selected" : ""}>${esc(tOr("sub.m.turbo", "Large-v3 Turbo ({size})", { size: "547.4 MB" }))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-l">${esc(tOr("sub.lang", "Spoken language"))}</label>
            <select id="sub-l" class="line-select" style="width:100%">
              ${langs.map(([k, lbl]) => `<option value="${k}" ${s.lang === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div style="${s.outMode === "shorts" ? "opacity:0.45" : ""}">
            <label class="field-label" for="sub-len">${esc(tOr("sub.length", "Subtitle length"))}</label>
            <select id="sub-len" class="line-select" style="width:100%" ${s.outMode === "shorts" ? "disabled" : ""}>
              <option value="natural" ${s.subLen === "natural" ? "selected" : ""}>${esc(tOr("sub.len.natural", "Natural sentences"))}</option>
              <option value="short" ${s.subLen === "short" ? "selected" : ""}>${esc(tOr("sub.len.short", "Short (Reels / Shorts)"))}</option>
              <option value="word" ${s.subLen === "word" ? "selected" : ""}>${esc(tOr("sub.len.words", "Word by word"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-out">${esc(tOr("sub.embed", "Add to video"))}</label>
            <select id="sub-out" class="line-select" style="width:100%">
              <option value="srt" ${s.outMode === "srt" ? "selected" : ""}>${esc(tOr("sub.embed.none", "Subtitle file only (SRT)"))}</option>
              <option value="soft" ${s.outMode === "soft" ? "selected" : ""}>${esc(tOr("sub.embed.soft", "Embed soft subtitle track (MKV)"))}</option>
              <option value="burn" ${s.outMode === "burn" ? "selected" : ""}>${esc(tOr("sub.embed.burn", "Burn into video (MP4)"))}</option>
              <option value="shorts" ${s.outMode === "shorts" ? "selected" : ""}>${esc(tOr("sub.embed.shorts", "Burned in, Shorts style (animated)"))}</option>
              <option value="vtt" ${s.outMode === "vtt" ? "selected" : ""}>WebVTT file (VTT)</option>
              <option value="txt" ${s.outMode === "txt" ? "selected" : ""}>Plain transcript (TXT)</option>
            </select>
          </div>
          ${f?.audio_tracks?.length > 1 ? `
            <div>
              <label class="field-label" for="sub-trk">${esc(tOr("sub.track", "Audio track"))}</label>
              <select id="sub-trk" class="line-select" style="width:100%">
                ${f.audio_tracks.map((tr) => `<option value="${tr.index}" ${s.audioTrack === tr.index ? "selected" : ""}>${tr.index + 1}. ${(tr.lang || "und").toUpperCase()} · ${(tr.codec || "?").toUpperCase()}${tr.title ? ` · ${esc(tr.title)}` : ""}</option>`).join("")}
              </select>
            </div>` : ""}
        </div>

        <p class="muted-text" style="margin:16px 0 12px;font-size:0.8889rem">${esc(t("dep.note_ask", { size: sizeLabels[s.model] || "181.3 MB" }))}</p>

        ${toggleRowHtml("sub-tr", tOr("sub.translate", "Translate to English"), s.translate)}

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `<div class="v3-toggle-stack" style="margin-bottom:14px">
             ${toggleRowHtml("sub-vad", tOr("sub.vad", "Filter silence / noise (VAD)"), Boolean(s.vad))}
             ${toggleRowHtml("sub-vtt", tOr("sub.fmt.vtt", "Also save WebVTT (.vtt)"), Boolean(s.alsoVtt))}
             ${toggleRowHtml("sub-txt", tOr("sub.fmt.txt", "Also save plain text (.txt)"), Boolean(s.alsoTxt))}
           </div>
           <div class="form-grid-2" style="margin-bottom:14px">
             <div>
               <label class="field-label" for="sub-dev">${esc(tOr("sub.device", "Device"))}</label>
               <select id="sub-dev" class="line-select" style="width:100%">
                 <option value="auto" ${s.useGpu ? "selected" : ""}>${esc(tOr("sub.dev.auto", "Automatic (CUDA GPU if ready)"))}</option>
                 <option value="cpu" ${!s.useGpu ? "selected" : ""}>${esc(tOr("sub.dev.cpu", "CPU only"))}</option>
               </select>
             </div>
             <div>
               <label class="field-label" for="sub-pr">${esc(tOr("sub.prompt", "Custom prompt / names"))}</label>
               <input type="text" id="sub-pr" class="line-input" value="${esc(s.prompt || "")}" placeholder="${esc(tOr("sub.prompt_ph", "Brand names, jargon, speaker hints…"))}" style="width:100%" />
             </div>
           </div>
           ${modelListHtml("subtitles")}`,
          Boolean(s.advOpen)
        )}
      </div>

      ${s.outMode === "shorts" ? (() => {
        ensureCapFonts();
        const cap = s.cap || (s.cap = { ...CAP_DEFAULT });
        const anims = [
          ["pop", tOr("cap.anim.pop", "Pop")],
          ["bounce", tOr("cap.anim.bounce", "Bounce")],
          ["karaoke", tOr("cap.anim.karaoke", "Karaoke")],
          ["typewriter", tOr("cap.anim.typewriter", "Typewriter")],
          ["slide", tOr("cap.anim.slide", "Slide in")],
          ["none", tOr("cap.anim.none", "Static")],
        ];
        const outlines = [
          ["none", tOr("cap.outline.none", "None")],
          ["thin", tOr("cap.outline.thin", "Thin")],
          ["thick", tOr("cap.outline.thick", "Thick")],
          ["box", tOr("cap.outline.box", "Box")],
        ];
        const flist = cachedCapFonts || ["Montserrat Black", "Montserrat ExtraBold", "Montserrat Bold", "Amara Display Bold"];
        return `
        <div class="card adv-panel-enter" id="sub-cap-card">
          <h2 class="section-title">${esc(tOr("cap.title", "Shorts caption style"))}</h2>
          <div class="cap-layout">
            <div>
              <span class="field-label">${esc(tOr("cap.anim", "Animation"))}</span>
              <div class="segmented" data-seg-key="cap-anim" style="margin-bottom:16px">
                ${anims.map(([k, lbl]) => `<button type="button" class="seg-btn" data-canim="${k}" aria-pressed="${cap.anim === k}">${esc(lbl)}</button>`).join("")}
              </div>

              <div class="form-grid-2" style="margin-bottom:16px">
                <div>
                  <label class="field-label" for="cap-font">${esc(tOr("cap.font", "Font"))}</label>
                  <select id="cap-font" class="line-select" style="width:100%">
                    ${flist.map((fn) => `<option value="${esc(fn)}" ${cap.font === fn ? "selected" : ""}>${esc(fn)}</option>`).join("")}
                  </select>
                </div>
                <div>
                  <span class="field-label">${esc(tOr("cap.words", "Words per line"))}</span>
                  <div class="segmented compact-gap" data-seg-key="cap-words" style="margin-bottom:0">
                    ${[1, 2, 3, 4].map((n) => `<button type="button" class="seg-btn" data-cw="${n}" aria-pressed="${Number(cap.words) === n}">${n}</button>`).join("")}
                  </div>
                </div>
              </div>

              <div class="form-grid-2" style="margin-bottom:16px">
                <div>
                  <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                    <span class="field-label" style="margin:0">${esc(tOr("cap.size", "Text size"))}</span>
                    <span class="mono muted-text" id="cap-szv" style="font-size:0.84rem">${cap.size}%</span>
                  </div>
                  <input type="range" id="cap-size" class="range-slider" aria-label="${esc(tOr("cap.size", "Text size"))}" min="5" max="16" value="${cap.size}" style="width:100%" />
                </div>
                <div>
                  <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                    <span class="field-label" style="margin:0">${esc(tOr("cap.pos", "Vertical position"))}</span>
                    <span class="mono muted-text" id="cap-posv" style="font-size:0.84rem">${cap.pos}%</span>
                  </div>
                  <input type="range" id="cap-pos" class="range-slider" aria-label="${esc(tOr("cap.pos", "Vertical position"))}" min="10" max="90" value="${cap.pos}" style="width:100%" />
                </div>
              </div>

              <span class="field-label">${esc(tOr("cap.outline", "Outline"))}</span>
              <div class="segmented" data-seg-key="cap-out" style="margin-bottom:16px">
                ${outlines.map(([k, lbl]) => `<button type="button" class="seg-btn" data-cout="${k}" aria-pressed="${cap.outline === k}">${esc(lbl)}</button>`).join("")}
              </div>

              <div class="form-grid-2" style="margin-bottom:16px">
                <div>
                  <span class="field-label">${esc(tOr("cap.color", "Text color"))}</span>
                  <div class="swatch-row">
                    ${CAP_COLORS.map((hex) => `<button type="button" class="swatch-btn" data-ccol="${hex}" aria-pressed="${cap.color.toUpperCase() === hex}" aria-label="${hex}" style="background:${hex}" title="${hex}"></button>`).join("")}
                  </div>
                </div>
                <div>
                  <span class="field-label">${esc(tOr("cap.accent", "Spoken word highlight"))}</span>
                  <div class="swatch-row">
                    ${CAP_COLORS.map((hex) => `<button type="button" class="swatch-btn" data-cacc="${hex}" aria-pressed="${cap.accent.toUpperCase() === hex}" aria-label="${hex}" style="background:${hex}" title="${hex}"></button>`).join("")}
                  </div>
                </div>
              </div>

              <div class="row-inline" style="gap:24px;flex-wrap:wrap">
                ${toggleRowHtml("cap-shadow", tOr("cap.shadow", "Drop shadow"), cap.shadow !== false)}
                ${toggleRowHtml("cap-upper", tOr("cap.upper", "UPPERCASE"), cap.upper !== false)}
              </div>
            </div>

            <div>
              <span class="field-label">${esc(tOr("common.preview", "Preview"))}</span>
              <div class="cap-preview-box" id="cap-pv-box">
                ${s.capPvUrl ? `<img id="cap-pv-img" src="${esc(s.capPvUrl)}" alt="Shorts caption preview" />` : `<span class="muted-text" id="cap-pv-ph" style="font-size:0.82rem;opacity:0.7">${esc(tOr("compare.rendering", "Rendering preview…"))}</span>`}
              </div>
            </div>
          </div>
        </div>`;
      })() : ""}

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="sub-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("sub.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-subtitles">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("subtitles")}
    </div>
  `;

  const dropEl = document.getElementById("sub-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS], ["video", "audio"]);
    if (info) { s.file = info; s.capPvKey = ""; logFileLoaded("subtitles", info); sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("subtitles", "sub-clr", s, () => { s.file = null; s.capPvKey = ""; });
  document.getElementById("sub-m").addEventListener("change", (e) => { s.model = e.target.value; hooks.renderPage(); });
  document.getElementById("sub-l").addEventListener("change", (e) => { s.lang = e.target.value; });
  document.getElementById("sub-len").addEventListener("change", (e) => { s.subLen = e.target.value; });
  document.getElementById("sub-out").addEventListener("change", (e) => { s.outMode = e.target.value; hooks.renderPage(); });

  const scheduleCapPreview = (immediate = false) => {
    if (s.outMode !== "shorts") return;
    const cap = s.cap || (s.cap = { ...CAP_DEFAULT });
    const langCode = s.lang === "auto" ? (state.settings.language || "en") : s.lang;
    const sample = tOr("cap.sample", langCode === "tr" ? "Bu gerçekten harika görünüyor!" : "This looks really amazing!");
    const key = JSON.stringify([s.file?.path || "", cap, langCode, sample]);
    if (!immediate && s.capPvKey === key && s.capPvUrl) return;
    clearTimeout(capPvTimer);
    capPvTimer = setTimeout(async () => {
      const seq = ++capPvSeq;
      try {
        const url = await invoke("cmd_preview_caption", {
          videoPath: s.file?.kind === "video" ? s.file.path : null,
          style: cap,
          sampleText: sample,
          lang: langCode,
        });
        if (seq !== capPvSeq) return;
        s.capPvUrl = url;
        s.capPvKey = key;
        const box = document.getElementById("cap-pv-box");
        if (box && url) {
          box.innerHTML = `<img id="cap-pv-img" src="${esc(url)}" alt="Shorts caption preview" />`;
        }
      } catch {}
    }, immediate ? 40 : 280);
  };

  if (s.outMode === "shorts") {
    const cap = s.cap || (s.cap = { ...CAP_DEFAULT });
    ws.querySelectorAll("[data-canim]").forEach((b) => b.addEventListener("click", () => { cap.anim = b.dataset.canim; sounds.click(); hooks.renderPage(); }));
    ws.querySelectorAll("[data-cw]").forEach((b) => b.addEventListener("click", () => { cap.words = Number(b.dataset.cw); sounds.click(); hooks.renderPage(); }));
    ws.querySelectorAll("[data-cout]").forEach((b) => b.addEventListener("click", () => { cap.outline = b.dataset.cout; sounds.click(); hooks.renderPage(); }));
    ws.querySelectorAll("[data-ccol]").forEach((b) => b.addEventListener("click", () => { cap.color = b.dataset.ccol; sounds.click(); hooks.renderPage(); }));
    ws.querySelectorAll("[data-cacc]").forEach((b) => b.addEventListener("click", () => { cap.accent = b.dataset.cacc; sounds.click(); hooks.renderPage(); }));
    document.getElementById("cap-font")?.addEventListener("change", (e) => { cap.font = e.target.value; scheduleCapPreview(true); });
    document.getElementById("cap-size")?.addEventListener("input", (e) => {
      cap.size = Number(e.target.value);
      const el = document.getElementById("cap-szv"); if (el) el.textContent = `${cap.size}%`;
      scheduleCapPreview(false);
    });
    document.getElementById("cap-pos")?.addEventListener("input", (e) => {
      cap.pos = Number(e.target.value);
      const el = document.getElementById("cap-posv"); if (el) el.textContent = `${cap.pos}%`;
      scheduleCapPreview(false);
    });
    document.getElementById("cap-shadow")?.addEventListener("click", () => { cap.shadow = cap.shadow === false; sounds.toggle(cap.shadow); hooks.renderPage(); });
    document.getElementById("cap-upper")?.addEventListener("click", () => { cap.upper = cap.upper === false; sounds.toggle(cap.upper); hooks.renderPage(); });
    scheduleCapPreview(false);
  }
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { s.advOpen = e.target.open; });
  document.getElementById("sub-trk")?.addEventListener("change", (e) => { s.audioTrack = Number(e.target.value) || 0; });
  document.getElementById("sub-tr").addEventListener("click", () => { s.translate = !s.translate; sounds.toggle(s.translate); hooks.renderPage(); });
  document.getElementById("sub-vad")?.addEventListener("click", () => { s.vad = !s.vad; s.advOpen = true; sounds.toggle(s.vad); hooks.renderPage(); });
  document.getElementById("sub-vtt")?.addEventListener("click", () => { s.alsoVtt = !s.alsoVtt; s.advOpen = true; sounds.toggle(s.alsoVtt); hooks.renderPage(); });
  document.getElementById("sub-txt")?.addEventListener("click", () => { s.alsoTxt = !s.alsoTxt; s.advOpen = true; sounds.toggle(s.alsoTxt); hooks.renderPage(); });
  document.getElementById("sub-dev")?.addEventListener("change", (e) => { s.useGpu = e.target.value !== "cpu"; hooks.renderPage(); });
  document.getElementById("sub-pr")?.addEventListener("input", (e) => { s.prompt = e.target.value; });

  document.getElementById("sub-dl-cuda")?.addEventListener("click", async () => {
    const ok = await ensureDepsOrPrompt({ tool: "whisper_cuda" }, { toastIfReady: true });
    if (ok) await refreshAiInventory(true);
  });

  document.getElementById("sub-go").addEventListener("click", async () => {
    if (!s.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "subtitles", model: s.model, use_gpu: s.useGpu }))) return;
    executeToolJob("subtitles", s.file.name, "start_subtitles", (jid) => ({
      req: {
        job_id: jid, path: s.file.path, model_id: s.model, language: s.lang, output_mode: s.outMode,
        translate: s.translate, use_gpu: s.useGpu,
        sub_length: s.subLen, also_vtt: Boolean(s.alsoVtt), also_txt: Boolean(s.alsoTxt),
        vad: Boolean(s.vad), prompt: (s.prompt || "").trim(), audio_track: s.audioTrack || 0,
        caption_style: s.outMode === "shorts" ? (s.cap || { ...CAP_DEFAULT }) : null,
      },
    }));
  });

  bindPresetMenu(ws, "subtitles", () => ({ model: s.model, lang: s.lang, outMode: s.outMode, translate: s.translate, useGpu: s.useGpu }), (x) => Object.assign(s, x));
  bindModelActions(ws);
  bindJobFooter(ws, "subtitles");
}

/* =========================================================================
   4. VOCAL SPLITTER (`13_vocals.png`)
   ========================================================================= */
export function renderVocals(ws) {
  const v = aiState().vocals;
  const slot = state.jobs.vocals;
  const f = v.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("vocals", { presets: true })}

      ${dropZoneHtml({ id: "vc-drop", demo: "vocals", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "vc-clr", slot.running) : ""}
      ${audioCardSlotHtml("vc-wf", Boolean(f))}

      <div class="card">
        <div class="form-grid-2" style="margin-bottom:18px">
          <div>
            <label class="field-label" for="vc-s">${esc(tOr("voc.mode", "Split into"))}</label>
            <select id="vc-s" class="line-select" style="width:100%">
              <option value="2" ${v.stems === "2" ? "selected" : ""}>${esc(tOr("voc.mode.two", "Vocals + music"))}</option>
              <option value="4" ${v.stems === "4" ? "selected" : ""}>${esc(tOr("voc.mode.four", "4 stems (Vocals, Drums, Bass, Other)"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-m">${esc(tOr("voc.model", "AI model"))}</label>
            <select id="vc-m" class="line-select" style="width:100%">
              <option value="vocals" ${v.aiModel === "vocals" ? "selected" : ""}>${esc(tOr("voc.m.vocals", "Vocal-focused (recommended)"))}</option>
              <option value="instrumental" ${v.aiModel === "instrumental" ? "selected" : ""}>${esc(tOr("voc.m.instrumental", "Instrumental HQ"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-w">${esc(tOr("voc.stems", "Save"))}</label>
            <select id="vc-w" class="line-select" style="width:100%">
              <option value="both" ${v.saveWhich === "both" ? "selected" : ""}>${esc(tOr("voc.s.both", "Vocals + music"))}</option>
              <option value="vocals" ${v.saveWhich === "vocals" ? "selected" : ""}>${esc(tOr("voc.s.vocals", "Vocals only"))}</option>
              <option value="music" ${v.saveWhich === "music" ? "selected" : ""}>${esc(tOr("voc.s.instrumental", "Instrumental only"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-f">${esc(tOr("voc.fmt", "Format"))}</label>
            <select id="vc-f" class="line-select" style="width:100%">
              <option value="wav" ${v.format === "wav" ? "selected" : ""}>WAV</option>
              <option value="flac" ${v.format === "flac" ? "selected" : ""}>FLAC</option>
              <option value="mp3" ${v.format === "mp3" ? "selected" : ""}>MP3 (320k)</option>
            </select>
          </div>
        </div>

        ${toggleRowHtml("vc-best", tOr("voc.best", "Best quality"), v.best)}
        ${f?.has_video ? `<div style="margin-top:8px">${toggleRowHtml("vc-kar", tOr("voc.karaoke", "Also export karaoke video (original video + instrumental)"), Boolean(v.karaoke))}</div>` : ""}
        <p class="muted-text" style="margin:8px 0 4px;font-size:0.8889rem">${esc(tOr("voc.best_hint", "Cleaner split with less background hiss. A little slower on a graphics card, about twice as long on the CPU."))}</p>
        <p class="muted-text" style="margin:0;font-size:0.8889rem">${esc(t("dep.note_ask", { size: v.stems === "4" ? "120.3 MB" : "63.7 MB" }))}</p>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `<div style="max-width:300px;margin-bottom:14px">
             <label class="field-label" for="vc-dev">${esc(tOr("sub.device", "Device"))}</label>
             <select id="vc-dev" class="line-select" style="width:100%">
               <option value="auto" ${(v.device || "auto") === "auto" ? "selected" : ""}>${esc(tOr("sub.dev.auto", "Automatic (GPU DirectML)"))}</option>
               <option value="cpu" ${v.device === "cpu" ? "selected" : ""}>${esc(tOr("sub.dev.cpu", "CPU only"))}</option>
             </select>
           </div>
           ${modelListHtml("vocals")}`,
          Boolean(v.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="vc-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("voc.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vocals">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("vocals")}
    </div>
  `;

  const dropEl = document.getElementById("vc-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS], ["video", "audio"]);
    if (info) { v.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("vocals", "vc-clr", v, () => { v.file = null; });
  document.getElementById("vc-s").addEventListener("change", (e) => { v.stems = e.target.value; });
  document.getElementById("vc-m").addEventListener("change", (e) => { v.aiModel = e.target.value; });
  document.getElementById("vc-w").addEventListener("change", (e) => { v.saveWhich = e.target.value; });
  document.getElementById("vc-f").addEventListener("change", (e) => { v.format = e.target.value; });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { v.advOpen = e.target.open; });
  document.getElementById("vc-best").addEventListener("click", () => { v.best = !v.best; sounds.toggle(v.best); hooks.renderPage(); });
  document.getElementById("vc-kar")?.addEventListener("click", () => { v.karaoke = !v.karaoke; sounds.toggle(v.karaoke); hooks.renderPage(); });
  document.getElementById("vc-dev")?.addEventListener("change", (e) => { v.device = e.target.value; });
  document.getElementById("vc-go").addEventListener("click", async () => {
    if (!v.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "vocals", stems: v.stems, model: v.aiModel }))) return;
    executeToolJob("vocals", v.file.name, "start_onnx_task", (jid) => ({
      req: {
        job_id: jid,
        tool: "vocals",
        path: v.file.path,
        model: v.aiModel,
        stems: v.stems,
        save_which: v.saveWhich,
        format: v.format,
        best_quality: Boolean(v.best),
        karaoke: Boolean(v.karaoke),
        device: v.device || "auto",
      },
    }));
  });

  if (f) mountAudioCard("vc-wf", f);
  bindPresetMenu(ws, "vocals", () => ({ stems: v.stems, aiModel: v.aiModel, saveWhich: v.saveWhich, format: v.format, best: v.best }), (x) => Object.assign(v, x));
  bindModelActions(ws);
  bindJobFooter(ws, "vocals");
}

/* =========================================================================
   5. AI VOICE ENHANCE (`14_enhance.png`)
   ========================================================================= */
export function renderEnhance(ws) {
  const e = aiState().enhance;
  const slot = state.jobs.enhance;
  const f = e.file;
  const cleanModes = [
    ["denoise", tOr("enh.m.denoise", "Denoise"), tOr("enh.h.denoise", "Removes hum, fan, keyboard and street noise at full 48 kHz bandwidth (DeepFilterNet 3).")],
    ["dereverb", tOr("enh.m.dereverb", "De-reverb"), tOr("enh.h.dereverb", "Reduces hollow room echo while keeping natural vocal tone.")],
    ["both", tOr("enh.m.studio", "Studio (both)"), tOr("enh.h.studio", "Runs 48 kHz noise suppression paired with echo cleanup for studio clarity.")],
  ];
  const curM = cleanModes.find((x) => x[0] === e.cleanMode) || cleanModes[0];
  const strengths = [
    ["light", tOr("enh.s.light", "Light")],
    ["balanced", tOr("enh.s.balanced", "Balanced")],
    ["strong", tOr("enh.s.strong", "Strong")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("enhance")}

      ${dropZoneHtml({ id: "enh-drop", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "enh-clr", slot.running) : ""}
      ${audioCardSlotHtml("enh-wf", Boolean(f))}

      <div class="card">
        <span class="field-label">${esc(tOr("enh.mode", "Cleanup mode"))}</span>
        <div class="segmented" data-seg-key="enh-cm">
          ${cleanModes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-ecm="${k}" aria-pressed="${e.cleanMode === k}">${esc(lbl)}</button>`).join("")}
        </div>
        <p class="muted-text" style="margin:-4px 0 18px;font-size:0.9037rem">${esc(curM[2])}</p>

        <div class="form-grid-2" style="margin-bottom:16px">
          <div>
            <span class="field-label">${esc(tOr("enh.strength", "Noise reduction"))}</span>
            <div class="segmented" data-seg-key="enh-st" style="margin-bottom:0">
              ${strengths.map(([k, lbl]) => `<button type="button" class="seg-btn" data-es="${k}" aria-pressed="${e.strength === k}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <div>
            <label class="field-label" for="enh-fmt">${esc(tOr("voc.fmt", "Format"))}</label>
            <select id="enh-fmt" class="line-select" style="width:100%">
              <option value="wav" ${e.format === "wav" ? "selected" : ""}>WAV</option>
              <option value="flac" ${e.format === "flac" ? "selected" : ""}>FLAC</option>
              <option value="mp3" ${e.format === "mp3" ? "selected" : ""}>MP3 (320k)</option>
            </select>
          </div>
        </div>

        ${toggleRowHtml("enh-norm", tOr("enh.normalize", "Level loudness (podcast / YouTube standard)"), e.normalize)}
        <p class="muted-text" style="margin:10px 0 0;font-size:0.8889rem">${esc(t("dep.note_ask", { size: e.cleanMode === "both" ? "89.4 MB" : e.cleanMode === "dereverb" ? "63.7 MB" : "25.7 MB" }))}</p>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `<div style="max-width:300px;margin-bottom:14px">
             <label class="field-label" for="enh-dev">${esc(tOr("sub.device", "Device (De-reverb ONNX)"))}</label>
             <select id="enh-dev" class="line-select" style="width:100%">
               <option value="auto" ${(e.device || "auto") === "auto" ? "selected" : ""}>${esc(tOr("sub.dev.auto", "Automatic (GPU DirectML)"))}</option>
               <option value="cpu" ${e.device === "cpu" ? "selected" : ""}>${esc(tOr("sub.dev.cpu", "CPU only"))}</option>
             </select>
           </div>
           ${modelListHtml("enhance")}`,
          Boolean(e.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="enh-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("enh.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-enhance">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("enhance")}
    </div>
  `;

  const dropEl = document.getElementById("enh-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS], ["video", "audio"]);
    if (info) { e.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("enhance", "enh-clr", e, () => { e.file = null; });
  ws.querySelectorAll("[data-ecm]").forEach((b) => b.addEventListener("click", () => { e.cleanMode = b.dataset.ecm; sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-es]").forEach((b) => b.addEventListener("click", () => { e.strength = b.dataset.es; sounds.click(); hooks.renderPage(); }));
  document.getElementById("enh-fmt").addEventListener("change", (ev) => { e.format = ev.target.value; });
  document.getElementById("enh-norm").addEventListener("click", () => { e.normalize = !e.normalize; sounds.toggle(e.normalize); hooks.renderPage(); });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (ev) => { e.advOpen = ev.target.open; });
  document.getElementById("enh-dev")?.addEventListener("change", (ev) => { e.device = ev.target.value; });
  document.getElementById("enh-go").addEventListener("click", async () => {
    if (!e.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "enhance", clean_mode: e.cleanMode }))) return;
    executeToolJob("enhance", e.file.name, "start_enhance", (jid) => ({
      req: { job_id: jid, path: e.file.path, mode: e.cleanMode, strength: e.strength, format: e.format, normalize: e.normalize, device: e.device || "auto" },
    }));
  });

  if (f) mountAudioCard("enh-wf", f);
  bindModelActions(ws);
  bindJobFooter(ws, "enhance");
}

/* =========================================================================
   6. BACKGROUND REMOVER (`16_bgremove.png`)
   ========================================================================= */
export function renderBgRemove(ws) {
  const b = aiState().bgremove;
  const slot = state.jobs.bgremove;
  const f = b.file;
  const methods = [
    ["ai", tOr("bg.m.ai", "AI")],
    ["green", tOr("bg.m.green", "Green screen")],
    ["blue", tOr("bg.m.blue", "Blue screen")],
    ["custom", tOr("bg.m.custom", "Custom color")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("bgremove", { presets: true })}

      ${dropZoneHtml({ id: "bg-drop", demo: "bgremove", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI +16", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "bg-clr", slot.running) : ""}

      <div class="card">
        <span class="field-label">${esc(tOr("bg.method", "Method"))}</span>
        <div class="segmented" data-seg-key="bg-meth">
          ${methods.map(([k, lbl]) => `<button type="button" class="seg-btn" data-bm="${k}" aria-pressed="${b.method === k}">${esc(lbl)}</button>`).join("")}
        </div>

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="bg-m">${esc(tOr("bg.quality", "AI quality (photos)"))}</label>
            <select id="bg-m" class="line-select" style="width:100%">
              <option value="silueta" ${b.model === "silueta" ? "selected" : ""}>${esc(tOr("bg.q.silueta", "Fast general (42 MB · Silueta)"))}</option>
              <option value="modnet" ${b.model === "modnet" ? "selected" : ""}>${esc(tOr("bg.vq.modnet", "Fast portraits (25 MB · MODNet)"))}</option>
              <option value="isnet" ${b.model === "isnet" ? "selected" : ""}>${esc(tOr("bg.q.isnet", "High detail (170 MB · IS-Net)"))}</option>
              <option value="birefnet" ${b.model === "birefnet" ? "selected" : ""}>${esc(tOr("bg.q.birefnet", "Best hair / fine edges (BiRefNet Lite · CPU)"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="bg-vm">${esc(tOr("bg.vquality", "AI model (videos)"))}</label>
            <select id="bg-vm" class="line-select" style="width:100%">
              <option value="rvm" ${b.vmodel === "rvm" ? "selected" : ""}>${esc(tOr("bg.vq.rvm", "Smooth video (RVM, flicker-free)"))}</option>
              <option value="modnet" ${b.vmodel === "modnet" ? "selected" : ""}>${esc(tOr("bg.vq.modnet", "People portrait (MODNet)"))}</option>
              <option value="isnet" ${b.vmodel === "isnet" ? "selected" : ""}>${esc(tOr("bg.vq.isnet", "Any subject / object (IS-Net)"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="bg-bg">${esc(tOr("bg.background", "New background"))}</label>
            <select id="bg-bg" class="line-select" style="width:100%">
              <option value="transparent" ${b.bgMode === "transparent" ? "selected" : ""}>${esc(t("bg.b.transparent"))}</option>
              <option value="color" ${b.bgMode === "color" ? "selected" : ""}>${esc(t("bg.b.color"))}</option>
              <option value="blur" ${b.bgMode === "blur" ? "selected" : ""}>${esc(t("bg.b.blur"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="bg-vf">${esc(tOr("bg.vformat", "Transparent video format"))}</label>
            <select id="bg-vf" class="line-select" style="width:100%">
              <option value="mov" ${b.vfmt === "mov" ? "selected" : ""}>${esc(tOr("bg.v.mov", "MOV · ProRes 4444 (editing)"))}</option>
              <option value="webm" ${b.vfmt === "webm" ? "selected" : ""}>${esc(tOr("bg.v.webm", "WebM · VP9 alpha (web)"))}</option>
            </select>
          </div>
        </div>

        ${b.method !== "ai" ? `
          <div class="lut-sliders" style="margin-top:16px">
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:0.8741rem">${esc(tOr("bg.similarity", "Key similarity"))}</span>
                <span class="mono" id="bg-simv" style="font-size:0.8296rem">${b.similarity ?? 30}%</span>
              </div>
              <input type="range" id="bg-sim" class="range-slider" aria-label="${esc(tOr("bg.similarity", "Key similarity"))}" min="5" max="70" value="${b.similarity ?? 30}" style="width:100%" />
            </div>
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:0.8741rem">${esc(tOr("bg.blend", "Edge softness / blend"))}</span>
                <span class="mono" id="bg-bldv" style="font-size:0.8296rem">${b.blend ?? 10}%</span>
              </div>
              <input type="range" id="bg-bld" class="range-slider" aria-label="${esc(tOr("bg.blend", "Edge softness / blend"))}" min="0" max="40" value="${b.blend ?? 10}" style="width:100%" />
            </div>
          </div>` : ""}

        <div class="row-inline" style="gap:20px;margin-top:14px;flex-wrap:wrap">
          ${b.method === "custom" ? `
            <div class="row-inline" style="gap:8px">
              <label class="field-label" for="bg-kcol" style="margin:0">${esc(tOr("bg.key", "Key color to remove"))}</label>
              <input type="color" id="bg-kcol" value="${esc(b.keyColor || "#00ff00")}" style="width:42px;height:28px;border:1px solid var(--line);background:transparent;border-radius:6px" />
            </div>` : ""}
          ${b.bgMode === "color" ? `
            <div class="row-inline" style="gap:8px">
              <label class="field-label" for="bg-col" style="margin:0">${esc(t("bg.color"))}</label>
              <input type="color" id="bg-col" value="${esc(b.bgColor || "#ffffff")}" style="width:42px;height:28px;border:1px solid var(--line);background:transparent;border-radius:6px" />
            </div>` : ""}
        </div>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `<div style="max-width:300px;margin-bottom:14px">
             <label class="field-label" for="bg-dev">${esc(tOr("sub.device", "Device"))}</label>
             <select id="bg-dev" class="line-select" style="width:100%">
               <option value="auto" ${(b.device || "auto") === "auto" ? "selected" : ""}>${esc(tOr("sub.dev.auto", "Automatic (GPU DirectML)"))}</option>
               <option value="cpu" ${b.device === "cpu" ? "selected" : ""}>${esc(tOr("sub.dev.cpu", "CPU only"))}</option>
             </select>
           </div>
           ${modelListHtml("bgremove")}`,
          Boolean(b.advOpen)
        )}
      </div>

      ${f ? (() => {
        const bgBefore = b.pvBefore || (f.kind === "image" && isTauri() ? (thumbUrl(f.path, 1200) || fileToUrl(f.path)) : "");
        return `
        <div class="card" id="bg-pv-card">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:12px">
            <div>
              <span class="field-label" style="margin:0">${esc(tOr("common.preview", "Preview"))}</span>
              <span class="muted-text" style="display:block;font-size:0.82rem;margin-top:2px;opacity:0.75">${esc(tOr("up.preview_hint", "Scroll to zoom (1×–8×), double-click to fit"))}</span>
            </div>
            <button type="button" class="btn-outline" id="bg-try" ${b.pvBusy || slot.running ? "disabled" : ""}>${iconSpan("scan-eye", "sm")}<span>${esc(b.pvBusy ? tOr("compare.rendering", "Rendering…") : tOr("bg.try", "Preview"))}</span></button>
          </div>
          ${compareViewHtml("bg-cmp", {
            beforeUrl: bgBefore,
            afterUrl: b.pvAfter || "",
            height: 330,
            checker: b.bgMode === "transparent",
            busy: Boolean(b.pvBusy),
            emptyText: tOr("bg.pv_empty", "Click Preview to test cutout before exporting"),
          })}
        </div>`;
      })() : ""}

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="bg-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("bg.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-bgremove">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("bgremove")}
    </div>
  `;

  const dropEl = document.getElementById("bg-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS], ["video", "image"]);
    if (info) { loadFileIntoAi("bgremove", info); logFileLoaded("bgremove", info); sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("bgremove", "bg-clr", b, () => { b.file = null; b.pvBefore = ""; b.pvAfter = ""; b.pvPath = ""; });
  ws.querySelectorAll("[data-bm]").forEach((btn) => btn.addEventListener("click", () => { b.method = btn.dataset.bm; sounds.click(); hooks.renderPage(); }));
  document.getElementById("bg-m").addEventListener("change", (ev) => { b.model = ev.target.value; });
  document.getElementById("bg-vm").addEventListener("change", (ev) => { b.vmodel = ev.target.value; });
  document.getElementById("bg-bg").addEventListener("change", (ev) => { b.bgMode = ev.target.value; hooks.renderPage(); });
  document.getElementById("bg-vf").addEventListener("change", (ev) => { b.vfmt = ev.target.value; });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (ev) => { b.advOpen = ev.target.open; });
  document.getElementById("bg-col")?.addEventListener("input", (ev) => { b.bgColor = ev.target.value; });
  document.getElementById("bg-kcol")?.addEventListener("input", (ev) => { b.keyColor = ev.target.value; });
  document.getElementById("bg-dev")?.addEventListener("change", (ev) => { b.device = ev.target.value; });
  document.getElementById("bg-sim")?.addEventListener("input", (ev) => {
    b.similarity = Number(ev.target.value);
    const el = document.getElementById("bg-simv"); if (el) el.textContent = `${b.similarity}%`;
  });
  document.getElementById("bg-bld")?.addEventListener("input", (ev) => {
    b.blend = Number(ev.target.value);
    const el = document.getElementById("bg-bldv"); if (el) el.textContent = `${b.blend}%`;
  });

  const startBg = async () => {
    if (!b.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const mdl = b.file.kind === "video" ? b.vmodel : b.model;
    if (!(await ensureDepsOrPrompt({
      tool: "bgremove",
      is_video: b.file.kind === "video",
      is_image: b.file.kind !== "video",
      method: b.method,
      model: mdl,
    }))) return;
    executeToolJob("bgremove", b.file.name, "start_onnx_task", (jid) => ({
      req: {
        job_id: jid,
        tool: "bgremove",
        path: b.file.path,
        method: b.method,
        model: mdl,
        bg_mode: b.bgMode,
        bg_color: b.bgColor,
        key_color: b.keyColor || "#00ff00",
        similarity: b.similarity ?? 30,
        blend: b.blend ?? 10,
        device: b.device || "auto",
        video_fmt: b.vfmt,
      },
    }));
  };
  document.getElementById("bg-go").addEventListener("click", startBg);
  if (f) {
    const bgCmp = bindCompareView(ws, "bg-cmp");
    if (f.kind === "video" && b.pvPath !== f.path) {
      b.pvPath = f.path;
      const tGrab = f.duration > 1.5 ? 1.0 : Math.max(0, (f.duration || 0) * 0.2);
      invoke("cmd_grab_frame", { path: f.path, timeSec: tGrab, maxW: 960 }).then((url) => {
        if (b.file?.path === f.path && url) { b.pvBefore = url; if (state.activePage === "bgremove") hooks.renderPage(); }
      }).catch(() => {});
    }
    document.getElementById("bg-try")?.addEventListener("click", async () => {
      if (b.pvBusy || !b.file) return;
      const pvModel = b.file.kind === "video" ? (b.vmodel === "rvm" ? b.model : b.vmodel) : b.model;
      const isChroma = ["green", "blue", "custom"].includes(b.method);
      const pvIds = [];
      if (b.file.kind === "video") pvIds.push("ffmpeg");
      if (!isChroma) { pvIds.push("ort", pvModel); }
      if (pvIds.length && !(await ensureDepsOrPrompt({ tool: "bgremove", explicit_ids: pvIds }))) return;
      b.pvBusy = true;
      bgCmp?.setBusy(true, tOr("compare.rendering", "Rendering preview…"));
      const btn = document.getElementById("bg-try");
      if (btn) btn.disabled = true;
      sounds.click();
      try {
        // Use image model for single-frame cutout preview (even for video, RVM is sequence-based so silueta/modnet/isnet gives instant clean preview)
        const res = await invoke("cmd_preview_onnx", {
          timeSec: b.file.duration > 1.5 ? 1.0 : 0.0,
          req: {
            job_id: "pv", tool: "bgremove", path: b.file.path,
            method: b.method, model: pvModel, bg_mode: b.bgMode,
            bg_color: b.bgColor, key_color: b.keyColor || "#00ff00",
            similarity: b.similarity ?? 30, blend: b.blend ?? 10,
            device: b.device || "auto", video_fmt: b.vfmt,
          },
        });
        if (res?.after_url) {
          b.pvBefore = res.before_url || b.pvBefore;
          b.pvAfter = res.after_url;
        }
      } catch (err) {
        showToast(String(err));
      } finally {
        b.pvBusy = false;
        if (state.activePage === "bgremove") hooks.renderPage();
      }
    });
  }

  bindPresetMenu(ws, "bgremove", () => ({ method: b.method, model: b.model, vmodel: b.vmodel, bgMode: b.bgMode, vfmt: b.vfmt }), (x) => Object.assign(b, x));
  bindModelActions(ws);
  bindJobFooter(ws, "bgremove");
}

/* =========================================================================
   7. MAGIC ERASER (`17_erase.png` + `09_magic_eraser.webp`)
   ========================================================================= */
function redrawEraseCanvas() {
  const cv = document.getElementById("erase-cv");
  const er = aiState().erase;
  if (!cv || !er.loadedImg) return;
  const img = er.loadedImg;
  const maxW = Math.min(780, (cv.parentElement?.clientWidth || 720) - 24);
  const maxH = 380;
  const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1);
  cv.width = Math.max(1, Math.round(img.naturalWidth * scale));
  cv.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = cv.getContext("2d");
  ctx.drawImage(img, 0, 0, cv.width, cv.height);

  if (!er.strokes.length) return;
  const off = document.createElement("canvas");
  off.width = cv.width;
  off.height = cv.height;
  const octx = off.getContext("2d");
  octx.lineCap = "round";
  octx.lineJoin = "round";
  for (const s of er.strokes) {
    octx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    octx.strokeStyle = "rgba(235, 76, 76, 0.72)";
    octx.fillStyle = "rgba(235, 76, 76, 0.72)";
    const lw = Math.max(2, s.r * 2 * scale);
    octx.lineWidth = lw;
    if (s.pts.length === 1) {
      octx.beginPath();
      octx.arc(s.pts[0][0] * cv.width, s.pts[0][1] * cv.height, lw * 0.5, 0, Math.PI * 2);
      octx.fill();
    } else {
      octx.beginPath();
      s.pts.forEach(([nx, ny], i) => (i === 0 ? octx.moveTo(nx * cv.width, ny * cv.height) : octx.lineTo(nx * cv.width, ny * cv.height)));
      octx.stroke();
    }
  }
  ctx.drawImage(off, 0, 0);
}

function buildMaskDataUrl() {
  const er = aiState().erase;
  const img = er.loadedImg;
  if (!img) return null;
  const off = document.createElement("canvas");
  off.width = img.naturalWidth;
  off.height = img.naturalHeight;
  const ctx = off.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, off.width, off.height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of er.strokes) {
    ctx.strokeStyle = s.erase ? "#000000" : "#ffffff";
    ctx.fillStyle = s.erase ? "#000000" : "#ffffff";
    const lw = Math.max(2, s.r * 2);
    ctx.lineWidth = lw;
    if (s.pts.length === 1) {
      ctx.beginPath();
      ctx.arc(s.pts[0][0] * off.width, s.pts[0][1] * off.height, lw * 0.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      s.pts.forEach(([nx, ny], i) => (i === 0 ? ctx.moveTo(nx * off.width, ny * off.height) : ctx.lineTo(nx * off.width, ny * off.height)));
      ctx.stroke();
    }
  }
  return off.toDataURL("image/png");
}

export function renderErase(ws) {
  const er = aiState().erase;
  const slot = state.jobs.erase;
  const f = er.file;
  const lamaInstalled = Boolean(aiState().inv?.models?.find((m) => m.id === "lama")?.installed);

  ws.innerHTML = `
    <div class="${pageWrapClass("wide-wrap")}">
      ${pageHeaderHtml("erase")}

      ${dropZoneHtml({ id: "er-drop", exts: "PNG, JPG, WEBP, AVIF, HEIC +5", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "er-clr", slot.running) : ""}

      <div class="card">
        <div class="row-inline" style="justify-content:space-between;align-items:flex-end;gap:20px;margin-bottom:12px">
          <div class="row-inline" style="align-items:flex-end;gap:26px">
            <div class="segmented" data-seg-key="er-m" style="margin-bottom:0">
              <button type="button" class="seg-btn" data-em="paint" aria-pressed="${er.mode === "paint"}">${esc(tOr("er.brush", "Brush"))}</button>
              <button type="button" class="seg-btn" data-em="erase" aria-pressed="${er.mode === "erase"}">${esc(tOr("er.eraser", "Erase mask"))}</button>
            </div>
            <div>
              <span class="field-label" style="margin-bottom:8px">${esc(tOr("er.brush_size", "Brush size"))}</span>
              <div class="row-inline" style="gap:10px;padding-bottom:6px">
                <input type="range" id="er-bs" class="range-slider" aria-label="${esc(tOr("er.brush_size", "Brush size"))}" min="6" max="120" value="${er.brushSize}" style="width:92px" />
                <span class="muted-text mono" id="er-bsv" style="font-size:0.8889rem;min-width:40px">${er.brushSize} px</span>
              </div>
            </div>
            <div>
              <label class="field-label" for="er-fmt">${esc(tOr("up.img_fmt", "Image format"))}</label>
              <select id="er-fmt" class="line-select" style="min-width:136px">
                <option value="same" ${er.outFmt === "same" ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                <option value="png" ${er.outFmt === "png" ? "selected" : ""}>PNG</option>
                <option value="jpg" ${er.outFmt === "jpg" ? "selected" : ""}>JPG</option>
                <option value="webp" ${er.outFmt === "webp" ? "selected" : ""}>WebP</option>
                <option value="avif" ${er.outFmt === "avif" ? "selected" : ""}>AVIF</option>
              </select>
            </div>
          </div>

          <div class="row-inline" style="gap:8px;padding-bottom:4px">
            <button type="button" class="btn-ghost" id="er-undo" ${!er.strokes.length ? "disabled" : ""}>${iconSpan("undo-2", "sm")}<span>${esc(t("common.undo"))}</span></button>
            <button type="button" class="btn-ghost" id="er-clrm" ${!er.strokes.length ? "disabled" : ""}>${iconSpan("trash-2", "sm")}<span>${esc(t("common.clear"))}</span></button>
          </div>
        </div>

        <div class="erase-inset">
          ${
            f
              ? `<canvas id="erase-cv" style="border-radius:8px;cursor:crosshair;max-width:100%"></canvas>`
              : `<span class="muted-text" style="font-size:0.9333rem">${esc(tOr("er.canvas_hint", "Drop a photo above to start brushing over what you want gone"))}</span>`
          }
        </div>

        <div class="row-inline" style="justify-content:space-between;align-items:flex-end;gap:16px">
          <div>
            <p class="muted-text" style="margin:0 0 8px;font-size:0.8741rem;max-width:340px">${esc(tOr("er.tip", "Left-drag to paint the area to remove, right-drag to trim the mask. Untouched pixels stay at full original resolution."))}</p>
            <p class="muted-text" style="margin:0;font-size:0.8741rem">${esc(t("dep.note_ask", { size: "198.4 MB" }))}</p>
          </div>
          ${
            lamaInstalled
              ? `<button type="button" class="btn-ghost" data-del-model="lama" style="font-size:0.8889rem">${iconSpan("x", "xs")}<span>${esc(tOr("ai.remove", "Delete AI models"))}</span></button>`
              : `<button type="button" class="btn-ghost" data-dl-model="lama" style="font-size:0.8889rem">${iconSpan("download", "xs")}<span>${esc(tOr("er.dl_lama", "Download LaMa"))}</span></button>`
          }
        </div>
      </div>

      ${er.pvAfter ? `
        <div class="card adv-panel-enter" id="er-pv-card">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:12px">
            <span class="field-label" style="margin:0">${esc(tOr("common.preview", "Preview"))}</span>
            <button type="button" class="btn-ghost" id="er-pv-clr" style="font-size:0.84rem">${iconSpan("x", "xs")}<span>${esc(t("common.clear"))}</span></button>
          </div>
          ${compareViewHtml("er-cmp", {
            beforeUrl: er.pvBefore || "",
            afterUrl: er.pvAfter || "",
            height: 360,
            busy: Boolean(er.pvBusy),
          })}
        </div>` : ""}

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="er-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("er.start")))}</button>
        ${f ? `<button type="button" class="btn-outline" id="er-pv-btn" ${er.pvBusy || slot.running ? "disabled" : ""}>${iconSpan("scan-eye", "sm")}<span>${esc(er.pvBusy ? tOr("compare.rendering", "Rendering…") : tOr("common.preview", "Preview"))}</span></button>` : ""}
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-erase">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("erase")}
    </div>
  `;

  const dropEl = document.getElementById("er-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle(IMG_EDIT_EXTS, ["image"]);
    if (!info) return;
    loadFileIntoAi("erase", info);
    logFileLoaded("erase", info);
    sounds.drop();
    hooks.renderPage();
  });
  bindJobInput("erase", "er-clr", er, () => { er.file = null; er.strokes = []; er.loadedImg = null; er.pvBefore = ""; er.pvAfter = ""; });
  if (er.pvAfter) bindCompareView(ws, "er-cmp");
  document.getElementById("er-pv-clr")?.addEventListener("click", () => { er.pvAfter = ""; er.pvBefore = ""; hooks.renderPage(); });
  document.getElementById("er-pv-btn")?.addEventListener("click", async () => {
    if (!er.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!er.strokes.length) { shakeError(ws.querySelector(".erase-inset")); showToast(tOr("er.need_mask", "Paint over the object to remove first.")); return; }
    const maskUrl = buildMaskDataUrl();
    if (!maskUrl) return;
    if (!(await ensureDepsOrPrompt({ tool: "erase" }))) return;
    er.pvBusy = true;
    const btn = document.getElementById("er-pv-btn");
    if (btn) btn.disabled = true;
    sounds.click();
    try {
      const res = await invoke("cmd_preview_onnx", {
        timeSec: 0,
        req: { job_id: "pv", tool: "erase", path: er.file.path, model: "lama", out_fmt: "png", mask_data_url: maskUrl },
      });
      if (res?.after_url) { er.pvBefore = res.before_url; er.pvAfter = res.after_url; }
    } catch (err) {
      showToast(String(err));
    } finally {
      er.pvBusy = false;
      if (state.activePage === "erase") hooks.renderPage();
    }
  });
  ws.querySelectorAll("[data-em]").forEach((b) => b.addEventListener("click", () => { er.mode = b.dataset.em; sounds.click(); hooks.renderPage(); }));
  document.getElementById("er-fmt").addEventListener("change", (ev) => { er.outFmt = ev.target.value; });
  document.getElementById("er-bs").addEventListener("input", (ev) => {
    er.brushSize = Number(ev.target.value);
    document.getElementById("er-bsv").textContent = `${er.brushSize} px`;
  });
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
      const scaleInv = er.loadedImg.naturalWidth / Math.max(1, cv.width);
      cur = { erase: e.button === 2 || er.mode === "erase", r: er.brushSize * 0.5 * scaleInv, pts: [pt(e)] };
      er.strokes.push(cur);
      redrawEraseCanvas();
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

  document.getElementById("er-go").addEventListener("click", async () => {
    if (!er.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!er.strokes.length) { shakeError(ws.querySelector(".erase-inset")); showToast(tOr("er.need_mask", "Paint over the object to remove first.")); return; }
    const maskUrl = buildMaskDataUrl();
    if (!maskUrl) return;
    if (!(await ensureDepsOrPrompt({ tool: "erase" }))) return;
    executeToolJob("erase", er.file.name, "start_onnx_task", (jid) => ({
      req: { job_id: jid, tool: "erase", path: er.file.path, model: "lama", out_fmt: er.outFmt, mask_data_url: maskUrl },
    }));
  });

  bindModelActions(ws);
  bindJobFooter(ws, "erase");
}
