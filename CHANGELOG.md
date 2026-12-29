# Changelog

All notable changes to **Amara Suite** are documented in this file.

---

## [4.0.4] - Every format on the list, and a setup that looks like Amara

### New
- **New setup and remove screens on Windows:** one screen, one button, in the ten languages of the app. The sun rises over the horizon while Amara installs, and sets while it is removed. Both have their own icon now.
- Removing Amara now shows how much space your settings and AI models take, and only deletes them if you tick the box.
- The setup tells you if Amara is still open, and does not put back a desktop shortcut you have deleted.
- **AVIF in every photo tool:** opens, saves, gets compressed, cleaned of metadata and upscaled, with transparency.
- **HEIC photos open everywhere,** iPhone ones too. Amara reads them by itself, Windows needs no extension for it. EXIF Cleaner can clean them without touching the picture.
- **HDR video in ordinary colors:** tools that save 8 bits no longer turn HDR10 and HLG (iPhone) videos gray. HEVC, AV1, VP9 and ProRes in the Converter keep HDR as it is.
- Files are recognized by what is in them. A photo with the wrong ending, or without one, just works.
- An empty, damaged or unknown file now says so in your language, instead of an FFmpeg error.

### Fixed
Every format the app lists was opened and saved with real files, about 1,500 runs. This is what came out:
- **TGA, PPM** and some **ICO** files were on the list but did not open. **MTS and 3GP** videos did not work in the AI Upscaler and Background Remover.
- **Videos with an uneven frame rate** (phones, screen recorders) and interlaced ones came out longer than their sound in the AI tools.
- **FLAC, OGG, OPUS, AIFF and AC3** could not be cut precisely, and a cut FLAC showed the old length.
- **WebM** could not be cut into several pieces.
- Videos with an odd width or height failed in Cut, Speed and FPS Booster, and without an NVIDIA card in the Converter.
- **Subtitles and second sound tracks** got lost in the Converter and in lossless cuts. Text subtitles now also fit into MP4.
- The AI Upscaler, Magic Eraser and Background Remover forgot the **transparency** of pictures.
- GIFs from photos of different kinds or shapes were broken, and GIFs from the middle of camera videos (MTS) came out empty.
- Levelling the loudness of an M4A with a cover picture failed. The cover now stays, in MP3 and FLAC too.
- Subtitles burned into 10-bit video gave files many players cannot open.
- **iPhone and camera photos keep their colors.** Display P3 and Adobe RGB photos came out a little pale.
- MP4 files made from MOV had raw sound that phones and browsers do not play.
- Fonts inside MKV files stay with their subtitles.
- **Computers without a graphics card** (virtual machines, remote desktops, missing drivers): the animated background took several processor cores all the time. Now it takes a quarter of one.
- Removing Amara no longer leaves an empty folder behind.

---

## [4.0.3] - Updates install again

### Fixed
- **Updating on Windows:** 4.0.1 and 4.0.2 downloaded an update, closed, and never installed it. If you have one of these two, please install this version once by hand. Your settings and downloaded AI models stay, and later updates install by themselves again.
- If the installer cannot start, the app now stays open and tells you, instead of just closing.

---

## [4.0.2] - Faster engines, sturdier files, a bit of winter

### Fixed
- **EXIF Cleaner:** transparent and animated WebP files no longer break when cleaned. If you cleaned WebP files in place with 4.0.0 or 4.0.1, please check them. Metadata inside WebP is now found, and phone photos stay upright after cleaning.
- **Photo tools:** portrait phone photos no longer come out lying on their side.
- **Video Downloader:** downloading a video as MP3 can no longer replace a video with the same name. Asking for the same video in another quality really downloads it, next to the first one.
- **AI Upscaler, Background Remover, FPS Booster:** videos whose sound ends before the picture no longer fail. Films with TrueHD or WMA sound work too, also in 3D LUT Studio and with burned-in subtitles.
- **AI Upscaler:** all audio tracks of a film are kept, not only the first one. Colours no longer shift.
- **Converter:** AV1 works again.
- **File Compressor:** photos never get bigger, and WebP gets properly smaller.
- **Audio Normalize:** WMV and FLV files work.
- **Auto Clicker:** the keyboard shortcut only works after you switch it on, so it cannot start by accident in a game.
- Upright phone videos keep their shape in the AI tools.

### Faster
- Cutting pieces out of long videos, the film strip, speed changes, loudness levelling, video background removal and the duplicate finder take much less time.
- The upscaler skips black bars and parts of the picture that did not change.
- **Fast** in the AI Upscaler now uses the General model on a slightly smaller picture. Much sharper than before, at about half the time of Best quality.
- The app starts faster and rests while it is minimised or in the tray.

### Added
- New layout, a Cloud theme and smoother controls.
- Battery saver modes, and a mini progress bar on Windows.
- Drag a finished file straight out of the app (Windows).
- Missing NVIDIA files for AI Subtitles can be installed with one click, after asking you.
- Image Tools: pick a whole folder, choose the PNG compression level, keep EXIF data.
- Snow until 7 January, with a small tree in the corner. The snowflake button at the top turns it off.

