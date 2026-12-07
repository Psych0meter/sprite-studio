"""pxtool: tuning, relighting, palettes, the render clean-up."""

import json
import os
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

import pxtool
from conftest import make_sprite

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def opaque(path):
    a = np.array(Image.open(path).convert("RGBA"))
    return a[a[..., 3] > 0][:, :3]


def test_tune_without_settings_changes_nothing():
    px = np.array([[10, 20, 30], [200, 100, 50]], np.uint8)
    assert (pxtool.tune_rgb(px, {}) == px).all()
    assert (pxtool.tune_rgb(px, {"hue": 0, "brightness": 0}) == px).all()


def test_brightness_lifts_the_mean_value():
    px = np.array([[40, 20, 20], [80, 40, 40], [20, 10, 10]], np.uint8)
    before = pxtool.colour_stats(px)["value"]
    after = pxtool.colour_stats(pxtool.tune_rgb(px, {"brightness": 40}))["value"]
    assert after > before


def test_relight_turns_a_sprite_lit_from_below(tmp_path):
    import pxmodel

    src = make_sprite(tmp_path / "s.png", size=48, lit_from_below=True)
    assert pxmodel.light_direction(src)[0] < 0
    a = np.array(Image.open(src).convert("RGBA"))
    out = pxtool.relight(a, 80)
    Image.fromarray(out, "RGBA").save(tmp_path / "r.png")
    assert pxmodel.light_direction(tmp_path / "r.png")[0] > pxmodel.light_direction(src)[0]
    assert (out[..., 3] == a[..., 3]).all()  # the silhouette stays


def test_snap_uses_only_the_palette_colours(sprite):
    pal = {"colours": ["#000000", "#ff0000", "#ffffff"], "mode": "snap", "tune": {}}
    a = np.array(Image.open(sprite).convert("RGBA"))
    out = pxtool.apply_palette(a, pal)
    used = {tuple(c) for c in out[out[..., 3] > 0][:, :3]}
    assert used <= {(0, 0, 0), (255, 0, 0), (255, 255, 255)}


def test_match_spreads_light_like_the_palette(sprite):
    dark = np.array(Image.open(sprite).convert("RGBA"))
    dark[..., :3] //= 4
    pal = {"colours": ["#404040", "#808080", "#c0c0c0"], "weights": [1, 1, 1], "mode": "match", "tune": {}}
    out = pxtool.apply_palette(dark, pal)
    assert out[out[..., 3] > 0][:, :3].mean() > dark[dark[..., 3] > 0][:, :3].mean()


def test_extract_palette_counts_every_opaque_pixel(sprite):
    pal = pxtool.extract_palette([sprite], 8)
    assert 1 <= len(pal["colours"]) <= 8
    assert sum(pal["weights"]) == len(opaque(sprite))


def test_palette_files_round_trip(tmp_path, sprite):
    pal = pxtool.extract_palette([sprite], 6)
    pal["tune"] = {}
    for fmt in ("hex", "gpl"):
        f = tmp_path / f"p.{fmt}"
        f.write_text(pxtool.export_palette(pal, fmt))
        assert pxtool.load_palette(str(f))["colours"] == pal["colours"]


def test_auto_tune_reaches_the_target(tmp_path):
    dark = make_sprite(tmp_path / "dark.png", colour=(60, 30, 30))
    light = make_sprite(tmp_path / "light.png", colour=(220, 180, 180))
    px = pxtool._opaque_pixels([dark])
    target = pxtool.colour_stats(pxtool._opaque_pixels([light]))
    tune = pxtool.auto_tune(px, target)
    after = pxtool.colour_stats(pxtool.tune_rgb(px, tune))
    assert abs(after["value"] - target["value"]) < abs(pxtool.colour_stats(px)["value"] - target["value"])


