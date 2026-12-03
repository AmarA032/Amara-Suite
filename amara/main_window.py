"""Ana pencere."""
import importlib
import shutil
import sys
import traceback

from PySide6.QtCore import (QByteArray, QEvent, QObject, QPoint,
                            QRect, QRectF, Qt, QTimer)
from PySide6.QtGui import QFont, QIcon, QKeySequence, QShortcut
from PySide6.QtWidgets import (QApplication, QGraphicsOpacityEffect, QHBoxLayout, QMainWindow,
                             QPlainTextEdit, QStackedWidget, QVBoxLayout, QWidget)

from . import APP_NAME, fonts, notify, theme, winframe, winstyle
from .ffmpeg import find_ffmpeg
from .i18n import i18n, t
from .pages import PAGE_INDEX
from .paths import data_dir, resource
from .settings import settings
from .widgets import dialogs
from .widgets.backdrop import Backdrop
from .widgets.basic import label, refresh_glows
from .widgets.sidebar import Sidebar


class _SceneSkip(QObject):
    """Ufuk açılış sahnesi sürerken: pencerenin (gizli) arayüzüne gelen ilk tıklama / tuş sahneyi atlatır ve YUTULUR
    (görünmeyen bir düğmeye / kutuya gitmesin). Başlık şeridi (kapat, küçült, sürükleme) ve başka pencereler
    (karşılama) etkilenmez. Sahne bitince ana pencere süzgeci kaldırır."""

    def __init__(self, win, skip):
        super().__init__(win)
        self.win, self.skip = win, skip
        self.eating = False             # yutulan basmanın bırakması da yutulacak (Qt bırakmayı basılan yere yollar)
        self.done = False

    def finish(self):
        """Sahne bitti: bekleyen bir bırakma yoksa hemen, varsa o gelince (en geç 2 sn) kalkar."""
        self.done = True
        if not self.eating:
            self._remove()
        else:
            QTimer.singleShot(2000, self._remove)

    def _remove(self):
        try:
            QApplication.instance().removeEventFilter(self)
            self.deleteLater()
        except RuntimeError:
            pass

    def eventFilter(self, obj, ev):  # noqa: N802
        if self.eating and ev.type() in (QEvent.Type.MouseButtonRelease, QEvent.Type.MouseButtonDblClick):
            if ev.type() == QEvent.Type.MouseButtonRelease:
                self.eating = False
                if self.done:
                    QTimer.singleShot(0, self._remove)
            return True
        if self.done:
            return False
        if ev.type() not in (QEvent.Type.MouseButtonPress, QEvent.Type.KeyPress) or not isinstance(obj, QWidget):
            return False
        win = self.win
        if obj.window() is not win:
            return False
        strip = win.title_strip
        if strip is not None and (obj is strip or strip.isAncestorOf(obj)):
            return False
        root = win.backdrop
        if obj is not root and not root.isAncestorOf(obj):
            return False
        if ev.type() == QEvent.Type.KeyPress and ev.key() in (Qt.Key.Key_Shift, Qt.Key.Key_Control, Qt.Key.Key_Alt,
                                                                Qt.Key.Key_Meta):
            return False
        if ev.type() == QEvent.Type.MouseButtonPress:
            self.eating = True
        QTimer.singleShot(0, self.skip)
        return True


