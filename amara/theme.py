"""Temalar ve uygulama genel stil sayfası (QSS).

Tasarım dili: dergi (editoryal) — bol boşluk, az kutu, ince çizgiler,
büyük serif başlık + küçük aralıklı etiketler. Giriş alanları kutu değil
alt çizgi; kartlar neredeyse görünmez cam; tek bir vurgu rengi.

Cam görünümü pencereyi gerçekten saydam yapmadan elde ediliyor: arka planı
widgets/backdrop.py boyuyor, paneller bunun üzerine yarı saydam katmanlar.
"""
from PySide6.QtGui import QColor

# glow: arka plandaki ışık lekelerinin renkleri (az ve koyu = daha zarif)
THEMES = {
    # Varsayılan: grafit gri zemin, sıcak kırık beyaz yazı, kırmızı SADECE ana eylemde ve seçimde; ikinci
    # renk soğuk çelik mavisi (odak / üzerine gelme). Arka plan ışıkları çok hafif: sakin, "araç" hissi.
    "graphite": dict(dark=True, bg="#18191c", side="#141518", surface="#1f2125", surface2="#272a2f",
                     border="#353940", text="#ebe9e4", muted="#9d9a94", accent="#d8394e", accent2="#a9bccf",
                     glow=["#2c3036", "#35232a", "#212b35"]),
    "crimson": dict(dark=True, bg="#060203", side="#0c0405", surface="#150709", surface2="#1f0b10",
                    border="#3a141d", text="#f6ecee", muted="#9c8086", accent="#e0193f", accent2="#ff5c77",
                    glow=["#7a0c22", "#b0102f", "#2a0409"]),
    "bordo": dict(dark=True, bg="#080305", side="#0e0508", surface="#1a0910", surface2="#260f18",
                  border="#45182a", text="#f6ebe4", muted="#a8928a", accent="#a8173a", accent2="#e6b35a",
                  glow=["#5e0f26", "#7c1a33", "#5a3a10"]),
    "amara_dark": dict(dark=True, bg="#08080f", side="#0f0f18", surface="#15151f", surface2="#1e1e2c",
                       border="#2b2b40", text="#ecebf5", muted="#8b8aa3", accent="#7556f0", accent2="#9cc0ff",
                       glow=["#4c1d95", "#1e3a8a", "#2e1065"]),
    "mt_violet": dict(dark=True, bg="#070716", side="#0c0c22", surface="#12122a", surface2="#1a1a38",
                      border="#2c2c5a", text="#e8e6ff", muted="#8f8cc4", accent="#7c3aed", accent2="#b9a4ff",
                      glow=["#4c1d95", "#312e81", "#701a75"]),
    "neon": dict(dark=True, bg="#04050b", side="#080b16", surface="#0d1120", surface2="#151a2e",
                 border="#232d4d", text="#e6fdff", muted="#7d8fb8", accent="#ff2bd6", accent2="#00ffd5", on_accent="#24061e",
                 glow=["#86198f", "#0e7490", "#3b0764"]),
    "ocean": dict(dark=True, bg="#040c14", side="#081420", surface="#0d1b29", surface2="#142637",
                  border="#21405a", text="#e6f4ff", muted="#7fa4c0", accent="#0ea5e9", accent2="#5eead4", on_accent="#021721",
                  glow=["#075985", "#115e59", "#1e3a8a"]),
    "sunset": dict(dark=True, bg="#0d0709", side="#160c10", surface="#1e1217", surface2="#2a1820",
                   border="#42252f", text="#fff0ea", muted="#b38d93", accent="#ff5f45", accent2="#ff8fb3", on_accent="#240d0a",
                   glow=["#9a3412", "#9d174d", "#78350f"]),
    # Neon üçlü ("motion grafik" havası): simsiyah zemin, canlı vurgu. Neon dolgu üstünde beyaz yazı okunmadığı için
    # tema kendi düğme yazı rengini taşır (on_accent). Aynı nedenle neon / ocean / sunset / amoled / uwu da koyu
    # yazı taşır (beyaz 2,6–3,2:1 kalıyordu; düğme yazısı en az 4,5:1). amara_dark'ın vurgusu %6 koyulaştı: beyaz 4,35 → 4,83.
    "acid": dict(dark=True, bg="#060705", side="#090b07", surface="#10130d", surface2="#171b13", border="#283020",
                 text="#eef5e2", muted="#8c9781", accent="#c6f432", accent2="#62d8ff", on_accent="#0c1200",
                 glow=["#3f5c00", "#0d4a52", "#5d7d06"]),
    "cobalt": dict(dark=True, bg="#04050a", side="#07080f", surface="#0d0f18", surface2="#141725", border="#252a40",
                   text="#eef1fb", muted="#8a91ad", accent="#4766ff", accent2="#c9d3ea", on_accent="#ffffff",
                   glow=["#1a2a9e", "#0b1240", "#3a3f5c"]),
    "ember": dict(dark=True, bg="#070504", side="#0b0806", surface="#14100c", surface2="#1c1611", border="#33271c",
                  text="#fbefe4", muted="#a4927f", accent="#ff6a00", accent2="#ffc23d", on_accent="#1a0a00",
                  glow=["#7a2e00", "#5c3a00", "#3d1300"]),
    "amoled": dict(dark=True, bg="#000000", side="#030304", surface="#0b0b0e", surface2="#141419",
                   border="#24242c", text="#f0f0f0", muted="#8a8a94", accent="#bb86fc", accent2="#03dac6", on_accent="#1a1323",
                   glow=["#1e0b3d", "#022420", "#000000"]),
    "contrast": dict(dark=True, bg="#000000", side="#000000", surface="#0b0b0b", surface2="#161616",
                     border="#f2f2f2", text="#ffffff", muted="#d0d0d0", accent="#ffd400", accent2="#00e5ff",
                     glow=[]),
    "porcelain": dict(dark=False, bg="#f3f1ee", side="#ebe8e4", surface="#ffffff", surface2="#f2f0ed",
                      border="#d9d4cd", text="#141212", muted="#6f6a66", accent="#b3122f", accent2="#141212",
                      glow=["#f6d5db", "#e7e2dc", "#fbe9d7"]),
    # UwU modu: pastel pembe + lavanta; yazılar koyu mürdüm (açık zeminde okunur kalsın)
    "uwu": dict(dark=False, bg="#fff0f6", side="#ffe3ee", surface="#ffffff", surface2="#ffeef5",
                border="#f5c3d7", text="#4a2340", muted="#8c5f80", accent="#ff5fa2", accent2="#a86bff", on_accent="#4a2340",
                glow=["#ffbcd9", "#e2cfff", "#ffd9e8"]),
}
THEME_ORDER = list(THEMES)
DEFAULT_THEME = "graphite"
# Ufuk modu (listede yok; mod açıkken seçili temanın yerine): derin siyah + beyaz/gümüş vurgu, Apple gibi sade;
# düğme beyaz, yazısı siyah; ilerleme çubuğu turuncu-beyaz-mavi prizma
UFUK = dict(dark=True, bg="#000000", side="#050506", surface="#111113", surface2="#1a1a1d", border="#2a2a2e",
            text="#f5f5f7", muted="#8e8e93", accent="#f5f5f7", accent2="#a1a1a6", on_accent="#000000", glow=[])

