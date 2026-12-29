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
import { motionEnabled, setSwitchChecked } from "../convert-motion.js";
import { asBytes, fileToUrl, invoke, isTauri, openExternal, pickFile, pickFiles } from "../ipc.js";
import { audioCardSlotHtml, mountAudioCard } from "../waveform.js";
import {
  AUDIO_ONLY_CONTAINERS,
  AUDIO_ONLY_FORMATS,
  COMPRESS_PRESET_GROUPS,
  CONVERT_PRESET_GROUPS,
  applyPresetToHost,
  bindEncodePanel,
  encodePanelHtml,
  ensureAdvState,
  presetDescription,
  presetOptionsHtml,
  syncAdvToClassic,
  syncClassicToAdv,
} from "../encode_panel.js";
import { shakeError, sounds } from "../feel.js";
import {
  AUDIO_EXTS,
  IMG_EXTS,
  VIDEO_EXTS,
  readFile,
  COMPRESS_IMAGE_EXTS,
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
  fmtDurPrecise,
  hooks,
  iconSpan,
  logFileLoaded,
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

async function pickSingleMedia(exts, kinds) {
  const p = await pickFile({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: exts }] });
  if (!p) {
    if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
    return null;
  }
  return readFile(p, kinds);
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
    ["best", tOr("dl.q.max", "Best")],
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
          <input type="text" id="dl-url" class="line-input" aria-label="${esc(tOr("dl.placeholder", "Paste a video link"))}" value="${esc(d.url)}"
            placeholder="${esc(tOr("dl.placeholder", "Paste a video link… (YouTube, TikTok, Instagram, X…)"))}" autocomplete="off" />
          <button type="button" class="btn-ghost" id="dl-paste">${esc(tOr("dl.paste", "Paste"))}</button>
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
              ? ""
              : `<div class="row-inline" style="margin:-8px 0 14px;justify-content:space-between">
                   <span class="muted-text" style="font-size:0.8889rem">${d.fetching ? esc(t("common.reading")) : esc(tOr("dl.ready_check", "Press Enter or click Check to inspect metadata"))}</span>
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
                <input type="text" id="dl-rs" class="line-input mono" aria-label="${esc(tOr("gif.start_s", "Start"))}" value="${esc(d.startT || "")}" placeholder="0:00" style="flex:1;min-width:0" />
                <span class="muted-text" style="flex:0 0 auto">–</span>
                <input type="text" id="dl-re" class="line-input mono" aria-label="${esc(tOr("gif.end_s", "End"))}" value="${esc(d.endT || "")}" placeholder="1:30" style="flex:1;min-width:0" />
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
            <button type="button" class="btn-ghost" id="dl-adv-rst" aria-label="${esc(tOr("dl.reset", "Reset advanced"))}" style="font-size:0.8593rem">${iconSpan("rotate-ccw", "xs")}<span>${esc(tOr("dl.reset", "Reset advanced"))}</span></button>
            ${
              yt
                ? yt.found
                  ? `<div class="row-inline" style="gap:8px">
                       <span class="muted-text mono" style="font-size:0.8296rem">yt-dlp ${esc(yt.version)}</span>
                       <button type="button" class="btn-ghost" id="dl-upd-yt" style="font-size:0.8296rem;padding:4px 8px">${iconSpan("refresh-cw", "xs")}<span>${esc(tOr("dl.update_yt", "Update yt-dlp"))}</span></button>
                     </div>`
                  : `<button type="button" class="btn-ghost" id="dl-get-yt" style="color:var(--warning);font-size:0.8889rem">${iconSpan("download", "xs")}<span>${esc(t("dep.yt_btn"))}</span></button>`
                : `<span class="muted-text" style="font-size:0.8296rem">${esc(tOr("dl.checking_yt", "Checking yt-dlp…"))}</span>`
            }
          </div>`,
          Boolean(d.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary" id="dl-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("dl.start", "Start download")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-download">${esc(t("job.cancel"))}</button>` : ""}
        ${
          slot.state === "err" && /yt-dlp|challenge|ejs|403|sign in|unable to extract|report this issue|nsig|player/i.test(`${slot.error || ""} ${(slot.logs || []).slice(-12).join(" ")}`)
            ? `<button type="button" class="btn-outline" id="dl-err-upd-yt" title="${esc(tOr("dl.update_hint", "YouTube may need a newer yt-dlp release."))}" style="font-size:0.8593rem">${iconSpan("refresh-cw", "xs")}<span>${esc(tOr("dl.update_yt", "Update yt-dlp"))}</span></button>`
            : ""
        }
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

  const isYoutubeUrl = (u) => /(?:^|\/\/|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)(?:\/|$|\?)/i.test(String(u || ""));

  const doCheck = async () => {
    const raw = d.url.trim();
    if (!raw || !(await invoke("validate_url", { raw }))) {
      shakeError(urlIn);
      showToast(t("dl.bad_url"));
      return;
    }
    if (!(await ensureDepsOrPrompt({ tool: "download_meta", is_youtube: isYoutubeUrl(raw) }))) return;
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
      showToast(tOr("dl.paste_tip", "Ctrl+V to paste link"));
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
  document.getElementById("dl-get-yt")?.addEventListener("click", async () => {
    await ensureDepsOrPrompt({ tool: "ytdlp" }, { toastIfReady: true });
  });
  const doUpdateYtdlp = async () => {
    const ok = await ensureDepsOrPrompt({ tool: "ytdlp", force: true }, { force: true, forceToast: true });
    if (ok) {
      state.ytdlp = await invoke("get_ytdlp_status").catch(() => state.ytdlp);
      if (state.activePage === "download") hooks.renderPage();
    }
  };
  document.getElementById("dl-upd-yt")?.addEventListener("click", doUpdateYtdlp);
  document.getElementById("dl-err-upd-yt")?.addEventListener("click", doUpdateYtdlp);

  document.getElementById("dl-go").addEventListener("click", async () => {
    const raw = d.url.trim();
    if (!raw || !(await invoke("validate_url", { raw }))) {
      shakeError(urlIn);
      showToast(t("dl.bad_url"));
      return;
    }
    if (!(await ensureDepsOrPrompt({ tool: "download", is_youtube: isYoutubeUrl(raw) }))) return;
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
   2. CODEC CONVERTER (`03_convert.png`) — Unified Presets & Full Format Matrix
   ========================================================================= */
export function renderConvert(ws) {
  const c = state.convert;
  const slot = state.jobs.convert;
  const f = c.file;
  const adv = ensureAdvState(c, "mp4_standard");
  const isAudioOnly = AUDIO_ONLY_FORMATS.includes(c.format) || adv.vcodec === "none" || AUDIO_ONLY_CONTAINERS.includes(adv.container);
  const isCopy = c.format === "mkv_copy" || c.format === "mp4_copy" || adv.vcodec === "copy";
  const isNoCrf = isAudioOnly || isCopy || c.format === "prores" || c.format === "dnxhr" || c.format === "gif";
  const isLosslessAudio = ["wav", "flac", "alac", "aiff"].includes(c.format);
  const curDesc = presetDescription(c.advPreset);
  const userPresets = state.settings?.user_presets || {};

  const videoFmts = ["h264", "hevc", "av1", "mkv_h264", "mkv_hevc", "mov_h264", "vp9", "prores", "dnxhr", "avi", "ts", "mp4_copy", "mkv_copy"];
  const audioFmts = ["mp3", "ogg", "opus", "m4a", "wav", "flac", "alac", "aiff", "wma", "ac3"];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("convert", { presets: true })}

      <div class="mode-row" data-morph="mode">
        <span class="field-label">${esc(tOr("mode.title", "Mode"))}</span>
        <div class="segmented" data-seg-key="conv-mode">
          <button type="button" class="seg-btn" data-cmode="classic" aria-pressed="${c.uiMode !== "advanced"}">${esc(tOr("mode.classic", "Classic"))}</button>
          <button type="button" class="seg-btn" data-cmode="advanced" aria-pressed="${c.uiMode === "advanced"}">${esc(tOr("mode.advanced", "Advanced"))}</button>
        </div>
      </div>

      ${dropZoneHtml({ id: "conv-drop", demo: "convert", exts: "MP4, MKV, MOV, WEBM, AVI, MP3, WAV, OGG, FLAC +10", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "conv-clr", slot.running) : ""}

      ${
        c.uiMode === "advanced"
          ? encodePanelHtml("ep-conv", c, CONVERT_PRESET_GROUPS, f, "convert")
          : `
      <div class="card">
        <div style="margin-bottom:${curDesc ? "6px" : "18px"}">
          <label class="field-label" for="conv-preset">${esc(tOr("enc.quick_preset", "Ready-made preset"))}</label>
          <select id="conv-preset" class="line-select" style="width:100%">
            ${presetOptionsHtml(CONVERT_PRESET_GROUPS, c.advPreset || "", userPresets)}
          </select>
        </div>
        ${curDesc ? `<p class="muted-text" style="margin:0 0 18px;font-size:0.88rem">${esc(curDesc)}</p>` : ""}

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="conv-fmt">${esc(tOr("conv.codec", "Target format"))}</label>
            <select id="conv-fmt" class="line-select" style="width:100%">
              <optgroup label="${esc(tOr("cat.video", "Video"))}">
                ${videoFmts.map((k) => `<option value="${k}" ${c.format === k ? "selected" : ""}>${esc(tOr(`conv.fmt.${k}`, k.toUpperCase()))}</option>`).join("")}
              </optgroup>
              <optgroup label="${esc(tOr("enc.group.audio", "Audio Only"))}">
                ${audioFmts.map((k) => `<option value="${k}" ${c.format === k ? "selected" : ""}>${esc(tOr(`conv.fmt.${k}`, k.toUpperCase()))}</option>`).join("")}
              </optgroup>
              <optgroup label="${esc(tOr("enc.group.gif", "GIF"))}">
                <option value="gif" ${c.format === "gif" ? "selected" : ""}>${esc(tOr("conv.fmt.gif", "Animated GIF"))}</option>
              </optgroup>
            </select>
          </div>
          ${
            isAudioOnly
              ? `<div>
                   <label class="field-label" for="conv-abr">${esc(tOr("enc.abitrate_short", "Audio bitrate"))}</label>
                   <select id="conv-abr" class="line-select" style="width:100%" ${isLosslessAudio ? "disabled" : ""}>
                     ${[96, 128, 160, 192, 256, 320, 384].map((b) => `<option value="${b}" ${Number(c.abitrate || 192) === b ? "selected" : ""}>${b} kbps</option>`).join("")}
                   </select>
                 </div>`
              : `<div>
                   <label class="field-label" for="conv-enc">${esc(tOr("conv.encoder_l", "Encoder"))}</label>
                   <select id="conv-enc" class="line-select" style="width:100%" ${isCopy ? "disabled" : ""}>
                     <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(tOr("enc.auto", "Automatic (GPU if available)"))}</option>
                     <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>${esc(tOr("enc.cpu_x264_x265", "CPU (x264 / x265)"))}</option>
                   </select>
                 </div>`
          }
          ${
            !isAudioOnly
              ? `<div>
                   <label class="field-label" for="conv-res">${esc(tOr("conv.resolution", "Resolution"))}</label>
                   <select id="conv-res" class="line-select" style="width:100%" ${isCopy ? "disabled" : ""}>
                     <option value="0" ${c.resolution === 0 ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                     <option value="2160" ${c.resolution === 2160 ? "selected" : ""}>4K (2160p)</option>
                     <option value="1440" ${c.resolution === 1440 ? "selected" : ""}>2K (1440p)</option>
                     <option value="1080" ${c.resolution === 1080 ? "selected" : ""}>1080p (Full HD)</option>
                     <option value="720" ${c.resolution === 720 ? "selected" : ""}>720p (HD)</option>
                     <option value="480" ${c.resolution === 480 ? "selected" : ""}>480p</option>
                   </select>
                 </div>
                 <div>
                   <label class="field-label" for="conv-fps">${esc(tOr("conv.fps", "FPS"))}</label>
                   <select id="conv-fps" class="line-select" style="width:100%" ${isCopy ? "disabled" : ""}>
                     <option value="0" ${c.fps === 0 ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
                     <option value="60" ${c.fps === 60 ? "selected" : ""}>60 fps</option>
                     <option value="50" ${c.fps === 50 ? "selected" : ""}>50 fps</option>
                     <option value="30" ${c.fps === 30 ? "selected" : ""}>30 fps</option>
                     <option value="25" ${c.fps === 25 ? "selected" : ""}>25 fps</option>
                     <option value="24" ${c.fps === 24 ? "selected" : ""}>24 fps</option>
                   </select>
                 </div>`
              : ""
          }
        </div>

        ${
          !isNoCrf
            ? `<div class="row-inline" style="gap:20px;margin-top:20px">
                 <span class="muted-text mono" id="conv-crfv" style="min-width:74px;font-size:0.9185rem">CRF ${c.crf}</span>
                 <input type="range" id="conv-crf" class="range-slider" aria-label="${esc(tOr("enc.quality", "Quality (CRF)"))}" min="14" max="38" value="${c.crf}" style="flex:1" />
               </div>
               <p class="muted-text" style="margin:6px 0 0;font-size:0.83rem;opacity:0.8">${esc(tOr("enc.quality_hint", "Lower CRF = higher quality, larger file"))}</p>`
            : ""
        }
      </div>`
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="conv-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("conv.start", "Start converting")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-convert">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("convert")}
    </div>
  `;

  ws.querySelectorAll("[data-cmode]").forEach((b) => {
    b.addEventListener("click", () => {
      if (c.uiMode === b.dataset.cmode) return;
      const oldCard = ws.querySelector(".card");
      const oldH = oldCard ? oldCard.offsetHeight : 0;
      if (b.dataset.cmode === "advanced") syncClassicToAdv(c, "convert");
      else syncAdvToClassic(c, "convert");
      c.uiMode = b.dataset.cmode;
      sounds.click();
      hooks.renderPage();
      const nc = ws.querySelector(".card");
      if (nc && oldH > 20 && motionEnabled() && typeof nc.animate === "function") {
        const newH = nc.offsetHeight;
        nc.style.overflow = "hidden";
        const a = nc.animate(
          [{ height: `${oldH}px`, opacity: 0.72 }, { height: `${newH}px`, opacity: 1 }],
          { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        a.onfinish = () => { nc.style.overflow = ""; };
      }
    });
  });
  const dropEl = document.getElementById("conv-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS], ["video", "audio"]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("convert", "conv-clr", c, () => { c.file = null; });
  if (c.uiMode === "advanced") {
    bindEncodePanel(ws, "ep-conv", c, CONVERT_PRESET_GROUPS, f, () => hooks.renderPage(), "convert");
  } else {
    document.getElementById("conv-preset")?.addEventListener("change", (e) => {
      applyPresetToHost(c, e.target.value, "convert");
      sounds.click();
      hooks.renderPage();
    });
    const markConvCustom = () => { c.advPreset = ""; c.preset = ""; syncClassicToAdv(c, "convert"); };
    document.getElementById("conv-fmt")?.addEventListener("change", (e) => { c.format = e.target.value; markConvCustom(); hooks.renderPage(); });
    document.getElementById("conv-enc")?.addEventListener("change", (e) => { c.encMode = e.target.value; markConvCustom(); });
    document.getElementById("conv-abr")?.addEventListener("change", (e) => { c.abitrate = Number(e.target.value) || 192; markConvCustom(); });
    document.getElementById("conv-res")?.addEventListener("change", (e) => { c.resolution = Number(e.target.value); markConvCustom(); });
    document.getElementById("conv-fps")?.addEventListener("change", (e) => { c.fps = Number(e.target.value); markConvCustom(); });
    document.getElementById("conv-crf")?.addEventListener("input", (e) => {
      c.crf = Number(e.target.value);
      markConvCustom();
      document.getElementById("conv-crfv").textContent = `CRF ${c.crf}`;
    });
  }

  document.getElementById("conv-go").addEventListener("click", async () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "convert" }))) return;
    if (c.format === "gif" || c.advPreset === "quick_gif") {
      executeToolJob("convert", c.file.name, "start_convert", (jid) => ({
        req: {
          job_id: jid, path: c.file.path, format: "gif",
          crf: c.crf, resolution: c.resolution || 480, fps: c.fps || 15, abitrate: c.abitrate, enc_mode: c.encMode,
        },
      }));
      return;
    }
    if (c.uiMode !== "advanced") syncClassicToAdv(c, "convert");
    const opts = ensureAdvState(c, "mp4_standard");
    executeToolJob("convert", c.file.name, "start_advanced_encode", (jid) => ({
      req: { job_id: jid, tool: "convert", path: c.file.path, opts },
    }));
  });

  bindPresetMenu(
    ws, "convert",
    () => ({ uiMode: c.uiMode, preset: c.advPreset, format: c.format, crf: c.crf, resolution: c.resolution, fps: c.fps, abitrate: c.abitrate, encMode: c.encMode, adv: c.adv ? { ...c.adv } : null }),
    (s) => { Object.assign(c, s); if (s.preset) c.advPreset = s.preset; }
  );
  bindJobFooter(ws, "convert");
}

/* =========================================================================
   3. FILE COMPRESSOR (`04_compress.png`) — Unified Presets (Classic <-> Advanced)
   ========================================================================= */
export function renderCompress(ws) {
  const c = state.compress;
  const slot = state.jobs.compress;
  const f = c.file;
  const isImg = f && f.kind === "image";
  const adv = ensureAdvState(c, "comp_balanced");
  const curDesc = presetDescription(c.advPreset);
  const userPresets = state.settings?.user_presets || {};

  const imgModes = [
    ["light", tOr("comp.m.light", "Light")],
    ["balanced", tOr("comp.m.balanced", "Balanced")],
    ["strong", tOr("comp.m.strong", "Strong")],
  ];
  const quickChips = [
    ["comp_balanced", tOr("comp.m.balanced", "Balanced")],
    ["comp_light", tOr("comp.m.light", "Light")],
    ["comp_strong", tOr("comp.m.strong", "Strong")],
    ["discord", "Discord 10 MB"],
    ["whatsapp", "WhatsApp 16 MB"],
    ["comp_target", tOr("comp.m.target", "Target size")],
  ];
  const showTargetRow = !isImg && (adv.rc === "size" || c.mode === "target");

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("compress", { presets: true })}

      <div class="mode-row" data-morph="mode">
        <span class="field-label">${esc(tOr("mode.title", "Mode"))}</span>
        <div class="segmented" data-seg-key="comp-mode">
          <button type="button" class="seg-btn" data-pmode="classic" aria-pressed="${c.uiMode !== "advanced"}">${esc(tOr("mode.classic", "Classic"))}</button>
          <button type="button" class="seg-btn" data-pmode="advanced" aria-pressed="${c.uiMode === "advanced"}">${esc(tOr("mode.advanced", "Advanced"))}</button>
        </div>
      </div>

      ${dropZoneHtml({ id: "comp-drop", demo: "compress", exts: "MP4, MKV, MOV, WEBM, AVI, PNG, JPG, WEBP, AVIF, HEIC +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "comp-clr", slot.running) : ""}

      ${
        c.uiMode === "advanced" && !isImg
          ? encodePanelHtml("ep-comp", c, COMPRESS_PRESET_GROUPS, f, "compress")
          : c.uiMode === "advanced" && isImg
            ? `
      <div class="card">
        <div class="form-grid-2" style="margin-bottom:16px">
          <div>
            <label class="field-label" for="cimg-fmt">${esc(tOr("img.format", "Target format"))}</label>
            <select id="cimg-fmt" class="line-select" style="width:100%">
              <option value="same" ${(c.imgFmt || "same") === "same" ? "selected" : ""}>${esc(tOr("comp.img.same", "Keep original format"))}</option>
              <option value="jpg" ${c.imgFmt === "jpg" ? "selected" : ""}>JPG</option>
              <option value="webp" ${c.imgFmt === "webp" ? "selected" : ""}>${esc(tOr("comp.img.webp", "WEBP (smaller)"))}</option>
              <option value="avif" ${c.imgFmt === "avif" ? "selected" : ""}>${esc(tOr("comp.img.avif", "AVIF (smallest)"))}</option>
              <option value="png" ${c.imgFmt === "png" ? "selected" : ""}>PNG (lossless 16T)</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="cimg-max">${esc(tOr("img.resize", "Resize"))}</label>
            <input type="number" id="cimg-max" class="line-input mono" data-unit="px" min="0" max="16384" step="64" value="${c.imgMaxSide || 0}" style="width:154px" />
          </div>
        </div>
        <div class="row-inline" style="gap:16px;margin-bottom:12px">
          <span class="mono muted-text" id="cimg-qv" style="min-width:120px;font-size:0.8889rem">${esc(tOr("img.o.quality", "Quality"))}: ${c.imgQuality ?? 82}</span>
          <input type="range" id="cimg-q" class="range-slider" aria-label="${esc(tOr("img.o.quality", "Quality"))}" min="10" max="100" value="${c.imgQuality ?? 82}" style="flex:1" />
        </div>
        <div style="max-width:220px">
          <label class="field-label" for="cimg-bg">${esc(tOr("img.o.bg", "Alpha flatten background"))}</label>
          <select id="cimg-bg" class="line-select" style="width:100%">
            <option value="#ffffff" ${(c.imgBg || "#ffffff") === "#ffffff" ? "selected" : ""}>${esc(tOr("img.o.white", "White"))}</option>
            <option value="#000000" ${c.imgBg === "#000000" ? "selected" : ""}>${esc(tOr("img.o.black", "Black"))}</option>
          </select>
        </div>
      </div>`
            : isImg
              ? `
      <div class="card">
        <span class="field-label">${esc(tOr("comp.mode", "Compression level"))}</span>
        <div class="segmented" data-seg-key="comp-lvl">
          ${imgModes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-cl="${k}" aria-pressed="${(c.mode === "target" ? "balanced" : c.mode) === k}">${esc(lbl)}</button>`).join("")}
        </div>
        <p class="muted-text" style="margin:6px 0 0;font-size:0.88rem">${esc(tOr(`comp.h.${c.mode === "target" ? "balanced" : c.mode}`, ""))}</p>
      </div>`
              : `
      <div class="card">
        <div style="margin-bottom:${curDesc ? "6px" : "16px"}">
          <label class="field-label" for="comp-preset">${esc(tOr("enc.quick_preset", "Ready-made preset"))}</label>
          <select id="comp-preset" class="line-select" style="width:100%">
            ${presetOptionsHtml(COMPRESS_PRESET_GROUPS, c.advPreset || "", userPresets)}
          </select>
        </div>
        ${curDesc ? `<p class="muted-text" style="margin:0 0 16px;font-size:0.88rem">${esc(curDesc)}</p>` : ""}

        <span class="field-label">${esc(tOr("comp.mode", "Compression level"))}</span>
        <div class="segmented compact-gap" data-seg-key="comp-lvl" style="margin-bottom:16px">
          ${quickChips.map(([pid, lbl]) => `<button type="button" class="seg-btn" data-cpre="${pid}" aria-pressed="${c.advPreset === pid}">${esc(lbl)}</button>`).join("")}
        </div>

        ${
          showTargetRow
            ? `<div class="row-inline" style="gap:10px;margin-bottom:16px;flex-wrap:wrap">
                 <span class="muted-text" style="font-size:0.9259rem">${esc(tOr("enc.target", "Target size"))}</span>
                 <input type="number" id="comp-mb" class="line-input mono" data-unit="MB" aria-label="${esc(tOr("enc.target", "Target size"))}" min="0.5" max="4000" step="0.5" value="${adv.target_mb || c.targetMb}" style="width:128px" />
                 ${[9.5, 15, 24, 48, 100].map((v) => `<button type="button" class="btn-ghost mono" data-mb="${v}" style="font-size:0.8519rem">${v} MB</button>`).join("")}
               </div>`
            : ""
        }

        <div class="form-grid-2">
          <div>
            <label class="field-label" for="comp-enc">${esc(tOr("conv.encoder_l", "Encoder"))}</label>
            <select id="comp-enc" class="line-select" style="width:100%">
              <option value="auto" ${c.encMode === "auto" ? "selected" : ""}>${esc(tOr("enc.auto", "Automatic (GPU if available)"))}</option>
              <option value="cpu" ${c.encMode === "cpu" ? "selected" : ""}>${esc(tOr("enc.cpu_accurate", "CPU (x264, most accurate)"))}</option>
            </select>
          </div>
          <div></div>
        </div>
      </div>`
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="comp-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("comp.start", "Start compressing")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-compress">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("compress")}
    </div>
  `;

  ws.querySelectorAll("[data-pmode]").forEach((b) => {
    b.addEventListener("click", () => {
      if (c.uiMode === b.dataset.pmode) return;
      const oldCard = ws.querySelector(".card");
      const oldH = oldCard ? oldCard.offsetHeight : 0;
      if (b.dataset.pmode === "advanced") syncClassicToAdv(c, "compress");
      else syncAdvToClassic(c, "compress");
      c.uiMode = b.dataset.pmode;
      sounds.click();
      hooks.renderPage();
      const nc = ws.querySelector(".card");
      if (nc && oldH > 20 && motionEnabled() && typeof nc.animate === "function") {
        const newH = nc.offsetHeight;
        nc.style.overflow = "hidden";
        const a = nc.animate(
          [{ height: `${oldH}px`, opacity: 0.72 }, { height: `${newH}px`, opacity: 1 }],
          { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
        a.onfinish = () => { nc.style.overflow = ""; };
      }
    });
  });
  const dropEl = document.getElementById("comp-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...COMPRESS_IMAGE_EXTS], ["video", "compressible"]);
    if (info) { c.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("compress", "comp-clr", c, () => { c.file = null; });
  if (c.uiMode === "advanced" && !isImg) {
    bindEncodePanel(ws, "ep-comp", c, COMPRESS_PRESET_GROUPS, f, () => hooks.renderPage(), "compress");
  } else if (c.uiMode === "advanced" && isImg) {
    document.getElementById("cimg-fmt")?.addEventListener("change", (e) => { c.imgFmt = e.target.value; });
    document.getElementById("cimg-max")?.addEventListener("input", (e) => { c.imgMaxSide = Math.max(0, Number(e.target.value) || 0); });
    document.getElementById("cimg-q")?.addEventListener("input", (e) => {
      c.imgQuality = Number(e.target.value);
      const qv = document.getElementById("cimg-qv");
      if (qv) qv.textContent = `${tOr("img.o.quality", "Quality")}: ${c.imgQuality}`;
    });
    document.getElementById("cimg-bg")?.addEventListener("change", (e) => { c.imgBg = e.target.value; });
  } else if (isImg) {
    ws.querySelectorAll("[data-cl]").forEach((b) => {
      b.addEventListener("click", () => { c.mode = b.dataset.cl; sounds.click(); hooks.renderPage(); });
    });
  } else {
    document.getElementById("comp-preset")?.addEventListener("change", (e) => {
      applyPresetToHost(c, e.target.value, "compress");
      sounds.click();
      hooks.renderPage();
    });
    ws.querySelectorAll("[data-cpre]").forEach((b) => {
      b.addEventListener("click", () => {
        applyPresetToHost(c, b.dataset.cpre, "compress");
        sounds.click();
        hooks.renderPage();
      });
    });
    document.getElementById("comp-mb")?.addEventListener("input", (e) => {
      const val = Math.max(0.5, Number(e.target.value) || 10);
      c.targetMb = val;
      adv.rc = "size";
      adv.target_mb = val;
      c.mode = "target";
    });
    ws.querySelectorAll("[data-mb]").forEach((b) => {
      b.addEventListener("click", () => {
        const val = Number(b.dataset.mb);
        c.targetMb = val;
        adv.rc = "size";
        adv.target_mb = val;
        c.mode = "target";
        sounds.click();
        hooks.renderPage();
      });
    });
    document.getElementById("comp-enc")?.addEventListener("change", (e) => {
      c.encMode = e.target.value;
      adv.encoder = c.encMode === "cpu" ? "cpu" : "auto";
    });
  }

  document.getElementById("comp-go").addEventListener("click", async () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!isImg && !(await ensureDepsOrPrompt({ tool: "compress", is_video: true, is_image: false }))) return;
    if (isImg) {
      if (c.uiMode === "advanced") {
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
      } else {
        executeToolJob("compress", c.file.name, "start_compress", (jid) => ({
          req: {
            job_id: jid, path: c.file.path, mode: c.mode === "target" ? "balanced" : c.mode,
            target_mb: null, enc_mode: "cpu",
          },
        }));
      }
      return;
    }
    const opts = ensureAdvState(c, "comp_balanced");
    executeToolJob("compress", c.file.name, "start_advanced_encode", (jid) => ({
      req: { job_id: jid, tool: "compress", path: c.file.path, opts },
    }));
  });

  bindPresetMenu(
    ws, "compress",
    () => ({ uiMode: c.uiMode, preset: c.advPreset, mode: c.mode, targetMb: c.targetMb, encMode: c.encMode, adv: c.adv ? { ...c.adv } : null }),
    (s) => { Object.assign(c, s); if (s.preset) c.advPreset = s.preset; }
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
    <div class="${pageWrapClass("cut-wrap")}">
      ${pageHeaderHtml("cut", { presets: true })}

      ${dropZoneHtml({ id: "cut-drop", demo: "cut", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "cut-clr", slot.running) : ""}

      ${
        f
          ? `
        <div class="card">
          ${
            mediaUrl && f.has_video
              ? `<video id="cut-player" class="video-stage" src="${esc(mediaUrl)}" crossorigin="anonymous" preload="metadata" style="max-height:340px;width:100%;object-fit:contain;background:#07080b;border-radius:10px;margin-bottom:14px"></video>`
              : mediaUrl
                ? `<audio id="cut-player" src="${esc(mediaUrl)}" crossorigin="anonymous" preload="metadata"></audio>`
                : ""
          }

          <div class="row-inline" style="justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:10px">
            <div class="row-inline" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn-tool" id="cut-play" style="min-width:86px">${iconSpan("play", "sm")}<span>${esc(tOr("cut.play", "Play"))}</span></button>
              <button type="button" class="btn-tool" id="cut-prev" title="${esc(tOr("cut.h.prev_cut", "Previous cut (↑)"))}" aria-label="Previous cut" style="padding:0 10px">${iconSpan("chevrons-left", "sm")}</button>
              <button type="button" class="btn-tool" id="cut-fback" title="${esc(tOr("cut.h.frame_back", "Previous frame (,)"))}" aria-label="Previous frame" style="padding:0 9px">${iconSpan("chevron-left", "sm")}</button>
              <button type="button" class="btn-tool" id="cut-ffwd" title="${esc(tOr("cut.h.frame_fwd", "Next frame (.)"))}" aria-label="Next frame" style="padding:0 9px">${iconSpan("chevron-right", "sm")}</button>
              <button type="button" class="btn-tool" id="cut-next" title="${esc(tOr("cut.h.next_cut", "Next cut (↓)"))}" aria-label="Next cut" style="padding:0 10px">${iconSpan("chevrons-right", "sm")}</button>
              <span class="mono muted-text" id="cut-time" style="font-size:0.9185rem;margin-left:6px">${esc(fmtDurPrecise(c.playhead))} / ${esc(fmtDurPrecise(f.duration))}</span>
            </div>
            <div class="row-inline" style="gap:8px">
              <button type="button" class="icon-btn xs" id="cut-vol-btn" aria-label="Mute">${iconSpan(c.muted ? "volume-x" : "volume-2", "sm")}</button>
              <input type="range" id="cut-vol" class="range-slider" aria-label="${esc(tOr("set.volume", "Volume"))}" min="0" max="100" value="${Math.round((c.muted ? 0 : c.volume) * 100)}" style="width:92px" />
            </div>
          </div>

          <div class="cut-timeline-wrap" id="cut-tl-wrap">
            <div class="cut-hover-bubble" id="cut-hover" hidden>
              <canvas id="cut-hover-cv" width="144" height="81"></canvas>
              <span id="cut-hover-ts">00:00.0</span>
            </div>
            <canvas id="cut-timeline" class="cut-timeline-cv"></canvas>
          </div>

          <div class="row-inline" style="justify-content:space-between;margin-top:10px;flex-wrap:wrap;gap:8px">
            <div class="row-inline" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="btn-tool" id="cut-split" title="Split at playhead (S)">${iconSpan("scissors", "sm")}<span>${esc(tOr("cut.split", "Split"))}</span></button>
              <button type="button" class="btn-tool" id="cut-toggle" title="${esc(tOr("cut.h.remove", "Drop or restore selected segment (Delete)"))}">${iconSpan("ban", "sm")}<span id="cut-tog-lbl">${esc(c.segments[c.selectedIdx]?.kept === false ? tOr("cut.restore", "Restore") : tOr("cut.remove", "Remove"))}</span></button>
              <button type="button" class="btn-tool" id="cut-trim-s">${iconSpan("arrow-left-to-line", "sm")}<span>${esc(tOr("cut.trim_start", "Trim start"))}</span></button>
              <button type="button" class="btn-tool" id="cut-trim-e">${iconSpan("arrow-right-to-line", "sm")}<span>${esc(tOr("cut.trim_end", "Trim end"))}</span></button>
            </div>
            <div class="row-inline" style="gap:6px">
              <button type="button" class="btn-tool" id="cut-undo" ${!c.undoStack.length ? "disabled" : ""} aria-label="Undo" title="${esc(t("common.undo"))}">${iconSpan("undo-2", "sm")}</button>
              <button type="button" class="btn-tool" id="cut-redo" ${!c.redoStack.length ? "disabled" : ""} aria-label="Redo" title="${esc(tOr("common.redo", "Redo"))}">${iconSpan("redo-2", "sm")}</button>
            </div>
          </div>

          <div class="row-inline" style="justify-content:space-between;margin-top:12px;gap:12px">
            <span class="muted-text" id="cut-summary" style="font-size:0.8741rem">${
              c.segments.length === 1 && c.segments[0].start === 0 && Math.abs(c.segments[0].end - f.duration) < 0.1
                ? esc(tOr("cut.summary_none", "Nothing cut yet. Go to a spot, press S to split, then Del to drop a part."))
                : `${keptSegs.length} kept · ${fmtDurPrecise(keptSegs.reduce((a, s) => a + (s.end - s.start), 0))}`
            }</span>
            <button type="button" class="btn-ghost" id="cut-reset" style="font-size:0.8889rem">${iconSpan("rotate-ccw", "xs")}<span>${esc(tOr("cut.reset", "Reset cuts"))}</span></button>
          </div>

          ${advDetailsHtml(
            tOr("cut.more", "More options"),
            `<div class="row-inline" style="gap:24px;flex-wrap:wrap">
               ${toggleRowHtml("cut-lossless", tOr("cut.m.fast", "Fast · lossless"), c.lossless)}
               ${toggleRowHtml("cut-fade", tOr("cut.o.fade", "Fade in and out"), c.fade)}
               ${toggleRowHtml("cut-mute", tOr("cut.o.mute", "Remove audio"), c.mute)}
             </div>
             <p class="muted-text" style="margin:10px 0 0;font-size:0.81rem;opacity:0.75">↑ / ↓: ${esc(tOr("cut.k.cuts", "jump cuts"))} · ← / →: ±1s · , / .: ${esc(tOr("cut.k.frame", "frame by frame"))} · S: ${esc(tOr("cut.k.split", "split"))} · Del: ${esc(tOr("cut.k.remove", "remove"))}</p>`,
            { open: Boolean(c.moreOpen) }
          )}
        </div>`
          : ""
      }

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="cut-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("cut.start", "Cut and save")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-cut">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("cut")}
    </div>
  `;

  const dropEl = document.getElementById("cut-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS], ["video", "audio"]);
    if (info) { logFileLoaded("cut", info); sounds.drop(); loadFileIntoCut(info); }
  });
  bindJobInput("cut", "cut-clr", c, () => { c.file = null; c.segments = []; c.thumbs = []; });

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

    // Keep player mounted & update Cut toolbar/timeline completely in-place (0 blink, 0 scroll jump!)
    const syncCutUi = () => {
      const kept = c.segments.filter((s) => s.kept);
      const sumEl = document.getElementById("cut-summary");
      if (sumEl) {
        sumEl.textContent =
          c.segments.length === 1 && c.segments[0].start === 0 && Math.abs(c.segments[0].end - dur) < 0.1
            ? tOr("cut.summary_none", "Nothing cut yet. Go to a spot, press S to split, then Del to drop a part.")
            : `${kept.length} kept · ${fmtDurPrecise(kept.reduce((a, s) => a + (s.end - s.start), 0))}`;
      }
      const undoB = document.getElementById("cut-undo");
      const redoB = document.getElementById("cut-redo");
      if (undoB) undoB.disabled = !c.undoStack.length;
      if (redoB) redoB.disabled = !c.redoStack.length;
      const togLbl = document.getElementById("cut-tog-lbl");
      const curSeg = c.segments[c.selectedIdx];
      if (togLbl && curSeg) togLbl.textContent = curSeg.kept ? tOr("cut.remove", "Remove") : tOr("cut.restore", "Keep");
      const swL = document.getElementById("cut-lossless");
      const swF = document.getElementById("cut-fade");
      const swM = document.getElementById("cut-mute");
      setSwitchChecked(swL, c.lossless);
      setSwitchChecked(swF, c.fade);
      setSwitchChecked(swM, c.mute);
      drawTimeline();
    };

    const cutEdges = () => {
      const set = new Set([0, dur]);
      for (const s of c.segments) { set.add(s.start); set.add(s.end); }
      return Array.from(set).sort((a, b) => a - b);
    };
    const jumpCut = (dir) => {
      const edges = cutEdges();
      const eps = 0.025;
      if (dir < 0) {
        const prev = edges.filter((t) => t < c.playhead - eps);
        seekTo(prev.length ? prev[prev.length - 1] : 0);
      } else {
        const nxt = edges.find((t) => t > c.playhead + eps);
        seekTo(nxt != null ? nxt : dur);
      }
      syncCutUi();
      sounds.click();
    };
    const stepFrame = (dir) => {
      const fps = f.fps > 1 ? f.fps : 30;
      seekTo(Math.max(0, Math.min(dur, c.playhead + dir / fps)));
      syncCutUi();
    };
    const nudgeSec = (delta) => {
      seekTo(Math.max(0, Math.min(dur, c.playhead + delta)));
      syncCutUi();
    };
    hooks.cutAction = (act) => {
      if (state.activePage !== "cut" || !c.file) return false;
      if (act === "prev") { jumpCut(-1); return true; }
      if (act === "next") { jumpCut(1); return true; }
      if (act === "fback") { stepFrame(-1); return true; }
      if (act === "ffwd") { stepFrame(1); return true; }
      if (act === "home") { seekTo(0); syncCutUi(); return true; }
      if (act === "end") { seekTo(dur); syncCutUi(); return true; }
      if (act === "left") { nudgeSec(-1); return true; }
      if (act === "right") { nudgeSec(1); return true; }
      if (act === "left5") { nudgeSec(-5); return true; }
      if (act === "right5") { nudgeSec(5); return true; }
      return false;
    };

    player?.addEventListener("timeupdate", () => {
      if (!scrubbing) {
        const curT = player.currentTime || 0;
        // Skip over dropped segments automatically during playback (exact v3 `cut.py`)
        if (!player.paused && c.segments.length > 1) {
          const hit = c.segments.find((s) => curT >= s.start && curT < s.end - 0.04);
          if (hit && !hit.kept) {
            const nxtKept = c.segments.find((s) => s.kept && s.start >= hit.end - 0.02);
            if (nxtKept) { player.currentTime = nxtKept.start; c.playhead = nxtKept.start; }
            else { player.pause(); }
          } else {
            c.playhead = curT;
          }
        } else {
          c.playhead = curT;
        }
        const si = c.segments.findIndex((s) => c.playhead >= s.start && c.playhead <= s.end);
        if (si >= 0) c.selectedIdx = si;
        const tEl = document.getElementById("cut-time");
        if (tEl) tEl.textContent = `${fmtDurPrecise(c.playhead)} / ${fmtDurPrecise(dur)}`;
        const togLbl = document.getElementById("cut-tog-lbl");
        if (togLbl && c.segments[c.selectedIdx]) togLbl.textContent = c.segments[c.selectedIdx].kept ? tOr("cut.remove", "Remove") : tOr("cut.restore", "Keep");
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

    document.getElementById("cut-prev")?.addEventListener("click", () => jumpCut(-1));
    document.getElementById("cut-next")?.addEventListener("click", () => jumpCut(1));
    document.getElementById("cut-fback")?.addEventListener("click", () => stepFrame(-1));
    document.getElementById("cut-ffwd")?.addEventListener("click", () => stepFrame(1));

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
      const vb = document.getElementById("cut-vol-btn");
      if (vb) vb.innerHTML = iconSpan(c.muted ? "volume-x" : "volume-2", "sm");
    });
    document.getElementById("cut-vol-btn").addEventListener("click", () => {
      c.muted = !c.muted;
      if (player) player.muted = c.muted;
      const vb = document.getElementById("cut-vol-btn");
      if (vb) vb.innerHTML = iconSpan(c.muted ? "volume-x" : "volume-2", "sm");
      const vr = document.getElementById("cut-vol");
      if (vr) vr.value = String(Math.round((c.muted ? 0 : c.volume) * 100));
    });

    document.getElementById("cut-split").addEventListener("click", () => {
      const idx = c.segments.findIndex((s) => c.playhead > s.start + 0.08 && c.playhead < s.end - 0.08);
      if (idx < 0) return;
      pushUndo();
      const s = c.segments[idx];
      c.segments.splice(idx, 1, { start: s.start, end: c.playhead, kept: s.kept }, { start: c.playhead, end: s.end, kept: s.kept });
      c.selectedIdx = idx + 1;
      sounds.click();
      syncCutUi();
    });
    document.getElementById("cut-toggle").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s) return;
      pushUndo();
      s.kept = !s.kept;
      sounds.click();
      syncCutUi();
    });
    document.getElementById("cut-trim-s").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s || c.playhead >= s.end - 0.08 || c.playhead <= s.start) return;
      pushUndo(); s.start = c.playhead; sounds.click(); syncCutUi();
    });
    document.getElementById("cut-trim-e").addEventListener("click", () => {
      const s = c.segments[c.selectedIdx];
      if (!s || c.playhead <= s.start + 0.08 || c.playhead >= s.end) return;
      pushUndo(); s.end = c.playhead; sounds.click(); syncCutUi();
    });
    document.getElementById("cut-undo")?.addEventListener("click", () => {
      const prev = c.undoStack.pop();
      if (prev) { c.redoStack.push(c.segments.map((x) => ({ ...x }))); c.segments = prev; c.selectedIdx = Math.min(c.selectedIdx, prev.length - 1); sounds.click(); syncCutUi(); }
    });
    document.getElementById("cut-redo")?.addEventListener("click", () => {
      const nxt = c.redoStack.pop();
      if (nxt) { c.undoStack.push(c.segments.map((x) => ({ ...x }))); c.segments = nxt; c.selectedIdx = Math.min(c.selectedIdx, nxt.length - 1); sounds.click(); syncCutUi(); }
    });
    document.getElementById("cut-reset")?.addEventListener("click", () => {
      pushUndo(); c.segments = [{ start: 0, end: dur, kept: true }]; c.selectedIdx = 0; sounds.click(); syncCutUi();
    });
    ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { c.moreOpen = e.target.open; });
    document.getElementById("cut-lossless")?.addEventListener("click", () => { c.lossless = !c.lossless; sounds.toggle(c.lossless); syncCutUi(); });
    document.getElementById("cut-fade")?.addEventListener("click", () => { c.fade = !c.fade; if (c.fade) c.lossless = false; sounds.toggle(c.fade); syncCutUi(); });
    document.getElementById("cut-mute")?.addEventListener("click", () => { c.mute = !c.mute; sounds.toggle(c.mute); syncCutUi(); });

    requestAnimationFrame(drawTimeline);
  }

  document.getElementById("cut-go").addEventListener("click", async () => {
    if (!c.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    const kept = c.segments.filter((s) => s.kept);
    if (!kept.length) { showToast("Keep at least one segment."); return; }
    if (!(await ensureDepsOrPrompt({ tool: "cut" }))) return;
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
    ["forward", tOr("speed.dir.forward", "Forward")],
    ["reverse", tOr("speed.dir.reverse", "Reverse")],
    ["boomerang", tOr("speed.dir.boomerang", "Boomerang (forward + back)")],
  ];
  const loops = [1, 2, 3, 5, 10];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("speed", { presets: true })}

      ${dropZoneHtml({ id: "spd-drop", demo: "speed", exts: "MP4, MKV, MOV, WEBM, AVI +14", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "spd-clr", slot.running) : ""}
      ${audioCardSlotHtml("spd-wf", Boolean(f))}

      <div class="card">
        <span class="field-label">${esc(tOr("speed.speed", "Speed"))}</span>
        <div class="segmented" data-seg-key="spd-r">
          ${speeds.map((v) => `<button type="button" class="seg-btn" data-sp="${v}" aria-pressed="${s.speed === v}">${v}×</button>`).join("")}
        </div>

        <span class="field-label">${esc(tOr("speed.direction", "Direction"))}</span>
        <div class="segmented" data-seg-key="spd-d">
          ${dirs.map(([k, lbl]) => `<button type="button" class="seg-btn" data-sd="${k}" aria-pressed="${s.direction === k}">${esc(lbl)}</button>`).join("")}
        </div>

        <span class="field-label">${esc(tOr("speed.loops", "Play it this many times"))}</span>
        <div class="segmented" data-seg-key="spd-l">
          ${loops.map((n) => `<button type="button" class="seg-btn" data-sl="${n}" aria-pressed="${s.loops === n}">${n}</button>`).join("")}
        </div>

        <div class="v3-toggle-stack">
          ${toggleRowHtml("spd-pitch", tOr("speed.keep_pitch", "Keep the pitch (no chipmunk voice)"), s.keepPitch)}
          ${toggleRowHtml("spd-mute", tOr("speed.mute", "Remove audio"), s.mute)}
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="spd-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("speed.start", "Create")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-speed">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("speed")}
    </div>
  `;

  const dropEl = document.getElementById("spd-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS], ["video", "audio"]);
    if (info) { s.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("speed", "spd-clr", s, () => { s.file = null; });
  ws.querySelectorAll("[data-sp]").forEach((b) => b.addEventListener("click", () => { s.speed = Number(b.dataset.sp); sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-sd]").forEach((b) => b.addEventListener("click", () => { s.direction = b.dataset.sd; sounds.click(); hooks.renderPage(); }));
  ws.querySelectorAll("[data-sl]").forEach((b) => b.addEventListener("click", () => { s.loops = Number(b.dataset.sl); sounds.click(); hooks.renderPage(); }));
  document.getElementById("spd-pitch").addEventListener("click", () => { s.keepPitch = !s.keepPitch; sounds.toggle(s.keepPitch); hooks.renderPage(); });
  document.getElementById("spd-mute").addEventListener("click", () => { s.mute = !s.mute; sounds.toggle(s.mute); hooks.renderPage(); });

  document.getElementById("spd-go").addEventListener("click", async () => {
    if (!s.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "speed" }))) return;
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
    ["auto", tOr("vert.mode.auto", "Auto follow")],
    ["center", tOr("vert.mode.center", "Center")],
    ["manual", tOr("vert.mode.manual", "Manual")],
    ["fit", tOr("vert.mode.fit", "Fit")],
  ];
  const hints = {
    auto: tOr("vert.h.auto", "Finds the person and keeps them in frame; with no person it follows the motion."),
    center: tOr("vert.h.center", "Keeps the exact horizontal center of the video in a sharp 9:16 crop."),
    manual: tOr("vert.h.manual", "Slide left or right to lock the exact 9:16 crop position."),
    fit: tOr("vert.h.fit", "Shows the full landscape video inside 9:16 with a soft blurred background."),
  };

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("vertical", { presets: true })}

      ${dropZoneHtml({ id: "vt-drop", demo: "vertical", exts: "MP4, MKV, MOV, WEBM, AVI +6", slim: Boolean(f) })}
      ${f ? fileChipHtml(f, "vt-clr", slot.running) : ""}

      <div class="card">
        <span class="field-label">${esc(tOr("vert.mode", "Framing"))}</span>
        <div class="segmented" data-seg-key="vt-m">
          ${modes.map(([k, lbl]) => `<button type="button" class="seg-btn" data-vm="${k}" aria-pressed="${v.mode === k}">${esc(lbl)}</button>`).join("")}
        </div>
        <p class="muted-text" style="margin:0;font-size:0.9037rem">${esc(hints[v.mode] || hints.auto)}</p>

        ${
          v.mode === "manual"
            ? `<div class="row-inline" style="gap:18px;margin-top:18px">
                 <span class="muted-text" style="font-size:0.8889rem">${esc(tOr("vert.pos", "Position"))}</span>
                 <input type="range" id="vt-pan" class="range-slider" aria-label="${esc(tOr("vert.pos", "Position"))}" min="-100" max="100" value="${Math.round(v.pan * 100)}" style="flex:1" />
                 <span class="mono muted-text" id="vt-panv" style="min-width:44px;text-align:right;font-size:0.8889rem">${Math.round(v.pan * 100)}%</span>
               </div>`
            : ""
        }
      </div>

      ${f ? `
        <div class="card" id="vt-pv-card">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:12px">
            <span class="field-label" style="margin:0">${esc(tOr("common.preview", "Preview"))}</span>
            <span class="muted-text mono" style="font-size:0.82rem">${f.width && f.height ? `${f.width}×${f.height} → ${Math.round((v.height || 1920) * 9 / 16)}×${v.height || 1920}` : "9:16"}</span>
          </div>
          <div class="reframe-pv-grid">
            <div class="reframe-pv-box"><canvas id="vt-pv-src"></canvas></div>
            <div class="reframe-pv-box"><canvas id="vt-pv-out"></canvas></div>
          </div>
        </div>` : ""}

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="vt-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("vert.start", "Make vertical")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-vertical">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("vertical")}
    </div>
  `;

  const drawVerticalPreview = () => {
    const img = v._pvImg;
    const cSrc = document.getElementById("vt-pv-src");
    const cOut = document.getElementById("vt-pv-out");
    if (!img || !cSrc || !cOut) return;
    const iw = img.naturalWidth || 1280;
    const ih = img.naturalHeight || 720;
    const targetAr = 9 / 16;

    // Left: source frame + 9:16 crop overlay
    const sH = 212;
    const sW = Math.max(120, Math.min(480, Math.round(sH * (iw / ih))));
    cSrc.width = sW; cSrc.height = sH;
    const sx = cSrc.getContext("2d");
    sx.drawImage(img, 0, 0, sW, sH);

    const cropW = Math.min(iw, ih * targetAr);
    const cropH = Math.min(ih, iw / targetAr);
    const pan = v.mode === "manual" ? v.pan : 0;
    const cx0 = Math.max(0, Math.min(iw - cropW, (iw - cropW) * (0.5 + pan * 0.5)));
    const cy0 = (ih - cropH) * 0.5;

    if (v.mode !== "fit") {
      const rx = (cx0 / iw) * sW;
      const ry = (cy0 / ih) * sH;
      const rw = (cropW / iw) * sW;
      const rh = (cropH / ih) * sH;
      sx.fillStyle = "rgba(0, 0, 0, 0.56)";
      sx.fillRect(0, 0, rx, sH);
      sx.fillRect(rx + rw, 0, sW - (rx + rw), sH);
      sx.strokeStyle = v.mode === "auto" ? "#4D8CFF" : "#FFFFFF";
      sx.lineWidth = 2;
      sx.strokeRect(rx + 1, ry + 1, Math.max(2, rw - 2), Math.max(2, rh - 2));
    }

    // Right: resulting 9:16 frame
    const oH = 212;
    const oW = Math.round(oH * targetAr);
    cOut.width = oW; cOut.height = oH;
    const ox = cOut.getContext("2d");
    ox.fillStyle = "#090a0e";
    ox.fillRect(0, 0, oW, oH);
    if (v.mode === "fit") {
      ox.save();
      ox.filter = "blur(12px) brightness(0.58)";
      ox.drawImage(img, cx0, cy0, cropW, cropH, -12, -12, oW + 24, oH + 24);
      ox.restore();
      const fh = Math.round(oW * (ih / iw));
      ox.drawImage(img, 0, (oH - fh) * 0.5, oW, fh);
    } else {
      ox.drawImage(img, cx0, cy0, cropW, cropH, 0, 0, oW, oH);
    }
  };

  if (f) {
    if (v._pvPath === f.path && v._pvImg) {
      requestAnimationFrame(drawVerticalPreview);
    } else {
      v._pvPath = f.path;
      v._pvImg = null;
      const ts = (f.duration || 0) * 0.3;
      invoke("cmd_grab_frame", { path: f.path, timeSec: ts, maxW: 720 }).then((url) => {
        if (v.file?.path !== f.path || !url) return;
        const img = new Image();
        img.onload = () => { v._pvImg = img; drawVerticalPreview(); };
        img.src = url;
      }).catch(() => {});
    }
  }

  const dropEl = document.getElementById("vt-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia(VIDEO_EXTS, ["video"]);
    if (info) { v.file = info; v._pvImg = null; v._pvPath = ""; logFileLoaded("vertical", info); sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("vertical", "vt-clr", v, () => { v.file = null; v._pvImg = null; v._pvPath = ""; });
  ws.querySelectorAll("[data-vm]").forEach((b) => b.addEventListener("click", () => { v.mode = b.dataset.vm; sounds.click(); hooks.renderPage(); }));
  document.getElementById("vt-pan")?.addEventListener("input", (e) => {
    v.pan = Number(e.target.value) / 100;
    document.getElementById("vt-panv").textContent = `${e.target.value}%`;
    drawVerticalPreview();
  });

  document.getElementById("vt-go").addEventListener("click", async () => {
    if (!v.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "vertical" }))) return;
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
  const photos = Array.isArray(g.photos) ? g.photos : [];
  const isPhotos = photos.length > 0 && !f;
  const colors = g.colors || 256;
  const loopMode = g.loopMode || "forever";
  const speed = g.speed || 1.0;
  const outFmt = g.format || "gif";
  const statsMode = g.statsMode || "diff";
  const perPhoto = g.perPhotoSec || 1.0;
  const dur = f?.duration || 0;
  const endVal = g.end > g.start + 0.05 ? Math.min(g.end, dur || g.end) : Math.min(15, dur || 10);
  const clipDur = Math.max(0.2, endVal - (g.start || 0));
  const mediaUrl = f && isTauri() ? fileToUrl(f.path) : "";

  const estBytes = () => {
    const effW = g.discord ? Math.min(g.width, 480) : g.width;
    const effFps = g.discord ? Math.min(g.fps, 15) : g.fps;
    const ar = f?.width && f?.height ? f.height / f.width : 9 / 16;
    const h = Math.max(80, effW * ar);
    const mult = (loopMode === "boomerang" ? 2 : 1) / Math.max(0.25, speed);
    const bpp = outFmt === "webp" ? 0.045 : (0.14 * (colors / 256) * (g.dither === "none" ? 0.72 : 1.0));
    const nFrames = isPhotos ? photos.length : Math.min(g.discord ? 20 : 120, clipDur) * mult * effFps;
    return Math.round(effW * h * bpp * Math.max(1, nFrames));
  };
  const estMb = estBytes() / 1_048_576;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("gif", { presets: true })}

      ${dropZoneHtml({ id: "gif-drop", demo: "gif", multiple: true, exts: "MP4, MKV, MOV, WEBM, AVI + PNG, JPG", slim: Boolean(f || isPhotos) })}
      ${f ? fileChipHtml(f, "gif-clr", slot.running) : isPhotos ? `
        <div class="file-chip">
          <div class="file-chip-meta">
            <span class="file-chip-name">${photos.length} ${esc(tOr("gif.photos_loaded", "photo(s) selected"))}</span>
            <span class="file-chip-sub">${esc(photos[0].split(/[\\/]/).pop() || "")}${photos.length > 1 ? ` + ${photos.length - 1}` : ""}</span>
          </div>
          <button type="button" class="icon-btn xs" id="gif-clr" aria-label="Clear">${iconSpan("x", "xs")}</button>
        </div>` : ""}

      ${f ? `
        <div class="card" id="gif-pv-card">
          ${mediaUrl ? `<video id="gif-player" src="${esc(mediaUrl)}" muted playsinline loop preload="metadata" style="width:100%;max-height:270px;object-fit:contain;background:#07080b;border-radius:10px;display:block"></video>` : ""}
          ${dur > 0.2 ? `
            <div class="gif-range-bar" id="gif-rbar">
              ${(g._strip || []).map((u) => `<img src="${esc(u)}" alt="" />`).join("")}
              <div class="gif-range-mask" id="gif-rm-l" style="left:0;width:${((g.start / dur) * 100).toFixed(2)}%"></div>
              <div class="gif-range-mask" id="gif-rm-r" style="right:0;width:${(((dur - endVal) / dur) * 100).toFixed(2)}%"></div>
              <div class="gif-range-win" id="gif-rwin" style="left:${((g.start / dur) * 100).toFixed(2)}%;width:${(((endVal - g.start) / dur) * 100).toFixed(2)}%">
                <span class="gif-range-hdl is-l" data-gh="l"></span>
                <span class="gif-range-hdl is-r" data-gh="r"></span>
              </div>
            </div>` : ""}
          <div class="row-inline" style="justify-content:space-between;align-items:flex-end;gap:14px;margin-top:14px;flex-wrap:wrap">
            <div class="row-inline" style="gap:14px;align-items:flex-end">
              <div>
                <label class="field-label" for="gif-s">${esc(tOr("gif.start_s", "Start (s)"))}</label>
                <input type="number" id="gif-s" class="line-input mono" min="0" max="${dur || 60}" step="0.1" value="${Number(g.start || 0).toFixed(1)}" style="width:96px" />
              </div>
              <div>
                <label class="field-label" for="gif-e">${esc(tOr("gif.end_s", "End (s)"))}</label>
                <input type="number" id="gif-e" class="line-input mono" min="0.1" max="${dur || 60}" step="0.1" value="${Number(endVal).toFixed(1)}" style="width:96px" />
              </div>
            </div>
            <div class="row-inline" style="gap:6px;flex-wrap:wrap">
              ${[2, 3, 5].map((sec) => `<button type="button" class="btn-tool" data-gdur="${sec}" style="height:30px;padding:0 10px;font-size:0.82rem">${sec} s</button>`).join("")}
              <button type="button" class="btn-outline" id="gif-fit" style="height:30px;padding:0 11px;font-size:0.82rem">${esc(tOr("gif.fit", "Fit Discord"))}</button>
            </div>
          </div>
          <p class="muted-text mono" id="gif-est" style="margin:10px 0 0;font-size:0.82rem">
            ${clipDur.toFixed(1)} s · ~${estMb < 1 ? `${Math.round(estMb * 1024)} KB` : `${estMb.toFixed(1)} MB`}${estMb <= 9.8 ? " · Discord OK" : " · > 10 MB"}
          </p>
        </div>` : ""}

      <div class="card">
        <div class="form-grid-2" style="margin-bottom:16px">
          ${!isPhotos ? `
            <div>
              <label class="field-label" for="gif-fps">FPS</label>
              <select id="gif-fps" class="line-select" style="width:100%">
                ${[10, 12, 15, 20, 24, 30].map((v) => `<option value="${v}" ${g.fps === v ? "selected" : ""}>${v} fps</option>`).join("")}
              </select>
            </div>` : `
            <div>
              <label class="field-label" for="gif-pp">${esc(tOr("gif.per_photo", "Seconds per photo"))}</label>
              <input type="number" id="gif-pp" class="line-input mono" data-unit="s" min="0.1" max="10" step="0.1" value="${perPhoto}" style="width:136px" />
            </div>`}
          <div>
            <label class="field-label" for="gif-w">${esc(tOr("gif.width", "Width"))}</label>
            <select id="gif-w" class="line-select" style="width:100%">
              ${[240, 320, 400, 480, 640, 720, 800, 960].map((v) => `<option value="${v}" ${g.width === v ? "selected" : ""}>${v} px</option>`).join("")}
            </select>
          </div>
        </div>

        ${!isPhotos ? toggleRowHtml("gif-disc", tOr("gif.discord", "Discord mode (auto-shrink below 10 MB)"), g.discord) : ""}

        ${advDetailsHtml(
          tOr("cut.more", "More options"),
          `<div class="form-grid-2">
             <div>
               <label class="field-label" for="gif-fmt">${esc(tOr("gif.format", "Output format"))}</label>
               <select id="gif-fmt" class="line-select" style="width:100%">
                 <option value="gif" ${outFmt === "gif" ? "selected" : ""}>GIF (universal)</option>
                 <option value="webp" ${outFmt === "webp" ? "selected" : ""}>Animated WebP (smaller, 24-bit color)</option>
               </select>
             </div>
             <div>
               <label class="field-label" for="gif-loop">${esc(tOr("gif.loop", "Loop mode"))}</label>
               <select id="gif-loop" class="line-select" style="width:100%">
                 <option value="forever" ${loopMode === "forever" ? "selected" : ""}>${esc(tOr("gif.l.forever", "Loop forever"))}</option>
                 <option value="once" ${loopMode === "once" ? "selected" : ""}>${esc(tOr("gif.l.once", "Play once"))}</option>
                 ${!isPhotos ? `<option value="boomerang" ${loopMode === "boomerang" ? "selected" : ""}>${esc(tOr("gif.l.boom", "Boomerang (forward + reverse)"))}</option>` : ""}
               </select>
             </div>
             ${outFmt === "gif" ? `
               <div>
                 <label class="field-label" for="gif-dith">${esc(tOr("gif.dither", "Dithering"))}</label>
                 <select id="gif-dith" class="line-select" style="width:100%">
                   <option value="floyd_steinberg" ${(g.dither || "floyd_steinberg") === "floyd_steinberg" ? "selected" : ""}>Floyd-Steinberg (smooth gradients)</option>
                   <option value="sierra2_4a" ${g.dither === "sierra2_4a" ? "selected" : ""}>Sierra 2-4A (balanced)</option>
                   <option value="bayer" ${g.dither === "bayer" ? "selected" : ""}>Bayer (crisp, smaller file)</option>
                   <option value="none" ${g.dither === "none" ? "selected" : ""}>None (flat graphics / smallest)</option>
                 </select>
               </div>
               <div>
                 <label class="field-label" for="gif-col">${esc(tOr("gif.colors", "Palette colors"))}</label>
                 <select id="gif-col" class="line-select" style="width:100%">
                   <option value="256" ${colors === 256 ? "selected" : ""}>${esc(tOr("gif.colors_best", "256 (best quality)"))}</option>
                   <option value="128" ${colors === 128 ? "selected" : ""}>128</option>
                   <option value="64" ${colors === 64 ? "selected" : ""}>64</option>
                 </select>
               </div>
               <div>
                 <label class="field-label" for="gif-sm">${esc(tOr("gif.stats", "Palette strategy"))}</label>
                 <select id="gif-sm" class="line-select" style="width:100%">
                   <option value="diff" ${statsMode === "diff" ? "selected" : ""}>Diff (best for motion)</option>
                   <option value="full" ${statsMode === "full" ? "selected" : ""}>Full frame (best for slides / text)</option>
                 </select>
               </div>` : ""}
             ${!isPhotos ? `
               <div>
                 <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                   <span class="field-label" style="margin:0">${esc(tOr("gif.speed", "Playback speed"))}</span>
                   <span class="mono muted-text" id="gif-spdv" style="font-size:0.84rem">${speed.toFixed(2).replace(/\.00$/, "")}×</span>
                 </div>
                 <input type="range" id="gif-spd" class="range-slider" aria-label="${esc(tOr("gif.speed", "Playback speed"))}" min="50" max="200" step="10" value="${Math.round(speed * 100)}" style="width:100%" />
               </div>` : ""}
           </div>`,
          Boolean(g.advOpen)
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f || isPhotos ? "" : "is-empty-hint"}" id="gif-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(outFmt === "webp" ? tOr("gif.start_webp", "Create WebP") : tOr("gif.run", "Create GIF")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-gif">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("gif")}
    </div>
  `;

  const updateGifEst = () => {
    const el = document.getElementById("gif-est");
    if (!el || !f) return;
    const ev = g.end > g.start + 0.05 ? Math.min(g.end, dur || g.end) : (dur || 10);
    const cd = Math.max(0.2, ev - (g.start || 0));
    const effW = g.discord ? Math.min(g.width, 480) : g.width;
    const effFps = g.discord ? Math.min(g.fps, 15) : g.fps;
    const ar = f.width && f.height ? f.height / f.width : 9 / 16;
    const h = Math.max(80, effW * ar);
    const mult = ((g.loopMode || "forever") === "boomerang" ? 2 : 1) / Math.max(0.25, g.speed || 1);
    const bpp = (g.format || "gif") === "webp" ? 0.045 : (0.14 * ((g.colors || 256) / 256) * (g.dither === "none" ? 0.72 : 1));
    const mb = (effW * h * bpp * Math.max(1, Math.min(g.discord ? 20 : 120, cd) * mult * effFps)) / 1_048_576;
    el.textContent = `${cd.toFixed(1)} s · ~${mb < 1 ? `${Math.round(mb * 1024)} KB` : `${mb.toFixed(1)} MB`}${mb <= 9.8 ? " · Discord OK" : " · > 10 MB"}`;
  };

  if (f && dur > 0.2) {
    if (g._stripPath !== f.path) {
      g._stripPath = f.path;
      g._strip = [];
      invoke("cmd_grab_filmstrip", { path: f.path, count: 12, thumbW: 112 }).then((arr) => {
        if (g.file?.path === f.path && Array.isArray(arr) && arr.length) {
          g._strip = arr;
          if (state.activePage === "gif") hooks.renderPage();
        }
      }).catch(() => {});
    }
    const vid = document.getElementById("gif-player");
    if (vid) {
      vid.playbackRate = Math.max(0.25, Math.min(4, g.speed || 1));
      vid.addEventListener("loadedmetadata", () => {
        vid.currentTime = g.start || 0;
        vid.play().catch(() => {});
      });
      vid.addEventListener("timeupdate", () => {
        const hi = g.end > g.start + 0.05 ? g.end : dur;
        if (vid.currentTime >= hi || vid.currentTime < (g.start || 0) - 0.15) {
          vid.currentTime = g.start || 0;
        }
      });
    }
    const rbar = document.getElementById("gif-rbar");
    if (rbar) {
      let mode = ""; let sx = 0; let s0 = 0; let e0 = 0;
      const syncBar = () => {
        const lo = Math.max(0, Math.min(dur - 0.2, g.start || 0));
        const hi = Math.max(lo + 0.2, Math.min(dur, g.end > lo ? g.end : dur));
        const ml = document.getElementById("gif-rm-l");
        const mr = document.getElementById("gif-rm-r");
        const rw = document.getElementById("gif-rwin");
        if (ml) ml.style.width = `${(lo / dur * 100).toFixed(2)}%`;
        if (mr) mr.style.width = `${((dur - hi) / dur * 100).toFixed(2)}%`;
        if (rw) { rw.style.left = `${(lo / dur * 100).toFixed(2)}%`; rw.style.width = `${((hi - lo) / dur * 100).toFixed(2)}%`; }
        const si = document.getElementById("gif-s"); const ei = document.getElementById("gif-e");
        if (si) si.value = lo.toFixed(1);
        if (ei) ei.value = hi.toFixed(1);
        updateGifEst();
      };
      rbar.addEventListener("pointerdown", (e) => {
        const hdl = e.target.closest?.("[data-gh]");
        mode = hdl ? hdl.dataset.gh : e.target.closest?.("#gif-rwin") ? "m" : "";
        if (!mode) return;
        sx = e.clientX; s0 = g.start || 0; e0 = g.end > s0 ? g.end : dur;
        rbar.setPointerCapture?.(e.pointerId);
      });
      rbar.addEventListener("pointermove", (e) => {
        if (!mode) return;
        const w = Math.max(1, rbar.clientWidth);
        const dt = ((e.clientX - sx) / w) * dur;
        if (mode === "l") g.start = Number(Math.max(0, Math.min(e0 - 0.2, s0 + dt)).toFixed(1));
        else if (mode === "r") g.end = Number(Math.max(s0 + 0.2, Math.min(dur, e0 + dt)).toFixed(1));
        else {
          const span = e0 - s0;
          const ns = Math.max(0, Math.min(dur - span, s0 + dt));
          g.start = Number(ns.toFixed(1));
          g.end = Number((ns + span).toFixed(1));
        }
        syncBar();
      });
      rbar.addEventListener("pointerup", () => {
        if (mode && vid) vid.currentTime = g.start || 0;
        mode = "";
      });
    }
  }

  const dropEl = document.getElementById("gif-drop");
  dropEl.addEventListener("click", async () => {
    const paths = await pickFiles({ title: t("drop.choose"), filters: [{ name: t("drop.supported"), extensions: [...VIDEO_EXTS, ...IMG_EXTS] }] });
    if (!paths.length) { if (!isTauri()) showToast("Desktop file dialog active in native Tauri app."); return; }
    const info = await readFile(paths[0], ["video", "image"]);
    if (!info) return;
    if (info.kind === "image") {
      g.file = null; g.photos = paths; g._strip = []; g._stripPath = "";
      logFileLoaded("gif", paths.map((p) => p.split(/[\\/]/).pop()));
    } else {
      g.photos = []; g.file = info; g._strip = []; g._stripPath = "";
      g.start = 0; g.end = Math.min(10, Number((info.duration || 0).toFixed(1)));
      logFileLoaded("gif", info);
    }
    sounds.drop();
    hooks.renderPage();
  });
  bindJobInput("gif", "gif-clr", g, () => { g.file = null; g.photos = []; g._strip = []; g._stripPath = ""; });
  ws.querySelectorAll("[data-gdur]").forEach((b) => b.addEventListener("click", () => {
    const len = Number(b.dataset.gdur);
    g.end = Number(Math.min(dur || (g.start + len), (g.start || 0) + len).toFixed(1));
    sounds.click();
    hooks.renderPage();
  }));
  document.getElementById("gif-fit")?.addEventListener("click", () => {
    if (!f) return;
    const effW = Math.min(g.width, 480);
    const effFps = Math.min(g.fps, 15);
    const ar = f.width && f.height ? f.height / f.width : 9 / 16;
    const bpp = (g.format || "gif") === "webp" ? 0.045 : 0.14 * ((g.colors || 256) / 256);
    const maxSec = Math.max(1, Math.min(20, (9.2 * 1_048_576) / Math.max(1, effW * (effW * ar) * bpp * effFps)));
    g.width = effW; g.fps = effFps; g.discord = true;
    g.end = Number(Math.min(dur || maxSec, (g.start || 0) + maxSec).toFixed(1));
    sounds.click();
    showToast(`Fit Discord: ${(g.end - (g.start || 0)).toFixed(1)}s · ${effW}px · ${effFps} fps`);
    hooks.renderPage();
  });
  document.getElementById("gif-fps")?.addEventListener("change", (e) => { g.fps = Number(e.target.value); updateGifEst(); });
  document.getElementById("gif-pp")?.addEventListener("input", (e) => { g.perPhotoSec = Math.max(0.1, Number(e.target.value) || 1); });
  document.getElementById("gif-w").addEventListener("change", (e) => { g.width = Number(e.target.value); updateGifEst(); });
  document.getElementById("gif-s")?.addEventListener("input", (e) => { g.start = Math.max(0, Number(e.target.value) || 0); updateGifEst(); });
  document.getElementById("gif-e")?.addEventListener("input", (e) => { g.end = Math.max(0, Number(e.target.value) || 0); updateGifEst(); });
  document.getElementById("gif-disc")?.addEventListener("click", () => { g.discord = !g.discord; sounds.toggle(g.discord); hooks.renderPage(); });
  ws.querySelector("details.adv-details")?.addEventListener("toggle", (e) => { g.advOpen = e.target.open; });
  document.getElementById("gif-fmt")?.addEventListener("change", (e) => { g.format = e.target.value; g.advOpen = true; hooks.renderPage(); });
  document.getElementById("gif-loop")?.addEventListener("change", (e) => { g.loopMode = e.target.value; updateGifEst(); });
  document.getElementById("gif-dith")?.addEventListener("change", (e) => { g.dither = e.target.value; updateGifEst(); });
  document.getElementById("gif-col")?.addEventListener("change", (e) => { g.colors = Number(e.target.value); updateGifEst(); });
  document.getElementById("gif-sm")?.addEventListener("change", (e) => { g.statsMode = e.target.value; });
  document.getElementById("gif-spd")?.addEventListener("input", (e) => {
    g.speed = Number(e.target.value) / 100;
    const el = document.getElementById("gif-spdv"); if (el) el.textContent = `${g.speed.toFixed(2).replace(/\.00$/, "")}×`;
    const vid = document.getElementById("gif-player"); if (vid) vid.playbackRate = g.speed;
    updateGifEst();
  });

  document.getElementById("gif-go").addEventListener("click", async () => {
    if (!g.file && !isPhotos) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "gif" }))) return;
    const title = isPhotos ? `${photos.length} photos` : g.file.name;
    executeToolJob("gif", title, "start_gif", (jid) => ({
      req: {
        job_id: jid,
        path: isPhotos ? photos[0] : g.file.path,
        start: g.start || 0,
        end: g.end || 0,
        fps: g.fps,
        width: g.width,
        dither: g.dither || "floyd_steinberg",
        colors: g.colors || 256,
        loop_mode: g.loopMode || "forever",
        speed: g.speed || 1.0,
        format: g.format || "gif",
        discord: Boolean(g.discord && !isPhotos),
        stats_mode: g.statsMode || "diff",
        photos: isPhotos ? photos : null,
        per_photo_sec: isPhotos ? (g.perPhotoSec || 1.0) : null,
      },
    }));
  });

  bindPresetMenu(ws, "gif", () => ({ fps: g.fps, width: g.width, discord: g.discord, dither: g.dither, colors: g.colors, loopMode: g.loopMode, speed: g.speed, format: g.format }), (x) => Object.assign(g, x));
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
    ["youtube", tOr("norm.p.youtube", "YouTube (-14 LUFS)")],
    ["podcast", tOr("norm.p.podcast", "Podcast / Spotify (-16 LUFS)")],
    ["broadcast", tOr("norm.p.broadcast", "Broadcast / Cinema (-23 LUFS)")],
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
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="nm-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("norm.start", "Normalize")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-normalize">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("normalize")}
    </div>
  `;

  const dropEl = document.getElementById("nm-drop");
  dropEl.addEventListener("click", async () => {
    const info = await pickSingleMedia([...VIDEO_EXTS, ...AUDIO_EXTS], ["video", "audio"]);
    if (info) { n.file = info; sounds.drop(); hooks.renderPage(); }
  });
  bindJobInput("normalize", "nm-clr", n, () => { n.file = null; });
  ws.querySelectorAll("[data-np]").forEach((b) => b.addEventListener("click", () => { n.preset = b.dataset.np; sounds.click(); hooks.renderPage(); }));

  document.getElementById("nm-go").addEventListener("click", async () => {
    if (!n.file) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    if (!(await ensureDepsOrPrompt({ tool: "normalize" }))) return;
    executeToolJob("normalize", n.file.name, "start_normalize", (jid) => ({
      req: { job_id: jid, path: n.file.path, preset: n.preset },
    }));
  });

  if (f) mountAudioCard("nm-wf", f);
  bindJobFooter(ws, "normalize");
}
