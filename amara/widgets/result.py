"""Sonuç önizlemesi: iş bitince ilerleme çubuğunun altında kaynak ile çıktı yan yana (sürüklenen ayraçla,
tekerlekle yakınlaştırılır), boyut / çözünürlük / süre değişimi ve 'Dosyayı aç' düğmesi. Videoda kare, sayfada
önizlenen andan (yoksa %40'tan) alınır; alttaki mini zaman çizelgesiyle başka ana geçilir. Kareler arka planda
ffmpeg ile çıkarılır. Görüntünün değişmediği araçlarda (FPS artırma, dönüştürme, kesme) karşılaştırma gösterilmez.

Kartın altında 'Bununla devam et': çıktı tek tıkla başka araca gider (ör. kesilen video Sıkıştırıcı'ya). Başlıktaki
'Sürükle' tutamağıyla dosya Discord'a / klasöre / tarayıcıya sürüklenir, 'Kopyala' dosyanın kendisini panoya koyar."""
import uuid
from pathlib import Path

from PySide6.QtCore import QMimeData, QPoint, QRectF, Qt, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QDrag, QPainter, QPainterPath, QPixmap
from PySide6.QtWidgets import QApplication, QFrame, QHBoxLayout, QLabel, QPushButton, QToolTip, QVBoxLayout, QWidget

from .. import fmt
from ..ffmpeg import AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS, probe
from ..i18n import t
from ..jobs import Job
from ..paths import temp_dir
from .compare import CompareView

MEDIA = VIDEO_EXTS | IMAGE_EXTS | AUDIO_EXTS | {".gif"}
NO_COMPARE = {"interpolate", "convert", "cut", "enhance"}   # kaynakla sonucun tek karesi aynı görünür: anlamsız
DRAG_MIME = "application/x-amara-out"              # kendi sürüklediğimiz çıktı: pencere bunu geri almasın
MAX_NEXT = 5
# çıktının gidebileceği araçlar, dosya türüne göre en sık istenen önce. Uzantılar sayfaların bırakma alanlarıyla
# uyumlu olmalı (dosya doğrudan sayfaya verilir); GIF IMAGE_EXTS içinde ama sıkıştırılamaz, video da değildir.
_IMG_COMPRESSIBLE = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".avif"}   # workers ile aynı
NEXT_TOOLS = {
    "video": ("compress", "gif", "subtitles", "vertical", "speed", "cut", "convert", "upscale", "interpolate",
              "enhance", "normalize", "vocals"),
    "image": ("compress", "upscale", "bgremove", "erase", "images"),
    "audio": ("enhance", "normalize", "vocals", "speed", "subtitles"),
}
NEXT_EXTS = {
    "compress": VIDEO_EXTS | _IMG_COMPRESSIBLE, "gif": VIDEO_EXTS, "subtitles": VIDEO_EXTS | AUDIO_EXTS,
    "cut": VIDEO_EXTS, "convert": VIDEO_EXTS, "upscale": IMAGE_EXTS | VIDEO_EXTS, "interpolate": VIDEO_EXTS,
    "enhance": VIDEO_EXTS | AUDIO_EXTS, "normalize": VIDEO_EXTS | AUDIO_EXTS, "vocals": VIDEO_EXTS | AUDIO_EXTS,
    "bgremove": IMAGE_EXTS, "erase": IMAGE_EXTS, "images": IMAGE_EXTS, "speed": VIDEO_EXTS | AUDIO_EXTS,
    "vertical": VIDEO_EXTS,
}


def next_tools(out: str, current: str = "") -> list[str]:
    """Bu çıktıyla devam edilebilecek araçlar (şimdiki araç hariç, en fazla MAX_NEXT)."""
    ext = Path(out).suffix.lower()
    kind = "video" if ext in VIDEO_EXTS else "image" if ext in IMAGE_EXTS else "audio" if ext in AUDIO_EXTS else ""
    return [p for p in NEXT_TOOLS.get(kind, ()) if p != current and ext in NEXT_EXTS[p]][:MAX_NEXT]


