/**
 * Interactive HiDPI Pure-Rust Audio Waveform & Intelligence Strip (`symphonia` + `ebur128` + `rustfft`).
 * Displays mirrored peak bars, click/drag scrubbing, live `<audio>` preview (with optional playbackRate),
 * and LUFS / True Peak / LRA / BPM / Musical Key (Camelot) badges.
 */
import { fileToUrl, invoke, isTauri } from "./ipc.js";
import { esc, fmtDur, iconSpan, tOr } from "./core.js";

const cache = new Map();
const MAX_CACHE = 16;

function cacheSet(key, val) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  if (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
}

export function audioCardSlotHtml(id, hasFile) {
  if (!hasFile) return "";
  return `<div class="card audio-intel-card" id="${esc(id)}" style="padding:14px 18px"></div>`;
}

function fmtSigned(v) {
  const n = Number(v || 0);
  if (Math.abs(n) < 0.05) return "0.0 dB";
  return `${n > 0 ? "+" : ""}${n.toFixed(1)} dB`;
}

function renderLoaded(host, path, data, opts = {}) {
  if (!host.isConnected) return;
  const playUrl = isTauri() ? fileToUrl(path) : "";
  const rate = Math.max(0.25, Math.min(4, Number(opts.playbackRate || 1)));
  const clipWarn = Number(data.true_peak_dbtp) > -0.2;
  const lufsOk = Number(data.lufs_integrated) > -65;

  const pills = [];
  if (lufsOk) {
    pills.push(`<span class="intel-pill" title="YouTube -14 LUFS: ${esc(fmtSigned(data.youtube_gain_db))} · Spotify -16 LUFS: ${esc(fmtSigned(data.spotify_gain_db))}"><strong>${Number(data.lufs_integrated).toFixed(1)}</strong> LUFS</span>`);
    pills.push(`<span class="intel-pill ${clipWarn ? "is-warn" : ""}" title="ITU-R BS.1770-4 True Peak">TP <strong>${Number(data.true_peak_dbtp).toFixed(1)}</strong> dBTP</span>`);
    if (Number(data.lra) > 0.1) {
      pills.push(`<span class="intel-pill" title="Loudness Range (dynamic range)">LRA <strong>${Number(data.lra).toFixed(1)}</strong> LU</span>`);
    }
  }
  if (data.bpm != null) {
    pills.push(`<span class="intel-pill" title="Estimated tempo (${Math.round((data.bpm_confidence || 0) * 100)}%)"><strong>${Number(data.bpm).toFixed(data.bpm % 1 ? 1 : 0)}</strong> BPM</span>`);
  }
  if (data.key) {
    const cam = data.camelot ? ` · ${esc(data.camelot)}` : "";
    pills.push(`<span class="intel-pill" title="Chroma Krumhansl-Schmuckler key estimate"><strong>${esc(data.key)}</strong>${cam}</span>`);
  }

  host.innerHTML = `
    <div class="audio-intel-head">
      <div class="row-inline" style="gap:8px;min-width:0">
        ${playUrl ? `<button type="button" class="icon-btn xs wf-play-btn" aria-label="Play preview">${iconSpan("play", "xs")}</button>` : ""}
        <span class="mono muted-text wf-time" style="font-size:0.8296rem">0:00 / ${esc(fmtDur(data.duration_sec || 0))}</span>
        <span class="muted-text" style="font-size:0.7852rem;opacity:0.75">${esc(data.engine || "Rust DSP")} · ${Number(data.elapsed_ms || 0)} ms</span>
      </div>
      <div class="intel-pills">${pills.join("")}</div>
    </div>
    <div class="wf-wrap">
      <canvas class="wf-canvas"></canvas>
      <div class="wf-hover-tip" hidden>0:00</div>
    </div>
    ${playUrl ? `<audio class="wf-audio" src="${esc(playUrl)}" preload="metadata"></audio>` : ""}
  `;

  const cv = host.querySelector(".wf-canvas");
  const tip = host.querySelector(".wf-hover-tip");
  const audio = host.querySelector(".wf-audio");
  const btn = host.querySelector(".wf-play-btn");
  const timeEl = host.querySelector(".wf-time");
  const peaks = Array.isArray(data.peaks) && data.peaks.length ? data.peaks : new Array(160).fill(0.08);
  const totalDur = Math.max(0.01, Number(data.duration_sec || 0));

  let progress = 0;
  let hoverFrac = -1;
  let rafId = 0;

  if (audio) {
    try { audio.playbackRate = rate; } catch {}
  }

  const draw = () => {
    if (!cv || !cv.isConnected) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = cv.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width));
    const h = Math.max(44, Math.round(rect.height));
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr;
      cv.height = h * dpr;
    }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cs = getComputedStyle(document.body);
    const accent = (cs.getPropertyValue("--accent") || "#ffffff").trim() || "#ffffff";
    const isLight = document.body.classList.contains("theme-light");
    const idleCol = isLight ? "rgba(20, 20, 26, 0.22)" : "rgba(255, 255, 255, 0.22)";
    const midCol = isLight ? "rgba(20, 20, 26, 0.1)" : "rgba(255, 255, 255, 0.08)";

    const midY = h * 0.5;
    ctx.fillStyle = midCol;
    ctx.fillRect(0, midY - 0.5, w, 1);

    const n = peaks.length;
    const step = w / n;
    const bw = Math.max(1.2, step - 1.15);
    const maxAmp = (h * 0.44);

    for (let i = 0; i < n; i++) {
      const f = i / n;
      const amp = Math.max(1.8, Math.pow(Math.max(0, Math.min(1, peaks[i])), 0.85) * maxAmp);
      const x = i * step;
      ctx.fillStyle = f <= progress ? accent : idleCol;
      ctx.globalAlpha = f <= progress ? 0.92 : (hoverFrac >= 0 && f <= hoverFrac ? 0.48 : 1);
      ctx.beginPath();
      ctx.roundRect(x, midY - amp, bw, amp * 2, 1.5);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (hoverFrac >= 0) {
      const hx = hoverFrac * w;
      ctx.fillStyle = isLight ? "rgba(0,0,0,0.35)" : "rgba(255,255,255,0.45)";
      ctx.fillRect(hx - 0.5, 2, 1, h - 4);
    }
    if (progress > 0) {
      const px = progress * w;
      ctx.fillStyle = accent;
      ctx.fillRect(px - 1, 0, 2, h);
    }
  };

  const seekTo = (clientX) => {
    const rect = cv.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    progress = frac;
    const cur = frac * totalDur;
    if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = frac * audio.duration;
    }
    if (timeEl) timeEl.textContent = `${fmtDur(cur)} / ${fmtDur(totalDur)}`;
    draw();
  };

  let dragging = false;
  cv.addEventListener("pointerdown", (ev) => {
    dragging = true;
    cv.setPointerCapture?.(ev.pointerId);
    seekTo(ev.clientX);
  });
  cv.addEventListener("pointermove", (ev) => {
    const rect = cv.getBoundingClientRect();
    hoverFrac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    if (tip) {
      tip.hidden = false;
      tip.textContent = fmtDur(hoverFrac * totalDur);
      tip.style.left = `${Math.max(22, Math.min(rect.width - 22, ev.clientX - rect.left))}px`;
    }
    if (dragging) seekTo(ev.clientX);
    else draw();
  });
  cv.addEventListener("pointerup", () => { dragging = false; });
  cv.addEventListener("pointerleave", () => {
    hoverFrac = -1;
    dragging = false;
    if (tip) tip.hidden = true;
    draw();
  });

  if (btn && audio) {
    const syncIcon = (playing) => {
      btn.innerHTML = iconSpan(playing ? "pause" : "play", "xs");
    };
    const tick = () => {
      if (!audio.isConnected) { audio.pause(); return; }
      if (!audio.paused && audio.duration > 0) {
        progress = audio.currentTime / audio.duration;
        if (timeEl) timeEl.textContent = `${fmtDur(audio.currentTime)} / ${fmtDur(audio.duration)}`;
        draw();
        rafId = requestAnimationFrame(tick);
      }
    };
    btn.addEventListener("click", () => {
      if (audio.paused) {
        audio.play().then(() => { syncIcon(true); cancelAnimationFrame(rafId); rafId = requestAnimationFrame(tick); }).catch(() => {});
      } else {
        audio.pause();
        syncIcon(false);
        cancelAnimationFrame(rafId);
      }
    });
    audio.addEventListener("ended", () => { syncIcon(false); progress = 0; draw(); });
  }

  requestAnimationFrame(draw);
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (!cv.isConnected) { ro.disconnect(); return; }
      draw();
    });
    ro.observe(cv);
  }
}

