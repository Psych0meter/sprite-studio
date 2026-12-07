#!/usr/bin/env python3
"""pxtool: image helpers of Sprite Studio (pixel grid, clean-up, colours, palettes).

  pxtool.py describe <sprite>... [--glows] [--neutral]   colour words for the prompt
  pxtool.py init     <sprite> <out.png> [--size 64] [--mask MASK] [--canvas 512]
  pxtool.py post     <render.png> <out.png> [--size 128] [--grid INIT.json] [--mirror auto --orig SPRITE]
                     [--max-colours 64] [--outline-style dark|selective] [--edge 0.5] [--no-outline] [--min-part 0.004] [--key-tol 70]
                     [--keep-green] [--no-tidy] [--keep-mask MASK --base SPRITE] [--legacy --margin 2]
  pxtool.py sheet    <out.png> <folder>... [--cell 160]
  pxtool.py morph    <from.png> <to.png> <folder> [--frames 6] [--ease inout] [--mode morph|dissolve|flow|parts] [--follow 0.3] [--pieces 10] [--symmetric] [--anchor center|bottom]
  pxtool.py transition-build <folder> --name NAME [--fps 10] [--loop loop|pingpong|none]
  pxtool.py palette-extract | palette-apply | palette-autotune | palette-words | palette-export

`init` puts a sprite on the flat green background the LoRA was trained on,
scaled up by a whole factor (512 // size: 8 for 64 px, 4 for 128 px), to
start a generation from; it writes the pixel grid next to it.

`post` turns a render into a sprite: the green background removed by
flood fill from the border (so light pixels of the sprite stay), green shadows and
edge blends removed, holes inside the sprite filled, small loose specks
dropped (real side parts kept), the render's own colours kept (256 at most, 64 by default),
one sprite pixel per block of the pixel grid (majority vote, the grid's
phase matched to the render), lone pixels tidied, a dark outline, an optional mirror. It also writes
a 4x preview and prints the sprite-standard checks.

`morph` computes the frames between two sprites (no model: shapes move, colours switch in an ordered dither,
only the sprites' own colours appear); `transition-build` writes a transition's sprite sheet, json and gif.

`sheet` lays out an original and its variants for comparison. The palette-*
commands make, apply and export the palettes of the web app (see below).

Needs numpy, pillow, scipy.
"""

import argparse
import colorsys
import json
import math
import os
import re
import sys
from collections import Counter

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.optimize import linear_sum_assignment
from scipy.spatial import cKDTree
from scipy.spatial.distance import cdist

# The flat background the LoRA was trained on, removed after generation.
KEY = "#00ff00"


def hex_to_rgb(h):
    h = h.strip().lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def rgb_to_hex(c):
    return "#{:02x}{:02x}{:02x}".format(*tuple(int(v) for v in c[:3]))


def opaque_colours(paths):
    cnt = Counter()
    for p in paths:
        a = np.array(Image.open(p).convert("RGBA")).reshape(-1, 4)
        a = a[a[:, 3] > 200][:, :3]
        for c, n in zip(*np.unique(a, axis=0, return_counts=True), strict=False):
            cnt[tuple(int(v) for v in c)] += int(n)
    return cnt


