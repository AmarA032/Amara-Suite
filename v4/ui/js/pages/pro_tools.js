/**
 * Amara Suite v4.0 — Phase E Pure-Rust Everyday Pro Tools:
 *  - Duplicate & Similar Media Finder (`dedupe`): `jwalk` + `blake3` + 64-bit `dHash` + safe Recycle Bin
 *  - Lossless EXIF / Privacy Scrubber (`exif`): zero-reencode `img-parts` JPEG/PNG/WebP inspector & batch cleaner
 *  - Color & 3D LUT Studio (`lut`): live WebGL2 `TEXTURE_3D` preview + Before/After split + `.cube` import/export
 */
import { fileToUrl, invoke, isTauri, pickFile, pickFiles, pickFolder, saveFileDialog, thumbUrl } from "../ipc.js";
import { createLutPreview } from "../lut-gl.js";
import { shakeError, sounds, syncAllRanges, syncSegmentedBars } from "../feel.js";
import {
  IMG_EDIT_EXTS,
  VIDEO_EXTS,
  bindJobFooter,
  bindJobInput,
  dropZoneHtml,
  ensureDepsOrPrompt,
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
  showConfirmDialog,
  state,
  t,
  tOr,
  toggleRowHtml,
} from "../core.js";

const isTr = () => state.locale?.lang === "tr";
const L = (en, tr) => (isTr() ? tr : en);

function ensureProState() {
  if (!state.dedupe) {
    state.dedupe = {
      folder: "",
      scope: "media",
      minKb: 1,
      includeSimilar: false,
      maxHamming: 4,
      page: 0,
      scanning: false,
      result: null,
      selected: new Set(),
      lastTrash: null,
    };
  }
  if (!state.exif) {
    state.exif = {
      files: [],
      inspected: {},
      activePath: "",
      keepIcc: true,
      inPlace: false,
      cleaning: false,
      result: null,
    };
  }
  if (!state.lut) {
    state.lut = {
      file: null,
      format: "same",
      split: 0.45,
      cubeTitle: "",
      cubeSize: 0,
      cubeData: null,
      grade: {
        preset: "kodak_2383",
        intensity: 0.85,
        exposure: 0,
        contrast: 0.08,
        saturation: 0.05,
        temperature: 0,
        tint: 0,
        shadows: 0,
        highlights: 0,
        vignette: 0.18,
        grain: 0.08,
        cube_path: null,
      },
    };
  }
  return state;
}

/* =========================================================================
   1. DUPLICATE & SIMILAR MEDIA FINDER (`dedupe`)
   ========================================================================= */
// Retain references only to the current page. Repeat the protected original
// for large groups so the user always sees what stays on disk.
export function dedupePage(result, page, limit = 24) {
  const groups = [];
  let total = 0;
  for (const collection of [result?.exact_groups || [], result?.similar_groups || []]) {
    for (const g of collection) {
      const count = g.files.length - 1;
      if (count <= 0) continue;
      const start = Math.max(0, page * limit - total);
      const end = Math.min(count, (page + 1) * limit - total);
      if (start < end) groups.push({ ...g, count: count + 1, files: [g.files[0], ...g.files.slice(start + 1, end + 1)] });
      total += count;
    }
  }
  return { groups, pages: Math.ceil(total / limit) };
}

export function exactCopies(groups) {
  return groups.filter(g => g.kind === "exact").flatMap(g => g.files.slice(1).map(f => ({
    path: f.path, keep: g.files[0].path, signature: g.signature, size: f.size,
  })));
}

export function clearDedupe(d) {
  d.selected.clear();
  d.result = d.lastTrash = null;
  d.page = 0;
}

