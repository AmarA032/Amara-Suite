/**
 * Amara Suite v4.0 — Exact 1:1 v3.0.0 Image & QR Pages:
 *  - Image Tools (`15_images.png`) — pure Rust batch convert/resize/rotate
 *  - QR Studio (`18_qr.png`) — 2-column 3:2 split, crisp white preview card, live pure Rust SVG/PNG
 */
import { copyTextSafe, invoke, isTauri, pickFiles, pickFolder, saveFileDialog } from "../ipc.js";
import { shakeError, sounds } from "../feel.js";
import {
  BATCH_IMAGE_EXTS as IMG_EXTS,
  advDetailsHtml,
  bindJobFooter,
  bindPresetMenu,
  dropZoneHtml,
  esc,
  executeToolJob,
  hooks,
  iconSpan,
  pageHeaderHtml,
  pageWrapClass,
  picturesAmong,
  primaryLabel,
  renderJobFooterHtml,
  showToast,
  state,
  t,
  tOr,
  toggleRowHtml,
} from "../core.js";

export async function addImagesToBatch(paths) {
  const im = state.images;
  const good = await picturesAmong(paths, IMG_EXTS);
  im.files = Array.from(new Set([...im.files, ...good]));
  if (state.activePage === "images") hooks.renderPage();
}

/* =========================================================================
   1. IMAGE TOOLS (`15_images.png`)
   ========================================================================= */