def _quantize(cnt, k):
    """`k` colours for a {colour: count} set, median cut weighted by
    sqrt(count) so rare shades are not swamped by the big areas."""
    if k <= 0 or not cnt:
        return []
    if len(cnt) <= k:
        return list(cnt)
    data = []
    for c, n in cnt.items():
        data += [c] * max(1, int(math.sqrt(n)))
    w = math.ceil(math.sqrt(len(data)))
    data += [data[0]] * (w * w - len(data))
    img = Image.new("RGB", (w, w))
    img.putdata(data)
    q = img.quantize(k, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    pal = q.getpalette()[: k * 3]
    used = sorted(set(np.array(q).reshape(-1).tolist()))
    return [tuple(pal[i * 3 : i * 3 + 3]) for i in used]


def _is_glow(c):
    return _sat(c) > 0.45 and _val(c) > 0.45


MAX_COLOURS = 256  # the most colours a palette or a clean-up can hold
STANDARD_COLOURS = 64  # the usual sprite limit (the default; the standard check is relaxed above it)


def palette_of(cnt, max_colours=64):
    """Up to `max_colours` colours. The glows (bright saturated colours) get
    slots of their own (6 to 20, by how much of the art they are) so cores
    and lights keep their brightest shades instead of being merged into the
    body's mid-tones."""
    if len(cnt) <= max_colours:
        cols = list(cnt)
    else:
        glow = {c: n for c, n in cnt.items() if _is_glow(c)}
        rest = {c: n for c, n in cnt.items() if not _is_glow(c)}
        gw = sum(math.sqrt(n) for n in glow.values())
        tw = gw + sum(math.sqrt(n) for n in rest.values())
        k_glow = 0 if not glow else int(np.clip(round(max_colours * 2 * gw / max(tw, 1)), 6, 20))
        k_glow = min(k_glow, len(glow), max_colours // 2)
        cols = _quantize(glow, k_glow) + _quantize(rest, max_colours - k_glow)
    return sorted(set(cols), key=lambda c: sum(c))[:max_colours]


def _hsv(c):
    return colorsys.rgb_to_hsv(*(v / 255.0 for v in c))


def _sat(c):
    return _hsv(c)[1]


def _val(c):
    return _hsv(c)[2]


def hue_name(c):
    h, s, v = _hsv(c)
    if s < 0.12:
        base = "grey"
    else:
        deg = h * 360
        for limit, name in [
            (15, "red"),
            (40, "orange"),
            (65, "yellow"),
            (160, "green"),
            (200, "cyan"),
            (250, "blue"),
            (290, "violet"),
            (330, "magenta"),
            (361, "red"),
        ]:
            if deg < limit:
                base = name
                break
        if s < 0.35:
            base = {"red": "mauve", "magenta": "mauve", "violet": "grey-violet"}.get(base, "greyish " + base)
    tone = "dark " if v < 0.35 else ("light " if v > 0.75 else "")
    return tone + base


def _family(c):
    return hue_name(c).replace("dark ", "").replace("light ", "")


def describe_glows(paths, min_share=0.05):
    """Every glow family that is a real part of the sprites, for a sprite that
    carries several groups' colours: "red, orange, blue and violet"."""
    cnt = opaque_colours(paths)
    glow = Counter()
    for c, n in cnt.items():
        if _val(c) > 0.45 and _sat(c) > 0.45:
            glow[_family(c)] += n
    total = sum(glow.values()) or 1
    names = [f for f, n in glow.most_common() if n / total >= min_share]
    if len(names) > 1:
        names = names[:-1] + ["and " + names[-1]]
    return (", " if len(names) > 2 else " ").join(names)


def sheet(dst, rows, cell=160):
    """A comparison sheet: one row per sprite folder, its original first (the
    file orig.png) then every variant, on a dark background, upscaled with
    nearest so the pixels stay crisp."""
    import glob as _glob
    import os

    rows = [r for r in rows if os.path.isdir(r)]
    data = []
    for r in sorted(rows):
        files = [os.path.join(r, "orig.png")] if os.path.exists(os.path.join(r, "orig.png")) else []
        files += sorted(
            f
            for f in _glob.glob(os.path.join(r, "*.png"))
            if not f.endswith("_x4.png") and os.path.basename(f) not in ("orig.png", "init.png")
        )
        if files:
            data.append((os.path.basename(r.rstrip("/")), files))
    if not data:
        print("nothing to show")
        return
    cols = max(len(f) for _, f in data)
    out = Image.new("RGBA", (cols * cell, len(data) * (cell + 14)), (34, 34, 44, 255))
    from PIL import ImageDraw

    dr = ImageDraw.Draw(out)
    for j, (name, files) in enumerate(data):
        y = j * (cell + 14)
        dr.text((4, y + 1), name, fill=(220, 220, 220, 255))
        for i, f in enumerate(files):
            im = Image.open(f).convert("RGBA")
            s = max(1, (cell - 8) // max(im.size))
            im = im.resize((im.width * s, im.height * s), Image.Resampling.NEAREST)
            if im.width > cell - 8 or im.height > cell - 8:
                im.thumbnail((cell - 8, cell - 8), Image.Resampling.NEAREST)
            out.alpha_composite(im, (i * cell + (cell - im.width) // 2, y + 14 + (cell - im.height) // 2))
    out.save(dst)
    print(dst, f"{len(data)} rows")


def describe(paths, neutral=False):
    """Colour words for the prompt, from colour families (summed over every
    shade): the body (the most used family that is not near black), light
    plating if a lot of it is near white, and the glow (the most used
    saturated bright family). neutral: words for things that are not vehicles
    (items, rocks, icons): "body" and "highlights" instead of "metal hull"
    and "armour plating"."""
    return describe_counts(opaque_colours(paths), neutral)


def describe_counts(cnt, neutral=False):
    """describe() for a {colour: count} set (a sprite's pixels, a palette's weights)."""
    total = sum(cnt.values())
    body, light, glow = Counter(), 0, Counter()
    for c, n in cnt.items():
        _h, s, v = _hsv(c)
        if v > 0.7 and s < 0.2:
            light += n
        elif v > 0.45 and s > 0.45:
            glow[_family(c)] += n
        elif v > 0.1:
            body[_family(c)] += n
    parts = []
    if body:
        parts.append("dark " + body.most_common(1)[0][0] + (" body" if neutral else " metal hull"))
    if light > 0.12 * total:
        parts.append("white highlights" if neutral else "white armour plating")
    parts.append("near-black shadows")
    if glow:
        parts.append("bright glowing " + glow.most_common(1)[0][0] + " lights, high contrast")
    return ", ".join(parts)


# ---------------------------------------------------------------- palettes
#
# A palette is a JSON file: {"id", "label", "colours": ["#rrggbb", ...],
# "weights": [n, ...] (how much of the art each colour is, optional),
# "tune": {"hue", "saturation", "brightness", "contrast"} (-100..100, hue in
# degrees), "mode": "tune" | "snap" | "match", "words": true (colour words of
# the prompt from the palette)}. Applied to a finished sprite:
#   tune   the sprite's own colours, only adjusted by the tuning;
#   snap   every pixel takes the nearest colour of the (tuned) palette;
#   match  the sprite's light and shade are first spread like the palette's
#          (a dark render gets the palette's brightness), then snapped.
# The web app's preview (app.js applyPalette) does the same arithmetic: keep
# the two in step.

TUNE_KEYS = ("hue", "saturation", "brightness", "contrast")


def load_palette(path):
    """A palette from .json, .hex (one colour per line, Lospec), .gpl (GIMP) or
    an image (its colours, 256 at most)."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".json":
        with open(path) as fh:
            pal = json.load(fh)
    elif ext in (".hex", ".txt"):
        with open(path) as fh:
            cols = [ln.strip() for ln in fh if re.fullmatch(r"#?[0-9a-fA-F]{6}", ln.strip())]
        pal = {"colours": ["#" + c.lstrip("#").lower() for c in cols]}
    elif ext == ".gpl":
        cols = []
        with open(path) as fh:
            for line in fh:
                m = re.match(r"\s*(\d+)\s+(\d+)\s+(\d+)", line)
                if m:
                    cols.append(rgb_to_hex([int(m.group(i)) for i in (1, 2, 3)]))
        pal = {"colours": cols}
    else:
        pal = extract_palette([path], MAX_COLOURS)
    pal.setdefault("id", re.sub(r"[^a-z0-9_]+", "_", os.path.splitext(os.path.basename(path))[0].lower()).strip("_"))
    pal.setdefault("label", pal["id"])
    pal.setdefault("colours", [])
    pal.setdefault("weights", [])
    pal.setdefault("tune", {})
    pal.setdefault("mode", "snap" if pal["colours"] else "tune")
    pal.setdefault("words", False)
    for k in TUNE_KEYS + ("light",):
        pal["tune"].setdefault(k, 0)
    return pal


def extract_palette(paths, n=32):
    """The colours (n at most) of some sprites, with how much each is used."""
    cnt = opaque_colours(paths)
    cols = palette_of(cnt, n) if cnt else []
    weights = [0] * len(cols)
    if cols:
        arr = np.array(cols)
        for c, k in cnt.items():
            i = int((((arr - np.array(c)) ** 2) * np.array([3, 4, 2])).sum(1).argmin())
            weights[i] += k
    return {
        "colours": [rgb_to_hex(c) for c in cols],
        "weights": weights,
        "tune": dict.fromkeys(TUNE_KEYS, 0),
        "mode": "snap",
        "words": False,
    }


def tune_rgb(rgb, tune):
    """rgb: (..., 3) uint8. Hue turned, saturation scaled, brightness as a
    gamma on the value (+50: darks lifted a lot, -50: darkened), contrast
    around mid-grey; in HSV."""
    t = {k: float((tune or {}).get(k, 0) or 0) for k in TUNE_KEYS}
    if not any(t.values()):
        return rgb
    x = rgb.astype(np.float64) / 255.0
    mx, mn = x.max(-1), x.min(-1)
    d = mx - mn
    v = mx
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1), 0)
    r, g, b = x[..., 0], x[..., 1], x[..., 2]
    dd = np.where(d > 0, d, 1)
    h = np.where(mx == r, ((g - b) / dd) % 6, np.where(mx == g, (b - r) / dd + 2, (r - g) / dd + 4)) / 6.0
    h = np.where(d > 0, h, 0)
    h = (h + t["hue"] / 360.0) % 1.0
    s = np.clip(s * (1 + t["saturation"] / 100.0), 0, 1)
    v = np.power(v, 2.0 ** (-t["brightness"] / 50.0))
    v = np.clip((v - 0.5) * (1 + t["contrast"] / 100.0) + 0.5, 0, 1)
    i = np.floor(h * 6).astype(int) % 6
    f = h * 6 - np.floor(h * 6)
    p, q, u = v * (1 - s), v * (1 - s * f), v * (1 - s * (1 - f))
    out = np.stack(
        [
            np.choose(i, [v, q, p, p, u, v]),
            np.choose(i, [u, v, v, q, p, p]),
            np.choose(i, [p, p, u, v, v, q]),
        ],
        -1,
    )
    return np.clip(np.floor(out * 255 + 0.5), 0, 255).astype(np.uint8)  # rounds like Math.round (app.js)


def _lum(rgb):
    return rgb[..., 0] * 0.299 + rgb[..., 1] * 0.587 + rgb[..., 2] * 0.114


def relight(canvas, strength):
    """Light from the top (strength > 0, up to 100) or from below (< 0): every
    opaque pixel near a top edge of the silhouette is brightened and near a
    bottom edge darkened, by how close it is to that edge (within r pixels,
    r = the sprite's height / 12, 2 at least); the inside is left as it is.
    Sprites painted lit from below have their highlights on the lower edges:
    this turns them back. app.js relight() does the same arithmetic."""
    s = float(strength or 0) / 100.0
    op = canvas[..., 3] > 0
    if not s or not op.any():
        return canvas
    rows = np.where(op.any(1))[0]
    r = max(2, int(np.floor((rows[-1] - rows[0] + 1) / 12 + 0.5)))
    H = op.shape[0]
    up = np.full(op.shape, r)
    down = np.full(op.shape, r)
    found_u = np.zeros(op.shape, bool)
    found_d = np.zeros(op.shape, bool)
    for k in range(1, r + 1):
        above = np.zeros(op.shape, bool)  # transparent (or outside) k pixels above
        above[:k] = True
        above[k:] = ~op[:-k] if k < H else True
        below = np.zeros(op.shape, bool)
        below[H - k :] = True
        below[: H - k] = ~op[k:] if k < H else True
        nu = above & ~found_u
        up[nu] = k
        found_u |= above
        nd = below & ~found_d
        down[nd] = k
        found_d |= below
    shade = (down - up) / (r - 1)
    f = 1.0 + s * shade
    out = canvas.copy()
    rgb = out[..., :3].astype(np.float64) * f[..., None]
    out[..., :3] = np.where(op[..., None], np.clip(np.floor(rgb + 0.5), 0, 255), out[..., :3]).astype(np.uint8)
    return out


def apply_palette(canvas, pal):
    """The palette on a finished RGBA sprite (uint8 array), in place of its colours."""
    op = canvas[..., 3] > 0
    if not op.any():
        return canvas
    canvas = relight(canvas, (pal.get("tune") or {}).get("light", 0))
    out = canvas.copy()
    px = out[op][:, :3]
    mode = pal.get("mode", "snap")
    if mode == "tune" or not pal.get("colours"):
        px = tune_rgb(px, pal.get("tune"))
    else:
        cols = tune_rgb(np.array([hex_to_rgb(c) for c in pal["colours"]], dtype=np.uint8), pal.get("tune"))
        if mode == "match":
            w = np.array(pal.get("weights") or [1] * len(cols), dtype=np.float64)
            w = w if len(w) == len(cols) and w.sum() > 0 else np.ones(len(cols))
            pl = _lum(cols.astype(np.float64))
            order = np.argsort(pl, kind="stable")
            cum = np.cumsum(w[order]) / w.sum()
            lum = _lum(px.astype(np.float64))
            rank = np.empty(len(lum))
            rank[np.argsort(lum, kind="stable")] = (np.arange(len(lum)) + 0.5) / len(lum)
            target = pl[order][np.minimum(np.searchsorted(cum, rank), len(cols) - 1)]
            f = px.astype(np.float64)
            scaled = f * (target / np.maximum(lum, 1.0))[:, None]
            dark = lum < 1.0
            scaled[dark] = target[dark, None]
            px = np.clip(np.floor(scaled + 0.5), 0, 255).astype(np.uint8)
        px = _snap(px[None], cols.astype(np.int32))[0]
    out[op, :3] = px
    return out


def _opaque_pixels(paths, limit=20000):
    """The opaque pixels of some sprites (an even sample when there are many)."""
    parts = []
    for p in paths:
        a = np.array(Image.open(p).convert("RGBA")).reshape(-1, 4)
        parts.append(a[a[:, 3] > 127][:, :3])
    px = np.concatenate(parts) if parts else np.zeros((0, 3), np.uint8)
    if len(px) > limit:
        px = px[np.linspace(0, len(px) - 1, limit).astype(int)]
    return px


def colour_stats(px):
    """Mean and spread of the value (HSV), mean saturation, of (N, 3) uint8 pixels."""
    if not len(px):
        return {"value": 0.0, "spread": 0.0, "saturation": 0.0}
    x = px.astype(np.float64) / 255.0
    mx, mn = x.max(1), x.min(1)
    s = np.where(mx > 0, (mx - mn) / np.where(mx > 0, mx, 1), 0)
    return {"value": float(mx.mean()), "spread": float(mx.std()), "saturation": float(s.mean())}


def auto_tune(px, target, hue=0.0):
    """The tuning (brightness, contrast, saturation) that gives pixels `px` the
    value, spread and saturation of `target` (colour_stats of the reference):
    each setting adjusted in turn by bisection, a few rounds, measured with
    tune_rgb itself so the result is what generation will make."""
    t = {"hue": hue, "saturation": 0.0, "brightness": 0.0, "contrast": 0.0}

    def stat(key, val):
        t2 = dict(t, **{key: val})
        return colour_stats(tune_rgb(px, t2))

    goals = (
        ("brightness", "value", -100, 100),
        ("contrast", "spread", -100, 100),
        ("saturation", "saturation", -100, 100),
    )
    for _ in range(4):
        for key, measure, lo, hi in goals:
            want = target[measure]
            a, b = lo, hi
            for _ in range(14):  # every one of these grows with its setting
                mid = (a + b) / 2
                if stat(key, mid)[measure] < want:
                    a = mid
                else:
                    b = mid
            t[key] = round((a + b) / 2)
    return t


def palette_words(pal, neutral=False):
    cols = tune_rgb(np.array([hex_to_rgb(c) for c in pal.get("colours", [])], dtype=np.uint8), pal.get("tune"))
    w = pal.get("weights") or [1] * len(cols)
    if len(w) != len(cols):
        w = [1] * len(cols)
    return (
        describe_counts(
            Counter({tuple(int(v) for v in c): int(n) or 1 for c, n in zip(cols, w, strict=False)}), neutral
        )
        if len(cols)
        else ""
    )


def recolour(src, dst, pal):
    """The palette on an existing sprite file (a result, a source sprite)."""
    a = np.array(Image.open(src).convert("RGBA"))
    a[..., 3] = np.where(a[..., 3] > 127, 255, 0)
    img = Image.fromarray(apply_palette(a, pal), "RGBA")
    img.save(dst)
    img.resize((img.width * 4, img.height * 4), Image.Resampling.NEAREST).save(dst.rsplit(".", 1)[0] + "_x4.png")


def export_palette(pal, fmt):
    """The palette as text (.hex, .gpl) or PNG bytes (one 8x8 swatch per colour)."""
    cols = (
        [
            rgb_to_hex(c)
            for c in tune_rgb(np.array([hex_to_rgb(c) for c in pal["colours"]], dtype=np.uint8), pal.get("tune"))
        ]
        if pal.get("colours")
        else []
    )
    if fmt == "hex":
        return "\n".join(c.lstrip("#") for c in cols) + "\n"
    if fmt == "gpl":
        lines = ["GIMP Palette", f"Name: {pal.get('label', pal.get('id', 'palette'))}", "Columns: 8", "#"]
        lines += [f"{r:3d} {g:3d} {b:3d}\t{c}" for c in cols for r, g, b in [hex_to_rgb(c)]]
        return "\n".join(lines) + "\n"
    if fmt == "png":
        import io

        img = Image.new("RGB", (8 * max(1, len(cols)), 8))
        for i, c in enumerate(cols):
            img.paste(hex_to_rgb(c), (i * 8, 0, i * 8 + 8, 8))
        buf = io.BytesIO()
        img.save(buf, "PNG")
        return buf.getvalue()
    raise ValueError(f"unknown format {fmt}")


def pixel_scale(size, canvas=512):
    """The whole number of render pixels per sprite pixel: the training
    images, the init images and the clean-up all use the same one, so the
    model's pixels land on the grid the clean-up reads."""
    return max(1, canvas // max(1, size))


def fit_sprite(im, size):
    """The sprite on a size x size canvas: kept as it is when it already has
    that size, otherwise its content scaled (nearest) to fill about 88 % of
    it, like the project's own sprites."""
    if max(im.size) == size:
        return im
    box = im.getbbox() or (0, 0, im.width, im.height)
    im = im.crop(box)
    fit = size - 2 * max(1, round(size * 0.06))
    s = fit / max(im.size)
    im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.Resampling.NEAREST)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.alpha_composite(im, ((size - im.width) // 2, (size - im.height) // 2))
    return out


def grid_for(w, h, canvas=512, scale=None):
    k = scale or pixel_scale(max(w, h), canvas)
    return {"k": k, "w": w, "h": h, "ox": (canvas - w * k) // 2, "oy": (canvas - h * k) // 2, "canvas": canvas}


def prepare_init(src, dst, key=KEY, canvas=512, size=None, mask=None):
    """The source sprite scaled up by a whole factor on the key colour, so the
    model starts from the right silhouette, on the right background, on the
    pixel grid the clean-up will read. Writes <dst>.json (the grid) and
    <dst>_base.png (the sprite at its final size, for touch-ups). With a
    mask (white = redo, at the sprite's final size), also <dst>_mask.png,
    the mask at render size for the sampler."""
    im = Image.open(src).convert("RGBA")
    if size:
        im = fit_sprite(im, size)
    g = grid_for(im.width, im.height, canvas)
    k = g["k"]
    big = im.resize((im.width * k, im.height * k), Image.Resampling.NEAREST)
    out = Image.new("RGBA", (canvas, canvas), hex_to_rgb(key) + (255,))
    out.alpha_composite(big, (g["ox"], g["oy"]))
    out.convert("RGB").save(dst)
    stem = dst.rsplit(".", 1)[0]
    im.save(stem + "_base.png")
    with open(dst + ".json", "w") as fh:
        json.dump(g, fh)
    if mask:
        m = Image.open(mask).convert("L")
        if m.size != im.size:
            m = m.resize(im.size, Image.Resampling.NEAREST)
        a = np.array(m) > 127
        a = ndimage.binary_dilation(a, iterations=1)  # a little context around the strokes
        Image.fromarray((a * 255).astype(np.uint8), "L").save(stem + "_mask_small.png")
        big = np.zeros((canvas, canvas), np.uint8)
        big[g["oy"] : g["oy"] + im.height * k, g["ox"] : g["ox"] + im.width * k] = (
            np.kron(a, np.ones((k, k))).astype(np.uint8) * 255
        )
        Image.fromarray(big, "L").convert("RGB").save(stem + "_mask.png")
    return g


def _snap(rgb, pal):
    """Nearest palette colour for every pixel (weighted RGB distance). Each distinct colour is looked up once:
    a render has far fewer colours than pixels, and the clean-up is re-run live while settings are dragged."""
    flat = rgb.reshape(-1, 3).astype(np.int32)
    codes = (flat[:, 0] << 16) | (flat[:, 1] << 8) | flat[:, 2]
    uniq, first, inv = np.unique(codes, return_index=True, return_inverse=True)
    p = pal.astype(np.int32)
    wts = np.array([3, 4, 2])
    out = np.empty((len(uniq), 3), np.uint8)
    for i in range(0, len(uniq), 4096):
        u = flat[first[i : i + 4096]]
        d = (((u[:, None, :] - p[None, :, :]) ** 2) * wts).sum(-1)
        out[i : i + 4096] = p[d.argmin(1)]
    return out[inv.reshape(-1)].reshape(rgb.shape)


def _key_like(rgb, key, tol, min_sat=0.3):
    """Background pixels: close to the key colour, or of the key's hue at any
    brightness (the soft shadows and edge blends the model paints onto the
    key colour are darker or paler versions of it)."""
    hue_tol = 35.0
    k = np.array(hex_to_rgb(key))
    close = np.linalg.norm(rgb.astype(int) - k, axis=-1) < tol
    f = rgb.astype(float) / 255.0
    mx, mn = f.max(-1), f.min(-1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    r, g, b = f[..., 0], f[..., 1], f[..., 2]
    d = np.maximum(mx - mn, 1e-6)
    hue = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60.0
    kh = _hsv(k)[0] * 360.0
    dh = np.abs((hue - kh + 180) % 360 - 180)
    tinted = (dh < hue_tol) & (sat > min_sat) & (mx > 0.08)
    return close | tinted


def _luma(rgb):
    f = rgb.astype(float)
    return 0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2]


def _symmetric(path, threshold=0.9):
    """Whether a sprite is left-right symmetric (its silhouette overlaps its
    mirror image by `threshold` or more)."""
    a = np.array(Image.open(path).convert("RGBA"))[..., 3] > 0
    ys, xs = np.nonzero(a)
    if not len(xs):
        return False
    a = a[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    m = a[:, ::-1]
    return (a & m).sum() / max(1, (a | m).sum()) >= threshold


SPECK = 72  # how far (summed over red, green, blue) a lone pixel may be from its surroundings to count as speckle


def _tidy(canvas, pal, outline=True, style="dark", speck=SPECK):
    """Pixel-art tidying at the final size: lone pixels that match none of
    their 8 neighbours take the neighbourhood's colour (the speckle the
    model leaves), and the edge of the silhouette gets a dark outline, as in
    the hand-drawn sprites (glows on the edge are kept). style "selective":
    each outline pixel takes a darker shade of its own colour (selective
    outlining) instead of the palette's darkest colour."""
    h, w = canvas.shape[:2]
    alpha = canvas[..., 3] > 0
    rgb = canvas[..., :3].astype(np.int64)
    code = (rgb[..., 0] << 16) | (rgb[..., 1] << 8) | rgb[..., 2]
    out = canvas.copy()
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            if not alpha[y, x]:
                continue
            nb = code[y - 1 : y + 2, x - 1 : x + 2][alpha[y - 1 : y + 2, x - 1 : x + 2]]
            if len(nb) < 7:
                continue
            others = nb[nb != code[y, x]]
            if len(others) == len(nb) - 1:  # matches no neighbour
                v, c = np.unique(others, return_counts=True)
                if c.max() >= 3:
                    best = int(v[c.argmax()])
                    new = (best >> 16 & 255, best >> 8 & 255, best & 255)
                    # Only a near shade of its surroundings is speckle; a pixel that stands out (a light,
                    # a rivet, a highlight) was drawn on purpose and stays.
                    if sum(abs(int(p) - q) for p, q in zip(canvas[y, x, :3], new, strict=True)) <= speck:
                        out[y, x, :3] = new
    if not outline:
        return out
    darkest = pal[np.argmin(_luma(pal))]
    inner = ndimage.binary_erosion(alpha)
    edge = alpha & ~inner
    luma = _luma(pal)
    for y, x in zip(*np.nonzero(edge), strict=False):
        own = tuple(int(v) for v in out[y, x, :3])
        if _is_glow(own):
            continue
        if style == "selective":
            darker = pal[luma < _luma(np.array([own]))[0] * 0.75]
            if len(darker):
                target = np.array(own) * 0.55
                out[y, x, :3] = darker[(((darker - target) ** 2) * np.array([3, 4, 2])).sum(1).argmin()]
                continue
        out[y, x, :3] = darkest
    return out


def _grid_phase(rgb, fg, g):
    """Where the model's pixel grid really starts: (ox, oy), the expected start moved by up to half a block
    to where the blocks are the most uniform (the model may draw its pixels a little off the grid)."""
    k, w, h = g["k"], g["w"], g["h"]
    H, W = fg.shape
    best = (g["ox"], g["oy"])
    if k < 2:
        return best
    luma = _luma(rgb)
    scores = {}
    r = k // 2
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            ox, oy = g["ox"] + dx, g["oy"] + dy
            # The first whole block inside the render: a grid that starts off the image (a sprite that
            # fills its canvas, shifted left or up) is read from its next block, not from pixel 0, which
            # would score the unshifted grid under the shifted grid's name.
            x0, y0 = ox + k * (-(ox // k) if ox < 0 else 0), oy + k * (-(oy // k) if oy < 0 else 0)
            nx, ny = (min(W, ox + w * k) - x0) // k, (min(H, oy + h * k) - y0) // k
            if nx < 1 or ny < 1:
                continue
            blk = luma[y0 : y0 + ny * k, x0 : x0 + nx * k].reshape(ny, k, nx, k)
            m = fg[y0 : y0 + ny * k, x0 : x0 + nx * k].reshape(ny, k, nx, k)
            var = blk.var(axis=(1, 3))
            full = m.all(axis=(1, 3))
            # (equal scores: the grid nearest to the expected one)
            scores[(ox, oy)] = (var[full].mean() if full.any() else 1e9, abs(dx) + abs(dy))
    return min(scores, key=scores.get) if scores else best


def _grid_sample(rgb, fg, pal, g, search=True, edge=0.5):
    """One sprite pixel per k x k block of the render, on the grid of the
    init image (or of the training images): opaque when most of the block
    is body (edge: the share, 0.5 by default), coloured by the block's most
    common (palette-snapped) colour."""
    k, w, h = g["k"], g["w"], g["h"]
    snapped = _snap(rgb, pal)
    codes = (snapped[..., 0].astype(np.int64) << 16) | (snapped[..., 1].astype(np.int64) << 8) | snapped[..., 2]
    H, W = fg.shape
    best = _grid_phase(rgb, fg, g) if search else (g["ox"], g["oy"])
    ox, oy = best
    out = np.zeros((h, w, 4), np.uint8)
    for j in range(h):
        for i in range(w):
            y0, x0 = oy + j * k, ox + i * k
            if y0 < 0 or x0 < 0 or y0 + k > H or x0 + k > W:
                continue
            m = fg[y0 : y0 + k, x0 : x0 + k]
            if m.mean() < edge:
                continue
            c = codes[y0 : y0 + k, x0 : x0 + k][m]
            v, cnts = np.unique(c, return_counts=True)
            b = int(v[cnts.argmax()])
            out[j, i] = (b >> 16 & 255, b >> 8 & 255, b & 255, 255)
    return out


def _legacy_fit(rgb, fg, pal, size, margin, mirror):
    """The first clean-up: crop the body, fit it into size - 2*margin px
    with a majority vote per block (blocks of any size, off the model's
    pixel grid: noisier than the grid sampling)."""
    ys, xs = np.nonzero(fg)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    rgb, fg = rgb[y0:y1, x0:x1], fg[y0:y1, x0:x1]
    h, w = fg.shape
    s = (size - 2 * margin) / max(h, w)
    oh, ow = max(1, round(h * s)), max(1, round(w * s))

    # 5. Majority vote per output pixel (snapped colours), opaque if most of
    #    its block is body.
    snapped = _snap(rgb, pal)
    codes = (snapped[..., 0].astype(np.int64) << 16) | (snapped[..., 1].astype(np.int64) << 8) | snapped[..., 2]
    out = np.zeros((oh, ow, 4), np.uint8)
    yb = np.linspace(0, h, oh + 1).astype(int)
    xb = np.linspace(0, w, ow + 1).astype(int)
    for j in range(oh):
        for i in range(ow):
            m = fg[yb[j] : yb[j + 1], xb[i] : xb[i + 1]]
            if m.size == 0 or m.mean() < 0.5:
                continue
            c = codes[yb[j] : yb[j + 1], xb[i] : xb[i + 1]][m]
            v, cnts = np.unique(c, return_counts=True)
            best = int(v[cnts.argmax()])
            out[j, i] = (best >> 16 & 255, best >> 8 & 255, best & 255, 255)

    # 6. Optional symmetry: one half mirrored onto the other.
    if mirror in ("left", "right"):
        half = ow // 2
        if mirror == "left":
            out[:, ow - half :] = out[:, :half][:, ::-1]
        else:
            out[:, :half] = out[:, ow - half :][:, ::-1]

    canvas = np.zeros((size, size, 4), np.uint8)
    oy, ox = (size - oh) // 2, (size - ow) // 2
    canvas[oy : oy + oh, ox : ox + ow] = out
    return canvas


def _scale_grid(g, canvas):
    """The grid of an init image, for a render that is a whole number of times bigger than it (a second
    render pass at twice the size): the same sprite pixels, each that many times bigger."""
    f = canvas // max(1, int(g.get("canvas") or canvas))
    if f <= 1:
        return g
    return dict(g, k=g["k"] * f, ox=g["ox"] * f, oy=g["oy"] * f, canvas=g["canvas"] * f)


def mirror_about_axis(canvas, side="left"):
    """The sprite made left-right symmetric about its own axis, then centred. The axis is the one, within an
    eighth of the drawing's width of its middle, about which the silhouette overlaps its mirror image the
    most (a model rarely draws a ship exactly in the middle of its canvas). side: the half that is kept."""
    alpha = canvas[..., 3] > 0
    xs = np.nonzero(alpha.any(axis=0))[0]
    if not len(xs):
        return canvas
    h, w = alpha.shape
    x0, x1 = int(xs[0]), int(xs[-1])
    mid2 = x0 + x1 + 1  # twice the middle of the drawing (an axis may fall between two pixels)
    reach = max(1, (x1 - x0 + 1) // 8) * 2
    best, best_score = mid2, -1.0
    for a2 in range(mid2 - reach, mid2 + reach + 1):
        idx = a2 - 1 - np.arange(w)  # the column each column mirrors onto
        ok = (idx >= 0) & (idx < w)
        mir = np.zeros_like(alpha)
        mir[:, ok] = alpha[:, idx[ok]]
        score = (alpha & mir).sum() / max(1, (alpha | mir).sum()) - abs(a2 - mid2) * 1e-4
        if score > best_score:
            best, best_score = a2, score
    out = np.zeros_like(canvas)
    for x in range(w):
        src = x if (x * 2 + 1 < best) == (side == "left") else best - 1 - x
        if 0 <= src < w:
            out[:, x] = canvas[:, src]
    shift = (w - best) // 2  # the axis to the middle of the canvas
    if shift:
        moved = np.zeros_like(out)
        if shift > 0:
            moved[:, shift:] = out[:, : w - shift]
        else:
            moved[:, :shift] = out[:, -shift:]
        out = moved
    return out


def flatten_background(src, dst, key=KEY, tol=70):
    """The render with its background made the pure key colour: the model's greens drift from image to image
    (a darker or bluer green), which makes a grid of previews look uneven. Only the green reached from the
    border changes, as in post()."""
    a = np.array(Image.open(src).convert("RGB"))
    near = _key_like(a, key, tol)
    lab, _ = ndimage.label(near)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    bg = np.isin(lab, list(border))
    a[bg] = hex_to_rgb(key)
    Image.fromarray(a).save(dst)


def tile_post(src, dst, size, orig=None, grid=None, keep_edge=0, feather=4):
    """A render of a tile (a floor, a wall: opaque art that is not pixel art) made into the tile: the sprite's
    rectangle cut out of the render and scaled down to its size, in full colour (no background removal, no colour
    limit, no outline). With the original (the remaster's start) the outer `keep_edge` px stay the original's, so
    tiles that were made to join still join, blended into the new surface over `feather` px; its alpha is kept."""
    img = Image.open(src).convert("RGB")
    if grid:
        with open(grid) as fh:
            g = _scale_grid(json.load(fh), img.width)
    else:
        g = grid_for(size, size, img.width)
    w, h, k = g["w"], g["h"], g["k"]
    rgb = np.asarray(
        img.crop((g["ox"], g["oy"], g["ox"] + w * k, g["oy"] + h * k)).resize((w, h), Image.Resampling.LANCZOS),
        dtype=np.float64,
    )
    alpha = np.full((h, w), 255, dtype=np.uint8)
    if orig and os.path.isfile(orig):
        o = np.asarray(Image.open(orig).convert("RGBA"))
        if o.shape[:2] == (h, w):
            alpha = o[..., 3].copy()
            if keep_edge > 0:
                yy, xx = np.mgrid[0:h, 0:w]
                dist = np.minimum.reduce([xx, yy, w - 1 - xx, h - 1 - yy])
                keep = np.clip((keep_edge + feather - dist) / feather, 0, 1)[..., None]
                rgb = o[..., :3] * keep + rgb * (1 - keep)
        else:
            print(f"warning: the original is {o.shape[1]}x{o.shape[0]}, not {w}x{h}: its edge is not kept")
    out = Image.fromarray(np.dstack([np.clip(np.rint(rgb), 0, 255).astype(np.uint8), alpha]), "RGBA")
    out.save(dst)
    out.resize((w * 4, h * 4), Image.Resampling.NEAREST).save(dst.rsplit(".", 1)[0] + "_x4.png")
    print(f"{dst}: {w}x{h} tile" + (f", the original's outer {keep_edge} px kept" if keep_edge and orig else ""))


def post(
    src,
    dst,
    key=KEY,
    size=128,
    min_part=0.004,
    mirror="none",
    key_tol=70,
    orig=None,
    tidy=True,
    margin=2,
    keep_green=False,
    grid=None,
    legacy=False,
    keep_mask=None,
    base=None,
    palette=None,
    fill=0,
    colours=64,
    outline=True,
    outline_style="dark",
    edge=0.5,
    tile=False,
    keep_edge=0,
):
    """tile: the render is a tile in full colour (see tile_post), keep_edge: px of the original's edge it keeps.
    keep_green: the sprite has green parts of its own (an acid pool...):
    only the green reached from the border is background, green inside the
    silhouette is kept. margin: empty pixels around the sprite (icons fill
    their whole canvas: 0; legacy fitting only). grid: the init's grid file
    (pxtool.py init writes it); without it the grid of a size x size sprite
    centred in the render is used, as in the training images. legacy: the
    old fitting (crop the body, scale it to the size). keep_mask + base: a
    touch-up, only the mask's white pixels come from the render, the rest
    stays the base sprite. fill: 50 to 100, the share of the size x size
    canvas the sprite's longest side takes (100: edge to edge); the drawing
    is cropped from the render and pixelated at that size, so it is neither
    cut by the canvas nor lost in empty space. 0: the render's own scale.
    Fine-tuning: min_part (loose parts dropped, share of the body), key_tol
    (how far from the key green a pixel is still background), colours (the
    most the sprite keeps, 2 to 256), edge (0.2 to 0.8: the share of a block
    that must be body to draw its pixel; lower = a fuller silhouette),
    outline (the dark edge line; tidy=False drops it too), outline_style ("dark" or "selective")."""
    if tile:
        return tile_post(src, dst, size, orig=orig, grid=grid, keep_edge=int(keep_edge or 0))
    a = np.array(Image.open(src).convert("RGBA"))
    rgb = a[..., :3]
    if mirror == "auto":
        mirror = "left" if orig and _symmetric(orig) else "none"

    # 1. Background: transparent pixels, plus everything green reached from
    #    the border (the key colour and its darker or paler shadows and
    #    blends). Light body pixels inside the silhouette are never touched.
    bg = a[..., 3] < 128
    if keep_green:
        # Only colours very close to the pure key: the sprite's own greens,
        # darker or paler, are never taken for background.
        near = np.linalg.norm(rgb.astype(int) - np.array(hex_to_rgb(key)), axis=-1) < 40
    else:
        near = _key_like(rgb, key, key_tol)
    lab, _ = ndimage.label(near | bg)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    bg = bg | np.isin(lab, list(border))
    fg = ~bg

    # 2. Loose specks: drop the small separate bits, keep real side parts.
    lab, n = ndimage.label(fg)
    if n > 1:
        sizes = ndimage.sum(fg, lab, range(1, n + 1))
        keep = [i + 1 for i, s in enumerate(sizes) if s >= min_part * sizes.max()]
        fg = np.isin(lab, keep)

    # 3. Holes inside the body: filled, coloured from the nearest body pixel.
    filled = ndimage.binary_fill_holes(fg)
    holes = filled & ~fg
    # Inside the silhouette, even faintly green pixels (the blend of body
    # and background at the edges) are repainted from the body.
    if not keep_green:
        holes |= filled & _key_like(rgb, key, key_tol, min_sat=0.12)
    if holes.any():
        solid = filled & ~holes
        _, (iy, ix) = ndimage.distance_transform_edt(~solid, return_indices=True)
        rgb = rgb.copy()
        rgb[holes] = rgb[iy[holes], ix[holes]]
    fg = filled
    # The render's own colours (256 at most, 64 by default): the LoRA already draws the
    # group's colours and contrast, the clean-up only keeps them.
    cols, counts = np.unique(rgb[fg], axis=0, return_counts=True)
    cnt = Counter({tuple(int(v) for v in c): int(n) for c, n in zip(cols, counts, strict=False)})
    colours = max(2, min(MAX_COLOURS, int(colours or STANDARD_COLOURS)))
    pal = np.array(palette_of(cnt, colours)) if cnt else np.array([[0, 0, 0]])

    if fg.sum() < 64:
        print(f"{dst}: no sprite found in {src} (only background), skipped")
        return
    fill = max(0, min(100, int(fill or 0)))
    if fill and not keep_mask:
        long_side = max(1, round(size * max(fill, 50) / 100))
        ys, xs = np.nonzero(fg)
        per_px = max(ys.max() - ys.min() + 1, xs.max() - xs.min() + 1) / long_side
        if per_px < 2:
            print(
                f"warning: {src}: the drawing is small in the render ({per_px:.1f} render px per sprite px): "
                "filling the canvas enlarges it, expect soft pixels"
            )
        canvas = _legacy_fit(rgb, fg, pal, size, (size - long_side) / 2, mirror)
        ow = size
    elif not legacy:
        if grid:
            with open(grid) as fh:
                g = _scale_grid(json.load(fh), fg.shape[0])
        else:
            g = grid_for(size, size, canvas=fg.shape[0])
        canvas = _grid_sample(rgb, fg, pal, g, edge=max(0.1, min(0.9, float(edge))))
        if not (canvas[..., 3] > 0).any():
            print(f"{dst}: nothing on the sprite grid in {src}, skipped")
            return
        ow, _oh = g["w"], g["h"]
        if mirror in ("left", "right"):
            if orig or keep_mask:  # a remaster: the original's own axis, the middle of its canvas
                half = ow // 2
                if mirror == "left":
                    canvas[:, ow - half :] = canvas[:, :half][:, ::-1]
                else:
                    canvas[:, :half] = canvas[:, ow - half :][:, ::-1]
            else:  # a new design: wherever the model drew its middle
                canvas = mirror_about_axis(canvas, mirror)
    else:
        canvas = _legacy_fit(rgb, fg, pal, size, margin, mirror)
        ow = size
    if tidy:
        canvas = _tidy(canvas, pal, outline, outline_style)
    # Last pass at the final size: any pixel still green is background
    # fringe; on the edge it goes, inside it takes the colour of the nearest
    # clean body pixel.
    alpha = canvas[..., 3] > 0
    tint = alpha & _key_like(canvas[..., :3], key, key_tol, min_sat=0.12)
    if keep_green:
        tint &= ~ndimage.binary_erosion(alpha)  # only the edge fringe
    if tint.any():
        edge = alpha & ~ndimage.binary_erosion(alpha)
        canvas[tint & edge] = 0
        inner = tint & ~edge
        clean = (canvas[..., 3] > 0) & ~tint
        if inner.any() and clean.any():
            _, (iy, ix) = ndimage.distance_transform_edt(~clean, return_indices=True)
            canvas[inner] = canvas[iy[inner], ix[inner]]
    if palette:
        pal = load_palette(palette) if isinstance(palette, str) else palette
        if not pal.get("colours") and not any(float(v or 0) for v in pal.get("tune", {}).values()):
            print(f"warning: the palette {pal.get('label', palette)} has no colours and no tuning: nothing changed")
        canvas = apply_palette(canvas, pal)
    if keep_mask and base:
        b = np.array(Image.open(base).convert("RGBA"))
        m = np.array(Image.open(keep_mask).convert("L")) > 127
        if b.shape[:2] == canvas.shape[:2] and m.shape == canvas.shape[:2]:
            canvas = np.where(m[..., None], canvas, b).astype(np.uint8)
            canvas[..., 3] = np.where(canvas[..., 3] > 127, 255, 0)
            op = canvas[..., 3] > 0
            cols, counts = np.unique(canvas[op][:, :3], axis=0, return_counts=True)
            if len(cols) > colours:  # back within the colour limit
                cnt = Counter({tuple(int(v) for v in c): int(n) for c, n in zip(cols, counts, strict=False)})
                canvas[op, :3] = _snap(canvas[op][:, :3][None], np.array(palette_of(cnt, colours)))[0]
    img = Image.fromarray(canvas, "RGBA")
    img.save(dst)
    img.resize((img.width * 4, img.height * 4), Image.Resampling.NEAREST).save(dst.rsplit(".", 1)[0] + "_x4.png")

    opaque = canvas[canvas[..., 3] > 0][:, :3]
    ncol = len(np.unique(opaque, axis=0)) if len(opaque) else 0
    lab, parts = ndimage.label(canvas[..., 3] > 0)
    print(f"{dst}: {img.width}x{img.height}, {ncol} colours, {parts} separate part(s)")
    problems = []
    limit = max(STANDARD_COLOURS, colours)
    if ncol > limit:
        problems.append(f"more than {limit} colours")
    if img.width % 8 or img.height % 8:
        problems.append("size not a multiple of 8")
    print("sprite standard:", "ok" if not problems else "; ".join(problems))


# ---------------------------------------------------------------- transitions: frames between two sprites

EASES = ("linear", "in", "out", "inout")
MORPH_MODES = ("morph", "dissolve", "flow", "parts")
ANCHORS = ("center", "bottom")
LOOPS = ("none", "loop", "pingpong")


def ease_t(t, ease="inout"):
    """The progress of a transition at time t (0 to 1) for an easing curve."""
    t = np.clip(t, 0.0, 1.0)
    if np.ndim(t) == 0:
        t = float(t)
    if ease == "in":
        return t * t
    if ease == "out":
        return 1 - (1 - t) * (1 - t)
    if ease == "inout":
        return t * t * (3 - 2 * t)
    return t


def bayer_matrix(n=8):
    """An n x n ordered-dither threshold matrix (n a power of two), values in (0, 1)."""
    m = np.zeros((1, 1))
    while m.shape[0] < n:
        m = np.block([[4 * m, 4 * m + 2], [4 * m + 3, 4 * m + 1]])
    return (m + 0.5) / (n * n)


def _on_canvas(im, side, anchor):
    """The sprite, unscaled, on a transparent side x side canvas (centred, or standing on its bottom edge)."""
    im = im.convert("RGBA")
    box = im.getbbox()  # the sprite's own pixels: transparent margins are not part of its shape
    if box is None:
        return Image.new("RGBA", (side, side), (0, 0, 0, 0))
    im = im.crop(box)
    x = (side - im.width) // 2
    y = side - im.height if anchor == "bottom" else (side - im.height) // 2
    out = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    out.alpha_composite(im, (x, y))
    return out


def _sdf(mask):
    """Signed distance to a silhouette's edge: positive inside, negative outside."""
    side = max(mask.shape)
    if not mask.any():
        return np.full(mask.shape, -float(side))
    if mask.all():
        return np.full(mask.shape, float(side))
    return ndimage.distance_transform_edt(mask) - ndimage.distance_transform_edt(~mask)


def _colour_field(arr):
    """Every pixel's colour: the sprite's own where it is opaque, else its nearest opaque pixel's (an outline
    carries outward, so a silhouette that grows past the sprite's edge gets its edge colour)."""
    mask = arr[..., 3] > 127
    if not mask.any():
        return arr[..., :3].copy()
    idx = ndimage.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    return arr[idx[0], idx[1], :3]


def transition_side(a, b, side=None):
    """The square canvas both sprites are put on: the largest side of either, up to a multiple of 8."""
    need = 1
    for im in (a, b):
        box = im.convert("RGBA").getbbox()
        if box:
            need = max(need, box[2] - box[0], box[3] - box[1])
    if side and side < need:
        raise ValueError(f"size {side} is smaller than the sprites ({need} px)")
    return side or max(8, -(-need // 8) * 8)


def _lap(fa, fb):
    """The one-to-one matching (indexes into fb for each row of fa) that costs least in squared distance."""
    cost = cdist(fa, fb, "sqeuclidean")
    _, cols = linear_sum_assignment(cost)
    return cols


def _match(fa, fb, leaf=1200):
    """Matches the rows of two feature arrays of the same length one to one, cheaply: an optimal assignment where
    the sets are small, else both are cut in halves along the feature that varies most (by rank) and each half
    is matched on its own. Returns, for each row of fa, the matching row of fb."""
    n = len(fa)
    if n <= leaf:
        return _lap(fa, fb)
    axis = int(np.argmax(np.vstack([fa, fb]).var(axis=0)))
    oa, ob = np.argsort(fa[:, axis], kind="stable"), np.argsort(fb[:, axis], kind="stable")
    h = n // 2
    out = np.empty(n, np.int64)
    for sa, sb in ((oa[:h], ob[:h]), (oa[h:], ob[h:])):
        out[sa] = sb[_match(fa[sa], fb[sb], leaf)]
    return out


def _paint(side, ys, xs, rgb, lum):
    """Draws pixels on an empty square canvas: where several land on one place, the brightest stays on top."""
    flat = ys * side + xs
    o = np.argsort(lum, kind="stable")
    u, first = np.unique(flat[o][::-1], return_index=True)
    out = np.zeros((side * side, 4), np.uint8)
    out[u, :3] = rgb[o[::-1][first]]
    out[u, 3] = 255
    return out.reshape(side, side, 4)


def _nearest_colours(rgb, palette):
    """Each colour replaced by the nearest of the palette's."""
    if len(rgb) == 0:
        return rgb
    return palette[np.argmin(cdist(rgb, palette, "sqeuclidean"), axis=1)]


def _fill_holes(img, palette, need=5):
    """Closes the one-pixel gaps that rounding leaves inside a shape (a transparent pixel with 5 or more opaque
    neighbours takes their average colour, snapped to the palette)."""
    mask = img[..., 3] > 127
    k = np.ones((3, 3))
    k[1, 1] = 0
    cnt = ndimage.convolve(mask.astype(float), k, mode="constant")
    holes = ~mask & (cnt >= need)
    if not holes.any():
        return img
    avg = np.stack([ndimage.convolve(img[..., c] * mask.astype(float), k, mode="constant") for c in range(3)], -1)
    avg = avg[holes] / cnt[holes][:, None]
    img = img.copy()
    img[holes, :3] = _nearest_colours(avg, palette).astype(np.uint8)
    img[holes, 3] = 255
    return img


def flow_pairs(A, B, side, follow=0.3):
    """Pairs every opaque pixel of sprite A with one of sprite B (arrays side x side x 4), for sprites that move
    piece by piece. The sprite with fewer pixels has some used several times (a pixel splits in two) so that
    nothing is left over. A pair is cheap when its two pixels are near each other (weight 1 - follow) and have
    the same colour (weight follow): a bright core finds the other sprite's bright core, whatever the distance.
    Returns (from yx, from rgb, to yx, to rgb), each of length max(pixels of A, pixels of B)."""
    pa, pb = np.argwhere(A[..., 3] > 127), np.argwhere(B[..., 3] > 127)
    if len(pa) == 0 or len(pb) == 0:
        raise ValueError("a sprite has no pixels")
    ca, cb = A[pa[:, 0], pa[:, 1], :3].astype(float), B[pb[:, 0], pb[:, 1], :3].astype(float)
    n = max(len(pa), len(pb))
    ia, ib = (
        (np.arange(n) * len(pa)) // n,
        (np.arange(n) * len(pb)) // n,
    )  # each pixel of the smaller set evenly repeated
    pa, ca, pb, cb = pa[ia].astype(float), ca[ia], pb[ib].astype(float), cb[ib]
    wp, wc = math.sqrt(1 - follow), math.sqrt(follow)
    fa = np.hstack([wp * pa / side, wc * ca / 255])
    fb = np.hstack([wp * pb / side, wc * cb / 255])
    j = _match(fa, fb)
    return pa, ca, pb[j], cb[j]


def _neighbour_mean(points, values, k=10):
    """For each point, the mean of `values` over its k nearest points (itself included): what its neighbours do."""
    k = min(k, len(points))
    _, idx = cKDTree(points).query(points, k=k)
    return values[idx.reshape(len(points), -1)].mean(axis=1)


def _flow_plan(pa, pb, side, centre=None):
    """How pixels travel, so that neighbours move together: the mean displacement of each pixel's neighbours (it
    shapes the middle of the path; the two ends stay exact), the sway of the path (a small arc, mirrored left
    and right so a symmetric sprite stays symmetric) and a start delay (what is near the middle goes first)."""
    d = pb - pa
    group = _neighbour_mean(pa, d)
    if centre is None:
        centre = (pa.mean(axis=0) + pb.mean(axis=0)) / 2
    r = (np.linalg.norm(pa - centre, axis=1) + np.linalg.norm(pb - centre, axis=1)) / 2
    r = _neighbour_mean(pa, r)
    delay = r / max(float(r.max()), 1e-9)
    side_sign = np.sign(np.rint(pa[:, 1] - centre[1]))  # -1 left, 0 middle, 1 right
    sway = np.stack([-group[:, 1], group[:, 0]], axis=1) * side_sign[:, None]  # a quarter turn of the group's move
    return d, group, sway, delay


def _render_paths(A, B, side, n, ease, path, span=0.35, arc=0.12, smooth=0.8):
    """Draws the n frames of pixels travelling along their paths. `path` is (from yx, from rgb, to yx, to rgb,
    group yx: the move the pixel's neighbours make, sway: a quarter turn of it, mirrored left and right, delay: 0
    to 1, what is near the middle is 0). Each pixel has its own eased clock; the middle of its path leans toward
    the group's move (`smooth`) and bends by `arc`; the two ends stay exact."""
    pa, ca, pb, cb, group, sway, delay = path
    d = pb - pa
    palette = np.unique(np.vstack([A[A[..., 3] > 127][:, :3], B[B[..., 3] > 127][:, :3]]), axis=0).astype(float)
    frames = []
    for i in range(1, n + 1):
        t = i / (n + 1)
        tt = ease_t(np.clip((t - span * delay) / (1 - span), 0, 1), ease)
        bend = (4 * tt * (1 - tt))[:, None]
        pos = pa + tt[:, None] * d + bend * (smooth * (group - d) + arc * sway)
        yx = np.clip(np.rint(pos).astype(np.int64), 0, side - 1)
        rgb = _nearest_colours((1 - tt)[:, None] * ca + tt[:, None] * cb, palette)
        lum = rgb @ np.array([0.30, 0.59, 0.11])
        img = _paint(side, yx[:, 0], yx[:, 1], rgb.astype(np.uint8), lum)
        img = _fill_holes(_fill_holes(img, palette, 5), palette, 4)
        frames.append(Image.fromarray(img, "RGBA"))
    return frames


def _axis(arr):
    """The column a sprite is symmetric about, if it is (the middle of its pixels)."""
    xs = np.nonzero((arr[..., 3] > 127).any(axis=0))[0]
    return (xs[0] + xs[-1]) / 2


def _left_half(arr, ax):
    out = arr.copy()
    out[:, int(np.floor(ax)) + 1 :, 3] = 0  # the middle column (if there is one) stays
    return out


def _mirror_paths(path, ax):
    """Adds the mirror image, about column ax, of every path: a pixel that goes left goes right the same way."""
    pa, ca, pb, cb, group, sway, delay = path

    def flip(v):
        return np.stack([v[:, 0], 2 * ax - v[:, 1]], axis=1)

    def flip_move(v):
        return np.stack([v[:, 0], -v[:, 1]], axis=1)

    mirrored = (flip(pa), ca, flip(pb), cb, flip_move(group), flip_move(sway), delay)
    return tuple(np.concatenate([x, y]) for x, y in zip(path, mirrored, strict=True))


def _paths(A, B, side, mode, follow, pieces, symmetric):
    """The paths of the pixels for the flow and parts modes. `symmetric`: only the left half of each sprite is
    planned, the right half is its mirror image, so both sides morph the same way."""
    centre, ax = None, 0.0
    if symmetric:
        ax = (_axis(A) + _axis(B)) / 2
        ys = [np.nonzero(m[..., 3] > 127)[0] for m in (A, B)]
        centre = np.array([(ys[0].mean() + ys[1].mean()) / 2, ax])
        A, B = _left_half(A, _axis(A)), _left_half(B, _axis(B))
    if mode == "flow":
        pa, ca, pb, cb = flow_pairs(A, B, side, follow)
        path = (pa, ca, pb, cb, *_flow_plan(pa, pb, side, centre)[1:])
    else:
        path = parts_paths(A, B, side, pieces, follow, centre)
    return _mirror_paths(path, ax) if symmetric else path


def _flow_frames(A, B, side, n, ease, follow, symmetric=False):
    return _render_paths(A, B, side, n, ease, _paths(A, B, side, "flow", follow, 10, symmetric))


def segment_parts(arr, pieces=10, seed=0):
    """Cuts a sprite (side x side x 4 array) into pieces: regions of similar colour that are close together (a
    k-means on position and colour), each split into its connected parts, the tiny ones joined to what is next
    to them. Returns a list of dicts: yx (m x 2), rgb (m x 3), centre, area, mean (colour)."""
    ys, xs = np.nonzero(arr[..., 3] > 127)
    n, side = len(ys), arr.shape[0]
    if n == 0:
        raise ValueError("a sprite has no pixels")
    k = int(max(1, min(pieces, n // 6)))
    f = np.hstack([1.5 * np.stack([ys, xs], 1) / side, arr[ys, xs, :3] / 255.0])
    rng = np.random.default_rng(seed)
    cen = [f[rng.integers(n)]]
    for _ in range(k - 1):
        d2 = cdist(f, np.array(cen), "sqeuclidean").min(axis=1)
        if d2.sum() <= 0:
            break
        cen.append(f[rng.choice(n, p=d2 / d2.sum())])
    cen = np.array(cen)
    for _ in range(12):
        lab = cdist(f, cen, "sqeuclidean").argmin(axis=1)
        for j in range(len(cen)):
            if (lab == j).any():
                cen[j] = f[lab == j].mean(axis=0)
    grid = np.full((side, side), -1)
    grid[ys, xs] = lab
    out, nxt = np.full((side, side), -1), 0
    for j in range(len(cen)):
        comp, cnt = ndimage.label(grid == j, structure=np.ones((3, 3)))
        for c in range(1, cnt + 1):
            out[comp == c] = nxt
            nxt += 1
    sizes = np.bincount(out[out >= 0], minlength=nxt)
    small = np.isin(out, np.nonzero(sizes < 4)[0]) & (out >= 0)
    keep = (out >= 0) & ~small
    if small.any() and keep.any():
        idx = ndimage.distance_transform_edt(~keep, return_distances=False, return_indices=True)
        out[small] = out[idx[0][small], idx[1][small]]
    parts = []
    for j in np.unique(out[out >= 0]):
        py, px = np.nonzero(out == j)
        yx = np.stack([py, px], 1).astype(float)
        rgb = arr[py, px, :3].astype(float)
        parts.append({"yx": yx, "rgb": rgb, "centre": yx.mean(axis=0), "area": len(yx), "mean": rgb.mean(axis=0)})
    return parts


def part_links(PA, PB, side, follow=0.3):
    """Which piece of one sprite becomes which piece of the other. Pieces are matched one to one by nearness
    (weight 1 - follow), colour (follow) and size (an optimal assignment). A piece left without a partner is
    absorbed into the partner of its nearest matched neighbour (or, for the other sprite's pieces, grows out of
    it): so every piece takes part. Returns a list of (index in PA, index in PB)."""
    cost = np.zeros((len(PA), len(PB)))
    for i, p in enumerate(PA):
        for j, q in enumerate(PB):
            pos = np.linalg.norm(p["centre"] - q["centre"]) / side
            col = np.linalg.norm(p["mean"] - q["mean"]) / (255 * math.sqrt(3))
            size = min(abs(math.log(p["area"] / q["area"])) / math.log(8), 1.0)
            cost[i, j] = (1 - follow) * pos + follow * col + 0.3 * size
    ri, ci = linear_sum_assignment(cost)
    links = list(zip(ri.tolist(), ci.tolist(), strict=True))
    to_b, to_a = dict(links), {j: i for i, j in links}
    for i, p in enumerate(PA):
        if i not in to_b:
            near = min(to_b, key=lambda m: np.linalg.norm(PA[m]["centre"] - p["centre"]))
            links.append((i, to_b[near]))
    for j, q in enumerate(PB):
        if j not in to_a:
            near = min(to_a, key=lambda m: np.linalg.norm(PB[m]["centre"] - q["centre"]))
            links.append((to_a[near], j))
    return links


def parts_paths(A, B, side, pieces=10, follow=0.3, centre=None):
    """The paths of a transition by pieces: inside each linked pair of pieces the pixels are matched by where they
    sit in the piece (position from its centre, in units of its size), so a piece moves, grows or shrinks as one
    body; everything in a piece shares its group move (the move of its centre) and its start delay."""
    PA, PB = segment_parts(A, pieces), segment_parts(B, pieces)
    links = part_links(PA, PB, side, follow)
    if centre is None:
        centre = (np.vstack([p["yx"] for p in PA]).mean(axis=0) + np.vstack([p["yx"] for p in PB]).mean(axis=0)) / 2
    out = []
    for i, j in links:
        p, q = PA[i], PB[j]
        sp, sq = math.sqrt(p["area"]), math.sqrt(q["area"])
        fa = np.hstack([(p["yx"] - p["centre"]) / sp, follow * p["rgb"] / 255])
        fb = np.hstack([(q["yx"] - q["centre"]) / sq, follow * q["rgb"] / 255])
        m = max(len(fa), len(fb))
        ia, ib = (np.arange(m) * len(fa)) // m, (np.arange(m) * len(fb)) // m
        j2 = _match(fa[ia], fb[ib])
        pa, ca = p["yx"][ia], p["rgb"][ia]
        pb, cb = q["yx"][ib][j2], q["rgb"][ib][j2]
        move = np.tile(q["centre"] - p["centre"], (m, 1))
        r = (np.linalg.norm(p["centre"] - centre) + np.linalg.norm(q["centre"] - centre)) / 2
        sign = np.sign(np.rint(p["centre"][1] - centre[1]))
        sway = np.tile(np.array([-move[0, 1], move[0, 0]]) * sign, (m, 1))
        out.append((pa, ca, pb, cb, move, sway, np.full(m, r)))
    pa, ca, pb, cb, group, sway, delay = (np.concatenate([o[k] for o in out]) for k in range(7))
    return pa, ca, pb, cb, group, sway, delay / max(float(delay.max()), 1e-9)


def _parts_frames(A, B, side, n, ease, follow, pieces, symmetric=False):
    return _render_paths(A, B, side, n, ease, _paths(A, B, side, "parts", follow, pieces, symmetric), smooth=0.6)


def morph_frames(
    a, b, n, ease="inout", mode="morph", anchor="center", side=None, follow=0.3, pieces=10, symmetric=False
):
    """The n frames between sprite `a` and sprite `b` (PIL images), plus both of them on the shared canvas:
    {"start": img, "frames": [img] * n, "end": img, "side": int}. The sprites are not scaled.
    `morph`: the silhouette moves from one shape to the other (signed distance fields) and every pixel takes the
    colour of one sprite or the other, switching in an ordered-dither pattern, so only the sprites' own colours
    appear. `dissolve`: the same dither, with the silhouettes cut as they are. `flow`: the pixels themselves move,
    each one from its place in `a` to its partner's in `b` (see flow_pairs; `follow`, 0 to 1, is how much partners
    are chosen by colour rather than by nearness), changing colour on the way. `parts`: both sprites are cut into
    `pieces` pieces (see segment_parts), the pieces are matched (part_links), and each moves, grows or shrinks as
    one body into its partner. With `symmetric`, flow and parts plan the left half of each sprite only and mirror
    it, so both sides move alike (the two sprites are expected to be symmetric about their middle column)."""
    if mode not in MORPH_MODES:
        raise ValueError(f"mode: {', '.join(MORPH_MODES)}")
    if anchor not in ANCHORS:
        raise ValueError(f"anchor: {', '.join(ANCHORS)}")
    if not 1 <= n <= 64:
        raise ValueError("frames: 1 to 64")
    if not 0 <= follow <= 1:
        raise ValueError("follow: 0 to 1")
    side = transition_side(a, b, side)
    ca, cb = _on_canvas(a, side, anchor), _on_canvas(b, side, anchor)
    A, B = np.array(ca), np.array(cb)
    if not 2 <= pieces <= 24:
        raise ValueError("pieces: 2 to 24")
    if mode == "flow":
        return {"start": ca, "frames": _flow_frames(A, B, side, n, ease, follow, symmetric), "end": cb, "side": side}
    if mode == "parts":
        return {
            "start": ca,
            "frames": _parts_frames(A, B, side, n, ease, follow, pieces, symmetric),
            "end": cb,
            "side": side,
        }
    mA, mB = A[..., 3] > 127, B[..., 3] > 127
    colA, colB = _colour_field(A), _colour_field(B)
    sdA, sdB = (_sdf(mA), _sdf(mB)) if mode == "morph" else (None, None)
    thr = np.tile(bayer_matrix(8), (-(-side // 8), -(-side // 8)))[:side, :side]
    frames = []
    for i in range(1, n + 1):
        tt = ease_t(i / (n + 1), ease)
        take_b = thr < tt
        if mode == "morph":
            alpha = ((1 - tt) * sdA + tt * sdB) > 0
            rgb = np.where(take_b[..., None], colB, colA)
        else:
            alpha = np.where(take_b, mB, mA)
            rgb = np.where(take_b[..., None], B[..., :3], A[..., :3])
        out = np.zeros((side, side, 4), np.uint8)
        out[..., :3] = np.where(alpha[..., None], rgb, 0)
        out[..., 3] = np.where(alpha, 255, 0)
        frames.append(Image.fromarray(out, "RGBA"))
    return {"start": ca, "frames": frames, "end": cb, "side": side}


def _gif_frames(frames, scale):
    """Palette frames with one transparent index, enlarged with hard edges, for an animated GIF."""
    out = []
    for im in frames:
        im = im.resize((im.width * scale, im.height * scale), Image.Resampling.NEAREST)
        alpha = im.getchannel("A")
        p = im.convert("RGB").convert("P", palette=Image.Palette.ADAPTIVE, colors=255)
        p.paste(255, Image.eval(alpha, lambda v: 255 if v <= 127 else 0))
        p.info["transparency"] = 255
        out.append(p)
    return out


def play_order(count, loop="loop"):
    """The order frames play in: 0..count-1, and for a ping-pong back down again (the ends are not repeated)."""
    order = list(range(count))
    return order + order[-2:0:-1] if loop == "pingpong" and count > 2 else order


def write_transition(frames, dst, fps=10, loop="loop", names=None, extra=None):
    """Writes next to `dst` (a path without extension): <dst>.png (all the frames side by side, one row, on
    transparency: a sprite sheet), <dst>.json (frame size and count, fps, loop, file names: what a game engine
    needs to cut the sheet) and <dst>.gif (the animation, enlarged to at least 128 px). Returns the JSON data."""
    if not frames:
        raise ValueError("no frames")
    w, h = frames[0].size
    if any(f.size != (w, h) for f in frames):
        raise ValueError("the frames must all have the same size")
    if loop not in LOOPS or not 1 <= int(fps) <= 60:
        raise ValueError("loop: none, loop or pingpong; fps: 1 to 60")
    sheet_img = Image.new("RGBA", (w * len(frames), h), (0, 0, 0, 0))
    for i, f in enumerate(frames):
        sheet_img.paste(f, (i * w, 0))
    sheet_img.save(dst + ".png")
    order = play_order(len(frames), loop)
    scale = max(1, -(-128 // max(w, h)))
    gifs = _gif_frames([frames[i] for i in order], scale)
    gifs[0].save(
        dst + ".gif",
        save_all=True,
        append_images=gifs[1:],
        duration=int(round(1000 / int(fps))),
        loop=0 if loop != "none" else 1,
        disposal=2,
        transparency=255,
    )
    data = {
        "version": 1,
        "sheet": os.path.basename(dst) + ".png",
        "frame_width": w,
        "frame_height": h,
        "frame_count": len(frames),
        "columns": len(frames),
        "rows": 1,
        "fps": int(fps),
        "loop": loop,
        "play_order": order,
        "frames": names or [],
    }
    data.update(extra or {})
    with open(dst + ".json", "w") as fh:
        json.dump(data, fh, indent=1)
    return data


def transition_build(folder, name, fps=10, loop="loop", extra=None):
    """Puts a transition's frames together. `folder/morph/frame_NN.png` are the sprite, the computed frames and the
    other sprite (NN from 00); `folder/frames/frame_NN.png` are the same frames redrawn by the model, where there
    are some (a failed one keeps its computed frame). Writes `<name>_sNN.png` for each frame in `folder`, and
    transition.png / .json / .gif (see write_transition)."""
    morph = sorted(f for f in os.listdir(os.path.join(folder, "morph")) if re.fullmatch(r"frame_\d+\.png", f))
    if len(morph) < 3:
        raise ValueError("a transition has at least one frame between its two sprites")
    frames, names, refined = [], [], []
    for i, f in enumerate(morph):
        redone = os.path.join(folder, "frames", f)
        use_redone = 0 < i < len(morph) - 1 and os.path.isfile(redone)
        im = Image.open(redone if use_redone else os.path.join(folder, "morph", f)).convert("RGBA")
        frames.append(im)
        refined.append(use_redone)
    side = frames[0].width
    frames = [im if im.size == (side, side) else fit_sprite(im, side) for im in frames]
    for i, im in enumerate(frames):
        nm = f"{name}_s{i:02d}.png"
        im.save(os.path.join(folder, nm))
        names.append(nm)
    return write_transition(
        frames, os.path.join(folder, "transition"), fps, loop, names, dict(extra or {}, redrawn=refined)
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("describe")
    d.add_argument("sprites", nargs="+")
    d.add_argument("--glows", action="store_true", help="list every glow colour family instead")
    d.add_argument("--neutral", action="store_true", help="words for things that are not vehicles")
    s = sub.add_parser("sheet")
    s.add_argument("dst")
    s.add_argument("rows", nargs="+", help="sprite folders (orig.png + variants)")
    s.add_argument("--cell", type=int, default=160, help="cell size in px")
    mo = sub.add_parser("morph", help="frames between two sprites")
    mo.add_argument("src")
    mo.add_argument("dst_sprite")
    mo.add_argument("folder", help="where frame_00.png (the first sprite) ... frame_NN.png (the second) are written")
    mo.add_argument("--frames", type=int, default=6, help="frames between the two sprites")
    mo.add_argument("--ease", choices=EASES, default="inout")
    mo.add_argument("--mode", choices=MORPH_MODES, default="morph")
    mo.add_argument("--follow", type=float, default=0.3, help="flow, parts: 0 pieces stay near, 1 follow colour")
    mo.add_argument("--symmetric", action="store_true", help="flow, parts: plan the left half, mirror it")
    mo.add_argument("--pieces", type=int, default=10, help="parts: how many pieces each sprite is cut into")
    mo.add_argument("--anchor", choices=ANCHORS, default="center")
    mo.add_argument("--side", type=int, default=None, help="canvas size (default: the sprites' largest side, up to 8)")
    tb = sub.add_parser("transition-build", help="the sheet, the json and the gif of a transition folder")
    tb.add_argument("folder")
    tb.add_argument("--name", required=True)
    tb.add_argument("--fps", type=int, default=10)
    tb.add_argument("--loop", choices=LOOPS, default="loop")
    i = sub.add_parser("init")
    i.add_argument("src")
    i.add_argument("dst")
    i.add_argument("--canvas", type=int, default=512)
    i.add_argument(
        "--size", type=int, default=None, help="final size: the sprite is fitted to it first when it differs"
    )
    i.add_argument("--mask", default=None, help="touch-up mask at the final size, white = redo")
    o = sub.add_parser("post")
    o.add_argument("src")
    o.add_argument("dst")
    o.add_argument("--size", type=int, default=128)
    o.add_argument(
        "--min-part", type=float, default=0.004, help="loose parts smaller than this share of the body are dropped"
    )
    o.add_argument(
        "--mirror",
        choices=["none", "left", "right", "auto"],
        default="none",
        help="auto: mirror the left half when --orig is symmetric",
    )
    o.add_argument("--orig", default=None, help="the sprite being redone (for --mirror auto)")
    o.add_argument("--no-tidy", action="store_true", help="no lone-pixel clean-up and no outline")
    o.add_argument(
        "--outline-style",
        choices=("dark", "selective"),
        default="dark",
        help="dark: the darkest colour; selective: a darker shade of the sprite's own colour",
    )
    o.add_argument("--no-outline", action="store_true", help="keep the lone-pixel clean-up, no dark outline")
    o.add_argument("--key-tol", type=int, default=70, help="how far from the key green a pixel is still background")
    o.add_argument("--max-colours", type=int, default=64, help="the most colours the sprite keeps (2 to 256)")
    o.add_argument("--edge", type=float, default=0.5, help="share of a block that must be body to draw its pixel")
    o.add_argument("--margin", type=int, default=2, help="empty pixels around the sprite (icons: 0)")
    o.add_argument(
        "--keep-green", action="store_true", help="keep green inside the sprite (only the border green is background)"
    )
    o.add_argument("--grid", default=None, help="the init's grid file (<init>.png.json)")
    o.add_argument("--legacy", action="store_true", help="the old fitting instead of the pixel grid")
    o.add_argument("--keep-mask", default=None, help="touch-up: only these pixels (white) change...")
    o.add_argument("--base", default=None, help="...the others stay this sprite")
    o.add_argument("--palette", default=None, help="a palette file (json, hex, gpl) applied to the result")
    o.add_argument(
        "--fill",
        type=int,
        default=0,
        help="50 to 100: the share of the canvas the sprite's longest side takes (0: the render's scale)",
    )
    o.add_argument("--tile", action="store_true", help="a tile: full colour, no background removal, no outline")
    o.add_argument("--keep-edge", type=int, default=0, help="with --tile and --orig: px of the original's edge kept")
    fb = sub.add_parser("flatten-background", help="a render with its key-colour background made uniform")
    fb.add_argument("src")
    fb.add_argument("dst")
    pe = sub.add_parser("palette-extract", help="a palette from sprites")
    pe.add_argument("dst", help="the palette .json")
    pe.add_argument("sprites", nargs="+")
    pe.add_argument("-n", type=int, default=32, help="colours at most")
    pe.add_argument("--label", default="")
    pa = sub.add_parser("palette-apply", help="recolour a sprite with a palette")
    pa.add_argument("src")
    pa.add_argument("dst")
    pa.add_argument("--palette", required=True)
    pt = sub.add_parser(
        "palette-autotune", help="a tuning that makes some sprites look like others (mean light, spread, saturation)"
    )
    pt.add_argument("--sprites", nargs="+", required=True, help="the sprites to tune (a group's, a batch's results)")
    pt.add_argument("--reference", nargs="+", required=True, help="the sprites to look like")
    pw = sub.add_parser("palette-words", help="the prompt's colour words for a palette")
    pw.add_argument("palette")
    pw.add_argument("--neutral", action="store_true")
    px = sub.add_parser("palette-export", help="a palette as .hex, .gpl or .png")
    px.add_argument("palette")
    px.add_argument("dst")
    a = ap.parse_args()
    if a.cmd == "flatten-background":
        flatten_background(a.src, a.dst)
        return 0
    if a.cmd == "palette-extract":
        pal = extract_palette(a.sprites, a.n)
        pal["id"] = re.sub(r"[^a-z0-9_]+", "_", os.path.splitext(os.path.basename(a.dst))[0].lower()).strip("_")
        pal["label"] = a.label or pal["id"]
        with open(a.dst, "w") as fh:
            json.dump(pal, fh, indent=1)
        print(f"{a.dst}: {len(pal['colours'])} colours")
        return 0
    if a.cmd == "palette-apply":
        recolour(a.src, a.dst, load_palette(a.palette))
        print(f"{a.dst}: recoloured with {a.palette}")
        return 0
    if a.cmd == "palette-autotune":
        print(json.dumps(auto_tune(_opaque_pixels(a.sprites), colour_stats(_opaque_pixels(a.reference)))))
        return 0
    if a.cmd == "palette-words":
        print(palette_words(load_palette(a.palette), a.neutral))
        return 0
    if a.cmd == "palette-export":
        data = export_palette(load_palette(a.palette), os.path.splitext(a.dst)[1].lstrip(".").lower())
        with open(a.dst, "wb" if isinstance(data, bytes) else "w") as fh:
            fh.write(data)
        return 0
    if a.cmd == "describe":
        print(describe_glows(a.sprites) if a.glows else describe(a.sprites, neutral=a.neutral))
    elif a.cmd == "sheet":
        sheet(a.dst, a.rows, a.cell)
    elif a.cmd == "morph":
        try:
            r = morph_frames(
                Image.open(a.src),
                Image.open(a.dst_sprite),
                a.frames,
                a.ease,
                a.mode,
                a.anchor,
                a.side,
                a.follow,
                a.pieces,
                a.symmetric,
            )
        except ValueError as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
        os.makedirs(a.folder, exist_ok=True)
        for i, im in enumerate([r["start"], *r["frames"], r["end"]]):
            im.save(os.path.join(a.folder, f"frame_{i:02d}.png"))
        print(r["side"])
    elif a.cmd == "transition-build":
        try:
            transition_build(a.folder, a.name, a.fps, a.loop)
        except (ValueError, OSError) as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
    elif a.cmd == "init":
        prepare_init(a.src, a.dst, canvas=a.canvas, size=a.size, mask=a.mask)
    elif a.cmd == "post":
        post(
            a.src,
            a.dst,
            size=a.size,
            min_part=a.min_part,
            key_tol=a.key_tol,
            colours=a.max_colours,
            outline=not a.no_outline,
            outline_style=a.outline_style,
            edge=a.edge,
            mirror=a.mirror,
            orig=a.orig,
            tidy=not a.no_tidy,
            margin=a.margin,
            keep_green=a.keep_green,
            grid=a.grid,
            legacy=a.legacy,
            keep_mask=a.keep_mask,
            base=a.base,
            palette=a.palette,
            fill=a.fill,
            tile=a.tile,
            keep_edge=a.keep_edge,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
