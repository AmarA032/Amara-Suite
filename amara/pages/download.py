from PySide6.QtWidgets import QApplication, QLineEdit

from ..i18n import i18n, t
from ..settings import settings
from ..widgets import demos
from ..widgets.basic import Card, Segmented, button, hbox, label, tip, toggle_row
from ..widgets.forms import Collapsible, FieldBox, grid, line, page, select, set_by_data
from ..workers import (DL_ABITRATES, DL_AUDIO, DL_CONTAINERS, DL_COOKIES, DL_DEFAULTS, DL_MAXFPS, DL_OUTFPS, DL_RATES,
                       DL_SUBS, DL_TEMPLATES, DL_VCODECS, DownloadJob)
from .base import Page

QUALITY_TEXT = ["dl.q.max", "4K", "1440p", "1080p", "720p", "480p", "MP3", "WAV"]


class DownloadPage(Page):
    def build(self):
        card = self.add(Card(spacing=18, margins=(26, 24, 26, 24)))
        self.demo = demos.make("download")          # boşken: bağlantı → ilerleme → video kartı
        self.url = QLineEdit()
        self.url.setClearButtonEnabled(True)
        self.url.setStyleSheet("font-size: 13pt; padding: 10px 2px;")
        i18n.bind(self.url, lambda w: w.setPlaceholderText(t("dl.placeholder")))
        tip(self.url, "dl.sites")
        self.url.returnPressed.connect(self.start)
        self.url.textChanged.connect(lambda s: self.demo.setVisible(not s.strip()))
        paste = button("dl.paste", "Ghost")
        paste.clicked.connect(self._paste)
        card.add(hbox(self.url, paste))
        card.add(hbox(None, self.demo, None))     # alanın altında: yapıştırınca alan yerinden oynamasın
        card.add(label("dl.quality", "FieldLabel"))
        self.quality = Segmented(texts=[t(QUALITY_TEXT[0])] + QUALITY_TEXT[1:], index=3)
        i18n.bind(self.quality.buttons[0], lambda w: w.setText(t("dl.q.max")))
        self.quality.changed.connect(lambda _: self._sync())
        card.add(self.quality)
        row, self.playlist = toggle_row("dl.playlist")
        h_row, self.h264 = toggle_row("dl.h264", bool(settings.get("dl_h264")))   # kurgu programları için H.264
        tip(h_row.itemAt(1).widget(), "dl.h.h264")
        self.h264.toggled.connect(lambda v: (settings.set("dl_h264", bool(v)), self._sync()))
        self._h_row = _w(h_row)
        card.add(hbox(_w(row), 28, self._h_row, None))
        card.add(self._advanced())

        self.btn = button("dl.start", "Primary")
        self.btn.clicked.connect(self.start)
        self.add(self.btn)
        self.bar, self.log = self.job_widgets()
        self.add(self.bar)
        self.add(self.log)
        self._sync()

    # ------------------------------------------------------------------ gelişmiş
    def _advanced(self):
        s = {**DL_DEFAULTS, **(settings.get("dl_adv") or {})}
        self.container = select(items=[(c.upper() if c != "webm" else "WebM", c) for c in DL_CONTAINERS])
        self.vcodec = select([f"dl.vc.{c}" for c in DL_VCODECS], data=DL_VCODECS)
        self.max_fps = select(["dl.fps.any", "≤ 60 fps", "≤ 30 fps"], data=DL_MAXFPS)
        self.out_fps = select(["conv.same"] + [f"{f} fps" for f in DL_OUTFPS[1:]], data=DL_OUTFPS)
        self.audio_fmt = select(["dl.a.same", "MP3", "M4A (AAC)", "OPUS", "FLAC", "WAV", "OGG (Vorbis)", "AAC", "ALAC"],
                                data=DL_AUDIO)
        self.abitrate = select(items=[(f"{b} kbps", b) for b in DL_ABITRATES])
        self.subs = select([f"dl.s.{x}" for x in DL_SUBS], data=DL_SUBS)
        self.sub_langs = line("dl.sub_langs_ph")
        self.start_t = line()
        self.end_t = line()
        for e in (self.start_t, self.end_t):
            e.setPlaceholderText("0:00")
            e.setMaximumWidth(140)
        self.rate = select(["dl.rate.none"] + [f"{r} MB/s" for r in DL_RATES[1:]], data=DL_RATES)
        self.template = select([f"dl.tpl.{k}" for k in DL_TEMPLATES], data=list(DL_TEMPLATES))
        self.cookies = select(["dl.ck.none", "Edge", "Firefox", "Chrome", "Brave", "Opera"], data=DL_COOKIES)
        auto_row, self.auto_subs = toggle_row("dl.auto_subs", s["auto_subs"])
        thumb_row, self.thumb = toggle_row("dl.thumb", s["thumb"])
        meta_row, self.meta = toggle_row("dl.meta", s["metadata"])
        chap_row, self.chap = toggle_row("dl.chapters", s["chapters"])
        sb_row, self.sponsor = toggle_row("dl.sponsor", s["sponsorblock"])
        tip(sb_row.itemAt(1).widget(), "dl.h.sponsor")
        for c, k in ((self.container, "container"), (self.vcodec, "vcodec"), (self.max_fps, "max_fps"),
                     (self.out_fps, "out_fps"), (self.audio_fmt, "audio_fmt"), (self.abitrate, "abitrate"),
                     (self.subs, "subs"), (self.rate, "ratelimit"), (self.template, "template"),
                     (self.cookies, "cookies")):
            set_by_data(c, s[k])
            c.currentIndexChanged.connect(self._store)
        self.sub_langs.setText(s["sub_langs"])
        self.start_t.setText(s["start"])
        self.end_t.setText(s["end"])
        for e in (self.sub_langs, self.start_t, self.end_t):
            e.textChanged.connect(self._store)
        for tg in (self.auto_subs, self.thumb, self.meta, self.chap, self.sponsor):
            tg.toggled.connect(self._store)
        self.f_video = [FieldBox("dl.container", self.container, "dl.h.container"),
                        FieldBox("dl.vcodec", self.vcodec, "dl.h.vcodec"),
                        FieldBox("dl.max_fps", self.max_fps, "dl.h.max_fps"),
                        FieldBox("dl.out_fps", self.out_fps, "dl.h.out_fps")]
        self.f_audio = [FieldBox("dl.audio_fmt", self.audio_fmt, "dl.h.audio_fmt"),
                        FieldBox("dl.abitrate", self.abitrate)]
        self.f_subs = FieldBox("dl.subs", self.subs)
        self.f_langs = FieldBox("dl.sub_langs", self.sub_langs, "dl.h.sub_langs")
        reset = button("dl.reset", "Ghost", "↺")
        reset.clicked.connect(self._reset)
        body = page(
            label("dl.sec.video", "Kicker"),
            grid(self.f_video),
            label("dl.sec.audio", "Kicker"),
            grid(self.f_audio),
            label("dl.sec.subs", "Kicker"),
            grid([self.f_subs, self.f_langs]), auto_row,
            label("dl.sec.extra", "Kicker"),
            hbox(_w(thumb_row), 24, _w(meta_row), 24, _w(chap_row), None), sb_row,
            grid([FieldBox("dl.range", _w(hbox(self.start_t, _dash(), self.end_t, None, spacing=10)),
                           "dl.h.range"),
                  FieldBox("dl.rate", self.rate),
                  FieldBox("dl.template", self.template),
                  FieldBox("dl.cookies", self.cookies, "dl.h.cookies")]),
            hbox(reset, None), spacing=16)
        self.subs.currentIndexChanged.connect(lambda _: self._sync())
        self.more = Collapsible("common.advanced", body, setting="dl_adv_open")
        return self.more

    def adv(self) -> dict:
        return dict(container=self.container.currentData(), vcodec=self.vcodec.currentData(),
                    max_fps=self.max_fps.currentData(), out_fps=self.out_fps.currentData(),
                    audio_fmt=self.audio_fmt.currentData(), abitrate=self.abitrate.currentData(),
                    subs=self.subs.currentData(), sub_langs=self.sub_langs.text().strip(),
                    auto_subs=self.auto_subs.isChecked(), thumb=self.thumb.isChecked(),
                    metadata=self.meta.isChecked(), chapters=self.chap.isChecked(),
                    sponsorblock=self.sponsor.isChecked(), start=self.start_t.text().strip(),
                    end=self.end_t.text().strip(), ratelimit=self.rate.currentData(),
                    template=self.template.currentData(), cookies=self.cookies.currentData())

    def _store(self, *_):
        settings.set("dl_adv", self.adv())
        self._sync()

    def _reset(self):
        settings.set("dl_adv", dict(DL_DEFAULTS))
        s = DL_DEFAULTS
        for c, k in ((self.container, "container"), (self.vcodec, "vcodec"), (self.max_fps, "max_fps"),
                     (self.out_fps, "out_fps"), (self.audio_fmt, "audio_fmt"), (self.abitrate, "abitrate"),
                     (self.subs, "subs"), (self.rate, "ratelimit"), (self.template, "template"),
                     (self.cookies, "cookies")):
            set_by_data(c, s[k])
        for e, k in ((self.sub_langs, "sub_langs"), (self.start_t, "start"), (self.end_t, "end")):
            e.setText(s[k])
        for tg, k in ((self.auto_subs, "auto_subs"), (self.thumb, "thumb"), (self.meta, "metadata"),
                      (self.chap, "chapters"), (self.sponsor, "sponsorblock")):
            tg.setChecked(s[k])

    def _sync(self):
        audio = DownloadJob.QUALITIES[max(0, self.quality.index())] in ("mp3", "wav")
        for f in self.f_video:
            f.setEnabled(not audio)
        self._h_row.setEnabled(not audio)            # MP3 / WAV: görüntü yok, çevrilecek bir şey yok
        for f in self.f_video[:2]:                   # H.264 açıkken kap ve kodek ondan gelir (MP4 / H.264)
            f.setEnabled(not audio and not self.h264.isChecked())
        for f in self.f_audio:
            f.setEnabled(audio)
        self.f_subs.setEnabled(not audio)
        self.f_langs.setEnabled(not audio and self.subs.currentData() != "off")

    # ------------------------------------------------------------------ çalıştır
    def on_show(self):
        if not self.url.text():
            clip = QApplication.clipboard().text().strip()
            if clip.startswith(("http://", "https://")) and len(clip) < 2000:
                self.url.setText(clip)

    def _paste(self):
        self.url.setText(QApplication.clipboard().text().strip())

    def start(self):
        url = self.url.text().strip()
        if not url:
            self.log.append(t("dl.need_url"))
            self.url.setFocus()
            from ..widgets.feel import shake

            shake(self.url)             # boş bağlantı: alan sarsılır, kenarı bir an kırmızı yanar
            return
        q = DownloadJob.QUALITIES[max(0, self.quality.index())]
        adv = {**self.adv(), "h264": self.h264.isChecked()}
        self.run_job(DownloadJob(url, q, self.playlist.isChecked(), adv), self.bar, self.log, self.btn)


def _dash():
    from PySide6.QtWidgets import QLabel

    lb = QLabel("—")
    lb.setObjectName("Muted")
    return lb


def _w(layout):
    from PySide6.QtWidgets import QWidget

    w = QWidget()
    w.setLayout(layout)
    return w
