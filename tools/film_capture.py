"""Tanıtım filmi için GERÇEK uygulama sahneleri: ekran kartında Ufuk, senaryolu (sahte) imleç, kare kare kayıt.

    python tools/film_capture.py   →  build/film/scenes/<sahne>/00000.jpg … + build/film/scenes.json

scenes.json: her sahnenin kare zamanları (sn) ve olay anları (damla bırakıldı, iş bitti…). Film (make_film.py) ve
müzik (film_audio.py) bu anlara hizalanır. Kişisel bilgi yok: İngilizce arayüz, geçici ayar klasörü, pano boş görünür.
"""
import json
import math
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
BASE = ROOT / "build" / "film"
SCENES = BASE / "scenes"
W, H = 1440, 900


def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def main():
    # ÖNCE geçici ayar klasörü: amara'dan herhangi bir şey (film_clip → amara.ffmpeg → settings) yüklenmeden.
    # Yoksa ayarlar geliştiricinin gerçek dosyasından okunur, çıkışta oraya yazılır, çıktılar masaüstüne gider.
    data = BASE / "appdata"
    shutil.rmtree(data, ignore_errors=True)
    shutil.rmtree(SCENES, ignore_errors=True)
    (data / "AmaraSuite").mkdir(parents=True)
    work = BASE / "out"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    (data / "AmaraSuite" / "settings.json").write_text(json.dumps({
        "language": "en", "animations": True, "particles": False, "visualizer": False, "ufuk": True, "glass": True,
        "glass_box": True, "output_dir": str(work), "ui_sounds": False, "system_notify": False, "welcomed": True,
        "update_checked": time.time(), "start_page": "home", "smoothness": "natural", "live_bg": False}),
        encoding="utf-8")
    os.environ["APPDATA"] = str(data)
    assert "amara.settings" not in sys.modules, "amara ayarları geçici klasörden önce yüklenmiş"
    import film_clip

    clip = film_clip.make()
    from amara.paths import data_dir
    from amara.settings import settings as _s

    assert data_dir() == data / "AmaraSuite" and _s.get("output_dir") == str(work), "geçici ayarlar kullanılmıyor"
    os.environ.pop("QT_QPA_PLATFORM", None)
    from PySide6 import QtGui
    from PySide6.QtCore import QEvent, QMimeData, QPoint, QPointF, Qt, QUrl
    from PySide6.QtGui import QDragMoveEvent, QMouseEvent
    from PySide6.QtWidgets import QApplication

    app = QApplication(sys.argv)
    from amara import fonts, sounds
    from amara.i18n import i18n

    fonts.init()
    i18n.set_language("en")
    sounds.play = lambda *a, **k: None
    QtGui.QClipboard.text = lambda self, *a: ""
    from amara.main_window import MainWindow

    fake = [QPoint(-20000, -20000)]
    QtGui.QCursor.pos = staticmethod(lambda: fake[0])
    win = MainWindow()
    win.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
    bd = win.backdrop
    win._ufuk_sync = lambda *a: bd.set_ufuk(True, True)
    win.resize(W, H)
    win.move(-6000, -6000)
    win.show()

    def pump(s):
        end = time.time() + s
        while time.time() < end:
            app.processEvents()
            time.sleep(0.002)

    def glob(w, fx, fy):
        return w.mapToGlobal(QPoint(int(w.width() * fx), int(w.height() * fy)))

    def lerp_pt(a, b, k):
        return QPoint(int(a.x() + (b.x() - a.x()) * k), int(a.y() + (b.y() - a.y()) * k))

    pool = ThreadPoolExecutor(6)
    meta = {}

    def record(name, step, until):
        """step(t, ev) her karede sahneyi ilerletir; until(t, ev) True olunca kayıt biter."""
        folder = SCENES / name
        folder.mkdir(parents=True)
        frames, ev, futs = [], {}, []
        t0 = time.perf_counter()
        while True:
            t = time.perf_counter() - t0
            if until(t, ev):
                break
            step(t, ev)
            app.processEvents()
            img = win.grab().toImage()
            futs.append(pool.submit(img.save, str(folder / f"{len(frames):05d}.jpg"), "JPG", 93))
            frames.append(round(time.perf_counter() - t0, 4))
        for f in futs:
            f.result()
        fps = len(frames) / max(0.01, frames[-1]) if frames else 0
        meta[name] = {"frames": frames, "events": ev}
        print(f"{name}: {len(frames)} frames, {fps:.1f} fps, events {ev}", flush=True)

    pump(5.0)
    print("GPU layer:", type(bd._orb).__name__, flush=True)
    home = win.pages["home"]
    stage = home.stage

    # ------------------------------------------------------------- 1) ışık fareyi izler (cam kutunun alt kenarı)
    a, b, c = glob(stage, -0.05, 1.10), glob(stage, 0.80, 1.02), glob(stage, 0.62, 0.70)

    def s1(t, ev):
        if t < 3.6:
            k = ease(t / 3.6)
            p = lerp_pt(a, b, k)
            fake[0] = QPoint(p.x(), int(p.y() + 30 * math.sin(k * math.pi)))
        else:
            fake[0] = lerp_pt(b, c, ease((t - 3.6) / 1.4))
    record("home_light", s1, lambda t, ev: t > 5.4)

    # ------------------------------------------------------------- 2) dosya damlası kutuya akar, menü açılır
    mime = QMimeData()
    mime.setUrls([QUrl.fromLocalFile(str(clip))])
    d0, d1 = glob(stage, 1.05, -0.25), glob(stage, 0.5, 0.52)

    def s2(t, ev):
        if t < 2.4:
            k = ease(t / 2.4)
            p = lerp_pt(d0, d1, k)
            p = QPoint(int(p.x() - 60 * math.sin(k * math.pi)), p.y())
            fake[0] = p
            wp = win.mapFromGlobal(p)
            if "drag" not in ev:
                ev["drag"] = round(t, 3)
                stage._set_drag(True)
            win._drag_event(QDragMoveEvent(wp, Qt.DropAction.CopyAction, mime, Qt.MouseButton.LeftButton,
                                           Qt.KeyboardModifier.NoModifier), "move")
        elif "drop" not in ev:
            ev["drop"] = round(t, 3)
            win._drag_event(None, "drop")
            stage._set_drag(False)
            bd.ufuk_wave(fake[0])
            stage.files.emit([str(clip)])
        else:
            fake[0] = lerp_pt(d1, glob(home.result, 0.3, 0.30), ease((t - ev["drop"]) / 2.5))
    record("home_drop", s2, lambda t, ev: "drop" in ev and t > ev["drop"] + 3.2)

    # ------------------------------------------------------------- 3) sıkıştırma: iş biter, parlama + sonuç anı
    win.show_page("compress")
    pump(0.8)
    cp = win.pages["compress"]
    cp.mode.buttons[0].click()                                                                   # Klasik: sade
    cp.level.buttons[1].click()                                                                  # Dengeli
    cp.drop.files.emit([str(film_clip.make_heavy())])                 # yüksek bit hızlı kopya: fark net görünsün
    pump(2.5)
    btn = cp.btn
    sa = cp.scroll_area.verticalScrollBar()

    def s3(t, ev):
        if t < 1.5:
            fake[0] = lerp_pt(glob(btn, 2.2, -1.5), glob(btn, 0.55, 0.5), ease(t / 1.5))
        elif "start" not in ev:
            ev["start"] = round(t, 3)
            cp.start()
        elif "finish" not in ev:
            if cp.bar.result is not None and cp.bar.result.isVisible() and not (cp.job and cp.job.isRunning()):
                ev["finish"] = round(t, 3)
                ev["_v0"] = sa.value()
        else:
            k = ease((t - ev["finish"] - 0.35) / 1.1)          # sonuca doğru yumuşak kaydır
            res = cp.bar.result
            target = min(sa.maximum(), res.mapTo(cp.scroll_area.widget(), QPoint(0, 0)).y() - 140)
            sa.setValue(int(ev["_v0"] + (target - ev["_v0"]) * k))
            fake[0] = lerp_pt(glob(btn, 0.55, 0.5), glob(res, 0.5, 0.05), k)
    record("compress", s3, lambda t, ev: ("finish" in ev and t > ev["finish"] + 3.0) or t > 60)
    meta["compress"]["events"].pop("_v0", None)

    # ------------------------------------------------------------- 4) kes & kırp: zaman çizelgesinde cam büyüteç
    win.show_page("cut")
    pump(0.8)
    cut = win.pages["cut"]
    cut.drop.files.emit([str(clip)])
    pump(4.0)
    cut.player.setPosition(4200)
    cut.player.play()
    pump(1.0)
    cut.player.pause()
    pump(2.5)
    tl = cut.timeline
    cut.scroll_area.ensureWidgetVisible(tl, 0, 40)
    pump(0.6)
    ar = tl._area()

    def tl_pt(fx):
        return QPointF(ar.left() + ar.width() * fx, ar.center().y())

    def send(kind, fx, buttons):
        p = tl_pt(fx)
        e = QMouseEvent(kind, p, QPointF(tl.mapToGlobal(p.toPoint())), Qt.MouseButton.LeftButton
                        if kind != QEvent.Type.MouseMove else Qt.MouseButton.NoButton, buttons,
                        Qt.KeyboardModifier.NoModifier)
        QApplication.sendEvent(tl, e)

    def s4(t, ev):
        fx = 0.28 + 0.44 * ease((t - 0.7) / 3.0)
        fake[0] = tl.mapToGlobal(tl_pt(fx).toPoint() + QPoint(0, 26))
        if t >= 0.7 and "press" not in ev:
            ev["press"] = round(t, 3)
            send(QEvent.Type.MouseButtonPress, fx, Qt.MouseButton.LeftButton)
        elif "press" in ev and t < 3.9:
            send(QEvent.Type.MouseMove, fx, Qt.MouseButton.LeftButton)
        elif t >= 3.9 and "release" not in ev:
            ev["release"] = round(t, 3)
            send(QEvent.Type.MouseButtonRelease, fx, Qt.MouseButton.NoButton)
    record("cut", s4, lambda t, ev: t > 5.0)

    # ------------------------------------------------------------- 5) indirme: bağlantı yazılır, H.264 açık
    win.show_page("download")
    pump(0.9)
    dl = win.pages["download"]
    dl.url.clear()
    url = "https://youtu.be/aqz-KE-bpKQ"

    def s5(t, ev):
        n = int(max(0.0, t - 0.5) / 0.045)
        if n and dl.url.text() != url[:n]:
            dl.url.setText(url[:min(n, len(url))])
            ev.setdefault("typing", round(t, 3))
        fake[0] = lerp_pt(glob(dl.url, 0.85, 2.0), glob(dl.h264, 0.5, 0.5), ease((t - 1.8) / 1.6))
    record("download", s5, lambda t, ev: t > 4.4)

    (BASE / "scenes.json").write_text(json.dumps({"size": [W, H], "scenes": meta}, indent=1), encoding="utf-8")
    pool.shutdown()
    win.close()
    app.quit()
    print("ok:", BASE / "scenes.json")


if __name__ == "__main__":
    main()
