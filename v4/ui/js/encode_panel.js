/**
 * Unified HandBrake-style 6-Tab Advanced Encoding Panel & Shared Preset Catalog.
 * Shared 1:1 by BOTH Classic and Advanced modes of Converter & Compressor —
 * switching Classic <-> Advanced preserves the exact selected preset & settings!
 */
import { invoke, pickFile } from "./ipc.js";
import { sounds, syncAllRanges, syncSegmentedBars, upgradeNumberInputs, upgradeSelects } from "./feel.js";
import { esc, iconSpan, showPromptDialog, showToast, state, tOr, toggleRowHtml } from "./core.js";

export const ENCODE_DEFAULTS = {
  container: "mp4", vcodec: "h264", encoder: "auto", speed: "medium", tune: "", profile: "auto", bitdepth: 8,
  prores_profile: 3, rc: "crf", crf: 22, bitrate: 6000, target_mb: 10.0, maxrate: 0, keyint: 0,
  fps: 0, fps_mode: "cfr",
  res: 0, width: 0, height: 0, pad: false, no_upscale: true,
  crop: "none", crop_l: 0, crop_r: 0, crop_t: 0, crop_b: 0, rotate: 0, hflip: false, vflip: false,
  deinterlace: "off", denoise: "off", sharpen: "off", brightness: 0, contrast: 0, saturation: 0, tonemap: false,
  audio_keep: null, acodec: "aac", abitrate: 192, channels: 0, samplerate: 0,
  subs_keep: null, sub_mode: "soft", ext_subs: "",
  metadata: true, chapters: true, faststart: true, extra: "",
};

export const AUDIO_ONLY_CONTAINERS = ["mp3", "ogg", "opus", "m4a", "wav", "flac", "aiff", "wma", "ac3"];
export const AUDIO_ONLY_FORMATS = ["mp3", "ogg", "opus", "m4a", "wav", "flac", "alac", "aiff", "wma", "ac3"];

/**
 * Unified preset catalog used identically in BOTH Classic & Advanced modes.
 * `classicFmt` maps Converter presets to Classic format selector values;
 * `compMode` maps Compressor presets to Classic compression mode (`light`|`balanced`|`strong`|`target`).
 */
