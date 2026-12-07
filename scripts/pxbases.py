#!/usr/bin/env python3
"""pxbases.py: the base models (checkpoints) LoRAs are trained on and rendered with.

  pxbases.py list [--json]              the registry, with what is installed in ComfyUI
  pxbases.py env <id>                   shell variables for a base (BASE_ID, BASE_FILE, ...): eval "$(pxbases.py env sdxl)"
  pxbases.py for-lora <file>            "<checkpoint file> <render size>" for a LoRA file name (its suffix tells the base)
  pxbases.py scan                       checkpoints in ComfyUI that are not in the registry, with the architecture found
  pxbases.py add <file> [--id ID] [--label TEXT] [--arch sd15|sdxl]     register a checkpoint already in ComfyUI
  pxbases.py add --url URL --file NAME --arch sd15|sdxl [--id ID] [--label TEXT] [--sha256 HEX]   register one to download
  pxbases.py fetch <id>                 download a registered base into ComfyUI's models/checkpoints (resumable)
  pxbases.py remove <id> [--delete-file]   unregister a base (and erase its file); refused while a LoRA uses it

Two bases are built in (`sd15`, `sdxl`); the others live in `$PX_LORA_HOME/.bases.json`. A base has an
*architecture* (`sd15` or `sdxl`): it decides the render size, the training script and the defaults. Its *suffix*
(`""` for SD 1.5, `_xl` for SDXL, `_<id>` for the others) ends the names of its LoRA files and training folders
(`<trigger>_<id>.safetensors`, `dataset_<id>/`, `output_<id>/`), so each base keeps its own.

Only the Python standard library is used.
"""

import argparse
import hashlib
import ipaddress
import json
import os
import re
import shutil
import sys
import urllib.parse
import urllib.request

ARCHS = {
    "sd15": {"res": 512, "epochs": 12, "dim": 32, "label": "SD 1.5"},
    "sdxl": {"res": 1024, "epochs": 8, "dim": 16, "label": "SDXL"},
}
BUILTIN = {
    "sd15": {
        "id": "sd15",
        "label": "SD 1.5",
        "arch": "sd15",
        "file": "v1-5-pruned-emaonly.safetensors",
        "url": "https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5/resolve/main/v1-5-pruned-emaonly.safetensors",
        "size": 4_300_000_000,
        "suffix": "",
        "builtin": True,
    },
    "sdxl": {
        "id": "sdxl",
        "label": "SDXL",
        "arch": "sdxl",
        "file": "sd_xl_base_1.0.safetensors",
        "url": "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors",
        "size": 6_900_000_000,
        "suffix": "_xl",
        "builtin": True,
    },
}
ID_RE = re.compile(r"[a-z0-9]{2,16}")
FILE_RE = re.compile(r"[\w][\w .+-]{0,120}\.safetensors")
RESERVED_IDS = {"xl", "sd", "none", "final", "all"}  # would clash with a LoRA suffix or a word the app uses


def lora_home():
    return os.environ.get("PX_LORA_HOME") or os.path.expanduser("~/lora")


def comfy_ckpt_dir():
    return os.path.join(os.environ.get("COMFY") or os.path.expanduser("~/ComfyUI"), "models", "checkpoints")


def registry_path(home=None):
    return os.path.join(home or lora_home(), ".bases.json")


def _custom(home=None):
    try:
        with open(registry_path(home)) as fh:
            rows = json.load(fh).get("bases", [])
    except (OSError, ValueError, AttributeError):
        return []
    return [r for r in rows if isinstance(r, dict) and ID_RE.fullmatch(str(r.get("id", ""))) and r.get("arch") in ARCHS]


def _complete(b):
    """A registry row with everything derived from its architecture (res, epochs, dim) and its suffix."""
    b = dict(b)
    a = ARCHS[b["arch"]]
    b.setdefault("label", b["id"])
    b.setdefault("suffix", "" if b["id"] == "sd15" else "_" + b["id"])
    b.setdefault("builtin", False)
    b.update(res=a["res"], epochs=a["epochs"], dim=a["dim"])
    return b


def bases(home=None):
    """{id: base}: the built-in ones, then the registered ones (a registered id never replaces a built-in one)."""
    out = {k: _complete(v) for k, v in BUILTIN.items()}
    for r in _custom(home):
        if r["id"] not in out:
            out[r["id"]] = _complete(r)
    return out


