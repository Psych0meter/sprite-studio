#!/usr/bin/env python3
"""pxmodel.py: the sprite models (one LoRA each) and everything derived
from them: training sets, preview prompts, generation prompts, batch lists.

A model lives in $PX_LORA_HOME/<id>/ (default ~/lora/<id>/):

  model.json   what it is (below)
  sprites/     the sprites it learns from (uploaded, or imported from a
               source folder); also what a batch remasters
  dataset/, output/            SD 1.5 training set and training output
  dataset_xl/, output_xl/      the same for SDXL (dataset_<id>/, output_<id>/: another base, see pxbases.py)

model.json:

  id, label, trigger        the LoRA's trigger word (pxunit...)
  project                   the project it belongs to
  colour_words              "hard" (metal, armour plating) or
                            "neutral" (body, highlights)
  colours_from              where a remaster's colour words come from:
                            "group" (the other sprites of its group: one
                            look per group) or "self" (the sprite itself:
                            every item has its own colours)
  tail                      words every caption ends with ("top-down view,
                            facing up")
  size                      final size of a generated sprite with no kind
  fill                      50..100: share of the canvas a new sprite's
                            longest side takes (0: as drawn); kinds override it
  repeats                   times each image is seen per epoch (0: about
                            300 steps per epoch, whatever the number of sprites)
  relight                   0..100: training images of sprites lit from
                            below get their edges relit from the top
  negative                  words the generator avoids, on top of the usual
                            ones ("lit from below, shadows on top")
  groups   [ {id, label, words, keywords, pattern, name_pattern,
              name_format, enabled, palette} ]
            the main axis: a team, a family of items... words go in
            every caption of the group ("red team"), keywords too
            (extra description: "organic insect body"). pattern: regex on
            the file name that puts a sprite in the group (when not set by
            hand); name_pattern: its first capture is the sprite's own
            words ("acid spitter"), formatted by name_format ("{} state");
            palette: a palette id put on what is generated for the group
  colours                   the most colours a generated sprite keeps (2 to 256); 0: as many as the
                            model's own sprites use
  balance                   true: in training, the variants of one design and the kinds with the most
                            sprites are seen less often, so neither takes over
  mirror                    new designs (no starting sprite): "auto" (mirrored when the model's own
                            sprites are symmetric), "none", "left" or "right" (the half that is kept)
  kinds    [ {id, label, words, keywords, negative, size, fill, tile, edge, pattern, denoise, passes} ]
            the second, optional axis: a size class (small 32 px, large
            128 px...). size sets the pixel grid and the final size;
            denoise, how far a remaster goes (default 0.7); keywords: extra
            words for this kind (in captions and prompts); negative: words the
            generator avoids for this kind; passes: 2 renders the kind a second time at twice
            the size, so its pixels are big enough to be drawn cleanly (big kinds)
  sprites  { "file.png": {group, kind, words, exclude} }
            per-sprite choices made by hand; they win over the patterns
  batch_skip   regex of sprites a batch leaves out (two-state art...)
  previews     the preview prompts of a training run (empty: one per group)
  imports  [ {root, glob, group, prefix, skip, only_grouped} ]
            where "Import" copies sprites from (root: a named source folder)

Caption of a sprite: trigger, group words, kind words, the sprite's words,
group keywords, kind keywords, tail, its colours, "pixel art", "flat green
background".

  pxmodel.py list                         the models
  pxmodel.py get <model> <field>          one field of model.json (trigger...)
  pxmodel.py init-defaults [--set S]      add a template set's models that are missing
  pxmodel.py matrix-subjects <model>      the test subjects of a LoRA comparison
  pxmodel.py import <model>               copy sprites in following its import rules
  pxmodel.py sprites <model>              every sprite and what it is
  pxmodel.py dataset <model> <dst> [--res 512] [--repeats N]
  pxmodel.py previews <model> [--res 512]  sample prompts for sd-scripts
  pxmodel.py preview-plan <model> --out DIR --name N   the preview renders a run is missing (TSV)
  pxmodel.py prompt <model> --group G [--kind K] [--extra TEXT] [--colours TEXT]
                  [--refs-kind K] [--exclude FILE] [--palette P]   prompt, refs and size, as JSON
  pxmodel.py check <model> [--base sd15|sdxl|<id>] [--epochs N] [--json]   what stands between it and good sprites
  pxmodel.py batch-list <model> [--groups a,b] [--kinds a,b]
  pxmodel.py invent-list <model> [--groups a,b] [--kinds a,b]
"""

import argparse
import copy
import csv
import glob
import json
import os
import re
import shutil
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import contextlib

import pxbases  # noqa: E402
import pxtool  # noqa: E402

GREEN = (0, 255, 0)
HOME = os.environ.get("PX_LORA_HOME", os.path.expanduser("~/lora"))
DATA = os.environ.get("SG_DATA", os.path.expanduser("~/sprites"))
# Named source folders that import rules copy sprites from. "input" and
# "game" are the defaults; PX_SOURCES adds more: '{"tiles": "/mnt/x/tiles"}'.
ROOTS = {
    "input": os.environ.get("PX_INPUT", os.path.join(DATA, "input")),
    "game": os.environ.get("PX_GAME", os.path.join(DATA, "game")),
}
with contextlib.suppress(ValueError):
    ROOTS.update(json.loads(os.environ.get("PX_SOURCES", "") or "{}"))


