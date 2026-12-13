# Contributing to Amara Suite

Thanks for wanting to help improve **Amara Suite**. Bug reports, translations, UI polish, and new offline tools are always welcome.

## Development Setup

You will need **Rust (stable)** and **Node.js 20+**. On Linux, also install the Tauri 2 system libraries:

```bash
# Ubuntu / Debian
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

Then clone and run:

```bash
git clone https://github.com/AmarA032/Amara-Suite.git
cd Amara-Suite/v4
npm install
npm run dev
```

## Running Tests

Before opening a pull request, make sure the Rust test suite passes and all 10 locale files share the exact same keys:

```bash
cargo test --manifest-path v4/src-tauri/Cargo.toml
```

## Adding or Improving a Translation

1. Copy `locales/en.json` to `locales/<lang>.json` (for example `locales/it.json`).
2. Translate the values on the right and keep `{placeholders}` intact.
3. Register the new locale in `v4/src-tauri/src/i18n.rs` (and mark RTL if needed).
4. Keep every locale JSON file in sync with `locales/en.json`.

## Project Layout

```text
v4/src-tauri/src/    Rust backend (FFmpeg, encoding, ONNX AI, Whisper, RIFE, DSP, LUT, EXIF, Dedupe, theming)
v4/ui/               Vanilla JS/HTML/CSS frontend, WebGL2 Horizon & optical glass shaders, tool pages
v4/ui/assets/        Bundled OFL fonts, Lucide SVG icons, space theme textures
locales/             Translation JSON files (10 languages, embedded at compile time)
site/                Static GitHub Pages website
licenses/            Third-party notices
```

## Guidelines

* Keep the binary small and avoid heavy or GPL-incompatible dependencies (for example, ONNX Runtime is loaded dynamically on demand instead of bundling PyTorch).
* Keep everything offline-first: no telemetry, no accounts, and no silent background downloads. Any external binary or AI model download must go through the explicit confirmation prompt.

## License

By contributing, you agree that your contributions will be licensed under the **GNU GPL v3.0** license.
