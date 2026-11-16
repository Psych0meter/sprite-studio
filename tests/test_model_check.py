"""The model side of sprite quality: variants of one design, the balanced training set, the model check,
and what a new design takes from the model's own sprites."""

import numpy as np
from PIL import Image

from conftest import make_sprite


def ship(path, size=32, body=(6, 26, 8, 24), colour=(120, 60, 160), seed=None):
    """A sprite; with a seed, a few pixels differ (a variant of the same design)."""
    make_sprite(path, size=size, colour=colour, box=body)
    if seed is not None:
        a = np.array(Image.open(path))
        rng = np.random.default_rng(seed)
        y0, y1, x0, x1 = body
        for _ in range(6):
            a[rng.integers(y0, y1), rng.integers(x0, x1), :3] = rng.integers(0, 255, 3)
        Image.fromarray(a, "RGBA").save(path)


def variant_model(pxmodel, env, repeats=0):
    """Ten variants of one small design, two other small designs, one large sprite."""
    m = pxmodel.normalise(
        {
            "trigger": "pxunit",
            "repeats": repeats,
            "groups": [{"id": "main", "pattern": "."}],
            "kinds": [
                {"id": "small", "size": 32, "pattern": "^small_"},
                {"id": "large", "size": 192, "pattern": "^large_"},
            ],
        },
        "units",
    )
    pxmodel.save(m)
    folder = env["lora"] / "units" / "sprites"
    for i in range(10):
        ship(folder / f"small_a{i}.png", seed=i)
    ship(folder / "small_b.png", body=(2, 30, 13, 19))
    ship(folder / "small_c.png", body=(12, 20, 2, 30), colour=(40, 160, 200))
    ship(folder / "large_a.png", size=192, body=(20, 170, 60, 130))
    return pxmodel.load("units")


def test_variants_of_one_design_are_found(pxmodel, env):
    m = variant_model(pxmodel, env)
    sets = sorted(pxmodel.similar_groups(m), key=len)
    assert [len(s) for s in sets] == [1, 1, 1, 10]
    assert all(n.startswith("small_a") for n in sets[-1])


def test_a_balanced_training_set_shows_variants_less_and_rare_kinds_more(pxmodel, env, tmp_path):
    m = variant_model(pxmodel, env)
    rows = [s for s in pxmodel.sprites(m) if s["trained"]]
    assert 200 <= sum(pxmodel.sprite_repeats(m, rows).values()) <= 400  # automatic: about 300 steps per epoch
    m["repeats"] = 6
    reps = pxmodel.sprite_repeats(m, rows)
    assert reps["small_a0.png"] < reps["small_b.png"] < reps["large_a.png"]
    pxmodel.dataset(m, str(tmp_path / "ds"))
    folders = {d.name: len(list(d.glob("*.png"))) for d in (tmp_path / "ds" / "img").iterdir()}
    assert folders[f"{reps['small_a0.png']}_pxunit"] == 10 and len(folders) == 3
    m["balance"] = False
    flat = pxmodel.sprite_repeats(m, rows)
    assert len(set(flat.values())) == 1


def test_the_check_names_what_holds_a_model_back(pxmodel, env):
    m = variant_model(pxmodel, env, repeats=40)
    m["groups"][0].update(name_pattern=".", name_format="{} state")
    m["previews"] = ["a ship with no trigger"]
    found = pxmodel.check(m, epochs=40)
    problems = {f["topic"] for f in found if f["level"] == "problem"}
    assert {"Pixel size", "Training length", "Preview prompts"} <= problems
    assert found[0]["level"] == "problem" and found[-1]["level"] == "ok"  # the worst first
    size = next(f for f in found if f["topic"] == "Pixel size" and f["level"] == "problem")
    assert "large (192 px" in size["text"] and "2 render pixels" in size["text"]
    assert any(f["topic"] == "Words" and "bracketed" in f["text"] for f in found)
    assert any(f["topic"] == "Variants" for f in found)
    # with SDXL (1024 px) the large kind has 5 render pixels per sprite pixel: no longer a problem
    assert not any(f["topic"] == "Pixel size" and f["level"] == "problem" for f in pxmodel.check(m, "sdxl"))
    # the second pass doubles the pixels
    m["kinds"][1]["passes"] = 2
    assert pxmodel.kind_scale(m, m["kinds"][1]) == 4


def test_a_new_design_takes_the_models_symmetry_and_colour_count(pxmodel, env):
    m = variant_model(pxmodel, env)
    p = pxmodel.prompt(m, "main", "small")
    assert p["mirror"] == "left" and p["passes"] == 1  # the sprites are symmetric
    assert 8 <= p["colours"] <= 64 and p["colours"] % 4 == 0
    m["mirror"], m["colours"] = "none", 24
    p = pxmodel.prompt(m, "main", "small")
    assert p["mirror"] == "none" and p["colours"] == 24
    # a model whose sprites lean to one side is left as drawn
    folder = env["lora"] / "units" / "sprites"
    for f in folder.glob("small_*.png"):
        f.unlink()
    for i in range(4):
        ship(folder / f"small_d{i}.png", body=(4, 28, 2 + i, 14 + i))
    a = np.array(Image.open(folder / "small_d0.png"))
    a[4:10, 14:30] = a[5, 5]  # an arm on one side only
    Image.fromarray(a, "RGBA").save(folder / "small_d0.png")
    m["mirror"] = "auto"
    for i in range(1, 4):
        Image.fromarray(a, "RGBA").save(folder / f"small_d{i}.png")
    assert pxmodel.prompt(m, "main", "small")["mirror"] == "none"


def test_the_check_and_the_balanced_set_reach_the_web_app(client, env):
    from test_accounts import make_model

    make_model(client)
    folder = env["lora"] / "units" / "sprites"
    folder.mkdir(parents=True, exist_ok=True)
    for i in range(6):
        ship(folder / f"a{i}.png", seed=i)
    ship(folder / "b.png", body=(2, 30, 13, 19))
    r = client.get("/api/models/units/check").json()
    assert r["problems"] == 0 and any(f["topic"] == "Training length" for f in r["findings"])
    assert client.get("/api/models/units/check?base=nope").status_code == 400
    m = client.get("/api/models/units").json()["model"]
    assert m["balance"] is True and m["mirror"] == "auto" and m["colours"] == 0
    m.update(balance=False, mirror="left", colours=24)
    m = client.put("/api/models/units", json=m).json()["model"]
    assert (m["balance"], m["mirror"], m["colours"]) == (False, "left", 24)
    import pxmodel

    pxmodel.HOME = str(env["lora"])
    cfg = pxmodel.load("units")
    cfg["balance"] = True
    pxmodel.dataset(cfg, str(env["lora"] / "units" / "dataset"))
    ds = client.get("/api/train/units").json()["dataset"]
    assert ds["count"] == 7 and ds["steps"] == sum(r["repeats"] for r in ds["rows"]) and ds["steps"] >= 7
