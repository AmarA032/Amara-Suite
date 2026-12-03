"""Kes & Kırp: küçük bir kurgu masası.

Video tek bir şerit olarak gelir; S ile bölünür, parçalar Delete ile çıkarılır / geri getirilir,
sınırlar sürüklenir. Oynatırken çıkarılan yerler atlanır, böylece sonuç kaydetmeden izlenebilir.
"""
import time

from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtGui import QKeySequence, QPixmap, QShortcut
from PySide6.QtWidgets import QLabel, QLineEdit, QMenu, QPushButton, QSizePolicy, QSlider, QStackedWidget, QWidget

from .. import editing, fmt, icons
from ..ffmpeg import VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import (Card, DropZone, FileChip, Segmented, button, chevron, combo, field, flow, hbox, label,
                             tip, toggle_row)
from ..widgets.timeline import Timeline
from ..workers import CUT_DEFAULTS, CUT_FORMATS, CutJob, FilmstripJob, FrameGrabJob, WaveformJob
from .base import Page, media_info

METHODS = ["fast", "precise"]
QUALITIES = ["high", "balanced", "small"]
SILENCE = [("long", 1.0), ("normal", 0.6), ("tight", 0.3)]     # en kısa sessizlik (sn)


def _tc(s: float) -> str:
    """Saniyenin yüzde biri hassasiyetinde zaman kodu: 01:23.45"""
    s = max(0.0, s)
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    return (f"{int(h)}:" if h >= 1 else "") + f"{int(m):02d}:{sec:05.2f}"


def _tool(text="", tip_key="", width=0, icon="") -> QPushButton:
    b = QPushButton(text)
    if icon:
        icons.apply(b, icon, 16, "text")
    b.setObjectName("Tool")
    b.setCursor(Qt.CursorShape.PointingHandCursor)
    b.setFocusPolicy(Qt.FocusPolicy.NoFocus)        # kısayollar sayfada kalsın
    if width:
        b.setFixedWidth(width)
    if tip_key:
        tip(b, tip_key)
    return b


EDITOR_INSET = 36      # düzenleyici kartının yatay iç boşlukları (18 + 18)


def _speaker(lb: QLabel):
    """Ses düzeyi simgesi (temanın soluk renginde)."""
    lb.setPixmap(icons.pixmap("volume-2", 18, "muted"))


def _group(*items, spacing=6) -> QWidget:
    w = QWidget()
    w.setLayout(hbox(*items, spacing=spacing))
    return w


def _keys(*pairs) -> QWidget:
    """Kısayol satırı: tuş kapakları + kısa açıklama (ekranda yer kaplamadan öğretir)."""
    items = []
    for keys, key in pairs:
        w = QWidget()
        parts = []
        for k in keys.split(" "):
            cap = QLabel(k)
            cap.setObjectName("KeyCap")
            parts.append(cap)
        parts.append(label(key, "Hint"))
        w.setLayout(hbox(*parts, spacing=4))
        items.append(w)
    return flow(*items, hspace=18, vspace=6)