export const ENCODE_PRESETS = {
  // --- Converter: General & Web ---
  mp4_standard:   { container: "mp4",  vcodec: "h264",  profile: "high", crf: 22, res: 0,    acodec: "aac",  abitrate: 192, faststart: true, classicFmt: "h264" },
  web_1080:       { container: "mp4",  vcodec: "h264",  profile: "high", crf: 23, res: 1080, keyint: 2, acodec: "aac", abitrate: 128, channels: 2, faststart: true, metadata: false, classicFmt: "h264" },
  web_720:        { container: "mp4",  vcodec: "h264",  profile: "high", crf: 24, res: 720,  keyint: 2, acodec: "aac", abitrate: 96,  channels: 2, faststart: true, metadata: false, classicFmt: "h264" },
  hevc_small:     { container: "mp4",  vcodec: "hevc",  crf: 24, res: 0, acodec: "aac", abitrate: 160, faststart: true, classicFmt: "hevc" },
  av1_compact:    { container: "mp4",  vcodec: "av1",   crf: 32, res: 0, acodec: "aac", abitrate: 160, faststart: true, classicFmt: "av1" },

  // --- Converter: YouTube & Social Media ---
  youtube_1080:   { container: "mp4",  vcodec: "h264",  speed: "slow", profile: "high", crf: 18, res: 1080, keyint: 2, acodec: "aac", abitrate: 320, faststart: true, classicFmt: "h264" },
  youtube_1440:   { container: "mp4",  vcodec: "hevc",  speed: "medium", crf: 19, res: 1440, keyint: 2, acodec: "aac", abitrate: 320, faststart: true, classicFmt: "hevc" },
  youtube_4k:     { container: "mp4",  vcodec: "hevc",  speed: "medium", crf: 19, res: 2160, keyint: 2, acodec: "aac", abitrate: 320, faststart: true, classicFmt: "hevc" },
  youtube_light:  { container: "mp4",  vcodec: "h264",  profile: "high", crf: 24, res: 1080, keyint: 2, acodec: "aac", abitrate: 160, faststart: true, classicFmt: "h264" },
  vertical:       { container: "mp4",  vcodec: "h264",  crf: 20, res: -1, width: 1080, height: 1920, pad: true, acodec: "aac", abitrate: 192, faststart: true, classicFmt: "h264" },
  instagram_1080: { container: "mp4",  vcodec: "h264",  profile: "main", crf: 22, res: 1080, fps: 30, acodec: "aac", abitrate: 128, channels: 2, faststart: true, classicFmt: "h264" },

  // --- Converter: Editing, Archive & Lossless ---
  edit:           { container: "mov",  vcodec: "prores", prores_profile: 3, acodec: "pcm", classicFmt: "prores" },
  edit_dnxhr:     { container: "mov",  vcodec: "dnxhr",  acodec: "pcm", classicFmt: "dnxhr" },
  archive:        { container: "mkv",  vcodec: "hevc",  speed: "slow", bitdepth: 10, crf: 21, acodec: "copy", classicFmt: "mkv_hevc", compMode: "balanced" },
  anime:          { container: "mkv",  vcodec: "hevc",  tune: "animation", bitdepth: 10, crf: 20, acodec: "copy", classicFmt: "mkv_hevc" },
  webm_vp9:       { container: "webm", vcodec: "vp9",   crf: 30, acodec: "opus", abitrate: 160, classicFmt: "vp9" },
  avi_compat:     { container: "avi",  vcodec: "mpeg4", crf: 20, acodec: "mp3", abitrate: 192, classicFmt: "avi" },
  remux_mp4:      { container: "mp4",  vcodec: "copy",  acodec: "copy", faststart: true, classicFmt: "mp4_copy" },
  remux_mkv:      { container: "mkv",  vcodec: "copy",  acodec: "copy", classicFmt: "mkv_copy" },

  // --- Converter: Audio Only (OGG, Opus, MP3, M4A, WAV, FLAC, ALAC, AIFF, WMA, AC3) ---
  audio_mp3:      { container: "mp3",  vcodec: "none",  acodec: "mp3",    abitrate: 320, classicFmt: "mp3" },
  audio_ogg:      { container: "ogg",  vcodec: "none",  acodec: "vorbis", abitrate: 192, classicFmt: "ogg" },
  audio_opus:     { container: "opus", vcodec: "none",  acodec: "opus",   abitrate: 128, classicFmt: "opus" },
  audio_m4a:      { container: "m4a",  vcodec: "none",  acodec: "aac",    abitrate: 256, classicFmt: "m4a" },
  audio_wav:      { container: "wav",  vcodec: "none",  acodec: "pcm",    classicFmt: "wav" },
  audio_flac:     { container: "flac", vcodec: "none",  acodec: "flac",   classicFmt: "flac" },
  audio_alac:     { container: "m4a",  vcodec: "none",  acodec: "alac",   classicFmt: "alac" },
  audio_aiff:     { container: "aiff", vcodec: "none",  acodec: "pcm",    classicFmt: "aiff" },
  audio_wma:      { container: "wma",  vcodec: "none",  acodec: "wmav2",  abitrate: 192, classicFmt: "wma" },
  audio_ac3:      { container: "ac3",  vcodec: "none",  acodec: "ac3",    abitrate: 384, classicFmt: "ac3" },

  // --- Converter: GIF ---
  quick_gif:      { container: "mp4",  vcodec: "h264",  crf: 22, res: 480, fps: 15, classicFmt: "gif", isGif: true },

  // --- Compressor: Quality & Size Balance ---
  comp_balanced:  { container: "mp4",  vcodec: "h264",  crf: 25, res: 0, acodec: "aac", abitrate: 128, faststart: true, compMode: "balanced" },
  comp_light:     { container: "mp4",  vcodec: "h264",  crf: 22, res: 0, acodec: "aac", abitrate: 192, faststart: true, compMode: "light" },
  comp_strong:    { container: "mp4",  vcodec: "h264",  crf: 30, res: 0, acodec: "aac", abitrate: 96,  faststart: true, compMode: "strong" },
  comp_hevc:      { container: "mp4",  vcodec: "hevc",  crf: 27, res: 0, acodec: "aac", abitrate: 128, faststart: true, compMode: "strong" },
  comp_av1:       { container: "mp4",  vcodec: "av1",   crf: 35, res: 0, acodec: "aac", abitrate: 128, faststart: true, compMode: "strong" },

  // --- Compressor: Fit Platform Size Limit ---
  discord:        { container: "mp4",  vcodec: "h264",  rc: "size", target_mb: 9.5,  res: 720,  acodec: "aac", abitrate: 96,  channels: 2, faststart: true, compMode: "target" },
  discord_50:     { container: "mp4",  vcodec: "h264",  rc: "size", target_mb: 48.0, res: 1080, acodec: "aac", abitrate: 128, channels: 2, faststart: true, compMode: "target" },
  whatsapp:       { container: "mp4",  vcodec: "h264",  rc: "size", target_mb: 15.0, profile: "main", res: 720, fps: 30, acodec: "aac", abitrate: 96, channels: 2, faststart: true, compMode: "target" },
  email_25:       { container: "mp4",  vcodec: "h264",  rc: "size", target_mb: 24.0, res: 1080, acodec: "aac", abitrate: 128, channels: 2, faststart: true, compMode: "target" },
  telegram_1080:  { container: "mp4",  vcodec: "h264",  crf: 26, res: 1080, acodec: "aac", abitrate: 128, channels: 2, faststart: true, compMode: "balanced" },

  // --- Compressor: Shrink for YouTube & Archive ---
  youtube_1080_sm:{ container: "mp4",  vcodec: "h264",  crf: 22, res: 1080, keyint: 2, acodec: "aac", abitrate: 192, faststart: true, compMode: "balanced" },
  youtube_1440_sm:{ container: "mp4",  vcodec: "hevc",  crf: 23, res: 1440, keyint: 2, acodec: "aac", abitrate: 192, faststart: true, compMode: "balanced" },
  youtube_4k_sm:  { container: "mp4",  vcodec: "hevc",  crf: 24, res: 2160, keyint: 2, acodec: "aac", abitrate: 192, faststart: true, compMode: "balanced" },
  comp_target:    { container: "mp4",  vcodec: "h264",  rc: "size", target_mb: 10.0, res: 0, acodec: "aac", abitrate: 128, faststart: true, compMode: "target" },
};

export const CONVERT_PRESET_GROUPS = [
  { labelKey: "enc.group.general", ids: ["mp4_standard", "web_1080", "web_720", "hevc_small", "av1_compact"] },
  { labelKey: "enc.group.social",  ids: ["youtube_1080", "youtube_1440", "youtube_4k", "youtube_light", "vertical", "instagram_1080"] },
  { labelKey: "enc.group.edit",    ids: ["edit", "edit_dnxhr", "archive", "anime", "webm_vp9", "avi_compat", "remux_mp4", "remux_mkv"] },
  { labelKey: "enc.group.audio",   ids: ["audio_mp3", "audio_ogg", "audio_opus", "audio_m4a", "audio_wav", "audio_flac", "audio_alac", "audio_aiff", "audio_wma", "audio_ac3"] },
  { labelKey: "enc.group.gif",     ids: ["quick_gif"] },
];

