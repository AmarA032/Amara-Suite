"""Arka plan işleri için temel sınıf.

- Arayüz donmaz: her iş kendi QThread'inde çalışır.
- Her iş iptal edilebilir (ffmpeg süreci öldürülür).
- ffmpeg komutları liste olarak verilir (shell=True yok): dosya adında tırnak,
  & veya boşluk olsa da bozulmaz, siyah konsol penceresi yanıp sönmez.
"""
import subprocess
import time
import traceback
import weakref
from collections import deque
from pathlib import Path

from PySide6.QtCore import QThread, Signal

from .ffmpeg import NO_WINDOW, find_ffmpeg
from .i18n import t
from .paths import data_dir, output_dir, safe_stem, unique_path

_PROGRESS_KEYS = {"frame", "fps", "stream_0_0_q", "bitrate", "total_size", "out_time_us", "out_time_ms",
                  "out_time", "dup_frames", "drop_frames", "speed", "progress"}


class Cancelled(Exception):
    pass


class JobError(Exception):
    pass


_live: "weakref.WeakSet[Job]" = weakref.WeakSet()
# Başlatılan iş, onu başlatan kod referansını bıraksa da (ör. 'self._job = yeni_iş' ile eskisinin üstüne yazınca)
# BİTENE KADAR yaşamalı: çalışan bir QThread silinirse Qt süreci sessizce çökertiyor (ölçüldü: sonuç kartında art
# arda kare işi). Bitenler bir sonraki iş başlarken listeden düşer (iş parçacığının içinden bırakmak güvenli değil).
_hold: "set[Job]" = set()


def _purge_hold():
    for j in list(_hold):
        try:
            done = j.isFinished()
        except RuntimeError:        # Qt nesnesi silinmiş (deleteLater): zaten bitti
            done = True
        if done:
            _hold.discard(j)


def stop_all(timeout_ms: int = 4000):
    """Uygulama kapanırken çalışan tüm işleri iptal et ve bitmelerini bekle.
    Çalışan bir QThread nesnesi silinirse Qt programı zorla sonlandırıyor (Linux'ta çekirdek dökümü,
    Windows'ta sessiz çökme); ör. Ayarlar açılınca başlayan kodlayıcı denemesi sürerken kapatınca."""
    jobs = []
    for j in list(_live):
        try:
            if j.isRunning():
                jobs.append(j)
        except RuntimeError:            # Qt nesnesi silinmiş (deleteLater): bu iş zaten bitti
            pass
    for j in jobs:
        try:
            j.cancel()
        except Exception:  # noqa: BLE001
            pass
    deadline = time.time() + timeout_ms / 1000
    for j in jobs:
        try:
            j.wait(max(1, int((deadline - time.time()) * 1000)))
        except Exception:  # noqa: BLE001
            pass


def error_report(job, tool: str, msg: str, log_text: str = "") -> str:
    """'Hata ayrıntısını kopyala' metni: sürüm, sistem, araç, hata, günlüğün sonu ve (beklenmeyen hatada)
    error.log'daki son kayıt. Paylaşırken kullanıcı adı görünmesin diye ev klasörü '~' yapılır."""
    import platform
    import sys

    from . import VERSION

    parts = [f"Amara Suite {VERSION} · {platform.platform()} · Python {sys.version.split()[0]}",
             f"Tool: {tool}", f"Error: {msg}"]
    lines = [ln for ln in (log_text or "").splitlines() if ln.strip()][-40:]
    if lines:
        parts += ["", "Log:", *lines]
    try:
        p = data_dir() / "error.log"
        if p.is_file() and p.stat().st_mtime >= (job.started_at or 0) - 1:
            last = p.read_text(encoding="utf-8", errors="ignore").rsplit("\n--- ", 1)[-1].strip()
            if last:
                parts += ["", "Traceback:", "--- " + last if not last.startswith("---") else last]
    except Exception:  # noqa: BLE001
        pass
    return _scrub("\n".join(parts))


def _scrub(text: str) -> str:
    """Paylaşılacak metinde kullanıcı adı görünmesin: ev klasörü '~' olur."""
    home = str(Path.home())
    for h in {home, home.replace("\\", "/")}:
        if len(h) > 3:
            text = text.replace(h, "~")
            text = text.replace(h.lower(), "~")
    return text


def app_report() -> str:
    """Ayarlar → 'Hata bildir': sürüm, sistem, dil ve (varsa) error.log'daki son kayıt. Ev klasörü gizlenir."""
    import platform
    import sys

    from . import VERSION
    from .i18n import i18n

    parts = [f"Amara Suite {VERSION} · {platform.platform()} · Python {sys.version.split()[0]} · {i18n.lang}",
             "", "What happened / ne oldu:", ""]
    try:
        p = data_dir() / "error.log"
        if p.is_file():
            last = p.read_text(encoding="utf-8", errors="ignore").rsplit("\n--- ", 1)[-1].strip()
            if last:
                tail = last.splitlines()[-60:]
                parts += ["", "Last error:", *(["--- "] if not tail[0].startswith("---") else []), *tail]
    except Exception:  # noqa: BLE001
        pass
    return _scrub("\n".join(parts))


