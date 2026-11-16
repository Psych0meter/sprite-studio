"""The clean-up of a render (pxtool.post): the pixel grid read where it is, drawn details kept, symmetry."""

import numpy as np
from PIL import Image

import pxtool


def detailed_sprite(size=32, seed=3):
    """A sprite that fills its canvas: big flat areas, a few single-pixel details, 12 colours."""
    rng = np.random.default_rng(seed)
    pal = rng.integers(20, 235, (12, 3))
    pal[:, 1] = pal[:, 1] // 3  # nothing near the green background
    cells = np.kron(rng.integers(0, 12, (size // 4, size // 4)), np.ones((4, 4), int))
    for _ in range(size):
        cells[rng.integers(0, size), rng.integers(0, size)] = rng.integers(0, 12)
    a = np.zeros((size, size, 4), np.uint8)
    a[..., :3] = pal[cells]
    a[..., 3] = 255
    return a


def render_of(sprite, k, canvas, shift=(0, 0)):
    """What a model that drew the sprite perfectly would give: k render pixels per sprite pixel on green."""
    big = np.kron(sprite[..., :3], np.ones((k, k, 1), np.uint8))
    out = np.zeros((canvas, canvas, 3), np.uint8)
    out[..., 1] = 255
    o = (canvas - big.shape[0]) // 2
    out[o : o + big.shape[0], o : o + big.shape[1]] = big
    return np.roll(out, (shift[1], shift[0]), (0, 1))


def test_a_sprite_that_fills_its_canvas_is_read_on_its_own_grid(tmp_path):
    """The grid search used to score grids that start off the image as if they were the unshifted one, so a
    render exactly on the grid was often read half a block off: a third of the pixels wrong."""
    truth = detailed_sprite(32)
    for shift in ((0, 0), (2, 0), (-3, 1), (0, -4)):
        Image.fromarray(render_of(truth, 8, 256, shift)).save(tmp_path / "r.png")
        pxtool.post(str(tmp_path / "r.png"), str(tmp_path / "o.png"), size=32, tidy=False)
        got = np.array(Image.open(tmp_path / "o.png").convert("RGBA"))
        # (a shifted sprite loses the rows that left the canvas: compare what both have)
        both = (got[..., 3] > 0) & (truth[..., 3] > 0)
        assert both.mean() > 0.85, shift
        assert (got[both][:, :3] == truth[both][:, :3]).all(), shift


def test_tidying_keeps_a_drawn_detail_and_removes_speckle():
    c = np.zeros((9, 9, 4), np.uint8)
    c[...] = (100, 60, 140, 255)
    c[3, 3, :3] = (250, 240, 255)  # a light: far from its surroundings
    c[5, 5, :3] = (108, 66, 148)  # speckle: a near shade
    out = pxtool._tidy(c, np.array([[100, 60, 140], [0, 0, 0]]), outline=False)
    assert tuple(out[3, 3, :3]) == (250, 240, 255)
    assert tuple(out[5, 5, :3]) == (100, 60, 140)


def test_a_new_design_is_mirrored_about_its_own_middle():
    c = np.zeros((16, 16, 4), np.uint8)
    for x in range(2, 10):  # drawn left of the canvas's middle, with a nick on its right side
        c[4:12, x] = (x * 20, 0, 0, 255)
    c[4:6, 9] = 0
    out = pxtool.mirror_about_axis(c, "left")
    cols = np.nonzero((out[..., 3] > 0).any(axis=0))[0]
    assert (cols[0], cols[-1]) == (4, 11)  # centred
    assert (out == out[:, ::-1]).all()
    assert out[8, 4, 0] == 40 and out[8, 11, 0] == 40  # the left half, on both sides
    assert pxtool.mirror_about_axis(c, "right")[8, 4, 0] == 180


def test_the_grid_of_a_start_image_follows_a_bigger_render():
    g = {"k": 4, "w": 128, "h": 96, "ox": 0, "oy": 64, "canvas": 512}
    assert pxtool._scale_grid(g, 1024) == {"k": 8, "w": 128, "h": 96, "ox": 0, "oy": 128, "canvas": 1024}
    assert pxtool._scale_grid(g, 512) == g