# Template sets: ready-made models to start a project from. The generic set
# is built in; more sets are JSON files in templates/ next to this script or
# in $PX_LORA_HOME/.templates/ ({"label", "description", "models": {id:
# model}}), for example a model exported from the web app.
GENERIC_MODELS = {
    "topdown_units": {
        "label": "Top-down units",
        "trigger": "pxunit",
        "colour_words": "hard",
        "tail": "top-down view, facing up",
        "size": 64,
        "repeats": 0,
        "groups": [{"id": "main", "label": "Main", "words": "", "pattern": "."}],
        "kinds": [
            {"id": "small", "label": "Small", "words": "small unit", "size": 32, "pattern": r"(^|_)(s|small)(_|$)"},
            {"id": "medium", "label": "Medium", "words": "medium unit", "size": 64, "pattern": r"(^|_)(m|medium)(_|$)"},
            {"id": "large", "label": "Large", "words": "large unit", "size": 128, "pattern": r"(^|_)(l|large)(_|$)"},
        ],
    },
    "side_characters": {
        "label": "Side-view characters",
        "trigger": "pxchar",
        "colour_words": "neutral",
        "colours_from": "self",
        "tail": "side view character, facing right, full body",
        "size": 32,
        "repeats": 0,
        "groups": [{"id": "main", "label": "Main", "words": "", "pattern": ".", "name_pattern": r"^(.+?)(?:_\d+)?$"}],
    },
    "item_icons": {
        "label": "Item icons",
        "trigger": "pxitem",
        "colour_words": "neutral",
        "colours_from": "self",
        "tail": "game item icon",
        "size": 32,
        "repeats": 0,
        "groups": [{"id": "main", "label": "Items", "words": "", "pattern": ".", "name_pattern": r"^(.+?)(?:_\d+)?$"}],
    },
    "tiles": {
        "label": "Tiles (floors, walls)",
        "trigger": "pxtile",
        "colour_words": "neutral",
        "colours_from": "self",
        "tail": "seamless top-down tile",
        "size": 64,
        "repeats": 0,
        "groups": [{"id": "main", "label": "Main", "words": "", "pattern": "."}],
        "kinds": [
            {
                "id": "tile",
                "label": "Tile",
                "words": "",
                "size": 64,
                "pattern": ".",
                "tile": True,
                "edge": 4,
                "denoise": 0.45,
            }
        ],
    },
    "props": {
        "label": "Props and obstacles",
        "trigger": "pxprop",
        "colour_words": "neutral",
        "colours_from": "self",
        "tail": "top-down view, game prop",
        "size": 32,
        "repeats": 0,
        "groups": [{"id": "main", "label": "Props", "words": "", "pattern": ".", "name_pattern": r"^(.+?)(?:_\d+)?$"}],
    },
}

TEMPLATE_SETS = {
    "generic": {
        "label": "Generic starting points",
        "description": "Empty models to fill with any sprites: top-down units in three sizes, "
        "side-view characters, item icons, props, tiles.",
        "models": GENERIC_MODELS,
    },
}


def template_sets():
    """The built-in template sets plus any JSON ones."""
    sets = dict(TEMPLATE_SETS)
    here = os.path.dirname(os.path.abspath(__file__))
    for folder in (os.path.join(here, "templates"), os.path.join(HOME, ".templates")):
        for f in sorted(glob.glob(os.path.join(folder, "*.json"))):
            try:
                with open(f) as fh:
                    d = json.load(fh)
                if isinstance(d.get("models"), dict):
                    sets[os.path.basename(f)[:-5]] = d
            except (OSError, ValueError):
                pass
    return sets


def from_template(set_id, model_id, new_id=None, project=None):
    """A new model (not saved) from a template set's model."""
    t = template_sets()[set_id]
    m = normalise(t["models"][model_id], new_id or model_id)
    m["project"] = project or t.get("label", set_id)
    m["sprites"] = {}
    return m


def words(s):
    return s.replace("_", " ").strip()


# ---------------------------------------------------------------- files


def model_dir(mid):
    return os.path.join(HOME, mid)


def sprites_dir(mid):
    return os.path.join(model_dir(mid), "sprites")


def _edge(v):
    """Pixels of the original's edge kept: 0 (none) to 64."""
    try:
        return max(0, min(64, int(float(v or 0))))
    except (TypeError, ValueError):
        return 0


def _fill(v):
    """A fill percentage: 0 (none) or 50..100."""
    try:
        n = int(float(v or 0))
    except (TypeError, ValueError):
        return 0
    return 0 if n <= 0 else max(50, min(100, n))


def is_neutral(m):
    """Colour words for things that are not hard-surface vehicles (body, highlights)."""
    return m["colour_words"] == "neutral"


def normalise(m, mid):
    m = copy.deepcopy(m)
    m["id"] = mid
    m.setdefault("label", mid)
    m.setdefault("trigger", "px" + re.sub(r"\W", "", mid))
    m.setdefault("colour_words", "neutral")
    if m["colour_words"] == "ship":  # the first name of "hard"
        m["colour_words"] = "hard"
    m.setdefault("colours_from", "self" if is_neutral(m) else "group")
    m.setdefault("tail", "")
    m.setdefault("size", 64)
    m.setdefault("repeats", 0)  # 0: automatic, about 300 steps per epoch
    m.setdefault("groups", [])
    m.setdefault("kinds", [])
    m.setdefault("sprites", {})
    m.setdefault("batch_skip", "")
    m.setdefault("previews", [])
    m.setdefault("negative", "")
    m.setdefault("imports", [])
    m.setdefault("project", "")
    m.setdefault("relight", 0)  # 0..100: training images of sprites lit from below are relit from the top
    m.setdefault("fill", 0)  # 50..100: share of the canvas new sprites fill (0: the render's own scale)
    try:  # the most colours a generated sprite keeps; 0: as many as the model's own sprites have
        m["colours"] = max(0, min(pxtool.MAX_COLOURS, int(m.get("colours") or 0)))
    except (TypeError, ValueError):
        m["colours"] = 0
    m.setdefault("balance", True)  # training: variants of one design and crowded kinds count less
    if m.get("mirror") not in ("auto", "none", "left", "right"):
        m["mirror"] = "auto"  # new designs: mirrored when the model's own sprites are symmetric
    m["fill"] = _fill(m["fill"])
    for g in m["groups"]:
        g.setdefault("label", g["id"])
        g.setdefault("words", words(g["id"]))
        g.setdefault("keywords", "")
        g.setdefault("pattern", "")
        g.setdefault("name_pattern", g.get("pattern", ""))
        g.setdefault("name_format", "{}")
        g.setdefault("enabled", True)
        g.setdefault("palette", "")  # a palette id: applied to what is generated for the group
    for k in m["kinds"]:
        k.setdefault("label", k["id"])
        k.setdefault("words", words(k["id"]))
        k.setdefault("size", m["size"])
        k.setdefault("fill", 0)  # 0: the model's
        k["fill"] = _fill(k["fill"])
        k["tile"] = bool(k.get("tile", False))  # opaque tiles in full colour (floors, walls), not pixel art
        k["edge"] = _edge(k.get("edge", 0))  # px of the original's edge a remaster keeps
        k.setdefault("pattern", "")
        k.setdefault("denoise", 0.7)
        k.setdefault("keywords", "")
        k.setdefault("negative", "")
        k["passes"] = 2 if int(k.get("passes", 1) or 1) >= 2 else 1  # 2: a second render pass at twice the size
    return m


def load(mid):
    path = os.path.join(model_dir(mid), "model.json")
    if not os.path.exists(path):
        raise SystemExit(f"no model {mid} (no {path})")
    with open(path) as fh:
        return normalise(json.load(fh), mid)


