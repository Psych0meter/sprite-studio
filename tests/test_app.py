"""The web app's API, on empty isolated folders (no GPU, no ComfyUI)."""

import re
import shutil
from pathlib import Path

import numpy as np
from PIL import Image

from conftest import make_sprite


def test_status_reports_the_version(client):
    r = client.get("/api/status")
    assert r.status_code == 200
    assert r.json()["version"] not in ("", None)
    assert r.json()["comfy"]["up"] is False


def test_pages_are_served(client):
    r = client.get("/")
    assert r.status_code == 200 and "Sprite Studio" in r.text
    assert client.get("/app.js").status_code == 200


def test_model_life_cycle(client):
    r = client.post("/api/models", json={"id": "units", "label": "Units", "trigger": "pxunit", "project": "My game"})
    assert r.status_code == 200, r.text
    assert [m["id"] for m in client.get("/api/catalog").json()["models"]] == ["units"]
    # trigger words stay unique (they name the LoRA files): a taken one gets a number
    client.post("/api/models", json={"id": "other", "label": "Other", "trigger": "pxunit"})
    assert client.get("/api/models/other").json()["model"]["trigger"] == "pxunit2"
    m = client.get("/api/models/units").json()["model"]
    m["kinds"] = [{"id": "small", "size": 32, "fill": 95}]
    assert client.put("/api/models/units", json={"kinds": m["kinds"]}).status_code == 200
    assert client.get("/api/models/units").json()["model"]["kinds"][0]["fill"] == 95


def test_generation_needs_a_model_and_its_lora(client):
    assert client.post("/api/generate", json={}).status_code == 400
    client.post("/api/models", json={"id": "units", "label": "Units", "trigger": "pxunit"})
    m = client.get("/api/models/units").json()["model"]
    r = client.post("/api/generate", json={"model": "units", "group": m["groups"][0]["id"]})
    assert r.status_code == 400 and "No LoRA installed" in r.json()["error"]


def test_projects(client):
    client.post("/api/models", json={"id": "units", "label": "Units", "trigger": "pxunit", "project": "First"})
    assert client.post("/api/projects", json={"name": "Second"}).status_code == 200
    names = [p["name"] for p in client.get("/api/projects").json()]
    assert names == ["First", "Second"]
    client.post("/api/projects/rename", json={"old": "First", "new": "Renamed"})
    assert client.get("/api/models/units").json()["model"]["project"] == "Renamed"
    client.post("/api/projects/delete", json={"name": "Renamed", "move_to": "Second"})
    assert client.get("/api/models/units").json()["model"]["project"] == "Second"


def test_palettes(client, env):
    r = client.put("/api/palettes/warm", json={"label": "Warm", "colours": ["#401010", "#ff8080"], "mode": "match"})
    assert r.status_code == 200, r.text
    # Snap and Match need colours
    assert client.put("/api/palettes/empty", json={"colours": [], "mode": "snap"}).status_code == 400
    assert client.get("/api/palettes/warm/export?format=hex").text.split() == ["401010", "ff8080"]
    run = env["output"] / "run_1"
    run.mkdir()
    src = make_sprite(run / "run_1_s1.png")
    r = client.post("/api/palettes/apply", json={"id": "warm", "paths": [str(src)]})
    assert r.status_code == 200, r.text
    out = np.array(Image.open(r.json()["files"][0]).convert("RGBA"))
    used = {tuple(c) for c in out[out[..., 3] > 0][:, :3]}
    assert used <= {(0x40, 0x10, 0x10), (0xFF, 0x80, 0x80)}


def test_results_delete_and_restore(client, env):
    job = env["output"] / "run_1"
    job.mkdir()
    (job / "job.txt").write_text("name=run_1 model=units group=red\nprompt: x\n")
    Image.fromarray(np.zeros((8, 8, 4), np.uint8), "RGBA").save(job / "run_1_s1.png")
    assert [i["title"] for i in client.get("/api/results").json()] == ["run_1"]
    assert client.post("/api/results/delete", json={"paths": [str(job)]}).status_code == 200
    assert client.get("/api/results").json() == []
    assert client.post("/api/results/bin/restore", json={"count": 1}).json()["restored"] == ["run_1"]
    assert job.is_dir()


def _cleanup_job(env, name="run_1"):
    """A result folder as pxmake.sh leaves it: job.txt, a raw render and its cleaned variant."""
    from test_pxtool import render

    job = env["output"] / name
    (job / "raw").mkdir(parents=True)
    render(job / "raw" / "run_s7_00001.png")
    (job / "raw" / "run_s7_00001.json").write_text('{"seconds": 3.5}')
    (job / "job.txt").write_text("name=run model=m group=g kind=none size=64 palette=none fill=0\nprompt: a sprite\n")
    from PIL import Image

    Image.new("RGBA", (64, 64), (0, 0, 0, 0)).save(job / "run_s7.png")
    return job