/** Mount & asynchronously populate the Rust Audio Intelligence + Waveform Timeline card. */
export function mountAudioCard(hostId, fileInfo, opts = {}) {
  const host = document.getElementById(hostId);
  if (!host || !fileInfo?.path) return;
  const path = fileInfo.path;
  host.dataset.wfPath = path;

  if (cache.has(path)) {
    renderLoaded(host, path, cache.get(path), opts);
    return;
  }

  host.innerHTML = `
    <div class="row-inline" style="justify-content:space-between;font-size:0.8593rem">
      <span class="muted-text">${esc(tOr("audio.analyzing", "Analyzing waveform · LUFS · BPM · Key…"))}</span>
      <span class="mono muted-text" style="font-size:0.7852rem">Rust DSP</span>
    </div>
    <div class="wf-skeleton"></div>
  `;

  invoke("cmd_analyze_audio", { path, buckets: 200 })
    .then((res) => {
      if (!res || !Array.isArray(res.peaks)) {
        if (host.isConnected && host.dataset.wfPath === path) host.hidden = true;
        return;
      }
      cacheSet(path, res);
      if (host.isConnected && host.dataset.wfPath === path) {
        renderLoaded(host, path, res, opts);
      }
    })
    .catch(() => {
      if (host.isConnected && host.dataset.wfPath === path) {
        host.hidden = true;
      }
    });
}
