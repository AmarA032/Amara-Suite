"""Tanıtım filmi ve ekran görüntüleri için örnek video: gece yolunda bulanık şehir ışıkları (bokeh), 12 sn, 1080p,
yumuşak ritmik ses. Tamamen sentez (dışarıdan medya yok).

    python tools/film_clip.py   →  build/film/Night Drive.mp4
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
OUT = ROOT / "build" / "film" / "Night Drive.mp4"


def make(out: Path = OUT) -> Path:
    import numpy as np

    from amara.ffmpeg import find_ffmpeg

    if out.exists():
        return out
    W, H, FPS, SEC = 960, 540, 24, 12
    rng = np.random.default_rng(11)
    N = 80
    z = rng.uniform(0.15, 1.0, N)                        # derinlik: yakın (1) büyük, hızlı, bulanık
    r = 5 + 34 * z ** 1.6
    x0 = rng.uniform(-100, W + 100, N)
    y = H * (0.30 + 0.45 * rng.uniform(0, 1, N) ** 1.2) + rng.normal(0, 18, N)
    speed = 30 + 210 * z ** 1.4
    pal = np.array([[1.0, 0.62, 0.22], [1.0, 0.78, 0.45], [1.0, 0.25, 0.18], [0.35, 0.62, 1.0], [0.9, 0.93, 1.0],
                    [0.55, 0.85, 1.0]])
    col = pal[rng.choice(len(pal), N, p=[0.32, 0.18, 0.16, 0.14, 0.12, 0.08])]
    bright = rng.uniform(0.35, 1.0, N)
    ph = rng.uniform(0, 6.28, N)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    sky = np.stack([0.010 + 0.020 * (1 - yy / H), 0.012 + 0.024 * (1 - yy / H), 0.025 + 0.050 * (1 - yy / H)], -1)
    road = np.exp(-((yy - H * 0.86) / (H * 0.10)) ** 2)[..., None] * np.array([0.05, 0.03, 0.02], np.float32)
    base = (sky + road).astype(np.float32)
    out.parent.mkdir(parents=True, exist_ok=True)
    aud = ("aevalsrc='(0.16*sin(2*PI*110*t)+0.11*sin(2*PI*164.81*t)+0.08*sin(2*PI*220*t)+0.05*sin(2*PI*329.63*t))"
           "*(0.35+0.65*pow(abs(sin(PI*1.0*t)),3))':s=48000:d=12")
    p = subprocess.Popen([find_ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                          "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-f", "lavfi", "-i", aud,
                          "-vf", "scale=1920:1080:flags=lanczos,gblur=sigma=0.6", "-c:v", "libx264", "-crf", "17",
                          "-preset", "slow", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest",
                          "-movflags", "+faststart", str(out)], stdin=subprocess.PIPE)
    for f in range(FPS * SEC):
        t = f / FPS
        img = base.copy()
        for i in np.argsort(z):
            cx = (x0[i] - speed[i] * t) % (W + 200) - 100
            cy, rr = y[i], r[i]
            x1, x2 = int(max(0, cx - rr - 3)), int(min(W, cx + rr + 3))
            y1, y2 = int(max(0, cy - rr - 3)), int(min(H, cy + rr + 3))
            if x1 >= x2 or y1 >= y2:
                continue
            d = np.hypot(xx[y1:y2, x1:x2] - cx, yy[y1:y2, x1:x2] - cy)
            disc = np.clip((rr - d) / (1.5 + 2.5 * z[i]) + 0.5, 0, 1)
            rim = np.exp(-((d - rr * 0.92) / (rr * 0.10 + 0.8)) ** 2) * 0.35
            a = (disc * (0.55 + rim)) * bright[i] * (0.85 + 0.15 * np.sin(t * 3 + ph[i])) * (0.55 + 0.45 * z[i])
            img[y1:y2, x1:x2] += a[..., None] * col[i] * 0.9
        img = 1 - np.exp(-img * 1.6)
        p.stdin.write((np.clip(img, 0, 1) * 255).astype(np.uint8).tobytes())
    p.stdin.close()
    p.wait()
    return out


def make_heavy(out: Path = OUT.with_name("City Lights.mp4")) -> Path:
    """Aynı görüntünün yüksek bit hızlı kopyası (telefon videosu gibi): sıkıştırma sahnesinde fark net görünsün."""
    from amara.ffmpeg import find_ffmpeg

    if not out.exists():
        subprocess.run([find_ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-i", str(make()), "-c:v", "libx264",
                        "-crf", "3", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k",
                        "-movflags", "+faststart", str(out)], check=True)
    return out


if __name__ == "__main__":
    print(make(), make_heavy())