export function renderDedupe(ws) {
  const d = ensureProState().dedupe;
  const r = d.result;
  const busy = d.scanning || d.recycling;
  const { groups, pages } = dedupePage(r, d.page);
  const available = exactCopies(groups);
  const copies = available.filter(item => d.selected.has(item.path));
  const selCount = copies.length;
  const selBytes = copies.reduce((n,f) => n + f.size, 0);
  const refresh = () => { if (state.activePage === "dedupe") hooks.renderPage(); };
  const pageNav = pages > 1 ? `
    <div class="dd-pages">
      <button class="btn-ghost" data-dd-step="-1" ${d.page === 0 ? "disabled" : ""}>${esc(L("Previous", "Önceki"))}</button>
      <span>${d.page + 1} / ${pages}</span>
      <button class="btn-ghost" data-dd-step="1" ${d.page + 1 === pages ? "disabled" : ""}>${esc(L("Next", "Sonraki"))}</button>
    </div>` : "";

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("dedupe")}

      <div class="card" ${busy ? "inert" : ""}>
        <div class="row-inline" style="justify-content:space-between;gap:12px;margin-bottom:16px">
          <div style="min-width:0;flex:1">
            <span class="field-label" style="margin-bottom:4px">${esc(L("Folder to scan", "Taranacak klasör"))}</span>
            <div class="mono" style="font-size:0.9333rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${d.folder ? "var(--text)" : "var(--muted)"}">
              ${esc(d.folder || L("No folder picked yet", "Henüz klasör seçilmedi"))}
            </div>
          </div>
          <button type="button" class="btn-tool" id="dd-pick">${iconSpan("folder-open", "sm")}<span>${esc(L("Pick folder", "Klasör seç"))}</span></button>
        </div>

        <div class="form-grid-2" style="margin-bottom:14px">
          <div>
            <label class="field-label" for="dd-scope">${esc(L("File scope", "Dosya türü"))}</label>
            <select id="dd-scope" class="line-select" style="width:100%">
              <option value="media" ${d.scope === "media" ? "selected" : ""}>${esc(L("Photos, videos & audio", "Fotoğraf, video ve ses"))}</option>
              <option value="images" ${d.scope === "images" ? "selected" : ""}>${esc(L("Photos only", "Sadece fotoğraflar"))}</option>
              <option value="videos" ${d.scope === "videos" ? "selected" : ""}>${esc(L("Videos only", "Sadece videolar"))}</option>
              <option value="audio" ${d.scope === "audio" ? "selected" : ""}>${esc(L("Audio only", "Sadece ses dosyaları"))}</option>
              <option value="all" ${d.scope === "all" ? "selected" : ""}>${esc(L("All files (exact BLAKE3)", "Tüm dosyalar (birebir BLAKE3)"))}</option>
            </select>
          </div>
          <div>
            <label class="field-label" for="dd-min">${esc(L("Minimum file size", "En küçük dosya boyutu"))}</label>
            <select id="dd-min" class="line-select" style="width:100%">
              <option value="0" ${d.minKb === 0 ? "selected" : ""}>${esc(L("Any size", "Fark etmez"))}</option>
              <option value="1" ${d.minKb === 1 ? "selected" : ""}>≥ 1 KB</option>
              <option value="50" ${d.minKb === 50 ? "selected" : ""}>≥ 50 KB</option>
              <option value="1024" ${d.minKb === 1024 ? "selected" : ""}>≥ 1 MB</option>
              <option value="10240" ${d.minKb === 10240 ? "selected" : ""}>≥ 10 MB</option>
            </select>
          </div>
        </div>

        <div class="v3-toggle-stack">
          ${toggleRowHtml("dd-sim", L("Compare similar photos for review only", "Benzer fotoğrafları yalnızca incelemek için karşılaştır"), d.includeSimilar)}
        </div>
        ${d.includeSimilar ? `<p class="dd-note">${esc(L("Up to 5,000 images. Very large, transparent or low-contrast images are excluded from visual comparison. Exact copies are still checked.", "En fazla 5.000 görsel karşılaştırılır. Çok büyük, saydam veya düşük kontrastlı görseller benzerlik taramasına girmez. Birebir kopyalar yine kontrol edilir."))}</p>` : ""}
      </div>

      <div class="page-primary-row dd-actions" data-morph="primary">
        ${busy ? `
          <div class="dd-busy" role="status"><span aria-hidden="true"></span>${esc(d.recycling
            ? L("Moving files to the Recycle Bin…", "Dosyalar Geri Dönüşüm Kutusu’na taşınıyor…")
            : d.stopping ? L("Stopping…", "Durduruluyor…") : L("Scanning files…", "Dosyalar taranıyor…"))}</div>
          ${d.scanning ? `<button class="btn-tool" id="dd-cancel" ${d.stopping ? "disabled" : ""}>${esc(L("Stop scan", "Taramayı durdur"))}</button>` : ""}`
        : `
          <button type="button" class="btn-primary" id="dd-scan">${esc(primaryLabel(r ? L("Rescan", "Yeniden tara") : L("Scan files", "Dosyaları tara")))}</button>
          ${r || d.lastTrash ? `<button class="btn-tool" id="dd-clear">${esc(L("Clear results", "Sonuçları temizle"))}</button>` : ""}
          ${available.length ? `<button class="btn-ghost" id="dd-auto">${esc(selCount ? L("Deselect all", "Seçimi kaldır") : L("Select exact copies on this page", "Sayfadaki birebir kopyaları seç"))}</button>` : ""}
          ${selCount ? `<button class="btn-danger" id="dd-trash">${iconSpan("trash-2","sm")}${esc(L("Recycle", "Çöpe taşı"))} (${selCount} · ${fmtBytes(selBytes)})</button>` : ""}`}
      </div>
      ${d.lastTrash ? `<p role="status">${esc(L(
        `Moved to Recycle Bin: ${d.lastTrash.moved}. Skipped: ${d.lastTrash.failed}.`,
        `Geri Dönüşüm Kutusu’na taşınan: ${d.lastTrash.moved}. Atlanan: ${d.lastTrash.failed}.`
      ))}</p>` : ""}
      ${r && !busy ? `
        <div class="dd-summary">
          <span>${r.scanned_files.toLocaleString()} ${esc(L("files scanned", "dosya tarandı"))}</span>
          <strong>${r.exact_groups.length} ${esc(L("exact groups", "birebir grup"))} · ${fmtBytes(r.total_wasted_bytes)}</strong>
          ${r.similar_groups.length ? `<span>${r.similar_groups.length} ${esc(L("groups for review only", "grup yalnız inceleme için"))}</span>` : ""}
          ${pageNav}
        </div>
        ${!groups.length ? `<p>${esc(L("No matches found.", "Eşleşme bulunamadı."))}</p>` : ""}
        ${groups.map((g, gi) => `
          <div class="card dedupe-group" style="padding:14px 18px">
            <div class="row-inline" style="justify-content:space-between;margin-bottom:10px">
              <strong>${esc(g.kind === "exact" ? L("Identical files", "Birebir kopyalar") : L("Similar images · Review only", "Benzer görseller · Yalnız inceleme"))}</strong>
              <span class="muted-text">${g.count} ${esc(L("files", "dosya"))}</span>
            </div>
            <div class="dedupe-list">
              ${g.files.map((f, fi) => {
                const checked = d.selected.has(f.path);
                // Thumbnail generation decodes the full source. Avoid allocating hundreds
                // of MiB per large texture, and share a single URL for identical bytes.
                const source = g.kind === "exact" ? g.files[0] : f;
                const pixels = source.width * source.height;
                const tUrl = f.is_image && pixels > 0 && pixels <= 32000000 ? thumbUrl(source.path, 160) : "";
                const dim = f.width && f.height ? ` · ${f.width}×${f.height}` : "";
                return `
                  <div class="dedupe-row ${checked ? "is-sel" : ""}" data-dd-gi="${gi}" data-dd-fi="${fi}">
                    ${fi > 0 && g.kind === "exact" ? `<input type="checkbox" class="dd-chk" aria-label="${esc(f.name)}" data-dd-path="${esc(f.path)}" ${checked ? "checked" : ""} />` : ""}

                    ${tUrl ? `<img class="dedupe-thumb" src="${esc(tUrl)}" loading="lazy" alt="" />` : `<div class="dedupe-thumb is-empty">${iconSpan(f.is_image ? "image" : "film", "sm")}</div>`}
                    <div class="dedupe-meta">
                      <div class="row-inline" style="gap:6px">
                        <strong style="font-size:0.9259rem">${esc(f.name)}</strong>
                        ${fi === 0 && g.kind === "exact" ? `<span class="dedupe-keep">${esc(L("Keep", "Sakla"))}</span>` : ""}
                      </div>
                      <span class="mono muted-text" style="font-size:0.8rem">${esc(f.rel_dir || ".")} · ${fmtBytes(f.size)}${esc(dim)}</span>
                    </div>
                    <button type="button" class="icon-btn xs" data-dd-rev="${esc(f.path)}" title="${esc(L("Show in folder", "Klasörde göster"))}">${iconSpan("folder", "xs")}</button>
                  </div>`;
              }).join("")}
            </div>
          </div>`).join("")}
      ` : ""}
    </div>
  `;

  document.getElementById("dd-pick").addEventListener("click", async () => {
    const dir = await pickFolder({ title: L("Pick a folder to scan", "Taranacak klasörü seç") });
    if (dir) { d.folder = dir; clearDedupe(d); sounds.drop(); hooks.renderPage(); }
  });
  const reset = () => { clearDedupe(d); refresh(); };
  document.getElementById("dd-clear")?.addEventListener("click", reset);
  document.getElementById("dd-scope").onchange = e => { d.scope = e.target.value; reset(); };
  document.getElementById("dd-min").onchange = e => { d.minKb = Number(e.target.value); reset(); };
  document.getElementById("dd-sim").onclick = () => { d.includeSimilar = !d.includeSimilar; reset(); };
  ws.querySelectorAll("[data-dd-step]").forEach(b => b.onclick = () => {
    d.selected.clear();
    d.page += Number(b.dataset.ddStep);
    refresh();
  });
  document.getElementById("dd-cancel")?.addEventListener("click", async () => {
    d.stopping = true;
    refresh();
    try { await invoke("cancel_job", { jobId: d.jobId }); }
    catch (error) { showToast(String(error)); }
  });
  document.getElementById("dd-scan")?.addEventListener("click", async () => {
    if (!d.folder && isTauri()) {
      shakeError(document.getElementById("dd-pick"));
      showToast(L("Pick a folder first.", "Önce bir klasör seç."));
      return;
    }
    clearDedupe(d);
    d.scanning = true;
    d.jobId = "dedupe_" + Date.now();
    refresh();
    try {
      const result = await invoke("cmd_dedupe_scan", { jobId: d.jobId, req: {
        folder: d.folder || "Demo", scope: d.scope, min_bytes: d.minKb * 1024,
        include_similar: d.includeSimilar, max_hamming: d.maxHamming,
      }});
      if (!d.stopping) d.result = result;
    } catch (err) {
      if (!d.stopping) showToast(String(err));
    } finally {
      d.scanning = d.stopping = false;
      d.jobId = null;
      refresh();
    }
  });
  document.getElementById("dd-auto")?.addEventListener("click", () => {
    d.selected.clear();
    if (!selCount) for (const item of available) d.selected.add(item.path);
    refresh();
  });
  document.getElementById("dd-trash")?.addEventListener("click", async () => {
    if (!copies.length || busy) return;
    const ok = await showConfirmDialog({
      title: L(`Recycle ${selCount} exact copies?`, `${selCount} birebir kopya çöpe taşınsın mı?`),
      message: L("Check the file paths. A project may still reference a copy. Changed files will be skipped.", "Dosya yollarını kontrol et. Projen bu kopyaları kullanıyor olabilir. Değişmiş dosyalar atlanır.") +
        "\n\n" + copies.map(f => f.path).join("\n"),
      confirmText: L("Move to Recycle Bin", "Çöpe taşı"), danger: true,
    });
    if (!ok || d.result !== r || d.recycling) return;
    d.recycling = true;
    refresh();
    try {
      const summary = await invoke("cmd_trash_files", { copies });
      clearDedupe(d);
      d.lastTrash = summary;
    } catch (err) {
      clearDedupe(d);
      showToast(String(err));
    } finally {
      d.recycling = false;
      refresh();
    }
  });

  ws.querySelectorAll(".dd-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const p = chk.dataset.ddPath;
      if (chk.checked) d.selected.add(p); else d.selected.delete(p);
      hooks.renderPage();
    });
  });
  ws.querySelectorAll("[data-dd-rev]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      invoke("cmd_reveal_file", { path: btn.dataset.ddRev });
    });
  });
  syncAllRanges(ws);
}

/* =========================================================================
   2. LOSSLESS EXIF / PRIVACY SCRUBBER (`exif`)
   ========================================================================= */
export function addFilesToExif(paths) {
  const ex = ensureProState().exif;
  const allow = new Set(["jpg", "jpeg", "png", "webp"]);
  const set = new Set(ex.files);
  for (const p of paths || []) {
    const ext = String(p).split(".").pop()?.toLowerCase() || "";
    if (allow.has(ext)) set.add(p);
  }
  ex.files = Array.from(set);
  if (ex.files.length && !ex.activePath) ex.activePath = ex.files[0];
  if (state.activePage === "exif") hooks.renderPage();
}

export function renderExif(ws) {
  const ex = ensureProState().exif;
  const active = ex.activePath && ex.files.includes(ex.activePath) ? ex.activePath : (ex.files[0] || "");
  ex.activePath = active;
  const info = active ? ex.inspected[active] : null;

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("exif")}

      ${dropZoneHtml({
        id: "ex-drop",
        multiple: true,
        exts: "JPG, JPEG, PNG, WEBP",
        slim: ex.files.length > 0,
      })}

      ${ex.files.length ? `
        <div class="card" style="padding:14px 18px">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:8px">
            <span style="font-size:0.963rem;font-weight:500">${ex.files.length} ${esc(L("file(s) queued, zero re-encode", "dosya sırada, yeniden sıkıştırmasız"))}</span>
            <div class="row-inline" style="gap:8px">
              <button type="button" class="btn-ghost" id="ex-add" style="font-size:0.8889rem">+ ${esc(L("Add", "Ekle"))}</button>
              <button type="button" class="btn-ghost" id="ex-clr" style="font-size:0.8889rem">${esc(t("common.clear"))}</button>
            </div>
          </div>
          <div style="max-height:148px;overflow-y:auto;display:flex;flex-direction:column;gap:4px">
            ${ex.files.map((p, i) => {
              const ins = ex.inspected[p];
              const badge = ins
                ? (ins.has_gps ? `<span class="intel-pill is-warn">GPS!</span>` : ins.removable_bytes > 0 ? `<span class="intel-pill">${fmtBytes(ins.removable_bytes)}</span>` : `<span class="intel-pill is-ok">${esc(L("Clean", "Temiz"))}</span>`)
                : "";
              return `
                <div class="batch-row ${p === active ? "is-active" : ""}" data-ex-sel="${esc(p)}" style="cursor:pointer">
                  <span class="mono" style="font-size:0.8741rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${esc(p.split(/[\\/]/).pop())}</span>
                  ${badge}
                  <button type="button" class="icon-btn xs" data-ex-rm="${i}" aria-label="Remove">${iconSpan("x", "xs")}</button>
                </div>`;
            }).join("")}
          </div>
        </div>` : ""}

      ${info ? `
        <div class="card" style="padding:16px 20px">
          <div class="row-inline" style="justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:8px">
            <strong style="font-size:0.9778rem">${esc(info.name)} <span class="muted-text" style="font-weight:400">(${esc(info.format)} · ${fmtBytes(info.size_bytes)})</span></strong>
            <div class="intel-pills">
              ${info.has_gps ? `<span class="intel-pill is-warn">${esc(L("GPS coordinates found", "GPS konumu var!"))}</span>` : ""}
              ${info.has_exif ? `<span class="intel-pill">EXIF</span>` : ""}
              ${info.has_xmp ? `<span class="intel-pill">XMP</span>` : ""}
              ${info.has_icc ? `<span class="intel-pill">ICC</span>` : ""}
              <span class="intel-pill">${fmtBytes(info.removable_bytes)} ${esc(L("removable", "silinebilir"))}</span>
            </div>
          </div>
          ${info.tags?.length ? `
            <div class="exif-grid">
              ${info.tags.map((tg) => `
                <div class="exif-tag-row ${tg.sensitive ? "is-sens" : ""}">
                  <span class="exif-k">${esc(tg.key)}</span>
                  <span class="mono exif-v">${esc(tg.value)}</span>
                </div>`).join("")}
            </div>` : `<p class="muted-text" style="margin:0;font-size:0.9185rem">${esc(info.removable_bytes > 0 ? L("Binary metadata segments found (will be stripped cleanly).", "İkili üstveri blokları bulundu (temizce silinecek).") : L("No hidden EXIF, GPS, or comment metadata found.", "Gizli EXIF, GPS veya yorum üstverisi bulunamadı."))}</p>`}
        </div>` : ""}

      <div class="card">
        <div class="v3-toggle-stack">
          ${toggleRowHtml("ex-icc", L("Keep ICC color profile (prevents color shift on Display-P3 photos)", "ICC renk profilini koru (Display-P3 fotoğraflarda renk kaymasını önler)"), ex.keepIcc)}
          ${toggleRowHtml("ex-inplace", L("Overwrite original files in place (otherwise saves _clean copy in output folder)", "Orijinal dosyaların üzerine yaz (kapalıysa çıktı klasörüne _clean kopya kaydeder)"), ex.inPlace)}
        </div>
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${ex.files.length ? "" : "is-empty-hint"}" id="ex-go" ${ex.cleaning ? "disabled" : ""}>
          ${esc(primaryLabel(ex.cleaning ? L("Cleaning…", "Temizleniyor…") : L("Strip metadata losslessly", "Üstveriyi kayıpsız temizle")))}
        </button>
      </div>

      ${ex.result ? `
        <div class="card" style="padding:14px 18px;border-color:rgba(120,230,160,0.35)">
          <div class="row-inline" style="justify-content:space-between;flex-wrap:wrap;gap:8px">
            <span style="font-size:0.9481rem">${esc(L(
              `Cleaned ${ex.result.ok_count} file(s) in ${ex.result.elapsed_ms} ms · ${fmtBytes(ex.result.saved_bytes)} metadata removed (0% quality loss).`,
              `${ex.result.ok_count} dosya ${ex.result.elapsed_ms} ms içinde temizlendi · ${fmtBytes(ex.result.saved_bytes)} üstveri silindi (%0 kalite kaybı).`
            ))}</span>
            ${ex.result.last_output ? `<button type="button" class="btn-tool" id="ex-open">${iconSpan("folder-open", "sm")}<span>${esc(L("Show file", "Dosyayı göster"))}</span></button>` : ""}
          </div>
        </div>` : ""}
    </div>
  `;

  const inspectOne = (p) => {
    if (!p || ex.inspected[p]) return;
    invoke("cmd_inspect_exif", { path: p })
      .then((res) => {
        if (res) {
          ex.inspected[p] = res;
          if (state.activePage === "exif") hooks.renderPage();
        }
      })
      .catch(() => {});
  };
  if (active && !ex.inspected[active]) inspectOne(active);
  ex.files.slice(0, 12).forEach(inspectOne);

  const pick = async () => {
    const picked = await pickFiles({ title: L("Choose images", "Görselleri seç"), filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp"] }] });
    if (picked.length) { sounds.drop(); addFilesToExif(picked); }
  };
  document.getElementById("ex-drop").addEventListener("click", pick);
  document.getElementById("ex-add")?.addEventListener("click", pick);
  document.getElementById("ex-clr")?.addEventListener("click", () => { ex.files = []; ex.activePath = ""; ex.result = null; hooks.renderPage(); });
  document.getElementById("ex-icc").addEventListener("click", () => { ex.keepIcc = !ex.keepIcc; sounds.toggle(ex.keepIcc); hooks.renderPage(); });
  document.getElementById("ex-inplace").addEventListener("click", () => { ex.inPlace = !ex.inPlace; sounds.toggle(ex.inPlace); hooks.renderPage(); });

  ws.querySelectorAll("[data-ex-sel]").forEach((row) => {
    row.addEventListener("click", () => { ex.activePath = row.dataset.exSel; hooks.renderPage(); });
  });
  ws.querySelectorAll("[data-ex-rm]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const idx = Number(btn.dataset.exRm);
      ex.files.splice(idx, 1);
      hooks.renderPage();
    });
  });

  document.getElementById("ex-go").addEventListener("click", async () => {
    if (!ex.files.length) { shakeError(document.getElementById("ex-drop")); showToast(t("drop.choose")); return; }
    ex.cleaning = true; ex.result = null; hooks.renderPage();
    try {
      const res = await invoke("cmd_strip_exif", { req: { paths: ex.files, keep_icc: ex.keepIcc, in_place: ex.inPlace } });
      ex.result = res;
      if (ex.inPlace) {
        for (const p of ex.files) delete ex.inspected[p];
      }
      sounds.done?.();
    } catch (err) {
      showToast(String(err));
    } finally {
      ex.cleaning = false;
      if (state.activePage === "exif") hooks.renderPage();
    }
  });
  document.getElementById("ex-open")?.addEventListener("click", () => {
    if (ex.result?.last_output) invoke("cmd_reveal_file", { path: ex.result.last_output });
  });
}

