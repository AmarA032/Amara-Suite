"""Tanıtım filmi (2.1, Ufuk): 40 sn, sakin ve sinematik. Yatay 1920×1080 + dikey 1080×1920, 30 kare/sn.

    python tools/film_capture.py                  önce: gerçek uygulama sahneleri (ekran kartı)
    python tools/film_audio.py                    müzik + efektler (aynı zaman çizelgesi)
    python tools/make_film.py                     → marketing/promo_16x9.mp4 + promo_9x16.mp4
    python tools/make_film.py --preview 3,12,21 [--portrait]   → kare önizlemeleri (build/film/preview_*.png)

Arka plandaki gezegen ışığı uygulamanın kendi gölgelendiricisiyle çizilir; zaman bu betik tarafından sürülür
(her karede açı, parlaklık, toz, yanma, parlama elle ayarlanır), yani film tamamen tekrarlanabilir.
"""
import json
import math
import os
import shutil
import subprocess
import sys
from bisect import bisect_left
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
BASE = ROOT / "build" / "film"
FPS = 30
DUR = 40.0
TAGLINE = ("Everything you do with video.", "In one quiet place.")
# (sahne, filmde başlangıç, bitiş, cümle, hizalama olayı, olayın filmdeki anı | kayıttaki başlangıç)
SCENES = [
    ("home_light", 8.6, 13.5, "Light that follows your hand.", None, 0.3),
    ("home_drop", 13.3, 18.1, "Drop a file. It knows what to do.", "drop", 15.5),
    ("compress", 17.9, 23.9, "Smaller files. Same picture.", "finish", 21.0),
    ("cut", 23.7, 28.7, "Cut and trim on a real timeline.", None, 0.25),
    ("download", 28.5, 32.8, "Downloads that open in your editor.", None, 0.35),
]
OUTRO = 32.6
CUES = {"drop": 15.5, "finish": 21.0, "loupe": 23.7 + (0.71 - 0.25), "outro": 33.4}   # müzik bu anlara oturur


def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def ease(x):
    x = clamp(x)
    return x * x * (3 - 2 * x)


def ease_out(x):
    x = clamp(x)
    return 1 - (1 - x) ** 3


def window(t, a, b, fin=0.6, fout=0.6):
    """a..b aralığında görünürlük: yumuşak giriş/çıkış."""
    return ease((t - a) / fin) * ease((b - t) / fout)


