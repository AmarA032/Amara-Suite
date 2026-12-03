"""Gelişmiş kodlama motoru (HandBrake benzeri).

Seçenekler (dict) → ffmpeg geçişleri. Hem Klasik hem Gelişmiş mod bunu kullanır.
Varsayılan: kaynaktaki TÜM ses ve altyazı izleri, bölümler, diller ve meta veriler korunur;
kullanıcı Gelişmiş modda istediğini çıkarabilir.
"""
import copy
import os
import shlex

from .ffmpeg import find_ffmpeg, has_filter, pick_encoder, run_quiet
from .i18n import t

SPEEDS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"]
NV_PRESET = dict(zip(SPEEDS, ["p1", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p7"]))
SVT_PRESET = dict(zip(SPEEDS, [12, 11, 10, 9, 8, 6, 5, 4, 3]))
VPX_CPU = dict(zip(SPEEDS, [5, 5, 5, 4, 3, 2, 1, 1, 0]))
AMF_Q = dict(zip(SPEEDS, ["speed"] * 3 + ["balanced"] * 3 + ["quality"] * 3))
X264_TUNES = {"film", "animation", "grain", "stillimage", "fastdecode"}
X265_TUNES = {"animation", "grain", "fastdecode"}
TUNES = ["", "film", "animation", "grain", "stillimage", "fastdecode"]
VCODECS = ["h264", "hevc", "av1", "vp9", "prores", "copy"]
CONTAINERS = ["mp4", "mkv", "mov", "webm"]
ENC_MODES = ["auto", "cpu", "nvenc", "amf", "qsv"]
PROFILES = ["auto", "baseline", "main", "high"]
ACODECS = ["aac", "opus", "mp3", "flac", "ac3", "pcm", "copy"]
ABITRATES = [64, 96, 128, 160, 192, 256, 320, 448, 640]
CHANNELS = [0, 1, 2, 6]
SAMPLERATES = [0, 44100, 48000]
FPS_LIST = [0, 23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120, 144]
RES_LIST = [0, 4320, 2160, 1440, 1080, 720, 576, 480, 360, 240, -1]   # -1 = özel
RC_MODES = ["crf", "abr", "2pass", "size"]
CRF_RANGE = {"h264": (0, 51, 23), "hevc": (0, 51, 26), "av1": (0, 63, 32), "vp9": (0, 63, 32)}
PRORES = ["proxy", "lt", "standard", "hq", "4444"]
MP4_AUDIO_OK = {"aac", "mp3", "ac3", "eac3", "alac", "opus", "flac"}
FILTER_CHOICES = {"deinterlace": ["off", "yadif", "bwdif"], "denoise": ["off", "light", "medium", "strong"],
                  "sharpen": ["off", "light", "medium"], "crop": ["none", "auto", "custom"]}

DEFAULTS = dict(
    container="mp4", vcodec="h264", encoder="auto", speed="medium", tune="", profile="auto", bitdepth=8,
    rc="crf", crf=23, bitrate=6000, target_mb=50.0, maxrate=0, keyint=0, prores_profile=3,
    fps=0, fps_mode="cfr",
    res=0, width=0, height=0, pad=False, no_upscale=True,
    crop="none", crop_l=0, crop_r=0, crop_t=0, crop_b=0, rotate=0, hflip=False, vflip=False,
    deinterlace="off", denoise="off", sharpen="off", brightness=0, contrast=0, saturation=0, tonemap=False,
    audio_keep=None, acodec="aac", abitrate=192, channels=0, samplerate=0,
    subs_keep=None, sub_mode="soft", ext_subs="",
    metadata=True, chapters=True, faststart=True, extra="",
)

# HandBrake / OBS tarzı hazır ayarlar (dil anahtarı: preset.<id>)
PRESETS = {
    "web_1080": dict(container="mp4", vcodec="h264", profile="high", crf=23, res=1080, keyint=2, acodec="aac",
                     abitrate=128, channels=2, faststart=True, metadata=False),
    "web_720": dict(container="mp4", vcodec="h264", profile="high", crf=24, res=720, keyint=2, acodec="aac",
                    abitrate=96, channels=2, faststart=True, metadata=False),
    "discord": dict(container="mp4", vcodec="h264", rc="size", target_mb=9.5, res=720, acodec="aac", abitrate=96,
                    channels=2, faststart=True),
    "whatsapp": dict(container="mp4", vcodec="h264", profile="main", crf=27, res=720, fps=30, acodec="aac",
                     abitrate=96, channels=2, faststart=True),
    "youtube_1080": dict(container="mp4", vcodec="h264", speed="slow", profile="high", crf=18, res=1080, keyint=1,
                         acodec="aac", abitrate=320, faststart=True),
    "youtube_4k": dict(container="mp4", vcodec="hevc", speed="slow", crf=20, res=2160, keyint=1, acodec="aac",
                       abitrate=320, faststart=True),
    "vertical": dict(container="mp4", vcodec="h264", crf=21, res=-1, width=1080, height=1920, pad=True,
                     acodec="aac", abitrate=192, faststart=True),
    "archive": dict(container="mkv", vcodec="hevc", speed="slow", bitdepth=10, crf=22, acodec="copy"),
    "anime": dict(container="mkv", vcodec="hevc", tune="animation", bitdepth=10, crf=21, acodec="copy"),
    "edit": dict(container="mov", vcodec="prores", prores_profile=3, acodec="pcm"),
    "small": dict(container="mp4", vcodec="hevc", crf=28, res=720, acodec="aac", abitrate=96),
    "remux_mkv": dict(container="mkv", vcodec="copy", acodec="copy"),
}
CONVERT_PRESETS = ["web_1080", "web_720", "youtube_1080", "youtube_4k", "vertical", "archive", "anime", "edit",
                   "remux_mkv"]
COMPRESS_PRESETS = ["discord", "whatsapp", "web_720", "small", "web_1080", "archive"]


def make(**overrides) -> dict:
    o = copy.deepcopy(DEFAULTS)
    o.update({k: v for k, v in overrides.items() if k in DEFAULTS})
    return o


def from_preset(pid: str) -> dict:
    return make(**PRESETS.get(pid, {}))


# ---------------------------------------------------------------------------- doğrulama
def normalize(opts: dict, info: dict) -> tuple[dict, list[str]]:
    """Geçersiz kombinasyonları düzeltir, kullanıcıya gösterilecek notları döndürür."""
    o = make(**opts)
    notes = []
    if o["vcodec"] == "prores" and o["container"] in ("mp4", "webm"):
        o["container"] = "mov"
        notes.append(t("enc.n.prores_mov"))
    if o["container"] == "webm" and o["vcodec"] not in ("vp9", "av1"):
        o["container"] = "mkv"
        notes.append(t("enc.n.webm_mkv"))
    if o["vcodec"] == "copy":
        for k in ("res", "width", "height", "fps", "rotate", "brightness", "contrast", "saturation"):
            o[k] = 0
        o.update(crop="none", hflip=False, vflip=False, tonemap=False, deinterlace="off", denoise="off",
                 sharpen="off", rc="crf")
        if o["sub_mode"] == "burn":
            o["sub_mode"] = "soft"
    if o["tonemap"] and not (info.get("hdr") and has_filter("zscale")):
        if info.get("hdr"):
            notes.append(t("enc.n.no_zscale"))
        o["tonemap"] = False
    if o["acodec"] == "pcm" and o["container"] in ("mp4", "webm"):
        o["acodec"] = "aac"
    if o["container"] == "webm" and o["acodec"] != "opus":
        o["acodec"] = "opus"
    if o["acodec"] == "copy" and o["container"] in ("mp4", "mov"):
        bad = [a for a in info.get("audio_tracks", []) if a["codec"] not in MP4_AUDIO_OK]
        if bad:
            o["acodec"] = "aac"
            notes.append(t("enc.n.audio_reencode"))
    if o["rc"] == "size" and not info.get("duration"):
        o["rc"] = "crf"
    return o, notes


# ---------------------------------------------------------------------------- yardımcılar
def out_size(o, info, crop: str | None = None) -> tuple[int, int] | None:
    """Çıktı karesinin yaklaşık boyutu, filters() ile aynı sırayla: kırpma → döndürme → boyut. Bilinmiyorsa None.
    (Ekran kartı kodlayıcısının bu boyutu açıp açamayacağını önceden bilmek için; ör. NVENC H.264 ≤ 4096 px.)"""
    import re

    w, h = int(info.get("width") or 0), int(info.get("height") or 0)
    if not (w and h):
        return None
    if o["crop"] == "auto" and crop:
        m = re.search(r"crop=(\d+):(\d+)", crop)
        if m:
            w, h = int(m.group(1)), int(m.group(2))
    elif o["crop"] == "custom":
        w -= int(o["crop_l"] or 0) + int(o["crop_r"] or 0)
        h -= int(o["crop_t"] or 0) + int(o["crop_b"] or 0)
    rot = int(o["rotate"] or 0) % 360
    if rot in (90, 270):
        w, h = h, w
    res = int(o["res"] or 0)
    tw, th = int(o["width"] or 0), int(o["height"] or 0)
    if res == -1 and (tw or th):
        if tw and th:
            w, h = tw, th
        elif tw:
            w, h = tw, round(h * tw / max(1, w))
        else:
            w, h = round(w * th / max(1, h)), th
    elif res > 0:
        src_h = (info.get("width") if rot in (90, 270) else info.get("height")) or 0
        if not (o["no_upscale"] and src_h and src_h <= res):
            w, h = round(w * res / max(1, h)), res
    return max(2, w), max(2, h)


def video_encoder(o, size=None, skipped: list | None = None) -> tuple[str, str]:
    """size: çıktı boyutu (bkz. out_size); ekran kartı kodlayıcısı açamıyorsa atlanır, adı skipped'e eklenir."""
    vc = o["vcodec"]
    if vc in ("h264", "hevc"):
        return pick_encoder(vc, o["encoder"], size, skipped)
    if vc == "av1":
        ff = find_ffmpeg()
        listed = run_quiet([ff, "-hide_banner", "-encoders"]).stdout if ff else ""
        return ("libsvtav1", "SVT-AV1 (CPU)") if "libsvtav1" in listed else ("libaom-av1", "libaom AV1 (CPU)")
    if vc == "vp9":
        return "libvpx-vp9", "VP9 (CPU)"
    if vc == "prores":
        return "prores_ks", "ProRes " + PRORES[int(o["prores_profile"]) % 5].upper()
    return "copy", t("enc.copy_label")


def kept_subs(o, info):
    return [s for s in info.get("sub_tracks", []) if o["subs_keep"] is None or s["index"] in o["subs_keep"]]


def kept_audio(o, info):
    return [a["index"] for a in info.get("audio_tracks", []) if o["audio_keep"] is None or a["index"] in o["audio_keep"]]


def audio_kbps(o, info) -> int:
    n = len(kept_audio(o, info))
    if o["acodec"] == "copy":
        per = 192
    elif o["acodec"] in ("flac", "pcm"):
        per = 1000
    else:
        per = int(o["abitrate"])
    return n * per


def target_video_kbps(o, info) -> int:
    dur = max(0.1, info.get("duration") or 0)
    return int(o["target_mb"] * 8192 * 0.96 / dur - audio_kbps(o, info))


def vcodec_args(enc: str, o: dict, kbps: int | None) -> list[str]:
    a = ["-c:v", enc]
    if enc == "copy":
        return a
    sp, rc = o["speed"], o["rc"]
    ten = int(o["bitdepth"]) == 10
    crf = str(int(o["crf"]))
    pix = "yuv420p10le" if ten else "yuv420p"
    if enc == "libx264":
        a += ["-preset", sp]
        if o["tune"] in X264_TUNES:
            a += ["-tune", o["tune"]]
        if ten:
            a += ["-profile:v", "high10"]
        elif o["profile"] != "auto":
            a += ["-profile:v", o["profile"]]
    elif enc == "libx265":
        a += ["-preset", sp, "-tag:v", "hvc1"]
        if o["tune"] in X265_TUNES:
            a += ["-tune", o["tune"]]
        if ten:
            a += ["-profile:v", "main10"]
    elif enc.endswith("_nvenc"):
        a += ["-preset", NV_PRESET[sp], "-tune", "hq"]
        if enc.startswith("hevc"):
            a += ["-tag:v", "hvc1"]
            pix = "p010le" if ten else "yuv420p"
        else:
            pix = "yuv420p"  # NVENC H.264 10-bit desteklemez
            if o["profile"] in ("baseline", "main", "high"):
                a += ["-profile:v", o["profile"]]
    elif enc.endswith("_amf"):
        a += ["-quality", AMF_Q[sp]]
        if enc.startswith("hevc"):
            a += ["-tag:v", "hvc1"]
            pix = "p010le" if ten else "yuv420p"
        else:
            pix = "yuv420p"
    elif enc.endswith("_qsv"):
        a += ["-preset", sp if sp not in ("ultrafast", "superfast") else "veryfast"]
        pix = "p010le" if ten and enc.startswith("hevc") else "nv12"
        if enc.startswith("hevc"):
            a += ["-tag:v", "hvc1"]
    elif enc == "libsvtav1":
        a += ["-preset", str(SVT_PRESET[sp])]
    elif enc == "libaom-av1":
        a += ["-cpu-used", "6", "-row-mt", "1"]
    elif enc == "libvpx-vp9":
        a += ["-deadline", "good", "-cpu-used", str(VPX_CPU[sp]), "-row-mt", "1"]
        if ten:
            a += ["-profile:v", "2"]
    elif enc == "prores_ks":
        prof = int(o["prores_profile"]) % 5
        a += ["-profile:v", str(prof), "-vendor", "apl0"]
        pix = "yuva444p10le" if prof == 4 else "yuv422p10le"
    if enc != "prores_ks":  # oran kontrolü
        if rc == "crf":
            if enc in ("libx264", "libx265", "libsvtav1"):
                a += ["-crf", crf]
            elif enc in ("libaom-av1", "libvpx-vp9"):
                a += ["-crf", crf, "-b:v", "0"]
            elif enc.endswith("_nvenc"):
                a += ["-rc", "vbr", "-cq", crf, "-b:v", "0"]
            elif enc.endswith("_amf"):
                a += ["-rc", "cqp", "-qp_i", crf, "-qp_p", crf]
            elif enc.endswith("_qsv"):
                a += ["-global_quality", crf]
        else:
            a += ["-b:v", f"{kbps}k"]
            if enc.endswith("_nvenc"):
                a += ["-rc", "vbr"] + (["-multipass", "fullres"] if rc in ("2pass", "size") else [])
        if int(o["maxrate"] or 0) > 0:
            m = int(o["maxrate"])
            a += ["-maxrate", f"{m}k", "-bufsize", f"{m * 2}k"]
        if float(o["keyint"] or 0) > 0:
            a += ["-force_key_frames", f"expr:gte(t,n_forced*{float(o['keyint']):g})"]
        if enc == "libx265":
            a += ["-x265-params", "log-level=error"]
    return a + ["-pix_fmt", pix]


def filters(o: dict, info: dict, crop: str | None = None) -> list[str]:
    vf = []
    if o["deinterlace"] in ("yadif", "bwdif"):
        vf.append(f"{o['deinterlace']}=mode=send_frame")
    if o["crop"] == "auto" and crop:
        vf.append(crop)
    elif o["crop"] == "custom" and any(int(o[k] or 0) for k in ("crop_l", "crop_r", "crop_t", "crop_b")):
        l, r, tp, b = (int(o[k] or 0) for k in ("crop_l", "crop_r", "crop_t", "crop_b"))
        vf.append(f"crop=iw-{l + r}:ih-{tp + b}:{l}:{tp}")
    rot = int(o["rotate"] or 0) % 360
    vf += {90: ["transpose=1"], 180: ["hflip,vflip"], 270: ["transpose=2"]}.get(rot, [])
    if o["hflip"]:
        vf.append("hflip")
    if o["vflip"]:
        vf.append("vflip")
    if o["tonemap"]:
        vf.append("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
                  "zscale=t=bt709:m=bt709:r=tv")
    res = int(o["res"] or 0)
    w, h = int(o["width"] or 0), int(o["height"] or 0)
    if res == -1 and (w or h):
        if o["pad"] and w and h:
            vf.append(f"scale={w}:{h}:force_original_aspect_ratio=decrease:flags=lanczos,"
                      f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1")
        else:
            vf.append(f"scale={w or -2}:{h or -2}:flags=lanczos")
    elif res > 0:
        src_h = (info.get("width") if rot in (90, 270) else info.get("height")) or 0
        if not (o["no_upscale"] and src_h and src_h <= res):
            vf.append(f"scale=-2:{res}:flags=lanczos")
    if float(o["fps"] or 0) > 0:
        vf.append(f"fps={float(o['fps']):g}")
    dn = {"light": "hqdn3d=2:1.5:3:2.25", "medium": "hqdn3d=4:3:6:4.5", "strong": "nlmeans=s=3:p=7:r=15"}
    if o["denoise"] in dn:
        vf.append(dn[o["denoise"]])
    sh = {"light": "unsharp=5:5:0.5:5:5:0.0", "medium": "unsharp=5:5:1.0:5:5:0.0"}
    if o["sharpen"] in sh:
        vf.append(sh[o["sharpen"]])
    b, c, s = (int(o[k] or 0) for k in ("brightness", "contrast", "saturation"))
    if b or c or s:
        vf.append(f"eq=brightness={b / 100:.2f}:contrast={1 + c / 100:.2f}:saturation={1 + s / 100:.2f}")
    return vf


def burn_plan(o, info):
    """Altyazı yakılacaksa ne yakılacak? → None | ('ext', yol) | ('text', iz) | ('bitmap', iz)"""
    if o["sub_mode"] != "burn" or o["vcodec"] == "copy":
        return None
    if o["ext_subs"] and os.path.exists(o["ext_subs"]):
        return ("ext", o["ext_subs"])
    subs = kept_subs(o, info)
    if not subs:
        return None
    first = subs[0]
    return ("text" if first["text"] else "bitmap", first["index"])


def split_extra(text: str) -> list[str]:
    if not (text or "").strip():
        return []
    return [tok.replace('"', "") for tok in shlex.split(text, posix=False)]


def build(src, out, o: dict, info: dict, crop: str | None = None, burn_file: str | None = None,
          fonts_dir: str | None = None, passlog: str = "amara2pass"):
    """→ (geçişler, encoder adı, notlar). Her geçiş bir ffmpeg argüman listesidir.
    burn_file / fonts_dir / passlog: çalışma klasörüne (cwd) göre GÖRELİ adlar."""
    notes = []
    size, skipped = out_size(o, info, crop), []
    enc, label = video_encoder(o, size, skipped)
    if skipped and size:                    # ör. NVENC H.264 4096 px üstünü açamıyor
        notes.append(t("enc.hw_fallback", enc=skipped[0], w=size[0], h=size[1], cpu=label)
                     + (" " + t("enc.hevc_tip") if o["vcodec"] == "h264" else ""))
    kbps = None
    if o["rc"] == "size":
        kbps = target_video_kbps(o, info)
        if kbps < 60:
            raise ValueError(t("comp.too_small"))
    elif o["rc"] in ("abr", "2pass"):
        kbps = int(o["bitrate"])
    inputs = ["-i", str(src)]
    cont = o["container"]
    ext_soft = o["sub_mode"] == "soft" and o["ext_subs"] and os.path.exists(o["ext_subs"])
    if ext_soft:
        inputs += ["-i", o["ext_subs"]]
    vf = filters(o, info, crop)
    plan = burn_plan(o, info)
    vmap = ["-map", "0:v:0"]
    vfa = []
    if plan and plan[0] == "bitmap":
        graph = f"[0:v:0][0:s:{plan[1]}]overlay" + ("," + ",".join(vf) if vf else "") + "[vout]"
        vfa, vmap = ["-filter_complex", graph], ["-map", "[vout]"]
    else:
        if plan and burn_file:  # yazı altyazı: ölçeklendirmeden SONRA yakılır (doğru boyut)
            vf.append(f"subtitles={burn_file}" + (f":fontsdir={fonts_dir}" if fonts_dir else ""))
        if vf:
            vfa = ["-vf", ",".join(vf)]
    if enc != "copy" and o["fps_mode"] == "vfr" and not float(o["fps"] or 0):
        vfa += ["-fps_mode", "passthrough"]
    vargs = vcodec_args(enc, o, kbps)
    # ---- ses: varsayılan olarak TÜM izler
    maps, aargs = [], []
    keep_a = kept_audio(o, info)
    for i in keep_a:
        maps += ["-map", f"0:a:{i}"]
    if keep_a:
        ac = o["acodec"]
        aargs = ["-c:a", {"aac": "aac", "opus": "libopus", "mp3": "libmp3lame", "flac": "flac", "ac3": "ac3",
                          "pcm": "pcm_s16le", "copy": "copy"}[ac]]
        if ac in ("aac", "opus", "mp3", "ac3"):
            aargs += ["-b:a", f"{min(int(o['abitrate']), 320) if ac == 'mp3' else int(o['abitrate'])}k"]
        if ac != "copy":
            if int(o["channels"] or 0):
                aargs += ["-ac", str(int(o["channels"]))]
            elif ac == "mp3":
                aargs += ["-ac", "2"]  # MP3 en fazla 2 kanal
            if int(o["samplerate"] or 0):
                aargs += ["-ar", str(int(o["samplerate"]))]
            elif ac == "opus":
                aargs += ["-ar", "48000"]
    # ---- altyazı: ayrı iz olarak (yakılmıyorsa)
    sargs = []
    if o["sub_mode"] == "soft":
        any_sub = False
        for s in kept_subs(o, info):
            if cont in ("mp4", "mov", "webm") and not s["text"]:
                notes.append(t("enc.n.sub_skipped", n=s["index"] + 1))
                continue
            maps += ["-map", f"0:s:{s['index']}"]
            any_sub = True
        if ext_soft:
            maps += ["-map", "1:0"]
            any_sub = True
        if any_sub:
            sargs = ["-c:s", {"mp4": "mov_text", "mov": "mov_text", "webm": "webvtt"}.get(cont, "copy")]
    if cont == "mkv" and info.get("attachments"):  # ASS altyazı fontları
        maps += ["-map", "0:t?"]
        sargs += ["-c:t", "copy"]
    meta = []
    if not o["metadata"]:
        meta += ["-map_metadata:g", "-1"]  # sadece genel bilgi (konum, cihaz); iz dilleri kalır
    if not o["chapters"]:
        meta += ["-map_chapters", "-1"]
    tail = ["-movflags", "+faststart"] if o["faststart"] and cont in ("mp4", "mov") else []
    extra = split_extra(o["extra"])
    two_pass = o["rc"] in ("2pass", "size") and enc in ("libx264", "libx265", "libvpx-vp9", "libaom-av1")
    passes = []
    if two_pass:
        v = list(vargs)
        if enc == "libx265":  # pass bilgisi x265-params içinde
            i = v.index("-x265-params")
            del v[i:i + 2]

        def pass_flags(n):
            if enc == "libx265":
                return ["-x265-params", f"log-level=error:pass={n}:stats={passlog}.log"]
            return ["-pass", str(n), "-passlogfile", passlog]

        # İki geçiş aynı kare dizisini görmeli. Belirtilmezse 1. geçiş (null çıktı) kareleri olduğu gibi
        # geçirir, 2. geçiş (mp4) sabit kare hızına göre kare çoğaltabilir → x264 "Incomplete MB-tree stats
        # file" der; Linux'taki FFmpeg 6.1 bu hatada kilitlenip kalıyordu (ölçüldü).
        sync = [] if "-fps_mode" in vfa else ["-fps_mode", "cfr"]
        passes.append(inputs + vfa + sync + vmap + v + pass_flags(1) + ["-an", "-sn", "-f", "null", os.devnull])
        passes.append(inputs + vfa + sync + vmap + maps + v + pass_flags(2) + aargs + sargs + meta + tail + extra
                      + [out])
    else:
        passes.append(inputs + vfa + vmap + maps + vargs + aargs + sargs + meta + tail + extra + [out])
    return passes, label, notes


def classic(codec: str, enc_mode="auto", crf=23, height=0, fps=0.0) -> dict:
    """Klasik moddaki basit seçimleri tam seçeneklere çevirir (tüm izler korunur)."""
    cont = {"vp9": "webm", "prores": "mov"}.get(codec, "mp4")
    return make(container=cont, vcodec=codec, encoder=enc_mode, crf=crf, res=height, fps=fps,
                acodec={"webm": "opus", "mov": "pcm"}.get(cont, "aac"), abitrate=192)
