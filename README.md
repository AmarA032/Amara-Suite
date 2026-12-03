<div align="center">

<img src="marketing/logo.png" alt="Amara Suite" width="96" />

# Amara Suite

**All-in-one offline media & AI desktop studio — 100% free and open source.**

Download, convert, compress, cut, reframe, caption, upscale, interpolate, split vocals, and remove backgrounds in one quiet, fast desktop app.
**No accounts. No subscriptions. No ads. No telemetry. Runs locally on your machine.**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![CI](https://github.com/AmarA032/Amara-Suite/actions/workflows/ci.yml/badge.svg)](https://github.com/AmarA032/Amara-Suite/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/AmarA032/Amara-Suite?label=Release)](https://github.com/AmarA032/Amara-Suite/releases)
[![Platforms](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-lightgrey)](#download--install)
[![Languages](https://img.shields.io/badge/Languages-10%20(incl.%20RTL%20%26%20CJK)-purple)](#languages)
[![Buy Me a Coffee](https://img.shields.io/badge/Support-Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/Amara032)

<br />

<img src="marketing/screenshots/01_home.png" alt="Amara Suite Horizon Home" width="880" />

</div>

---

## Why Amara Suite?

Most creators juggle 6–8 separate tools (a downloader, HandBrake, a GIF maker, Flowframes, Real-ESRGAN, Whisper, UVR, an online background remover) — half of them with paywalls, watermarks, or cloud uploads.

**Amara Suite 3.0** brings **27 tools** together in a single, carefully crafted PySide6 desktop app that runs **100% locally** on Windows and Linux. As of `v3.0.0`, every tool — including all AI tools — is **completely free and open source under GPL-3.0**.

---

## Tools Included (27)

### Video & AI
| Tool | What it does |
|---|---|
| **Video Download** | Powered by `yt-dlp` with automatic Deno JS solver and optional H.264 + AAC conversion so clips open straight in Premiere Pro & After Effects. |
| **Codec Converter** | HandBrake-style encoding engine: H.264, H.265/HEVC, AV1, VP9, ProRes, stream copy, hardware encoding (NVENC / AMF / QuickSync), multi-track audio & subtitles, HDR tonemapping. |
| **File Compressor** | Shrink videos and images with quality presets or exact target size (2-pass, e.g., Discord 10 MB). |
| **Cut & Trim Studio** | Real mini timeline editor with filmstrip, audio waveform, glass loupe scrubbing, split/remove segments, lossless or frame-accurate export, undo/redo. |
| **Speed & Loop** | Speed up / slow down (0.25×–4×) with pitch preservation, reverse playback, boomerang, and repeat loops. |
| **Vertical Video (9:16)** | Convert landscape videos for Shorts, Reels & TikTok with smart subject/motion tracking (MODNet + scene-cut detection), manual framing, or blurred fit. |
| **GIF Studio** | Live looping preview, frame strip range handles, quick duration chips, Discord fit, and pre-export file size estimation. |
| **FPS Booster (AI)** | Smooth frame interpolation via `rife-ncnn-vulkan` (Vulkan GPU on NVIDIA/AMD/Intel + CPU fallback). |
| **AI Upscaler** | Real-ESRGAN up to 4× for photos and videos (`SRVGGNetCompact` & `RRDBNet` — photo, general video, anime) with live before/after comparison slider. |
| **AI Subtitles** | Offline speech-to-text via `whisper.cpp` + Silero VAD, SRT/ASS/embedded output, plus animated word-by-word **Shorts-style captions** with live preview. |

### Audio
| Tool | What it does |
|---|---|
| **AI Voice Enhance** | Clean microphone noise (48 kHz DeepFilterNet 3), strip room echo/reverb (UVR Reverb HQ MDX-Net), or run full Studio mode with loudness leveling — works on both audio and video (lossless video copy). |
| **Vocal Splitter (AI)** | Separate any song or video into 2 stems (Vocals / Instrumental) or 4 stems (Vocals / Drums / Bass / Other) using streaming MDX-Net with phase-inversion denoise. |
| **Audio Normalize** | Two-pass loudness normalization (EBU R128) for YouTube, podcasts, and streaming. |

### Image
| Tool | What it does |
|---|---|
| **Background Remover (AI)** | Remove or replace backgrounds in **photos and videos** using **Robust Video Matting (RVM, GPL-3.0)** with temporal memory, BiRefNet, IS-Net, Silueta, MODNet, or green/blue screen chromakey + despill. |
| **Magic Eraser (AI)** | Brush over unwanted objects, people, text, or watermarks in photos — **LaMa Inpainting** seamlessly fills the background offline while keeping untouched areas at 100% original resolution. |
| **Image Tools** | Batch convert and resize across PNG, JPG, WEBP, AVIF, ICO, PDF, and more with per-format quality controls. |
| **QR Studio** | Generate clean custom QR codes in seconds. |

### Utilities & Fun
* **Utilities:** Auto Clicker (human-like timing & global hotkey), Pomodoro Timer, Safe Scientific Calculator, Google Drive Direct Link Maker.
* **Fun:** Name Wheel (for giveaways/lots), Minesweeper, Snake, Love Match, Coin Flip, Random & Dice.

---

## Design & Engineering Highlights

<div align="center">
  <img src="marketing/screenshots/05_cut_trim.png" alt="Cut & Trim Studio" width="435" />
  <img src="marketing/screenshots/07_ai_upscaler.png" alt="AI Upscaler" width="435" />
</div>

* **Horizon ("Ufuk") Mode + 15 Themes:** Custom frameless window, OpenGL glowing horizon that reacts to your mouse, file colors, and playing audio, glass refraction drop zones, morphing page transitions, and WCAG-checked contrast (plus Calm & Reduced Motion support).
* **No 2.5 GB PyTorch Dependency:** Real-ESRGAN `.pth` weights are parsed with a custom safe unpickler (no arbitrary pickle execution) and compiled on the fly into ONNX graphs in memory (`amara/upscale.py`) to run directly on **ONNX Runtime (DirectML / CUDA / CPU)**.
* **On-Demand, Verified AI Downloads:** AI engines and models download only on first use — with HTTP Range partial extraction (e.g., pulling only ~22 MB from a 431 MB RIFE archive), resumable downloads, and SHA-256 verification.
* **Signed Auto-Updates:** Built-in Windows & Linux updater verifies every release package against an Ed25519 signature (`.sig`) before installing.
* **Workflow Polish:** `Ctrl+K` quick search palette, per-tool saved presets with undo, result cards with direct drag-out (e.g. straight into Discord) and "send to another tool" chaining, global task panel, and "When done" sleep/shutdown timer.

---

## Download & Install

Grab the latest release from **[GitHub Releases](https://github.com/AmarA032/Amara-Suite/releases)**:

* **Windows 10 / 11 (64-bit):** Run `Amara Suite Setup.exe` (no admin privileges required; offers one-click FFmpeg setup if missing).
* **Linux (64-bit):** Extract `Amara-Suite-<version>-linux-x64.tar.gz` and run `./install.sh` (or run `./amara-suite` directly). Uses your system's `ffmpeg`.

---

## Run from Source

Requires **Python 3.11+** (tested on 3.13) and **FFmpeg** (or install it from Settings inside the app on Windows).

```bash
git clone https://github.com/AmarA032/Amara-Suite.git
cd Amara-Suite
python -m venv .venv

# Windows (PowerShell)
.venv\Scripts\Activate.ps1
# Linux
# source .venv/bin/activate

pip install -r requirements.txt
python Main.py
```

### Build Packages

* **Windows:** Run `build.bat` (or `python tools/build.py --stock-bootloader` for a local test build).
* **Linux:** Run `python3 tools/build_linux.py --stock-bootloader`.
* **Built-in Self-Test:** `AMARA_SELFTEST=report.txt python Main.py` loads all 27 pages, cycles all 10 languages, verifies dependencies, and runs an FFmpeg smoke test.

---

## Languages

Instant language switching with zero restart across **10 languages**:
English · Türkçe · Deutsch · Español · Français · Русский · العربية (RTL) · 简体中文 · 日本語 · 한국어

Want to add a language? See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Support the Project

Amara Suite is completely free and open source — no features are locked behind a paywall.
If it saves you time or money, you can help support ongoing development:

* Star the repository on GitHub
* Report bugs or share ideas in [GitHub Issues](https://github.com/AmarA032/Amara-Suite/issues)
* Support development on [Buy Me a Coffee](https://buymeacoffee.com/Amara032) or [itch.io](https://amara032.itch.io/amara-suite)

---

## License

Licensed under the **GNU General Public License v3.0** — see [LICENSE](LICENSE) for details.
Third-party dependency notices and licenses are included in [`licenses/THIRD_PARTY_NOTICES.txt`](licenses/THIRD_PARTY_NOTICES.txt) and accessible inside the app via **Settings → Open-source licenses**.

---

<details>
<summary><b>Türkçe Özet</b></summary>

**Amara Suite 3.0**, Windows ve Linux için tamamen **ücretsiz, açık kaynaklı (GPL-3.0)** ve **çevrimdışı** çalışan 27 araçlık bir medya ve yapay zekâ masaüstü stüdyosudur. Video indirme, dönüştürme, sıkıştırma, zaman çizelgeli kesme, 9:16 dikey video, GIF, FPS artırma (RIFE), AI Upscaler (Real-ESRGAN), AI Altyazı (Whisper + Shorts altyazısı), AI Ses Temizleyici (DeepFilterNet 3 + Yankı Silme), Magic Eraser (LaMa nesne/filigran silici), vokal ayırma (MDX-Net), RVM ile akıcı video arka plan silme ve daha fazlası tek pencerede, hesap/reklam/abonelik olmadan bilgisayarında çalışır.

</details>
