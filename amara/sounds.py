"""Arayüz sesleri: sinematik set (2.1) + Ayarlar'dan seçilen 'Klasik' set (2.0'daki kısa tıklar).

- Hepsi ilk kullanımda numpy ile sentezlenir (ek dosya / kütüphane yok): katmanlı gövde + filtrelenmiş gürültüden
  'hava' ve doku + stereo oda yankısı. Ses seviyesi dosyaya işlenir, WAV olarak önbelleğe yazılır.
- Windows'ta winsound ile asenkron, Linux'ta paplay / pw-play / aplay ile çalınır.
- Yalnız butonların 'pressed' sinyaline bağlanılır (uygulama geneli olay süzgeci yok).
- Önbellek dosya adında sürüm var: ses tasarımı değişince eski dosyalar kullanılmaz, silinir.
"""
import math

import sys
import time
import wave

from .paths import data_dir
from .settings import settings

SR = 44100
VERSION = "c1"                  # sinematik set; tasarım değişince artır (eski önbellek dosyaları silinir)
_last = {}
_cache = {}


# ------------------------------------------------------------------------------------------------ yapı taşları
def _np():
    import numpy as np

    return np


def _t(dur):
    np = _np()
    return np.arange(int(SR * dur)) / SR


def _env(t, attack, decay):
    """Yumuşak (S eğrili) atak, sonra üstel sönüm."""
    np = _np()
    a = np.clip(t / max(attack, 1e-5), 0.0, 1.0)
    return a * a * (3 - 2 * a) * np.exp(-np.maximum(t - attack, 0.0) / decay)


def _noise(n, seed):
    return _np().random.default_rng(seed).standard_normal(n)


def _shape(x, lo=0.0, hi=0.0, order=2):
    """Frekans alanında yumuşak bant geçiren (Butterworth benzeri genlik eğrisi)."""
    np = _np()
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-6
    g = np.ones_like(f)
    if lo:
        g /= np.sqrt(1 + (lo / f) ** (2 * order))
    if hi:
        g /= np.sqrt(1 + (f / hi) ** (2 * order))
    return np.fft.irfft(X * g, len(x))


def _tone(t, f, detune=0.0):
    """f sabit ya da t boyunda dizi (perde kayması); detune: hafif koro için ikinci ses (oran)."""
    np = _np()
    f = np.broadcast_to(np.asarray(f, dtype=float), t.shape)
    ph = 2 * np.pi * np.cumsum(f) / SR
    if not detune:
        return np.sin(ph)
    return 0.5 * (np.sin(ph * (1 + detune)) + np.sin(ph * (1 - detune) + 1.3))


def _conv(x, ir):
    np = _np()
    n = len(x) + len(ir) - 1
    nf = 1 << (n - 1).bit_length()
    return np.fft.irfft(np.fft.rfft(x, nf) * np.fft.rfft(ir, nf), nf)[:n]


def _ir(seconds, decay, seed, bright):
    np = _np()
    t = _t(seconds)
    ir = _noise(len(t), seed) * np.exp(-t / decay)
    ir = _shape(ir, 120.0, bright)
    ir[:int(0.011 * SR)] = 0.0                        # küçük ön gecikme: ses önce, oda sonra
    return ir / math.sqrt(float(np.sum(ir * ir)) + 1e-12)


def _space(x, seconds=1.2, decay=0.35, wet=0.2, bright=6500.0):
    """Mono sesi stereo odaya koyar (iki kanal farklı yankı: genişlik)."""
    np = _np()
    left = _conv(x, _ir(seconds, decay, 11, bright))
    right = _conv(x, _ir(seconds, decay, 23, bright))
    dry = np.zeros(len(left))
    dry[:len(x)] = x
    return np.stack([dry + left * wet * 2.2, dry + right * wet * 2.2], axis=1)