def get(base_id, home=None):
    return bases(home).get(base_id)


def lora_base(name, home=None):
    """The base a LoRA file belongs to: the longest registered suffix that is a whole `_word` of its name (so
    `unit_xl`, `unit_e8_xl` and an archived `unit_xl_1733000000` are all SDXL), else SD 1.5."""
    stem = os.path.basename(name)
    if stem.endswith(".safetensors"):
        stem = stem[: -len(".safetensors")]
    found = [b for b in bases(home).values() if b["suffix"] and (b["suffix"] + "_") in (stem + "_")]
    return max(found, key=lambda b: len(b["suffix"])) if found else bases(home)["sd15"]


def installed(base, ckpt_dir=None):
    """The base's checkpoint is in ComfyUI and whole (a download in progress is a `.part` file; a file much
    smaller than the base's known size is a broken one)."""
    f = os.path.join(ckpt_dir or comfy_ckpt_dir(), base["file"])
    try:
        size = os.path.getsize(f)
    except OSError:
        return False
    return size > 0 and size >= 0.9 * (base.get("size") or 0)


def sniff_arch(path):
    """The architecture of a .safetensors checkpoint, read from its header only: 'sd15', 'sdxl', or None (an
    architecture this tool cannot train or render: SD 2, SD 3, Flux...)."""
    try:
        with open(path, "rb") as fh:
            n = int.from_bytes(fh.read(8), "little")
            if not 2 <= n <= 100_000_000:
                return None
            keys = json.loads(fh.read(n)).keys()
    except (OSError, ValueError):
        return None
    ks = list(keys)
    if any(k.startswith("conditioner.embedders.1") for k in ks):
        return "sdxl"
    if any(k.startswith("cond_stage_model.transformer.text_model") for k in ks):
        if any(k.startswith("cond_stage_model.model.") for k in ks):
            return None
        return "sd15"
    return None


def normalise_url(url):
    """A Hugging Face page address (.../blob/...) becomes the file's own address (.../resolve/...): the first is a
    web page, only the second is the file. Other addresses are returned as they are."""
    u = urllib.parse.urlparse(url or "")
    if u.hostname in ("huggingface.co", "www.huggingface.co") and re.match(r"^/[^/]+/[^/]+/blob/", u.path):
        return urllib.parse.urlunparse(u._replace(path=u.path.replace("/blob/", "/resolve/", 1)))
    return url


def not_a_checkpoint(path, label):
    """A sentence saying what a downloaded file that is not the expected checkpoint is, so the user knows what to do."""
    head, keys = b"", []
    try:
        with open(path, "rb") as fh:
            head = fh.read(8)
            n = int.from_bytes(head, "little")
            keys = list(json.loads(fh.read(n)).keys()) if 2 <= n <= 100_000_000 else []
    except (OSError, ValueError):
        pass
    if head.lstrip()[:1] == b"<" or (not keys and os.path.getsize(path) < 1 << 20):
        return (
            "the address gave a web page, not the file. Use the file's own download address "
            "(on Hugging Face: the Download link, which contains /resolve/, not /blob/)"
        )
    if any(k.startswith(("lora_unet", "lora_te", "lora_down", "transformer.")) or ".lora_" in k for k in keys[:200]):
        return "it is a LoRA, not a checkpoint: put it in ComfyUI's models/loras and pick it on the Generate page"
    return f"it is not a {label} checkpoint"


def scan(home=None, ckpt_dir=None):
    """Checkpoints in ComfyUI that are not registered: [{file, bytes, arch}] (arch None when not supported)."""
    d = ckpt_dir or comfy_ckpt_dir()
    known = {b["file"] for b in bases(home).values()}
    out = []
    if os.path.isdir(d):
        for n in sorted(os.listdir(d)):
            p = os.path.join(d, n)
            if n.endswith(".safetensors") and n not in known and os.path.isfile(p):
                out.append({"file": n, "bytes": os.path.getsize(p), "arch": sniff_arch(p)})
    return out


def _slug(text):
    s = re.sub(r"[^a-z0-9]+", "", text.lower())
    return s[:16]


