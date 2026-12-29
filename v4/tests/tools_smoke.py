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


def is_old(ffmpeg):
    """Ubuntu 22.04 has 4.4. It cannot open AVIF and HEIC by itself, and turns videos with another option."""
    number = subprocess.run([ffmpeg, "-version"], capture_output=True, text=True).stdout.split()[2].lstrip("n").split(".")[0]
    return number.isdigit() and int(number) < 6


def every_format(ffmpeg, work, out, options):
    """One small real file for every ending the pages list, and the kinds that caused trouble. Each through the tools
    that take it. `want` says what has to come out, see `wrong_results`."""
    folder = work / "formats"
    folder.mkdir()
    old = is_old(ffmpeg)

    def make(name, *args):
        done = subprocess.run([ffmpeg, "-y", "-v", "error", *args, str(folder / name)], capture_output=True, text=True, errors="replace")
        if done.returncode:
            print(f"(no {name} with this FFmpeg: {done.stderr.strip()[:120]})")
            return None
        return str(folder / name)

    def picture(size="320x180", length=2):
        return ["-f", "lavfi", "-i", f"testsrc2=s={size}:r=30:d={length}"]

    sound = ["-f", "lavfi", "-i", "sine=440:r=48000:d=2"]
    x264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
    hdr = ["-vf", "format=yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast", "-color_primaries", "bt2020", "-colorspace", "bt2020nc"]
    videos = {
        "a.mp4": [*x264, "-c:a", "aac"], "a.m4v": [*x264, "-c:a", "aac"], "a.mkv": [*x264, "-c:a", "ac3"], "a.mov": [*x264, "-c:a", "pcm_s16le"],
        "a.avi": ["-c:v", "mpeg4", "-c:a", "libmp3lame"], "a.webm": ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-c:a", "libopus"],
        "a.flv": [*x264, "-c:a", "aac"], "a.wmv": ["-c:v", "wmv2", "-c:a", "wmav2"], "a.ts": ["-c:v", "mpeg2video", "-c:a", "mp2"],
        "a.mts": [*x264, "-g", "15", "-c:a", "ac3", "-f", "mpegts", "-mpegts_m2ts_mode", "1"], "a.3gp": [*x264, "-c:a", "aac"],
        "hdr10.mkv": [*hdr, "-color_trc", "smpte2084", "-x265-params", "log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc", "-c:a", "aac"],
        "hlg.mp4": [*hdr, "-color_trc", "arib-std-b67", "-tag:v", "hvc1", "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", "-c:a", "aac"],
        "uneven.mp4": ["-vf", "select='if(lt(t,1),1,not(mod(n,5)))'", "-vsync" if old else "-fps_mode", "vfr", *x264, "-c:a", "aac"],
        "clear.mov": ["-vf", "format=yuva444p10le", "-c:v", "prores_ks", "-profile:v", "4444", "-c:a", "pcm_s24le"],
        "odd.mkv": ["-vf", "scale=321:181", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv444p", "-c:a", "libvorbis"],
    }
    clips = {name: make(name, *picture(), *sound, *args) for name, args in videos.items()}
    if clips["a.mp4"]:
        turn = ["-i", clips["a.mp4"], "-c", "copy", "-metadata:s:v", "rotate=270"] if old else ["-display_rotation", "90", "-i", clips["a.mp4"], "-c", "copy"]
        clips["turned.mp4"] = make("turned.mp4", *turn)
        text = folder / "words.srt"
        text.write_text("1\n00:00:00,200 --> 00:00:01,500\nMerhaba ığüşöç\n", encoding="utf-8")
        clips["subtitled.mkv"] = make("subtitled.mkv", "-i", clips["a.mp4"], "-i", str(text), "-i", str(text), *sound, "-map", "0", "-map", "1", "-map", "2",
                                      "-map", "3", "-c:v", "copy", "-c:a", "aac", "-c:s", "srt")
        clips["really mkv.mp4"] = str(folder / "really mkv.mp4")
        shutil.copy(clips["a.mkv"], clips["really mkv.mp4"])
    voices = {f"s.{ext}": make(f"s.{ext}", *sound, *args) for ext, args in dict(mp3=["-c:a", "libmp3lame"], wav=[], flac=[], m4a=["-c:a", "aac"],
              aac=["-c:a", "aac"], ogg=["-c:a", "libvorbis"], opus=["-c:a", "libopus"], wma=["-c:a", "wmav2"], aiff=[], ac3=[]).items()}
    still = [*picture("300x200", 1), "-frames:v", "1"]
    photos = {name: make(name, *still, *args) for name, args in {"p.png": [], "p.jpg": [], "p.jpeg": [], "p.webp": [], "p.bmp": [], "p.tif": [], "p.tiff": [],
              "p.gif": [], "p.tga": [], "p.ppm": [], "gray.jpg": ["-pix_fmt", "gray"], "16 bit.png": ["-pix_fmt", "rgba64be"]}.items()}
    for name in ("phone.heic", "tiles.avif", "clear-corner.avif", "windows.heic"):
        photos[name] = str(folder / name)
        shutil.copy(ROOT / "v4/src-tauri/testdata" / name, photos[name])
    for name, real in {"really jpg.png": "p.jpg", "really heic.jpg": "phone.heic", "no ending": "p.png"}.items():
        photos[name] = str(folder / name)
        shutil.copy(photos[real], photos[name])

    jobs = []

    def add(tool, name, want, **req):
        jobs.append(dict(tool=tool, name=f"{tool} {name}", req=req, want=want, out=str(out / f"format{len(jobs)}")))

    one, two = [dict(start=.4, end=1.4)], [dict(start=.2, end=.8), dict(start=1.2, end=1.7)]
    for name, path in clips.items():
        if not path:
            continue
        size = {"turned.mp4": (180, 320), "odd.mkv": (320, 180)}.get(name, (320, 180))
        tracks = (2, 2) if name == "subtitled.mkv" else (1, 0)
        add("probe", name, None, path=path)
        add("convert", name, dict(length=2, size=size, tracks=tracks, plain=True), path=path, format="h264", enc_mode="cpu")
        add("convert", name + " to gif", dict(length=2), path=path, format="gif")
        add("compress", name, dict(length=2, size=size, plain=True), path=path, mode="balanced", enc_mode="cpu")
        add("cut", name, dict(length=1.1, size=size, plain=True), path=path, lossless=False, fade=False, mute=False, segments=two)
        add("cut", name + " pieces", dict(length=1.1, plain=True), path=path, lossless=True, fade=False, mute=False, segments=two)
        add("cut", name + " as it is", dict(), path=path, lossless=True, fade=False, mute=False, segments=one)
        add("speed", name, dict(length=1, size=size, plain=True), path=path, speed=2.0, direction="forward", loops=1, **options["speed"])
        add("gif", name + " middle", dict(length=.8), path=path, **{**options["gif"], "start": .8, "end": 1.6})
        add("normalize", name, dict(length=2), path=path, preset="youtube")
        add("lut", name, dict(length=2, size=size, plain=True), path=path, format="same", grade=options["grade"])
    for name, path in voices.items():
        if not path:
            continue
        add("cut", name, dict(length=1.1), path=path, lossless=False, fade=False, mute=False, segments=two)
        add("cut", name + " as it is", dict(length=1), path=path, lossless=True, fade=False, mute=False, segments=one)
        add("convert", name, dict(length=2), path=path, format="flac")
        add("normalize", name, dict(length=2), path=path, preset="podcast")
    whole = {**options["images"], "resize_mode": "none"}
    for name, path in photos.items():
        if not path:
            continue
        size = {"phone.heic": (400, 600), "really heic.jpg": (400, 600), "tiles.avif": (600, 400), "clear-corner.avif": (60, 40), "windows.heic": (60, 40)}.get(name, (300, 200))
        for kind in ("jpg", "png", "same"):
            add("images", f"{name} to {kind}", dict(size=size), paths=[path], format=kind, **whole)
        add("thumb", name, None, path=path)
        add("gif", name + " with others", dict(size=(320, 214)), path=path, photos=[photos["p.jpg"], path], per_photo_sec=.5, **options["gif"])
        if name not in ("p.gif",):
            add("compress", name, dict(), path=path, mode="strong")
    return jobs


def wrong_results(ffmpeg, jobs):
    """Length, size, tracks and colors of the finished files."""
    ffprobe = str(Path(ffmpeg).with_name(Path(ffmpeg).name.replace("ffmpeg", "ffprobe")))
    wrong = 0
    for job in jobs:
        want = job["want"]
        if want is None:
            continue
        files = [p for p in Path(job["out"]).glob("*") if p.is_file()] if Path(job["out"]).is_dir() else []
        if not files:
            wrong += 1
            problem("nothing came out", job["name"])
            continue
        # This program's own reader checks AVIF and HEIC, old versions of FFmpeg cannot.
        if files[0].suffix in (".avif", ".heic", ".webp"):
            continue
        done = subprocess.run([ffprobe, "-v", "error", "-of", "json", "-show_format", "-show_streams", str(files[0])], capture_output=True, text=True, errors="replace")
        info = json.loads(done.stdout or "{}")
        kinds = {kind: [s for s in info.get("streams", []) if s["codec_type"] == kind] for kind in ("video", "audio", "subtitle")}
        length = float(info.get("format", {}).get("duration", 0) or 0)
        found = []
        if "length" in want and abs(length - want["length"]) > max(.3, want["length"] * .15):
            found.append(f"{length:.2f} s instead of {want['length']}")
        if "size" in want and kinds["video"] and (kinds["video"][0]["width"], kinds["video"][0]["height"]) != tuple(want["size"]):
            found.append(f"{kinds['video'][0]['width']}x{kinds['video'][0]['height']} instead of {want['size']}")
        if "tracks" in want and (len(kinds["audio"]), len(kinds["subtitle"])) != tuple(want["tracks"]):
            found.append(f"{len(kinds['audio'])} sound and {len(kinds['subtitle'])} subtitle tracks instead of {want['tracks']}")
        if want.get("plain") and kinds["video"][0].get("color_transfer") in ("smpte2084", "arib-std-b67"):
            found.append("still HDR in 8 bits")
        if found:
            wrong += 1
            problem("wrong result", f"{job['name']}: {', '.join(found)}")
    print(f"{len(jobs)} runs with every listed format, {wrong} wrong")
    return wrong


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
        ("gif", dict(path=photo, photos=[photo, png, webp], per_photo_sec=.5, **gif)),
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
    formats = every_format(ffmpeg, work, out, dict(grade=grade, images=images, gif=gif, cut=cut, speed=speed))
    jobs = [dict(tool=tool, req=req) for tool, req in jobs] + formats
    listing = work / "jobs.json"
    listing.write_text(json.dumps(jobs), encoding="utf-8")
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
        if path.suffix in (".svg", ".cube") or (path.suffix in (".avif", ".heic") and is_old(ffmpeg)) or b"ANIM" in path.read_bytes()[:64]:
            continue
        check = subprocess.run([ffmpeg, "-v", "error", "-i", str(path), "-f", "null", "-"], capture_output=True, text=True, errors="replace")
        if check.returncode:
            broken += 1
            problem("broken file", f"{path.name}: {check.stderr.strip()[:200]}")
    broken += wrong_results(ffmpeg, formats)
    print(f"{len(jobs)} jobs, {len(files)} files, {broken} broken")
    shutil.rmtree(work, ignore_errors=True)
    sys.exit(done.returncode or bool(broken) or not files)


if __name__ == "__main__":
    main()