def _at(x, sec, total):
    """x'i total uzunlukta bir dizide sec anına yerleştir."""
    np = _np()
    out = np.zeros(total)
    i = int(sec * SR)
    n = min(len(x), total - i)
    if n > 0:
        out[i:i + n] = x[:n]
    return out


# ------------------------------------------------------------------------------------------------ sesler
def _pop():
    """Düğme: yumuşak, dokunsal tık. Hafif bir gövde + çok kısa bir çıtırtı, küçük bir oda."""
    t = _t(0.07)
    body = _tone(t, 150 + 70 * _np().exp(-t / 0.010)) * _env(t, 0.0012, 0.016)
    click = _shape(_noise(len(t), 3), 2400, 7500) * _env(t, 0.0003, 0.0022) * 0.30
    return _space(body * 0.9 + click, 0.5, 0.10, 0.10)


def _nav():
    """Sayfa geçişi: havadan geçen kısa 'fşşt' (alçak bant söner, tiz bant belirir: yukarı süzülme) + çok hafif alt."""
    np = _np()
    t = _t(0.30)
    n = _noise(len(t), 5)
    rise = np.clip(t / 0.30, 0, 1)
    swell = np.sin(np.pi * np.clip(t / 0.30, 0, 1)) ** 2 * (0.6 + 0.4 * rise)
    low = _shape(n, 350, 1300) * (1 - rise)
    high = _shape(n, 1500, 5200) * rise
    sub = _tone(t, 72) * _env(t, 0.03, 0.08) * 0.20
    return _space((low * 0.8 + high * 0.6) * swell * 0.55 + sub, 0.9, 0.22, 0.22, 7000)


def _tick():
    """Küçük, net çıt (sayaç, hesap makinesi)."""
    t = _t(0.03)
    x = (_shape(_noise(len(t), 9), 3000, 9500) * _env(t, 0.0002, 0.0014)
         + 0.35 * _tone(t, 3100) * _env(t, 0.0003, 0.004))
    return _space(x, 0.4, 0.08, 0.08)


def _drop():
    """Dosya bırakıldı: cama hafif vuruş (uyumsuz tiz kısmi sesler) + altında yumuşak iniş, yankılı."""
    np = _np()
    t = _t(0.9)
    glass = sum(a * _tone(t, f) * _env(t, 0.0008, d) for f, a, d in
                ((1760, 1.0, 0.34), (2797, 0.50, 0.21), (4171, 0.28, 0.13), (5880, 0.14, 0.07)))
    thump = _tone(t, 62 + 30 * np.exp(-t / 0.02)) * _env(t, 0.002, 0.07) * 0.70
    land = _shape(_noise(len(t), 13), 60, 700) * _env(t, 0.001, 0.025) * 0.25
    return _space(glass * 0.30 + thump + land, 1.6, 0.48, 0.30, 7500)


def _bloom(notes, dur, sub=True, air=0.08, seed=17):
    """Sinematik açılış: (isteğe bağlı) derin, yumuşak darbe + üstünde hafifçe dağılarak açılan akor + tizde hava."""
    np = _np()
    t = _t(dur)
    total = len(t)
    x = np.zeros(total)
    if sub:
        x += _tone(t, 46 + 44 * np.exp(-t / 0.05)) * _env(t, 0.004, 0.42) * 0.95
        x += _shape(_noise(total, seed), 35, 380) * _env(t, 0.002, 0.10) * 0.35
    for k, (f, a) in enumerate(notes):                  # notalar 18 ms arayla (hafif arp), tizler daha kısa söner
        d = 1.5 * (220.0 / f) ** 0.35
        tk = _t(dur - 0.018 * k)
        note = (_tone(tk, f, detune=0.0022) + 0.14 * _tone(tk, 2 * f)) * _env(tk, 0.06 + 0.01 * k, d) * a
        x += _at(note, 0.018 * k, total)
    x += _shape(_noise(total, seed + 1), 5200, 12500) * _env(t, 0.09, 0.55) * air
    return _space(x * 0.55, 2.6, 0.95, 0.40, 8000)