def register(
    file=None, arch=None, base_id=None, label=None, url=None, sha256=None, size=None, home=None, ckpt_dir=None
):
    """Adds a base to the registry and returns it. Raises ValueError with a sentence the page can show."""
    if not file or not FILE_RE.fullmatch(file) or "/" in file:
        raise ValueError("the file name must be a plain name ending in .safetensors")
    d = ckpt_dir or comfy_ckpt_dir()
    path = os.path.join(d, file)
    if not url:
        if not os.path.isfile(path):
            raise ValueError(f"{file} is not in ComfyUI's models/checkpoints")
        found = sniff_arch(path)
        if found is None:
            raise ValueError(
                f"{file} is not an SD 1.5 or SDXL checkpoint: other architectures cannot be trained or rendered here"
            )
        if arch and arch != found:
            raise ValueError(f"{file} looks like {ARCHS[found]['label']}, not {ARCHS[arch]['label']}")
        arch = found
    if arch not in ARCHS:
        raise ValueError("arch: sd15 or sdxl")
    if url:
        url = normalise_url(url)
        host = urllib.parse.urlparse(url).hostname or ""
        if not url.startswith("https://") or not host:
            raise ValueError("the address must start with https://")
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            ip = None
        if host == "localhost" or host.endswith(".local") or (ip and not ip.is_global):
            raise ValueError("the address must be a public one, not this machine or a private network")
    if sha256 and not re.fullmatch(r"[0-9a-fA-F]{64}", sha256):
        raise ValueError("sha256: 64 hexadecimal characters")
    base_id = base_id or _slug(label or os.path.splitext(file)[0])
    if not ID_RE.fullmatch(base_id or ""):
        raise ValueError("id: 2 to 16 lowercase letters or digits")
    if base_id in RESERVED_IDS or base_id in BUILTIN:
        raise ValueError(f"{base_id} is a reserved name")
    cur = bases(home)
    if base_id in cur:
        raise ValueError(f"a base named {base_id} already exists")
    if any(b["file"] == file for b in cur.values()):
        raise ValueError(f"{file} is already registered")
    row = {"id": base_id, "label": (label or base_id).strip()[:60], "arch": arch, "file": file}
    if url:
        row["url"] = url
    if sha256:
        row["sha256"] = sha256.lower()
    if size:
        row["size"] = int(size)
    elif os.path.isfile(path):
        row["size"] = os.path.getsize(path)
    rows = _custom(home) + [row]
    _write(rows, home)
    return _complete(row)


def _write(rows, home=None):
    p = registry_path(home)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"bases": rows}, fh, indent=1)
    os.replace(tmp, p)


def users(base, loras_dir):
    """LoRA files in ComfyUI that belong to the base."""
    if not loras_dir or not os.path.isdir(loras_dir):
        return []
    return sorted(n for n in os.listdir(loras_dir) if n.endswith(".safetensors") and lora_base(n)["id"] == base["id"])


def unregister(base_id, delete_file=False, loras_dir=None, home=None, ckpt_dir=None):
    """Removes a base from the registry (and its checkpoint when asked). Refused while a LoRA file belongs to it.
    The built-in bases can be unregistered only by erasing their file: they are always listed."""
    b = get(base_id, home)
    if not b:
        raise ValueError(f"no base named {base_id}")
    used = users(b, loras_dir)
    if used:
        raise ValueError(
            f"{len(used)} LoRA file(s) were made with it ({', '.join(used[:3])}): delete or move them first"
        )
    if b["builtin"] and not delete_file:
        raise ValueError(f"{b['label']} is built in; only its file can be erased")
    if not b["builtin"]:
        _write([r for r in _custom(home) if r["id"] != base_id], home)
    freed = 0
    if delete_file:
        p = os.path.join(ckpt_dir or comfy_ckpt_dir(), b["file"])
        if os.path.isfile(p):
            freed = os.path.getsize(p)
            os.remove(p)
    return {"id": base_id, "freed": freed}