def wants_card(src: str, out: str) -> bool:
    """Kaynak ve çıktı ikisi de tek bir medya dosyasıysa (klasör, altyazı, metin değilse)."""
    if not src or not out:
        return False
    s, o = Path(src), Path(out)
    return s.is_file() and o.is_file() and s.suffix.lower() in MEDIA and o.suffix.lower() in MEDIA


class _FramesJob(Job):
    """İki dosyanın bilgisi + (görüntü varsa) aynı orandaki karelerinden birer küçük resim."""
    ready = Signal(dict)

    def __init__(self, src, out, at=None):
        super().__init__()
        self.src, self.out, self.at = Path(src), Path(out), at

    def _frame(self, path: Path, info: dict, tag: str, at: float) -> str:
        if not info.get("has_video") and path.suffix.lower() not in IMAGE_EXTS:
            return ""
        dst = temp_dir("result") / f"{tag}_{uuid.uuid4().hex[:8]}.png"
        args = (["-ss", f"{at:.3f}"] if at > 0.05 else []) + ["-i", path, "-frames:v", "1", "-vf",
                                                             "scale='min(1920,iw)':-2", dst]
        try:
            self.ffmpeg(args)
            return str(dst)
        except Exception:  # noqa: BLE001  (önizleme olmazsa sadece bilgiler gösterilir)
            return ""

    def work(self):
        a, b = probe(self.src), probe(self.out)
        da, db = a.get("duration") or 0, b.get("duration") or 0
        at_out = db * 0.4 if self.at is None else min(db, float(self.at))
        at_src = at_out * (da / db) if da and db else at_out          # hız değiştiyse aynı an
        res = dict(src=a, out=b, at=at_out, before=self._frame(self.src, a, "src", at_src),
                   after=self._frame(self.out, b, "out", at_out))
        self.ready.emit(res)
        return "", ""