def _done():
    """İş bitti (ufuk parlamasıyla aynı an): derin darbe + Re maj9 akor açılır."""
    return _bloom([(293.66, 0.55), (440.0, 0.50), (554.37, 0.42), (659.26, 0.38), (880.0, 0.30), (1479.98, 0.12)], 3.2)


def _success():
    """Küçük başarı (yazı-tura, rastgele seçim): darbesiz, kısa, parlak akor."""
    return _bloom([(659.26, 0.5), (830.61, 0.42), (987.77, 0.36), (1318.5, 0.22)], 1.7, sub=False, air=0.05, seed=29)


def _error():
    """Hata: sert değil; alçak, boğuk çift vuruş (hafif uyumsuz)."""
    np = _np()
    t = _t(0.7)
    total = len(t)
    x = np.zeros(total)
    for at in (0.0, 0.13):
        tt = _t(0.45)
        hit = (_tone(tt, 112 - 20 * (1 - np.exp(-tt / 0.06))) * _env(tt, 0.002, 0.075)
               + 0.45 * _tone(tt, 158) * _env(tt, 0.002, 0.05)
               + _shape(_noise(len(tt), 31), 150, 900) * _env(tt, 0.001, 0.018) * 0.30)
        x += _at(hit, at, total)
    return _space(x * 0.8, 0.9, 0.22, 0.16, 4500)


def _alarm():
    """Pomodoro: yankılı çan vuruşları (çanın uyumsuz kısmi sesleri, her vuruşta kısa bir darbe)."""
    np = _np()
    dur = 3.0
    total = int(SR * dur)
    x = np.zeros(total)
    f0 = 659.26
    for i, at in enumerate((0.0, 0.62, 1.24)):
        tt = _t(dur - at)
        bell = sum(a * _tone(tt, f0 * r) * _env(tt, 0.002, d) for r, a, d in
                   ((0.5, 0.35, 1.6), (1.0, 1.0, 1.2), (1.19, 0.45, 0.8), (1.5, 0.35, 0.7), (2.0, 0.40, 0.55),
                    (2.74, 0.22, 0.32), (3.76, 0.12, 0.18)))
        strike = _shape(_noise(len(tt), 41 + i), 1500, 8000) * _env(tt, 0.0005, 0.006) * 0.4
        x += _at((bell * 0.30 + strike) * (1.0 - 0.12 * i), at, total)
    return _space(x, 2.2, 0.75, 0.32, 7000)


def _mew(f_start, f_peak, f_end, dur):
    """UwU modu 'nya' (oyunbaz kalması bilerek): perde önce yükselir sonra iner, hafif titrer."""
    def make():
        np = _np()
        n = int(SR * dur)
        t = np.arange(n) / SR
        x = np.minimum(1.0, t / dur)
        f = np.where(x < 0.35, f_start + (f_peak - f_start) * np.sin(np.minimum(x / 0.35, 1) * np.pi / 2),
                     f_peak + (f_end - f_peak) * np.clip((x - 0.35) / 0.65, 0, 1) ** 1.4)
        f = f * (1 + 0.025 * np.sin(2 * np.pi * 7 * t))
        ph = 2 * np.pi * np.cumsum(f) / SR
        env = np.minimum(1.0, t / 0.012) * np.where(x < 0.55, 1.0, np.clip(1 - (x - 0.55) / 0.45, 0, 1) ** 1.6)
        y = env * (np.sin(ph) + 0.45 * np.sin(2 * ph) + 0.22 * np.sin(3 * ph) + 0.1 * np.sin(4 * ph)) / 1.5
        return np.stack([y, y], axis=1)                # yankısız, kısa ve sevimli kalsın
    return make


