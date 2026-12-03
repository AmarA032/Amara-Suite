"""Yapay zekâ araçlarının arka plan işleri: vokal ayırma ve arka plan silme (resim + video)."""
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

from PySide6.QtCore import Signal

from . import ai, fmt
from .ffmpeg import IMAGE_EXTS, NO_WINDOW, find_ffmpeg, probe
from .i18n import t
from .jobs import Cancelled, Job, JobError
from .paths import output_dir, safe_stem, temp_dir, unique_path


def _need_ai():
    if not ai.available():
        raise JobError(ai.missing_text())


class _AiJob(Job):
    """Yapay zekâ oturumları ortak tutucudan alınır (ai._Holder: aynı anda tek oturum) ve iş bitince
    —başarılı, hatalı ya da iptal— geri verilir."""
    _held = 0
    _procs = ()

    def cancel(self):
        """Çözücü de kodlayıcı da öldürülür: kodlayıcıya yazarken takılan iş parçacığı da çözülsün."""
        super().cancel()
        for p in self._procs:
            try:
                if p.poll() is None:
                    p.kill()
            except Exception:  # noqa: BLE001
                pass

    def run(self):
        self._held = 0
        try:
            super().run()
        finally:
            for _ in range(self._held):
                ai.gpu.release()
            self._held = 0

    def _acquire(self, key, factory):
        res = ai.gpu.acquire(key, factory, check=self.check,
                             waiting=lambda: self.log.emit(t("ai.waiting_gpu")),
                             preparing=lambda: self.log.emit(t("ai.preparing")))
        self._held += 1
        return res

    def _model(self, mid, use_gpu=True):
        """Model yoksa indir (ilerlemenin ilk %25'i), sonra oturumu aç."""
        if not ai.have(mid):
            m = ai.MODELS[mid]
            self.log.emit(t("ai.dl_model", size=fmt.size(m["size"])))
            self.span(0.0, 0.25)
            try:
                ai.download(mid, progress=self.set_progress, check_cancel=self.check)
            except Cancelled:
                raise
            except Exception as e:  # noqa: BLE001
                raise JobError(t("sub.dl_failed", err=e))
        sess, dev = self._acquire(("ai", mid, use_gpu), lambda: ai.session(mid, use_gpu))
        self.log.emit(t("ai.device", device=dev))
        return sess

    def _ffmpeg_proc(self, args, stdin=False, stdout=False):
        ff = find_ffmpeg()
        if not ff:
            raise JobError(t("ffmpeg.missing"))
        head = [ff, "-hide_banner", "-loglevel", "error", "-y"] + ([] if stdin else ["-nostdin"])
        return subprocess.Popen(head + [str(a) for a in args],
                                stdin=subprocess.PIPE if stdin else subprocess.DEVNULL,
                                stdout=subprocess.PIPE if stdout else subprocess.DEVNULL,
                                stderr=subprocess.PIPE, creationflags=NO_WINDOW)


def _drain_err(proc, tail):
    def run():
        for line in proc.stderr:
            s = line.decode("utf-8", "ignore").strip()
            if s:
                tail.append(s)
    th = threading.Thread(target=run, daemon=True)
    th.start()
    return th


class _EncDone(Exception):
    """Kodlayıcı başarıyla erken bitti (-shortest: ses birkaç kare kısaysa okumayı bırakır)."""


def _pipeline(job, dec, enc_p, nbytes: int, stages, etail, on_frame=None) -> int:
    """Kare boru hattı: çözücü → aşamalar → kodlayıcı; her parça kendi iş parçacığında, aralarında 3 karelik
    kuyruklar. Böylece ekran kartı bir kareyi işlerken işlemci öncekinin son işlemini yapar, ffmpeg okur/yazar.
    stages: sırayla uygulanan fonksiyonlar; ilki ham kare baytlarını alır, sonuncusu kodlayıcıya yazılacak
    baytları döndürür. Her aşama TEK iş parçacığıdır: kare sırası korunur (yumuşatma önceki kareye bakar).
    Hiçbir bekleme sonsuz değil: 0,2 sn'lik dilimlerle Durdur, aşama hataları ve kodlayıcının ölümü yoklanır
    (eskiden kodlayıcı açılamayınca iş sonsuza dek bekliyordu). on_frame(k): k. kare kodlayıcıya yazıldı.
    → yazılan kare sayısı. İptal/hata: iki süreç öldürülür, istisna yükselir; dönüşte süreçler kapanmıştır."""
    import queue

    halt = threading.Event()
    errs: list = []
    werr: list = []
    END = object()
    # büyük karede kuyruklar az kare tutsun: ara aşamalarda kare başına float veri 4K'da ~100 MB, Upscaler çıkışı
    # 1080p 4×'te ~100 MB (bellek tepe noktası). Bir kare beklemesi bile aşamaların aynı anda çalışmasına yeter.
    qn = 3 if nbytes <= 3_000_000 else 2 if nbytes <= 8_000_000 else 1
    qs = [queue.Queue(maxsize=qn) for _ in range(len(stages) + 1)]
    count = [0]

    def put(q, item) -> bool:
        while not halt.is_set():
            try:
                q.put(item, timeout=0.2)
                return True
            except queue.Full:
                pass
        return False

    def get(q):
        while not halt.is_set():
            try:
                return q.get(timeout=0.2)
            except queue.Empty:
                pass
        return END

    def reader():
        try:
            while not halt.is_set():
                raw = dec.stdout.read(nbytes)
                if len(raw) < nbytes:
                    break
                if not put(qs[0], raw):
                    return
        except (OSError, ValueError):
            pass
        put(qs[0], END)

    def stage(i, fn):
        try:
            while True:
                item = get(qs[i])
                if item is END:
                    put(qs[i + 1], END)
                    return
                if not put(qs[i + 1], fn(item)):
                    return
        except BaseException as e:  # noqa: BLE001  (Durdur dahil: ana iş parçacığı yükseltir)
            errs.append(e)
            halt.set()

    def writer():
        while True:
            item = get(qs[-1])
            if item is END:
                return
            try:
                enc_p.stdin.write(item)
            except (OSError, ValueError) as e:      # BrokenPipe dahil: kodlayıcı kapandı
                werr.append(e)
                return
            count[0] += 1
            if on_frame:
                on_frame(count[0])

    def enc_failed():
        """Kodlayıcı (ya da ona yazan iş parçacığı) öldüyse: başarıyla bittiyse _EncDone, değilse hata."""
        if not werr and enc_p.poll() is None:
            return
        try:
            rc = enc_p.wait(5)
        except subprocess.TimeoutExpired:
            rc = None
        if rc == 0:
            raise _EncDone()
        time.sleep(0.2)                                 # hata satırları okunsun
        raise JobError(t("ffmpeg.failed", code=rc) + ("\n" + "\n".join(etail) if etail else ""))

    ths = [threading.Thread(target=reader, daemon=True)]
    ths += [threading.Thread(target=stage, args=(i, fn), daemon=True) for i, fn in enumerate(stages)]
    wt = threading.Thread(target=writer, daemon=True)
    ths.append(wt)
    for th in ths:
        th.start()
    try:
        try:
            while wt.is_alive():
                job.check()
                if errs:
                    raise errs[0]
                enc_failed()
                wt.join(0.2)
            if errs:
                raise errs[0]
            job.check()             # Durdur çözücüyü öldürür → okuyucu "bitti" der: bu videonun sonu değil
            enc_failed()            # yazıcı hata verdiyse
        except _EncDone:
            dec.kill()              # kodlayıcı tamam dedi: kalan kareler gerekmiyor
        try:
            enc_p.stdin.close()
        except Exception:  # noqa: BLE001
            pass
        while True:
            try:
                enc_p.wait(0.2)
                break
            except subprocess.TimeoutExpired:
                job.check()
        try:
            dec.wait(5)
        except subprocess.TimeoutExpired:
            dec.kill()
        job.check()
        return count[0]
    except BaseException:
        halt.set()
        for p in (dec, enc_p):
            try:
                p.kill()
                p.wait(5)
            except Exception:  # noqa: BLE001
                pass
        raise
    finally:
        # Aşamalar ekran kartındaki son işi bitirip durmadan DÖNME: iş dönünce yapay zekâ oturumu bırakılır;
        # bu sırada aşama oturumu hâlâ kullanıyorsa sonraki iş (başka model) yeni oturum açar, iki DirectML oturumu
        # aynı anda yaşar ve eskisi kapanınca süreç çöker (bkz. ai._Holder). Durdur'da aşama bir parça içinde biter.
        halt.set()
        for th in ths:
            th.join(120 if th is not wt else 10)