class ResultCard(QFrame):
    def __init__(self):
        super().__init__()
        self.setObjectName("ResultCard")
        lay = QVBoxLayout(self)
        lay.setContentsMargins(16, 14, 16, 14)
        lay.setSpacing(10)
        head = QHBoxLayout()
        self.title = QLabel()
        self.title.setObjectName("Section")
        self.stats = QLabel()
        self.stats.setObjectName("Muted")
        self.stats.setWordWrap(True)
        self.open_btn = QPushButton()
        from .. import icons

        icons.apply(self.open_btn, "external-link", 16, "text")
        self.open_btn.clicked.connect(lambda: QDesktopServices.openUrl(QUrl.fromLocalFile(self._out)))
        self.close_btn = QPushButton()
        self.close_btn.setObjectName("Ghost")
        self.close_btn.setFixedSize(30, 30)
        icons.apply(self.close_btn, "x", 16, "muted")
        from .basic import tip

        tip(self.close_btn, "common.close")
        self.close_btn.clicked.connect(self.hide)
        self.drag_btn = _DragOut(self)
        icons.apply(self.drag_btn, "grip-vertical", 16, "muted")
        self.drag_btn.setObjectName("Ghost")
        self.copy_btn = QPushButton()
        self.copy_btn.setObjectName("Ghost")          # Sürükle / Kopyala sakin, 'Dosyayı aç' öne çıksın
        self.copy_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        icons.apply(self.copy_btn, "copy", 15, "muted")
        self.copy_btn.clicked.connect(self.copy_file)
        from .rise import CheckDraw

        self.check = CheckDraw(20)              # iş bitti: tik kendini çizer
        head.addWidget(self.check, 0, Qt.AlignmentFlag.AlignVCenter)
        head.addSpacing(6)
        head.addWidget(self.title)
        head.addStretch(1)
        head.addWidget(self.drag_btn)
        head.addWidget(self.copy_btn)
        head.addWidget(self.open_btn)
        head.addWidget(self.close_btn)
        lay.addLayout(head)
        # büyük sonuç rakamı: çıktının boyutu kaynaktan son değerine akar, yanında değişim (ör. "%85 küçük")
        hero = QHBoxLayout()
        hero.setSpacing(12)
        from .numroll import RollLabel

        self.hero = RollLabel("", 560)          # boyut: önce kaynağınki, sonra rakamlar yuvarlanarak sonuca
        self.hero.setObjectName("ResultHero")
        self.hero_sub = RollLabel("", 440)
        self.hero_sub.setObjectName("ResultHeroSub")
        hero.addWidget(self.hero, 0, Qt.AlignmentFlag.AlignBottom)
        hero.addWidget(self.hero_sub, 0, Qt.AlignmentFlag.AlignBottom)
        hero.addStretch(1)
        self._hero_row = QWidget()
        self._hero_row.setLayout(hero)
        hero.setContentsMargins(0, 0, 0, 0)
        self._hero_row.hide()
        lay.addWidget(self._hero_row)
        lay.addWidget(self.stats)
        self.compare = CompareView(220, 520)
        self.compare.labels = ("result.source", "result.output")
        lay.addWidget(self.compare)
        from .scrubber import Scrubber

        self.scrub = Scrubber()                 # videoda başka ana geç
        self.scrub.released.connect(self._moment)
        self.scrub.hide()
        lay.addWidget(self.scrub)
        # 'Bununla devam et': çıktıyı başka araca gönderen küçük düğmeler (sığmazsa alt satıra geçer)
        from .basic import FlowLayout

        self.next_box = QWidget()
        nl = QHBoxLayout(self.next_box)
        nl.setContentsMargins(0, 2, 0, 0)
        nl.setSpacing(12)
        self.next_lbl = QLabel()
        self.next_lbl.setObjectName("Muted")
        self.next_flow = QWidget()
        self._flow = FlowLayout(self.next_flow, hspace=8, vspace=8)
        nl.addWidget(self.next_lbl, 0, Qt.AlignmentFlag.AlignVCenter)
        nl.addWidget(self.next_flow, 1)
        self.next_box.hide()
        lay.addWidget(self.next_box)
        self.next_btns: dict[str, QPushButton] = {}
        self._src = self._out = self._thumb = ""
        self._pid = ""
        self._job = None
        self.hide()

    def show_result(self, src, out, at=None, compare=True, pid="", intro=True):
        """intro=False: kartı çağıran gösterir (iş çubuğundan doğarak, widgets/rise.py)."""
        self._src, self._out, self._pid, self._thumb = str(src), str(out), str(pid or ""), ""
        self._compare_on = bool(compare)
        self.scrub.hide()
        self.title.setText(t("result.title"))
        self.open_btn.setText("  " + t("result.open"))
        self.drag_btn.setText(" " + t("result.drag"))
        self.drag_btn.setToolTip(t("result.drag_tip"))
        self.copy_btn.setText("  " + t("result.copy"))
        self.copy_btn.setToolTip(t("result.copy_tip"))
        self._fill_next()
        self.stats.setText(Path(out).name)
        self._hero_row.hide()
        self.compare.clear()
        self.compare.set_busy(True)
        self.compare.setVisible(self._compare_on)
        if intro:
            self.show()
            from .feel import reveal

            reveal(self, 320)           # kart yükseklikten açılarak gelir
            self.check.play(180)
        job = _FramesJob(src, out, at)
        job.ready.connect(self._ready)
        job.finished.connect(job.deleteLater)
        self._job = job
        job.start()

    def _ready(self, d: dict):
        a, b = d["src"], d["out"]

        def size_of(p):
            try:
                return Path(p).stat().st_size
            except OSError:
                return 0
        src_size, out_size = size_of(self._src), size_of(self._out)

        def text_at(k: float) -> str:
            """k=0: çıktı boyutu kaynakla aynı, yüzde yok; k=1: son değerler (animasyonsuz metinle birebir aynı)."""
            parts = []
            if src_size and out_size:
                shown = src_size + (out_size - src_size) * k
                diff = (shown - src_size) / src_size * 100
                change = t("result.smaller", pct=f"{-diff:.0f}") if diff < -1 else (
                    t("result.larger", pct=f"{diff:.0f}") if diff > 1 else "")
                parts.append(f"{fmt.size(src_size)} → {fmt.size(shown)}" + (f" ({change})" if change else ""))
            elif out_size:
                parts.append(fmt.size(out_size * k if k < 1 else out_size))
            if a.get("width") and b.get("width") and (a["width"], a["height"]) != (b["width"], b["height"]):
                parts.append(f"{a['width']}×{a['height']} → {b['width']}×{b['height']}")
            elif b.get("width"):
                parts.append(f"{b['width']}×{b['height']}")
            if b.get("duration") and Path(self._out).suffix.lower() not in IMAGE_EXTS:
                parts.append(fmt.clock(b["duration"]))
            return "   ".join([Path(self._out).name] + parts)

        def hero_at(k: float, animate: bool = True):
            shown = src_size + (out_size - src_size) * k if src_size else out_size
            self.hero.setText(fmt.size(shown if k < 1 else out_size), animate=animate)
            diff = (shown - src_size) / src_size * 100 if src_size else 0.0
            self.hero_sub.setText(t("result.smaller", pct=f"{-diff:.0f}") if diff < -1 else (
                t("result.larger", pct=f"{diff:.0f}") if diff > 1 else ""), animate=animate)

        self._hero_row.setVisible(bool(out_size))
        self.stats.setText(text_at(1.0))
        # büyük rakam: önce kaynağın boyutu durur, bir an sonra rakamlar yuvarlanarak sonuca döner ve altına
        # '%92 küçük' kayarak gelir (Apple'ın sayı geçişi gibi; sayaç gibi hızlı akmaz)
        from PySide6.QtCore import QTimer

        from .feel import _win_ok

        self._hero_token = getattr(self, "_hero_token", 0) + 1
        token = self._hero_token
        if _win_ok(self) and out_size and src_size:
            hero_at(0.0, animate=False)
            QTimer.singleShot(480, lambda: hero_at(1.0) if self._hero_token == token else None)
        elif out_size:
            hero_at(1.0, animate=False)
        self._thumb = d.get("after") or ""            # sürüklerken imlecin yanında küçük resim
        if d["before"] and d["after"] and self._compare_on:
            self.compare.set_images(d["before"], d["after"], intro=_win_ok(self))
            vid = (b.get("duration") or 0) > 0.5 and Path(self._out).suffix.lower() not in IMAGE_EXTS
            if vid:
                self.scrub.set_media(self._out, b["duration"], d.get("at"))
            self.scrub.setVisible(vid)
        else:
            self.compare.hide()     # ses dosyası / karşılaştırmanın anlamsız olduğu araç: sadece bilgiler
            self.scrub.hide()

    def _moment(self, sec: float):
        """Zaman çizelgesinde başka an: iki kare yeniden çıkarılır (yakınlaştırma korunur)."""
        job = _FramesJob(self._src, self._out, sec)
        job.ready.connect(lambda d: self.compare.set_images(d["before"], d["after"])
                          if d["before"] and d["after"] else None)
        job.finished.connect(lambda: self.compare.set_working(False))
        job.finished.connect(job.deleteLater)
        self.compare.set_working(True)
        self._mjob = job
        job.start()

    # ------------------------------------------------------------------ bununla devam et
    def _fill_next(self):
        from .. import icons
        from ..pages import PAGE_INDEX

        for b in self.next_btns.values():
            self._flow.removeWidget(b)
            b.deleteLater()
        self.next_btns = {}
        pids = next_tools(self._out, self._pid)
        self.next_lbl.setText(t("result.next"))
        for pid in pids:
            b = QPushButton("  " + t(f"nav.{pid}"))
            b.setObjectName("Tool")
            b.setCursor(Qt.CursorShape.PointingHandCursor)
            b.setToolTip(t(f"page.{pid}.sub"))
            icons.apply(b, PAGE_INDEX[pid][2], 15, "text")
            b.clicked.connect(lambda _=False, p=pid: self.send_to(p))
            self._flow.addWidget(b)
            self.next_btns[pid] = b
        self.next_box.setVisible(bool(pids))

    def send_to(self, pid: str):
        """Çıktıyı o araca götür: sayfa açılır, dosya bırakılmış gibi yüklenir. O araç şu an çalışıyorsa
        dosyasına dokunulmaz, yalnız sayfası açılır."""
        win = self.window()
        if not hasattr(win, "show_page") or not Path(self._out).is_file():
            return
        page = win.pages.get(pid)
        if page is not None and page.busy():
            win.show_page(pid)
            return
        win.show_page(pid)
        page = win.pages.get(pid)
        drop = getattr(page, "drop", None)
        if drop is not None and hasattr(drop, "_accept") and drop._accept(Path(self._out)):
            drop.files.emit([self._out])

    # ------------------------------------------------------------------ dışarı sürükle / panoya kopyala
    def _mime(self) -> QMimeData:
        m = QMimeData()
        m.setUrls([QUrl.fromLocalFile(self._out)])  # yalnız dosya: metin eklenirse bazı uygulamalar yolu yazı diye yapıştırır
        return m

    def copy_file(self):
        if not self._out or not Path(self._out).is_file():
            return
        QApplication.clipboard().setMimeData(self._mime())
        from ..notify import notify

        notify(t("result.copied"), Path(self._out).name, "success", sound=False)

    def _drag_pixmap(self) -> QPixmap:
        dpr = self.devicePixelRatioF()
        src = QPixmap(self._thumb) if self._thumb else QPixmap()
        if src.isNull():
            from PySide6.QtCore import QFileInfo
            from PySide6.QtWidgets import QFileIconProvider

            return QFileIconProvider().icon(QFileInfo(self._out)).pixmap(48, 48)
        w, h = 150, 96
        src = src.scaled(int(w * dpr), int(h * dpr), Qt.AspectRatioMode.KeepAspectRatio,
                         Qt.TransformationMode.SmoothTransformation)
        pm = QPixmap(src.size())
        pm.fill(Qt.GlobalColor.transparent)
        p = QPainter(pm)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        path = QPainterPath()
        path.addRoundedRect(QRectF(pm.rect()), 10 * dpr, 10 * dpr)
        p.setClipPath(path)
        p.setOpacity(0.92)
        p.drawPixmap(0, 0, src)
        p.end()
        pm.setDevicePixelRatio(dpr)
        return pm

    def start_drag(self, source: QWidget):
        if not self._out or not Path(self._out).is_file():
            return
        mime = self._mime()
        mime.setData(DRAG_MIME, b"1")
        drag = QDrag(source)
        drag.setMimeData(mime)
        pm = self._drag_pixmap()
        if not pm.isNull():
            drag.setPixmap(pm)
            lw = pm.width() / max(1.0, pm.devicePixelRatio())
            drag.setHotSpot(QPoint(int(lw / 2), 0))         # imleç resmin üst ortasında, resim altında
        drag.exec(Qt.DropAction.CopyAction)     # yalnız kopya: taşınırsa 'Dosyayı aç' boşa düşerdi


