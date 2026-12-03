"""Yazı tipleri: başlık / etiket / gövde fontları.

Uygulamayla gelen fontlar (assets/fonts) SIL Open Font License 1.1: satılan uygulamaya gömülebilir,
lisans metinleri licenses/ içinde. Bunlar yoksa işletim sisteminin kendi fontuna düşülür
(Georgia / Segoe UI: kullanıcının bilgisayarında zaten var, biz dağıtmıyoruz).
"""
from pathlib import Path

from PySide6.QtCore import QLocale
from PySide6.QtGui import QFont, QFontDatabase

from .paths import app_dir, resource

# "Amara Display" = Playfair Display'in sabit kalınlıklı kopyası. Playfair Display'in OFL lisansında ayrılmış ad
# var: değiştirilmiş (değişken fonttan üretilmiş) kopya aynı adı taşıyamaz → yeniden adlandırıldı.
# Sadece uygulamayla gelen ücretsiz fontlar seçilir; bilgisayarda kurulu ticari fontlar bilerek listede yok
# (ekran görüntüleri / tanıtım görselleri de lisansı olmayan bir fontla üretilmesin).
DISPLAY = ["Amara Display", "Georgia"]
LABEL = ["Montserrat", "Segoe UI"]
LIGHT = ["Montserrat Light", "Segoe UI Light", "Segoe UI"]
DEK = ["Georgia", "Cambria", "Times New Roman"]

# Kalın dosyası italikle karışan aileler için (bkz. safe_weight). Gömülü fontlarda böyle bir sorun yok.
UNSAFE_WEIGHT: set[str] = set()

_cache: dict[str, str] = {}


def _font_files(folder: Path):
    if folder.is_dir():
        return [f for f in folder.iterdir() if f.suffix.lower() in (".ttf", ".otf", ".ttc")]
    return []


def init():
    # assets/fonts: uygulamayla gelen OFL fontlar (Amara Display + Montserrat), Windows ve Linux'ta aynı görünüm
    for folder in {app_dir() / "fonts", resource("fonts"), resource("assets", "fonts")}:
        for f in _font_files(folder):
            QFontDatabase.addApplicationFont(str(f))
    _cache.clear()
    from PySide6.QtGui import QGuiApplication

    app = QGuiApplication.instance()
    if app is not None:                          # bütün yazılar (stil sayfası aileyi/boyutu değiştirse de) eşit rakamlı
        app.setFont(tabular(app.font()))


def _pick(kind: str, options) -> str:
    if kind not in _cache:
        fams = set(QFontDatabase.families())
        _cache[kind] = next((f for f in options if f in fams), options[-1])
    return _cache[kind]


def display() -> str:
    return _pick("display", DISPLAY)


def label() -> str:
    return _pick("label", LABEL)


def dek() -> str:
    return _pick("dek", DEK)


def light() -> str:
    return _pick("light", LIGHT)


def safe_weight(family: str, weight):
    return QFont.Weight.Normal if family in UNSAFE_WEIGHT else weight


def css_weight(family: str, weight: int) -> int:
    return 400 if family in UNSAFE_WEIGHT else weight


def body(setting: str = "") -> str:
    return setting or label()


# Yazı kenar yumuşatma: Windows'un renkli (ClearType) ve "ipuçlu" (hinting) yazı çizimi
# koyu, yarı saydam zeminde tırtıklı görünür. Gri tonlu yumuşatma + ipucusuz çizim
# harfleri tasarlandıkları gibi, pürüzsüz kenarlarla çizer (macOS benzeri).
SMOOTH = (QFont.StyleStrategy.PreferAntialias | QFont.StyleStrategy.PreferQuality
          | QFont.StyleStrategy.NoSubpixelAntialias)


def smooth(f: QFont) -> QFont:
    f.setHintingPreference(QFont.HintingPreference.PreferNoHinting)
    f.setStyleStrategy(SMOOTH)
    return tabular(f)


def tabular(f: QFont) -> QFont:
    """Rakamlar eşit genişlikte (OpenType 'tnum'): yüzde, süre ve boyut sayarken satır titremez, sütunlar hizalanır.
    Montserrat'ta '1' normalde '0'ın yarısı kadar dar (ölçüldü)."""
    try:
        f.setFeature(QFont.Tag("tnum"), 1)
    except (AttributeError, TypeError):         # Qt < 6.7
        pass
    return f


def make(family: str, pt: float, weight=QFont.Weight.Normal, spacing: float = 0.0, italic=False) -> QFont:
    f = QFont(family)
    cjk = cjk_fallback()
    if cjk:
        f.setFamilies([family, cjk])
    f.setPointSizeF(pt)
    f.setWeight(safe_weight(family, weight))
    f.setItalic(italic)
    if spacing:
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, letter_spacing(spacing))
    return smooth(f)


def up(text: str) -> str:
    """Dile göre büyük harf (Türkçede i → İ)."""
    from .i18n import i18n

    keep = "\u0001"  # marka adı her dilde aynı kalsın (Türkçede "SUİTE" olmasın)
    return QLocale(i18n.lang).toUpper(text.replace("Amara Suite", keep)).replace(keep, "AMARA SUITE")


def letter_spacing(spacing: float) -> float:
    """Arapça gibi bitişik yazılarda harf aralığı harfleri koparır; orada 0.
    Çince/Japonca/Korecede karakterler zaten kare; aralık yarıya iner."""
    from .i18n import CJK, RTL, i18n

    if i18n.lang in RTL:
        return 0.0
    return spacing * 0.5 if i18n.lang in CJK else spacing


def cjk_fallback() -> str:
    """Seçili dil Asya diliyse, Latin fontlarda olmayan karakterler için Windows fontu."""
    from .i18n import CJK, i18n

    return CJK.get(i18n.lang, "")


def spaced(widget, spacing: float = 2.0, weight=None):
    """Harf aralığını açar (QSS bunu yapamıyor). Dil değişince yeniden uygulanır."""
    from .i18n import i18n

    def apply(w):
        f = smooth(QFont(w.font()))
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, letter_spacing(spacing))
        if weight is not None:
            f.setWeight(safe_weight(f.family(), weight))
        w.setFont(f)

    i18n.bind(widget, apply)
    return widget