export const COMPRESS_PRESET_GROUPS = [
  { labelKey: "enc.group.quality",   ids: ["comp_balanced", "comp_light", "comp_strong", "comp_hevc", "comp_av1"] },
  { labelKey: "enc.group.limits",    ids: ["discord", "discord_50", "whatsapp", "email_25", "telegram_1080", "comp_target"] },
  { labelKey: "enc.group.yt_shrink", ids: ["youtube_1080_sm", "youtube_1440_sm", "youtube_4k_sm", "archive"] },
];

export const CONVERT_PRESETS = CONVERT_PRESET_GROUPS.flatMap((g) => g.ids);
export const COMPRESS_PRESETS = COMPRESS_PRESET_GROUPS.flatMap((g) => g.ids);

const TABS = [
  ["video", "enc.tab.video", "Video"],
  ["picture", "enc.tab.picture", "Picture"],
  ["filters", "enc.tab.filters", "Filters"],
  ["audio", "enc.tab.audio", "Audio"],
  ["subs", "enc.tab.subs", "Subtitles"],
  ["other", "enc.tab.other", "Other"],
];
const VCODECS = ["h264", "hevc", "av1", "vp9", "prores", "dnxhr", "mpeg4", "copy", "none"];
const VIDEO_CONTAINERS = ["mp4", "mkv", "mov", "webm", "avi", "ts"];
const ALL_CONTAINERS = [...VIDEO_CONTAINERS, ...AUDIO_ONLY_CONTAINERS];
const ENC_MODES = ["auto", "cpu", "nvenc", "amf", "qsv"];
const SPEEDS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"];
const TUNES = ["", "film", "animation", "grain", "stillimage", "fastdecode"];
const PROFILES = [["auto", "enc.auto_short", "Auto"], ["baseline", "", "Baseline"], ["main", "", "Main"], ["high", "", "High"]];
const PRORES_L = ["PROXY", "LT", "Standard", "HQ", "4444"];
const RC_MODES = [["crf", "enc.rc.crf", "Constant quality (CRF)"], ["abr", "enc.rc.abr", "Average bitrate"], ["2pass", "enc.rc.2pass", "2-pass bitrate"], ["size", "enc.rc.size", "Target size (MB)"]];
const FPS_LIST = [0, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, 144];
const RES_LIST = [0, 4320, 2160, 1440, 1080, 720, 576, 480, 360, 240, -1];
const ACODECS = ["aac", "opus", "mp3", "vorbis", "flac", "alac", "ac3", "wmav2", "pcm", "copy"];
const ABITRATES = [64, 96, 128, 160, 192, 256, 320, 384, 448, 640];
const CRF_RANGES = { h264: [0, 51, 22], hevc: [0, 51, 25], av1: [0, 63, 32], vp9: [0, 63, 30], mpeg4: [12, 34, 20] };

const chLabel = (n) => ({ 1: "mono", 2: "2.0", 6: "5.1", 8: "7.1" }[n] || (n ? `${n}ch` : ""));

export function presetLabel(pid) {
  return tOr(`preset.${pid}`, pid);
}

export function presetDescription(pid) {
  if (!pid || pid.startsWith("user:")) return "";
  const k = `preset.${pid}.desc`;
  const val = tOr(k, "");
  return val === k ? "" : val;
}

/** Shared grouped `<optgroup>` HTML so Classic and Advanced show 100% identical preset menus. */
export function presetOptionsHtml(groups, selectedId, userPresets = {}) {
  const customOpt = `<option value="" ${!selectedId ? "selected" : ""}>${esc(tOr("enc.preset.custom", "Custom"))}</option>`;
  const builtIn = groups
    .map(
      (g) => `
      <optgroup label="${esc(tOr(g.labelKey, g.labelKey))}">
        ${g.ids.map((pid) => `<option value="${pid}" ${selectedId === pid ? "selected" : ""}>${esc(presetLabel(pid))}</option>`).join("")}
      </optgroup>`
    )
    .join("");
  const userNames = Object.keys(userPresets || {}).sort();
  const userHtml = userNames.length
    ? `<optgroup label="${esc(tOr("tp.button", "Saved settings"))}">
        ${userNames.map((nm) => `<option value="user:${esc(nm)}" ${selectedId === `user:${nm}` ? "selected" : ""}>${esc(nm)}</option>`).join("")}
       </optgroup>`
    : "";
  return customOpt + builtIn + userHtml;
}

function qWord(vcodec, crf) {
  const high = vcodec === "av1" || vcodec === "vp9" ? 28 : 20;
  const med = vcodec === "av1" || vcodec === "vp9" ? 36 : 26;
  if (crf <= high - 4) return tOr("enc.q.excellent", "Near-lossless");
  if (crf <= high) return tOr("enc.q.high", "High");
  if (crf <= med) return tOr("enc.q.medium", "Balanced");
  return tOr("enc.q.low", "Small file");
}

function stripPresetMeta(raw) {
  const out = { ...raw };
  delete out.classicFmt;
  delete out.compMode;
  delete out.isGif;
  return out;
}

