"""The page's Markdown reader (webapp/static/markdown.js) turns release notes into a tree the page builds with h():
no HTML is ever inserted, and only http(s) links survive."""

import json
import shutil
import subprocess

import pytest

from conftest import ROOT

NODE = shutil.which("node")
RUNNER = """
const md = require(process.argv[1]);
let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => { process.stdout.write(JSON.stringify(md.mdBlocks(input))); });
"""

NOTES = """## [0.3.5] - 2026-12-05

### Added

- **Results**: each result shows when it was *created* and `last edited`
  (a wrapped line), see [the guide](https://example.org/guide).
  - a nested point
- plain item

### Fixed

1. first
2. second

Some text with https://example.org/x. and <b>tags</b>.

```
- not a list
```
> quoted
---
"""


def parse(text):
    if NODE is None:
        pytest.skip("needs Node.js")
    out = subprocess.run(
        [NODE, "-e", RUNNER, str(ROOT / "webapp" / "static" / "markdown.js")],
        input=text,
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(out.stdout)


def plain(inline):
    return "".join(x["v"] if "v" in x else plain(x["c"]) for x in inline)


def test_release_notes_become_headings_lists_and_inline_marks():
    blocks = parse(NOTES)
    assert [b["t"] for b in blocks] == ["h", "h", "ul", "h", "ol", "p", "code", "quote", "hr"]
    assert [(b["n"], plain(b["c"])) for b in blocks if b["t"] == "h"] == [
        (2, "[0.3.5] - 2026-12-05"),
        (3, "Added"),
        (3, "Fixed"),
    ]
    first, second = blocks[2]["items"]
    kinds = [x["t"] for x in first["c"]]
    assert kinds[:2] == ["b", "text"] and "i" in kinds and "code" in kinds and "a" in kinds
    assert "a wrapped line" in plain(first["c"])  # the continuation line joined the item
    assert [plain(s["items"][0]["c"]) for s in first["sub"]] == ["a nested point"]
    assert plain(second["c"]) == "plain item" and second["sub"] == []
    assert [plain(i["c"]) for i in blocks[4]["items"]] == ["first", "second"]
    assert blocks[6]["text"] == "- not a list"


def test_links_are_http_only_and_html_stays_text():
    (p,) = parse("[bad](javascript:alert(1)) [ok](https://example.org/a) https://example.org/b. <img src=x onerror=y>")
    links = [x for x in p["c"] if x["t"] == "a"]
    assert [x["href"] for x in links] == ["https://example.org/a", "https://example.org/b"]
    text = plain(p["c"])
    assert "[bad](javascript:alert(1))" in text  # shown, not linked
    assert "<img src=x onerror=y>" in text  # (the page sets it as text, never as HTML)