# Durum renkleri. Koyu temalar parlak tonları, açık temalar (porselen, uwu) koyu tonları kullanır: parlak yeşil /
# sarı açık zeminde 1,6–2,6:1 kalıyordu. build_qss seçili temaya göre bu modül adlarını günceller (kullananlar
# theme.SUCCESS diye okur). GOLD: Pro yazıları (Pro'yu al, lisans durumu, kenar çubuğundaki Pro etiketi).
_SEM_DARK = dict(SUCCESS="#4ade80", DANGER="#f87171", WARNING="#fbbf24", GOLD="#d9b45a")
_SEM_LIGHT = dict(SUCCESS="#107736", DANGER="#c82323", WARNING="#9a5404", GOLD="#7f6320")
SUCCESS, DANGER, WARNING, GOLD = (_SEM_DARK[k] for k in ("SUCCESS", "DANGER", "WARNING", "GOLD"))

_current = dict(THEMES[DEFAULT_THEME])


def current() -> dict:
    return _current


def get(theme_id: str) -> dict:
    if theme_id == "ufuk":
        return dict(UFUK)
    return dict(THEMES.get(theme_id, THEMES[DEFAULT_THEME]))


def rgba(hex_color: str, alpha: float) -> str:
    c = QColor(hex_color)
    return f"rgba({c.red()},{c.green()},{c.blue()},{alpha})"