/** Map `hostObj.adv` back into Classic Converter/Compressor state fields cleanly. */
export function syncAdvToClassic(hostObj, kind) {
  const o = hostObj.adv;
  if (!o) return;
  hostObj.preset = hostObj.advPreset || "";
  if (kind === "convert") {
    if (hostObj.advPreset === "quick_gif") {
      hostObj.format = "gif";
    } else if (o.vcodec === "none" || AUDIO_ONLY_CONTAINERS.includes(o.container)) {
      if (o.container === "m4a" && o.acodec === "alac") hostObj.format = "alac";
      else if (o.container === "ogg") hostObj.format = "ogg";
      else if (AUDIO_ONLY_CONTAINERS.includes(o.container)) hostObj.format = o.container;
      else if (o.acodec === "vorbis") hostObj.format = "ogg";
      else if (o.acodec === "alac") hostObj.format = "alac";
      else if (o.acodec === "wmav2") hostObj.format = "wma";
      else if (o.acodec === "pcm") hostObj.format = "wav";
      else hostObj.format = o.acodec || "mp3";
    } else if (o.vcodec === "copy") {
      hostObj.format = o.container === "mp4" ? "mp4_copy" : "mkv_copy";
    } else if (o.vcodec === "prores") {
      hostObj.format = "prores";
    } else if (o.vcodec === "dnxhr") {
      hostObj.format = "dnxhr";
    } else if (o.vcodec === "vp9" || o.container === "webm") {
      hostObj.format = "vp9";
    } else if (o.vcodec === "av1") {
      hostObj.format = "av1";
    } else if (o.container === "avi" || o.vcodec === "mpeg4") {
      hostObj.format = "avi";
    } else if (o.container === "ts") {
      hostObj.format = "ts";
    } else if (o.container === "mkv") {
      hostObj.format = o.vcodec === "hevc" ? "mkv_hevc" : "mkv_h264";
    } else if (o.container === "mov") {
      hostObj.format = "mov_h264";
    } else {
      hostObj.format = o.vcodec === "hevc" ? "hevc" : "h264";
    }
    hostObj.crf = Math.max(12, Math.min(40, Number(o.crf || 22)));
    hostObj.resolution = o.res > 0 ? Number(o.res) : 0;
    hostObj.fps = o.fps > 0 ? Math.round(Number(o.fps)) : 0;
    hostObj.abitrate = Number(o.abitrate || 192);
    hostObj.encMode = o.encoder === "cpu" ? "cpu" : "auto";
  } else if (kind === "compress") {
    if (o.rc === "size") {
      hostObj.mode = "target";
      hostObj.targetMb = Math.max(0.5, Number(o.target_mb || 10));
    } else if (o.crf <= 23) {
      hostObj.mode = "light";
    } else if (o.crf >= 29) {
      hostObj.mode = "strong";
    } else {
      hostObj.mode = "balanced";
    }
    hostObj.crf = Number(o.crf || 25);
    hostObj.encMode = o.encoder === "cpu" ? "cpu" : "auto";
  }
}

/** Map Classic Converter/Compressor tweaks into `hostObj.adv` so switching to Advanced keeps everything. */
export function syncClassicToAdv(hostObj, kind) {
  const o = ensureAdvState(hostObj, kind === "compress" ? "comp_balanced" : "mp4_standard");
  if (kind === "convert") {
    const fmt = hostObj.format || "h264";
    const fmtMap = {
      h264:     { container: "mp4",  vcodec: "h264",   acodec: "aac" },
      hevc:     { container: "mp4",  vcodec: "hevc",   acodec: "aac" },
      av1:      { container: "mp4",  vcodec: "av1",    acodec: "aac" },
      mkv_h264: { container: "mkv",  vcodec: "h264",   acodec: "aac" },
      mkv_hevc: { container: "mkv",  vcodec: "hevc",   acodec: "aac" },
      mov_h264: { container: "mov",  vcodec: "h264",   acodec: "aac" },
      vp9:      { container: "webm", vcodec: "vp9",    acodec: "opus" },
      prores:   { container: "mov",  vcodec: "prores", acodec: "pcm" },
      dnxhr:    { container: "mov",  vcodec: "dnxhr",  acodec: "pcm" },
      avi:      { container: "avi",  vcodec: "mpeg4",  acodec: "mp3" },
      ts:       { container: "ts",   vcodec: "h264",   acodec: "aac" },
      mp4_copy: { container: "mp4",  vcodec: "copy",   acodec: "copy" },
      mkv_copy: { container: "mkv",  vcodec: "copy",   acodec: "copy" },
      mp3:      { container: "mp3",  vcodec: "none",   acodec: "mp3" },
      ogg:      { container: "ogg",  vcodec: "none",   acodec: "vorbis" },
      opus:     { container: "opus", vcodec: "none",   acodec: "opus" },
      m4a:      { container: "m4a",  vcodec: "none",   acodec: "aac" },
      wav:      { container: "wav",  vcodec: "none",   acodec: "pcm" },
      flac:     { container: "flac", vcodec: "none",   acodec: "flac" },
      alac:     { container: "m4a",  vcodec: "none",   acodec: "alac" },
      aiff:     { container: "aiff", vcodec: "none",   acodec: "pcm" },
      wma:      { container: "wma",  vcodec: "none",   acodec: "wmav2" },
      ac3:      { container: "ac3",  vcodec: "none",   acodec: "ac3" },
    };
    if (fmtMap[fmt]) Object.assign(o, fmtMap[fmt]);
    o.crf = Number(hostObj.crf ?? 22);
    if (o.res !== -1) o.res = Number(hostObj.resolution || 0);
    o.fps = Number(hostObj.fps || 0);
    o.abitrate = Number(hostObj.abitrate || 192);
    o.encoder = hostObj.encMode === "cpu" ? "cpu" : "auto";
  } else if (kind === "compress") {
    o.encoder = hostObj.encMode === "cpu" ? "cpu" : "auto";
    if (hostObj.mode === "target") {
      o.rc = "size";
      o.target_mb = Math.max(0.5, Number(hostObj.targetMb || 10));
    } else {
      o.rc = "crf";
      o.crf = hostObj.mode === "light" ? 22 : hostObj.mode === "strong" ? 30 : 25;
    }
  }
}