def test_cleanup_previews_then_saves_a_new_variant(client, env):
    job = _cleanup_job(env)
    body = {"path": str(job / "run_s7.png"), "colours": 4, "edge": 0.4, "outline": False}
    r = client.post("/api/results/cleanup", json=body)
    assert r.status_code == 200, r.text
    assert r.json()["image"].startswith("data:image/png;base64,")
    assert not (job / "run_s7_c1.png").exists()  # a preview writes nothing
    saved = client.post("/api/results/cleanup", json=body | {"save": True}).json()
    assert saved["file"].endswith("run_s7_c1.png")
    again = client.post("/api/results/cleanup", json=body | {"path": saved["file"], "save": True}).json()
    assert again["file"].endswith("run_s7_c2.png")  # cleaning a clean-up numbers on, never overwrites
    detail = client.get("/api/results/detail", params={"path": str(job)}).json()
    assert all(v["raw"] for v in detail["variants"])
    assert all(
        v["seconds"] == 3.5 for v in detail["variants"]
    )  # the render time, read from pxcomfy's .json  # the new variants keep their link to the raw render


def test_cleanup_refuses_what_has_no_raw_render(client, env):
    job = _cleanup_job(env)
    from PIL import Image

    Image.new("RGBA", (8, 8), (0, 0, 0, 0)).save(job / "plain.png")
    assert client.post("/api/results/cleanup", json={"path": str(job / "plain.png")}).status_code == 400
    assert client.post("/api/results/cleanup", json={"path": "/etc/passwd"}).status_code in (400, 403)


def test_previews_endpoint_queues_a_job_and_reports_what_is_missing(client, env, monkeypatch):
    import app as webapp

    assert client.post("/api/models", json={"id": "units", "label": "Units"}).status_code == 200
    out = env["lora"] / "units" / "output"
    out.mkdir(parents=True)
    calls = []
    monkeypatch.setattr(webapp.JOBS, "submit", lambda *a, **kw: calls.append((a, kw)) or {"id": "j1"})
    trigger = client.get("/api/models/units").json()["model"]["trigger"]
    (out / f"{trigger}-000002.safetensors").write_bytes(b"x")
    r = client.post("/api/train/units/previews", json={"model": "sd15", "epochs": [2], "prompts": 1})
    assert r.status_code == 200, r.text
    (args, kw) = calls[0]
    assert args[0] == "previews" and kw["env"]["EPOCHS"] == "2" and kw["env"]["PROMPTS"] == "1"
    assert kw["env"]["FINAL_EPOCH"] == "12"  # no training run on record: the script's default for SD 1.5
    info = client.get("/api/train/units").json()
    assert info["previews_todo"] >= 1 and 2 in info["previews_epochs"]


def test_a_finished_training_queues_its_previews_when_asked(client, monkeypatch):
    import app as webapp

    seen = []
    monkeypatch.setattr(webapp, "submit_previews", lambda cat, model, *a: seen.append((cat, model)))
    job = {"kind": "train", "status": "done", "meta": {"category": "units", "model": "sdxl", "then_previews": True}}
    webapp.follow_up(job)
    webapp.follow_up(job | {"status": "failed"})
    webapp.follow_up(job | {"meta": {"category": "units", "model": "sdxl"}})
    assert seen == [("units", "sdxl")]


def test_model_prompt_endpoint_builds_a_prompt_for_a_group(client, env):
    assert client.post("/api/models", json={"id": "units", "label": "Units"}).status_code == 200
    m = client.get("/api/models/units").json()["model"]
    r = client.get("/api/models/units/prompt", params={"group": m["groups"][0]["id"]})
    assert r.status_code == 200 and r.json()["prompt"].startswith(m["trigger"])
    assert client.get("/api/models/units/prompt", params={"group": "nope"}).status_code == 400


def _lora_setup(client, env):
    client.post("/api/models", json={"id": "units", "label": "Units", "trigger": "pxunit"})
    out = env["lora"] / "units" / "output"
    out.mkdir(parents=True)
    (out / "pxunit-000004.safetensors").write_bytes(b"four")
    (out / "pxunit.safetensors").write_bytes(b"last!")
    return out


