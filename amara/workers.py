"""Tüm arka plan işleri (indirme, dönüştürme, sıkıştırma, kesme ...).

Ağır kütüphaneler (yt_dlp, PIL, pynput) burada fonksiyon içinde import edilir;
böylece uygulama açılışında yüklenmezler.
"""
import json
import os
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import zipfile
from collections import Counter, deque
from fractions import Fraction
from pathlib import Path

from PySide6.QtCore import QObject, Signal

from . import encode, fmt, imaging, jsengine, rife, whisper
from . import ffmpeg as ffmod
from .ffmpeg import (FFMPEG_ZIP_URL, NO_WINDOW, VIDEO_EXTS, find_ffmpeg, nvenc_driver_issue, probe, probe_encoders,
                     video_args)
from .i18n import i18n, t
from .jobs import Cancelled, Job, JobError
from .paths import data_dir, output_dir, safe_stem, temp_dir, unique_path
from .settings import settings

DISCORD_LIMIT = 10 * 1024 * 1024


def _result(out: Path, extra: str = "") -> str:
    s = t("job.saved", name=out.name, size=fmt.size(out.stat().st_size) if out.exists() else "?")
    return f"{s}{' · ' + extra if extra else ''}"


def _has(module: str) -> bool:
    import importlib.util

    return importlib.util.find_spec(module) is not None


def parse_time(text: str) -> float | None:
    """'90', '1:30', '01:02:03.5' → saniye. Boşsa None."""
    text = (text or "").strip().replace(",", ".")
    if not text:
        return None
    try:
        parts = [float(p) for p in text.split(":")]
    except ValueError:
        raise JobError(t("time.bad", v=text))
    sec = 0.0
    for p in parts:
        sec = sec * 60 + p
    return sec


# =========================================================================== İNDİRME
class _YtLogger:
    def __init__(self, job):
        self.job = job

    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    # kullanıcının yapabileceği bir şey olmayan, her indirmede çıkan teknik uyarılar (indirme yine çalışıyor)
    NOISE = ("javascript runtime", "impersonat", "sabr streaming", "po token", "nsig extraction")

    def warning(self, msg):
        msg = str(msg)
        if not any(n in msg.lower() for n in self.NOISE):
            self.job.log.emit("⚠ " + msg)

    def error(self, msg):
        self.job.log.emit("✕ " + str(msg).replace("ERROR: ", "", 1))


DL_DEFAULTS = dict(container="mp4", vcodec="any", max_fps=0, out_fps=0, audio_fmt="", abitrate=192,
                   subs="off", sub_langs="", auto_subs=False, thumb=False, metadata=True, chapters=True,
                   sponsorblock=False, start="", end="", ratelimit=0, template="title_id", cookies="none")
DL_CONTAINERS = ["mp4", "mkv", "webm", "mov"]
DL_VCODECS = ["any", "h264", "vp9", "av1", "hevc"]
DL_MAXFPS = [0, 60, 30]
DL_OUTFPS = [0, 24, 25, 30, 50, 60]
DL_AUDIO = ["", "mp3", "m4a", "opus", "flac", "wav", "vorbis", "aac", "alac"]
DL_ABITRATES = [128, 192, 256, 320]
DL_SUBS = ["off", "embed", "file"]
DL_RATES = [0, 1, 5, 10, 25]  # MB/s
DL_TEMPLATES = {
    "title_id": "%(title).150B [%(id)s].%(ext)s",
    "title": "%(title).170B.%(ext)s",
    "uploader_title": "%(uploader,channel|Unknown).60B - %(title).120B.%(ext)s",
    "date_title": "%(upload_date>%Y-%m-%d|0000-00-00)s - %(title).150B.%(ext)s",
}
DL_COOKIES = ["none", "edge", "firefox", "chrome", "brave", "opera"]
SPONSOR_CATS = ["sponsor", "selfpromo", "interaction", "intro", "outro", "preview", "music_offtopic"]


class DownloadJob(Job):
    QUALITIES = ["max", "2160", "1440", "1080", "720", "480", "mp3", "wav"]

    def __init__(self, url: str, quality: str, playlist: bool, adv: dict | None = None):
        super().__init__()
        self.url, self.quality, self.playlist = url.strip(), quality, playlist
        self.adv = {**DL_DEFAULTS, **(adv or {})}
        self._last_log = 0.0

    def _hook(self, d):
        if self._cancel:
            from yt_dlp.utils import DownloadCancelled

            raise DownloadCancelled()
        if d.get("status") == "downloading":
            info = d.get("info_dict") or {}
            idx, n = info.get("playlist_index"), info.get("n_entries") or info.get("playlist_count")
            if self.playlist and idx and n:
                self.stage(int(idx) - 1, int(n))
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            got = d.get("downloaded_bytes") or 0
            if total:
                self.set_progress(got / total)
            now = time.time()
            if now - self._last_log > 2.0:
                self._last_log = now
                speed = d.get("speed") or 0
                eta = d.get("eta")
                self.log.emit(t("dl.speed", got=fmt.size(got), total=fmt.size(total) if total else "?",
                                speed=fmt.size(speed) + "/s", eta=fmt.clock(eta) if eta else "--:--"))
        elif d.get("status") == "finished":
            self.log.emit(t("dl.processing"))

    @staticmethod
    def _range_tag(start, end) -> str:
        """Dosya adına eklenen aralık etiketi: ' (1.30-2.45)'. Aynı videodan farklı kesitler ayrı dosya olur."""
        def clock(sec):
            sec = int(round(sec))
            h, m, s = sec // 3600, sec % 3600 // 60, sec % 60
            return f"{h}.{m:02d}.{s:02d}" if h else f"{m}.{s:02d}"

        return f" ({clock(start or 0)}-{clock(end) if end else 'end'})"

    def _options(self, ff, out: Path | None = None):
        a = self.adv
        out = out or output_dir()
        tmpl = DL_TEMPLATES.get(a["template"], DL_TEMPLATES["title_id"])
        start, end = parse_time(a["start"]), parse_time(a["end"])
        if (start or end) and ff:
            tmpl = tmpl.replace(".%(ext)s", self._range_tag(start, end) + ".%(ext)s")
        if self.playlist:
            tmpl = "%(playlist_title,playlist_id|Playlist).80B/%(playlist_index|0)03d - " + tmpl
        opts = {
            "outtmpl": str(out / tmpl),
            "noplaylist": not self.playlist,
            "quiet": True, "no_warnings": False, "noprogress": True,
            "logger": _YtLogger(self),
            "progress_hooks": [self._hook],
            "concurrent_fragment_downloads": 4,
            "windowsfilenames": True,
            "overwrites": False,
            "retries": 5,
            # YouTube adresleri JS bulmacasıyla karışık: önce uygulamanın indirdiği Deno, yoksa bilgisayardaki motor.
            # Çözücü betikler yt-dlp-ejs paketinden; paket uymazsa yt-dlp'nin GitHub sürümünden (özetle doğrulanır)
            "js_runtimes": jsengine.runtimes(),
            "remote_components": ["ejs:github"],
        }
        if ff:
            opts["ffmpeg_location"] = str(Path(ff).parent)
        if a["ratelimit"]:
            opts["ratelimit"] = int(a["ratelimit"]) * 1024 * 1024
        if a["cookies"] in DL_COOKIES[1:]:
            opts["cookiesfrombrowser"] = (a["cookies"],)
        if (start or end) and ff:
            from yt_dlp.utils import download_range_func

            opts["download_ranges"] = download_range_func(None, [(start or 0, end or float("inf"))])
            opts["force_keyframes_at_cuts"] = True
        pps = []
        if a["sponsorblock"] and ff:
            pps.append({"key": "SponsorBlock", "categories": SPONSOR_CATS, "when": "after_filter"})
            pps.append({"key": "ModifyChapters", "remove_sponsor_segments": SPONSOR_CATS})
        q = self.quality
        audio = q in ("mp3", "wav")
        if audio:
            codec = a["audio_fmt"] or q
            opts["format"] = "bestaudio/best"
            if ff:
                pp = {"key": "FFmpegExtractAudio", "preferredcodec": codec}
                if codec in ("mp3", "m4a", "opus", "vorbis", "aac"):
                    pp["preferredquality"] = str(int(a["abitrate"]))
                pps.insert(0, pp)
                # mp3/m4a: ffmpeg ile gömülür; flac/opus için 'mutagen' gerekir (yoksa atla, hata verme)
                if codec in ("mp3", "m4a") or (a["thumb"] and codec in ("flac", "opus", "vorbis") and _has("mutagen")):
                    opts["writethumbnail"] = True
                    pps.append({"key": "EmbedThumbnail", "already_have_thumbnail": False})
            else:
                self.log.emit(t("dl.no_ffmpeg_audio"))
        else:
            h = "" if q == "max" else f"[height<={q}]"
            f = f"[fps<={a['max_fps']}]" if int(a["max_fps"] or 0) else ""
            h264 = bool(a.get("h264"))          # kurgu programları (After Effects, Premiere) AV1 / VP9 / Opus açmıyor
            cont = "mp4" if h264 else (a["container"] if a["container"] in DL_CONTAINERS else "mp4")
            if ff:
                if h264:
                    # önce çözünürlük (seçilen kalite korunur), eşitlikte H.264 görüntü + AAC ses: YouTube 1080p ve
                    # altını H.264 de verdiği için çoğu zaman çevirmeye gerek kalmaz; kalanı indikten sonra çevrilir
                    opts["format"] = f"bv*{h}{f}+ba/b{h}{f}/b{h}/b"
                    opts["format_sort"] = ["res", "fps", "vcodec:h264", "acodec:aac"]
                elif cont == "mp4" and a["vcodec"] == "any":
                    opts["format"] = f"bv*{h}{f}[ext=mp4]+ba[ext=m4a]/bv*{h}{f}+ba/b{h}{f}/b{h}/b"
                elif cont == "webm" and a["vcodec"] == "any":
                    opts["format"] = f"bv*{h}{f}[ext=webm]+ba[ext=webm]/bv*{h}{f}+ba/b{h}{f}/b{h}/b"
                else:
                    opts["format"] = f"bv*{h}{f}+ba/b{h}{f}/b{h}/b"
                if a["vcodec"] != "any" and not h264:
                    opts["format_sort"] = [f"vcodec:{a['vcodec'].replace('hevc', 'h265')}"]
                opts["merge_output_format"] = f"{cont}/mkv" if cont != "mkv" else "mkv"
                if a["thumb"] and cont != "webm":  # webm kapak resmi desteklemez
                    opts["writethumbnail"] = True
                    pps.append({"key": "EmbedThumbnail", "already_have_thumbnail": False})
            else:
                self.log.emit(t("dl.no_ffmpeg_video"))
                opts["format"] = f"best{h}[ext=mp4]/best{h}/best"
            if a["subs"] != "off":
                langs = [x.strip() for x in re.split(r"[,; ]+", a["sub_langs"]) if x.strip()]
                if not langs:
                    langs = list(dict.fromkeys([i18n.lang, "en"]))
                opts["writesubtitles"] = True
                opts["writeautomaticsub"] = bool(a["auto_subs"])
                # 'en' → en, en-US, zh-Hans, es-419, en-orig. Eskiden 'en.*' idi: YouTube'un otomatik çeviri
                # kopyalarını da ('en-de', 'en-fr'… onlarca dosya) istiyor, site 429 verip indirmeyi düşürüyordu.
                # (yt-dlp deseni büyük/küçük harf ayırmadan eşler; bölge kodu için (?-i:) ile ayrımı geri açıyoruz)
                region = r"(?-i:(-([A-Z]{2}|[A-Z][a-z]{3}|\d{3}|orig))?)"
                opts["subtitleslangs"] = [x if any(c in x for c in ".*") or x == "all" else re.escape(x) + region
                                          for x in langs]
                if ff:
                    if a["subs"] == "embed":
                        pps.append({"key": "FFmpegEmbedSubtitle", "already_have_subtitle": False})
                    else:
                        pps.append({"key": "FFmpegSubtitlesConvertor", "format": "srt"})
        if ff and (a["metadata"] or a["chapters"]):
            pps.append({"key": "FFmpegMetadata", "add_chapters": bool(a["chapters"]),
                        "add_metadata": bool(a["metadata"])})
        opts["postprocessors"] = pps
        return opts

    def _get_js_engine(self):
        """İlk YouTube indirmesi: Deno'yu bir kez kur. Olmazsa (internet / disk) indirmeyi yine de dene."""
        self.log.emit(t("dl.js_installing", size=fmt.size(jsengine.SIZE)))
        try:
            jsengine.install(progress=self.set_progress, check_cancel=self.check)
        except Cancelled:
            raise
        except Exception as e:
            self.log.emit("⚠ " + t("dl.js_failed", err=str(e)[:200]))
        self._last_pct = -1
        self.set_progress(0.0)

    def _friendly(self, msg: str) -> str:
        """yt-dlp'nin İngilizce teknik hatalarından bilinenleri kullanıcının dilinde, ne yapacağını söyleyerek ver."""
        low = msg.lower()
        browser = self.adv.get("cookies", "none")
        if any(k in low for k in ("could not copy", "failed to decrypt", "cookie database", "cookies from browser",
                                  "could not find", "app-bound", "cookieloaderror")) and "cookie" in low:
            return t("dl.err_cookies", browser=browser.capitalize()) + "\n\n" + msg
        if any(k in low for k in ("sign in to confirm", "confirm your age", "login required", "--cookies",
                                  "members-only", "join this channel", "private video", "age-restricted")):
            key = "dl.err_signin_ck" if browser in DL_COOKIES[1:] else "dl.err_signin"
            return t(key, browser=browser.capitalize()) + "\n\n" + msg
        return msg

    def work(self):
        try:
            import yt_dlp
            from yt_dlp.utils import DownloadCancelled, YoutubeDLError
        except ImportError:
            raise JobError(t("dep.missing", name="yt-dlp"))
        if not self.url.startswith(("http://", "https://")):
            raise JobError(t("dl.bad_url"))
        out = output_dir()
        ff = find_ffmpeg()
        # ilk YouTube indirmesi: JS motorunu kur (geçici klasör açılmadan önce: Durdur'da artık kalmasın)
        if jsengine.is_youtube(self.url) and not jsengine.usable():
            self._get_js_engine()
        # Tek video: önce gizli geçici klasöre iner, bitince çıktı klasörüne taşınır. Böylece
        #  - aynı adda dosya varsa yt-dlp "zaten indirilmiş" deyip ESKİ dosyayı vermez (farklı aralık / kalite
        #    istendiğinde eskisi geliyordu), yenisi 'ad (2).mp4' olarak yanına gelir;
        #  - iptal/hata durumunda çıktı klasöründe yarım (.part) dosya kalmaz.
        # Oynatma listesi: doğrudan klasörüne iner; yeniden çalıştırınca inmiş olanları atlar (kaldığı yerden devam).
        tmp = None if self.playlist else self._temp_folder(out)
        opts = self._options(ff, tmp)
        self.log.emit(t("dl.fetching"))
        try:
            info = None
            for attempt in (1, 2):
                try:
                    with yt_dlp.YoutubeDL(opts) as ydl:
                        info = ydl.extract_info(self.url, download=True)
                    break
                except DownloadCancelled:
                    raise Cancelled()
                except YoutubeDLError as e:   # DownloadError + çerez okuma hataları (CookieLoadError)
                    if self._cancel:
                        raise Cancelled()
                    msg = str(e).replace("ERROR: ", "")
                    if attempt == 1 and opts.get("writesubtitles") and "subtitle" in msg.lower():
                        # altyazı inemedi (çoğunlukla site hız sınırı): videoyu bunun yüzünden kaybetme
                        self.log.emit("⚠ " + t("dl.subs_failed"))
                        if tmp:   # ilk denemeden kalan yarım altyazı dosyaları sonuca karışmasın
                            for f in tmp.rglob("*"):
                                if f.is_file():
                                    f.unlink(missing_ok=True)
                        opts = {**opts, "writesubtitles": False, "writeautomaticsub": False,
                                "postprocessors": [p for p in opts["postprocessors"] if p.get("key") not in
                                                   ("FFmpegEmbedSubtitle", "FFmpegSubtitlesConvertor")]}
                        continue
                    raise JobError(self._friendly(msg))
            if not info:
                raise JobError(t("dl.failed"))
            q = self.quality
            out_fps = float(self.adv["out_fps"] or 0)
            is_list = bool(info.get("_type") == "playlist" or info.get("entries"))
            entries = [e for e in (info.get("entries") or []) if e] if is_list else [info]
            paths = []
            for e in entries:
                for rd in e.get("requested_downloads") or []:
                    fp = Path(rd["filepath"]) if rd.get("filepath") else None
                    if fp and fp.exists():
                        if out_fps and q not in ("mp3", "wav"):
                            fp = self._refps(fp, out_fps)
                        if self.adv.get("h264") and ff and q not in ("mp3", "wav"):
                            fp = self._to_h264(fp)
                        paths.append(fp)
            if tmp:
                paths = self._collect(tmp, out, paths)
            if is_list:
                folder = out / safe_stem(info.get("title") or "Playlist")
                return t("dl.playlist_done", n=len(entries)), str(folder if self.playlist and folder.exists() else out)
            path = paths[-1] if paths else None
            res = f"{info.get('width') or '?'}x{info.get('height') or '?'}" if q not in ("mp3", "wav") else \
                (self.adv["audio_fmt"] or q).upper()
            title = (info.get("title") or "")[:60]
            if path and path.exists():
                return f"{title} · {res} · {fmt.size(path.stat().st_size)}", str(path)
            return f"{title} · {res}", str(out)
        finally:
            if tmp:
                shutil.rmtree(tmp, ignore_errors=True)

    @staticmethod
    def _temp_folder(out: Path) -> Path:
        """Çıktı klasörünün içinde (aynı diskte → taşıma anlık) gizli geçici klasör. Eski artıkları da temizler."""
        for old in out.glob(".amara_dl_*"):
            try:
                if old.is_dir() and time.time() - old.stat().st_mtime > 86400:
                    shutil.rmtree(old, ignore_errors=True)
            except OSError:
                pass
        tmp = out / f".amara_dl_{uuid.uuid4().hex[:8]}"
        tmp.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            try:
                import ctypes

                ctypes.windll.kernel32.SetFileAttributesW(str(tmp), 0x02)  # FILE_ATTRIBUTE_HIDDEN
            except Exception:  # noqa: BLE001
                pass
        return tmp

    @staticmethod
    def _collect(tmp: Path, out: Path, mains: list[Path]) -> list[Path]:
        """Geçici klasördeki bitmiş dosyaları çıktı klasörüne taşır. Aynı adda dosya varsa üzerine yazmaz,
        'ad (2).mp4' yapar; yan dosyalar (altyazı vb.: 'ad.en.srt') ana dosyayla aynı eki alır."""
        junk = (".part", ".ytdl", ".temp")
        left = {f for f in tmp.rglob("*") if f.is_file() and f.suffix.lower() not in junk}
        moved = []
        for main in mains:
            if main not in left:
                moved.append(main)
                continue
            dest = unique_path(out / main.name)
            extra = dest.stem[len(main.stem):]           # '' ya da ' (2)'
            for side in [f for f in left if f.parent == main.parent and f != main
                         and f.name.startswith(main.stem + ".")]:
                sdest = unique_path(out / (main.stem + extra + side.name[len(main.stem):]))
                shutil.move(str(side), str(sdest))
                left.discard(side)
            shutil.move(str(main), str(dest))
            left.discard(main)
            moved.append(dest)
        for f in sorted(left):
            shutil.move(str(f), str(unique_path(out / f.name)))
        return moved

    def _to_h264(self, path: Path) -> Path:
        """Kurgu programlarının açtığı biçim: H.264 (8 bit 4:2:0) görüntü + AAC ses, MP4. Zaten öyleyse dokunmaz;
        yalnız ses uygun değilse (ör. Opus) görüntü kopyalanır, sadece ses çevrilir. HDR ise normal renge eşlenir
        (kurgu programında soluk görünmesin). Altyazılar MP4'ün metin altyazısına, bölümler ve bilgiler korunur."""
        info = probe(path)
        if not info["has_video"]:
            return path
        ext = path.suffix.lower()
        v_ok = info["vcodec"] == "h264" and info.get("pix_fmt", "") in ("yuv420p", "yuvj420p", "") and not info.get("hdr")
        a_ok = info["acodec"] in ("aac", "") or not info["has_audio"]
        if v_ok and a_ok and ext in (".mp4", ".m4v", ".mov"):
            return path
        if v_ok:
            self.log.emit(t("dl.to_aac"))
            v = ["-c:v", "copy"]
        else:
            self.log.emit(t("dl.to_h264", codec=(info["vcodec"] or "?").upper()))
            enc, _ = self.pick_video_encoder("h264", "auto", (info.get("width") or 0, info.get("height") or 0))
            v = video_args(enc, 18)
            if info.get("hdr") and ffmod.has_filter("zscale"):
                v = ["-vf", "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,"
                            "zscale=t=bt709:m=bt709:r=tv,format=yuv420p"] + v
        a = ["-c:a", "copy"] if a_ok else ["-c:a", "aac", "-b:a", "192k"]
        tmp = path.with_name(path.stem + ".h264.mp4")
        args = ["-i", path, "-map", "0:v:0", "-map", "0:a?", "-map", "0:s?", *v, *a, "-c:s", "mov_text",
                "-map_metadata", "0", "-map_chapters", "0", "-movflags", "+faststart"]
        self.ffmpeg(args + [tmp], duration=info["duration"])     # çevirme ayrı aşama: çubuk (bu dosyanın payında) baştan dolar
        final = path.with_suffix(".mp4")
        path.unlink(missing_ok=True)
        os.replace(tmp, final)
        return final

    def _refps(self, path: Path, fps: float) -> Path:
        """İndirilen videoyu istenen FPS'e çevirir (ses ve altyazılar kopyalanır)."""
        info = probe(path)
        if not info["has_video"] or abs((info["fps"] or 0) - fps) < 0.01:
            return path
        self.log.emit(t("dl.refps", fps=f"{fps:g}"))
        ext = path.suffix.lower()
        tmp = path.with_name(path.stem + ".fps" + ext)
        if ext == ".webm":
            v = ["-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-row-mt", "1", "-deadline", "good",
                 "-cpu-used", "3"]
        else:
            enc, _ = self.pick_video_encoder("h264", "auto", (info.get("width") or 0, info.get("height") or 0))
            v = video_args(enc, 18)
        args = ["-i", path, "-map", "0:v:0", "-map", "0:a?", "-map", "0:s?", "-vf", f"fps={fps:g}", *v,
                "-c:a", "copy", "-c:s", "copy", "-map_metadata", "0"]
        if ext in (".mp4", ".mov", ".m4v"):
            args += ["-movflags", "+faststart"]
        self.span(0.9, 1.0)
        self.ffmpeg(args + [tmp], duration=info["duration"])
        os.replace(tmp, path)
        return path