class CutPage(Page):
    max_width = 1100

    def build(self):
        from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
        from ..widgets.videoview import VideoView

        self.src = None
        self.dur = 0.0
        self.fps = 30.0
        self.rms = None
        self.undo_stack, self.redo_stack = [], []
        self.fallback = False
        self._grab_id = 0
        self._bg_jobs = set()
        self._skip_quiet_until = 0.0
        self._more_on = bool(settings.get("cut_more"))     # ince ayarlar açık mı (set_more yönetir)
        s = {**CUT_DEFAULTS, **(settings.get("cut") or {})}

        self.drop = DropZone("drop.video", VIDEO_EXTS, icon="✂")
        self.drop.files.connect(lambda f: self.load(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self.unload)
        self.add(self.chip)

        # ------------------------------------------------------------ önizleme + oynatma
        self.editor = self.add(Card(spacing=10))
        self.view = QStackedWidget()
        self.view.setMinimumHeight(320)
        self.video = VideoView()             # yerel pencere açmaz (Ufuk katmanı ve dosya bırakma bozulmasın)
        self.preview = QLabel()
        self.preview.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.preview.setStyleSheet("background:#000; border-radius:10px;")
        self.view.addWidget(self.video)
        self.view.addWidget(self.preview)
        self.editor.add(self.view)

        self.player = QMediaPlayer(self)
        self.audio = QAudioOutput(self)
        self.audio.setVolume(0.8)
        self.player.setAudioOutput(self.audio)
        self.player.setVideoSink(self.video.sink)
        self.player.positionChanged.connect(lambda ms: self._on_pos(ms / 1000))
        self.player.durationChanged.connect(lambda ms: self._on_dur(ms / 1000) if ms > 0 else None)
        self.player.errorOccurred.connect(self._on_error)
        self.player.playbackStateChanged.connect(lambda *_: self._play_text())

        b_prev = _tool("", "cut.h.prev_cut", 38, "chevrons-left")
        b_prev.clicked.connect(lambda: self.jump_cut(-1))
        b_back = _tool("", "cut.h.frame_back", 38, "chevron-left")
        b_back.clicked.connect(lambda: self.step(-1))
        self.play_btn = _tool(width=118)
        self.play_btn.clicked.connect(self.toggle_play)
        b_fwd = _tool("", "cut.h.frame_fwd", 38, "chevron-right")
        b_fwd.clicked.connect(lambda: self.step(1))
        b_next = _tool("", "cut.h.next_cut", 38, "chevrons-right")
        b_next.clicked.connect(lambda: self.jump_cut(1))
        self.time_lb = QLabel("00:00.00 / 00:00.00")
        self.time_lb.setObjectName("Muted")
        skip_row, self.skip = toggle_row("cut.skip_removed", True)
        tip(self.skip, "cut.h.skip_removed")
        self.vol = QSlider(Qt.Orientation.Horizontal)
        self.vol.setRange(0, 100)
        self.vol.setValue(80)
        self.vol.setFixedWidth(110)
        self.vol.valueChanged.connect(lambda v: self.audio.setVolume(v / 100))
        self.vol_icon = QLabel()
        _speaker(self.vol_icon)
        # dar pencerede / uzun çeviride satırların sağ grubu alta iner (sayfa yana taşmasın)
        skip_box = QWidget()
        skip_box.setLayout(skip_row)
        # sade görünüm: oynat + süre + ses. Kare kare / kesimler arası düğmeler ve ince ayarlar 'Daha fazla'da
        # (kısayolları her zaman çalışır).
        self._more = [b_prev, b_back, b_fwd, b_next, skip_box]
        self.editor.add(self.two_col(_group(b_prev, b_back, self.play_btn, b_fwd, b_next, 14, self.time_lb),
                                     _group(None, skip_box, 18, self.vol_icon, self.vol),
                                     stretch=(1, 0), spacing=12, inset=EDITOR_INSET))

        # ------------------------------------------------------------ zaman çizelgesi
        self.timeline = Timeline()
        self.timeline.seek.connect(self.seek)
        self.timeline.about_to_edit.connect(self._push)
        self.timeline.edited.connect(self._after_drag)
        self.timeline.selected.connect(lambda *_: self._refresh())
        self.editor.add(self.timeline)

        b_split = _tool("", "cut.h.split", 0, "scissors")
        i18n.bind(b_split, lambda w: w.setText("  " + t("cut.split")))
        b_split.clicked.connect(self.split)
        self.rm_btn = _tool("", "cut.h.remove")
        self.rm_btn.clicked.connect(self.toggle_selected)
        b_in = _tool("", "cut.h.trim_start", 0, "arrow-left-to-line")
        i18n.bind(b_in, lambda w: w.setText("  " + t("cut.trim_start")))
        b_in.clicked.connect(self.trim_start)
        b_out = _tool("", "cut.h.trim_end", 0, "arrow-right-to-line")
        i18n.bind(b_out, lambda w: w.setText("  " + t("cut.trim_end")))
        b_out.clicked.connect(self.trim_end)
        self.sil_btn = _tool("", "cut.h.silence", 0, "volume-x")
        i18n.bind(self.sil_btn, lambda w: w.setText("  " + t("cut.silence")))
        chevron(self.sil_btn)
        self.sil_btn.clicked.connect(self._silence_menu)
        b_undo = _tool("", "cut.undo", 38, "undo-2")
        b_undo.clicked.connect(self.undo)
        b_redo = _tool("", "cut.redo", 38, "redo-2")
        b_redo.clicked.connect(self.redo)
        b_zo = _tool("", "cut.h.zoom_out", 38, "zoom-out")
        b_zo.clicked.connect(lambda: self.timeline.zoom(0.66))
        b_zi = _tool("", "cut.h.zoom_in", 38, "zoom-in")
        b_zi.clicked.connect(lambda: self.timeline.zoom(1.5))
        b_fit = _tool("", "cut.h.fit", 38, "move-horizontal")
        b_fit.clicked.connect(self.timeline.fit)
        self._more += [self.sil_btn, b_zo, b_zi, b_fit]
        self.editor.add(self.two_col(flow(b_split, self.rm_btn, b_in, b_out, self.sil_btn, hspace=6, vspace=6),
                                     _group(None, b_undo, b_redo, 10, b_zo, b_zi, b_fit),
                                     stretch=(1, 0), spacing=12, inset=EDITOR_INSET))

        # seçili parça: tam zamanlar elle yazılabilir
        self.seg_lb = QLabel()
        self.seg_lb.setObjectName("FieldLabel")
        self.in_ed, self.out_ed = QLineEdit(), QLineEdit()
        for ed, which in ((self.in_ed, 0), (self.out_ed, 1)):
            ed.setFixedWidth(104)
            ed.setAlignment(Qt.AlignmentFlag.AlignCenter)
            ed.editingFinished.connect(lambda w=which: self._typed_time(w))
        tip(self.in_ed, "cut.h.typed")
        tip(self.out_ed, "cut.h.typed")
        self.len_lb = label("", "Muted")
        self.only_btn = _tool("", "cut.h.only")
        i18n.bind(self.only_btn, lambda w: w.setText(t("cut.only")))
        self.only_btn.clicked.connect(self.keep_only)
        dash = QLabel("–")
        dash.setObjectName("Muted")
        seg_l = _group(self.seg_lb, 12, self.in_ed, dash, self.out_ed, 10, self.len_lb, None)
        seg_r = _group(None, self.only_btn)
        self._more += [seg_l, seg_r]
        self.editor.add(self.two_col(seg_l, seg_r, stretch=(1, 0), spacing=12, inset=EDITOR_INSET))
        self.sum_lb = label("", "Hint", wrap=True)
        self.sum_lb.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Preferred)
        b_reset = button("cut.reset", "Ghost", "rotate-ccw")
        b_reset.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        b_reset.clicked.connect(self.reset)
        self.more_btn = QPushButton()
        self.more_btn.setObjectName("Ghost")
        self.more_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.more_btn.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.more_btn.clicked.connect(lambda: self.set_more(not self._more_on))
        self.editor.add(hbox(self.sum_lb, self.more_btn, b_reset))
        keys = _keys(("Space", "cut.k.play"), ("S", "cut.k.split"), ("Del", "cut.k.remove"),
                     ("I O", "cut.k.trim"), (", .", "cut.k.frame"), ("↑ ↓", "cut.k.cuts"),
                     ("Ctrl+Z", "cut.k.undo"), ("Ctrl", "cut.k.zoom"))
        self._more.append(keys)
        self.editor.add(keys)

        # ------------------------------------------------------------ dışa aktarma
        opts = self.add(Card(spacing=14, margins=(26, 20, 26, 20)))
        self._more.append(opts)
        self.method = Segmented([f"cut.m.{m}" for m in METHODS], index=METHODS.index(s["method"])
                                if s["method"] in METHODS else 0)
        self.method.changed.connect(lambda *_: self._sync_opts())
        self.method_hint = label("", "Hint", wrap=True)
        m_box = QWidget()
        m_box.setLayout(field("cut.method", self.method))
        opts.add(m_box)
        opts.add(self.method_hint)
        self.fmt = combo(items=[(f.upper(), f) for f in CUT_FORMATS])
        self.fmt.setCurrentIndex(CUT_FORMATS.index(s["fmt"]) if s["fmt"] in CUT_FORMATS else 0)
        self.fmt.setFixedWidth(130)
        self.quality = Segmented([f"cut.q.{q}" for q in QUALITIES],
                                 index=QUALITIES.index(s["quality"]) if s["quality"] in QUALITIES else 0)
        self.fmt_box, self.q_box = QWidget(), QWidget()
        self.fmt_box.setLayout(field("cut.format", self.fmt))
        self.q_box.setLayout(field("cut.quality", self.quality))
        self.enc_row = flow(self.fmt_box, self.q_box)
        opts.add(self.enc_row)
        boxes = []
        self.tg = {}
        for key in ("separate", "declick", "fade", "mute"):
            row, tg = toggle_row(f"cut.o.{key}", bool(s[key]))
            tip(tg, f"cut.h.{key}")
            self.tg[key] = tg
            box = QWidget()
            box.setLayout(row)
            boxes.append(box)
        self.tg_boxes = dict(zip(("separate", "declick", "fade", "mute"), boxes))
        opts.add(flow(*boxes, hspace=28))

        self.btn = button("cut.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

        self._grab_timer = QTimer(self)
        self._grab_timer.setSingleShot(True)
        self._grab_timer.setInterval(140)
        self._grab_timer.timeout.connect(self._grab_frame)

        ctx = Qt.ShortcutContext.WidgetWithChildrenShortcut
        for key, fn in (("Space", self.toggle_play), ("S", self.split), ("Delete", self.toggle_selected),
                        ("Backspace", self.toggle_selected), ("I", self.trim_start), ("O", self.trim_end),
                        ("Ctrl+Z", self.undo), ("Ctrl+Y", self.redo), ("Ctrl+Shift+Z", self.redo),
                        ("Left", lambda: self.nudge(-1)), ("Right", lambda: self.nudge(1)),
                        ("Shift+Left", lambda: self.nudge(-5)), ("Shift+Right", lambda: self.nudge(5)),
                        (",", lambda: self.step(-1)), (".", lambda: self.step(1)),
                        ("Up", lambda: self.jump_cut(-1)), ("Down", lambda: self.jump_cut(1)),
                        ("Home", lambda: self.seek(0)), ("End", lambda: self.seek(self.dur)),
                        ("+", lambda: self.timeline.zoom(1.5)), ("=", lambda: self.timeline.zoom(1.5)),
                        ("-", lambda: self.timeline.zoom(0.66))):
            QShortcut(QKeySequence(key), self, activated=fn, context=ctx)
        i18n.bind(self, lambda w: (w._play_text(), w._refresh(), w._sync_opts(), w.set_more(w._more_on)))
        self.editor.hide()
        self.set_more(bool(settings.get("cut_more")))

    def set_more(self, on: bool):
        """İnce ayarları (kare kare, sessizlik, yakınlaştırma, tam zaman, kısayollar, dışa aktarma) göster / gizle."""
        self._more_on = bool(on)
        for w in self._more:
            w.setVisible(self._more_on)
        self.more_btn.setText(t("cut.less" if self._more_on else "cut.more"))
        icons.apply(self.more_btn, "chevron-down", 14, "muted")
        if bool(settings.get("cut_more")) != self._more_on:
            settings.set("cut_more", self._more_on)
        if self._more_on:
            self._sync_opts()

    # ------------------------------------------------------------------ dosya
    def load(self, path):
        self.unload()
        self.src = path
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self.fallback = False
        self.view.setCurrentWidget(self.video)
        self.player.setSource(QUrl.fromLocalFile(path))
        self.editor.show()
        self.probe_async(path, self._on_probe)
        if self.need_ffmpeg():
            strip = FilmstripJob(path, count=48)
            strip.ready.connect(lambda frames, d, p=path: self.timeline.set_strip(frames) if p == self.src else None)
            self._run_bg(strip)
            try:
                import numpy  # noqa: F401  (dalga formu ve sessizlik bulma için)
                wave = WaveformJob(path)
                wave.ready.connect(lambda pk, rms, p=path: self._on_wave(p, pk, rms))
                self._run_bg(wave)
            except ImportError:
                pass
        self.setFocus()

    def _run_bg(self, job):
        self._bg_jobs.add(job)
        job.finished.connect(lambda j=job: self._bg_jobs.discard(j))
        job.start()

    def _on_wave(self, path, peaks, rms):
        if path == self.src:
            self.rms = rms
            self.timeline.set_peaks(peaks)

    def _on_probe(self, path, info):
        if path != self.src:
            return
        self.chip.set_file(path, media_info(info))
        self.fps = info.get("fps") or 30.0
        if info["duration"] and not self.dur:
            self._on_dur(info["duration"])

    def unload(self):
        for j in list(self._bg_jobs):
            j.cancel()
        self.player.stop()
        self.player.setSource(QUrl())
        self.video.clear()
        self.src, self.dur, self.rms = None, 0.0, None
        self.undo_stack, self.redo_stack = [], []
        self.timeline.clear()
        self.editor.hide()
        self._refresh()

    # ------------------------------------------------------------------ oynatıcı
    def _on_dur(self, d):
        self.dur = d
        self.timeline.set_duration(d)
        self.timeline.sel = 0
        self._time_text(0)
        self._refresh()

    def _on_pos(self, s):
        self.timeline.set_position(s)
        self._time_text(s)
        if self.playing() and self.skip.isChecked() and time.monotonic() > self._skip_quiet_until:
            segs = self.timeline.segs
            i = editing.seg_at(segs, s)
            if 0 <= i < len(segs) and not segs[i][2]:      # çıkarılan parçaya girdi: sonrakine atla
                nxt = next((a for a, b, k in segs[i + 1:] if k), None)
                self._skip_quiet_until = time.monotonic() + 0.35
                if nxt is None:
                    self.player.pause()
                else:
                    self.player.setPosition(int(nxt * 1000) + 1)

    def _time_text(self, s):
        self.time_lb.setText(f"{_tc(s)} / {_tc(self.dur)}")

    def _on_error(self, *_):
        if not self.src or self.fallback:
            return
        self.fallback = True
        self.view.setCurrentWidget(self.preview)
        self.log.append(t("cut.fallback"))
        self._grab_timer.start()
        self._play_text()

    def playing(self) -> bool:
        from PySide6.QtMultimedia import QMediaPlayer

        return self.player.playbackState() == QMediaPlayer.PlaybackState.PlayingState

    def _play_text(self):
        playing = self.playing()
        icons.apply(self.play_btn, "pause" if playing else "play", 16, "text")
        self.play_btn.setText("  " + (t("cut.pause") if playing else t("cut.play")))
        self.play_btn.setEnabled(not self.fallback)

    def toggle_play(self):
        if not self.src or self.fallback:
            return
        if self.playing():
            self.player.pause()
        else:
            self.player.play()

    def current(self) -> float:
        return self.timeline.pos

    def seek(self, s):
        s = max(0.0, min(self.dur or s, s))
        self._skip_quiet_until = time.monotonic() + 0.35    # elle gidilen yer çıkarılmış olsa da bir an gösterilsin
        if self.fallback:
            self.timeline.set_position(s)
            self._time_text(s)
            self._grab_timer.start()
        else:
            self.timeline.set_position(s)
            self.player.setPosition(int(s * 1000))

    def nudge(self, sec):
        self.seek(self.current() + sec)

    def step(self, frames):
        if self.playing():
            self.player.pause()
        self.seek(self.current() + frames / max(1.0, self.fps))

    def jump_cut(self, direction):
        pts = editing.edges(self.timeline.segs)
        cur = self.current()
        if direction < 0:
            cand = [p for p in pts if p < cur - 0.02]
            target = cand[-1] if cand else 0.0
        else:
            cand = [p for p in pts if p > cur + 0.02]
            target = cand[0] if cand else self.dur
        self.seek(target)

    def _grab_frame(self):
        if not self.src:
            return
        self._grab_id += 1
        job = FrameGrabJob(self._grab_id, self.src, self.current())
        job.frame.connect(self._show_frame)
        self._run_bg(job)

    def _show_frame(self, req_id, path):
        if req_id != self._grab_id:
            return
        pm = QPixmap(path)
        if not pm.isNull():
            self.preview.setPixmap(pm.scaled(self.preview.size(), Qt.AspectRatioMode.KeepAspectRatio,
                                             Qt.TransformationMode.SmoothTransformation))

    # ------------------------------------------------------------------ düzenleme
    def _segs(self):
        return self.timeline.segs

    def _apply(self, segs, sel=None):
        """Yeni parça listesini geri alınabilir şekilde uygular."""
        if segs == self._segs():
            return
        self._push()
        self.timeline.set_segments(segs, sel)
        self._refresh()

    def _push(self):
        self.undo_stack.append((editing.copy(self._segs()), self.timeline.sel))
        del self.undo_stack[:-200]
        self.redo_stack.clear()

    def _after_drag(self):
        if self.undo_stack and self.undo_stack[-1][0] == self._segs():
            self.undo_stack.pop()       # tutamaca tıklandı ama oynatılmadı
        self._refresh()

    def split(self):
        if not self.dur:
            return
        segs, i = editing.split(self._segs(), self.current())
        if i < 0:
            return
        self._apply(segs, i)

    def toggle_selected(self):
        i = self.timeline.sel
        segs = editing.copy(self._segs())
        if not 0 <= i < len(segs):
            return
        segs[i][2] = not segs[i][2]
        if not any(k for _, _, k in segs):
            self.log.append(t("cut.need_one"))
            return
        self._apply(segs, i)

    def keep_only(self):
        i = self.timeline.sel
        if 0 <= i < len(self._segs()):
            self._apply(editing.only(self._segs(), i), i)

    def trim_start(self):
        if self.dur and self.current() > editing.MIN_SEG:
            segs = editing.trim_start(self._segs(), self.current())
            self._apply(segs, editing.seg_at(segs, self.current()))

    def trim_end(self):
        if self.dur and self.current() < self.dur - editing.MIN_SEG:
            segs = editing.trim_end(self._segs(), self.current())
            self._apply(segs, max(0, editing.seg_at(segs, self.current()) - 1))

    def reset(self):
        if self.dur:
            self._apply([[0.0, self.dur, True]], 0)

    def undo(self):
        if self.undo_stack:
            self.redo_stack.append((editing.copy(self._segs()), self.timeline.sel))
            segs, sel = self.undo_stack.pop()
            self.timeline.set_segments(segs, sel)
            self._refresh()

    def redo(self):
        if self.redo_stack:
            self.undo_stack.append((editing.copy(self._segs()), self.timeline.sel))
            segs, sel = self.redo_stack.pop()
            self.timeline.set_segments(segs, sel)
            self._refresh()

    def _typed_time(self, which):
        """Seçili parçanın başlangıç/bitişi elle yazıldı: komşu sınırı oraya taşı."""
        i = self.timeline.sel
        segs = editing.copy(self._segs())
        if not 0 <= i < len(segs):
            return
        ed = self.in_ed if which == 0 else self.out_ed
        v = fmt.parse_time(ed.text())
        if v is None:
            self._refresh()
            return
        if which == 0 and i > 0:
            v = max(segs[i - 1][0] + editing.MIN_SEG, min(segs[i][1] - editing.MIN_SEG, v))
            segs[i - 1][1] = segs[i][0] = v
        elif which == 1 and i < len(segs) - 1:
            v = max(segs[i][0] + editing.MIN_SEG, min(segs[i + 1][1] - editing.MIN_SEG, v))
            segs[i][1] = segs[i + 1][0] = v
        self._apply(segs, i)
        self._refresh()

    def _silence_menu(self):
        if not self.dur:
            return
        if self.rms is None:
            self.log.append(t("cut.wave_wait"))
            return
        m = QMenu(self)
        for key, min_len in SILENCE:
            m.addAction(t(f"cut.sil.{key}"), lambda ml=min_len: self.remove_silence(ml))
        m.exec(self.sil_btn.mapToGlobal(self.sil_btn.rect().bottomLeft()))

    def remove_silence(self, min_len):
        found, thr = editing.find_silences(self.rms, WaveformJob.RATE, min_len=min_len)
        found = [(a, min(b, self.dur)) for a, b in found if a < self.dur]
        if not found:
            self.log.append(t("cut.sil.none"))
            return
        segs = self._segs()
        for a, b in found:
            segs = editing.set_range(segs, a, b, False)
        if not editing.kept(segs):
            self.log.append(t("cut.need_one"))
            return
        self._apply(segs)
        total = sum(b - a for a, b in found)
        self.log.append(t("cut.sil.done", n=len(found), dur=fmt.clock(total, ms=True), db=f"{thr:.0f}"))

    # ------------------------------------------------------------------ görünüm
    def _refresh(self):
        segs = self._segs()
        has = bool(segs) and self.dur > 0
        i = self.timeline.sel
        sel_ok = has and 0 <= i < len(segs)
        for w in (self.in_ed, self.out_ed, self.only_btn, self.rm_btn):
            w.setEnabled(sel_ok)
        if sel_ok:
            a, b, keep = segs[i]
            self.seg_lb.setText(t("cut.segment", i=i + 1, n=len(segs)))
            self.in_ed.setText(_tc(a))
            self.out_ed.setText(_tc(b))
            self.in_ed.setReadOnly(i == 0)
            self.out_ed.setReadOnly(i == len(segs) - 1)
            state = t("cut.state.keep") if keep else t("cut.state.removed")
            self.len_lb.setText(f"{fmt.clock(b - a, ms=True)} · {state}")
            icons.apply(self.rm_btn, "ban" if keep else "rotate-ccw", 16, "text")
            self.rm_btn.setText("  " + (t("cut.remove") if keep else t("cut.restore")))
        else:
            self.seg_lb.setText("")
            self.len_lb.setText("")
            icons.apply(self.rm_btn, "ban", 16, "text")
            self.rm_btn.setText("  " + t("cut.remove"))
        if has:
            kept = editing.kept(segs)
            out = sum(b - a for a, b in kept)
            removed = self.dur - out
            self.sum_lb.setText(t("cut.summary", out=fmt.clock(out, ms=True), n=len(kept),
                                  cut=fmt.clock(removed, ms=True)) if removed > 0.01 else t("cut.summary_none"))
        else:
            self.sum_lb.setText("")

    def _sync_opts(self):
        precise = self.method.index() == 1
        self.enc_row.setVisible(precise)
        self.tg_boxes["declick"].setVisible(precise)
        self.tg_boxes["fade"].setVisible(precise)
        self.method_hint.setText(t("cut.mh.precise") if precise else t("cut.mh.fast"))

    def options(self) -> dict:
        return dict(method=METHODS[max(0, self.method.index())], fmt=CUT_FORMATS[self.fmt.currentIndex()],
                    quality=QUALITIES[max(0, self.quality.index())],
                    **{k: tg.isChecked() for k, tg in self.tg.items()})

    # ------------------------------------------------------------------ çalıştır
    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        keep = editing.kept(self._segs())
        if not keep:
            self.log.append(t("cut.no_regions"))
            return
        if len(keep) == 1 and keep[0][0] < 0.01 and keep[0][1] > self.dur - 0.01:
            self.log.append(t("cut.nothing_cut"))
            return
        if not self.need_ffmpeg():
            return
        self.player.pause()
        o = self.options()
        settings.set("cut", o)
        self.run_job(CutJob(self.src, keep, o), self.bar, self.log, self.btn)

    def showEvent(self, e):
        super().showEvent(e)
        self._sync_opts()

    def restyle(self):          # tema değişince hoparlör simgesi yeni renkle
        _speaker(self.vol_icon)

    def hideEvent(self, e):
        self.player.pause()
        super().hideEvent(e)

    def shutdown(self):
        super().shutdown()
        for j in list(self._bg_jobs):
            j.cancel()
        self.player.stop()
        self.player.setSource(QUrl())
