/**
 * HandBrake-style 6-Tab Advanced Encoding Panel (`amara/widgets/encode_panel.py` exact 1:1 port).
 * Shared by Converter (`Advanced`) and Compressor (`Advanced`).
 * Uses real 10-language `locales/*.json` keys (`enc.*`, `preset.*`, `conv.*`, `comp.*`).
 */
import { invoke, pickFile } from "./ipc.js";
import { sounds, syncAllRanges, syncSegmentedBars, upgradeSelects } from "./feel.js";
import { esc, iconSpan, showToast, state, tOr, toggleRowHtml } from "./core.js";

export const ENCODE_DEFAULTS = {
  container: "mp4", vcodec: "h264", encoder: "auto", speed: "medium", tune: "", profile: "auto", bitdepth: 8,
  prores_profile: 3, rc: "crf", crf: 23, bitrate: 6000, target_mb: 50.0, maxrate: 0, keyint: 0,
  fps: 0, fps_mode: "cfr",
  res: 0, width: 0, height: 0, pad: false, no_upscale: true,
  crop: "none", crop_l: 0, crop_r: 0, crop_t: 0, crop_b: 0, rotate: 0, hflip: false, vflip: false,
  deinterlace: "off", denoise: "off", sharpen: "off", brightness: 0, contrast: 0, saturation: 0, tonemap: false,
  audio_keep: null, acodec: "aac", abitrate: 192, channels: 0, samplerate: 0,
  subs_keep: null, sub_mode: "soft", ext_subs: "",
  metadata: true, chapters: true, faststart: true, extra: "",
};

export const ENCODE_PRESETS = {
  web_1080: { container: "mp4", vcodec: "h264", profile: "high", crf: 23, res: 1080, keyint: 2, acodec: "aac", abitrate: 128, channels: 2, faststart: true, metadata: false },
  web_720: { container: "mp4", vcodec: "h264", profile: "high", crf: 24, res: 720, keyint: 2, acodec: "aac", abitrate: 96, channels: 2, faststart: true, metadata: false },
  discord: { container: "mp4", vcodec: "h264", rc: "size", target_mb: 9.5, res: 720, acodec: "aac", abitrate: 96, channels: 2, faststart: true },
  whatsapp: { container: "mp4", vcodec: "h264", profile: "main", crf: 27, res: 720, fps: 30, acodec: "aac", abitrate: 96, channels: 2, faststart: true },
  youtube_1080: { container: "mp4", vcodec: "h264", speed: "slow", profile: "high", crf: 18, res: 1080, keyint: 1, acodec: "aac", abitrate: 320, faststart: true },
  youtube_4k: { container: "mp4", vcodec: "hevc", speed: "slow", crf: 20, res: 2160, keyint: 1, acodec: "aac", abitrate: 320, faststart: true },
  vertical: { container: "mp4", vcodec: "h264", crf: 21, res: -1, width: 1080, height: 1920, pad: true, acodec: "aac", abitrate: 192, faststart: true },
  archive: { container: "mkv", vcodec: "hevc", speed: "slow", bitdepth: 10, crf: 22, acodec: "copy" },
  anime: { container: "mkv", vcodec: "hevc", tune: "animation", bitdepth: 10, crf: 21, acodec: "copy" },
  edit: { container: "mov", vcodec: "prores", prores_profile: 3, acodec: "pcm" },
  small: { container: "mp4", vcodec: "hevc", crf: 28, res: 720, acodec: "aac", abitrate: 96 },
  remux_mkv: { container: "mkv", vcodec: "copy", acodec: "copy" },
};

export const CONVERT_PRESETS = ["web_1080", "web_720", "youtube_1080", "youtube_4k", "vertical", "archive", "anime", "edit", "remux_mkv"];
export const COMPRESS_PRESETS = ["discord", "whatsapp", "web_720", "small", "web_1080", "archive"];

const TABS = [
  ["video", "enc.tab.video", "Video"],
  ["picture", "enc.tab.picture", "Picture"],
  ["filters", "enc.tab.filters", "Filters"],
  ["audio", "enc.tab.audio", "Audio"],
  ["subs", "enc.tab.subs", "Subtitles"],
  ["other", "enc.tab.other", "Other"],
];
const VCODECS = ["h264", "hevc", "av1", "vp9", "prores", "copy"];
const CONTAINERS = ["mp4", "mkv", "mov", "webm"];
const ENC_MODES = ["auto", "cpu", "nvenc", "amf", "qsv"];
const SPEEDS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"];
const TUNES = ["", "film", "animation", "grain", "stillimage", "fastdecode"];
const PROFILES = [["auto", "enc.auto_short", "Auto"], ["baseline", "", "Baseline"], ["main", "", "Main"], ["high", "", "High"]];
const PRORES_L = ["PROXY", "LT", "Standard", "HQ", "4444"];
const RC_MODES = [["crf", "enc.rc.crf", "Constant quality (CRF)"], ["abr", "enc.rc.abr", "Average bitrate"], ["2pass", "enc.rc.2pass", "2-pass bitrate"], ["size", "enc.rc.size", "Target size (MB)"]];
const FPS_LIST = [0, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, 144];
const RES_LIST = [0, 4320, 2160, 1440, 1080, 720, 576, 480, 360, 240, -1];
const ACODECS = ["aac", "opus", "mp3", "flac", "ac3", "pcm", "copy"];
const ABITRATES = [64, 96, 128, 160, 192, 256, 320, 448, 640];
const CRF_RANGES = { h264: [0, 51, 23], hevc: [0, 51, 26], av1: [0, 63, 32], vp9: [0, 63, 32] };
const PRESET_FB = {
  web_1080: "Web 1080p (H.264)", web_720: "Web 720p (H.264)", discord: "Discord (9.5 MB)",
  whatsapp: "WhatsApp (720p 30fps)", youtube_1080: "YouTube 1080p HQ", youtube_4k: "YouTube 4K (HEVC)",
  vertical: "Vertical 1080×1920", archive: "Archive 10-bit HEVC (MKV)", anime: "Anime 10-bit HEVC",
  edit: "Editing ProRes 422 HQ", small: "Small HEVC 720p", remux_mkv: "Remux to MKV (Copy)",
};

