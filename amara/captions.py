"""Shorts tarzı hareketli altyazı: kelime zamanlarından ASS dosyası üretir (FFmpeg'in libass'ı çizer).

Kelimeler 1-4'lük gruplara bölünür (cümle sonu ya da uzun sessizlik grubu erken kapatır). Grup ekranda dururken o an
söylenen kelime vurgu rengine boyanır; animasyon türüne göre:
  pop        söylenen kelime %118'den yerine oturur
  bounce     grup ekrana zıplayarak gelir (küçükten büyüğe, biraz taşar, oturur)
  karaoke    kelimeler söylendikçe soldan sağa renge dolar
  typewriter söylenen kelimenin harfleri sırayla belirir (sonraki kelimeler yerini tutar, satır kaymaz)
  slide      grup aşağıdan kayarak ve belirerek gelir
  none       sabit, yalnız vurgu rengi
Boyutlar videonun kısa kenarına oranla verilir: dikey ve yatay videoda aynı görünür.
Saf modül (Qt yok): sınamalar ffmpeg'le doğrudan çizdirerek yapılır."""
import re
import sys
from pathlib import Path

ANIMS = ("pop", "bounce", "karaoke", "typewriter", "slide", "none")
OUTLINES = ("none", "thin", "thick", "box")
# (libass'ın bulduğu ad, dosya) — ilk dördü uygulamayla gelir; gerisi Windows'ta varsa listelenir
BUNDLED_FONTS = (("Montserrat Black", "Montserrat-Black.ttf"), ("Montserrat ExtraBold", "Montserrat-ExtraBold.ttf"),
                 ("Montserrat Bold", "Montserrat-Bold.ttf"), ("Amara Display Bold", "AmaraDisplay-Bold.ttf"))
WINDOWS_FONTS = (("Impact", "impact.ttf"), ("Arial Black", "ariblk.ttf"), ("Segoe UI Black", "seguibl.ttf"),
                 ("Bahnschrift", "bahnschrift.ttf"), ("Comic Sans MS", "comicbd.ttf"))
COLORS = ("#FFFFFF", "#FFE14D", "#3DF57A", "#3CD3FF", "#FF5CA8", "#FF8A3D", "#FF4545", "#141414")
DEFAULTS = dict(anim="pop", font="Montserrat Black", size=9, pos=72, words=3, color="#FFFFFF", accent="#FFE14D",
                outline="thick", shadow=True, upper=True)
NO_SPACE_LANGS = {"zh", "ja", "th", "lo", "my", "km"}     # kelime arasında boşluk olmayan yazılar
GAP_BREAK = 0.6                                           # bu kadar sessizlik grubu böler
HOLD = 0.35                                               # grup biter bitmez kaybolmasın: sonraki gruba kadar


def fonts() -> list[str]:
    """Seçilebilecek fontlar (bu bilgisayarda gerçekten olanlar)."""
    out = [n for n, _ in BUNDLED_FONTS]
    if sys.platform == "win32":
        win = Path(r"C:\Windows\Fonts")
        out += [n for n, f in WINDOWS_FONTS if (win / f).exists() or (win / f.replace("bd.ttf", ".ttf")).exists()]
    return out


def font_file(name: str) -> str:
    """Uygulamayla gelen fontun dosya adı (fontsdir'e kopyalanır); sistem fontuysa ''."""
    return next((f for n, f in BUNDLED_FONTS if n == name), "")


# ------------------------------------------------------------------ kelimeler → gruplar
def words_from_entries(entries) -> list[tuple[float, float, str]]:
    """Whisper'ın kelime kelime çıktısı bazen 'don't go' gibi birkaç kelime verir: süre harf sayısına göre bölünür."""
    out = []
    for a, b, text in entries:
        parts = [p for p in re.split(r"\s+", (text or "").strip()) if p]
        if not parts:
            continue
        total = sum(len(p) for p in parts) or 1
        t = a
        for p in parts:
            d = (b - a) * len(p) / total
            out.append((t, t + d, p))
            t += d
    return out