def test_lora_files_are_listed_with_their_origin(client, env):
    out = _lora_setup(client, env)
    client.post("/api/train/units/install", json={"checkpoint": str(out / "pxunit-000004.safetensors")})
    client.post("/api/train/units/install", json={"checkpoint": str(out / "pxunit.safetensors"), "as": "pxunit_final"})
    (env["comfy"] / "models" / "loras" / "pxunit_e8.safetensors").write_bytes(b"copied")  # outside the app
    (env["comfy"] / "models" / "loras" / "other.safetensors").write_bytes(b"?")
    job = env["output"] / "run_1"
    job.mkdir()
    (job / "job.txt").write_text("name=a model=units lora=pxunit.safetensors res=512\n")
    data = client.get("/api/loras").json()
    rows = {r["name"]: r for r in data["files"]}
    assert data["dir_ok"] and set(rows) == {
        "pxunit.safetensors",
        "pxunit_final.safetensors",
        "pxunit_e8.safetensors",
        "other.safetensors",
    }
    d = rows["pxunit.safetensors"]
    assert (d["model"], d["epoch"], d["in_use"], d["known"], d["results"]) == ("units", 4, "SD 1.5", True, 1)
    assert rows["pxunit_final.safetensors"]["final"] and rows["pxunit_final.safetensors"]["epoch"] is None
    assert (
        rows["pxunit_e8.safetensors"]["model"],
        rows["pxunit_e8.safetensors"]["epoch"],
        rows["pxunit_e8.safetensors"]["known"],
    ) == ("units", 8, False)
    assert rows["other.safetensors"]["model"] == "" and rows["other.safetensors"]["in_use"] == ""


def test_lora_use_rename_delete(client, env):
    out = _lora_setup(client, env)
    loras = env["comfy"] / "models" / "loras"
    client.post(
        "/api/train/units/install", json={"checkpoint": str(out / "pxunit-000004.safetensors"), "as": "pxunit_e4"}
    )
    # Use: the file becomes the model's own, keeping where it came from
    assert client.post("/api/loras/use", json={"name": "pxunit_e4"}).json() == {"installed": "pxunit.safetensors"}
    assert (loras / "pxunit.safetensors").read_bytes() == b"four"
    rows = {r["name"]: r for r in client.get("/api/loras").json()["files"]}
    assert rows["pxunit.safetensors"]["epoch"] == 4 and rows["pxunit.safetensors"]["in_use"] == "SD 1.5"
    assert client.post("/api/loras/use", json={"name": "pxunit"}).status_code == 400  # already the one in use
    # rename: not the one in use, not onto a model's own name, not over a file
    assert client.post("/api/loras/rename", json={"name": "pxunit", "to": "x"}).status_code == 400
    assert client.post("/api/loras/rename", json={"name": "pxunit_e4", "to": "pxunit_xl"}).status_code == 400
    (loras / "pxunit_b.safetensors").write_bytes(b"b")
    assert client.post("/api/loras/rename", json={"name": "pxunit_e4", "to": "pxunit_b"}).status_code == 400
    assert client.post("/api/loras/rename", json={"name": "pxunit_e4", "to": "pxunit_best"}).json() == {
        "renamed": "pxunit_best.safetensors"
    }
    rows = {r["name"]: r for r in client.get("/api/loras").json()["files"]}
    assert (
        rows["pxunit_best.safetensors"]["epoch"] == 4 and rows["pxunit_best.safetensors"]["known"]
    )  # the record followed
    # delete, and a missing file is a clear refusal
    assert client.post("/api/loras/delete", json={"names": ["pxunit_best", "pxunit_b"]}).json()["deleted"] == [
        "pxunit_best.safetensors",
        "pxunit_b.safetensors",
    ]
    assert not (loras / "pxunit_best.safetensors").exists()
    assert client.post("/api/loras/rename", json={"name": "pxunit_best", "to": "y"}).status_code == 404
    assert client.post("/api/loras/delete", json={"names": []}).status_code == 400


def test_lora_files_with_odd_names_can_be_renamed_and_deleted(client, env):
    loras = env["comfy"] / "models" / "loras"
    (loras / "my lora v1.safetensors").write_bytes(b"x")
    (loras / "second one.safetensors").write_bytes(b"x")
    assert [r["name"] for r in client.get("/api/loras").json()["files"]] == [
        "my lora v1.safetensors",
        "second one.safetensors",
    ]
    assert client.post("/api/loras/rename", json={"name": "my lora v1.safetensors", "to": "mine"}).json() == {
        "renamed": "mine.safetensors"
    }
    assert client.post("/api/loras/delete", json={"names": ["second one.safetensors"]}).json() == {
        "deleted": ["second one.safetensors"],
        "kept": [],
    }
    assert client.post("/api/loras/delete", json={"names": ["../x", "gone"]}).json() == {
        "deleted": [],
        "kept": [],
    }  # nothing outside the folder
    assert [r["name"] for r in client.get("/api/loras").json()["files"]] == ["mine.safetensors"]


def test_unnamed_batches_get_their_own_folder_name(client):
    import datetime as dt
    import sys

    app = sys.modules["app"]
    day = f"{dt.date.today():%Y%m%d}"
    m = {"id": "units"}
    assert app.default_batch_tag(m, {}) == f"units-default-{day}"
    assert app.default_batch_tag(m, {"lora": "pxunit_e6.safetensors"}) == f"units-pxunit_e6-{day}"
    assert app.default_batch_tag(m, {"lora": "pxunit_e6", "mode": "invent"}) == f"units-pxunit_e6-{day}-invent"
    assert app.default_batch_tag(m, {"lora": "pxunit_e6"}) != app.default_batch_tag(m, {"lora": "pxunit_e8"})


