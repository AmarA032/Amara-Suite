import shutil
import sys
from pathlib import Path

from PySide6.QtCore import Qt, QUrl
from PySide6.QtGui import QDesktopServices, QFontDatabase
from PySide6.QtWidgets import QFileDialog, QGridLayout, QLabel, QSlider, QWidget

from .. import APP_NAME, VERSION, config, sounds, theme
from ..widgets import dialogs
from .. import fonts as font_mod
from ..ffmpeg import FFMPEG_COMPAT_URL, FFMPEG_ZIP_URL, encoders_known, find_ffmpeg, nvenc_driver_issue
from ..i18n import LANGUAGES, i18n, t
from ..paths import data_dir, desktop_dir, output_dir, resource, reveal
from ..settings import settings
from ..widgets.basic import (Card, JobBar, LogPanel, Segmented, button, combo, field, flow, hbox, label, soft_path,
                             tip, toggle_row)
from ..widgets.forms import ValueSlider
from ..workers import EncoderProbeJob, FfmpegInstallJob
from .base import Page

FONTS = ["Montserrat", "Segoe UI", "Segoe UI Variable Display", "Bahnschrift", "Calibri",
         "Cascadia Code", "Consolas", "Arial", "Verdana", "Tahoma", "Trebuchet MS"]
SIZES = [9, 10, 11, 12]


