<div align="center">

<img src="marketing/logo.png" alt="Amara Suite" width="96" />

# Amara Suite

**Offline media and AI desktop studio, rewritten in Rust + Tauri 2. Free and open source.**

Download, convert, compress, cut, reframe, subtitle, upscale, interpolate, split vocals, remove backgrounds, grade with 3D LUTs, strip EXIF metadata, and find duplicate files in one local desktop app.
**No accounts. No subscriptions. No ads. No telemetry.**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)
[![CI](https://github.com/AmarA032/Amara-Suite/actions/workflows/ci.yml/badge.svg)](https://github.com/AmarA032/Amara-Suite/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/AmarA032/Amara-Suite?label=Release)](https://github.com/AmarA032/Amara-Suite/releases)
[![Platforms](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-lightgrey)](#download--install)
[![Languages](https://img.shields.io/badge/Languages-10%20(incl.%20RTL%20%26%20CJK)-purple)](#languages)
[![Buy Me a Coffee](https://img.shields.io/badge/Support-Buy%20Me%20a%20Coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/Amara032)

<br />

<img src="marketing/screenshots/01_home.png" alt="Amara Suite 4.0 Home" width="880" />

</div>

---

## Why I built Amara Suite

I got tired of keeping 7 or 8 separate tools installed just to get everyday video, audio, and image jobs done (a downloader, HandBrake, a GIF maker, Flowframes, Real-ESRGAN, Whisper, UVR, a background remover, an EXIF cleaner). Half of them either push subscriptions, add watermarks, or ask you to upload your files to a server.

**Amara Suite 4.0** puts **30 offline tools** in one lightweight desktop app for Windows and Linux. For `v4.0.0`, I rewrote the entire app from Python/PySide6 into **Rust + Tauri 2**. The core binary dropped from ~151 MB down to ~17 MB, starts up almost instantly, and runs everything locally on your machine under **GNU GPL v3.0**.

---

## Tools Included (30)

### Video & AI (10)
| Tool | What it does |
|---|---|
| **Video Download** | Powered by `yt-dlp` with optional Deno JS runtime for 4K/high-bitrate formats and one-click H.264 + AAC output for Premiere Pro and After Effects. |
| **Codec Converter** | Classic presets and full Advanced encoding: H.264, H.265/HEVC, AV1, VP9, ProRes, OGG/OPUS/FLAC/MP3/WAV, stream copy, hardware encoding (NVENC / AMF / QuickSync), multi-track audio and subtitles, HDR tonemapping. |
| **File Compressor** | Shrink videos and images with quality presets or exact target sizes (2-pass, e.g. Discord 10 MB). Image compression runs natively in Rust. |
| **Cut & Trim Studio** | Timeline editor with filmstrip, native Rust audio waveform, split/remove segments, lossless or frame-accurate export, undo/redo. |
| **Speed & Loop** | Speed up or slow down (0.25x to 4x) with pitch preservation, reverse playback, boomerang, and repeat loops. |
| **Vertical Video (9:16)** | Convert landscape clips for Shorts, Reels, and TikTok with smart subject tracking, scene-cut detection, manual framing, or blurred fit. |
| **GIF Studio** | Looping preview, frame range handles, quick duration presets, Discord fit, and output size estimate. |
| **FPS Booster (AI)** | Smooth 60 fps / 120 fps frame interpolation via `rife-ncnn-vulkan` (Vulkan GPU + streaming encode while frames generate, or FFmpeg CPU fallback). |
| **AI Upscaler** | Real-ESRGAN and SPAN for photos and videos with before/after comparison. Select a multiplier or a target short side (1080p, 1440p, 4K). Fast mode hands the model a smaller picture (1080p for 1440p to 4K) and uses NVENC when supported. |
| **AI Subtitles** | Offline speech-to-text via `whisper.cpp`, SRT/VTT/TXT or burned-in output, plus animated word-by-word Shorts-style captions with live preview. |

### Audio (3)
| Tool | What it does |
|---|---|
| **AI Voice Enhance** | Clean microphone noise (48 kHz DeepFilterNet 3), remove room echo (UVR Reverb HQ MDX-Net), or run Studio mode with loudness leveling. Works on audio and video without re-encoding video. |
| **Vocal Splitter (AI)** | Split songs or videos into 2 stems (Vocals / Instrumental) or 4 stems (Vocals / Drums / Bass / Other) with streaming MDX-Net. |
| **Audio Normalize** | Two-pass EBU R128 loudness normalization for YouTube, podcasts, and streaming, with native Rust LUFS analysis. |

### Image (6)
| Tool | What it does |
|---|---|
| **Image Tools** | Pure-Rust multithreaded batch convert and resize across PNG, JPG, WebP, AVIF, BMP, TIFF, and ICO. Also opens HEIC, GIF, TGA, and PPM. |
| **3D LUT Studio** *(new in v4)* | Real-time color grading with `.cube` LUT import/export, live preview, and native Rust image export (plus FFmpeg video grading). |
| **EXIF Scrubber** *(new in v4)* | Inspect GPS, camera, and XMP tags and strip metadata losslessly from JPEG, PNG, WebP, AVIF, and HEIC without re-compressing pixels. |
| **Background Remover (AI)** | Photo and video background removal with Robust Video Matting (RVM), BiRefNet, IS-Net, Silueta, MODNet, or pure-Rust green/blue/custom chromakey. |
| **Magic Eraser (AI)** | Brush over objects, text, or watermarks in photos and fill locally with LaMa Inpainting while keeping untouched areas at original resolution. |
| **QR Studio** | Generate clean custom QR codes in PNG or SVG. |

### Utilities & Fun (11)
* **Utilities:** Smart Deduplicator *(new in v4, BLAKE3 + perceptual dHash image clustering with safe Trash/Recycle Bin)*, Auto Clicker (global hotkey and human-like timing), Pomodoro Timer, Scientific Calculator, Google Drive Direct Link Maker.
* **Fun:** Name Wheel, Minesweeper, Snake, Love Match, Coin Flip, Random & Dice.

---

## Architecture & Highlights

<div align="center">
  <img src="marketing/screenshots/05_cut_trim.png" alt="Cut & Trim Studio" width="435" />
  <img src="marketing/screenshots/07_ai_upscaler.png" alt="AI Upscaler" width="435" />
</div>

* **Pure Rust + Tauri 2 Core:** Rewritten from scratch with zero Python runtime bundled. Native multithreaded image/DSP/hashing/EXIF/LUT pipelines using `rayon`, `fast_image_resize`, `symphonia`, `ebur128`, `blake3`, and `img-parts`.
* **No 2.5 GB PyTorch Install:** Real-ESRGAN and SPAN `.pth` weights are parsed safely in pure Rust and converted to ONNX graphs in memory (`v4/src-tauri/src/onnx_upscale.rs`), then run through dynamically loaded **ONNX Runtime** (DirectML on Windows, CUDA/CPU on Linux).
* **Nothing Downloads Behind Your Back:** FFmpeg, `yt-dlp`, Deno, RIFE, `whisper.cpp`, ONNX Runtime, and AI models only download when you need a tool and explicitly click confirm in the prompt showing exact or estimated size and destination folder. Large archives use HTTP Range requests to extract only the files needed, and downloads are verified with SHA-256.
* **Custom WebGL2 Themes & Glass UI:** Frameless window, Horizon ("Ufuk") shader that reacts to cursor and audio, optional Earth and Moon space themes, optical glass refraction drop zones, smoked-glass cards, `Ctrl+K` quick search, per-tool saved presets, and system tray support.

---

## Download & Install

Grab the latest release from **[GitHub Releases](https://github.com/AmarA032/Amara-Suite/releases)**:

* **Windows 10 / 11 (64-bit):** Run `Amara.Suite.Setup.exe` (automatically replaces any previous v3 installation while keeping your settings and downloaded AI models, and supports signed in-app auto-updates) or grab the portable `.zip`.
* **Linux (64-bit):**
  * **Tarball:** Extract `Amara-Suite-4.0.4-linux-x64.tar.gz` and run `./install.sh` (supports signed in-app auto-updates and cleans up old v3 files automatically; `./uninstall.sh` removes cleanly).
  * **Debian / Ubuntu:** Install `Amara-Suite-4.0.4-linux-x64.deb`.
  * **Universal:** Run `Amara-Suite-4.0.4-linux-x64.AppImage`.
  * Uses your system's `ffmpeg` (`sudo apt install ffmpeg`, `sudo pacman -S ffmpeg`, or `sudo dnf install ffmpeg`).
* Every release includes Ed25519 signatures (`.ed25519` for Windows, `.sig` for Linux) and `SHA256SUMS.txt`.

---

### Whisper acceleration on Windows x64

In AI Subtitles, choose **Add NVIDIA acceleration** to install the CUDA engine. If the engine is already installed, Automatic mode checks for `cublas64_11.dll` and `cublasLt64_11.dll` before transcription. You can review the missing files, source, estimated download size and destination before approving the download. To skip the repair, uncheck cuBLAS and continue on CPU. CPU-only mode skips the CUDA prompt.

Amara downloads the required DLLs directly from NVIDIA, verifies each file against its SHA-256 digest, and installs them alongside Whisper. If the server cannot deliver individual archive ranges, the full archive is about 401 MiB. An NVIDIA GPU and compatible driver are still required for acceleration.

## Build from Source

Requires **Rust (stable)** and **Node.js 20+** (for Tauri CLI). On Linux you also need WebKitGTK and GTK3 development packages (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`).

```bash
git clone https://github.com/AmarA032/Amara-Suite.git
cd Amara-Suite/v4

# Run Rust tests
cargo test --manifest-path src-tauri/Cargo.toml

# Development mode
npm install
npm run dev

# Release build / packages
npm run build
```

---

## Languages

Instant language switching with no restart across **10 languages**:
English · Türkçe · Deutsch · Español · Français · Русский · العربية (RTL) · 简体中文 · 日本語 · 한국어

Want to add or improve a translation? Check [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Support

Amara Suite is free and open source, with nothing locked behind a paywall. If it saves you time, you can help keep development going:

* Star the repo on GitHub
* Report bugs or suggest features in [GitHub Issues](https://github.com/AmarA032/Amara-Suite/issues)
* Support on [Buy Me a Coffee](https://buymeacoffee.com/Amara032) or [itch.io](https://amara032.itch.io/amara-suite)

---

## License

Licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE).
Third-party notices are in [`licenses/THIRD_PARTY_NOTICES.txt`](licenses/THIRD_PARTY_NOTICES.txt).

---

<details>
<summary><b>Türkçe Özet</b></summary>

**Amara Suite 4.0**, Windows ve Linux için tamamen **ücretsiz, açık kaynaklı (GPL-3.0)** ve **çevrimdışı** çalışan 30 araçlık bir medya ve yapay zekâ masaüstü stüdyosudur. v4.0 ile birlikte Python/PySide6 yerine sıfırdan **Rust + Tauri 2** ile yeniden yazıldı; çekirdek boyut ~151 MB'dan ~17 MB'a indi. Video indirme, dönüştürme, sıkıştırma, zaman çizelgeli kesme, 9:16 dikey video, GIF, FPS artırma (RIFE), AI Upscaler (Real-ESRGAN ve SPAN), AI Altyazı (Whisper + Shorts altyazısı), AI Ses Temizleyici (DeepFilterNet 3 + Yankı Silme), Magic Eraser (LaMa), vokal ayırma (MDX-Net), arka plan silme (RVM/BiRefNet), 3D LUT Stüdyo, kayıpsız EXIF temizleyici, Akıllı Kopya Bulucu ve daha fazlası tek pencerede, hesap/reklam/abonelik olmadan doğrudan kendi bilgisayarında çalışır.

</details>