/** Apply a named built-in or user preset identically to BOTH Classic and Advanced state. */
export function applyPresetToHost(hostObj, pid, kind) {
  const o = ensureAdvState(hostObj, kind === "compress" ? "comp_balanced" : "mp4_standard");
  hostObj.advPreset = pid;
  hostObj.preset = pid;
  if (!pid) return;
  const keep = { audio_keep: o.audio_keep, subs_keep: o.subs_keep, ext_subs: o.ext_subs };
  if (pid.startsWith("user:")) {
    const saved = state.settings?.user_presets?.[pid.slice(5)] || {};
    hostObj.adv = { ...ENCODE_DEFAULTS, ...stripPresetMeta(saved), ...keep };
  } else if (ENCODE_PRESETS[pid]) {
    hostObj.adv = { ...ENCODE_DEFAULTS, ...stripPresetMeta(ENCODE_PRESETS[pid]), ...keep };
  }
  syncAdvToClassic(hostObj, kind);
}

export function ensureAdvState(hostObj, defaultPreset) {
  if (!hostObj.adv) {
    const def = hostObj.preset || defaultPreset;
    hostObj.adv = { ...ENCODE_DEFAULTS, ...stripPresetMeta(ENCODE_PRESETS[def] || {}) };
    hostObj.advPreset = def;
    hostObj.preset = def;
    hostObj.advTab = "video";
    hostObj.advCmd = "";
    hostObj.advCmdOpen = false;
    hostObj.advNotes = [];
  }
  if (!hostObj.advTab) hostObj.advTab = "video";
  return hostObj.adv;
}