class Job(QThread):
    log = Signal(str)
    progress = Signal(int)          # 0-100, -1 = belirsiz
    done = Signal(bool, str, str)   # başarılı mı, mesaj, çıktı yolu

    title_key = "job.generic"

    def __init__(self):
        super().__init__()
        _live.add(self)
        self._cancel = False
        self._proc = None
        self._stage = (0, 1)
        self._last_pct = -2
        self._outputs: list[Path] = []
        self.started_at = 0.0

    def start(self, *args, **kwargs):
        _purge_hold()
        _hold.add(self)
        super().start(*args, **kwargs)

    # ------------------------------------------------------------------ kontrol
    def cancel(self):
        self._cancel = True
        p = self._proc
        if p and p.poll() is None:
            try:
                p.kill()
            except Exception:
                pass

    def check(self):
        if self._cancel:
            raise Cancelled()

    def stage(self, index: int, count: int):
        self._stage = (index, max(1, count))
        self._span = None

    def span(self, a: float, b: float):
        """İlerlemenin bu bölümü toplamın a..b aralığı (ağırlıklı aşamalar için)."""
        self._span = (a, b)

    def set_progress(self, frac: float):
        frac = max(0.0, min(1.0, frac))
        if getattr(self, "_span", None):
            a, b = self._span
            pct = int((a + (b - a) * frac) * 100)
        else:
            i, n = self._stage
            pct = int(max(0.0, min(1.0, (i + frac) / n)) * 100)
        if pct != self._last_pct:
            self._last_pct = pct
            self.progress.emit(min(pct, 99))

    def elapsed(self) -> float:
        return round(time.time() - self.started_at, 1)

    def pick_video_encoder(self, family: str, mode: str = "auto", size=None, tip: bool = False) -> tuple[str, str]:
        """pick_encoder + çıktı boyutu kontrolü; ekran kartı kodlayıcısı bu boyutu açamıyorsa (ör. NVENC H.264
        4096 px üstü) sıradakine / işlemciye geçer ve günlüğe yazar. tip: kullanıcı HEVC seçebiliyorsa ipucu."""
        from .ffmpeg import pick_encoder

        skipped: list = []
        enc, name = pick_encoder(family, mode, size, skipped)
        if skipped and size:
            msg = t("enc.hw_fallback", enc=skipped[0], w=int(size[0]), h=int(size[1]), cpu=name)
            if tip and family == "h264":
                msg += " " + t("enc.hevc_tip")
            self.log.emit(msg)
        return enc, name

    # ------------------------------------------------------------------ çalışma
    def run(self):
        self.started_at = time.time()
        try:
            result = self.work() or ("", "")
            msg, out = result
            self.progress.emit(100)
            self.done.emit(True, msg, str(out or ""))
        except Cancelled:
            self._cleanup()
            self.done.emit(False, t("job.cancelled"), "")
        except JobError as e:
            self._cleanup()
            self.done.emit(False, str(e), "")
        except Exception as e:  # beklenmeyen hata: ayrıntıyı log dosyasına yaz
            self._cleanup()
            try:
                with open(data_dir() / "error.log", "a", encoding="utf-8") as f:
                    f.write(f"\n--- {time.ctime()} {type(self).__name__}\n{traceback.format_exc()}")
            except Exception:
                pass
            self.done.emit(False, f"{type(e).__name__}: {e}", "")
        finally:
            self._proc = None

    def work(self):
        raise NotImplementedError

    def _cleanup(self):
        """İptal/hata durumunda yarım kalmış çıktı dosyalarını sil. Windows'ta yeni öldürülen ffmpeg'in (ölçüldü:
        NVENC ile) ya da dosyayı tarayan antivirüsün tuttuğu dosya bir an silinemiyor (WinError 32): ~3 sn denenir."""
        left = [Path(p) for p in self._outputs]
        for _ in range(15):
            busy = []
            for p in left:
                try:
                    p.unlink(missing_ok=True)
                except PermissionError:
                    busy.append(p)
                except OSError:
                    pass
            if not busy:
                return
            left = busy
            time.sleep(0.2)

    # ------------------------------------------------------------------ yardımcılar
    @staticmethod
    def out_path(src, suffix: str, ext: str, folder: Path | None = None) -> Path:
        base = folder or output_dir()
        stem = safe_stem(Path(src).stem if src else "Amara")
        return unique_path(base / f"{stem}{suffix}{ext}")

    def ffmpeg(self, args: list, duration: float = 0.0, loglevel: str = "error", exe: str | None = None,
               cwd=None) -> list[str]:
        """ffmpeg çalıştırır, ilerlemeyi yayar; hata/çıktı satırlarını döndürür.
        cwd: filtre içinde göreli dosya adı kullanmak için (Windows'ta 'C:' iki nokta sorununu önler)."""
        exe = exe or find_ffmpeg()
        if not exe:
            raise JobError(t("ffmpeg.missing"))
        self.check()
        if args and isinstance(args[-1], Path):
            self._outputs.append(args[-1])
        cmd = [exe, "-hide_banner", "-nostdin", "-y", "-loglevel", loglevel,
               "-progress", "pipe:1", "-nostats", *[str(a) for a in args]]
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                      stdin=subprocess.DEVNULL, text=True, encoding="utf-8",
                                      errors="ignore", creationflags=NO_WINDOW, bufsize=1,
                                      cwd=str(cwd) if cwd else None)
        lines: list[str] = []
        tail = deque(maxlen=15)
        for raw in self._proc.stdout:
            if self._cancel:
                self.cancel()
                break
            line = raw.strip()
            if not line:
                continue
            key, _, val = line.partition("=")
            if key in _PROGRESS_KEYS and val is not None and " " not in key:
                if key == "out_time_us" and duration > 0:
                    try:
                        self.set_progress(int(val) / 1e6 / duration)
                    except ValueError:
                        pass
                continue
            lines.append(line)
            tail.append(line)
        rc = self._proc.wait()
        self._proc = None
        self.check()
        if rc != 0:
            detail = "\n".join(tail)
            raise JobError(t("ffmpeg.failed", code=rc) + (f"\n{detail}" if detail else ""))
        return lines
