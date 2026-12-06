/**
 * Amara Suite v4.0 — Exact 1:1 v3.0.0 Media Pages:
 *  - Video Download (`02_download.png`)
 *  - Codec Converter (`03_convert.png`)
 *  - File Compressor (`04_compress.png`)
 *  - Cut & Trim Studio (`05_cut.png` + `05_cut_trim.webp` — filmstrip, hover preview bubble, mirrored waveform, volume, undo/redo)
 *  - Speed & Loop (`06_speed.png`)
 *  - Vertical Video 9:16 (`07_vertical.png`)
 *  - GIF Studio (`08_gif.png`)
 *  - Audio Normalize (`12_normalize.png`)
 */
import { asBytes, fileToUrl, invoke, isTauri, openExternal, pickFile } from "../ipc.js";
import { audioCardSlotHtml, mountAudioCard } from "../waveform.js";
import { COMPRESS_PRESETS, CONVERT_PRESETS, bindEncodePanel, encodePanelHtml, ensureAdvState } from "../encode_panel.js";
import { shakeError, sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EXTS,
  VIDEO_EXTS,
  advDetailsHtml,
  bindJobFooter,
  bindPresetMenu,
  dropZoneHtml,
  esc,
  executeToolJob,
  fileChipHtml,
  fmtDur,
  fmtDurPrecise,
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

async function pickSingleMedia(exts) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) {
    if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
    return null;
  }
  return invoke("cmd_probe_media", { path: p });
}

async function pasteClipboard() {
  try {
    if (navigator.clipboard?.readText) return (await navigator.clipboard.readText()) || "";
  } catch {}
  return "";
}

/* =========================================================================
   1. VIDEO DOWNLOAD (`02_download.png`)
   ========================================================================= */