class SettingsPage(Page):
    def build(self):
        # ---------------------------------------------------------- Açık kaynak & destek
        oss = self.add(Card())
        oss.add(label("oss.section", "Section"))
        oss.add(label("oss.status", "", wrap=True))
        oss.add(label("oss.support_text", "Muted", wrap=True))
        donate = button("oss.donate", "", "heart")
        donate.clicked.connect(lambda: self._open_url(config.DONATE_URL))
        donate.setVisible(bool(config.DONATE_URL))
        gh = button("oss.github", "Ghost", "external-link")
        gh.clicked.connect(lambda: self._open_url(config.REPO_URL))
        gh.setVisible(bool(config.REPO_URL))
        oss.add(flow(donate, gh, hspace=10, vspace=8))

        # ---------------------------------------------------------- görünüm
        look = self.add(Card())
        look.add(label("set.look", "Section"))
        grid = QGridLayout()
        grid.setHorizontalSpacing(14)
        self.lang = combo(items=[(name, code) for code, name in LANGUAGES])
        cur = settings.get("language") or i18n.lang
        self.lang.setCurrentIndex(max(0, [c for c, _ in LANGUAGES].index(cur) if cur in dict(LANGUAGES) else 0))
        self.lang.currentIndexChanged.connect(lambda *_: settings.set("language", self.lang.currentData()))
        self.theme = combo([f"theme.{k}" for k in theme.THEME_ORDER])
        tid = settings.get("theme")
        self.theme.setCurrentIndex(theme.THEME_ORDER.index(tid) if tid in theme.THEMES else 0)
        self.theme.currentIndexChanged.connect(lambda i: settings.set("theme", theme.THEME_ORDER[i]))
        fams = set(QFontDatabase.families())
        fonts = [f for f in FONTS if f in fams] or ["Segoe UI"]
        cur_font = settings.get("body_font") or ""
        if cur_font and cur_font not in fonts:
            fonts.insert(0, cur_font)
        self.font = combo(items=[("", "")] + [(f, f) for f in fonts])
        i18n.bind(self.font, lambda w: w.setItemText(0, t("set.font_auto", name=font_mod.label())))
        self.font.setCurrentIndex(fonts.index(cur_font) + 1 if cur_font in fonts else 0)
        self.font.currentIndexChanged.connect(lambda *_: settings.set("body_font", self.font.currentData()))
        self.size = Segmented(["set.size.s", "set.size.m", "set.size.l", "set.size.xl"],
                              index=SIZES.index(settings.get("font_size")) if settings.get("font_size") in SIZES else 1)
        self.size.changed.connect(lambda i: settings.set("font_size", SIZES[i]))
        # arka plan efekti: tek seçim; 'Yok' tamamen kapatır (kenar çubuğundaki ❀ düğmesiyle aynı anahtar)
        self._fx_values = ["none", "stars", "sakura", "autumn", "snow", "hearts", "network"]
        self.pstyle = combo([f"set.ps.{v}" for v in self._fx_values])
        tip(self.pstyle, "set.h.bg_effect")
        self._sync_fx()
        self.pstyle.currentIndexChanged.connect(self._fx_chosen)
        # açılışta: ana ekran (varsayılan) ya da son kullanılan araç
        self.start_sel = combo(["set.sp.home", "set.sp.last"])
        for i, v in enumerate(("home", "last")):
            self.start_sel.setItemData(i, v)
        self.start_sel.setCurrentIndex(1 if settings.get("start_page") == "last" else 0)
        self.start_sel.currentIndexChanged.connect(lambda *_: settings.set("start_page", self.start_sel.currentData()))
        # akıcılık: efektlerin kare hızı (Ultra performans / Dengeli 30 / Kalite 60 / Doğal 90)
        from .. import frames

        self.smooth = combo([f"set.sm.{v}" for v in frames.LEVELS])
        tip(self.smooth, "set.h.smooth")
        self.smooth.setCurrentIndex(frames.LEVELS.index(frames.level()))
        self.smooth.currentIndexChanged.connect(lambda i: settings.set("smoothness", frames.LEVELS[i]))
        for i, (k, w) in enumerate((("set.language", self.lang), ("set.theme", self.theme),
                                    ("set.font", self.font), ("set.font_size", self.size),
                                    ("set.bg_effect", self.pstyle), ("set.start_page", self.start_sel),
                                    ("set.smooth", self.smooth))):
            box = QWidget()
            box.setLayout(field(k, w))
            grid.addWidget(box, i // 2, i % 2)
        grid.setColumnStretch(0, 1)
        grid.setColumnStretch(1, 1)
        look.add(grid)
        # UwU modu: tek anahtarla pembe tema + kalpler + tıklayınca Nyan~ (kapatınca eski hâline döner)
        row, self.uwu = toggle_row("set.uwu", bool(settings.get("uwu")))
        tip(self.uwu, "set.h.uwu")

        def uwu_toggled(on):
            from ..widgets.uwu import set_mode

            set_mode(on)

        self.uwu.toggled.connect(uwu_toggled)
        look.add(row)
        # Ufuk modu: temadan bağımsız; derin siyah zemin + altta dönen ışıklı küre, kutularda da aynı ışık
        row, self.ufuk = toggle_row("set.ufuk", bool(settings.get("ufuk")))
        tip(self.ufuk, "set.h.ufuk")
        self.ufuk.toggled.connect(lambda v: settings.set("ufuk", v))
        look.add(row)
        from ..widgets.ufuk import SHAPES

        self.ufuk_shape = combo([f"set.us.{v}" for v in SHAPES])
        cur = settings.get("ufuk_shape") or "sphere"
        self.ufuk_shape.setCurrentIndex(SHAPES.index(cur) if cur in SHAPES else 0)
        self.ufuk_shape.currentIndexChanged.connect(lambda i: settings.set("ufuk_shape", SHAPES[i]))
        look.add(hbox(label("set.ufuk_shape", "FieldLabel"), self.ufuk_shape, None))
        row, self.glass_box = toggle_row("set.glass_box", bool(settings.get("glass_box")))
        tip(self.glass_box, "set.h.glass_box")
        self.glass_box.toggled.connect(lambda v: settings.set("glass_box", v))
        look.add(row)
        row, self.calm = toggle_row("set.calm", bool(settings.get("calm")))
        tip(self.calm, "set.h.calm")
        self.calm.toggled.connect(lambda v: settings.set("calm", v))
        look.add(row)
        # Ufuk açıkken arayüz Ufuk'un siyah-beyaz paletiyle: tema seçimi o sırada etkisiz, pasif görünsün
        self.ufuk_shape.setEnabled(self.ufuk.isChecked())
        self.theme.setEnabled(not self.ufuk.isChecked())
        self.ufuk.toggled.connect(self.ufuk_shape.setEnabled)
        self.ufuk.toggled.connect(lambda v: self.theme.setEnabled(not v))
        row, self.native_frame = toggle_row("set.native_frame", bool(settings.get("native_frame")))
        tip(self.native_frame, "set.h.native_frame")
        self.native_frame.toggled.connect(lambda v: settings.set("native_frame", v))
        look.add(row)
        row, self.glass = toggle_row("set.glass", bool(settings.get("glass")))
        self.glass.toggled.connect(lambda v: settings.set("glass", v))
        look.add(row)
        row, self.anim = toggle_row("set.animations", bool(settings.get("animations")))
        self.anim.toggled.connect(lambda v: settings.set("animations", v))
        look.add(row)
        # morph sayfa geçişi (widgets/morph.py): başlık harfleri ve kutular yeni sayfaya dönüşür; süresi ayarlanır
        from ..widgets import morph as _morph

        def _decimal(x):                    # 0,65 sn (Türkçe, Almanca...) / 0.65 s
            txt = f"{x:.2f}"
            return txt.replace(".", ",") if i18n.lang in ("tr", "de", "es", "fr", "ru") else txt

        row, self.morph = toggle_row("set.morph", bool(settings.get("morph")))
        tip(self.morph, "set.h.morph")
        self.morph.toggled.connect(lambda v: settings.set("morph", v))
        look.add(row)
        self.morph_ms = ValueSlider(_morph.MIN_MS, _morph.MAX_MS,
                                    int(settings.get("morph_ms") or _morph.DEFAULT_MS),
                                    fmt=lambda v: t("set.morph_val", s=_decimal(v / 1000)), width=58)
        self.morph_ms.slider.setSingleStep(50)
        self.morph_ms.slider.setPageStep(100)
        self.morph_ms.valueChanged.connect(lambda v: settings.set("morph_ms", v))
        look.add(hbox(label("set.morph_speed", "FieldLabel"), self.morph_ms))

        def morph_enabled(*_):
            on = self.anim.isChecked()
            self.morph.setEnabled(on)
            self.morph_ms.setEnabled(on and self.morph.isChecked())
        self.anim.toggled.connect(morph_enabled)
        self.morph.toggled.connect(morph_enabled)
        morph_enabled()
        row, self.live = toggle_row("set.live_bg", bool(settings.get("live_bg")))
        self.live.toggled.connect(lambda v: settings.set("live_bg", v))
        look.add(row)
        row, self.viz = toggle_row("set.visualizer", bool(settings.get("visualizer")))
        tip(self.viz, "set.h.visualizer")
        self.viz.toggled.connect(lambda v: settings.set("visualizer", v))
        look.add(row)
        # hassasiyet: çubuklar sese ne kadar tepki versin (%50 varsayılan); görselleştirici kapalıyken pasif
        self.viz_sens = ValueSlider(0, 100, int(settings.get("viz_sensitivity") or 0), fmt=lambda v: f"{v}%", width=46)
        tip(self.viz_sens, "set.h.viz_sens")
        self.viz_sens.valueChanged.connect(lambda v: settings.set("viz_sensitivity", v))
        self.viz_sens.setEnabled(self.viz.isChecked())
        self.viz.toggled.connect(self.viz_sens.setEnabled)
        look.add(hbox(label("set.viz_sens", "FieldLabel"), self.viz_sens))

        # ---------------------------------------------------------- ses / bildirim
        snd = self.add(Card())
        snd.add(label("set.sound", "Section"))
        row, self.ui_snd = toggle_row("set.ui_sounds", bool(settings.get("ui_sounds")))
        self.ui_snd.toggled.connect(lambda v: settings.set("ui_sounds", v))
        snd.add(row)
        # ses tarzı: Yeni (2.1 sinematik) / Klasik (2.0'daki kısa tıklar); seçince menü sesini çalıp duyurur
        self.snd_style = Segmented(["set.snd.new", "set.snd.classic"],
                                   index=1 if settings.get("sound_style") == "classic" else 0)
        tip(self.snd_style, "set.h.snd_style")

        def snd_style(i):
            settings.set("sound_style", ("new", "classic")[i])
            sounds.play("nav")

        self.snd_style.changed.connect(snd_style)
        self.snd_style.setEnabled(self.ui_snd.isChecked())
        self.ui_snd.toggled.connect(self.snd_style.setEnabled)
        snd.add(hbox(label("set.snd_style", "FieldLabel"), self.snd_style, None))
        self.vol = QSlider(Qt.Orientation.Horizontal)
        self.vol.setRange(0, 100)
        self.vol.setValue(int(settings.get("ui_volume") or 0))
        self.vol_lb = QLabel(f"{self.vol.value()}%")
        self.vol_lb.setFixedWidth(46)
        self.vol.valueChanged.connect(lambda v: (self.vol_lb.setText(f"{v}%"), settings.set("ui_volume", v)))
        self.vol.sliderReleased.connect(lambda: sounds.play("pop"))
        snd.add(hbox(label("set.volume", "FieldLabel"), self.vol, self.vol_lb))
        row, self.sysn = toggle_row("set.system_notify", bool(settings.get("system_notify")))
        self.sysn.toggled.connect(lambda v: settings.set("system_notify", v))
        snd.add(row)

        # ---------------------------------------------------------- arka planda çalışma (tepsi)
        bg = self.add(Card())
        bg.add(label("set.background", "Section"))
        from .. import autostart
        from .. import tray as tray_mod

        row, self.autostart_t = toggle_row("set.autostart", autostart.is_enabled())
        tip(self.autostart_t, "set.h.autostart")
        self.autostart_t.toggled.connect(self._autostart)
        bg.add(row)
        row, self.tray_t = toggle_row("set.tray", bool(settings.get("close_to_tray")))
        tip(self.tray_t, "set.h.tray")
        self.tray_t.toggled.connect(self._tray)
        if not tray_mod.available():                    # tepsi olmayan masaüstünde pencere kaybolurdu
            self.tray_t.blockSignals(True)              # yalnız görünüş: kayıtlı tercih (başka masaüstü için) kalsın
            self.tray_t.setChecked(False)
            self.tray_t.blockSignals(False)
            self.tray_t.setEnabled(False)
            tip(self.tray_t, "set.tray_none")
        bg.add(row)

        # ---------------------------------------------------------- çıktı
        out = self.add(Card())
        out.add(label("set.output", "Section"))
        self.out_lb = label("", "Muted", wrap=True)
        ch = button("out.change", "", "▤")
        ch.clicked.connect(self._pick_out)
        rs = button("set.reset_desktop", "Ghost")
        rs.clicked.connect(lambda: settings.set("output_dir", ""))
        op = button("set.open", "Ghost", "↗")
        op.clicked.connect(lambda: reveal(output_dir()))
        out.add(self.out_lb)
        out.add(hbox(ch, rs, op, None))
        row, self.after = toggle_row("set.open_after", bool(settings.get("open_folder_after")))
        self.after.toggled.connect(lambda v: settings.set("open_folder_after", v))
        out.add(row)

        # ---------------------------------------------------------- ffmpeg
        ff = self.add(Card())
        ff.add(label("set.ffmpeg", "Section"))
        self.ff_lb = label("", "Muted", wrap=True)
        ff.add(self.ff_lb)
        self.ff_install = button("set.ff_install", "Primary", "⤓")
        self.ff_install.clicked.connect(self.install_ffmpeg)
        pick = button("set.ff_pick", "", "▤")
        pick.clicked.connect(self._pick_ffmpeg)
        ff.add(hbox(self.ff_install, pick, None))
        # Eski NVIDIA sürücüsü + yeni FFmpeg → NVENC çalışmaz; uyumlu sürümü önerelim
        self.ff_warn = label("", "", wrap=True)
        self.ff_warn.setStyleSheet("color: #e8b04a;")
        self.ff_compat = button("set.ff_compat", "Ghost", "⤓")
        self.ff_compat.clicked.connect(lambda: self.install_ffmpeg(FFMPEG_COMPAT_URL))
        ff.add(self.ff_warn)
        ff.add(hbox(self.ff_compat, None))
        self.ff_bar, self.ff_log = JobBar(), LogPanel()
        ff.add(self.ff_bar)
        ff.add(self.ff_log)

        # ---------------------------------------------------------- veri / hakkında
        about = self.add(Card())
        about.add(label("set.about", "Section"))
        about.add(label("set.about_text", "Muted", wrap=True, name=APP_NAME, v=VERSION, path=soft_path(data_dir())))
        dd = button("set.data", "Ghost", "↗")
        dd.clicked.connect(lambda: reveal(data_dir()))
        clr = button("set.clear_temp", "Ghost", "✕")
        clr.clicked.connect(self._clear_temp)
        lic_files = button("set.licenses", "Ghost", "§")
        lic_files.clicked.connect(lambda: reveal(resource("licenses", "THIRD_PARTY_NOTICES.txt")))
        # hata bildir: göze batmasın diye öteki küçük düğmelerin yanında; bilgileri kopyalar, yorum sayfasını açar
        bug = button("set.report_bug", "Ghost", "↗")
        tip(bug, "set.h.report_bug")
        bug.clicked.connect(self._report_bug)
        about.add(flow(dd, clr, lic_files, bug, hspace=10, vspace=8))   # dar pencerede / uzun çeviride alt satıra geçer
        from .. import updater

        self.upd_btn = button("upd.check", "", "↻")
        self.upd_btn.clicked.connect(self._check_updates)
        self.upd_lb = label("", "Muted", wrap=True)
        about.add(hbox(self.upd_btn, self.upd_lb, None))
        self.upd_btn.setVisible(updater.enabled())

        settings.changed.connect(self._on_setting)
        i18n.bind(self, lambda w: w._refresh())

    def _open_url(self, url: str):
        if url:
            QDesktopServices.openUrl(QUrl(url))

    def _report_bug(self):
        """Sürüm + sistem + son hatayı panoya kopyala, GitHub Issues sayfasını aç."""
        from PySide6.QtGui import QGuiApplication

        from ..jobs import app_report
        from ..notify import notify

        QGuiApplication.clipboard().setText(app_report())
        notify(t("set.report_bug"), t("set.report_copied"), "info", sound=False)
        self._open_url(config.ISSUES_URL or config.REPO_URL)

    def _autostart(self, on: bool):
        """Bilgisayar açılınca arka planda başla. Açınca 'kapatınca tepsiye küçül' de açılır (yoksa X her açılışta
        uygulamayı kapatır ve arka planda başlamanın anlamı kalmaz); ikisi ayrı anahtar, istenirse kapatılır."""
        from .. import autostart
        from .. import tray as tray_mod

        if not autostart.set_enabled(on):
            self.autostart_t.blockSignals(True)
            self.autostart_t.setChecked(not on)
            self.autostart_t.blockSignals(False)
            return
        settings.set("autostart", on)
        if on and tray_mod.available() and not settings.get("close_to_tray"):
            self.tray_t.setChecked(True)

    def _tray(self, on: bool):
        settings.set("close_to_tray", bool(on))

    def _on_setting(self, key):
        if key in ("output_dir", "ffmpeg_path"):
            self._refresh()
        elif key in ("theme", "particles", "particle_style", "uwu"):   # ❀ düğmesi ve UwU modu bunları değiştiriyor
            self._sync_combo(self.theme, theme.THEME_ORDER, settings.get("theme"))
            self._sync_fx()
            on = bool(settings.get("uwu"))
            if self.uwu.isChecked() != on:
                self.uwu.blockSignals(True)
                self.uwu.setChecked(on)
                self.uwu.blockSignals(False)

    def _fx_now(self) -> str:
        style = settings.get("particle_style") or "sakura"
        return style if settings.get("particles") and style in self._fx_values else "none"

    def _sync_fx(self):
        self._sync_combo(self.pstyle, self._fx_values, self._fx_now())

    def _fx_chosen(self, i):
        v = self._fx_values[i]
        if v == "none":
            settings.set("particles", False)      # tür hatırlanır: ❀ ile açınca aynı efekt geri gelir
        else:
            settings.set("particle_style", v)
            settings.set("particles", True)

    @staticmethod
    def _sync_combo(box, values, value):
        if value in values and box.currentIndex() != values.index(value):
            box.blockSignals(True)
            box.setCurrentIndex(values.index(value))
            box.blockSignals(False)

    def _refresh(self):
        self.out_lb.setText(t("set.output_now", path=soft_path(output_dir())))
        ffp = find_ffmpeg()
        self.ff_lb.setText(t("set.ff_found", path=soft_path(ffp)) if ffp else t("set.ff_missing"))
        self.ff_install.setText(t("set.ff_update") if ffp else t("set.ff_install"))   # ana düğme: düz yazı
        if sys.platform != "win32":   # Linux: indirilen paket Windows'a ait; sistemdeki FFmpeg kullanılır
            self.ff_install.hide()
            if not ffp:
                self.ff_lb.setText(t("ffmpeg.linux_install"))
        need = nvenc_driver_issue()
        self.ff_warn.setText(t("set.ff_nvenc_old", need=need) if need else "")
        self.ff_warn.setVisible(bool(need))
        self.ff_compat.setVisible(bool(need))

    def on_show(self):
        self._refresh()
        if find_ffmpeg() and not encoders_known() and not getattr(self, "_probing", None):
            job = self._probing = EncoderProbeJob()
            job.done.connect(lambda *_: (setattr(self, "_probing", None), self._refresh()))
            job.start()

    # ------------------------------------------------------------------ güncelleme
    def _check_updates(self):
        self.upd_btn.setEnabled(False)
        self.upd_lb.setText(t("upd.checking"))

        def result(info, err):
            try:
                self.upd_btn.setEnabled(True)
                if err:
                    self.upd_lb.setText(t("upd.check_failed"))
                elif info:
                    self.upd_lb.setText(t("upd.pill", v=info["version"]))
                    from ..widgets.update_ui import show_dialog

                    show_dialog(self.win, info)
                else:
                    self.upd_lb.setText(t("upd.uptodate", v=VERSION))
            except RuntimeError:
                pass

        self.win.check_updates(result)

    def _pick_out(self):
        d = QFileDialog.getExistingDirectory(self, t("out.change"), str(output_dir()))
        if d:
            settings.set("output_dir", d)

    def _pick_ffmpeg(self):
        f, _ = QFileDialog.getOpenFileName(self, "ffmpeg.exe", str(desktop_dir()), "ffmpeg (ffmpeg.exe ffmpeg)")
        if f and Path(f).name.lower().startswith("ffmpeg"):
            settings.set("ffmpeg_path", f)

    def install_ffmpeg(self, url=None):
        if self.busy():
            return
        self.ff_log._open or self.ff_log._flip()
        # indirilen kopya her zaman öncelikli olsun (kurulum klasöründeki / PATH'teki eski sürümün önüne geçer)
        self.run_job(FfmpegInstallJob(url or FFMPEG_ZIP_URL), self.ff_bar, self.ff_log, self.ff_install,
                     on_done=lambda ok, msg, out: (settings.set("ffmpeg_path", out), settings.set("encoders_cache", {}),
                                             self._refresh()) if ok else None)

    def _clear_temp(self):
        shutil.rmtree(data_dir() / "temp", ignore_errors=True)
        from ..notify import notify

        notify(t("set.temp_cleared"), "", "success")