---

## [4.0.1] - Signed Auto-Updater & Seamless v3 Upgrade

### Added
- **Pure-Rust Ed25519 Signed Auto-Updater (Windows + Linux):** Checks GitHub Releases (once per day or on demand in Settings), verifies downloaded updates against the embedded Ed25519 public key (`.sig`) and SHA-256, and silently installs and restarts the app.
- **Automatic v3 → v4 Upgrade Cleanup:** Windows NSIS hooks (`hooks.nsh`) automatically remove legacy Python v3 files (`%LOCALAPPDATA%\Programs\Amara Suite`), old shortcuts, and duplicate Uninstall/Run registry entries while keeping `%APPDATA%\AmaraSuite` (settings, FFmpeg, and downloaded AI models) intact. Linux `install.sh` cleans up legacy `_internal/` Python leftovers automatically.
- **Uninstaller Data Prompt:** Interactive Windows uninstall and Linux `uninstall.sh` now clean autostart entries and ask whether to keep or delete downloaded AI models and settings (No by default).
- Automated Ed25519 `.sig` signing in GitHub Actions Release workflow using the canonical `Amara.Suite.Setup.exe` and `Amara-Suite-<ver>-linux-x64.tar.gz` names.

---

## [4.0.0] - Pure Rust + Tauri 2 Rewrite

Complete rewrite of Amara Suite from Python/PySide6 into **Rust + Tauri 2**, shrinking the core desktop executable from ~151 MB down to ~17 MB while keeping all 27 tools and adding 3 new native Rust tools (30 total).

### Added
- **Pure Rust + Tauri 2 core:** Zero Python runtime bundled. Native multithreaded pipelines for batch image processing (`fast_image_resize` + `rayon`), audio waveform and EBU R128 loudness analysis (`symphonia` + `ebur128`), and direct ONNX Runtime execution (`ort`) with DirectML on Windows and CUDA/CPU on Linux.
- **3D LUT Studio:** Import/export `.cube` LUTs, tweak color grading live, export graded images directly in Rust or grade videos via FFmpeg.
- **Lossless EXIF Scrubber:** Inspect camera, GPS, and XMP metadata and strip sensitive tags losslessly from JPEG, PNG, and WebP files without re-encoding pixels.
- **Smart Deduplicator:** Fast folder scanning using streaming BLAKE3 exact hashes and 64-bit perceptual dHash image clustering, moving selected duplicates safely to the OS Recycle Bin / Trash.
- **Explicit-consent dependency manager:** Nothing downloads silently in the background. Missing FFmpeg, `yt-dlp`, Deno, RIFE, `whisper.cpp`, ONNX Runtime, and AI models show a confirmation dialog with file sizes and destination path before downloading, using HTTP Range partial extraction and SHA-256 verification.
- **Redesigned WebGL2 visuals:** Custom optical glass refraction drop zones, smoked-glass cards, borderless theme-matched Windows 11 DWM framing, optional NASA Earth and Moon space themes with live hover previews, plus audio-reactive Horizon ("Ufuk") shader.
- **Expanded Converter & Compressor presets:** Unified Classic and Advanced presets with clearer names, added YouTube 1080p/2K/4K targets, and expanded audio/video container support (including OGG, OPUS, FLAC, ALAC, WebM, ProRes).
- **Linux packages in CI:** Automated GitHub Releases now ship Windows Setup (`.exe`) + portable `.zip` alongside Linux `.tar.gz` (with `install.sh`), `.deb`, and `.AppImage`, plus `SHA256SUMS.txt`.

### Changed
- Retired the legacy Python/PySide6 codebase from `main` (v3.0.0 remains tagged in git history).
- Rebuilt Cut & Trim, GIF Studio, FPS Booster (including streaming encode while frames generate), AI Subtitles Shorts burn-in captions, and full Task Logs natively in Rust + vanilla JS/WebGL2.
- Moved hardware CPU/RAM/GPU telemetry cleanly into Settings (native Win32 + Linux `/proc` + dynamic NVML, zero subprocess polling).
- Filled missing localization strings across all 10 languages (`en`, `tr`, `de`, `es`, `fr`, `ru`, `ar`, `zh`, `ja`, `ko`).

---

## [3.0.0] — Free & Open Source

Amara Suite is now **100% free and open source under the GNU GPL v3.0 license**, bringing **27 offline tools** with three major new AI upgrades.

### Added
- **Magic Eraser (AI Object & Watermark Remover):** Brush over unwanted objects, people, text, or watermarks in photos — powered locally by **LaMa Inpainting** (ONNX) with undoable mask canvas, context-aware high-resolution blending, and live before/after comparison.
- **AI Voice Enhance (Noise & Reverb Remover):** Studio-grade offline speech cleaning for audio and video (lossless video copy): 48 kHz full-band noise suppression via **DeepFilterNet 3**, room echo removal via **UVR Reverb HQ (MDX-Net)**, plus a one-click **Studio** mode with EBU R128 loudness normalization.
- **Robust Video Matting (RVM, GPL-3.0):** Now enabled thanks to going GPL-3.0 — temporal-memory video background removal in Background Remover for dramatically smoother hair and motion edges (50+ FPS on GPU).
- Official GNU GPL v3.0 [`LICENSE`](LICENSE), rewritten [`README.md`](README.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md), `.github/FUNDING.yml`, issue/PR templates, and GitHub Actions CI.

