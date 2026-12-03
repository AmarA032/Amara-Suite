"""Gerçek v3.0.0 uygulamasından temiz ekran görüntüleri çeker → marketing/screenshots/01..08.

Kullanıcının gerçek ayarlarına dokunmaz: tüm geçici veriler sistem temp klasöründe üretilir ve iş bitince silinir.

    python tools/make_screenshots.py
"""
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

OUT = ROOT / "marketing" / "screenshots"
W, H = 1440, 900


def main():
    # Gerçek ortamdan FFmpeg yolunu geçici APPDATA'ya geçmeden önce bul
    from amara.ffmpeg import find_ffmpeg

    ff_path = find_ffmpeg() or ""
    if not ff_path:
        raise SystemExit("FFmpeg bulunamadı: ekran görüntüleri için demo klibi üretilemiyor.")

    tmp = Path(tempfile.mkdtemp(prefix="amara_shots_"))
    try:
        data = tmp / "appdata"
        out_dir = tmp / "out"
        clips_dir = tmp / "clips"
        (data / "AmaraSuite").mkdir(parents=True)
        out_dir.mkdir(parents=True)
        clips_dir.mkdir(parents=True)

        import film_clip

        clip = film_clip.make(clips_dir / "Night Drive.mp4")
        heavy = film_clip.make_heavy(clips_dir / "City Lights.mp4")

        (data / "AmaraSuite" / "settings.json").write_text(json.dumps({
            "language": "en",
            "animations": False,
            "particles": False,
            "visualizer": False,
            "ufuk": True,
            "ufuk_shape": "sphere",
            "glass": True,
            "glass_box": True,
            "calm": False,
            "output_dir": str(out_dir),
            "ffmpeg_path": ff_path,
            "ui_sounds": False,
            "system_notify": False,
            "welcomed": True,
            "seen_version": "3.0.0",
            "update_checked": time.time(),
            "start_page": "home",
            "smoothness": "quality",
            "live_bg": False,
            "tool_use": {"download": 14, "compress": 11, "convert": 9, "upscale": 7, "bgremove": 6},
        }), encoding="utf-8")

        # amara.settings'i geçici APPDATA'dan okuması için temiz yeniden yükleme
        os.environ["APPDATA"] = str(data)
        os.environ.pop("QT_QPA_PLATFORM", None)
        for mod in list(sys.modules):
            if mod == "amara" or mod.startswith("amara."):
                del sys.modules[mod]

        from PySide6 import QtGui
        from PySide6.QtCore import QEvent, QPoint, QPointF, Qt
        from PySide6.QtGui import QMouseEvent
        from PySide6.QtWidgets import QApplication

        app = QApplication(sys.argv[:1])
        from amara import fonts, notify, sounds
        from amara.i18n import i18n
        from amara.paths import data_dir
        from amara.settings import settings

        assert data_dir() == data / "AmaraSuite", f"Geçici veri klasörü aktif değil: {data_dir()}"
        fonts.init()
        i18n.set_language("en")
        sounds.play = lambda *a, **k: None
        notify.notify = lambda *a, **k: None
        QtGui.QClipboard.text = lambda self, *a: ""

        from amara.main_window import MainWindow

        fake_cursor = [QPoint(-20000, -20000)]
        QtGui.QCursor.pos = staticmethod(lambda: fake_cursor[0])

        win = MainWindow()
        win.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        bd = win.backdrop
        win._ufuk_sync = lambda *a: bd.set_ufuk(True, True)
        win.resize(W, H)
        win.move(-6000, -6000)
        win.show()

        def pump(sec: float):
            end = time.perf_counter() + sec
            while time.perf_counter() < end:
                app.processEvents()
                time.sleep(0.01)

        def glob(w, fx: float, fy: float) -> QPoint:
            return w.mapToGlobal(QPoint(int(w.width() * fx), int(w.height() * fy)))

        def snap(name: str):
            OUT.mkdir(parents=True, exist_ok=True)
            pump(0.35)
            win.grab().toImage().save(str(OUT / name), "PNG")
            print("saved:", name, flush=True)

        pump(2.0)

        # 1) Home — cam kutunun alt kenarında yumuşak prizma parıltısı
        home = win.pages["home"]
        fake_cursor[0] = glob(home.stage, 0.62, 0.96)
        pump(1.2)
        snap("01_home.png")

        # 2) Home — dosya bırakıldı, akıllı aksiyonlar
        home.stage.files.emit([str(clip)])
        fake_cursor[0] = glob(home, 0.55, 0.50)
        pump(1.5)
        snap("02_home_actions.png")

        # 3) Video Downloader
        win.show_page("download")
        pump(0.6)
        dl = win.pages["download"]
        dl.url.setText("https://youtu.be/aqz-KE-bpKQ")
        fake_cursor[0] = glob(dl, 0.52, 0.60)
        pump(0.8)
        snap("03_downloader.png")

        # 4) Compressor — gerçek sıkıştırma + sonuç kartı
        win.show_page("compress")
        pump(0.6)
        cp = win.pages["compress"]
        cp.mode.buttons[0].click()
        cp.level.buttons[1].click()
        cp.drop.files.emit([str(heavy)])
        pump(2.0)
        cp.start()
        deadline = time.perf_counter() + 60
        while time.perf_counter() < deadline:
            app.processEvents()
            if cp.bar.result is not None and cp.bar.result.isVisible() and not (cp.job and cp.job.isRunning()):
                break
            time.sleep(0.02)
        pump(1.5)
        sa = cp.scroll_area.verticalScrollBar()
        if cp.bar.result is not None:
            target = min(sa.maximum(), cp.bar.result.mapTo(cp.scroll_area.widget(), QPoint(0, 0)).y() - 180)
            sa.setValue(max(0, target))
        fake_cursor[0] = glob(cp, 0.55, 0.55)
        pump(0.8)
        snap("04_compressor_result.png")

        # 5) Cut & Trim Studio — filmstrip + waveform + cam büyüteç
        win.show_page("cut")
        pump(0.6)
        cut = win.pages["cut"]
        cut.drop.files.emit([str(clip)])
        pump(3.2)
        cut.player.setPosition(4800)
        cut.player.play()
        pump(0.7)
        cut.player.pause()
        pump(1.6)
        tl = cut.timeline
        cut.scroll_area.ensureWidgetVisible(tl, 0, 40)
        pump(0.5)
        ar = tl._area()
        pt = QPointF(ar.left() + ar.width() * 0.48, ar.center().y())
        ev_down = QMouseEvent(QEvent.Type.MouseButtonPress, pt, QPointF(tl.mapToGlobal(pt.toPoint())),
                              Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier)
        QApplication.sendEvent(tl, ev_down)
        pump(0.5)
        snap("05_cut_trim.png")
        ev_up = QMouseEvent(QEvent.Type.MouseButtonRelease, pt, QPointF(tl.mapToGlobal(pt.toPoint())),
                            Qt.MouseButton.LeftButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier)
        QApplication.sendEvent(tl, ev_up)

        # 6) Vertical Video (9:16) — yeni araç + 9:16 kadraj önizleme
        win.show_page("vertical")
        pump(0.6)
        vt = win.pages["vertical"]
        vt.drop.files.emit([str(clip)])
        pump(2.4)
        fake_cursor[0] = glob(vt, 0.55, 0.68)
        pump(0.6)
        snap("06_vertical_video.png")

        # 7) AI Upscaler — temiz v3.0 menüsü, Pro rozetsiz
        win.show_page("upscale")
        pump(0.6)
        up = win.pages["upscale"]
        up.drop.files.emit([str(clip)])
        pump(2.0)
        fake_cursor[0] = glob(up, 0.45, 0.62)
        pump(0.6)
        snap("07_ai_upscaler.png")

        # 8) Settings — en üstte yeni Open source · GPL-3.0 kartı + Horizon görünüm ayarları
        settings.set("output_dir", r"C:\Users\Public\Videos")
        win.show_page("settings")
        pump(0.8)
        st = win.pages["settings"]
        st.scroll_area.verticalScrollBar().setValue(0)
        fake_cursor[0] = glob(st, 0.52, 0.72)
        pump(0.8)
        snap("08_settings.png")

        win.close()
        app.quit()
        print("All 8 v3.0.0 screenshots captured successfully.")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
