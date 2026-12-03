"""Tüm sayfaların temel sınıfı."""
from PySide6.QtCore import QEvent, Qt, QTimer
from PySide6.QtWidgets import (QBoxLayout, QFileDialog, QFrame, QHBoxLayout, QLabel, QScrollArea, QVBoxLayout,
                               QWidget)

from .. import fmt, sounds
from ..i18n import i18n, t
from ..notify import notify
from ..paths import output_dir, reveal
from ..settings import settings
from ..widgets.basic import JobBar, LogPanel, PageHeader, button, hbox


def media_info(info: dict) -> str:
    parts = []
    if info.get("width"):
        parts.append(f"{info['width']}×{info['height']}")
    if info.get("fps"):
        parts.append(f"{info['fps']:.3g} fps")
    if info.get("duration"):
        parts.append(fmt.clock(info["duration"]))
    if info.get("vcodec"):
        parts.append(info["vcodec"])
    elif info.get("acodec"):
        parts.append(info["acodec"])
    return " · ".join(parts)


def _cancel_current(bar):
    job = getattr(bar, "_job", None)
    try:
        if job is not None and job.isRunning():
            job.cancel()
    except RuntimeError:  # iş nesnesi zaten silinmiş
        pass


class Page(QWidget):
    max_width = 940
    allow_fade = True

    def __init__(self, win, pid: str, icon: str):
        super().__init__()
        self.win, self.pid, self.icon = win, pid, icon
        self.job = None
        outer = QVBoxLayout(self)
        outer.setContentsMargins(0, 0, 0, 0)
        scroll = QScrollArea()
        scroll.setObjectName("PageScroll")
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.Shape.NoFrame)
        body = QWidget()
        scroll.setWidget(body)
        outer.addWidget(scroll)
        self.scroll_area = scroll
        from ..widgets.feel import smooth_scroll

        smooth_scroll(scroll)           # tekerlek: zıplamak yerine kayarak dursun
        from ..widgets.feel import autohide_scrollbar

        autohide_scrollbar(scroll)      # kaydırma çubuğu yalnız kaydırırken / üstündeyken görünür
        wrap = QHBoxLayout(body)
        wrap.setContentsMargins(56, 40, 56, 40)
        inner = QWidget()
        inner.setMaximumWidth(self.max_width)
        wrap.addStretch(1)
        wrap.addWidget(inner, 100)
        wrap.addStretch(1)
        self.lay = QVBoxLayout(inner)
        self.lay.setContentsMargins(0, 0, 0, 0)
        self.lay.setSpacing(20)
        from . import CATEGORIES, PAGES

        index = next((i for i, p in enumerate(PAGES, 1) if p[0] == pid), 0)
        cat = next((p[1] for p in PAGES if p[0] == pid), None)
        self.header = PageHeader(pid, index, dict(CATEGORIES).get(cat, ""))
        self.lay.addWidget(self.header)
        self._responsive = []
        self.build()
        self.lay.addStretch(1)
        from ..widgets.presets import TOOLS, PresetButton

        if pid in TOOLS:                    # 'Kayıtlı ayarlar': bu araçtaki ayarları isimle sakla / geri yükle
            self.header.add_action(PresetButton(self))
        from ..widgets.basic import DropZone, FileChip

        drop, chip = getattr(self, "drop", None), getattr(self, "chip", None)
        if isinstance(drop, DropZone) and drop.set_demo(pid) is not None:   # boşken aracın canlı gösterisi
            i18n.changed.connect(lambda: QTimer.singleShot(0, self._fit_demo))   # çeviri uzunluğu değişir
        if isinstance(drop, DropZone) and isinstance(chip, FileChip):   # dosya seçilince bırakma alanı incelsin
            chip.visible_changed.connect(drop.set_slim)
            drop.set_slim(not chip.isHidden())
        # yazı kutuları bırakılan dosyayı yutmasın (yolunu metin diye yazıyordu): pencereye geçsin, sayfa alsın
        from PySide6.QtWidgets import QLineEdit, QPlainTextEdit, QTextEdit

        for kind in (QLineEdit, QPlainTextEdit, QTextEdit):
            for ed in self.findChildren(kind):
                ed.setAcceptDrops(False)
        sounds.attach(self)
        from ..widgets import glassknob

        glassknob.attach(self)              # kaydırıcı topuzları: dururken beyaz, tutunca cam

    # ------------------------------------------------------------------ alt sınıflar için
    def build(self):
        pass

    def on_show(self):
        pass

    def shutdown(self):
        if self.busy():
            self.job.cancel()
            self.job.wait(3000)

    def add(self, item, stretch=0):
        if isinstance(item, QWidget):
            if item.objectName() == "Primary":  # ana buton tam genişlik değil, solda (RTL'de sağda)
                self.lay.addSpacing(6)
                self.lay.addWidget(item, stretch, Qt.AlignmentFlag.AlignLeft)
            else:
                self.lay.addWidget(item, stretch)
        else:
            self.lay.addLayout(item, stretch)
        return item

    def two_col(self, left: QWidget, right: QWidget, stretch=(3, 2), spacing=18, inset=0) -> QBoxLayout:
        """İki paneli yan yana koyar; pencere ikisine yetmeyecek kadar daralınca (ya da çeviri uzunsa)
        alt alta dizer. Karar her dilde panellerin gerçek en küçük genişliğine göre verilir.
        inset: satır bir kartın içindeyse kartın yatay iç boşlukları toplamı."""
        lay = QBoxLayout(QBoxLayout.Direction.LeftToRight)
        lay.setSpacing(spacing)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(left, stretch[0])
        lay.addWidget(right, stretch[1])
        if not self._responsive:   # dil değişince yazılar uzar/kısalır: yeniden karar ver
            i18n.changed.connect(lambda: QTimer.singleShot(0, self._reflow))
        self._responsive.append((lay, left, right, inset))
        return lay

    def _reflow(self):
        if not self._responsive:
            return
        # sayfa kenar boşlukları 56 + 56, dikey kaydırma çubuğu ~12 (görününce içeriği daraltıyor)
        avail0 = min(self.max_width, self.width() - 112 - 12)
        for lay, left, right, inset in self._responsive:
            avail = avail0 - inset
            need = left.minimumSizeHint().width() + right.minimumSizeHint().width() + lay.spacing()
            want = QBoxLayout.Direction.LeftToRight if need <= avail else QBoxLayout.Direction.TopToBottom
            if lay.direction() != want:
                lay.setDirection(want)

    def _fit_demo(self):
        """Bırakma alanındaki gösteri sayfa genişliğine sığmıyorsa gizlensin (dar pencere, uzun çeviri)."""
        drop = getattr(self, "drop", None)
        if getattr(drop, "demo", None) is not None:
            drop.fit_demo(min(self.max_width, QWidget.width(self) - 112 - 12))   # GIF sayfasında self.width bir kutu

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self._reflow()
        self._fit_demo()

    def showEvent(self, e):
        super().showEvent(e)
        self._reflow()
        self._fit_demo()

    def changeEvent(self, e):
        super().changeEvent(e)
        if e.type() in (QEvent.Type.LanguageChange, QEvent.Type.FontChange, QEvent.Type.StyleChange):
            if getattr(self, "_responsive", None):
                QTimer.singleShot(0, self._reflow)
            QTimer.singleShot(0, self._fit_demo)

    def busy(self) -> bool:
        return self.job is not None and self.job.isRunning()

    def job_widgets(self):
        """Standart ilerleme çubuğu + günlük paneli."""
        bar, log = JobBar(), LogPanel()
        return bar, log

    def run_job(self, job, bar: JobBar, log: LogPanel, start_btn=None, on_done=None, quiet=False):
        if self.busy():
            return
        self.job = job
        if start_btn:
            start_btn.setEnabled(False)
        job.log.connect(log.append)
        if bar is not None:
            bar.start()
            job.log.connect(bar.note_log)       # çubuğun altında şu anki adım
            job.progress.connect(bar.set_value)
            bar._job = job  # iptal düğmesi hep o anki işi iptal eder (tek kalıcı bağlantı)
            if not getattr(bar, "_cancel_hooked", False):
                bar._cancel_hooked = True
                bar.cancel.connect(lambda b=bar: _cancel_current(b))

        def finished(ok, msg, out):
            if start_btn:
                start_btn.setEnabled(True)
            log.append(("✓ " if ok else "✕ ") + msg)
            if bar is not None:
                detail = ""
                if not ok and msg != t("job.cancelled"):         # hata: destek için kopyalanabilir ayrıntı
                    from ..jobs import error_report

                    box = getattr(log, "box", None)
                    detail = error_report(job, t(f"page.{self.pid}.title"), msg,
                                          box.toPlainText() if box is not None else "")
                bar.finish(ok, out, detail)
            title = t(f"page.{self.pid}.title")
            if ok:
                if not quiet:
                    notify(t("job.done_title", name=title), msg, "success", path=out or None)
                if out and settings.get("open_folder_after"):
                    reveal(out)
            elif msg == t("job.cancelled"):
                notify(msg, "", "info", sound=False)
            else:
                notify(t("job.fail_title", name=title), msg[:300], "error")
            self.job = None
            if on_done:
                on_done(ok, msg, out)

        job.done.connect(finished)
        job.finished.connect(job.deleteLater)
        log.append(t("job.started"))
        from ..tasks import center

        center.add(job, self.pid)       # Görevler paneli + görev çubuğu ilerlemesi
        if bar is not None:             # sonuç önizlemesi için işin kaynak dosyası
            src = getattr(job, "src", None)
            files = getattr(job, "files", None)
            bar.set_source(src or (files[0] if files and len(files) == 1 else ""))
            bar.pid = self.pid
        job.start()

    def need_ffmpeg(self) -> bool:
        return self.win.ensure_ffmpeg()

    def mode_switch(self, on_change):
        """OBS'teki gibi 'Klasik / Gelişmiş' mod seçici; seçim sayfa başına hatırlanır."""
        from ..widgets.basic import Segmented, label, tip

        seg = Segmented(["mode.classic", "mode.advanced"], index=int(settings.get(f"mode_{self.pid}") or 0))
        tip(seg.buttons[0], "mode.h.classic")
        tip(seg.buttons[1], "mode.h.advanced")

        def changed(i):
            settings.set(f"mode_{self.pid}", i)
            on_change(i)

        seg.changed.connect(changed)
        self.add(hbox(label("mode.title", "FieldLabel"), 22, seg, None))
        return seg

    @staticmethod
    def tracks_text(info: dict) -> str:
        a, s = len(info.get("audio_tracks") or []), len(info.get("sub_tracks") or [])
        if not a and not s:
            return ""
        return t("conv.tracks_kept", a=a, s=s)

    def output_row(self):
        """'Kayıt yeri: ...  [Değiştir]' satırı."""
        lb = QLabel()
        lb.setObjectName("Muted")

        def refresh(*_):
            try:
                lb.setText(t("out.location", path=str(output_dir())))
            except RuntimeError:
                pass

        i18n.bind(lb, lambda w: refresh())
        settings.changed.connect(lambda k: refresh() if k == "output_dir" else None)
        btn = button("out.change", "Ghost", "▤")

        def pick():
            d = QFileDialog.getExistingDirectory(self, t("out.change"), str(output_dir()))
            if d:
                settings.set("output_dir", d)

        btn.clicked.connect(pick)
        return hbox(lb, None, btn)

    def probe_async(self, path: str, callback):
        """ffprobe'u arayüzü dondurmadan çalıştırır; callback(path, info)."""
        from ..workers import ProbeJob

        if not hasattr(self, "_bg"):
            self._bg = set()
        job = ProbeJob(path)
        job.info.connect(callback)
        self._bg.add(job)
        job.finished.connect(lambda j=job: self._bg.discard(j))
        job.start()
