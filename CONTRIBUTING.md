# Contributing to Amara Suite

Thank you for your interest in contributing to **Amara Suite**! Bug reports, translations, UI/UX improvements, and new tools are all welcome.

## Development Setup

```bash
git clone https://github.com/AmarA032/Amara-Suite.git
cd Amara-Suite
python -m venv .venv
# Windows: .venv\Scripts\Activate.ps1
# Linux:   source .venv/bin/activate
pip install -r requirements.txt
python Main.py
```

## Running the Self-Test

Before opening a pull request, run the built-in self-test to verify all 27 pages, all 10 locales, critical imports, and FFmpeg:

```bash
# PowerShell
$env:AMARA_SELFTEST="selftest.txt"; python Main.py; Get-Content selftest.txt

# Bash
AMARA_SELFTEST=selftest.txt python Main.py && cat selftest.txt
```

## Adding or Improving a Translation

1. Copy `locales/en.json` to `locales/<lang>.json` (e.g., `locales/it.json`).
2. Translate the values on the right. Keep `{placeholders}` intact.
3. Add the language entry to `LANGUAGES` in `amara/i18n.py` (and `RTL` if right-to-left).
4. Make sure every locale file has the exact same set of keys as `locales/en.json`.

## Project Layout

```text
Main.py              Entry point
amara/               Core engine (FFmpeg, encoding, ONNX AI, Whisper, RIFE, updater, theming)
amara/pages/         One file per tool page
amara/widgets/       Reusable UI components, Horizon/Ufuk mode, animations, dialogs
locales/             Translation JSON files (10 languages)
assets/              Icons (Lucide SVG) and bundled OFL fonts
installer/           Windows GUI/silent installer
tools/               Build, Linux packaging, license collection, release signing
```

## Guidelines

* Keep dependencies minimal and avoid GPL-incompatible or heavy unnecessary packages (e.g., PyTorch is intentionally avoided in favor of ONNX Runtime).
* Respect the app's quiet, offline-first philosophy: no telemetry, no background network calls unless explicitly requested by the user (or the optional update check).
* Run `python tools/collect_licenses.py` if you add or update any third-party dependency.

## License

By contributing, you agree that your contributions will be licensed under the **GNU GPL v3.0** license.
