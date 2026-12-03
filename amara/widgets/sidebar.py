"""Kenar çubuğu.

- Kategori (menü):   simge + ad + açılınca dönen ok (akordeon: biri açılınca diğerleri kapanır)
- Araç (seçenek):    kategorinin altında, girintili satır
- Seçili araç:       satır hafifçe aydınlanır + solunda parlayan, yaylı seçim çubuğu (GlowBar):
                     araçtan araca geçerken eski satırdan yenisine uzayıp sallanarak oturur
Hover / seçim animasyonları kısa (140-260 ms) ve sadece tıklama/hover anında çalışır.
"""
import math
import random

from PySide6.QtCore import (QElapsedTimer, QEasingCurve, QEvent, QObject, QPoint, QPointF, QPropertyAnimation, QRect, QRectF,
                          QSize, Qt, QTimer, QVariantAnimation, Signal)
from PySide6.QtGui import QColor, QFont, QImage, QPainter, QPixmap, QRadialGradient, QRegion
from PySide6.QtWidgets import (QFrame, QHBoxLayout, QLabel, QLineEdit, QPushButton, QScrollArea, QSizePolicy,
                               QVBoxLayout, QWidget)

from .. import fonts, icons, sounds, theme
from ..i18n import i18n, t
from ..pages import CATEGORIES, PAGES
from ..settings import settings
from .basic import Hairline

QMAX = 16777215
BAR_W = 3.0       # seçim çubuğunun dinlenirken kalınlığı (px)
BAR_INSET = 15    # çubuk, satır simgesinin merkezinden bu kadar solda


def _lerp(a: QColor, b: QColor, f: float) -> QColor:
    f = max(0.0, min(1.0, f))
    return QColor(round(a.red() + (b.red() - a.red()) * f), round(a.green() + (b.green() - a.green()) * f),
                  round(a.blue() + (b.blue() - a.blue()) * f), round(a.alpha() + (b.alpha() - a.alpha()) * f))


def _font(family: str, pt: float, weight=QFont.Weight.Normal, spacing: float = 0.0) -> QFont:
    return fonts.make(family, pt, weight, spacing)


class _Animated(QPushButton):
    """hover ve seçim değerlerini 0→1 arası yumuşak değiştiren buton tabanı."""

    def __init__(self):
        super().__init__()
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setProperty("silent", True)
        self._hov = 0.0
        self._sel = 0.0
        self._a_hov = self._mk_anim("_hov", 140)
        self._a_sel = self._mk_anim("_sel", 260)

    def _mk_anim(self, attr, ms):
        a = QVariantAnimation(self)
        a.setDuration(ms)
        a.setEasingCurve(QEasingCurve.Type.OutCubic)
        a.valueChanged.connect(lambda v, n=attr: (setattr(self, n, float(v)), self.update()))
        return a

    def _go(self, anim, attr, target, animate=True):
        anim.stop()
        if not animate or not settings.get("animations") or not self.isVisible():
            setattr(self, attr, target)
            self.update()
            return
        anim.setStartValue(getattr(self, attr))
        anim.setEndValue(float(target))
        anim.start()

    def enterEvent(self, e):
        self._go(self._a_hov, "_hov", 1.0)
        super().enterEvent(e)

    def leaveEvent(self, e):
        self._go(self._a_hov, "_hov", 0.0)
        super().leaveEvent(e)

    def _x(self, x, w=0):
        """RTL dillerde (Arapça) yatay konumu aynala."""
        return self.width() - x - w if self.layoutDirection() == Qt.LayoutDirection.RightToLeft else x

    def _align(self):
        rtl = self.layoutDirection() == Qt.LayoutDirection.RightToLeft
        return (Qt.AlignmentFlag.AlignRight if rtl else Qt.AlignmentFlag.AlignLeft) | Qt.AlignmentFlag.AlignVCenter

class NavItem(_Animated):
    """Bir araç (sayfa). variant='child' tepsi içinde, 'top' tek başına (İndir, Ayarlar)."""

    def __init__(self, pid: str, icon: str, variant: str = "child"):
        super().__init__()
        self.pid, self.icon, self.variant = pid, icon, variant
        self.setObjectName("NavItem")
        self._label = ""
        i18n.bind(self, lambda w: w._retext())

    def _retext(self):
        self._label = t(f"nav.{self.pid}")
        self.setToolTip(t(f"page.{self.pid}.sub"))
        self.setAccessibleName(self._label)                 # yazıyı kendisi çiziyor: ekran okuyucuya adını ver
        self.setAccessibleDescription(self.toolTip())
        self.update()

    def search_text(self) -> str:
        return " ".join((self._label, t(f"page.{self.pid}.title"), t(f"page.{self.pid}.sub"), self.pid)).casefold()

    def set_selected(self, on: bool, animate=True):
        self._go(self._a_sel, "_sel", 1.0 if on else 0.0, animate)

    def sizeHint(self):
        return QSize(200, 36)

    def minimumSizeHint(self):
        return self.sizeHint()

    def paintEvent(self, e):
        """Seçenek satırı: aracın kendi simgesi + yazı. Seçilince satırın zemini hafifçe aydınlanır,
        simge vurgu rengine geçer (renkler hazır simgelerin saydamlıkla karıştırılmasıyla: animasyonda
        her karede yeni simge çizilmez)."""
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        w, h = self.width(), self.height()
        sel, hov = self._sel, self._hov
        text_c, muted = QColor(th["text"]), QColor(th["muted"])
        top = self.variant == "top"
        mark_x = 20 if top else 32
        text_x = mark_x + 18
        bg = QColor(th["text"])
        bg.setAlphaF(0.035 * hov + 0.06 * sel)
        if bg.alphaF() > 0.003:
            p.setPen(Qt.PenStyle.NoPen)
            p.setBrush(bg)
            left = mark_x - BAR_INSET - 5      # zemin, soldaki parlayan seçim çubuğunu da içine alır
            p.drawRoundedRect(QRectF(self._x(left, w - left - 2), 2, w - left - 2, h - 4), 8, 8)
        cx, cy = self._x(mark_x), h / 2
        # alt menü simgeleri ana menülerinkinden küçük: göz önce kategori başlıklarını okusun
        isz = 16 if top else 13
        for col, a in (("muted", (1 - hov) * (1 - sel)), ("text", hov * (1 - sel)), ("accent", sel)):
            if a > 0.01:
                p.setOpacity(a)
                p.drawPixmap(QPointF(cx - isz / 2, cy - isz / 2), icons.pixmap(self.icon, isz, col))
        p.setOpacity(1.0)
        right = 8
        p.setFont(fonts.make(th.get("f_body", "Segoe UI"), self.font().pointSizeF() + 0.5))
        p.setPen(_lerp(_lerp(muted, text_c, 0.35 + 0.65 * hov), text_c, sel))
        tr_ = QRectF(self._x(text_x, w - text_x - right), 0, w - text_x - right, h)
        p.drawText(tr_, self._align(), p.fontMetrics().elidedText(self._label, Qt.TextElideMode.ElideRight, int(tr_.width())))


