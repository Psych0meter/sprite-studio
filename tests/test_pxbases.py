"""The base model registry (scripts/pxbases.py) and its routes."""

import json

import pytest

import pxbases


def fake_checkpoint(path, arch="sd15", extra=0):
    """A .safetensors file with only a header: enough for the architecture to be read."""
    keys = {
        "sd15": ["cond_stage_model.transformer.text_model.embeddings.token_embedding.weight"],
        "sdxl": ["conditioner.embedders.1.model.transformer.resblocks.0.weight"],
        "sd2": ["cond_stage_model.model.transformer.resblocks.0.weight"],
        "flux": ["double_blocks.0.img_attn.proj.weight"],
    }[arch]
    header = json.dumps({k: {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]} for k in keys}).encode()
    path.write_bytes(len(header).to_bytes(8, "little") + header + b"\0" * (2 + extra))
    return path


@pytest.fixture
def home(tmp_path, monkeypatch):
    h, c = tmp_path / "lora", tmp_path / "comfy"
    (c / "models" / "checkpoints").mkdir(parents=True)
    h.mkdir()
    monkeypatch.setenv("PX_LORA_HOME", str(h))
    monkeypatch.setenv("COMFY", str(c))
    return h, c / "models" / "checkpoints"


def test_the_two_built_in_bases_keep_their_names_and_suffixes(home):
    b = pxbases.bases(str(home[0]))
    assert list(b) == ["sd15", "sdxl"]
    assert (b["sd15"]["suffix"], b["sd15"]["res"], b["sd15"]["epochs"]) == ("", 512, 12)
    assert (b["sdxl"]["suffix"], b["sdxl"]["res"], b["sdxl"]["epochs"], b["sdxl"]["dim"]) == ("_xl", 1024, 8, 16)


def test_architecture_is_read_from_the_header(tmp_path):
    for arch, want in (("sd15", "sd15"), ("sdxl", "sdxl"), ("sd2", None), ("flux", None)):
        assert pxbases.sniff_arch(fake_checkpoint(tmp_path / f"{arch}.safetensors", arch)) == want
    (tmp_path / "junk.safetensors").write_bytes(b"not a checkpoint")
    assert pxbases.sniff_arch(tmp_path / "junk.safetensors") is None


def test_register_scan_and_name_rules(home):
    h, ck = home
    fake_checkpoint(ck / "Dream Shaper.safetensors", "sd15")
    fake_checkpoint(ck / "other_xl.safetensors", "sdxl")
    fake_checkpoint(ck / "weird.safetensors", "flux")
    found = {f["file"]: f["arch"] for f in pxbases.scan(str(h), str(ck))}
    assert found == {"Dream Shaper.safetensors": "sd15", "other_xl.safetensors": "sdxl", "weird.safetensors": None}
    b = pxbases.register(file="Dream Shaper.safetensors", label="Dream Shaper", home=str(h), ckpt_dir=str(ck))
    assert (b["id"], b["arch"], b["suffix"], b["res"]) == ("dreamshaper", "sd15", "_dreamshaper", 512)
    assert "dreamshaper" in pxbases.bases(str(h))
    assert [f["file"] for f in pxbases.scan(str(h), str(ck))] == ["other_xl.safetensors", "weird.safetensors"]
    for kw, msg in (
        ({"file": "weird.safetensors"}, "not an SD 1.5 or SDXL"),
        ({"file": "other_xl.safetensors", "arch": "sd15"}, "looks like SDXL"),
        ({"file": "other_xl.safetensors", "base_id": "xl"}, "reserved"),
        ({"file": "other_xl.safetensors", "base_id": "sdxl"}, "reserved"),
        ({"file": "other_xl.safetensors", "base_id": "Bad Id"}, "id:"),
        ({"file": "missing.safetensors"}, "not in ComfyUI"),
        ({"file": "../x.safetensors"}, "plain name"),
        ({"file": "n.safetensors", "url": "http://x.org/n.safetensors", "arch": "sd15"}, "https"),
        ({"file": "n.safetensors", "url": "https://127.0.0.1/n.safetensors", "arch": "sd15"}, "public"),
        ({"file": "n.safetensors", "url": "https://x.org/n.safetensors", "arch": "sd3"}, "arch"),
    ):
        with pytest.raises(ValueError, match=msg):
            pxbases.register(home=str(h), ckpt_dir=str(ck), **kw)


def test_a_lora_name_tells_its_base(home):
    h, ck = home
    fake_checkpoint(ck / "dream.safetensors", "sd15")
    pxbases.register(file="dream.safetensors", base_id="dream", home=str(h), ckpt_dir=str(ck))
    for name, want in (
        ("unit.safetensors", "sd15"),
        ("unit_e8.safetensors", "sd15"),
        ("unit_xl.safetensors", "sdxl"),
        ("unit_e8_xl.safetensors", "sdxl"),
        ("unit_xl_1733000000.safetensors", "sdxl"),  # an archived one
        ("unit_dream.safetensors", "dream"),
        ("unit_e4_dream.safetensors", "dream"),
        ("unit_dreamy.safetensors", "sd15"),  # a whole word only
    ):
        assert pxbases.lora_base(name, str(h))["id"] == want, name


