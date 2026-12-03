"""Araç başına kayıtlı ayarlar: 'Discord 10 MB' gibi bir isimle saklanır, sayfa başlığındaki menüden tek tıkla
geri gelir.

Anlık görüntü sayfanın kendi alanlarından (self.codec, self.crf ...) ADIYLA alınır, sırayla değil: sürüm değişip
bir ayar eklense / kalksa eski kayıt yanlış kutuya düşmez, artık olmayan ad atlanır. Seçim kutusunda değer (yoksa
yazı, o da yoksa sıra) saklanır. Dosyaya özel alanlar (adres, başlangıç / bitiş zamanı, iz seçimi) kaydedilmez.
Gelişmiş moddaki kodlama paneli kendi seçenekleriyle tek parça saklanır; onun ★ ön ayarlarından ayrıdır
(settings['tool_presets'] ↔ settings['user_presets']).

Geri yüklerken sıra önemli: önce mod / bölmeli seçiciler (görünen kutuları değiştirirler), sonra seçim kutuları,
sayılar, sürgüler, anahtarlar, en son kodlama paneli. Sayfa gizli bir durum tutuyorsa (Upscaler'da 'sürgüye elle
dokunuldu mu') preset_extra() / apply_preset_extra(d) ile kendisi ekler."""
from PySide6.QtCore import QPoint, Qt
from PySide6.QtWidgets import QAbstractButton, QAbstractSpinBox, QComboBox, QInputDialog, QLineEdit, QMenu, \
    QPushButton, QSlider

from ..i18n import i18n, t
from ..settings import settings

TOOLS = ("download", "convert", "compress", "cut", "speed", "vertical", "gif", "interpolate", "upscale",
         "subtitles", "vocals", "images", "bgremove")
KEY = "tool_presets"
MAX_NAME = 40
MAX_PER_TOOL = 30
SKIP = {"subtitles": {"track"}, "cut": {"vol"}}     # o dosyanın ses izi / önizleme oynatıcısının sesi
LINES = {"download": {"sub_langs"}, "gif": {"per_in"}}     # kaydedilen yazı alanları (gerisi dosyaya özel)
PER_FILE = ("audio_keep", "subs_keep", "ext_subs")         # kodlama panelinde dosyaya özel seçenekler
ORDER = {"seg": 0, "combo": 1, "spin": 2, "slider": 3, "val": 3, "line": 4, "check": 5, "enc": 6}


def _kind(page, name: str, w) -> str:
    from .basic import Segmented
    from .encode_panel import EncodePanel
    from .forms import ValueSlider

    if name.startswith("_") or name in SKIP.get(page.pid, ()):
        return ""
    if isinstance(w, EncodePanel):
        return "enc"
    if callable(getattr(w, "preset_value", None)) and callable(getattr(w, "set_preset_value", None)):
        return "val"                        # kendi değerini söyleyen özel kutu (ör. renk yuvarlakları)
    if isinstance(w, Segmented):
        return "seg"
    if isinstance(w, QComboBox):
        return "combo"
    if isinstance(w, (ValueSlider, QSlider)):
        return "slider"
    if isinstance(w, QAbstractSpinBox) and hasattr(w, "value"):
        return "spin"
    if isinstance(w, QAbstractButton) and w.isCheckable():
        return "check"
    if isinstance(w, QLineEdit) and name in LINES.get(page.pid, ()):
        return "line"
    return ""


def _plain(v):
    return v if isinstance(v, (str, int, float, bool)) or v is None else None


def snapshot(page) -> dict:
    out = {}
    for name, w in vars(page).items():
        k = _kind(page, name, w)
        if not k:
            continue
        if k == "enc":
            o = dict(w.options())
            for p in PER_FILE:
                o.pop(p, None)
            out[name] = {"k": k, "v": o}
        elif k == "seg":
            out[name] = {"k": k, "v": w.index()}
        elif k == "combo":
            out[name] = {"k": k, "d": _plain(w.currentData()), "t": w.currentText(), "i": w.currentIndex()}
        elif k == "slider":
            out[name] = {"k": k, "v": (w.slider if hasattr(w, "slider") else w).value()}
        elif k == "spin":
            out[name] = {"k": k, "v": w.value()}
        elif k == "check":
            out[name] = {"k": k, "v": w.isChecked()}
        elif k == "line":
            out[name] = {"k": k, "v": w.text()}
        elif k == "val":
            out[name] = {"k": k, "v": w.preset_value()}
    extra = getattr(page, "preset_extra", None)
    if callable(extra):
        out["_extra"] = extra()
    return out


def _combo(w: QComboBox, s: dict):
    i = -1
    if s.get("d") is not None:
        i = w.findData(s["d"])
    if i < 0 and s.get("t"):
        i = w.findText(s["t"])
    if i < 0 and s.get("d") is None and isinstance(s.get("i"), int) and 0 <= s["i"] < w.count():
        i = s["i"]                  # değersiz, sabit listeli kutu (çeviri dili değişmiş olabilir)
    if i >= 0 and i != w.currentIndex():
        w.setCurrentIndex(i)


