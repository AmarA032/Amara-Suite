from PySide6.QtCore import QTimer, QUrl
from PySide6.QtWidgets import QGridLayout, QHBoxLayout, QLineEdit, QWidget

from pathlib import Path

from .. import fmt
from ..ffmpeg import IMAGE_EXTS, VIDEO_EXTS
from ..i18n import i18n, t
from ..widgets.basic import Card, DropZone, FileChip, button, combo, field, label, tip, toggle_row
from ..workers import DISCORD_LIMIT, GifEstimateJob, GifJob
from .base import Page, media_info

FPS = [10, 12, 15, 20, 24, 30]
WIDTHS = [240, 320, 400, 480, 640, 800]


class GifPage(Page):
    def build(self):
        self.src = None
        self.photos: list[str] = []         # fotoğraf(lar)dan GIF: tek fotoğraf düz, birkaç fotoğraf sırayla döner
        self.drop = DropZone("gif.drop", VIDEO_EXTS | IMAGE_EXTS, multi=True, icon="◈")
        self.drop.files.connect(self.set_files)
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        # ---------------------------------------------- önizleme: seçili aralık döngüde oynar, altında kare şeridi
        from PySide6.QtMultimedia import QMediaPlayer

        from ..widgets.rangebar import RangeBar
        from ..widgets.videoview import VideoView

        self.prev = self.add(Card(spacing=12, margins=(18, 16, 18, 16)))
        self.video = VideoView()
        self.video.setMinimumHeight(260)
        self.prev.add(self.video)
        self.range = RangeBar()
        self.range.changed.connect(self._dragging)
        self.range.released.connect(self._range_done)
        self.prev.add(self.range)
        self.start_in = QLineEdit("0")
        self.dur_in = QLineEdit("")
        i18n.bind(self.dur_in, lambda w: w.setPlaceholderText(t("gif.dur_ph")))
        tip(self.start_in, "gif.time_hint")
        tip(self.dur_in, "gif.time_hint")
        for w in (self.start_in, self.dur_in):
            w.setMaximumWidth(120)
            w.editingFinished.connect(self._typed)       # yalnız elle düzenleyince (sürüklerken geri yazmaz)
        row = QHBoxLayout()
        row.setSpacing(24)
        row.addLayout(field("gif.from", self.start_in, stretch=False))
        row.addLayout(field("gif.dur", self.dur_in, stretch=False))
        row.addStretch(1)
        chips = QHBoxLayout()
        chips.setSpacing(6)
        for n in (2, 3, 5):
            b = button("", "Tool")
            i18n.bind(b, lambda w, n=n: w.setText(t("gif.sec", n=n)))
            b.clicked.connect(lambda _c=False, n=n: self._chip(n))
            chips.addWidget(b)
        self.fit_btn = button("gif.fit", "Tool")
        self.fit_btn.clicked.connect(self._fit_discord)
        chips.addWidget(self.fit_btn)
        row.addLayout(chips)
        self.prev.add(row)
        self.est = label("", "Hint")
        self.prev.add(self.est)
        self.prev.hide()
        self.player = QMediaPlayer(self)               # ses çıkışı yok: sessiz (görselleştirici de tepki vermez)
        self.player.setVideoSink(self.video.sink)
        self.player.positionChanged.connect(self._pos)
        self.player.mediaStatusChanged.connect(self._status)
        self._loaded = False
        self._dur = 0.0
        self._rate = 0.0                               # tahmin: GIF'in saniye başı boyutu (bayt)
        self._est_id = 0
        self._est_job = None
        self._fit_pending = False
        self._est_timer = QTimer(self)
        self._est_timer.setSingleShot(True)
        self._est_timer.setInterval(500)
        self._est_timer.timeout.connect(self._estimate)

        card = self.add(Card(spacing=20, margins=(26, 22, 26, 24)))
        grid = QGridLayout()
        grid.setHorizontalSpacing(30)
        self.fps = combo(items=[(f"{f} fps", f) for f in FPS])
        self.fps.setCurrentIndex(2)
        self.width = combo(items=[(f"{w} px", w) for w in WIDTHS])
        self.width.setCurrentIndex(3)
        self.per_in = QLineEdit("1")
        tip(self.per_in, "gif.per_photo_hint")
        self._boxes = {}
        for i, (k, w) in enumerate((("gif.per_photo", self.per_in), ("conv.fps", self.fps),
                                    ("gif.width", self.width))):
            box = QWidget()
            box.setLayout(field(k, w))
            grid.addWidget(box, 0, i)
            self._boxes[k] = box
        card.add(grid)
        self._mode()            # kutular karta yerleştikten SONRA: sahipsiz kutu görünür yapılınca ayrı pencere açılıyordu
        row, self.discord = toggle_row("gif.discord", True)
        card.add(row)
        self.fps.currentIndexChanged.connect(lambda *_: self._want_estimate())
        self.width.currentIndexChanged.connect(lambda *_: self._want_estimate())
        self.discord.toggled.connect(lambda *_: self._show_estimate())

        self.btn = button("gif.run", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

    def set_files(self, files):
        files = [str(f) for f in files]
        photos = [f for f in files if Path(f).suffix.lower() in IMAGE_EXTS]
        if photos and len(photos) == len(files):
            self._release_video()
            self.src, self.photos = photos[0], photos
            if len(photos) == 1:
                self.chip.set_file(photos[0], t("gif.one_photo"))
            else:
                self.chip.set_many(photos)
            self.log.append(t("files.loaded", name=", ".join(Path(f).name for f in photos[:3])
                              + (" …" if len(photos) > 3 else "")))
            self._mode()
            return
        self.photos = []
        self._mode()
        self.set_file(next((f for f in files if Path(f).suffix.lower() not in IMAGE_EXTS), files[0]))

    def _cleared(self):
        self.src, self.photos = None, []
        self._release_video()
        self._mode()

    def _mode(self):
        """Fotoğrafta videoya özgü alan (fps) gizlenir; birkaç fotoğrafta saniye alanı çıkar. Başlangıç / süre
        önizleme kartında (yalnız videoda)."""
        photos = bool(self.photos)
        self._boxes["conv.fps"].setVisible(not photos)
        self._boxes["gif.per_photo"].setVisible(len(self.photos) > 1)

    def set_file(self, path):
        self.src = path
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self._release_video()

        def probed(p, info):
            if p != self.src:
                return
            self.chip.set_file(p, media_info(info))
            dur = float((info or {}).get("duration") or 0)
            if dur > 0 and (info or {}).get("width"):
                self._load_video(p, dur)
        self.probe_async(path, probed)

    # ------------------------------------------------------------------ önizleme
    def _load_video(self, path, dur):
        self._dur = dur
        self._rate = 0.0
        self.range.set_media(path, dur)
        self._set_range(0.0, min(3.0, dur))            # ilk 3 sn seçili
        self._loaded = False
        self.player.setSource(QUrl.fromLocalFile(path))
        self.prev.show()
        self._want_estimate()

    def _release_video(self):
        """Fotoğraf / dosya kaldırıldı / sayfa kapanıyor: oynatıcı durur ve dosyayı bırakır."""
        self._loaded = False
        self._dur = 0.0
        self._cancel_estimate()
        try:
            self.player.stop()
            self.player.setSource(QUrl())
            self.video.clear()
        except RuntimeError:
            pass
        self.range.set_media("", 0)
        self.prev.hide()
        self.est.setText("")

    def _status(self, st):
        from PySide6.QtMultimedia import QMediaPlayer

        if st in (QMediaPlayer.MediaStatus.LoadedMedia, QMediaPlayer.MediaStatus.BufferedMedia) and not self._loaded:
            self._loaded = True
            self.player.setPosition(int(self.range.value()[0] * 1000))
            if self.isVisible():
                self.player.play()

    @staticmethod
    def loop_target(pos: float, a: float, b: float):
        """Döngü: seçimin sonuna gelince başına dön (yoksa None)."""
        return a if pos >= b - 0.02 else None

    def _pos(self, ms):
        sec = ms / 1000.0
        self.range.set_playhead(sec)
        if self.range._drag is not None:
            return
        a, b = self.range.value()
        go = self.loop_target(sec, a, b)
        if go is not None:
            self.player.setPosition(int(go * 1000))

    def _set_range(self, a, b):
        self.range.set_range(a, b)
        a, b = self.range.value()
        self.start_in.setText(fmt.clock(a, ms=True))
        self.dur_in.setText(f"{b - a:.1f}")

    def _dragging(self, a, b, edge):
        """Tutamaç sürüklenirken: oynatma durur, sürüklenen kenarın karesi görünür."""
        self.start_in.setText(fmt.clock(a, ms=True))
        self.dur_in.setText(f"{b - a:.1f}")
        if self._loaded:
            self.player.pause()
            self.player.setPosition(int((b if edge == "end" else a) * 1000))

    def _range_done(self, a, b):
        if self._loaded:
            self.player.setPosition(int(a * 1000))
            if self.isVisible():
                self.player.play()
        self._want_estimate()

    def _typed(self):
        if self._dur <= 0:
            return
        a = fmt.parse_time(self.start_in.text())
        d = fmt.parse_time(self.dur_in.text())
        a = self.range.value()[0] if a is None else a
        d = (self.range.value()[1] - self.range.value()[0]) if not d else d
        self._set_range(a, a + d)
        self._range_done(*self.range.value())

    def _chip(self, n: float):
        if self._dur <= 0:
            return
        a = self.range.value()[0]
        if a + n > self._dur:                           # sona sığmıyorsa geriye kayar
            a = max(0.0, self._dur - n)
        self._set_range(a, a + n)
        self._range_done(*self.range.value())

    def _fit_discord(self):
        """Discord'a (10 MB) sığacak en uzun süre; GIF işinin 20 sn sınırı içinde. Tahmin yoksa önce tahmin."""
        if self._dur <= 0:
            return
        if not self._rate:
            self._fit_pending = True
            self._estimate()
            return
        self._fit_pending = False
        a = self.range.value()[0]
        d = min(20.0, self._dur - a, 0.92 * DISCORD_LIMIT / self._rate)
        if d < 0.5 and self._dur > 0.5:                 # sondan başlamış: geriye al
            d = min(20.0, self._dur, 0.92 * DISCORD_LIMIT / self._rate)
            a = max(0.0, self._dur - d)
        self._set_range(a, a + max(0.3, d))
        self._range_done(*self.range.value())

    # ------------------------------------------------------------------ tahmini boyut
    def _want_estimate(self):
        if self._dur > 0 and not self.photos:
            self.est.setText(t("gif.est_wait"))
            self._est_timer.start()

    def _cancel_estimate(self):
        self._est_timer.stop()
        self._est_id += 1                               # eski sonuçlar yok sayılır
        j, self._est_job = self._est_job, None
        try:
            if j is not None and j.isRunning():
                j.cancel()
        except RuntimeError:
            pass

    def _estimate(self):
        if self._dur <= 0 or not self.src or self.busy():
            return
        self._cancel_estimate()
        a, b = self.range.value()
        job = GifEstimateJob(self._est_id, self.src, a, b - a, self.fps.currentData(), self.width.currentData())
        job.estimated.connect(self._estimated)
        job.finished.connect(job.deleteLater)
        self._est_job = job
        job.start()                                     # run_job değil: iş paneli / son işler / bildirim yok

    def _estimated(self, req_id, size, sample):
        if req_id != self._est_id or sample <= 0:
            return
        self._rate = size / sample
        self._show_estimate()
        if self._fit_pending:
            self._fit_discord()

    def _show_estimate(self):
        if not self._rate or self._dur <= 0:
            return
        a, b = self.range.value()
        size = self._rate * (b - a)
        fits = size <= DISCORD_LIMIT
        tail = t("gif.est_ok") if fits else (t("gif.est_shrink") if self.discord.isChecked() else t("gif.est_big"))
        self.est.setText(f"{t('gif.est', size=fmt.size(size))} · {tail}")

    def hideEvent(self, e):  # noqa: N802
        try:
            self.player.pause()
        except RuntimeError:
            pass
        super().hideEvent(e)

    def showEvent(self, e):  # noqa: N802
        super().showEvent(e)
        if self._loaded:
            self.player.play()

    def shutdown(self):
        super().shutdown()
        self._cancel_estimate()
        try:
            self.player.stop()
            self.player.setSource(QUrl())
        except RuntimeError:
            pass

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        if not self.need_ffmpeg():
            return
        if self._dur > 0 and not self.photos:            # önizlemede seçilen aralık
            start, end = self.range.value()
            dur = end - start
            self.player.pause()
            self._cancel_estimate()
        else:
            start = fmt.parse_time(self.start_in.text()) or 0.0
            dur = fmt.parse_time(self.dur_in.text()) or 0.0
        try:
            per = max(0.1, float(self.per_in.text().replace(",", ".")))
        except ValueError:
            per = 1.0
        job = GifJob(self.src, start, dur, self.fps.currentData(), self.width.currentData(), self.discord.isChecked(),
                     photos=self.photos, per_photo=per)
        self.run_job(job, self.bar, self.log, self.btn)