def is_own_drag(mime) -> bool:
    """Sonuç kartından başlayan sürükleme mi (pencere kendi çıktısını geri almasın)."""
    try:
        return mime is not None and mime.hasFormat(DRAG_MIME)
    except RuntimeError:
        return False


class _DragOut(QPushButton):
    """Tut ve sürükle: sonuç dosyası pencereden dışarı (Discord, klasör, tarayıcı). Tıklayınca nasıl
    kullanılacağını söyler."""

    def __init__(self, card: ResultCard):
        super().__init__()
        self.card = card
        self.setObjectName("Tool")
        self.setCursor(Qt.CursorShape.OpenHandCursor)
        self._press = None
        self.clicked.connect(lambda: QToolTip.showText(self.mapToGlobal(QPoint(0, self.height() + 4)),
                                                       t("result.drag_tip"), self))

    def mousePressEvent(self, e):
        if e.button() == Qt.MouseButton.LeftButton:
            self._press = e.position().toPoint()
        super().mousePressEvent(e)

    def mouseMoveEvent(self, e):
        if self._press is not None and (e.position().toPoint() - self._press).manhattanLength() \
                >= QApplication.startDragDistance():
            self._press = None
            self.setDown(False)
            self.card.start_drag(self)
            return
        super().mouseMoveEvent(e)

    def mouseReleaseEvent(self, e):
        self._press = None
        super().mouseReleaseEvent(e)
