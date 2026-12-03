"""Ana ekran: açılışta davet eden sayfa.

- Selamlama (günün saatine göre) + büyük bırakma sahnesi: içinde yavaşça kayan hafif ışık (sayfadaki tek boşta
  hareket), dosya sürüklenince kenar parlar ve nefes alır. Altında bağlantı alanı.
- Dosya bırakınca sahne dosya şeridine ve öneri kartlarına döner; karta tıklayınca araç dosya yüklü açılır.
- Panoda indirilebilir bağlantı varsa kart; son işlerin küçük resimleri; sık kullanılan araçlar.
Tasarım: docs/specs/2026-11-12-ana-ekran-design.md
"""
import math
import os
import time
from pathlib import Path
from urllib.parse import urlparse

from PySide6.QtCore import QElapsedTimer, QPointF, QRectF, Qt, QTimer, QUrl, Signal
from PySide6.QtGui import QColor, QDesktopServices, QPainter, QPainterPath, QPen, QPixmap, QRadialGradient
from PySide6.QtWidgets import (QApplication, QFileDialog, QFrame, QGridLayout, QHBoxLayout, QLabel, QLineEdit,
                               QPushButton, QSizePolicy, QVBoxLayout, QWidget)

from .. import actions, fmt, history, icons, theme, thumbs
from ..ffmpeg import AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS
from ..i18n import i18n, t
from ..paths import desktop_dir, reveal
from ..settings import settings
from ..widgets.basic import FlowLayout, PageHeader, button, label
from .base import Page, media_info

ALL_EXTS = VIDEO_EXTS | AUDIO_EXTS | IMAGE_EXTS
MAX_DROP = 200          # klasör bırakılınca en çok bu kadar dosya


def _icon_of(pid: str) -> str:
    from . import PAGE_INDEX

    return PAGE_INDEX[pid][2]


def _qc(hex_color: str, alpha: float) -> QColor:
    c = QColor(hex_color)
    c.setAlphaF(max(0.0, min(1.0, alpha)))
    return c


def link_ok(text: str) -> bool:
    """Tek satırlık, makul uzunlukta http(s) bağlantısı mı (pano ve bağlantı alanı için)."""
    s = (text or "").strip()
    return s.startswith(("http://", "https://")) and len(s) < 2000 and not any(ch.isspace() for ch in s) \
        and bool(urlparse(s).hostname)


