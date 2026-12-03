"""AI Ses Temizleyici & Yankı Giderici (Voice Enhance):
- Gürültü silme: resmi DeepFilterNet 3 (48 kHz tam bant Rust CLI, MIT/Apache-2.0 — tek dosya, ~27 MB).
- Yankı / oda sesi silme: UVR Reverb_HQ_By_FoxJoy.onnx (MIT, mevcut akışlı MdxStream motoruyla).
- Stüdyo modu: yankı silme + gürültü silme + isteğe bağlı ses seviyesi dengeleme (EBU R128).
Hem ses hem video dosyalarında çalışır (videonun görüntüsü kayıpsız kopyalanır).
"""
import os
import shutil
import subprocess
import sys
import uuid
from collections import deque
from pathlib import Path

from . import ai
from .ai_jobs import _AiJob, _drain_err, _need_ai
from .ffmpeg import NO_WINDOW, VIDEO_EXTS, probe
from .i18n import t
from .jobs import JobError
from .paths import data_dir, output_dir, safe_stem, temp_dir, unique_path
from .whisper import _download_file

WIN = sys.platform == "win32"
DF_VER = "0.5.6"
DF_BASE = f"https://github.com/Rikorose/DeepFilterNet/releases/download/v{DF_VER}/"
DF_BIN = (
    dict(file=f"deep-filter-{DF_VER}-x86_64-pc-windows-msvc.exe", size=26912256,
         sha="75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915")
    if WIN else
    dict(file=f"deep-filter-{DF_VER}-x86_64-unknown-linux-musl", size=36417296,
         sha="70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da")
)

ENH_DEFAULTS = dict(mode="denoise", strength="balanced", normalize=True, fmt="wav", device="auto")
STRENGTH_DB = {"light": 12, "balanced": 30, "strong": 100}
AUDIO_ENC = {"wav": (".wav", ["-c:a", "pcm_s16le"]),
             "flac": (".flac", ["-c:a", "flac"]),
             "mp3": (".mp3", ["-c:a", "libmp3lame", "-b:a", "320k"])}


def df_dir() -> Path:
    return data_dir() / "deepfilter"


def df_path() -> Path:
    return df_dir() / DF_BIN["file"]


def have_df() -> bool:
    p = df_path()
    return p.is_file() and p.stat().st_size == DF_BIN["size"]


def download_df(progress=None, check_cancel=None) -> Path:
    if have_df():
        return df_path()
    p = _download_file(DF_BASE + DF_BIN["file"], df_path(), DF_BIN["size"], DF_BIN["sha"], progress, check_cancel)
    if not WIN:
        p.chmod(0o755)
    return p


def used_bytes() -> int:
    d = df_dir()
    return sum(f.stat().st_size for f in d.glob("*") if f.is_file()) if d.is_dir() else 0


def remove_df():
    shutil.rmtree(df_dir(), ignore_errors=True)


def needed_bytes(mode: str) -> int:
    total = 0
    if mode in ("denoise", "studio") and not have_df():
        total += DF_BIN["size"]
    if mode in ("dereverb", "studio") and not ai.have("reverb"):
        total += ai.MODELS["reverb"]["size"]
    return total


