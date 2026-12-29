# Security Policy

## Reporting a Vulnerability

If you find a security problem in **Amara Suite** (for example in the updater, in unpacking archives, in reading model files, or in how other programs are started), please **do not** open a public issue with the details.

Report it privately instead: open the [Security tab](https://github.com/AmarA032/Amara-Suite/security/advisories/new) of this repository and choose **Report a vulnerability**. Only the maintainer sees it.

Please write how to reproduce it and which version you used. You get an answer there, and confirmed problems are fixed in the next release.

## Supported Versions

Only the newest release gets fixes. The app offers it by itself.

## What the App Does to Stay Safe

- **Signed updates:** the Windows setup and the Linux archive of every release are signed with an Ed25519 key that is not in this repository. Before it starts anything, the app checks the size, the SHA-256 sum and the signature against the public key in [`updater.rs`](v4/src-tauri/src/updater.rs). Without a valid signature it only opens the download page.
- **Checked downloads:** AI models, Deno and the Linux build of ONNX Runtime have to match a SHA-256 sum that is part of the app. yt-dlp is checked against the sums published with its release. FFmpeg, RIFE, Whisper and the Windows build of ONNX Runtime come over HTTPS from fixed releases of their makers.
- **Model files cannot run code:** `.pth` files are Python pickles, which can normally do anything. The app has its own reader in [`onnx_upscale.rs`](v4/src-tauri/src/onnx_upscale.rs) that knows only tensors and plain containers and refuses everything else.
- **No shell in between:** FFmpeg, yt-dlp, RIFE and Whisper get their arguments as a list. File names are never put into a command line as text.
- **Your files stay with you:** all tools work on your computer. The app goes online only to look for updates, to download what you ask for, and to fetch video pages you enter.
- **Bug reports:** the text you copy from a failed job has the path of your user folder removed.