def render(path, size=512, box=(140, 380, 200, 320)):
    """A fake render: a shaded block on the flat green background."""
    a = np.zeros((size, size, 3), np.uint8)
    a[...] = (0, 255, 0)
    y0, y1, x0, x1 = box
    for y in range(y0, y1):
        a[y, x0:x1] = (120 + (y - y0) // 4, 60, 60)
    Image.fromarray(a).save(path)
    return path


def test_post_removes_the_background_and_fits_the_size(tmp_path):
    src = render(tmp_path / "render.png")
    pxtool.post(str(src), str(tmp_path / "out.png"), size=64, margin=0)
    out = np.array(Image.open(tmp_path / "out.png"))
    assert out.shape[:2] == (64, 64)
    assert out[0, 0, 3] == 0  # the green is gone
    assert (out[..., 3] > 0).sum() > 100


def test_post_fill_sets_the_longest_side(tmp_path):
    src = render(tmp_path / "render.png")
    for fill in (100, 75):
        dst = tmp_path / f"fill{fill}.png"
        pxtool.post(str(src), str(dst), size=64, margin=0, fill=fill)
        a = np.array(Image.open(dst))
        ys, xs = np.nonzero(a[..., 3])
        assert max(ys.max() - ys.min() + 1, xs.max() - xs.min() + 1) == round(64 * fill / 100)


def test_flatten_background_makes_the_green_uniform(tmp_path):
    src = render(tmp_path / "render.png")
    a = np.array(Image.open(src))
    a[a[..., 1] == 255] = (20, 220, 80)  # the model's green drifted
    a[10, 10] = (30, 200, 90)
    Image.fromarray(a).save(src)
    pxtool.flatten_background(str(src), str(tmp_path / "flat.png"))
    out = np.array(Image.open(tmp_path / "flat.png"))
    assert (out[0, 0] == (0, 255, 0)).all() and (out[10, 10] == (0, 255, 0)).all()
    assert (out[250, 260] == a[250, 260]).all()  # the sprite is untouched

    src = render(tmp_path / "render.png")
    a = np.array(Image.open(src))
    body = a[..., 1] != 255
    a[body] = np.stack([a[body][:, 0]] * 3, axis=-1)  # grey body: no glow, so the outline shows
    Image.fromarray(a).save(src)

    def make(name, **kw):
        dst = tmp_path / name
        pxtool.post(str(src), str(dst), size=64, margin=0, **kw)
        return np.array(Image.open(dst))

    def ncolours(a):
        return len(np.unique(a[a[..., 3] > 0][:, :3], axis=0))

    assert ncolours(make("few.png", colours=3)) <= 3
    assert ncolours(make("many.png", colours=64)) >= ncolours(make("few2.png", colours=3))
    # without the outline the edge keeps the body's own colours: not all of it is the darkest colour
    plain, outlined = make("plain.png", outline=False), make("outlined.png", outline=True)
    assert not np.array_equal(plain, outlined)
    # a lower edge threshold draws a fuller silhouette than a higher one
    assert (make("lo.png", edge=0.2)[..., 3] > 0).sum() >= (make("hi.png", edge=0.8)[..., 3] > 0).sum()


def test_tile_post_keeps_full_colour_and_the_originals_edge(tmp_path):
    size, canvas = 32, 128  # 4 render px per tile px
    gradient = np.dstack(
        [np.tile(np.arange(size, dtype=np.uint8) * 8, (size, 1))] * 3 + [np.full((size, size), 255, np.uint8)]
    )
    gradient[0:3, 5:9, 3] = 0  # a gap in the original
    orig = tmp_path / "orig.png"
    Image.fromarray(gradient, "RGBA").save(orig)
    render = Image.new("RGB", (canvas, canvas), (10, 200, 10))  # the render is flat green: nothing of the original
    render.save(tmp_path / "raw.png")
    grid = tmp_path / "grid.json"
    grid.write_text('{"k": 4, "w": 32, "h": 32, "ox": 0, "oy": 0, "canvas": 128}')
    out = tmp_path / "tile.png"
    pxtool.tile_post(str(tmp_path / "raw.png"), str(out), size, orig=str(orig), grid=str(grid), keep_edge=4)
    a = np.array(Image.open(out))
    assert a.shape == (32, 32, 4)
    assert (a[16, 0, :3] == gradient[16, 0, :3]).all() and (a[0, 16, :3] == gradient[0, 16, :3]).all()  # edge: original
    assert (a[16, 31, :3] == gradient[16, 31, :3]).all() and (a[31, 16, :3] == gradient[31, 16, :3]).all()
    assert tuple(a[16, 16, :3]) == (10, 200, 10)  # inside: the render, in its own colour (no 64-colour snap)
    blend = a[16, 6:11, :3].astype(int)  # the band after the kept edge fades into the render
    assert (np.abs(np.diff(blend[:, 0])) > 0).any() and tuple(blend[-1]) == (10, 200, 10)
    assert a[1, 6, 3] == 0 and a[16, 16, 3] == 255  # the original's alpha is kept
    # without keep_edge nothing of the original shows
    pxtool.tile_post(str(tmp_path / "raw.png"), str(out), size, orig=str(orig), grid=str(grid))
    assert tuple(np.array(Image.open(out))[16, 0, :3]) == (10, 200, 10)


def test_selective_outline_uses_a_darker_shade_of_the_sprites_own_colour():
    red, dark_red, black = (140, 90, 90), (80, 50, 50), (5, 5, 5)
    canvas = np.zeros((12, 12, 4), np.uint8)
    canvas[3:9, 3:9] = (*red, 255)
    pal = np.array([red, dark_red, black])
    dark = pxtool._tidy(canvas, pal, True, "dark")
    selective = pxtool._tidy(canvas, pal, True, "selective")
    assert tuple(dark[3, 3, :3]) == black  # the darkest colour of the palette
    assert tuple(selective[3, 3, :3]) == dark_red  # a darker red, not black
    assert tuple(selective[5, 5, :3]) == red  # the inside is untouched


def test_the_colour_limit_goes_up_to_256(tmp_path):
    assert pxtool.MAX_COLOURS == 256
    rng = np.random.default_rng(1)
    a = np.zeros((40, 40, 4), np.uint8)
    a[..., :3] = rng.integers(0, 256, (40, 40, 3))
    a[..., 3] = 255
    path = tmp_path / "noise.png"
    Image.fromarray(a).save(path)
    assert len(pxtool.extract_palette([str(path)], 256)["colours"]) > 64
    assert len(pxtool.extract_palette([str(path)], 64)["colours"]) <= 64


def test_pxcomfy_forgets_only_its_own_uploads(tmp_path, monkeypatch):
    import pxcomfy

    inp = tmp_path / "input"
    inp.mkdir()
    mine, theirs = inp / "pxcomfy_ab12_init.png", inp / "photo.png"
    mine.write_bytes(b"1")
    theirs.write_bytes(b"2")
    monkeypatch.setenv("PX_COMFY_INPUT", str(inp))
    pxcomfy.forget([mine.name, theirs.name, None])
    assert not mine.exists() and theirs.exists()
    monkeypatch.setenv("PX_COMFY_INPUT", str(tmp_path / "elsewhere"))
    pxcomfy.forget([theirs.name])  # no folder here: nothing happens
    assert theirs.exists()


# ---------------------------------------------------------------- transitions


def _two(tmp_path):
    from conftest import make_sprite

    a = Image.open(make_sprite(tmp_path / "a.png", 32, (200, 60, 60)))
    b = Image.open(make_sprite(tmp_path / "b.png", 40, (60, 60, 200), box=(4, 36, 10, 30)))
    return a, b


def test_morph_frames_use_only_the_sprites_own_colours(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 5)
    assert len(r["frames"]) == 5 and r["side"] == 32
    own = set()
    for im in (r["start"], r["end"]):
        arr = np.array(im)
        own |= {tuple(p[:3]) for p in arr.reshape(-1, 4) if p[3] > 127}
    for f in r["frames"]:
        arr = np.array(f).reshape(-1, 4)
        assert {tuple(p[:3]) for p in arr if p[3] > 127} <= own
        assert set(arr[:, 3]) <= {0, 255}


def test_morph_frames_move_from_one_sprite_to_the_other(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 3, ease="linear", mode="dissolve")

    def share(im):  # the share of opaque pixels that belong to b's colours, by red vs blue
        arr = np.array(im).reshape(-1, 4)
        arr = arr[arr[:, 3] > 127]
        return float((arr[:, 2] > arr[:, 0]).mean())

    shares = [share(f) for f in r["frames"]]
    assert shares == sorted(shares) and shares[0] < shares[-1]
    assert share(r["start"]) < 0.1 and share(r["end"]) > 0.9


def test_morph_frames_reject_bad_options(tmp_path):
    a, b = _two(tmp_path)
    for kw in ({"n": 0}, {"n": 65}, {"mode": "x"}, {"anchor": "x"}, {"side": 8}):
        args = {"n": 4, **kw}
        with pytest.raises(ValueError):
            pxtool.morph_frames(a, b, args.pop("n"), **args)


def test_ease_runs_from_zero_to_one():
    for e in pxtool.EASES:
        assert pxtool.ease_t(0, e) == 0 and pxtool.ease_t(1, e) == 1
    assert pxtool.ease_t(0.25, "in") < 0.25 < pxtool.ease_t(0.25, "out")


def test_transition_build_writes_sheet_json_and_gif(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 4)
    (tmp_path / "t" / "morph").mkdir(parents=True)
    for i, im in enumerate([r["start"], *r["frames"], r["end"]]):
        im.save(tmp_path / "t" / "morph" / f"frame_{i:02d}.png")
    data = pxtool.transition_build(str(tmp_path / "t"), "walk", fps=8, loop="pingpong")
    side = r["side"]
    assert data["frame_count"] == 6 and data["frame_width"] == side and data["fps"] == 8
    assert data["play_order"] == [0, 1, 2, 3, 4, 5, 4, 3, 2, 1]
    assert Image.open(tmp_path / "t" / "transition.png").size == (side * 6, side)
    assert Image.open(tmp_path / "t" / "transition.gif").n_frames == 10
    assert (tmp_path / "t" / "walk_s05.png").is_file()
    assert json.loads((tmp_path / "t" / "transition.json").read_text())["frames"][0] == "walk_s00.png"


def test_transition_build_keeps_the_computed_frame_when_a_redraw_is_missing(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 2)
    t = tmp_path / "t"
    (t / "morph").mkdir(parents=True)
    (t / "frames").mkdir()
    for i, im in enumerate([r["start"], *r["frames"], r["end"]]):
        im.save(t / "morph" / f"frame_{i:02d}.png")
    Image.new("RGBA", (r["side"], r["side"]), (1, 2, 3, 255)).save(t / "frames" / "frame_01.png")
    Image.new("RGBA", (r["side"], r["side"]), (9, 9, 9, 255)).save(
        t / "frames" / "frame_00.png"
    )  # the sprite itself: never replaced
    data = pxtool.transition_build(str(t), "x")
    assert data["redrawn"] == [False, True, False, False]
    assert Image.open(t / "x_s00.png").getpixel((0, 0))[3] == 0


def test_pxtransition_script_makes_the_files(tmp_path):
    import subprocess

    a, b = _two(tmp_path)
    out = tmp_path / "out"
    r = subprocess.run(
        [str(SCRIPTS / "pxtransition.sh"), "--from", str(tmp_path / "a.png"), "--to", str(tmp_path / "b.png"),
         "--frames", "3", "--out", str(out)],
        capture_output=True, text=True, env={**os.environ, "PX_OUTPUT": str(tmp_path)},
    )  # fmt: skip
    assert r.returncode == 0, r.stderr
    assert (out / ".done").is_file() and (out / "transition.gif").is_file() and (out / "job.txt").is_file()
    assert json.loads((out / "transition.json").read_text())["frame_count"] == 5


def test_flow_moves_every_pixel_and_keeps_the_sprites_colours(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 4, mode="flow")
    assert len(r["frames"]) == 4 and r["side"] == 32
    own = set()
    for im in (r["start"], r["end"]):
        own |= {tuple(p[:3]) for p in np.array(im).reshape(-1, 4) if p[3] > 127}
    for f in r["frames"]:
        arr = np.array(f).reshape(-1, 4)
        assert (arr[:, 3] > 127).sum() > 0 and {tuple(p[:3]) for p in arr if p[3] > 127} <= own
        assert set(arr[:, 3]) <= {0, 255}


def test_flow_pairs_match_every_pixel_of_the_bigger_sprite_once():
    side = 16
    A = np.zeros((side, side, 4), np.uint8)
    B = np.zeros((side, side, 4), np.uint8)
    A[2:6, 2:6] = (200, 0, 0, 255)  # 16 pixels
    B[8:14, 8:14] = (0, 0, 200, 255)  # 36 pixels
    pa, ca, pb, cb = pxtool.flow_pairs(A, B, side)
    assert len(pa) == len(pb) == 36
    assert len({tuple(p) for p in pb}) == 36  # every pixel of B is the partner of exactly one
    assert {tuple(p) for p in pa} == {(y, x) for y in range(2, 6) for x in range(2, 6)}


def test_flow_follow_chooses_partners_by_colour():
    side = 16
    A = np.zeros((side, side, 4), np.uint8)
    B = np.zeros((side, side, 4), np.uint8)
    A[4, 2], A[4, 12] = (255, 0, 0, 255), (0, 0, 255, 255)  # red left, blue right
    B[4, 2], B[4, 12] = (0, 0, 255, 255), (255, 0, 0, 255)  # swapped
    near = pxtool.flow_pairs(A, B, side, follow=0.0)
    same = pxtool.flow_pairs(A, B, side, follow=1.0)
    assert [tuple(p) for p in near[2]] == [tuple(p) for p in near[0]]  # nearest place: nothing crosses
    assert sorted(map(tuple, same[2])) == sorted(map(tuple, near[2]))
    left = same[0][:, 1] == 2
    assert same[2][left][0][1] == 12  # the red pixel travels to where red is now


def test_flow_rejects_a_follow_outside_0_to_1(tmp_path):
    a, b = _two(tmp_path)
    with pytest.raises(ValueError):
        pxtool.morph_frames(a, b, 3, mode="flow", follow=1.5)


def _body_with_core(side=32):
    arr = np.zeros((side, side, 4), np.uint8)
    arr[6:26, 8:24] = (80, 60, 90, 255)  # the body
    arr[14:18, 14:18] = (220, 40, 40, 255)  # a core
    arr[8:12, 2:8] = (130, 90, 140, 255)  # a wing
    return arr


def test_segment_parts_covers_every_pixel_once_and_finds_the_core():
    arr = _body_with_core()
    parts = pxtool.segment_parts(arr, pieces=6)
    n = int((arr[..., 3] > 127).sum())
    assert sum(p["area"] for p in parts) == n and len(parts) >= 3
    assert all(p["area"] >= 4 for p in parts)
    core = min(parts, key=lambda p: np.linalg.norm(p["mean"] - (220, 40, 40)))
    assert abs(core["centre"][0] - 15.5) < 1.5 and abs(core["centre"][1] - 15.5) < 1.5


def test_part_links_use_every_piece_and_match_the_core_to_the_core():
    a, b = _body_with_core(), _body_with_core()
    b[14:18, 14:18] = (190, 90, 255, 255)
    b[20:24, 20:28] = (130, 90, 140, 255)  # a piece the first sprite lacks
    PA, PB = pxtool.segment_parts(a, 6), pxtool.segment_parts(b, 6)
    links = pxtool.part_links(PA, PB, 32)
    assert {i for i, _ in links} == set(range(len(PA))) and {j for _, j in links} == set(range(len(PB)))
    ca = min(range(len(PA)), key=lambda i: np.linalg.norm(PA[i]["mean"] - (220, 40, 40)))
    cb = min(range(len(PB)), key=lambda i: np.linalg.norm(PB[i]["mean"] - (190, 90, 255)))
    assert (ca, cb) in links


def test_parts_frames_use_only_the_sprites_own_colours(tmp_path):
    a, b = _two(tmp_path)
    r = pxtool.morph_frames(a, b, 4, mode="parts", pieces=6)
    own = set()
    for im in (r["start"], r["end"]):
        own |= {tuple(p[:3]) for p in np.array(im).reshape(-1, 4) if p[3] > 127}
    for f in r["frames"]:
        arr = np.array(f).reshape(-1, 4)
        assert (arr[:, 3] > 127).any() and {tuple(p[:3]) for p in arr if p[3] > 127} <= own
    with pytest.raises(ValueError):
        pxtool.morph_frames(a, b, 4, mode="parts", pieces=1)


def test_fill_holes_takes_the_neighbours_colour_without_overflowing():
    img = np.zeros((5, 5, 4), np.uint8)
    img[1:4, 1:4] = (200, 210, 220, 255)
    img[2, 2] = 0  # a hole inside a bright block (the sum of its neighbours is far above 255)
    out = pxtool._fill_holes(img, np.array([[200.0, 210.0, 220.0], [20.0, 14.0, 30.0]]))
    assert tuple(out[2, 2]) == (200, 210, 220, 255)


def _symmetric_sprite(wing):
    arr = np.zeros((32, 32, 4), np.uint8)
    arr[6:26, 10:22] = (80, 60, 90, 255)
    arr[14:18, 14:18] = (220, 40, 40, 255)
    if wing:
        arr[8:14, 3:10] = (130, 90, 140, 255)
        arr[8:14, 22:29] = (130, 90, 140, 255)
    return Image.fromarray(arr, "RGBA")


@pytest.mark.parametrize("mode", ["flow", "parts"])
def test_symmetric_transitions_move_both_sides_alike(mode):
    a, b = _symmetric_sprite(False), _symmetric_sprite(True)
    r = pxtool.morph_frames(a, b, 5, mode=mode, symmetric=True)
    for f in r["frames"]:
        alpha = np.array(f)[..., 3] > 127
        assert alpha.any() and (alpha != alpha[:, ::-1]).mean() < 0.03


def test_the_axis_and_left_half_of_a_sprite():
    arr = np.array(_symmetric_sprite(True))
    ax = pxtool._axis(arr)
    assert ax == 15.5  # an even width: between two columns
    assert not (pxtool._left_half(arr, ax)[:, 16:, 3] > 0).any()
    assert (pxtool._left_half(arr, ax)[:, :16, 3] == arr[:, :16, 3]).all()