def group(words, per_line: int, lang: str = "") -> list[list[tuple[float, float, str]]]:
    """Kelimeleri ekranda birlikte duracak gruplara böler."""
    per_line = max(1, int(per_line))
    no_space = lang in NO_SPACE_LANGS
    max_chars = per_line * 3 if no_space else 10_000
    groups, cur = [], []
    for w in words:
        if cur:
            gap = w[0] - cur[-1][1]
            size = sum(len(x[2]) for x in cur) + len(w[2])
            ends = re.search(r"[.!?…。！？]$", cur[-1][2]) is not None
            full = (len(cur) >= per_line) if not no_space else size > max_chars
            if full or gap > GAP_BREAK or ends:
                groups.append(cur)
                cur = []
        cur.append(w)
    if cur:
        groups.append(cur)
    return groups


def to_entries(groups, lang: str = "") -> list[tuple[float, float, str]]:
    """Gruplar düz altyazı satırı olarak (kaydedilen .srt dosyası için)."""
    sep = "" if lang in NO_SPACE_LANGS else " "
    return [(g[0][0], g[-1][1], sep.join(w[2] for w in g)) for g in groups if g]


# ------------------------------------------------------------------ biçim yardımcıları
def upper(text: str, lang: str = "") -> str:
    if lang in ("tr", "az"):                     # Türkçede i → İ, ı → I (Python'un upper()'ı 'I' yapıyordu)
        text = text.replace("i", "İ").replace("ı", "I")
    return text.upper()


def ass_color(hex_rgb: str, alpha: int = 0) -> str:
    h = (hex_rgb or "#FFFFFF").lstrip("#")
    if len(h) != 6:
        h = "FFFFFF"
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def _inline(hex_rgb: str) -> str:
    h = (hex_rgb or "#FFFFFF").lstrip("#")
    return f"&H{h[4:6]}{h[2:4]}{h[0:2]}&".upper()


def _ts(sec: float) -> str:
    cs = max(0, int(round(sec * 100)))
    h, cs = divmod(cs, 360000)
    m, cs = divmod(cs, 6000)
    s, cs = divmod(cs, 100)
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _esc(text: str) -> str:
    return text.replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", " ")


