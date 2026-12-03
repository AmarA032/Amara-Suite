"""'Ağ' arka plan stili: yavaş süzülen noktalar, yakın olanlar arasında ince çizgiler, fare yaklaşınca kaçışma.

JavaScript parçacık kütüphanelerinin görünüşü, gömülü tarayıcı olmadan (yerli QPainter + numpy):
- Hareket ve çizgi çiftleri karede bir kez numpy ile; çizgiler saydamlık kümelerine ayrılıp tek çağrıda çizilir.
- Görselleştirici sesi duyuyorsa bas vuruşunda noktalar büyür, çizgiler parlar.
- Pencere odakta değilken / küçültülmüşken hiç çalışmaz (ana pencere karar verir).
"""
import math

import numpy as np
from PySide6.QtCore import QLineF, QPointF, Qt
from PySide6.QtGui import QColor, QPainter, QPen, QPolygonF

from .visualizer import colors

LINK = 130.0            # bu uzaklıktan yakın iki nokta arasında çizgi
PUSH_R = 150.0          # farenin itme yarıçapı
MAX_DRIFT = 22.0        # süzülme hızı üst sınırı (px/sn)
_BUCKETS = 4            # çizgi saydamlık kümeleri


class Network:
    def __init__(self, w: float, h: float, rng: np.random.Generator | None = None):
        self.rng = rng or np.random.default_rng()
        self.resize(w, h, reseed=True)

    def resize(self, w: float, h: float, reseed: bool = False):
        self.w, self.h = max(50.0, float(w)), max(50.0, float(h))
        n = int(max(30, min(90, self.w * self.h / 16000)))
        if reseed or not hasattr(self, "pos") or len(self.pos) != n:
            self.pos = np.column_stack((self.rng.uniform(0, self.w, n), self.rng.uniform(0, self.h, n)))
            ang = self.rng.uniform(0, 2 * math.pi, n)
            sp = self.rng.uniform(6, MAX_DRIFT, n)
            self.base = np.column_stack((np.cos(ang) * sp, np.sin(ang) * sp))
            self.vel = self.base.copy()
            self.size = self.rng.uniform(1.4, 2.6, n)
        else:
            self.pos[:, 0] = np.clip(self.pos[:, 0], 0, self.w)
            self.pos[:, 1] = np.clip(self.pos[:, 1], 0, self.h)

    def step(self, dt: float, mouse: QPointF | None, bass: float):
        if mouse is not None:
            d = self.pos - (mouse.x(), mouse.y())
            dist = np.hypot(d[:, 0], d[:, 1])
            near = dist < PUSH_R
            if near.any():
                k = ((1.0 - dist[near] / PUSH_R) * 900.0 * dt / np.maximum(dist[near], 1.0))[:, None]
                self.vel[near] += d[near] * k
        self.vel += (self.base - self.vel) * min(1.0, dt * 1.5)          # itişten sonra kendi süzülmesine döner
        sp = np.hypot(self.vel[:, 0], self.vel[:, 1])
        fast = sp > 260.0
        if fast.any():
            self.vel[fast] *= (260.0 / sp[fast])[:, None]
        self.pos += self.vel * dt * (1.0 + 0.35 * bass)
        m = 20.0                                                          # kenardan çıkan karşıdan girer
        self.pos[:, 0] = np.where(self.pos[:, 0] < -m, self.w + m, np.where(self.pos[:, 0] > self.w + m, -m,
                                                                            self.pos[:, 0]))
        self.pos[:, 1] = np.where(self.pos[:, 1] < -m, self.h + m, np.where(self.pos[:, 1] > self.h + m, -m,
                                                                            self.pos[:, 1]))

    def links(self):
        """(i, j, uzaklık) — i < j ve uzaklık < LINK."""
        d = self.pos[:, None, :] - self.pos[None, :, :]
        dist = np.hypot(d[..., 0], d[..., 1])
        i, j = np.nonzero(np.triu(dist < LINK, 1))
        return i, j, dist[i, j]

    def paint(self, p: QPainter, bass: float = 0.0):
        dot_col, line_col = colors()
        p.save()
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        i, j, dist = self.links()
        if len(i):
            strength = 1.0 - dist / LINK
            bucket = np.minimum((strength * _BUCKETS).astype(int), _BUCKETS - 1)
            for b in range(_BUCKETS):
                sel = np.nonzero(bucket == b)[0]
                if not len(sel):
                    continue
                c = QColor(line_col)
                c.setAlphaF(min(1.0, (b + 1) / _BUCKETS * 0.32 * (1.0 + 0.6 * bass)))
                p.setPen(QPen(c, 1.0))
                a, z = self.pos[i[sel]], self.pos[j[sel]]
                p.drawLines([QLineF(a[k, 0], a[k, 1], z[k, 0], z[k, 1]) for k in range(len(sel))])
        c = QColor(dot_col)
        c.setAlphaF(min(1.0, 0.75 + 0.25 * bass))
        for big in (False, True):                                          # iki boy: tek çağrıda yuvarlak noktalar
            sel = self.size >= 2.0 if big else self.size < 2.0
            pen = QPen(c, (3.6 if big else 2.6) * (1.0 + 0.7 * bass), Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap)
            p.setPen(pen)
            p.drawPoints(QPolygonF([QPointF(x, y) for x, y in self.pos[sel]]))
        p.restore()
