"""Shorts (dikey kısa tanıtım) için GERÇEK uygulama kayıtları: ekran kartında Ufuk, senaryolu imleç, kare kare kayıt.

    python tools/shorts_capture.py upscale     →  build/shorts/upscale/cap/00000.jpg … + cap.json

cap.json: her karenin zamanı, imlecin pencere içindeki yeri, o karede önemli parçaların dikdörtgenleri (montajdaki
'kamera' bunlara zoom yapar) ve olay anları (bıraktı, tıkladı, bitti). Kişisel bilgi yok: İngilizce arayüz, geçici
ayar klasörü. Modeller kullanıcının veri klasöründen kopyalanır (yeniden indirilmez).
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
BASE = ROOT / "build" / "shorts"
W, H = 1440, 900
USER_DATA = Path(os.environ.get("LOCALAPPDATA", "")) / "Packages" / \
    "PythonSoftwareFoundation.Python.3.13_qbz5n2kfra8p0" / "LocalCache" / "Roaming" / "AmaraSuite"


def ease(x):
    x = max(0.0, min(1.0, x))
    return x * x * (3 - 2 * x)


def setup(name: str, models=(), extra=None):
    """Geçici ayar klasörü + çıktı klasörü. amara'dan hiçbir şey yüklenmeden ÖNCE çağrılır. extra: ek ayarlar."""
    root = BASE / name
    data, out, cap = root / "appdata", root / "out", root / "cap"
    for d in (data, out, cap):
        shutil.rmtree(d, ignore_errors=True)
    (data / "AmaraSuite" / "ai").mkdir(parents=True)
    out.mkdir(parents=True)
    cap.mkdir(parents=True)
    for m in models:
        src = USER_DATA / "ai" / m
        if src.is_file():
            shutil.copy2(src, data / "AmaraSuite" / "ai" / m)
    (data / "AmaraSuite" / "settings.json").write_text(json.dumps({
        "language": "en", "animations": True, "particles": False, "visualizer": False, "ufuk": True, "glass": True,
        "glass_box": True, "output_dir": str(out), "ui_sounds": False, "system_notify": False, "welcomed": True,
        "update_checked": time.time(), "start_page": "home", "smoothness": "natural", "live_bg": False,
        **(extra or {})}), encoding="utf-8")
    os.environ["APPDATA"] = str(data)
    os.environ.pop("QT_QPA_PLATFORM", None)
    assert "amara.settings" not in sys.modules, "amara ayarları geçici klasörden önce yüklenmiş"
    return root, out, cap


class Rig:
    """Pencere + sahte imleç + kare kaydı."""

    def __init__(self, cap: Path):
        from PySide6 import QtGui
        from PySide6.QtCore import QPoint, Qt
        from PySide6.QtWidgets import QApplication

        self.app = QApplication(sys.argv)
        from amara import fonts, sounds
        from amara.i18n import i18n

        fonts.init()
        i18n.set_language("en")
        sounds.play = lambda *a, **k: None
        QtGui.QClipboard.text = lambda self, *a: ""
        from amara.main_window import MainWindow

        self.QPoint = QPoint
        self.fake = [QPoint(-20000, -20000)]
        QtGui.QCursor.pos = staticmethod(lambda: self.fake[0])
        self.win = MainWindow()
        self.win.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        bd = self.win.backdrop
        self.win._ufuk_sync = lambda *a: bd.set_ufuk(True, True)
        self.win.resize(W, H)
        self.win.move(-6000, -6000)
        self.win.show()
        self.cap = cap
        self.pool = ThreadPoolExecutor(6)
        self.pump(5.0)
        print("GPU layer:", type(bd._orb).__name__, flush=True)

    def pump(self, s):
        end = time.time() + s
        while time.time() < end:
            self.app.processEvents()
            time.sleep(0.002)

    def at(self, w, fx, fy):
        """Bir widget'ın içindeki oransal nokta (ekran koordinatı)."""
        return w.mapToGlobal(self.QPoint(int(w.width() * fx), int(w.height() * fy)))

    def rect(self, w):
        if w is None or not w.isVisible():
            return None
        p = w.mapTo(self.win, self.QPoint(0, 0))
        return [p.x(), p.y(), w.width(), w.height()]

    def record(self, step, until, parts):
        """step(t, ev) her karede sahneyi ilerletir; until(t, ev) True olunca biter. parts(): {ad: widget}."""
        frames, cursor, rects, ev, futs = [], [], [], {}, []
        t0 = time.perf_counter()
        while True:
            t = time.perf_counter() - t0
            if until(t, ev):
                break
            step(t, ev)
            self.app.processEvents()
            img = self.win.grab().toImage()
            futs.append(self.pool.submit(img.save, str(self.cap / f"{len(frames):05d}.jpg"), "JPG", 94))
            frames.append(round(time.perf_counter() - t0, 4))
            c = self.win.mapFromGlobal(self.fake[0])
            cursor.append([c.x(), c.y()])
            rects.append({k: self.rect(w) for k, w in parts().items()})
        for f in futs:
            f.result()
        print(f"{len(frames)} frames, {len(frames) / max(0.01, frames[-1]):.1f} fps, events {ev}", flush=True)
        return {"size": [W, H], "frames": frames, "cursor": cursor, "rects": rects, "events": ev}

    def done(self, meta):
        (self.cap.parent / "cap.json").write_text(json.dumps(meta), encoding="utf-8")
        self.pool.shutdown()
        self.win.close()
        self.app.quit()