def gpu_hint(job: Job, mode: str, encoder_name: str):
    """Otomatik/NVIDIA seçili ama CPU'ya düşüldüyse ve sebep eski sürücüyse kullanıcıya söyle."""
    if mode in ("auto", "nvenc") and encoder_name.startswith("CPU"):
        need = nvenc_driver_issue()
        if need:
            job.log.emit("⚠ " + t("enc.nvenc_old", need=need))


def utf8_subs(path: Path, work: Path) -> str:
    """Harici altyazı UTF-8 değilse (ör. Türkçe Windows-1254 .srt) UTF-8 kopyasını çalışma klasörüne yazar."""
    import locale

    raw = path.read_bytes()
    try:
        raw.decode("utf-8")
        return str(path)
    except UnicodeDecodeError:
        pass
    for enc in dict.fromkeys([locale.getpreferredencoding(False), "cp1254", "cp1252", "cp1251", "latin-1"]):
        try:
            text = raw.decode(enc)
            break
        except (UnicodeDecodeError, LookupError):
            continue
    dst = work / f"ext_utf8{path.suffix.lower() or '.srt'}"
    dst.write_text(text, encoding="utf-8")
    return str(dst)


# =========================================================================== KODLAMA MOTORU
class EncodeJob(Job):
    """Gelişmiş kodlama: tüm izleri koruyarak HandBrake tarzı seçeneklerle video üretir."""

    SUFFIX = {"h264": "_H264", "hevc": "_H265", "av1": "_AV1", "vp9": "_VP9", "prores": "_ProRes",
              "copy": "_remux"}

    def __init__(self, src, opts: dict, suffix: str | None = None, compare=False):
        super().__init__()
        self.src, self.opts, self.suffix, self.compare = Path(src), dict(opts), suffix, compare

    def work(self):
        return self._encode(self.opts, self.suffix)

    def _encode(self, opts, suffix=None, info=None):
        info = info or probe(self.src)
        if not info["has_video"]:
            raise JobError(t("enc.no_video"))
        o, notes = encode.normalize(opts, info)
        for n in notes:
            self.log.emit("ℹ " + n)
        a, s = len(encode.kept_audio(o, info)), len(encode.kept_subs(o, info))
        if info["audio_tracks"] or info["sub_tracks"]:
            self.log.emit(t("enc.tracks", a=a, at=len(info["audio_tracks"]), s=s, st=len(info["sub_tracks"])))
        out = self.out_path(self.src, suffix or self.SUFFIX.get(o["vcodec"], "_amara"), "." + o["container"])
        work = temp_dir("enc") / uuid.uuid4().hex
        work.mkdir(parents=True, exist_ok=True)
        before = self.src.stat().st_size
        try:
            if o["ext_subs"] and os.path.exists(o["ext_subs"]):
                o["ext_subs"] = utf8_subs(Path(o["ext_subs"]), work)
            crop = self._cropdetect(info) if o["crop"] == "auto" else None
            burn, fonts = self._prepare_burn(o, info, work)
            try:
                passes, label, notes2 = encode.build(self.src, out, o, info, crop, burn, fonts, "pass")
            except ValueError as e:
                raise JobError(str(e))
            for n in dict.fromkeys(notes2):
                self.log.emit("ℹ " + n)
            q = "-" if o["vcodec"] in ("copy", "prores") else (o["crf"] if o["rc"] == "crf" else
                                                               f"{encode.target_video_kbps(o, info) if o['rc'] == 'size' else o['bitrate']} kbps")
            self.log.emit(t("conv.encoder", name=label, crf=q))
            if o["vcodec"] in ("h264", "hevc"):
                gpu_hint(self, o["encoder"], label)
            for i, args in enumerate(passes):
                self.stage(i, len(passes))
                if len(passes) > 1:
                    self.log.emit(t("comp.pass", n=i + 1))
                else:
                    self.log.emit(t("job.rendering"))
                self.ffmpeg(args, duration=info["duration"], cwd=work)
        finally:
            shutil.rmtree(work, ignore_errors=True)
        if self.compare:
            after = out.stat().st_size
            saved = (1 - after / before) * 100 if before else 0
            msg = t("comp.result", before=fmt.size(before), after=fmt.size(after), pct=f"{saved:.0f}")
            if after >= before:
                msg += " · " + t("comp.not_smaller")
            return msg, str(out)
        return _result(out, t("job.took", s=self.elapsed())), str(out)

    def _cropdetect(self, info):
        dur = info["duration"]
        starts = [dur * f for f in (0.15, 0.4, 0.65, 0.85)] if dur > 40 else [0.0]
        found = Counter()
        self.log.emit(t("enc.crop_detecting"))
        for st in starts:
            lines = self.ffmpeg(["-ss", f"{st:.2f}", "-i", self.src, "-t", "3", "-map", "0:v:0",
                                 "-vf", "cropdetect=limit=24:round=2:reset=0", "-f", "null", "-"], loglevel="info")
            for line in lines[-8:]:
                m = re.search(r"crop=(\d+):(\d+):(\d+):(\d+)", line)
                if m:
                    found[m.group(0)] += 1
        if not found:
            return None
        best = found.most_common(1)[0][0]
        w, h = (int(x) for x in best[5:].split(":")[:2])
        if (w, h) == (info["width"], info["height"]) or w < 16 or h < 16:
            self.log.emit(t("enc.crop_none"))
            return None
        self.log.emit(t("enc.crop_found", size=f"{w}×{h}"))
        return best

    def _prepare_burn(self, o, info, work: Path):
        plan = encode.burn_plan(o, info)
        if not plan or plan[0] == "bitmap":
            return None, None
        fonts = None
        if plan[0] == "ext":
            ext = Path(plan[1]).suffix.lower() or ".srt"
            shutil.copyfile(plan[1], work / f"burn{ext}")
            name = f"burn{ext}"
        else:
            self.log.emit(t("enc.sub_extract"))
            self.ffmpeg(["-i", self.src, "-map", f"0:s:{plan[1]}", "-c:s", "ass", "burn.ass"], cwd=work)
            name = "burn.ass"
            if info.get("attachments"):
                (work / "fonts").mkdir(exist_ok=True)
                try:
                    self.ffmpeg(["-dump_attachment:t", "", "-i", self.src, "-map", "0:v:0", "-frames:v", "1",
                                 "-f", "null", "-"], cwd=work / "fonts")
                except JobError:
                    pass
                if any((work / "fonts").iterdir()):
                    fonts = "fonts"
        return name, fonts