class Film:
    def __init__(self, W, H, portrait):
        self.W, self.H, self.portrait = W, H, portrait
        meta = json.loads((BASE / "scenes.json").read_text(encoding="utf-8"))
        self.scenes = meta["scenes"]
        self.cache = {}
        from PySide6.QtCore import Qt
        from PySide6.QtWidgets import QMainWindow

        from amara.widgets import ufuk
        from amara.widgets.backdrop import Backdrop

        self.ufuk = ufuk
        win = QMainWindow()
        win.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        # çerçevesiz: Windows normal pencereyi ekrandan uzun yapmıyor (dikey 1920 px, ekran 1440 → 1421'e kırpılıyordu)
        win.setWindowFlags(Qt.WindowType.FramelessWindowHint | Qt.WindowType.Tool)
        self.bd = Backdrop()
        win.setCentralWidget(self.bd)
        win.resize(W, H)
        win.move(-9000, -9000)
        self.bd.prepare_gl()
        win.show()
        self.win = win
        self._pump(1.4)
        self.bd.set_ufuk(True, False)
        self._pump(1.2)
        if type(self.bd._orb).__name__ != "GLOrb":
            raise SystemExit("Ekran kartı katmanı yok: film için gerekli")
        if (self.bd._orb.width(), self.bd._orb.height()) != (W, H):
            raise SystemExit(f"Arka plan {self.bd._orb.width()}×{self.bd._orb.height()} oldu, {W}×{H} gerekli")
        self.bd._uf_timer.stop()
        self.bd._orb.cx = W / 2

    @staticmethod
    def _pump(s):
        import time

        from PySide6.QtWidgets import QApplication

        end = time.time() + s
        while time.time() < end:
            QApplication.processEvents()
            time.sleep(0.003)

    # ------------------------------------------------------------------ arka plan: gerçek ufuk, zaman elle
    def horizon(self, t):
        st = self.ufuk.state
        W, H = self.W, self.H
        st.t = 100.0 + t
        st.reveal = clamp((t - 0.35) / 2.6)
        st.theta = 90.0 + 9.0 * math.sin(t * 0.11) - 5.0 * ease((t - 9) / 20)
        breathe = 0.04 * math.sin(t * 0.7)
        heat = 0.62 + breathe
        heat -= 0.12 * window(t, 8.4, 32.9, 1.2, 1.2)                     # sahnelerde ışık biraz kısık: pencere öne çıksın
        heat += 0.42 * ease((t - OUTRO) / 2.4) * (1 - ease((t - 38.6) / 1.4))   # kapanış: gün doğumu
        st.heat = heat
        st.boost = 0.15 + 0.5 * ease((t - OUTRO - 0.4) / 2.0)
        st.mx, st.my = 0.25 * math.sin(t * 0.13), 0.12 * math.sin(t * 0.09 + 1)
        cx, cy, R = self.ufuk.geometry(W, H, W / 2, "sphere")
        top = (cx, cy - R)
        fin = CUES["finish"]
        st.flare = [top[0], top[1], t - fin] if fin <= t < fin + 1.6 else None
        st.wave = [top[0], top[1], t - fin] if fin <= t < fin + 2.2 else None
        st.glass, st.drop, st.cursor = None, None, None
        return self.bd._orb.grabFramebuffer()

    # ------------------------------------------------------------------ sahne kareleri
    def frame_of(self, name, src_t):
        from PySide6.QtGui import QImage

        fr = self.scenes[name]["frames"]
        k = min(len(fr) - 1, max(0, bisect_left(fr, src_t)))
        key = (name, k)
        if key not in self.cache:
            if len(self.cache) > 12:
                self.cache.clear()
            self.cache[key] = QImage(str(BASE / "scenes" / name / f"{k:05d}.jpg"))
        return self.cache[key]

    def src_time(self, scene, t):
        name, a, b, _, ev, at = scene
        if ev:
            return self.scenes[name]["events"][ev] - (at - a) + (t - a)
        return at + (t - a)

    # ------------------------------------------------------------------ çizim
    def render(self, t):
        from PySide6.QtCore import QPointF, QRectF, Qt
        from PySide6.QtGui import QColor, QFont, QImage, QPainter, QPainterPath, QPen

        import brand
        from amara import fonts

        W, H = self.W, self.H
        img = self.horizon(t).convertToFormat(QImage.Format.Format_RGB32)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        P = self.portrait
        # sahnelerde dış gezegen geri çekilir (pencerenin kendi ufku öne); dikeyde gezegen pencerenin altında, az kısılır
        dim = (0.40 if P else 0.72) * window(t, 8.3, 33.0, 1.2, 1.4)
        if dim > 0:
            p.fillRect(QRectF(0, 0, W, H), QColor(0, 0, 0, int(255 * dim)))
        # --- açılış: logo
        a = window(t, 2.0, 5.9, 1.6, 0.9)
        if a > 0:
            p.setOpacity(a)
            y = H * (0.36 if P else 0.40) + 10 * (1 - ease_out((t - 2.0) / 2.5))
            brand.wordmark(p, W / 2, y, 128 if P else 120, "center")
            p.setOpacity(1)
        # --- tek cümle
        a = window(t, 5.8, 8.9, 0.9, 0.8)
        if a > 0:
            p.setOpacity(a)
            y0 = H * (0.36 if P else 0.40)
            size = 50 if P else 46
            brand.text(p, TAGLINE[0], W / 2, y0, size, brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "center")
            a2 = window(t, 6.5, 8.9, 0.9, 0.8)
            p.setOpacity(a2)
            brand.text(p, TAGLINE[1], W / 2, y0 + size * 1.35, size * 0.52, brand.MUTED, None, QFont.Weight.Normal,
                       0.02, "center")
            p.setOpacity(1)
        # --- uygulama sahneleri: siyah zeminde süzülen pencere, arkasında gezegen ışığı
        for sc in SCENES:
            name, a0, b0, line, _, _ = sc
            vis = window(t, a0, b0, 0.7, 0.7)
            if vis <= 0:
                continue
            fr = self.frame_of(name, self.src_time(sc, t))
            prog = clamp((t - a0) / (b0 - a0))
            base = (1000 / fr.width()) if P else 0.78
            k = base * (1.0 + 0.035 * ease(prog))                       # yavaş yakınlaşma
            w, h = fr.width() * k, fr.height() * k
            cy = H * (0.335 if P else 0.475) + 26 * (1 - ease_out((t - a0) / 1.2)) - 8 * ease(prog)
            r = QRectF(W / 2 - w / 2, cy - h / 2, w, h)
            p.setOpacity(vis)
            for i, al in enumerate((60, 38, 22, 12)):                    # yumuşak gölge
                d = 6 + i * 10
                sh = QPainterPath()
                sh.addRoundedRect(r.adjusted(-d * 0.6, -d * 0.2, d * 0.6, d * 1.1), 16 + d, 16 + d)
                p.fillPath(sh, QColor(0, 0, 0, al))
            clip = QPainterPath()
            clip.addRoundedRect(r, 14, 14)
            p.save()
            p.setClipPath(clip)
            p.drawImage(r, fr)
            p.restore()
            p.setPen(QPen(QColor(255, 255, 255, 30), 1.2))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawRoundedRect(r, 14, 14)
            ca = window(t, a0 + 0.35, b0 - 0.1, 0.8, 0.6) * vis
            if ca > 0:
                p.setOpacity(ca)
                yy = (r.top() - 70) if P else (r.top() - 38)
                yy += 8 * (1 - ease_out((t - a0 - 0.35) / 1.0))
                brand.text(p, line, W / 2, yy, 46 if P else 34, brand.IVORY, fonts.display(), QFont.Weight.Normal,
                           0.0, "center")
            p.setOpacity(1)
        # --- kapanış
        a = window(t, OUTRO + 0.8, 41.0, 1.6, 0.1)
        if a > 0:
            p.setOpacity(a)
            y = H * (0.30 if P else 0.27) + 10 * (1 - ease_out((t - OUTRO - 0.8) / 2.5))
            brand.wordmark(p, W / 2, y, 128 if P else 104, "center")
            a2 = window(t, OUTRO + 2.2, 41.0, 1.2, 0.1)
            p.setOpacity(a2)
            brand.text(p, "Free for Windows and Linux.", W / 2, y + (190 if P else 128), 40 if P else 30,
                       brand.IVORY, fonts.display(), QFont.Weight.Normal, 0.0, "center")
            a3 = window(t, OUTRO + 3.0, 41.0, 1.2, 0.1)
            p.setOpacity(a3)
            brand.text(p, "amara032.itch.io/amara-suite", W / 2, y + (250 if P else 170), 26 if P else 20,
                       brand.MUTED, None, QFont.Weight.Normal, 0.04, "center")
            p.setOpacity(1)
        # --- kararış
        fade = max(1 - ease(t / 0.6), ease((t - (DUR - 1.1)) / 1.0))
        if fade > 0:
            p.fillRect(QRectF(0, 0, W, H), QColor(0, 0, 0, int(255 * fade)))
        p.end()
        return img


