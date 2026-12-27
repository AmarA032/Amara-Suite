"""Runs the real tools from start to finish on small generated files. Needs FFmpeg.

python3 v4/tests/tools_smoke.py        on Linux without a screen: xvfb-run -a python3 ...

The requests are the ones the pages send. AI models are not covered, they would have to be downloaded.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.stdout.reconfigure(encoding="utf-8")


def problem(title, text):
    """On GitHub these lines also show up next to the run, not only in the log."""
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::error title={title}::" + text.replace("%", "%25").replace("\n", "%0A"))
    else:
        print(title, text)


def main():
    ffmpeg = os.environ.get("AMARA_FFMPEG") or shutil.which("ffmpeg")
    if not ffmpeg:
        sys.exit("FFmpeg not found")
    work = Path(tempfile.mkdtemp(prefix="amara_smoke_"))
    out = work / "out"
    out.mkdir()

    def make(name, *args):
        path = work / name
        subprocess.run([ffmpeg, "-y", "-v", "error", *args, str(path)], check=True)
        return str(path)

    picture = ["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=3"]
    sound = ["-f", "lavfi", "-i", "sine=440:r=48000:d=2"]
    # A name with a space, an ampersand and letters outside ASCII. The sound ends before the picture.
    video = make("Işık & kar's [1].mp4", *picture, *sound, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac")
    silent = make("silent.mp4", *picture, "-c:v", "libx264", "-pix_fmt", "yuv420p")
    music = make("müzik.wav", "-f", "lavfi", "-i", "sine=330:r=44100:d=5", "-af", "tremolo=f=.4:d=.8")
    photo = make("photo.jpg", *picture, "-frames:v", "1", "-q:v", "3")
    png = make("photo.png", *picture, "-frames:v", "1")
    webp = make("photo.webp", *picture, "-frames:v", "1", "-quality", "90")

    grade = dict(preset="teal_orange", intensity=1, exposure=0, contrast=.1, saturation=0, temperature=0, tint=0,
                 shadows=0, highlights=0, vignette=.2, grain=.1, cube_path=None)
    images = dict(quality=85, resize_mode="percent", resize_value=50, rotate=0, flip_h=False, flip_v=False, grayscale=False)
    gif = dict(start=0, end=2, fps=12, width=320, dither="floyd_steinberg")
    cut = dict(mute=False, segments=[dict(start=.2, end=1), dict(start=1.5, end=2.5)])
    speed = dict(keep_pitch=True, mute=False)
    style = dict(anim="pop", font="Montserrat Black", size=9, pos=70, words=3, color="#FFFFFF", accent="#FFE14D",
                 outline="thick", shadow=True, upper=True)
    jobs = [
        ("convert", dict(path=video, format="h264", enc_mode="cpu")),
        ("convert", dict(path=video, format="vp9")),
        ("convert", dict(path=video, format="mp3")),
        ("convert", dict(path=video, format="mkv_copy")),
        ("compress", dict(path=video, mode="balanced", enc_mode="cpu")),
        ("compress", dict(path=video, mode="target", target_mb=.5)),
        ("compress", dict(path=photo, mode="strong")),
        ("compress", dict(path=webp, mode="balanced")),
        ("cut", dict(path=video, lossless=False, fade=True, **cut)),
        ("cut", dict(path=video, lossless=True, fade=False, **cut)),
        ("speed", dict(path=video, speed=2.0, direction="reverse", loops=2, **speed)),
        ("speed", dict(path=silent, speed=1.5, direction="boomerang", loops=1, **speed)),
        ("vertical", dict(path=video, mode="fit", pan=0)),
        ("vertical", dict(path=silent, mode="auto", pan=0)),
        ("gif", dict(path=video, **gif)),
        ("gif", dict(path=video, format="webp", loop_mode="boomerang", **gif)),
        ("normalize", dict(path=music, preset="youtube")),
        ("normalize", dict(path=video, preset="podcast")),
        ("interpolate", dict(path=video, target_fps=60, engine="cpu", model="rife-v4.6", cpu_quality="fast")),
        ("encode", dict(tool="convert", path=video, opts=dict(vcodec="h264", rc="2pass", bitrate=800, encoder="cpu", speed="veryfast"))),
        ("lut", dict(path=video, format="same", grade=grade)),
        ("lut", dict(path=photo, format="png", grade=grade)),
        ("images", dict(paths=[photo, png, webp], format="webp", **images)),
        ("exif", dict(paths=[photo, png, webp], keep_icc=True, in_place=False)),
        ("qr", dict(content="Kar yağıyor, ğüşiöç", fg="#000000", bg="#ffffff", ecc="M", size_px=512)),
        ("caption", dict(path=video, style=style)),
        ("analyze", dict(path=music)),
        ("waveform", dict(path=video)),
        ("strip", dict(path=video)),
        ("dedupe", dict(folder=str(work), scope="images", include_similar=True)),
    ]
    listing = work / "jobs.json"
    listing.write_text(json.dumps([dict(tool=tool, req=req) for tool, req in jobs]), encoding="utf-8")
    env = dict(os.environ, AMARA_JOBS=str(listing), AMARA_OUT=str(out))
    print(subprocess.run([ffmpeg, "-version"], capture_output=True, text=True).stdout.splitlines()[0])
    done = subprocess.run(["cargo", "test", "--manifest-path", str(ROOT / "v4/src-tauri/Cargo.toml"), "--lib",
                           "run_jobs", "--", "--ignored", "--nocapture"], env=env, stdout=subprocess.PIPE,
                          text=True, encoding="utf-8", errors="replace")
    print(done.stdout)
    if done.returncode:
        problem("run_jobs", "\n".join([l for l in done.stdout.splitlines() if "ERROR" in l] or done.stdout.splitlines()[-15:]))

    # Every finished file has to play or open from start to end.
    broken = 0
    files = sorted(p for p in out.rglob("*") if p.is_file())
    for path in files:
        # FFmpeg writes animated WebP but cannot read it.
        if path.suffix in (".svg", ".cube") or b"ANIM" in path.read_bytes()[:64]:
            continue
        check = subprocess.run([ffmpeg, "-v", "error", "-i", str(path), "-f", "null", "-"], capture_output=True, text=True, errors="replace")
        if check.returncode:
            broken += 1
            problem("broken file", f"{path.name}: {check.stderr.strip()[:200]}")
    print(f"{len(jobs)} jobs, {len(files)} files, {broken} broken")
    shutil.rmtree(work, ignore_errors=True)
    sys.exit(done.returncode or bool(broken) or not files)


if __name__ == "__main__":
    main()
