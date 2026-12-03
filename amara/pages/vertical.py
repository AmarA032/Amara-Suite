"""Dikey Video (9:16): yatay videoyu Shorts / Reels / TikTok için dikeye çevirir.

Otomatik: kişiyi bulup kadrajda tutar (MODNet, ilk kullanımda iner), kişi yoksa hareketi takip eder. Ortadan /
Elle: sabit dikey dilim. Sığdır: videonun tamamı görünür, üstü altı bulanık kopyasıyla dolar. Sağdaki önizleme
seçilen dilimi ve sonucu anında çizer (ffmpeg beklemeden)."""
from PySide6.QtCore import QRectF, Qt
from PySide6.QtGui import QColor, QImage, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import QWidget

from .. import theme
from ..ai_jobs import VERT_DEFAULTS, VERT_MODES, VerticalJob
from ..ffmpeg import VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, label
from ..widgets.forms import FieldBox, ValueSlider
from .base import Page, media_info


class ReframePreview(QWidget):
    """Solda kaynak kare + seçilen 9:16 pencere (dışı karartılmış), sağda sonucun kendisi."""
    H = 200

    def __init__(self):
        super().__init__()
        self.img: QImage | None = None
        self.mode, self.pos = "auto", 50
        self.setFixedHeight(self.H + 26)

    def set_image(self, img: QImage | None):
        self.img = img if img is not None and not img.isNull() else None
        self.update()

    def set_state(self, mode: str, pos: int):
        self.mode, self.pos = mode, pos
        self.update()

    def paintEvent(self, e):  # noqa: N802
        if self.img is None:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        th = theme.current()
        iw, ih = self.img.width(), self.img.height()
        h = self.H
        sw = min(self.width() - h * 9 / 16 - 28, h * iw / ih)
        sh = sw * ih / iw
        src = QRectF(0, (h - sh) / 2, sw, sh)
        self._rounded(p, src, self.img, QRectF(0, 0, iw, ih))
        # seçilen pencere (kaynak koordinatında)
        cw = min(ih * 9 / 16, iw)
        frac = 0.5 if self.mode in ("auto", "center") else self.pos / 100
        cx = max(0.0, min(iw - cw, frac * iw - cw / 2))
        out = QRectF(sw + 28, 0, h * 9 / 16, h)
        k = sw / iw
        if self.mode != "fit":
            win = QRectF(src.left() + cx * k, src.top(), cw * k, sh)
            dim = QColor(0, 0, 0, 150)
            p.fillRect(QRectF(src.left(), src.top(), win.left() - src.left(), sh), dim)
            p.fillRect(QRectF(win.right(), src.top(), src.right() - win.right(), sh), dim)
            pen = QPen(QColor(th["accent"]), 2, Qt.PenStyle.DashLine if self.mode == "auto" else Qt.PenStyle.SolidLine)
            p.setPen(pen)
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawRect(win)
            self._rounded(p, out, self.img, QRectF(cx, 0, cw, ih))
        else:                                       # sığdır: arkada büyütülmüş koyu kopya, önde tam kare
            p.save()
            path = QPainterPath()
            path.addRoundedRect(out, 8, 8)
            p.setClipPath(path)
            bw = ih * 9 / 16
            p.setOpacity(0.45)
            p.drawImage(out, self.img, QRectF((iw - bw) / 2, 0, bw, ih))
            p.setOpacity(1.0)
            fh = out.width() * ih / iw
            p.drawImage(QRectF(out.left(), out.center().y() - fh / 2, out.width(), fh), self.img)
            p.restore()
        p.setPen(QColor(th["muted"]))
        f = p.font()
        f.setPixelSize(11)
        p.setFont(f)
        p.drawText(QRectF(0, h + 6, sw, 18), Qt.AlignmentFlag.AlignCenter, t("vert.p.source"))
        p.drawText(QRectF(out.left() - 20, h + 6, out.width() + 40, 18), Qt.AlignmentFlag.AlignCenter,
                   t("vert.p.result"))
        p.end()

    @staticmethod
    def _rounded(p, rect, img, src):
        p.save()
        path = QPainterPath()
        path.addRoundedRect(rect, 8, 8)
        p.setClipPath(path)
        p.drawImage(rect, img, src)
        p.restore()


class VerticalPage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**VERT_DEFAULTS, **(settings.get("vertical") or {})}
        self.drop = DropZone("vert.drop", VIDEO_EXTS, icon="smartphone")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        card = self.add(Card(spacing=12, margins=(26, 22, 26, 24)))
        self.mode = Segmented([f"vert.mode.{m}" for m in VERT_MODES],
                              index=VERT_MODES.index(s["mode"]) if s["mode"] in VERT_MODES else 0)
        card.add(FieldBox("vert.mode", self.mode))
        self.mode_hint = label("", "Hint", wrap=True)
        card.add(self.mode_hint)
        self.pos = ValueSlider(0, 100, int(s["pos"]), lambda v: f"{v}%")
        self.f_pos = FieldBox("vert.pos", self.pos)
        card.add(self.f_pos)
        self.preview = ReframePreview()
        self.preview.hide()
        card.add(self.preview)

        self.btn = button("vert.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self.mode.changed.connect(lambda _: self._changed())
        self.pos.valueChanged.connect(lambda _: self._changed())
        self._grab = None
        i18n.bind(self, lambda w: w._sync())

    def options(self) -> dict:
        return dict(mode=VERT_MODES[max(0, self.mode.index())], pos=self.pos.value())

    def _changed(self):
        settings.set("vertical", self.options())
        self._sync()

    def _sync(self):
        o = self.options()
        self.mode_hint.setText(t(f"vert.h.{o['mode']}"))
        self.f_pos.setVisible(o["mode"] == "manual")
        self.preview.set_state(o["mode"], o["pos"])

    # ------------------------------------------------------------------ dosya
    def set_file(self, path):
        self.src = path
        self.info = {}
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.preview.set_image(None)
        self.preview.hide()
        self.probe_async(path, self._probed)

    def _probed(self, p, info):
        if p != self.src:
            return
        self.info = info
        self.chip.set_file(p, media_info(info))
        from ..workers import FrameGrabJob

        job = FrameGrabJob(5000 + id(self) % 997, p, float(info.get("duration") or 0) * 0.3)
        job.frame.connect(self._framed)
        job.finished.connect(job.deleteLater)
        self._grab = job
        job.start()

    def _framed(self, _rid, path):
        img = QImage(path)
        if img.isNull() or not self.src:
            return
        self.preview.set_image(img)
        self.preview.show()

    def _cleared(self):
        self.src = None
        self.info = {}
        self.preview.set_image(None)
        self.preview.hide()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg():
            return
        o = self.options()
        self.run_job(VerticalJob(self.src, o["mode"], o["pos"]), self.bar, self.log, self.btn)
