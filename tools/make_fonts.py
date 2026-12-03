"""Uygulamayla gelen fontları hazırlar (geliştirici kullanır, bir kez).

    python tools/make_fonts.py <Montserrat[wght].ttf> <PlayfairDisplay[wght].ttf>

Google Fonts'taki değişken (variable) fontlardan sabit kalınlıklar üretip assets/fonts içine koyar.
İkisi de SIL Open Font License 1.1: satılan uygulamaya gömülebilir (lisans metni licenses/ içinde).
Sabit dosya kullanılıyor çünkü Qt her sürümde değişken fontun ara kalınlıklarını seçemiyor.
Aile adları değişken fonttaki gibi kalır ("Montserrat", "Playfair Display"); kalınlık dosyanın içinde yazılı.
"""
import sys
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "fonts"
WEIGHTS = {300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black"}


def jobs():
    # 800/900: tanıtım görsellerindeki kalın başlıklar için (eskiden lisanssız Gotham Black kullanılıyordu)
    return [("Montserrat", sys.argv[1], (300, 400, 500, 600, 700, 800, 900)),
            ("Amara Display", sys.argv[2], (400, 700))]   # OFL: Playfair Display ayrılmış ad → yeniden adlandırılır


def make(family, src, weight):
    vf = TTFont(src)
    font = instancer.instantiateVariableFont(vf, {"wght": weight}, updateFontNames=True)
    style = WEIGHTS[weight]
    name = font["name"]
    # Qt / Windows aileyi 1-2 numaralı adlardan, kalınlığı OS/2 tablosundan okur: aile adı hep aynı kalsın
    for rec in list(name.names):
        if rec.nameID in (1, 16):
            rec.string = family
        elif rec.nameID in (2, 17):
            rec.string = "Regular" if weight == 400 else ("Bold" if weight == 700 else style)
        elif rec.nameID == 4:
            rec.string = f"{family} {style}" if weight != 400 else family
        elif rec.nameID == 6:
            rec.string = f"{family.replace(' ', '')}-{style}"
    if weight not in (400, 700):   # 300/500/600: 'tipografik aile' kayıtları aynı aileye bağlasın
        name.setName(family, 16, 3, 1, 0x409)
        name.setName(style, 17, 3, 1, 0x409)
        name.setName(f"{family} {style}", 1, 3, 1, 0x409)
        name.setName("Regular", 2, 3, 1, 0x409)
    font["OS/2"].usWeightClass = weight
    fs = font["OS/2"].fsSelection & ~0b1100001   # italik / kalın / normal bitlerini sıfırla
    font["OS/2"].fsSelection = fs | (0b100000 if weight == 700 else 0b1000000 if weight == 400 else 0)
    font["head"].macStyle = 1 if weight == 700 else 0
    out = OUT / f"{family.replace(' ', '')}-{style}.ttf"
    font.save(out)
    return out


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for family, src, weights in jobs():
        for w in weights:
            p = make(family, src, w)
            print(f"{p.name:32s} {p.stat().st_size // 1024:5d} KB")