def render_video(portrait: bool, out: Path, audio: Path | None):
    from amara.ffmpeg import find_ffmpeg

    W, H = (1080, 1920) if portrait else (1920, 1080)
    film = Film(W, H, portrait)
    cmd = [find_ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgra",
           "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-"]
    if audio and audio.exists():
        cmd += ["-i", str(audio), "-c:a", "aac", "-b:a", "256k", "-shortest"]
    cmd += ["-c:v", "libx264", "-crf", "15", "-preset", "slow", "-tune", "film", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(out)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(DUR * FPS)
    for i in range(n):
        img = film.render(i / FPS)
        proc.stdin.write(bytes(img.constBits())[: W * H * 4])
        if i % 150 == 0:
            print(f"  {out.name}: {i / FPS:4.1f} / {DUR:.0f} s", flush=True)
    proc.stdin.close()
    proc.wait()
    film.win.close()
    print("ok:", out, f"{out.stat().st_size / 1e6:.1f} MB")


def main():
    work = BASE / "appdata_film"                       # ayarlar geçici klasörde (geliştiricinin dosyasına dokunmasın)
    shutil.rmtree(work, ignore_errors=True)
    (work / "AmaraSuite").mkdir(parents=True)
    (work / "AmaraSuite" / "settings.json").write_text(json.dumps({"language": "en", "ufuk": True, "welcomed": True,
                                                                   "animations": True, "smoothness": "natural"}),
                                                       encoding="utf-8")
    os.environ["APPDATA"] = str(work)
    os.environ.pop("QT_QPA_PLATFORM", None)
    assert "amara.settings" not in sys.modules
    from PySide6.QtWidgets import QApplication

    app = QApplication(sys.argv)  # noqa: F841
    from amara import fonts

    fonts.init()
    args = sys.argv[1:]
    portrait = "--portrait" in args
    if "--preview" in args:
        times = [float(x) for x in args[args.index("--preview") + 1].split(",")]
        W, H = (1080, 1920) if portrait else (1920, 1080)
        film = Film(W, H, portrait)
        for t in times:
            film.render(t).save(str(BASE / f"preview_{'v' if portrait else 'h'}_{t:05.2f}.png"))
            print("preview", t)
        return
    audio = BASE / "soundtrack.wav"
    out = ROOT / "marketing"
    render_video(False, out / "promo_16x9.mp4", audio)
    render_video(True, out / "promo_9x16.mp4", audio)


if __name__ == "__main__":
    main()