export function encodePanelHtml(prefix, hostObj, presetGroups, fileInfo, kind = "convert") {
  const defaultPid = presetGroups[0]?.ids?.[0] || "mp4_standard";
  const o = ensureAdvState(hostObj, defaultPid);
  const tab = hostObj.advTab || "video";
  const userPresets = state.settings?.user_presets || {};
  const isAudioOnly = o.vcodec === "none" || AUDIO_ONLY_CONTAINERS.includes(o.container);
  const isCopy = o.vcodec === "copy";
  const isProres = o.vcodec === "prores";
  const isDnxhr = o.vcodec === "dnxhr";
  const isMpeg4 = o.vcodec === "mpeg4";
  const isHwCap = o.vcodec === "h264" || o.vcodec === "hevc";
  const [crfLo, crfHi] = CRF_RANGES[o.vcodec] || [0, 51];
  const canDepth = ["h264", "hevc", "vp9", "av1"].includes(o.vcodec) && !(o.vcodec === "h264" && o.encoder !== "cpu");
  const audioTracks = fileInfo?.audio_tracks || [];
  const subTracks = fileInfo?.sub_tracks || [];
  const p = esc(prefix);
  const desc = presetDescription(hostObj.advPreset);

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
              <optgroup label="Video">
                ${VIDEO_CONTAINERS.map((c) => `<option value="${c}" ${o.container === c ? "selected" : ""}>${c === "webm" ? "WebM" : c.toUpperCase()}</option>`).join("")}
              </optgroup>
              ${kind === "convert" ? `
              <optgroup label="${esc(tOr("enc.group.audio", "Audio Only"))}">
                ${AUDIO_ONLY_CONTAINERS.map((c) => `<option value="${c}" ${o.container === c ? "selected" : ""}>${c.toUpperCase()}</option>`).join("")}
              </optgroup>` : ""}
            </select>
          </div>
          ${isHwCap ? `
            <div>
              <label class="field-label" for="${p}-enc">${esc(tOr("conv.encoder_l", "Encoder"))}</label>
              <select id="${p}-enc" class="line-select" style="width:100%">
                ${ENC_MODES.map((m) => `<option value="${m}" ${o.encoder === m ? "selected" : ""}>${esc(tOr(`enc.${m}`, m.toUpperCase()))}</option>`).join("")}
              </select>
            </div>` : ""}
          ${!isAudioOnly && !isCopy && !isProres && !isDnxhr && !isMpeg4 ? `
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

        ${isAudioOnly ? `<p class="muted-text" style="margin:14px 0 0;font-size:0.8889rem">${esc(tOr("enc.audio_only_note", "Audio-only output. Video stream is stripped automatically."))}</p>` : ""}

        ${!isAudioOnly && !isCopy && !isProres && !isDnxhr ? `
          <div style="margin-top:16px">
            <span class="field-label">${esc(tOr("enc.ratecontrol", "Rate control"))}</span>
            <div class="segmented" data-seg-key="${p}-rc" style="margin-bottom:12px">
              ${RC_MODES.map(([k, lk, fb]) => `<button type="button" class="seg-btn" data-ep-rc="${k}" aria-pressed="${o.rc === k}">${esc(tOr(lk, fb))}</button>`).join("")}
            </div>
            ${o.rc === "crf" ? `
              <div class="row-inline" style="gap:16px">
                <span class="mono muted-text" id="${p}-crfv" style="min-width:140px;font-size:0.8889rem">CRF ${o.crf} · ${esc(qWord(o.vcodec, o.crf))}</span>
                <input type="range" id="${p}-crf" class="range-slider" aria-label="${esc(tOr("enc.quality", "Quality (CRF)"))}" min="${crfLo}" max="${crfHi}" value="${o.crf}" style="flex:1" />
              </div>` : ""}
            ${o.rc === "abr" || o.rc === "2pass" ? `
              <div class="row-inline" style="gap:10px">
                <label class="muted-text" for="${p}-br" style="font-size:0.8889rem">${esc(tOr("enc.bitrate", "Bitrate"))}</label>
                <input type="number" id="${p}-br" class="line-input mono" data-unit="kbps" min="100" max="200000" step="100" value="${o.bitrate}" style="width:154px" />
              </div>` : ""}
            ${o.rc === "size" ? `
              <div class="row-inline" style="gap:8px;flex-wrap:wrap">
                <label class="muted-text" for="${p}-tmb" style="font-size:0.8889rem">${esc(tOr("enc.target", "Target size"))}</label>
                <input type="number" id="${p}-tmb" class="line-input mono" data-unit="MB" min="0.5" max="100000" step="0.5" value="${o.target_mb}" style="width:130px" />
                ${[9.5, 15, 24, 48, 100].map((v) => `<button type="button" class="btn-ghost mono" data-ep-mb="${v}" style="font-size:0.8148rem">${v} MB</button>`).join("")}
              </div>` : ""}
          </div>

          <div class="form-grid-2" style="margin-top:16px">
            <div>
              <label class="field-label" for="${p}-mr">${esc(tOr("enc.maxrate", "Max bitrate cap (0 = off)"))}</label>
              <input type="number" id="${p}-mr" class="line-input mono" data-unit="kbps" min="0" max="200000" step="500" value="${o.maxrate}" style="width:168px" />
            </div>
            <div>
              <label class="field-label" for="${p}-ki">${esc(tOr("enc.keyint", "Keyframe interval (0 = auto)"))}</label>
              <input type="number" id="${p}-ki" class="line-input mono" data-unit="s" min="0" max="20" step="0.5" value="${o.keyint}" style="width:144px" />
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
          </div>` : isCopy ? `<p class="muted-text" style="margin:12px 0 0;font-size:0.8889rem">${esc(tOr("enc.copy_label", "Stream copy"))}</p>` : ""}
      `;
    }

    if (tab === "picture") {
      if (isAudioOnly) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.audio_only_note", "Audio-only output."))}</p>`;
      if (isCopy) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.copy_label", "Stream copy"))}</p>`;
      return `
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-res">${esc(tOr("conv.resolution", "Resolution"))}</label>
            <select id="${p}-res" class="line-select" style="width:100%">
              ${RES_LIST.map((rv) => {
                const lbl = rv === 0 ? tOr("conv.same", "Same as source")
                  : rv === -1 ? tOr("enc.custom", "Custom…")
                  : `${rv}p${rv === 4320 ? " (8K)" : rv === 2160 ? " (4K)" : rv === 1440 ? " (2K)" : ""}`;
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
              <label class="field-label" for="${p}-w">${esc(tOr("enc.width", "Width"))}</label>
              <input type="number" id="${p}-w" class="line-input mono" data-unit="px" min="0" max="16384" step="2" value="${o.width}" style="width:152px" />
            </div>
            <div>
              <label class="field-label" for="${p}-h">${esc(tOr("enc.height", "Height"))}</label>
              <input type="number" id="${p}-h" class="line-input mono" data-unit="px" min="0" max="16384" step="2" value="${o.height}" style="width:152px" />
            </div>` : ""}
        </div>

        <div class="v3-toggle-stack" style="margin:14px 0">
          ${Number(o.res) === -1 ? toggleRowHtml(`${p}-pad`, tOr("enc.pad", "Pad with black bars"), o.pad) : ""}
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
                <input type="number" id="${p}-${k}" class="line-input mono" data-unit="px" min="0" max="4000" step="2" value="${o[k] || 0}" style="width:100%" />
              </div>`).join("")}
          </div>` : ""}

        <div class="row-inline" style="gap:24px;margin-top:14px;flex-wrap:wrap">
          ${toggleRowHtml(`${p}-hf`, tOr("enc.hflip", "Flip horizontally"), o.hflip)}
          ${toggleRowHtml(`${p}-vf`, tOr("enc.vflip", "Flip vertically"), o.vflip)}
        </div>
      `;
    }

    if (tab === "filters") {
      if (isAudioOnly) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.audio_only_note", "Audio-only output."))}</p>`;
      if (isCopy) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.copy_label", "Stream copy"))}</p>`;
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
              <input type="range" class="range-slider" data-ep-sl="${k}" aria-label="${esc(tOr(lk, fb))}" min="${lo}" max="${hi}" value="${o[k] || 0}" style="width:100%" />
            </div>`).join("")}
        </div>
        <div class="v3-toggle-stack" style="margin-top:14px">
          ${toggleRowHtml(`${p}-tm`, tOr("enc.tonemap", "HDR → SDR"), o.tonemap)}
        </div>
      `;
    }

    if (tab === "audio") {
      return `
        ${!isAudioOnly ? `
        <span class="field-label">${esc(tOr("enc.audio_tracks", "Audio tracks to keep"))}</span>
        <div class="ep-track-list" style="margin-bottom:14px">
          ${audioTracks.length ? audioTracks.map((tr) => {
            const on = o.audio_keep === null || o.audio_keep.includes(tr.index);
            const parts = [`${tr.index + 1}.`, (tr.lang || "und").toUpperCase(), `${(tr.codec || "?").toUpperCase()} ${chLabel(tr.channels)}`.trim()];
            if (tr.title) parts.push(tr.title);
            return `<label class="ep-track-item"><input type="checkbox" class="dd-chk" data-ep-atr="${tr.index}" ${on ? "checked" : ""} /><span>${esc(parts.join("  ·  "))}</span></label>`;
          }).join("") : `<span class="muted-text" style="font-size:0.8889rem">${esc(fileInfo ? tOr("enc.no_tracks", "No audio tracks found.") : tOr("enc.no_file_tracks", "Drop a file to choose audio tracks."))}</span>`}
        </div>` : ""}
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="${p}-ac">${esc(tOr("enc.acodec", "Audio codec"))}</label>
            <select id="${p}-ac" class="line-select" style="width:100%">
              ${ACODECS.map((a) => `<option value="${a}" ${o.acodec === a ? "selected" : ""}>${esc(tOr(`enc.ac.${a}`, a.toUpperCase()))}</option>`).join("")}
            </select>
          </div>
          ${["aac", "opus", "mp3", "vorbis", "ac3", "wmav2"].includes(o.acodec) ? `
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
                <option value="1" ${o.channels === 1 ? "selected" : ""}>${esc(tOr("enc.mono", "Mono"))}</option>
                <option value="2" ${o.channels === 2 ? "selected" : ""}>${esc(tOr("enc.stereo", "Stereo"))}</option>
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
      if (isAudioOnly) return `<p class="muted-text" style="margin:4px 0;font-size:0.9185rem">${esc(tOr("enc.audio_only_note", "Audio-only output."))}</p>`;
      return `
        <span class="field-label">${esc(tOr("enc.sub_tracks", "Embedded subtitle tracks"))}</span>
        <div class="ep-track-list" style="margin-bottom:14px">
          ${subTracks.length ? subTracks.map((tr) => {
            const on = o.subs_keep === null || o.subs_keep.includes(tr.index);
            const parts = [`${tr.index + 1}.`, (tr.lang || "und").toUpperCase(), (tr.codec || "?").toUpperCase()];
            if (tr.title) parts.push(tr.title);
            return `<label class="ep-track-item"><input type="checkbox" class="dd-chk" data-ep-str="${tr.index}" ${on ? "checked" : ""} /><span>${esc(parts.join("  ·  "))}</span></label>`;
          }).join("") : `<span class="muted-text" style="font-size:0.8889rem">${esc(fileInfo ? tOr("enc.no_tracks", "No subtitle tracks in file.") : tOr("enc.no_file_tracks", "Drop a file to choose subtitle tracks."))}</span>`}
        </div>
        <span class="field-label">${esc(tOr("enc.sub_mode", "Subtitle mode"))}</span>
        <div class="segmented" data-seg-key="${p}-sm" style="margin-bottom:14px">
          <button type="button" class="seg-btn" data-ep-sm="soft" aria-pressed="${o.sub_mode !== "burn"}">${esc(tOr("enc.sub.soft", "Soft track"))}</button>
          <button type="button" class="seg-btn" data-ep-sm="burn" aria-pressed="${o.sub_mode === "burn"}" ${isCopy ? "disabled" : ""}>${esc(tOr("enc.sub.burn", "Burn into video"))}</button>
        </div>
        <span class="field-label">${esc(tOr("enc.ext_subs", "External subtitle file"))}</span>
        <div class="row-inline" style="gap:8px">
          <input type="text" id="${p}-extsub" class="line-input mono" aria-label="${esc(tOr("enc.ext_subs", "External subtitle file"))}" readonly value="${esc(o.ext_subs || "")}" placeholder="${esc(tOr("enc.ext_none", "None (.srt / .ass / .vtt)"))}" style="flex:1;font-size:0.8741rem" />
          <button type="button" class="btn-tool" id="${p}-picksub">${iconSpan("plus", "xs")}<span>${esc(tOr("enc.ext_pick", "Choose…"))}</span></button>
          ${o.ext_subs ? `<button type="button" class="icon-btn xs" id="${p}-clrsub" aria-label="${esc(tOr("common.clear", "Clear"))}">${iconSpan("x", "xs")}</button>` : ""}
        </div>
      `;
    }

    // Other tab
    return `
      <div class="v3-toggle-stack" style="margin-bottom:16px">
        ${toggleRowHtml(`${p}-meta`, tOr("enc.metadata", "Keep file metadata"), o.metadata)}
        ${!isAudioOnly ? toggleRowHtml(`${p}-chap`, tOr("enc.chapters", "Keep chapter markers"), o.chapters) : ""}
        ${!isAudioOnly ? toggleRowHtml(`${p}-fast`, tOr("enc.faststart", "Optimize for web (+faststart)"), o.faststart) : ""}
      </div>
      <div style="margin-bottom:14px">
        <label class="field-label" for="${p}-extra">${esc(tOr("enc.extra", "Extra FFmpeg flags"))}</label>
        <input type="text" id="${p}-extra" class="line-input mono" value="${esc(o.extra || "")}" placeholder="-x264-params aq-mode=3" style="width:100%;font-size:0.8889rem" />
      </div>
      <div class="row-inline" style="gap:8px">
        <button type="button" class="btn-tool" id="${p}-showcmd"><span class="mono" style="opacity:0.75">&gt;_</span><span>${esc(tOr("enc.show_cmd", "Preview FFmpeg command"))}</span></button>
      </div>
      ${hostObj.advCmdOpen ? `<pre class="ep-cmd-box mono" id="${p}-cmdbox">${esc(hostObj.advCmd || "…")}</pre>` : ""}
    `;
  };

  return `
    <div class="card encode-panel-card" id="${p}-card">
      <div class="row-inline" style="gap:10px;align-items:flex-end;margin-bottom:${desc ? "6px" : "16px"};flex-wrap:wrap">
        <div style="flex:1;min-width:240px">
          <label class="field-label" for="${p}-preset">${esc(tOr("enc.quick_preset", "Ready-made preset"))}</label>
          <select id="${p}-preset" class="line-select" style="width:100%">
            ${presetOptionsHtml(presetGroups, hostObj.advPreset || "", userPresets)}
          </select>
        </div>
        <button type="button" class="btn-ghost" id="${p}-psave" style="font-size:0.8889rem">${iconSpan("plus", "xs")} ${esc(tOr("enc.preset_save", "Save preset"))}</button>
        ${(hostObj.advPreset || "").startsWith("user:") ? `<button type="button" class="btn-ghost" id="${p}-pdel" style="font-size:0.8889rem;color:#ff8f8f">${iconSpan("x", "xs")} ${esc(tOr("enc.preset_delete", "Delete"))}</button>` : ""}
      </div>
      ${desc ? `<p class="muted-text" style="margin:0 0 16px;font-size:0.88rem">${esc(desc)}</p>` : ""}

      <div class="segmented compact-gap" data-seg-key="${p}-tabs" style="margin-bottom:18px">
        ${TABS.map(([k, lk, fb]) => `<button type="button" class="seg-btn" data-ep-tab="${k}" aria-pressed="${tab === k}">${esc(tOr(lk, fb))}</button>`).join("")}
      </div>

      <div class="ep-tab-body" id="${p}-body">${tabBody()}</div>
    </div>
  `;
}

