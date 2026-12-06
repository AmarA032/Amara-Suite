/**
 * Pure Rust Image Tools (multi-file batch) & instant QR Studio.
 */
import { copyTextSafe, invoke, isTauri, pickFiles, saveFileDialog } from "../ipc.js";
import { sounds } from "../feel.js";
import {
  IMG_EDIT_EXTS,
  bindJobFooter,
  esc,
  executeToolJob,
  hooks,
  pageWrapClass,
  primaryLabel,
  renderJobFooterHtml,
  showToast,
  state,
  t,
} from "../core.js";

// ========================================================================= BATCH IMAGE TOOLS
export function addImagesToBatch(paths) {
  const existing = new Set(state.images.files);
  for (const p of paths) {
    const ext = p.split(".").pop()?.toLowerCase() || "";
    if (IMG_EDIT_EXTS.includes(ext) && !existing.has(p)) {
      state.images.files.push(p);
      existing.add(p);
    }
  }
  hooks.renderPage();
}

export function renderImages(ws) {
  const s = state.images;
  const slot = state.jobs.images;
  const formats = [
    ["same", t("comp.img.same")],
    ["webp", "WEBP"],
    ["jpg", "JPG"],
    ["png", "PNG"],
    ["bmp", "BMP"],
    ["tiff", "TIFF"],
    ["ico", "ICO (icon)"],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.images.title"))}</h1>
        <p class="page-sub">${esc(t("page.images.sub"))}</p>
      </header>

      <div class="drop-zone ${s.files.length ? "compact" : ""}" id="img-drop" tabindex="0" role="button">
        ${s.files.length ? esc(t("drop.swap_multi")) : esc(t("drop.images"))}
      </div>

      ${
        s.files.length
          ? `
        <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
          <span class="muted-text">${esc(t("files.selected", { n: s.files.length }))} · Pure Rust engine</span>
          <button type="button" class="btn-ghost" id="img-clear-all" ${slot.running ? "disabled" : ""}>${esc(t("common.clear"))}</button>
        </div>
        <div class="batch-list">
          ${s.files
            .map((p, i) => {
              const name = p.split(/[\\/]/).pop() || p;
              return `
              <div class="batch-row">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(p)}">${esc(name)}</span>
                <button type="button" class="btn-ghost" data-rm-img="${i}" ${slot.running ? "disabled" : ""} style="padding:2px 6px">×</button>
              </div>`;
            })
            .join("")}
        </div>`
          : ""
      }

      <div class="card">
        <div class="form-grid">
          <div>
            <label class="field-label" for="img-fmt">${esc(t("img.format"))}</label>
            <select id="img-fmt" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              ${formats.map(([k, lbl]) => `<option value="${k}" ${s.format === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="img-q">Quality (<span class="mono" id="img-q-val">${s.quality}</span>)</label>
            <input type="range" id="img-q" class="range-slider" min="15" max="100" value="${s.quality}" ${slot.running ? "disabled" : ""} />
          </div>
          <div>
            <label class="field-label" for="img-rmode">Resize</label>
            <select id="img-rmode" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              <option value="none" ${s.resizeMode === "none" ? "selected" : ""}>${esc(t("conv.same"))}</option>
              <option value="percent" ${s.resizeMode === "percent" ? "selected" : ""}>Percentage (%)</option>
              <option value="max_side" ${s.resizeMode === "max_side" ? "selected" : ""}>Max side (px)</option>
              <option value="width" ${s.resizeMode === "width" ? "selected" : ""}>Exact width (px)</option>
            </select>
          </div>
          ${
            s.resizeMode !== "none"
              ? `
            <div>
              <label class="field-label" for="img-rval">${s.resizeMode === "percent" ? "Percent (%)" : "Pixels (px)"}</label>
              <input type="number" id="img-rval" class="line-input mono" style="width:100%" min="1" max="12000" value="${s.resizeValue}" ${slot.running ? "disabled" : ""} />
            </div>`
              : ""
          }
          <div>
            <label class="field-label" for="img-rot">Rotate</label>
            <select id="img-rot" class="line-select" style="width:100%" ${slot.running ? "disabled" : ""}>
              ${[0, 90, 180, 270].map((d) => `<option value="${d}" ${s.rotate === d ? "selected" : ""}>${d}°</option>`).join("")}
            </select>
          </div>
          <div>
            <label class="field-label" for="img-bg">Background (for JPG/BMP)</label>
            <input type="color" id="img-bg" value="${esc(s.bgColor)}" style="width:48px;height:30px;border:1px solid var(--line);background:transparent;border-radius:6px;padding:2px" />
          </div>
        </div>

        <div class="row-inline" style="margin-top:18px;gap:18px">
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="img-fh" ${s.flipH ? "checked" : ""} /> Flip horizontal
          </label>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="img-fv" ${s.flipV ? "checked" : ""} /> Flip vertical
          </label>
          <label class="row-inline" style="gap:8px;font-size:12.5px">
            <input type="checkbox" id="img-gray" ${s.grayscale ? "checked" : ""} /> Grayscale
          </label>
        </div>
      </div>

      <div class="row-inline">
        <button type="button" class="btn-primary" id="img-start" ${!s.files.length || slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(`${t("conv.start")} (${s.files.length})`))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-images">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("images")}
    </div>
  `;

  document.getElementById("img-drop").addEventListener("click", async () => {
    if (slot.running) return;
    const picked = await pickFiles({ title: t("drop.choose"), filters: [{ name: "Images", extensions: IMG_EDIT_EXTS }] });
    if (picked.length) addImagesToBatch(picked);
    else if (!isTauri()) showToast("Multi-file dialog active in native Tauri app.");
  });
  document.getElementById("img-clear-all")?.addEventListener("click", () => { s.files = []; hooks.renderPage(); });
  ws.querySelectorAll("[data-rm-img]").forEach((b) => {
    b.addEventListener("click", () => { s.files.splice(Number(b.dataset.rmImg), 1); hooks.renderPage(); });
  });
  document.getElementById("img-fmt").addEventListener("change", (e) => { s.format = e.target.value; });
  document.getElementById("img-q").addEventListener("input", (e) => {
    s.quality = Number(e.target.value);
    document.getElementById("img-q-val").textContent = String(s.quality);
  });
  document.getElementById("img-rmode").addEventListener("change", (e) => {
    s.resizeMode = e.target.value;
    if (s.resizeMode === "percent") s.resizeValue = 50;
    else if (s.resizeMode !== "none" && s.resizeValue <= 100) s.resizeValue = 1920;
    hooks.renderPage();
  });
  document.getElementById("img-rval")?.addEventListener("input", (e) => { s.resizeValue = Math.max(1, Number(e.target.value) || 1); });
  document.getElementById("img-rot").addEventListener("change", (e) => { s.rotate = Number(e.target.value); });
  document.getElementById("img-bg").addEventListener("input", (e) => { s.bgColor = e.target.value; });
  document.getElementById("img-fh").addEventListener("change", (e) => { s.flipH = e.target.checked; });
  document.getElementById("img-fv").addEventListener("change", (e) => { s.flipV = e.target.checked; });
  document.getElementById("img-gray").addEventListener("change", (e) => { s.grayscale = e.target.checked; });

  document.getElementById("img-start").addEventListener("click", () => {
    executeToolJob("images", `${s.files.length} image(s) -> ${s.format.toUpperCase()}`, "start_batch_images", (jid) => ({
      req: {
        job_id: jid,
        paths: [...s.files],
        format: s.format,
        quality: s.quality,
        resize_mode: s.resizeMode,
        resize_value: s.resizeValue,
        rotate: s.rotate,
        flip_h: s.flipH,
        flip_v: s.flipV,
        grayscale: s.grayscale,
        bg_color: s.bgColor,
      },
    }));
  });
  bindJobFooter(ws, "images");
}

// ========================================================================= QR STUDIO
function qrContent(q) {
  if (q.kind === "wifi") {
    const ssid = q.ssid.trim();
    if (!ssid) return "";
    const escW = (v) => v.replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll(":", "\\:");
    return `WIFI:T:${q.sec};S:${escW(ssid)};P:${escW(q.pass)};${q.hidden ? "H:true;" : ""};`;
  }
  if (q.kind === "text") return q.text;
  const raw = q.link.trim();
  if (!raw) return "";
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

async function refreshQrPreview() {
  const q = state.qr;
  const content = qrContent(q);
  const box = document.getElementById("qr-svg-box");
  const meta = document.getElementById("qr-meta");
  if (!content) {
    q.svg = "";
    q.modules = 0;
    q.chars = 0;
    if (box) box.innerHTML = `<span class="muted-text" style="padding:18px;text-align:center;color:#555">${esc(t("qr.empty"))}</span>`;
    if (meta) meta.textContent = "";
    return;
  }
  try {
    const pv = await invoke("cmd_qr_preview", {
      req: { content, fg: q.fg, bg: q.bg, ecc: q.ecc, size_px: q.sizePx },
    });
    q.svg = pv.svg;
    q.modules = pv.modules;
    q.chars = pv.chars;
    if (box) box.innerHTML = pv.svg;
    if (meta) meta.textContent = t("qr.info", { n: pv.modules, px: q.sizePx, chars: pv.chars });
  } catch (e) {
    if (meta) meta.textContent = String(e);
  }
}

export function renderQr(ws) {
  const q = state.qr;
  const presets = [
    ["#000000", t("qr.c.black")],
    ["#b3122f", t("qr.c.red")],
    ["#1d4ed8", t("qr.c.blue")],
    ["#15803d", t("qr.c.green")],
    ["#7c3aed", t("qr.c.purple")],
    ["#db2777", t("qr.c.pink")],
  ];

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      <header class="page-header">
        <h1 class="page-title">${esc(t("page.qr.title"))}</h1>
        <p class="page-sub">${esc(t("page.qr.sub"))}</p>
      </header>

      <div class="qr-layout">
        <div class="card">
          <div class="segmented" role="group">
            ${["link", "text", "wifi"]
              .map((k) => `<button type="button" class="seg-btn" data-qkind="${k}" aria-pressed="${q.kind === k}">${esc(t(`qr.k.${k}`))}</button>`)
              .join("")}
          </div>

          ${
            q.kind === "link"
              ? `
            <label class="field-label" for="qr-link">${esc(t("qr.k.link"))}</label>
            <input type="text" id="qr-link" class="line-input" style="width:100%;margin-bottom:18px" placeholder="${esc(t("qr.link_ph"))}" value="${esc(q.link)}" />`
              : q.kind === "text"
                ? `
            <label class="field-label" for="qr-text">${esc(t("qr.k.text"))}</label>
            <textarea id="qr-text" rows="3" style="width:100%;background:rgba(255,255,255,0.03);border:1px solid var(--line);border-radius:10px;padding:10px;color:var(--text);margin-bottom:18px;resize:vertical">${esc(q.text)}</textarea>`
                : `
            <div class="form-grid" style="margin-bottom:18px">
              <div>
                <label class="field-label" for="qr-ssid">Network name (SSID)</label>
                <input type="text" id="qr-ssid" class="line-input" style="width:100%" value="${esc(q.ssid)}" />
              </div>
              <div>
                <label class="field-label" for="qr-pass">Password</label>
                <input type="text" id="qr-pass" class="line-input" style="width:100%" value="${esc(q.pass)}" />
              </div>
              <div>
                <label class="field-label" for="qr-sec">Security</label>
                <select id="qr-sec" class="line-select" style="width:100%">
                  <option value="WPA" ${q.sec === "WPA" ? "selected" : ""}>WPA / WPA2</option>
                  <option value="WEP" ${q.sec === "WEP" ? "selected" : ""}>WEP</option>
                  <option value="nopass" ${q.sec === "nopass" ? "selected" : ""}>Open</option>
                </select>
              </div>
              <label class="row-inline" style="gap:8px;align-self:end;font-size:12.5px">
                <input type="checkbox" id="qr-hid" ${q.hidden ? "checked" : ""} /> ${esc(t("qr.hidden"))}
              </label>
            </div>`
          }

          <div class="form-grid">
            <div>
              <span class="field-label">${esc(t("qr.color"))}</span>
              <div class="row-inline" style="gap:6px">
                ${presets
                  .map(([hex, lbl]) => `<button type="button" class="color-dot" data-qfg="${hex}" aria-pressed="${q.fg === hex}" title="${esc(lbl)}" style="background:${hex}"></button>`)
                  .join("")}
                <input type="color" id="qr-fg-pick" value="${esc(q.fg)}" style="width:26px;height:26px;border:1px solid var(--line);background:transparent;border-radius:6px;padding:1px" />
              </div>
            </div>
            <div>
              <label class="field-label" for="qr-size">Export size (px)</label>
              <select id="qr-size" class="line-select" style="width:100%">
                ${[256, 512, 1024, 2048].map((sz) => `<option value="${sz}" ${q.sizePx === sz ? "selected" : ""}>${sz}×${sz} px</option>`).join("")}
              </select>
            </div>
            <div>
              <label class="field-label" for="qr-ecc">Error correction</label>
              <select id="qr-ecc" class="line-select" style="width:100%">
                ${["L", "M", "Q", "H"].map((e) => `<option value="${e}" ${q.ecc === e ? "selected" : ""}>${e}</option>`).join("")}
              </select>
            </div>
          </div>
        </div>

        <div class="qr-frame">
          <div class="qr-svg-box" id="qr-svg-box"></div>
          <span class="muted-text mono" id="qr-meta" style="font-size:11px;text-align:center"></span>
          <div class="row-inline" style="width:100%;justify-content:center">
            <button type="button" class="btn-primary" id="qr-save-png" style="flex:1;padding:9px 14px">${esc(primaryLabel("PNG"))}</button>
            <button type="button" class="btn-outline" id="qr-save-svg">SVG</button>
          </div>
          <button type="button" class="btn-ghost" id="qr-copy-svg" style="width:100%">${esc(t("qr.copy"))}</button>
        </div>
      </div>
    </div>
  `;

  ws.querySelectorAll("[data-qkind]").forEach((b) => {
    b.addEventListener("click", () => { sounds.click(); q.kind = b.dataset.qkind; hooks.renderPage(); });
  });
  document.getElementById("qr-link")?.addEventListener("input", (e) => { q.link = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-text")?.addEventListener("input", (e) => { q.text = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-ssid")?.addEventListener("input", (e) => { q.ssid = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-pass")?.addEventListener("input", (e) => { q.pass = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-sec")?.addEventListener("change", (e) => { q.sec = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-hid")?.addEventListener("change", (e) => { q.hidden = e.target.checked; refreshQrPreview(); });
  ws.querySelectorAll("[data-qfg]").forEach((b) => {
    b.addEventListener("click", () => { q.fg = b.dataset.qfg; hooks.renderPage(); });
  });
  document.getElementById("qr-fg-pick").addEventListener("input", (e) => { q.fg = e.target.value; refreshQrPreview(); });
  document.getElementById("qr-size").addEventListener("change", (e) => { q.sizePx = Number(e.target.value); refreshQrPreview(); });
  document.getElementById("qr-ecc").addEventListener("change", (e) => { q.ecc = e.target.value; refreshQrPreview(); });

  const doSave = async (isSvg) => {
    const content = qrContent(q);
    if (!content) return;
    const ext = isSvg ? "svg" : "png";
    const out = await saveFileDialog({
      title: `Save QR (${ext.toUpperCase()})`,
      defaultPath: `qrcode.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (!out) return;
    try {
      const saved = await invoke("cmd_qr_save", {
        req: { content, fg: q.fg, bg: q.bg, ecc: q.ecc, size_px: q.sizePx },
        outPath: out,
        isSvg,
      });
      sounds.success();
      showToast(t("job.saved", { name: saved.split(/[\\/]/).pop(), size: ext.toUpperCase() }));
    } catch (e) {
      showToast(String(e));
    }
  };

  document.getElementById("qr-save-png").addEventListener("click", () => doSave(false));
  document.getElementById("qr-save-svg").addEventListener("click", () => doSave(true));
  document.getElementById("qr-copy-svg").addEventListener("click", async () => {
    if (!q.svg) return;
    await copyTextSafe(q.svg);
    sounds.click();
    showToast(t("qr.copied"));
  });

  refreshQrPreview();
}
