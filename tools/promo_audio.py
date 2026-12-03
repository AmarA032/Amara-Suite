"""Tanıtım videosunun müziği ve ses efektleri — tamamen sentez (hazır ses / telifli müzik yok).

128 BPM, La minör. 64 vuruş = tam 30 sn. Görüntü (make_promo.py) aynı zaman çizelgesini buradan okur,
böylece her vuruş, her harf tıkı ve her tıklama sesle aynı karede olur.

Efektler modern motion-design tarzında: klik, tok, pop, ratchet (drrr), fermuar (trrrm), sayfa çevirme,
daktilo tıkı, glitch, swipe.
"""
import wave

import numpy as np

SR = 48000
BPM = 128
BEAT = 60 / BPM
BEATS = 64
DUR = BEATS * BEAT          # 30.0 sn
N = int(round(DUR * SR))
rng = np.random.default_rng(7)

# ------------------------------------------------------------------ ortak zaman çizelgesi (vuruş)
T_TITLE = 4         # şok dalgası → başlık
T_WORDS = 8         # drop: 4 araç kelimesi × 2 vuruş
T_CARDS = 16        # 6 arayüz kartı × 2 vuruş
T_WALL = 28         # kart duvarı, kamera geri çekilir
T_TOOLS = 32        # +12 araç çipleri
T_COUNT = 36        # breakdown: FPS sayacı
T_COMPARE = 40      # drop 2: 24 vs 120
T_MONTAGE = 48      # 4 özellik × 2 vuruş
T_OUTRO = 56        # final
BUTTON_AT = 58      # buton belirir
CLICK_AT = 60       # imleç tıklar
WORD_BEATS = CARD_BEATS = MONTAGE_BEATS = 2
TITLE_T0, TITLE_STAGGER = 0.06, 0.05           # başlık harfleri (sn)
SUBLINE = "VIDEO TOOLKIT — FOR WINDOWS"
TYPE_AT, TYPE_STEP = 5.4, 0.03                  # alt satır daktilo (vuruş, sn)
URL = "amara032.itch.io/amara-suite"
URL_AT, URL_STEP = 60.7, 0.022
COUNT_STEPS = 24
CYCLE_STEP = 2 * BEAT / 10                      # 10 dil, 2 vuruşta
THEME_STEP = 2 * BEAT / 12                      # 12 tema, 2 vuruşta
CHIPS = 16
CHIP_AT, CHIP_STEP = T_TOOLS + 0.5, 0.08
GPU_FILL = (0.08, 0.63)                         # güç barı dolumu (sn, bölüm başından)


def b(n):  # vuruş → saniye
    return n * BEAT


def tt(sec):
    return np.arange(int(sec * SR)) / SR


def note(name):
    names = {"C": -9, "C#": -8, "D": -7, "D#": -6, "E": -5, "F": -4, "F#": -3, "G": -2, "G#": -1, "A": 0, "A#": 1,
             "B": 2}
    n, o = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((names[n] + (o - 4) * 12) / 12)


def place(buf, sig, at, gain=1.0, pan=0.0):
    """Mono/stereo sinyali tampona belirli saniyede ekler. pan: -1 sol, +1 sağ."""
    i = int(at * SR)
    if i >= len(buf) or i + len(sig) <= 0:
        return
    if sig.ndim == 1:
        l, r = np.sqrt(0.5 * (1 - pan)), np.sqrt(0.5 * (1 + pan))
        sig = np.stack([sig * l, sig * r], axis=1)
    if i < 0:
        sig, i = sig[-i:], 0
    j = min(len(buf), i + len(sig))
    buf[i:j] += sig[: j - i] * gain


def bandpass(x, lo, hi):
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    mask = np.clip((f - lo * 0.7) / (lo * 0.3 + 1), 0, 1) * np.clip((hi * 1.3 - f) / (hi * 0.3 + 1), 0, 1)
    return np.fft.irfft(X * mask, len(x))