class CategoryButton(_Animated):
    """Menü başlığı: elmas işaret + kategori adı (normal yazım, kalın; eskiden aralıklı BÜYÜK HARF'ti)."""

    def __init__(self, cid: str, key: str, index: int, count: int):
        super().__init__()
        self.cid, self.key, self.index, self.count = cid, key, index, count
        self.setObjectName("NavCategory")
        self.active = False
        self.is_open = False
        self._rot = 0.0
        self._a_rot = self._mk_anim("_rot", 220)
        i18n.bind(self, lambda w: (w.setAccessibleName(t(w.key)), w.update()))

    def set_open(self, on: bool, animate=True):
        self.is_open = on
        self._go(self._a_rot, "_rot", 1.0 if on else 0.0, animate)

    def set_active(self, on: bool):
        self.active = on
        self.update()

    def sizeHint(self):
        return QSize(200, 40)

    def minimumSizeHint(self):
        return self.sizeHint()

    def paintEvent(self, e):
        """Menü başlığı: kategori simgesi + adı + sağda açılınca aşağı dönen ok."""
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        w, h = self.width(), self.height()
        text_c, muted, acc2 = QColor(th["text"]), QColor(th["muted"]), QColor(th["accent2"])
        m = self._rot                      # 0 = kapalı, 1 = açık
        lit = max(m, self._hov)
        cx, cy = self._x(20), h / 2
        from ..pages import CAT_ICONS

        name = CAT_ICONS.get(self.cid, "")
        if self.active:
            p.drawPixmap(QPointF(cx - 8, cy - 8), icons.pixmap(name, 16, "accent2"))
        else:
            for col, a in (("muted", 1 - lit), ("text", lit)):
                if a > 0.01:
                    p.setOpacity(a)
                    p.drawPixmap(QPointF(cx - 8, cy - 8), icons.pixmap(name, 16, col))
            p.setOpacity(1.0)
        # açılır ok: kapalıyken sağa (soldan sağa dillerde), açıkken aşağı bakar
        ax = self._x(w - 22)
        p.save()
        p.translate(ax, cy)
        p.rotate(-90 * (1 - m) * (-1 if self.layoutDirection() == Qt.LayoutDirection.RightToLeft else 1))
        p.setOpacity(0.45 + 0.55 * lit)
        p.drawPixmap(QPointF(-7, -7), icons.pixmap("chevron-down", 14, "muted"))
        p.restore()
        p.setFont(fonts.make(th.get("f_label", "Segoe UI"), self.font().pointSizeF() + 0.5, QFont.Weight.DemiBold))
        p.setPen(acc2 if self.active else _lerp(muted, text_c, 0.35 + lit * 0.65))
        p.drawText(QRectF(self._x(38, w - 66), 0, w - 66, h), self._align(), t(self.key))


class NavTray(QFrame):
    """Kategorinin araçlarını tutan, açılıp kapanan sade liste."""

    def __init__(self):
        super().__init__()
        self.setObjectName("NavTray")
        # satırlar ayrı bir gövdede, hep tam boyunda durur; tepsi açılıp kapanırken sadece görünen kısım değişir
        # (eskiden tepsinin kendi düzeni küçülünce satırlar üst üste ezilip yazılar birbirine giriyordu)
        self.body = QWidget(self)
        self.lay = QVBoxLayout(self.body)
        self.lay.setContentsMargins(0, 0, 0, 8)
        self.lay.setSpacing(0)
        self.body.installEventFilter(self)
        self.setSizePolicy(QSizePolicy.Policy.Preferred, QSizePolicy.Policy.Fixed)
        self._anim = None

    def sizeHint(self):
        return self.body.sizeHint()

    def minimumSizeHint(self):
        return QSize(0, 0)

    def _fit_body(self):
        self.body.setGeometry(0, 0, self.width(), self.body.sizeHint().height())

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self._fit_body()

    def eventFilter(self, obj, ev):
        if obj is self.body and ev.type() == QEvent.Type.LayoutRequest:   # arama satır gizledi / gösterdi
            self.updateGeometry()
            self._fit_body()
        return False

    def animate(self, open_: bool, animate=True):
        if self._anim:
            self._anim.stop()
            self._anim = None
        if not animate or not settings.get("animations"):
            self.setMaximumHeight(QMAX)
            self.setVisible(open_)
            return
        target = self.sizeHint().height()
        a = QPropertyAnimation(self, b"maximumHeight", self)
        a.setDuration(240)
        a.setEasingCurve(QEasingCurve.Type.OutCubic)
        if open_:
            self.setMaximumHeight(0)
            self.show()
            a.setStartValue(0)
            a.setEndValue(target)
            a.finished.connect(lambda: self.setMaximumHeight(QMAX))
        else:
            if self.isHidden():
                return
            a.setStartValue(self.height())
            a.setEndValue(0)
            a.finished.connect(lambda: (self.hide(), self.setMaximumHeight(QMAX)))
        self._anim = a
        a.start()