def save(m):
    os.makedirs(sprites_dir(m["id"]), exist_ok=True)
    path = os.path.join(model_dir(m["id"]), "model.json")
    with open(path + ".tmp", "w") as fh:
        json.dump(m, fh, indent=1)
    os.replace(path + ".tmp", path)


def list_models():
    """Every saved model, by id."""
    return sorted(os.path.basename(os.path.dirname(f)) for f in glob.glob(os.path.join(HOME, "*", "model.json")))


def import_sprites(m, rules=None, overwrite=False):
    """Copies sprites into the model following its import rules (or the
    given ones). Returns the names copied."""
    os.makedirs(sprites_dir(m["id"]), exist_ok=True)
    done = []
    for r in rules or m["imports"]:
        root = ROOTS.get(r.get("root", "game"), r.get("root"))
        for src in sorted(glob.glob(os.path.join(root, r["glob"]))):
            stem = os.path.basename(src)[:-4]
            if r.get("skip") and re.search(r["skip"], stem):
                continue
            name = r.get("prefix", "") + stem + ".png"
            if r.get("only_grouped") and not r.get("group") and not classify(m, name)["group"]:
                continue  # a model for some groups only: the others' sprites stay out
            dst = os.path.join(sprites_dir(m["id"]), name)
            if os.path.exists(dst) and not overwrite:
                continue
            shutil.copy2(src, dst)
            if r.get("group"):
                m["sprites"].setdefault(name, {})["group"] = r["group"]
            done.append(name)
    return done


# ---------------------------------------------------------------- what each sprite is


def classify(m, name):
    """{group, kind, words, exclude, auto} of one sprite file name."""
    stem = name[:-4] if name.endswith(".png") else name
    ov = m["sprites"].get(name, {})
    group = next((g for g in m["groups"] if g["id"] == ov.get("group")), None)
    auto = {}
    if not group:
        group = next((g for g in m["groups"] if g["pattern"] and re.search(g["pattern"], stem)), None)
        auto["group"] = True
    kind = next((k for k in m["kinds"] if k["id"] == ov.get("kind")), None)
    if not kind:
        kind = next((k for k in m["kinds"] if k["pattern"] and re.search(k["pattern"], stem)), None)
        auto["kind"] = True
    if "words" in ov:
        w = ov["words"]
    else:
        w = ""
        if group and group["name_pattern"]:
            mm = re.search(group["name_pattern"], stem)
            if mm and mm.groups() and mm.group(1):
                w = group["name_format"].format(words(mm.group(1)))
    return {
        "name": name,
        "group": group["id"] if group else None,
        "kind": kind["id"] if kind else None,
        "words": w,
        "exclude": bool(ov.get("exclude")),
        "auto": auto,
    }


def sprites(m):
    out = []
    for f in sorted(glob.glob(os.path.join(sprites_dir(m["id"]), "*.png"))):
        c = classify(m, os.path.basename(f))
        im = Image.open(f)
        c.update(path=f, w=im.width, h=im.height)
        g = next((g for g in m["groups"] if g["id"] == c["group"]), None)
        c["trained"] = bool(g and g["enabled"] and not c["exclude"])
        out.append(c)
    return out


def find_duplicates(m):
    """Groups of sprites whose pixels are identical (the same image added more than once, under other names):
    [[keep, duplicate, ...], ...]. In each group the one kept is the one with settings made by hand, else the
    shortest name, else the first alphabetically."""
    import hashlib

    by = {}
    for f in sorted(glob.glob(os.path.join(sprites_dir(m["id"]), "*.png"))):
        with Image.open(f) as im:
            rgba = im.convert("RGBA")
            key = hashlib.sha256(repr(rgba.size).encode() + rgba.tobytes()).hexdigest()
        by.setdefault(key, []).append(os.path.basename(f))
    out = []
    for names in by.values():
        if len(names) > 1:
            names.sort(key=lambda n: (not m["sprites"].get(n), len(n), n))
            out.append(names)
    return sorted(out)


