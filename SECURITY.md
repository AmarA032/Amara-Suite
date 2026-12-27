# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Amara Suite** (for example, in the updater, archive extraction, `.pth` weight loader, or command execution), please **do not** open a public issue with exploit details.

Instead, report it privately via GitHub's **Security Advisories** tab on this repository:
`Security → Advisories → Report a vulnerability`

Please include steps to reproduce and the affected version. Confirmed reports will be investigated and patched promptly.

## Built-in Security Measures

- **Signed Auto-Updates (Ed25519):** Every official release package (`Amara Suite Setup.exe` and `Amara-Suite-<version>-linux-x64.tar.gz`) is signed offline with an Ed25519 private key (`.ed25519` for Windows, `.sig` for Linux). The updater verifies size, SHA-256 digest, and the Ed25519 signature against `PUBLIC_KEY_HEX` in [`amara/config.py`](amara/config.py) before executing or unpacking anything.
- **Verified AI Downloads:** On-demand AI models and runtimes are verified against pinned file sizes and SHA-256 hashes before use.
- **Safe Real-ESRGAN Weight Loading:** `.pth` model files are read with a restricted custom `pickle.Unpickler` (`amara/upscale.py`) that only allows tensor storage reconstruction and `OrderedDict` — arbitrary code execution from pickle files is blocked.
- **Safe Subprocess Execution:** External tools (`ffmpeg`, `ffprobe`, `rife-ncnn-vulkan`, `whisper-cli`) are always invoked with argument lists (`shell=False`), never interpolated shell strings.
- **Privacy by Design:** All media and AI processing runs locally on your machine. Error reports copied via *Settings → Report a bug* scrub your home directory path.
