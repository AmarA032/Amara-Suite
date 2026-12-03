"""Tanıtım filminin müziği ve efektleri — tamamen sentez (hazır ses / telifli müzik yok).

Sakin, sinematik ambient: 72 BPM, Re majör. Yavaş açılan pad akorları (Dmaj9 → Bm9 → Gmaj9 → A6/9 → Dmaj9 → G → D),
derin alt ses, sahnelerde yumuşak bir nabız ve ince kristal notalar; açılışta ufuk yanarken yükselen hava, kapanışta
büyük bir 'gün doğumu' akoru. Efektler filmin anlarına oturur (make_film.CUES): dosya damlası, iş bitti, büyüteç.

    python tools/film_audio.py   →  build/film/soundtrack.wav (44.1 kHz stereo)
"""
import json
import os
import shutil
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
BASE = ROOT / "build" / "film"
BEAT = 60 / 72


def hz(name: str) -> float:
    notes = {"C": -9, "C#": -8, "D": -7, "D#": -6, "E": -5, "F": -4, "F#": -3, "G": -2, "G#": -1, "A": 0, "A#": 1, "B": 2}
    n, o = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((notes[n] + 12 * (o - 4)) / 12)


# (başlangıç sn, süre, notalar) — akorlar yavaşça birbirine geçer
CHORDS = [
    (0.0, 6.9, ["D3", "A3", "E4", "F#4", "C#5"]),
    (6.67, 6.9, ["B2", "F#3", "D4", "A4", "C#5"]),
    (13.33, 6.9, ["G2", "D3", "B3", "F#4", "A4"]),
    (20.0, 6.9, ["A2", "E3", "C#4", "F#4", "B4"]),
    (26.67, 6.9, ["D3", "A3", "E4", "F#4", "C#5"]),
    (33.33, 6.67, ["G2", "D3", "B3", "F#4", "A4", "D5"]),
]