# ad → (üretici, tepe seviyesi). Seviyeler eski setle benzer yükseklikte (ayarlardaki ses düzeyi aynı hissettirsin)
SPECS = {
    "pop": (_pop, 0.50),
    "nav": (_nav, 0.42),
    "tick": (_tick, 0.34),
    "drop": (_drop, 0.45),
    "done": (_done, 0.62),
    "success": (_success, 0.55),
    "error": (_error, 0.55),
    "alarm": (_alarm, 0.78),
    "nya": (_mew(620, 1180, 760, 0.22), 0.45),
    "nya2": (_mew(780, 1420, 980, 0.18), 0.42),
}


# ------------------------------------------------------------------------------------------------ klasik set
# 2.0'daki kısa, kuru tıklar (Ayarlar → Ses tarzı → Klasik). Kod 2.0'dakiyle aynı: mono, 22050 Hz, örnek örnek
# üretilir (numpy gerekmez). Kullanıcılar menü geçişindeki yeni 'fşşt' sesi yerine eskisini istedi.
CLASSIC_SR = 22050
CLASSIC_VERSION = "k1"


def _k_thock(f0, f1, tau, harm=0.25):
    def gen(i):
        t = i / CLASSIC_SR
        f = f1 + (f0 - f1) * math.exp(-t / (tau * 0.6))
        env = math.exp(-t / tau) * min(1.0, t / 0.002)
        return env * (math.sin(2 * math.pi * f * t) + harm * math.sin(4 * math.pi * f * t))
    return gen


def _k_chime(notes, step, tau):
    def gen(i):
        t = i / CLASSIC_SR
        out = 0.0
        for k, f in enumerate(notes):
            tk = t - k * step
            if tk >= 0:
                out += math.exp(-tk / tau) * min(1.0, tk / 0.004) * math.sin(2 * math.pi * f * tk)
        return out / len(notes) * 1.6
    return gen


def _k_glass_tap():
    def gen(i):
        t = i / CLASSIC_SR
        att = min(1.0, t / 0.0015)
        return att * (0.55 * math.exp(-t / 0.022) * math.sin(2 * math.pi * 1850 * t)
                      + 0.30 * math.exp(-t / 0.011) * math.sin(2 * math.pi * 2960 * t)
                      + 0.45 * math.exp(-t / 0.035) * math.sin(2 * math.pi * 430 * t))
    return gen


# ad → (süre sn, üretici, tepe seviyesi). Burada olmayan sesler (UwU 'nya') iki tarzda da aynı.
CLASSIC = {
    "drop": (0.16, _k_glass_tap(), 0.30),
    "done": (1.15, _k_chime([784, 1175, 1568], 0.045, 0.32), 0.26),
    "tick": (0.05, _k_thock(2400, 1500, 0.008), 0.35),
    "pop": (0.09, _k_thock(900, 420, 0.022), 0.55),
    "nav": (0.10, _k_thock(620, 380, 0.030), 0.50),
    "success": (0.42, _k_chime([660, 880, 1320], 0.07, 0.11), 0.55),
    "error": (0.30, _k_chime([330, 247], 0.11, 0.09), 0.60),
    "alarm": (1.40, _k_chime([784, 988, 1175, 1568, 1175, 1568], 0.16, 0.30), 0.70),
}


def style() -> str:
    return "classic" if settings.get("sound_style") == "classic" else "new"


def _classic_samples(name: str, gain: float) -> list:
    """Klasik ses: 2.0'daki gibi, son 10 ms'de doğrusal sönüş, -1..1 arasına kırpılmış."""
    dur, gen, _amp = CLASSIC[name]
    n = int(CLASSIC_SR * dur)
    return [max(-1.0, min(1.0, gen(i) * gain * min(1.0, (n - i) / (CLASSIC_SR * 0.01)))) for i in range(n)]