def fetch(base, ckpt_dir=None, out=sys.stdout):
    """Downloads the base's checkpoint (https only, resumable, checked against its sha256 when known). The file
    appears under its name only when whole."""
    d = ckpt_dir or comfy_ckpt_dir()
    os.makedirs(d, exist_ok=True)
    dst = os.path.join(d, base["file"])
    if os.path.isfile(dst) and installed(base, d):
        print(f"{base['label']} is already in {dst}", file=out)
        return dst
    url = normalise_url(base.get("url"))
    if not url:
        raise SystemExit(f"error: {base['label']} has no download address: put {base['file']} in {d}")
    part = dst + ".part"
    have = os.path.getsize(part) if os.path.isfile(part) else 0
    req = urllib.request.Request(url, headers={"Range": f"bytes={have}-"} if have else {})
    print(f"downloading {base['label']} ({base['file']}) into {d}", file=out, flush=True)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            total = have + int(r.headers.get("Content-Length") or 0)
            if have and r.status != 206:
                have = 0  # the server sent the whole file again
            with open(part, "ab" if have else "wb") as fh:
                last = -1
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    fh.write(chunk)
                    have += len(chunk)
                    pct = int(have * 100 / total) if total else 0
                    if pct != last and pct % 2 == 0:
                        print(f"   {pct}%  {have >> 20} MB", file=out, flush=True)
                        last = pct
    except OSError as e:
        raise SystemExit(f"error: the download failed ({e}); run it again to resume") from None
    if base.get("sha256"):
        h = hashlib.sha256()
        with open(part, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                h.update(chunk)
        if h.hexdigest() != base["sha256"].lower():
            os.remove(part)
            raise SystemExit("error: the downloaded file does not match its sha256: it was erased")
    if not base.get("builtin") and sniff_arch(part) != base["arch"]:
        why = not_a_checkpoint(part, ARCHS[base["arch"]]["label"])
        os.remove(part)
        raise SystemExit(f"error: the downloaded file is not usable ({why}): it was erased")
    shutil.move(part, dst)
    print(f"done: {dst}", file=out)
    return dst


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("list")
    p.add_argument("--json", action="store_true")
    sub.add_parser("env").add_argument("id")
    sub.add_parser("for-lora").add_argument("file")
    sub.add_parser("scan")
    p = sub.add_parser("add")
    p.add_argument("file", nargs="?")
    p.add_argument("--file", dest="file2")
    p.add_argument("--id")
    p.add_argument("--label")
    p.add_argument("--arch", choices=sorted(ARCHS))
    p.add_argument("--url")
    p.add_argument("--sha256")
    sub.add_parser("fetch").add_argument("id")
    p = sub.add_parser("remove")
    p.add_argument("id")
    p.add_argument("--delete-file", action="store_true")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "list":
            rows = [dict(b, installed=installed(b)) for b in bases().values()]
            if a.json:
                print(json.dumps(rows, indent=1))
            else:
                for b in rows:
                    print(
                        f"{b['id']:<14} {b['arch']:<5} {'yes' if b['installed'] else 'no ':<4} {b['file']}  {b['label']}"
                    )
        elif a.cmd == "env":
            b = get(a.id)
            if not b:
                print(f"unknown base: {a.id} ({', '.join(bases())})", file=sys.stderr)
                return 2
            for k, v in (
                ("BASE_ID", b["id"]),
                ("BASE_ARCH", b["arch"]),
                ("BASE_FILE", b["file"]),
                ("BASE_PATH", os.path.join(comfy_ckpt_dir(), b["file"])),
                ("BASE_SUFFIX", b["suffix"]),
                ("BASE_RES", b["res"]),
                ("BASE_EPOCHS", b["epochs"]),
                ("BASE_DIM", b["dim"]),
                ("BASE_LABEL", b["label"]),
            ):
                print(f"{k}={shlex_quote(str(v))}")
        elif a.cmd == "for-lora":
            b = lora_base(a.file)
            print(b["file"], b["res"])
        elif a.cmd == "scan":
            print(json.dumps(scan(), indent=1))
        elif a.cmd == "add":
            print(json.dumps(register(a.file or a.file2, a.arch, a.id, a.label, a.url, a.sha256), indent=1))
        elif a.cmd == "fetch":
            b = get(a.id)
            if not b:
                print(f"unknown base: {a.id}", file=sys.stderr)
                return 2
            fetch(b)
        elif a.cmd == "remove":
            print(json.dumps(unregister(a.id, a.delete_file, os.path.join(os.path.dirname(comfy_ckpt_dir()), "loras"))))
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


def shlex_quote(s):
    return "'" + s.replace("'", "'\"'\"'") + "'" if re.search(r"[^\w@%+=:,./-]", s) else s


if __name__ == "__main__":
    sys.exit(main())