def lowpass(x, fc):
    return bandpass(x, 0.1, fc)


def noise(sec):
    return rng.standard_normal(max(1, int(sec * SR)))


def norm(x):
    return x / (np.abs(x).max() + 1e-9)


# ------------------------------------------------------------------ enstrümanlar
def kick(sec=0.5):
    t = tt(sec)
    f = 46 + 130 * np.exp(-t * 32)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 7.5)
    click_ = noise(sec) * np.exp(-t * 900) * 0.4
    return np.tanh((body + click_) * 1.6)


def hat(sec=0.07, open_=False):
    t = tt(sec * (3 if open_ else 1))
    return norm(bandpass(noise(len(t) / SR), 6500, 16000)) * np.exp(-t * (18 if open_ else 70))


def clap(sec=0.35):
    t = tt(sec)
    x = norm(bandpass(noise(sec), 900, 5000))
    env = sum(np.exp(-np.clip(t - d, 0, None) * 60) * (t >= d) for d in (0, 0.011, 0.023)) + np.exp(-t * 14) * 0.5
    return x * env * 0.8


def saw(freq, t, harmonics=10):
    s = np.zeros_like(t)
    for k in range(1, harmonics + 1):
        if freq * k > 15000:
            break
        s += np.sin(2 * np.pi * freq * k * t) / k
    return s * 0.6


def pad_chord(notes, sec, attack=0.25, release=0.5, cutoff=2200):
    t = tt(sec)
    s = np.zeros_like(t)
    for n in notes:
        f = note(n)
        for det in (-0.12, 0.0, 0.11):
            s += saw(f * 2 ** (det / 12), t + rng.random(), harmonics=7)
    env = np.minimum(1, t / attack) * np.clip((sec - t) / release, 0, 1)
    return lowpass(s * env, cutoff) / (len(notes) * 3)


def pluck(freq, sec=0.32):
    t = tt(sec)
    s = np.sin(2 * np.pi * freq * t) + 0.35 * np.sin(4 * np.pi * freq * t) + 0.12 * saw(freq, t, 5)
    return s * np.exp(-t * 11) * np.minimum(1, t / 0.003)


def bass(freq, sec):
    t = tt(sec)
    s = np.sin(2 * np.pi * freq * t) + 0.25 * np.sin(4 * np.pi * freq * t) + 0.08 * saw(freq, t, 4)
    return s * np.minimum(1, t / 0.01) * np.clip((sec - t) / 0.05, 0, 1)


# ------------------------------------------------------------------ modern UI efektleri
def click(freq=3200, sec=0.014):
    """'klik' — kısa, keskin arayüz tıkı."""
    t = tt(sec)
    tone = np.sin(2 * np.pi * freq * t) * np.exp(-t * 700)
    hiss = np.diff(noise(sec), prepend=0) * 0.5 * np.exp(-t * 1600)
    return (tone * 0.8 + hiss * 0.6) * np.minimum(1, t / 0.0004)


def thock(freq=180, sec=0.18):
    """'tok' — tok, tahtamsı vuruş (mekanik klavye / buton basma hissi)."""
    t = tt(sec)
    f = freq * (1 + 0.8 * np.exp(-t * 90))
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t * 30)
    knock = np.sin(2.76 * ph) * np.exp(-t * 80) * 0.35
    tap = np.diff(noise(sec), prepend=0) * np.exp(-t * 900) * 0.25
    return np.tanh((body + knock + tap) * 1.8) * 0.8


def pop(f0=320, f1=1150, sec=0.07):
    """'pop' — baloncuk gibi yukarı kayan kısa ton (öğe belirince)."""
    t = tt(sec)
    f = f0 + (f1 - f0) * (1 - np.exp(-t * 70))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 48) * np.minimum(1, t / 0.0015)


