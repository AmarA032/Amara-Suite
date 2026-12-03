"""Üçüncü taraf lisanslarını licenses/ klasörüne toplar (GPL/LGPL/BSD/MIT/OFL bildirimleri).

    python tools/collect_licenses.py
"""
import importlib.metadata as md
import shutil
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "licenses"

# (dağıtım adı, gösterilecek ad, lisans, kaynak/ana sayfa)
BUNDLED = [
    ("PySide6_Essentials", "Qt for Python (PySide6) + Qt 6", "LGPL-3.0", "https://download.qt.io/official_releases/QtForPython/"),
    ("PySide6_Addons", "Qt for Python Addons (QtMultimedia)", "LGPL-3.0", "https://code.qt.io/cgit/pyside/pyside-setup.git/"),
    ("shiboken6", "Shiboken6", "LGPL-3.0", "https://code.qt.io/cgit/pyside/pyside-setup.git/"),
    ("pillow", "Pillow", "MIT-CMU (HPND)", "https://github.com/python-pillow/Pillow"),
    ("yt-dlp", "yt-dlp", "Unlicense", "https://github.com/yt-dlp/yt-dlp"),
    ("yt-dlp-ejs", "yt-dlp-ejs (YouTube challenge solver scripts, bundles meriyah and astring)",
     "Unlicense / ISC (meriyah) / MIT (astring)", "https://github.com/yt-dlp/ejs"),
    ("qrcode", "python-qrcode", "BSD-3-Clause", "https://github.com/lincolnloop/python-qrcode"),
    ("pynput", "pynput", "LGPL-3.0", "https://github.com/moses-palmer/pynput"),
    ("six", "six", "MIT", "https://github.com/benjaminp/six"),
    ("colorama", "colorama", "BSD-3-Clause", "https://github.com/tartley/colorama"),
    ("numpy", "NumPy", "BSD-3-Clause", "https://github.com/numpy/numpy"),
    ("onnxruntime-directml", "ONNX Runtime (DirectML)", "MIT", "https://github.com/microsoft/onnxruntime"),
    ("onnxruntime", "ONNX Runtime", "MIT", "https://github.com/microsoft/onnxruntime"),
    ("flatbuffers", "FlatBuffers", "Apache-2.0", "https://github.com/google/flatbuffers"),
    ("protobuf", "Protocol Buffers", "BSD-3-Clause", "https://github.com/protocolbuffers/protobuf"),
    ("coloredlogs", "coloredlogs", "MIT", "https://github.com/xolox/python-coloredlogs"),
    ("humanfriendly", "humanfriendly", "MIT", "https://github.com/xolox/python-humanfriendly"),
    ("packaging", "packaging", "Apache-2.0 / BSD-2-Clause", "https://github.com/pypa/packaging"),
]
GNU = {"LGPL-3.0.txt": "https://www.gnu.org/licenses/lgpl-3.0.txt",
       "GPL-3.0.txt": "https://www.gnu.org/licenses/gpl-3.0.txt"}

HEADER = """Amara Suite - open-source and third-party software notices
==========================================================

Amara Suite is free and open-source software licensed under the GNU General Public
License v3.0 (GPL-3.0, see GPL-3.0.txt and LICENSE in the repository).
Source code: https://github.com/AmarA032/Amara-Suite

It includes the open-source components below, each under its own license.
Full license texts are in this folder.

Qt / PySide6 (LGPL-3.0)
-----------------------
This application uses Qt 6 and Qt for Python (PySide6) under the GNU Lesser General Public
License v3 (LGPL-3.0, see LGPL-3.0.txt and GPL-3.0.txt). Qt and PySide6 are not modified.
They are dynamically linked: their DLLs and Python modules are separate files in the
"_internal\\PySide6" and "_internal\\shiboken6" folders of the installation, and you may
replace them with your own (compatible) builds. The complete source code of Qt and PySide6
is available at https://download.qt.io/ and https://code.qt.io/ .
Qt is a trademark of The Qt Company Ltd.

Components
----------
"""