def test_cleanup_refuses_a_tile(client, env):
    job = _cleanup_job(env)
    txt = (job / "job.txt").read_text()
    (job / "job.txt").write_text(txt.replace("\n", " tile=1 edge=8\n", 1))
    r = client.post("/api/results/cleanup", json={"path": str(job / "run_s7.png")})
    assert r.status_code == 400 and "tile" in r.text


def test_bin_listing_restore_and_erase_by_id(client, env):
    for n in ("run_1", "run_2"):
        job = env["output"] / n
        job.mkdir()
        (job / "job.txt").write_text(f"name={n} model=units group=red\nprompt: x\n")
        Image.fromarray(np.zeros((8, 8, 4), np.uint8), "RGBA").save(job / f"{n}_s1.png")
        client.post("/api/results/delete", json={"paths": [str(job)]})
    info = client.get("/api/results/bin?items=1").json()
    assert info["count"] == 2 and [i["name"] for i in info["items"]] == ["run_2", "run_1"]
    assert all(i["restorable"] and i["cover"] for i in info["items"])
    assert "items" not in client.get("/api/results/bin").json()
    first, second = info["items"][1]["id"], info["items"][0]["id"]
    assert client.post("/api/results/bin/restore", json={"ids": [first]}).json()["restored"] == ["run_1"]
    assert (env["output"] / "run_1").is_dir() and not (env["output"] / "run_2").exists()
    assert client.post("/api/results/bin/empty", json={"ids": [second]}).json()["count"] == 0
    assert client.post("/api/results/bin/empty", json={"ids": ["../x"]}).status_code == 200


def test_jobs_clear_only_successful(client):
    import app as webapp

    with webapp._lock:
        for jid, status in (("a", "done"), ("b", "failed"), ("c", "running")):
            webapp.JOBS.jobs[jid] = {"id": jid, "status": status, "log": "/nonexistent", "created": 1.0}
    try:
        assert client.delete("/api/jobs?only=done").status_code == 200
        assert sorted(webapp.JOBS.jobs) == ["b", "c"]
        assert client.delete("/api/jobs").status_code == 200
        assert sorted(webapp.JOBS.jobs) == ["c"]
    finally:
        webapp.JOBS.jobs.clear()


def test_updates_compare_with_the_latest_release_not_the_branch_tip(client, env, tmp_path, monkeypatch):
    import subprocess

    def git(cwd, *a):
        subprocess.run(
            ["git", "-C", str(cwd), "-c", "user.name=t", "-c", "user.email=t@t", *a], check=True, capture_output=True
        )

    up = tmp_path / "up"
    up.mkdir()
    git(up, "init", "-q", "-b", "main")
    (up / "f").write_text("1")
    git(up, "add", "f")
    git(up, "commit", "-q", "-m", "first")
    git(up, "tag", "v1.0.0")
    shutil.rmtree(env["comfy"])  # the ComfyUI folder itself is the checkout
    subprocess.run(["git", "clone", "-q", str(up), str(env["comfy"])], check=True, capture_output=True)
    (up / "f").write_text("2")
    git(up, "commit", "-qam", "unreleased work")
    monkeypatch.setenv("SG_UPDATE_REPO", str(up))
    monkeypatch.setenv("PXUPDATE_APP", str(tmp_path / "installed"))  # (an installation: a copy, not a checkout)
    items = {i["name"]: i for i in client.get("/api/updates?force=1").json()["items"]}
    assert items["ComfyUI"]["ok"] and items["ComfyUI"]["behind"] == 0  # the branch moved, no release did
    assert (
        items["ComfyUI"]["current_date"] > 1e9 and items["ComfyUI"]["latest_date"] == items["ComfyUI"]["current_date"]
    )
    git(up, "tag", "v1.1.0")
    items = {i["name"]: i for i in client.get("/api/updates?force=1").json()["items"]}
    assert items["ComfyUI"]["behind"] == 1 and items["ComfyUI"]["latest"] == "v1.1.0"
    assert items["ComfyUI"]["latest_date"] >= items["ComfyUI"]["current_date"] > 1e9  # (dates of the two releases)
    assert not items["kohya sd-scripts"]["ok"]
    studio = items["Sprite Studio"]
    assert studio["ok"] and studio["latest"] == "v1.1.0" and studio["behind"] == 1 and studio["can_roll_back"] is False


def test_speed_ignores_jobs_that_did_not_really_finish(client):
    import app as webapp

    def job(jid, status, rc, error, minutes):
        return {
            "id": jid,
            "kind": "train",
            "status": status,
            "returncode": rc,
            "error": error,
            "log": "/x",
            "created": float(len(jid)),
            "started": 1.0,
            "ended": 1.0 + minutes * 60.0,
            "meta": {"model": "sd15"},
        }

    with webapp._lock:
        webapp.JOBS.jobs.clear()
        webapp.JOBS.jobs["ok"] = job("ok", "done", 0, None, 30)
        webapp.JOBS.jobs["cancel"] = job("cancel", "cancelled", -15, None, 2)
        webapp.JOBS.jobs["fail"] = job("fail", "failed", 1, "boom", 1)
        webapp.JOBS.jobs["part"] = job("part!", "done", 4, "2 failed", 3)
    try:
        assert webapp.speed()["train_minutes"] == {"sd15": 30}
    finally:
        webapp.JOBS.jobs.clear()