def typetick():
    """Daktilo / klavye harf tıkı (her seferinde biraz farklı)."""
    body = thock(rng.uniform(650, 950), 0.04) * 0.35
    c = click(rng.uniform(2300, 3500), 0.012) * 0.7
    body[: len(c)] += c
    return body


def ratchet(sec, r0=20, r1=40, freq=2800):
    """'drrrr' — art arda hızlanan (ya da yavaşlayan) tıkırtılar."""
    n = int(sec * SR)
    out = np.zeros(n + int(0.02 * SR))
    tc = 0.0
    while tc < sec:
        c = click(freq * rng.uniform(0.88, 1.12), 0.01) * rng.uniform(0.6, 1.0)
        i = int(tc * SR)
        out[i:i + len(c)] += c
        tc += 1.0 / (r0 + (r1 - r0) * tc / sec)
    return out[:n]


def zipr(sec=0.3, f0=110, f1=440, g0=30, g1=60):
    """'trrrm' — kesik kesik yükselen vızıltı (şekil dönüşü / güç dolumu)."""
    t = tt(sec)
    f = f0 * (f1 / f0) ** (t / sec)
    ph = 2 * np.pi * np.cumsum(f) / SR
    tone = np.sin(ph) + 0.4 * np.sin(2 * ph) + 0.2 * np.sign(np.sin(ph))
    gr = g0 + (g1 - g0) * t / sec
    gate = 0.25 + 0.75 * (np.sin(2 * np.pi * np.cumsum(gr) / SR) > 0)
    env = (t / sec) ** 0.5 * np.clip((sec - t) / 0.02, 0, 1)
    return lowpass(tone * gate * env, 5000) * 0.5


def flip(sec=0.3):
    """Sayfa çevirme: kağıt hışırtısı + yavaşlayan kanat çırpışları + sonda 'şap'."""
    t = tt(sec)
    paper = norm(bandpass(noise(sec), 1200, 9000))
    fr = 45 - 30 * (t / sec)
    flaps = 0.35 + 0.65 * np.abs(np.sin(np.pi * np.cumsum(fr) / SR)) ** 2
    env = np.minimum(1, t / 0.04) * np.exp(-t * 5)
    ts = sec * 0.82
    snap = norm(bandpass(noise(sec), 2500, 10000)) * np.exp(-np.clip(t - ts, 0, None) * 350) * (t >= ts)
    return paper * flaps * env * 0.7 + snap * 0.6


FLIP_SNAP = 0.3 * 0.82      # flip() başladıktan kaç sn sonra 'şap' eder


def whoosh(sec=0.55, rise=True, bright=False):
    """'vuuş' — bantlar arası kayan gürültü. bright=True: kısa, parlak 'swipe'."""
    t = tt(sec)
    n = noise(sec)
    edges = ((1200, 3500), (3000, 8000), (7000, 15000)) if bright else ((150, 600), (500, 2000), (1800, 7000))
    bands = [norm(bandpass(n, lo, hi)) for lo, hi in edges]
    k = t / sec if rise else 1 - t / sec
    w = [np.clip(1 - np.abs(k * 2 - c), 0, 1) for c in (0, 1, 2)]
    env = np.sin(np.pi * np.clip(t / sec, 0, 1)) ** (2.0 if bright else 1.6)
    return sum(bi * wi for bi, wi in zip(bands, w)) * env


def swipe(sec=0.18, up=True):
    return whoosh(sec, up, bright=True)


def glitch(sec=0.18):
    """Dijital takılma: rastgele kesilmiş, bit'i düşürülmüş kare dalga parçaları."""
    out = np.zeros(int(sec * SR))
    pos = 0
    while pos < len(out):
        L = int(rng.uniform(0.012, 0.035) * SR)
        f = rng.choice([220, 440, 880, 1320, 1760])
        tl = np.arange(L) / SR
        seg = np.round(np.sign(np.sin(2 * np.pi * f * tl)) * 3) / 3 * (rng.random() < 0.75)
        seg = seg * 0.5 + np.diff(rng.standard_normal(L), prepend=0) * 0.15
        out[pos:pos + L] = seg[: len(out) - pos]
        pos += L
    return lowpass(out, 9000) * np.exp(-tt(sec) * 9)


