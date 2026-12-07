"""Disk use of the app's folders, and the clean-ups that give space back.

Pure functions on folders (no FastAPI, no settings): `app.py` passes the paths in. Nothing here deletes a
result, a model, a LoRA or a base model: only what the app itself leaves behind (the bin, sketches sent for a
generation, images copied into ComfyUI's input folder, old job logs).
"""

from __future__ import annotations

import contextlib
import time
from pathlib import Path
from typing import Any

DAY = 86400
RESERVED = ("uploads", "picked", "recoloured")  # the top folders of the results folder that are not results
COMFY_TEMP = "pxcomfy_"  # what pxcomfy.py puts in ComfyUI's input folder


def tree_size(path: Path) -> int:
    """Bytes under a folder or in a file (0 when it is missing); links and vanishing files are skipped."""
    p = Path(path)
    total = 0
    try:
        if p.is_symlink():
            return 0
        if p.is_file():
            return p.stat().st_size
        if not p.is_dir():
            return 0
    except OSError:
        return 0
    stack = [p]
    while stack:
        d = stack.pop()
        try:
            entries = list(d.iterdir())
        except OSError:
            continue
        for e in entries:
            with contextlib.suppress(OSError):
                if e.is_symlink():
                    continue
                if e.is_dir():
                    stack.append(e)
                elif e.is_file():
                    total += e.stat().st_size
    return total


def newest_mtime(path: Path) -> float:
    """The latest change in a file or folder (the folder itself and its direct children)."""
    p = Path(path)
    try:
        t = p.stat().st_mtime
    except OSError:
        return 0.0
    if p.is_dir():
        for e in p.iterdir():
            with contextlib.suppress(OSError):
                t = max(t, e.stat().st_mtime)
    return t


def bin_deleted_at(d: Path) -> float:
    """When a bin entry was deleted: its name starts with the time in nanoseconds, else its change time."""
    stamp = d.name.split("_", 1)[0]
    if stamp.isdigit():
        return int(stamp) / 1e9
    with contextlib.suppress(OSError):
        return d.stat().st_mtime
    return time.time()


def _remove(p: Path) -> int:
    """Erases a file or a folder; returns the bytes freed."""
    import shutil

    size = tree_size(p)
    with contextlib.suppress(OSError):
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p)
        else:
            p.unlink()
        return size
    return 0


def purge_bin(bin_dir: Path, days: int, now: float | None = None) -> dict[str, int]:
    """Erases the bin entries deleted more than `days` days ago (0: keeps everything)."""
    now = time.time() if now is None else now
    out = {"count": 0, "bytes": 0}
    if days <= 0 or not Path(bin_dir).is_dir():
        return out
    for d in Path(bin_dir).iterdir():
        if d.is_dir() and now - bin_deleted_at(d) > days * DAY:
            freed = _remove(d)
            out["count"] += 1
            out["bytes"] += freed
    return out


def purge_old_files(folder: Path, days: int, prefix: str = "", now: float | None = None) -> dict[str, int]:
    """Erases the files of `folder` (and of its sub-folders) not changed for `days` days, whose name starts with
    `prefix`. Empty sub-folders go too. 0 days keeps everything."""
    now = time.time() if now is None else now
    out = {"count": 0, "bytes": 0}
    root = Path(folder)
    if days <= 0 or not root.is_dir():
        return out
    for f in sorted(root.rglob("*"), key=lambda x: len(x.parts), reverse=True):
        with contextlib.suppress(OSError):
            if f.is_symlink():
                continue
            if f.is_file() and f.name.startswith(prefix) and now - f.stat().st_mtime > days * DAY:
                out["bytes"] += f.stat().st_size
                f.unlink()
                out["count"] += 1
            elif f.is_dir() and not any(f.iterdir()) and f != root:
                f.rmdir()
    return out


def purge_comfy_input(comfy_dir: Path, days: int, now: float | None = None) -> dict[str, int]:
    """The images pxcomfy.py copied into ComfyUI's input folder and left there."""
    return purge_old_files(Path(comfy_dir) / "input", days, COMFY_TEMP, now)


def purge_uploads(output: Path, days: int, now: float | None = None) -> dict[str, int]:
    """Sketches and masks sent for a generation (`uploads/<user>/`) older than `days` days."""
    return purge_old_files(Path(output) / "uploads", days, "", now)