export function bindEncodePanel(ws, prefix, hostObj, presetGroups, fileInfo, rerender, kind = "convert") {
  const card = document.getElementById(`${prefix}-card`);
  if (!card) return;
  const defaultPid = presetGroups[0]?.ids?.[0] || "mp4_standard";
  const o = ensureAdvState(hostObj, defaultPid);
  const markCustom = () => {
    hostObj.advPreset = "";
    hostObj.preset = "";
    const ps = document.getElementById(`${prefix}-preset`);
    if (ps) ps.value = "";
  };
  const bindSel = (id, fn) => document.getElementById(`${prefix}-${id}`)?.addEventListener("change", (e) => { markCustom(); fn(e.target.value); syncAdvToClassic(hostObj, kind); });
  const bindNum = (id, fn) => document.getElementById(`${prefix}-${id}`)?.addEventListener("input", (e) => { markCustom(); fn(Number(e.target.value) || 0); syncAdvToClassic(hostObj, kind); });
  const bindTog = (id, key) => document.getElementById(`${prefix}-${id}`)?.addEventListener("click", () => { markCustom(); o[key] = !o[key]; syncAdvToClassic(hostObj, kind); sounds.toggle(o[key]); rerender(); });

  // Preset select / save / delete
  document.getElementById(`${prefix}-preset`)?.addEventListener("change", (e) => {
    applyPresetToHost(hostObj, e.target.value, kind);
    sounds.click();
    rerender();
  });
  document.getElementById(`${prefix}-psave`)?.addEventListener("click", async () => {
    const raw = await showPromptDialog({
      title: tOr("enc.preset_save", "Save preset"),
      message: tOr("enc.preset_name", "Preset name"),
      placeholder: "YouTube 4K",
      maxLength: 40,
      confirmText: tOr("dlg.save", "Save"),
    });
    const nm = (raw || "").trim().slice(0, 40);
    if (!nm) return;
    const ups = { ...(state.settings?.user_presets || {}) };
    const snap = { ...o };
    delete snap.audio_keep; delete snap.subs_keep; delete snap.ext_subs;
    ups[nm] = snap;
    state.settings.user_presets = ups;
    hostObj.advPreset = `user:${nm}`;
    hostObj.preset = `user:${nm}`;
    await invoke("save_settings", { patch: { user_presets: ups } }).catch(() => {});
    showToast(`${tOr("tp.saved_toast", "Saved")}: ${nm}`);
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
    hostObj.preset = "";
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
    if (v === "none") {
      if (!AUDIO_ONLY_CONTAINERS.includes(o.container)) {
        o.container = o.acodec === "vorbis" ? "ogg" : o.acodec === "mp3" ? "mp3" : o.acodec === "opus" ? "opus" : o.acodec === "flac" ? "flac" : o.acodec === "pcm" ? "wav" : "m4a";
      }
    } else {
      if (AUDIO_ONLY_CONTAINERS.includes(o.container)) o.container = "mp4";
      if (CRF_RANGES[v]) o.crf = CRF_RANGES[v][2];
      if ((v === "prores" || v === "dnxhr") && o.container !== "mov" && o.container !== "mkv") o.container = "mov";
      if (o.container === "webm" && v !== "vp9" && v !== "av1") o.container = "mkv";
    }
    rerender();
  });
  bindSel("cont", (v) => {
    o.container = v;
    if (AUDIO_ONLY_CONTAINERS.includes(v)) {
      o.vcodec = "none";
      if (v === "mp3") o.acodec = "mp3";
      else if (v === "ogg" && o.acodec !== "vorbis" && o.acodec !== "opus") o.acodec = "vorbis";
      else if (v === "opus") o.acodec = "opus";
      else if (v === "flac") o.acodec = "flac";
      else if (v === "wav" || v === "aiff") o.acodec = "pcm";
      else if (v === "wma") o.acodec = "wmav2";
      else if (v === "ac3") o.acodec = "ac3";
      else if (v === "m4a" && o.acodec !== "aac" && o.acodec !== "alac") o.acodec = "aac";
    } else {
      if (o.vcodec === "none") o.vcodec = "h264";
      if (v === "webm") { if (o.vcodec !== "vp9" && o.vcodec !== "av1") o.vcodec = "vp9"; o.acodec = "opus"; }
    }
    rerender();
  });
  bindSel("enc", (v) => { o.encoder = v; rerender(); });
  bindSel("sp", (v) => { o.speed = v; });
  bindSel("tune", (v) => { o.tune = v; });
  bindSel("prof", (v) => { o.profile = v; });
  bindSel("bd", (v) => { o.bitdepth = Number(v) === 10 ? 10 : 8; rerender(); });
  bindSel("pr", (v) => { o.prores_profile = Number(v) || 0; });
  card.querySelectorAll("[data-ep-rc]").forEach((b) => {
    b.addEventListener("click", () => { markCustom(); o.rc = b.dataset.epRc; syncAdvToClassic(hostObj, kind); sounds.click(); rerender(); });
  });
  document.getElementById(`${prefix}-crf`)?.addEventListener("input", (e) => {
    markCustom();
    o.crf = Number(e.target.value);
    syncAdvToClassic(hostObj, kind);
    const el = document.getElementById(`${prefix}-crfv`);
    if (el) el.textContent = `CRF ${o.crf} · ${qWord(o.vcodec, o.crf)}`;
  });
  bindNum("br", (v) => { o.bitrate = Math.max(100, v); });
  bindNum("tmb", (v) => { o.target_mb = Math.max(0.5, v); });
  card.querySelectorAll("[data-ep-mb]").forEach((b) => {
    b.addEventListener("click", () => { markCustom(); o.target_mb = Number(b.dataset.epMb); syncAdvToClassic(hostObj, kind); sounds.click(); rerender(); });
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
  upgradeNumberInputs(card);
}