def _box_blur(a, r: int, axis: int):
    """numpy kutu bulanıklığı (kümülatif toplamla, yarıçap r). Üç kez uygulanınca Gauss'a çok yakın."""
    import numpy as np

    pad = [(0, 0), (0, 0)]
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad), axis=axis)
    n = 2 * r + 1
    return (c[:, n:] - c[:, :-n]) / n if axis == 1 else (c[n:, :] - c[:-n, :]) / n


class Brand(QWidget):
    """Logo: AMARA + SUITE.
    - Arada bir (35-75 sn'de bir, bir de pencereden ışık geçerken) yumuşakça parlayıp söner.
    - Üstüne gelince yazılar fareyi hafifçe izler: AMARA biraz daha çok, SUITE daha az (derinlik hissi).
    Animasyonlar kapalıysa sabit durur; parlama yokken hiçbir zamanlayıcı çalışmaz."""

    PULSE = 2.8                 # parlayıp sönme süresi (sn)
    MOVE_A = (4.0, 2.4)         # AMARA en fazla bu kadar kayar (px)
    MOVE_S = (2.2, 1.3)         # SUITE

    def __init__(self):
        super().__init__()
        self.setFixedHeight(62)
        self.setMouseTracking(True)
        self._off = QPointF()
        self._goal = QPointF()
        self._glow = 0.0
        self._pulse_t = -1.0
        self._glow_key = None
        self._glow_pm = None
        self._rng = random.Random()
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        from .. import frames

        frames.bind(self._timer, 16)
        self._next = QTimer(self)
        self._next.setSingleShot(True)
        self._next.timeout.connect(self.pulse)
        self._schedule()

    def _schedule(self):
        self._next.start(int(self._rng.uniform(35, 75) * 1000))

    def _live(self) -> bool:
        win = self.window()
        return bool(settings.get("animations")) and self.isVisible() and not win.isMinimized()

    def pulse(self):
        """Logoyu bir kez parlatıp söndür."""
        self._schedule()
        if not self._live() or self._pulse_t >= 0:
            return
        self._pulse_t = 0.0
        self._run()

    def _run(self):
        if not self._timer.isActive():
            self._clock.restart()
            self._timer.start()

    def mouseMoveEvent(self, e):
        if not settings.get("animations"):
            return
        pos = e.position()
        w, h = max(1.0, float(self.width())), max(1.0, float(self.height()))
        self._goal = QPointF(max(-1.0, min(1.0, (pos.x() - w * 0.4) / (w * 0.45))),
                             max(-1.0, min(1.0, (pos.y() - h * 0.45) / (h * 0.5))))
        self._run()

    def leaveEvent(self, e):
        self._goal = QPointF()
        if self._off != self._goal:
            self._run()
        super().leaveEvent(e)

    def _tick(self):
        dt = min(0.05, max(0.001, self._clock.restart() / 1000.0))
        d = self._goal - self._off
        if abs(d.x()) + abs(d.y()) < 0.004:
            self._off = QPointF(self._goal)
        else:
            self._off += d * (1.0 - math.exp(-dt * 8.0))       # yumuşak takip (yaylı değil, salınmaz)
        if self._pulse_t >= 0:
            self._pulse_t += dt
            x = self._pulse_t / self.PULSE
            if x >= 1.0:
                self._pulse_t, self._glow = -1.0, 0.0
            elif x < 0.35:                                         # hızlı yanar, yavaş söner
                self._glow = math.sin(math.pi / 2 * x / 0.35) ** 2
            else:
                self._glow = math.cos(math.pi / 2 * (x - 0.35) / 0.65) ** 2
        self.update()
        if self._pulse_t < 0 and self._off == self._goal:
            self._timer.stop()

    def _title_font(self, th) -> QFont:
        f = _font(th.get("f_display", "Georgia"), self.font().pointSizeF() + 15)
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 4)  # logo Latin harfli, her dilde aralıklı
        return f

    def _title_rect(self, dx=0.0, dy=0.0) -> QRectF:
        return QRectF(6 + dx, dy, self.width(), 40)

    def _glow_pixmap(self, f: QFont, col: QColor):
        """AMARA yazısının bulanık (parlayan) kopyası; tema / boyut değişene kadar bir kez hazırlanır."""
        dpr = self.devicePixelRatioF()
        key = (f.toString(), col.name(), self.width(), dpr)
        if self._glow_key == key:
            return self._glow_pm
        import numpy as np

        pad = 14
        img = QImage(int((self.width() + 2 * pad) * dpr), int((40 + 2 * pad) * dpr),
                     QImage.Format.Format_ARGB32_Premultiplied)
        img.fill(Qt.GlobalColor.transparent)
        q = QPainter(img)
        q.setRenderHint(QPainter.RenderHint.Antialiasing)
        q.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        q.scale(dpr, dpr)
        q.setFont(f)
        q.setPen(QColor(255, 255, 255))
        q.drawText(self._title_rect(pad, pad), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignBottom, "AMARA")
        q.end()
        h, w = img.height(), img.width()
        a = np.frombuffer(img.constBits(), np.uint8).reshape(h, img.bytesPerLine())[:, :w * 4]
        a = a.reshape(h, w, 4)[..., 3].astype(np.float32)
        r = max(2, round(4 * dpr))
        for _ in range(3):
            a = _box_blur(_box_blur(a, r, 1), r, 0)
        a = np.clip(a * 2.2, 0, 255)
        out = np.empty((h, w, 4), np.uint8)       # bellekte B, G, R, A (önceden çarpılmış)
        k = a / 255.0
        out[..., 0] = col.blue() * k
        out[..., 1] = col.green() * k
        out[..., 2] = col.red() * k
        out[..., 3] = a
        gimg = QImage(out.data, w, h, w * 4, QImage.Format.Format_ARGB32_Premultiplied).copy()
        gimg.setDevicePixelRatio(dpr)
        self._glow_key, self._glow_pm = key, (QPixmap.fromImage(gimg), pad)
        return self._glow_pm

    def paintEvent(self, e):
        th = theme.current()
        dark = th.get("dark", True)
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.TextAntialiasing)
        p.setLayoutDirection(Qt.LayoutDirection.LeftToRight)
        f = self._title_font(th)
        ax, ay = self._off.x() * self.MOVE_A[0], self._off.y() * self.MOVE_A[1]
        sx, sy = self._off.x() * self.MOVE_S[0], self._off.y() * self.MOVE_S[1]
        acc = QColor(th["accent"])
        if self._glow > 0.01:
            pm, pad = self._glow_pixmap(f, acc)
            p.setOpacity(min(1.0, self._glow * (0.9 if dark else 0.55)))
            p.drawPixmap(QPointF(ax - pad, ay - pad), pm)
            p.setOpacity(1.0)
        p.setFont(f)
        text_c = QColor(th["text"])
        lit = _lerp(text_c, QColor(255, 255, 255) if dark else acc, (0.55 if dark else 0.3) * self._glow)
        p.setPen(lit)
        p.drawText(self._title_rect(ax, ay), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignBottom, "AMARA")
        f2 = _font(th.get("f_label", "Segoe UI"), self.font().pointSizeF() - 2.5, QFont.Weight.DemiBold)
        f2.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 7)
        p.setFont(f2)
        p.setPen(_lerp(QColor(th["accent2"]), QColor(255, 255, 255) if dark else acc, 0.3 * self._glow))
        sub = "UwU ✧" if settings.get("uwu") else "SUITE"
        p.drawText(QRectF(8 + sx, 42 + sy, self.width(), 18),
                   Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, sub)


