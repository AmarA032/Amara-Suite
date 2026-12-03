"""FFmpeg bulma, dosya bilgisi okuma ve GPU encoder tespiti."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from .paths import app_dir, data_dir
from .settings import settings

NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
EXE = ".exe" if os.name == "nt" else ""
# Sabit sürüm: FFmpeg 9+ NVENC için 610+ sürücü ister ama GTX 10 serisi (Pascal) ve öncesi 58x sürücüde
# kaldı. 8.0.1 hem eski hem yeni NVIDIA / AMD / Intel kartlarda GPU kodlamayla çalışır.
FFMPEG_ZIP_URL = ("https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/"
                  "ffmpeg-8.0.1-essentials_build.zip")
FFMPEG_COMPAT_URL = FFMPEG_ZIP_URL

VIDEO_EXTS = {".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v", ".flv", ".wmv", ".ts", ".mts", ".3gp"}
AUDIO_EXTS = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wma"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif", ".ico", ".tga", ".ppm", ".avif", ".heic"}


def _candidates():
    custom = settings.get("ffmpeg_path")
    if custom:
        p = Path(custom)
        yield p / f"ffmpeg{EXE}" if p.is_dir() else p
    for base in (app_dir(), app_dir() / "ffmpeg", app_dir() / "ffmpeg" / "bin", data_dir() / "ffmpeg"):
        yield base / f"ffmpeg{EXE}"


def find_ffmpeg() -> str | None:
    for c in _candidates():
        if c.is_file():
            try:  # Store Python'un gizli yönlendirmesi varsa gerçek konumu ver (alt programlar onu görür)
                return os.path.realpath(c)
            except OSError:
                return str(c)
    return shutil.which("ffmpeg")


def find_ffprobe() -> str | None:
    ff = find_ffmpeg()
    if ff:
        sib = Path(ff).with_name(f"ffprobe{EXE}")
        if sib.is_file():
            return str(sib)
    return shutil.which("ffprobe")


def run_quiet(args, timeout=30):
    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="ignore",
                          timeout=timeout, creationflags=NO_WINDOW, stdin=subprocess.DEVNULL)


TEXT_SUBS = {"subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text"}
HDR_TRANSFERS = {"smpte2084", "arib-std-b67"}


def probe(path) -> dict:
    """Süre, çözünürlük, fps, codec, HDR ve TÜM ses / altyazı izlerinin bilgisi."""
    info = {"duration": 0.0, "width": 0, "height": 0, "fps": 0.0, "vcodec": "", "acodec": "",
            "has_video": False, "has_audio": False, "sample_rate": 0, "hdr": False, "pix_fmt": "",
            "audio_tracks": [], "sub_tracks": [], "chapters": 0, "attachments": 0, "fps_raw": "",
            "frames": 0, "rotation": 0, "display_w": 0, "display_h": 0}
    fp = find_ffprobe()
    if not fp:
        return info
    try:
        r = run_quiet([fp, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters",
                       str(path)])
        data = json.loads(r.stdout or "{}")
    except Exception:
        return info
    info["chapters"] = len(data.get("chapters") or [])
    for s in data.get("streams", []):
        tags = s.get("tags") or {}
        base = {"codec": s.get("codec_name", "?"), "lang": tags.get("language", ""), "title": tags.get("title", ""),
                "default": bool((s.get("disposition") or {}).get("default"))}
        if s.get("codec_type") == "audio":
            info["audio_tracks"].append({**base, "index": len(info["audio_tracks"]),
                                         "channels": int(s.get("channels") or 0)})
        elif s.get("codec_type") == "subtitle":
            info["sub_tracks"].append({**base, "index": len(info["sub_tracks"]),
                                       "text": s.get("codec_name", "") in TEXT_SUBS})
        elif s.get("codec_type") == "attachment":
            info["attachments"] += 1
    try:
        info["duration"] = float(data.get("format", {}).get("duration") or 0)
    except ValueError:
        pass
    for s in data.get("streams", []):
        if s.get("codec_type") == "video" and not info["has_video"]:
            if (s.get("disposition") or {}).get("attached_pic"):
                continue
            info["has_video"] = True
            info["vcodec"] = s.get("codec_name", "")
            info["pix_fmt"] = s.get("pix_fmt", "")
            info["hdr"] = s.get("color_transfer", "") in HDR_TRANSFERS
            info["width"] = int(s.get("width") or 0)
            info["height"] = int(s.get("height") or 0)
            rate = s.get("avg_frame_rate") or s.get("r_frame_rate") or "0/1"
            if rate in ("0/0", "0/1"):
                rate = s.get("r_frame_rate") or "0/1"
            try:
                n, d = rate.split("/")
                info["fps"] = float(n) / float(d) if float(d) else 0.0
                info["fps_raw"] = rate if float(d) else ""
            except ValueError:
                pass
            try:
                info["frames"] = int(s.get("nb_frames") or 0)
            except ValueError:
                pass
            info["color_space"] = s.get("color_space", "")
            rot = 0                                     # telefon videosu: kare yan kaydedilir, oynatırken döner
            for sd in s.get("side_data_list") or []:
                if "rotation" in sd:
                    try:
                        rot = int(float(sd["rotation"]))
                    except (TypeError, ValueError):
                        pass
            if not rot and (s.get("tags") or {}).get("rotate"):
                try:
                    rot = int(float(s["tags"]["rotate"]))
                except (TypeError, ValueError):
                    pass
            info["rotation"] = rot % 360
            turned = info["rotation"] in (90, 270)      # ekranda görünen boyut (ffmpeg kareyi kendisi döndürür)
            info["display_w"] = info["height"] if turned else info["width"]
            info["display_h"] = info["width"] if turned else info["height"]
            if not info["duration"]:
                try:
                    info["duration"] = float(s.get("duration") or 0)
                except ValueError:
                    pass
        elif s.get("codec_type") == "audio" and not info["has_audio"]:
            info["has_audio"] = True
            info["acodec"] = s.get("codec_name", "")
            info["sample_rate"] = int(s.get("sample_rate") or 0)
    return info


# --------------------------------------------------------------------------- GPU encoder
_enc_cache: dict | None = None

HW = {
    "nvenc": ("h264_nvenc", "hevc_nvenc", "NVIDIA NVENC"),
    "amf": ("h264_amf", "hevc_amf", "AMD AMF"),
    "qsv": ("h264_qsv", "hevc_qsv", "Intel QuickSync"),
}


def _try_encode(ffmpeg: str, encoder: str, errors: list | None = None) -> bool:
    try:
        r = run_quiet([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                       "color=c=black:s=256x144:d=0.2", "-frames:v", "2", "-pix_fmt", "yuv420p",
                       "-c:v", encoder, "-f", "null", "-"], timeout=15)
        if r.returncode != 0 and errors is not None:
            errors.append(r.stderr or "")
        return r.returncode == 0
    except Exception:
        return False


_fits: dict = {}


def encoder_fits(encoder: str, w: int, h: int) -> bool:
    """Donanım kodlayıcısı bu boyutu açabiliyor mu? (ör. NVENC H.264 4096 px üstünü açamıyor: "No capable
    devices found"; AMF/QSV sınırları karta göre değişiyor.) Gerçekten 1 kare kodlanarak denenir, sonuç bu
    oturum boyunca bellekte tutulur. İşlemci kodlayıcıları için hep evet."""
    if not encoder.endswith(("_nvenc", "_amf", "_qsv")):
        return True
    if w <= 1920 and h <= 1088:         # 1080p'yi her donanım kodlayıcısı açar: deneme gereksiz (arayüz beklemesin)
        return True
    ff = find_ffmpeg()
    if not ff:
        return True
    key = (ff, encoder, w, h)
    if key not in _fits:
        try:
            r = run_quiet([ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                           f"color=c=black:s={w}x{h}:d=0.1", "-frames:v", "1", *video_args(encoder, 23),
                           "-f", "null", "-"], timeout=30)
            _fits[key] = r.returncode == 0
        except Exception:  # noqa: BLE001
            _fits[key] = False
    return _fits[key]


def probe_encoders(force=False) -> dict:
    """Hangi donanım encoder'ları gerçekten çalışıyor? Sonuç ayarlara önbelleklenir."""
    global _enc_cache
    ff = find_ffmpeg()
    if not ff:
        return {}
    key = f"{ff}|{os.path.getmtime(ff):.0f}" if os.path.exists(ff) else ff
    if not force:
        if _enc_cache and _enc_cache.get("key") == key:
            return _enc_cache
        saved = settings.get("encoders_cache") or {}
        if saved.get("key") == key:
            _enc_cache = saved
            return saved
    try:
        listed = run_quiet([ff, "-hide_banner", "-encoders"], timeout=15).stdout
    except Exception:
        listed = ""
    res = {"key": key}
    for brand, (h264, hevc, _name) in HW.items():
        errs: list[str] = []
        res[brand] = {
            "h264": h264 in listed and _try_encode(ff, h264, errs),
            "hevc": hevc in listed and _try_encode(ff, hevc, errs),
        }
        # Yeni FFmpeg + eski NVIDIA sürücüsü (ör. GTX 10 serisi 58x'te kaldı): NVENC açılamaz
        text = "\n".join(errs)
        if brand == "nvenc" and "nvenc API version" in text:
            m = re.search(r"driver for nvenc is ([\d.]+)", text)
            res["nvenc_driver"] = m.group(1) if m else "?"
    _enc_cache = res
    settings.set("encoders_cache", res)
    return res


def nvenc_driver_issue(probe: bool = False) -> str | None:
    """NVENC sürücü yüzünden çalışmıyorsa gereken en düşük sürücü sürümü, yoksa None.
    probe=False: sadece önbelleğe bakar (arayüzü bekletmez)."""
    if probe:
        return probe_encoders().get("nvenc_driver")
    ff = find_ffmpeg()
    if not ff:
        return None
    key = f"{ff}|{os.path.getmtime(ff):.0f}" if os.path.exists(ff) else ff
    cache = _enc_cache if _enc_cache and _enc_cache.get("key") == key else (settings.get("encoders_cache") or {})
    return cache.get("nvenc_driver") if cache.get("key") == key else None


def encoders_known() -> bool:
    ff = find_ffmpeg()
    if not ff:
        return True
    key = f"{ff}|{os.path.getmtime(ff):.0f}" if os.path.exists(ff) else ff
    return (settings.get("encoders_cache") or {}).get("key") == key


def pick_encoder(family: str, mode: str = "auto", size: tuple[int, int] | None = None,
                 skipped: list | None = None) -> tuple[str, str]:
    """family: 'h264' | 'hevc'  mode: 'auto' | 'cpu' | 'nvenc' | 'amf' | 'qsv'
    size: çıktı boyutu (g, y) verilirse o boyutu açamayan donanım kodlayıcısı atlanır (ör. NVENC H.264 4096 px
    üstü); atlananların okunabilir adları skipped listesine eklenir. -> (ffmpeg encoder adı, okunabilir ad)"""
    cpu = ("libx264", "CPU x264") if family == "h264" else ("libx265", "CPU x265")
    if mode == "cpu":
        return cpu
    enc = probe_encoders()
    order = [mode] if mode in HW else ["nvenc", "amf", "qsv"]
    for brand in order:
        if enc.get(brand, {}).get(family):
            h264, hevc, name = HW[brand]
            e, label = (h264 if family == "h264" else hevc), f"{name} ({family.upper()})"
            if size and size[0] > 0 and size[1] > 0 and not encoder_fits(e, int(size[0]), int(size[1])):
                if skipped is not None:
                    skipped.append(label)
                continue
            return e, label
    return cpu


def video_args(encoder: str, quality: int) -> list[str]:
    """Kalite değeri CRF/CQ ölçeğinde (0-51, düşük = daha iyi)."""
    q = str(quality)
    if encoder.endswith("_nvenc"):
        a = ["-c:v", encoder, "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", q, "-b:v", "0", "-pix_fmt", "yuv420p"]
    elif encoder.endswith("_amf"):
        a = ["-c:v", encoder, "-quality", "quality", "-rc", "cqp", "-qp_i", q, "-qp_p", q, "-pix_fmt", "yuv420p"]
    elif encoder.endswith("_qsv"):
        a = ["-c:v", encoder, "-preset", "medium", "-global_quality", q, "-pix_fmt", "nv12"]
    elif encoder == "libx265":
        a = ["-c:v", "libx265", "-crf", q, "-preset", "medium", "-pix_fmt", "yuv420p", "-x265-params", "log-level=error"]
    else:
        a = ["-c:v", "libx264", "-crf", q, "-preset", "medium", "-pix_fmt", "yuv420p"]
    if encoder.startswith("hevc") or encoder == "libx265":
        a += ["-tag:v", "hvc1"]
    return a


_filters_cache: str | None = None


def has_filter(name: str) -> bool:
    """Bu ffmpeg derlemesinde filtre var mı? (zscale, libass vb. her derlemede olmayabilir)"""
    global _filters_cache
    if _filters_cache is None:
        ff = find_ffmpeg()
        try:
            _filters_cache = run_quiet([ff, "-hide_banner", "-filters"], timeout=15).stdout if ff else ""
        except Exception:
            _filters_cache = ""
    return f" {name} " in _filters_cache


def rife_ffmpeg() -> str | None:
    """RIFE filtresi eklenmiş özel ffmpeg (isteğe bağlı, GPU interpolasyon)."""
    for base in (app_dir() / "rife_ffmpeg", data_dir() / "rife_ffmpeg"):
        p = base / f"ffmpeg{EXE}"
        if p.is_file():
            return str(p)
    return None