OPTIONAL = """- Python runtime - PSF License - https://www.python.org  [PSF-LICENSE.txt]
- PyInstaller bootloader - GPL-2.0 with bootloader exception
- Montserrat font - SIL Open Font License 1.1 - https://github.com/JulietaUla/Montserrat  [OFL-Montserrat.txt]
- Lucide icons - ISC License - https://lucide.dev  [LICENSE-lucide.txt]
- "Amara Display" font - a Modified Version of Playfair Display (static weights generated from the variable
  font, renamed because "Playfair Display" is a Reserved Font Name) - SIL Open Font License 1.1 -
  https://github.com/clauseggers/Playfair  [OFL-PlayfairDisplay.txt]

Optional components downloaded at runtime only if the user asks (not included in the installer)
-----------------------------------------------------------------------------------------------
- FFmpeg (essentials build by gyan.dev) - GPL-3.0 - https://ffmpeg.org / https://www.gyan.dev/ffmpeg/builds/
  Runs as a separate program; source: https://github.com/FFmpeg/FFmpeg
- rife-ncnn-vulkan + RIFE models - MIT - https://github.com/nihui/rife-ncnn-vulkan
- Deno (JavaScript runtime used by yt-dlp for YouTube links; fetched on the first YouTube download only if no
  JavaScript runtime is installed) - MIT - https://github.com/denoland/deno
- whisper.cpp / ggml (speech engine for AI Subtitles) - MIT - https://github.com/ggml-org/whisper.cpp
- Whisper models (OpenAI, converted by ggml-org) - MIT - https://huggingface.co/ggerganov/whisper.cpp
- Silero VAD model - MIT - https://github.com/snakers4/silero-vad
- Vocal Splitter models: Kim_Vocal_2 and UVR-MDX-NET-Inst_HQ_3 (Ultimate Vocal Remover project) - MIT -
  https://github.com/TRvlvr/model_repo / https://github.com/Anjok07/ultimatevocalremovergui
- Vocal Splitter 4-part mode: kuielab_a_drums / kuielab_a_bass (KUIELab-MDX-Net, Music Demixing Challenge
  2021) - MIT - https://github.com/kuielab/mdx-net-submission (files from https://github.com/TRvlvr/model_repo)
- Background Remover models: IS-Net general use (Apache-2.0, https://github.com/xuebinqin/DIS),
  Silueta (rembg, MIT, based on U2-Net Apache-2.0, https://github.com/danielgatis/rembg) and
  BiRefNet lite (MIT, https://github.com/ZhengPeng7/BiRefNet)
- AI Upscaler models: Real-ESRGAN (realesr-general-x4v3, realesr-animevideov3, RealESRGAN_x4plus,
  RealESRGAN_x4plus_anime_6B) - BSD-3-Clause - https://github.com/xinntao/Real-ESRGAN
- Video background model "People (Smooth Video)": Robust Video Matting (RVM, MobileNetV3) - GPL-3.0 -
  https://github.com/PeterL1n/RobustVideoMatting
- Video background model "People (MODNet)": MODNet (portrait matting) - Apache-2.0 - https://github.com/ZHKKKe/MODNet
  (ONNX export downloaded from https://huggingface.co/Xenova/modnet, Apache-2.0). Video "Any subject" uses the
  IS-Net model listed above.
- Magic Eraser model: LaMa (Large Mask Inpainting) - Apache-2.0 - https://github.com/advimman/lama
  (ONNX export from https://huggingface.co/Carve/LaMa-ONNX, Apache-2.0)
- AI Voice Enhance (Noise Suppression): DeepFilterNet 3 (deep-filter CLI) - MIT / Apache-2.0 -
  https://github.com/Rikorose/DeepFilterNet
- AI Voice Enhance (De-Reverb): Reverb_HQ_By_FoxJoy (MDX-Net, Ultimate Vocal Remover model repo) - MIT -
  https://github.com/TRvlvr/model_repo
"""


def main():
    OUT.mkdir(exist_ok=True)
    lines = []
    for dist, name, lic, url in BUNDLED:
        try:
            d = md.distribution(dist)
            ver = d.version
            copied = []
            for f in d.files or []:
                up = f.name.upper()
                if any(k in up for k in ("LICENSE", "COPYING", "NOTICE")) and "COMMERCIAL" not in up:
                    src = Path(d.locate_file(f))
                    if src.is_file():
                        dst = OUT / f"{name.split(' ')[0]}-{f.name}"
                        shutil.copyfile(src, dst)
                        copied.append(dst.name)
        except md.PackageNotFoundError:
            continue        # bu platformda kurulu değil (ör. Windows'ta CPU onnxruntime) → pakette de yok
        copied = list(dict.fromkeys(copied))
        lines.append(f"- {name} {ver} - {lic} - {url}" + (f"  [{', '.join(copied)}]" if copied else ""))
    for fname, url in GNU.items():
        if not (OUT / fname).exists():
            req = urllib.request.Request(url, headers={"User-Agent": "AmaraSuite-build"})
            with urllib.request.urlopen(req, timeout=30) as r:
                (OUT / fname).write_bytes(r.read())
    psf = Path(sys.base_prefix) / "LICENSE.txt"
    if psf.is_file():
        shutil.copyfile(psf, OUT / "PSF-LICENSE.txt")
    for ofl in (ROOT / "assets" / "fonts").glob("OFL-*.txt"):   # gömülü fontların lisansı
        shutil.copyfile(ofl, OUT / ofl.name)
    shutil.copyfile(ROOT / "assets" / "icons" / "LICENSE-lucide.txt", OUT / "LICENSE-lucide.txt")
    (OUT / "THIRD_PARTY_NOTICES.txt").write_text(HEADER + "\n".join(lines) + "\n" + OPTIONAL, encoding="utf-8")
    print("\n".join(sorted(p.name for p in OUT.iterdir())))


if __name__ == "__main__":
    main()
