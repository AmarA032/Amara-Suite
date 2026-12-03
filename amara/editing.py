"""Kes & Kırp düzenleyicisinin saf mantığı (arayüzden bağımsız, test edilebilir).

Parça listesi: [[başlangıç, bitiş, tutulsun_mu], ...] — videoyu baştan sona boşluksuz kaplar.
"""
MIN_SEG = 0.05


def copy(segs):
    return [list(s) for s in segs]


def seg_at(segs, t) -> int:
    for i, (a, b, _) in enumerate(segs):
        if a <= t < b:
            return i
    return len(segs) - 1 if segs and t >= segs[-1][0] else -1


def split(segs, t) -> tuple[list, int]:
    """t noktasından böler. Sınıra çok yakınsa bölmez. (yeni liste, sağdaki parçanın indeksi | -1)"""
    segs = copy(segs)
    i = seg_at(segs, t)
    if i < 0:
        return segs, -1
    a, b, keep = segs[i]
    if t - a < MIN_SEG or b - t < MIN_SEG:
        return segs, -1
    segs[i:i + 1] = [[a, t, keep], [t, b, keep]]
    return segs, i + 1


def set_range(segs, a, b, keep: bool) -> list:
    """[a, b] aralığını tutulan/çıkarılan yapar (gerekirse kenarlardan böler)."""
    a, b = sorted((a, b))
    segs, _ = split(segs, a)
    segs, _ = split(segs, b)
    for s in segs:
        mid = (s[0] + s[1]) / 2
        if a <= mid <= b:
            s[2] = keep
    return segs


def trim_start(segs, t) -> list:
    """Oynatma imlecinden öncesini çıkar (giriş noktası)."""
    return set_range(segs, segs[0][0], t, False) if segs else segs


def trim_end(segs, t) -> list:
    """Oynatma imlecinden sonrasını çıkar (çıkış noktası)."""
    return set_range(segs, t, segs[-1][1], False) if segs else segs


def only(segs, i) -> list:
    segs = copy(segs)
    for j, s in enumerate(segs):
        s[2] = j == i
    return segs


def join(segs, edge) -> list:
    """edge. sınırı kaldırır (soldaki parça sağdakini yutar, soldakinin durumu geçerli)."""
    if not 0 < edge < len(segs):
        return segs
    segs = copy(segs)
    segs[edge - 1][1] = segs[edge][1]
    del segs[edge]
    return segs


def kept(segs) -> list[tuple[float, float]]:
    """Dışa aktarılacak aralıklar; yan yana tutulan parçalar tek aralık olur (gereksiz kesim yok)."""
    out = []
    for a, b, keep in segs:
        if not keep:
            continue
        if out and abs(out[-1][1] - a) < 1e-6:
            out[-1] = (out[-1][0], b)
        else:
            out.append((a, b))
    return [(a, b) for a, b in out if b - a >= MIN_SEG]


def edges(segs) -> list[float]:
    return [s[0] for s in segs] + ([segs[-1][1]] if segs else [])


def find_silences(rms, rate=100, min_len=0.6, pad=0.12, thr_db=None):
    """Sessiz aralıklar [(a, b), ...] ve kullanılan eşik (dB).
    rms: eşit aralıklı (1/rate sn) ses düzeyi dizisi. Eşik verilmezse kaydın kendisinden bulunur:
    konuşma/müzik düzeyinin (90. yüzdelik) 24 dB altı, -55..-22 dB arasında."""
    import numpy as np

    rms = np.asarray(rms, dtype=np.float32)
    if rms.size == 0:
        return [], thr_db or -40.0
    db = 20 * np.log10(np.maximum(rms, 1e-6))
    if thr_db is None:
        thr_db = float(np.clip(np.percentile(db, 90) - 24, -55, -22))
    quiet = db < thr_db
    # sessizlik içindeki çok kısa tıkırtılar (≤30 ms) sessizliği bölmesin
    q = quiet.astype(np.int8)
    d = np.diff(np.concatenate([[1], q, [1]]))
    for s, e in zip(np.where(d == -1)[0], np.where(d == 1)[0]):
        if e - s <= 3 and s > 0 and e < len(q):
            quiet[s:e] = True
    d = np.diff(np.concatenate([[0], quiet.astype(np.int8), [0]]))
    out = []
    n = len(quiet)
    for s, e in zip(np.where(d == 1)[0], np.where(d == -1)[0]):
        a, b = s / rate, e / rate
        if b - a < min_len:
            continue
        a2 = a if s == 0 else a + pad       # sesin olduğu tarafta nefes payı bırak
        b2 = b if e >= n else b - pad
        if b2 - a2 >= 0.1:
            out.append((float(a2), float(b2)))
    return out, thr_db