def test_picks_become_training_sprites(client, env):
    src = env["output"] / "run_1"
    src.mkdir()
    a = make_sprite(src / "a.png")
    b = make_sprite(src / "b.png")
    assert (
        client.post("/api/picks/to-model", json={"new": {"id": "boss", "label": "Boss"}}).status_code == 400
    )  # none yet
    for path, name in ((a, "ship"), (b, "ship")):
        client.post("/api/picks", json={"path": str(path), "picked": True, "as": name})
    r = client.post(
        "/api/picks/to-model", json={"new": {"id": "boss", "label": "Boss ships"}, "group": "main", "unpick": True}
    )
    assert r.status_code == 200, r.text
    assert r.json()["model"] == "boss" and r.json()["saved"] == [
        "ship.png",
        "ship_2.png",
    ]  # one pick name twice: the second is numbered
    assert client.get("/api/picks").json() == {}
    d = client.get("/api/models/boss").json()
    assert sorted(s["name"] for s in d["sprites"]) == ["ship.png", "ship_2.png"] and d["sprites"][0]["group"] == "main"
    # a second round into the existing model never overwrites a sprite
    client.post("/api/picks", json={"path": str(a), "picked": True, "as": "ship"})
    r = client.post("/api/picks/to-model", json={"model": "boss", "kind": "nope"})
    assert r.status_code == 400
    r = client.post("/api/picks/to-model", json={"model": "boss"})
    assert r.json()["saved"] == ["ship_3.png"]


def test_training_speed_is_seconds_per_step_of_each_base_model(client, tmp_path):
    import app as webapp

    bar = "steps: 100%|##########| {n}/{n} [{el}<00:00, 1.00it/s, avr_loss=0.1]"
    assert webapp.train_seconds_per_step(bar.format(n=3648, el="1:46:00")) == 6360 / 3648
    assert (
        webapp.train_seconds_per_step(
            "steps:  50%|#####     | 10/20 [00:30<00:30, 1.0s/it]\r" + bar.format(n=20, el="00:40")
        )
        == 2.0
    )
    assert webapp.train_seconds_per_step("nothing here") is None

    def job(jid, base, steps, elapsed, created):
        log = tmp_path / f"{jid}.log"
        log.write_text(bar.format(n=steps, el=elapsed))
        return {
            "id": jid, "kind": "train", "status": "done", "returncode": 0, "error": None, "log": str(log),
            "created": created, "started": 1.0, "ended": 7000.0, "meta": {"model": base},
        }  # fmt: skip

    with webapp._lock:
        webapp.JOBS.jobs.clear()
        webapp.JOBS.jobs["a"] = job("a", "sd15", 3000, "1:40:00", 1.0)  # 2 s per step
        webapp.JOBS.jobs["b"] = job("b", "sd15", 6000, "3:20:00", 2.0)  # 2 s per step
        webapp.JOBS.jobs["c"] = job("c", "sdxl", 1000, "1:00:00", 3.0)  # 3.6 s per step
    try:
        assert webapp.speed()["train_sec_per_step"] == {"sd15": 2.0, "sdxl": 3.6}
    finally:
        webapp.JOBS.jobs.clear()


def test_a_leftover_update_marker_is_cleared_and_a_finished_studio_update_restarts(client, monkeypatch):
    import app as webapp

    marker = webapp.STATE_DIR / "update_pending"
    marker.mkdir(parents=True)
    (marker / "to").write_text("0.0.1-not-this-one")
    webapp.confirm_update_when_healthy(0.0)
    assert not marker.exists()  # (the running version is not the one the marker waits for)
    seen = []
    monkeypatch.setattr(webapp, "restart_self", lambda delay=3.0: seen.append(delay))
    webapp.follow_up({"kind": "update", "status": "done", "meta": {"target": "studio"}})
    webapp.follow_up({"kind": "update", "status": "failed", "meta": {"target": "studio"}})
    webapp.follow_up({"kind": "update", "status": "done", "meta": {"target": "comfyui"}})
    assert seen == [3.0]