def blip(freq=1500, sec=0.045):
    t = tt(sec)
    s = np.sign(np.sin(2 * np.pi * freq * t)) * 0.5 + np.sin(2 * np.pi * freq * t) * 0.5
    return lowpass(s, 7000) * np.exp(-t * 60) * np.minimum(1, t / 0.001)


def riser(sec):
    t = tt(sec)
    f = 180 * 2 ** (t / sec * 2.6)
    ph = 2 * np.pi * np.cumsum(f * (1 + 0.006 * np.sin(2 * np.pi * 6 * t))) / SR
    tone = np.sin(ph) + 0.3 * np.sin(2 * ph)
    n = noise(sec)
    air = norm(sum(bandpass(n, lo, hi) * np.clip((t / sec - c) * 3, 0, 1)
                   for lo, hi, c in ((300, 1200, 0), (1200, 5000, 0.3), (4000, 12000, 0.6))))
    return (tone * 0.35 + air * 0.65) * (t / sec) ** 2.2


def impact(sec=1.6):
    t = tt(sec)
    f = 32 + 70 * np.exp(-t * 5)
    sub = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.4)
    hit = norm(lowpass(noise(sec), 3000)) * np.exp(-t * 22)
    return np.tanh((sub * 1.2 + hit * 0.7) * 1.4)


def ping(freq, sec=0.6):
    t = tt(sec)
    s = np.sin(2 * np.pi * freq * t) + 0.4 * np.sin(2 * np.pi * freq * 2.01 * t) + 0.15 * np.sin(
        2 * np.pi * freq * 3 * t)
    return s * np.exp(-t * 7) * np.minimum(1, t / 0.002)


def shimmer(sec=1.4):
    out = np.zeros((int(sec * SR), 2))
    for _ in range(26):
        place(out, ping(rng.uniform(2200, 7000), 0.5) * 0.25, rng.uniform(0, sec * 0.7), pan=rng.uniform(-0.8, 0.8))
    return out * np.clip((sec - tt(sec)) / 0.4, 0, 1)[:, None]


def reverb(x, sec=1.8, mix=0.35):
    """Sentetik oda yankısı (FFT konvolüsyon), stereo."""
    n = int(sec * SR)
    t = np.arange(n) / SR
    out = np.zeros_like(x)
    for ch in range(2):
        ir = lowpass(rng.standard_normal(n) * np.exp(-t * 3.2) * np.minimum(1, t / 0.01), 6000)
        ir /= np.sqrt((ir ** 2).sum())
        L = len(x) + n
        out[:, ch] = np.fft.irfft(np.fft.rfft(x[:, ch], L) * np.fft.rfft(ir, L), L)[: len(x)]
    return x * (1 - mix) + out * mix


# ------------------------------------------------------------------ düzenleme
CHORD = {"Am": (["A3", "C4", "E4"], "A1"), "F": (["F3", "A3", "C4"], "F1"), "C": (["G3", "C4", "E4"], "C2"),
         "G": (["G3", "B3", "D4"], "G1"), "E": (["G#3", "B3", "E4"], "E1")}
BARS = {4: "G", 8: "Am", 12: "F", 16: "C", 20: "G", 24: "Am", 28: "F", 32: "C", 36: "E",
        40: "Am", 44: "F", 48: "C", 52: "E"}
BREAK = (T_COUNT, T_COMPARE)
DRUMS = (T_WORDS, T_OUTRO)


def count_times():
    """FPS sayacının her adımının zamanı (sn) — görüntüyle aynı eğri (hızlanan)."""
    return [b(T_COUNT) + b(4) * (i / COUNT_STEPS) ** (1 / 1.7) for i in range(1, COUNT_STEPS + 1)]