# =========================================================================== DÖNÜŞTÜR
CRF_RANGE = {"h264": (14, 40, 23), "hevc": (16, 42, 26), "vp9": (15, 50, 32), "av1": (18, 55, 35)}


class ConvertJob(EncodeJob):
    CODECS = ["h264", "hevc", "prores", "vp9", "av1", "mp3", "gif"]

    def __init__(self, src, codec, enc_mode="auto", crf=23, height=0, fps=0, opts=None):
        """opts verilirse Gelişmiş mod; yoksa Klasik seçimler (tüm ses/altyazı izleri yine korunur)."""
        self.codec = codec
        self.crf, self.height, self.fps = int(crf), int(height or 0), float(fps or 0)
        if opts is None and codec in encode.VCODECS:
            opts = encode.classic(codec, enc_mode, crf, height, fps)
        super().__init__(src, opts or {})

    def work(self):
        c = self.codec if not self.opts or self.codec in ("mp3", "gif") else None
        if c is None:
            if self.opts.get("vcodec") in ("h264", "hevc") and self.opts.get("encoder") != "cpu":
                self.log.emit(t("conv.probing_gpu"))
            return self._encode(self.opts)
        info = probe(self.src)
        dur = info["duration"]
        args = ["-i", self.src]
        if c == "mp3":
            if not info["has_audio"]:
                raise JobError(t("norm.no_audio"))
            args += ["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2", "-map_metadata", "0"]
            out = self.out_path(self.src, "", ".mp3")
        else:
            chain = [f"fps={self.fps:g}" if self.fps else "fps=15",
                     f"scale=-2:{self.height}:flags=lanczos" if self.height else "scale=480:-2:flags=lanczos"]
            args += ["-filter_complex", f"[0:v]{','.join(chain)},split[a][b];[a]palettegen=stats_mode=diff[p];"
                                         f"[b][p]paletteuse=dither=bayer:bayer_scale=4", "-loop", "0"]
            out = self.out_path(self.src, "", ".gif")
        self.log.emit(t("job.rendering"))
        self.ffmpeg(args + [out], duration=dur)
        return _result(out, t("job.took", s=self.elapsed())), str(out)


# =========================================================================== SIKIŞTIR
IMG_COMPRESSIBLE = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".avif"}


class CompressJob(EncodeJob):
    MODES = ["light", "balanced", "strong", "target"]

    def __init__(self, src, mode, target_mb=10.0, enc_mode="auto", opts=None, img_opts=None):
        """opts (video) / img_opts (resim) verilirse Gelişmiş mod."""
        super().__init__(src, opts or {}, suffix="_compressed", compare=True)
        self.mode, self.target_mb, self.enc_mode = mode, float(target_mb), enc_mode
        self.advanced = opts is not None
        self.img_opts = img_opts

    def work(self):
        ext = self.src.suffix.lower()
        if ext in IMG_COMPRESSIBLE:
            before = self.src.stat().st_size
            out = self._image()
            after = out.stat().st_size
            saved = (1 - after / before) * 100 if before else 0
            msg = t("comp.result", before=fmt.size(before), after=fmt.size(after), pct=f"{saved:.0f}")
            if after >= before:
                msg += " · " + t("comp.not_smaller")
            return msg, str(out)
        if self.advanced:
            return self._encode(self.opts)
        return self._encode(self._classic_opts(), info=self._info)

    def _classic_opts(self):
        info = self._info = probe(self.src)
        dur = info["duration"]
        if dur <= 0:
            raise JobError(t("job.no_duration"))
        cont = "mkv" if self.src.suffix.lower() == ".mkv" else "mp4"  # mkv: tüm altyazı türleri korunur
        if self.mode == "target":
            total_k = self.target_mb * 8192 * 0.96
            n_audio = max(1, len(info["audio_tracks"]))
            audio_k = 128 if total_k / dur > 700 * n_audio else 64
            o = encode.make(container=cont, vcodec="h264", encoder="cpu", rc="size", target_mb=self.target_mb,
                            acodec="aac", abitrate=audio_k)
            v_k = encode.target_video_kbps(o, info)
            if v_k < 60:
                raise JobError(t("comp.too_small"))
            cap = 480 if v_k < 450 else 720 if v_k < 1200 else 1080 if v_k < 3000 else 0
            o["res"] = cap
            self.log.emit(t("comp.target_plan", mb=f"{self.target_mb:g}", kbps=v_k, a=audio_k))
            return o
        # seviyeler yalnız CRF'yi değiştirir: çözünürlük, kare hızı ve ses (128 kbps) aynı kalır. CRF zaten
        # sahneye göre bit dağıtıyor; çözünürlüğü düşürmek (eskiden Güçlü = 720p) kullanıcı istemeden netliği alıyordu
        crf = {"light": 23, "balanced": 26, "strong": 30}[self.mode]
        return encode.make(container=cont, vcodec="h264", encoder=self.enc_mode, crf=crf, res=0,
                           acodec="aac", abitrate=128)

    def _image(self) -> Path:
        from PIL import Image, ImageOps

        img = ImageOps.exif_transpose(Image.open(self.src))
        ext = self.src.suffix.lower()
        target = {".jpeg": "jpg", ".tif": "tiff", ".bmp": "png"}.get(ext, ext[1:])
        out_ext = {"jpg": ".jpg", "tiff": ".tif"}.get(target, "." + target)
        out = self.out_path(self.src, "_compressed", out_ext)
        self._outputs.append(out)
        if self.img_opts is not None:  # Gelişmiş: kullanıcının format ayarları
            o = imaging.opts(**self.img_opts)
            fmt_key = self.img_opts.get("_target")
            if fmt_key and fmt_key != target:
                target = fmt_key
                out = self.out_path(self.src, "_compressed", {"jpg": ".jpg", "tiff": ".tif"}.get(target, "." + target))
            imaging.save(img, out, target, o)
            return out
        # seviyeler (Hafif / Dengeli / Güçlü) yalnız kaliteyi değiştirir, fotoğrafın çözünürlüğü hiç düşmez
        qkey = imaging.quality_key(target)

        def save(im, q):
            o = imaging.opts(png_level=9)
            if qkey:
                o[qkey] = q
            elif target == "png" and q < 85:
                o["png_colors"] = 256 if q >= 70 else 128 if q >= 50 else 64
            imaging.save(im, out, target, o)

        if self.mode != "target":
            save(img, {"light": 85, "balanced": 72, "strong": 55}[self.mode])
            return out
        limit = self.target_mb * 1024 * 1024
        lo, hi, best = 20, 95, None
        for _ in range(7):
            self.check()
            mid = (lo + hi) // 2
            save(img, mid)
            if out.stat().st_size <= limit:
                best, lo = mid, mid + 1
            else:
                hi = mid - 1
        if best is None:
            scale = img
            for _ in range(6):
                scale = scale.resize((max(1, int(scale.width * 0.8)), max(1, int(scale.height * 0.8))),
                                     Image.Resampling.LANCZOS)
                save(scale, 40)
                if out.stat().st_size <= limit:
                    break
        else:
            save(img, best)
        return out


# =========================================================================== NORMALIZE
class NormalizeJob(Job):
    PRESETS = [-14, -16, -23]

    def __init__(self, src, lufs):
        super().__init__()
        self.src, self.lufs = Path(src), float(lufs)

    def work(self):
        info = probe(self.src)
        if not info["has_audio"]:
            raise JobError(t("norm.no_audio"))
        dur = info["duration"]
        base = f"loudnorm=I={self.lufs:g}:TP=-1.5:LRA=11"
        self.stage(0, 2)
        self.log.emit(t("norm.measuring"))
        lines = self.ffmpeg(["-i", self.src, "-map", "0:a:0", "-af", base + ":print_format=json",
                             "-f", "null", "-"], duration=dur, loglevel="info")
        text = "\n".join(lines)
        try:
            m = json.loads(text[text.rindex("{"):text.rindex("}") + 1])
            if "inf" in str(m.get("input_i")):
                raise ValueError
        except ValueError:
            raise JobError(t("norm.measure_failed"))
        self.log.emit(t("norm.measured", i=m["input_i"], tp=m["input_tp"]))
        flt = (f"{base}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:"
               f"measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true")
        sr = str(info["sample_rate"] or 48000)  # loudnorm 192 kHz'e çıkarır; orijinale geri al
        ext = self.src.suffix.lower()
        self.stage(1, 2)
        if info["has_video"] and ext in VIDEO_EXTS:
            ext = ext if ext in (".mp4", ".mkv", ".mov") else ".mkv"
            out = self.out_path(self.src, "_normalized", ext)
            args = ["-i", self.src, "-map", "0:v?", "-map", "0:a:0", "-map_metadata", "0", "-c:v", "copy",
                    "-af", flt, "-ar", sr, "-c:a", "aac", "-b:a", "192k"]
            if ext in (".mp4", ".mov"):
                args += ["-movflags", "+faststart"]
        else:
            codec = {".mp3": ["-c:a", "libmp3lame", "-q:a", "0"], ".wav": ["-c:a", "pcm_s16le"],
                     ".flac": ["-c:a", "flac"], ".m4a": ["-c:a", "aac", "-b:a", "256k"],
                     ".aac": ["-c:a", "aac", "-b:a", "256k"], ".ogg": ["-c:a", "libvorbis", "-q:a", "6"],
                     ".opus": ["-c:a", "libopus", "-b:a", "160k"]}
            if ext not in codec:
                ext = ".mp3"
            out = self.out_path(self.src, "_normalized", ext)
            args = ["-i", self.src, "-map", "0:a:0", "-map_metadata", "0", "-af", flt, "-ar", sr, *codec[ext]]
        self.log.emit(t("norm.applying"))
        self.ffmpeg(args + [out], duration=dur)
        return _result(out, f"{self.lufs:g} LUFS"), str(out)


# =========================================================================== HIZ / TERS / DÖNGÜ
AUDIO_OUT = {".mp3": ["-c:a", "libmp3lame", "-q:a", "0"], ".wav": ["-c:a", "pcm_s16le"], ".flac": ["-c:a", "flac"],
             ".m4a": ["-c:a", "aac", "-b:a", "256k"], ".aac": ["-c:a", "aac", "-b:a", "256k"],
             ".ogg": ["-c:a", "libvorbis", "-q:a", "6"], ".opus": ["-c:a", "libopus", "-b:a", "160k"]}


def atempo_chain(s: float) -> list[str]:
    """Tonu koruyarak hız: atempo tek adımda en az 0.5 alır, 0.25× = 0.5 × 0.5."""
    if abs(s - 1.0) < 1e-9:
        return []
    out = []
    while s < 0.5 - 1e-9:
        out.append("atempo=0.5")
        s /= 0.5
    if abs(s - 1.0) > 1e-9:
        out.append(f"atempo={s:.6g}")
    return out


