"""Shorts montajı: dikey 1080×1920, 30 kare/sn, müzikli; aynı görüntüden İngilizce + Türkçe.

    python tools/shorts_make.py upscale                 → marketing/shorts/upscale_en.mp4 + upscale_tr.mp4
    python tools/shorts_make.py upscale --preview 1,4,8 [--lang tr]   → build/shorts/upscale/preview_*.png

Önce: shorts_capture.py (uygulama kaydı) + shorts_audio.py (müzik). Görseller build/promo/upscale/ (promo_upscale_prep).
Shorts / Reels / TikTok arayüzü altta ~350 px ve sağda ~150 px'i kapatır: önemli yazılar 250..1500 aralığında.
"""
import json
import math
import os
import subprocess
import sys
from bisect import bisect_left
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
import shorts_story as S  # noqa: E402

FPS = 30
W, H = 1080, 1920


def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def ease(x):
    x = clamp(x)
    return x * x * (3 - 2 * x)


def ease_out(x):
    x = clamp(x)
    return 1 - (1 - x) ** 3


def back(x, s=1.7):
    """Biraz taşıp geri oturan giriş (yazı 'pop')."""
    x = clamp(x)
    return 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2


class Short:
    def __init__(self, story, lang):
        from PySide6.QtGui import QImage
        from PySide6.QtCore import Qt

        self.s, self.lang, self.T = story, lang, story["text"][lang]
        self.Qt = Qt
        self.kind = story.get("kind", "photo")
        self.before, self.after = {}, {}
        self.vdir = ROOT / "build" / "shorts" / story["name"] / "frames"   # video: <klip>_src / <klip>_out
        self._vcache, self._vcount = {}, {}
        src = ROOT / "build" / "promo" / "upscale"
        for n in (("tiger", "owl", "macaw") if self.kind == "photo" else ()):
            low = QImage(str(src / f"{n}_low.png"))
            # 'önce': düşük çözünürlüklü fotoğraf telefonda büyütülünce nasıl görünüyorsa (yumuşak, bulanık)
            self.before[n] = low.scaled(W, H, Qt.AspectRatioMode.IgnoreAspectRatio,
                                        Qt.TransformationMode.SmoothTransformation).convertToFormat(
                QImage.Format.Format_ARGB32_Premultiplied)
            self.after[n] = QImage(str(src / f"{n}_low_upscaled_4x.png")).convertToFormat(
                QImage.Format.Format_ARGB32_Premultiplied)
        cap = ROOT / "build" / "shorts" / story["name"]
        self.cap_dir = cap / "cap"
        self.meta = json.loads((cap / "cap.json").read_text(encoding="utf-8"))
        self.frames = self.meta["frames"]
        self._cache = {}
        import brand

        self.brand = brand
        self.outro_bg = brand.horizon(W, H, cx=W / 2, top=H * 0.70, R=W * 1.25, logical=2.2, heat=1.0, light_at=-60)
        self.clicks = []
        for k in story.get("clicks", ("drop", "preset", "scale", "preview", "start")):
            ct = self.meta["events"].get(k)
            ft = S.app_time(story, ct) if ct is not None else None
            if ft is not None:
                self.clicks.append((ft, ct))

    # ------------------------------------------------------------------ yardımcılar
    def font(self, px, weight=None, serif=False):
        from PySide6.QtGui import QFont
        from amara import fonts

        f = QFont(fonts.display() if serif else fonts.label())
        f.setPixelSize(int(px))
        f.setWeight(weight or QFont.Weight.Black)
        f.setHintingPreference(QFont.HintingPreference.PreferNoHinting)
        return f

    def text(self, p, s, x, y, px, alpha=1.0, weight=None, serif=False, color=(255, 255, 255), align="center",
             scale=1.0, shadow=True):
        """y: taban çizgisi. scale: ortadan büyütme (pop)."""
        from PySide6.QtGui import QColor, QFontMetricsF, QPainterPath

        if alpha <= 0.01 or not s:
            return
        f = self.font(px, weight, serif)
        fm = QFontMetricsF(f)
        w = fm.horizontalAdvance(s)
        if w > 960:                                      # ekrana (ve Shorts kenar boşluğuna) sığsın
            px = px * 960 / w
            f = self.font(px, weight, serif)
            fm = QFontMetricsF(f)
            w = fm.horizontalAdvance(s)
        ox = x - w / 2 if align == "center" else (x if align == "left" else x - w)
        path = QPainterPath()
        path.addText(ox, y, f, s)
        path.setFillRule(self.Qt.FillRule.WindingFill)   # harfin üst üste binen parçaları delik gibi boyanmasın
        p.save()
        if scale != 1.0:
            cy = y - fm.ascent() / 2
            p.translate(x, cy)
            p.scale(scale, scale)
            p.translate(-x, -cy)
        p.setPen(self.Qt.PenStyle.NoPen)
        if shadow:
            p.setBrush(QColor(0, 0, 0, int(140 * alpha)))
            p.translate(0, px * 0.035)
            p.drawPath(path)
            p.translate(0, -px * 0.035)
        p.setBrush(QColor(*color, int(255 * alpha)))
        p.drawPath(path)
        p.restore()

    def photo(self, p, img, z=1.0, fx=0.5, fy=0.5, clip=None, dx=0.0, dy=0.0):
        """Tam ekran fotoğraf, (fx, fy) noktasına z kat yakınlaşmış."""
        from PySide6.QtCore import QRectF

        sw, sh = img.width() / z, img.height() / z
        sx = clamp(fx * img.width() - sw / 2, 0, img.width() - sw)
        sy = clamp(fy * img.height() - sh / 2, 0, img.height() - sh)
        p.save()
        if clip is not None:
            p.setClipRect(clip)
        p.drawImage(QRectF(dx, dy, W, H), img, QRectF(sx, sy, sw, sh))
        p.restore()

    def shade(self, p, top=0.55, bottom=0.0, h_top=620, h_bottom=520):
        from PySide6.QtGui import QColor, QLinearGradient

        if top:
            g = QLinearGradient(0, 0, 0, h_top)
            g.setColorAt(0, QColor(0, 0, 0, int(255 * top)))
            g.setColorAt(1, QColor(0, 0, 0, 0))
            p.fillRect(0, 0, W, h_top, g)
        if bottom:
            g = QLinearGradient(0, H - h_bottom, 0, H)
            g.setColorAt(0, QColor(0, 0, 0, 0))
            g.setColorAt(1, QColor(0, 0, 0, int(255 * bottom)))
            p.fillRect(0, H - h_bottom, W, h_bottom, g)

    def prism_line(self, p, y=None, x=None, alpha=1.0):
        """Ufuk ışığının renkleri: turuncu → beyaz → mavi süpürme çizgisi."""
        from PySide6.QtCore import QRectF
        from PySide6.QtGui import QColor, QLinearGradient

        if y is not None:
            g = QLinearGradient(0, 0, W, 0)
            r_glow, r_core = QRectF(0, y - 22, W, 44), QRectF(0, y - 3, W, 6)
        else:
            g = QLinearGradient(0, 0, 0, H)
            r_glow, r_core = QRectF(x - 22, 0, 44, H), QRectF(x - 3, 0, 6, H)
        for k, c in ((0.0, (255, 150, 60)), (0.5, (255, 255, 255)), (1.0, (90, 150, 255))):
            g.setColorAt(k, QColor(*c, int(255 * alpha)))
        p.save()
        p.setOpacity(0.28 * alpha)
        p.fillRect(r_glow, g)
        p.setOpacity(alpha)
        p.fillRect(r_core, g)
        p.restore()

    def pill(self, p, s, x, y, alpha=1.0, align="left"):
        from PySide6.QtCore import QRectF
        from PySide6.QtGui import QColor, QFont, QFontMetricsF

        if alpha <= 0.01:
            return
        f = self.font(34, QFont.Weight.Bold)
        w = QFontMetricsF(f).horizontalAdvance(s) + 44
        rx = x if align == "left" else x - w
        p.save()
        p.setOpacity(alpha)
        p.setPen(self.Qt.PenStyle.NoPen)
        p.setBrush(QColor(0, 0, 0, 150))
        p.drawRoundedRect(QRectF(rx, y, w, 58), 29, 29)
        p.restore()
        self.text(p, s, rx + w / 2, y + 41, 34, alpha, QFont.Weight.Bold, shadow=False)

    def wipe(self, p, a, b, k, mode="down", name=""):
        """a'dan b'ye süpürme geçişi (k: 0..1) + ışık çizgisi."""
        from PySide6.QtCore import QRectF

        p.drawImage(0, 0, a)
        if k <= 0:
            return
        if mode == "down":
            edge = H * k
            p.save()
            p.setClipRect(QRectF(0, 0, W, edge))
            p.drawImage(0, 0, b)
            p.restore()
            if k < 1:
                self.prism_line(p, y=edge)
        else:
            edge = W * k if mode == "right" else W * (1 - k)
            p.save()
            p.setClipRect(QRectF(0, 0, edge, H) if mode == "right" else QRectF(edge, 0, W - edge, H))
            p.drawImage(0, 0, b)
            p.restore()
            if k < 1:
                self.prism_line(p, x=edge)

    def zoomed(self, img, z, fx, fy):
        """Fotoğrafın (fx, fy) merkezli z kat yakınlaşmış tam ekran kopyası (QImage)."""
        from PySide6.QtGui import QImage, QPainter

        out = QImage(W, H, QImage.Format.Format_ARGB32_Premultiplied)
        p = QPainter(out)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        self.photo(p, img, z, fx, fy)
        p.end()
        return out

    def vframe(self, clip, n, after=True):
        """Videonun n. çıktı karesi (120 fps dosya). after=False: aynı an, kaynak 30 fps (src[n // 4], 4 kez tekrar)."""
        from PySide6.QtGui import QImage

        key = f"{clip}_{'out' if after else 'src'}"
        if key not in self._vcount:
            self._vcount[key] = len(list((self.vdir / key).glob("*.jpg")))
        i = int(n) if after else int(n) // 4
        i = max(0, min(self._vcount[key] - 1, i))
        if (key, i) not in self._vcache:
            if len(self._vcache) > 24:
                self._vcache.pop(next(iter(self._vcache)))
            self._vcache[(key, i)] = QImage(str(self.vdir / key / f"{i:05d}.jpg")).convertToFormat(
                QImage.Format.Format_ARGB32_Premultiplied)
        return self._vcache[(key, i)]

    # ------------------------------------------------------------------ FPS (video) bölümleri
    def fps_hook(self, p, t, dx, dy):
        """A + B: 30 fps (4 kat yavaş, takılarak) → vuruşta aynı an 120 fps (akıcı)."""
        from PySide6.QtGui import QColor, QFont

        T, cues = self.T, self.s["cues"]
        clip, n0 = self.s["hook"]
        z, fx, fy = 1.0 + 0.10 * ease(t / cues["zoom"]), 0.5, 0.62
        if t < cues["drop"]:
            self.photo(p, self.vframe(clip, n0 + t * FPS, False), z, fx, fy, dx=dx, dy=dy)
        else:
            u = t - cues["drop"]
            k = ease_out(u / 0.6)
            if k < 1:
                self.wipe(p, self.zoomed(self.vframe(clip, n0 + t * FPS, False), z, fx, fy),
                          self.zoomed(self.vframe(clip, n0 + u * FPS, True), z, fx, fy), k, "down")
            else:
                self.photo(p, self.vframe(clip, n0 + u * FPS, True), z, fx, fy, dx=dx, dy=dy)
        self.shade(p, 0.66, 0.2, h_top=880)
        if t < cues["drop"]:
            self.text(p, T["hook1"], W / 2, 330, 70, ease((t - 0.15) / 0.4), QFont.Weight.Bold)
            self.text(p, T["hook2"], W / 2, 580, 250, ease((t - 0.35) / 0.25), scale=back((t - 0.35) / 0.45))
            a3 = ease((t - 1.2) / 0.4) * (0.75 + 0.25 * math.sin(t * 6))
            self.text(p, T["hook3"], W / 2, 720, 62, a3, QFont.Weight.Bold)
        else:
            u = t - cues["drop"]
            v = int(round(30 + 90 * ease_out(u / 0.8)))
            self.text(p, T["reveal1"], W / 2, 330, 70, ease(u / 0.3), QFont.Weight.Bold)
            self.text(p, f"{v} fps", W / 2, 560, 210, 1.0, scale=back(u / 0.4, 2.2))
            self.text(p, T["reveal2"], W / 2, 700, 54, ease((u - 0.9) / 0.35), QFont.Weight.Bold,
                      color=(230, 230, 236))
            if u < 0.3:                                          # vuruşta beyaz parlama
                p.fillRect(0, 0, W, H, QColor(255, 255, 255, int(110 * (1 - u / 0.3))))

    def fps_compare(self, p, t):
        """C: aynı şerit üstte 30 fps, altta 120 fps (ikisi de 4 kat ağır çekim)."""
        from PySide6.QtCore import QRectF
        from PySide6.QtGui import QColor

        T, cues = self.T, self.s["cues"]
        clip, n0, sy = self.s["compare"]
        u = t - cues["zoom"]
        n = n0 + u * FPS
        self.photo(p, self.vframe(clip, n, True), 1.25, 0.5, 0.65)
        p.fillRect(0, 0, W, H, QColor(0, 0, 0, 205))
        pop = ease(u / 0.35)
        src = QRectF(0, sy, W, 560)
        p.save()
        p.setOpacity(pop)
        p.drawImage(QRectF(-80 * (1 - pop), 340, W, 560), self.vframe(clip, n, False), src)
        p.drawImage(QRectF(80 * (1 - pop), 920, W, 560), self.vframe(clip, n, True), src)
        p.restore()
        self.prism_line(p, y=910, alpha=0.9 * pop)
        self.text(p, T["zoom"], W / 2, 290, 74, ease(u / 0.35), scale=back(u / 0.45))
        self.pill(p, T["before"], 40, 362, ease((u - 0.4) / 0.3))
        self.pill(p, T["after"], 40, 942, ease((u - 0.4) / 0.3))

    def fps_montage(self, p, t):
        from PySide6.QtGui import QColor

        T, st = self.T, self.s
        for idx, (clip, m0, m1, key, n0, z0, fx, fy) in enumerate(st["montage"]):
            if m0 <= t < m1:
                wt = next(w for w in st["cues"]["wipes"] if m0 <= w < m1)
                z = z0 * (1.0 + 0.06 * ease((t - m0) / (m1 - m0)))
                n = n0 + (t - m0) * FPS
                k = ease_out((t - wt) / 0.55)
                mode = ("right", "down", "left")[idx % 3]
                self.wipe(p, self.zoomed(self.vframe(clip, n, False), z, fx, fy),
                          self.zoomed(self.vframe(clip, n, True), z, fx, fy), k, mode)
                self.shade(p, 0.55, 0.3)
                self.text(p, T[key], W / 2, 400, 88, ease((t - m0) / 0.3), scale=back((t - m0) / 0.45))
                self.pill(p, T["before"] if t < wt else T["after"], 48, 470, 1.0)
                if 0 <= t - wt < 0.22:
                    p.fillRect(0, 0, W, H, QColor(255, 255, 255, int(70 * (1 - (t - wt) / 0.22))))
                break

    def cap_frame(self, ct):
        from PySide6.QtGui import QImage

        i = min(len(self.frames) - 1, max(0, bisect_left(self.frames, ct)))
        if i not in self._cache:
            if len(self._cache) > 40:
                self._cache.clear()
            self._cache[i] = QImage(str(self.cap_dir / f"{i:05d}.jpg"))
        return i, self._cache[i]

    def cam_rect(self, seg, t):
        """Kayıt karesinde kameranın baktığı kare (x, y, kenar): seçili parçaların birleşimi + pay."""
        f0, f1, c0, speed, parts, _key = seg[:6]
        side = seg[6] if len(seg) > 6 else 640
        ct = c0 + (t - f0) * speed
        i = min(len(self.frames) - 1, max(0, bisect_left(self.frames, ct)))
        rs = [self.meta["rects"][i].get(k) for k in parts]
        rs = [r for r in rs if r]
        if not rs:
            return (220.0, 0.0, float(side))
        x0 = min(r[0] for r in rs)
        y0 = min(r[1] for r in rs)
        x1 = max(r[0] + r[2] for r in rs)
        y1 = max(r[1] + r[3] for r in rs)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        anchor = seg[7] if len(seg) > 7 else None
        if anchor is not None:                                  # sabit köşe: (ax, ay) birleşimin içinde oran
            if x1 - x0 > side:
                cx = x0 + side / 2 + (x1 - x0 - side) * anchor[0]
            if y1 - y0 > side:
                cy = y0 + side / 2 + (y1 - y0 - side) * anchor[1]
        elif x1 - x0 > side * 0.85 or y1 - y0 > side * 0.85:   # parça kareye sığmıyor: imleci (yumuşatılmış) izle
            j0 = bisect_left(self.frames, ct - 0.3)
            j1 = max(j0 + 1, bisect_left(self.frames, ct + 0.3))
            pts = [c for c in self.meta["cursor"][j0:j1] if -500 < c[0] < 1940 and -500 < c[1] < 1400]
            if pts:
                mx = sum(c[0] for c in pts) / len(pts)
                my = sum(c[1] for c in pts) / len(pts)
                if x1 - x0 > side * 0.85:
                    cx = clamp(mx, x0 + side / 2 - 80, x1 - side / 2 + 80)
                if y1 - y0 > side * 0.85:
                    cy = clamp(my, y0 + side / 2 - 80, y1 - side / 2 + 80)
        sx = clamp(cx - side / 2, 120, 1440 - side)
        sy = clamp(cy - side / 2, 0, 900 - side)
        return (sx, sy, side)

    # ------------------------------------------------------------------ kare
    def render(self, t):
        from PySide6.QtCore import QPointF, QRectF
        from PySide6.QtGui import QColor, QFont, QImage, QPainter, QPainterPath, QPen

        T, st = self.T, self.s
        cues = st["cues"]
        img = QImage(W, H, QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(QColor(0, 0, 0))
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        shake = 0.0
        for hit in [cues["drop"], *cues["wipes"], cues["outro"]]:
            if 0 <= t - hit < 0.28:
                shake = 9 * (1 - (t - hit) / 0.28)
        dx = shake * math.sin(t * 90)
        dy = shake * math.cos(t * 73)
        eye = (0.47, 0.40)

        if t < cues["zoom"] and self.kind == "video":           # A + B (video)
            self.fps_hook(p, t, dx, dy)
        elif t < cues["app"] and self.kind == "video":           # C (video)
            self.fps_compare(p, t)
        elif t < cues["zoom"]:                                  # A + B: kanca ve açılış
            z = 1.0 + 0.10 * ease(t / cues["zoom"])
            if t < cues["drop"]:
                self.photo(p, self.before["tiger"], z, *eye, dx=dx, dy=dy)
            else:
                k = ease_out((t - cues["drop"]) / 0.6)
                self.wipe(p, self.zoomed(self.before["tiger"], z, *eye), self.zoomed(self.after["tiger"], z, *eye),
                          k, "down")
            self.shade(p, 0.62, 0.35)
            if t < cues["drop"]:
                a = ease((t - 0.15) / 0.4)
                self.text(p, T["hook1"], W / 2, 330, 70, a, QFont.Weight.Bold)
                self.text(p, T["hook2"], W / 2, 580, 250, ease((t - 0.35) / 0.25), scale=back((t - 0.35) / 0.45))
                a3 = ease((t - 1.4) / 0.4) * (0.75 + 0.25 * math.sin(t * 6))
                self.text(p, T["hook3"], W / 2, 1460, 58, a3, QFont.Weight.Bold)
            else:
                k = ease_out((t - cues["drop"] - 0.1) / 1.1)
                w_, h_ = int(270 + 810 * k), int(480 + 1440 * k)
                self.text(p, T["reveal1"], W / 2, 330, 70, ease((t - cues["drop"]) / 0.3), QFont.Weight.Bold)
                self.text(p, f"{w_}x{h_}", W / 2, 520, 150, 1.0, scale=back((t - cues["drop"]) / 0.4, 2.2))
            if 0 <= t - cues["drop"] < 0.3:                     # vuruşta beyaz parlama
                p.fillRect(0, 0, W, H, QColor(255, 255, 255, int(110 * (1 - (t - cues["drop"]) / 0.3))))
        elif t < cues["app"]:                                    # C: göze yakın, önce / sonra
            u = t - cues["zoom"]
            z = 1.10 + 1.6 * ease(u / 0.8)
            split = W * (0.5 + 0.28 * math.sin(max(0.0, u - 0.9) * math.pi / (2 * S.BEAT)))
            self.photo(p, self.after["tiger"], z, *eye, dx=dx, dy=dy)
            self.photo(p, self.before["tiger"], z, *eye, clip=QRectF(0, 0, split, H), dx=dx, dy=dy)
            self.prism_line(p, x=split, alpha=0.9)
            self.shade(p, 0.6, 0.3)
            self.text(p, T["zoom"], W / 2, 380, 78, ease(u / 0.35), scale=back(u / 0.45))
            self.pill(p, T["before"], 48, 470, ease((u - 0.5) / 0.3))
            self.pill(p, T["after"], W - 48, 470, ease((u - 0.5) / 0.3), align="right")
        elif t < st["montage"][0][1]:                            # D: uygulamada gerçek kullanım
            segs = st["app"]
            si = max(i for i, sg in enumerate(segs) if sg[0] <= t)
            seg = segs[si]
            f0, f1, c0, speed, parts, key = seg[:6]
            ct = c0 + (t - f0) * speed
            fi, frame = self.cap_frame(ct)
            cam = self.cam_rect(seg, t)
            if si > 0 and t - f0 < 0.4:                          # kamera parçalar arası kayar
                prev = self.cam_rect(segs[si - 1], segs[si - 1][1] - 0.001)
                k = ease((t - f0) / 0.4)
                cam = tuple(a + (b - a) * k for a, b in zip(prev, cam))
            sx, sy, side = cam
            box = QRectF(40, 560, 1000, 1000)
            s = box.width() / side
            pop = ease((t - cues["app"]) / 0.35)
            p.save()
            p.setOpacity(pop)
            path = QPainterPath()
            path.addRoundedRect(box, 34, 34)
            p.setClipPath(path)
            p.drawImage(box, frame, QRectF(sx, sy, side, side))
            cx, cy = self.meta["cursor"][fi]                     # imleç
            px_, py_ = box.left() + (cx - sx) * s, box.top() + (cy - sy) * s
            if box.adjusted(-30, -30, 30, 30).contains(QPointF(px_, py_)):
                for ft, _ct in self.clicks:                      # tık dalgası
                    if 0 <= t - ft < 0.45:
                        r = 18 + 70 * ease_out((t - ft) / 0.45)
                        p.setPen(QPen(QColor(255, 255, 255, int(220 * (1 - (t - ft) / 0.45))), 4))
                        p.setBrush(self.Qt.BrushStyle.NoBrush)
                        p.drawEllipse(QPointF(px_, py_), r, r)
                arrow = QPainterPath()
                for ax, ay in ((0, 0), (0, 44), (11, 34), (19, 52), (27, 48), (19, 31), (34, 31)):
                    arrow.lineTo(px_ + ax, py_ + ay) if (ax or ay) else arrow.moveTo(px_, py_)
                arrow.closeSubpath()
                p.setPen(QPen(QColor(0, 0, 0), 3))
                p.setBrush(QColor(255, 255, 255))
                p.drawPath(arrow)
            p.restore()
            p.save()
            p.setOpacity(pop * 0.5)
            p.setPen(QPen(QColor(255, 255, 255, 60), 2))
            p.setBrush(self.Qt.BrushStyle.NoBrush)
            p.drawRoundedRect(box, 34, 34)
            p.restore()
            u = t - cues["app"]
            if u < 1.1:                                          # "Nasıl mı? Tek uygulama."
                self.text(p, T["how"], W / 2, 420, 92, ease(u / 0.25) * ease((1.1 - u) / 0.25),
                          scale=back(u / 0.4))
            else:
                ku = t - max(f0, cues["app"] + 1.1)
                first = si == 0 or segs[si - 1][5] != key
                a = ease(ku / 0.25) if first else 1.0
                self.text(p, T[key], W / 2, 430, 84, a, scale=back(ku / 0.4) if first else 1.0)
            keys = sorted({sg[5] for sg in segs}, key=[sg[5] for sg in segs].index)
            step = keys.index(key) + 1
            self.text(p, f"{step} / {len(keys)}", W / 2, 1650, 40, 0.6 * pop, QFont.Weight.Bold,
                      color=(200, 200, 210))
            if key in st.get("sped", ()):                        # hızlandırılmış parça: dürüst not
                self.pill(p, T["sped"], box.right() - 20, box.top() + 20, 0.85 * pop, align="right")
        elif t < cues["facts"] and self.kind == "video":         # E (video)
            self.fps_montage(p, t)
        elif t < cues["facts"]:                                  # E: hızlı örnekler
            for n, m0, m1, key in st["montage"]:
                if m0 <= t < m1:
                    wt = next(w for w in cues["wipes"] if m0 <= w < m1)
                    z = 1.0 + 0.10 * ease((t - m0) / (m1 - m0))
                    fy = 0.42 if n != "macaw" else 0.38
                    k = ease_out((t - wt) / 0.55)
                    mode = {"owl": "right", "macaw": "down", "tiger": "left"}[n]
                    self.wipe(p, self.zoomed(self.before[n], z, 0.5, fy), self.zoomed(self.after[n], z, 0.5, fy),
                              k, mode)
                    self.shade(p, 0.35, 0.55)
                    self.text(p, T[key], W / 2, 1420, 88, ease((t - m0) / 0.3), scale=back((t - m0) / 0.45))
                    self.pill(p, T["before"] if t < wt else T["after"], 48, 300, 1.0)
                    if 0 <= t - wt < 0.22:
                        p.fillRect(0, 0, W, H, QColor(255, 255, 255, int(70 * (1 - (t - wt) / 0.22))))
                    break
        elif t < cues["outro"]:                                  # F: gerçekler
            u = t - cues["facts"]
            if self.kind == "video":
                clip, n0 = st["facts_bg"]
                self.photo(p, self.vframe(clip, n0 + u * FPS, True), 1.15 + 0.05 * u / 3, 0.5, 0.6)
            else:
                self.photo(p, self.after["tiger"], 1.15 + 0.05 * u / 3, 0.5, 0.45)
            p.fillRect(0, 0, W, H, QColor(0, 0, 0, 175))
            self.text(p, T["facts1"], W / 2, 880, 80, ease(u / 0.3), scale=back(u / 0.45))
            self.text(p, T["facts2"], W / 2, 1010, 64, ease((u - 0.8) / 0.3), QFont.Weight.Bold,
                      color=(225, 225, 232), scale=back((u - 0.8) / 0.45))
        else:                                                    # G: kapanış
            u = t - cues["outro"]
            p.drawImage(0, 0, self.outro_bg)
            a = ease(u / 0.5)
            p.save()
            p.setOpacity(a)
            self.brand.wordmark(p, W / 2, 760, 92, "center")
            p.restore()
            self.text(p, T["out1"], W / 2, 980, 96, ease((u - 0.3) / 0.35), QFont.Weight.Normal, serif=True)
            self.text(p, T["out2"], W / 2, 1110, 62, ease((u - 0.7) / 0.35), QFont.Weight.Bold,
                      scale=back((u - 0.7) / 0.45))
            self.text(p, "amara032.itch.io/amara-suite", W / 2, 1190, 42, ease((u - 0.9) / 0.35) * 0.85,
                      QFont.Weight.DemiBold, color=(215, 215, 225))
            self.text(p, T["out3"], W / 2, 1290, 36, ease((u - 1.2) / 0.35) * 0.7, QFont.Weight.Medium,
                      color=(180, 180, 190))
            if u < 0.3:
                p.fillRect(0, 0, W, H, QColor(255, 255, 255, int(120 * (1 - u / 0.3))))
            fade = clamp((t - (st["dur"] - 0.6)) / 0.6)
            if fade:
                p.fillRect(0, 0, W, H, QColor(0, 0, 0, int(255 * fade)))
        p.end()
        return img


def render_video(story, lang, out: Path):
    from amara.ffmpeg import find_ffmpeg

    sh = Short(story, lang)
    audio = ROOT / "build" / "shorts" / story["name"] / "audio.wav"
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [find_ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgra",
           "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-"]
    if audio.exists():
        cmd += ["-i", str(audio), "-c:a", "aac", "-b:a", "192k", "-shortest"]
    cmd += ["-c:v", "libx264", "-crf", "17", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(out)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(story["dur"] * FPS)
    for i in range(n):
        img = sh.render(i / FPS)
        proc.stdin.write(bytes(img.constBits())[: W * H * 4])
        if i % 150 == 0:
            print(f"  {out.name}: {i / FPS:4.1f} / {story['dur']:.1f} s", flush=True)
    proc.stdin.close()
    proc.wait()
    print("ok:", out, f"{out.stat().st_size / 1e6:.1f} MB", flush=True)


def main():
    import shutil

    args = sys.argv[1:]
    name = args[0] if args and not args[0].startswith("--") else "upscale"
    story = S.STORIES[name]
    work = ROOT / "build" / "shorts" / name / "appdata_make"   # ayarlar geçici klasörde
    shutil.rmtree(work, ignore_errors=True)
    (work / "AmaraSuite").mkdir(parents=True)
    (work / "AmaraSuite" / "settings.json").write_text(json.dumps({"language": "en"}), encoding="utf-8")
    os.environ["APPDATA"] = str(work)
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    assert "amara.settings" not in sys.modules
    from PySide6.QtWidgets import QApplication

    app = QApplication(sys.argv[:1])  # noqa: F841
    from amara import fonts

    fonts.init()
    if "--preview" in args:
        lang = args[args.index("--lang") + 1] if "--lang" in args else "en"
        sh = Short(story, lang)
        for t in (float(x) for x in args[args.index("--preview") + 1].split(",")):
            sh.render(t).save(str(ROOT / "build" / "shorts" / name / f"preview_{lang}_{t:05.2f}.png"))
            print("preview", t)
        return
    for lang in ("en", "tr"):
        render_video(story, lang, ROOT / "marketing" / "shorts" / f"{name}_{lang}.mp4")


if __name__ == "__main__":
    main()