# ------------------------------------------------------------------ ASS
def build_ass(groups, style: dict, w: int, h: int, lang: str = "") -> str:
    st = {**DEFAULTS, **(style or {})}
    anim = st["anim"] if st["anim"] in ANIMS else "pop"
    short = max(1, min(w, h))
    fs = max(8, round(short * float(st["size"]) / 100))
    x, y = round(w / 2), round(h * max(5, min(95, float(st["pos"]))) / 100)
    outline = st["outline"] if st["outline"] in OUTLINES else "thick"
    border_style, bord = 1, {"none": 0, "thin": fs * 0.06, "thick": fs * 0.12, "box": fs * 0.22}[outline]
    out_col = ass_color("#000000")
    back_col = ass_color("#000000", 0x70)
    if outline == "box":        # libass 4: bütün satırın arkasında TEK kutu (3'te her renk parçasının ayrı kutusu
        border_style, back_col = 4, ass_color("#000000", 0x50)      # üst üste binip koyu şeritler bırakıyordu)
    shadow = round(fs * 0.05, 1) if st["shadow"] and outline != "box" else 0
    base, acc = _inline(st["color"]), _inline(st["accent"])
    sep = "" if lang in NO_SPACE_LANGS else " "
    margin = round(w * 0.06)
    head = (
        "[Script Info]\nScriptType: v4.00+\n"
        f"PlayResX: {w}\nPlayResY: {h}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
        "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, "
        "MarginR, MarginV, Encoding\n"
        f"Style: Cap,{st['font']},{fs},{ass_color(st['color'])},{ass_color(st['color'])},{out_col},"
        f"{back_col},0,0,0,0,100,100,0,0,{border_style},{bord:.1f},{shadow},5,{margin},{margin},0,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    lines = []

    def word_text(word):
        s = _esc(word[2])
        return upper(s, lang) if st["upper"] else s

    for gi, g in enumerate(groups):
        if not g:
            continue
        g_start = g[0][0]
        nxt = groups[gi + 1][0][0] if gi + 1 < len(groups) and groups[gi + 1] else None
        g_end = g[-1][1] + HOLD
        if nxt is not None:
            g_end = min(g_end, nxt) if nxt > g[-1][1] else g[-1][1]
        texts = [word_text(wd) for wd in g]
        cjk = lang in NO_SPACE_LANGS                 # boşluksuz yazı: grubun tamamı tek "kelime", harf ≈ 1 boy
        fit = _fit(["".join(texts)] if cjk else texts, fs, bord, w - 2 * margin, anim,
                   0.72 if cjk else 0.52 if st["upper"] else 0.44)
        pos = f"\\pos({x},{y})" + fit
        if anim == "karaoke":                       # tek satır: kelimeler söylendikçe renge dolar
            parts = []
            for k, wd in enumerate(g):
                end_k = g[k + 1][0] if k + 1 < len(g) else wd[1]
                cs = max(1, round((end_k - wd[0]) * 100))
                parts.append(f"{{\\kf{cs}}}{texts[k]}")
            lines.append((g_start, g_end, f"{{{pos}\\1c{acc}\\2c{base}}}" + sep.join(parts)))
            continue
        for k, wd in enumerate(g):
            t0 = g_start if k == 0 else wd[0]
            t1 = g[k + 1][0] if k + 1 < len(g) else g_end
            if t1 - t0 < 0.01:
                continue
            lead = pos
            if k == 0 and anim == "bounce":
                lead += ("\\fscx40\\fscy40\\t(0,110,\\fscx112\\fscy112)\\t(110,190,\\fscx95\\fscy95)"
                         "\\t(190,250,\\fscx100\\fscy100)")
            elif k == 0 and anim == "slide":
                d = round(fs * 0.6)
                lead = f"\\move({x},{y + d},{x},{y},0,170)\\fad(170,0)" + fit
            elif anim == "slide":
                lead = pos
            segs = []
            for j, txt in enumerate(texts):
                if j < k:
                    segs.append(txt)
                elif j == k:
                    if anim == "pop":
                        segs.append(f"{{\\c{acc}\\fscx118\\fscy118\\t(0,140,\\fscx100\\fscy100)}}{txt}"
                                    f"{{\\c{base}\\fscx100\\fscy100}}")
                    elif anim == "typewriter":
                        n = max(1, len(txt))
                        span = min(0.5 * (t1 - t0), 0.35) * 1000
                        chars = []
                        for ci, ch in enumerate(txt):
                            ms = round(span * ci / n)
                            chars.append(f"{{\\alpha&HFF&\\t({ms},{ms + 1},\\alpha&H00&)}}{ch}")
                        segs.append(f"{{\\c{acc}}}" + "".join(chars) + f"{{\\c{base}}}")
                    else:
                        segs.append(f"{{\\c{acc}}}{txt}{{\\c{base}}}")
                else:
                    if anim == "typewriter":         # henüz söylenmedi: görünmez ama yerini tutar
                        segs.append(f"{{\\alpha&HFF&}}{txt}{{\\alpha&H00&}}")
                    else:
                        segs.append(txt)
            lines.append((t0, t1, f"{{{lead}}}" + sep.join(segs)))
    body = "".join(f"Dialogue: 0,{_ts(a)},{_ts(b)},Cap,,0,0,0,,{text}\n" for a, b, text in lines)
    return head + body


def _fit(texts, fs: int, bord: float, avail: float, anim: str, per: float) -> str:
    """libass bir kelimenin içinden satır bölemez: en uzun kelime ekrana sığmıyorsa bu grubun yazısı küçülür (\\fs).
    Harf genişliği libass'ta ölçüldü: boy (Fontsize) fontun tam satır yüksekliği olduğundan büyük harf Montserrat
    Black ≈ 0.46 × boy, Arial Black biraz daha geniş; katsayılar ikisini de karşılar. Pop / zıplama büyümesi de sayılır."""
    if not texts or avail <= 0:
        return ""
    grow = {"pop": 1.18, "bounce": 1.12}.get(anim, 1.0)
    need = max(len(x) for x in texts) * fs * per * grow + 2 * bord
    if need <= avail:
        return ""
    return f"\\fs{max(8, int(fs * avail / need))}"


def sample_groups(text: str, per_line: int, lang: str = "", word_dur: float = 0.45):
    """Önizleme için: verilen cümle eşit aralıklarla söyleniyormuş gibi."""
    words = []
    t = 0.0
    parts = list(text) if lang in NO_SPACE_LANGS else text.split()
    for p in parts:
        words.append((t, t + word_dur, p))
        t += word_dur
    return group(words, per_line, lang)
