"""Draws the icons of the setup and the uninstaller: the logo of the app with a sign in its sky.

python v4/scripts/installer-icons.py        needs Pillow, writes v4/src-tauri/icons/setup.* and remove.*
"""
import io
import struct
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ICONS = Path(__file__).resolve().parents[1] / "src-tauri/icons"
SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
WHITE, RED = (255, 255, 255), (255, 92, 82)
FINE = 16  # drawn this much larger, then reduced


# The small ones pixel by pixel: size, row of the first line, picture. Between the sign and the horizon stays a dark line.
ARROW = {
    16: (1, "...##... ...##... ...##... ...##... ######## .######. ..####.. ...##..."),
    20: (1, "....##.... ....##.... ....##.... ....##.... ....##.... ########## .########. ..######.. ...####... ....##...."),
    24: (2, ".....##..... .....##..... .....##..... .....##..... .....##..... ############ .##########. ..########.. "
            "...######... ....####.... .....##....."),
}
CAN = {
    16: (1, "..####.. ######## ........ .######. .#.##.#. .#.##.#. .#.##.#. .######."),
    20: (1, "...####... ########## .......... .########. .##.##.##. .##.##.##. .##.##.##. .##.##.##. .########. ..######.."),
    24: (1, "....####.... ....#..#.... ############ ............ .##########. .###.##.###. .###.##.###. .###.##.###. "
            ".###.##.###. .###.##.###. .##########. ..########.."),
    32: (2, ".....######..... .....##..##..... ################ ################ ................ .##############. "
            ".##############. " + ".####..##..####. " * 6 + "..############.. ..############.."),
}


def pixels(art, s, k, d):
    top, rows = art[s]
    for y, row in enumerate(rows.split()):
        for x, on in enumerate(row):
            if on == "#":
                x0, y0 = (s - len(row)) // 2 + x, top + y
                d.rectangle([x0 * k, y0 * k, (x0 + 1) * k - 1, (y0 + 1) * k - 1], fill=255)


def line_through(d, points, width, k):
    r = width * k / 2
    d.line([(x * k, y * k) for x, y in points], fill=255, width=round(width * k), joint="curve")
    for x, y in points:
        d.ellipse([x * k - r, y * k - r, x * k + r, y * k + r], fill=255)


def arrow(d, s, k):
    if s in ARROW:
        return pixels(ARROW, s, k, d)
    line = 2 * max(1, round(s * .0425 + .2))
    c, wide = s / 2, round(s * .40)
    top, tip = round(s * .115) + line / 2, round(s * .575) - line / 2
    line_through(d, [(c, top), (c, tip)], line, k)
    line_through(d, [(c - wide / 2, tip - wide / 2), (c, tip), (c + wide / 2, tip - wide / 2)], line, k)


def can(d, s, k):
    if s in CAN:
        return pixels(CAN, s, k, d)
    line = max(2, round(s * .058))
    half = line % 2 / 2  # the middle of an odd line sits in the middle of a pixel
    c, wide = s / 2, round(s * .21) * 2
    top, low = round(s * .10) + half, round(s * .56) + half
    lid = top + round(line * 1.6)
    line_through(d, [(c - wide / 2 + half, lid), (c + wide / 2 - half, lid)], line, k)
    knob = round(wide * .19)
    line_through(d, [(c - knob, lid), (c - knob, top), (c + knob, top), (c + knob, lid)], line * .9, k)
    line_through(d, [(c - wide * .37, lid), (c - wide * .29, low), (c + wide * .29, low), (c + wide * .37, lid)], line, k)
    if s >= 48:
        for x in (-1, 1):
            line_through(d, [(c + x * wide * .115, lid + (low - lid) * .36), (c + x * wide * .10, lid + (low - lid) * .68)], line * .85, k)


def draw(base, sign, color):
    s = base.width
    big = Image.new("L", (s * FINE, s * FINE), 0)
    sign(ImageDraw.Draw(big), s, FINE)
    mask = big.resize((s, s), Image.BOX)
    # A thin dark edge keeps the sign readable where it comes close to the bright horizon.
    edge = big.filter(ImageFilter.GaussianBlur(FINE * max(.6, s * .012))).resize((s, s), Image.BOX).point(lambda v: min(255, v * 2))
    edge = ImageChops.multiply(edge, base.getchannel("A"))
    out = base.copy()
    out.paste((0, 0, 0, 255), mask=edge.point(lambda v: v * 3 // 4))
    out.putalpha(base.getchannel("A"))
    out.paste(color + (255,), mask=mask)
    return out


def ico(frames):
    """Pictures up to 128 as plain bitmaps: the Windows dialogs of NSIS read those everywhere."""
    blobs = []
    for im in frames:
        if im.width == 256:
            buf = io.BytesIO()
            im.save(buf, "PNG", optimize=True)
            blobs.append(buf.getvalue())
            continue
        w = im.width
        pixels = im.transpose(Image.FLIP_TOP_BOTTOM).tobytes("raw", "BGRA")
        row = (w + 31) // 32 * 4
        alpha = im.transpose(Image.FLIP_TOP_BOTTOM).getchannel("A").tobytes()
        mask = bytearray(row * w)
        for i, a in enumerate(alpha):
            if a == 0:
                mask[i // w * row + i % w // 8] |= 0x80 >> (i % w % 8)
        blobs.append(struct.pack("<IiiHHIIiiII", 40, w, w * 2, 1, 32, 0, len(pixels) + len(mask), 0, 0, 0, 0) + pixels + bytes(mask))
    head, at = struct.pack("<HHH", 0, 1, len(frames)), 6 + 16 * len(frames)
    for im, blob in zip(frames, blobs):
        head += struct.pack("<BBBBHHII", im.width % 256, im.width % 256, 0, 0, 1, 32, len(blob), at)
        at += len(blob)
    return head + b"".join(blobs)


def main():
    app = Image.open(ICONS / "icon.ico")
    bases = [app.ico.getimage((s, s)).convert("RGBA") for s in SIZES]
    for name, sign, color in (("setup", arrow, WHITE), ("remove", can, RED)):
        frames = [draw(b, sign, color) for b in bases]
        (ICONS / f"{name}.ico").write_bytes(ico(frames))
        frames[-1].save(ICONS / f"{name}.png", optimize=True)


if __name__ == "__main__":
    main()