def lerp(a, b, k, P):
    return P(int(a.x() + (b.x() - a.x()) * k), int(a.y() + (b.y() - a.y()) * k))


# ================================================================================================= sahneler
def scene_upscale():
    root, out, cap = setup("upscale", models=("RealESRGAN_x4plus.pth", "realesr-general-x4v3.pth"))
    src = ROOT / "build" / "promo" / "upscale" / "tiger_low.png"
    assert src.exists(), "önce build/promo/upscale/tiger_low.png (promo_upscale_prep)"
    work = out / "tiger.png"
    shutil.copy2(src, work)
    rig = Rig(cap)
    from PySide6.QtCore import QMimeData, Qt, QUrl
    from PySide6.QtGui import QDragMoveEvent

    win, P = rig.win, rig.QPoint
    win.show_page("upscale")
    rig.pump(1.2)
    pg = win.pages["upscale"]
    sa = pg.scroll_area.verticalScrollBar()
    mime = QMimeData()
    mime.setUrls([QUrl.fromLocalFile(str(work))])
    d0, d1 = rig.at(pg.drop, 1.25, -0.4), rig.at(pg.drop, 0.5, 0.55)

    def parts():
        res = getattr(pg.bar, "result", None)
        return {"drop": pg.drop, "chip": pg.chip, "preset": pg.preset, "scale": pg.scale, "compare": pg.pv_card,
                "view": pg.compare, "preview": pg.pv_btn, "start": pg.btn, "bar": pg.bar, "result": res}

    def scroll_to(widget, k, ev, key):
        if key not in ev:
            ev[key] = sa.value()
        target = min(sa.maximum(), max(0, widget.mapTo(pg.scroll_area.widget(), P(0, 0)).y() - 120))
        sa.setValue(int(ev[key] + (target - ev[key]) * ease(k)))

    def step(t, ev):
        if t < 0.6:
            rig.fake[0] = P(-20000, -20000)
        elif t < 2.4:                                       # dosya sağdan sürüklenir, kutuya bırakılır
            k = ease((t - 0.6) / 1.8)
            p = lerp(d0, d1, k, P)
            rig.fake[0] = P(int(p.x() - 50 * math.sin(k * math.pi)), p.y())
            ev.setdefault("drag", round(t, 3))
            win._drag_event(QDragMoveEvent(win.mapFromGlobal(rig.fake[0]), Qt.DropAction.CopyAction, mime,
                                           Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier), "move")
        elif "drop" not in ev:
            ev["drop"] = round(t, 3)
            win._drag_event(None, "drop")
            pg.drop.files.emit([str(work)])
        elif t < ev["drop"] + 1.9:                          # hazır ayar: Detail
            rig.fake[0] = lerp(d1, rig.at(pg.preset.buttons[4], 0.5, 0.55), ease((t - ev["drop"] - 0.3) / 1.4), P)
        elif "preset" not in ev:
            ev["preset"] = round(t, 3)
            pg.preset.buttons[4].click()
        elif t < ev["preset"] + 1.2:                        # boyut: 4×
            rig.fake[0] = lerp(rig.at(pg.preset.buttons[4], 0.5, 0.55), rig.at(pg.scale.buttons[2], 0.5, 0.55),
                               ease((t - ev["preset"] - 0.15) / 0.9), P)
        elif "scale" not in ev:
            ev["scale"] = round(t, 3)
            pg.scale.buttons[2].click()
        elif t < ev["scale"] + 1.3:                         # önizleme düğmesine git (kart görünür olsun)
            scroll_to(pg.pv_card, (t - ev["scale"] - 0.1) / 1.0, ev, "_s0")
            rig.fake[0] = lerp(rig.at(pg.scale.buttons[2], 0.5, 0.55), rig.at(pg.pv_btn, 0.5, 0.5),
                               ease((t - ev["scale"] - 0.2) / 1.0), P)
        elif "preview" not in ev:
            ev["preview"] = round(t, 3)
            pg.preview()
        elif "compare" not in ev:                           # yapay zekâ seçili bölgeyi büyütüyor
            rig.fake[0] = rig.at(pg.pv_btn, 0.5, 0.5)
            if pg.compare.has_images() and not (pg._pv_job is not None and pg._pv_job.isRunning()):
                ev["compare"] = round(t, 3)
        elif t < ev["compare"] + 1.4:                       # imleç ayırıcıya gider (giriş süpürmesi biter)
            tr = pg.compare._target()
            div = pg.compare.mapToGlobal(P(int(tr.left() + pg.compare.split * tr.width()), int(tr.center().y())))
            rig.fake[0] = lerp(rig.at(pg.pv_btn, 0.5, 0.5), div, ease((t - ev["compare"] - 0.3) / 1.0), P)
        elif t < ev["compare"] + 4.4:                       # ayırıcıyı sürükle: sola, sağa, ortaya
            k = (t - ev["compare"] - 1.4) / 3.0
            s = 0.5 - 0.36 * math.sin(k * 2 * math.pi) if k < 1 else 0.5
            tr = pg.compare._target()
            pg.compare.split = s
            pg.compare.update()
            rig.fake[0] = pg.compare.mapToGlobal(P(int(tr.left() + s * tr.width()), int(tr.center().y())))
            ev.setdefault("drag_split", round(t, 3))
        elif t < ev["compare"] + 6.0:                       # Başlat'a git
            scroll_to(pg.btn, (t - ev["compare"] - 4.4) / 1.0, ev, "_s1")
            rig.fake[0] = lerp(rig.at(pg.compare, 0.5, 0.5), rig.at(pg.btn, 0.5, 0.5),
                               ease((t - ev["compare"] - 4.5) / 1.3), P)
        elif "start" not in ev:
            ev["start"] = round(t, 3)
            pg.start()
        elif "finish" not in ev:
            res = getattr(pg.bar, "result", None)
            if res is not None and res.isVisible() and not pg.busy():
                ev["finish"] = round(t, 3)
        else:                                               # sonuca kaydır
            scroll_to(pg.bar, (t - ev["finish"] - 0.3) / 1.0, ev, "_s2")
            rig.fake[0] = lerp(rig.at(pg.btn, 0.5, 0.5), rig.at(pg.bar, 0.55, 0.3),
                               ease((t - ev["finish"] - 0.2) / 1.0), P)

    meta = rig.record(step, lambda t, ev: ("finish" in ev and t > ev["finish"] + 3.2) or t > 60, parts)
    meta["events"] = {k: v for k, v in meta["events"].items() if not k.startswith("_")}
    print("output:", [p.name for p in out.iterdir()])
    rig.done(meta)