export function renderDownload(ws) {
  const d = state.download;
  const slot = state.jobs.download;
  const qualities = [
    ["best", tOr("dl.q.best", "Best")],
    ["4k", "4K"],
    ["1440", "1440p"],
    ["1080", "1080p"],
    ["720", "720p"],
    ["480", "480p"],
    ["mp3", "MP3"],
    ["wav", "WAV"],
  ];
  const curQ = qualities.some(([k]) => k === d.quality) ? d.quality : "1080";
  d.quality = curQ;
  const yt = state.ytdlp;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("download", { presets: true })}

      <div class="card">
        <div class="dl-url-row">
          <input type="text" id="dl-url" class="line-input" value="${esc(d.url)}"
            placeholder="${esc(tOr("dl.url_ph", "Paste a video link… (YouTube, TikTok, Instagram, X…)"))}" autocomplete="off" />
          <button type="button" class="btn-ghost" id="dl-paste">${esc(tOr("common.paste", "Paste"))}</button>
        </div>

        ${
          d.meta
            ? `
            <div class="meta-banner">
              <div style="min-width:0">
                <span class="recent-name">${esc(d.meta.title)}</span>
                <span class="recent-meta">${esc(d.meta.uploader || d.meta.extractor || "")}${d.meta.duration ? ` · ${fmtDur(d.meta.duration)}` : ""}${d.meta.is_playlist ? ` · Playlist (${d.meta.playlist_count || "?"})` : ""}</span>
              </div>
              <button type="button" class="icon-btn xs" id="dl-meta-clr" aria-label="Clear">${iconSpan("x", "xs")}</button>
            </div>`
            : !d.url.trim()
              ? `<div class="dl-demo-stage"><canvas data-demo="download" data-w="224" data-h="104" style="border-radius:10px" aria-hidden="true"></canvas></div>`
              : `<div class="row-inline" style="margin:-8px 0 14px;justify-content:space-between">
                   <span class="muted-text" style="font-size:12px">${d.fetching ? esc(t("common.reading")) : esc(tOr("dl.ready_check", "Press Enter or click Check to inspect metadata"))}</span>
                   <button type="button" class="btn-ghost" id="dl-check" ${d.fetching ? "disabled" : ""}>${esc(tOr("dl.check", "Check"))}</button>
                 </div>`
        }

        <span class="field-label">${esc(tOr("dl.quality", "Quality"))}</span>
        <div class="segmented" data-seg-key="dl-q">
          ${qualities.map(([k, lbl]) => `<button type="button" class="seg-btn" data-dq="${k}" aria-pressed="${curQ === k}">${esc(lbl)}</button>`).join("")}
        </div>

        <div class="row-inline" style="gap:28px;margin-top:6px">
          ${toggleRowHtml("dl-pl", tOr("dl.playlist", "Download the whole playlist"), d.playlist)}
          ${toggleRowHtml("dl-h264", tOr("dl.h264", "Convert to H.264 (works in After Effects, Premiere)"), d.h264)}
        </div>

        ${advDetailsHtml(
          tOr("common.advanced", "Advanced"),
          `
          <div class="dl-kicker">${esc(tOr("dl.sec.video", "Video"))}</div>
          <div class="form-grid-2" style="margin-bottom:14px">
            <div>
              <label class="field-label" for="dl-cont">${esc(tOr("dl.container", "Container"))}</label>
              <select id="dl-cont" class="line-select" style="width:100%">
                <option value="mp4" ${(d.container || "mp4") === "mp4" ? "selected" : ""}>MP4</option>
                <option value="mkv" ${d.container === "mkv" ? "selected" : ""}>MKV</option>
                <option value="webm" ${d.container === "webm" ? "selected" : ""}>WebM</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-vc">${esc(tOr("dl.vcodec", "Preferred codec"))}</label>
              <select id="dl-vc" class="line-select" style="width:100%">
                <option value="auto" ${(d.vcodec || "auto") === "auto" ? "selected" : ""}>${esc(tOr("dl.vc.auto", "Auto (best available)"))}</option>
                <option value="h264" ${d.vcodec === "h264" ? "selected" : ""}>${esc(tOr("dl.vc.h264", "H.264 (AVC)"))}</option>
                <option value="vp9" ${d.vcodec === "vp9" ? "selected" : ""}>${esc(tOr("dl.vc.vp9", "VP9"))}</option>
                <option value="av1" ${d.vcodec === "av1" ? "selected" : ""}>${esc(tOr("dl.vc.av1", "AV1"))}</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-mfps">${esc(tOr("dl.max_fps", "Max source FPS"))}</label>
              <select id="dl-mfps" class="line-select" style="width:100%">
                <option value="0" ${!(d.maxFps) ? "selected" : ""}>${esc(tOr("dl.fps.any", "Any FPS"))}</option>
                <option value="60" ${d.maxFps === 60 ? "selected" : ""}>≤ 60 fps</option>
                <option value="30" ${d.maxFps === 30 ? "selected" : ""}>≤ 30 fps</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-ofps">${esc(tOr("dl.out_fps", "Output FPS"))}</label>
              <select id="dl-ofps" class="line-select" style="width:100%">
                <option value="0" ${!(d.outFps) ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                <option value="24" ${d.outFps === 24 ? "selected" : ""}>24 fps</option>
                <option value="30" ${d.outFps === 30 ? "selected" : ""}>30 fps</option>
                <option value="60" ${d.outFps === 60 ? "selected" : ""}>60 fps</option>
              </select>
            </div>
          </div>

          <div class="dl-kicker">${esc(tOr("dl.sec.audio", "Audio"))}</div>
          <div class="form-grid-2" style="margin-bottom:14px">
            <div>
              <label class="field-label" for="dl-afmt">${esc(tOr("dl.audio_fmt", "Audio format"))}</label>
              <select id="dl-afmt" class="line-select" style="width:100%">
                <option value="same" ${(d.audioFmt || "same") === "same" ? "selected" : ""}>${esc(tOr("dl.a.same", "Original / automatic"))}</option>
                ${[["mp3","MP3"],["m4a","M4A (AAC)"],["opus","OPUS"],["flac","FLAC"],["wav","WAV"],["vorbis","OGG (Vorbis)"],["aac","AAC"],["alac","ALAC"]].map(([k,l]) => `<option value="${k}" ${d.audioFmt === k ? "selected" : ""}>${l}</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-abr">${esc(tOr("enc.abitrate", "Audio bitrate"))}</label>
              <select id="dl-abr" class="line-select" style="width:100%">
                <option value="0" ${!(d.abitrate) ? "selected" : ""}>${esc(tOr("enc.auto_short", "Auto (best)"))}</option>
                ${[96, 128, 160, 192, 256, 320].map((b) => `<option value="${b}" ${d.abitrate === b ? "selected" : ""}>${b} kbps</option>`).join("")}
              </select>
            </div>
          </div>

          <div class="dl-kicker">${esc(tOr("dl.sec.subs", "Subtitles"))}</div>
          <div class="form-grid-2" style="margin-bottom:10px">
            <div>
              <label class="field-label" for="dl-subs">${esc(tOr("dl.subs", "Subtitles"))}</label>
              <select id="dl-subs" class="line-select" style="width:100%">
                <option value="none" ${(d.subs || "none") === "none" ? "selected" : ""}>${esc(tOr("dl.s.none", "None"))}</option>
                <option value="embed" ${d.subs === "embed" ? "selected" : ""}>${esc(tOr("dl.s.embed", "Embed into video"))}</option>
                <option value="file" ${d.subs === "file" ? "selected" : ""}>${esc(tOr("dl.s.file", "Save separate .srt"))}</option>
                <option value="both" ${d.subs === "both" ? "selected" : ""}>${esc(tOr("dl.s.both", "Embed + save .srt"))}</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-slang">${esc(tOr("dl.sub_langs", "Languages"))}</label>
              <input type="text" id="dl-slang" class="line-input mono" value="${esc(d.subLangs ?? "tr,en")}" placeholder="${esc(tOr("dl.sub_langs_ph", "tr,en"))}" style="width:100%" />
            </div>
          </div>
          <div style="margin-bottom:14px">
            ${toggleRowHtml("dl-asubs", tOr("dl.auto_subs", "Include auto-generated subtitles"), Boolean(d.autoSubs))}
          </div>

          <div class="dl-kicker">${esc(tOr("dl.sec.extra", "Extra"))}</div>
          <div class="row-inline" style="gap:20px;flex-wrap:wrap;margin-bottom:10px">
            ${toggleRowHtml("dl-thumb", tOr("dl.thumb", "Embed thumbnail"), Boolean(d.thumb))}
            ${toggleRowHtml("dl-meta", tOr("dl.meta", "Embed metadata"), Boolean(d.metaEmbed))}
            ${toggleRowHtml("dl-chap", tOr("dl.chapters", "Embed chapters"), Boolean(d.chapters))}
            ${toggleRowHtml("dl-sb", tOr("dl.sponsor", "Skip sponsors (SponsorBlock)"), Boolean(d.sponsorblock))}
          </div>
          <div class="form-grid-2" style="margin-bottom:12px">
            <div>
              <label class="field-label">${esc(tOr("dl.range", "Clip time range (optional)"))}</label>
              <div class="row-inline" style="gap:8px;flex-wrap:nowrap">
                <input type="text" id="dl-rs" class="line-input mono" value="${esc(d.startT || "")}" placeholder="0:00" style="flex:1;min-width:0" />
                <span class="muted-text" style="flex:0 0 auto">–</span>
                <input type="text" id="dl-re" class="line-input mono" value="${esc(d.endT || "")}" placeholder="1:30" style="flex:1;min-width:0" />
              </div>
            </div>
            <div>
              <label class="field-label" for="dl-rate">${esc(tOr("dl.rate", "Speed limit"))}</label>
              <select id="dl-rate" class="line-select" style="width:100%">
                <option value="0" ${!(d.ratelimit) ? "selected" : ""}>${esc(tOr("dl.rate.none", "Unlimited"))}</option>
                ${[1, 2, 5, 10, 25, 50].map((r) => `<option value="${r}" ${d.ratelimit === r ? "selected" : ""}>${r} MB/s</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-tpl">${esc(tOr("dl.template", "Filename template"))}</label>
              <select id="dl-tpl" class="line-select" style="width:100%">
                <option value="title" ${(d.template || "title") === "title" ? "selected" : ""}>${esc(tOr("dl.tpl.title", "Title"))}</option>
                <option value="uploader_title" ${d.template === "uploader_title" ? "selected" : ""}>${esc(tOr("dl.tpl.uploader_title", "Channel - Title"))}</option>
                <option value="date_title" ${d.template === "date_title" ? "selected" : ""}>${esc(tOr("dl.tpl.date_title", "Date - Title"))}</option>
                <option value="playlist_index" ${d.template === "playlist_index" ? "selected" : ""}>${esc(tOr("dl.tpl.playlist_index", "01 - Title (playlist)"))}</option>
                <option value="id_title" ${d.template === "id_title" ? "selected" : ""}>Title [ID]</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="dl-ck">${esc(tOr("dl.cookies", "Cookies from browser"))}</label>
              <select id="dl-ck" class="line-select" style="width:100%">
                <option value="none" ${d.cookies === "none" ? "selected" : ""}>${esc(tOr("dl.ck.none", "Don't use"))}</option>
                <option value="edge" ${d.cookies === "edge" ? "selected" : ""}>Edge</option>
                <option value="firefox" ${d.cookies === "firefox" ? "selected" : ""}>Firefox</option>
                <option value="chrome" ${d.cookies === "chrome" ? "selected" : ""}>Chrome</option>
                <option value="brave" ${d.cookies === "brave" ? "selected" : ""}>Brave</option>
                <option value="opera" ${d.cookies === "opera" ? "selected" : ""}>Opera</option>
              </select>
            </div>
          </div>
          <div class="row-inline" style="justify-content:space-between;gap:10px">
            <button type="button" class="btn-ghost" id="dl-adv-rst" style="font-size:11.6px">${iconSpan("rotate-ccw", "xs")}<span>${esc(tOr("dl.reset", "Reset advanced"))}</span></button>
            ${
              yt
                ? yt.found
                  ? `<span class="muted-text mono" style="font-size:11.2px">yt-dlp ${esc(yt.version)}</span>`
                  : `<button type="button" class="btn-ghost" id="dl-get-yt" style="color:var(--warning);font-size:12px">yt-dlp missing — download</button>`
                : `<span class="muted-text" style="font-size:11.2px">Checking yt-dlp…</span>`
            }
          </div>`,
          Boolean(d.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="dl-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("dl.start", "Start download")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-download">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("download")}
    </div>
  `;

  if (!state.ytdlp) {
    invoke("get_ytdlp_status").then((res) => { state.ytdlp = res; if (state.activePage === "download") hooks.renderPage(); }).catch(() => {});
  }

  const urlIn = document.getElementById("dl-url");
  urlIn.addEventListener("input", () => {
    const hadEmpty = !d.url.trim();
    d.url = urlIn.value;
    if (hadEmpty !== !d.url.trim()) {
      const pos = urlIn.selectionStart;
      hooks.renderPage();
      const nextIn = document.getElementById("dl-url");
      if (nextIn) { nextIn.focus(); nextIn.setSelectionRange(pos, pos); }
    }
  });

  const doCheck = async () => {
    const raw = d.url.trim();
    if (!raw || !(await invoke("validate_url", { raw }))) {
      shakeError(urlIn);
      showToast(t("dl.bad_url"));
      return;
    }
    d.fetching = true;
    hooks.renderPage();
    try {
      d.meta = await invoke("cmd_fetch_video_meta", { url: raw });
      if (d.meta?.is_playlist) d.playlist = true;
    } catch (e) {
      showToast(String(e));
    } finally {
      d.fetching = false;
      if (state.activePage === "download") hooks.renderPage();
    }
  };

  urlIn.addEventListener("keydown", (e) => { if (e.key === "Enter") doCheck(); });
  document.getElementById("dl-check")?.addEventListener("click", doCheck);
  document.getElementById("dl-meta-clr")?.addEventListener("click", () => { d.meta = null; hooks.renderPage(); });
  document.getElementById("dl-paste").addEventListener("click", async () => {
    const clip = (await pasteClipboard()).trim();
    if (clip) {
      d.url = clip;
      d.meta = null;
      sounds.click();
      hooks.renderPage();
    } else {
      urlIn.focus();
      showToast("Ctrl+V to paste link");
    }
  });

  ws.querySelectorAll("[data-dq]").forEach((b) => {
    b.addEventListener("click", () => { d.quality = b.dataset.dq; sounds.click(); hooks.renderPage(); });
  });
  document.getElementById("dl-pl").addEventListener("click", () => { d.playlist = !d.playlist; sounds.toggle(d.playlist); hooks.renderPage(); });
  document.getElementById("dl-h264").addEventListener("click", () => {
    d.h264 = !d.h264;
    sounds.toggle(d.h264);
    invoke("save_settings", { patch: { dl_h264: d.h264 } }).catch(() => {});
    hooks.renderPage();
  });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { d.advOpen = e.target.open; });
  document.getElementById("dl-cont")?.addEventListener("change", (e) => { d.container = e.target.value; });
  document.getElementById("dl-vc")?.addEventListener("change", (e) => { d.vcodec = e.target.value; });
  document.getElementById("dl-mfps")?.addEventListener("change", (e) => { d.maxFps = Number(e.target.value) || 0; });
  document.getElementById("dl-ofps")?.addEventListener("change", (e) => { d.outFps = Number(e.target.value) || 0; });
  document.getElementById("dl-afmt")?.addEventListener("change", (e) => { d.audioFmt = e.target.value; });
  document.getElementById("dl-abr")?.addEventListener("change", (e) => { d.abitrate = Number(e.target.value) || 0; });
  document.getElementById("dl-subs")?.addEventListener("change", (e) => { d.subs = e.target.value; });
  document.getElementById("dl-slang")?.addEventListener("input", (e) => { d.subLangs = e.target.value; });
  document.getElementById("dl-asubs")?.addEventListener("click", () => { d.autoSubs = !d.autoSubs; d.advOpen = true; sounds.toggle(d.autoSubs); hooks.renderPage(); });
  document.getElementById("dl-thumb")?.addEventListener("click", () => { d.thumb = !d.thumb; d.advOpen = true; sounds.toggle(d.thumb); hooks.renderPage(); });
  document.getElementById("dl-meta")?.addEventListener("click", () => { d.metaEmbed = !d.metaEmbed; d.advOpen = true; sounds.toggle(d.metaEmbed); hooks.renderPage(); });
  document.getElementById("dl-chap")?.addEventListener("click", () => { d.chapters = !d.chapters; d.advOpen = true; sounds.toggle(d.chapters); hooks.renderPage(); });
  document.getElementById("dl-sb")?.addEventListener("click", () => { d.sponsorblock = !d.sponsorblock; d.advOpen = true; sounds.toggle(d.sponsorblock); hooks.renderPage(); });
  document.getElementById("dl-rs")?.addEventListener("input", (e) => { d.startT = e.target.value; });
  document.getElementById("dl-re")?.addEventListener("input", (e) => { d.endT = e.target.value; });
  document.getElementById("dl-rate")?.addEventListener("change", (e) => { d.ratelimit = Number(e.target.value) || 0; });
  document.getElementById("dl-tpl")?.addEventListener("change", (e) => { d.template = e.target.value; });
  document.getElementById("dl-ck")?.addEventListener("change", (e) => { d.cookies = e.target.value; });
  document.getElementById("dl-adv-rst")?.addEventListener("click", () => {
    Object.assign(d, { container: "mp4", vcodec: "auto", maxFps: 0, outFps: 0, audioFmt: "same", abitrate: 0, subs: "none", subLangs: "tr,en", autoSubs: false, thumb: false, metaEmbed: false, chapters: false, sponsorblock: false, startT: "", endT: "", ratelimit: 0, template: "title", cookies: "none", advOpen: true });
    sounds.click();
    hooks.renderPage();
  });
  document.getElementById("dl-get-yt")?.addEventListener("click", () => {
    openExternal(state.ytdlp?.download_url || "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe");
  });

  document.getElementById("dl-go").addEventListener("click", async () => {
    const raw = d.url.trim();
    if (!raw || !(await invoke("validate_url", { raw }))) {
      shakeError(urlIn);
      showToast(t("dl.bad_url"));
      return;
    }
    executeToolJob("download", d.meta?.title || raw, "start_download", (jid) => ({
      req: {
        job_id: jid,
        url: raw,
        quality: d.quality,
        h264: d.h264,
        playlist: d.playlist,
        cookies: d.cookies === "none" ? "" : d.cookies,
        container: d.container || "mp4",
        vcodec: d.vcodec || "auto",
        max_fps: d.maxFps || 0,
        out_fps: d.outFps || 0,
        audio_fmt: d.audioFmt || "same",
        abitrate: d.abitrate || 0,
        subs: d.subs || "none",
        sub_langs: d.subLangs ?? "tr,en",
        auto_subs: Boolean(d.autoSubs),
        thumb: Boolean(d.thumb),
        metadata: Boolean(d.metaEmbed),
        chapters: Boolean(d.chapters),
        sponsorblock: Boolean(d.sponsorblock),
        start: (d.startT || "").trim(),
        end: (d.endT || "").trim(),
        ratelimit: d.ratelimit || 0,
        template: d.template || "title",
      },
    }));
  });

  bindPresetMenu(
    ws, "download",
    () => ({ quality: d.quality, h264: d.h264, playlist: d.playlist, cookies: d.cookies }),
    (s) => { Object.assign(d, s); }
  );
  bindJobFooter(ws, "download");
}

/* =========================================================================
   2. CODEC CONVERTER (`03_convert.png`)
   ========================================================================= */
export function renderConvert(ws) {
  const c = state.convert;
  const slot = state.jobs.convert;
  const f = c.file;
  const isAudioOnly = ["mp3", "wav", "flac", "m4a", "ogg", "opus"].includes(c.format);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("convert", { presets: true })}

      <div class="mode-row" data-morph="mode">
        <span class="field-label">${esc(tOr("mode.label", "Mode"))}</span>
        <div class="segmented" data-seg-key="conv-mode">
          <button type="button" class="seg-btn" data-cmode="classic" aria-pressed="${c.uiMode !== "advanced"}">${esc(tOr("mode.classic", "Classic"))}</button>
          <button type="button" class="seg-btn" data-cmode="advanced" aria-pressed="${c.uiMode === "advanced"}">${esc(tOr("mode.advanced", "Advanced"))}</button>
        </div>
      </div>

      ${dropZoneHtml({ id: "conv-drop", demo: "convert", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "conv-clr", slot.running) : ""}

      ${
        c.uiMode === "advanced"
          ? encodePanelHtml("ep-conv", c, CONVERT_PRESETS, f)
          : `
      <div class="card">
        <div class="form-grid-2">
          <div>
            <label class="field-label" for="conv-fmt">${esc(tOr("conv.format", "Target format"))}</label>
            <select id="conv-fmt" class="line-select" style="width:100%">
              <option value="h264" ${c.format === "h264" ? "selected" : ""}>H.264 → MP4 (most compatible)</option>
              <option value="hevc" ${c.format === "hevc" ? "selected" : ""}>H.265 / HEVC → MP4 (smaller)</option>
              <option value="prores" ${c.format === "prores" ? "selected" : ""}>Apple ProRes 422 → MOV (editing)</option>
              <option value="vp9" ${c.format === "vp9" ? "selected" : ""}>VP9 → WebM (web)</option>
              <option value="av1" ${c.format === "av1" ? "selected" : ""}>AV1 → MP4 (next-gen)</option>
              <option value="mkv_copy" ${c.format === "mkv_copy" ? "selected" : ""}>Remux to MKV (instant lossless copy)</option>
              <option value="mp3" ${c.format === "mp3" ? "selected" : ""}>MP3 (audio only)</option>
              <option value="wav" ${c.format === "wav" ? "selected" : ""}>WAV (lossless PCM)</option>
              <option value="flac" ${c.format === "flac" ? "selected" : ""}>FLAC (lossless compressed)</option>
              <option value="m4a" ${c.format === "m4a" ? "selected" : ""}>M4A / AAC (audio)</option>
              <option value="opus" ${c.format === "opus" ? "selected" : ""}>Opus (compact audio)</option>
              <option value="gif" ${c.format === "gif" ? "selected" : ""}>Animated GIF</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="conv-enc">${esc(tOr("enc.label", "Encoder"))}</label>
            <select id="conv-enc" class="line-select" style="width:100%" ${isAudioOnly || c.format === "mkv_copy" ? "disabled" : ""}>
              <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(tOr("enc.auto", "Automatic (GPU if available)"))}</option>
              <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>CPU (x264 / x265)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="conv-res">${esc(tOr("conv.res", "Resolution"))}</label>
            <select id="conv-res" class="line-select" style="width:100%" ${isAudioOnly || c.format === "mkv_copy" ? "disabled" : ""}>
              <option value="0" ${c.resolution === 0 ? "selected" : ""}>${esc(tOr("common.same_src", "Same as source"))}</option>
              <option value="2160" ${c.resolution === 2160 ? "selected" : ""}>4K (2160p)</option>
              <option value="1440" ${c.resolution === 1440 ? "selected" : ""}>1440p</option>
              <option value="1080" ${c.resolution === 1080 ? "selected" : ""}>1080p</option>
              <option value="720" ${c.resolution === 720 ? "selected" : ""}>720p</option>
              <option value="480" ${c.resolution === 480 ? "selected" : ""}>480p</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="conv-fps">FPS</label>
            <select id="conv-fps" class="line-select" style="width:100%" ${isAudioOnly || c.format === "mkv_copy" ? "disabled" : ""}>
              <option value="0" ${c.fps === 0 ? "selected" : ""}>${esc(tOr("common.same_src", "Same as source"))}</option>
              <option value="60" ${c.fps === 60 ? "selected" : ""}>60 fps</option>
              <option value="50" ${c.fps === 50 ? "selected" : ""}>50 fps</option>
              <option value="30" ${c.fps === 30 ? "selected" : ""}>30 fps</option>
              <option value="25" ${c.fps === 25 ? "selected" : ""}>25 fps</option>
              <option value="24" ${c.fps === 24 ? "selected" : ""}>24 fps</option>
            </select>
          </div>
        </div>

        ${
          !isAudioOnly && c.format !== "mkv_copy" && c.format !== "prores"
            ? `<div class="row-inline" style="gap:24px;margin-top:22px">
                 <span class="muted-text mono" id="conv-crfv" style="min-width:60px;font-size:12.4px">CRF ${c.crf}</span>
                 <input type="range" id="conv-crf" class="range-slider" min="14" max="36" value="${c.crf}" style="flex:1" />
               </div>`
            : ""
        }
      </div>`
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="conv-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("conv.start", "Start converting")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-convert">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("convert")}
    </div>
  `;

  ws.querySelectorAll("[data-cmode]").forEach((b) => {
    b.addEventListener("click", () => { c.uiMode = b.dataset.cmode; sounds.click(); hooks.renderPage(); });
  });
  const dropEl = document.getElementById("conv-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("conv-clr")?.addEventListener("click", () => { c.file = null; hooks.renderPage(); });
  if (c.uiMode === "advanced") {
    bindEncodePanel(ws, "ep-conv", c, CONVERT_PRESETS, f, () => hooks.renderPage());
  } else {
    document.getElementById("conv-fmt")?.addEventListener("change", (e) => { c.format = e.target.value; hooks.renderPage(); });
    document.getElementById("conv-enc")?.addEventListener("change", (e) => { c.encMode = e.target.value; });
    document.getElementById("conv-res")?.addEventListener("change", (e) => { c.resolution = Number(e.target.value); });
    document.getElementById("conv-fps")?.addEventListener("change", (e) => { c.fps = Number(e.target.value); });
    document.getElementById("conv-crf")?.addEventListener("input", (e) => {
      c.crf = Number(e.target.value);
      document.getElementById("conv-crfv").textContent = `CRF ${c.crf}`;
    });
  }

  document.getElementById("conv-go").addEventListener("click", () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (c.uiMode === "advanced") {
      const opts = ensureAdvState(c, "web_1080");
      executeToolJob("convert", c.file.name, "start_advanced_encode", (jid) => ({
        req: { job_id: jid, tool: "convert", path: c.file.path, opts },
      }));
      return;
    }
    executeToolJob("convert", c.file.name, "start_convert", (jid) => ({
      req: {
        job_id: jid,
        path: c.file.path,
        format: c.format,
        crf: c.crf,
        resolution: c.resolution,
        fps: c.fps,
        abitrate: c.abitrate,
        enc_mode: c.encMode,
      },
    }));
  });

  bindPresetMenu(
    ws, "convert",
    () => ({ uiMode: c.uiMode, format: c.format, crf: c.crf, resolution: c.resolution, fps: c.fps, abitrate: c.abitrate, encMode: c.encMode }),
    (s) => { Object.assign(c, s); }
  );
  bindJobFooter(ws, "convert");
}

/* =========================================================================
   3. FILE COMPRESSOR (`04_compress.png`) — CRF 23 / 26 / 30 + Target MB
   ========================================================================= */
export function renderCompress(ws) {
  const c = state.compress;
  const slot = state.jobs.compress;
  const f = c.file;
  const isImg = f && f.kind === "image";

  const modes = [
    ["light", tOr("comp.light", "Light")],
    ["balanced", tOr("comp.balanced", "Balanced")],
    ["strong", tOr("comp.strong", "Strong")],
    ["target", tOr("comp.target_size", "Target size")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("compress", { presets: true })}

      <div class="mode-row" data-morph="mode">
        <span class="field-label">${esc(tOr("mode.label", "Mode"))}</span>
        <div class="segmented" data-seg-key="comp-mode">
          <button type="button" class="seg-btn" data-pmode="classic" aria-pressed="${c.uiMode !== "advanced"}">${esc(tOr("mode.classic", "Classic"))}</button>
          <button type="button" class="seg-btn" data-pmode="advanced" aria-pressed="${c.uiMode === "advanced"}">${esc(tOr("mode.advanced", "Advanced"))}</button>
        </div>
      </div>

      ${dropZoneHtml({ id: "comp-drop", demo: "compress", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "comp-clr", slot.running) : ""}

      ${
        c.uiMode === "advanced" && !isImg
          ? encodePanelHtml("ep-comp", c, COMPRESS_PRESETS, f)
          : c.uiMode === "advanced" && isImg
            ? `
      <div class="card">
        <div class="form-grid-2" style="margin-bottom:16px">
          <div>
            <label class="field-label" for="cimg-fmt">${esc(tOr("img.format", "Target format"))}</label>
            <select id="cimg-fmt" class="line-select" style="width:100%">
              <option value="same" ${(c.imgFmt || "same") === "same" ? "selected" : ""}>${esc(tOr("comp.img.same", "Keep original format"))}</option>
              <option value="jpg" ${c.imgFmt === "jpg" ? "selected" : ""}>JPG</option>
              <option value="webp" ${c.imgFmt === "webp" ? "selected" : ""}>WebP</option>
              <option value="png" ${c.imgFmt === "png" ? "selected" : ""}>PNG (lossless 16T)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="cimg-max">${esc(tOr("img.resize", "Resize max side (0 = keep)"))}</label>
            <input type="number" id="cimg-max" class="line-input mono" min="0" max="16384" step="64" value="${c.imgMaxSide || 0}" style="width:100%" />
          </div>
        </div>
        <div class="row-inline" style="gap:16px;margin-bottom:12px">
          <span class="mono muted-text" id="cimg-qv" style="min-width:120px;font-size:12px">${esc(tOr("img.o.quality", "Quality"))}: ${c.imgQuality ?? 82}</span>
          <input type="range" id="cimg-q" class="range-slider" min="10" max="100" value="${c.imgQuality ?? 82}" style="flex:1" />
        </div>
        <div style="max-width:220px">
          <label class="field-label" for="cimg-bg">${esc(tOr("img.o.bg", "Alpha flatten background"))}</label>
          <select id="cimg-bg" class="line-select" style="width:100%">
            <option value="#ffffff" ${(c.imgBg || "#ffffff") === "#ffffff" ? "selected" : ""}>${esc(tOr("img.o.white", "White"))}</option>
            <option value="#000000" ${c.imgBg === "#000000" ? "selected" : ""}>${esc(tOr("img.o.black", "Black"))}</option>
          </select>
        </div>
      </div>`
            : `
      <div class="card">
        <span class="field-label">${esc(tOr("comp.level", "Compression level"))}</span>
        <div class="segmented" data-seg-key="comp-lvl">
          ${modes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-cl="${k}" aria-pressed="${c.mode === k}">${esc(lbl)}</button>`).join("")}
        </div>

        ${
          c.mode === "target"
            ? `<div class="row-inline" style="gap:12px;margin-bottom:16px">
                 <span class="muted-text" style="font-size:12.5px">${esc(tOr("comp.target_mb", "Target size (MB)"))}</span>
                 <input type="number" id="comp-mb" class="line-input mono" min="1" max="4000" step="0.5" value="${c.targetMb}" style="width:92px" />
                 ${[8, 10, 25, 50, 100].map((v) => `<button type="button" class="btn-ghost mono" data-mb="${v}" style="font-size:11.5px">${v} MB</button>`).join("")}
               </div>`
            : ""
        }

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="comp-enc">${esc(tOr("enc.label", "Encoder"))}</label>
            <select id="comp-enc" class="line-select" style="width:100%" ${isImg ? "disabled" : ""}>
              <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(tOr("enc.auto", "Automatic (GPU if available)"))}</option>
              <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>CPU (x264 — most accurate)</option>
            </select>
          </div>
          <div></div>
        </div>
      </div>`
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="comp-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("comp.start", "Start compressing")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-compress">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("compress")}
    </div>
  `;

  ws.querySelectorAll("[data-pmode]").forEach((b) => {
    b.addEventListener("click", () => { c.uiMode = b.dataset.pmode; sounds.click(); hooks.renderPage(); });
  });
  const dropEl = document.getElementById("comp-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...IMG_EXTS]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("comp-clr")?.addEventListener("click", () => { c.file = null; hooks.renderPage(); });
  if (c.uiMode === "advanced" && !isImg) {
    bindEncodePanel(ws, "ep-comp", c, COMPRESS_PRESETS, f, () => hooks.renderPage());
  } else if (c.uiMode === "advanced" && isImg) {
    document.getElementById("cimg-fmt")?.addEventListener("change", (e) => { c.imgFmt = e.target.value; });
    document.getElementById("cimg-max")?.addEventListener("input", (e) => { c.imgMaxSide = Math.max(0, Number(e.target.value) || 0); });
    document.getElementById("cimg-q")?.addEventListener("input", (e) => {
      c.imgQuality = Number(e.target.value);
      const qv = document.getElementById("cimg-qv");
      if (qv) qv.textContent = `${tOr("img.o.quality", "Quality")}: ${c.imgQuality}`;
    });
    document.getElementById("cimg-bg")?.addEventListener("change", (e) => { c.imgBg = e.target.value; });
  } else {
    ws.querySelectorAll("[data-cl]").forEach((b) => {
      b.addEventListener("click", () => { c.mode = b.dataset.cl; sounds.click(); hooks.renderPage(); });
    });
    document.getElementById("comp-mb")?.addEventListener("input", (e) => { c.targetMb = Math.max(0.5, Number(e.target.value) || 10); });
    ws.querySelectorAll("[data-mb]").forEach((b) => {
      b.addEventListener("click", () => { c.targetMb = Number(b.dataset.mb); sounds.click(); hooks.renderPage(); });
    });
    document.getElementById("comp-enc")?.addEventListener("change", (e) => { c.encMode = e.target.value; });
  }

  document.getElementById("comp-go").addEventListener("click", () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (c.uiMode === "advanced" && !isImg) {
      const opts = ensureAdvState(c, "discord");
      executeToolJob("compress", c.file.name, "start_advanced_encode", (jid) => ({
        req: { job_id: jid, tool: "compress", path: c.file.path, opts },
      }));
      return;
    }
    if (c.uiMode === "advanced" && isImg) {
      const maxS = Number(c.imgMaxSide || 0);
      executeToolJob("compress", c.file.name, "start_batch_images", (jid) => ({
        req: {
          job_id: jid,
          paths: [c.file.path],
          format: c.imgFmt || "same",
          quality: Number(c.imgQuality ?? 82),
          resize_mode: maxS > 0 ? "max_side" : "none",
          resize_value: maxS,
          rotate: 0, flip_h: false, flip_v: false, grayscale: false,
          bg_color: c.imgBg || "#ffffff",
        },
      }));
      return;
    }
    executeToolJob("compress", c.file.name, "start_compress", (jid) => ({
      req: {
        job_id: jid,
        path: c.file.path,
        mode: c.mode,
        target_mb: c.mode === "target" ? c.targetMb : null,
        enc_mode: c.encMode,
      },
    }));
  });

  bindPresetMenu(
    ws, "compress",
    () => ({ uiMode: c.uiMode, mode: c.mode, targetMb: c.targetMb, encMode: c.encMode }),
    (s) => { Object.assign(c, s); }
  );
  bindJobFooter(ws, "compress");
}

/* =========================================================================
   4. CUT & TRIM STUDIO (`05_cut.png` + `05_cut_trim.webp`)
      Filmstrip frame strip + floating hover preview bubble + mirrored waveform
   ========================================================================= */
async function extractFilmstrip(url, dur, count = 12) {
  if (!url || !dur || dur < 0.2) return [];
  const frames = [];
  const vid = document.createElement("video");
  vid.muted = true;
  vid.preload = "auto";
  vid.crossOrigin = "anonymous";
  vid.src = url;
  try {
    await new Promise((res, rej) => {
      vid.onloadedmetadata = res;
      vid.onerror = rej;
      setTimeout(rej, 4000);
    });
    const cw = 96, ch = 54;
    for (let i = 0; i < count; i++) {
      const target = Math.min(dur - 0.05, ((i + 0.5) / count) * dur);
      vid.currentTime = Math.max(0, target);
      await new Promise((res) => { vid.onseeked = res; setTimeout(res, 450); });
      const off = document.createElement("canvas");
      off.width = cw;
      off.height = ch;
      off.getContext("2d").drawImage(vid, 0, 0, cw, ch);
      frames.push(off);
    }
  } catch {}
  vid.src = "";
  return frames;
}

export async function loadFileIntoCut(info) {
  const c = state.cut;
  c.file = info;
  c.playhead = 0;
  c.segments = [{ start: 0, end: Math.max(0.1, info.duration || 1), kept: true }];
  c.selectedIdx = 0;
  c.undoStack = [];
  c.redoStack = [];
  c.peaks = [];
  c.thumbs = [];
  c.loadingPeaks = true;
  if (state.activePage !== "cut") hooks.navigate("cut");
  else hooks.renderPage();

  const pathAtStart = info.path;
  const wfReq = isTauri()
    ? invoke("cmd_waveform_bin", { path: info.path, buckets: 240 }).then((raw) => {
        const u8 = asBytes(raw);
        if (u8.byteLength >= 4) {
          const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
          const n = Math.floor(u8.byteLength / 4);
          const arr = new Array(n);
          for (let i = 0; i < n; i++) arr[i] = dv.getFloat32(i * 4, true);
          return arr;
        }
        return invoke("cmd_waveform", { path: info.path, buckets: 240 });
      })
    : invoke("cmd_waveform", { path: info.path, buckets: 240 });
  wfReq
    .then((peaks) => {
      if (state.cut.file?.path !== pathAtStart) return;
      c.peaks = peaks || [];
      c.loadingPeaks = false;
      if (state.activePage === "cut") hooks.renderPage();
    })
    .catch(() => { c.loadingPeaks = false; });

  if (info.has_video && isTauri()) {
    const url = fileToUrl(info.path);
    extractFilmstrip(url, info.duration, 14).then((frames) => {
      if (state.cut.file?.path !== pathAtStart) return;
      c.thumbs = frames;
      if (state.activePage === "cut") hooks.renderPage();
    });
  }
}

export function renderCut(ws) {
  const c = state.cut;
  const slot = state.jobs.cut;
  const f = c.file;
  const mediaUrl = f && isTauri() ? fileToUrl(f.path) : "";
  const keptSegs = c.segments.filter((s) => s.kept);

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("cut", { presets: true })}

      ${dropZoneHtml({ id: "cut-drop", demo: "cut", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "cut-clr", slot.running) : ""}

      ${
        f
          ? `
        <div class="card">
          ${
            mediaUrl && f.has_video
              ? `<video id="cut-player" class="video-stage" src="${esc(mediaUrl)}" crossorigin="anonymous" preload="metadata" style="max-height:300px;width:100%;object-fit:contain;background:#07080b;border-radius:10px;margin-bottom:14px"></video>`
              : mediaUrl
                ? `<audio id="cut-player" src="${esc(mediaUrl)}" crossorigin="anonymous" preload="metadata"></audio>`
                : ""
          }

          <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
            <div class="row-inline" style="gap:12px">
              <button type="button" class="btn-tool" id="cut-play" style="min-width:86px">${iconSpan("play", "sm")}<span>${esc(tOr("cut.play", "Play"))}</span></button>
              <span class="mono muted-text" id="cut-time" style="font-size:12.4px">${esc(fmtDurPrecise(c.playhead))} / ${esc(fmtDurPrecise(f.duration))}</span>
            </div>
            <div class="row-inline" style="gap:8px">
              <button type="button" class="icon-btn xs" id="cut-vol-btn" aria-label="Mute">${iconSpan(c.muted ? "volume-x" : "volume-2", "sm")}</button>
              <input type="range" id="cut-vol" class="range-slider" min="0" max="100" value="${Math.round((c.muted ? 0 : c.volume) * 100)}" style="width:92px" />
            </div>
          </div>

          <div class="cut-timeline-wrap" id="cut-tl-wrap">
            <div class="cut-hover-bubble" id="cut-hover" hidden>
              <canvas id="cut-hover-cv" width="144" height="81"></canvas>
              <span id="cut-hover-ts">00:00.0</span>
            </div>
            <canvas id="cut-timeline" class="cut-timeline-cv"></canvas>
          </div>

          <div class="row-inline" style="justify-content:space-between;margin-top:8px">
            <div class="row-inline" style="gap:8px">
              <button type="button" class="btn-tool" id="cut-split">${iconSpan("scissors", "sm")}<span>${esc(tOr("cut.split", "Split"))}</span></button>
              <button type="button" class="btn-tool" id="cut-toggle">${iconSpan("ban", "sm")}<span>${esc(tOr("cut.remove", "Remove"))}</span></button>
              <button type="button" class="btn-tool" id="cut-trim-s">${iconSpan("arrow-left-to-line", "sm")}<span>${esc(tOr("cut.trim_start", "Trim start"))}</span></button>
              <button type="button" class="btn-tool" id="cut-trim-e">${iconSpan("arrow-right-to-line", "sm")}<span>${esc(tOr("cut.trim_end", "Trim end"))}</span></button>
            </div>
            <div class="row-inline" style="gap:6px">
              <button type="button" class="btn-tool" id="cut-undo" ${!c.undoStack.length ? "disabled" : ""} aria-label="Undo">${iconSpan("undo-2", "sm")}</button>
              <button type="button" class="btn-tool" id="cut-redo" ${!c.redoStack.length ? "disabled" : ""} aria-label="Redo">${iconSpan("redo-2", "sm")}</button>
            </div>
          </div>

          <div class="row-inline" style="justify-content:space-between;margin-top:12px">
            <span class="muted-text" style="font-size:11.8px">${
              c.segments.length === 1 && c.segments[0].start === 0 && Math.abs(c.segments[0].end - f.duration) < 0.1
                ? esc(tOr("cut.hint", "Nothing cut yet. Go to a spot, press S to split, then Del to drop a part."))
                : `${keptSegs.length} kept · ${fmtDurPrecise(keptSegs.reduce((a, s) => a + (s.end - s.start), 0))}`
            }</span>
            <button type="button" class="btn-ghost" id="cut-reset" style="font-size:12px">${iconSpan("rotate-ccw", "xs")}<span>${esc(tOr("cut.reset", "Reset cuts"))}</span></button>
          </div>

          ${advDetailsHtml(
            tOr("cut.more", "More options"),
            `<div class="row-inline" style="gap:24px">
               ${toggleRowHtml("cut-lossless", "Fast lossless stream copy (keyframe snap)", c.lossless)}
               ${toggleRowHtml("cut-fade", "Soft audio/video fade on cuts", c.fade)}
               ${toggleRowHtml("cut-mute", "Remove audio track", c.mute)}
             </div>`
          )}
        </div>`
          : ""
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="cut-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("cut.start", "Cut and save")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-cut">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("cut")}
    </div>
  `;

  const dropEl = document.getElementById("cut-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { sounds.drop(); loadFileIntoCut(info); }
  });
  document.getElementById("cut-clr")?.addEventListener("click", () => { c.file = null; c.segments = []; c.thumbs = []; hooks.renderPage(); });

  if (f) {
    const player = document.getElementById("cut-player");
    const cv = document.getElementById("cut-timeline");
    const hoverBox = document.getElementById("cut-hover");
    const hoverCv = document.getElementById("cut-hover-cv");
    const hoverTs = document.getElementById("cut-hover-ts");
    const dur = Math.max(0.1, f.duration || 1);

    if (player) { player.volume = c.volume; player.muted = c.muted; }
    const pushUndo = () => {
      c.undoStack.push(c.segments.map((x) => ({ ...x })));
      if (c.undoStack.length > 30) c.undoStack.shift();
      c.redoStack = [];
    };

    const drawTimeline = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(200, cv.clientWidth);
      const h = 112;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // 1. Time ruler (`00:00  00:02  00:04 ...`)
      const stepSec = dur <= 15 ? 2 : dur <= 45 ? 5 : dur <= 120 ? 15 : 30;
      ctx.font = '400 10px "Cascadia Mono", monospace';
      ctx.fillStyle = "rgba(245,245,247,0.45)";
      ctx.strokeStyle = "rgba(245,245,247,0.18)";
      for (let s = 0; s <= dur; s += stepSec) {
        const x = (s / dur) * w;
        ctx.beginPath(); ctx.moveTo(x, 14); ctx.lineTo(x, 20); ctx.stroke();
        if (x < w - 34) ctx.fillText(fmtDur(s), x + 2, 10);
      }

      // 2. Filmstrip track (`y = 22..72`)
      const fy = 22, fh = 50;
      ctx.save();
      ctx.beginPath(); ctx.roundRect(0, fy, w, fh, 6); ctx.clip();
      ctx.fillStyle = "#121318";
      ctx.fillRect(0, fy, w, fh);
      if (c.thumbs.length) {
        const tw = w / c.thumbs.length;
        c.thumbs.forEach((im, idx) => ctx.drawImage(im, idx * tw, fy, tw + 0.6, fh));
      }
      // Segment overlays
      c.segments.forEach((s, i) => {
        const x0 = (s.start / dur) * w;
        const sw = Math.max(2, ((s.end - s.start) / dur) * w);
        if (!s.kept) {
          ctx.fillStyle = "rgba(0,0,0,0.72)";
          ctx.fillRect(x0, fy, sw, fh);
          ctx.strokeStyle = "rgba(248,113,113,0.45)";
          ctx.beginPath(); ctx.moveTo(x0, fy); ctx.lineTo(x0 + sw, fy + fh); ctx.stroke();
        } else if (i === c.selectedIdx) {
          ctx.strokeStyle = "#f5f5f7";
          ctx.lineWidth = 2;
          ctx.strokeRect(x0 + 1, fy + 1, sw - 2, fh - 2);
        }
        if (i > 0) {
          ctx.fillStyle = "rgba(255,255,255,0.7)";
          ctx.fillRect(x0 - 0.5, fy, 1, fh);
        }
      });
      ctx.restore();

      // 3. Mirrored waveform (`y = 78..108`) matching `05_cut_trim.webp`!
      const wy = 93, wAmp = 14;
      const peaks = c.peaks.length ? c.peaks : Array.from({ length: 140 }, (_, i) => 0.18 + 0.45 * Math.abs(Math.sin(i * 0.25)));
      const bw = w / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const sec = (i / peaks.length) * dur;
        const kept = c.segments.some((s) => s.kept && sec >= s.start && sec <= s.end);
        const amp = Math.max(1.5, peaks[i] * wAmp);
        ctx.fillStyle = kept ? "rgba(245,245,247,0.46)" : "rgba(245,245,247,0.12)";
        ctx.fillRect(i * bw, wy - amp, Math.max(1, bw - 0.7), amp * 2);
      }

      // 4. Crisp white playhead + top triangle marker
      const px = (c.playhead / dur) * w;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.moveTo(px - 5, 16); ctx.lineTo(px + 5, 16); ctx.lineTo(px, 22);
      ctx.closePath(); ctx.fill();
      ctx.fillRect(px - 0.85, 21, 1.7, h - 22);
    };

    const seekTo = (sec) => {
      c.playhead = Math.max(0, Math.min(dur, sec));
      const idx = c.segments.findIndex((s) => c.playhead >= s.start && c.playhead <= s.end);
      if (idx >= 0) c.selectedIdx = idx;
      if (player && Math.abs((player.currentTime || 0) - c.playhead) > 0.06) player.currentTime = c.playhead;
      const tEl = document.getElementById("cut-time");
      if (tEl) tEl.textContent = `${fmtDurPrecise(c.playhead)} / ${fmtDurPrecise(dur)}`;
      drawTimeline();
    };

    let scrubbing = false;
    const xToSec = (ev) => {
      const r = cv.getBoundingClientRect();
      return Math.max(0, Math.min(dur, ((ev.clientX - r.left) / Math.max(1, r.width)) * dur));
    };

    cv.addEventListener("pointerdown", (e) => { scrubbing = true; cv.setPointerCapture(e.pointerId); seekTo(xToSec(e)); });
    cv.addEventListener("pointermove", (e) => {
      const sec = xToSec(e);
      if (scrubbing) seekTo(sec);
      if (c.thumbs.length && hoverBox) {
        const r = cv.getBoundingClientRect();
        const lx = Math.max(72, Math.min(r.width - 72, e.clientX - r.left));
        hoverBox.style.left = `${lx}px`;
        hoverBox.hidden = false;
        const ti = Math.min(c.thumbs.length - 1, Math.floor((sec / dur) * c.thumbs.length));
        hoverCv.getContext("2d").drawImage(c.thumbs[ti], 0, 0, 144, 81);
        hoverTs.textContent = fmtDurPrecise(sec).slice(0, -1);
      }
    });
    cv.addEventListener("pointerup", () => { scrubbing = false; });
    cv.addEventListener("pointerleave", () => { if (hoverBox) hoverBox.hidden = true; });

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
      const b = document.getElementById("cut-play");
      if (b) b.innerHTML = `${iconSpan("pause", "sm")}<span>${esc(tOr("cut.pause", "Pause"))}</span>`;
    });
    player?.addEventListener("pause", () => {
      const b = document.getElementById("cut-play");
      if (b) b.innerHTML = `${iconSpan("play", "sm")}<span>${esc(tOr("cut.play", "Play"))}</span>`;
    });

    document.getElementById("cut-play").addEventListener("click", () => {
      if (!player) return;
      if (player.paused) {
        if (state.settings.visualizer !== false) hooks.ufuk?.connectAudioElement(player);
        player.play().catch(() => {});
      } else player.pause();
    });
    document.getElementById("cut-vol").addEventListener("input", (e) => {
      c.volume = Number(e.target.value) / 100;
      c.muted = c.volume === 0;
      if (player) { player.volume = c.volume; player.muted = c.muted; }
    });
    document.getElementById("cut-vol-btn").addEventListener("click", () => {
      c.muted = !c.muted;
      if (player) player.muted = c.muted;
      hooks.renderPage();
    });

    document.getElementById("cut-split").addEventListener("click", () => {
      const idx = c.segments.findIndex((s) => c.playhead > s.start + 0.08 && c.playhead < s.end - 0.08);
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
      if (!s || c.playhead >= s.end - 0.08 || c.playhead <= s.start) return;
      pushUndo(); s.start = c.playhead; sounds.click(); hooks.renderPage();
    });
    document.getElementById("cut-trim-e").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s || c.playhead <= s.start + 0.08 || c.playhead >= s.end) return;
      pushUndo(); s.end = c.playhead; sounds.click(); hooks.renderPage();
    });
    document.getElementById("cut-undo")?.addEventListener("click", () => {
      const prev = c.undoStack.pop();
      if (prev) { c.redoStack.push(c.segments.map((x) => ({ ...x }))); c.segments = prev; c.selectedIdx = Math.min(c.selectedIdx, prev.length - 1); hooks.renderPage(); }
    });
    document.getElementById("cut-redo")?.addEventListener("click", () => {
      const nxt = c.redoStack.pop();
      if (nxt) { c.undoStack.push(c.segments.map((x) => ({ ...x }))); c.segments = nxt; c.selectedIdx = Math.min(c.selectedIdx, nxt.length - 1); hooks.renderPage(); }
    });
    document.getElementById("cut-reset")?.addEventListener("click", () => {
      pushUndo(); c.segments = [{ start: 0, end: dur, kept: true }]; c.selectedIdx = 0; hooks.renderPage();
    });
    document.getElementById("cut-lossless")?.addEventListener("click", () => { c.lossless = !c.lossless; sounds.toggle(c.lossless); hooks.renderPage(); });
    document.getElementById("cut-fade")?.addEventListener("click", () => { c.fade = !c.fade; if (c.fade) c.lossless = false; sounds.toggle(c.fade); hooks.renderPage(); });
    document.getElementById("cut-mute")?.addEventListener("click", () => { c.mute = !c.mute; sounds.toggle(c.mute); hooks.renderPage(); });

    requestAnimationFrame(drawTimeline);
  }

  document.getElementById("cut-go").addEventListener("click", () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const kept = c.segments.filter((s) => s.kept);
    if (!kept.length) { showToast("Keep at least one segment."); return; }
    executeToolJob("cut", c.file.name, "start_cut", (jid) => ({
      req: { job_id: jid, path: c.file.path, segments: kept.map((s) => ({ start: s.start, end: s.end })), lossless: c.lossless, mute: c.mute, fade: c.fade },
    }));
  });

  bindPresetMenu(ws, "cut", () => ({ lossless: c.lossless, fade: c.fade, mute: c.mute }), (s) => Object.assign(c, s));
  bindJobFooter(ws, "cut");
}

/* =========================================================================
   5. SPEED & LOOP (`06_speed.png`)
   ========================================================================= */
export function renderSpeed(ws) {
  const s = state.speed;
  const slot = state.jobs.speed;
  const f = s.file;
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  const dirs = [
    ["forward", tOr("speed.forward", "Forward")],
    ["reverse", tOr("speed.reverse", "Reverse")],
    ["boomerang", tOr("speed.boomerang", "Boomerang (forward + back)")],
  ];
  const loops = [1, 2, 3, 5, 10];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("speed", { presets: true })}

      ${dropZoneHtml({ id: "spd-drop", demo: "speed", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "spd-clr", slot.running) : ""}
      ${audioCardSlotHtml("spd-wf", Boolean(f))}

      <div class="card">
        <span class="field-label">${esc(tOr("speed.rate", "Speed"))}</span>
        <div class="segmented" data-seg-key="spd-r">
          ${speeds.map((v) => `<button type="button" class="seg-btn" data-sp="${v}" aria-pressed="${s.speed === v}">${v}×</button>`).join("")}
        </div>

        <span class="field-label">${esc(tOr("speed.dir", "Direction"))}</span>
        <div class="segmented" data-seg-key="spd-d">
          ${dirs.map(([k, lbl]) => `<button type="button" class="seg-btn" data-sd="${k}" aria-pressed="${s.direction === k}">${esc(lbl)}</button>`).join("")}
        </div>

        <span class="field-label">${esc(tOr("speed.loop_lbl", "Play it this many times"))}</span>
        <div class="segmented" data-seg-key="spd-l">
          ${loops.map((n) => `<button type="button" class="seg-btn" data-sl="${n}" aria-pressed="${s.loops === n}">${n}</button>`).join("")}
        </div>

        <div class="v3-toggle-stack">
          ${toggleRowHtml("spd-pitch", tOr("speed.keep_pitch", "Keep the pitch (no chipmunk voice)"), s.keepPitch)}
          ${toggleRowHtml("spd-mute", tOr("speed.mute", "Remove audio"), s.mute)}
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="spd-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("speed.start", "Create")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-speed">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("speed")}
    </div>
  `;

  const dropEl = document.getElementById("spd-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { s.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("spd-clr")?.addEventListener("click", () => { s.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-sp]").forEach((b) => b.addEventListener("click", () => { s.speed = Number(b.dataset.sp); sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-sd]").forEach((b) => b.addEventListener("click", () => { s.direction = b.dataset.sd; sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-sl]").forEach((b) => b.addEventListener("click", () => { s.loops = Number(b.dataset.sl); sounds.click(); hooks.renderPage(); }));
  document.getElementById("spd-pitch").addEventListener("click", () => { s.keepPitch = !s.keepPitch; sounds.toggle(s.keepPitch); hooks.renderPage(); });
  document.getElementById("spd-mute").addEventListener("click", () => { s.mute = !s.mute; sounds.toggle(s.mute); hooks.renderPage(); });

  document.getElementById("spd-go").addEventListener("click", () => {
    if (!s.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("speed", s.file.name, "start_speed", (jid) => ({
      req: { job_id: jid, path: s.file.path, speed: s.speed, direction: s.direction, loops: s.loops, keep_pitch: s.keepPitch, mute: s.mute },
    }));
  });

  if (f) mountAudioCard("spd-wf", f, { playbackRate: s.speed });
  bindPresetMenu(ws, "speed", () => ({ speed: s.speed, direction: s.direction, loops: s.loops, keepPitch: s.keepPitch, mute: s.mute }), (x) => Object.assign(s, x));
  bindJobFooter(ws, "speed");
}

/* =========================================================================
   6. VERTICAL VIDEO 9:16 (`07_vertical.png`)
   ========================================================================= */
export function renderVertical(ws) {
  const v = state.vertical;
  const slot = state.jobs.vertical;
  const f = v.file;
  const modes = [
    ["auto", tOr("vert.auto", "Auto follow")],
    ["center", tOr("vert.center", "Center")],
    ["manual", tOr("vert.manual", "Manual")],
    ["fit", tOr("vert.fit", "Fit")],
  ];
  const hints = {
    auto: tOr("vert.h_auto", "Finds the person and keeps them in frame; with no person it follows the motion. The person model downloads on first use (26 MB)."),
    center: tOr("vert.h_center", "Keeps the exact horizontal center of the video in a sharp 9:16 crop."),
    manual: tOr("vert.h_manual", "Slide left or right to lock the exact 9:16 crop position."),
    fit: tOr("vert.h_fit", "Shows the full landscape video inside 9:16 with a soft blurred background."),
  };

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("vertical", { presets: true })}

      ${dropZoneHtml({ id: "vt-drop", demo: "vertical", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "vt-clr", slot.running) : ""}

      <div class="card">
        <span class="field-label">${esc(tOr("vert.framing", "Framing"))}</span>
        <div class="segmented" data-seg-key="vt-m">
          ${modes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-vm="${k}" aria-pressed="${v.mode === k}">${esc(lbl)}</button>`).join("")}
        </div>
        <p class="muted-text" style="margin:0;font-size:12.2px">${esc(hints[v.mode] || hints.auto)}</p>

        ${
          v.mode === "manual"
            ? `<div class="row-inline" style="gap:18px;margin-top:18px">
                 <span class="muted-text" style="font-size:12px">Position</span>
                 <input type="range" id="vt-pan" class="range-slider" min="-100" max="100" value="${Math.round(v.pan * 100)}" style="flex:1" />
                 <span class="mono muted-text" id="vt-panv" style="min-width:44px;text-align:right;font-size:12px">${Math.round(v.pan * 100)}%</span>
               </div>`
            : ""
        }
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="vt-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("vert.start", "Make vertical")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vertical">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("vertical")}
    </div>
  `;

  const dropEl = document.getElementById("vt-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia(VIDEO_EXTS);
    if (info) { v.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("vt-clr")?.addEventListener("click", () => { v.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-vm]").forEach((b) => b.addEventListener("click", () => { v.mode = b.dataset.vm; sounds.click(); hooks.renderPage(); }));
  document.getElementById("vt-pan")?.addEventListener("input", (e) => {
    v.pan = Number(e.target.value) / 100;
    document.getElementById("vt-panv").textContent = `${e.target.value}%`;
  });

  document.getElementById("vt-go").addEventListener("click", () => {
    if (!v.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("vertical", v.file.name, "start_vertical", (jid) => ({
      req: { job_id: jid, path: v.file.path, mode: v.mode, pan: v.pan, height: v.height },
    }));
  });

  bindPresetMenu(ws, "vertical", () => ({ mode: v.mode, pan: v.pan, height: v.height }), (x) => Object.assign(v, x));
  bindJobFooter(ws, "vertical");
}

/* =========================================================================
   7. GIF STUDIO (`08_gif.png`)
   ========================================================================= */
export function renderGif(ws) {
  const g = state.gif;
  const slot = state.jobs.gif;
  const f = g.file;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("gif", { presets: true })}

      ${dropZoneHtml({ id: "gif-drop", demo: "gif", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI +19", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "gif-clr", slot.running) : ""}

      <div class="card">
        <div class="form-grid-2" style="margin-bottom:16px">
          <div>
            <label class="field-label" for="gif-fps">FPS</label>
            <select id="gif-fps" class="line-select" style="width:100%">
              ${[10, 12, 15, 20, 24, 30].map((v) => `<option value="${v}" ${g.fps === v ? "selected" : ""}>${v} fps</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="gif-w">${esc(tOr("gif.width", "Width"))}</label>
            <select id="gif-w" class="line-select" style="width:100%">
              ${[320, 480, 640, 720, 960].map((v) => `<option value="${v}" ${g.width === v ? "selected" : ""}>${v} px</option>`).join("")}
            </select>
          </div>
        </div>

        ${
          f
            ? `<div class="form-grid-2" style="margin-bottom:16px">
                 <div>
                   <label class="field-label" for="gif-s">Start (sec)</label>
                   <input type="number" id="gif-s" class="line-input mono" min="0" max="${f.duration || 60}" step="0.1" value="${g.start}" style="width:100%" />
                 </div>
                 <div>
                   <label class="field-label" for="gif-e">End (sec · 0 = full)</label>
                   <input type="number" id="gif-e" class="line-input mono" min="0" max="${f.duration || 60}" step="0.1" value="${g.end}" style="width:100%" />
                 </div>
               </div>`
            : ""
        }

        ${toggleRowHtml("gif-disc", tOr("gif.discord", "Discord mode (auto-shrink below 10 MB)"), g.discord)}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="gif-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("gif.start", "Create GIF")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-gif">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("gif")}
    </div>
  `;

  const dropEl = document.getElementById("gif-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia(VIDEO_EXTS);
    if (info) { g.file = info; g.start = 0; g.end = Math.min(10, Number((info.duration || 0).toFixed(1))); sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("gif-clr")?.addEventListener("click", () => { g.file = null; hooks.renderPage(); });
  document.getElementById("gif-fps").addEventListener("change", (e) => { g.fps = Number(e.target.value); });
  document.getElementById("gif-w").addEventListener("change", (e) => { g.width = Number(e.target.value); });
  document.getElementById("gif-s")?.addEventListener("input", (e) => { g.start = Math.max(0, Number(e.target.value) || 0); });
  document.getElementById("gif-e")?.addEventListener("input", (e) => { g.end = Math.max(0, Number(e.target.value) || 0); });
  document.getElementById("gif-disc").addEventListener("click", () => { g.discord = !g.discord; sounds.toggle(g.discord); hooks.renderPage(); });

  document.getElementById("gif-go").addEventListener("click", () => {
    if (!g.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("gif", g.file.name, "start_gif", (jid) => ({
      req: {
        job_id: jid,
        path: g.file.path,
        start: g.start,
        end: g.end,
        fps: g.discord ? Math.min(g.fps, 15) : g.fps,
        width: g.discord ? Math.min(g.width, 480) : g.width,
        dither: g.dither || "floyd_steinberg",
      },
    }));
  });

  bindPresetMenu(ws, "gif", () => ({ fps: g.fps, width: g.width, discord: g.discord }), (x) => Object.assign(g, x));
  bindJobFooter(ws, "gif");
}

/* =========================================================================
   8. AUDIO NORMALIZE (`12_normalize.png`)
   ========================================================================= */
export function renderNormalize(ws) {
  const n = state.normalize;
  const slot = state.jobs.normalize;
  const f = n.file;
  const presets = [
    ["youtube", tOr("norm.youtube", "YouTube (-14 LUFS)")],
    ["podcast", tOr("norm.podcast", "Podcast / Spotify (-16 LUFS)")],
    ["broadcast", tOr("norm.broadcast", "Broadcast / Cinema (-23 LUFS)")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("normalize")}

      ${dropZoneHtml({ id: "nm-drop", demo: "normalize", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "nm-clr", slot.running) : ""}
      ${audioCardSlotHtml("nm-wf", Boolean(f))}

      <div class="card">
        <span class="field-label">${esc(tOr("norm.target", "Target loudness"))}</span>
        <div class="segmented" data-seg-key="nm-p" style="margin-bottom:4px">
          ${presets.map(([k, lbl]) => `<button type="button" class="seg-btn" data-np="${k}" aria-pressed="${n.preset === k}">${esc(lbl)}</button>`).join("")}
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="nm-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("norm.start", "Normalize")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-normalize">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("normalize")}
    </div>
  `;

  const dropEl = document.getElementById("nm-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS]);
    if (info) { n.file = info; sounds.drop(); hooks.renderPage(); }
  });
  document.getElementById("nm-clr")?.addEventListener("click", () => { n.file = null; hooks.renderPage(); });
  ws.querySelectorAll("[data-np]").forEach((b) => b.addEventListener("click", () => { n.preset = b.dataset.np; sounds.click(); hooks.renderPage(); }));

  document.getElementById("nm-go").addEventListener("click", () => {
    if (!n.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("normalize", n.file.name, "start_normalize", (jid) => ({
      req: { job_id: jid, path: n.file.path, preset: n.preset },
    }));
  });

  if (f) mountAudioCard("nm-wf", f);
  bindJobFooter(ws, "normalize");
}