# =========================================================================== VOKAL AYIRMA
VOC_DEFAULTS = dict(model="vocals", stems="both", fmt="wav", device="auto", karaoke=False, mode="two", best=False)
STEMS4 = ("vocals", "drums", "bass")          # sırayla ayrı geçişler; 'diğer' = karışım − üçü
VOC_FORMATS = {"wav": (".wav", ["-c:a", "pcm_s16le"]), "flac": (".flac", ["-c:a", "flac"]),
               "mp3": (".mp3", ["-c:a", "libmp3lame", "-b:a", "320k"])}


class VocalSplitJob(_AiJob):
    """Şarkıyı vokal ve enstrümantal (müzik) olarak ikiye ayırır. Videodan da çalışır."""

    def __init__(self, src, opts):
        super().__init__()
        self.src = Path(src)
        self.o = {**VOC_DEFAULTS, **(opts or {})}

    def work(self):
        _need_ai()
        o = self.o
        info = probe(self.src)
        if not info.get("has_audio"):
            raise JobError(t("sub.no_audio"))
        if o.get("mode") == "four":
            return self._four(info)
        dur = info["duration"] or 0
        mid = o["model"] if o["model"] in ("vocals", "instrumental") else "vocals"
        sess = self._model(mid, o["device"] != "cpu")
        self.span(0.25 if self._last_pct > 0 else 0.0, 0.97 if o["karaoke"] and info["has_video"] else 1.0)
        ext, codec = VOC_FORMATS.get(o["fmt"], VOC_FORMATS["wav"])
        stem = safe_stem(self.src.stem)
        want = ["vocals", "instrumental"] if o["stems"] == "both" else [o["stems"]]
        if o["karaoke"] and info["has_video"] and "instrumental" not in want:
            want.append("instrumental")
        outs = {s: unique_path(output_dir() / f"{stem} ({t('voc.file.' + s)}){ext}") for s in want}
        dec = self._ffmpeg_proc(["-i", self.src, "-map", "0:a:0", "-vn", "-ac", "2", "-ar", ai.SR, "-f", "f32le",
                                 "-acodec", "pcm_f32le", "pipe:1"], stdout=True)
        self._proc = dec
        encs, tails = {}, {}
        for s, path in outs.items():
            encs[s] = self._ffmpeg_proc(["-f", "f32le", "-ar", ai.SR, "-ac", 2, "-i", "pipe:0", *codec, path], stdin=True)
            tails[s] = deque(maxlen=8)
            _drain_err(encs[s], tails[s])
            self._outputs.append(path)
        dtail = deque(maxlen=8)
        _drain_err(dec, dtail)
        import numpy as np

        stream = ai.MdxStream(mid, sess, denoise=bool(o.get("best")))
        total = max(1, int(dur * ai.SR))
        block_bytes = stream.gen * 2 * 4
        done, t0, last = 0, time.time(), 0.0
        self.log.emit(t("voc.running"))

        def write(pairs):
            for prim, sec in pairs:
                parts = {"vocals": prim if mid == "vocals" else sec,
                         "instrumental": sec if mid == "vocals" else prim}
                for s, p in encs.items():
                    p.stdin.write(np.ascontiguousarray(parts[s].T).astype("<f4").tobytes())

        try:
            while True:
                if self._cancel:
                    raise Cancelled()
                raw = dec.stdout.read(block_bytes)
                if not raw:
                    break
                usable = len(raw) - len(raw) % 8
                block = np.frombuffer(raw[:usable], "<f4").reshape(-1, 2).T
                write(stream.feed(block))
                done += block.shape[1]
                self.set_progress(min(1.0, done / total))
                now = time.time()
                if now - last > 4 and done:
                    last = now
                    speed = done / ai.SR / max(0.1, now - t0)
                    self.log.emit(t("voc.progress", pos=fmt.clock(done / ai.SR), total=fmt.clock(dur),
                                    x=f"{speed:.1f}"))
            write(stream.flush())
        except BaseException:
            for p in [dec, *encs.values()]:
                try:
                    p.kill()
                    p.wait(5)
                except Exception:  # noqa: BLE001
                    pass
            self._proc = None
            raise
        finally:
            for p in encs.values():
                try:
                    p.stdin.close()
                except Exception:  # noqa: BLE001
                    pass
        dec.wait()
        self._proc = None
        for s, p in encs.items():
            if p.wait() != 0:
                raise JobError(t("ffmpeg.failed", code=p.returncode) + "\n" + "\n".join(tails[s]))
        result = outs.get("vocals") or outs.get("instrumental")
        if o["karaoke"] and info["has_video"]:
            self.span(0.97, 1.0)
            self.log.emit(t("voc.karaoke_making"))
            vid = self.out_path(self.src, f" ({t('voc.file.karaoke')})", ".mp4" if
                                self.src.suffix.lower() in (".mp4", ".mov", ".m4v") else ".mkv")
            self.ffmpeg(["-i", self.src, "-i", outs["instrumental"], "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy",
                         "-c:a", "aac", "-b:a", "256k", "-shortest", vid], duration=dur)
            if o["stems"] == "vocals":
                outs["instrumental"].unlink(missing_ok=True)
            result = vid
        names = ", ".join(p.name for p in outs.values() if p.exists())
        return t("voc.done", files=names, took=t("job.took", s=self.elapsed())), str(result)

    # ------------------------------------------------------------------ 4 parça
    def _release_model(self):
        if self._held:
            ai.gpu.release()
            self._held -= 1

    def _decoder(self):
        return self._ffmpeg_proc(["-i", self.src, "-map", "0:a:0", "-vn", "-ac", "2", "-ar", ai.SR, "-f", "f32le",
                                  "-acodec", "pcm_f32le", "pipe:1"], stdout=True)

    def _stream(self, stream, total, sink):
        """Sesi baştan çöz, modele akıt; hazır olan parçaları sink(birincil, ikincil)'e ver."""
        import numpy as np

        dec = self._decoder()
        self._proc = dec
        _drain_err(dec, deque(maxlen=8))
        block_bytes = stream.gen * 2 * 4
        done, t0, last = 0, time.time(), 0.0
        try:
            while True:
                if self._cancel:
                    raise Cancelled()
                raw = dec.stdout.read(block_bytes)
                if not raw:
                    break
                usable = len(raw) - len(raw) % 8
                block = np.frombuffer(raw[:usable], "<f4").reshape(-1, 2).T
                for prim, sec in stream.feed(block):
                    sink(prim, sec)
                done += block.shape[1]
                self.set_progress(min(1.0, done / total))
                now = time.time()
                if now - last > 4 and done:
                    last = now
                    speed = done / ai.SR / max(0.1, now - t0)
                    self.log.emit(t("voc.progress", pos=fmt.clock(done / ai.SR), total=fmt.clock(total / ai.SR),
                                    x=f"{speed:.1f}"))
            self.check()
            for prim, sec in stream.flush():
                sink(prim, sec)
        except BaseException:
            try:
                dec.kill()
                dec.wait(5)
            except Exception:  # noqa: BLE001
                pass
            self._proc = None
            raise
        dec.wait()
        self._proc = None

    def _four(self, info):
        """Vokal (Kim_Vocal_2) + davul + bas (KUIELab MDX-Net) sırayla, her biri ayrı geçişte (DirectML'de aynı anda
        tek oturum açılabilir); geçici ham dosyalara yazılır. 'Diğer' = karışım − üçü: dört parça toplanınca orijinal
        birebir geri gelir."""
        import shutil
        import uuid

        import numpy as np

        o = self.o
        dur = info["duration"] or 0
        total = max(1, int(dur * ai.SR))
        ext, codec = VOC_FORMATS.get(o["fmt"], VOC_FORMATS["wav"])
        stem = safe_stem(self.src.stem)
        gpu = o["device"] != "cpu"
        work = temp_dir("voc4") / uuid.uuid4().hex[:8]
        work.mkdir(parents=True, exist_ok=True)
        try:
            for i, mid in enumerate(STEMS4):
                self._release_model()               # önceki model bırakılsın (aynı anda tek oturum)
                sess = self._model(mid, gpu)
                self.span(0.25 + 0.6 * i / len(STEMS4), 0.25 + 0.6 * (i + 1) / len(STEMS4))
                self.log.emit(t("voc.pass", name=t("voc.file." + mid), i=i + 1, n=len(STEMS4)))
                with open(work / f"{mid}.f32", "wb") as fh:
                    self._stream(ai.MdxStream(mid, sess, denoise=bool(o.get("best"))), total,
                                 lambda prim, _sec, fh=fh: fh.write(np.ascontiguousarray(prim.T).astype("<f4").tobytes()))
            self._release_model()
            self.span(0.85, 1.0)
            self.log.emit(t("voc.mixing"))
            outs = {s: unique_path(output_dir() / f"{stem} ({t('voc.file.' + s)}){ext}") for s in (*STEMS4, "other")}
            encs, tails = {}, {}
            for s, path in outs.items():
                encs[s] = self._ffmpeg_proc(["-f", "f32le", "-ar", ai.SR, "-ac", 2, "-i", "pipe:0", *codec, path],
                                            stdin=True)
                tails[s] = deque(maxlen=8)
                _drain_err(encs[s], tails[s])
                self._outputs.append(path)
            dec = self._decoder()
            self._proc = dec
            _drain_err(dec, deque(maxlen=8))
            files = {m: open(work / f"{m}.f32", "rb") for m in STEMS4}
            done = 0
            try:
                while True:
                    self.check()
                    raw = dec.stdout.read(65536 * 8)
                    if not raw:
                        break
                    usable = len(raw) - len(raw) % 8
                    mix = np.frombuffer(raw[:usable], "<f4").reshape(-1, 2)
                    n = mix.shape[0]
                    parts, rest = {}, mix.copy()
                    for m in STEMS4:
                        a = np.frombuffer(files[m].read(n * 8), "<f4").reshape(-1, 2)
                        if a.shape[0] < n:
                            a = np.concatenate([a, np.zeros((n - a.shape[0], 2), "<f4")])
                        parts[m] = a
                        rest -= a
                    parts["other"] = rest
                    for s, p in encs.items():
                        p.stdin.write(np.ascontiguousarray(parts[s]).astype("<f4").tobytes())
                    done += n
                    self.set_progress(min(1.0, done / total))
            except BaseException:
                for p in [dec, *encs.values()]:
                    try:
                        p.kill()
                        p.wait(5)
                    except Exception:  # noqa: BLE001
                        pass
                self._proc = None
                raise
            finally:
                for p in encs.values():
                    try:
                        p.stdin.close()
                    except Exception:  # noqa: BLE001
                        pass
                for f in files.values():
                    f.close()
            dec.wait()
            self._proc = None
            for s, p in encs.items():
                if p.wait() != 0:
                    raise JobError(t("ffmpeg.failed", code=p.returncode) + "\n" + "\n".join(tails[s]))
            names = ", ".join(p.name for p in outs.values() if p.exists())
            return t("voc.done", files=names, took=t("job.took", s=self.elapsed())), str(outs["vocals"])
        finally:
            shutil.rmtree(work, ignore_errors=True)