/* =========================================================================
   3. COLOR & 3D LUT STUDIO (`lut`)
   ========================================================================= */
const LUT_PRESETS = [
  ["none", "Original", "Orijinal"],
  ["kodak_2383", "Kodak 2383", "Kodak 2383"],
  ["teal_orange", "Teal & Orange", "Teal & Orange"],
  ["fuji_eterna", "Fuji Eterna", "Fuji Eterna"],
  ["warm_vintage", "Warm Vintage", "Sıcak Vintage"],
  ["noir_silver", "Noir Silver", "Noir Gümüş"],
  ["cyber_neon", "Cyber Neon", "Siber Neon"],
];

const LUT_SLIDERS = [
  ["intensity", "Look intensity", "LUT gücü", 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`],
  ["exposure", "Exposure", "Pozlama", -2, 2, 0.05, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`],
  ["contrast", "Contrast", "Kontrast", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["saturation", "Saturation", "Doygunluk", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["temperature", "Temperature", "Sıcaklık", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["tint", "Tint", "Ton (Yeşil/Mor)", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["shadows", "Shadows", "Gölgeler", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["highlights", "Highlights", "Parlaklar", -1, 1, 0.02, (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}`],
  ["vignette", "Vignette", "Vinyet", 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`],
  ["grain", "Film grain", "Film greni", 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`],
];

export function renderLut(ws) {
  const lt = ensureProState().lut;
  const g = lt.grade;
  const f = lt.file;
  const slot = state.jobs.lut;

  const activePresetRow = LUT_PRESETS.find(([k]) => k === g.preset);
  const activePresetLbl = lt.cubeTitle || (activePresetRow ? L(activePresetRow[1], activePresetRow[2]) : g.preset.replace(/_/g, " "));

  ws.innerHTML = `
    <div class="${pageWrapClass()}">
      ${pageHeaderHtml("lut")}

      ${dropZoneHtml({ id: "lut-drop", exts: "PNG, JPG, WEBP, MP4, MKV, MOV", slim: true, slimText: f ? "" : tOr("lut.drop_empty", "Drop a photo or video here, or click to choose") })}
      ${f ? fileChipHtml(f, "lut-clr", slot.running) : ""}

      <div class="card" style="padding:14px">
        <div class="lut-stage" id="lut-stage">
          <canvas id="lut-cv" width="960" height="540"></canvas>
          <div class="lut-split-line" id="lut-line" style="left:${(lt.split * 100).toFixed(1)}%">
            <span class="lut-split-knob"></span>
          </div>
          <span class="lut-tag is-l">${esc(L("Before", "Önce"))}</span>
          <span class="lut-tag is-r">${esc(activePresetLbl)}</span>
        </div>
        <div class="lut-toolbar">
          <div class="segmented compact-gap" data-seg-key="lut-pre" style="margin-bottom:0;width:100%">
            ${LUT_PRESETS.map(([k, en, tr]) => `<button type="button" class="seg-btn" data-lp="${k}" aria-pressed="${g.preset === k}">${esc(L(en, tr))}</button>`).join("")}
          </div>
          <div class="row-inline" style="gap:6px;justify-content:flex-end;width:100%">
            <button type="button" class="btn-ghost" id="lut-load-cube" style="font-size:0.8593rem">${iconSpan("upload", "xs")}<span>${esc(lt.cubeTitle ? `${lt.cubeTitle} (${lt.cubeSize}³)` : L("Load .cube", ".cube yükle"))}</span></button>
            ${lt.cubeData ? `<button type="button" class="icon-btn xs" id="lut-clr-cube" title="Clear .cube">${iconSpan("x", "xs")}</button>` : ""}
            <button type="button" class="btn-ghost" id="lut-save-cube" style="font-size:0.8593rem">${iconSpan("save", "xs")}<span>${esc(L("Export .cube", ".cube indir"))}</span></button>
            <button type="button" class="btn-ghost" id="lut-reset" style="font-size:0.8593rem">${iconSpan("rotate-ccw", "xs")}<span>${esc(L("Reset", "Sıfırla"))}</span></button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="lut-sliders">
          ${LUT_SLIDERS.map(([key, en, tr, min, max, step, fmt]) => `
            <div class="lut-sl-row">
              <div class="row-inline" style="justify-content:space-between;margin-bottom:4px">
                <label for="lut-sl-${key}" class="muted-text" style="font-size:0.8741rem">${esc(L(en, tr))}</label>
                <span class="mono" id="lv-${key}" style="font-size:0.8296rem">${esc(fmt(g[key] ?? 0))}</span>
              </div>
              <input type="range" id="lut-sl-${key}" class="range-slider" data-lk="${key}" min="${min}" max="${max}" step="${step}" value="${g[key] ?? 0}" style="width:100%" />
            </div>`).join("")}
        </div>
        ${f && f.kind === "image" ? `
          <div style="margin-top:14px;max-width:220px">
            <label class="field-label" for="lut-fmt">${esc(L("Output format", "Çıktı formatı"))}</label>
            <select id="lut-fmt" class="line-select" style="width:100%">
              <option value="same" ${lt.format === "same" ? "selected" : ""}>${esc(L("Same as input", "Girdiyle aynı"))}</option>
              <option value="png" ${lt.format === "png" ? "selected" : ""}>PNG (lossless)</option>
              <option value="jpg" ${lt.format === "jpg" ? "selected" : ""}>JPG (92%)</option>
              <option value="webp" ${lt.format === "webp" ? "selected" : ""}>WebP</option>
            </select>
          </div>` : ""}
      </div>

      <div class="page-primary-row" data-morph="primary">
        <button type="button" class="btn-primary ${f ? "" : "is-empty-hint"}" id="lut-go" ${slot.running ? "disabled" : ""}>
          ${esc(primaryLabel(f?.kind === "video" ? L("Apply 3D LUT to Video", "Videoya 3D LUT Uygula") : L("Export Graded Photo", "Renkli Fotoğrafı Kaydet")))}
        </button>
        ${slot.running ? `<button type="button" class="btn-danger" id="cancel-lut">${esc(t("job.cancel"))}</button>` : ""}
      </div>

      ${renderJobFooterHtml("lut")}
    </div>
  `;

  const cv = document.getElementById("lut-cv");
  const glEng = cv ? createLutPreview(cv) : null;
  const redraw = () => glEng?.render(g, lt.split);

  if (glEng) {
    if (lt.cubeData && lt.cubeSize) glEng.setCube(lt.cubeSize, lt.cubeData);
    if (f && isTauri() && f.kind === "image") {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        cv.width = Math.min(1280, Math.max(480, Math.round(540 * aspect)));
        cv.height = Math.round(cv.width / aspect);
        const stEl = document.getElementById("lut-stage");
        if (stEl) {
          stEl.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
          stEl.style.width = `min(100%, ${Math.round(Math.min(760, 400 * aspect))}px)`;
        }
        glEng.setSource(img);
        redraw();
      };
      img.onerror = () => {
        if (!img.dataset.fb) { img.dataset.fb = "1"; img.src = fileToUrl(f.path); }
        else { glEng.setDemoGradient(); redraw(); }
      };
      img.src = thumbUrl(f.path, 1280) || fileToUrl(f.path);
    } else if (f && isTauri() && f.kind === "video") {
      const vid = document.createElement("video");
      vid.crossOrigin = "anonymous";
      vid.muted = true;
      vid.preload = "auto";
      vid.src = fileToUrl(f.path);
      vid.addEventListener("loadeddata", () => {
        vid.currentTime = Math.min(1.0, (vid.duration || 0) * 0.15);
      });
      vid.addEventListener("seeked", () => {
        const aspect = (vid.videoWidth || 16) / Math.max(1, vid.videoHeight || 9);
        cv.width = Math.min(1080, Math.round(480 * aspect));
        cv.height = Math.round(cv.width / aspect);
        glEng.setSource(vid);
        redraw();
      });
      glEng.setDemoGradient();
      redraw();
    } else {
      glEng.setDemoGradient();
      redraw();
    }
  }

  // Interactive Before/After split drag
  const stage = document.getElementById("lut-stage");
  const line = document.getElementById("lut-line");
  let dragging = false;
  const moveSplit = (cx) => {
    const r = stage.getBoundingClientRect();
    lt.split = Math.max(0, Math.min(1, (cx - r.left) / Math.max(1, r.width)));
    if (line) line.style.left = `${(lt.split * 100).toFixed(1)}%`;
    redraw();
  };
  stage?.addEventListener("pointerdown", (ev) => { dragging = true; stage.setPointerCapture?.(ev.pointerId); moveSplit(ev.clientX); });
  stage?.addEventListener("pointermove", (ev) => { if (dragging) moveSplit(ev.clientX); });
  stage?.addEventListener("pointerup", () => { dragging = false; });

  document.getElementById("lut-drop").addEventListener("click", async () => {
    const p = await pickFile({ title: L("Choose photo or video", "Fotoğraf veya video seç"), filters: [{ name: "Media", extensions: [...IMG_EDIT_EXTS, ...VIDEO_EXTS] }] });
    if (!p) return;
    try {
      const info = await invoke("cmd_probe_media", { path: p });
      lt.file = info;
    } catch {
      const ext = p.split(".").pop()?.toLowerCase() || "";
      lt.file = { path: p, name: p.split(/[\\/]/).pop(), kind: VIDEO_EXTS.includes(ext) ? "video" : "image", size: 0, duration: 0 };
    }
    sounds.drop();
    hooks.renderPage();
  });
  bindJobInput("lut", "lut-clr", lt, () => { lt.file = null; });
  document.getElementById("lut-fmt")?.addEventListener("change", (e) => { lt.format = e.target.value; });

  ws.querySelectorAll("[data-lp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      g.preset = btn.dataset.lp;
      sounds.click();
      ws.querySelectorAll("[data-lp]").forEach((x) => x.setAttribute("aria-pressed", String(x === btn)));
      syncSegmentedBars(ws);
      const tagR = ws.querySelector(".lut-tag.is-r");
      const row = LUT_PRESETS.find(([k]) => k === g.preset);
      if (tagR && !lt.cubeTitle) tagR.textContent = row ? L(row[1], row[2]) : g.preset.replace(/_/g, " ");
      redraw();
    });
  });

  ws.querySelectorAll("[data-lk]").forEach((sl) => {
    const key = sl.dataset.lk;
    const def = LUT_SLIDERS.find((x) => x[0] === key);
    sl.addEventListener("input", () => {
      g[key] = Number(sl.value);
      const lbl = document.getElementById(`lv-${key}`);
      if (lbl && def) lbl.textContent = def[6](g[key]);
      redraw();
    });
  });

  document.getElementById("lut-load-cube").addEventListener("click", async () => {
    const p = await pickFile({ title: L("Load Adobe .cube 3D LUT", "Adobe .cube 3D LUT yükle"), filters: [{ name: "3D LUT", extensions: ["cube"] }] });
    if (!p) return;
    try {
      const parsed = await invoke("cmd_parse_cube_lut", { path: p });
      lt.cubeTitle = parsed.title || p.split(/[\\/]/).pop();
      lt.cubeSize = parsed.size;
      lt.cubeData = parsed.data;
      g.cube_path = p;
      sounds.drop();
      hooks.renderPage();
    } catch (err) {
      showToast(String(err));
    }
  });
  document.getElementById("lut-clr-cube")?.addEventListener("click", () => {
    lt.cubeTitle = ""; lt.cubeSize = 0; lt.cubeData = null; g.cube_path = null;
    hooks.renderPage();
  });
  document.getElementById("lut-save-cube").addEventListener("click", async () => {
    const defName = `${g.preset || "amara_grade"}.cube`;
    const out = await saveFileDialog({ title: L("Export 33³ Adobe .cube LUT", "33³ Adobe .cube LUT kaydet"), defaultPath: defName, filters: [{ name: "Adobe .cube LUT", extensions: ["cube"] }] });
    if (!out) return;
    try {
      await invoke("cmd_export_cube_lut", { outPath: out, title: g.preset || "Amara Grade", grade: g });
      sounds.done?.();
      showToast(L("Saved 33×33×33 .cube LUT!", "33×33×33 .cube LUT kaydedildi!"));
    } catch (err) {
      showToast(String(err));
    }
  });
  document.getElementById("lut-reset").addEventListener("click", () => {
    Object.assign(g, { preset: "none", intensity: 1, exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, shadows: 0, highlights: 0, vignette: 0, grain: 0, cube_path: null });
    lt.cubeTitle = ""; lt.cubeSize = 0; lt.cubeData = null;
    sounds.click();
    hooks.renderPage();
  });

  document.getElementById("lut-go").addEventListener("click", async () => {
    if (!lt.file) { shakeError(document.getElementById("lut-drop")); showToast(t("drop.choose")); return; }
    if (lt.file.kind === "video" && !(await ensureDepsOrPrompt({ tool: "lut", is_video: true }))) return;
    executeToolJob("lut", lt.file.name, "start_lut_export", (jid) => ({
      req: { job_id: jid, path: lt.file.path, format: lt.format, grade: g },
    }));
  });

  bindJobFooter(ws, "lut");
  syncAllRanges(ws);
}