def apply(page, snap: dict) -> int:
    """Kaydı sayfaya uygular; uygulanan alan sayısını döndürür."""
    items = [(n, s) for n, s in snap.items() if isinstance(s, dict) and not n.startswith("_")]
    items.sort(key=lambda x: (ORDER.get(x[1].get("k"), 9), x[0] != "mode", x[0]))
    segs, done = [], 0
    for name, s in items:
        w = getattr(page, name, None)
        k = s.get("k")
        if w is None or _kind(page, name, w) != k:
            continue                        # bu sürümde yok ya da türü değişmiş: dokunma
        try:
            if k == "seg":
                i = int(s["v"])
                if 0 <= i < len(w.buttons):
                    if i != w.index():
                        w.set_index(i)
                        w.changed.emit(i)       # sayfa tıklanmış gibi tepki versin (görünen kutular)
                    segs.append((w, i))
            elif k == "combo":
                _combo(w, s)
            elif k == "slider":
                (w.slider if hasattr(w, "slider") else w).setValue(int(s["v"]))
            elif k == "spin":
                w.setValue(s["v"])
            elif k == "check":
                w.setChecked(bool(s["v"]))
            elif k == "line":
                w.setText(str(s["v"]))
            elif k == "val":
                w.set_preset_value(s["v"])
            elif k == "enc":
                _apply_enc(w, s["v"])
            done += 1
        except Exception:  # noqa: BLE001  (bozuk / eski kayıt: o alan atlanır)
            continue
    for w, i in segs:       # sonraki alanlar bir seçiciyi 'özel'e çevirdiyse kaydedilen hâli görünsün
        if w.index() != i:
            w.set_index(i)
    extra = getattr(page, "apply_preset_extra", None)
    if callable(extra) and isinstance(snap.get("_extra"), dict):
        try:
            extra(snap["_extra"])
        except Exception:  # noqa: BLE001
            pass
    return done


def _apply_enc(panel, o: dict):
    from .. import encode

    cur = panel.options()
    full = encode.make(**{k: v for k, v in o.items() if k not in PER_FILE})
    for p in PER_FILE:                          # o an açık dosyanın iz seçimleri korunur
        if p in cur:
            full[p] = cur[p]
    panel.set_options(full)
    panel.preset.setCurrentIndex(0)             # 'Özel': eski ★ ön ayarın adı yanlış görünmesin
    settings.set(panel.setting + "_preset", "")
    panel.btn_del.hide()
    panel._store()


# ------------------------------------------------------------------ kayıt deposu
def saved(pid: str) -> dict:
    allp = settings.get(KEY) or {}
    d = allp.get(pid) if isinstance(allp, dict) else None
    return dict(d) if isinstance(d, dict) else {}


def _write(pid: str, d: dict):
    allp = dict(settings.get(KEY) or {})
    if d:
        allp[pid] = d
    else:
        allp.pop(pid, None)
    settings.set(KEY, allp)


def save(page, name: str) -> bool:
    """Kaydeder; aynı isim varsa üstüne yazar. Yeni mi (True) güncelleme mi (False)."""
    d = saved(page.pid)
    new = name not in d
    if new and len(d) >= MAX_PER_TOOL:
        d.pop(next(iter(d)))                    # en eskisi gider
    d[name] = snapshot(page)
    _write(page.pid, d)
    return new


def delete(pid: str, name: str):
    """Siler; geri alınabilsin diye silinen kaydı ve eski sırayı döndürür."""
    d = saved(pid)
    order = list(d)
    snap = d.pop(name, None)
    _write(pid, d)
    return snap, order


def restore(pid: str, name: str, snap: dict, order: list):
    """Geri al: silinen kaydı aynen (sayfanın o anki hâlini değil) eski sırasına koyar. Bu arada aynı adla yeni
    bir kayıt yapıldıysa ona dokunmaz."""
    d = saved(pid)
    if name in d or not isinstance(snap, dict):
        return
    d[name] = snap
    rank = {k: i for i, k in enumerate(order)}
    _write(pid, dict(sorted(d.items(), key=lambda kv: rank.get(kv[0], len(rank)))))


# ------------------------------------------------------------------ başlıktaki düğme
class PresetButton(QPushButton):
    """'Kayıtlı ayarlar' (sonunda ok simgesi): kaydet / uygula / sil menüsü."""

    def __init__(self, page):
        super().__init__()
        self.page = page
        self.setObjectName("Tool")
        self.setCursor(Qt.CursorShape.PointingHandCursor)
        from .. import icons

        icons.apply(self, "save", 15, "text")
        self.clicked.connect(self._open)
        i18n.bind(self, lambda w: (w.setText("  " + t("tp.button")), w.setToolTip(t("tp.tip"))))
        from .basic import chevron

        chevron(self)

    def _menu(self) -> QMenu:
        m = QMenu(self)
        m.addAction(t("tp.save"), self._save)
        d = saved(self.page.pid)
        m.addSeparator()
        if not d:
            a = m.addAction(t("tp.none"))
            a.setEnabled(False)
            return m
        for name in sorted(d, key=str.casefold):
            m.addAction("★  " + name, lambda n=name: self._apply(n))
        m.addSeparator()
        dm = m.addMenu(t("tp.delete"))
        for name in sorted(d, key=str.casefold):
            dm.addAction(name, lambda n=name: self._delete(n))
        return m

    def _open(self):
        self._m = self._menu()
        self._m.exec(self.mapToGlobal(QPoint(0, self.height() + 4)))

    def _ask_name(self) -> str:
        name, ok = QInputDialog.getText(self, t("tp.name_title"), t("tp.name"))
        return (name or "").strip()[:MAX_NAME] if ok else ""

    def _save(self):
        name = self._ask_name()
        if not name:
            return
        new = save(self.page, name)
        from ..notify import notify

        notify(t("tp.saved" if new else "tp.updated", name=name), "", "success", sound=False)

    def _apply(self, name: str):
        snap = saved(self.page.pid).get(name)
        if not isinstance(snap, dict):
            return
        apply(self.page, snap)
        from ..notify import notify

        notify(t("tp.applied", name=name), "", "info", sound=False)

    def _delete(self, name: str):
        pid = self.page.pid
        snap, order = delete(pid, name)
        from ..notify import notify

        notify(t("tp.deleted", name=name), "", "info", sound=False,
               action=(t("common.undo"), lambda: restore(pid, name, snap, order)))