class _Spring:
    """Sönümlü yay: hedefe çekilir, hızı sürtünmeyle azalır (zeta < 1 → hedefi biraz geçip geri döner)."""
    __slots__ = ("x", "v")

    def __init__(self, x=0.0):
        self.x, self.v = x, 0.0

    def step(self, target, k, zeta, dt):
        self.v += (k * (target - self.x) - 2.0 * zeta * math.sqrt(k) * self.v) * dt
        self.x += self.v * dt


class _Spark:
    __slots__ = ("x", "y", "vx", "vy", "life", "max_life", "size", "float_")

    def __init__(self, x, y, vx, vy, max_life, size, float_=0.0):
        self.x, self.y, self.vx, self.vy = x, y, vx, vy
        self.life, self.max_life, self.size, self.float_ = 0.0, max_life, size, float_


class GlowBar(QWidget):
    """Seçili aracı gösteren parlayan çubuk (kenar çubuğunun üstünde, tıklamaları geçiren saydam katman).

    Başka bir araca geçince çubuk eski satırdan yenisine yaylı fizikle uzar: gidilen yöndeki ucu sert bir
    yayla hemen fırlar, arkadaki ucu yumuşak bir yayla sonradan yetişir. Uzarken incelir, varınca hafifçe
    ezilip sallanarak oturur; yol boyunca kıvılcım bırakır, vardığı yerde küçük bir patlama olur.
    Böylece nereden nereye geçildiği ve en son nerede olunduğu görülür.
    Kategori kapalıysa çubuk o kategorinin başlığında durur. 'Animasyonlar' kapalıysa doğrudan yerine konur;
    'Parçacıklar' açıksa dururken de çubuktan minik ışık zerreleri yükselir."""

    LEAD = (620.0, 0.56)      # önde giden uç: sert, az sönümlü (hedefi biraz geçer)
    TRAIL = (150.0, 0.60)     # arkadan gelen uç: yumuşak → çubuk uzar
    SIDE = (380.0, 0.78)      # yatay kayma (üst düzey satır ↔ girintili satır)
    MAX_SPARKS = 90

    def __init__(self, side: "Sidebar"):
        super().__init__(side)
        self.side = side
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
        self.setAttribute(Qt.WidgetAttribute.WA_NoSystemBackground)
        self.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.top_, self.bot, self.x = _Spring(), _Spring(), _Spring()
        self.alpha = 0.0
        self.widget: QWidget | None = None
        self.target: QRectF | None = None
        self.base_len = 18.0
        self.lead = 1                  # +1: aşağı gidiyor (alt uç önde), -1: yukarı
        self.traveling = False
        self._burst = False
        self.sparks: list[_Spark] = []
        self.rng = random.Random(7)
        self.idle_fx = False
        self.t = 0.0
        self._watch = 0.0              # yerleşim animasyonları (akordeon) bitene kadar izlemeye devam
        self._mote_in = 0.4
        self._area = QRect()
        self._clock = QElapsedTimer()
        self.timer = QTimer(self)
        self.timer.timeout.connect(self._tick)

    # -------------------------------------------------------------- hedef
    def _pick(self) -> QWidget | None:
        side = self.side
        item = side.items.get(side.current)
        if item is None:
            return None
        head = side.head_of.get(side.current)
        if head is not None and not head.is_open:      # kategori kapalı: başlığında dur
            return head if head.isVisible() else None
        return item if item.isVisible() else None

    def _rect_for(self, w: QWidget | None) -> QRectF | None:
        if w is None or not w.isVisible():
            return None
        par = w.parentWidget()
        h = w.sizeHint().height()
        if par is not None and isinstance(par.parentWidget(), NavTray):
            # yeni açılan tepsinin satırları henüz yerleşmemiş olabilir: yeri düzendeki sırasından hesapla
            lay = par.parentWidget().lay
            y = lay.contentsMargins().top()
            for i in range(lay.count()):
                it = lay.itemAt(i).widget()
                if it is w:
                    break
                if it is not None and not it.isHidden():
                    y += it.sizeHint().height() + lay.spacing()
            tl, width = par.mapTo(self.side, QPoint(0, y)), par.width()
        else:
            tl, width = w.mapTo(self.side, QPoint(0, 0)), w.width()
        if width <= 0:
            return None
        mark = 32 if isinstance(w, NavItem) and w.variant == "child" else 20
        left = mark - BAR_INSET
        if w.layoutDirection() == Qt.LayoutDirection.RightToLeft:
            left = width - left - BAR_W
        pad = round(h * 0.25)
        return QRectF(tl.x() + left, tl.y() + pad, BAR_W, h - 2 * pad)

    def _animated(self) -> bool:
        return bool(settings.get("animations")) and self.isVisible() and self.window().isVisible()

    def sync(self, animate=True):
        """Seçim / akordeon / arama değişti: hedefi yeniden belirle (gerekirse yaylı yolculuk başlat)."""
        inner = self.side.scroll.widget()
        if inner is not None and inner.layout() is not None:
            inner.layout().activate()      # yeni açılan tepsinin yeri hemen belli olsun (yön doğru seçilsin)
        w = self._pick()
        r = self._rect_for(w)
        moving = animate and self._animated()
        if r is not None and (not moving or self.alpha < 0.05 or self.target is None):
            self._snap(r)
        elif r is not None and w is not self.widget:
            mid = (self.top_.x + self.bot.x) / 2
            self.lead = 1 if r.center().y() >= mid else -1
            self.traveling = self._burst = True
        self.widget = w
        self.target = r
        if r is not None:
            self.base_len = r.height()
        if not moving:
            self.sparks.clear()
        self._watch = 0.45
        self._wake()

    def _snap(self, r: QRectF):
        self.top_.x, self.bot.x, self.x.x = r.top(), r.bottom(), r.left()
        self.top_.v = self.bot.v = self.x.v = 0.0
        self.traveling = self._burst = False
        if not self._animated():
            self.alpha = 1.0

    def follow(self):
        """Liste kaydırıldı: çubuk ve kıvılcımlar içerikle birlikte kayar (yay gecikmesi olmasın)."""
        r = self._rect_for(self.widget)
        if r is not None and self.target is not None:
            self._shift(r.left() - self.target.left(), r.top() - self.target.top())
            self.target = r
        self._repaint()

    def _shift(self, dx, dy):
        if not dx and not dy:
            return
        self.top_.x += dy
        self.bot.x += dy
        self.x.x += dx
        for s in self.sparks:
            s.x += dx
            s.y += dy

    def set_idle(self, on: bool):
        self.idle_fx = on
        if not on:
            self.sparks = [s for s in self.sparks if not s.float_]
        self._wake()

    # -------------------------------------------------------------- zaman
    def _wake(self):
        # 60 fps sadece hareket varken; dururken yükselen zerreler için 25 fps yeter
        busy = (self.traveling or self._watch > 0 or 0.01 < self.alpha < 0.99 or
                any(not s.float_ for s in self.sparks))
        want = 16 if busy else 40 if ((self.idle_fx and self.target is not None) or self.sparks) else 0
        if not want:
            self.timer.stop()
            self._repaint()
            return
        if not self.timer.isActive():
            self._clock.restart()
        from .. import frames

        want = frames.ms(want)
        if self.timer.interval() != want or not self.timer.isActive():
            self.timer.setTimerType(Qt.TimerType.PreciseTimer if want < 45 else Qt.TimerType.CoarseTimer)
            self.timer.start(want)

    def _tick(self):
        dt = min(0.05, max(0.001, self._clock.restart() / 1000.0))
        self.advance(dt)
        self._repaint()
        self._wake()

    def advance(self, dt: float):
        """Fizik + parçacıklar dt saniye ilerler (testler de bunu doğrudan çağırabilir)."""
        self.t += dt
        self._watch = max(0.0, self._watch - dt)
        r = self._rect_for(self.widget)
        if r is not None and self.target is not None and not self.traveling:
            self._shift(r.left() - self.target.left(), r.top() - self.target.top())   # yerleşim kaydı: yapışık
        self.target = r
        goal = 1.0 if r is not None else 0.0
        self.alpha += (goal - self.alpha) * min(1.0, dt * 10)
        if abs(goal - self.alpha) < 0.01:
            self.alpha = goal
        if r is not None:
            self._physics(r, dt)
        self._particles(dt)

    def _physics(self, r: QRectF, dt: float):
        if not self.traveling:
            self._snap_soft(r)
            return
        lead_s, trail_s = (self.bot, self.top_) if self.lead > 0 else (self.top_, self.bot)
        lead_t, trail_t = (r.bottom(), r.top()) if self.lead > 0 else (r.top(), r.bottom())
        steps = max(1, int(dt / 0.004))
        h = dt / steps
        min_len = self.base_len * 0.42
        over = self.base_len * 0.6         # uzun yolculukta öndeki uç hedefi en fazla bu kadar geçer, sonra seker
        speed = 0.0
        for _ in range(steps):
            lead_s.step(lead_t, *self.LEAD, h)
            trail_s.step(trail_t, *self.TRAIL, h)
            self.x.step(r.left(), *self.SIDE, h)
            if (lead_s.x - lead_t) * self.lead > over:
                lead_s.x = lead_t + over * self.lead
                lead_s.v *= -0.3
            # arkadaki uç öndekini geçemez: çubuk en fazla bu kadar ezilir, sonra esneyip geri iter
            if self.bot.x - self.top_.x < min_len:
                if self.lead > 0:
                    self.top_.x = self.bot.x - min_len
                else:
                    self.bot.x = self.top_.x + min_len
                trail_s.v = lead_s.v + (trail_s.v - lead_s.v) * -0.35
            speed = max(abs(self.top_.v), abs(self.bot.v))
        if self._burst and abs(lead_s.x - lead_t) < 2.5:
            self._burst = False
            self._explode(self.x.x + BAR_W / 2, lead_s.x)
        if self._animated() and speed > 60:
            self._trail(dt, speed)
        settled = (abs(self.top_.x - r.top()) < 0.4 and abs(self.bot.x - r.bottom()) < 0.4 and
                   abs(self.x.x - r.left()) < 0.4 and max(abs(self.top_.v), abs(self.bot.v), abs(self.x.v)) < 8)
        if settled:
            self._snap_soft(r)
            self.traveling = False

    def _snap_soft(self, r: QRectF):
        self.top_.x, self.bot.x, self.x.x = r.top(), r.bottom(), r.left()
        self.top_.v = self.bot.v = self.x.v = 0.0

    def _dir(self) -> int:
        return -1 if self.side.layoutDirection() == Qt.LayoutDirection.RightToLeft else 1

    def _trail(self, dt, speed):
        """Yolculukta çubuğun boyuna kıvılcım saçılır (hızla orantılı)."""
        n = 150.0 * min(1.0, speed / 900.0) * dt
        n = int(n) + (1 if self.rng.random() < n - int(n) else 0)
        cx = self.x.x + BAR_W / 2
        d = self._dir()
        lead_s = self.bot if self.lead > 0 else self.top_
        for _ in range(n):
            if len(self.sparks) >= self.MAX_SPARKS:
                break
            y = self.rng.uniform(self.top_.x, self.bot.x)
            self.sparks.append(_Spark(cx + self.rng.uniform(-1, 1), y, d * self.rng.uniform(-60, 22),   # çoğu dışa
                                      lead_s.v * self.rng.uniform(0.0, 0.12) + self.rng.uniform(-22, 22),
                                      self.rng.uniform(0.3, 0.75), self.rng.uniform(0.7, 1.7)))

    def _explode(self, x, y):
        """Varış: öndeki uçtan, gidiş yönüne doğru açılan küçük bir kıvılcım yelpazesi."""
        if not self._animated():
            return
        base = math.pi / 2 if self.lead > 0 else -math.pi / 2
        for _ in range(9):          # simgenin üstüne değil, dışa (kenara) ve gidiş yönüne saçılır
            a = base + self.rng.uniform(-1.25, 1.25)
            sp = self.rng.uniform(45, 150)
            self.sparks.append(_Spark(x, y, -abs(math.cos(a)) * sp * self._dir(), math.sin(a) * sp,
                                      self.rng.uniform(0.25, 0.55), self.rng.uniform(0.8, 1.7)))
        del self.sparks[:-self.MAX_SPARKS]

    def _particles(self, dt):
        if self.idle_fx and self.target is not None and not self.traveling and self.alpha > 0.5:
            self._mote_in -= dt
            if self._mote_in <= 0:
                self._mote_in = self.rng.uniform(0.35, 0.9)
                self.sparks.append(_Spark(self.x.x + BAR_W / 2, self.rng.uniform(self.top_.x + 2, self.bot.x - 2),
                                          -self._dir() * self.rng.uniform(0, 7), self.rng.uniform(-18, -7),
                                          self.rng.uniform(1.1, 2.0), self.rng.uniform(0.6, 1.25), float_=1.0))
        if not self.sparks:
            return
        drag = math.exp(-3.2 * dt)
        alive = []
        for s in self.sparks:
            s.life += dt
            if s.life >= s.max_life:
                continue
            s.vx *= drag
            s.vy = s.vy * drag - (14.0 + 10.0 * s.float_) * dt     # kıvılcımlar hafifçe yükselir
            s.x += s.vx * dt
            s.y += s.vy * dt
            alive.append(s)
        self.sparks = alive

    # -------------------------------------------------------------- çizim
    def _clip(self) -> QRegion:
        side = self.side
        vp = side.scroll.viewport()
        reg = QRegion(QRect(vp.mapTo(side, QPoint(0, 0)), vp.size()))
        foot = side.settings_btn
        if foot.isVisible():
            reg = reg.united(QRect(foot.mapTo(side, QPoint(0, 0)), foot.size()).adjusted(-16, -6, 0, 6))
        return reg

    def _bounds(self) -> QRect:
        if self.alpha <= 0.0 and not self.sparks:
            return QRect()
        top, bot = min(self.top_.x, self.bot.x), max(self.top_.x, self.bot.x)
        r = QRectF(self.x.x - 22, top - 22, BAR_W + 44, bot - top + 44)
        for s in self.sparks:
            r = r.united(QRectF(s.x - 4, s.y - 4, 8, 8))
        return r.toAlignedRect()

    def _repaint(self):
        area = self._bounds()
        dirty = area.united(self._area) if not self._area.isEmpty() else area
        self._area = area
        if not dirty.isEmpty():
            self.update(dirty)

    def paintEvent(self, e):
        if self.alpha <= 0.0 and not self.sparks:
            return
        th = theme.current()
        dark = th.get("dark", True)
        acc = QColor(th["accent"])
        white = QColor(255, 244, 240)
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setClipRegion(self._clip())
        p.setPen(Qt.PenStyle.NoPen)
        top, bot = min(self.top_.x, self.bot.x), max(self.top_.x, self.bot.x)
        length = max(1.0, bot - top)
        speed = max(abs(self.top_.v), abs(self.bot.v))
        boost = min(1.0, speed / 1400.0)
        breathe = 0.5 + 0.5 * math.sin(self.t * 1.7) if self.idle_fx else 0.5
        # uzayınca incelir, ezilince kalınlaşır (hacim korunuyormuş gibi)
        w = BAR_W * max(0.55, min(1.7, math.sqrt(self.base_len / length)))
        cx, cy = self.x.x + BAR_W / 2, (top + bot) / 2
        a = self.alpha
        # yumuşak ışık: dikey uzatılmış dairesel gradyan (bulanıklaştırma gerektirmez)
        glow = QColor(acc)
        glow.setAlphaF(min(1.0, a * (0.30 + 0.28 * boost + 0.08 * breathe) * (1.0 if dark else 0.55)))
        clear = QColor(acc)
        clear.setAlphaF(0.0)
        g = QRadialGradient(QPointF(0, 0), 1.0)
        g.setColorAt(0.0, glow)
        mid = QColor(glow)
        mid.setAlphaF(glow.alphaF() * 0.35)
        g.setColorAt(0.45, mid)
        g.setColorAt(1.0, clear)
        p.save()
        p.translate(cx, cy)
        p.scale(11 + 9 * boost, length / 2 + 12)
        p.setBrush(g)
        p.drawEllipse(QPointF(0, 0), 1.0, 1.0)
        p.restore()
        core = QColor(acc)
        core.setAlphaF(a)
        p.setBrush(core)
        p.drawRoundedRect(QRectF(cx - w / 2, top, w, length), w / 2, w / 2)
        if length > 5:
            hot = _lerp(acc, white, 0.6 if dark else 0.35)
            hot.setAlphaF(a * (0.55 + 0.45 * boost))
            p.setBrush(hot)
            hw = max(0.8, w * 0.36)
            p.drawRoundedRect(QRectF(cx - hw / 2, top + 2, hw, length - 4), hw / 2, hw / 2)
        for s in self.sparks:
            k = 1.0 - s.life / s.max_life
            if s.float_:
                k = math.sin(math.pi * (s.life / s.max_life)) * 0.75
            col = _lerp(acc, white, k * (0.85 if dark else 0.4))
            col.setAlphaF(max(0.0, min(1.0, k * (0.95 if dark else 0.8))))
            p.setBrush(col)
            r = s.size * (0.55 + 0.45 * k)
            p.drawEllipse(QPointF(s.x, s.y), r, r)