class ErrorPage(QWidget):
    def __init__(self, text):
        super().__init__()
        lay = QVBoxLayout(self)
        lay.setContentsMargins(32, 26, 32, 28)
        lay.addWidget(label("err.page", "PageTitle"))
        box = QPlainTextEdit(text)
        box.setObjectName("Log")
        box.setReadOnly(True)
        lay.addWidget(box, 1)

    def busy(self):
        return False

    def on_show(self):
        pass

    def shutdown(self):
        pass

    allow_fade = False


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_NAME)
        self.setWindowIcon(QIcon(str(resource("assets", "app_icon.ico" if sys.platform == "win32" else "app_icon.png"))))
        self.setMinimumSize(980, 640)
        # kendi üst şeridimiz (başlık çubuğu görünmez; winframe.py) ya da ayardan sistemin çubuğu
        self.title_strip = None
        self._frame = None
        if winframe.custom_enabled():
            self.setWindowFlag(Qt.WindowType.FramelessWindowHint, True)
        root = self.backdrop = Backdrop()
        h = QHBoxLayout(root)
        h.setContentsMargins(0, 0, 0, 0)
        h.setSpacing(0)
        self.sidebar = Sidebar()
        self.stack = QStackedWidget()
        self.stack.setObjectName("Pages")
        h.addWidget(self.sidebar)
        # sağ sütun bir düzen (widget değil): sayfaların ebeveyni root kalır, stack.geometry() root'a göre
        col = QVBoxLayout()
        col.setContentsMargins(0, 0, 0, 0)
        col.setSpacing(0)
        if winframe.custom_enabled():
            from .widgets.titlebar import TitleStrip

            self.title_strip = TitleStrip(root)
            self.title_strip.command.connect(self._caption_command)
            col.addWidget(self.title_strip)
        col.addWidget(self.stack, 1)
        h.addLayout(col, 1)
        self.setCentralWidget(root)
        self._order = [p for p in PAGE_INDEX]
        self.pages: dict[str, QWidget] = {}
        self._chrome_done = False
        self._fade_anim = None
        self.toasts = notify.install(self)
        from .widgets.uwu import UwuLayer

        self.uwu = UwuLayer(self)
        self.uwu.set_on(bool(settings.get("uwu")))
        # dosya pencerenin herhangi bir yerine sürüklenince kenarlar parlar, sayfanın bırakma alanı hazırlanır;
        # sayfanın neresine bırakılırsa bırakılsın o alana gider
        from .widgets.feel import DragGlow

        self.drag_glow = DragGlow(self)
        from .widgets.focusring import FocusRing

        self.focus_ring = FocusRing(self)            # Tab ile gezerken odaklanan öğenin çevresinde ufuk çizgisi
        from .widgets.droplet import Droplet

        self.droplet = Droplet(self)                 # sürüklenen dosya: imleci takip eden cam damla
        self.setAcceptDrops(True)
        self._drag_off = QTimer(self)
        self._drag_off.setSingleShot(True)
        self._drag_off.setInterval(120)          # alanlar arasında gezinirken sönüp yanmasın
        self._drag_off.timeout.connect(lambda: self._drag_set(False))
        self._drag_watch = None
        self._init_tasks()
        self.sidebar.navigate.connect(self.show_page)
        # Ekran kartı katmanı Ufuk kapalıyken de açılıştan önce (gizli) hazırlanır: pencere baştan OpenGL yüzeyli
        # açılır. Ufuk sonradan açılınca katman eklenip Windows pencereyi yeniden kuruyordu (beyaz parlama) ve Ufuk
        # tekrar kapanınca zemin bir daha ekrana gelmiyordu: UwU / Porselen gri-siyah, koyu temalarda ışıklar yok
        # (gerçek pencerede ölçüldü). Ekran kartı yoksa / test ortamında hiçbir şey yapmaz.
        self.backdrop.prepare_gl()
        if settings.get("animations") and not QApplication.platformName().startswith("wayland"):
            self.setWindowOpacity(0.0)                  # açılış: saydam başla, _open_softly belirginleştirir
            # (Wayland pencere opaklığını desteklemez: orada her açılışta uyarı basardı, pencere doğrudan açılır)
        from .tasks import center as _center

        _center.finished.connect(self._job_done)
        QShortcut(QKeySequence("Ctrl+K"), self, activated=self.focus_search)
        QShortcut(QKeySequence("Ctrl+F"), self, activated=self.focus_search)
        QShortcut(QKeySequence("Ctrl+,"), self, activated=lambda: self.show_page("settings"))
        QShortcut(QKeySequence("Ctrl+O"), self, activated=self._pick_file)     # sayfanın dosya seçicisi (klavyeyle)
        settings.changed.connect(self._on_setting)
        self.apply_theme()
        geo = settings.get("geometry")
        if not (geo and self.restoreGeometry(QByteArray.fromHex(geo.encode()))):
            self.resize(1200, 780)
        # açılış: ana ekran (varsayılan) ya da ayarlardan seçilirse son kullanılan araç
        start = "home" if (settings.get("start_page") or "home") == "home" else (settings.get("last_page") or "home")
        self.tray = None
        self._quitting = False
        # Çıkışta temizlik her yoldan çalışsın: pencere tepside gizliyken Qt kapanma olayını yollamaz (oturum kapanışı,
        # dışarıdan quit); Windows oturum sonunda yalnız aboutToQuit'i garanti eder. İkinci çağrı bir şey yapmaz.
        QApplication.instance().aboutToQuit.connect(self.cleanup)
        # '--tray' (bilgisayar açılınca arka planda başlama): pencere açılmaz, tepside durur. Linux'ta oturum açılırken
        # panel (tepsi) bizden sonra gelebilir: bir süre beklenir (_tray_retry), hiç gelmezse pencere normal açılır.
        self._hidden_start = "--tray" in QApplication.arguments()
        self._tray_tries = 0
        self._hidden_now = self._hidden_start           # gizliyken parçacık / canlı zemin zamanlayıcıları çalışmaz
        self.show_page(start, first=True)
        self.backdrop.set_live(bool(settings.get("live_bg")) and not self._hidden_start)
        self._update_fx()
        self._init_updates()
        self._tray_sync()
        if not self._hidden_start:
            self._maybe_welcome()
            QTimer.singleShot(1200, self._maybe_whatsnew)

    # ------------------------------------------------------------------ tepsi / tek örnek
    def tray_wanted(self) -> bool:
        return bool(settings.get("close_to_tray") or settings.get("autostart") or getattr(self, "_hidden_start", False))

    def ensure_tray(self):
        """Tepsi simgesi (tek): ilk çağrıda kurulur. Tepsi olmayan masaüstünde None."""
        from . import tray as tray_mod

        if self.tray is None:
            if not tray_mod.available():
                return None
            self.tray = tray_mod.Tray(self)
        self.tray.show()
        return self.tray

    def _tray_sync(self):
        if self.tray_wanted():
            if self.ensure_tray() is None and not getattr(self, "_tray_waiting", False):
                self._tray_waiting = True               # tek bekleme zinciri (ayar değişince ikincisi başlamasın)
                self._tray_retry()
        elif self.tray is not None and self.isVisible():
            self.tray.hide()

    TRAY_WAIT_HIDDEN = 20       # '--tray' ile açılışta tepsi için en fazla 20 × 0,5 sn beklenir, sonra pencere açılır
    TRAY_WAIT = 60              # tepsi istenip yoksa (Linux: panel geç geldi) 60 × 0,5 sn daha denenir

    def _tray_retry(self):
        """Tepsi henüz yok (Linux oturum açılışı: panel uygulamadan sonra yüklenebilir): biraz sonra yeniden dene."""
        from . import tray as tray_mod

        if self.tray is not None or not self.tray_wanted():
            self._tray_waiting = False
            return
        if tray_mod.available():
            self._tray_waiting = False
            self.ensure_tray()
            return
        self._tray_tries += 1
        if self._hidden_start and not self.isVisible() and self._tray_tries >= self.TRAY_WAIT_HIDDEN:
            self.bring_front()                          # tepsi gelmedi: gizli kalırsa uygulamaya ulaşılamaz
        if self._tray_tries < self.TRAY_WAIT:
            QTimer.singleShot(500, self._tray_retry)
        else:
            self._tray_waiting = False

    def _tray_hide_wanted(self) -> bool:
        return bool(settings.get("close_to_tray") and not self._quitting and not getattr(self, "_updating", False)
                    and self.tray is not None and self.tray.is_visible() and self.isVisible())

    def _hide_to_tray(self):
        settings.set("geometry", bytes(self.saveGeometry().toHex()).decode())
        settings.save()
        self.hide()
        if not settings.get("tray_hint_shown") and self.tray is not None:
            settings.set("tray_hint_shown", True)
            self.tray.message(t("tray.hint_title"), t("tray.hint"))      # kapandı sanılmasın: bir kez söyle

    def bring_front(self, notice: bool = False):
        """Pencereyi öne getir: tepsideyse açılır, simge durumundaysa geri gelir; tam ekransa tam ekran kalır.
        notice: pencere zaten açıktı (ikinci açılış denemesi): 'Amara Suite zaten açık' de."""
        was_open = self.isVisible() and not self.isMinimized()
        if self.isMinimized():
            self.setWindowState(self.windowState() & ~Qt.WindowState.WindowMinimized)
        if not self.isVisible():
            self._pop_in()
        self.raise_()
        self.activateWindow()
        if was_open and notice:     # öne gelme oturduktan sonra: yoksa pencere 'etkin değil' sanılıp masaüstüne de çıkar
            QTimer.singleShot(300, lambda: notify.notify(t("tray.already"), "", "info", sound=False))

    def _pop_in(self):
        plat = QApplication.platformName()
        soft = settings.get("animations") and plat not in ("offscreen", "minimal") and not plat.startswith("wayland")
        if not self._chrome_done or not soft:        # ilk gösterim: açılış sahnesi zaten yumuşak açar
            self.show()
            return
        from .widgets.feel import Tween, ease_out

        self.setWindowOpacity(0.0)
        self.show()
        tw = Tween(self, 180, lambda k: self.setWindowOpacity(ease_out(k)))
        tw.finished.connect(lambda: self.setWindowOpacity(1.0))
        tw.start()
        self._pop_tw = tw
        QTimer.singleShot(900, self._opaque_unless_closing)            # ne olursa olsun görünür kalsın

    def _opaque_unless_closing(self):
        tw = getattr(self, "_close_tw", None)
        if tw is None or not tw.isRunning():            # solarak kapanıyorsa karışma
            self.setWindowOpacity(1.0)

    def quit_app(self):
        """Gerçekten çık (tepsi menüsü, 'İş bitince → Kapat'): pencere gizli olsa da kapanır; iş varsa sorar."""
        self._quitting = True
        self.close()

    def on_instance_message(self, args):
        """İkinci açılıştan gelen komut (instance.py)."""
        if "--quit" in args:
            self.quit_app()
        elif "--tray" not in args:                   # otomatik başlatma ikinci kez gelirse sessizce yok say
            self.bring_front(notice=True)

    def _vis_sync(self):
        """Pencere gizliyken (tepside) sürekli çizim / parçacık / zamanlayıcı çalışmasın."""
        shown = self.isVisible() and not self.isMinimized()
        self.backdrop.set_live(bool(settings.get("live_bg")) and shown)
        self._update_fx()

    def _maybe_whatsnew(self, tries: int = 0):
        """Güncellemeden sonraki ilk açılışta Yenilikler kartı: arayüz görünür olunca ve başka bir pencere / kutu /
        arama açık değilken (karşılama, güncelleme sorusu…). En fazla ~30 sn bekler."""
        from .widgets import dialogs, overlay, whatsnew
        from .widgets.feel import on_screen

        try:
            if not whatsnew.due():
                return
            busy = (QApplication.activeModalWidget() is not None or dialogs.current() is not None
                    or overlay.current() is not None or not on_screen(self.stack) or self.isMinimized())
        except RuntimeError:
            return
        if busy:
            if tries < 60:
                QTimer.singleShot(500, lambda: self._maybe_whatsnew(tries + 1))
            return
        whatsnew.show(self)

    def _maybe_welcome(self):
        """İlk kurulumda (ayar dosyası yokken) bir kez karşılama; --welcome ile her zaman. Testlerde gösterilmez."""
        import os

        want = "--welcome" in QApplication.arguments() or (settings.fresh and not settings.get("welcomed"))
        if not want or os.environ.get("AMARA_SELFTEST") or QApplication.platformName() == "offscreen":
            return

        def show():
            from .widgets.welcome import WelcomeDialog

            WelcomeDialog(self).exec()
        QTimer.singleShot(450, show)       # pencere çizildikten sonra

    # ------------------------------------------------------------------ görevler
    def _init_tasks(self):
        """Görevler paneli + Windows görev çubuğunda ilerleme + iş bitince pencere arkadaysa simge yanıp söner."""
        from .taskbar import Taskbar
        from .tasks import center
        from .widgets.taskpanel import TaskPanel

        from . import history

        def remember(tk):           # ana ekran: son işlerin + sık kullandıkların
            if tk.state == "done":
                history.bump(tk.pid)
                history.record(tk.pid, tk.out)
        center.finished.connect(remember)
        self.task_panel = TaskPanel(self)
        self.task_panel.open_page.connect(lambda pid: (self.show_page(pid), self.task_panel.toggle(False)))
        self.sidebar.tasks_btn.clicked.connect(lambda: self.task_panel.toggle())
        QShortcut(QKeySequence("Ctrl+J"), self, activated=lambda: self.task_panel.toggle())
        esc = QShortcut(QKeySequence("Escape"), self, activated=lambda: self.task_panel.toggle(False))
        esc.setEnabled(False)                               # Esc sadece panel açıkken panelin
        self.task_panel.opened.connect(esc.setEnabled)
        self.taskbar = Taskbar(self)
        self._tb_error = QTimer(self)
        self._tb_error.setSingleShot(True)
        self._tb_error.setInterval(3500)
        self._tb_error.timeout.connect(lambda: self.taskbar.set(center.overall()))
        center.changed.connect(lambda: None if self._tb_error.isActive() else self.taskbar.set(center.overall()))

        def finished(task):
            if task.state == "failed" and center.overall() is None:
                self.taskbar.set(100, error=True)       # kısa süre kırmızı
                self._tb_error.start()
            if not self.isActiveWindow() and task.state in ("done", "failed"):
                QApplication.alert(self)                # görev çubuğunda dikkat çeker (Windows: yanıp sönme)

        center.finished.connect(finished)
        from .widgets.whendone import WhenDone

        self.when_done = WhenDone(self)         # 'İş bitince: uyku / kapat' (her açılışta Hiçbir şey)

    # ------------------------------------------------------------------ güncelleme
    def _init_updates(self):
        from . import updater
        from .widgets.update_ui import UpdatePill

        self._updating = False
        self.update_pill = UpdatePill(self)
        known = settings.get("update_available")
        if isinstance(known, dict) and updater.is_newer(known.get("version", "")):
            self.update_pill.set_info(known)  # önceki denetimde bulunmuştu
        if "--update-failed" in QApplication.arguments():
            QTimer.singleShot(1500, lambda: notify.notify(t("upd.title"), t("upd.failed"), "error"))
        if updater.due():
            QTimer.singleShot(5000, self.check_updates)

    def check_updates(self, on_result=None):
        """Arka planda son sürüme bakar. on_result(info | None, hata_mesajı)"""
        from . import updater

        if not updater.enabled():
            return
        waiting = self.__dict__.setdefault("_check_waiters", [])
        if on_result:
            waiting.append(on_result)
        if getattr(self, "_check_job", None) is not None:  # zaten denetleniyor: sonucu bekleyenlere eklendi
            return
        job = self._check_job = updater.CheckJob()
        found = {}
        job.found.connect(lambda info: (found.update(info=info), self.update_pill.set_info(info)))

        def done(ok, msg, _out):
            self._check_job = None
            for cb in waiting[:]:
                cb(found.get("info"), "" if ok else msg)
            waiting.clear()

        job.done.connect(done)
        job.finished.connect(job.deleteLater)
        job.start()

    def _update_fx(self):
        """Arka plan efekti: tek seçim (yıldızlar / sakura / sonbahar / kar / kalpler) + aç-kapa ('Yok' = kapalı).
        Kapalıysa ya da animasyonlar kapalıysa zamanlayıcı hiç çalışmaz. Seçim çubuğunun boşta ışıltıları da buna bağlı."""
        anim = bool(settings.get("animations")) and not self.isMinimized() and not getattr(self, "_hidden_now", False)
        on = bool(settings.get("particles"))
        style = settings.get("particle_style") or "sakura"
        self.backdrop.set_style(style)
        net = style == "network"                 # Ağ fareyle etkileşir: pencere odakta değilken donar (yük yok)
        self.backdrop.set_fx(anim and on and not (net and not self.isActiveWindow()), keep=net and on)
        self.sidebar.set_fx(anim and on)
        self.sidebar.set_falling(on)
        home = getattr(self, "pages", {}).get("home")
        if home is not None and hasattr(home, "stage"):   # küçültünce duran sahne ışığı geri açılınca sürsün
            home.stage.sync_timer()

    # ------------------------------------------------------------------ sayfalar
    def show_page(self, pid: str, first: bool = False):
        if pid not in PAGE_INDEX:
            pid = "home"
        page = self.pages.get(pid) or self._create(pid)
        if self.stack.currentWidget() is page and not first:
            return
        anim = bool(settings.get("animations")) and not first
        self._morph_stop()
        old = self.stack.currentWidget()
        morph_from = None
        if anim and settings.get("morph") and old is not None and old is not page                 and getattr(page, "allow_fade", True) and self.isVisible():
            from .widgets import morph

            try:
                morph_from = morph.collect(old, self.stack)     # eski sayfa görünürken yakalanır
            except Exception:  # noqa: BLE001  (yakalanamazsa düz geçiş)
                morph_from = None
        self.stack.setCurrentWidget(page)
        self.sidebar.set_current(pid, animate=anim)
        settings.set("last_page", pid)
        page.on_show()
        self.backdrop.glide_to(self._order.index(pid), animate=anim)
        if anim and getattr(page, "allow_fade", True):
            if morph_from is None or not self._morph(page, morph_from):
                self._fade(page)
        if anim and self.uwu.on:     # UwU: sayfa alanını pembe bir ışık süpürür, birkaç kalp uçuşur
            self.uwu.sweep(QRectF(self.stack.geometry()))

    def _create(self, pid):
        _, _cat, icon, mod, cls = PAGE_INDEX[pid]
        try:
            module = importlib.import_module(f"amara.pages.{mod}")
            page = getattr(module, cls)(self, pid, icon)
        except Exception:
            page = ErrorPage(traceback.format_exc())
        self.stack.addWidget(page)
        self.pages[pid] = page
        return page

    def _morph(self, page, old_elems) -> bool:
        """Morph geçişi (widgets/morph.py): eski sayfanın parçaları yenisine dönüşür. Kurulamazsa False (düz geçiş)."""
        from .widgets import morph

        try:
            morph.settle(page)
            new_elems = morph.collect(page, self.stack)
            if not old_elems and not new_elems:
                return False
            ms = int(settings.get("morph_ms") or morph.DEFAULT_MS)
            ov = morph.MorphOverlay(self.stack, page, old_elems, new_elems, ms, on_done=self._morph_done)
        except Exception:  # noqa: BLE001
            return False
        self._morph_ov = ov
        ov.start()
        return True

    def _morph_done(self):
        self._morph_ov = None

    def _morph_stop(self):
        """Süren morph'u hemen bitir (hızlı art arda geçişte, tema değişince)."""
        ov = getattr(self, "_morph_ov", None)
        self._morph_ov = None
        if ov is not None:
            try:
                ov.finish()
            except RuntimeError:
                pass

    def _fade(self, w):
        """Sayfa geçişi: aşağıdan hafifçe kayarak belirme (~0.25 sn)."""
        if self._fade_anim is not None:
            # hızlı geçişte yarıda kalan önceki sayfa: efekti ve kaymayı geri al. Yoksa o sayfada yarım
            # saydam efekt kalıyor, sonraki çizimlerde "Painter not active" uyarıları çıkıyordu (ölçüldü).
            self._fade_anim.stop()
            self._fade_anim.finished.emit()
        eff = QGraphicsOpacityEffect(w)
        w.setGraphicsEffect(eff)
        from .widgets.feel import Tween, ease_out

        def step(t):              # 320 ms: saydamlık ilk 230 ms'de, kayma 26 px → 0 (kare hızı akıcılık ayarından)
            try:
                eff.setOpacity(ease_out(min(1.0, t * 320 / 230)))
                w.move(0, round(26 * (1.0 - ease_out(t))))
            except RuntimeError:
                pass

        tw = Tween(w, 320, step)

        def done():
            try:
                w.setGraphicsEffect(None)
                w.move(0, 0)
            except RuntimeError:
                pass
            if self._fade_anim is tw:
                self._fade_anim = None
            tw.deleteLater()

        tw.finished.connect(done)
        self._fade_anim = tw
        tw.start()

    def focus_search(self):
        """Ctrl+K / Ctrl+F ve kenar çubuğundaki arama kutusu: ortada açılan hızlı arama (açıksa kapatır)."""
        from .widgets.palette import open_palette

        open_palette(self)

    def focusNextPrevChild(self, nxt):  # noqa: N802  (Tab / Shift+Tab buraya kadar çıkar)
        self.focus_ring.keyboard()
        return super().focusNextPrevChild(nxt)

    # ------------------------------------------------------------------ tema / ayar
    def apply_theme(self):
        app = QApplication.instance()
        self._morph_stop()
        if self._fade_anim is not None and self._fade_anim.isRunning():
            # sayfa belirirken tema değişirse saydamlık efekti yeniden boyamayla çakışıyor ("Painter not active")
            self._fade_anim.stop()
            self._fade_anim.finished.emit()
        fam, size = fonts.body(settings.get("body_font") or ""), int(settings.get("font_size") or 10)
        # Ufuk modu açıkken seçili tema saklı kalır, arayüz Ufuk'un siyah-beyaz paletiyle çizilir
        tid = "ufuk" if settings.get("ufuk") else settings.get("theme")
        qss = theme.build_qss(tid, fam, size, bool(settings.get("glass")))
        # Dolu bir stil sayfasını doğrudan yenisiyle değiştirmek Qt'de çok yavaş (binlerce widget'ı, gizli
        # sayfalar dahil, tek tek yeniden işliyor: ~2 sn). Önce boşaltıp sonra vermek aynı görüntüyü ~0,3 sn'de
        # verir (gizli sayfalar gösterilince işlenir). Arada olay işlenmediği için ekranda titreme olmaz.
        if app.styleSheet():
            app.setStyleSheet("")
        app.setStyleSheet(qss)
        f = fonts.smooth(QFont(fam))
        f.setPointSize(size)
        app.setFont(f)
        if self._chrome_done:
            winstyle.apply_chrome(self, theme.current())
        self.backdrop.refresh()
        from . import icons

        icons.refresh()             # simgeler yeni temanın renginde
        self.sidebar.restyle()
        refresh_glows()
        for p in self.pages.values():
            p.update()
            if hasattr(p, "restyle"):
                p.restyle()
        i18n.refresh()  # stil sayfası harf aralıklarını eski haline döndürüyor; dile uygun olanı geri koy

    def _on_setting(self, key):
        if key in ("theme", "body_font", "font_size", "glass", "language", "ufuk"):
            # eski görüntü üstte yumuşakça kaybolur (stil yenilemesinin ~0,3 sn'lik donmasını da örter)
            from .widgets.feel import crossfade

            crossfade(self, lambda: self._apply_look(key))
        elif key == "live_bg":
            self.backdrop.set_live(bool(settings.get("live_bg")))
        elif key in ("particles", "animations", "particle_style"):
            self._update_fx()
        elif key in ("close_to_tray", "autostart"):
            self._tray_sync()
        if key in ("visualizer", "animations", "theme", "viz_sensitivity"):
            self._viz_sync()
        if key in ("ufuk", "animations", "ufuk_shape"):
            self._ufuk_sync()
        elif key == "uwu":
            self.uwu.set_on(bool(settings.get("uwu")))
            self.sidebar.update()           # logo: SUITE ↔ UwU
            i18n.refresh()                  # ana butonlardaki ok ↔ kalp

    def _launch(self):
        """Açılış anı: pencere temanın zemin rengiyle örtülü başlar, örtü ~0,5 sn'de kalkar, sayfa içeriği hafifçe
        yükselerek belirir (logo süpürmesi ayrıca çalışır). Tek seferlik; animasyonlar kapalıysa yok."""
        if not settings.get("animations"):
            return
        if settings.get("ufuk"):
            self._launch_ufuk()
            return
        from .widgets.feel import Curtain

        Curtain(self, color=theme.current()["bg"], ms=520)
        page = self.stack.currentWidget()
        if page is not None and getattr(page, "allow_fade", True):
            self._fade(page)

    def _open_softly(self):
        """Pencere beyaz bir kutu olarak patlamasın: tamamen saydam açılır (kurucu ayarlar), ilk kare çizilince
        ~0,45 sn'de opaklığı 0'dan 1'e çıkar. Animasyonlar kapalıysa pencere doğrudan görünür."""
        if self.windowOpacity() >= 1.0:
            return
        from .widgets.feel import Tween, ease_out

        def step(t):
            self.setWindowOpacity(ease_out(t))

        def go():
            tw = Tween(self, 450, step)
            tw.finished.connect(lambda: self.setWindowOpacity(1.0))
            tw.start()
            self._open_tw = tw
        QTimer.singleShot(70, go)                       # ilk kare boyansın, sonra belirsin
        QTimer.singleShot(1500, lambda: self.setWindowOpacity(1.0))   # ne olursa olsun görünür kalsın

    def _job_done(self, tk):
        """İş başarıyla bitti: ufukta nabız + şok dalgası + parlama, aynı anda kısık, havadar tek bir ton."""
        if getattr(tk, "state", "") != "done":
            return
        from . import sounds

        sounds.play("done")
        self.backdrop.ufuk_pulse()

    def _launch_ufuk(self):
        """Ufuk açılış sahnesi: ekran tam siyah başlar, ufuk çizgisi ~1 sn'de soldan sağa yanar, sonra arayüz belirir."""
        from .widgets.feel import Tween, ease_out
        from .widgets import ufuk

        effs = []
        for w in (self.sidebar, self.stack):
            eff = QGraphicsOpacityEffect(w)
            eff.setOpacity(0.0)
            w.setGraphicsEffect(eff)
            effs.append((w, eff))
        state = {"shown": False, "ms": 900}

        def show_ui():
            if state["shown"]:
                return
            state["shown"] = True
            self._scene_off()

            def step(t):
                for _w, eff in effs:
                    try:
                        eff.setOpacity(ease_out(t))
                    except RuntimeError:
                        pass

            def done():
                for w, _eff in effs:
                    try:
                        w.setGraphicsEffect(None)
                    except RuntimeError:
                        pass
            tw = Tween(self, state["ms"], step)
            tw.finished.connect(done)
            tw.start()
            self._launch_tw = tw

        def force():                        # pencere odakta değilse / saat çalışmıyorsa sahne takılı kalmasın
            if ufuk.state.reveal < 1.0:     # sahne zaten bittiyse boş yere tüm zemini yeniden çizdirme
                ufuk.state.reveal = 1.0
                self.backdrop.update()
            show_ui()

        def skip():                         # tıklayınca / tuşa basınca: çizgi tamamlanır, arayüz hızlıca gelir
            state["ms"] = 260
            force()
        self.backdrop.revealed.connect(show_ui)
        self.backdrop.start_reveal()
        QTimer.singleShot(5200, force)
        self._scene_filter = _SceneSkip(self, skip)
        QApplication.instance().installEventFilter(self._scene_filter)

    def _scene_off(self):
        f = getattr(self, "_scene_filter", None)
        if f is not None:
            f.finish()
            self._scene_filter = None

    def _apply_look(self, key):
        if key == "language":
            i18n.set_language(settings.get("language") or i18n.detect())
        self.apply_theme()  # dil değişince de: Asya dilleri için yedek fontlar stil sayfasına girsin

    def changeEvent(self, e):
        super().changeEvent(e)
        strip = getattr(self, "title_strip", None)       # kurucuda pencere başlığı daha şerit yokken olay üretir
        if strip is not None:
            if e.type() == QEvent.Type.WindowStateChange:
                strip.set_maximized(self.isMaximized())
            elif e.type() == QEvent.Type.ActivationChange:
                strip.set_active(self.isActiveWindow())
        if e.type() == QEvent.Type.WindowStateChange:  # küçültülünce tüm sürekli efektleri durdur
            self.backdrop.set_live(bool(settings.get("live_bg")) and not self.isMinimized())
            self._update_fx()
        if e.type() in (QEvent.Type.WindowStateChange, QEvent.Type.ActivationChange):
            self._viz_sync()
            self._ufuk_sync()
        if e.type() == QEvent.Type.ActivationChange and settings.get("particle_style") == "network":
            self._update_fx()

    # ------------------------------------------------------------------ pencere geneli sürükle-bırak
    def _pick_file(self):
        w = self._drop_target()
        if w is not None and hasattr(w, "pick") and w.isEnabled():
            w.pick()

    def _drop_target(self):
        """Şu anki sayfanın bırakma hedefi: araç sayfasında bırakma alanı, ana ekranda sahne; yoksa None."""
        page = self.stack.currentWidget()
        for name in ("drop", "stage"):
            w = getattr(page, name, None)
            if w is not None and w.acceptDrops() and hasattr(w, "_set_drag"):
                return w
        return None

    def _drop_anywhere(self):
        """Pencerenin herhangi bir yerine bırakılanı alacak hedef. İlk dosya kutunun kendisine bırakılır; sayfada
        dosya varken (bırakma alanı incelmiş ya da ana ekranda yerini menüye bırakmış) her yer kabul eder."""
        w = self._drop_target()
        if w is not None and (getattr(w, "_slim", False) or not w.isVisible()):
            return w
        return None

    def _drag_set(self, on: bool, ok: bool = True):
        target = self._drop_target()
        if on and target is not None:
            self._drag_off.stop()
            self.drag_glow.set_on(ok)               # uymayan dosyada pencere kenarı parlamaz
            self._dim_sidebar(True)
            now = (getattr(target, "_drag_on", getattr(target, "_drag", False)), getattr(target, "_reject", False))
            if now != (ok, not ok):
                target._set_drag(True, ok)
        elif not on:
            self.drag_glow.set_on(False)
            self._dim_sidebar(False)
            if target is not None and (getattr(target, "_drag_on", getattr(target, "_drag", False))
                                       or getattr(target, "_reject", False)):
                target._set_drag(False)

    def _dim_sidebar(self, on: bool):
        """Sürüklerken kenar çubuğu %45'e iner (göz bırakma kutusuna gitsin); bitince efekt tamamen kaldırılır."""
        from PySide6.QtCore import QEasingCurve, QVariantAnimation

        eff = self.sidebar.graphicsEffect()
        if not isinstance(eff, QGraphicsOpacityEffect):
            if not on:
                return
            eff = QGraphicsOpacityEffect(self.sidebar)
            eff.setOpacity(1.0)
            self.sidebar.setGraphicsEffect(eff)
        target = 0.45 if on else 1.0
        anim = getattr(self, "_side_dim", None)
        if anim is None:
            anim = self._side_dim = QVariantAnimation(self)
            anim.setEasingCurve(QEasingCurve.Type.OutCubic)
            anim.valueChanged.connect(self._side_dim_step)
            anim.finished.connect(self._side_dim_done)
        elif abs(float(anim.endValue() or 0.0) - target) < 1e-3 and (
                anim.state() == QVariantAnimation.State.Running or abs(eff.opacity() - target) < 1e-3):
            return                                  # sürükleme her harekette çağırır: zaten oraya gidiyor
        cur = eff.opacity()
        anim.stop()
        anim.blockSignals(True)         # süre / uçlar değişirken Qt eski zamandaki değeri yaymasın (ani sıçrama)
        anim.setDuration((220 if on else 320) if settings.get("animations") else 1)
        anim.setStartValue(cur)
        anim.setEndValue(target)
        anim.blockSignals(False)
        anim.start()

    def _side_dim_step(self, v):
        eff = self.sidebar.graphicsEffect()
        if isinstance(eff, QGraphicsOpacityEffect):
            eff.setOpacity(float(v))

    def _side_dim_done(self):
        eff = self.sidebar.graphicsEffect()
        if isinstance(eff, QGraphicsOpacityEffect) and eff.opacity() >= 0.999:
            self.sidebar.setGraphicsEffect(None)

    def _drag_event(self, e, kind: str):
        """Pencere düzeyinde (alt widget kabul etse de) sürükleme izi."""
        if kind in ("enter", "move"):
            from .widgets.result import is_own_drag

            if e.mimeData().hasUrls() and not is_own_drag(e.mimeData()):
                self._drag_set(True)
                self.droplet.track(e.position(), e.mimeData())
        elif kind == "leave":
            self._drag_off.start()
            self.droplet.leave()
        elif kind == "drop":
            self.droplet.dropped()
            self._drag_off.stop()
            QTimer.singleShot(0, lambda: self._drag_set(False))

    def dragEnterEvent(self, e):
        from .widgets.result import is_own_drag

        if e.mimeData().hasUrls() and not is_own_drag(e.mimeData()) and self._drop_anywhere() is not None:
            self._drag_ok(e)
        else:
            e.ignore()

    def _drag_ok(self, e):
        """Pencerenin boş bir yerine sürüklenen: hedef alan dosyayı alabiliyorsa normal, yoksa 'bırakılamaz'."""
        target = self._drop_anywhere()
        ok = target.accepts(e.mimeData()) if hasattr(target, "accepts") else True
        if ok:
            e.acceptProposedAction()
        else:
            e.setDropAction(Qt.DropAction.IgnoreAction)
            e.accept()
        self._drag_set(True, ok)

    def dragMoveEvent(self, e):
        from .widgets.result import is_own_drag

        if e.mimeData().hasUrls() and not is_own_drag(e.mimeData()) and self._drop_anywhere() is not None:
            self._drag_ok(e)

    def dragLeaveEvent(self, e):
        self._drag_off.start()

    def dropEvent(self, e):
        target = self._drop_anywhere()
        self._drag_off.stop()
        if target is not None:
            target.dropEvent(e)                  # sayfanın boş bir yerine bırakıldı: hedef alan işlesin
        self._drag_set(False)

    # ------------------------------------------------------------------ ses görselleştirici
    def _viz_sync(self):
        """Yalnız: ayar açık + animasyonlar açık + Yüksek Kontrast değil + pencere görünür, küçültülmemiş ve odakta.
        Değilse çizim de dinleme de durur (arka planda yük yok)."""
        on = (bool(settings.get("visualizer")) and bool(settings.get("animations"))
              and settings.get("theme") != "contrast" and self.isVisible() and not self.isMinimized()
              and self.isActiveWindow())
        self.backdrop.set_viz_gain(self.backdrop.viz_gain_for(settings.get("viz_sensitivity")))
        self.backdrop.set_viz_enabled(on)

    def _ufuk_sync(self):
        """Ufuk modu: açık mı (ayar) ve dönüyor mu (animasyonlar açık + pencere görünür, odakta, küçültülmemiş)."""
        on = bool(settings.get("ufuk"))
        live = on and bool(settings.get("animations")) and self.isVisible() and not self.isMinimized() \
            and self.isActiveWindow()
        self.backdrop.set_ufuk_shape(settings.get("ufuk_shape") or "sphere")
        self.backdrop.set_ufuk(on, live)

    def _viz_place(self):
        """Sayfa alanı boyunca kenardan kenara (uçlarda yumuşakça söner), yüksekliğin %50'si, dikeyde ortada."""
        st = self.stack.geometry()
        w, h = st.width(), int(st.height() * 0.5)
        self.backdrop.set_viz_area(QRect(st.x() + (st.width() - w) // 2, st.y() + (st.height() - h) // 2, w, h))

    def showEvent(self, e):
        super().showEvent(e)
        first = not self._chrome_done
        if first:
            self._chrome_done = True
            winstyle.apply_chrome(self, theme.current())
            self._launch()
            self._open_softly()
        self._hidden_now = False
        if first and getattr(self, "_hidden_start", False):
            self._hidden_start = False
            self._maybe_welcome()
            QTimer.singleShot(1200, self._maybe_whatsnew)        # tepsiden ilk açılış: Yenilikler şimdi
        self._vis_sync()
        self._install_frame()
        QTimer.singleShot(0, self._viz_place)
        QTimer.singleShot(0, self._viz_sync)
        QTimer.singleShot(0, self._ufuk_sync)
        if self._drag_watch is None and self.windowHandle() is not None:
            from .widgets.feel import WindowDragWatch

            self._drag_watch = WindowDragWatch(self.windowHandle(), self._drag_event)

    def hideEvent(self, e):
        super().hideEvent(e)
        self._hidden_now = True
        self._vis_sync()
        self._viz_sync()
        self._ufuk_sync()

    def resizeEvent(self, e):
        super().resizeEvent(e)
        self.uwu.setGeometry(self.rect())
        if self.drag_glow.isVisible():
            self.drag_glow.setGeometry(self.rect())
        QTimer.singleShot(0, self._viz_place)          # yerleşim oturduktan sonra
        self.task_panel.place()
        wd = getattr(self, "when_done", None)
        if wd is not None:
            wd.place()
        self.toasts.layout()
        pill = getattr(self, "update_pill", None)
        if pill is not None:
            pill.place()

    # ------------------------------------------------------------------ ffmpeg
    def ensure_ffmpeg(self) -> bool:
        if find_ffmpeg():
            return True
        if sys.platform != "win32":   # Linux: FFmpeg dağıtımın paket yöneticisinden kurulur
            dialogs.info(self, t("ffmpeg.missing_title"), t("ffmpeg.linux_install"))
            return False
        pick = dialogs.ask(self, t("ffmpeg.missing_title"), t("ffmpeg.missing_body"),
                           [("install", t("ffmpeg.install_now"), "primary"), ("cancel", t("common.cancel"), "cancel")],
                           default="install")
        if pick == "install":
            self.show_page("settings")
            page = self.pages.get("settings")
            if page and hasattr(page, "install_ffmpeg"):
                QTimer.singleShot(100, page.install_ffmpeg)
        return False

    # ------------------------------------------------------------------ üst şerit / çerçeve
    def _install_frame(self):
        """Windows: yerli mesaj işleyici (stiller her gösterişte yeniden uygulanır). Linux: sistem taşıma/boyut."""
        if self.title_strip is None:
            return
        plat = QApplication.platformName()
        if self._frame is None:
            if sys.platform == "win32" and plat == "windows":
                self._frame = winframe.WinFrame(self, self.caption_at, self.title_strip)
            elif sys.platform.startswith("linux") and plat in ("xcb", "wayland") and self.windowHandle():
                self._frame = winframe.LinuxFrame(self, self.caption_at)
        if isinstance(self._frame, winframe.WinFrame):
            self._frame.apply()

    def caption_at(self, pos: QPoint) -> str:
        """Pencere içi nokta: 'max' (büyüt düğmesi), 'caption' (tutup taşınır: şeridin boş yeri, logo alanı) ya da
        'client' (diğer her şey — düğmeler, arama kutusu, şeridin üstündeki rozet …)."""
        strip = self.title_strip
        if strip is None:
            return "client"
        from .widgets.titlebar import CaptionButton

        w = self.childAt(pos)
        node = w
        while node is not None and node is not self:
            if isinstance(node, CaptionButton):
                return "max" if node.kind == "max" else "client"
            node = node.parentWidget()
        if w is strip:
            return "caption"
        brand = self.sidebar.brand
        if w is not None and (w is self.sidebar or w is brand or brand.isAncestorOf(w)):
            if self.sidebar.mapFrom(self, pos).y() < brand.geometry().bottom():
                return "caption"
        return "client"

    def _caption_command(self, kind: str):
        if isinstance(self._frame, winframe.WinFrame):
            self._frame.command(kind)               # Windows: WM_SYSCOMMAND (yerli düğmeyle aynı yol)
        elif kind == "min":
            self.showMinimized()
        elif kind == "max":
            self.showNormal() if self.isMaximized() else self.showMaximized()
        elif kind == "close":
            self.close()

    def nativeEvent(self, event_type, message):
        frame = getattr(self, "_frame", None)
        if isinstance(frame, winframe.WinFrame):
            r = frame.handle(int(message))
            if r is not None:
                return r
        return super().nativeEvent(event_type, message)

    # ------------------------------------------------------------------ kapanış
    def _fade_close(self) -> bool:
        """Pencere küt diye kaybolmasın: ~200 ms'de solar, büyük değilse 8 px aşağı süzülür; bitince gerçekten kapanır.
        Başlatıldıysa True. Animasyonlar kapalı / Wayland (pencere opaklığı yok) / güncelleme / gizli pencere: hayır."""
        plat = QApplication.platformName()
        if (not settings.get("animations") or getattr(self, "_updating", False) or not self.isVisible()
                or self.isMinimized() or plat in ("offscreen", "minimal") or plat.startswith("wayland")):
            return False
        from .widgets.feel import Tween

        self._close_geo = bytes(self.saveGeometry().toHex()).decode()     # süzülmeden ÖNCEKİ yer kaydedilir
        p0, drift = self.pos(), 0 if self.isMaximized() else 8
        o0 = self.windowOpacity()

        def step(t):
            k = t * t
            self.setWindowOpacity(o0 * (1.0 - k))
            if drift:
                self.move(p0.x(), p0.y() + int(drift * k))

        def done():
            self._close_ready = True
            self.close()

        self._close_tw = tw = Tween(self, 200, step)
        tw.finished.connect(done)
        tw.start()
        return True

    def closeEvent(self, e):
        tw = getattr(self, "_close_tw", None)
        if tw is not None and tw.isRunning():           # zaten solarak kapanıyor
            e.ignore()
            return
        if getattr(self, "_close_ready", False):        # solma bitti: soru zaten soruldu
            self._finish_close(e)
            return
        if self._tray_hide_wanted():                    # X: tepsiye küçül, işler sürsün (soru yok)
            e.ignore()
            self._hide_to_tray()
            return
        busy = [] if getattr(self, "_updating", False) else [p for p in self.pages.values() if p.busy()]
        if busy:
            pick = dialogs.ask(self, APP_NAME, t("close.busy", n=len(busy)),
                               [("quit", t("close.quit"), "danger"), ("cancel", t("common.cancel"), "cancel")])
            if pick != "quit":
                self._quitting = False
                e.ignore()
                return
        if self._fade_close():
            e.ignore()
            return
        self._finish_close(e)

    def cleanup(self):
        """Çıkış temizliği (tek sefer): sayfalar kapanır, ayarlar diske yazılır, geçici klasör silinir, tepsi simgesi
        kalkar. Normal kapanışta _finish_close, tepsideyken oturum kapanışı / dışarıdan quit'te aboutToQuit çağırır."""
        if getattr(self, "_cleaned", False):
            return
        self._cleaned = True
        for p in self.pages.values():
            try:
                p.shutdown()
            except Exception:
                pass
        try:
            self.backdrop.set_viz_enabled(False)        # dinleme iş parçacığı dursun
        except Exception:
            pass
        settings.set("geometry", getattr(self, "_close_geo", None) or bytes(self.saveGeometry().toHex()).decode())
        settings.save()                                 # bekleyen (400 ms gecikmeli) yazma da kaybolmasın
        shutil.rmtree(data_dir() / "temp", ignore_errors=True)
        if self.tray is not None:
            self.tray.hide()                            # yoksa tepside hayalet simge kalır

    def _finish_close(self, e):
        self.cleanup()
        super().closeEvent(e)
        QTimer.singleShot(0, QApplication.quit)         # run() son pencere kapanınca çıkmaz (tepsi için)