def ago(ts: float) -> str:
    s = max(0.0, time.time() - ts)
    if s < 90:
        return t("home.ago.now")
    if s < 3600:
        return t("home.ago.min", n=int(s // 60))
    if s < 86400:
        return t("home.ago.hour", n=int(s // 3600))
    if s < 2 * 86400:
        return t("home.ago.yesterday")
    return t("home.ago.days", n=int(s // 86400))


class ElideLabel(QLabel):
    """Sığmayan metni '…' ile kısaltır (uzun dosya adı sayfayı yana taşırmasın)."""

    def __init__(self, obj: str = ""):
        super().__init__()
        if obj:
            self.setObjectName(obj)
        self._full = ""
        self.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)

    def set_full(self, text: str):
        self._full = text
        self.setToolTip(text)
        self._fit()

    def full(self) -> str:
        return self._full

    def text(self):  # noqa: D102 — testler ve okuyucular tam metni görsün
        return self._full

    def _fit(self):
        super().setText(self.fontMetrics().elidedText(self._full, Qt.TextElideMode.ElideMiddle, max(10, self.width())))

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self._fit()


class Thumb(QWidget):
    """Yuvarlak köşeli küçük resim (kırparak doldurur) ya da ortada simge. Tıklanınca clicked."""
    clicked = Signal()

    def __init__(self, h: int):
        super().__init__()
        self.setFixedHeight(h)
        self._pm: QPixmap | None = None
        self._icon = ""

    def set_pixmap(self, pm: QPixmap | None):
        self._pm = pm if pm is not None and not pm.isNull() else None
        self.update()

    def set_icon(self, name: str):
        self._icon = name
        self.update()

    def has_pixmap(self) -> bool:
        return self._pm is not None

    def mouseReleaseEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton and self.rect().contains(e.position().toPoint()):
            self.clicked.emit()

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        r = QRectF(self.rect())
        path = QPainterPath()
        path.addRoundedRect(r, 10, 10)
        p.fillPath(path, QColor(th["surface2"]))
        if self._pm is not None:
            p.setClipPath(path)
            src = QRectF(self._pm.rect())
            s = max(r.width() / src.width(), r.height() / src.height())
            w, h = r.width() / s, r.height() / s
            p.drawPixmap(r, self._pm, QRectF(src.center().x() - w / 2, src.center().y() - h / 2, w, h))
        elif self._icon:
            pm = icons.pixmap(self._icon, 26, "accent")
            p.drawPixmap(QPointF(r.center().x() - 13, r.center().y() - 13), pm)


# =========================================================================== bırakma sahnesi
class Stage(QFrame):
    files = Signal(list)
    link = Signal(str)

    def __init__(self):
        super().__init__()
        self.setAcceptDrops(True)
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)     # Tab ile gelinir, Enter / Boşluk dosya seçtirir
        self.setMinimumHeight(340)
        self._drag = False
        self._reject = False           # sürüklenen dosyayı hiçbir araç açamıyor (bırakmadan söylenir)
        self._glass = False            # cam kutu olarak mı çiziliyor (Ufuk + ayar)
        self._t = 0.0
        self._clock = QElapsedTimer()
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._tick)
        from .. import frames

        frames.bind(self._timer, 33)
        # Ufuk modu: kenarında kürenin ışığı dolaşır (aynı açı; yalnız kenar şeridi yenilenir)
        from ..widgets import ufuk

        ufuk.state.ticked.connect(self._rim_tick)
        self._rimf = ufuk.RimFollower()
        self._rim_clock = QElapsedTimer()
        ufuk.state.changed.connect(self.update)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(28, 26, 28, 22)
        lay.setSpacing(6)
        lay.addStretch(1)
        self.icon = QLabel()
        self.icon.setAlignment(Qt.AlignmentFlag.AlignCenter)
        lay.addWidget(self.icon)
        self.title = QLabel()
        self.title.setObjectName("DropTitle")
        self.title.setAlignment(Qt.AlignmentFlag.AlignCenter)
        lay.addWidget(self.title)
        self.kinds = label("home.drop_kinds", "Hint")
        self.kinds.setAlignment(Qt.AlignmentFlag.AlignCenter)
        lay.addWidget(self.kinds)
        lay.addSpacing(14)
        self.link_edit = QLineEdit()
        self.link_edit.setMaximumWidth(460)
        self.link_edit.setClearButtonEnabled(True)
        self.link_edit.setCursor(Qt.CursorShape.IBeamCursor)
        self.link_edit.returnPressed.connect(lambda: self.link.emit(self.link_edit.text().strip()))
        row = QHBoxLayout()
        row.addStretch(1)
        row.addWidget(self.link_edit, 100)
        row.addStretch(1)
        lay.addLayout(row)
        lay.addStretch(1)
        i18n.bind(self, lambda w: w._retranslate())

    def _retranslate(self):
        self.title.setText(t("home.reject" if getattr(self, "_reject", False) else
                             "home.release" if self._drag else "home.drop"))
        self.link_edit.setPlaceholderText(t("home.link_ph"))
        self.setAccessibleName(t("drop.choose"))
        self.icon.setPixmap(icons.pixmap("upload", 30, "accent"))

    # ---------------------------------------------------------------- canlılık
    def sync_timer(self):
        win = self.window()
        on = (self.isVisible() and bool(settings.get("animations")) and win is not None and not win.isMinimized())
        if on and not self._timer.isActive():
            self._clock.restart()
            self._timer.start()
        elif not on and self._timer.isActive():
            self._timer.stop()
            self.update()

    def showEvent(self, e):
        super().showEvent(e)
        self.sync_timer()
        self._rim_tick()                    # ilk boyamadan önce cam mı düz mü belli olsun (bir an düz kutu görünmesin)

    def hideEvent(self, e):
        super().hideEvent(e)
        self._timer.stop()
        from ..widgets import ufuk

        if ufuk.state.glass_owner is self:          # kutu gizlendi: cam da kalksın
            ufuk.state.glass, ufuk.state.glass_owner = None, None
        self._glass = False

    def _tick(self):
        if self.window().isMinimized():
            self._timer.stop()
            return
        self._t += min(0.1, self._clock.restart() / 1000.0)
        self.update()

    def paintEvent(self, e):
        if self._glass:
            return                      # cam kutu: dolgu yok, tamamen saydam; camı ekran kartı katmanı çiziyor
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        r = QRectF(self.rect()).adjusted(1, 1, -1, -1)
        path = QPainterPath()
        path.addRoundedRect(r, 22, 22)
        p.fillPath(path, _qc(th["surface"], 0.86))
        p.setClipPath(path)
        tt = self._t
        boost = 1.7 if self._drag else 1.0
        for (fx, fy, ph, col, a) in ((0.13, 0.17, 0.0, th["accent"], 0.13), (0.09, 0.11, 2.1, th["accent2"], 0.08)):
            cx = r.left() + r.width() * (0.5 + 0.34 * math.sin(tt * fx * 2 * math.pi / 3 + ph))
            cy = r.top() + r.height() * (0.5 + 0.30 * math.sin(tt * fy * 2 * math.pi / 3 + ph * 1.7))
            g = QRadialGradient(QPointF(cx, cy), max(r.width(), r.height()) * 0.55)
            g.setColorAt(0.0, _qc(col, a * boost))
            g.setColorAt(1.0, _qc(col, 0.0))
            p.fillRect(r, g)
        p.setClipping(False)
        from ..widgets import ufuk

        if getattr(self, "_reject", False):     # uymayan dosya: kırmızı kesik kenar (Ufuk'ta da)
            bad = QPen(_qc(theme.DANGER, 0.9), 1.6, Qt.PenStyle.CustomDashLine)
            bad.setDashPattern([5, 3])
            p.setPen(bad)
            p.drawPath(path)
            return
        if ufuk.state.on:
            ufuk.paint_rim(p, r, 22, self._rimf.shown(), heat=self._rimf.heat)
            return
        breathe = 0.5 + 0.5 * math.sin(tt * 4.2) if self._drag else 0.0
        pen = QPen(_qc(th["accent"], (0.95 if self._drag else 0.42) - 0.25 * breathe), 2.0 if self._drag else 1.2)
        p.setPen(pen)
        p.drawPath(path)

    def _rim_tick(self):
        if self.isVisible():
            from ..widgets import ufuk
            from ..widgets.basic import _rim_cursor

            dt = min(0.1, self._rim_clock.restart() / 1000.0) if self._rim_clock.isValid() else 1 / 60
            if not self._rim_clock.isValid():
                self._rim_clock.start()
            self._rimf.update_from(self, dt, _rim_cursor(self))
            # cam kutu (ayar açık + Ufuk ekran kartıyla çiziliyor): yerini arka plana bildir, kendi dolgusunu çizme
            from PySide6.QtCore import QPoint
            from PySide6.QtWidgets import QWidget

            st = ufuk.state
            bd = getattr(self.window(), "backdrop", None)
            on = (bool(settings.get("glass_box")) and st.on and bd is not None
                  and isinstance(getattr(bd, "_orb", None), QWidget))
            if on:
                p0 = bd.mapFromGlobal(self.mapToGlobal(QPoint(0, 0)))
                st.glass = (p0.x() + self.width() / 2, p0.y() + self.height() / 2, self.width() / 2 - 1,
                            self.height() / 2 - 1, 22.0)
                st.glass_owner, st.glass_lens, st.glass_bevel = self, 1.0, 46.0
                st.glass_a = ufuk.shown_opacity(self)      # açılışta arayüzle birlikte belirsin
                st.glass_k += ((1.0 if self._drag else 0.0) - st.glass_k) * min(1.0, dt / 0.15)
            elif st.glass_owner is self:
                st.glass, st.glass_owner = None, None
            if on != self._glass:
                self._glass = on
                self.update()
            if on:
                return
            self.update(ufuk.rim_region(self.rect().adjusted(1, 1, -1, -1)))

    # ---------------------------------------------------------------- bırakma / tıklama
    def accepts(self, mime) -> bool:
        """Bağlantı (indirmeye gider), klasör ya da en az bir aracın açabildiği dosya varsa uygun."""
        files = []
        for url in mime.urls():
            if not url.isLocalFile():
                if url.scheme() in ("http", "https"):
                    return True
                continue
            p = Path(url.toLocalFile())
            if p.is_dir():
                return True
            files.append(str(p))
        return bool(actions.actions_for(files))

    def _set_drag(self, on: bool, ok: bool = True):
        self._drag = bool(on and ok)
        self._reject = bool(on and not ok)
        self._retranslate()
        self.update()

    def dragEnterEvent(self, e):
        from ..widgets.result import is_own_drag

        if e.mimeData().hasUrls() and not is_own_drag(e.mimeData()):
            ok = self.accepts(e.mimeData())
            if ok:
                e.acceptProposedAction()
            else:
                e.setDropAction(Qt.DropAction.IgnoreAction)
                e.accept()
            self._set_drag(True, ok)
        else:
            e.ignore()

    def dragMoveEvent(self, e):
        if self._reject:
            e.setDropAction(Qt.DropAction.IgnoreAction)
            e.accept()
        elif self._drag:
            e.acceptProposedAction()

    def dragLeaveEvent(self, e):
        self._set_drag(False)

    def dropEvent(self, e):
        self._set_drag(False)
        paths: list[str] = []
        web = ""
        for url in e.mimeData().urls():
            if not url.isLocalFile():                       # tarayıcıdan sürüklenen bağlantı: indirmeye
                if not web and url.scheme() in ("http", "https"):
                    web = url.toString()
                continue
            p = Path(url.toLocalFile())
            if p.is_dir():
                paths += [str(q) for q in sorted(p.rglob("*")) if q.is_file() and q.suffix.lower() in ALL_EXTS]
            elif p.is_file():
                paths.append(str(p))
        if not paths and web:
            self.link.emit(web)
            return
        bd = getattr(self.window(), "backdrop", None)
        if paths:
            from .. import sounds

            sounds.play("drop")                                        # cama hafif bir tık (kısık)
        if paths and bd is not None and hasattr(bd, "ufuk_wave"):      # bırakılan yerden şok dalgası
            from PySide6.QtGui import QCursor

            bd.ufuk_wave(QCursor.pos())
        self.files.emit(paths[:MAX_DROP])

    def mouseReleaseEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton and self.rect().contains(e.position().toPoint()):
            self.pick()

    def keyPressEvent(self, e):
        # yalnız kutunun kendisi odaktayken: bağlantı kutusundaki Enter (QLineEdit bırakır) buraya taşmasın
        if self.hasFocus() and e.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter, Qt.Key.Key_Space):
            self.pick()
            return
        super().keyPressEvent(e)

    def pick(self):
        """Dosya penceresi (tıklama, Enter / Boşluk, Ctrl+O)."""
        pattern = " ".join(f"*{x}" for x in sorted(ALL_EXTS))
        filt = f"{t('drop.supported')} ({pattern});;{t('drop.all_files')} (*)"
        got, _ = QFileDialog.getOpenFileNames(self, t("drop.choose"), str(desktop_dir()), filt)
        if got:
            self.files.emit(got)


# =========================================================================== kartlar
class _Tile(QPushButton):
    """Kendi çizdiği yuvarlak kutu; içinde düzen (simge + yazılar). Üstüne gelince kenar vurgu rengine döner."""

    def __init__(self, radius: int = 14, strong: bool = False):
        super().__init__()
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        self.setFlat(True)
        self._radius, self._strong = radius, strong
        from ..widgets.feel import add_press

        add_press(self)                     # basınca hafifçe iner

    # boyut içindeki düzenden gelsin (QPushButton kendi yazısına göre ölçüyor; düğmeler kesik, kaydırılan açıklama
    # dar pencerede kırpık çıkıyordu)
    def sizeHint(self):  # noqa: N802
        lay = self.layout()
        return lay.sizeHint() if lay is not None else super().sizeHint()

    def minimumSizeHint(self):  # noqa: N802
        lay = self.layout()
        return lay.minimumSize() if lay is not None else super().minimumSizeHint()

    def hasHeightForWidth(self):  # noqa: N802
        lay = self.layout()
        return lay.hasHeightForWidth() if lay is not None else False

    def heightForWidth(self, w):  # noqa: N802
        lay = self.layout()
        return lay.heightForWidth(w) if lay is not None else super().heightForWidth(w)

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        r = QRectF(self.rect()).adjusted(0.5, 0.5, -0.5, -0.5)
        hot = self.underMouse() or self.hasFocus()
        p.setBrush(_qc(th["surface2"], 0.9 if hot else 0.6))
        edge = _qc(th["accent"], 0.95) if (hot or self._strong) else QColor(th["border"])
        p.setPen(QPen(edge, 1.2))
        p.drawRoundedRect(r, self._radius, self._radius)

    def enterEvent(self, e):
        super().enterEvent(e)
        self.update()

    def leaveEvent(self, e):
        super().leaveEvent(e)
        self.update()


class ActionCard(_Tile):
    def __init__(self, pid: str, first: bool = False):
        super().__init__(14, strong=first)
        self.pid = pid
        self.setMinimumHeight(86)
        col = QVBoxLayout(self)
        col.setContentsMargins(14, 12, 14, 12)
        col.setSpacing(3)
        ic = QLabel()
        ic.setPixmap(icons.pixmap(_icon_of(pid), 18, "accent" if first else "text"))
        name = QLabel(t(f"page.{pid}.title"))
        name.setObjectName("CardName")
        sub = QLabel(t(f"act.{pid}"))
        sub.setObjectName("Hint")
        sub.setWordWrap(True)
        for w in (ic, name, sub):
            w.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            col.addWidget(w)
        col.addStretch(1)
        self.setAccessibleName(f"{t(f'page.{pid}.title')}: {t(f'act.{pid}')}")


class ToolChip(_Tile):
    def __init__(self, pid: str):
        super().__init__(10)
        self.pid = pid
        row = QHBoxLayout(self)
        row.setContentsMargins(12, 7, 14, 7)
        row.setSpacing(8)
        ic = QLabel()
        ic.setPixmap(icons.pixmap(_icon_of(pid), 15, "text"))
        txt = QLabel(t(f"page.{pid}.title"))
        self.setAccessibleName(txt.text())
        for w in (ic, txt):
            w.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents)
            row.addWidget(w)
        self.setSizePolicy(QSizePolicy.Policy.Maximum, QSizePolicy.Policy.Fixed)


class RecentTile(QFrame):
    """Son işlerden biri: küçük resim (tıklayınca dosya açılır), ad, araç · zaman; üstüne gelince iki düğme."""

    def __init__(self, item: dict, on_other):
        super().__init__()
        self.path = item["path"]
        col = QVBoxLayout(self)
        col.setContentsMargins(0, 0, 0, 0)
        col.setSpacing(4)
        self.thumb = Thumb(88)
        self.thumb.setCursor(Qt.CursorShape.PointingHandCursor)
        self.thumb.clicked.connect(lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(self.path)))
        if item["kind"] == "audio":
            self.thumb.set_icon("audio-lines")
        elif item["kind"] in ("video", "image"):
            self.thumb.set_icon("image" if item["kind"] == "image" else "film")
            hit = thumbs.cached(self.path)
            if hit:
                self.thumb.set_pixmap(QPixmap(str(hit)))
            else:
                thumbs.request(self.path, self._thumb_ready)
        col.addWidget(self.thumb)
        name = ElideLabel()
        name.set_full(Path(self.path).name)
        col.addWidget(name)
        self.item = item
        self.meta = ElideLabel("Hint")
        self.update_meta()
        col.addWidget(self.meta)
        # dar kutuda iki yazılı düğme sığmıyor: simgeli düğmeler (ipucu + erişilebilir ad), üstüne gelince görünür;
        # gizliyken de yer tutarlar, kutular kaymaz
        row = QHBoxLayout()
        row.setContentsMargins(0, 0, 0, 0)
        row.setSpacing(2)
        self.show_btn, self.open_other = QPushButton(), QPushButton()
        for b, key, ic, fn in ((self.show_btn, "home.show", "folder-open", lambda: reveal(self.path)),
                               (self.open_other, "home.open_other", "sparkles", lambda: on_other(self.path))):
            b.setObjectName("Ghost")
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            icons.apply(b, ic, 15, "muted")
            b.setToolTip(t(key))
            b.setAccessibleName(t(key))
            b.clicked.connect(fn)
            row.addWidget(b)
        row.addStretch(1)
        self._btns = QWidget()
        self._btns.setLayout(row)
        sp = self._btns.sizePolicy()
        sp.setRetainSizeWhenHidden(True)
        self._btns.setSizePolicy(sp)
        self._btns.setVisible(False)
        col.addWidget(self._btns)

    def update_meta(self):
        """Araç · göreli zaman ('az önce' saatler sonra da öyle kalmasın: her yenilemede yeniden yazılır)."""
        tool = t(f"page.{self.item['pid']}.title") if self.item["pid"] else ""
        self.meta.set_full(" · ".join(x for x in (tool, ago(self.item["at"])) if x))

    def _thumb_ready(self, path, res):
        try:
            if res is not None:
                self.thumb.set_pixmap(QPixmap(str(res)))
        except RuntimeError:            # kutu bu arada silinmiş (sayfa yenilendi)
            pass

    def has_thumb(self) -> bool:
        return self.thumb.has_pixmap()

    def enterEvent(self, e):
        super().enterEvent(e)
        self._btns.setVisible(True)

    def leaveEvent(self, e):
        super().leaveEvent(e)
        self._btns.setVisible(False)


