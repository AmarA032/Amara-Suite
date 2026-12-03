"""Shorts müziği + efektleri: sıfırdan sentez (numpy), telif yok. 120 BPM, La minör (Am F C G), hareketli ama sade.

    python tools/shorts_audio.py upscale   →  build/shorts/upscale/audio.wav

Bölümler ve vuruş anları shorts_story.py'den; uygulama kaydındaki tıklamalar (cap.json olayları) filmdeki anlarına
çevrilip küçük tık sesi olur. Ses seviyesi kısa video platformları için (RMS ≈ -14 dBFS, tepe -1 dBFS).
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import shorts_story as story_mod  # noqa: E402

SR = 48000
RNG = np.random.default_rng(7)


def t_(d):
    return np.arange(int(SR * d)) / SR


def env(t, a, d):
    k = np.clip(t / max(a, 1e-5), 0, 1)
    return k * np.exp(-np.maximum(t - a, 0) / d)


def band(x, lo=0.0, hi=0.0, order=2):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-6
    g = np.ones_like(f)
    if lo:
        g /= np.sqrt(1 + (lo / f) ** (2 * order))
    if hi:
        g /= np.sqrt(1 + (f / hi) ** (2 * order))
    return np.fft.irfft(X * g, len(x))


def noise(n):
    return RNG.standard_normal(n)


def saw(t, f, detune=0.0):
    out = np.zeros_like(t)
    for d in ((0.0,) if not detune else (-detune, 0.0, detune)):
        ph = (t * f * (1 + d)) % 1.0
        out += 2 * ph - 1
    return out / (1 if not detune else 3)


def hz(note: str) -> float:
    names = {"C": -9, "C#": -8, "D": -7, "D#": -6, "E": -5, "F": -4, "F#": -3, "G": -2, "G#": -1, "A": 0, "A#": 1,
             "B": 2}
    n, o = note[:-1], int(note[-1])
    return 440.0 * 2 ** ((names[n] + 12 * (o - 4)) / 12)


# ------------------------------------------------------------------------------------------- sesler
def kick():
    t = t_(0.45)
    f = 45 + 85 * np.exp(-t / 0.045)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * env(t, 0.002, 0.15)
    x += band(noise(len(t)), 1500, 6000) * env(t, 0.0005, 0.004) * 0.45
    return np.tanh(x * 1.6) * 0.55


def clap():
    t = t_(0.35)
    n = band(noise(len(t)), 900, 4200)
    e = sum(env(np.maximum(t - d, 0), 0.0008, 0.012) * (t >= d) for d in (0.0, 0.011, 0.022))
    return n * (e * 0.7 + env(np.maximum(t - 0.03, 0), 0.002, 0.11) * (t >= 0.03) * 0.5) * 0.8


def hat(open_=False):
    t = t_(0.3 if open_ else 0.06)
    return band(noise(len(t)), 7000, 15000) * env(t, 0.0005, 0.09 if open_ else 0.016) * 0.5


def bass(f, d):
    t = t_(d)
    x = saw(t, f) * 0.6 + np.sin(2 * np.pi * f * t) * 0.8
    k = np.exp(-t / 0.08)                                     # vuruşta parlak, sonra koyulaşır
    x = band(x, 0, 1000) * k + band(x, 0, 360) * (1 - k)
    return x * env(t, 0.004, d * 0.8) * 0.32


def pluck(f, d=0.28):
    t = t_(d)
    x = saw(t, f, 0.004) * 0.5 + np.sin(2 * np.pi * f * 2 * t) * 0.2
    k = np.exp(-t / 0.05)
    x = band(x, 200, 6500) * k + band(x, 200, 2500) * (1 - k)
    return x * env(t, 0.002, 0.11) * 0.62


def pad(freqs, d, bright=1800):
    t = t_(d)
    x = sum(saw(t, f, 0.006) for f in freqs) / len(freqs)
    x = band(x, 120, bright)
    fade = np.minimum(1, t / 0.25) * np.minimum(1, (d - t) / 0.3)
    return x * fade * 0.6


def riser(d):
    t = t_(d)
    k = t / d
    n = noise(len(t))
    lo = band(n, 300, 1200)
    hi = band(n, 2500, 9000)
    x = lo * (1 - k) + hi * k
    tone = np.sin(2 * np.pi * np.cumsum(220 + 660 * k ** 2) / SR) * 0.15
    return (x * 0.5 + tone) * k ** 2 * 0.6


def impact(big=True):
    t = t_(2.5 if big else 1.2)
    f = 38 + 70 * np.exp(-t / 0.06)
    boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * env(t, 0.003, 0.7 if big else 0.3)
    crash = band(noise(len(t)), 3000, 14000) * env(t, 0.002, 0.9 if big else 0.35) * 0.35
    body = band(noise(len(t)), 80, 900) * env(t, 0.001, 0.08) * 0.6
    return np.tanh((boom * 0.7 + crash * 1.4 + body) * 1.2) * (0.9 if big else 0.55)


def whoosh(d=0.45):
    t = t_(d)
    k = t / d
    x = band(noise(len(t)), 600, 7000) * np.sin(np.pi * k) ** 2
    return x * 0.35


def tick():
    t = t_(0.05)
    return (band(noise(len(t)), 2500, 9000) * env(t, 0.0003, 0.006) + np.sin(2 * np.pi * 2200 * t)
            * env(t, 0.0003, 0.012) * 0.4) * 0.5


def chime():
    t = t_(1.6)
    x = sum(a * np.sin(2 * np.pi * f * t) * env(t, 0.004, d) for f, a, d in
            ((hz("A5"), 0.5, 0.6), (hz("E6"), 0.35, 0.45), (hz("A6"), 0.25, 0.35), (hz("C#7"), 0.12, 0.25)))
    return x * 0.35


def reverb(x, seconds=1.6, decay=0.45, wet=0.22, seed=3):
    t = t_(seconds)
    irs = []
    for s in (seed, seed + 7):
        ir = np.random.default_rng(s).standard_normal(len(t)) * np.exp(-t / decay)
        ir = band(ir, 150, 7000)
        ir[: int(0.012 * SR)] = 0
        irs.append(ir / np.sqrt(np.sum(ir * ir)))
    n = len(x) + len(t) - 1
    nf = 1 << (n - 1).bit_length()
    out = []
    for ir in irs:
        out.append(np.fft.irfft(np.fft.rfft(x, nf) * np.fft.rfft(ir, nf), nf)[: len(x)] * wet * 2)
    return np.stack(out, 1)


# ------------------------------------------------------------------------------------------- düzenleme
def build(story, out: Path):
    dur = story["dur"]
    cues = story["cues"]
    B = story_mod.BEAT
    N = int(SR * (dur + 0.5))
    mix = {k: np.zeros(N) for k in ("drums", "bass", "pad", "lead", "fx")}
    kicks = []

    def add(bus, x, at, gain=1.0):
        i = int(at * SR)
        if i >= N:
            return
        n = min(len(x), N - i)
        mix[bus][i:i + n] += x[:n] * gain

    chords = [["A2", ["A3", "C4", "E4"]], ["F2", ["F3", "A3", "C4"]], ["C2", ["C3", "E3", "G3"]],
              ["G2", ["G3", "B3", "D4"]]]
    full = [(cues["drop"], cues["app"]), (cues["wipes"][0] - 0.8, cues["facts"])]
    app_ = (cues["app"], cues["wipes"][0] - 0.8)
    K = kick()
    for bar in range(int(dur / (4 * B)) + 1):
        b0 = bar * 4 * B
        root, notes = chords[bar % 4]
        in_full = any(a <= b0 < c for a, c in full)
        in_app = app_[0] <= b0 < app_[1]
        intro = b0 < cues["drop"]
        breakdown = cues["facts"] <= b0 < cues["outro"]
        outro = b0 >= cues["outro"]
        # pad her yerde (girişte kapalı filtre açılır, kırılmada öne çıkar)
        bright = 700 + 1500 * min(1, b0 / cues["drop"]) if intro else (2600 if breakdown else 1900)
        add("pad", pad([hz(n) for n in notes], 4 * B + 0.3, bright), b0, (1.0 if intro else 1.3 if breakdown else 0.8))
        if outro:
            continue
        for beat in range(4):
            tb = b0 + beat * B
            if (in_full or in_app) and not breakdown:
                add("drums", K, tb)
                kicks.append(tb)
                if beat in (1, 3):
                    add("drums", clap(), tb, 0.8 if in_full else 0.6)
                for s in range(2 if in_app else 4):           # hi-hat: tam bölümde 16'lık, uygulamada 8'lik
                    add("drums", hat(open_=(s == 2 and beat == 3 and in_full)), tb + s * B / (2 if in_app else 4),
                        0.9 if s % 2 == 0 else 0.6)
                for e in range(2):                            # bas: 8'lik, kökte
                    add("bass", bass(hz(root), B / 2 * 0.9), tb + e * B / 2, 1.0)
            if in_full:                                       # pluck arpej (16'lık)
                arp = [notes[0], notes[1], notes[2], notes[1]]
                for s in range(4):
                    f = hz(arp[s][:-1] + str(int(arp[s][-1]) + 1))
                    add("lead", pluck(f), tb + s * B / 4, 0.8 if s == 0 else 0.55)
        if intro and bar == int((cues["drop"] - 1.0) / (4 * B)):   # giriş sonu: hızlanan trampet
            for i in range(16):
                at = cues["drop"] - 1.0 + i * (1.0 / 16)
                if at < cues["drop"]:
                    add("drums", clap(), at, 0.15 + 0.5 * i / 16)
    # efektler
    r0, r1 = cues["riser"]
    add("fx", riser(r1 - r0), r0, 0.9)
    add("fx", impact(True), cues["drop"], 1.0)
    for w in cues["wipes"]:
        add("fx", whoosh(0.5), w - 0.45, 0.9)
        add("fx", impact(False), w, 0.7)
    add("fx", whoosh(0.6), cues["app"] - 0.5, 0.8)
    add("fx", riser(1.2), cues["outro"] - 1.2, 0.6)
    add("fx", impact(True), cues["outro"], 0.95)
    root, notes = chords[0]
    add("pad", pad([hz(n) for n in notes] + [hz("A4")], 3.3, 3200), cues["outro"], 1.1)
    for f0, f1, *_ in story["app"][1:]:                       # uygulama parçaları arası küçük süpürme
        add("fx", whoosh(0.3), f0 - 0.2, 0.45)
    cap = ROOT / "build" / "shorts" / story["name"] / "cap.json"
    if cap.exists():                                          # kayıttaki tıklamalar filmdeki anlarında
        ev = json.loads(cap.read_text(encoding="utf-8"))["events"]
        for k in story.get("clicks", ("drop", "preset", "scale", "preview", "start")):
            if k in ev:
                ft = story_mod.app_time(story, ev[k])
                if ft is not None:
                    add("fx", tick(), ft, 0.9)
        if "finish" in ev:
            ft = story_mod.app_time(story, ev["finish"])
            if ft is not None:
                add("fx", chime(), ft, 0.8)
    # sidechain: kick vurunca pad ve bas bir an çekilir (pompalama)
    duck = np.ones(N)
    dt = t_(0.32)
    shape = 1 - 0.55 * np.exp(-dt / 0.09)
    for kt in kicks:
        i = int(kt * SR)
        n = min(len(shape), N - i)
        duck[i:i + n] = np.minimum(duck[i:i + n], shape[:n])
    mix["pad"] *= duck
    mix["bass"] *= 0.6 + 0.4 * duck
    # stereo + yankı
    dry = mix["drums"] * 0.9 + mix["bass"] * 0.8 + mix["pad"] * 1.2 + mix["lead"] * 0.9 + mix["fx"] * 0.85
    dry = band(dry, 32, 0)                                    # telefonun çalamadığı en alt uç boşa yer kaplamasın
    st = np.stack([dry, dry], 1)
    st[:, 0] += mix["lead"] * 0.12
    st[:, 1] -= mix["lead"] * 0.06
    st += reverb(mix["pad"] * 0.6 + mix["lead"] * 0.8 + mix["fx"] * 0.5, 1.8, 0.5, 0.22)
    end = int(SR * dur)
    fade = int(SR * 1.2)
    st = st[: end]
    st[-fade:] *= np.linspace(1, 0, fade)[:, None]
    st = st[int(SR * 0.0):]
    # seviye: RMS -14 dBFS, yumuşak tavan, tepe -1 dBFS
    rms = np.sqrt(np.mean(st ** 2)) + 1e-9
    st *= 10 ** (-14 / 20) / rms
    st = np.tanh(st * 1.1) / 1.1
    st *= 10 ** (-1 / 20) / max(1e-9, np.max(np.abs(st)))
    pcm = (np.clip(st, -1, 1) * 32767).astype("<i2")
    out.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    lv = 20 * np.log10(np.sqrt(np.mean(st ** 2)))
    print(f"ok: {out}  {len(st) / SR:.1f} s, RMS {lv:.1f} dBFS")


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "upscale"
    s = story_mod.STORIES[name]
    build(s, ROOT / "build" / "shorts" / name / "audio.wav")