### Changed
- Removed all Pro paywalls, license keys, and weekly trial limits — all 27 tools are completely free and unlimited.
- Replaced the Settings license card with an **Open source · GPL-3.0** card linking to GitHub and optional Buy Me a Coffee support.
- Pointed **Settings → Report a bug** directly to GitHub Issues.
- Simplified Windows and Linux build pipelines into a single unified free release (preserving Ed25519 `.sig` update signature verification).
- Made the data directory shown in **Settings → About** cross-platform across Windows and Linux.
- Updated `What's new`, `THIRD_PARTY_NOTICES.txt`, and all 10 locales (`en`, `tr`, `de`, `es`, `fr`, `ru`, `ar`, `zh`, `ja`, `ko`).

### Fixed
- Added missing home action descriptions (`act.speed`, `act.vertical`) across all 10 languages.
- Fixed Qt mnemonic ampersand swallowing in the English Settings support button.

---

## [2.2.0]

### Added
- **Speed & Loop**: speed up or slow down video/audio (0.25×–4×) with pitch preservation, reverse playback, boomerang, and repeat loops.
- **Vertical Video (9:16)**: landscape-to-vertical conversion with smart subject/motion tracking (MODNet + scene-cut detection), manual framing, or blurred fit.
- **Shorts-style animated captions** in AI Subtitles: word-by-word ASS captions with customizable font, size, color, outline, position, animation, and live preview.
- **Quick Search (`Ctrl+K`)**: accent-insensitive command palette for tools and recent files.
- **GIF Studio live preview**: looping playback, dual-handle filmstrip range bar, quick duration chips, Discord fit, and file size estimation.
- **Saved Presets** per tool with one-click undo on delete.
- **Result Card workflow**: send output directly to another tool, drag straight into Discord or folders, or copy to clipboard.
- Morphing page transitions, result card expansion with self-drawing checkmarks, rolling numbers, in-app confirmation dialogs, and click-to-skip Horizon intro.
- Accessibility pass: WCAG-checked contrast across all themes, keyboard file selection (`Tab`, `Enter`, `Ctrl+O`), screen reader labels, actionable error hints, and Windows reduced-motion / high-contrast detection on first run.

### Fixed
- Fixed UwU and light themes turning grey after toggling Horizon mode.
- Fixed small popup windows flashing when opening GIF Studio for the first time.
- Fixed minor timestamp rounding display (e.g., `4.3 s` showing as `4.2 s`).

---

## [2.1.2]

### Added
- Custom frameless window with integrated minimize, maximize (including Windows 11 Snap Layouts), and close controls (optional **System title bar** toggle in Settings).
- Subtle Horizon breathing while jobs run, sidebar dimming during drag-and-drop, smooth window fade-out on close, and auto-hiding scrollbars.

---

## [2.1.1]

### Added
- Three new Fun tools: **Name Wheel**, **Minesweeper**, and **Snake**.
- **Sound style** switch in Settings (cinematic New vs. Classic clicks).
- **Report a bug** shortcut in Settings that copies diagnostics and version info.
- Self-updating on Linux (`install.sh` + signed `.tar.gz` atomic swap).
- Automatic on-demand Deno runtime setup for YouTube downloads.
- Uninstall option to also clean up downloaded helpers and AI models.

### Fixed
- Compressor presets now preserve source resolution, frame rate, and audio instead of downscaling.
- Fixed `LD_LIBRARY_PATH` inheritance breaking system FFmpeg on packaged Linux builds.

---

## [2.1.0] — Horizon

### Added
- **Horizon ("Ufuk") Mode**: deep black OpenGL glowing planet edge reacting to mouse movement, file colors, and live audio, plus refractive glass drop zones and Calm mode.
- **Home screen** redesigned around smart drag-and-drop file action suggestions.
- New local AI tools: **AI Subtitles** (`whisper.cpp`), **AI Upscaler** (Real-ESRGAN via ONNX Runtime without PyTorch), **Background Remover** (photo & video), and **Vocal Splitter** (MDX-Net).
- Real timeline **Cut & Trim Studio** with filmstrip, waveform, glass loupe, split/remove, and undo/redo.
- Default **Convert to H.264** option in Video Download for Premiere Pro & After Effects compatibility.
- Full **Linux (64-bit)** support.

---

## [2.0.0]

- Complete rewrite in PySide6 with editorial design language, 10-language instant i18n, GPU hardware encoding (NVENC / AMF / QuickSync), non-blocking job architecture with cancellation, and signed auto-updates.