def roll(buf, start, end, g0=0.08, g1=0.4):
    """Clap/snare rulosu: önce 8'lik, son vuruşta 16'lık, giderek yükselen."""
    n = start
    while n < end - 1e-9:
        k = (n - start) / (end - start)
        place(buf, clap(0.2) * (g0 + (g1 - g0) * k), b(n), pan=0.15 * np.sin(n * 7))
        n += 0.25 if n >= end - 1 else 0.5


def render(path):
    dry = np.zeros((N, 2))
    wet = np.zeros((N, 2))          # yankıya gidenler
    # ============================================================ 1) giriş: yıldız → morph'lar → şok dalgası
    t = tt(b(T_TITLE) + 0.6)
    drone = lowpass(saw(note("A2"), t, 6) + saw(note("E3"), t, 6) * 0.6, 900)
    drone *= np.minimum(1, t / 0.6) * np.clip((t[-1] - t) / 0.5, 0, 1)
    place(wet, drone * 0.2, 0)
    place(wet, shimmer(1.6) * 0.8, 0.12)
    place(dry, pop(380, 1300, 0.08) * 0.45, 0.12)
    place(dry, riser(b(T_TITLE) - 0.05) * 0.4, 0.05)
    for i, n in enumerate((1, 2, 3)):
        pan = (-0.4, 0.4, 0.0)[i]
        place(dry, zipr(0.22, 110 + 40 * i, 330 + 80 * i) * 0.3, b(n) - 0.21, pan=pan)
        place(dry, thock(210 + 30 * i) * 0.5, b(n), pan=pan)
        place(dry, click(3400) * 0.3, b(n), pan=-pan)
        place(wet, ping(note(["E5", "A5", "C6"][i])) * 0.28, b(n))
    place(dry, swipe(0.16, up=False) * 0.4, b(T_TITLE) - 0.16)        # içine çekilme
    place(dry, impact() * 0.95, b(T_TITLE))
    place(dry, glitch(0.16) * 0.22, b(T_TITLE) + 0.02)
    place(wet, ping(note("A6"), 1.0) * 0.2, b(T_TITLE) + 0.02)
    place(wet, shimmer(1.2) * 0.5, b(T_TITLE) + 0.03)
    # başlık: harf tıkları, çizgi 'drrr', daktilo alt satır
    for i in range(5):
        place(dry, typetick() * 0.32, b(T_TITLE) + TITLE_T0 + i * TITLE_STAGGER + 0.03, pan=-0.4 + 0.2 * i)
    place(wet, swipe(0.22) * 0.22, b(T_TITLE) + 0.2)
    place(dry, ratchet(0.45, 26, 44, 3000) * 0.16, b(T_TITLE) + TITLE_T0 + 0.25)
    for i, ch in enumerate(SUBLINE):
        if ch != " ":
            place(dry, typetick() * 0.2, b(TYPE_AT) + i * TYPE_STEP, pan=-0.5 + i / len(SUBLINE))
    place(dry, riser(b(2)) * 0.38, b(T_WORDS - 2))
    place(wet, swipe(0.2, up=True) * 0.3, b(T_WORDS - 0.45) - 0.05)    # başlık çıkışı
    # ============================================================ müzik: akorlar + bas (sidechain)
    kicks = [n for n in range(*DRUMS) if not BREAK[0] <= n < BREAK[1]]
    for start, name in BARS.items():
        tones, root = CHORD[name]
        length = 4
        pre = start < T_WORDS
        brk = BREAK[0] <= start < BREAK[1]
        cutoff = 1200 if (pre or brk) else 2200
        place(wet, pad_chord(tones, b(length) + 0.3, attack=0.6 if pre else 0.25, cutoff=cutoff)
              * (0.35 if pre else 0.5), b(start))
        if brk:
            continue
        bs = bass(note(root), b(length))
        tb = np.arange(len(bs)) / SR
        duck = np.ones_like(tb)
        for k in range(length):
            if (start + k) in kicks:
                dt = tb - b(k)
                duck *= 1 - 0.65 * np.exp(-np.clip(dt, 0, None) / 0.11) * (dt >= 0)
        place(dry, bs * duck * (0.25 if pre else 0.42), b(start))
    # ============================================================ davul
    for n in kicks:
        place(dry, kick() * 0.85, b(n))
    for n in range(*DRUMS):
        if BREAK[0] <= n < BREAK[1]:
            continue
        place(dry, hat() * 0.16, b(n + 0.5), pan=0.25)
        if n >= T_COMPARE:                                   # 2. bölümde 16'lık hi-hat
            for off in (0.25, 0.75):
                place(dry, hat(0.05) * 0.06, b(n + off), pan=-0.3)
        if n % 2 == 1:
            place(wet, clap() * 0.36, b(n), pan=-0.1)
    for i in range(16):                                      # drop öncesi yükselen hi-hat
        place(dry, hat(0.05) * (0.03 + 0.1 * i / 16), b(T_WORDS - 2 + i * 0.125), pan=0.2)
    roll(wet, T_WORDS - 1, T_WORDS, 0.05, 0.22)
    roll(wet, T_TOOLS - 2, T_TOOLS)
    roll(wet, T_OUTRO - 2, T_OUTRO)
    # ============================================================ arpejler
    def arp(a, z, step, gain, octave_up=2, dur=0.3, flip_pan=1):
        n = a
        while n < z - 1e-9:
            bar = max(k for k in BARS if k <= n)
            tones = CHORD[BARS[bar]][0]
            i = int(round(n / step))
            nm = tones[i % 3]
            f = note(nm[:-1] + str(int(nm[-1]) + octave_up))
            place(wet, pluck(f, dur) * gain, b(n), pan=flip_pan * np.sin(i) * 0.5)
            n += step
    arp(T_CARDS, T_COUNT, 0.25, 0.11)
    arp(T_COMPARE, T_OUTRO, 0.25, 0.1, dur=0.22, flip_pan=-1)
    arp(T_COMPARE, T_OUTRO, 1.0, 0.07, octave_up=1, dur=0.6)
    # ============================================================ 2) araç kelimeleri (4 × 2 vuruş)
    for i in range(4):
        s = T_WORDS + i * WORD_BEATS
        pan = (-0.5, 0.5, -0.3, 0.3)[i]
        place(wet, swipe(0.14) * 0.3, b(s) - 0.13, pan=pan)
        place(dry, zipr(0.2, 160, 420) * 0.1, b(s) - 0.19)
        place(dry, impact(0.8) * 0.45, b(s))
        place(dry, thock(150 + i * 15) * 0.45, b(s))
        place(dry, click(3600) * 0.28, b(s), pan=-pan)
        place(dry, ratchet(0.22, 40, 55, 3200) * 0.1, b(s) + 0.01, pan=pan)
        place(dry, pop(420, 1400) * 0.25, b(s + 1), pan=-pan)    # alt yazı
        place(dry, blip(1800, 0.04) * 0.1, b(s + 1) + 0.04)
    # ============================================================ 3) arayüz kartları (6 × 2 vuruş)
    for i in range(6):
        s = T_CARDS + i * CARD_BEATS
        pan = 0.6 if i % 2 == 0 else -0.6
        place(wet, flip() * 0.55, b(s) - FLIP_SNAP, pan=pan)
        place(dry, thock(130) * 0.5, b(s))
        place(dry, click(2800) * 0.22, b(s))
        place(dry, ratchet(0.24, 40, 55, 3400) * 0.09, b(s) + 0.03, pan=-pan)
    # ============================================================ 3b) kart duvarı
    place(wet, whoosh(1.2, rise=False) * 0.4, b(T_WALL) - 0.15)
    place(dry, thock(120) * 0.5, b(T_WALL))
    for j in range(6):
        place(dry, pop(500 + j * 90, 1300 + j * 120) * 0.2, b(T_WALL) + 0.1 + j * 0.08, pan=-0.6 + j * 0.24)
    place(dry, thock(170) * 0.5, b(T_WALL + 1))
    place(dry, click(3300) * 0.3, b(T_WALL + 1))
    place(dry, impact(0.7) * 0.3, b(T_WALL + 1))
    place(dry, ratchet(b(2), 10, 46, 2600) * 0.2, b(T_WALL + 2))
    place(dry, riser(b(2)) * 0.42, b(T_WALL + 2))
    # ============================================================ 3c) +16 araç
    place(dry, impact(0.9) * 0.55, b(T_TOOLS))
    place(wet, swipe(0.25) * 0.35, b(T_TOOLS) - 0.08)
    place(dry, thock(160) * 0.45, b(T_TOOLS))
    for j in range(CHIPS):
        at = b(CHIP_AT) + j * CHIP_STEP
        place(dry, pop(360 + j * 45, 1100 + j * 70) * 0.24, at, pan=-0.6 + 1.2 * (j % 4) / 3)
        place(dry, click(3800) * 0.08, at)
    place(wet, swipe(0.2, up=False) * 0.25, b(T_COUNT) - 0.22)
    # ============================================================ 4) breakdown: FPS sayacı + karşılaştırma
    for i, at in enumerate(count_times()):
        k = i / COUNT_STEPS
        place(dry, click(1800 + 2200 * k, 0.012) * 0.5, at, pan=(-0.3 if i % 2 else 0.3))
        place(dry, thock(500 + 500 * k, 0.05) * 0.12, at)
    arp(T_COUNT, T_COMPARE, 0.5, 0.12, octave_up=1, dur=0.5)
    place(dry, riser(b(4) - 0.04) * 0.45, b(T_COUNT))
    place(dry, impact() * 0.95, b(T_COMPARE))
    place(dry, glitch(0.18) * 0.2, b(T_COMPARE) + 0.02)
    place(wet, ping(note("E6"), 1.2) * 0.2, b(T_COMPARE))
    place(wet, shimmer(1.2) * 0.45, b(T_COMPARE) + 0.03)
    place(wet, swipe(0.26) * 0.32, b(T_COMPARE) + 0.02, pan=-0.7)
    place(wet, swipe(0.26) * 0.32, b(T_COMPARE) + 0.06, pan=0.7)
    place(dry, ratchet(0.3, 45, 60, 3000) * 0.1, b(T_COMPARE + 1) + 0.05)
    place(dry, pop(400, 1250) * 0.28, b(T_COMPARE + 4))
    place(dry, click(3000) * 0.22, b(T_COMPARE + 4))
    place(wet, swipe(0.18) * 0.25, b(T_COMPARE + 4) - 0.1)
    place(dry, ratchet(0.4, 45, 60, 3000) * 0.08, b(T_COMPARE + 4) + 0.06)
    # ============================================================ 5) özellik montajı (4 × 2 vuruş)
    for i in range(4):
        s = T_MONTAGE + i * MONTAGE_BEATS
        pan = (-0.7, 0.7)[i % 2]
        place(wet, swipe(0.2, up=i % 2 == 0) * 0.35, b(s) - 0.18, pan=pan)
        place(dry, thock(170) * 0.45, b(s))
        place(dry, click(3300) * 0.25, b(s), pan=-pan)
        place(wet, ping(note(["A5", "C6", "E6", "G#5"][i]), 0.4) * 0.16, b(s))
    for j in range(1, 10):                                   # diller: tk tk tk
        place(dry, blip(1100 + j * 70, 0.035) * 0.13, b(T_MONTAGE) + j * CYCLE_STEP, pan=np.sin(j) * 0.5)
    for j in range(1, 12):                                   # temalar: klik klik
        place(dry, click(2300 + j * 140) * 0.3, b(T_MONTAGE + 2) + j * THEME_STEP, pan=np.cos(j) * 0.5)
    g0, g1 = GPU_FILL
    place(dry, zipr(g1 - g0, 70, 520, 25, 70) * 0.32, b(T_MONTAGE + 4) + g0)   # vrrrm güç dolumu
    place(dry, pop(600, 1600) * 0.22, b(T_MONTAGE + 4) + g1)
    place(dry, ratchet(b(1) + 0.05, 32, 32, 2800) * 0.13, b(T_MONTAGE + 6) + 0.1)  # güncelleme çarkı
    place(wet, ping(note("E6"), 0.6) * 0.2, b(T_MONTAGE + 7))                     # ✓
    place(wet, ping(note("B6"), 0.6) * 0.14, b(T_MONTAGE + 7) + 0.06)
    place(dry, riser(b(2)) * 0.5, b(T_OUTRO - 2))
    # ============================================================ 6) final
    place(dry, impact(2.4) * 1.0, b(T_OUTRO))
    place(wet, shimmer(1.8) * 0.85, b(T_OUTRO) + 0.03)
    tail = DUR - b(T_OUTRO)
    t = tt(tail)
    place(wet, pad_chord(["A3", "C4", "E4", "A4"], tail, attack=0.02, release=2.0) * 0.7, b(T_OUTRO))
    place(dry, bass(note("A1"), tail) * np.exp(-t * 0.9) * 0.42, b(T_OUTRO))
    for i in range(5):
        place(dry, typetick() * 0.3, b(T_OUTRO) + TITLE_T0 + i * TITLE_STAGGER + 0.03, pan=-0.4 + 0.2 * i)
    place(dry, ratchet(0.45, 26, 44, 3000) * 0.14, b(T_OUTRO) + 0.45)
    for k, (n, nm) in enumerate(((57, "A5"), (57.5, "E5"), (58.5, "C6"), (59.5, "B5"), (61, "A5"), (62, "E6"))):
        place(wet, pluck(note(nm), 0.5) * 0.12, b(n), pan=(-0.4, 0.4)[k % 2])
    place(dry, pop(250, 900, 0.09) * 0.4, b(BUTTON_AT))                           # buton
    place(dry, thock(220) * 0.35, b(BUTTON_AT) + 0.02)
    place(wet, swipe(0.4, up=False) * 0.18, b(CLICK_AT) - 0.42)                  # imleç geliyor
    place(dry, click(2900, 0.016) * 0.6, b(CLICK_AT))                              # klik (bas)
    place(dry, thock(260) * 0.32, b(CLICK_AT))
    place(dry, click(2300, 0.014) * 0.42, b(CLICK_AT) + 0.075)                     # bırak
    place(wet, ping(note("A5"), 1.0) * 0.2, b(CLICK_AT) + 0.02)
    place(wet, ping(note("E6"), 1.0) * 0.16, b(CLICK_AT) + 0.05)
    place(wet, shimmer(1.6) * 0.5, b(CLICK_AT) + 0.05)
    for i, ch in enumerate(URL):
        place(dry, typetick() * 0.17, b(URL_AT) + i * URL_STEP, pan=-0.5 + i / len(URL))
    place(dry, pop(500, 1500) * 0.2, b(62))
    mix = dry + reverb(wet, 1.9, 0.38)
    mix *= np.clip((DUR - np.arange(N) / SR) / 0.45, 0, 1)[:, None]   # sonda yumuşak sönüş
    mix = np.tanh(mix * 1.15) / np.tanh(1.15)
    mix *= 0.89 / (np.abs(mix).max() + 1e-9)                           # ~ -1 dBFS
    data = (mix * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    return path


if __name__ == "__main__":
    import sys

    print(render(sys.argv[1] if len(sys.argv) > 1 else "promo_audio.wav"))