const chLabel = (n) => ({ 1: "mono", 2: "2.0", 6: "5.1", 8: "7.1" }[n] || (n ? `${n}ch` : ""));

function qWord(vcodec, crf) {
  const high = vcodec === "av1" || vcodec === "vp9" ? 28 : 20;
  const med = vcodec === "av1" || vcodec === "vp9" ? 36 : 26;
  if (crf <= high - 4) return tOr("enc.q.excellent", "Near-lossless");
  if (crf <= high) return tOr("enc.q.high", "High");
  if (crf <= med) return tOr("enc.q.medium", "Balanced");
  return tOr("enc.q.low", "Small file");
}

export function ensureAdvState(hostObj, defaultPreset) {
  if (!hostObj.adv) {
    hostObj.adv = { ...ENCODE_DEFAULTS, ...(ENCODE_PRESETS[defaultPreset] || {}) };
    hostObj.advPreset = defaultPreset;
    hostObj.advTab = "video";
    hostObj.advCmd = "";
    hostObj.advCmdOpen = false;
    hostObj.advNotes = [];
  }
  if (!hostObj.advTab) hostObj.advTab = "video";
  return hostObj.adv;
}

export function encodePanelHtml(prefix, hostObj, presetIds, fileInfo) {
  const o = ensureAdvState(hostObj, presetIds[0] || "web_1080");
  const tab = hostObj.advTab || "video";
  const userPresets = state.settings?.user_presets || {};
  const isCopy = o.vcodec === "copy";
  const isProres = o.vcodec === "prores";
  const isHwCap = o.vcodec === "h264" || o.vcodec === "hevc";
  const [crfLo, crfHi] = CRF_RANGES[o.vcodec] || [0, 51];
  const canDepth = ["h264", "hevc", "vp9", "av1"].includes(o.vcodec) && !(o.vcodec === "h264" && o.encoder !== "cpu");
  const audioTracks = fileInfo?.audio_tracks || [];
  const subTracks = fileInfo?.sub_tracks || [];
  const p = esc(prefix);

  const tabBody = () => {
    if (tab === "video") {
      return `
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-vc">${esc(tOr("enc.vcodec", "Video codec"))}</label>
            <select id="${p}-vc" class="line-select" style="width:100%">
              ${VCODECS.map((c) => `<option value="${c}" ${o.vcodec === c ? "selected" : ""}>${esc(tOr(`enc.vc.${c}`, c.toUpperCase()))}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="${p}-cont">${esc(tOr("enc.container", "Container"))}</label>
            <select id="${p}-cont" class="line-select" style="width:100%">
              ${CONTAINERS.map((c) => `<option value="${c}" ${o.container === c ? "selected" : ""}>${c === "webm" ? "WebM" : c.toUpperCase()}</option>`).join("")}
            </select>
          </div>
          ${isHwCap ? `
            <div>
              <label class="field-label" for="${p}-enc">${esc(tOr("conv.encoder_l", "Encoder"))}</label>
              <select id="${p}-enc" class="line-select" style="width:100%">
                ${ENC_MODES.map((m) => `<option value="${m}" ${o.encoder === m ? "selected" : ""}>${esc(tOr(`enc.${m}`, m.toUpperCase()))}</option>`).join("")}
              </select>
            </div>` : ""}
          ${!isCopy && !isProres ? `
            <div>
              <label class="field-label" for="${p}-sp">${esc(tOr("enc.speed", "Encoder speed"))}</label>
              <select id="${p}-sp" class="line-select" style="width:100%">
                ${SPEEDS.map((s) => `<option value="${s}" ${o.speed === s ? "selected" : ""}>${esc(tOr(`enc.sp.${s}`, s))}</option>`).join("")}
              </select>
            </div>` : ""}
          ${isHwCap && o.encoder === "cpu" ? `
            <div>
              <label class="field-label" for="${p}-tune">${esc(tOr("enc.tune", "Tune"))}</label>
              <select id="${p}-tune" class="line-select" style="width:100%">
                ${TUNES.map((x) => `<option value="${x}" ${o.tune === x ? "selected" : ""}>${esc(tOr(`enc.tune.${x || "none"}`, x || "None"))}</option>`).join("")}
              </select>
            </div>` : ""}
          ${o.vcodec === "h264" && o.bitdepth === 8 ? `
            <div>
              <label class="field-label" for="${p}-prof">${esc(tOr("enc.profile", "Profile"))}</label>
              <select id="${p}-prof" class="line-select" style="width:100%">
                ${PROFILES.map(([k, lk, fb]) => `<option value="${k}" ${o.profile === k ? "selected" : ""}>${esc(lk ? tOr(lk, fb) : fb)}</option>`).join("")}
              </select>
            </div>` : ""}
          ${canDepth ? `
            <div>
              <label class="field-label" for="${p}-bd">${esc(tOr("enc.bitdepth", "Color depth"))}</label>
              <select id="${p}-bd" class="line-select" style="width:100%">
                <option value="8" ${o.bitdepth === 8 ? "selected" : ""}>8-bit</option>
                <option value="10" ${o.bitdepth === 10 ? "selected" : ""}>10-bit</option>
              </select>
            </div>` : ""}
          ${isProres ? `
            <div>
              <label class="field-label" for="${p}-pr">${esc(tOr("enc.prores", "ProRes profile"))}</label>
              <select id="${p}-pr" class="line-select" style="width:100%">
                ${PRORES_L.map((lbl, i) => `<option value="${i}" ${Number(o.prores_profile) === i ? "selected" : ""}>${lbl}</option>`).join("")}
              </select>
            </div>` : ""}
        </div>

        ${!isCopy && !isProres ? `
          <div style="margin-top:16px">
            <span class="field-label">${esc(tOr("enc.ratecontrol", "Rate control"))}</span>
            <div class="segmented" data-seg-key="${p}-rc" style="margin-bottom:12px">
              ${RC_MODES.map(([k, lk, fb]) => `<button type="button" class="seg-btn" data-ep-rc="${k}" aria-pressed="${o.rc === k}">${esc(tOr(lk, fb))}</button>`).join("")}
            </div>
            ${o.rc === "crf" ? `
              <div class="row-inline" style="gap:16px">
                <span class="mono muted-text" id="${p}-crfv" style="min-width:140px;font-size:0.8889rem">CRF ${o.crf} · ${esc(qWord(o.vcodec, o.crf))}</span>
                <input type="range" id="${p}-crf" class="range-slider" min="${crfLo}" max="${crfHi}" value="${o.crf}" style="flex:1" />
              </div>` : ""}
            ${o.rc === "abr" || o.rc === "2pass" ? `
              <div class="row-inline" style="gap:10px">
                <label class="muted-text" for="${p}-br" style="font-size:0.8889rem">${esc(tOr("enc.bitrate", "Bitrate"))}</label>
                <input type="number" id="${p}-br" class="line-input mono" min="100" max="200000" step="100" value="${o.bitrate}" style="width:118px" />
                <span class="muted-text mono" style="font-size:0.8519rem">kbps</span>
              </div>` : ""}
            ${o.rc === "size" ? `
              <div class="row-inline" style="gap:8px;flex-wrap:wrap">
                <label class="muted-text" for="${p}-tmb" style="font-size:0.8889rem">${esc(tOr("enc.target", "Target size"))}</label>
                <input type="number" id="${p}-tmb" class="line-input mono" min="0.5" max="100000" step="0.5" value="${o.target_mb}" style="width:100px" />
                <span class="muted-text mono" style="font-size:0.8519rem">MB</span>
                ${[8, 9.5, 25, 50, 100].map((v) => `<button type="button" class="btn-ghost mono" data-ep-mb="${v}" style="font-size:0.8148rem">${v} MB</button>`).join("")}
              </div>` : ""}
          </div>

          <div class="form-grid-2" style="margin-top:16px">
            <div>
              <label class="field-label" for="${p}-mr">${esc(tOr("enc.maxrate", "Max bitrate cap (kbps, 0 = off)"))}</label>
              <input type="number" id="${p}-mr" class="line-input mono" min="0" max="200000" step="500" value="${o.maxrate}" style="width:100%" />
            </div>
            <div>
              <label class="field-label" for="${p}-ki">${esc(tOr("enc.keyint", "Keyframe interval (s, 0 = auto)"))}</label>
              <input type="number" id="${p}-ki" class="line-input mono" min="0" max="20" step="0.5" value="${o.keyint}" style="width:100%" />
            </div>
            <div>
              <label class="field-label" for="${p}-fps">${esc(tOr("conv.fps", "Frame rate"))}</label>
              <select id="${p}-fps" class="line-select" style="width:100%">
                ${FPS_LIST.map((fv) => `<option value="${fv}" ${Number(o.fps) === fv ? "selected" : ""}>${fv === 0 ? esc(tOr("conv.same", "Same as source")) : `${fv} fps`}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="${p}-fm">${esc(tOr("enc.fps_mode", "FPS timing mode"))}</label>
              <select id="${p}-fm" class="line-select" style="width:100%">
                <option value="cfr" ${o.fps_mode === "cfr" ? "selected" : ""}>${esc(tOr("enc.cfr", "Constant (CFR)"))}</option>
                <option value="vfr" ${o.fps_mode === "vfr" ? "selected" : ""}>${esc(tOr("enc.vfr", "Variable (VFR)"))}</option>
              </select>
            </div>
          </div>` : isCopy ? `<p class="muted-text" style="margin:12px 0 0;font-size:0.8889rem">${esc(tOr("enc.copy_label", "Stream copy — video passes through untouched (instant, zero quality loss)."))}</p>` : ""}
      `;
    }

    if (tab === "picture") {
      if (isCopy) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.copy_label", "Picture options are disabled in Stream Copy mode."))}</p>`;
      return `
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-res">${esc(tOr("conv.resolution", "Resolution"))}</label>
            <select id="${p}-res" class="line-select" style="width:100%">
              ${RES_LIST.map((rv) => {
                const lbl = rv === 0 ? tOr("conv.same", "Same as source")
                  : rv === -1 ? tOr("enc.custom", "Custom…")
                  : `${rv}p${rv === 4320 ? " (8K)" : rv === 2160 ? " (4K)" : ""}`;
                return `<option value="${rv}" ${Number(o.res) === rv ? "selected" : ""}>${esc(lbl)}</option>`;
              }).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="${p}-rot">${esc(tOr("enc.rotate", "Rotate"))}</label>
            <select id="${p}-rot" class="line-select" style="width:100%">
              <option value="0" ${o.rotate === 0 ? "selected" : ""}>0°</option>
              <option value="90" ${o.rotate === 90 ? "selected" : ""}>90° ↻</option>
              <option value="180" ${o.rotate === 180 ? "selected" : ""}>180°</option>
              <option value="270" ${o.rotate === 270 ? "selected" : ""}>270° ↺</option>
            </select>
          </div>
          ${Number(o.res) === -1 ? `
            <div>
              <label class="field-label" for="${p}-w">${esc(tOr("enc.width", "Width (px, 0 = auto)"))}</label>
              <input type="number" id="${p}-w" class="line-input mono" min="0" max="16384" step="2" value="${o.width}" style="width:100%" />
            </div>
            <div>
              <label class="field-label" for="${p}-h">${esc(tOr("enc.height", "Height (px, 0 = auto)"))}</label>
              <input type="number" id="${p}-h" class="line-input mono" min="0" max="16384" step="2" value="${o.height}" style="width:100%" />
            </div>` : ""}
        </div>

        <div class="v3-toggle-stack" style="margin:14px 0">
          ${Number(o.res) === -1 ? toggleRowHtml(`${p}-pad`, tOr("enc.pad", "Pad with black bars to fit exact dimensions"), o.pad) : ""}
          ${toggleRowHtml(`${p}-noup`, tOr("enc.no_upscale", "Do not upscale smaller videos"), o.no_upscale)}
        </div>

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-crop">${esc(tOr("enc.crop", "Crop"))}</label>
            <select id="${p}-crop" class="line-select" style="width:100%">
              ${["none", "auto", "custom"].map((ck) => `<option value="${ck}" ${o.crop === ck ? "selected" : ""}>${esc(tOr(`enc.crop.${ck}`, ck))}</option>`).join("")}
            </select>
          </div>
        </div>
        ${o.crop === "custom" ? `
          <div class="ep-grid-4" style="margin-top:12px">
            ${[["crop_l", "enc.left", "Left"], ["crop_r", "enc.right", "Right"], ["crop_t", "enc.top", "Top"], ["crop_b", "enc.bottom", "Bottom"]].map(([k, lk, fb]) => `
              <div>
                <label class="field-label" for="${p}-${k}">${esc(tOr(lk, fb))}</label>
                <input type="number" id="${p}-${k}" class="line-input mono" min="0" max="4000" step="2" value="${o[k] || 0}" style="width:100%" />
              </div>`).join("")}
          </div>` : ""}

        <div class="row-inline" style="gap:24px;margin-top:14px;flex-wrap:wrap">
          ${toggleRowHtml(`${p}-hf`, tOr("enc.hflip", "Flip horizontally"), o.hflip)}
          ${toggleRowHtml(`${p}-vf`, tOr("enc.vflip", "Flip vertically"), o.vflip)}
        </div>
      `;
    }

    if (tab === "filters") {
      if (isCopy) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.copy_label", "Filters are disabled in Stream Copy mode."))}</p>`;
      const fmtS = (v) => (v > 0 ? `+${v}` : String(v));
      return `
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-di">${esc(tOr("enc.deinterlace", "Deinterlace"))}</label>
            <select id="${p}-di" class="line-select" style="width:100%">
              ${["off", "yadif", "bwdif"].map((x) => `<option value="${x}" ${o.deinterlace === x ? "selected" : ""}>${esc(tOr(`enc.f.${x}`, x))}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="${p}-dn">${esc(tOr("enc.denoise", "Denoise"))}</label>
            <select id="${p}-dn" class="line-select" style="width:100%">
              ${["off", "light", "medium", "strong"].map((x) => `<option value="${x}" ${o.denoise === x ? "selected" : ""}>${esc(tOr(`enc.f.${x}`, x))}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="${p}-sh">${esc(tOr("enc.sharpen", "Sharpen"))}</label>
            <select id="${p}-sh" class="line-select" style="width:100%">
              ${["off", "light", "medium"].map((x) => `<option value="${x}" ${o.sharpen === x ? "selected" : ""}>${esc(tOr(`enc.f.${x}`, x))}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="lut-sliders" style="margin-top:16px">
          ${[["brightness", "enc.brightness", "Brightness", -50, 50], ["contrast", "enc.contrast", "Contrast", -50, 50], ["saturation", "enc.saturation", "Saturation", -100, 100]].map(([k, lk, fb, lo, hi]) => `
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <span class="muted-text" style="font-size:0.8741rem">${esc(tOr(lk, fb))}</span>
                <span class="mono" id="${p}-fv-${k}" style="font-size:0.8296rem">${fmtS(o[k] || 0)}</span>
              </div>
              <input type="range" class="range-slider" data-ep-sl="${k}" min="${lo}" max="${hi}" value="${o[k] || 0}" style="width:100%" />
            </div>`).join("")}
        </div>
        <div class="v3-toggle-stack" style="margin-top:14px">
          ${toggleRowHtml(`${p}-tm`, tOr("enc.tonemap", "HDR → SDR tone mapping (Hable)"), o.tonemap)}
        </div>
      `;
    }

    if (tab === "audio") {
      return `
        <span class="field-label">${esc(tOr("enc.audio_tracks", "Audio tracks to keep"))}</span>
        <div class="ep-track-list" style="margin-bottom:14px">
          ${audioTracks.length ? audioTracks.map((tr) => {
            const on = o.audio_keep === null || o.audio_keep.includes(tr.index);
            const parts = [`${tr.index + 1}.`, (tr.lang || "und").toUpperCase(), `${(tr.codec || "?").toUpperCase()} ${chLabel(tr.channels)}`.trim()];
            if (tr.title) parts.push(tr.title);
            return `<label class="ep-track-item"><input type="checkbox" class="dd-chk" data-ep-atr="${tr.index}" ${on ? "checked" : ""} /><span>${esc(parts.join("  ·  "))}</span></label>`;
          }).join("") : `<span class="muted-text" style="font-size:0.8889rem">${esc(fileInfo ? tOr("enc.no_tracks", "No audio tracks found.") : tOr("enc.no_file_tracks", "Drop a video to pick individual tracks (all kept by default)."))}</span>`}
        </div>
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-ac">${esc(tOr("enc.acodec", "Audio codec"))}</label>
            <select id="${p}-ac" class="line-select" style="width:100%">
              ${ACODECS.map((a) => `<option value="${a}" ${o.acodec === a ? "selected" : ""}>${esc(tOr(`enc.ac.${a}`, a.toUpperCase()))}</option>`).join("")}
            </select>
          </div>
          ${["aac", "opus", "mp3", "ac3"].includes(o.acodec) ? `
            <div>
              <label class="field-label" for="${p}-ab">${esc(tOr("enc.abitrate", "Audio bitrate"))}</label>
              <select id="${p}-ab" class="line-select" style="width:100%">
                ${ABITRATES.map((b) => `<option value="${b}" ${Number(o.abitrate) === b ? "selected" : ""}>${b} kbps</option>`).join("")}
              </select>
            </div>` : ""}
          ${o.acodec !== "copy" ? `
            <div>
              <label class="field-label" for="${p}-ach">${esc(tOr("enc.channels", "Channels"))}</label>
              <select id="${p}-ach" class="line-select" style="width:100%">
                <option value="0" ${o.channels === 0 ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                <option value="1" ${o.channels === 1 ? "selected" : ""}>${esc(tOr("enc.mono", "Mono (1.0)"))}</option>
                <option value="2" ${o.channels === 2 ? "selected" : ""}>${esc(tOr("enc.stereo", "Stereo (2.0)"))}</option>
                <option value="6" ${o.channels === 6 ? "selected" : ""}>5.1 Surround</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="${p}-asr">${esc(tOr("enc.samplerate", "Sample rate"))}</label>
              <select id="${p}-asr" class="line-select" style="width:100%">
                <option value="0" ${o.samplerate === 0 ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                <option value="44100" ${o.samplerate === 44100 ? "selected" : ""}>44.1 kHz</option>
                <option value="48000" ${o.samplerate === 48000 ? "selected" : ""}>48 kHz</option>
              </select>
            </div>` : ""}
        </div>
      `;
    }

    if (tab === "subs") {
      return `
        <span class="field-label">${esc(tOr("enc.sub_tracks", "Embedded subtitle tracks"))}</span>
        <div class="ep-track-list" style="margin-bottom:14px">
          ${subTracks.length ? subTracks.map((tr) => {
            const on = o.subs_keep === null || o.subs_keep.includes(tr.index);
            const parts = [`${tr.index + 1}.`, (tr.lang || "und").toUpperCase(), (tr.codec || "?").toUpperCase()];
            if (tr.title) parts.push(tr.title);
            return `<label class="ep-track-item"><input type="checkbox" class="dd-chk" data-ep-str="${tr.index}" ${on ? "checked" : ""} /><span>${esc(parts.join("  ·  "))}</span></label>`;
          }).join("") : `<span class="muted-text" style="font-size:0.8889rem">${esc(fileInfo ? tOr("enc.no_tracks", "No subtitle tracks in file.") : tOr("enc.no_file_tracks", "Drop a video to choose subtitle tracks."))}</span>`}
        </div>
        <span class="field-label">${esc(tOr("enc.sub_mode", "Subtitle mode"))}</span>
        <div class="segmented" data-seg-key="${p}-sm" style="margin-bottom:14px">
          <button type="button" class="seg-btn" data-ep-sm="soft" aria-pressed="${o.sub_mode !== "burn"}">${esc(tOr("enc.sub.soft", "Soft track (toggleable)"))}</button>
          <button type="button" class="seg-btn" data-ep-sm="burn" aria-pressed="${o.sub_mode === "burn"}" ${isCopy ? "disabled" : ""}>${esc(tOr("enc.sub.burn", "Burn into video"))}</button>
        </div>
        <span class="field-label">${esc(tOr("enc.ext_subs", "External subtitle file (.srt / .ass / .vtt)"))}</span>
        <div class="row-inline" style="gap:8px">
          <input type="text" id="${p}-extsub" class="line-input mono" readonly value="${esc(o.ext_subs || "")}" placeholder="${esc(tOr("enc.ext_none", "None selected"))}" style="flex:1;font-size:0.8741rem" />
          <button type="button" class="btn-tool" id="${p}-picksub">${iconSpan("plus", "xs")}<span>${esc(tOr("enc.ext_pick", "Add file"))}</span></button>
          ${o.ext_subs ? `<button type="button" class="icon-btn xs" id="${p}-clrsub" aria-label="Clear">${iconSpan("x", "xs")}</button>` : ""}
        </div>
      `;
    }

    // Other tab
    return `
      <div class="v3-toggle-stack" style="margin-bottom:16px">
        ${toggleRowHtml(`${p}-meta`, tOr("enc.metadata", "Keep file metadata (title, tags, creation date)"), o.metadata)}
        ${toggleRowHtml(`${p}-chap`, tOr("enc.chapters", "Keep chapter markers"), o.chapters)}
        ${toggleRowHtml(`${p}-fast`, tOr("enc.faststart", "Optimize MP4/MOV for web streaming (+faststart)"), o.faststart)}
      </div>
      <div style="margin-bottom:14px">
        <label class="field-label" for="${p}-extra">${esc(tOr("enc.extra", "Extra FFmpeg flags"))}</label>
        <input type="text" id="${p}-extra" class="line-input mono" value="${esc(o.extra || "")}" placeholder="-x264-params aq-mode=3  -metadata title=&quot;My Video&quot;" style="width:100%;font-size:0.8889rem" />
      </div>
      <div class="row-inline" style="gap:8px">
        <button type="button" class="btn-tool" id="${p}-showcmd"><span class="mono" style="opacity:0.75">&gt;_</span><span>${esc(tOr("enc.show_cmd", "Preview FFmpeg command"))}</span></button>
      </div>
      ${hostObj.advCmdOpen ? `<pre class="ep-cmd-box mono" id="${p}-cmdbox">${esc(hostObj.advCmd || "…")}</pre>` : ""}
    `;
  };

  return `
    <div class="card encode-panel-card" id="${p}-card">
      <div class="row-inline" style="gap:10px;align-items:flex-end;margin-bottom:16px;flex-wrap:wrap">
        <div style="flex:1;min-width:240px">
          <label class="field-label" for="${p}-preset">${esc(tOr("enc.preset", "Preset"))}</label>
          <select id="${p}-preset" class="line-select" style="width:100%">
            <option value="" ${!hostObj.advPreset ? "selected" : ""}>${esc(tOr("enc.preset.custom", "Custom"))}</option>
            ${presetIds.map((pid) => `<option value="${pid}" ${hostObj.advPreset === pid ? "selected" : ""}>${esc(tOr(`preset.${pid}`, PRESET_FB[pid] || pid))}</option>`).join("")}
            ${Object.keys(userPresets).sort().map((nm) => `<option value="user:${esc(nm)}" ${hostObj.advPreset === `user:${nm}` ? "selected" : ""}>★ ${esc(nm)}</option>`).join("")}
          </select>
        </div>
        <button type="button" class="btn-ghost" id="${p}-psave" style="font-size:0.8889rem">${iconSpan("plus", "xs")} ${esc(tOr("enc.preset_save", "Save"))}</button>
        ${(hostObj.advPreset || "").startsWith("user:") ? `<button type="button" class="btn-ghost" id="${p}-pdel" style="font-size:0.8889rem;color:#ff8f8f">${iconSpan("x", "xs")} ${esc(tOr("enc.preset_delete", "Delete"))}</button>` : ""}
      </div>

      <div class="segmented compact-gap" data-seg-key="${p}-tabs" style="margin-bottom:18px">
        ${TABS.map(([k, lk, fb]) => `<button type="button" class="seg-btn" data-ep-tab="${k}" aria-pressed="${tab === k}">${esc(tOr(lk, fb))}</button>`).join("")}
      </div>

      <div class="ep-tab-body" id="${p}-body">${tabBody()}</div>
    </div>
  `;
}

export function bindEncodePanel(ws, prefix, hostObj, presetIds, fileInfo, rerender) {
  const card = document.getElementById(`${prefix}-card`);
  if (!card) return;
  const o = ensureAdvState(hostObj, presetIds[0] || "web_1080");
  const markCustom = () => { hostObj.advPreset = ""; const ps = document.getElementById(`${prefix}-preset`); if (ps) ps.value = ""; };
  const bindSel = (id, fn) => document.getElementById(`${prefix}-${id}`)?.addEventListener("change", (e) => { markCustom(); fn(e.target.value); });
  const bindNum = (id, fn) => document.getElementById(`${prefix}-${id}`)?.addEventListener("input", (e) => { markCustom(); fn(Number(e.target.value) || 0); });
  const bindTog = (id, key) => document.getElementById(`${prefix}-${id}`)?.addEventListener("click", () => { markCustom(); o[key] = !o[key]; sounds.toggle(o[key]); rerender(); });

  // Preset select / save / delete
  document.getElementById(`${prefix}-preset`)?.addEventListener("change", (e) => {
    const val = e.target.value;
    hostObj.advPreset = val;
    if (!val) { rerender(); return; }
    const keep = { audio_keep: o.audio_keep, subs_keep: o.subs_keep, ext_subs: o.ext_subs };
    if (val.startsWith("user:")) {
      const saved = state.settings?.user_presets?.[val.slice(5)] || {};
      hostObj.adv = { ...ENCODE_DEFAULTS, ...saved, ...keep };
    } else if (ENCODE_PRESETS[val]) {
      hostObj.adv = { ...ENCODE_DEFAULTS, ...ENCODE_PRESETS[val], ...keep };
    }
    sounds.click();
    rerender();
  });
  document.getElementById(`${prefix}-psave`)?.addEventListener("click", async () => {
    const nm = (window.prompt(tOr("enc.preset_name", "Preset name:")) || "").trim().slice(0, 40);
    if (!nm) return;
    const ups = { ...(state.settings?.user_presets || {}) };
    const snap = { ...o };
    delete snap.audio_keep; delete snap.subs_keep; delete snap.ext_subs;
    ups[nm] = snap;
    state.settings.user_presets = ups;
    hostObj.advPreset = `user:${nm}`;
    await invoke("save_settings", { patch: { user_presets: ups } }).catch(() => {});
    showToast(`${tOr("enc.preset_save", "Saved")}: ${nm}`);
    rerender();
  });
  document.getElementById(`${prefix}-pdel`)?.addEventListener("click", async () => {
    const val = hostObj.advPreset || "";
    if (!val.startsWith("user:")) return;
    const nm = val.slice(5);
    const ups = { ...(state.settings?.user_presets || {}) };
    delete ups[nm];
    state.settings.user_presets = ups;
    hostObj.advPreset = "";
    await invoke("save_settings", { patch: { user_presets: ups } }).catch(() => {});
    rerender();
  });

  // 6 Tabs
  card.querySelectorAll("[data-ep-tab]").forEach((b) => {
    b.addEventListener("click", () => { hostObj.advTab = b.dataset.epTab; sounds.click(); rerender(); });
  });

  // Video tab
  bindSel("vc", (v) => {
    o.vcodec = v;
    if (CRF_RANGES[v]) o.crf = CRF_RANGES[v][2];
    if (v === "prores" && (o.container === "mp4" || o.container === "webm")) o.container = "mov";
    if (o.container === "webm" && v !== "vp9" && v !== "av1") o.container = "mkv";
    rerender();
  });
  bindSel("cont", (v) => {
    o.container = v;
    if (v === "webm") { if (o.vcodec !== "vp9" && o.vcodec !== "av1") o.vcodec = "vp9"; o.acodec = "opus"; }
    rerender();
  });
  bindSel("enc", (v) => { o.encoder = v; rerender(); });
  bindSel("sp", (v) => { o.speed = v; });
  bindSel("tune", (v) => { o.tune = v; });
  bindSel("prof", (v) => { o.profile = v; });
  bindSel("bd", (v) => { o.bitdepth = Number(v) === 10 ? 10 : 8; rerender(); });
  bindSel("pr", (v) => { o.prores_profile = Number(v) || 0; });
  card.querySelectorAll("[data-ep-rc]").forEach((b) => {
    b.addEventListener("click", () => { markCustom(); o.rc = b.dataset.epRc; sounds.click(); rerender(); });
  });
  document.getElementById(`${prefix}-crf`)?.addEventListener("input", (e) => {
    markCustom();
    o.crf = Number(e.target.value);
    const el = document.getElementById(`${prefix}-crfv`);
    if (el) el.textContent = `CRF ${o.crf} · ${qWord(o.vcodec, o.crf)}`;
  });
  bindNum("br", (v) => { o.bitrate = Math.max(100, v); });
  bindNum("tmb", (v) => { o.target_mb = Math.max(0.5, v); });
  card.querySelectorAll("[data-ep-mb]").forEach((b) => {
    b.addEventListener("click", () => { markCustom(); o.target_mb = Number(b.dataset.epMb); sounds.click(); rerender(); });
  });
  bindNum("mr", (v) => { o.maxrate = Math.max(0, v); });
  bindNum("ki", (v) => { o.keyint = Math.max(0, v); });
  bindSel("fps", (v) => { o.fps = Number(v) || 0; });
  bindSel("fm", (v) => { o.fps_mode = v; });

  // Picture tab
  bindSel("res", (v) => { o.res = Number(v); rerender(); });
  bindSel("rot", (v) => { o.rotate = Number(v) || 0; });
  bindNum("w", (v) => { o.width = Math.max(0, Math.round(v)); });
  bindNum("h", (v) => { o.height = Math.max(0, Math.round(v)); });
  bindTog("pad", "pad");
  bindTog("noup", "no_upscale");
  bindSel("crop", (v) => { o.crop = v; rerender(); });
  for (const ck of ["crop_l", "crop_r", "crop_t", "crop_b"]) bindNum(ck, (v) => { o[ck] = Math.max(0, Math.round(v)); });
  bindTog("hf", "hflip");
  bindTog("vf", "vflip");

  // Filters tab
  bindSel("di", (v) => { o.deinterlace = v; });
  bindSel("dn", (v) => { o.denoise = v; });
  bindSel("sh", (v) => { o.sharpen = v; });
  card.querySelectorAll("[data-ep-sl]").forEach((sl) => {
    const k = sl.dataset.epSl;
    sl.addEventListener("input", () => {
      markCustom();
      o[k] = Number(sl.value);
      const lbl = document.getElementById(`${prefix}-fv-${k}`);
      if (lbl) lbl.textContent = o[k] > 0 ? `+${o[k]}` : String(o[k]);
    });
  });
  bindTog("tm", "tonemap");

  // Audio tab
  const syncTracks = (attr, list, key) => {
    const checks = [...card.querySelectorAll(`[${attr}]`)];
    if (!checks.length) return;
    const kept = checks.filter((c) => c.checked).map((c) => Number(c.getAttribute(attr)));
    o[key] = kept.length === list.length ? null : kept;
  };
  card.querySelectorAll("[data-ep-atr]").forEach((c) => c.addEventListener("change", () => syncTracks("data-ep-atr", fileInfo?.audio_tracks || [], "audio_keep")));
  bindSel("ac", (v) => { o.acodec = v; rerender(); });
  bindSel("ab", (v) => { o.abitrate = Number(v) || 192; });
  bindSel("ach", (v) => { o.channels = Number(v) || 0; });
  bindSel("asr", (v) => { o.samplerate = Number(v) || 0; });

  // Subtitles tab
  card.querySelectorAll("[data-ep-str]").forEach((c) => c.addEventListener("change", () => syncTracks("data-ep-str", fileInfo?.sub_tracks || [], "subs_keep")));
  card.querySelectorAll("[data-ep-sm]").forEach((b) => {
    b.addEventListener("click", () => { markCustom(); o.sub_mode = b.dataset.epSm; sounds.click(); rerender(); });
  });
  document.getElementById(`${prefix}-picksub`)?.addEventListener("click", async () => {
    const p = await pickFile({ title: tOr("enc.ext_subs", "Pick subtitle file"), filters: [{ name: "Subtitles", extensions: ["srt", "ass", "ssa", "vtt"] }] });
    if (p) { o.ext_subs = p; rerender(); }
  });
  document.getElementById(`${prefix}-clrsub`)?.addEventListener("click", () => { o.ext_subs = ""; rerender(); });

  // Other tab
  bindTog("meta", "metadata");
  bindTog("chap", "chapters");
  bindTog("fast", "faststart");
  document.getElementById(`${prefix}-extra`)?.addEventListener("input", (e) => { markCustom(); o.extra = e.target.value; });
  document.getElementById(`${prefix}-showcmd`)?.addEventListener("click", async () => {
    hostObj.advCmdOpen = true;
    try {
      const r = await invoke("cmd_preview_encode", { path: fileInfo?.path || null, opts: o });
      const noteTxt = r?.notes?.length ? `# ${r.notes.join(" | ")}\n` : "";
      hostObj.advCmd = `${noteTxt}${r?.command || "ffmpeg ..."}`;
    } catch (err) {
      hostObj.advCmd = `Error: ${err}`;
    }
    rerender();
  });

  syncAllRanges(card);
  syncSegmentedBars(card);
  upgradeSelects(card);
}