def _write_classic(path, name: str, gain: float):
    import struct

    frames = b"".join(struct.pack("<h", int(v * 32767)) for v in _classic_samples(name, gain))
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(CLASSIC_SR)
        w.writeframes(frames)


def render(name: str, kind: str = "new"):
    """Sesin ham hâli (stereo, -1..1 arası, tepe = 1) — önizleme ve denetim için. kind="classic": mono 22050 Hz
    örnekleri iki kanala çoğaltılmış hâli (kendi örnekleme hızında)."""
    np = _np()
    if kind == "classic" and name in CLASSIC:
        x = np.asarray(_classic_samples(name, 1.0))
        return np.stack([x, x], axis=1) / (float(np.max(np.abs(x))) + 1e-9)
    x = SPECS[name][0]()
    fade = min(len(x), int(0.03 * SR))
    x[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None]
    return x / (float(np.max(np.abs(x))) + 1e-9)


def _prune(folder):
    """Önceki ses tasarımlarından kalan önbellek dosyalarını sil (iki güncel tarzın dosyaları kalır)."""
    try:
        for f in folder.glob("*.wav"):
            if f"_{VERSION}_" not in f.name and f"_{CLASSIC_VERSION}_" not in f.name:
                f.unlink(missing_ok=True)
    except OSError:
        pass


def write_wav(path, x, gain: float):
    np = _np()
    pcm = (np.clip(x * gain, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def _file_for(name: str, volume: int, kind: str = "new"):
    kind = "classic" if kind == "classic" and name in CLASSIC else "new"
    key = (kind, name, volume)
    if key in _cache:
        return _cache[key]
    folder = data_dir() / "sounds"
    folder.mkdir(parents=True, exist_ok=True)
    if not _cache:
        _prune(folder)
    if kind == "classic":
        path = folder / f"{name}_{CLASSIC_VERSION}_{volume}.wav"
        if not path.exists():
            _write_classic(path, name, CLASSIC[name][2] * (volume / 100.0) * 0.9)
    else:
        path = folder / f"{name}_{VERSION}_{volume}.wav"
        if not path.exists():
            write_wav(path, render(name), SPECS[name][1] * (volume / 100.0) * 0.9)
    _cache[key] = str(path)
    return _cache[key]


_player = None


def _linux_player():
    """Linux: PulseAudio/PipeWire 'paplay', yoksa ALSA 'aplay' (ikisi de çoğu dağıtımda hazır)."""
    global _player
    if _player is None:
        import shutil

        _player = next((p for p in ("paplay", "pw-play", "aplay") if shutil.which(p)), "")
    return _player


def play(name: str, min_gap: float = 0.04, force: bool = False):
    if name in ("pop", "nav") and settings.get("uwu"):   # UwU modu: tık sesleri yerine 'nya'
        import random

        name = random.choice(("nya", "nya2"))
    if name not in SPECS:
        return
    if not force and not settings.get("ui_sounds"):
        return
    now = time.monotonic()
    if now - _last.get(name, 0) < min_gap:
        return
    _last[name] = now
    try:
        vol = int(settings.get("ui_volume") or 0)
        if vol <= 0:
            return
        path = _file_for(name, max(5, min(100, vol // 5 * 5)), style())
        if sys.platform == "win32":
            import winsound

            winsound.PlaySound(path, winsound.SND_FILENAME | winsound.SND_ASYNC | winsound.SND_NODEFAULT)
        elif _linux_player():
            import subprocess

            args = [_linux_player(), path] if _linux_player() != "aplay" else ["aplay", "-q", path]
            subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    except Exception:
        pass


def attach(root):
    """root içindeki tüm butonlara tık sesi bağlar (silent=True olanlar hariç)."""
    from PySide6.QtWidgets import QAbstractButton

    for btn in root.findChildren(QAbstractButton):
        if btn.property("_snd") or btn.property("silent"):
            continue
        btn.setProperty("_snd", True)
        btn.pressed.connect(lambda: play("pop"))
