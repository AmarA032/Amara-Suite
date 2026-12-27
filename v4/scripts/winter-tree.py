"""Grows and renders the small fir of the winter season, bare and covered in snow.

python v4/scripts/winter-tree.py [out folder]     needs numpy and Pillow

Whorls of branches carry twigs, twigs carry needles. Everything is lit on its own and drawn
from back to front, so both pictures show exactly the same tree.
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "ui", "assets", "winter")
W, H, FINAL = 1360, 1760, (340, 440)
SCALE, BASE = 1500, 1740  # Pixels per tree height, row of the trunk's foot.
LIGHT = np.array([-.50, .66, .56]) / np.linalg.norm([-.50, .66, .56])
TILT = np.radians(9)
rng = np.random.default_rng(12)


def unit(v):
    return v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)


def radius(y):
    return .375 * np.clip(1 - (y - .10) / .905, 0, 1) ** .88 + .006


def project(p):
    """Seen from slightly above: what is near also stands lower in the picture."""
    x, y, z = p[..., 0], p[..., 1], p[..., 2]
    zoom = 1 + z * .10
    return W / 2 + x * SCALE * zoom, BASE - (y * np.cos(TILT) - z * np.sin(TILT)) * SCALE - .040 * SCALE


def grow():
    """Needles (root, tip), wood, and places where snow can lie."""
    roots, tips, wood, snow = [], [], [], []

    def needles(start, end, spacing, size, keep=1.):
        axis = end - start
        length = np.linalg.norm(axis)
        axis = axis / (length + 1e-9)
        n = int(length / spacing * keep)
        if n < 1:
            return
        at = start + (end - start) * rng.uniform(0, 1.04, (n, 1))
        around = unit(np.cross(axis, rng.normal(size=(n, 3))))
        around[:, 1] = np.abs(around[:, 1]) * .8 + around[:, 1] * .2
        roots.append(at)
        tips.append(at + unit(axis * .72 + around * .85) * rng.uniform(.75, 1.2, (n, 1)) * size)

    y, whorl = .125, 0
    while y < .955:
        count = int(round(7 + 8 * (1 - y)))
        turn = whorl * 2.4 + rng.uniform(0, .5)
        for i in range(count + int(4 * (1 - y))):
            between = i >= count  # Small shoots fill the gaps between two whorls.
            a = turn + i * 2 * np.pi / count + rng.normal(0, .14)
            h = y + (rng.uniform(.012, .045) if between else rng.normal(0, .005))
            reach = radius(h) * (rng.uniform(.62, .8) if between else rng.uniform(.88, 1.1))
            out = np.array([np.sin(a), 0, np.cos(a)])
            lift = np.interp(h, [.05, .45, .95], [-.05, .16, .85])
            s = np.linspace(0, 1, 9)[:, None]
            path = np.array([0, h, 0]) + out * reach * s + np.array([0, 1, 0]) * reach * (lift * s - .42 * s ** 1.6 + .20 * s ** 3)
            for p, q in zip(path[:-1], path[1:]):
                wood.append((p, q, .0042 * (1.15 - np.linalg.norm(p[[0, 2]]) / (reach + .01))))
                needles(p, q, .0011, .0165)
                snow.append((p + q) / 2)
            side = np.cross(out, [0, 1, 0])
            steps = max(3, int(reach / .0135))
            for k in range(steps):
                f = .10 + .88 * k / steps + rng.uniform(0, .02)
                root = np.array([np.interp(f, s[:, 0], path[:, c]) for c in range(3)])
                size = min(.085, .50 * reach * (1.03 - f) ** .8 + .010) * rng.uniform(.8, 1.15)
                way = out * .74 + side * (1 if k % 2 else -1) * rng.uniform(.62, .84) + np.array([0, rng.uniform(-.2, .02), 0])
                end = root + unit(way) * size
                wood.append((root, end, .0014))
                needles(root, end, .00125, .0145)
                for g in (.35, .7, 1.):
                    snow.append(root + (end - root) * g)
        y += np.interp(y, [.12, .95], [.064, .038])
        whorl += 1
    needles(np.array([0, .93, 0]), np.array([0, 1.0, 0]), .0009, .017)
    return np.concatenate(roots), np.concatenate(tips), wood, np.array(snow)


def lamps():
    k = np.arange(74)
    y = .15 + .79 * (k / 73) ** 1.05
    a = k * .62 + .4
    r = radius(y) * .84
    p = np.stack([np.sin(a) * r, y - r * .16, np.cos(a) * r], -1)
    return p[p[:, 2] > -.06]


def light(p, normal, lamp):
    """Key light, sky, darkness inside the crown and the warm lamps near by."""
    depth = np.clip(np.linalg.norm(p[:, [0, 2]], axis=1) / (radius(p[:, 1]) + .012), 0, 1.1)
    hollow = .10 + .90 * depth ** 2.1
    key = np.clip(normal @ LIGHT, 0, 1) * hollow ** 1.25
    sky = (.5 + .5 * normal[:, 1]) * hollow
    back = np.clip(-p[:, 2] / .3, 0, 1) * .5
    warm = np.zeros(len(p))
    for q in lamp:
        warm += np.clip(1 - np.linalg.norm(p - q, axis=1) / .046, 0, 1) ** 2
    return key * (1 - back), sky * (1 - back), np.minimum(warm, 1.3)


def tone(c):
    c = np.clip(c, 0, None)
    return np.clip((c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14), 0, 1) ** (1 / 2.2)


def sphere(r, tint):
    """A glossy glass ball in a room with a window, the tree around it reflected at the rim."""
    n = int(r * 2 + 4)
    v, u = np.mgrid[0:n, 0:n]
    x, y = (u - n / 2 + .5) / r, -(v - n / 2 + .5) / r
    d = x * x + y * y
    z = np.sqrt(np.clip(1 - d, 0, 1))
    nor = np.stack([x, y, z], -1)
    ref = 2 * z[..., None] * nor - np.array([0, 0, 1])
    env = np.interp(ref[..., 1], [-1, -.2, .5, 1], [.05, .10, .30, .46])
    win = (np.clip(.27 - abs(ref[..., 0] + .50), 0, .05) / .05) * (np.clip(.34 - abs(ref[..., 1] - .56), 0, .06) / .06)
    win *= 1 - .75 * (abs(ref[..., 0] + .50) < .022)
    diffuse = np.clip(nor @ LIGHT, 0, 1)
    tint = np.array(tint)
    c = tint * (env * 1.5 + diffuse * .85 + .05)[..., None] + win[..., None] * np.array([2.6, 2.55, 2.4])
    rim = (1 - z) ** 3
    c = c * (1 - .75 * rim[..., None]) + rim[..., None] * np.array([.05, .13, .08])
    c += (np.clip(nor @ np.array([.62, -.55, .55]), 0, 1) ** 9)[..., None] * tint * .55
    a = np.clip((1 - np.sqrt(d)) * r + .5, 0, 1)
    return Image.fromarray((np.dstack([tone(c * .95), a]) * 255).astype("u1"), "RGBA")


def star(draw, cx, cy, size):
    pts = []
    for i in range(10):
        a, r = np.pi / 2 + i * np.pi / 5 + .05, size * (1 if i % 2 == 0 else .43)
        pts.append(np.array([np.cos(a) * r, np.sin(a) * r, 0]))
    top = np.array([0, 0, size * .34])
    for i in range(10):
        a, b = pts[i], pts[(i + 1) % 10]
        n = unit(np.cross(a - top, b - top))
        lit = np.clip(n @ LIGHT, 0, 1)
        c = np.array([.95, .60, .17]) * (.13 + 1.35 * lit) + np.array([1., .9, .65]) * lit ** 7 * 1.2
        rgb = tuple(int(v * 255) for v in tone(c))
        draw.polygon([(cx + p[0], cy - p[1]) for p in (a, b, top)], fill=rgb + (255,))


def paint(tree, lamp, balls, snowy):
    roots, tips, wood, places = tree
    img = Image.new("RGBA", (W, H))
    draw = ImageDraw.Draw(img)

    trunk = np.linspace(-1, 1, 70)
    for u, v in zip(trunk[:-1], trunk[1:]):
        shade = .16 + .85 * np.clip(np.array([u, .1, (1 - u * u) ** .5]) @ LIGHT, 0, 1)
        c = tone(np.array([.17, .095, .052]) * shade * rng.uniform(.75, 1.2))
        x0, x1 = W / 2 + u * 40, W / 2 + v * 40
        draw.polygon([(x0 * 1.0, H), (x1, H), (x1 + (W / 2 - x1) * .25, H - 260), (x0 + (W / 2 - x0) * .25, H - 260)],
                     fill=tuple(int(q * 255) for q in c) + (255,))

    items = []
    way = unit(tips - roots)
    out = roots * np.array([1, 0, 1])
    normal = unit(unit(out + 1e-6) * .75 + way * .45 + np.array([0, .55, 0]))
    key, sky, warm = light(roots, normal, lamp)
    fresh = np.clip(np.linalg.norm(roots[:, [0, 2]], axis=1) / (radius(roots[:, 1]) + .01), 0, 1) ** 3
    base = np.array([.014, .046, .023]) + fresh[:, None] * np.array([.030, .050, .010])
    base = base * rng.uniform(.65, 1.4, (len(roots), 1))
    colour = base * (3.3 * key + 1.05 * sky + .05)[:, None] + warm[:, None] * np.array([.40, .21, .06]) * .62
    colour = (tone(colour) * 255).astype(int)
    x0, y0 = project(roots)
    x1, y1 = project(tips)
    order = roots[:, 2] + .25 * tips[:, 2]
    items += [(order[i], 0, i) for i in range(len(roots))]

    for i, (p, q, w) in enumerate(wood):
        items.append((1.25 * p[2] - .012, 1, i))
    for i, (p, r, _) in enumerate(balls):
        items.append((1.25 * p[2] + .030, 2, i))
    for i, p in enumerate(lamp):
        items.append((1.25 * p[2] + .034, 3, i))
    if snowy:
        lie = places + rng.normal(0, .003, places.shape) + np.array([0, .0075, 0])
        around = unit(lie * np.array([1, 0, 1]) + 1e-6)
        k, s, g = light(lie, unit(around * .45 + np.array([0, .9, 0])), lamp)
        depth = np.clip(np.linalg.norm(lie[:, [0, 2]], axis=1) / (radius(lie[:, 1]) + .01), 0, 1)
        cover = rng.uniform(size=len(lie)) < .05 + .40 * depth
        size = rng.uniform(.0075, .0150, len(lie)) * (.75 + .45 * depth)
        for i in np.nonzero(cover)[0]:
            items.append((1.25 * lie[i, 2] + .011, 4, i))

    items.sort(key=lambda t: t[0])
    for _, kind, i in items:
        if kind == 0:
            draw.line([(x0[i], y0[i]), (x1[i], y1[i])], fill=(*colour[i], 255), width=3)
        elif kind == 1:
            p, q, w = wood[i]
            a, b = project(p), project(q)
            draw.line([a, b], fill=(38, 27, 19, 255), width=max(2, int(w * SCALE)))
        elif kind == 2:
            p, r, tint = balls[i]
            x, y = project(p)
            shade = Image.new("RGBA", (int(r * 5), int(r * 5)))
            ImageDraw.Draw(shade).ellipse([r * 1.4, r * 1.6, r * 3.9, r * 4.1], fill=(2, 9, 6, 165))
            shade = shade.filter(ImageFilter.GaussianBlur(r * .28))
            img.alpha_composite(shade, (int(x - r * 2.5), int(y - r * 2.5)))
            draw = ImageDraw.Draw(img)
            draw.rectangle([x - r * .20, y - r * 1.22, x + r * .20, y - r * .86], fill=(178, 142, 74, 255))
            ball = sphere(r, tint)
            img.alpha_composite(ball, (int(x - ball.width / 2), int(y - ball.height / 2)))
            draw = ImageDraw.Draw(img)
            if snowy:
                draw.chord([x - r * .74, y - r * 1.20, x + r * .74, y - r * .20], 180, 360, fill=(240, 246, 252, 255))
        elif kind == 3:
            x, y = project(lamp[i])
            draw.ellipse([x - 7, y - 9, x + 7, y + 9], fill=(255, 205, 120, 255))
            draw.ellipse([x - 4.5, y - 6, x + 4.5, y + 5], fill=(255, 247, 222, 255))
        else:
            x, y = project(lie[i])
            r = size[i] * SCALE
            c = np.array([.80, .86, .95]) * (.13 + 1.15 * k[i] + .50 * s[i]) + g[i] * np.array([.42, .24, .08]) * .6
            low = tone(c * np.array([.44, .52, .68]))
            high = tone(c * 1.12)
            draw.ellipse([x - r, y - r * .55, x + r, y + r * .80], fill=tuple(int(v * 255) for v in low) + (255,))
            draw.ellipse([x - r * .96, y - r * .72, x + r * .90, y + r * .42], fill=tuple(int(v * 255) for v in high) + (255,))

    x, y = project(np.array([0, 1.012, 0]))
    star(draw, float(x), float(y) - 12, 66)
    if snowy:
        draw.chord([x - 26, y - 56, x + 22, y - 22], 180, 360, fill=(244, 248, 253, 255))

    # The lamps light the needles around them. Nothing spills past the tree itself.
    halo = Image.new("L", (W, H))
    spots = ImageDraw.Draw(halo)
    for p in lamp:
        if p[2] > .02:
            x, y = project(p)
            spots.ellipse([x - 15, y - 15, x + 15, y + 15], fill=150)
    halo = np.asarray(halo.filter(ImageFilter.GaussianBlur(13)), "f4")[..., None] / 255
    px = np.asarray(img, "f4") / 255
    rgb = 1 - (1 - px[..., :3]) * (1 - halo * np.array([1., .74, .38]) * .55)
    return np.dstack([rgb, px[..., 3]])


def save(px, name):
    pre = np.dstack([px[..., :3] * px[..., 3:], px[..., 3]]).astype("f4")
    ch = [np.asarray(Image.fromarray(pre[..., k]).resize(FINAL, Image.LANCZOS)) for k in range(4)]
    a = np.clip(ch[3], 0, 1)
    rgb = np.stack([np.clip(c / np.maximum(a, 1e-4), 0, 1) for c in ch[:3]], -1)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name)
    Image.fromarray((np.dstack([rgb, a]) * 255 + .5).astype("u1"), "RGBA").save(path, quality=88, method=6)
    print(name, FINAL, os.path.getsize(path) // 1024, "KB")


if __name__ == "__main__":
    tree, lamp = grow(), lamps()
    print(len(tree[0]), "needles", len(tree[2]), "twigs", len(tree[3]), "places for snow")
    colours = [(.62, .020, .035), (.86, .50, .13), (.60, .68, .78), (.62, .020, .035), (.78, .40, .10)]
    balls = []
    for i in range(34):
        y = .155 + .72 * (i / 33) ** .92
        a = i * 2.399 + .7
        r = radius(y) * .92
        p = np.array([np.sin(a) * r, y - r * .24, np.cos(a) * r])
        if p[2] > .03 * (1 - y):
            balls.append((p, float(np.interp(y, [.1, .9], [46, 27]) * rng.uniform(.88, 1.1)), colours[i % 5]))
    state = rng.bit_generator.state
    for snowy, name in ((False, "tree.webp"), (True, "tree-snow.webp")):
        rng.bit_generator.state = state
        save(paint(tree, lamp, balls, snowy), name)
