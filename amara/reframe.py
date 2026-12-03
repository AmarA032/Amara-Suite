"""Dikey video (9:16) için kadraj yolu: örnek karelerden 'ilginç yer' profili → en dolu dikey pencere → yumuşak
kamera yolu → ffmpeg sendcmd dosyası (kırpmanın x'i kare kare).

İlginç yer: kişi maskesi varsa (MODNet) o; yoksa / kişi yoksa hareket (önceki örnekle fark) + biraz ayrıntı
(yatay kenarlar) + hafif orta eğilimi. Sahne geçişinde (kare bütünüyle değişince) yol sıfırlanır: kamera eski
yerden yenisine kaymaz, kesmeyle atlar. Saf hesap (numpy), Qt / ffmpeg yok: sentetik verilerle sınanır."""
import numpy as np

CUT_DIFF = 38.0         # örnekler arası ortalama gri fark (0-255) bunu geçerse sahne değişti
PERSON_MIN = 0.012      # maskenin kareyi kaplama oranı bundan azsa 'kişi yok' sayılır
TAU = 0.7               # yumuşatma süresi (sn): büyüdükçe kamera daha sakin
MEDIAN = 5              # tek tük sıçramaları silen ortanca süzgecin boyu (örnek)


def even(v: float) -> int:
    return max(2, int(round(v / 2.0)) * 2)


def _norm(v):
    s = float(v.sum())
    return v / s if s > 1e-9 else np.zeros_like(v)


def best_window(profile, win: int, prev: float | None = None) -> float:
    """Profilin en dolu 'win' genişlikli penceresinin merkezi (0-1). Neredeyse eşitse öncekine yakın olan."""
    w = len(profile)
    win = max(1, min(int(win), w))
    if w == win:
        return 0.5
    c = np.concatenate([[0.0], np.cumsum(profile, dtype=np.float64)])
    sums = c[win:] - c[:-win]                       # x = 0 .. w-win
    if sums.max() <= 1e-12:
        return 0.5 if prev is None else prev
    if prev is not None:
        xs = np.arange(len(sums))
        px = prev * w - win / 2
        sums = sums - 0.04 * sums.max() * np.abs(xs - px) / w     # titremesin: yakına hafif öncelik
    x = int(np.argmax(sums))
    seg = np.asarray(profile[x:x + win], np.float64)            # pencere içinde ağırlık merkezine ortala
    tot = float(seg.sum())                                      # (eşit dolu pencerelerde en soldakini değil)
    c = x + (float((seg * np.arange(win)).sum()) / tot if tot > 1e-12 else win / 2)
    c = min(max(c, win / 2), w - win / 2)
    return c / w


def profile(gray, prev_gray=None, mask=None):
    """Bir örnek karenin sütun profili ve sahne değişimi. gray: [H, W] float32 0-255; mask: [H, W] 0-1 ya da None.
    → (profil [W], sahne değişti mi, kişi bulundu mu)"""
    h, w = gray.shape
    cut = False
    motion = np.zeros(w, np.float32)
    if prev_gray is not None and prev_gray.shape == gray.shape:
        d = np.abs(gray - prev_gray)
        cut = float(d.mean()) > CUT_DIFF
        if not cut:
            motion = d.sum(axis=0)
    detail = np.zeros(w, np.float32)
    detail[1:] = np.abs(np.diff(gray, axis=1)).sum(axis=0)
    xs = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    prior = np.exp(-(xs ** 2) / 0.5)
    person = mask is not None and float(mask.mean()) > PERSON_MIN
    if person:
        prof = _norm(mask.sum(axis=0)) + 0.15 * _norm(motion) + 0.03 * _norm(prior)
    else:
        prof = _norm(motion) + 0.35 * _norm(detail) + 0.12 * _norm(prior)
    return prof.astype(np.float32), cut, person


def _median(v, k):
    if len(v) < 3 or k < 3:
        return v.copy()
    r = k // 2
    pad = np.concatenate([np.full(r, v[0]), v, np.full(r, v[-1])])
    return np.array([np.median(pad[i:i + k]) for i in range(len(v))])


def smooth(times, centers, cuts, tau: float = TAU):
    """Sahne parçaları ayrı ayrı: ortanca süzgeç + ileri-geri üstel yumuşatma (gecikmesiz).
    → parça listesi [(zamanlar, merkezler)]"""
    times = np.asarray(times, np.float64)
    centers = np.asarray(centers, np.float64)
    if len(times) == 0:
        return [(np.array([0.0]), np.array([0.5]))]
    starts = [0] + [i for i, c in enumerate(cuts) if c and i > 0] + [len(times)]
    segs = []
    for a, b in zip(starts[:-1], starts[1:]):
        t, c = times[a:b], _median(centers[a:b], MEDIAN)
        if len(c) > 1:
            dt = float(np.median(np.diff(t))) or 0.25
            al = 1.0 - np.exp(-dt / max(1e-3, tau))
            f = c.copy()
            for i in range(1, len(f)):
                f[i] = f[i - 1] + al * (f[i] - f[i - 1])
            for i in range(len(f) - 2, -1, -1):
                f[i] = f[i + 1] + al * (f[i] - f[i + 1])
            c = f
        segs.append((t, c))
    return segs


def center_at(segs, t: float) -> float:
    """t anındaki kamera merkezi (0-1): o anın sahne parçası içinde doğrusal ara değer, parçalar arası atlama."""
    k = 0
    for i, (ts, _c) in enumerate(segs):
        if t >= ts[0] - 1e-9:
            k = i
    ts, cs = segs[k]
    return float(np.interp(t, ts, cs))


def sendcmd(segs, duration: float, fps: float, src_w: int, crop_w: int) -> str:
    """Her çıkış karesi için 'crop x' komutu (çift sayı: renk alt örneklemesi kaymasın)."""
    fps = fps if 1.0 <= fps <= 240.0 else 30.0
    n = max(1, int(np.ceil(duration * fps)))
    lines, last = [], None
    span = max(0, src_w - crop_w)
    for i in range(n + 1):
        t = i / fps
        x = int(round(center_at(segs, t) * src_w - crop_w / 2))
        x = max(0, min(span, x)) // 2 * 2
        if x != last:
            lines.append(f"{t:.4f} crop x {x};")
            last = x
    return "\n".join(lines) + "\n"