def purge_logs(state_dir: Path, days: int, now: float | None = None) -> dict[str, int]:
    """Job logs (`logs/*.log`) older than `days` days."""
    return purge_old_files(Path(state_dir) / "logs", days, "", now)


def _model_dirs(lora_home: Path) -> list[Path]:
    home = Path(lora_home)
    if not home.is_dir():
        return []
    return sorted(
        d for d in home.iterdir() if d.is_dir() and not d.name.startswith(".") and (d / "model.json").is_file()
    )


def usage(output: Path, lora_home: Path, comfy_dir: Path, state_dir: Path) -> dict[str, Any]:
    """Bytes per kind of file: what each is, where it is, and whether the app can clean it (`clean`)."""
    out, home, comfy, state = Path(output), Path(lora_home), Path(comfy_dir), Path(state_dir)
    results = 0
    if out.is_dir():
        for d in out.iterdir():
            if d.is_dir() and d.name not in RESERVED and not d.name.startswith("."):
                results += tree_size(d)
    models = []
    for d in _model_dirs(home):
        ckpt = sum(tree_size(x) for x in d.iterdir() if x.is_dir() and x.name.startswith("output"))
        sets = sum(tree_size(x) for x in d.iterdir() if x.is_dir() and x.name.startswith("dataset"))
        total = tree_size(d)
        models.append(
            {"id": d.name, "bytes": total, "checkpoints": ckpt, "datasets": sets, "sprites": tree_size(d / "sprites")}
        )
    models.sort(key=lambda m: -m["bytes"])
    ckpts = comfy / "models" / "checkpoints"
    bases = []
    if ckpts.is_dir():
        bases = [{"name": f.name, "bytes": f.stat().st_size} for f in sorted(ckpts.iterdir()) if f.is_file()]
    temp_files = (
        [f for f in (comfy / "input").glob(COMFY_TEMP + "*") if f.is_file()] if (comfy / "input").is_dir() else []
    )
    cats = [
        {"id": "results", "label": "Results", "bytes": results, "path": str(out), "clean": None},
        {
            "id": "gallery",
            "label": "Gallery",
            "bytes": tree_size(out / ".gallery"),
            "path": str(out / ".gallery"),
            "clean": None,
        },
        {
            "id": "bin",
            "label": "Bin (deleted results)",
            "bytes": tree_size(out / ".bin"),
            "path": str(out / ".bin"),
            "clean": "bin",
        },
        {
            "id": "uploads",
            "label": "Sketches and masks sent",
            "bytes": tree_size(out / "uploads"),
            "path": str(out / "uploads"),
            "clean": "uploads",
        },
        {
            "id": "exports",
            "label": "Picked and recoloured exports",
            "bytes": tree_size(out / "picked") + tree_size(out / "recoloured"),
            "path": str(out),
            "clean": None,
        },
        {
            "id": "models",
            "label": "Models (sprites, training sets, checkpoints)",
            "bytes": sum(m["bytes"] for m in models),
            "path": str(home),
            "clean": None,
        },
        {
            "id": "deleted_models",
            "label": "Deleted models",
            "bytes": tree_size(home / ".deleted"),
            "path": str(home / ".deleted"),
            "clean": None,
        },
        {
            "id": "bases",
            "label": "Base models",
            "bytes": sum(b["bytes"] for b in bases),
            "path": str(ckpts),
            "clean": None,
        },
        {
            "id": "loras",
            "label": "Installed LoRAs",
            "bytes": tree_size(comfy / "models" / "loras"),
            "path": str(comfy / "models" / "loras"),
            "clean": None,
        },
        {
            "id": "comfy_input",
            "label": "Temporary images in ComfyUI",
            "bytes": sum(f.stat().st_size for f in temp_files),
            "path": str(comfy / "input"),
            "clean": "comfy_input",
        },
        {
            "id": "logs",
            "label": "Job logs",
            "bytes": tree_size(state / "logs"),
            "path": str(state / "logs"),
            "clean": "logs",
        },
        {
            "id": "backups",
            "label": "Previous app versions",
            "bytes": tree_size(state / "backups"),
            "path": str(state / "backups"),
            "clean": None,
        },
    ]
    return {"categories": cats, "models": models, "bases": bases, "total": sum(c["bytes"] for c in cats)}