def _signature(path, n=24):
    """What a sprite looks like at a glance: its drawing (cropped to what is drawn) as n x n values of shape and
    of light, as one unit vector. Two sprites with a scalar product near 1 are variants of one design."""
    import numpy as np

    im = Image.open(path).convert("RGBA")
    box = im.getchannel("A").getbbox()
    if box:
        im = im.crop(box)
    side = max(im.size)  # on a square, so a tall sprite and a wide one stay different
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(im, ((side - im.width) // 2, (side - im.height) // 2))
    a = np.asarray(sq.resize((n, n), Image.Resampling.BOX)).astype(float)
    al = a[..., 3] / 255
    lum = (0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]) / 255
    lum = (lum - (lum * al).sum() / max(al.sum(), 1e-6)) * al  # light and shade inside the drawing
    v = np.concatenate([(al - al.mean()).ravel(), lum.ravel()])
    return v / (np.linalg.norm(v) or 1.0)


SIMILAR = 0.8  # how alike two sprites are (0 to 1) to count as variants of the same design


def similar_groups(m, threshold=SIMILAR, rows=None):
    """Sets of sprites that are variants of one design (the same ship redrawn, small edits of one drawing):
    [[first, variant, ...], ...], sets of one included. Only sprites of the same group and kind are compared.
    Each sprite joins the first set whose first sprite it is close enough to, so one set never chains from
    one design to another through look-alikes."""
    by = {}
    for s in rows if rows is not None else sprites(m):
        by.setdefault((s["group"], s["kind"]), []).append(s)
    out = []
    for _key, ss in sorted(by.items(), key=lambda kv: str(kv[0])):
        leaders = []  # (signature, [names])
        for s in ss:
            v = _signature(s["path"])
            best = max(leaders, key=lambda ld: float(ld[0] @ v), default=None)
            if best is not None and float(best[0] @ v) >= threshold:
                best[1].append(s["name"])
            else:
                leaders.append((v, [s["name"]]))
        out += [names for _v, names in leaders]
    return out


def caption(m, group, kind, own_words, colours, extra=""):
    parts = [m["trigger"]]
    if group:
        parts.append(group["words"])
    if kind:
        parts.append(kind["words"])
    for w in (own_words, extra):
        if w:
            parts.append(w)
    if group and group["keywords"]:
        parts.append(group["keywords"])
    if kind and kind.get("keywords"):
        parts.append(kind["keywords"])
    if m["tail"]:
        parts.append(m["tail"])
    if colours:
        parts.append(colours)
    # a tile fills its whole image: neither pixel art nor a green background to describe
    parts += ["game tile, full colour"] if kind and kind.get("tile") else ["pixel art", "flat green background"]
    return ", ".join(p.strip(", ") for p in parts if p.strip(", "))


def describe(m, paths):
    return pxtool.describe(paths, neutral=is_neutral(m)) if paths else ""


def target_size(kind, w, h):
    if kind and kind.get("size"):
        return int(kind["size"])
    return max(w, h)


# ---------------------------------------------------------------- training set


def frame(path, res, target, light=0):
    im = Image.open(path).convert("RGBA")
    if light:
        import numpy as np

        im = Image.fromarray(pxtool.relight(np.asarray(im).copy(), light), "RGBA")
    k = min(pxtool.pixel_scale(target, res), pxtool.pixel_scale(max(im.size), res))
    big = im.resize((im.width * k, im.height * k), Image.Resampling.NEAREST)
    out = Image.new("RGBA", (res, res), GREEN + (255,))
    out.alpha_composite(big, ((res - big.width) // 2, (res - big.height) // 2))
    return out.convert("RGB")


STEPS_PER_EPOCH = 300  # what an epoch aims at when the model's repeats are automatic (0)


def sprite_weights(m, rows):
    """{name: weight} of the trained sprites, 1 for a sprite that stands alone. With the model's balance on:
    a design drawn n times weighs n ** -0.5 per drawing (ten variants count like three sprites, not ten), and
    the sprites of a kind (within a group) that has fewer designs than the biggest weigh more, up to 3 times,
    so a kind with five sprites is still learned next to one with two hundred."""
    w = {s["name"]: 1.0 for s in rows}
    if not m.get("balance", True) or len(rows) < 2:
        return w
    sets = similar_groups(m, rows=rows)
    for names in sets:
        for n in names:
            w[n] = len(names) ** -0.5
    mass = {}
    for s in rows:
        mass[(s["group"], s["kind"])] = mass.get((s["group"], s["kind"]), 0.0) + w[s["name"]]
    top = max(mass.values())
    for s in rows:
        w[s["name"]] *= min(3.0, (top / mass[(s["group"], s["kind"])]) ** 0.5)
    return w


def sprite_repeats(m, rows, repeats=0):
    """{name: times seen per epoch}. repeats 0: about STEPS_PER_EPOCH steps per epoch (or one per sprite when
    there are more sprites than that); else that many per sprite on average. Whole numbers, at least 1."""
    if not rows:
        return {}
    repeats = repeats or m["repeats"]
    total = len(rows) * repeats if repeats else max(STEPS_PER_EPOCH, len(rows))
    w = sprite_weights(m, rows)
    scale = total / sum(w.values())
    return {n: max(1, min(30, round(v * scale))) for n, v in w.items()}


def dataset(m, dst, res=512, repeats=0):
    repeats = repeats or m["repeats"]
    if not glob.glob(os.path.join(sprites_dir(m["id"]), "*.png")) and m["imports"]:
        n = len(import_sprites(m))
        save(m)
        print(f"{m['id']}: no sprites yet, {n} imported from the game folders")
    rows = []
    for s in sprites(m):
        if not s["trained"]:
            continue
        g = next(g for g in m["groups"] if g["id"] == s["group"])
        k = next((k for k in m["kinds"] if k["id"] == s["kind"]), None)
        rows.append((s, caption(m, g, k, s["words"], describe(m, [s["path"]])), target_size(k, s["w"], s["h"])))
    if not rows:
        raise SystemExit(f"model {m['id']}: no sprite to learn from (add sprites, and put them in an enabled group)")
    reps = sprite_repeats(m, [s for s, _t, _g in rows], repeats)
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    thumbs = []
    relit = []
    for s, text, target in rows:
        sid = s["name"][:-4]
        # (sd-scripts reads the times an image is seen per epoch from its folder's name: <times>_<trigger>)
        img_dir = os.path.join(dst, "img", f"{reps[s['name']]}_{m['trigger']}")
        os.makedirs(img_dir, exist_ok=True)
        light = m["relight"] if m["relight"] and light_direction(s["path"])[0] < -0.3 else 0
        if light:
            relit.append(sid)
        img = frame(s["path"], res, target, light)
        img.save(os.path.join(img_dir, sid + ".png"))
        with open(os.path.join(img_dir, sid + ".txt"), "w") as fh:
            fh.write(text + "\n")
        thumbs.append(img.resize((128, 128), Image.Resampling.NEAREST))
    with open(os.path.join(dst, "captions.csv"), "w", newline="") as fh:
        csv.writer(fh).writerows(
            [("id", "caption", "repeats")] + [(s["name"][:-4], t, reps[s["name"]]) for s, t, _ in rows]
        )
    cols = 12
    sheet = Image.new("RGB", (cols * 128, ((len(thumbs) + cols - 1) // cols) * 128), (30, 30, 40))
    for i, t in enumerate(thumbs):
        sheet.paste(t, ((i % cols) * 128, (i // cols) * 128))
    sheet.save(os.path.join(dst, "sheet.png"))
    left = [s["name"] for s in sprites(m) if not s["trained"]]
    steps = sum(reps.values())
    spread = sorted(set(reps.values()))
    times = f"{spread[0]}" if len(spread) == 1 else f"{spread[0]} to {spread[-1]}"
    print(
        f"{m['id']}: {len(rows)} images in {os.path.join(dst, 'img')} (each seen {times} times = {steps} steps per epoch)"
    )
    if len(spread) > 1:
        print("balanced: variants of one design and the kinds with the most sprites are seen less often than the rest")
    if relit:
        print(
            f"relit from the top (strength {m['relight']}): {len(relit)} sprites lit from below:",
            ", ".join(relit[:12]) + (" ..." if len(relit) > 12 else ""),
        )
    if left:
        more = f" and {len(left) - 12} more" if len(left) > 12 else ""
        print(f"not learned ({len(left)}: no group, group disabled or excluded):", ", ".join(left[:12]) + more)


# ---------------------------------------------------------------- prompts


def palettes_dir():
    return os.path.join(HOME, ".palettes")


def palette_path(ref):
    """A palette id (in palettes_dir) or file; "" or "none": no palette."""
    if not ref or ref == "none":
        return None
    if os.path.isfile(ref):
        return ref
    f = os.path.join(palettes_dir(), ref + ".json")
    if not re.fullmatch(r"[a-z0-9_]{1,60}", ref) or not os.path.isfile(f):
        raise SystemExit(f"no palette {ref} (in {palettes_dir()})")
    return f


def refs_for(m, group_id, kind_id=None, exclude=None):
    """Sprites whose colours name the prompt: the group's, of that kind when
    there are some, else the whole group."""
    ss = [s for s in sprites(m) if s["group"] == group_id and not s["exclude"] and s["path"] != exclude]
    same = [s for s in ss if kind_id and s["kind"] == kind_id]
    return [s["path"] for s in (same or ss)]


def prompt(m, group_id, kind_id=None, extra="", colours="", refs_kind=None, exclude=None, palette=None):
    """palette: None = the group's, "none" = no palette, else an id or a file."""
    g = next((g for g in m["groups"] if g["id"] == group_id), None)
    if not g:
        raise SystemExit(f"model {m['id']} has no group {group_id}")
    k = next((k for k in m["kinds"] if k["id"] == kind_id), None)
    refs = refs_for(m, group_id, refs_kind or kind_id, exclude)
    if exclude and m["colours_from"] == "self":
        refs = [exclude]
    pal_file = palette_path(g.get("palette", "") if palette is None else palette)
    if pal_file and not colours:
        pal = pxtool.load_palette(pal_file)
        if pal.get("words") and pal.get("colours"):
            colours = pxtool.palette_words(pal, neutral=is_neutral(m))
    if not colours:
        colours = describe(m, refs)
    return {
        "palette": pal_file or "",
        "fill": int((k.get("fill") if k else 0) or m.get("fill") or 0),
        "tile": int(bool(k and k.get("tile"))),
        "edge": int((k.get("edge") if k else 0) or 0),
        "prompt": caption(m, g, k, "", colours, extra),
        "refs": refs,
        "size": int(k["size"]) if k and k.get("size") else int(m["size"]),
        "denoise": float(k["denoise"]) if k else 0.7,
        "negative": negative(m, k),
        "trigger": m["trigger"],
        "neutral": is_neutral(m),
        "mirror": new_mirror(m, group_id, kind_id),
        "colours": m["colours"] or sprite_colours(refs),
        "passes": int(k.get("passes", 1)) if k else 1,
    }


def sprite_colours(paths, limit=40):
    """How many colours the sprites use: what 9 in 10 of them stay within, rounded up to a multiple of 4,
    between 8 and the usual limit. A generated sprite cut down to that many keeps the detail the originals
    have and drops the extra shades a render adds, which read as noise."""
    import numpy as np

    paths = list(paths)
    counts = []
    for f in paths[:: max(1, len(paths) // limit)]:
        a = np.asarray(Image.open(f).convert("RGBA"))
        counts.append(len(np.unique(a[a[..., 3] > 0][:, :3], axis=0)))
    if not counts:
        return pxtool.STANDARD_COLOURS
    n = int(np.percentile(counts, 90))
    return max(8, min(pxtool.STANDARD_COLOURS, -(-n // 4) * 4))


def new_mirror(m, group_id, kind_id=None):
    """How a new design (no starting sprite) is mirrored: the model's choice, or with "auto" the left half
    mirrored when 8 in 10 of the group's sprites of that kind are symmetric."""
    if m.get("mirror", "auto") != "auto":
        return m["mirror"]
    sym = model_symmetry(m, group_id, kind_id)
    return "left" if sym is not None and sym >= 0.8 else "none"


BASE_NEGATIVE = (
    "blurry, 3d render, perspective, side view, text, watermark, soft shadow, gradient, "
    "pillow shading, anti-aliased edges, jagged uneven lines"
)


def negative(m, kind=None):
    extra = [m["negative"], kind.get("negative", "") if kind else ""]
    return ", ".join(x for x in [BASE_NEGATIVE] + [e.strip(" ,") for e in extra] if x)


def previews(m, res=512):
    tail = f"--w {res} --h {res} --s 28 --l 7"
    lines = []
    for p in m["previews"]:
        if not p.strip():
            continue
        # a line may end with its own words to avoid: "... --n organic, creature"
        text, _, own = p.partition(" --n ")
        lines.append((text.strip(), ", ".join(x for x in (negative(m), own.strip(" ,")) if x)))
    if not lines:
        lines = [(p["prompt"], p["negative"]) for p in auto_previews(m)]
    return "\n".join(f"{p} --n {n} {tail} --d {i + 1}" for i, (p, n) in enumerate(lines)) + "\n"


PREVIEW_LINE = re.compile(r"^(.*?) --n (.*?) --w (\d+) --h (\d+) --s (\d+) --l ([\d.]+) --d (\d+)\s*$")
CELL_RE = re.compile(r"_e(\d{6})_(\d{2})_")


def preview_plan(m, out_dir, name, res=512, epochs=None, prompts=2, final_epoch=None):
    """The preview renders a training run is missing, as dicts: one per (checkpoint, preview prompt) with no
    image in out_dir/sample yet. The prompts are the run's own (sample_prompts.txt, else the model's), the
    first `prompts` of them; epochs: only these epochs (a list of ints; None: every checkpoint); final_epoch:
    the epoch the final file (<name>.safetensors, no number) stands for, when no numbered checkpoint does."""
    out_dir = str(out_dir)
    lines = []
    f = os.path.join(out_dir, "sample_prompts.txt")
    text = Path(f).read_text() if os.path.exists(f) else previews(m, res)
    for i, ln in enumerate(x for x in text.splitlines() if x.strip()):
        g = PREVIEW_LINE.match(ln)
        if g:
            p, n, _w, _h, steps, cfg, seed = g.groups()
            lines.append((i, p, n, int(steps), float(cfg), int(seed)))
        else:  # a hand-edited line: its text, with the usual settings
            lines.append((i, ln.split(" --")[0], negative(m), 28, 7.0, i + 1))
    ckpts = {}
    for fn in sorted(os.listdir(out_dir)) if os.path.isdir(out_dir) else []:
        g = re.fullmatch(re.escape(name) + r"-(\d+)\.safetensors", fn)
        if g:
            ckpts[int(g.group(1))] = os.path.join(out_dir, fn)
    final = os.path.join(out_dir, name + ".safetensors")
    if final_epoch and int(final_epoch) not in ckpts and os.path.exists(final):
        ckpts[int(final_epoch)] = final
    have = set()
    sdir = os.path.join(out_dir, "sample")
    for fn in sorted(os.listdir(sdir)) if os.path.isdir(sdir) else []:
        g = CELL_RE.search(fn)
        if g:
            have.add((int(g.group(1)), int(g.group(2))))
    plan = []
    for ep, path in sorted(ckpts.items()):
        if epochs is not None and ep not in epochs:
            continue
        for i, p, n, steps, cfg, seed in lines[: max(0, int(prompts))]:
            if (ep, i) not in have:
                plan.append(
                    {"epoch": ep, "checkpoint": path, "index": i, "prompt": p, "negative": n, "steps": steps,
                     "cfg": cfg, "seed": seed}
                )  # fmt: skip
    return plan


def auto_previews(m, limit=8):
    """One test prompt per enabled group, each with one of the kinds that
    group really has (a different one each time), and no sprite's own
    words: a new design, to see the style rather than copies."""
    ss = [s for s in sprites(m) if s["trained"]]
    out = []
    for i, g in enumerate([g for g in m["groups"] if g["enabled"]][:limit]):
        counts = {k["id"]: sum(1 for s in ss if s["group"] == g["id"] and s["kind"] == k["id"]) for k in m["kinds"]}
        # kinds the group has several sprites of (not a one-off), else any it has
        have = [k for k in m["kinds"] if counts[k["id"]] >= 2] or [k for k in m["kinds"] if counts[k["id"]]]
        k = have[i % len(have)] if have else None
        pr = prompt(m, g["id"], k["id"] if k else None, "" if m["kinds"] else "new design")
        out.append(
            {"group": g["id"], "kind": k["id"] if k else None, "prompt": pr["prompt"], "negative": pr["negative"]}
        )
    return out


def matrix_subjects(m, limit=6):
    """Test subjects for comparing LoRAs: per enabled group (up to limit), a
    new design on its most common kind, and a remaster of one of its sprites.
    Returns (name, pxmake.sh arguments)."""
    ss = [s for s in sprites(m) if s["trained"]]
    out = []
    for g in [g for g in m["groups"] if g["enabled"]][:limit]:
        mine = [s for s in ss if s["group"] == g["id"]]
        kinds = sorted({s["kind"] for s in mine if s["kind"]}, key=lambda k: -sum(1 for s in mine if s["kind"] == k))
        k = kinds[0] if kinds else None
        base = ["--group", g["id"]] + (["--kind", k] if k else [])
        out.append((f"{g['id']}_new", base + ["--extra", "new design"]))
        pick = next((s for s in mine if s["kind"] == k), mine[0] if mine else None)
        if pick:
            kk = ["--kind", pick["kind"]] if pick["kind"] else []
            out.append((f"{g['id']}_remaster", ["--group", g["id"]] + kk + ["--init", pick["path"]]))
    return out


def light_direction(path):
    """How the sprite is lit, from its painted shading: (top, left), each the
    mean brightness step between a pixel's two neighbours, > 0 when the top
    (left) side is brighter. Below about -1: lit from below."""
    import numpy as np

    a = np.asarray(Image.open(path).convert("RGBA")).astype(float)
    al = a[..., 3] > 0
    lum = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
    v = np.zeros_like(al)
    v[1:-1] = al[:-2] & al[2:] & al[1:-1]
    hz = np.zeros_like(al)
    hz[:, 1:-1] = al[:, :-2] & al[:, 2:] & al[:, 1:-1]
    top = (lum[:-2] - lum[2:])[v[1:-1]]
    left = (lum[:, :-2] - lum[:, 2:])[hz[:, 1:-1]]
    return (float(top.mean()) if top.size else 0.0, float(left.mean()) if left.size else 0.0)


def batch_list(m, groups=None, kinds=None):
    out = []
    for s in sprites(m):
        if not s["group"] or s["exclude"]:
            continue
        if m["batch_skip"] and re.search(m["batch_skip"], s["name"][:-4]):
            continue
        if groups and s["group"] not in groups:
            continue
        if kinds and s["kind"] not in kinds:
            continue
        k = next((k for k in m["kinds"] if k["id"] == s["kind"]), None)
        size = int(k["size"]) if k and k.get("size") else int(m["size"])
        out.append(
            {
                "name": s["name"],
                "path": s["path"],
                "group": s["group"],
                "kind": s["kind"] or "",
                "size": size,
                "words": s["words"],
            }
        )
    return out


def invent_list(m, groups=None, kinds=None):
    """The (group, kind) pairs new sprites are invented for: every enabled
    group (or the ones given) with every kind it has sprites of (or the kinds
    given, all of them); a model without kinds: one row per group."""
    out = []
    ss = [s for s in sprites(m) if s["group"] and not s["exclude"]]
    for g in m["groups"]:
        if (groups and g["id"] not in groups) or (not groups and not g["enabled"]):
            continue
        if not m["kinds"]:
            out.append({"group": g["id"], "kind": "", "size": int(m["size"])})
            continue
        has = {s["kind"] for s in ss if s["group"] == g["id"]}
        for k in m["kinds"]:
            if (kinds and k["id"] in kinds) or (not kinds and k["id"] in has):
                out.append(
                    {"group": g["id"], "kind": k["id"], "size": int(k["size"]) if k.get("size") else int(m["size"])}
                )
    return out


# ---------------------------------------------------------------- check

RENDER = {k: v["res"] for k, v in pxbases.ARCHS.items()}  # render size per architecture
GOOD_SCALE = 6  # render pixels per sprite pixel from which a model draws clean pixels (it draws 8 px features)
MIN_SCALE = 4  # below this, sprite pixels are smaller than what the model can draw: noise
MANY_STEPS = 6000  # a style LoRA is usually learned in 1500 to 4000 steps


def model_symmetry(m, group_id=None, kind_id=None, rows=None):
    """The share (0 to 1) of the sprites of a group and kind (or of the group, or of the model, when there are
    none) that are left-right symmetric; None with no sprite at all."""
    ss = [s for s in (rows if rows is not None else sprites(m)) if not s["exclude"]]
    pick = [s for s in ss if s["group"] == group_id and (not kind_id or s["kind"] == kind_id)]
    pick = pick or [s for s in ss if s["group"] == group_id] or ss
    if not pick:
        return None
    pick = pick[:: max(1, len(pick) // 40)]  # a sample is enough
    return sum(1 for s in pick if pxtool._symmetric(s["path"])) / len(pick)


def kind_scale(m, kind, res=512):
    """Render pixels per sprite pixel of a kind (or of the model's size), with its second pass counted."""
    size = int(kind["size"]) if kind and kind.get("size") else int(m["size"])
    return pxtool.pixel_scale(size, res) * (2 if kind and kind.get("passes", 1) >= 2 else 1)


def check(m, base="sd15", epochs=0):
    """What stands between this model and good sprites, as a list of findings, the worst first:
    {level: "problem" | "advice" | "ok", topic, text, fix}. Nothing is changed. base: a base model's id
    (sd15, sdxl or one registered with pxbases.py); epochs: the epochs a training would run (0: the usual ones)."""
    b = pxbases.get(base, HOME) or pxbases.get("sd15", HOME)
    res = b["res"]
    epochs = int(epochs or b["epochs"])
    out = []

    def add(level, topic, text, fix=""):
        out.append({"level": level, "topic": topic, "text": text, "fix": fix})

    ss = sprites(m)
    trained = [s for s in ss if s["trained"]]
    if not trained:
        add("problem", "Sprites", "No sprite is learned: the model has none in a group that is on.",
            "Add sprites in the Sprites tab and put them in a group.")  # fmt: skip
        return out
    kinds = {k["id"]: k for k in m["kinds"]}
    label = lambda k: k["label"] if k else "No kind"  # noqa: E731

    # 1. how big a sprite pixel is in what the model draws
    for kid in sorted({s["kind"] for s in trained}, key=lambda x: str(x)):
        k = kinds.get(kid)
        size = int(k["size"]) if k else max(max(s["w"], s["h"]) for s in trained if s["kind"] == kid)
        scale = pxtool.pixel_scale(size, res) * (2 if k and k.get("passes", 1) >= 2 else 1)
        n = sum(1 for s in trained if s["kind"] == kid)
        what = f"{label(k)} ({size} px, {n} sprites): {scale} render pixels per sprite pixel"
        if scale < MIN_SCALE:
            add("problem", "Pixel size", what + ". The model draws details about 8 pixels wide, so pixels this small "
                "are learned and drawn as noise.",
                "Turn on the kind's second pass, train with SDXL (twice the pixels), or make the kind smaller "
                f"({res // MIN_SCALE} px or less).")  # fmt: skip
        elif scale < GOOD_SCALE:
            add("advice", "Pixel size", what + ": on the small side. Fine lines and single pixels come out soft or "
                "speckled.", "The kind's second pass (Groups and kinds) draws it at twice the size.")  # fmt: skip
        else:
            add("ok", "Pixel size", what + ".")
    # sprites that are not the size of their kind
    off = [s["name"] for s in trained if kinds.get(s["kind"]) and max(s["w"], s["h"]) > int(kinds[s["kind"]]["size"])]
    if off:
        add("problem", "Sprite sizes", f"{len(off)} sprite(s) are bigger than their kind's size and are learned on "
            f"a finer grid than the kind's: {', '.join(off[:6])}{' ...' if len(off) > 6 else ''}.",
            "Put them in the kind of their size, or resize them.")  # fmt: skip

    # 2. variants of one design
    sets = similar_groups(m, rows=trained)
    multi = [x for x in sets if len(x) > 1]
    in_sets = sum(len(x) for x in multi)
    if in_sets >= 0.3 * len(trained):
        text = (f"{len(trained)} sprites are {len(sets)} different designs: {in_sets} of them are variants of "
                f"another one (the biggest set has {max(len(x) for x in multi)}).")  # fmt: skip
        if m.get("balance", True):
            add("ok", "Variants", text + " Balance is on: a design's variants are seen less often, so it does not "
                "take over.")  # fmt: skip
        else:
            add("problem", "Variants", text + " The model learns those designs many times over and copies them.",
                "Turn on Balance (Settings), or keep the best two or three of each design.")  # fmt: skip
    per_kind = {}
    for x in sets:
        kid = next(s["kind"] for s in trained if s["name"] == x[0])
        per_kind[kid] = per_kind.get(kid, 0) + 1
    few = [f"{label(kinds.get(kid))} ({n})" for kid, n in per_kind.items() if n < 4]
    if few and len(per_kind) > 1:
        add("advice", "Few designs", "Kinds with fewer than 4 different designs: " + ", ".join(few) + ". The model "
            "can only copy them.", "Add designs to them, or expect remasters rather than new sprites there.")  # fmt: skip

    # 3. how long the training is
    steps = sum(sprite_repeats(m, trained).values())
    total = steps * epochs
    text = f"{steps} steps per epoch, {total} in {epochs} epochs."
    if total > MANY_STEPS:
        best = max(2, round(3000 / steps / 2) * 2)
        add("problem" if m["repeats"] else "advice", "Training length", text + " A style is usually learned in 1500 "
            "to 4000 steps; past that the LoRA copies its sprites, their noise included.",
            ("Set Repeats to 0 (automatic) in Settings. " if m["repeats"] else "")
            + f"Compare the early epochs first (around epoch {best}), or train fewer epochs.")  # fmt: skip
    elif total < 1000:
        add("advice", "Training length", text + " That is short: the style may not be learned.", "More epochs.")
    else:
        add("ok", "Training length", text)

    # 4. words
    for g in m["groups"]:
        if not g["enabled"]:
            continue
        pat = g.get("name_pattern") or ""
        if pat and g.get("name_format", "{}") != "{}" and re.compile(pat).groups == 0:
            add("advice", "Words", f"Group {g['label']}: \"own words from\" ({pat}) has no bracketed part, so its "
                f"format ({g['name_format']}) is never used and sprites get no words of their own.",
                "Give it a bracketed part, e.g. ^enemy_(.+)$, or empty both.")  # fmt: skip
        if not g["keywords"] and not any(s["words"] for s in trained if s["group"] == g["id"]):
            add("advice", "Words", f"Group {g['label']}: no keywords and no sprite has words of its own, so every "
                "caption of a kind is the same. Words you add when generating (spikes, wings...) were never "
                "learned and steer little.",
                "Describe the group's look in its keywords, and name parts in the sprites' own words.")  # fmt: skip
    bad = [p for p in m["previews"] if p.strip() and not p.strip().startswith(m["trigger"])]
    if bad:
        add("problem", "Preview prompts", f"{len(bad)} preview prompt(s) do not start with the trigger word "
            f"{m['trigger']}: they show plain Stable Diffusion, not the LoRA.", "Auto-fix in Preview prompts.")  # fmt: skip

    # 5. the sprites themselves
    import numpy as np

    soft, many = [], []
    for s in trained[:: max(1, len(trained) // 120)]:
        a = np.asarray(Image.open(s["path"]).convert("RGBA"))
        if ((a[..., 3] > 0) & (a[..., 3] < 255)).mean() > 0.01:
            soft.append(s["name"])
        if len(np.unique(a[a[..., 3] > 0][:, :3], axis=0)) > pxtool.STANDARD_COLOURS:
            many.append(s["name"])
    if soft:
        add("advice", "Sprites", f"{len(soft)} sprite(s) have half-transparent pixels (soft edges): {', '.join(soft[:5])}"
            f"{' ...' if len(soft) > 5 else ''}. They are not pixel art and teach blurry edges.",
            "Leave them out, or redraw their edges.")  # fmt: skip
    if many:
        add("advice", "Sprites", f"{len(many)} sprite(s) have more than {pxtool.STANDARD_COLOURS} colours: "
            f"{', '.join(many[:5])}{' ...' if len(many) > 5 else ''}.", "Reduce their colours, or leave them out.")  # fmt: skip
    sym = model_symmetry(m, rows=trained)
    if sym is not None and sym >= 0.8 and m.get("mirror") == "none":
        add("advice", "Symmetry", f"{round(sym * 100)} % of the sprites are symmetric but new designs are not "
            "mirrored.", "Set Symmetry of new designs to automatic (Settings).")  # fmt: skip
    loose = [s["name"] for s in ss if not s["group"] and not s["exclude"]]
    if loose:
        add("advice", "Sprites", f"{len(loose)} sprite(s) are in no group and are not learned: "
            f"{', '.join(loose[:5])}{' ...' if len(loose) > 5 else ''}.", "Sort them in the Sprites tab.")  # fmt: skip
    order = {"problem": 0, "advice": 1, "ok": 2}
    return sorted(out, key=lambda f: order[f["level"]])


# ---------------------------------------------------------------- command line


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    p = sub.add_parser("get")
    p.add_argument("model")
    p.add_argument("field")
    p = sub.add_parser("init-defaults")
    p.add_argument("--set", default="generic", help="template set (generic, or a JSON set)")
    p = sub.add_parser("matrix-subjects")
    p.add_argument("model")
    p = sub.add_parser("import")
    p.add_argument("model")
    p.add_argument("--overwrite", action="store_true")
    p = sub.add_parser("sprites")
    p.add_argument("model")
    p = sub.add_parser("dataset")
    p.add_argument("model")
    p.add_argument("dst")
    p.add_argument("--res", type=int, default=512)
    p.add_argument("--repeats", type=int, default=0)
    p = sub.add_parser("previews")
    p.add_argument("model")
    p.add_argument("--res", type=int, default=512)
    p = sub.add_parser("preview-plan")
    p.add_argument("model")
    p.add_argument("--out", required=True, help="the training output folder")
    p.add_argument("--name", required=True, help="the LoRA's name (pxunit, pxunit_xl)")
    p.add_argument("--res", type=int, default=512)
    p.add_argument("--epochs", default="", help="2,4,6: only these epochs (default: every checkpoint)")
    p.add_argument("--prompts", type=int, default=2, help="the first N preview prompts")
    p.add_argument("--final-epoch", type=int, default=0, help="the epoch the unnumbered final file stands for")
    p = sub.add_parser("prompt")
    p.add_argument("model")
    p.add_argument("--group", required=True)
    p.add_argument("--kind")
    p.add_argument("--extra", default="")
    p.add_argument("--colours", default="")
    p.add_argument("--refs-kind")
    p.add_argument("--exclude")
    p.add_argument("--palette", default=None, help="a palette id or file, none: no palette (default: the group's)")
    p = sub.add_parser("batch-list")
    p.add_argument("model")
    p.add_argument("--groups", default="")
    p.add_argument("--kinds", default="")
    p = sub.add_parser("check")
    p.add_argument("model")
    p.add_argument("--base", default="sd15", choices=sorted(pxbases.bases(HOME)))
    p.add_argument("--epochs", type=int, default=0)
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("invent-list")
    p.add_argument("model")
    p.add_argument("--groups", default="")
    p.add_argument("--kinds", default="")
    a = ap.parse_args()

    if a.cmd == "list":
        for mid in list_models():
            m = load(mid)
            n = len(glob.glob(os.path.join(sprites_dir(mid), "*.png")))
            print(f"{mid:12} {m['trigger']:12} {n:4} sprites  {m['label']}")
    elif a.cmd == "get":
        print(load(a.model)[a.field])
    elif a.cmd == "init-defaults":
        sid = a.set
        for mid in template_sets()[sid]["models"]:
            if not os.path.exists(os.path.join(model_dir(mid), "model.json")):
                save(from_template(sid, mid))
                print("created", mid)
    elif a.cmd == "matrix-subjects":
        for name, args in matrix_subjects(load(a.model)):
            print(name + "|" + "\t".join(args))
    elif a.cmd == "import":
        m = load(a.model)
        done = import_sprites(m, overwrite=a.overwrite)
        save(m)
        print(f"{len(done)} sprites imported into {sprites_dir(m['id'])}")
    elif a.cmd == "sprites":
        print(json.dumps(sprites(load(a.model)), indent=1))
    elif a.cmd == "dataset":
        dataset(load(a.model), a.dst, a.res, a.repeats)
    elif a.cmd == "previews":
        sys.stdout.write(previews(load(a.model), a.res))
    elif a.cmd == "preview-plan":
        eps = [int(x) for x in a.epochs.split(",") if x.strip()] or None
        for r in preview_plan(load(a.model), a.out, a.name, a.res, eps, a.prompts, a.final_epoch or None):
            print(
                "\t".join(
                    str(r[k]) for k in ("epoch", "checkpoint", "index", "seed", "steps", "cfg", "prompt", "negative")
                )
            )
    elif a.cmd == "prompt":
        print(json.dumps(prompt(load(a.model), a.group, a.kind, a.extra, a.colours, a.refs_kind, a.exclude, a.palette)))
    elif a.cmd == "batch-list":
        rows = batch_list(load(a.model), [x for x in a.groups.split(",") if x], [x for x in a.kinds.split(",") if x])
        for r in rows:
            print("\t".join(str(r[k] or "-") for k in ("path", "group", "kind", "size")))
    elif a.cmd == "check":
        found = check(load(a.model), a.base, a.epochs)
        if a.json:
            print(json.dumps(found, indent=1))
        else:
            for f in found:
                print(
                    f"[{f['level']:7}] {f['topic']}: {f['text']}" + (f"\n          -> {f['fix']}" if f["fix"] else "")
                )
        return 1 if any(f["level"] == "problem" for f in found) else 0
    elif a.cmd == "invent-list":
        rows = invent_list(load(a.model), [x for x in a.groups.split(",") if x], [x for x in a.kinds.split(",") if x])
        for r in rows:
            print("\t".join(str(r[k] or "-") for k in ("group", "kind", "size")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