def test_update_items_link_to_github_and_carry_release_notes(monkeypatch):
    import app as webapp

    assert webapp.github_slug("https://github.com/Psych0meter/sprite-studio.git") == "Psych0meter/sprite-studio"
    assert webapp.github_slug("git@github.com:comfyanonymous/ComfyUI.git") == "comfyanonymous/ComfyUI"
    assert webapp.github_slug("https://example.com/a/b.git") is None
    assert webapp.github_slug("/tmp/local/repo") is None

    class Resp:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self, n=-1):
            return b'{"body": "- **Updates**: new things"}'

    monkeypatch.setattr(webapp.urllib.request, "urlopen", lambda *a, **k: Resp())
    webapp._notes_cache.clear()
    out = webapp.release_links("https://github.com/o/r", "v1.2.0", True)
    assert out["repo_url"] == "https://github.com/o/r" and out["release_url"].endswith("/releases/tag/v1.2.0")
    assert out["notes"].startswith("- **Updates**")
    assert webapp.release_links("https://github.com/o/r", "v1.2.0", False)["repo_url"]  # no notes asked: none fetched
    assert webapp.release_links("/tmp/x", "v1.2.0", True) == {}


def test_status_lists_the_disks_the_app_works_on(client):
    disks = client.get("/api/status").json()["disks"]
    assert disks and all(d["total"] >= d["used"] > 0 and d["free"] >= 0 and d["what"] for d in disks)
    import app as webapp

    d = webapp.disk_info(Path("/nonexistent/deep/path"))  # (the nearest existing folder answers)
    assert d["disk"]["total"] > 0
    assert webapp.tree_size(Path("/nonexistent")) == 0


def test_the_catalog_reads_the_results_once_however_many_loras_there_are(client, env, monkeypatch):
    import app as webapp

    for i in range(5):
        (env["comfy"] / "models" / "loras" / f"extra{i}.safetensors").write_bytes(b"x")
    calls = []
    real = webapp._count_lora_results
    monkeypatch.setattr(webapp, "_count_lora_results", lambda root: calls.append(1) or real(root))
    webapp._lora_count_cache.update(at=0.0, root="", data={})
    assert client.get("/api/catalog").status_code == 200
    assert len(calls) == 0  # the catalog needs no counts at all
    client.get("/api/loras")
    client.get("/api/loras")
    assert len(calls) == 1  # and the LoRA page reuses the answer for a few seconds


def test_the_installed_release_date_is_read_from_the_changelog(tmp_path):
    import app as webapp

    (tmp_path / "CHANGELOG.md").write_text("## [Unreleased]\n\n## [0.3.4] - 2026-11-10\n\n## [0.3.3] - 2026-10-01\n")
    assert webapp.changelog_date(tmp_path, "0.3.4") == webapp._iso_time("2026-11-10T12:00:00+00:00") > 1e9
    assert webapp.changelog_date(tmp_path, "0.3.0") == 0.0  # not in the file
    assert webapp.changelog_date(tmp_path / "none", "0.3.4") == 0.0
    assert webapp._iso_time("2026-12-05T10:00:00Z") > 1e9 and webapp._iso_time("soon") == 0.0


def _job(kind, lane, status="running", title="a job"):
    return {"kind": kind, "lane": lane, "status": status, "title": title}


def test_an_update_waits_for_what_it_would_change_under():
    import app as webapp

    block = webapp.update_blockers
    assert block("comfyui", []) == [] and block("sd-scripts", []) == [] and block("studio", []) == []
    cpu_batch = _job("batch", "cpu", "queued", "Batch units")
    gpu_gen = _job("generate", "gpu", "running", "Generate red_1")
    train = _job("train", "gpu", "running", "Train units")
    dataset = _job("dataset", "cpu", "running", "Dataset units")
    assert "GPU" in block("comfyui", [gpu_gen])[0] and "GPU" in block("sd-scripts", [train])[0]
    assert any("renders through ComfyUI" in r for r in block("comfyui", [cpu_batch]))
    assert block("sd-scripts", [cpu_batch]) == []  # (a batch does not use the training scripts)
    assert any("training" in r for r in block("sd-scripts", [dataset]))
    assert block("comfyui", [dataset]) == []
    assert any("own queue" in r for r in block("comfyui", [], comfy_busy=2))  # (a render started in ComfyUI itself)
    assert block("sd-scripts", [], comfy_busy=2) == []
    assert any("restarts" in r for r in block("studio", [dataset]))  # (Sprite Studio waits for every job)
    assert any("restarts" in r for r in block("studio-rollback", [gpu_gen]))
    upd = _job("update", "cpu", "running", "Update ComfyUI")
    for target in ("comfyui", "sd-scripts", "studio"):
        assert any("another update" in r for r in block(target, [upd]))