export function renderImages(ws) {
  const im = state.images;
  const slot = state.jobs.images;
  const supportsExif = ["jpg", "png", "webp", "avif", "same"].includes(im.format);
  const isLosslessPng = im.format === "png";
  const compLabel = im.compression >= 9 ? tOr("img.o.level_max", "maximum") : im.compression <= 2 ? tOr("img.lvl_fast", "fast") : tOr("img.lvl_n", "level {n}", { n: im.compression });

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("images", { presets: true })}

      ${dropZoneHtml({
        id: "im-drop",
        demo: "images",
        multiple: true,
        exts: "PNG, JPG, WEBP, AVIF, HEIC +9",
        pickFolderId: "im-pick-dir",
        slim: im.files.length > 0,
      })}

      ${
        im.files.length
          ? `
          <div class="card" style="padding:14px 20px">
            <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
              <span style="font-weight:500;font-size:0.963rem">${esc(tOr("img.queued", "{n} images queued", { n: im.files.length }))}</span>
              <div class="row-inline" style="gap:8px">
                <button type="button" class="btn-ghost" id="im-pick-dir">${esc(t("drop.pick_folder"))}</button>
                <button type="button" class="btn-ghost" id="im-add-more" style="font-size:0.8889rem">${esc(tOr("img.add_more", "+ Add more"))}</button>
                <button type="button" class="btn-ghost" id="im-clr-all" style="font-size:0.8889rem">${esc(t("common.clear"))}</button>
              </div>
            </div>
            <div style="max-height:140px;overflow-y:auto;display:flex;flex-direction:column;gap:4px">
              ${im.files.slice(0, 40).map((p, i) => `
                <div class="batch-row">
                  <span class="mono" style="font-size:0.8741rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.split(/[\\/]/).pop())}</span>
                  <button type="button" class="icon-btn xs" data-im-rm="${i}" aria-label="Remove">${iconSpan("x", "xs")}</button>
                </div>`).join("")}
            </div>
          </div>`
          : ""
      }

      <div class="card">
        <div class="form-grid-2" style="margin-bottom:20px">
          <div>
            <label class="field-label" for="im-fmt">${esc(tOr("img.format", "Target format"))}</label>
            <select id="im-fmt" class="line-select" style="width:100%">
              <option value="png" ${im.format === "png" ? "selected" : ""}>PNG</option>
              <option value="jpg" ${im.format === "jpg" ? "selected" : ""}>JPG</option>
              <option value="webp" ${im.format === "webp" ? "selected" : ""}>WEBP</option>
              <option value="avif" ${im.format === "avif" ? "selected" : ""}>AVIF</option>
              <option value="bmp" ${im.format === "bmp" ? "selected" : ""}>BMP</option>
              <option value="tiff" ${im.format === "tiff" ? "selected" : ""}>TIFF</option>
              <option value="ico" ${im.format === "ico" ? "selected" : ""}>ICO</option>
              <option value="same" ${im.format === "same" ? "selected" : ""}>${esc(tOr("conv.same", "Same as source"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="im-rsz">${esc(tOr("img.resize", "Resize"))}</label>
            <select id="im-rsz" class="line-select" style="width:100%">
              <option value="none" ${im.resizeMode === "none" ? "selected" : ""}>${esc(tOr("img.r.none", "Original size"))}</option>
              <option value="percent" ${im.resizeMode === "percent" ? "selected" : ""}>%</option>
              <option value="max_side" ${im.resizeMode === "max_side" ? "selected" : ""}>Max px</option>
              <option value="width" ${im.resizeMode === "width" ? "selected" : ""}>${esc(tOr("enc.width", "Width"))} (px)</option>
            </select>
          </div>
        </div>

        ${
          im.resizeMode !== "none"
            ? `<div class="row-inline" style="gap:12px;margin:-6px 0 18px">
                 <label for="im-rval" class="muted-text" style="font-size:0.8889rem">${esc(im.resizeMode === "percent" ? tOr("img.scale_pct", "Scale (%)") : tOr("img.pixels", "Pixels"))}</label>
                 <input type="number" id="im-rval" class="line-input mono" min="1" max="16000" value="${im.resizeValue}" style="width:100px" />
               </div>`
            : ""
        }

        <h2 class="section-title" style="font-size:0.9926rem;margin:2px 0 14px">${esc(tOr("img.settings", "Format settings"))}</h2>

        <div class="form-grid-2" style="margin-bottom:18px;align-items:end">
          <div ${["jpg", "avif", "png", "same"].includes(im.format) ? "" : "hidden"}>
            <span class="field-label">${esc(isLosslessPng ? tOr("img.o.compression", "Compression") : tOr("img.o.quality", "Quality"))}</span>
            <div class="row-inline" style="gap:14px;padding-bottom:6px">
              ${
                isLosslessPng
                  ? `<input type="range" id="im-comp" class="range-slider" aria-label="${esc(tOr("img.o.compression", "Compression"))}" min="1" max="9" value="${im.compression}" style="flex:1" />
                     <span class="muted-text" id="im-compv" style="font-size:0.8889rem;min-width:68px">${esc(compLabel)}</span>`
                  : `<input type="range" id="im-qual" class="range-slider" aria-label="${esc(tOr("img.o.quality", "Quality"))}" min="10" max="100" value="${im.quality}" style="flex:1" />
                     <span class="muted-text mono" id="im-qualv" style="font-size:0.8889rem;min-width:40px">${im.quality}%</span>`
              }
            </div>
          </div>
          <div>
            <label class="field-label" for="im-col">${esc(tOr("img.o.colors", "Colors"))}</label>
            <select id="im-col" class="line-select" style="width:100%">
              <option value="full" ${!im.grayscale ? "selected" : ""}>${esc(tOr("img.o.full_color", "Full color"))}</option>
              <option value="gray" ${im.grayscale ? "selected" : ""}>${esc(tOr("img.o.grayscale", "Grayscale (black & white)"))}</option>
            </select>
          </div>
        </div>

        ${supportsExif ? toggleRowHtml("im-exif", t("img.keep_exif"), im.keepExif) : ""}

        ${advDetailsHtml(
          `${tOr("enc.rotate", "Rotate")} / ${tOr("enc.hflip", "Flip")}`,
          `<div class="row-inline" style="gap:18px">
             <div>
               <label class="field-label" for="im-rot">${esc(tOr("enc.rotate", "Rotate"))}</label>
               <select id="im-rot" class="line-select" style="min-width:110px">
                 ${[0, 90, 180, 270].map((d) => `<option value="${d}" ${im.rotate === d ? "selected" : ""}>${d}°</option>`).join("")}
               </select>
             </div>
             ${toggleRowHtml("im-fh", tOr("enc.hflip", "Flip horizontally"), im.flipH)}
             ${toggleRowHtml("im-fv", tOr("enc.vflip", "Flip vertically"), im.flipV)}
           </div>`
        )}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${im.files.length ? "" : "is-empty-hint"}" id="im-go" ${slot.running ? "disabled" : ""}>${esc(primaryLabel(tOr("img.start", "Convert")))}</button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-images">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("images")}
    </div>
  `;

  const browse = async () => {
    const list = await pickFiles({ title: t("drop.choose"), filters: [{ name: "Images", extensions: IMG_EXTS }] });
    if (list.length) { sounds.drop(); await addImagesToBatch(list); }
    else if (!isTauri()) showToast("Desktop file dialog active in native Tauri app.");
  };

  const dropEl = document.getElementById("im-drop");
  dropEl.addEventListener("click", (e) => {
    if (e.target.closest?.("#im-pick-dir")) return;
    browse();
  });
  document.getElementById("im-pick-dir")?.addEventListener("click", async (e) => {
    e.stopPropagation();
    const dir = await pickFolder({ title: t("drop.pick_folder") });
    if (!dir) { if (!isTauri()) showToast("Desktop folder picker active in native Tauri app."); return; }
    try {
      const paths = await invoke("list_image_files", { dir });
      if (!paths?.length) { showToast(t("drop.folder_empty")); return; }
      await addImagesToBatch(paths);
    } catch (err) { showToast(String(err)); }
  });
  document.getElementById("im-add-more")?.addEventListener("click", browse);
  document.getElementById("im-clr-all")?.addEventListener("click", () => { im.files = []; hooks.renderPage(); });
  ws.querySelectorAll("[data-im-rm]").forEach((b) => {
    b.addEventListener("click", () => { im.files.splice(Number(b.dataset.imRm), 1); hooks.renderPage(); });
  });

  document.getElementById("im-fmt").addEventListener("change", (e) => { im.format = e.target.value; hooks.renderPage(); });
  document.getElementById("im-rsz").addEventListener("change", (e) => {
    im.resizeMode = e.target.value;
    if (im.resizeMode === "percent" && im.resizeValue > 400) im.resizeValue = 50;
    if ((im.resizeMode === "max_side" || im.resizeMode === "width") && im.resizeValue < 128) im.resizeValue = 1920;
    hooks.renderPage();
  });
  document.getElementById("im-rval")?.addEventListener("input", (e) => { im.resizeValue = Math.max(1, Number(e.target.value) || 100); });
  document.getElementById("im-comp")?.addEventListener("input", (e) => {
    im.compression = Number(e.target.value);
    document.getElementById("im-compv").textContent = im.compression >= 9 ? tOr("img.o.level_max", "maximum") : im.compression <= 2 ? tOr("img.lvl_fast", "fast") : tOr("img.lvl_n", "level {n}", { n: im.compression });
  });
  document.getElementById("im-qual")?.addEventListener("input", (e) => {
    im.quality = Number(e.target.value);
    document.getElementById("im-qualv").textContent = `${im.quality}%`;
  });
  document.getElementById("im-col").addEventListener("change", (e) => { im.grayscale = e.target.value === "gray"; });
  document.getElementById("im-exif")?.addEventListener("click", () => { im.keepExif = !im.keepExif; sounds.toggle(im.keepExif); hooks.renderPage(); });
  document.getElementById("im-rot")?.addEventListener("change", (e) => { im.rotate = Number(e.target.value); });
  document.getElementById("im-fh")?.addEventListener("click", () => { im.flipH = !im.flipH; sounds.toggle(im.flipH); hooks.renderPage(); });
  document.getElementById("im-fv")?.addEventListener("click", () => { im.flipV = !im.flipV; sounds.toggle(im.flipV); hooks.renderPage(); });

  document.getElementById("im-go").addEventListener("click", () => {
    if (!im.files.length) { shakeError(dropEl); showToast(t("drop.choose")); return; }
    executeToolJob("images", `${im.files.length} images`, "start_batch_images", (jid) => ({
      req: {
        job_id: jid,
        paths: [...im.files],
        format: im.format,
        quality: im.quality,
        compression: im.compression,
        keep_exif: Boolean(im.keepExif && supportsExif),
        resize_mode: im.resizeMode,
        resize_value: im.resizeValue,
        rotate: im.rotate,
        flip_h: im.flipH,
        flip_v: im.flipV,
        grayscale: im.grayscale,
        bg_color: im.bgColor || "#ffffff",
      },
    }));
  });

  bindPresetMenu(ws, "images", () => ({ format: im.format, quality: im.quality, compression: im.compression, resizeMode: im.resizeMode, resizeValue: im.resizeValue, grayscale: im.grayscale }), (x) => Object.assign(im, x));
  bindJobFooter(ws, "images");
}

/* =========================================================================
   2. QR STUDIO (`18_qr.png`) — Exact 2-column 3:2 layout
   ========================================================================= */
const QR_COLORS = {
  black: ["#000000", "qr.c.black", "Black"],
  navy: ["#112a5c", "qr.c.navy", "Navy"],
  crimson: ["#9e142d", "qr.c.crimson", "Crimson"],
  forest: ["#114b2f", "qr.c.forest", "Forest"],
  violet: ["#4c1d95", "qr.c.violet", "Violet"],
};

function buildQrPayload(q) {
  if (q.kind === "wifi") {
    if (!q.ssid.trim()) return "";
    const escW = (s) => String(s).replace(/([\\;,:"])/g, "\\$1");
    return `WIFI:T:${q.sec};S:${escW(q.ssid)};P:${escW(q.pass)};H:${q.hidden ? "true" : "false"};;`;
  }
  return (q.kind === "text" ? q.text : q.link).trim();
}

export function renderQr(ws) {
  const q = state.qr;
  const content = buildQrPayload(q);
  const sizes = [
    [256, tOr("qr.s.small", "Small")],
    [512, tOr("qr.s.medium", "Medium")],
    [1024, tOr("qr.s.large", "Large")],
    [2048, tOr("qr.s.print", "Print")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("qr")}

      <div class="two-col-32">
        <div class="card">
          <span class="field-label">${esc(tOr("qr.type", "Content type"))}</span>
          <div class="segmented" data-seg-key="qr-k">
            <button type="button" class="seg-btn" data-qk="link" aria-pressed="${q.kind === "link"}">${esc(tOr("qr.k.link", "Link"))}</button>
            <button type="button" class="seg-btn" data-qk="text" aria-pressed="${q.kind === "text"}">${esc(tOr("qr.k.text", "Text"))}</button>
            <button type="button" class="seg-btn" data-qk="wifi" aria-pressed="${q.kind === "wifi"}">${esc(tOr("qr.k.wifi", "WiFi"))}</button>
          </div>

          <div style="margin:36px 0 26px">
            ${
              q.kind === "link"
                ? `<input type="text" id="qr-in" class="line-input" aria-label="${esc(tOr("qr.k.link", "Link"))}" value="${esc(q.link)}" placeholder="${esc(tOr("qr.link_ph", "example.com or youtube.com/watch?v=…"))}" style="width:100%" autocomplete="off" />`
                : q.kind === "text"
                  ? `<textarea id="qr-in" rows="3" class="line-input" aria-label="${esc(tOr("qr.k.text", "Text"))}" placeholder="${esc(tOr("qr.text_ph", "Type any text or note…"))}" style="width:100%;resize:vertical">${esc(q.text)}</textarea>`
                  : `<div class="form-grid-2">
                       <div><label class="field-label" for="qr-ssid">${esc(tOr("qr.ssid", "Network name (SSID)"))}</label><input type="text" id="qr-ssid" class="line-input" value="${esc(q.ssid)}" style="width:100%" /></div>
                       <div><label class="field-label" for="qr-pass">${esc(tOr("qr.password", "Password"))}</label><input type="text" id="qr-pass" class="line-input" value="${esc(q.pass)}" style="width:100%" /></div>
                     </div>`
            }
          </div>

          <div class="row-inline" style="gap:12px;margin-bottom:20px">
            <label class="field-label" for="qr-col" style="margin:0">${esc(tOr("qr.color", "Color"))}</label>
            <select id="qr-col" class="line-select" style="min-width:90px">
              ${Object.entries(QR_COLORS).map(([k, [, tk, fb]]) => `<option value="${k}" ${(q.colorName || "black") === k ? "selected" : ""}>${esc(tOr(tk, fb))}</option>`).join("")}
            </select>
          </div>

          <span class="field-label">${esc(tOr("qr.size", "Size"))}</span>
          <div class="segmented" data-seg-key="qr-sz" style="margin-bottom:2px">
            ${sizes.map(([px, lbl]) => `<button type="button" class="seg-btn" data-qs="${px}" aria-pressed="${q.sizePx === px}">${esc(lbl)}</button>`).join("")}
          </div>
        </div>

        <div class="card" style="display:flex;flex-direction:column;align-items:flex-start">
          <div class="qr-white-box" id="qr-preview">
            ${
              content && q.svg
                ? q.svg
                : `<span>${esc(tOr("qr.empty", "Type something and the QR code appears here"))}</span>`
            }
          </div>
          <button type="button" class="btn-primary ${content ? "" : "is-empty-hint"}" id="qr-save-png" style="margin-bottom:10px" data-morph="primary">${esc(primaryLabel(tOr("qr.save", "Save PNG")))}</button>
          <button type="button" class="btn-outline" id="qr-copy" style="width:100%">${iconSpan("copy", "sm")}<span>${esc(tOr("qr.copy", "Copy to clipboard"))}</span></button>
        </div>
      </div>
    </div>
  `;

  const updatePreview = async () => {
    const val = buildQrPayload(q);
    const box = document.getElementById("qr-preview");
    const saveBtn = document.getElementById("qr-save-png");
    if (saveBtn) saveBtn.classList.toggle("is-empty-hint", !val);
    if (!val) {
      q.svg = "";
      if (box) box.innerHTML = `<span>${esc(tOr("qr.empty", "Type something and the QR code appears here"))}</span>`;
      return;
    }
    try {
      const res = await invoke("cmd_qr_preview", {
        req: { content: val, fg: q.fg, bg: q.bg || "#ffffff", ecc: q.ecc || "M", size_px: q.sizePx },
      });
      q.svg = res?.svg || "";
      if (box && q.svg) box.innerHTML = q.svg;
    } catch {}
  };

  if (content && !q.svg) updatePreview();

  ws.querySelectorAll("[data-qk]").forEach((b) => b.addEventListener("click", () => { q.kind = b.dataset.qk; q.svg = ""; sounds.click(); hooks.renderPage(); }));
  document.getElementById("qr-in")?.addEventListener("input", (e) => {
    if (q.kind === "text") q.text = e.target.value;
    else q.link = e.target.value;
    updatePreview();
  });
  document.getElementById("qr-ssid")?.addEventListener("input", (e) => { q.ssid = e.target.value; updatePreview(); });
  document.getElementById("qr-pass")?.addEventListener("input", (e) => { q.pass = e.target.value; updatePreview(); });
  document.getElementById("qr-col").addEventListener("change", (e) => {
    q.colorName = e.target.value;
    q.fg = QR_COLORS[q.colorName]?.[0] || "#000000";
    updatePreview();
  });
  ws.querySelectorAll("[data-qs]").forEach((b) => b.addEventListener("click", () => { q.sizePx = Number(b.dataset.qs); sounds.click(); hooks.renderPage(); }));

  document.getElementById("qr-save-png").addEventListener("click", async () => {
    const val = buildQrPayload(q);
    if (!val) { shakeError(document.getElementById("qr-in") || document.getElementById("qr-ssid")); showToast(tOr("qr.need_input", "Type a link or text first.")); return; }
    const dest = await saveFileDialog({ title: tOr("qr.save", "Save PNG"), defaultPath: "amara_qr.png", filters: [{ name: "PNG", extensions: ["png"] }] });
    if (!dest) { if (!isTauri()) showToast("Desktop save dialog active in native Tauri app."); return; }
    try {
      await invoke("cmd_qr_save", { req: { content: val, fg: q.fg, bg: "#ffffff", ecc: "M", size_px: q.sizePx }, outPath: dest, isSvg: false });
      sounds.success();
      showToast(`${tOr("qr.saved", "QR saved")}: ${dest.split(/[\\/]/).pop()}`);
    } catch (e) { showToast(String(e)); }
  });

  document.getElementById("qr-copy").addEventListener("click", async () => {
    const val = buildQrPayload(q);
    if (!val) { showToast(tOr("qr.nothing_copy", "Nothing to copy yet.")); return; }
    await copyTextSafe(q.svg || val);
    sounds.click();
    showToast(tOr("qr.copied", "Copied to clipboard"));
  });
}
