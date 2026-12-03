"""Hız & Döngü: videoyu ya da sesi hızlandır / yavaşlat, tersten oynat, bumerang yap, tekrarlat.
Seçimler hatırlanır; dosya seçiliyken altta sonucun süresi yazar (ör. 00:34 → 00:17)."""
from .. import fmt
from ..ffmpeg import AUDIO_EXTS, VIDEO_EXTS
from ..i18n import i18n, t
from ..settings import settings
from ..widgets.basic import Card, DropZone, FileChip, Segmented, button, label, toggle_row
from ..workers import SpeedJob
from .base import Page, media_info

SPEEDS = (0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0, 4.0)
LOOPS = (1, 2, 3, 5, 10)
DIRS = SpeedJob.DIRECTIONS
DEFAULTS = dict(speed=2.0, direction="forward", loops=1, keep_pitch=True, mute=False)


def _near(values, v, default):
    try:
        return min(range(len(values)), key=lambda i: abs(values[i] - float(v)))
    except (TypeError, ValueError):
        return default


class SpeedPage(Page):
    def build(self):
        self.src = None
        self.info = {}
        s = {**DEFAULTS, **(settings.get("speed") or {})}
        self.drop = DropZone("speed.drop", VIDEO_EXTS | AUDIO_EXTS, icon="fast-forward")
        self.drop.files.connect(lambda f: self.set_file(f[0]))
        self.add(self.drop)
        self.chip = FileChip()
        self.chip.cleared.connect(self._cleared)
        self.add(self.chip)

        card = self.add(Card(spacing=12, margins=(26, 22, 26, 24)))
        card.add(label("speed.speed", "FieldLabel"))
        self.speed = Segmented(texts=[f"{v:g}×" for v in SPEEDS], index=_near(SPEEDS, s["speed"], 6))
        card.add(self.speed)
        card.add(label("speed.direction", "FieldLabel"))
        self.direction = Segmented([f"speed.dir.{d}" for d in DIRS],
                                   index=DIRS.index(s["direction"]) if s["direction"] in DIRS else 0)
        card.add(self.direction)
        card.add(label("speed.loops", "FieldLabel"))
        self.loops = Segmented(texts=[str(n) for n in LOOPS], index=_near(LOOPS, s["loops"], 0))
        card.add(self.loops)
        row, self.keep_pitch = toggle_row("speed.keep_pitch", bool(s["keep_pitch"]))
        card.add(row)
        self.mute_box = card.add(_row_widget(*toggle_row("speed.mute", bool(s["mute"]))))
        self.mute = self.mute_box.toggle
        self.summary = label("", "Hint", wrap=True)
        card.add(self.summary)

        self.btn = button("speed.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)

        for seg in (self.speed, self.direction, self.loops):
            seg.changed.connect(lambda _: self._changed())
        for tg in (self.keep_pitch, self.mute):
            tg.toggled.connect(lambda _: self._changed())
        i18n.bind(self, lambda w: w._sync())

    # ------------------------------------------------------------------ ayarlar
    def options(self) -> dict:
        return dict(speed=SPEEDS[max(0, self.speed.index())], direction=DIRS[max(0, self.direction.index())],
                    loops=LOOPS[max(0, self.loops.index())], keep_pitch=self.keep_pitch.isChecked(),
                    mute=self.mute.isChecked())

    def _changed(self):
        settings.set("speed", self.options())
        self._sync()

    def _sync(self):
        o = self.options()
        is_video = bool(self.info.get("has_video"))
        self.mute_box.setVisible(is_video or not self.src)          # ses dosyasının sesi kaldırılmaz
        dur = float(self.info.get("duration") or 0)
        if self.src and dur:
            parts = 2 if o["direction"] == "boomerang" else 1
            out = dur * parts * o["loops"] / o["speed"]
            self.summary.setText(t("speed.summary", a=fmt.clock(dur), b=fmt.clock(out)))
            self.summary.show()
        else:
            self.summary.hide()

    # ------------------------------------------------------------------ dosya
    def set_file(self, path):
        self.src = path
        self.info = {}
        self.chip.set_file(path, t("common.reading"))
        self.log.append(t("files.loaded", name=path))
        self._sync()
        self.probe_async(path, self._probed)

    def _probed(self, p, info):
        if p != self.src:
            return
        self.info = info
        self.chip.set_file(p, media_info(info))
        self._sync()

    def _cleared(self):
        self.src = None
        self.info = {}
        self._sync()

    def start(self):
        if not self.src:
            self.log.append(t("files.need"))
            return
        o = self.options()
        if SpeedJob.changes_nothing(o["speed"], o["direction"], o["loops"], o["mute"],
                                    bool(self.info.get("has_audio")) and bool(self.info.get("has_video"))):
            self.log.append(t("speed.nothing"))
            from ..widgets import feel

            feel.shake(self.btn)
            return
        if not self.need_ffmpeg():
            return
        self.run_job(SpeedJob(self.src, **o), self.bar, self.log, self.btn)


def _row_widget(lay, toggle):
    """Anahtar satırını gizlenebilir bir widget'a sarar (ses dosyasında 'Sesi kaldır' görünmesin)."""
    from PySide6.QtWidgets import QWidget

    w = QWidget()
    lay.setContentsMargins(0, 0, 0, 0)
    w.setLayout(lay)
    w.toggle = toggle
    return w