def test_the_update_page_and_route_are_locked_while_a_job_runs(client, monkeypatch):
    import app as webapp

    monkeypatch.setattr(webapp, "comfy_queue_busy", lambda: 0)
    monkeypatch.setattr(webapp, "check_studio_update", lambda: {"name": "Sprite Studio", "ok": True, "studio": True})
    monkeypatch.setattr(webapp, "check_repo_update", lambda name, repo: {"name": name, "ok": True})
    with webapp._lock:
        webapp.JOBS.jobs["g"] = {**_job("generate", "gpu"), "id": "g", "created": 1.0}
    try:
        items = {i["name"]: i for i in client.get("/api/updates?force=1").json()["items"]}
        assert all(i["blocked"] for i in items.values())
        r = client.post("/api/updates/apply", json={"target": "comfyui"})
        assert r.status_code == 409 and "GPU" in r.json()["error"]
        assert client.post("/api/updates/apply", json={"target": "studio"}).status_code == 409
    finally:
        webapp.JOBS.jobs.clear()
    items = {i["name"]: i for i in client.get("/api/updates").json()["items"]}
    assert all(i["blocked"] == [] for i in items.values())  # (the locks follow the jobs, the check is reused)
    monkeypatch.setattr(webapp, "comfy_queue_busy", lambda: 3)
    assert client.post("/api/updates/apply", json={"target": "comfyui"}).status_code == 409
    assert "own queue" in client.post("/api/updates/apply", json={"target": "comfyui"}).json()["error"]


def test_no_job_starts_while_an_update_runs(client):
    import pytest
    from fastapi import HTTPException

    import app as webapp

    with webapp._lock:
        webapp.JOBS.jobs["u"] = {**_job("update", "cpu"), "id": "u", "created": 1.0}
    try:
        with pytest.raises(HTTPException) as e:
            webapp.JOBS.submit("generate", "Generate x", ["true"])
        assert e.value.status_code == 409 and "update is running" in e.value.detail
    finally:
        webapp.JOBS.jobs.clear()


def test_storage_reports_and_cleans_what_the_app_leaves_behind(client, env):
    import os
    import time

    out, comfy = env["output"], env["comfy"]
    (out / "run_1").mkdir()
    (out / "run_1" / "a.png").write_bytes(b"x" * 1000)
    old = out / ".bin" / f"{int((time.time() - 40 * 86400) * 1e9)}_old"
    new = out / ".bin" / f"{time.time_ns()}_new"
    for d in (old, new):
        d.mkdir(parents=True)
        (d / "f.png").write_bytes(b"y" * 500)
    (comfy / "input").mkdir()
    stale, fresh, other = (comfy / "input" / n for n in ("pxcomfy_aa_old.png", "pxcomfy_bb_new.png", "mine.png"))
    for f in (stale, fresh, other):
        f.write_bytes(b"z" * 100)
    os.utime(stale, (time.time() - 9 * 86400,) * 2)
    os.utime(other, (time.time() - 99 * 86400,) * 2)

    info = client.get("/api/storage").json()
    by = {c["id"]: c["bytes"] for c in info["categories"]}
    assert by["results"] == 1000 and by["bin"] == 1000 and by["comfy_input"] == 200
    assert info["retention"] == {"bin_days": 30, "temp_days": 7}

    r = client.post("/api/storage/clean", json={"what": "bin"}).json()
    assert r["freed"]["count"] == 1 and not old.exists() and new.exists()
    r = client.post("/api/storage/clean", json={"what": "comfy_input"}).json()
    assert not stale.exists() and fresh.exists() and other.exists()  # only the app's own temporary images
    r = client.post("/api/storage/clean", json={"what": "comfy_input", "all": True}).json()
    assert not fresh.exists() and other.exists()
    assert (out / "run_1" / "a.png").exists()  # results are never touched
    assert client.post("/api/storage/clean", json={"what": "results"}).status_code == 400


def test_storage_retention_zero_keeps_everything(tmp_path):
    import time

    import storage

    d = tmp_path / ".bin" / f"{int((time.time() - 400 * 86400) * 1e9)}_x"
    d.mkdir(parents=True)
    assert storage.purge_bin(tmp_path / ".bin", 0) == {"count": 0, "bytes": 0} and d.exists()


def test_transitions_preview_and_job(client, env):
    from conftest import make_sprite

    a = make_sprite(env["input"] / "a.png", 32, (200, 60, 60))
    b = make_sprite(env["input"] / "b.png", 40, (60, 60, 200))
    body = {"from": str(a), "to": str(b), "frames": 3, "loop": "pingpong"}
    r = client.post("/api/transitions/preview", json=body)
    assert r.status_code == 200
    d = r.json()
    assert len(d["frames"]) == 5 and d["frames"][0].startswith("data:image/png;base64,") and d["side"] % 8 == 0
    for bad in (
        {"frames": 0},
        {"frames": 65},
        {"mode": "x"},
        {"fps": 99},
        {"follow": 2},
        {"pieces": 1},
        {"pieces": 40},
        {"size": 12},
        {"from": ""},
    ):
        assert client.post("/api/transitions/preview", json={**body, **bad}).status_code == 400
    assert client.post("/api/transitions/preview", json={**body, "from": "/etc/passwd"}).status_code in (400, 403, 404)
    assert client.post("/api/transitions/preview", json={**body, "mode": "flow", "follow": 0.5}).status_code == 200
    assert (
        client.post(
            "/api/transitions/preview", json={**body, "mode": "parts", "pieces": 6, "symmetric": True}
        ).status_code
        == 200
    )
    j = client.post("/api/transitions", json={**body, "name": "walk"})
    assert j.status_code == 200, j.text
    job = j.json()
    assert job["kind"] == "transition" and job["lane"] == "cpu" and "Transition" in job["title"]
    assert client.post("/api/transitions", json={**body, "refine": {"model": "nope", "group": "x"}}).status_code in (
        400,
        404,
    )