def _lum(c: str) -> float:
    q = QColor(c)

    def ch(v):
        v /= 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * ch(q.red()) + 0.7152 * ch(q.green()) + 0.0722 * ch(q.blue())


def ink_on(color: str) -> str:
    """Verilen zemin üstünde siyah mı beyaz mı daha okunaklı (WCAG kontrastı)."""
    lv = _lum(color)
    return "#000000" if (lv + 0.05) / 0.05 > 1.05 / (lv + 0.05) else "#ffffff"


def mix(a: str, b: str, f: float) -> str:
    ca, cb = QColor(a), QColor(b)
    r = round(ca.red() + (cb.red() - ca.red()) * f)
    g = round(ca.green() + (cb.green() - ca.green()) * f)
    bl = round(ca.blue() + (cb.blue() - ca.blue()) * f)
    return QColor(r, g, bl).name()


def contrast(a: str, b: str) -> float:
    """WCAG kontrast oranı (1–21)."""
    la, lb = _lum(a), _lum(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def readable(color: str, grounds, toward: str, need: float = 4.5) -> str:
    """Rengi, verilen zeminlerin hepsinde en az 'need' kontrasta gelene dek 'toward'a (genelde yazı rengi) yaklaştırır.
    Zaten okunuyorsa aynen döner (o temanın görünüşü değişmez)."""
    for i in range(26):
        c = mix(color, toward, i * 0.04)
        if all(contrast(c, g) >= need for g in grounds):
            return c
    return toward


def _flat(fg: str, alpha: float, bg: str) -> str:
    """Yarı saydam katmanın zemin üstündeki düz rengi (kontrast hesabı için)."""
    return mix(bg, fg, alpha)


def _arrow_png(color: str) -> str:
    """QSS'te çizgi ok çizilemiyor; küçük bir PNG üretip yolunu döndürür."""
    from PySide6.QtCore import QPointF, Qt
    from PySide6.QtGui import QImage, QPainter, QPen

    from .paths import data_dir

    folder = data_dir() / "ui"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"chev_{color.lstrip('#')}.png"
    if not path.exists():
        img = QImage(24, 16, QImage.Format.Format_ARGB32)
        img.fill(Qt.GlobalColor.transparent)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(QPen(QColor(color), 2, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawPolyline([QPointF(6, 5), QPointF(12, 11), QPointF(18, 5)])
        p.end()
        img.save(str(path))
    return str(path).replace("\\", "/")


def _check_png(color: str) -> str:
    """Onay kutusu için tik işareti (QSS ile çizilemiyor)."""
    from PySide6.QtCore import QPointF, Qt
    from PySide6.QtGui import QImage, QPainter, QPen

    from .paths import data_dir

    folder = data_dir() / "ui"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"check_{color.lstrip('#')}.png"
    if not path.exists():
        img = QImage(32, 32, QImage.Format.Format_ARGB32)
        img.fill(Qt.GlobalColor.transparent)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setPen(QPen(QColor(color), 4, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
        p.drawPolyline([QPointF(8, 17), QPointF(14, 23), QPointF(25, 10)])
        p.end()
        img.save(str(path))
    return str(path).replace("\\", "/")


def build_qss(theme_id: str, font_family: str, font_pt: int, glass: bool = True) -> str:
    th = get(theme_id)
    glass = glass and theme_id != "contrast"
    th["glass"] = glass
    _current.clear()
    _current.update(th)
    dark = th["dark"]
    global SUCCESS, DANGER, WARNING, GOLD
    sem = _SEM_DARK if dark else _SEM_LIGHT
    SUCCESS, DANGER, WARNING, GOLD = sem["SUCCESS"], sem["DANGER"], sem["WARNING"], sem["GOLD"]
    on_accent = th.get("on_accent") or ("#000000" if theme_id == "contrast" else "#ffffff")
    _current["on_accent"] = on_accent
    A, A2, T, M = th["accent"], th["accent2"], th["text"], th["muted"]
    # vurgu dolgulu düğmede üzerine gelince: yazı açıksa zemin koyulaşır, koyuysa açılır (beyaz yazı açılan zeminde
    # okunmaz oluyordu: grafit 3,8:1)
    a_hover = mix(A, "#000000", 0.12) if _lum(on_accent) > 0.5 else mix(A, "#ffffff", 0.14)

    if theme_id == "ufuk" and glass:
        card_flat = _flat("#000000", 0.62, th["bg"])
    elif glass:
        card_flat = _flat("#ffffff", 0.028 if dark else 0.55, th["bg"])
    else:
        card_flat = th["surface"]
    line = rgba(T, 0.13)          # ince ayırıcı / alt çizgi
    # kontrol sınırı (alt çizgi, onay kutusu kenarı, bırakma alanı): zeminde ve kartta en az 3:1 (Ufuk olduğu gibi)
    a_hi = 0.32
    if theme_id != "ufuk":
        while a_hi < 0.9 and min(contrast(_flat(T, a_hi, g), g) for g in (th["bg"], card_flat)) < 3.0:
            a_hi = round(a_hi + 0.02, 2)
    line_hi = rgba(T, a_hi)
    if glass:
        card = rgba("#ffffff", 0.028) if dark else rgba("#ffffff", 0.55)
        card_border = rgba("#ffffff", 0.05) if dark else rgba("#ffffff", 0.9)
        side = rgba("#000000", 0.38) if dark else rgba("#ffffff", 0.45)
        if theme_id == "ufuk":            # ışık bandı kartın arkasına gelince yazı okunsun: koyu buzlu cam
            card, card_border = rgba("#000000", 0.62), rgba("#ffffff", 0.07)
    else:
        card, card_border, side = th["surface"], th["border"], th["side"]
    inset = rgba("#000000", 0.28) if dark else rgba(T, 0.04)
    popup = mix(th["surface2"], th["bg"], 0.25)
    sel = rgba(A, 0.22)
    chunk = A if theme_id != "ufuk" else \
        "qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #ff8c2e, stop:0.5 #ffffff, stop:1 #4d85ff)"
    _current.update(card=card, card_border=card_border, inset=inset, line=line)   # morph geçişi kartı kendisi çizer
    # ikinci vurgu yazı olarak (üzerine gelme, seçili satır, hesap işlemleri) kartta ve zeminde okunsun
    A2t = readable(A2, (card_flat, th["bg"]), T)
    # kenar çubuğu ile sayfa arası: camda neredeyse görünmez kıl çizgi (tek parça katman gibi dursun); koyu camda zemin
    # alta doğru incelir, alttaki ufuk ışığı Ayarlar'ın oraya hafifçe sızar
    side_line = rgba(T, 0.05) if glass else line
    side_bg = side
    if glass and dark:
        side_bg = (f"qlineargradient(x1:0, y1:0, x2:0, y2:1, stop:0 {rgba('#000000', 0.40)}, "
                   f"stop:0.55 {rgba('#000000', 0.36)}, stop:1 {rgba('#000000', 0.20)})")

    from . import fonts

    disp, lab, dek = fonts.display(), fonts.label(), fonts.dek()
    _current.update(f_display=disp, f_label=lab, f_dek=dek, f_body=font_family)

    cjk = fonts.cjk_fallback()

    def fam(name):  # Asya dillerinde eksik karakterler için yedek font
        return f'"{name}", "{cjk}"' if cjk else f'"{name}"'

    def fw(w):  # Gotham'da kalın = italik dosya sorunu
        return fonts.css_weight(lab, w)
    return f"""
* {{ font-family: {fam(font_family)}, "Segoe UI", "Segoe UI Symbol"; font-size: {font_pt}pt; font-style: normal; }}
QMainWindow {{ background: {th['bg']}; }}
QWidget {{ color: {T}; }}
QLabel {{ background: transparent; }}
QToolTip {{ background: {popup}; color: {T}; border: 1px solid {line}; padding: 8px 10px; border-radius: 6px; }}

/* ---------- tipografi ---------- */
/* başlıkta padding YOK: QLabel'a QSS ile padding verilince Qt yazıyı ~10 px içeri itiyordu (alt satırla hizasız) */
QLabel#PageTitle {{ font-family: {fam(disp)}; font-size: {font_pt + 17}pt; font-weight: {fw(400)}; }}
QLabel#PageSub {{ color: {M}; font-size: {font_pt + 0.5}pt; }}
QLabel#CardName {{ font-size: {font_pt + 0.5}pt; font-weight: {fw(500)}; }}
QLabel#Section, QLabel#Kicker {{ font-family: {fam(lab)}; font-size: {font_pt + 1}pt; font-weight: {fw(600)};
    color: {T}; }}
QLabel#FieldLabel {{ font-family: {fam(lab)}; font-size: {font_pt - 1}pt; font-weight: {fw(500)}; color: {M}; }}
QLabel#FieldLabel:disabled {{ color: {rgba(T, 0.25)}; }}
QLabel#DropTitle {{ font-family: {fam(lab)}; font-size: {font_pt + 1}pt; font-weight: {fw(500)}; color: {T}; }}
QLabel#Muted, QLabel#PageSubtitle {{ color: {M}; }}
QLabel#Dek {{ font-family: {fam(dek)}; font-style: italic; font-size: {font_pt + 1}pt; color: {M}; }}
QLabel#Hint {{ color: {M}; font-size: {font_pt - 1}pt; }}
QLabel#Warn {{ color: {WARNING}; font-size: {font_pt - 1}pt; }}
QLabel#Big {{ font-family: {fam(fonts.light())}; font-size: {font_pt + 26}pt; font-weight: 400; }}
QLabel#ResultHero {{ font-family: {fam(fonts.light())}; font-size: {font_pt + 15}pt; font-weight: 400; color: {T}; }}
QLabel#ResultHeroSub {{ font-family: {fam(lab)}; font-size: {font_pt + 0.5}pt; font-weight: {fw(500)}; color: {T};
    padding-bottom: 5px; }}
QLabel#Display {{ font-family: {fam(disp)}; }}

/* ---------- yüzeyler ---------- */
QFrame#Sidebar {{ background: {side_bg}; border: none; border-right: 1px solid {side_line}; }}
QStackedWidget#Pages, QScrollArea#PageScroll, QScrollArea#PageScroll > QWidget,
QScrollArea#PageScroll > QWidget > QWidget, QScrollArea#SideScroll, QScrollArea#SideScroll > QWidget,
QScrollArea#SideScroll > QWidget > QWidget {{ background: transparent; border: none; }}
QFrame#Card {{ background: {card}; border: 1px solid {card_border}; border-radius: 18px; }}
QFrame#Inset {{ background: {inset}; border: none; border-radius: 14px; }}
QFrame#FileChip {{ background: transparent; border: none; border-left: 2px solid {A}; }}

/* ---------- sürükle bırak ---------- */
QFrame#DropZone {{ background: transparent; border: 1px dashed {line_hi}; border-radius: 16px; }}
QFrame#DropZone:hover {{ border: 1px dashed {A2}; background: {rgba(A, 0.04)}; }}
QFrame#DropZone[drag="true"] {{ border: 1px solid transparent; background: {rgba(A, 0.09)}; }}
QFrame#DropZone[glass="true"], QFrame#DropZone[glass="true"]:hover {{ border: 1px solid transparent; background: transparent; }}

/* ---------- butonlar ---------- */
QPushButton {{ background: transparent; border: 1px solid {line}; border-radius: 6px; padding: 8px 16px;
               font-weight: {fw(500)}; }}
QPushButton:hover {{ border-color: {A2}; color: {A2t}; }}
QPushButton:pressed {{ background: {rgba(A, 0.15)}; }}
QPushButton:disabled {{ color: {rgba(T, 0.3)}; border-color: {rgba(T, 0.06)}; }}
QPushButton:focus {{ border-color: {line_hi}; }}
QPushButton#Primary {{ background: {A}; border: 2px solid transparent; color: {on_accent}; border-radius: 8px;
    padding: 10px 26px; font-family: {fam(lab)}; font-size: {font_pt + 0.5}pt; font-weight: {fw(600)}; }}
QPushButton#Primary:focus {{ border-color: {rgba(T, 0.55)}; }}
QPushButton#Primary:hover {{ background: {a_hover}; color: {on_accent}; }}
QPushButton#Primary:pressed {{ background: {mix(A, '#000000', 0.15)}; }}
QPushButton#Primary:disabled {{ background: {rgba(T, 0.08)}; color: {rgba(T, 0.35)}; }}
QPushButton#Ghost {{ border: none; color: {M}; padding: 4px 6px; }}
QPushButton#Ghost:hover {{ color: {T}; }}
QPushButton#Tool {{ padding: 6px 12px; border-radius: 6px; border-color: {rgba(T, 0.09)}; background: {rgba(T, 0.025)}; }}
QPushButton#Tool:hover {{ background: {rgba(A, 0.10)}; border-color: {rgba(A2, 0.6)}; color: {T}; }}
QPushButton#Tool:pressed {{ background: {rgba(A, 0.22)}; }}
QLabel#KeyCap {{ font-family: Consolas, "Cascadia Mono", monospace; font-size: {font_pt - 1}pt; color: {T};
    border: 1px solid {line_hi}; border-bottom-width: 2px; border-radius: 4px; padding: 0px 5px;
    background: {rgba(T, 0.04)}; }}
QPushButton#Danger {{ color: {DANGER}; border-color: {rgba(DANGER, 0.4)}; }}
QPushButton#Danger:hover {{ background: {rgba(DANGER, 0.12)}; border-color: {DANGER}; color: {DANGER}; }}
QPushButton#NavItem, QPushButton#NavCategory {{ background: transparent; border: none; padding: 0; }}
QPushButton#TaskButton {{ background: transparent; border: none; padding: 0; }}
QFrame#TaskPanel {{ background: {mix(th['surface'], th['bg'], 0.35)}; border: none; border-left: 1px solid {line}; }}
QScrollArea#TaskScroll, QScrollArea#TaskScroll > QWidget, QWidget#TaskInner {{ background: transparent; border: none; }}
QFrame#TaskRow {{ background: {rgba(T, 0.035)}; border: 1px solid {rgba(T, 0.06)}; border-radius: 10px; }}
QFrame#TaskRow:hover {{ background: {rgba(T, 0.06)}; }}
QLabel#TaskTitle {{ font-weight: {fw(600)}; }}
QFrame#ResultCard {{ background: {rgba(T, 0.03)}; border: 1px solid {rgba(T, 0.07)}; border-radius: 14px; }}
QPushButton#LeafToggle {{ background: transparent; border: none; border-radius: 17px; padding: 0;
    font-family: "Segoe UI Symbol", "DejaVu Sans"; font-size: {font_pt + 4}pt; color: {rgba(T, 0.28)}; }}
QPushButton#LeafToggle:hover {{ background: {rgba(T, 0.06)}; color: {rgba(T, 0.6)}; }}
QPushButton#LeafToggle:checked {{ color: #f9b4c8; }}
QPushButton#LeafToggle:checked:hover {{ color: #ffd1dc; background: {rgba(T, 0.06)}; }}
QFrame#Segmented {{ background: transparent; border: none; border-bottom: 1px solid {line}; }}
QPushButton#SegBtn {{ background: transparent; border: none; border-radius: 0; padding: 7px 0px 10px 0px;
    color: {M}; font-family: {fam(lab)}; font-size: {font_pt - 0.5}pt; font-weight: {fw(500)}; }}
QPushButton#SegBtn:hover {{ color: {T}; }}
QPushButton#SegBtn:checked {{ color: {T}; font-weight: {fw(600)}; }}
QPushButton#CalcBtn, QPushButton#CalcOp {{ font-family: {fam(lab)}; font-size: {font_pt + 6}pt; font-weight: {fw(300)};
    border-radius: 14px; min-height: 52px; border: 1px solid {rgba(T, 0.07)}; background: {rgba(T, 0.025)}; }}
QPushButton#CalcOp {{ color: {A2t}; }}
QPushButton#CalcBtn:hover, QPushButton#CalcOp:hover {{ background: {rgba(T, 0.07)}; border-color: {line}; }}
QPushButton#CalcEq {{ font-size: {font_pt + 6}pt; border-radius: 14px; min-height: 52px; border: none;
    color: {on_accent}; background: {A}; }}
QPushButton#CalcEq:hover {{ background: {a_hover}; }}

/* ---------- girişler: kutu yerine alt çizgi ---------- */
QLineEdit, QSpinBox, QDoubleSpinBox, QComboBox {{ background: transparent; border: none;
    border-bottom: 1px solid {line_hi}; border-radius: 0; padding: 8px 2px;
    selection-background-color: {A}; selection-color: {on_accent}; }}
QLineEdit:hover, QSpinBox:hover, QDoubleSpinBox:hover, QComboBox:hover {{ border-bottom-color: {rgba(T, 0.55)}; }}
QLineEdit:focus, QSpinBox:focus, QDoubleSpinBox:focus, QComboBox:focus {{ border-bottom: 1px solid {A2}; }}
QLineEdit:disabled, QComboBox:disabled, QSpinBox:disabled {{ color: {rgba(T, 0.35)}; border-bottom-color: {line}; }}
QLineEdit#SideSearch {{ border: 1px solid {line}; border-radius: 8px; padding: 7px 10px; background: {rgba(T, 0.03)}; }}
QLineEdit#SideSearch:focus {{ border-color: {A2}; }}
QComboBox::drop-down {{ border: none; width: 22px; }}
QComboBox::down-arrow {{ image: url({_arrow_png(M)}); width: 12px; height: 8px; }}
QComboBox QAbstractItemView {{ background: {popup}; border: 1px solid {line}; outline: none; padding: 6px;
    selection-background-color: {sel}; selection-color: {T}; }}
QSpinBox::up-button, QSpinBox::down-button, QDoubleSpinBox::up-button, QDoubleSpinBox::down-button {{ width: 0; border: none; }}
QPlainTextEdit, QTextEdit {{ background: {rgba(T, 0.03)}; border: 1px solid {line}; border-radius: 10px; padding: 8px;
    selection-background-color: {A}; }}
QPlainTextEdit:focus {{ border-color: {A2}; }}
QPlainTextEdit#Log {{ background: {rgba('#000000', 0.25) if dark else rgba(T, 0.03)}; border: none;
    font-family: Consolas, "Cascadia Mono", monospace; font-size: {font_pt - 1}pt; color: {M}; }}

/* ---------- kaydırıcı / ilerleme ---------- */
QSlider::groove:horizontal {{ height: 2px; background: {line_hi}; }}
QSlider::sub-page:horizontal {{ background: {A}; }}
QSlider::handle:horizontal {{ background: transparent; width: 16px; height: 16px; margin: -7px 0; border-radius: 8px; }}
QProgressBar {{ background: {line}; border: none; max-height: 3px; min-height: 3px; border-radius: 1px; }}
QProgressBar::chunk {{ background: {chunk}; border-radius: 1px; }}
QProgressBar[state="ok"]::chunk {{ background: {SUCCESS}; }}
QProgressBar[state="err"]::chunk {{ background: {DANGER}; }}
QCheckBox {{ spacing: 8px; }}
QCheckBox::indicator {{ width: 16px; height: 16px; border-radius: 4px; border: 1px solid {line_hi}; }}
QCheckBox::indicator:checked {{ background: {A}; border-color: {A}; image: url({_check_png(on_accent)}); }}
QCheckBox:disabled {{ color: {rgba(T, 0.35)}; }}

QScrollBar:vertical {{ background: transparent; width: 10px; margin: 2px; }}
QScrollBar::handle:vertical {{ background: {rgba(T, 0.34)}; border-radius: 3px; min-height: 30px; }}
QScrollBar::handle:vertical:hover {{ background: {rgba(A, 0.6)}; }}
QScrollBar:horizontal {{ background: transparent; height: 8px; margin: 2px; }}
QScrollBar::handle:horizontal {{ background: {rgba(T, 0.14)}; border-radius: 3px; min-width: 30px; }}
QScrollBar::add-line, QScrollBar::sub-line, QScrollBar::add-page, QScrollBar::sub-page {{ width: 0; height: 0; background: none; }}
QListWidget {{ background: transparent; border: none; outline: none; }}
QListWidget::item {{ padding: 8px 4px; border-bottom: 1px solid {line}; }}
QListWidget::item:hover {{ color: {A2t}; }}
QListWidget::item:selected {{ background: transparent; color: {A2t}; }}
QMenu {{ background: {popup}; border: 1px solid {line}; padding: 4px; border-radius: 8px; }}
QMenu::item {{ padding: 6px 16px; border-radius: 5px; }}
QMenu::item:selected {{ background: {sel}; }}
QMessageBox {{ background: {th['surface']}; }}
QDialog#Welcome {{ background: {th['bg']}; }}

/* ---------- bildirim ---------- */
QFrame#Toast {{ background: {rgba(popup, 0.97)}; border: 1px solid {line}; border-radius: 12px; }}
QLabel#ToastTitle {{ font-weight: {fw(600)}; }}
QLabel#ToastBody {{ color: {M}; }}
"""