class SpeedJob(Job):
    """Hız (0.25×-4×), yön (ileri / ters / bumerang) ve tekrar sayısı; video ya da ses dosyası.

    Ters çevirme PARÇA PARÇA yapılır: ffmpeg'in reverse süzgeci bütün kareleri belleğe alır (1 dk 1080p birkaç
    GB). Her parça kendi içinde ters çevrilip MKV'ye yazılır, parçalar ters sırayla uç uca eklenir. Parçalarda ses
    PCM: AAC her parçanın başına kısa bir sessizlik koyup eklerde boşluk bırakırdı. Bumerang ve tekrar tek son
    geçişte concat süzgeciyle birleşir; hız da orada uygulanır."""
    DIRECTIONS = ("forward", "reverse", "boomerang")
    FRAME_BUDGET = 480 * 1024 * 1024        # bir parçanın kareleri bellekte en fazla bu kadar yer tutsun
    MAX_CHUNK = 10.0

    def __init__(self, src, speed=1.0, direction="forward", loops=1, keep_pitch=True, mute=False):
        super().__init__()
        self.src = Path(src)
        self.speed = max(0.1, min(10.0, float(speed)))
        self.direction = direction if direction in self.DIRECTIONS else "forward"
        self.loops = max(1, min(20, int(loops)))
        self.keep_pitch, self.mute = bool(keep_pitch), bool(mute)

    @staticmethod
    def changes_nothing(speed, direction, loops, mute=False, has_audio=False) -> bool:
        return abs(float(speed) - 1.0) < 1e-9 and direction == "forward" and int(loops) <= 1 and not (
            mute and has_audio)

    def _suffix(self) -> str:
        s = f"_{self.speed:g}x" if abs(self.speed - 1.0) > 1e-9 else ""
        if self.direction != "forward":
            s += f"_{self.direction}"
        if self.loops > 1:
            s += f"_loop{self.loops}"
        return s or "_muted"

    def work(self):
        info = probe(self.src)
        dur = float(info["duration"] or 0)
        if dur <= 0:
            raise JobError(t("speed.no_duration"))
        is_video = bool(info["has_video"]) and self.src.suffix.lower() in VIDEO_EXTS
        if not is_video and not info["has_audio"]:
            raise JobError(t("speed.no_media"))
        has_a = bool(info["has_audio"]) and not (self.mute and is_video)
        if self.changes_nothing(self.speed, self.direction, self.loops, self.mute, info["has_audio"]):
            raise JobError(t("speed.nothing"))
        fps = float(info["fps"] or 0)
        fps = fps if 1.0 <= fps <= 240.0 else 30.0
        work = temp_dir("speed") / uuid.uuid4().hex
        work.mkdir(parents=True, exist_ok=True)
        try:
            parts = ["src"]
            rev_end = 0.0
            if self.direction != "forward":
                rev_end = 0.55
                rev = self._reverse(info, is_video, has_a, fps, work, 0.0, rev_end)
                parts = [rev] if self.direction == "reverse" else ["src", rev]
            self.span(rev_end, 1.0)
            return self._final(info, parts * self.loops, is_video, has_a, fps, work)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    # ------------------------------------------------------------------ ters çevirme
    def _reverse(self, info, is_video, has_a, fps, work: Path, a: float, b: float) -> str:
        import math

        dur = float(info["duration"])
        enc = None
        if is_video:
            w, h = max(16, int(info["width"] or 0)), max(16, int(info["height"] or 0))
            per_sec = w * h * 3 * fps                   # 10 bit 4:2:0 kare ≈ 3 bayt / piksel (güvenli taraf)
            chunk = max(1.0, min(self.MAX_CHUNK, self.FRAME_BUDGET / per_sec))
            enc, name = self.pick_video_encoder("h264", "auto", (w, h))
        else:
            chunk = 60.0
        starts = [i * chunk for i in range(max(1, math.ceil(dur / chunk - 1e-6)))]
        if len(starts) > 1 and dur - starts[-1] < 2.0 / fps:
            starts.pop()                                # son parça bir kareden kısa: öncekine katılır
        names = []
        n = len(starts)
        for i, st in enumerate(starts):
            self.check()
            last = i == n - 1
            length = (dur - st) if last else chunk
            self.span(a + (b - a) * i / n, a + (b - a) * (i + 1) / n)
            self.log.emit(t("speed.reversing", i=i + 1, n=n))
            name = f"r{i:04d}.mkv"
            args = (["-ss", f"{st:.6f}"] if st > 0 else []) + (["-t", f"{chunk:.6f}"] if not last else [])
            args += ["-i", self.src]
            if is_video:
                args += ["-map", "0:v:0", "-vf", "reverse", *video_args(enc, 16)]
            if has_a:
                args += ["-map", "0:a:0", "-af", "areverse", "-c:a", "pcm_s16le"]
            else:
                args += ["-an"]
            args += ["-sn", "-dn", "-map_metadata", "-1", name]
            self.ffmpeg(args, duration=length, cwd=work)
            names.append(name)
        (work / "list.txt").write_text("".join(f"file '{nm}'\n" for nm in reversed(names)), encoding="utf-8")
        self.ffmpeg(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "reversed.mkv"], cwd=work)
        return "reversed.mkv"

    # ------------------------------------------------------------------ son geçiş: birleştir + hız
    def _final(self, info, seq: list, is_video, has_a, fps, work: Path):
        s = self.speed
        args = []
        for p in seq:
            args += ["-i", self.src if p == "src" else p]
        m = len(seq)
        fc = []
        if m > 1:
            pads = "".join((f"[{k}:v:0]" if is_video else "") + (f"[{k}:a:0]" if has_a else "") for k in range(m))
            outs = ("[cv]" if is_video else "") + ("[ca]" if has_a else "")
            fc.append(f"{pads}concat=n={m}:v={int(is_video)}:a={int(has_a)}{outs}")
            vin, ain = "[cv]", "[ca]"
        else:
            vin, ain = "[0:v:0]", "[0:a:0]"
        if is_video:
            vf = [f"setpts=(PTS-STARTPTS)/{s:.6g}"] if abs(s - 1.0) > 1e-9 else ["setpts=PTS-STARTPTS"]
            vf.append(f"fps={min(fps, 60.0):.6g}")
            fc.append(f"{vin}{','.join(vf)}[v]")
        if has_a:
            if self.keep_pitch:
                af = atempo_chain(s)
            else:
                sr = int(info["sample_rate"] or 48000)
                af = [f"asetrate={sr * s:.0f}", f"aresample={sr}"] if abs(s - 1.0) > 1e-9 else []
            fc.append(f"{ain}{','.join(af) or 'anull'}[a]")
        args += ["-filter_complex", ";".join(fc)]
        if is_video:
            args += ["-map", "[v]"]
        if has_a:
            args += ["-map", "[a]"]
        total = float(info["duration"]) * m / s
        if is_video:
            enc, name = self.pick_video_encoder("h264", "auto", (int(info["width"] or 0), int(info["height"] or 0)))
            self.log.emit(t("conv.encoder", name=name, crf=20))
            out = self.out_path(self.src, self._suffix(), ".mp4")
            args += [*video_args(enc, 20)]
            args += ["-c:a", "aac", "-b:a", "192k"] if has_a else ["-an"]
            args += ["-sn", "-dn", "-map_metadata", "0", "-movflags", "+faststart"]
        else:
            ext = self.src.suffix.lower()
            ext = ext if ext in AUDIO_OUT else ".mp3"
            out = self.out_path(self.src, self._suffix(), ext)
            args += ["-vn", "-sn", "-map_metadata", "0", *AUDIO_OUT[ext]]
        self.log.emit(t("speed.applying"))
        self.ffmpeg(args + [out], duration=total, cwd=work)
        return _result(out, fmt.clock(total)), str(out)


# =========================================================================== GIF
def gif_filter(fps: int, width: int) -> str:
    """Videodan GIF süzgeci (tek yerde: GIF işi ve boyut tahmini aynısını kullanır)."""
    return (f"[0:v]fps={int(fps)},scale={int(width)}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];"
            f"[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle")


class GifEstimateJob(Job):
    """GIF boyut tahmini: seçimin başından kısa bir parça (en çok 1,5 sn; seçim daha kısaysa tamamı) aynı süzgeçle
    gerçekten GIF'e çevrilir, saniye başı boyut oradan çıkar. Görünmez: iş paneline / son işlere / çıktı klasörüne
    dokunmaz; geçici dosyayı siler. estimated(istek no, bayt, örneklenen sn)."""
    estimated = Signal(int, int, float)

    def __init__(self, req_id, src, start, dur, fps, width):
        super().__init__()
        self.req_id, self.src = int(req_id), Path(src)
        self.start_s, self.dur = float(start or 0), float(dur or 0)
        self.fps, self.width = int(fps), int(width)

    def work(self):
        import uuid

        from .paths import temp_dir

        sample = max(0.2, min(self.dur, 1.5))
        out = temp_dir("gifest") / f"{uuid.uuid4().hex[:10]}.gif"
        try:
            self.ffmpeg(["-ss", f"{self.start_s:.3f}", "-t", f"{sample:.3f}", "-i", self.src, "-filter_complex",
                         gif_filter(self.fps, self.width), "-loop", "0", out], duration=sample)
            size = out.stat().st_size
        finally:
            out.unlink(missing_ok=True)
        self.estimated.emit(self.req_id, int(size), float(sample))
        return "", ""


