"""Bilgisayarın çıkış sesini (çalan müzik, video) anlık dinleyip frekans bantlarına çevirir: ses görselleştirici için.

- Ses hiçbir yere yazılmaz ve gönderilmez; yalnız son ~0,1 sn bellekte durur, ondan 24 bant seviyesi çıkar.
- Ek kütüphane yok: Windows'ta WASAPI "loopback" (ctypes ile COM), Linux'ta zaten gerekli olan FFmpeg ile
  PulseAudio/PipeWire "monitor" kaynağı. Başka sistemde sessizce kapalı.
- Dinleme ayrı iş parçacığında; aygıt açılamazsa ya da değişirse (kulaklık takıldı) çökmez, bekleyip yeniden dener.
"""
import math
import os
import subprocess
import sys
import threading
import time

import numpy as np

SILENT_RMS = 10 ** (-70 / 20)      # bunun altı sessizlik (-70 dBFS)
RANGE_DB = 45.0                     # en güçlü banttan bu kadar aşağısı 0'a iner
PEAK_FALL_DB = 8.0                  # otomatik kazanç: tepe saniyede bu kadar düşer (kısık müzik de görünür)


class Analyzer:
    """Örnekleri alır, 24 log aralıklı bandın 0-1 seviyesini verir (saf; iş parçacığı yok)."""

    def __init__(self, bands: int = 24, fmin: float = 40.0, fmax: float = 12000.0):
        self.edges = np.geomspace(fmin, fmax, bands + 1)
        self._n_bands = bands
        self._rate = None
        self._buf = np.zeros(0, np.float32)
        self._since = 0
        self._levels = np.zeros(bands, np.float64)
        self._peak = -60.0
        self._quiet = 10 ** 9          # art arda sessiz örnek sayısı (başta sessiz)

    def _setup(self, rate: int):
        self._rate = rate
        self._n = 1 << int(math.ceil(math.log2(max(256, rate * 0.085))))
        self._hop = max(1, rate // 40)
        self._win = np.hanning(self._n).astype(np.float32)
        freqs = np.fft.rfftfreq(self._n, 1.0 / rate)
        self._idx = []
        for lo, hi in zip(self.edges[:-1], self.edges[1:]):
            idx = np.nonzero((freqs >= lo) & (freqs < hi))[0]
            if len(idx) == 0:                       # dar alt bantlar: en yakın tek kutu
                idx = np.array([int(np.argmin(np.abs(freqs - math.sqrt(lo * hi))))])
            self._idx.append(idx)
        centers = np.sqrt(self.edges[:-1] * self.edges[1:])
        self._tilt = 3.0 * np.log2(centers / 1000.0)   # müzik tizde zayıf: oktav başına +3 dB denge
        self._buf = np.zeros(0, np.float32)
        self._since = 0

    def feed(self, samples, rate: int):
        if rate != self._rate:
            self._setup(rate)
        x = np.asarray(samples, np.float32).ravel()
        if len(x) == 0:
            return
        rms = float(np.sqrt(np.mean(x * x)))
        self._quiet = self._quiet + len(x) if rms < SILENT_RMS else 0
        self._buf = np.concatenate((self._buf, x))[-self._n:]
        self._since += len(x)
        if self._since >= self._hop and len(self._buf) == self._n:
            self._analyze(self._since / rate)
            self._since = 0

    def _analyze(self, dt: float):
        if self._quiet > 0.3 * self._rate:
            target = np.zeros(self._n_bands)
        else:
            spec = np.abs(np.fft.rfft(self._buf * self._win)) ** 2 / (self._n * self._n)
            p = np.array([spec[i].mean() for i in self._idx])
            db = 10.0 * np.log10(p + 1e-20) + self._tilt
            self._peak = max(float(db.max()), self._peak - PEAK_FALL_DB * dt, -100.0)
            target = np.clip((db - (self._peak - RANGE_DB)) / RANGE_DB, 0.0, 1.0)
        rise = 1.0 - math.exp(-dt / 0.015)
        fall = 1.0 - math.exp(-dt / 0.10)              # vuruş aralarında inişi görünsün
        k = np.where(target > self._levels, rise, fall)
        self._levels += (target - self._levels) * k

    def levels(self) -> np.ndarray:
        return self._levels.copy()

    @property
    def loud(self) -> bool:
        return self._rate is not None and self._quiet < 1.5 * self._rate

    def peak_band(self) -> int:
        return int(np.argmax(self._levels))

    def bass(self) -> float:
        return float(self._levels[:5].max())


# ------------------------------------------------------------------------------------------------ kaynaklar
if sys.platform == "win32":
    import ctypes

    from .taskbar import _GUID

    class _WFX(ctypes.Structure):
        _pack_ = 1
        _fields_ = [("wFormatTag", ctypes.c_ushort), ("nChannels", ctypes.c_ushort),
                    ("nSamplesPerSec", ctypes.c_ulong), ("nAvgBytesPerSec", ctypes.c_ulong),
                    ("nBlockAlign", ctypes.c_ushort), ("wBitsPerSample", ctypes.c_ushort), ("cbSize", ctypes.c_ushort)]

    class _WFXE(ctypes.Structure):
        _pack_ = 1
        _fields_ = [("Format", _WFX), ("wValidBitsPerSample", ctypes.c_ushort), ("dwChannelMask", ctypes.c_ulong),
                    ("SubFormat", _GUID)]

    def _fn(ptr, index, *args, restype=ctypes.c_long):
        vtbl = ctypes.cast(ctypes.cast(ptr, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *args)(vtbl[index])

    def _ok(hr):
        if hr < 0:
            raise OSError(hr & 0xFFFFFFFF, f"WASAPI 0x{hr & 0xFFFFFFFF:08X}")

    class WasapiLoopback:
        """Varsayılan çıkış aygıtının karışımını paylaşımlı modda dinler (kayıt izni gerekmez, sesi değiştirmez)."""
        CLSCTX_ALL = 0x17
        LOOPBACK = 0x00020000

        def __init__(self):
            self._objs, self._started = [], False
            self._com = ctypes.windll.ole32.CoInitializeEx(None, 0) >= 0     # bu iş parçacığında MTA
            try:
                self._open()
            except BaseException:
                self.close()
                raise

        def _open(self):
            P = ctypes.POINTER
            enum = ctypes.c_void_p()
            ctypes.oledll.ole32.CoCreateInstance(
                ctypes.byref(_GUID.parse("{BCDE0395-E52F-467C-8E3D-C4579291692E}")), None, self.CLSCTX_ALL,
                ctypes.byref(_GUID.parse("{A95664D2-9614-4F35-A746-DE8DB63617E6}")), ctypes.byref(enum))
            self._objs.append(enum)
            dev = ctypes.c_void_p()
            _ok(_fn(enum, 4, ctypes.c_int, ctypes.c_int, P(ctypes.c_void_p))(enum, 0, 0, ctypes.byref(dev)))
            self._objs.append(dev)
            client = ctypes.c_void_p()
            _ok(_fn(dev, 3, P(_GUID), ctypes.c_ulong, ctypes.c_void_p, P(ctypes.c_void_p))(
                dev, ctypes.byref(_GUID.parse("{1CB9AD4C-DBFA-4C32-B178-C2F568A703B2}")), self.CLSCTX_ALL, None,
                ctypes.byref(client)))
            self._objs.append(client)
            pwfx = P(_WFX)()
            _ok(_fn(client, 8, P(P(_WFX)))(client, ctypes.byref(pwfx)))
            try:
                wf = pwfx.contents
                self.rate, self._ch, self._block = int(wf.nSamplesPerSec), int(wf.nChannels), int(wf.nBlockAlign)
                bits, tag = int(wf.wBitsPerSample), int(wf.wFormatTag)
                is_float = tag == 3 or (tag == 0xFFFE and ctypes.cast(pwfx, P(_WFXE)).contents.SubFormat.d1 == 3)
                _ok(_fn(client, 3, ctypes.c_int, ctypes.c_ulong, ctypes.c_longlong, ctypes.c_longlong, P(_WFX),
                        ctypes.c_void_p)(client, 0, self.LOOPBACK, 2_000_000, 0, pwfx, None))
            finally:
                ctypes.windll.ole32.CoTaskMemFree(pwfx)
            if is_float and bits == 32:
                self._dtype, self._scale = np.float32, 1.0
            elif bits == 16:
                self._dtype, self._scale = np.int16, 1 / 32768
            elif bits == 32:
                self._dtype, self._scale = np.int32, 1 / 2147483648
            else:
                raise OSError(0, f"unsupported mix format ({bits} bit)")
            cap = ctypes.c_void_p()
            _ok(_fn(client, 14, P(_GUID), P(ctypes.c_void_p))(
                client, ctypes.byref(_GUID.parse("{C8ADBD64-E71E-48A0-A4DE-185C395CD317}")), ctypes.byref(cap)))
            self._objs.append(cap)
            self._client, self._cap = client, cap
            self._get = _fn(cap, 3, P(P(ctypes.c_ubyte)), P(ctypes.c_uint32), P(ctypes.c_uint32), ctypes.c_void_p,
                            ctypes.c_void_p)
            self._rel = _fn(cap, 4, ctypes.c_uint32)
            self._next = _fn(cap, 5, P(ctypes.c_uint32))
            _ok(_fn(client, 10)(client))
            self._started = True

        def read(self):
            out = []
            n = ctypes.c_uint32()
            _ok(self._next(self._cap, ctypes.byref(n)))
            while n.value:
                data, frames, flags = ctypes.POINTER(ctypes.c_ubyte)(), ctypes.c_uint32(), ctypes.c_uint32()
                _ok(self._get(self._cap, ctypes.byref(data), ctypes.byref(frames), ctypes.byref(flags), None, None))
                f = frames.value
                if flags.value & 2 or not data:              # AUDCLNT_BUFFERFLAGS_SILENT
                    out.append(np.zeros(f, np.float32))
                elif f:
                    raw = np.ctypeslib.as_array(data, shape=(f * self._block,)).view(self._dtype)
                    out.append(raw.reshape(f, self._ch).mean(axis=1).astype(np.float32) * self._scale)
                _ok(self._rel(self._cap, f))
                _ok(self._next(self._cap, ctypes.byref(n)))
            if not out:
                time.sleep(0.01)
                return None, self.rate
            return np.concatenate(out), self.rate

        def close(self):
            try:
                if self._started:
                    _fn(self._client, 11)(self._client)
            except Exception:  # noqa: BLE001
                pass
            for obj in reversed(self._objs):
                try:
                    _fn(obj, 2, restype=ctypes.c_ulong)(obj)
                except Exception:  # noqa: BLE001
                    pass
            self._objs, self._started = [], False
            if self._com:
                ctypes.windll.ole32.CoUninitialize()
                self._com = False


class PulseMonitor:
    """Linux: varsayılan çıkışın 'monitor' kaynağı FFmpeg ile (PulseAudio ve PipeWire-pulse)."""
    rate = 16000

    def __init__(self):
        from .ffmpeg import find_ffmpeg

        ff = find_ffmpeg()
        if not ff:
            raise OSError(0, "ffmpeg not found")
        self._p = subprocess.Popen(
            [ff, "-nostdin", "-loglevel", "error", "-f", "pulse", "-fragment_size", "1280", "-i", "@DEFAULT_MONITOR@",
             "-ac", "1", "-ar", str(self.rate), "-f", "f32le", "-"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self._fd = self._p.stdout.fileno()
        self._rest = b""

    def read(self):
        import select

        ready, _, _ = select.select([self._fd], [], [], 0.1)
        if not ready:
            if self._p.poll() is not None:
                raise OSError(0, "ffmpeg ended")
            return None, self.rate
        chunk = os.read(self._fd, 8192)
        if not chunk:
            raise OSError(0, "ffmpeg ended")
        data = self._rest + chunk
        n = len(data) // 4 * 4
        self._rest = data[n:]
        return np.frombuffer(data[:n], np.float32).copy(), self.rate

    def close(self):
        try:
            self._p.kill()
            self._p.wait(1)
        except Exception:  # noqa: BLE001
            pass


def open_default_source():
    if sys.platform == "win32":
        return WasapiLoopback()
    if sys.platform.startswith("linux"):
        return PulseMonitor()
    raise OSError(0, "system audio capture not supported here")


# ------------------------------------------------------------------------------------------------ dinleyici
class AudioTap:
    """Arka planda dinler; levels()/loud/bass() her an çağrılabilir (kilitli kopya)."""

    def __init__(self, source_factory=None, retry_after: float = 10.0, bands: int = 24):
        self._factory = source_factory or open_default_source
        self._retry = retry_after
        self._an = Analyzer(bands)
        self._lock = threading.Lock()
        self._levels = np.zeros(bands)
        self._loud = False
        self._stop = threading.Event()
        self._thread = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self):
        if self.running:
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="audio-tap", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread is not None:
            self._thread.join(0.5)
        self._thread = None
        with self._lock:
            self._levels = np.zeros_like(self._levels)
            self._loud = False

    def levels(self) -> np.ndarray:
        with self._lock:
            return self._levels.copy()

    @property
    def loud(self) -> bool:
        with self._lock:
            return self._loud

    def bass(self) -> float:
        with self._lock:
            return float(self._levels[:5].max())

    def _run(self):
        fails = 0
        while not self._stop.is_set():
            try:
                src = self._factory()
            except Exception:  # noqa: BLE001  (aygıt yok / desteklenmiyor: bekle, katlanarak yeniden dene)
                fails += 1
                self._stop.wait(min(self._retry * 2 ** (fails - 1), 300.0))
                continue
            opened = time.perf_counter()
            try:
                last = opened
                while not self._stop.is_set():
                    data, rate = src.read()
                    now = time.perf_counter()
                    if data is None or len(data) == 0:          # çalan bir şey yok: zaman sessizlikle ilerlesin
                        data = np.zeros(int((now - last) * rate), np.float32)
                    last = now
                    self._an.feed(data, rate)
                    lv, loud = self._an.levels(), self._an.loud
                    with self._lock:
                        self._levels, self._loud = lv, loud
            except Exception:  # noqa: BLE001  (aygıt değişti / kaynak öldü)
                pass
            finally:
                try:
                    src.close()
                except Exception:  # noqa: BLE001
                    pass
            if self._stop.is_set():
                break
            quick = time.perf_counter() - opened < 2.0
            fails = fails + 1 if quick else 0
            self._stop.wait(min(self._retry * 2 ** (fails - 1), 300.0) if quick else min(1.0, self._retry))