def build(path: Path):
    import numpy as np

    import make_film as F
    from amara import sounds as S

    sr = S.SR
    n = int(F.DUR * sr)
    t = np.arange(n) / sr
    L = np.zeros(n)
    R = np.zeros(n)

    def add(x, at, gain=1.0, pan=0.0):
        """x: mono (n,) ya da stereo (n,2); at sn'de başlar."""
        i = int(at * sr)
        if i >= n:
            return
        if x.ndim == 1:
            x = np.stack([x * (1 - max(0, pan)), x * (1 + min(0, pan))], 1)
        m = min(len(x), n - i)
        L[i:i + m] += x[:m, 0] * gain
        R[i:i + m] += x[:m, 1] * gain

    # ---------------------------------------------------------------- pad: yumuşak, filtreli, geniş
    for k, (a, d, notes) in enumerate(CHORDS):
        tt = np.arange(int((d + 2.5) * sr)) / sr
        env = np.clip(tt / 1.6, 0, 1) ** 1.5 * np.clip((d + 2.5 - tt) / 2.4, 0, 1)
        if k == 0:                                                   # açılış: ufuk yanarken yavaşça gelir
            env *= np.clip((tt - 0.8) / 2.6, 0, 1)
        voice = np.zeros_like(tt)
        for j, nm in enumerate(notes):
            f = hz(nm)
            for det in (-0.0035, 0.0, 0.0035):
                ph = 2 * np.pi * f * (1 + det) * tt + j * 1.7 + det * 400
                harm = sum(np.sin(h * ph) / h ** 1.35 for h in range(1, 9))      # 8 armonik: sıcak ama açık
                voice += harm * (0.5 if det else 0.8) / (1 + 0.25 * j)
        shimmer = np.zeros_like(tt)                                  # bir oktav yukarıda ince parıltı katmanı
        for j, nm in enumerate(notes[2:]):
            shimmer += np.sin(2 * np.pi * hz(nm) * 2 * tt + j) * (0.5 + 0.5 * np.sin(tt * (0.7 + 0.2 * j)))
        voice = S._shape(voice * env, 70, 5500) + S._shape(shimmer * env, 400, 9000) * 0.55
        st = S._space(voice, 2.4, 0.9, 0.42, 9000)
        add(st, a, 0.050)
    # ---------------------------------------------------------------- derin alt ses (kök), sahnelerde nabızla
    roots = [(c[0], c[1], hz(c[2][0]) / 2) for c in CHORDS]
    for a, d, f in roots:
        tt = np.arange(int((d + 1.5) * sr)) / sr
        env = np.clip(tt / 1.2, 0, 1) * np.clip((d + 1.5 - tt) / 1.4, 0, 1)
        add(np.sin(2 * np.pi * f * tt) * env, a, 0.055)
    s0, s1 = 8.6, F.OUTRO + 0.2
    beat_t = np.arange(s0, s1, 2 * BEAT)
    for bt in beat_t:                                               # yumuşak 'keçe' vuruş (1. ve 3. vuruş)
        tt = np.arange(int(0.6 * sr)) / sr
        kick = np.sin(2 * np.pi * np.cumsum(46 + 40 * np.exp(-tt / 0.03)) / sr) * np.exp(-tt / 0.22) * np.clip(tt / 0.004, 0, 1)
        fade = min(1.0, (bt - s0) / 2.0, (s1 - bt) / 1.5)
        add(kick, bt, 0.14 * max(0.0, fade))
    # ---------------------------------------------------------------- kristal notalar (sekizlik, sahneler boyunca)
    arp_t = np.arange(s0 + 0.4, s1 - 0.6, BEAT / 2)
    rng = np.random.default_rng(4)
    for i, at in enumerate(arp_t):
        chord = next(c for c in reversed(CHORDS) if c[0] <= at)[2]
        nm = chord[2 + (i * 3) % (len(chord) - 2)]
        f = hz(nm) * 4                                              # kristal: iki oktav yukarı (1.2-2.2 kHz)
        tt = np.arange(int(1.1 * sr)) / sr
        bell = (np.sin(2 * np.pi * f * tt) + 0.30 * np.sin(2 * np.pi * 2.01 * f * tt) * np.exp(-tt / 0.25)
                + 0.10 * np.sin(2 * np.pi * 3.0 * f * tt) * np.exp(-tt / 0.12)) * np.exp(-tt / 0.55) * np.clip(tt / 0.003, 0, 1)
        fade = min(1.0, (at - s0) / 3.0, (s1 - at) / 2.0)
        add(S._space(bell, 1.4, 0.5, 0.35, 9000), at, 0.040 * max(0.0, fade) * (0.75 + 0.5 * rng.random()), pan=0.55 if i % 2 else -0.55)
    # ---------------------------------------------------------------- açılış: ufuk yanarken yükselen hava + alt
    tt = np.arange(int(4.5 * sr)) / sr
    air = S._shape(S._noise(len(tt), 7), 900, 7000) * (np.clip(tt / 2.8, 0, 1) ** 2) * np.clip((4.5 - tt) / 1.6, 0, 1)
    sub = np.sin(2 * np.pi * np.cumsum(32 + 14 * np.clip(tt / 3, 0, 1)) / sr) * np.clip(tt / 2.5, 0, 1) * np.clip((4.5 - tt) / 1.5, 0, 1)
    add(S._space(air * 0.5, 1.8, 0.6, 0.35), 0.2, 0.05)
    add(sub, 0.2, 0.09)
    add(S._success(), 2.05, 0.07)                                  # logo belirirken ince parıltı
    tt = np.arange(int((s1 - s0) * sr)) / sr                       # sahneler boyunca çok hafif 'hava' (tizde ipeksi doku)
    sheen = S._shape(S._noise(len(tt), 21), 3500, 12000) * (0.6 + 0.4 * np.sin(tt * 0.5))
    sheen *= np.clip(tt / 3, 0, 1) * np.clip((s1 - s0 - tt) / 3, 0, 1)
    add(np.stack([sheen, np.roll(sheen, 997)], 1), s0, 0.016)
    # ---------------------------------------------------------------- geçişler: her sahneden önce hafif hava
    for sc in F.SCENES:
        tt = np.arange(int(1.2 * sr)) / sr
        sw = S._shape(S._noise(len(tt), int(sc[1] * 10)), 500, 4500) * np.sin(np.pi * np.clip(tt / 1.2, 0, 1)) ** 2
        add(S._space(sw, 1.2, 0.4, 0.3), sc[1] - 0.75, 0.020)
    # ---------------------------------------------------------------- efektler (filmle aynı an)
    add(S._drop(), F.CUES["drop"], 0.30)
    add(S._done(), F.CUES["finish"], 0.36)
    add(S._tick(), F.CUES["loupe"], 0.10)
    # ---------------------------------------------------------------- kapanış: gün doğumu
    add(S._bloom([(146.83, 0.6), (220.0, 0.5), (293.66, 0.45), (369.99, 0.4), (440.0, 0.35), (554.37, 0.25),
                  (739.99, 0.12)], 6.0), F.CUES["outro"], 0.42)
    # ---------------------------------------------------------------- toparla: yumuşak tavan, -1 dB tepe, sonda kararış
    mix = np.stack([L, R], 1)
    fade = np.clip((F.DUR - t) / 1.6, 0, 1)[:, None] * np.clip(t / 0.15, 0, 1)[:, None]
    mix = mix * fade
    mix *= 10 ** (-15 / 20) / (float(np.sqrt(np.mean(mix ** 2))) + 1e-9)     # ortalama -15 dBFS
    mix = 0.89 * np.tanh(mix / 0.89)                                          # yumuşak tavan, tepe < -1 dB
    pcm = (np.clip(mix, -1, 1) * 32767).astype("<i2")
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    rms = float(np.sqrt(np.mean(mix ** 2)))
    print(f"ok: {path}  {F.DUR:.0f} s, peak -1 dB, rms {20 * np.log10(rms + 1e-9):.1f} dBFS")


def main():
    work = BASE / "appdata_audio"                     # ayarlar geçici klasörde (geliştiricinin dosyasına dokunmasın)
    shutil.rmtree(work, ignore_errors=True)
    (work / "AmaraSuite").mkdir(parents=True)
    (work / "AmaraSuite" / "settings.json").write_text(json.dumps({"welcomed": True}), encoding="utf-8")
    os.environ["APPDATA"] = str(work)
    assert "amara.settings" not in sys.modules
    build(BASE / "soundtrack.wav")


if __name__ == "__main__":
    main()
