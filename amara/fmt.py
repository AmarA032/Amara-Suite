"""Boyut / süre biçimlendirme."""


def size(n: float) -> str:
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} GB"


def clock(sec: float, ms: bool = False) -> str:
    sec = max(0.0, float(sec or 0))
    if ms:                      # onda bire yuvarla (kesince 4,3 → '04.2' çıkıyordu: 4,3 bilgisayarda 4,2999…)
        tenths = int(round(sec * 10))
        whole, frac = divmod(tenths, 10)
    else:
        whole, frac = int(sec), None
    h, rem = divmod(whole, 3600)
    m, s = divmod(rem, 60)
    base = f"{h}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"
    if frac is not None:
        base += f".{frac}"
    return base


def parse_time(text: str) -> float | None:
    """'90', '1:30', '00:01:30.5' -> saniye"""
    text = (text or "").strip().replace(",", ".")
    if not text:
        return None
    try:
        parts = [float(p) for p in text.split(":")]
    except ValueError:
        return None
    total = 0.0
    for p in parts:
        total = total * 60 + p
    return total