# =========================================================================== ARKA PLAN SİLME
BG_DEFAULTS = dict(method="ai", model="silueta", vmodel="rvm", key="#00ff00", similarity=30, blend=10,
                   bg="transparent", bg_color="#ffffff", bg_image="", vformat="mov", device="auto")
KEYS = {"green": "#00ff00", "blue": "#0047ff"}
PHOTO_MODELS = ("silueta", "isnet", "birefnet")      # hızlı / en iyi ayrıntı / en yüksek ayrıntı (yavaş, işlemci)


def _hex(c):
    c = (c or "#000000").lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4)) if len(c) == 6 else (0, 0, 0)


class _Remover:
    """Bir kareden alfa çıkarır ve istenen arka planla birleştirir (resim ve video için ortak)."""

    def __init__(self, job, o, w, h, video):
        import numpy as np

        self.np, self.o, self.w, self.h = np, o, w, h
        self.key = _hex(KEYS.get(o["method"], o["key"]))
        self.sess = self.matter = self.rvm = None
        if o["bg"] == "image" and not o["bg_image"]:     # önizlemede de: resim seçilmeden 'Resim' arka planı
            raise JobError(t("bg.need_image"))
        if o["method"] == "ai":
            if video:
                mid = o.get("vmodel") if o.get("vmodel") in ai.VIDEO_MODELS else "rvm"
            else:
                mid = o["model"] if o["model"] in PHOTO_MODELS else "silueta"
            self.sess = job._model(mid, o["device"] != "cpu" and not ai.MODELS[mid].get("cpu_only"))
            self.mid = mid
            if video:
                if mid == "rvm":
                    self.rvm = ai.RvmMatte(self.sess, job.check)
                else:
                    self.matter = ai.VideoMatte(self.sess, mid, job.check)
        self.bg = None
        if o["bg"] == "image":
            from PIL import Image, ImageOps

            try:
                im = Image.open(o["bg_image"]).convert("RGB")
                self.bg = np.asarray(ImageOps.fit(im, (w, h), Image.Resampling.LANCZOS), np.float32)
            except Exception:  # noqa: BLE001
                raise JobError(t("bg.bad_image"))
        elif o["bg"] == "color":
            self.bg = np.empty((h, w, 3), np.float32)
            self.bg[:] = _hex(o["bg_color"])

    @property
    def transparent(self):
        return self.o["bg"] == "transparent"

    def __call__(self, rgb):
        """rgb [H,W,3] uint8 → transparent ise RGBA, değilse RGB (uint8)"""
        return self.finish(rgb, self.alpha(rgb))

    def alpha(self, rgb):
        """1. aşama (videoda ekran kartı): ham maske. RVM doğrudan (alfa, temiz ön plan) döndürür."""
        np = self.np
        if self.o["method"] != "ai":
            return ai.chroma_alpha(rgb, self.key, self.o["similarity"] / 100.0, self.o["blend"] / 100.0)
        if self.rvm is not None:
            return self.rvm.step(rgb)
        if self.matter is not None:
            return self.matter.raw(rgb)
        from PIL import Image

        mask = ai.image_mask(Image.fromarray(rgb), self.mid, self.sess)
        return (np.asarray(mask, np.float32) / 255.0)[..., None]

    def finish(self, rgb, alpha):
        """2. aşama (işlemci): yumuşatma, kenar rengi, yeni arka planla birleştirme."""
        return self.compose(rgb, *self.refine(rgb, alpha))

    def refine(self, rgb, alpha):
        """Yumuşatma + kenar rengi → (alfa, ön plan). Videoda kareler sırayla verilmeli (yumuşatma)."""
        np = self.np
        if self.o["method"] == "ai":
            if isinstance(alpha, tuple):              # RVM: zaten temporal tutarlı alfa + renk temizli ön plan
                return alpha
            if self.matter is not None:
                alpha = self.matter.smooth(rgb, alpha)
            fg = ai.decontaminate(rgb, alpha)         # kenarda eski arka plan rengi kalmasın (saçak)
        else:
            fg = ai.despill(rgb, alpha, self.key).astype(np.float32)
        return alpha, fg

    def compose(self, rgb, alpha, fg):
        """Saydam çıktı ya da yeni arka planla birleştirme → uint8."""
        np = self.np
        if self.transparent:
            a = (alpha * 255.0).clip(0, 255).astype(np.uint8)
            return np.concatenate([fg.clip(0, 255).astype(np.uint8), a], -1)
        if self.o["bg"] == "blur":
            from PIL import Image, ImageFilter

            small = Image.fromarray(rgb).resize((max(1, self.w // 8), max(1, self.h // 8)), Image.Resampling.BILINEAR)
            small = small.filter(ImageFilter.GaussianBlur(4))
            bg = np.asarray(small.resize((self.w, self.h), Image.Resampling.BILINEAR), np.float32)
        else:
            bg = self.bg
        out = fg * alpha + bg * (1.0 - alpha)
        return out.clip(0, 255).astype(np.uint8)


class BgRemoveJob(_AiJob):
    """Resimlerin ve videoların arka planını yapay zekâyla ya da yeşil/mavi perde (renk anahtarı) ile siler."""

    def __init__(self, files, opts, preview: bool = False):
        super().__init__()
        self.files = [Path(f) for f in files]
        self.o = {**BG_DEFAULTS, **(opts or {})}
        self.preview = preview

    preview_ready = Signal(str)
    preview_both = Signal(str, str)         # (önce, sonra): karşılaştırmalı önizleme

    def work(self):
        if self.o["method"] == "ai":
            _need_ai()
        else:
            try:
                import numpy  # noqa: F401
            except Exception:  # noqa: BLE001
                raise JobError(ai.missing_text())
        if self.preview:
            return self._preview()
        outs = []
        n = len(self.files)
        for i, f in enumerate(self.files):
            self.check()
            self.stage(i, n)
            self.log.emit(f"[{i + 1}/{n}] {f.name}")
            if f.suffix.lower() in IMAGE_EXTS:
                outs.append(self._image(f))
            else:
                outs.append(self._video(f))
        last = outs[-1] if outs else output_dir()
        return t("bg.done", n=len(outs), took=t("job.took", s=self.elapsed())), str(last)

    # ------------------------------------------------------------------ resim
    def _image(self, f: Path, preview=False):
        import numpy as np
        from PIL import Image, ImageOps

        try:
            im = ImageOps.exif_transpose(Image.open(f)).convert("RGB")
        except Exception:  # noqa: BLE001
            raise JobError(t("img.read_fail", name=f.name))
        if preview:
            im.thumbnail((720, 720), Image.Resampling.LANCZOS)
        rem = _Remover(self, self.o, im.width, im.height, video=False)
        res = rem(np.asarray(im))
        if preview:
            return Image.fromarray(res, "RGBA" if rem.transparent else "RGB")
        ext = ".png" if rem.transparent else ".jpg"
        out = unique_path(output_dir() / f"{safe_stem(f.stem)}_nobg{ext}")
        img = Image.fromarray(res, "RGBA" if rem.transparent else "RGB")
        img.save(out, quality=95) if ext == ".jpg" else img.save(out, optimize=False)
        return out

    # ------------------------------------------------------------------ video
    def _video(self, f: Path):
        import numpy as np

        info = probe(f)
        if not info["has_video"]:
            raise JobError(t("enc.no_video"))
        w, h = info["width"] or 0, info["height"] or 0
        w2, h2 = w - w % 2, h - h % 2
        dur = info["duration"] or 0
        fps = info.get("fps_raw") or str(info["fps"] or 30)
        rem = _Remover(self, self.o, w2, h2, video=True)
        if rem.transparent and self.o["vformat"] == "webm":
            ext, venc = ".webm", ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "28",
                                  "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", "-auto-alt-ref", "0"]
            aenc = ["-c:a", "libopus", "-b:a", "160k"]
        elif rem.transparent:
            ext, venc = ".mov", ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le",
                                 "-vendor", "apl0"]
            aenc = ["-c:a", "pcm_s16le"]
        else:
            from .workers import video_args

            enc, _name = self.pick_video_encoder("h264", "auto", (w2, h2))   # ör. NVENC H.264 4096 px üstü
            ext, venc = ".mp4", [*video_args(enc, 18)]
            aenc = ["-c:a", "aac", "-b:a", "192k"]
        out = unique_path(output_dir() / f"{safe_stem(f.stem)}_nobg{ext}")
        self._outputs.append(out)
        pix_in = "rgba" if rem.transparent else "rgb24"
        dec = self._ffmpeg_proc(["-i", f, "-map", "0:v:0", "-vf", f"crop={w2}:{h2}:0:0", "-f", "rawvideo",
                                 "-pix_fmt", "rgb24", "pipe:1"], stdout=True)
        enc_p = self._ffmpeg_proc(["-f", "rawvideo", "-pix_fmt", pix_in, "-s", f"{w2}x{h2}", "-framerate", fps,
                                   "-i", "pipe:0", "-i", f, "-map", "0:v:0", "-map", "1:a:0?", *venc, *aenc,
                                   "-shortest", out], stdin=True)
        dtail, etail = deque(maxlen=8), deque(maxlen=8)
        _drain_err(dec, dtail)
        _drain_err(enc_p, etail)
        self._proc = dec
        self._procs = (dec, enc_p)      # Durdur ikisini de öldürür (bkz. _AiJob.cancel)
        size = w2 * h2 * 3
        n_est = max(1, int(dur * (info["fps"] or 30)))
        t0, last = time.time(), [0.0]

        def stage_mask(raw):            # ekran kartı: ham maske
            frame = np.frombuffer(raw, np.uint8).reshape(h2, w2, 3)
            return frame, rem.alpha(frame)

        def stage_refine(item):         # işlemci 1: yumuşatma + kenar rengi (ekran kartıyla aynı anda)
            frame, a = item
            return (frame, *rem.refine(frame, a))

        def stage_compose(item):        # işlemci 2: birleştirme (ayrı çekirdekte)
            return rem.compose(*item).tobytes()

        def written(k):
            self.set_progress(min(1.0, k / n_est))
            now = time.time()
            if now - last[0] > 4:
                last[0] = now
                self.log.emit(t("bg.progress", n=k, total=n_est, fps=f"{k / max(0.1, now - t0):.1f}"))
        try:
            k = _pipeline(self, dec, enc_p, size, [stage_mask, stage_refine, stage_compose], etail, written)
        finally:
            self._proc = None
            self._procs = ()
        rc = enc_p.returncode
        if rc != 0 or k == 0:
            raise JobError(t("ffmpeg.failed", code=rc) + "\n" + "\n".join(list(etail) + list(dtail)))
        return out

    # ------------------------------------------------------------------ önizleme
    def _preview(self):
        """İlk dosyanın tek karesini işle (videoda 1. saniye) → geçici PNG; ayarları denemek için."""
        import numpy as np
        from PIL import Image

        from .paths import temp_dir

        f = self.files[0]
        before = ""
        if f.suffix.lower() in IMAGE_EXTS:
            img = self._image(f, preview=True)
            from PIL import ImageOps

            bpath = temp_dir("bgprev") / f"before_{int(time.time() * 1000) % 100000}.png"
            ImageOps.exif_transpose(Image.open(f)).convert("RGB").save(bpath)
            before = str(bpath)
        else:
            info = probe(f)
            tmp = temp_dir("bgprev") / "frame.png"
            self.ffmpeg(["-ss", "1" if (info["duration"] or 0) > 2 else "0", "-i", f, "-frames:v", "1",
                         "-vf", "scale='min(720,iw)':-2", tmp])
            im = Image.open(tmp).convert("RGB")
            # videoda seçilen video modeli kullanılır (kişiler: MODNet, her konu: IS-Net); tek kare yeterli
            rem = _Remover(self, self.o, im.width - im.width % 2, im.height - im.height % 2, video=True)
            res = rem(np.asarray(im)[:rem.h, :rem.w])
            img = Image.fromarray(res, "RGBA" if rem.transparent else "RGB")
            before = str(tmp)
        path = temp_dir("bgprev") / f"preview_{int(time.time() * 1000) % 100000}.png"
        img.save(path)
        self.preview_ready.emit(str(path))
        self.preview_both.emit(before, str(path))
        return "", ""


# =========================================================================== AI UPSCALER
UP_DEFAULTS = dict(preset="natural", scale="2x", denoise=None, grain=None, model="auto", device="auto",
                   img_fmt="same", vcodec="h264", speed="quality")


def fast_video(o: dict, factor: float) -> bool:
    """Hızlı video: hedef ≤2× ise model yarı boyutlu kareyle çalışır (4 kat az iş; kaynağın en ince ayrıntısı
    biraz kaybolur). Daha büyük hedeflerde hızlı mod bir şey kazandırmaz, kullanılmaz."""
    return o.get("speed") == "fast" and factor <= 2.01
UP_IMG_FORMATS = {"png": ".png", "jpg": ".jpg", "webp": ".webp"}
MAX_IMG_PIXELS = 80_000_000       # 4× sonrası (ör. 4000×3000 → 16000×12000 olmaz: bellek)


def up_choice(o: dict, is_video: bool) -> tuple[str, float, int]:
    """Hazır ayar + gelişmiş ayarlar → (model, gürültü giderme, gren)."""
    from . import upscale

    p = upscale.PRESETS.get(o["preset"], upscale.PRESETS["natural"])
    model = o["model"] if o["model"] in upscale.MODELS else (p["video"] if is_video else p["image"])
    denoise = p["denoise"] if o["denoise"] is None else float(o["denoise"])
    grain = p["grain"] if o["grain"] is None else int(o["grain"])
    return model, denoise, grain


class UpscaleJob(_AiJob):
    """Resim ve videoları Real-ESRGAN ile büyütür. preview verilirse tek kareyi (tümünü; çok büyükse ortasındaki
    1920×1080'i) işler: önce preview_before(kaynak PNG), işlerken preview_partial(dizi, oran), sonunda
    preview_ready(önce, sonra PNG)."""
    preview_ready = Signal(str, str)
    preview_before = Signal(str)
    preview_partial = Signal(object, float)
    PREVIEW_MAX = (1920, 1080)

    def __init__(self, files, opts, preview: dict | None = None):
        super().__init__()
        self.files = [Path(f) for f in files]
        self.o = {**UP_DEFAULTS, **(opts or {})}
        self.preview = preview

    # ------------------------------------------------------------------ ortak
    def _engine(self, model, denoise, down=1):
        from . import upscale

        need = [m for m in upscale.needed_models(model, denoise) if not ai.have(m)]
        if need:
            total = sum(ai.MODELS[m]["size"] for m in need)
            self.log.emit(t("ai.dl_model", size=fmt.size(total)))
            done = 0
            for m in need:
                size = ai.MODELS[m]["size"]
                self.span(0.2 * done / total, 0.2 * (done + size) / total)
                try:
                    ai.download(m, progress=self.set_progress, check_cancel=self.check)
                except Cancelled:
                    raise
                except Exception as e:  # noqa: BLE001
                    raise JobError(t("sub.dl_failed", err=e))
                done += size
        gpu = self.o["device"] != "cpu"
        sess, dev = self._acquire(("up", model, round(denoise, 2), gpu, down),
                                  lambda: upscale.create_session(model, denoise, gpu, down))
        self.log.emit(t("ai.device", device=dev))
        return upscale.Upscaler(sess, model, down)

    def _post(self, img, grain):
        """Hazır ayarın renk/gren süzgeci (ffmpeg); süzgeç yoksa olduğu gibi döner."""
        import numpy as np
        from PIL import Image

        from . import upscale

        flt = upscale.post_filter(self.o["preset"], grain)
        if not flt:
            return img
        w, h = img.size
        p = self._ffmpeg_proc(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-i", "pipe:0", "-vf", flt,
                               "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], stdin=True,
                              stdout=True)
        out, _err = p.communicate(img.convert("RGB").tobytes())
        if p.returncode != 0 or len(out) != w * h * 3:
            return img
        res = Image.fromarray(np.frombuffer(out, np.uint8).reshape(h, w, 3))
        if img.mode == "RGBA":
            res.putalpha(img.getchannel("A"))
        return res

    def work(self):
        _need_ai()
        if self.preview:
            return self._preview()
        outs = []
        n = len(self.files)
        for i, f in enumerate(self.files):
            self.check()
            self.stage(i, n)
            self.log.emit(t("up.file", i=i + 1, n=n, name=f.name))
            outs.append(self._image(f) if f.suffix.lower() in IMAGE_EXTS else self._video(f))
        msg = t("job.saved", name=outs[0].name, size=fmt.size(outs[0].stat().st_size)) if n == 1 \
            else t("img.done", ok=len(outs), fail=0)
        return msg, str(outs[0])

    # ------------------------------------------------------------------ resim
    def _image(self, f: Path):
        import numpy as np
        from PIL import Image, ImageOps

        from . import upscale

        model, denoise, grain = up_choice(self.o, False)
        im = ImageOps.exif_transpose(Image.open(f))
        alpha = im.getchannel("A") if im.mode in ("RGBA", "LA", "PA") else None
        if alpha is None and "transparency" in im.info:
            im = im.convert("RGBA")
            alpha = im.getchannel("A")
        rgb = im.convert("RGB")
        w, h = rgb.size
        w2, h2 = upscale.out_size(w, h, self.o["scale"])
        if w * h * 16 > MAX_IMG_PIXELS:
            raise JobError(t("up.too_big", w=w, h=h))
        up = self._engine(model, denoise, upscale.down_for(w2 / w))
        self.span(0.2, 0.92)
        y = up(np.asarray(rgb), cancel=self.check, progress=self.set_progress)
        self.check()                # Durdur son (tek parça) çalıştırma sırasında geldiyse kaydetme
        res = Image.fromarray(y)
        if res.size != (w2, h2):
            res = res.resize((w2, h2), Image.LANCZOS)
        if alpha is not None:
            res.putalpha(alpha.resize((w2, h2), Image.BICUBIC))
        res = self._post(res, grain)
        src_ext = f.suffix.lower()
        ext = UP_IMG_FORMATS.get(self.o["img_fmt"]) or (src_ext if src_ext in (".png", ".jpg", ".jpeg", ".webp")
                                                        else ".png")
        if alpha is not None and ext in (".jpg", ".jpeg"):
            ext = ".png"            # saydamlık kaybolmasın
        out = unique_path(output_dir() / f"{safe_stem(f.stem)}_upscaled_{self.o['scale']}{ext}")
        self._outputs.append(out)
        if ext in (".jpg", ".jpeg"):
            res.convert("RGB").save(out, quality=95, subsampling=0)
        elif ext == ".webp":
            res.save(out, quality=95, method=5)
        else:
            res.save(out)
        self.log.emit(t("up.done_img", w=w, h=h, w2=w2, h2=h2))
        return out

    # ------------------------------------------------------------------ video
    def _video(self, f: Path):
        import numpy as np

        from . import upscale
        from .workers import video_args

        info = probe(f)
        if not info["has_video"]:
            raise JobError(t("enc.no_video"))
        w, h = (info["width"] or 0) // 2 * 2, (info["height"] or 0) // 2 * 2
        w2, h2 = upscale.out_size(w, h, self.o["scale"])
        model, denoise, grain = up_choice(self.o, True)
        fast = fast_video(self.o, w2 / w)
        iw, ih = ((w // 2) // 2 * 2, (h // 2) // 2 * 2) if fast else (w, h)     # modele giren kare
        family = "hevc" if self.o["vcodec"] == "hevc" else "h264"
        enc, name = self.pick_video_encoder(family, "auto", (w2, h2), tip=True)   # ör. NVENC H.264 4096 px üstü
        self.check()
        up = self._engine(model, denoise, 1 if fast else upscale.down_for(w2 / w))
        mw, mh = iw * up.scale, ih * up.scale          # ekran kartından çıkan kare (ör. 2× hedefte 2×)
        if fast:
            self.log.emit(t("up.fast_on"))
        dur = info["duration"] or 0
        fps = info.get("fps_raw") or str(info["fps"] or 30)
        n_est = max(1, int(dur * (info["fps"] or 30)))
        self.log.emit(t("up.plan", w=w, h=h, w2=w2, h2=h2, n=n_est, enc=name))
        resize = f"scale={w2}:{h2}:flags=lanczos" if (mw, mh) != (w2, h2) else ""
        flt = ",".join(x for x in (resize, upscale.post_filter(self.o["preset"], grain), "format=yuv420p") if x)
        out = unique_path(output_dir() / f"{safe_stem(f.stem)}_upscaled_{self.o['scale']}.mp4")
        self._outputs.append(out)
        pre = f"crop={w}:{h}:0:0" + (f",scale={iw}:{ih}:flags=lanczos" if fast else "")
        dec = self._ffmpeg_proc(["-i", f, "-map", "0:v:0", "-vf", pre, "-f", "rawvideo",
                                 "-pix_fmt", "rgb24", "pipe:1"], stdout=True)
        enc_p = self._ffmpeg_proc(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{mw}x{mh}", "-framerate", fps,
                                   "-i", "pipe:0", "-i", f, "-map", "0:v:0", "-map", "1:a:0?", "-vf", flt,
                                   *video_args(enc, 16), "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
                                   "-shortest", out], stdin=True)
        dtail, etail = deque(maxlen=8), deque(maxlen=8)
        _drain_err(dec, dtail)
        _drain_err(enc_p, etail)
        self._proc = dec
        self._procs = (dec, enc_p)      # Durdur ikisini de öldürür (bkz. cancel)
        size = iw * ih * 3
        self.span(0.2, 1.0)
        t0, last, seen, told = time.time(), [0.0], [0], [False]
        heavy = upscale.MODELS[model]["arch"] == "rrdb"

        def upscale_frame(raw):                         # ekran kartı aşaması
            i, ft0 = seen[0], time.time()

            def part(fr):                               # ağır modelde tek kare dakikalar sürebilir: çubuk dursun
                self.set_progress(min(1.0, (i + fr) / n_est))
                spent = time.time() - ft0
                if i == 0 and not told[0] and 0 < fr < 1 and spent > 3:   # uzun kare: ilk parçalardan tahmin
                    told[0] = True
                    left = spent / fr * n_est
                    self.log.emit(t("up.estimate", left=fmt.clock(left))
                                  + (" " + t("up.slow_hint") if heavy and left > 1800 else ""))
            data = up(np.frombuffer(raw, np.uint8).reshape(ih, iw, 3), cancel=self.check, progress=part).tobytes()
            seen[0] += 1
            return data

        def written(k):
            self.set_progress(min(1.0, k / n_est))
            now = time.time()
            if now - last[0] > 4:
                last[0] = now
                speed = k / max(0.1, now - t0)
                self.log.emit(t("up.progress", n=k, total=n_est, fps=f"{speed:.2f}",
                                left=fmt.clock(max(0, n_est - k) / max(0.01, speed))))
        try:
            k = _pipeline(self, dec, enc_p, size, [upscale_frame], etail, written)
        finally:
            self._proc = None
            self._procs = ()
        rc = enc_p.returncode
        if rc != 0 or k == 0:
            raise JobError(t("ffmpeg.failed", code=rc) + ("\n" + "\n".join(etail or dtail) if (etail or dtail) else ""))
        return out

    # ------------------------------------------------------------------ önizleme
    def _preview(self):
        """Seçilen andaki kare: önce (klasik büyütme) ve sonra (AI + hazır ayar) aynı boyutta."""
        import numpy as np
        from PIL import Image, ImageOps

        from . import upscale

        pv = self.preview
        f = Path(pv["file"])
        is_video = f.suffix.lower() not in IMAGE_EXTS
        if is_video:
            info = probe(f)
            w, h = info["width"], info["height"]
            p = self._ffmpeg_proc(["-ss", f"{float(pv.get('time', 0)):.3f}", "-i", f, "-frames:v", "1", "-f",
                                   "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], stdout=True)
            raw, _err = p.communicate()
            if not w or len(raw) < w * h * 3:
                raise JobError(t("up.preview_fail"))
            img = Image.fromarray(np.frombuffer(raw[: w * h * 3], np.uint8).reshape(h, w, 3))
        else:
            img = ImageOps.exif_transpose(Image.open(f)).convert("RGB")
            w, h = img.size
        model, denoise, grain = up_choice(self.o, is_video)
        w2, _h2 = upscale.out_size(w, h, self.o["scale"])
        factor = w2 / w
        fast = is_video and fast_video(self.o, factor)
        mw, mh = self.PREVIEW_MAX           # çok büyük kaynakta ortadaki 1080p kadar alan (bellek / süre sınırı)
        cw, ch = (w, h) if w * h <= mw * mh * 1.05 else (min(w, mw), min(h, mh))
        x0, y0 = (w - cw) // 2, (h - ch) // 2
        crop = img.crop((x0, y0, x0 + cw, y0 + ch))
        tgt = (max(2, int(round(cw * factor))), max(2, int(round(ch * factor))))
        stamp = int(time.time() * 1000) % 100000
        d = temp_dir("upprev")
        bp, ap = d / f"before_{stamp}.png", d / f"after_{stamp}.png"
        before = crop.resize(tgt, Image.BICUBIC)
        before.save(bp)
        self.preview_before.emit(str(bp))           # kaynak hemen görünsün (motor hazırlanmadan önce)
        up = self._engine(model, denoise, 1 if fast else upscale.down_for(factor))
        src = crop.resize((max(1, cw // 2), max(1, ch // 2)), Image.LANCZOS) if fast else crop
        last, base = [0.0], []

        def partial(arr):                           # bitmiş parçalar ~0,4 sn'de bir ekrana (işlenmemiş yerde kaynak)
            now = time.monotonic()
            if now - last[0] < 0.4:
                return
            last[0] = now
            if not base:
                base.append(np.asarray(crop.resize((arr.shape[1], arr.shape[0]), Image.BICUBIC)))
            comp = base[0].copy()
            done = arr.any(axis=2)
            comp[done] = arr[done]
            self.preview_partial.emit(comp, getattr(self, "_pv_done", 0.0))

        def progress(k):
            self._pv_done = k
        after = Image.fromarray(up(np.asarray(src), cancel=self.check, progress=progress, partial=partial))
        after = self._post(after.resize(tgt, Image.LANCZOS), grain)
        after.save(ap)
        self.preview_ready.emit(str(bp), str(ap))
        return "", ""


# =========================================================================== DİKEY VİDEO (9:16)
VERT_DEFAULTS = dict(mode="auto", pos=50)
VERT_MODES = ("auto", "center", "manual", "fit")


class VerticalJob(_AiJob):
    """Yatay videoyu 9:16'ya çevirir. auto: kişiyi (MODNet) ya da hareketi takip eden kırpma; center / manual:
    sabit dilim; fit: videonun tamamı ortada, üstü altı bulanık kopyasıyla dolu.

    Takip için video saniyede SAMPLE_FPS kare örneklenir (512 px genişlik); her örnekte en dolu dikey pencere bulunur
    (reframe.py), yol yumuşatılır ve kırpmanın x'i ffmpeg'e sendcmd ile kare kare verilir. Kişi modeli
    indirilemezse / açılamazsa iş durmaz: hareket takip edilir (günlüğe yazılır)."""
    SAMPLE_FPS = 4.0
    SAMPLE_W = 512

    def __init__(self, src, mode="auto", pos=50, model="modnet"):
        super().__init__()
        self.src = Path(src)
        self.mode = mode if mode in VERT_MODES else "auto"
        self.pos = max(0, min(100, int(pos)))
        self.model = model

    def work(self):
        import shutil
        import uuid

        from . import encode, reframe
        from .ffmpeg import video_args

        info = probe(self.src)
        if not info["has_video"]:
            raise JobError(t("vert.no_video"))
        dw = int(info.get("display_w") or info["width"] or 0)
        dh = int(info.get("display_h") or info["height"] or 0)
        if not dw or not dh:
            raise JobError(t("vert.no_video"))
        if dw / dh <= 9 / 16 + 0.01:
            raise JobError(t("vert.already"))
        dur = float(info["duration"] or 0)
        fps = float(info["fps"] or 0)
        fps = fps if 1.0 <= fps <= 240.0 else 30.0
        work = temp_dir("vertical") / uuid.uuid4().hex
        work.mkdir(parents=True, exist_ok=True)
        try:
            if self.mode == "fit":
                ow = min(1080, reframe.even(dw))
                oh = reframe.even(ow * 16 / 9)
                vf = (f"split[a][b];[a]scale={ow}:{oh}:force_original_aspect_ratio=increase,crop={ow}:{oh},"
                      f"boxblur=luma_radius=min(h\\,w)/20:luma_power=2,eq=brightness=-0.06[bg];"
                      f"[b]scale={ow}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1")
            else:
                cw = min(reframe.even(dh * 9 / 16), dw // 2 * 2)
                if self.mode == "auto":
                    self.span(0.0, 0.45)
                    segs = self._track(info, dw, dh, dur)
                    (work / "path.txt").write_text(reframe.sendcmd(segs, dur, fps, dw, cw), encoding="utf-8")
                    x0 = 0
                    head = "sendcmd=f=path.txt,"
                else:
                    frac = 0.5 if self.mode == "center" else self.pos / 100
                    x0 = max(0, min(dw - cw, int(round(frac * dw - cw / 2)))) // 2 * 2
                    head = ""
                vf = f"{head}crop={cw}:{dh}:{x0}:0"
                ow, oh = cw, dh
                if dh > 1920:                                  # 4K ve üstü: Shorts için 1080×1920 yeter
                    ow, oh = 1080, 1920
                    vf += f",scale={ow}:{oh}"
                vf += ",setsar=1"
            self.span(0.45 if self.mode == "auto" else 0.0, 1.0)
            enc, name = self.pick_video_encoder("h264", "auto", (ow, oh))
            self.log.emit(t("vert.rendering", w=ow, h=oh))
            audio_ok = all(tr["codec"] in encode.MP4_AUDIO_OK for tr in info.get("audio_tracks") or [])
            out = Job.out_path(self.src, "_vertical", ".mp4")
            args = ["-i", self.src, "-map", "0:v:0", "-map", "0:a?", "-vf", vf, *video_args(enc, 20)]
            args += ["-c:a", "copy"] if audio_ok else ["-c:a", "aac", "-b:a", "192k"]
            args += ["-sn", "-dn", "-map_metadata", "0", "-movflags", "+faststart"]
            self.ffmpeg(args + [out], duration=dur, cwd=work)
            return t("job.saved", name=out.name, size=fmt.size(out.stat().st_size) if out.exists() else "?"), str(out)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    # ------------------------------------------------------------------ takip
    def _track(self, info, dw, dh, dur):
        import numpy as np

        from . import reframe

        matte = None
        if self.model and ai.available():
            had = ai.have(self.model)
            try:
                sess = self._model(self.model)
                matte = ai.VideoMatte(sess, self.model, self.check)
                self.span(0.0 if had else 0.25, 0.45)
            except Cancelled:
                raise
            except Exception:  # noqa: BLE001  (model inmedi / açılmadı: hareket takip edilir)
                self.log.emit("⚠ " + t("vert.model_fail"))
                matte = None
        sw = min(self.SAMPLE_W, dw // 2 * 2)
        sh = reframe.even(dh * sw / dw)
        win = sh * 9 / 16
        self.log.emit(t("vert.analyzing"))
        dec = self._ffmpeg_proc(["-i", self.src, "-an", "-sn", "-vf", f"fps={self.SAMPLE_FPS:g},scale={sw}:{sh}",
                                 "-pix_fmt", "rgb24", "-f", "rawvideo", "-"], stdout=True)
        self._procs = (dec,)
        tail: deque = deque(maxlen=8)
        th = _drain_err(dec, tail)
        nbytes = sw * sh * 3
        total = max(1, int(dur * self.SAMPLE_FPS) + 1)
        times, centers, cuts = [], [], []
        prev_gray, prev_c, found = None, None, 0
        try:
            i = 0
            while True:
                self.check()
                buf = dec.stdout.read(nbytes)
                if not buf or len(buf) < nbytes:
                    break
                rgb = np.frombuffer(buf, np.uint8).reshape(sh, sw, 3)
                gray = rgb.astype(np.float32).mean(axis=2)
                mask = matte.raw(np.ascontiguousarray(rgb)) if matte is not None else None
                prof, cut, person = reframe.profile(gray, prev_gray, mask)
                found += int(person)
                if cut:
                    prev_c = None
                c = reframe.best_window(prof, win, prev_c)
                times.append(i / self.SAMPLE_FPS)
                centers.append(c)
                cuts.append(cut)
                prev_gray, prev_c = gray, c
                i += 1
                self.set_progress(i / total)
        finally:
            try:
                dec.kill()
            except Exception:  # noqa: BLE001
                pass
            th.join(timeout=2)
            self._procs = ()
        if not times:
            raise JobError(t("vert.no_video") + ("\n" + "\n".join(tail) if tail else ""))
        if matte is not None and found == 0:
            self.log.emit("ℹ " + t("vert.no_person"))
        return reframe.smooth(times, centers, cuts)


# =========================================================================== MAGIC ERASER (LaMa)
class EraseJob(_AiJob):
    """Fotoğrafta fırçayla boyanan nesneyi / filigranı LaMa yapay zekâsıyla siler.
    preview=True: çıktı klasörüne yazmadan geçici önizleme üretir ve preview_both(önce, sonra) yayar.
    cached_result: aynı maske için önizlemede üretilmiş tam çözünürlüklü PNG varsa modeli yeniden çalıştırmadan kaydeder."""

    preview_both = Signal(str, str)

    def __init__(self, src: str, mask_pil, out_fmt: str = "same", preview: bool = False,
                 cached_result: str | None = None):
        super().__init__()
        self.src = Path(src)
        self.mask_pil = mask_pil
        self.out_fmt = out_fmt
        self.preview = preview
        self.cached_result = Path(cached_result) if cached_result else None

    def work(self):
        from PIL import Image, ImageOps

        if self.preview or not (self.cached_result and self.cached_result.is_file()):
            _need_ai()
            self.check()
            self.stage(0, 2)
            sess = self._model("lama", use_gpu=False)      # FFC katmanı DirectML'de hatalı: işlemcide ~1,5 sn
            self.stage(1, 2)
            self.log.emit(t("er.running"))
            try:
                im = ImageOps.exif_transpose(Image.open(self.src)).convert("RGB")
            except Exception:  # noqa: BLE001
                raise JobError(t("img.read_fail", name=self.src.name))
            self.set_progress(0.25)
            result = ai.inpaint_lama(im, self.mask_pil, sess, self.check)
            self.set_progress(0.85)
            if self.preview:
                tag = int(time.time() * 1000) % 1000000
                bpath = temp_dir("erprev") / f"before_{tag}.png"
                apath = temp_dir("erprev") / f"after_{tag}.png"
                im.save(bpath, optimize=False)
                result.save(apath, optimize=False)
                self.preview_both.emit(str(bpath), str(apath))
                return "", ""
        else:
            self.check()
            result = Image.open(self.cached_result).convert("RGB")
            self.set_progress(0.6)

        ext = self.src.suffix.lower() if self.out_fmt == "same" else "." + self.out_fmt
        if ext not in (".png", ".jpg", ".jpeg", ".webp"):
            ext = ".png"
        out = unique_path(output_dir() / f"{safe_stem(self.src.stem)}_clean{ext}")
        self._outputs.append(out)
        if ext in (".jpg", ".jpeg"):
            result.save(out, quality=95, subsampling=0)
        elif ext == ".webp":
            result.save(out, quality=92)
        else:
            result.save(out, optimize=False)
        self._outputs.clear()
        return t("er.done", name=out.name, took=t("job.took", s=self.elapsed())), str(out)