def test_removing_a_base_is_refused_while_a_lora_uses_it(home, tmp_path):
    h, ck = home
    loras = tmp_path / "loras"
    loras.mkdir()
    f = fake_checkpoint(ck / "dream.safetensors", "sd15")
    pxbases.register(file="dream.safetensors", base_id="dream", home=str(h), ckpt_dir=str(ck))
    (loras / "unit_dream.safetensors").write_bytes(b"x")
    with pytest.raises(ValueError, match="LoRA file"):
        pxbases.unregister("dream", True, str(loras), str(h), str(ck))
    (loras / "unit_dream.safetensors").unlink()
    with pytest.raises(ValueError, match="built in"):
        pxbases.unregister("sdxl", False, str(loras), str(h), str(ck))
    size = f.stat().st_size
    assert pxbases.unregister("dream", True, str(loras), str(h), str(ck))["freed"] == size
    assert not f.exists() and "dream" not in pxbases.bases(str(h))


def test_env_for_shell_scripts(home, capsys):
    assert pxbases.main(["env", "sdxl"]) == 0
    out = dict(line.split("=", 1) for line in capsys.readouterr().out.splitlines())
    assert out["BASE_SUFFIX"] == "_xl" and out["BASE_RES"] == "1024" and out["BASE_ARCH"] == "sdxl"
    assert out["BASE_PATH"].endswith("sd_xl_base_1.0.safetensors")
    assert pxbases.main(["env", "nope"]) == 2
    assert pxbases.main(["for-lora", "unit_xl.safetensors"]) == 0
    assert capsys.readouterr().out.split() == ["sd_xl_base_1.0.safetensors", "1024"]


def test_bases_routes(client, env):
    ck = env["comfy"] / "models" / "checkpoints"
    ck.mkdir(parents=True)
    fake_checkpoint(ck / "dream.safetensors", "sd15")
    d = client.get("/api/bases").json()
    assert [b["id"] for b in d["bases"]] == ["sd15", "sdxl"] and not any(b["installed"] for b in d["bases"])
    assert d["found"][0]["file"] == "dream.safetensors" and d["found"][0]["arch"] == "sd15"
    r = client.post("/api/bases/add", json={"file": "dream.safetensors", "label": "Dream"})
    assert r.status_code == 200, r.text
    d = client.get("/api/bases").json()
    b = next(b for b in d["bases"] if b["id"] == "dream")
    assert b["installed"] and b["suffix"] == "_dream" and d["found"] == []
    assert client.post("/api/bases/add", json={"file": "dream.safetensors"}).status_code == 400
    # a trained LoRA keeps its base from being removed
    (env["comfy"] / "models" / "loras" / "pxunit_dream.safetensors").write_bytes(b"x")
    r = client.post("/api/bases/dream/remove", json={"delete_file": True})
    assert r.status_code == 400 and "LoRA" in r.json()["error"]
    (env["comfy"] / "models" / "loras" / "pxunit_dream.safetensors").unlink()
    assert client.post("/api/bases/dream/remove", json={"delete_file": True}).status_code == 200
    assert not (ck / "dream.safetensors").exists()


def test_training_with_a_base_that_is_not_downloaded_is_refused(client, env):
    client.post("/api/models", json={"id": "units", "label": "Units", "trigger": "pxunit"})
    ck = env["comfy"] / "models" / "checkpoints"
    ck.mkdir(parents=True)
    fake_checkpoint(ck / "dream.safetensors", "sd15")
    client.post("/api/bases/add", json={"file": "dream.safetensors", "id": "dream"})
    info = client.get("/api/train/units?model=dream").json()
    assert info["model"] == "dream" and info["name"] == "pxunit_dream" and info["base_ready"] is True
    assert info["data_dir"].endswith("dataset_dream")
    assert client.get("/api/train/units?model=nope").json()["model"] == "sd15"


def test_a_hugging_face_page_address_becomes_the_file_address():
    page = "https://huggingface.co/someone/repo/blob/main/model.safetensors"
    assert pxbases.normalise_url(page) == "https://huggingface.co/someone/repo/resolve/main/model.safetensors"
    other = "https://example.org/blob/model.safetensors"
    assert pxbases.normalise_url(other) == other


def _serve(monkeypatch, body, seen):
    import io

    class Reply(io.BytesIO):
        status = 200
        headers = {"Content-Length": str(len(body))}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(
        pxbases.urllib.request, "urlopen", lambda req, timeout=0: seen.append(req.full_url) or Reply(body)
    )


def _row(home, url):
    return pxbases.register(file="x.safetensors", arch="sd15", base_id="xbase", label="X", url=url)


def test_a_download_that_is_not_a_checkpoint_says_what_it_is(home, monkeypatch, tmp_path):
    seen = []
    row = _row(home, "https://huggingface.co/a/b/blob/main/x.safetensors")
    assert "/resolve/" in row["url"]  # (stored as the file address)
    page = b"<!doctype html><html>a web page</html>"
    _serve(monkeypatch, page, seen)
    with pytest.raises(SystemExit) as e:
        pxbases.fetch(row, ckpt_dir=str(tmp_path / "ck"))
    assert "web page" in str(e.value) and not (tmp_path / "ck" / "x.safetensors.part").exists()
    header = json.dumps({"lora_unet_a.lora_down.weight": {"dtype": "F16", "shape": [1], "data_offsets": [0, 2]}})
    lora = len(header).to_bytes(8, "little") + header.encode() + b"\0\0" + b"\0" * (1 << 20)
    _serve(monkeypatch, lora, seen)
    with pytest.raises(SystemExit) as e:
        pxbases.fetch(row, ckpt_dir=str(tmp_path / "ck"))
    assert "is a LoRA" in str(e.value) and not (tmp_path / "ck" / "x.safetensors").exists()