class _Panel(QFrame):
    """Düz, yuvarlak köşeli yüzey (pano kartı, dosya şeridi)."""

    def paintEvent(self, e):
        th = theme.current()
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(_qc(th["surface"], 0.9))
        p.drawRoundedRect(QRectF(self.rect()), 14, 14)


# =========================================================================== sayfa
class HomePage(Page):
    max_width = 1000

    def build(self):
        hdr = self.findChild(PageHeader)
        if hdr is not None:
            hdr.hide()                  # yerine selamlama
        self.cards: list[ActionCard] = []
        self.more: list[QPushButton] = []
        self.tiles: list[RecentTile] = []
        self.chips: list[ToolChip] = []
        self._paths: list[str] = []
        self._clip_used = ""

        head = QVBoxLayout()
        head.setSpacing(6)
        head.setContentsMargins(0, 26, 0, 10)
        # sade açılış: tek soru + altında boş bir kutu (saate göre selam ve açıklama satırı yok; kutu zaten anlatıyor)
        from ..widgets.write import WriteLabel

        self.greet = WriteLabel()           # açılışta soru kendini yazar (Manim 'Write'), oturumda bir kez
        self.greet.setObjectName("PageTitle")
        self.greet.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.sub = label("home.sub", "PageSub", wrap=True)
        self.sub.hide()
        head.addWidget(self.greet)
        self.add(head)

        self.stage = Stage()
        self.stage.files.connect(self.show_files)
        self.stage.link.connect(self._open_link)
        self.link = self.stage.link_edit
        self.add(self.stage)
        self.note = label("", "Muted", wrap=True)
        self.note.hide()
        self.add(self.note)

        # bırakınca: dosya şeridi + öneriler
        self.result = QWidget()
        rl = QVBoxLayout(self.result)
        rl.setContentsMargins(0, 0, 0, 0)
        rl.setSpacing(12)
        strip = _Panel()
        sl = QHBoxLayout(strip)
        sl.setContentsMargins(12, 10, 12, 10)
        sl.setSpacing(12)
        self.strip_thumb = Thumb(48)
        self.strip_thumb.setFixedWidth(84)
        sl.addWidget(self.strip_thumb)
        names = QVBoxLayout()
        names.setSpacing(2)
        self.strip_name = ElideLabel()
        self.strip_meta = ElideLabel("Hint")
        names.addWidget(self.strip_name)
        names.addWidget(self.strip_meta)
        sl.addLayout(names, 1)
        change = button("home.change", "Ghost")
        icons.apply(change, "rotate-ccw", 14, "muted")
        change.clicked.connect(self.reset)
        sl.addWidget(change)
        rl.addWidget(strip)
        rl.addWidget(label("home.what", "FieldLabel"))
        self._grid_box = QWidget()
        self._grid = QGridLayout(self._grid_box)
        self._grid.setContentsMargins(0, 0, 0, 0)
        self._grid.setSpacing(10)
        for c in range(3):
            self._grid.setColumnStretch(c, 1)
        rl.addWidget(self._grid_box)
        self._more_box = QWidget()
        self._more_flow = FlowLayout(self._more_box, hspace=4, vspace=2)
        rl.addWidget(self._more_box)
        self.result.hide()
        self.add(self.result)

        # pano kartı
        self.clip = _Panel()
        cl = QHBoxLayout(self.clip)
        cl.setContentsMargins(14, 8, 10, 8)
        cl.setSpacing(10)
        self._clip_icon = QLabel()
        cl.addWidget(self._clip_icon)
        self.clip_text = ElideLabel()
        cl.addWidget(self.clip_text, 1)
        self.clip_go = button("home.clip_go", "Ghost")
        icons.apply(self.clip_go, "download", 14, "accent")
        self.clip_go.clicked.connect(self._clip_open)
        cl.addWidget(self.clip_go)
        self.clip.hide()
        self.add(self.clip)

        # son işler
        self.recent_box = QWidget()
        vl = QVBoxLayout(self.recent_box)
        vl.setContentsMargins(0, 6, 0, 0)
        vl.setSpacing(10)
        vl.addWidget(label("home.recent", "FieldLabel"))
        grid_w = QWidget()
        self._recent_grid = QGridLayout(grid_w)
        self._recent_grid.setContentsMargins(0, 0, 0, 0)
        self._recent_grid.setHorizontalSpacing(12)
        self._recent_grid.setVerticalSpacing(14)
        for c in range(4):
            self._recent_grid.setColumnStretch(c, 1)
        vl.addWidget(grid_w)
        self.add(self.recent_box)
        self.recent_box.hide()           # ana ekran sade: son işler burada gösterilmez

        # sık kullandıkların
        top = QWidget()
        tl = QVBoxLayout(top)
        tl.setContentsMargins(0, 6, 0, 0)
        tl.setSpacing(10)
        tl.addWidget(label("home.top", "FieldLabel"))
        self._chips_box = QWidget()
        self._chips_flow = FlowLayout(self._chips_box, hspace=8, vspace=8)
        tl.addWidget(self._chips_box)
        rl.addWidget(top)                # sık kullanılanlar: dosya bırakınca açılan menünün altında

        i18n.bind(self, lambda w: w._retranslate())
        settings.changed.connect(self._on_setting)
        app = QApplication.instance()
        if app is not None:
            app.applicationStateChanged.connect(self._app_state)
        from ..tasks import center

        center.finished.connect(lambda _tk: self.refresh() if self.isVisible() else None)
        self.refresh()

    # ---------------------------------------------------------------- yaşam döngüsü
    def on_show(self):
        self.refresh()
        self.stage.sync_timer()

    def _on_setting(self, key):
        if key == "animations":
            self.stage.sync_timer()

    def _app_state(self, state):
        if state == Qt.ApplicationState.ApplicationActive and self.isVisible():
            self._refresh_clip()

    def _retranslate(self):
        """Dil değişti: kartlar, araç düğmeleri ve son işler de yeni dilde yeniden kurulur."""
        self._clip_icon.setPixmap(icons.pixmap("clipboard", 16, "accent2"))
        if self._paths:
            self._fill_result(self._paths)
        self._refresh_greet()
        self._refresh_clip()
        self._refresh_recent(force=True)
        self._refresh_top(force=True)

    def refresh(self):
        self._refresh_greet()
        self._refresh_clip()
        self._refresh_recent()
        self._refresh_top()

    def _refresh_greet(self):
        self.greet.setText(t("home.ask"))

    # ---------------------------------------------------------------- dosya → öneriler
    def show_files(self, paths):
        paths = [str(p) for p in paths]
        acts = actions.actions_for(paths)
        if not acts:
            self.note.setText(t("home.unsupported"))
            from ..widgets.feel import shake

            shake(self.stage)
            self.note.show()
            return
        self.note.hide()
        self._paths = paths
        self._fill_result(paths)
        self.stage.hide()
        self.result.show()
        from ..widgets.feel import reveal

        reveal(self.result, 340)         # menü ŞAK diye değil, açılarak gelsin

    def _clear_result(self):
        for w in self.cards + self.more:
            w.setParent(None)
            w.deleteLater()
        self.cards, self.more = [], []

    def _fill_result(self, paths):
        acts = actions.actions_for(paths)
        self._clear_result()
        for i, pid in enumerate(acts[:6]):
            card = ActionCard(pid, first=i == 0)
            card.clicked.connect(lambda _=False, p=pid: actions.open_in(self.win, p, self._paths))
            self._grid.addWidget(card, i // 3, i % 3)
            self.cards.append(card)
        for pid in acts[6:]:
            b = QPushButton(t(f"page.{pid}.title"))
            b.setObjectName("Ghost")
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            icons.apply(b, _icon_of(pid), 14, "muted")
            b.pid = pid
            b.clicked.connect(lambda _=False, p=pid: actions.open_in(self.win, p, self._paths))
            self._more_flow.addWidget(b)
            self.more.append(b)
        self._more_box.setVisible(bool(self.more))
        first = paths[0]
        kind = history.kind_of(first)
        self.strip_thumb.set_pixmap(None)
        self.strip_thumb.set_icon({"audio": "audio-lines", "image": "image"}.get(kind, "film"))
        if len(paths) == 1:
            self.strip_name.set_full(Path(first).name)
            self.strip_meta.set_full(self._size(paths))
            if kind in ("video", "audio"):
                self.probe_async(first, self._probed)
        else:
            self.strip_name.set_full(t("home.files", n=len(paths)))
            self.strip_meta.set_full(self._size(paths))
        if kind in ("video", "image"):
            hit = thumbs.cached(first)
            if hit:
                self.strip_thumb.set_pixmap(QPixmap(str(hit)))
            else:
                thumbs.request(first, self._strip_thumb)

    @staticmethod
    def _size(paths) -> str:
        total = 0
        for p in paths:
            try:
                total += os.path.getsize(p)
            except OSError:
                pass
        return fmt.size(total)

    def _probed(self, path, info):
        if self._paths == [path]:
            parts = [x for x in (media_info(info or {}), self._size([path])) if x]
            self.strip_meta.set_full(" · ".join(parts))

    def _strip_thumb(self, path, res):
        if self._paths and self._paths[0] == path and res is not None:
            self.strip_thumb.set_pixmap(QPixmap(str(res)))
            from ..widgets import ufuk

            ufuk.tint_from_image(res)       # Ufuk ışığı bu dosyanın renklerine doğru kayar

    def reset(self):
        from ..widgets import ufuk

        ufuk.tint_clear()
        self._paths = []
        self._clear_result()
        self.result.hide()
        self.note.hide()
        self.stage.show()
        self.stage.link_edit.clear()

    # ---------------------------------------------------------------- bağlantı / pano
    def _open_link(self, url: str):
        url = (url or "").strip()
        if not link_ok(url):
            return
        self.win.show_page("download")
        dl = self.win.pages.get("download")
        if dl is not None and hasattr(dl, "url"):
            dl.url.setText(url)
        self.stage.link_edit.clear()

    def _clip_url(self) -> str:
        cb = QApplication.clipboard()
        text = (cb.text() if cb is not None else "") or ""
        return text.strip() if link_ok(text) else ""

    def _refresh_clip(self):
        url = self._clip_url()
        show = bool(url) and url != self._clip_used
        if show:
            host = (urlparse(url).hostname or "").removeprefix("www.")
            self.clip_text.set_full(t("home.clip", site=host))
        self.clip.setVisible(show)

    def _clip_open(self):
        url = self._clip_url()
        if url:
            self._clip_used = url
            self.clip.hide()
            self._open_link(url)

    # ---------------------------------------------------------------- son işler / sık kullanılanlar
    def _refresh_recent(self, force: bool = False):
        items = history.recent(12)
        if not force and [tl.path for tl in self.tiles] == [i["path"] for i in items]:
            for tl, item in zip(self.tiles, items):
                tl.item = item
                tl.update_meta()
            self.recent_box.setVisible(False)
            return
        for tl in self.tiles:
            tl.setParent(None)
            tl.deleteLater()
        self.tiles = []
        for n, item in enumerate(items):
            tile = RecentTile(item, self._open_other)
            self._recent_grid.addWidget(tile, n // 4, n % 4)
            self.tiles.append(tile)
        self.recent_box.setVisible(False)

    def _open_other(self, path: str):
        self.show_files([path])

    def _refresh_top(self, force: bool = False):
        want = history.top_tools(5)
        if not force and [c.pid for c in self.chips] == want:
            return
        for c in self.chips:
            c.setParent(None)
            c.deleteLater()
        self.chips = []
        for pid in want:
            chip = ToolChip(pid)
            chip.clicked.connect(lambda _=False, p=pid: self.win.show_page(p))
            self._chips_flow.addWidget(chip)
            self.chips.append(chip)