def scene_fps():
    """FPS Booster: RIFE'ı BEN çalıştırmıyorum (indirilen ikili). Sayfa gerçek; Başlat'ta iş yerine sahnelenmiş bir
    ilerleme oynar ve sonuç olarak kullanıcının uygulamada RIFE 4× ile ürettiği gerçek dosya gösterilir."""
    fps_dir = ROOT / "build" / "promo" / "fps"
    src, real = fps_dir / "horses_30fps.mp4", fps_dir / "horses_30fps_120fps.mp4"
    assert src.exists() and real.exists(), "önce build/promo/fps/horses_30fps*.mp4"
    root, out, cap = setup("fps", extra={"rife_gpus": [[-1, "CPU"]],          # boş değil: GPU testi (RIFE) çalışmaz
                                         "interp": {"engine": "rife", "mult": 2, "target_fps": 0}})
    work = out / "horses.mp4"
    shutil.copy2(src, work)
    rig = Rig(cap)
    from PySide6.QtCore import QMimeData, Qt, QUrl
    from PySide6.QtGui import QDragMoveEvent

    import amara.pages.interpolate as ip
    from amara import rife
    from amara.i18n import t
    from amara.jobs import Job
    from amara.workers import InterpolateJob, _result

    class StagedInterp(Job):
        title_key = InterpolateJob.title_key

        def __init__(self, path, opts):
            super().__init__()
            self.src, self.o = Path(path), opts

        def work(self):
            self.log.emit(t("interp.extracting"))
            for i in range(80):
                time.sleep(0.045)
                self.check()
                self.set_progress(i / 80)
            dst = self.src.with_name(f"{self.src.stem}_120fps.mp4")
            shutil.copy2(real, dst)
            return _result(dst), str(dst)        # süre yazılmaz: sahnelenmiş ilerlemenin süresi gerçek değil

    def no_test(*a, **k):
        raise RuntimeError("RIFE testi kayıtta çalışmamalı")

    rife.find_rife = lambda: Path("rife-ncnn-vulkan.exe")
    ip.RifeTestJob = no_test
    ip.InterpolateJob = StagedInterp

    win, P = rig.win, rig.QPoint
    win.show_page("interpolate")
    rig.pump(1.2)
    pg = win.pages["interpolate"]
    pg.need_ffmpeg = lambda: True
    sa = pg.scroll_area.verticalScrollBar()
    mime = QMimeData()
    mime.setUrls([QUrl.fromLocalFile(str(work))])
    d0, d1 = rig.at(pg.drop, 1.25, -0.4), rig.at(pg.drop, 0.5, 0.55)
    four = pg.mult.buttons[2]

    def parts():
        res = getattr(pg.bar, "result", None)
        return {"drop": pg.drop, "chip": pg.chip, "engine": pg.engine, "mult": pg.mult, "plan": pg.plan,
                "start": pg.btn, "bar": pg.bar, "result": res}

    def scroll_to(widget, k, ev, key):
        if key not in ev:
            ev[key] = sa.value()
        target = min(sa.maximum(), max(0, widget.mapTo(pg.scroll_area.widget(), P(0, 0)).y() - 120))
        sa.setValue(int(ev[key] + (target - ev[key]) * ease(k)))

    def step(t_, ev):
        if t_ < 0.6:
            rig.fake[0] = P(-20000, -20000)
        elif t_ < 2.4:                                      # video sağdan sürüklenir, kutuya bırakılır
            k = ease((t_ - 0.6) / 1.8)
            p = lerp(d0, d1, k, P)
            rig.fake[0] = P(int(p.x() - 50 * math.sin(k * math.pi)), p.y())
            ev.setdefault("drag", round(t_, 3))
            win._drag_event(QDragMoveEvent(win.mapFromGlobal(rig.fake[0]), Qt.DropAction.CopyAction, mime,
                                           Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier), "move")
        elif "drop" not in ev:
            ev["drop"] = round(t_, 3)
            win._drag_event(None, "drop")
            pg.drop.files.emit([str(work)])
        elif t_ < ev["drop"] + 1.9:                         # 4×
            rig.fake[0] = lerp(d1, rig.at(four, 0.5, 0.55), ease((t_ - ev["drop"] - 0.3) / 1.4), P)
        elif "mult" not in ev:
            ev["mult"] = round(t_, 3)
            four.click()
        elif t_ < ev["mult"] + 1.2:                         # plan yazısı: 30 → 120 fps
            rig.fake[0] = rig.at(four, 0.5, 0.55)
        elif t_ < ev["mult"] + 2.6:                         # Başlat'a git
            scroll_to(pg.btn, (t_ - ev["mult"] - 1.2) / 1.0, ev, "_s0")
            rig.fake[0] = lerp(rig.at(four, 0.5, 0.55), rig.at(pg.btn, 0.5, 0.5),
                               ease((t_ - ev["mult"] - 1.3) / 1.2), P)
        elif "start" not in ev:
            ev["start"] = round(t_, 3)
            pg.start()
        elif "finish" not in ev:
            res = getattr(pg.bar, "result", None)
            if res is not None and res.isVisible() and not pg.busy():
                ev["finish"] = round(t_, 3)
        else:                                               # sonuca kaydır
            scroll_to(pg.bar, (t_ - ev["finish"] - 0.3) / 1.0, ev, "_s1")
            rig.fake[0] = lerp(rig.at(pg.btn, 0.5, 0.5), rig.at(pg.bar, 0.55, 0.3),
                               ease((t_ - ev["finish"] - 0.2) / 1.0), P)

    meta = rig.record(step, lambda t_, ev: ("finish" in ev and t_ > ev["finish"] + 3.2) or t_ > 40, parts)
    meta["events"] = {k: v for k, v in meta["events"].items() if not k.startswith("_")}
    print("plan:", pg.plan.text(), "| output:", [p.name for p in out.iterdir()])
    rig.done(meta)


SCENES = {"upscale": scene_upscale, "fps": scene_fps}

if __name__ == "__main__":
    SCENES[sys.argv[1] if len(sys.argv) > 1 else "upscale"]()