class GifJob(Job):
    """Videodan GIF; ya da fotoğraflardan: tek fotoğraf düz GIF, birkaç fotoğraf sırayla dönen GIF
    (photos verilirse; her fotoğraf per_photo sn, farklı boyutlar ilk fotoğrafın oranına ortalanır)."""

    def __init__(self, src, start, dur, fps, width, discord, photos=None, per_photo=1.0):
        super().__init__()
        self.src, self.start_s, self.dur = Path(src), float(start or 0), float(dur or 0)
        self.fps, self.width, self.discord = int(fps), int(width), bool(discord)
        self.photos = [Path(p) for p in (photos or [])]
        self.per_photo = max(0.1, float(per_photo or 1.0))

    def _photos(self):
        out = self.out_path(self.photos[0], "", ".gif")
        palette = "split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4"
        if len(self.photos) == 1:
            self.log.emit(t("gif.rendering_photo", w=self.width))
            self.ffmpeg(["-i", self.photos[0], "-filter_complex",
                         f"[0:v]scale={self.width}:-2:flags=lanczos,{palette}", "-frames:v", "1", out])
            return _result(out), str(out)
        from PIL import Image

        try:
            with Image.open(self.photos[0]) as im:
                w0, h0 = im.size
        except Exception:  # noqa: BLE001
            w0, h0 = 16, 9
        width = self.width
        total = self.per_photo * len(self.photos)
        inputs = []
        for p in self.photos:           # her fotoğraf ayrı giriş, per_photo sn (liste yöntemi farklı boyutlarda
            inputs += ["-loop", "1", "-t", f"{self.per_photo:.3f}", "-i", p]      # yalnız sonuncuyu gösteriyordu)
        for attempt in range(4):
            h = max(2, int(round(width * h0 / max(1, w0) / 2)) * 2)
            self.log.emit(t("gif.rendering_photos", n=len(self.photos), s=f"{self.per_photo:g}", w=width))
            parts = [f"[{i}:v]scale={width}:{h}:force_original_aspect_ratio=decrease:flags=lanczos,"
                     f"pad={width}:{h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=10,format=rgb24[v{i}]"
                     for i in range(len(self.photos))]
            joined = "".join(f"[v{i}]" for i in range(len(self.photos)))
            graph = ";".join(parts) + f";{joined}concat=n={len(self.photos)}:v=1:a=0,{palette}"
            self.ffmpeg([*inputs, "-filter_complex", graph, "-loop", "0", out], duration=total)
            size = out.stat().st_size
            if not self.discord or size <= DISCORD_LIMIT or attempt == 3:
                break
            width = max(160, int(width * 0.8) // 2 * 2)
            self.log.emit(t("gif.shrinking", size=fmt.size(size)))
        ok = " · " + (t("gif.discord_ok") if out.stat().st_size <= DISCORD_LIMIT else t("gif.discord_no"))
        return _result(out) + (ok if self.discord else ""), str(out)

    def work(self):
        if self.photos:
            return self._photos()
        total = probe(self.src)["duration"]
        start = max(0.0, min(self.start_s, max(0.0, total - 0.1))) if total else self.start_s
        dur = self.dur or min(15.0, (total - start) if total else 15.0)
        if total:
            dur = min(dur, total - start)
        if self.discord and dur > 20:
            dur = 20.0
            self.log.emit(t("gif.discord_cut"))
        out = self.out_path(self.src, "", ".gif")
        fps, width = self.fps, self.width
        for attempt in range(4):
            self.log.emit(t("gif.rendering", dur=f"{dur:.1f}", fps=fps, w=width))
            self.ffmpeg(["-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", self.src, "-filter_complex",
                         gif_filter(fps, width), "-loop", "0", out], duration=dur)
            size = out.stat().st_size
            if not self.discord or size <= DISCORD_LIMIT:
                break
            if attempt == 3:
                self.log.emit(t("gif.too_big", size=fmt.size(size)))
                break
            width = max(160, int(width * 0.8) // 2 * 2)
            fps = max(8, fps - 3)
            self.log.emit(t("gif.shrinking", size=fmt.size(size)))
        ok = " · " + (t("gif.discord_ok") if out.stat().st_size <= DISCORD_LIMIT else t("gif.discord_no"))
        return _result(out) + (ok if self.discord else ""), str(out)


# =========================================================================== RESİM
class ImagesJob(Job):
    TARGETS = ["png", "jpg", "webp", "avif", "bmp", "tiff", "ico", "gif", "pdf"]
    RESIZE = [None, ("pct", 75), ("pct", 50), ("pct", 25), ("max", 3840), ("max", 1920), ("max", 1280),
              ("max", 720), ("max", 512), ("custom", 0)]

    def __init__(self, paths, target, resize_idx=0, merge_pdf=False, opts=None, custom=(0, 0, True)):
        super().__init__()
        self.paths = [Path(p) for p in paths]
        self.target, self.resize_idx, self.merge_pdf = target, resize_idx, merge_pdf
        self.opts = imaging.opts(**(opts or {}))
        self.custom = custom

    def _resize(self, img):
        from PIL import Image

        spec = self.RESIZE[self.resize_idx] if 0 <= self.resize_idx < len(self.RESIZE) else None
        if not spec:
            return img
        kind, v = spec
        if kind == "pct":
            return img.resize((max(1, img.width * v // 100), max(1, img.height * v // 100)), Image.Resampling.LANCZOS)
        if kind == "custom":
            w, h, keep = self.custom
            w, h = int(w or 0), int(h or 0)
            if not w and not h:
                return img
            if keep or not (w and h):
                scale = min(w / img.width if w else 1e9, h / img.height if h else 1e9)
                w, h = max(1, round(img.width * scale)), max(1, round(img.height * scale))
            return img.resize((w, h), Image.Resampling.LANCZOS)
        if max(img.size) > v:
            img = img.copy()
            img.thumbnail((v, v), Image.Resampling.LANCZOS)
        return img

    def work(self):
        from PIL import Image, ImageOps, features

        if self.target == "avif" and not features.check("avif"):
            raise JobError(t("img.no_avif"))
        n = len(self.paths)
        folder = output_dir()
        if n > 1 and not (self.target == "pdf" and self.merge_pdf):
            folder = folder / f"Amara_Images_{time.strftime('%Y%m%d_%H%M%S')}"
            folder.mkdir(parents=True, exist_ok=True)
        if self.target == "pdf" and self.merge_pdf:
            pages = []
            for i, p in enumerate(self.paths):
                self.check()
                try:
                    pages.append(imaging.flatten(self._resize(ImageOps.exif_transpose(Image.open(p))), self.opts["bg"]))
                except Exception as e:
                    self.log.emit(t("img.skipped", name=p.name, err=e))
                self.set_progress((i + 1) / n)
            if not pages:
                raise JobError(t("img.none_ok"))
            out = unique_path(folder / f"Amara_PDF_{time.strftime('%Y%m%d_%H%M%S')}.pdf")
            pages[0].save(out, "PDF", save_all=True, append_images=pages[1:], resolution=int(self.opts["pdf_dpi"]))
            return t("img.pdf_done", n=len(pages)) + " · " + fmt.size(out.stat().st_size), str(out)
        ok = fail = 0
        last = None
        ext = {"jpg": ".jpg", "tiff": ".tif"}.get(self.target, "." + self.target)
        for i, p in enumerate(self.paths):
            self.check()
            try:
                img = self._resize(ImageOps.exif_transpose(Image.open(p)))
                out = unique_path(folder / f"{safe_stem(p.stem)}{ext}")
                imaging.save(img, out, self.target, self.opts)
                ok += 1
                last = out
            except Cancelled:
                raise
            except Exception as e:
                fail += 1
                self.log.emit(t("img.skipped", name=p.name, err=e))
            self.set_progress((i + 1) / n)
        if ok == 0:
            raise JobError(t("img.none_ok"))
        return t("img.done", ok=ok, fail=fail), str(last if n == 1 else folder)


# =========================================================================== KES
CUT_DEFAULTS = dict(method="fast", fmt="mp4", quality="high", separate=False, declick=True, fade=False, mute=False)
CUT_QUALITY = {"high": 17, "balanced": 21, "small": 26}
CUT_FORMATS = ["mp4", "mkv", "mov"]
DECLICK = 0.012     # kesim yerlerindeki 'tık' sesini önleyen çok kısa ses yumuşatma (sn)
EDGE_FADE = 0.6     # baş/son kararma süresi (sn)


class CutJob(Job):
    """keep: tutulacak (başlangıç, bitiş) aralıkları. Hızlı yöntem: kayıpsız kopya (anahtar kareye oturur);
    hassas yöntem: kare doğruluğunda yeniden kodlama (+ kesim yumuşatma, kararma, ayrı dosyalar)."""

    def __init__(self, src, keep, opts=None):
        super().__init__()
        self.src = Path(src)
        self.keep = [(float(a), float(b)) for a, b in keep]
        self.o = {**CUT_DEFAULTS, **(opts or {})}

    def _ranges(self, dur):
        out = []
        for s, e in sorted(self.keep):
            s, e = max(0.0, s), min(dur or 1e12, e)
            if out and s <= out[-1][1] + 1e-6:
                out[-1] = (out[-1][0], max(out[-1][1], e))
            elif e > s:
                out.append((s, e))
        return [(s, e) for s, e in out if e - s >= 0.05]

    def work(self):
        info = probe(self.src)
        keep = self._ranges(info["duration"])
        if not keep:
            raise JobError(t("cut.no_regions"))
        total = sum(e - s for s, e in keep)
        self.log.emit(t("cut.plan", n=len(keep), dur=fmt.clock(total, ms=True)))
        if self.o["method"] == "fast":
            outs = self._fast(keep)
        else:
            outs = self._precise(keep, info, total)
        if len(outs) == 1:
            return _result(outs[0], fmt.clock(total, ms=True)), str(outs[0])
        return t("cut.saved_parts", n=len(outs), dur=fmt.clock(total, ms=True)), str(outs[0])

    # ------------------------------------------------------------------ kayıpsız
    def _fast(self, keep):
        ext = self.src.suffix.lower() or ".mp4"
        maps = ["-map", "0:v?"] + ([] if self.o["mute"] else ["-map", "0:a?"])
        n = len(keep)
        if self.o["separate"]:
            outs = []
            for i, (s, e) in enumerate(keep):
                self.stage(i, n)
                out = self.out_path(self.src, f"_part{i + 1:02d}", ext)
                self.ffmpeg(["-ss", f"{s:.3f}", "-i", self.src, "-t", f"{e - s:.3f}", *maps, "-c", "copy",
                             "-avoid_negative_ts", "make_zero", out], duration=e - s)
                outs.append(out)
            return outs
        out = self.out_path(self.src, "_cut", ext)
        tmp = temp_dir("cut") / uuid.uuid4().hex
        tmp.mkdir(parents=True, exist_ok=True)
        try:
            parts = []
            for i, (s, e) in enumerate(keep):
                self.stage(i, n + 1)
                part = tmp / f"part_{i:03d}{ext}"
                self.ffmpeg(["-ss", f"{s:.3f}", "-i", self.src, "-t", f"{e - s:.3f}", *maps,
                             "-c", "copy", "-avoid_negative_ts", "make_zero", part], duration=e - s)
                parts.append(part)
            self.stage(n, n + 1)
            if len(parts) == 1:
                shutil.move(str(parts[0]), str(out))
            else:
                lst = tmp / "list.txt"
                lst.write_text("".join("file '" + str(p).replace("'", "'\\''") + "'\n" for p in parts), encoding="utf-8")
                self.ffmpeg(["-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", out])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        return [out]

    # ------------------------------------------------------------------ kare doğruluğunda
    def _precise(self, keep, info, total):
        o = self.o
        ext = "." + (o["fmt"] if o["fmt"] in CUT_FORMATS else "mp4")
        crf = CUT_QUALITY.get(o["quality"], 17)
        enc, name = self.pick_video_encoder("h264", "auto", (info.get("width") or 0, info.get("height") or 0))
        self.log.emit(t("conv.encoder", name=name, crf=crf))
        has_v, has_a = info["has_video"], info["has_audio"] and not o["mute"]
        if not has_v:
            raise JobError(t("cut.no_video"))
        tail = [*video_args(enc, crf)]
        if has_a:
            tail += ["-c:a", "aac", "-b:a", "192k"]
        if ext in (".mp4", ".mov"):
            tail += ["-movflags", "+faststart"]

        def fades(length, video: bool) -> str:
            f = min(EDGE_FADE, length / 4)
            if video:
                return f",fade=t=in:st=0:d={f:.3f},fade=t=out:st={length - f:.3f}:d={f:.3f}"
            return f",afade=t=in:st=0:d={f:.3f},afade=t=out:st={length - f:.3f}:d={f:.3f}"

        def declick(length) -> str:
            d = min(DECLICK, length / 4)
            return f",afade=t=in:st=0:d={d:.4f},afade=t=out:st={length - d:.4f}:d={d:.4f}"

        if o["separate"]:
            outs = []
            for i, (s, e) in enumerate(keep):
                self.stage(i, len(keep))
                ln = e - s
                out = self.out_path(self.src, f"_part{i + 1:02d}", ext)
                args = ["-ss", f"{s:.3f}", "-i", self.src, "-t", f"{ln:.3f}", "-map", "0:v:0"]
                if o["fade"]:
                    args += ["-vf", fades(ln, True)[1:]]
                if has_a:
                    args += ["-map", "0:a:0"]
                    if o["fade"]:
                        args += ["-af", fades(ln, False)[1:]]
                else:
                    args += ["-an"]
                self.ffmpeg(args + ["-sn", "-dn", *tail, out], duration=ln)
                outs.append(out)
            return outs
        out = self.out_path(self.src, "_cut", ext)
        fc, labels = [], ""
        for i, (s, e) in enumerate(keep):
            fc.append(f"[0:v:0]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{i}]")
            labels += f"[v{i}]"
            if has_a:
                dc = declick(e - s) if o["declick"] and len(keep) > 1 else ""
                fc.append(f"[0:a:0]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS{dc}[a{i}]")
                labels += f"[a{i}]"
        vout, aout = "[v]", "[a]"
        fc.append(f"{labels}concat=n={len(keep)}:v=1:a={1 if has_a else 0}[v]{'[a]' if has_a else ''}")
        if o["fade"]:
            fc.append("[v]" + fades(total, True)[1:] + "[vf]")
            vout = "[vf]"
            if has_a:
                fc.append("[a]" + fades(total, False)[1:] + "[af]")
                aout = "[af]"
        args = ["-i", self.src, "-filter_complex", ";".join(fc), "-map", vout]
        if has_a:
            args += ["-map", aout]
        self.ffmpeg(args + [*tail, out], duration=total)
        return [out]


class WaveformJob(Job):
    """Ses dalga formu + düzey zarfı (10 ms adımlarla). Ses 8 kHz tek kanala indirilip boru ile okunur;
    uzun videolarda da bellek sabit kalır. ready(tepe 0-1 [görüntü için], rms [sessizlik bulmak için])"""
    ready = Signal(object, object)
    RATE = 100

    def __init__(self, src):
        super().__init__()
        self.src = Path(src)

    def work(self):
        import numpy as np

        ff = find_ffmpeg()
        if not ff:
            raise JobError(t("ffmpeg.missing"))
        hop = 8000 // self.RATE
        self._proc = subprocess.Popen(
            [ff, "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(self.src), "-vn", "-sn", "-dn",
             "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, creationflags=NO_WINDOW)
        peaks, rms, buf = [], [], b""
        step = hop * 2
        while True:
            data = self._proc.stdout.read(step * 2000)      # ~20 sn ses
            if not data or self._cancel:
                break
            buf += data
            use = len(buf) // step * step
            if use:
                blk = np.frombuffer(buf[:use], np.int16).reshape(-1, hop).astype(np.float32) / 32768
                peaks.append(np.abs(blk).max(1))
                rms.append(np.sqrt((blk * blk).mean(1)))
                buf = buf[use:]
        self._proc.wait()
        self.check()
        if not peaks:
            return "", ""
        pk, rm = np.concatenate(peaks), np.concatenate(rms)
        scale = max(float(np.percentile(pk, 99.5)), 0.02)   # sessiz kayıtlar da okunur görünsün
        self.ready.emit(np.minimum(pk / scale, 1.0).astype(np.float32), rm)
        return "", ""


# =========================================================================== FPS ARTIR (RIFE)
INTERP_DEFAULTS = dict(engine="rife", mult=2, target_fps=0, model="rife-v4.6", sensitivity=60, tta=False,
                       uhd="auto", gpu=None, frame_fmt="png", output="mp4_h264", quality=17, cpu_quality="balanced",
                       stream=True)
INTERP_OUTPUTS = ["mp4_h264", "mp4_hevc", "mkv_h264", "mkv_hevc", "mov_h264", "mov_prores"]


def scene_threshold(sensitivity: int) -> float | None:
    """Arayüzdeki 0-100 hassasiyet → ffmpeg sahne puanı eşiği (0 = kapalı, 100 = en hassas)."""
    s = int(sensitivity or 0)
    if s <= 0:
        return None
    return round(0.5 - min(100, s) / 100 * 0.44, 3)


def track_args(info, container: str, idx: int) -> list:
    """Kaynağın (idx numaralı girdi) tüm ses + altyazı izlerini kaba uygun şekilde ekler."""
    a = []
    tracks = info.get("audio_tracks", [])
    if tracks:
        a += ["-map", f"{idx}:a"]
        if container == "mkv" or all(tr["codec"] in encode.MP4_AUDIO_OK for tr in tracks):
            a += ["-c:a", "copy"]
        else:
            a += ["-c:a", "pcm_s16le" if container == "mov" else "aac", "-b:a", "192k"]
    subs = info.get("sub_tracks", [])
    if container == "mkv":
        if subs:
            a += ["-map", f"{idx}:s", "-c:s", "copy"]
        if info.get("attachments"):
            a += ["-map", f"{idx}:t?", "-c:t", "copy"]
    else:
        text = [s for s in subs if s["text"]]
        for s in text:
            a += ["-map", f"{idx}:s:{s['index']}"]
        if text:
            a += ["-c:s", "mov_text"]
    return a + ["-map_metadata", str(idx), "-map_chapters", str(idx)]


class InterpolateJob(Job):
    def __init__(self, src, opts: dict):
        super().__init__()
        self.src = Path(src)
        self.o = {**INTERP_DEFAULTS, **(opts or {})}
        self._rife_proc = None

    def cancel(self):
        super().cancel()
        p = self._rife_proc
        if p and p.poll() is None:
            try:
                p.kill()
            except Exception:
                pass

    # ------------------------------------------------------------------ ortak
    def _rates(self, info):
        src = Fraction(info["fps_raw"]).limit_denominator(100000) if info.get("fps_raw") else \
            Fraction(info["fps"] or 30).limit_denominator(1001)
        tgt = float(self.o["target_fps"] or 0)
        if tgt > 0:
            dst = Fraction(tgt).limit_denominator(1001)
        else:
            dst = src * int(self.o["mult"])
        return src, dst

    def _codec(self, info=None):
        out = self.o["output"] if self.o["output"] in INTERP_OUTPUTS else "mp4_h264"
        cont, vc = out.split("_")
        q = int(self.o["quality"])
        if vc == "prores":
            v = ["-c:v", "prores_ks", "-profile:v", "3", "-vendor", "apl0", "-pix_fmt", "yuv422p10le"]
        else:
            size = (info.get("width") or 0, info.get("height") or 0) if info else None
            enc, name = self.pick_video_encoder("hevc" if vc == "hevc" else "h264", "auto", size, tip=True)
            self.log.emit(t("conv.encoder", name=name, crf=q))
            gpu_hint(self, "auto", name)
            v = video_args(enc, q)
        return cont, v

    def work(self):
        info = probe(self.src)
        if not info["has_video"]:
            raise JobError(t("enc.no_video"))
        src, dst = self._rates(info)
        if dst <= src:
            raise JobError(t("interp.not_higher", src=f"{float(src):.3g}", dst=f"{float(dst):.3g}"))
        self.log.emit(t("interp.plan", src=f"{float(src):.3f}".rstrip("0").rstrip("."),
                        dst=f"{float(dst):.3f}".rstrip("0").rstrip("."), x=f"{float(dst / src):.3g}"))
        exe = rife.find_rife()
        if self.o["engine"] == "rife" and exe:
            return self._rife(info, src, dst, exe)
        return self._cpu(info, dst)

    # ------------------------------------------------------------------ CPU (yedek)
    def _cpu(self, info, dst):
        self.log.emit(t("interp.engine_cpu"))
        mc = {"fast": "mi_mode=blend",
              "balanced": "mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
              "best": "mi_mode=mci:mc_mode=aobmc:me_mode=bidir:me=epzs:vsbmc=1:search_param=64"}
        mode = mc.get(self.o["cpu_quality"], mc["balanced"])
        cont, v = self._codec(info)
        out = self.out_path(self.src, f"_{float(dst):.4g}fps", "." + cont)
        args = ["-i", self.src, "-map", "0:v:0", "-vf", f"minterpolate=fps={dst}:{mode}:scd=fdiff", *v,
                *track_args(info, cont, 0)]
        if cont in ("mp4", "mov"):
            args += ["-movflags", "+faststart"]
        self.ffmpeg(args + [out], duration=info["duration"])
        return _result(out, t("job.took", s=self.elapsed())), str(out)

    # ------------------------------------------------------------------ RIFE (GPU)
    def _rife(self, info, src, dst, exe):
        o = self.o
        gpu_name = next((n for i, n in settings.get("rife_gpus") or [] if o["gpu"] in (None, i)), "")
        self.log.emit(t("interp.engine_rife", model=o["model"], gpu=gpu_name or "Vulkan"))
        ext = "jpg" if o["frame_fmt"] == "jpg" else "png"
        base = output_dir()
        work = base / f"Amara_FPS_temp_{uuid.uuid4().hex[:8]}"
        indir, outdir = work / "in", work / "out"
        dur = info["duration"] or 0
        n_est = info.get("frames") or int(dur * float(src)) or 1
        w, h = info["width"] or 1920, info["height"] or 1080
        per = w * h * 3 * (0.7 if ext == "png" else 0.12)   # PNG hızlı (az) sıkıştırmayla
        stream = bool(o.get("stream", True))
        # akış modunda üretilen kareler kodlanır kodlanmaz silinir: diskte sadece kaynak kareler + küçük bir kuyruk
        need = per * n_est * (1.25 if stream else (1 + float(dst / src)) * 1.1)
        free = shutil.disk_usage(base).free
        self.log.emit(t("interp.space", need=fmt.size(need), free=fmt.size(free)))
        if need > free:
            raise JobError(t("interp.no_space", need=fmt.size(need), free=fmt.size(free)))
        indir.mkdir(parents=True)
        outdir.mkdir(parents=True)
        try:
            # 1) kareleri çıkar + sahne geçişlerini ölç
            self.span(0.0, 0.12)
            self.log.emit(t("interp.extracting"))
            thr = scene_threshold(o["sensitivity"])
            vf = [f"fps={src.numerator}/{src.denominator}"]
            if thr is not None:
                vf.append("select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=scores.txt")
            # geçici kareler bir kez yazılıp okunuyor: PNG'yi en hızlı ayarda sıkıştır. Ölçüldü: 0 (hiç
            # sıkıştırmamak) diske 20 kat fazla yazdığı için daha YAVAŞ; 1, eski 3'ten biraz hızlı.
            fmt_args = ["-pix_fmt", "rgb24", "-compression_level", "1"] if ext == "png" else \
                ["-pix_fmt", "yuvj444p", "-q:v", "1", "-qmin", "1"]
            self.ffmpeg(["-i", self.src, "-map", "0:v:0", "-vf", ",".join(vf), "-fps_mode", "passthrough",
                         *fmt_args, f"in/%08d.{ext}"], duration=dur, cwd=work)
            frames = sorted(indir.glob(f"*.{ext}"))
            n_in = len(frames)
            if n_in < 2:
                raise JobError(t("interp.too_short"))
            cuts = self._cuts(work / "scores.txt", thr) if thr is not None else set()
            if thr is not None:
                self.log.emit(t("interp.scenes", n=len(cuts)))
            n_out = max(n_in + 1, round(n_in * dst / src))
            # 2) RIFE
            self.span(0.12, 0.88)
            uhd = o["uhd"] is True or (o["uhd"] == "auto" and min(w, h) > 1440)
            cmd = rife.args(exe, indir, outdir, n_out, o["model"], o["gpu"], bool(o["tta"]), uhd, ext)
            self.log.emit(t("interp.rife_run", n_in=n_in, n_out=n_out) + (" · UHD" if uhd else "") +
                          (" · TTA" if o["tta"] else "") + f" · -j {rife.threads(o['gpu'])}")
            if stream:
                self.span(0.12, 1.0)
                out = self._rife_stream(cmd, exe, outdir, frames, n_in, n_out, ext, cuts, info, dst)
                return _result(out, t("job.took", s=self.elapsed())), str(out)
            self._run_rife(cmd, exe, outdir, n_out, ext)
            outs = sorted(outdir.glob(f"*.{ext}"))
            if len(outs) < n_out * 0.98:
                raise JobError(t("interp.rife_short", got=len(outs), want=n_out))
            start = int(outs[0].stem) if outs[0].stem.isdigit() else 1
            # 3) sahne geçişlerinde yapay ara kare yerine gerçek kare
            if cuts:
                fixed = 0
                for i in range(n_out):
                    fx = i * n_in / n_out
                    x0 = int(fx)
                    tt = fx - x0
                    if tt > 1e-4 and (x0 + 1) in cuts:
                        pick = x0 if tt < 0.5 else min(x0 + 1, n_in - 1)
                        dst_f = outdir / f"{i + start:08d}.{ext}"
                        if dst_f.exists():
                            shutil.copyfile(frames[pick], dst_f)
                            fixed += 1
                self.log.emit(t("interp.scene_fixed", n=fixed))
            shutil.rmtree(indir, ignore_errors=True)  # yer aç
            # 4) kodla + kaynağın tüm ses/altyazı izleri
            self.span(0.88, 1.0)
            cont, v = self._codec(info)
            out = self.out_path(self.src, f"_{float(dst):.4g}fps", "." + cont)
            rate = f"{dst.numerator}/{dst.denominator}"
            color = [] if cont == "mov" else ["-vf", "scale=out_color_matrix=bt709:out_range=tv",
                                               "-colorspace", "bt709", "-color_primaries", "bt709",
                                               "-color_trc", "bt709", "-color_range", "tv"]
            args = ["-framerate", rate, "-start_number", start, "-i", f"out/%08d.{ext}", "-i", self.src,
                    "-map", "0:v:0", *color, *v, "-r", rate, *track_args(info, cont, 1)]
            if cont in ("mp4", "mov"):
                args += ["-movflags", "+faststart"]
            self.log.emit(t("job.rendering"))
            self.ffmpeg(args + [out], duration=n_out / float(dst), cwd=work)
        finally:
            for _ in range(4):   # iptalde süreçler dosyaları bir an daha tutabiliyor: birkaç kez dene
                shutil.rmtree(work, ignore_errors=True)
                if not work.exists():
                    break
                time.sleep(0.4)
        return _result(out, t("job.took", s=self.elapsed())), str(out)

    @staticmethod
    def _cuts(path: Path, thr: float) -> set[int]:
        cuts, cur = set(), None
        try:
            for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("frame:"):
                    try:
                        cur = int(line.split()[0].split(":")[1])
                    except (IndexError, ValueError):
                        cur = None
                elif "lavfi.scene_score=" in line and cur:
                    try:
                        if float(line.split("=", 1)[1]) >= thr:
                            cuts.add(cur)  # cur-1 ile cur arasında sahne değişiyor (0 tabanlı)
                    except ValueError:
                        pass
        except OSError:
            pass
        return cuts

    def _run_rife(self, cmd, exe, outdir: Path, n_out: int, ext: str):
        self.check()
        tail = deque(maxlen=12)
        p = self._rife_proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                               stdin=subprocess.DEVNULL, text=True, errors="ignore",
                                               creationflags=NO_WINDOW, cwd=str(exe.parent))

        def drain():
            for line in p.stdout:
                if line.strip():
                    tail.append(line.strip())

        th = threading.Thread(target=drain, daemon=True)
        th.start()
        t0, last_log = time.time(), 0.0
        while p.poll() is None:
            if self._cancel:
                p.kill()
                break
            time.sleep(0.5)
            try:
                done = sum(1 for e in os.scandir(outdir) if e.name.endswith(ext))
            except OSError:
                done = 0
            self.set_progress(done / n_out)
            now = time.time()
            if now - last_log > 5 and done:
                last_log = now
                speed = done / max(0.1, now - t0)
                left = (n_out - done) / max(0.01, speed)
                self.log.emit(t("interp.rife_progress", done=done, n=n_out, fps=f"{speed:.1f}", eta=fmt.clock(left)))
        rc = p.wait()
        th.join(2)
        self._rife_proc = None
        self.check()
        self._rife_result(rc, tail)

    @staticmethod
    def _rife_result(rc, tail):
        """RIFE bitti: GPU listesini kaydet, hata kodunu anlaşılır mesaja çevir."""
        gpus = rife.parse_gpus("\n".join(tail))
        if gpus and not settings.get("rife_gpus"):
            settings.set("rife_gpus", [list(g) for g in gpus])
        if rc != 0:
            detail = "\n".join(tail)
            if "flownet.param" in detail or "_wfopen" in detail:
                raise JobError(t("interp.rife_model") + "\n" + detail)
            if "vkCreateInstance" in detail or "invalid gpu" in detail.lower():
                raise JobError(t("interp.no_vulkan") + "\n" + detail)
            raise JobError(t("interp.rife_failed", code=rc) + (f"\n{detail}" if detail else ""))

    def _rife_stream(self, rife_cmd, exe, outdir: Path, frames, n_in, n_out, ext, cuts, info, dst) -> Path:
        """RIFE kare üretirken ffmpeg AYNI ANDA kodlar; kodlanan kare hemen silinir.

        Eskiden: RIFE bitene kadar bütün kareler diskte birikir, sonra kodlanırdı (10×'te yüzlerce GB,
        üstüne ayrı bir kodlama beklemesi). Şimdi: RIFE'nin yazdığı her kare sırayla ffmpeg'e borudan
        verilir ve silinir; artık gerekmeyen kaynak kareler de silinir. Toplam süre ≈ RIFE süresi,
        disk ≈ kaynak kareler + küçük bir kuyruk."""
        cont, v = self._codec(info)
        out = self.out_path(self.src, f"_{float(dst):.4g}fps", "." + cont)
        self._outputs.append(out)
        rate = f"{dst.numerator}/{dst.denominator}"
        color = [] if cont == "mov" else ["-vf", "scale=out_color_matrix=bt709:out_range=tv",
                                           "-colorspace", "bt709", "-color_primaries", "bt709",
                                           "-color_trc", "bt709", "-color_range", "tv"]
        ff = find_ffmpeg()
        if not ff:
            raise JobError(t("ffmpeg.missing"))
        enc_cmd = [ff, "-hide_banner", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", rate,
                   "-c:v", "png" if ext == "png" else "mjpeg", "-i", "-", "-i", str(self.src),
                   "-map", "0:v:0", *color, *[str(a) for a in v], "-r", rate,
                   *[str(a) for a in track_args(info, cont, 1)]]
        if cont in ("mp4", "mov"):
            enc_cmd += ["-movflags", "+faststart"]
        enc_cmd.append(str(out))
        self.check()
        rife_tail, enc_tail = deque(maxlen=12), deque(maxlen=12)
        rp = self._rife_proc = subprocess.Popen(rife_cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                                stdin=subprocess.DEVNULL, text=True, errors="ignore",
                                                creationflags=NO_WINDOW, cwd=str(exe.parent))
        ep = self._proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                           stderr=subprocess.PIPE, creationflags=NO_WINDOW)

        def drain(stream, tail, text):
            for line in stream:
                line = line if text else line.decode("utf-8", "ignore")
                if line.strip():
                    tail.append(line.strip())

        threads = [threading.Thread(target=drain, args=(rp.stdout, rife_tail, True), daemon=True),
                   threading.Thread(target=drain, args=(ep.stderr, enc_tail, False), daemon=True)]
        for th in threads:
            th.start()
        end_mark = b"IEND\xaeB`\x82" if ext == "png" else b"\xff\xd9"

        def complete(path):
            """Dosya tamamen yazıldıysa içeriği, değilse None (RIFE hâlâ yazıyor olabilir)."""
            try:
                with open(path, "rb") as f:
                    data = f.read()
            except OSError:
                return None
            return data if len(data) > 64 and data.rstrip(b"\0").endswith(end_mark) else None

        sent, fixed, in_del, start = 0, 0, 0, None
        t0, last_log, enc_dead = time.time(), 0.0, False
        try:
            while sent < n_out:
                if self._cancel:
                    raise Cancelled()
                if ep.poll() is not None:
                    enc_dead = True
                    break
                rife_done = rp.poll() is not None
                if start is None:
                    # RIFE karelere 0'dan mı 1'den mi başlıyor? Birkaç dosya birikince en küçük numaraya bak
                    try:
                        nums = [int(e.name[:8]) for e in os.scandir(outdir) if e.name[:8].isdigit()]
                    except OSError:
                        nums = []
                    if nums and (len(nums) >= min(24, n_out) or rife_done):
                        start = min(nums)
                    elif rife_done:
                        break
                    else:
                        time.sleep(0.1)
                        continue
                path = outdir / f"{sent + start:08d}.{ext}"
                data = complete(path)
                if data is None:
                    if not rife_done:
                        time.sleep(0.04)
                        continue
                    if not path.exists():
                        break                       # RIFE bitti, bu kare hiç üretilmedi
                    time.sleep(0.2)                 # son yazmalar diske insin
                    data = complete(path)
                    if data is None:
                        try:
                            data = path.read_bytes()
                        except OSError:
                            break
                fx = sent * n_in / n_out            # sahne geçişinde yapay ara kare yerine gerçek kare
                x0 = int(fx)
                if fx - x0 > 1e-4 and (x0 + 1) in cuts:
                    pick = x0 if fx - x0 < 0.5 else min(x0 + 1, n_in - 1)
                    try:
                        data = frames[pick].read_bytes()
                        fixed += 1
                    except OSError:
                        pass
                try:
                    ep.stdin.write(data)
                except (BrokenPipeError, OSError):
                    enc_dead = True
                    break
                sent += 1
                try:
                    path.unlink()
                except OSError:
                    pass
                while in_del < min(x0 - 1, n_in):   # bundan önceki kaynak kareler artık kullanılmayacak
                    try:
                        frames[in_del].unlink()
                    except OSError:
                        pass
                    in_del += 1
                self.set_progress(sent / n_out)
                now = time.time()
                if now - last_log > 5:
                    last_log = now
                    speed = sent / max(0.1, now - t0)
                    self.log.emit(t("interp.rife_progress", done=sent, n=n_out, fps=f"{speed:.1f}",
                                    eta=fmt.clock((n_out - sent) / max(0.01, speed))))
        except BaseException:
            for p in (rp, ep):
                try:
                    if p.poll() is None:
                        p.kill()
                    p.wait(timeout=5)     # dosya tutamaçları bırakılsın ki geçici klasör silinebilsin
                except Exception:  # noqa: BLE001
                    pass
            self._rife_proc = self._proc = None
            raise
        finally:
            try:
                ep.stdin.close()
            except Exception:  # noqa: BLE001
                pass
        if enc_dead:
            if rp.poll() is None:
                rp.kill()
            rp.wait()
            ep.wait()
            self._rife_proc = self._proc = None
            self.check()
            detail = "\n".join(enc_tail)
            raise JobError(t("ffmpeg.failed", code=ep.returncode) + (f"\n{detail}" if detail else ""))
        rc_r = rp.wait()
        rc_e = ep.wait()
        for th in threads:
            th.join(2)
        self._rife_proc = self._proc = None
        self.check()
        self._rife_result(rc_r, rife_tail)
        if sent < n_out * 0.98:
            raise JobError(t("interp.rife_short", got=sent, want=n_out))
        if rc_e != 0:
            detail = "\n".join(enc_tail)
            raise JobError(t("ffmpeg.failed", code=rc_e) + (f"\n{detail}" if detail else ""))
        if cuts:
            self.log.emit(t("interp.scene_fixed", n=fixed))
        return out


class RifeInstallJob(Job):
    def work(self):
        self.log.emit(t("rife.downloading", mb=rife.APPROX_MB))
        try:
            rife.install(progress=lambda f: self.set_progress(f * 0.9), check_cancel=self.check)
        except Cancelled:
            raise
        except Exception as e:  # noqa: BLE001
            raise JobError(t("rife.dl_failed", err=e))
        self.log.emit(t("rife.testing"))
        ok, gpus, detail = rife.selftest()
        settings.set("rife_gpus", [list(g) for g in gpus])
        if not ok:
            raise JobError(t("rife.test_failed") + ("\n" + detail[-600:] if detail else ""))
        names = ", ".join(n for _, n in gpus) or "Vulkan"
        return t("rife.ready", gpu=names), ""


class RifeTestJob(Job):
    """Kurulu RIFE'nin GPU listesini sessizce yeniler."""
    result = Signal(bool, list)

    def work(self):
        ok, gpus, _ = rife.selftest()
        if gpus:
            settings.set("rife_gpus", [list(g) for g in gpus])
        self.result.emit(ok, [list(g) for g in gpus])
        return "", ""


# =========================================================================== YAPAY ZEKÂ ALTYAZI (whisper.cpp)
SUB_DEFAULTS = dict(model="small", lang="auto", translate=False, length="natural", vad=True, device="auto",
                    vtt=False, txt=False, embed="none", audio_track=0, prompt="", cap=None)
SUB_LENGTHS = {"natural": 0, "short": 42, "words": 1}     # -ml: altyazı başına en fazla karakter (0 = cümle)
SUB_EMBED = ["none", "soft", "burn", "shorts"]          # shorts: kelime kelime hareketli altyazı (captions.py)
SUB_DEVICES = ["auto", "cpu"]
_RUNTIME_MISSING = {3221225781, 3221225595}   # 0xC0000135 / 0xC000007B: gerekli DLL (VC++ çalışma zamanı) yok


class WhisperInstallJob(Job):
    """Motor paketini indirir (ör. NVIDIA hızlandırma) ve açılıp açılmadığını dener."""

    def __init__(self, kind="cuda"):
        super().__init__()
        self.kind = kind

    def work(self):
        self.log.emit(t("sub.dl_engine", mb=whisper.PACKS[self.kind][1]))
        try:
            whisper.install(self.kind, progress=self.set_progress, check_cancel=self.check)
        except Cancelled:
            raise
        except Exception as e:  # noqa: BLE001
            raise JobError(t("sub.dl_failed", err=e))
        exe = whisper.engine_dir(self.kind) / whisper.EXE
        try:
            r = subprocess.run([str(exe), "--help"], capture_output=True, timeout=60, creationflags=NO_WINDOW,
                               stdin=subprocess.DEVNULL, cwd=str(exe.parent), env=whisper.run_env(exe))
            rc = r.returncode
        except Exception:  # noqa: BLE001
            rc = -1
        if rc in _RUNTIME_MISSING or rc < 0:
            whisper.remove(self.kind)
            raise JobError(t("sub.err_runtime"))
        return t("sub.cuda_ready" if self.kind == "cuda" else "sub.engine_ready"), ""


class SubtitleJob(Job):
    """Videodaki/sesteki konuşmayı altyazıya çevirir; istenirse videoya ekler ya da görüntüye gömer."""

    def __init__(self, src, opts: dict):
        super().__init__()
        self.src = Path(src)
        self.o = {**SUB_DEFAULTS, **(opts or {})}

    def _fetch(self, label, fn):
        self.log.emit(label)
        try:
            fn()
        except Cancelled:
            raise
        except Exception as e:  # noqa: BLE001
            raise JobError(t("sub.dl_failed", err=e))

    def work(self):
        o = self.o
        info = probe(self.src)
        tracks = info.get("audio_tracks") or []
        if not info.get("has_audio") and not tracks:
            raise JobError(t("sub.no_audio"))
        dur = info["duration"] or 0
        mid = o["model"] if o["model"] in whisper.MODELS else "small"
        if o["translate"] and mid in whisper.NO_TRANSLATE:
            mid = "large" if whisper.have_model("large") else "medium"
            self.log.emit("ℹ " + t("sub.translate_model", name=t(f"sub.mn.{mid}")))
        want_gpu = o["device"] != "cpu"
        need_engine = whisper.find(want_gpu) is None
        need_model = not whisper.have_model(mid)
        embed = o["embed"] if (o["embed"] in SUB_EMBED and info["has_video"]) else "none"
        # ilerleme payları: indirmeler (gerekirse) → ses hazırlama → yazıya çevirme → videoya ekleme
        p = 0.0
        if need_engine:
            self.span(p, p + 0.03)
            self._fetch(t("sub.dl_engine", mb=whisper.PACKS["cpu"][1]),
                        lambda: whisper.install("cpu", progress=self.set_progress, check_cancel=self.check))
            p += 0.03
        if need_model:
            self.span(p, p + 0.30)
            self._fetch(t("sub.dl_model", name=t(f"sub.mn.{mid}"), size=fmt.size(whisper.MODELS[mid][1])),
                        lambda: whisper.download_model(mid, progress=self.set_progress, check_cancel=self.check))
            p += 0.30
        kind, exe = whisper.find(want_gpu)
        end_whisper = 0.90 if embed in ("burn", "shorts") else 0.97 if embed == "soft" else 1.0
        words_mode = o["length"] == "words" or embed == "shorts"     # Shorts tarzı kelime zamanı ister
        root = whisper.root()
        work = root / f"work_{uuid.uuid4().hex[:8]}"
        work.mkdir(parents=True)
        try:
            # 1) ses → 16 kHz tek kanal WAV (motorun istediği biçim)
            self.span(p, p + 0.03)
            self.log.emit(t("sub.extracting"))
            track = int(o["audio_track"] or 0)
            if track >= max(1, len(tracks)):
                track = 0
            self.ffmpeg(["-i", self.src, "-map", f"0:a:{track}", "-vn", "-ac", "1", "-ar", "16000",
                         "-c:a", "pcm_s16le", work / "audio.wav"], duration=dur)
            p += 0.03
            vad = None
            if o["vad"]:
                try:
                    whisper.ensure_vad(self.check)
                    vad = f"models/{whisper.VAD[0]}"
                except Cancelled:
                    raise
                except Exception:  # noqa: BLE001
                    self.log.emit("⚠ " + t("sub.vad_skip"))
            # 2) yazıya çevir (yollar motorun klasörüne göreli: kullanıcı adında özel harf olsa da çalışsın)
            self.span(p, end_whisper)
            lang = o["lang"] if o["lang"] and o["lang"] != "auto" else "auto"

            def cmd(gpu):
                return whisper.args(exe, f"models/{whisper.MODELS[mid][0]}", f"{work.name}/audio.wav",
                                    f"{work.name}/out", lang, bool(o["translate"]),
                                    1 if embed == "shorts" else SUB_LENGTHS.get(o["length"], 0), vad, gpu,
                                    (o["prompt"] or "").strip())

            dev = "NVIDIA GPU" if (kind == "cuda" and want_gpu) else "CPU"
            self.log.emit(t("sub.running", model=t(f"sub.mn.{mid}"), device=dev))
            rc, live, detected, tail = self._run_whisper(cmd(want_gpu), root, dur)
            if rc != 0 and kind == "cuda" and want_gpu and rc not in _RUNTIME_MISSING:
                self.log.emit("⚠ " + t("sub.gpu_fallback"))      # GPU belleği / sürücü sorunu: işlemciyle dene
                rc, live, detected, tail = self._run_whisper(cmd(False), root, dur)
            if rc in _RUNTIME_MISSING:
                raise JobError(t("sub.err_runtime"))
            if rc != 0:
                raise JobError(t("sub.failed", code=rc) + ("\n" + "\n".join(tail) if tail else ""))
            srt_raw = work / "out.srt"
            entries = whisper.clean(whisper.read_srt(srt_raw) if srt_raw.exists() else live,
                                    merge_repeats=not words_mode)
            if not entries:
                raise JobError(t("sub.empty"))
            code = "en" if o["translate"] else (lang if lang != "auto" else (detected or "und"))
            if lang == "auto" and detected and not o["translate"]:
                self.log.emit(t("sub.detected", lang=detected))
            words = entries
            if embed == "shorts":                   # kaydedilen .srt kelime kelime değil, ekrandaki gruplar olsun
                from . import captions

                style = {**captions.DEFAULTS, **(o.get("cap") or {})}
                entries = captions.to_entries(
                    captions.group(captions.words_from_entries(words), style["words"], code), code)
            # 3) dosyaları kaydet
            base = output_dir() / f"{safe_stem(self.src.stem)}.{code}"
            srt = unique_path(base.with_name(base.name + ".srt"))
            srt.write_text(whisper.to_srt(entries), encoding="utf-8")
            if o["vtt"]:
                srt.with_suffix(".vtt").write_text(whisper.to_vtt(entries), encoding="utf-8")
            if o["txt"]:
                srt.with_suffix(".txt").write_text(whisper.to_txt(entries), encoding="utf-8")
            self.log.emit(t("sub.saved", name=srt.name))
            out = srt
            # 4) videoya ekle / göm
            if embed != "none":
                self.span(end_whisper, 1.0)
                out = self._embed(info, srt, words if embed == "shorts" else entries, code, embed, work, dur)
            elif o["embed"] in ("soft", "burn", "shorts"):
                self.log.emit("ℹ " + t("sub.need_video"))
        finally:
            shutil.rmtree(work, ignore_errors=True)
        return t("sub.done", n=len(entries), lang=code, took=t("job.took", s=self.elapsed())), str(out)

    def _run_whisper(self, cmd, cwd, dur):
        """→ (çıkış kodu, canlı okunan satırlar, algılanan dil, son hata satırları)"""
        self.check()
        tail = deque(maxlen=12)
        live, detected, last_log = [], None, 0.0
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                      stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace",
                                      creationflags=NO_WINDOW, bufsize=1, cwd=str(cwd), env=whisper.run_env(cmd[0]))
        for raw in self._proc.stdout:
            if self._cancel:
                self.cancel()
                break
            line = raw.strip()
            if not line:
                continue
            seg = whisper.parse_segment(line)
            if seg:
                live.append(seg)
                if dur > 0:
                    self.set_progress(seg[1] / dur)
                now = time.time()
                if now - last_log > 1.0:      # kelime kelime modda saniyede onlarca satır gelir: seyrelt
                    last_log = now
                    self.log.emit(f"{fmt.clock(seg[1])} / {fmt.clock(dur)} · {seg[2][:90]}")
                continue
            detected = whisper.parse_language(line) or detected
            tail.append(line[:300])
        rc = self._proc.wait()
        self._proc = None
        self.check()
        return rc, live, detected, list(tail)

    def _embed(self, info, srt: Path, entries, code, mode, work: Path, dur):
        src = self.src
        audio_ok = all(tr["codec"] in encode.MP4_AUDIO_OK for tr in info.get("audio_tracks") or [])
        mp4_like = src.suffix.lower() in (".mp4", ".m4v", ".mov") and audio_ok
        iso = whisper.ISO3.get(code, "und")
        if mode == "soft":
            # yeniden kodlama yok: görüntü/ses aynen kopyalanır, altyazı kapatılıp açılabilen ayrı bir iz olur
            self.log.emit(t("sub.embedding"))
            subs = info.get("sub_tracks") or []
            keep = [s for s in subs if s["text"]] if mp4_like else subs
            n = len(keep)
            ext = ".mp4" if mp4_like else ".mkv"
            out = self.out_path(src, "_subtitled", ext)
            args = ["-i", src, "-i", srt, "-map", "0:v", "-map", "0:a?"]
            for s in keep:
                args += ["-map", f"0:s:{s['index']}"]
            args += ["-map", "1:0", "-c", "copy"]
            if mp4_like:
                args += ["-c:s", "mov_text"]
            else:
                args += [f"-c:s:{n}", "srt"]
            args += [f"-metadata:s:s:{n}", f"language={iso}", f"-metadata:s:s:{n}", "title=AI",
                     f"-disposition:s:{n}", "default", "-map_metadata", "0"]
            if mp4_like:
                args += ["-movflags", "+faststart"]
            self.ffmpeg(args + [out], duration=dur)
            return out
        if mode == "shorts":
            return self._shorts(info, entries, code, work, dur, audio_ok)
        # burn: altyazı görüntünün parçası olur (her oynatıcıda görünür) → video yeniden kodlanır
        if not ffmod.has_filter("subtitles"):
            raise JobError(t("sub.no_libass"))
        self.log.emit(t("sub.burning"))
        (work / "burn.srt").write_text(whisper.to_srt(entries), encoding="utf-8")
        enc, name = self.pick_video_encoder("h264", "auto", (info.get("width") or 0, info.get("height") or 0))
        self.log.emit(t("conv.encoder", name=name, crf=20))
        ext = ".mp4" if audio_ok else ".mkv"
        out = self.out_path(src, "_subtitled", ext)
        style = "Fontsize=20,Outline=1.3,Shadow=0.6,MarginV=24"
        args = ["-i", src, "-map", "0:v:0", "-map", "0:a?", "-vf", f"subtitles=burn.srt:force_style='{style}'",
                *video_args(enc, 20), "-c:a", "copy", "-map_metadata", "0"]
        if ext == ".mp4":
            args += ["-movflags", "+faststart"]
        self.ffmpeg(args + [out], duration=dur, cwd=work)
        return out


    def _shorts(self, info, words, code, work, dur, audio_ok):
        """Kelime zamanlarından hareketli ASS altyazı üretip görüntüye gömer."""
        from . import captions
        from .paths import resource

        if not ffmod.has_filter("ass"):
            raise JobError(t("sub.no_libass"))
        self.log.emit(t("cap.burning"))
        style = {**captions.DEFAULTS, **(self.o.get("cap") or {})}
        w = int(info.get("display_w") or info.get("width") or 1080)
        h = int(info.get("display_h") or info.get("height") or 1920)
        groups = captions.group(captions.words_from_entries(words), style["words"], code)
        (work / "caps.ass").write_text(captions.build_ass(groups, style, w, h, code), encoding="utf-8")
        fdir = work / "fonts"
        fdir.mkdir(exist_ok=True)
        name = captions.font_file(style["font"])
        for folder in (resource("assets", "fonts"), resource("fonts")):
            if name and (folder / name).is_file():
                shutil.copy(folder / name, fdir / name)
                break
        enc, ename = self.pick_video_encoder("h264", "auto", (w, h))
        self.log.emit(t("conv.encoder", name=ename, crf=20))
        ext = ".mp4" if audio_ok else ".mkv"
        out = self.out_path(self.src, "_shorts", ext)
        args = ["-i", self.src, "-map", "0:v:0", "-map", "0:a?", "-vf", "ass=caps.ass:fontsdir=fonts",
                *video_args(enc, 20), "-c:a", "copy", "-map_metadata", "0"]
        if ext == ".mp4":
            args += ["-movflags", "+faststart"]
        self.ffmpeg(args + [out], duration=dur, cwd=work)
        return out


class CaptionPreviewJob(Job):
    """Shorts altyazı önizlemesi: videonun bir karesine (yoksa düz zemine) örnek cümle, seçili stille."""
    ready = Signal(str)

    def __init__(self, src, at, style: dict, lang: str, text: str):
        super().__init__()
        self.src, self.at, self.style, self.lang, self.text = (str(src) if src else ""), float(at or 0), \
            dict(style), lang, text

    def work(self):
        from . import captions
        from .paths import resource

        d = temp_dir("capprev")
        fdir = d / "fonts"
        if not fdir.is_dir():
            fdir.mkdir(exist_ok=True)
            for folder in (resource("assets", "fonts"), resource("fonts")):
                for _n, f in captions.BUNDLED_FONTS:
                    if (folder / f).is_file() and not (fdir / f).exists():
                        shutil.copy(folder / f, fdir / f)
        key = uuid.uuid5(uuid.NAMESPACE_URL, f"{self.src}|{self.at:.2f}").hex[:12]
        base = d / f"base_{key}.png"
        if not base.exists():
            if self.src:
                self.ffmpeg((["-ss", f"{self.at:.3f}"] if self.at > 0.05 else []) +
                            ["-i", self.src, "-frames:v", "1", "-vf", "scale=-2:'min(720,ih)'", base])
            else:
                self.ffmpeg(["-f", "lavfi", "-i", "gradients=s=405x720:c0=0x2b3a55:c1=0x6a4636:d=1",
                             "-frames:v", "1", base])
        bi = probe(base)
        w, h = int(bi.get("width") or 405), int(bi.get("height") or 720)
        tag = uuid.uuid4().hex[:8]
        groups = captions.sample_groups(self.text, self.style.get("words", 3), self.lang)
        (d / f"p_{tag}.ass").write_text(captions.build_ass(groups[:1], self.style, w, h, self.lang),
                                        encoding="utf-8")
        out = d / f"prev_{tag}.png"
        try:
            self.ffmpeg(["-loop", "1", "-framerate", "25", "-t", "1.2", "-i", base.name, "-vf",
                         f"ass=p_{tag}.ass:fontsdir=fonts", "-ss", "0.75", "-frames:v", "1", out.name], cwd=d)
        finally:
            (d / f"p_{tag}.ass").unlink(missing_ok=True)
        self.ready.emit(str(out))
        return "", ""


# =========================================================================== ÖNİZLEME
class ProbeJob(Job):
    info = Signal(str, dict)

    def __init__(self, path):
        super().__init__()
        self.path = str(path)

    def work(self):
        self.info.emit(self.path, probe(self.path))
        return "", ""


class FilmstripJob(Job):
    ready = Signal(list, float)

    def __init__(self, src, count=24, height=64):
        super().__init__()
        self.src, self.count, self.height = Path(src), count, height

    def work(self):
        dur = probe(self.src)["duration"]
        if dur <= 0:
            raise JobError(t("job.no_duration"))
        tmp = temp_dir("strip") / uuid.uuid4().hex
        tmp.mkdir(parents=True, exist_ok=True)
        rate = self.count / dur
        self.ffmpeg(["-i", self.src, "-vf", f"fps={rate:.6f},scale=-2:{self.height}", "-frames:v", self.count,
                     "-q:v", "6", tmp / "f_%03d.jpg"], duration=dur)
        frames = sorted(str(p) for p in tmp.glob("f_*.jpg"))
        self.ready.emit(frames, dur)
        return "", ""


class FrameGrabJob(Job):
    frame = Signal(int, str)

    def __init__(self, req_id, src, at):
        super().__init__()
        self.req_id, self.src, self.at = req_id, Path(src), float(at)

    def work(self):
        out = temp_dir("frames") / f"frame_{self.req_id % 6}.jpg"
        self.ffmpeg(["-ss", f"{self.at:.3f}", "-i", self.src, "-frames:v", "1", "-q:v", "3", out])
        self.frame.emit(self.req_id, str(out))
        return "", ""


# =========================================================================== AUTO CLICKER
SPECIAL_KEYS = {"space", "enter", "tab", "esc", "shift", "ctrl", "alt", "backspace", "delete", "up", "down",
                "left", "right", "home", "end", "page_up", "page_down"} | {f"f{i}" for i in range(1, 13)}


class ClickerJob(Job):
    count = Signal(int)

    def __init__(self, mode, button, key, cps_min, cps_max, jitter_ms, limit):
        super().__init__()
        self.mode, self.button, self.key = mode, button, (key or "").strip().lower()
        self.cps_min, self.cps_max = min(cps_min, cps_max), max(cps_min, cps_max)
        self.jitter, self.limit = jitter_ms / 1000.0, int(limit or 0)

    def work(self):
        try:
            from pynput.keyboard import Controller as KC, Key, KeyCode
            from pynput.mouse import Button, Controller as MC
        except ImportError:
            raise JobError(t("dep.missing", name="pynput"))
        if self.mode == "mouse":
            dev, target = MC(), {"left": Button.left, "right": Button.right, "middle": Button.middle}[self.button]
        else:
            dev = KC()
            if self.key in SPECIAL_KEYS:
                target = getattr(Key, self.key)
            elif len(self.key) == 1:
                target = KeyCode.from_char(self.key)
            else:
                raise JobError(t("clk.bad_key", key=self.key))
        self.log.emit(t("clk.started", lo=self.cps_min, hi=self.cps_max, j=int(self.jitter * 1000)))
        n = 0
        while not self._cancel:
            hold = random.uniform(0.012, 0.035)
            dev.press(target)
            time.sleep(hold)
            dev.release(target)
            n += 1
            if n % 2 == 0 or n < 5:
                self.count.emit(n)
            if self.limit and n >= self.limit:
                break
            delay = 1.0 / random.uniform(self.cps_min, self.cps_max) + random.gauss(0, self.jitter / 2) - hold
            end = time.perf_counter() + max(0.004, delay)
            while not self._cancel and time.perf_counter() < end:
                time.sleep(min(0.01, max(0.0, end - time.perf_counter())))
        self.count.emit(n)
        return t("clk.stopped", n=n), ""

    def run(self):  # durdurmak bu iş için normal bitiş
        self.started_at = time.time()
        try:
            msg, _ = self.work()
            self.done.emit(True, msg, "")
        except Exception as e:
            self.done.emit(False, str(e), "")


class HotkeyListener(QObject):
    """Uygulama odakta olmasa da çalışan global kısayol (varsayılan F6)."""
    pressed = Signal()

    def __init__(self, key_name="f6"):
        super().__init__()
        self.key_name = key_name.lower()
        self._listener = None

    def start(self):
        try:
            from pynput import keyboard
        except ImportError:
            return False
        target = getattr(keyboard.Key, self.key_name, None) or keyboard.KeyCode.from_char(self.key_name[:1])

        def on_press(key):
            if key == target:
                self.pressed.emit()

        self._listener = keyboard.Listener(on_press=on_press, daemon=True)
        self._listener.start()
        return True

    def stop(self):
        if self._listener:
            self._listener.stop()
            self._listener = None


# =========================================================================== FFMPEG KURULUM
class EncoderProbeJob(Job):
    """Donanım encoder testini arka planda yapar (arayüz donmasın)."""

    def work(self):
        probe_encoders()
        return "", ""


class FfmpegInstallJob(Job):
    def __init__(self, url: str = FFMPEG_ZIP_URL):
        super().__init__()
        self.url = url

    def work(self):
        dest = data_dir() / "ffmpeg"
        dest.mkdir(parents=True, exist_ok=True)
        tmp = temp_dir("dl") / "ffmpeg.zip"
        self.log.emit(t("ffi.downloading"))
        req = urllib.request.Request(self.url, headers={"User-Agent": "AmaraSuite/2.0"})
        with urllib.request.urlopen(req, timeout=30) as r, open(tmp, "wb") as f:
            total = int(r.headers.get("content-length") or 0)
            got = 0
            while chunk := r.read(256 * 1024):
                self.check()
                f.write(chunk)
                got += len(chunk)
                if total:
                    self.stage(0, 1)
                    self.set_progress(got / total * 0.95)
        self.log.emit(t("ffi.extracting"))
        found = 0
        with zipfile.ZipFile(tmp) as z:
            for name in z.namelist():
                base = name.rsplit("/", 1)[-1].lower()
                if base in ("ffmpeg.exe", "ffprobe.exe"):
                    with z.open(name) as src, open(dest / base, "wb") as out:
                        shutil.copyfileobj(src, out)
                    found += 1
        tmp.unlink(missing_ok=True)
        if found < 2:
            raise JobError(t("ffi.failed"))
        ffmod._filters_cache = None  # yeni ffmpeg: filtre/encoder listesi yeniden okunsun
        ffmod._enc_cache = None
        settings.set("encoders_cache", {})
        return t("ffi.done"), str(dest)