class VoiceEnhanceJob(_AiJob):
    """Ses ya da video dosyasındaki arka plan gürültüsünü ve/veya oda yankısını yapay zekâyla temizler."""

    def __init__(self, src: str, opts: dict):
        super().__init__()
        self.src = Path(src)
        self.o = {**ENH_DEFAULTS, **(opts or {})}

    def work(self):
        mode = self.o["mode"]
        if mode in ("dereverb", "studio"):
            _need_ai()
        info = probe(self.src)
        if not info.get("has_audio"):
            raise JobError(t("norm.no_audio"))
        is_video = bool(info.get("has_video")) and self.src.suffix.lower() in VIDEO_EXTS
        dur = float(info.get("duration") or 0)
        work = temp_dir("enhance") / uuid.uuid4().hex
        work.mkdir(parents=True, exist_ok=True)
        try:
            steps = (1 if mode in ("dereverb", "studio") else 0) + (1 if mode in ("denoise", "studio") else 0) + 1
            step = 0
            cur = self.src

            # 1) Yankı silme (UVR Reverb_HQ_By_FoxJoy, akışlı MDX-Net → secondary = temiz kuru ses)
            if mode in ("dereverb", "studio"):
                self.stage(step, steps)
                step += 1
                dry_wav = work / "dry.wav"
                self._dereverb(cur, dry_wav, dur)
                cur = dry_wav

            # 2) Gürültü silme (DeepFilterNet 3 — 48 kHz tam bant)
            if mode in ("denoise", "studio"):
                self.stage(step, steps)
                step += 1
                clean_wav = work / "clean.wav"
                self._denoise(cur, clean_wav, dur)
                cur = clean_wav

            # 3) Son çıktı (isteğe bağlı ses seviyesi dengeleme + videoya kayıpsız geri gömme)
            self.stage(step, steps)
            out = self._export(cur, is_video, dur)
            return t("enh.done", name=out.name, took=t("job.took", s=self.elapsed())), str(out)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _dereverb(self, src: Path, dst: Path, dur: float):
        import numpy as np

        sess = self._model("reverb", self.o["device"] != "cpu")
        self.log.emit(t("enh.dereverb_run"))
        dec = self._ffmpeg_proc(["-i", src, "-vn", "-ac", "2", "-ar", str(ai.SR), "-f", "f32le", "pipe:1"],
                                stdout=True)
        enc = self._ffmpeg_proc(["-f", "f32le", "-ar", str(ai.SR), "-ac", "2", "-i", "pipe:0",
                                 "-c:a", "pcm_s16le", dst], stdin=True)
        dtail, etail = deque(maxlen=8), deque(maxlen=8)
        _drain_err(dec, dtail)
        _drain_err(enc, etail)
        self._procs = (dec, enc)
        stream = ai.MdxStream("reverb", sess, denoise=False)
        block_samples = ai.SR * 4
        total_samples = max(1, int(dur * ai.SR)) if dur else 0
        done = 0
        try:
            while True:
                self.check()
                raw = dec.stdout.read(block_samples * 2 * 4)
                if not raw:
                    break
                arr = np.frombuffer(raw, np.float32)
                n = len(arr) // 2
                if not n:
                    break
                blk = arr[:n * 2].reshape(n, 2).T
                for _rev, dry in stream.feed(blk):
                    self.check()
                    enc.stdin.write(np.ascontiguousarray(dry.T, np.float32).tobytes())
                done += n
                if total_samples:
                    self.set_progress(min(0.95, done / total_samples))
            for _rev, dry in stream.flush():
                self.check()
                enc.stdin.write(np.ascontiguousarray(dry.T, np.float32).tobytes())
        finally:
            try:
                enc.stdin.close()
            except Exception:  # noqa: BLE001
                pass
            dec.wait()
            rc = enc.wait()
            self._procs = ()
        self.check()
        if rc != 0 or not dst.is_file():
            raise JobError(t("ffmpeg.failed", code=rc) + "\n" + "\n".join(list(etail) + list(dtail)))
        self.set_progress(1.0)

    def _denoise(self, src: Path, dst: Path, dur: float):
        if not have_df():
            self.log.emit(t("enh.df_downloading", mb=round(DF_BIN["size"] / 1e6)))
            download_df(lambda f: self.set_progress(f * 0.35), self.check)
        exe = df_path()
        in48 = dst.with_name("in48.wav")
        self.log.emit(t("enh.denoise_run"))
        self.ffmpeg(["-i", src, "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", in48], duration=dur)
        self.set_progress(0.45)
        out_dir = dst.parent / "df_out"
        out_dir.mkdir(exist_ok=True)
        atten = STRENGTH_DB.get(self.o["strength"], 30)
        cmd = [str(exe), "-D", "-a", str(atten), "-o", str(out_dir)]
        if self.o["strength"] in ("balanced", "strong"):
            cmd.append("--pf")
        cmd.append(str(in48))
        self.check()
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                      stdin=subprocess.DEVNULL, text=True, encoding="utf-8",
                                      errors="ignore", creationflags=NO_WINDOW)
        tail: deque[str] = deque(maxlen=10)
        for line in self._proc.stdout:
            if self._cancel:
                self.cancel()
                break
            if line.strip():
                tail.append(line.strip())
        rc = self._proc.wait()
        self._proc = None
        self.check()
        produced = out_dir / in48.name
        if rc != 0 or not produced.is_file():
            raise JobError(t("enh.df_failed", code=rc) + ("\n" + "\n".join(tail) if tail else ""))
        shutil.move(str(produced), str(dst))
        in48.unlink(missing_ok=True)
        self.set_progress(1.0)

    def _export(self, wav: Path, is_video: bool, dur: float) -> Path:
        af = ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"] if self.o.get("normalize") else []
        self.log.emit(t("enh.exporting"))
        if is_video:
            ext = self.src.suffix.lower()
            if ext not in (".mp4", ".mkv", ".mov", ".webm"):
                ext = ".mkv"
            out = unique_path(output_dir() / f"{safe_stem(self.src.stem)}_enhanced{ext}")
            self._outputs.append(out)
            aenc = ["-c:a", "aac", "-b:a", "192k"] if ext in (".mp4", ".mov") else ["-c:a", "libopus", "-b:a", "160k"]
            self.ffmpeg(["-i", self.src, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", *af, *aenc,
                         "-shortest", out], duration=dur)
        else:
            ext, aenc = AUDIO_ENC.get(self.o["fmt"], AUDIO_ENC["wav"])
            out = unique_path(output_dir() / f"{safe_stem(self.src.stem)}_enhanced{ext}")
            self._outputs.append(out)
            self.ffmpeg(["-i", wav, *af, *aenc, out], duration=dur)
        self._outputs.clear()
        return out
