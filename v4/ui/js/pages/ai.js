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
import { audioCardSlotHtml, mountAudioCard } from "../waveform.js";
import { shakeError, sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EDIT_EXTS,
  VIDEO_EXTS,
  advDetailsHtml,
  bindJobFooter,
  bindPresetMenu,
  dropZoneHtml,
  esc,
  executeToolJob,
  fileChipHtml,
  fmtBytes,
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

function aiState() {
  if (!state.ai) {
    state.ai = {
      inv: null,
      downloadingModel: null,
      enhance: { file: null, cleanMode: "denoise", strength: "balanced", format: "wav", normalize: true, device: "auto", advOpen: false },
      subtitles: { file: null, model: "whisper_small", lang: "auto", subLen: "natural", outMode: "srt", translate: false, useGpu: true, vad: false, alsoVtt: false, alsoTxt: false, prompt: "", audioTrack: 0, advOpen: false },
      interpolate: { file: null, engine: "rife", model: "rife-v4.6", mult: 2, targetFps: 0, output: "h264", crf: 18, sensitivity: 15, gpu: "auto", uhd: "auto", frameFmt: "jpg", tta: false, cpuQuality: "balanced", advOpen: false },
      upscale: { file: null, look: "natural", size: "2x", model: "auto", scale: 2, denoise: 50, denoiseCustom: false, grain: 0, grainCustom: false, imgFmt: "same", vcodec: "h264", speed: "quality", device: "auto", advOpen: false },
      vocals: { file: null, stems: "2", aiModel: "vocals", saveWhich: "both", format: "wav", best: false, karaoke: false, device: "auto", advOpen: false },
      bgremove: { file: null, method: "ai", model: "silueta", vmodel: "rvm", bgMode: "transparent", bgColor: "#ffffff", keyColor: "#00ff00", similarity: 30, blend: 10, device: "auto", vfmt: "mov", advOpen: false },
      erase: { file: null, brushSize: 36, mode: "paint", outFmt: "same", strokes: [], loadedImg: null },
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

async function pickSingle(exts) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) { if (!isTauri()) showToast("Desktop file dialog active in native Tauri app."); return null; }
  return invoke("cmd_probe_media", { path: p });
}

function modelListHtml(toolId) {
  const inv = aiState().inv;
  if (!inv) return `<p class="muted-text" style="font-size:11.5px;margin:0">Scanning local AI models…</p>`;
  const list = (inv.models || []).filter((m) => m.tool === toolId);
  if (!list.length) return "";
  const dlId = aiState().downloadingModel;
  return `
    <div style="display:flex;flex-direction:column;gap:6px">
      ${list
        .map(
          (m) => `
        <div class="batch-row">
          <div style="min-width:0">
            <span style="font-weight:500;font-size:12.5px">${esc(m.label)}</span>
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
        </div>`
        )
        .join("")}
    </div>`;
}

function bindModelActions(ws) {
  ws.querySelectorAll("[data-dl-model]").forEach((b) => {
    b.addEventListener("click", async () => {
      const mid = b.dataset.dlModel;
      aiState().downloadingModel = mid;
      hooks.renderPage();
      try {
        await invoke("cmd_download_model", { jobId: `mdl_${Date.now()}`, modelId: mid });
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
      sounds.click();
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
          <button type="button" class="seg-btn" data-ie="rife" aria-pressed="${ip.engine === "rife"}">RIFE · AI (GPU)</button>
          <button type="button" class="seg-btn" data-ie="cpu" aria-pressed="${ip.engine === "cpu"}">Basic (CPU)</button>
        </div>
        <div class="row-inline" style="justify-content:space-between">
          <span class="muted-text" style="font-size:12.2px">${
            rifeOk
              ? `RIFE Vulkan ready (${(inv.rife_models || ["rife-v4.6"]).join(", ")})`
              : "RIFE isn't installed yet (~22 MB). Much higher quality than basic mode."
          }</span>
          ${
            rifeOk
              ? `<span class="status-ok mono" style="font-size:11.5px">GPU ready</span>`
              : `<button type="button" class="btn-ghost" id="ip-info" style="font-size:12px">${iconSpan("download", "xs")}<span>Download RIFE</span></button>`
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
            <input type="range" id="ip-crf" class="range-slider" min="10" max="32" value="${ip.crf}" style="flex:0 1 320px" />
            <span class="muted-text mono" id="ip-crfv" style="font-size:12.2px">CRF ${ip.crf}</span>
          </div>` : `<p class="muted-text" style="margin:0;font-size:11.8px">ProRes 422 HQ uses constant visually lossless bitrate (no CRF).</p>`}

        ${f ? (() => {
          const sf = f.fps > 1 ? f.fps : 30;
          const tf = ip.targetFps > 0 ? ip.targetFps : Math.min(240, Math.round(sf * ip.mult));
          const estF = f.duration > 0 ? Math.round(f.duration * tf) : 0;
          return `<p class="muted-text mono" style="margin:12px 0 0;font-size:11.6px">${sf.toFixed(1).replace(/\.0$/, "")} fps → ${tf} fps${estF ? ` · ~${estF.toLocaleString()} frames` : ""}</p>`;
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
                <label class="field-label" for="ip-uhd">${esc(tOr("interp.uhd", "UHD / 4K mode (-u)"))}</label>
                <select id="ip-uhd" class="line-select" style="width:100%">
                  <option value="auto" ${ip.uhd === "auto" ? "selected" : ""}>${esc(tOr("enc.auto_short", "Auto (≥ 4K)"))}</option>
                  <option value="on" ${ip.uhd === "on" ? "selected" : ""}>${esc(tOr("interp.on", "On"))}</option>
                  <option value="off" ${ip.uhd === "off" ? "selected" : ""}>${esc(tOr("interp.off", "Off"))}</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="ip-ffmt">${esc(tOr("interp.frames", "Temp frame format"))}</label>
                <select id="ip-ffmt" class="line-select" style="width:100%">
                  <option value="jpg" ${ip.frameFmt === "jpg" ? "selected" : ""}>${esc(tOr("interp.ff.jpg", "JPG (fast, smaller temp)"))}</option>
                  <option value="png" ${ip.frameFmt === "png" ? "selected" : ""}>${esc(tOr("interp.ff.png", "PNG (lossless, larger temp)"))}</option>
                </select>
              </div>
            </div>
            <div style="margin-bottom:14px">
              <div class="row-inline" style="justify-content:space-between;max-width:380px;margin-bottom:4px">
                <span class="field-label" style="margin:0">${esc(tOr("interp.sens", "Scene cut sensitivity"))}</span>
                <span class="mono muted-text" id="ip-sensv" style="font-size:11.6px">${ip.sensitivity === 0 ? esc(tOr("interp.sens_off", "Off")) : `${ip.sensitivity}%`}</span>
              </div>
              <input type="range" id="ip-sens" class="range-slider" min="0" max="100" value="${ip.sensitivity}" style="max-width:380px;width:100%" />
            </div>
            <div class="v3-toggle-stack">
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
        <button type="button" class="btn-primary" id="ip-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("interp.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-interpolate">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("interpolate")}
    </div>
  `;

  const dropEl = document.getElementById("ip-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle(VIDEO_EXTS);
    if (info) { ip.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("ip-clr")?.addEventListener("click", () => { ip.file = null; hooks.renderPage(); });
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
  document.getElementById("ip-uhd")?.addEventListener("change", (e) => { ip.uhd = e.target.value; });
  document.getElementById("ip-ffmt")?.addEventListener("change", (e) => { ip.frameFmt = e.target.value; });
  document.getElementById("ip-cq")?.addEventListener("change", (e) => { ip.cpuQuality = e.target.value; });
  document.getElementById("ip-sens")?.addEventListener("input", (e) => {
    ip.sensitivity = Number(e.target.value);
    const el = document.getElementById("ip-sensv");
    if (el) el.textContent = ip.sensitivity === 0 ? tOr("interp.sens_off", "Off") : `${ip.sensitivity}%`;
  });
  document.getElementById("ip-tta")?.addEventListener("click", () => { ip.tta = !ip.tta; ip.advOpen = true; sounds.toggle(ip.tta); hooks.renderPage(); });
  document.getElementById("ip-info")?.addEventListener("click", () => showToast("Place rife-ncnn-vulkan in %APPDATA%\\AmaraSuite\\rife"));
  document.getElementById("ip-go").addEventListener("click", () => {
    if (!ip.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const srcFps = ip.file.fps > 1 ? ip.file.fps : 30;
    const tfps = ip.targetFps > 0 ? ip.targetFps : Math.min(240, Math.round(srcFps * ip.mult));
    executeToolJob("interpolate", ip.file.name, "start_interpolate", (jid) => ({
      req: {
        job_id: jid, path: ip.file.path, target_fps: tfps, engine: ip.engine, model: ip.model,
        output: ip.output, crf: ip.crf,
        gpu: ip.gpu === "auto" ? null : Number(ip.gpu),
        uhd: ip.uhd, frame_fmt: ip.frameFmt, tta: Boolean(ip.tta),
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
export function renderUpscale(ws) {
  const u = aiState().upscale;
  const slot = state.jobs.upscale;
  const f = u.file;
  const looks = [
    ["natural", "Natural", "up_general", "Balanced cleanup that keeps faces and textures looking real. A good start for most videos and photos."],
    ["cinematic", "Cinematic", "up_general", "Smooth film-like texture with gentle sharpening and natural shadow contrast."],
    ["anime", "Anime", "up_anime_6b", "Razor-sharp line art and clean flat color fills built for animation and illustration."],
    ["grain", "Film grain", "up_general", "Adds subtle organic grain after upscaling so images avoid looking overly plastic."],
    ["detail", "Detail", "up_x4plus", "Maximum micro-texture sharpness via Real-ESRGAN x4plus (heavier on GPU)."],
  ];
  const sizes = [
    ["2x", 2],
    ["3x", 3],
    ["4x", 4],
    ["1080p", 2],
    ["1440p", 2],
    ["4K", 4],
  ];
  const curLook = looks.find((x) => x[0] === u.look) || looks[0];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("upscale", { presets: true })}

      ${dropZoneHtml({ id: "up-drop", demo: "upscale", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI +19", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "up-clr", slot.running) : ""}

      <div class="card">
        <div class="inline-seg-row">
          <span class="inline-lbl">${esc(tOr("up.look", "Look"))}</span>
          <div class="segmented" data-seg-key="up-look">
            ${looks.map(([k, lbl]) => `<button type="button" class="seg-btn" data-ul="${k}" aria-pressed="${u.look === k}">${esc(lbl)}</button>`).join("")}
          </div>
        </div>
        <p class="muted-text" style="margin:0 0 18px;font-size:12.2px">${esc(curLook[3])}</p>

        <div class="inline-seg-row">
          <span class="inline-lbl">${esc(tOr("up.size", "Size"))}</span>
          <div class="segmented" data-seg-key="up-sz">
            ${sizes.map(([k]) => `<button type="button" class="seg-btn" data-us="${k}" aria-pressed="${u.size === k}">${esc(k.replace("x", "×"))}</button>`).join("")}
          </div>
        </div>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `
          <div class="form-grid-2" style="margin-bottom:14px">
            <div>
              <label class="field-label" for="up-m">${esc(tOr("up.model", "Real-ESRGAN model"))}</label>
              <select id="up-m" class="line-select" style="width:100%">
                <option value="auto" ${u.model === "auto" ? "selected" : ""}>${esc(tOr("up.m.auto", "Automatic (from look preset)"))}</option>
                <option value="up_general" ${u.model === "up_general" ? "selected" : ""}>${esc(tOr("up.m.up_general", "General x4v3 (fast photo/video)"))}</option>
                <option value="up_anime_video" ${u.model === "up_anime_video" ? "selected" : ""}>${esc(tOr("up.m.up_anime_video", "AnimeVideo v3 (fast anime)"))}</option>
                <option value="up_x4plus" ${u.model === "up_x4plus" ? "selected" : ""}>${esc(tOr("up.m.up_x4plus", "x4plus (highest photo detail)"))}</option>
                <option value="up_anime_6b" ${u.model === "up_anime_6b" ? "selected" : ""}>${esc(tOr("up.m.up_anime_6b", "Anime 6B (illustration)"))}</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="up-spd">${esc(tOr("up.speed", "Speed / quality"))}</label>
              <select id="up-spd" class="line-select" style="width:100%">
                <option value="quality" ${(u.speed || "quality") === "quality" ? "selected" : ""}>${esc(tOr("up.sp.quality", "Best quality (Lanczos + medium)"))}</option>
                <option value="fast" ${u.speed === "fast" ? "selected" : ""}>${esc(tOr("up.sp.fast", "Fast (bilinear + veryfast)"))}</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="up-ifmt">${esc(tOr("up.img_fmt", "Image format"))}</label>
              <select id="up-ifmt" class="line-select" style="width:100%">
                <option value="same" ${(u.imgFmt || "same") === "same" ? "selected" : ""}>${esc(tOr("up.f.same", "Same as input"))}</option>
                <option value="png" ${u.imgFmt === "png" ? "selected" : ""}>PNG</option>
                <option value="jpg" ${u.imgFmt === "jpg" ? "selected" : ""}>JPG</option>
                <option value="webp" ${u.imgFmt === "webp" ? "selected" : ""}>WebP</option>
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
                <span class="muted-text" style="font-size:11.8px">${esc(tOr("up.denoise", "Denoise strength (wdn blend)"))}</span>
                <span class="mono" id="up-dnv" style="font-size:11.2px">${u.denoise ?? 50}%</span>
              </div>
              <input type="range" id="up-dn" class="range-slider" min="0" max="100" value="${u.denoise ?? 50}" style="width:100%" />
            </div>
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:11.8px">${esc(tOr("up.grain", "Film grain"))}</span>
                <span class="mono" id="up-grv" style="font-size:11.2px">${u.grain ?? 0}</span>
              </div>
              <input type="range" id="up-gr" class="range-slider" min="0" max="15" value="${u.grain ?? 0}" style="width:100%" />
            </div>
          </div>
          ${modelListHtml("upscale")}`,
          Boolean(u.advOpen)
        )}

        <p class="muted-text" style="margin:14px 0 0;font-size:12px">The AI model downloads once on first use (9.3 MB). After that it works offline.</p>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="up-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("up.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-upscale">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("upscale")}
    </div>
  `;

  const dropEl = document.getElementById("up-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS]);
    if (info) { u.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("up-clr")?.addEventListener("click", () => { u.file = null; hooks.renderPage(); });
  const lookDefaults = { natural: [50, 0], cinematic: [70, 5], anime: [100, 0], grain: [0, 7], detail: [60, 0] };
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { u.advOpen = e.target.open; });
  ws.querySelectorAll("[data-ul]").forEach((b) => {
    b.addEventListener("click", () => {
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
      u.size = b.dataset.us;
      const found = sizes.find((x) => x[0] === u.size);
      if (found) u.scale = found[1];
      sounds.click();
      hooks.renderPage();
    });
  });
  document.getElementById("up-m")?.addEventListener("change", (e) => { u.model = e.target.value; });
  document.getElementById("up-spd")?.addEventListener("change", (e) => { u.speed = e.target.value; });
  document.getElementById("up-ifmt")?.addEventListener("change", (e) => { u.imgFmt = e.target.value; });
  document.getElementById("up-vc")?.addEventListener("change", (e) => { u.vcodec = e.target.value; });
  document.getElementById("up-dev")?.addEventListener("change", (e) => { u.device = e.target.value; });
  document.getElementById("up-dn")?.addEventListener("input", (e) => {
    u.denoise = Number(e.target.value); u.denoiseCustom = true;
    const el = document.getElementById("up-dnv"); if (el) el.textContent = `${u.denoise}%`;
  });
  document.getElementById("up-gr")?.addEventListener("input", (e) => {
    u.grain = Number(e.target.value); u.grainCustom = true;
    const el = document.getElementById("up-grv"); if (el) el.textContent = String(u.grain);
  });
  document.getElementById("up-go").addEventListener("click", () => {
    if (!u.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const effModel = u.model === "auto" ? (curLook[2] || "up_general") : u.model;
    executeToolJob("upscale", u.file.name, "start_onnx_task", (jid) => ({
      req: {
        job_id: jid, tool: "upscale", path: u.file.path, model: effModel, scale: u.scale, preset: u.look,
        denoise: u.denoiseCustom ? (u.denoise / 100) : null,
        grain: u.grainCustom ? u.grain : null,
        out_fmt: u.imgFmt || "same",
        vcodec: u.vcodec || "h264",
        speed: u.speed || "quality",
        device: u.device || "auto",
      },
    }));
  });

  bindPresetMenu(ws, "upscale", () => ({ look: u.look, size: u.size, model: u.model, scale: u.scale }), (x) => Object.assign(u, x));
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
    ["auto", "Detect automatically"],
    ["tr", "Türkçe"], ["en", "English"], ["de", "Deutsch"], ["es", "Español"],
    ["fr", "Français"], ["ru", "Русский"], ["ar", "العربية"], ["ja", "日本語"],
    ["ko", "한국어"], ["zh", "中文"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("subtitles", { presets: true })}

      ${dropZoneHtml({ id: "sub-drop", demo: "subtitles", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "sub-clr", slot.running) : ""}

      <div class="card" style="padding:18px 26px">
        <span class="field-label" style="margin-bottom:6px">${esc(tOr("sub.engine", "Speech engine"))}</span>
        <div class="row-inline" style="justify-content:space-between">
          <span class="muted-text" style="font-size:12.4px">${
            inv?.whisper_cuda
              ? "whisper.cpp ready · NVIDIA CUDA GPU acceleration active."
              : inv?.whisper_cpu
                ? "whisper.cpp ready (CPU mode)."
                : "Not downloaded yet (~4 MB). It downloads by itself on first use."
          }</span>
          ${
            inv?.whisper_cuda
              ? `<span class="status-ok mono" style="font-size:11.5px">CUDA ready</span>`
              : `<span class="muted-text" style="font-size:12px">${iconSpan("download", "xs")} Add NVIDIA GPU acceleration (~280 MB)</span>`
          }
        </div>
      </div>

      <div class="card">
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="sub-m">${esc(tOr("sub.model", "Model"))}</label>
            <select id="sub-m" class="line-select" style="width:100%">
              <option value="whisper_base" ${s.model === "whisper_base" ? "selected" : ""}>Fast (141.1 MB)</option>
              <option value="whisper_small" ${s.model === "whisper_small" ? "selected" : ""}>Balanced (181.3 MB)</option>
              <option value="whisper_medium" ${s.model === "whisper_medium" ? "selected" : ""}>Accurate (514.2 MB)</option>
              <option value="whisper_turbo" ${s.model === "whisper_turbo" ? "selected" : ""}>Large-v3 Turbo (547.4 MB)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-l">${esc(tOr("sub.lang", "Spoken language"))}</label>
            <select id="sub-l" class="line-select" style="width:100%">
              ${langs.map(([k, lbl]) => `<option value="${k}" ${s.lang === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-len">${esc(tOr("sub.length", "Subtitle length"))}</label>
            <select id="sub-len" class="line-select" style="width:100%">
              <option value="natural" ${s.subLen === "natural" ? "selected" : ""}>${esc(tOr("sub.len.natural", "Natural sentences"))}</option>
              <option value="short" ${s.subLen === "short" ? "selected" : ""}>${esc(tOr("sub.len.short", "Short (Reels / Shorts)"))}</option>
              <option value="word" ${s.subLen === "word" ? "selected" : ""}>${esc(tOr("sub.len.word", "Word by word"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="sub-out">${esc(tOr("sub.embed", "Add to video"))}</label>
            <select id="sub-out" class="line-select" style="width:100%">
              <option value="srt" ${s.outMode === "srt" ? "selected" : ""}>${esc(tOr("sub.embed.none", "Subtitle file only (SRT)"))}</option>
              <option value="soft" ${s.outMode === "soft" ? "selected" : ""}>${esc(tOr("sub.embed.soft", "Embed soft subtitle track (MKV)"))}</option>
              <option value="burn" ${s.outMode === "burn" ? "selected" : ""}>${esc(tOr("sub.embed.burn", "Burn into video (MP4)"))}</option>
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

        <p class="muted-text" style="margin:16px 0 12px;font-size:12px">This model downloads on first use (${sizeLabels[s.model] || "181.3 MB"}).</p>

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

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="sub-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("sub.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-subtitles">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("subtitles")}
    </div>
  `;

  const dropEl = document.getElementById("sub-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { s.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("sub-clr")?.addEventListener("click", () => { s.file = null; hooks.renderPage(); });
  document.getElementById("sub-m").addEventListener("change", (e) => { s.model = e.target.value; hooks.renderPage(); });
  document.getElementById("sub-l").addEventListener("change", (e) => { s.lang = e.target.value; });
  document.getElementById("sub-len").addEventListener("change", (e) => { s.subLen = e.target.value; });
  document.getElementById("sub-out").addEventListener("change", (e) => { s.outMode = e.target.value; });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { s.advOpen = e.target.open; });
  document.getElementById("sub-trk")?.addEventListener("change", (e) => { s.audioTrack = Number(e.target.value) || 0; });
  document.getElementById("sub-tr").addEventListener("click", () => { s.translate = !s.translate; sounds.toggle(s.translate); hooks.renderPage(); });
  document.getElementById("sub-vad")?.addEventListener("click", () => { s.vad = !s.vad; s.advOpen = true; sounds.toggle(s.vad); hooks.renderPage(); });
  document.getElementById("sub-vtt")?.addEventListener("click", () => { s.alsoVtt = !s.alsoVtt; s.advOpen = true; sounds.toggle(s.alsoVtt); hooks.renderPage(); });
  document.getElementById("sub-txt")?.addEventListener("click", () => { s.alsoTxt = !s.alsoTxt; s.advOpen = true; sounds.toggle(s.alsoTxt); hooks.renderPage(); });
  document.getElementById("sub-dev")?.addEventListener("change", (e) => { s.useGpu = e.target.value !== "cpu"; });
  document.getElementById("sub-pr")?.addEventListener("input", (e) => { s.prompt = e.target.value; });

  document.getElementById("sub-go").addEventListener("click", () => {
    if (!s.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("subtitles", s.file.name, "start_subtitles", (jid) => ({
      req: {
        job_id: jid, path: s.file.path, model_id: s.model, language: s.lang, output_mode: s.outMode,
        translate: s.translate, use_gpu: s.useGpu,
        sub_length: s.subLen, also_vtt: Boolean(s.alsoVtt), also_txt: Boolean(s.alsoTxt),
        vad: Boolean(s.vad), prompt: (s.prompt || "").trim(), audio_track: s.audioTrack || 0,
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
            <label class="field-label" for="vc-s">Split into</label>
            <select id="vc-s" class="line-select" style="width:100%">
              <option value="2" ${v.stems === "2" ? "selected" : ""}>Vocals + music</option>
              <option value="4" ${v.stems === "4" ? "selected" : ""}>4 stems (Vocals, Drums, Bass, Other)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-m">AI model</label>
            <select id="vc-m" class="line-select" style="width:100%">
              <option value="vocals" ${v.aiModel === "vocals" ? "selected" : ""}>Vocal-focused (recommended)</option>
              <option value="instrumental" ${v.aiModel === "instrumental" ? "selected" : ""}>Instrumental HQ</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-w">Save</label>
            <select id="vc-w" class="line-select" style="width:100%">
              <option value="both" ${v.saveWhich === "both" ? "selected" : ""}>Vocals + music</option>
              <option value="vocals" ${v.saveWhich === "vocals" ? "selected" : ""}>Vocals only</option>
              <option value="music" ${v.saveWhich === "music" ? "selected" : ""}>Instrumental only</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="vc-f">Format</label>
            <select id="vc-f" class="line-select" style="width:100%">
              <option value="wav" ${v.format === "wav" ? "selected" : ""}>WAV</option>
              <option value="flac" ${v.format === "flac" ? "selected" : ""}>FLAC</option>
              <option value="mp3" ${v.format === "mp3" ? "selected" : ""}>MP3 (320k)</option>
            </select>
          </div>
        </div>

        ${toggleRowHtml("vc-best", tOr("voc.best", "Best quality"), v.best)}
        ${f?.has_video ? `<div style="margin-top:8px">${toggleRowHtml("vc-kar", tOr("voc.karaoke", "Also export karaoke video (original video + instrumental)"), Boolean(v.karaoke))}</div>` : ""}
        <p class="muted-text" style="margin:8px 0 4px;font-size:12px">Cleaner split with less background hiss. A little slower on a graphics card, about twice as long on the CPU.</p>
        <p class="muted-text" style="margin:0;font-size:12px">The AI model downloads once on first use (63.7 MB). After that it works offline.</p>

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
        <button type="button" class="btn-primary" id="vc-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("voc.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vocals">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("vocals")}
    </div>
  `;

  const dropEl = document.getElementById("vc-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS]);
    if (info) { v.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("vc-clr")?.addEventListener("click", () => { v.file = null; hooks.renderPage(); });
  document.getElementById("vc-s").addEventListener("change", (e) => { v.stems = e.target.value; });
  document.getElementById("vc-m").addEventListener("change", (e) => { v.aiModel = e.target.value; });
  document.getElementById("vc-w").addEventListener("change", (e) => { v.saveWhich = e.target.value; });
  document.getElementById("vc-f").addEventListener("change", (e) => { v.format = e.target.value; });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { v.advOpen = e.target.open; });
  document.getElementById("vc-best").addEventListener("click", () => { v.best = !v.best; sounds.toggle(v.best); hooks.renderPage(); });
  document.getElementById("vc-kar")?.addEventListener("click", () => { v.karaoke = !v.karaoke; sounds.toggle(v.karaoke); hooks.renderPage(); });
  document.getElementById("vc-dev")?.addEventListener("change", (e) => { v.device = e.target.value; });
  document.getElementById("vc-go").addEventListener("click", () => {
    if (!v.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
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
    ["denoise", "Denoise", "Removes hum, fan, keyboard and street noise at full 48 kHz bandwidth (DeepFilterNet 3)."],
    ["dereverb", "De-reverb", "Reduces hollow room echo while keeping natural vocal tone."],
    ["both", "Studio (both)", "Runs 48 kHz noise suppression paired with echo cleanup for studio clarity."],
  ];
  const curM = cleanModes.find((x) => x[0] === e.cleanMode) || cleanModes[0];
  const strengths = [["light", "Light"], ["balanced", "Balanced"], ["strong", "Strong"]];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("enhance")}

      ${dropZoneHtml({ id: "enh-drop", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "enh-clr", slot.running) : ""}
      ${audioCardSlotHtml("enh-wf", Boolean(f))}

      <div class="card">
        <span class="field-label">Cleanup mode</span>
        <div class="segmented" data-seg-key="enh-cm">
          ${cleanModes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-ecm="${k}" aria-pressed="${e.cleanMode === k}">${esc(lbl)}</button>`).join("")}
        </div>
        <p class="muted-text" style="margin:-4px 0 18px;font-size:12.2px">${esc(curM[2])}</p>

        <div class="form-grid-2" style="margin-bottom:16px">
          <div>
            <span class="field-label">Noise reduction</span>
            <div class="segmented" data-seg-key="enh-st" style="margin-bottom:0">
              ${strengths.map(([k, lbl]) => `<button type="button" class="seg-btn" data-es="${k}" aria-pressed="${e.strength === k}">${esc(lbl)}</button>`).join("")}
            </div>
          </div>
          <div>
            <label class="field-label" for="enh-fmt">Format</label>
            <select id="enh-fmt" class="line-select" style="width:100%">
              <option value="wav" ${e.format === "wav" ? "selected" : ""}>WAV</option>
              <option value="flac" ${e.format === "flac" ? "selected" : ""}>FLAC</option>
              <option value="mp3" ${e.format === "mp3" ? "selected" : ""}>MP3 (320k)</option>
            </select>
          </div>
        </div>

        ${toggleRowHtml("enh-norm", "Level loudness (podcast / YouTube standard)", e.normalize)}
        <p class="muted-text" style="margin:10px 0 0;font-size:12px">The AI model downloads once on first use (25.7 MB). After that it works offline.</p>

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
        <button type="button" class="btn-primary" id="enh-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("enh.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-enhance">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("enhance")}
    </div>
  `;

  const dropEl = document.getElementById("enh-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...AUDIO_EXTS, ...VIDEO_EXTS]);
    if (info) { e.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("enh-clr")?.addEventListener("click", () => { e.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-ecm]").forEach((b) => b.addEventListener("click", () => { e.cleanMode = b.dataset.ecm; sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-es]").forEach((b) => b.addEventListener("click", () => { e.strength = b.dataset.es; sounds.click(); hooks.renderPage(); }));
  document.getElementById("enh-fmt").addEventListener("change", (ev) => { e.format = ev.target.value; });
  document.getElementById("enh-norm").addEventListener("click", () => { e.normalize = !e.normalize; sounds.toggle(e.normalize); hooks.renderPage(); });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (ev) => { e.advOpen = ev.target.open; });
  document.getElementById("enh-dev")?.addEventListener("change", (ev) => { e.device = ev.target.value; });
  document.getElementById("enh-go").addEventListener("click", () => {
    if (!e.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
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
    ["ai", "AI"],
    ["green", "Green screen"],
    ["blue", "Blue screen"],
    ["custom", "Custom color"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("bgremove", { presets: true })}

      ${dropZoneHtml({ id: "bg-drop", demo: "bgremove", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI +19", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "bg-clr", slot.running) : ""}

      <div class="card">
        <span class="field-label">Method</span>
        <div class="segmented" data-seg-key="bg-meth">
          ${methods.map(([k, lbl]) => `<button type="button" class="seg-btn" data-bm="${k}" aria-pressed="${b.method === k}">${esc(lbl)}</button>`).join("")}
        </div>

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="bg-m">${esc(tOr("bg.quality", "AI quality (photos)"))}</label>
            <select id="bg-m" class="line-select" style="width:100%">
              <option value="silueta" ${b.model === "silueta" ? "selected" : ""}>${esc(tOr("bg.q.silueta", "Fast general (42 MB · Silueta)"))}</option>
              <option value="modnet" ${b.model === "modnet" ? "selected" : ""}>Fast portraits (25 MB · MODNet)</option>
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
            <label class="field-label" for="bg-bg">New background</label>
            <select id="bg-bg" class="line-select" style="width:100%">
              <option value="transparent" ${b.bgMode === "transparent" ? "selected" : ""}>${esc(t("bg.b.transparent"))}</option>
              <option value="color" ${b.bgMode === "color" ? "selected" : ""}>${esc(t("bg.b.color"))}</option>
              <option value="blur" ${b.bgMode === "blur" ? "selected" : ""}>${esc(t("bg.b.blur"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="bg-vf">Transparent video format</label>
            <select id="bg-vf" class="line-select" style="width:100%">
              <option value="mov" ${b.vfmt === "mov" ? "selected" : ""}>MOV · ProRes 4444 (editing)</option>
              <option value="webm" ${b.vfmt === "webm" ? "selected" : ""}>WebM · VP9 alpha (web)</option>
            </select>
          </div>
        </div>

        ${b.method !== "ai" ? `
          <div class="lut-sliders" style="margin-top:16px">
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:11.8px">${esc(tOr("bg.similarity", "Key similarity"))}</span>
                <span class="mono" id="bg-simv" style="font-size:11.2px">${b.similarity ?? 30}%</span>
              </div>
              <input type="range" id="bg-sim" class="range-slider" min="5" max="70" value="${b.similarity ?? 30}" style="width:100%" />
            </div>
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:11.8px">${esc(tOr("bg.blend", "Edge softness / blend"))}</span>
                <span class="mono" id="bg-bldv" style="font-size:11.2px">${b.blend ?? 10}%</span>
              </div>
              <input type="range" id="bg-bld" class="range-slider" min="0" max="40" value="${b.blend ?? 10}" style="width:100%" />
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

      <div class="card">
        <div class="row-inline" style="justify-content:space-between">
          <span class="field-label" style="margin:0">Preview</span>
          <button type="button" class="btn-outline" id="bg-try">${iconSpan("scan-eye", "sm")}<span>Try on first file</span></button>
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="bg-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("bg.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-bgremove">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("bgremove")}
    </div>
  `;

  const dropEl = document.getElementById("bg-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle([...IMG_EDIT_EXTS, ...VIDEO_EXTS]);
    if (info) { b.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("bg-clr")?.addEventListener("click", () => { b.file = null; hooks.renderPage(); });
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

  const startBg = () => {
    if (!b.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const mdl = b.file.kind === "video" ? b.vmodel : b.model;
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
  document.getElementById("bg-try").addEventListener("click", startBg);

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
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("erase")}

      ${dropZoneHtml({ id: "er-drop", exts: "PNG, JPG, JPEG, WEBP, GIF +8", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "er-clr", slot.running) : ""}

      <div class="card">
        <div class="row-inline" style="justify-content:space-between;align-items:flex-end;gap:20px;margin-bottom:12px">
          <div class="row-inline" style="align-items:flex-end;gap:26px">
            <div class="segmented" data-seg-key="er-m" style="margin-bottom:0">
              <button type="button" class="seg-btn" data-em="paint" aria-pressed="${er.mode === "paint"}">Brush</button>
              <button type="button" class="seg-btn" data-em="erase" aria-pressed="${er.mode === "erase"}">Erase mask</button>
            </div>
            <div>
              <span class="field-label" style="margin-bottom:8px">Brush size</span>
              <div class="row-inline" style="gap:10px;padding-bottom:6px">
                <input type="range" id="er-bs" class="range-slider" min="6" max="120" value="${er.brushSize}" style="width:92px" />
                <span class="muted-text mono" id="er-bsv" style="font-size:12px;min-width:40px">${er.brushSize} px</span>
              </div>
            </div>
            <div>
              <label class="field-label" for="er-fmt">Image format</label>
              <select id="er-fmt" class="line-select" style="min-width:136px">
                <option value="same" ${er.outFmt === "same" ? "selected" : ""}>Same as source</option>
                <option value="png" ${er.outFmt === "png" ? "selected" : ""}>PNG</option>
                <option value="jpg" ${er.outFmt === "jpg" ? "selected" : ""}>JPG</option>
                <option value="webp" ${er.outFmt === "webp" ? "selected" : ""}>WebP</option>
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
              : `<span class="muted-text" style="font-size:12.6px">Drop a photo above to start brushing over what you want gone</span>`
          }
        </div>

        <div class="row-inline" style="justify-content:space-between;align-items:flex-end;gap:16px">
          <div>
            <p class="muted-text" style="margin:0 0 8px;font-size:11.8px;max-width:340px">Left-drag to paint the area to remove, right-drag to trim the mask. Untouched pixels stay at full original resolution.</p>
            <p class="muted-text" style="margin:0;font-size:11.8px">The AI model downloads once on first use (198.4 MB). After that it works offline.</p>
          </div>
          ${
            lamaInstalled
              ? `<button type="button" class="btn-ghost" data-del-model="lama" style="font-size:12px">${iconSpan("x", "xs")}<span>Delete AI models</span></button>`
              : `<button type="button" class="btn-ghost" data-dl-model="lama" style="font-size:12px">${iconSpan("download", "xs")}<span>Download LaMa</span></button>`
          }
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="er-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(t("er.start")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-erase">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("erase")}
    </div>
  `;

  const dropEl = document.getElementById("er-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingle(IMG_EDIT_EXTS);
    if (!info) return;
    loadFileIntoAi("erase", info);
    sounds.drop();
    hooks.renderPage();
  });
  document.getElementById("er-clr")?.addEventListener("click", () => { er.file = null; er.strokes = []; er.loadedImg = null; hooks.renderPage(); });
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

  document.getElementById("er-go").addEventListener("click", () => {
    if (!er.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!er.strokes.length) { shakeError(ws.querySelector(".erase-inset")); showToast("Paint over the object to remove first."); return; }
    const maskUrl = buildMaskDataUrl();
    if (!maskUrl) return;
    executeToolJob("erase", er.file.name, "start_onnx_task", (jid) => ({
      req: { job_id: jid, tool: "erase", path: er.file.path, model: "lama", out_fmt: er.outFmt, mask_data_url: maskUrl },
    }));
  });

  bindModelActions(ws);
  bindJobFooter(ws, "erase");
}