def test_every_menu_entry_has_a_page_and_the_login_page_uses_the_shared_css():
    static = Path(__file__).resolve().parent.parent / "webapp" / "static"
    html = (static / "index.html").read_text()
    js = "".join(f.read_text() for f in sorted(static.glob("*.js")))
    for route in re.findall(r'data-route="([a-z]*)"', html):
        assert (f"routes.{route} =" in js) if route else 'routes[""]' in js, route
    assert "<style" not in (static / "login.html").read_text()
    for src in re.findall(r'<script src="([^"]+)"', html):
        assert (static / src).is_file(), src
    assert (
        html.rindex("main.js") > html.rindex("pages-system.js") > html.rindex("app.js")
    )  # (main.js starts the page last)
    for cls in re.findall(r'class: "(?:[^"]* )?((?:mt|mb)-\d)(?: [^"]*)?"', js):
        assert f".{cls} " in (static / "app.css").read_text(), cls


def test_a_transition_can_redraw_with_another_lora(client, env, monkeypatch):
    import app as webapp
    from conftest import make_sprite

    assert client.post("/api/models", json={"id": "units", "label": "Units"}).status_code == 200
    m = client.get("/api/models/units").json()["model"]
    loras = env["comfy"] / "models" / "loras"
    loras.mkdir(parents=True, exist_ok=True)
    (loras / f"{m['trigger']}.safetensors").write_bytes(b"x")
    (loras / "other_e4.safetensors").write_bytes(b"y")
    a = make_sprite(env["input"] / "a.png", 32, (200, 60, 60))
    b = make_sprite(env["input"] / "b.png", 32, (60, 60, 200))
    calls = []
    monkeypatch.setattr(webapp.JOBS, "submit", lambda *a, **kw: calls.append((a, kw)) or {"id": "j1"})
    refine = {"model": "units", "group": m["groups"][0]["id"], "kind": (m["kinds"] or [{"id": ""}])[0]["id"]}
    body = {"from": str(a), "to": str(b), "frames": 3}
    assert client.post("/api/transitions", json={**body, "refine": refine}).status_code == 200
    assert "PX_LORA" not in calls[-1][1]["env"]
    r = client.post(
        "/api/transitions", json={**body, "refine": {**refine, "lora": "other_e4.safetensors", "strength": 0.7}}
    )
    assert r.status_code == 200, r.text
    env_ = calls[-1][1]["env"]
    assert env_["PX_LORA"] == "other_e4.safetensors" and env_["PX_LORA_STRENGTH"] == "0.7"
    assert calls[-1][1]["lane"] == "gpu"
    assert (
        client.post("/api/transitions", json={**body, "refine": {**refine, "lora": "missing.safetensors"}}).status_code
        == 400
    )


def test_a_result_with_an_animation_points_to_its_gif(client, env):
    d = env["output"] / "move_1"
    d.mkdir(parents=True)
    (d / "job.txt").write_text("kind=transition name=move\n")
    (d / "transition.gif").write_bytes(b"GIF89a")
    assert client.get("/api/results/detail", params={"path": str(d)}).json()["animation"] == str(d / "transition.gif")
    plain = env["output"] / "plain_1"
    plain.mkdir()
    assert client.get("/api/results/detail", params={"path": str(plain)}).json()["animation"] == ""


def test_the_transition_preview_downloads_as_a_zip(client, env):
    import io
    import json as _json
    import zipfile

    from conftest import make_sprite

    a = make_sprite(env["input"] / "a.png", 32, (200, 60, 60))
    b = make_sprite(env["input"] / "b.png", 32, (60, 60, 200))
    body = {"from": str(a), "to": str(b), "frames": 3, "name": "walk"}
    r = client.get("/api/transitions/preview.zip", params={"q": _json.dumps(body)})
    assert r.status_code == 200 and r.headers["content-type"] == "application/zip"
    assert "walk_preview.zip" in r.headers["content-disposition"]
    names = set(zipfile.ZipFile(io.BytesIO(r.content)).namelist())
    assert {f"walk_s{i:02d}.png" for i in range(5)} <= names
    assert {"transition.png", "transition.json", "transition.gif"} <= names
    assert client.get("/api/transitions/preview.zip", params={"q": "nope"}).status_code == 400
    assert (
        client.get("/api/transitions/preview.zip", params={"q": _json.dumps({**body, "frames": 0})}).status_code == 400
    )
