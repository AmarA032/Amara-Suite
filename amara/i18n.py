"""Çok dil desteği.

Metinler locales/<dil>.json dosyalarında düz anahtar -> metin olarak durur.
Eksik anahtar önce İngilizceye, o da yoksa anahtarın kendisine düşer.

    tr(label, "page.download.title")         -> metni koyar, dil değişince günceller
    tr_items(combo, ["a.key", "b.key"])      -> combobox öğelerini çevirir
    t("job.done", name="video.mp4")          -> o anki dilde metin döndürür
"""
import json
import sys
import weakref

from PySide6.QtCore import QLocale, QObject, Qt, Signal

from .paths import resource

LANGUAGES = [
    ("tr", "Türkçe"),
    ("en", "English"),
    ("de", "Deutsch"),
    ("es", "Español"),
    ("fr", "Français"),
    ("ru", "Русский"),
    ("ar", "العربية"),
    ("zh", "简体中文"),
    ("ja", "日本語"),
    ("ko", "한국어"),
]
RTL = {"ar"}
if sys.platform == "win32":
    CJK = {"zh": "Microsoft YaHei UI", "ja": "Yu Gothic UI", "ko": "Malgun Gothic"}  # Windows'un kendi fontları
else:  # Linux dağıtımlarının çoğunda Noto CJK hazır gelir
    CJK = {"zh": "Noto Sans CJK SC", "ja": "Noto Sans CJK JP", "ko": "Noto Sans CJK KR"}


def _read(code: str) -> dict:
    try:
        data = json.loads(resource("locales", f"{code}.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


class _I18n(QObject):
    changed = Signal()

    def __init__(self):
        super().__init__()
        self.lang = "en"
        self._strings: dict = {}
        self._fallback: dict = {}
        self._binds: list = []

    @staticmethod
    def detect() -> str:
        code = QLocale.system().name()[:2].lower()
        return code if code in dict(LANGUAGES) else "en"

    def set_language(self, code: str):
        if code not in dict(LANGUAGES):
            code = "en"
        if not self._fallback:
            self._fallback = _read("en")
        self.lang = code
        self._strings = self._fallback if code == "en" else _read(code)
        # sayı kutuları (10.0 MB / 10,0 MB) bilgisayarın bölge ayarına değil uygulamanın diline uysun;
        # Arapçada Batı rakamları kalsın (giriş yaparken karışmasın)
        QLocale.setDefault(QLocale("en" if code == "ar" else code))
        try:
            from PySide6.QtWidgets import QApplication

            app = QApplication.instance()
            if app:
                app.setLayoutDirection(
                    Qt.LayoutDirection.RightToLeft if code in RTL else Qt.LayoutDirection.LeftToRight
                )
        except Exception:
            pass
        self._apply()
        self.changed.emit()

    def t(self, key: str, /, **kw) -> str:
        s = self._strings.get(key) or self._fallback.get(key) or key
        if kw:
            try:
                s = s.format(**kw)
            except (KeyError, IndexError, ValueError):
                pass
        return s

    def refresh(self):
        """Bağlı tüm metin/font ayarlarını yeniden uygular (ör. stil sayfası yenilenince
        Qt harf aralığını eski haline döndürüyor; Arapçada harfler kopmasın)."""
        self._apply()

    # --- bağlama -----------------------------------------------------------
    def bind(self, obj, fn):
        self._binds.append((weakref.ref(obj), fn))
        fn(obj)

    def _apply(self):
        alive = []
        for ref, fn in self._binds:
            obj = ref()
            if obj is None:
                continue
            try:
                fn(obj)
                alive.append((ref, fn))
            except RuntimeError:  # C++ nesnesi silinmiş
                pass
        self._binds = alive


i18n = _I18n()


def t(key: str, /, **kw) -> str:
    return i18n.t(key, **kw)


def tr(widget, key: str, /, setter: str = "setText", **kw):
    """Widget metnini çevirir ve dil değişince otomatik günceller."""
    i18n.bind(widget, lambda w: getattr(w, setter)(i18n.t(key, **kw)))
    return widget


def tr_items(combo, keys):
    """ComboBox / Segmented öğelerini çevirir (seçili index korunur)."""
    if combo.count() == 0:
        for k in keys:
            combo.addItem(k)

    def apply(c):
        for i, k in enumerate(keys):
            if i < c.count():
                c.setItemText(i, i18n.t(k))

    i18n.bind(combo, apply)
    return combo