class Sidebar(QFrame):
    navigate = Signal(str)

    def __init__(self):
        super().__init__()
        self.setObjectName("Sidebar")
        self.setFixedWidth(236)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 18, 14, 14)
        lay.setSpacing(12)
        self.brand = Brand()
        lay.addWidget(self.brand)
        lay.addWidget(Hairline(1))

        self.search = QLineEdit()
        self.search.setObjectName("SideSearch")
        self.search.setClearButtonEnabled(True)
        self.search.setFocusPolicy(Qt.FocusPolicy.NoFocus)     # tıklayınca ortada hızlı arama açılır (tek arama)
        self.search.setReadOnly(True)
        self.search.setCursor(Qt.CursorShape.PointingHandCursor)
        self.search.mousePressEvent = lambda e: self._open_palette()
        self._search_act = self.search.addAction(icons.icon("search", 15, "muted"),
                                                 QLineEdit.ActionPosition.LeadingPosition)
        i18n.bind(self.search, lambda w: w.setPlaceholderText(t("side.search")))
        self._keycap()
        self.search.textChanged.connect(self._filter)
        self.search.returnPressed.connect(self._open_first)
        lay.addWidget(self.search)

        scroll = QScrollArea()
        scroll.setObjectName("SideScroll")
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        from .feel import autohide_scrollbar

        autohide_scrollbar(scroll)
        inner = QWidget()
        col = QVBoxLayout(inner)
        col.setContentsMargins(0, 0, 6, 0)
        col.setSpacing(2)
        scroll.setWidget(inner)
        lay.addWidget(scroll, 1)
        self.scroll = scroll

        self.items: dict[str, NavItem] = {}
        self.head_of: dict[str, CategoryButton] = {}
        self.cats: list[tuple[str, CategoryButton, NavTray, list[NavItem]]] = []
        self.current = ""
        index = 0
        for cat_id, key in CATEGORIES:
            members = [(pid, icon) for pid, cat, icon, *_ in PAGES if cat == cat_id]
            if cat_id == "media":  # İndir: en sık kullanılan, doğrudan en üstte
                for pid, icon in members:
                    col.addWidget(self._make_item(pid, icon, "top"))
                col.addSpacing(10)
                continue
            index += 1
            head = CategoryButton(cat_id, key, index, len(members))
            tray = NavTray()
            items = [self._make_item(pid, icon) for pid, icon in members]
            for it in items:
                tray.lay.addWidget(it)
                self.head_of[it.pid] = head
            tray.hide()
            col.addWidget(head)
            col.addWidget(tray)
            head.clicked.connect(lambda _=False, c=cat_id: self._toggle_cat(c))
            self.cats.append((cat_id, head, tray, items))
        col.addStretch(1)

        lay.addWidget(Hairline(1))
        self.settings_btn = self._make_item("settings", "settings", "top")
        # arka plan efekti (yıldız / yaprak / kar): herkes sevmeyebilir, ayarlara girmeden tek tıkla aç/kapa
        self.leaf_btn = QPushButton()
        self.leaf_btn.setObjectName("LeafToggle")
        self.leaf_btn.setCheckable(True)
        self.leaf_btn.setFixedSize(34, 34)
        self.leaf_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.leaf_btn.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.leaf_btn.setChecked(bool(settings.get("particles")))
        self.leaf_btn.toggled.connect(lambda on: settings.set("particles", on))
        self.leaf_btn._tip = lambda: (self.leaf_btn.setToolTip(
            t("side.falling_on") if self.leaf_btn.isChecked() else t("side.falling_off")),
            self.leaf_btn.setAccessibleName(self.leaf_btn.toolTip()))
        i18n.bind(self.leaf_btn, lambda w: w._tip())
        self._leaf_icon()
        foot = QHBoxLayout()
        foot.setContentsMargins(0, 0, 0, 0)
        foot.setSpacing(4)
        from .taskpanel import TaskButton

        self.tasks_btn = TaskButton()
        foot.addWidget(self.settings_btn, 1)
        foot.addWidget(self.tasks_btn, 0, Qt.AlignmentFlag.AlignVCenter)
        foot.addWidget(self.leaf_btn, 0, Qt.AlignmentFlag.AlignVCenter)
        lay.addLayout(foot)

        # seçili aracı gösteren parlayan, yaylı çubuk: her şeyin üstünde, tıklamaları geçirir
        self.glow = GlowBar(self)
        scroll.verticalScrollBar().valueChanged.connect(lambda _v: self.glow.follow())

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self.glow.setGeometry(self.rect())
        self.glow.raise_()
        QTimer.singleShot(0, lambda: self.glow.sync(animate=False))

    def showEvent(self, e):
        super().showEvent(e)
        QTimer.singleShot(0, lambda: self.glow.sync(animate=False))

    def _leaf_icon(self):
        """❀ düğmesi: kapalıyken soluk, açıkken pembe çiçek simgesi."""
        from PySide6.QtGui import QIcon

        ic = QIcon()
        ic.addPixmap(icons.pixmap("flower-2", 17, "muted", alpha=0.7), QIcon.Mode.Normal, QIcon.State.Off)
        ic.addPixmap(icons.pixmap("flower-2", 17, "#f9a8c8"), QIcon.Mode.Normal, QIcon.State.On)
        self.leaf_btn.setIcon(ic)
        self.leaf_btn.setIconSize(QSize(17, 17))

    def restyle(self):
        """Tema değişti: çizilen simgeler yeni renklerle."""
        self._leaf_icon()
        self._search_act.setIcon(icons.icon("search", 15, "muted"))
        self.update()
        for w in self.findChildren(QWidget):
            w.update()
        self.glow.sync(animate=False)

    def set_falling(self, on: bool):
        if self.leaf_btn.isChecked() != on:
            self.leaf_btn.blockSignals(True)
            self.leaf_btn.setChecked(on)
            self.leaf_btn.blockSignals(False)
        self.leaf_btn._tip()

    def _make_item(self, pid, icon, variant="child"):
        b = NavItem(pid, icon, variant)
        b.clicked.connect(lambda _=False, p=pid: self._clicked(p))
        self.items[pid] = b
        return b

    def _clicked(self, pid):
        sounds.play("nav")
        self.navigate.emit(pid)

    # ------------------------------------------------------------------ efekt
    def set_fx(self, on: bool):
        """'Parçacıklar' açık + animasyonlar açık: dururken de seçim çubuğundan minik zerreler yükselir."""
        self.glow.set_idle(on)

    # ------------------------------------------------------------------ durum
    def set_current(self, pid, animate=True):
        self.current = pid
        for k, b in self.items.items():
            b.set_selected(k == pid, animate)
        for cid, head, tray, items in self.cats:
            mine = any(i.pid == pid for i in items)
            head.set_active(mine)
            if mine and tray.isHidden() and not self.search.text():
                self._open_only(cid, animate)
        self.glow.sync(animate)

    def _open_only(self, cat_id, animate=True):
        for cid, head, tray, _ in self.cats:
            want = cid == cat_id
            if want and tray.isHidden():
                tray.animate(True, animate)
                head.set_open(True, animate)
            elif not want and not tray.isHidden():
                tray.animate(False, animate)
                head.set_open(False, animate)

    def _toggle_cat(self, cat_id):
        sounds.play("tick")
        for cid, head, tray, _ in self.cats:
            if cid == cat_id:
                if tray.isHidden():
                    self._open_only(cat_id)
                else:
                    tray.animate(False)
                    head.set_open(False)
        self.glow.sync()          # açık kategori kapandıysa çubuk başlığa yaylanır, açılınca araca geri döner

    # ------------------------------------------------------------------ arama
    def _open_palette(self):
        win = self.window()
        if hasattr(win, "focus_search"):
            win.focus_search()

    def _keycap(self):
        """Arama kutusunun sonunda 'Ctrl+K' tuş kapağı (eskiden yer tutucu yazının içindeydi). Yazı yazılınca gizlenir
        (Qt'nin silme düğmesi oraya gelir); sağdan sola dillerde başta durur."""
        cap = QLabel("Ctrl+K", self.search)
        cap.setObjectName("KeyCap")
        cap.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._cap = cap

        def place():
            try:
                cap.ensurePolished()                # yazı tipi (Consolas) ve kenar stili uygulanmadan ölçülürse 'Ctrl' kesiliyordu
                cap.setFixedSize(cap.sizeHint())
                rtl = self.search.layoutDirection() == Qt.LayoutDirection.RightToLeft
                x = 8 if rtl else self.search.width() - cap.width() - 8
                cap.move(x, (self.search.height() - cap.height()) // 2)
                cap.setVisible(not self.search.text())
                m = self.search.textMargins()
                pad = cap.width() + 6 if not self.search.text() else 0
                self.search.setTextMargins(pad if rtl else m.left(), m.top(), m.right() if rtl else pad, m.bottom())
            except RuntimeError:
                pass

        class _F(QObject):
            def eventFilter(self, obj, ev):  # noqa: N802
                if ev.type() in (QEvent.Type.Resize, QEvent.Type.Show, QEvent.Type.LayoutDirectionChange):
                    place()
                return False
        self._cap_filter = _F(self.search)
        self.search.installEventFilter(self._cap_filter)
        self.search.textChanged.connect(lambda _t: place())
        i18n.bind(cap, lambda w: QTimer.singleShot(0, place))    # tema / yazı boyu değişince yeniden ölç
        place()

    def _filter(self, text):
        q = text.strip().casefold()
        for cid, head, tray, items in self.cats:
            any_vis = False
            for b in items:
                vis = not q or q in b.search_text()
                b.setVisible(vis)
                any_vis |= vis
            head.setVisible(any_vis)
            if q:
                tray.animate(any_vis, animate=False)
                head.set_open(any_vis, animate=False)
        for pid in ("download", "settings"):
            b = self.items.get(pid)
            if b and b.variant == "top" and pid != "settings":
                b.setVisible(not q or q in b.search_text())
        if not q:
            active = next((cid for cid, _, _, items in self.cats if any(i.pid == self.current for i in items)), None)
            for cid, head, tray, _ in self.cats:
                tray.animate(cid == active, animate=False)
                head.set_open(cid == active, animate=False)
        self.glow.sync()

    def _open_first(self):
        top = self.items.get("download")
        if top and not top.isHidden() and self.search.text().strip().casefold() in top.search_text():
            self._clicked("download")
            self.search.clear()
            return
        for _, _, tray, items in self.cats:
            for b in items:
                if not b.isHidden() and not tray.isHidden():
                    self._clicked(b.pid)
                    self.search.clear()
                    return

