# Architecture

How Sprite Studio is built: the pieces, where data lives, the file formats,
and the main algorithms. For contributors; users want [GUIDE.md](GUIDE.md).

## 1. Principles

- **The scripts are the single source of truth.** Everything the web app
  does, it does by running the command-line tools in `scripts/` (or by
  calling `pxmodel.py` / `pxtool.py` functions directly). The app builds
  command lines, runs them as jobs and reads what they write. A result made
  from the app and one made from a shell are the same.
- **Plain files, no database.** Models, palettes, results and the app's
  state are JSON and PNG files on disk, readable and editable by hand.
- **No build step.** Python 3.11+, Bash, and one hand-written JavaScript
  file served as is. No front-end framework, no bundler, no CDN.
- **Built-in ComfyUI nodes only.** Generation uses ComfyUI's API with core
  nodes (checkpoint and LoRA loaders, text encoders, KSampler, VAE, image
  and mask loaders), so any ComfyUI install works without custom nodes.
- **Hardware is detected, not assumed.** PyTorch build, precision, memory
  savers and time estimates come from the card in use.

## 2. Components

```
webapp/static/   index.html, login.html, app.css, app.js, pages-*.js, main.js   single-page app (hash routing)
                 palette.js                        palette arithmetic (mirrors pxtool.py)
                 markdown.js                       release notes (Markdown) read into a tree
webapp/app.py    FastAPI: REST API, job queue, file serving, settings
scripts/
  pxmodel.py     models: normalise/load/save, sprite classification, captions,
                 training sets, preview prompts, generation prompts, batch and
                 invent lists, template sets
  pxtool.py      images: pixel grid, init images, render clean-up (post),
                 colour words, palettes (tune, relight, snap, match, extract,
                 auto-tune, export), sheets
  pxbases.py     base models: the registry (SD 1.5, SDXL, and the ones in `$PX_LORA_HOME/.bases.json`),
                 architecture read from a checkpoint's header, add / fetch / remove, LoRA name -> base
  pxcomfy.py     one ComfyUI job: workflow JSON, uploads, polling, download
  pxmake.sh      one generation: prompt from pxmodel, init image, pxcomfy,
                 post per render, job.txt
  pxbatch.sh     remaster or invent over a model, resumable, sheets
  pxmatrix.sh    LoRA comparison: subjects x LoRA files x strengths
  train_lora.sh  setup (sd-scripts, base models), dataset, train, install
  pxpreviews.sh  a training run's missing preview images, rendered through ComfyUI
  install.sh     system install: user, ComfyUI, sd-scripts, services
```

## 3. Data on disk

| Path | What |
|---|---|
| `$PX_LORA_HOME/<model>/model.json` | a model (format below) |
| `$PX_LORA_HOME/<model>/sprites/` | its sprites; `.trash/` holds removed ones |
| `$PX_LORA_HOME/<model>/dataset[_xl]/` | training set: `img/<times>_<trigger>/` images and captions (one folder per number of times its images are seen in an epoch: several when the set is balanced), `sheet.png`, `captions.csv` |
| `$PX_LORA_HOME/<model>/output[_xl]/` | training runs: `<trigger>-0000NN.safetensors`, `sample/`, `logs/`, `sample_prompts.txt` |
| `$PX_LORA_HOME/.palettes/<id>.json` | palettes |
| `$PX_LORA_HOME/.bases.json` | the base models added beyond SD 1.5 and SDXL (below) |
| `$PX_LORA_HOME/.templates/*.json` | extra template sets |
| `$PX_LORA_HOME/.deleted/` | deleted models |
| `$COMFY/models/loras/<trigger>[_xl].safetensors` | the LoRA generation uses; extra ones `<trigger>_<name>.safetensors` |
| `$PX_OUTPUT/<name>_<date>/` | one generation: `job.txt`, `raw/`, `orig.png`, `init*.png`, variants `<name>_s<seed>.png` and `_x4` previews |
| `$PX_OUTPUT/batch-<tag>/<kind>/<sprite>/` | one sprite of a batch (same layout); `sheet_<kind>.png`, `batch.log` |
| `$PX_OUTPUT/matrix-<tag>/` | a LoRA comparison |
| `$PX_OUTPUT/.bin/` | deleted results (each with `.origin`) |
| `$PX_OUTPUT/<result>/.created` | when the result was made (a Unix time; `result_created` writes it the first time the folder is listed, from its job file, raw renders or birth time, and puts the folder's own date back). `/api/results/detail` also carries `animation` (the path of `transition.gif`, empty when there is none). `GET /api/results` rows and `/api/results/detail` carry `created` next to `mtime` (the folder's last change); the list is ordered by `created` |
| `$PX_OUTPUT/uploads/<id>/`, `picked/<id>/`, `recoloured/<id>/` (`<id>` is the user's id, `U-...`) | what a user sends for a generation, exports as picks, or recolours from a source they only read |
| `$SG_WEB_STATE/` | `users.json`, `sessions.json`, `acl.json`, `setup_code`, `auth.log` (accounts, below; mode 0600), `settings.json`, `jobs.json` (each job has its `owner`, a user id), `logs/`, `picks.json` (`{"users": {name: {path: {as, time}}}}`; a flat file from before accounts is read as the administrator's), `projects.json` (`{"entries": [[owner, name]]}`; the old `{"names": [...]}` is migrated), `installed.json` (which checkpoint each installed LoRA is; follows a rename, dropped on delete), `lora_dates.json` (`{LoRA id: creation time}`, noted by `lora_created` when a file is first seen, so renames keep it), `ids.json` (`{kind: {name: uuid}}` for `model`, `palette`, `result`, `project`, `lora`: the stable id of every resource, made the first time it is needed and moved by a rename; `lora_ids.json` of the 0.3.3 development builds is folded into it), `projects.json` (projects with no model yet) |

## 4. Formats

**model.json**: documented at the top of `scripts/pxmodel.py`. `normalise()`
fills every default, so older files load unchanged; a renamed or retyped
field is migrated there (for example `colour_words: "ship"` became
`"hard"`).

**Palette** (`.palettes/<id>.json`): `id`, `label`, `colours` (`#rrggbb`),
`weights` (pixels each colour covered, optional), `tune` (`hue`,
`saturation`, `brightness`, `contrast`, `light`), `mode` (`tune`, `snap`,
`match`), `words` (name the colours in the prompt), `source`.

**Base models** (`.bases.json`): `{"bases": [{id, label, arch, file, url?, sha256?, size?}]}`. `arch` (`sd15` or
`sdxl`) decides the render size (512, 1024), the training script, epochs (12, 8) and rank (32, 16); `file` is the
checkpoint's name in ComfyUI's `models/checkpoints`. The built-in `sd15` (suffix `""`) and `sdxl` (`_xl`) are not
in the file. A registered base has the suffix `_<id>` (`ID_RE`: 2 to 16 lowercase letters or digits; `xl`, `sd`,
`none`, `final`, `all` are reserved) that ends its LoRA names and training folders (`<trigger>_<id>.safetensors`,
`dataset_<id>/`, `output_<id>/`). `pxbases.lora_base(name)` finds a LoRA's base: the longest suffix that is a
whole `_word` of the name (so `unit_e8_xl` and the archived `unit_xl_1733000000` are SDXL), else SD 1.5.
`pxbases.py env <id>` prints the shell variables `train_lora.sh` and `pxpreviews.sh` read; `pxmake.sh` asks
`pxbases.py for-lora` for the checkpoint and size. `fetch` writes `<file>.part` (resumes with a Range request),
checks the sha256 and the architecture, then renames. Routes: `GET /api/bases`, `POST /api/bases/add`,
`/api/bases/<id>/download`, `/api/bases/<id>/remove` (the last three administrator-only).

**job.txt**: first line `key=value` pairs (`name model group kind lora res
mask init denoise size refs palette fill tile edge`), then `prompt:`, `negative:`,
`extra:` lines and the exact `pxcomfy.py` command. Results pages read it.

## 5. Generation pipeline

1. `pxmodel.py prompt` builds the prompt (trigger, group and kind words and
   keywords, extra words, colour words from reference sprites or the
   palette), the negative prompt, size, denoise, palette and fill, and what
   follows the model's own sprites: `mirror` for a new design (`new_mirror`:
   the model's setting, or left when 8 in 10 of the group's sprites are
   symmetric), `colours` (the model's, or what 9 in 10 of the reference
   sprites stay within) and the kind's `passes`.
2. With a starting sprite, `pxtool.py init` scales it by the whole factor
   `k = canvas // size` onto flat green at the canvas size and writes the
   grid (`init.png.json`); a touch-up also writes the mask.
3. `pxcomfy.py` checks the LoRA and base model exist in ComfyUI, uploads the
   images and runs the workflow (txt2img, img2img, or masked img2img). A
   kind with `passes: 2` adds the second pass (`--hires 2`: the decoded image
   scaled up twice with hard edges, then repainted at denoise 0.35), so the
   render is twice the canvas and each sprite pixel twice as big; the
   clean-up scales the init's grid to the render it gets (`_scale_grid`).
4. `pxtool.py post` per render: background removed by flood fill from the
   border (key colour and its shades), loose specks dropped, holes filled,
   palette of at most `--max-colours` (2 to 256, 64 by default) colours from the render, one sprite pixel per
   `k x k` block (majority vote; `_grid_phase` moves the grid by up to half a
   block to where the blocks are the most uniform), or a fit to the
   requested *fill*; lone pixels that are a near shade of their surroundings
   tidied (`SPECK`; a pixel that stands out is a drawn detail and stays), dark
   outline, mirror (a remaster about the middle of its canvas, a new design
   about its own best axis and then centred: `mirror_about_axis`); then the
   palette (relight, tune, match, snap) and the touch-up merge. The
   clean-up's settings (`--max-colours`, `--edge`, `--min-part`, `--key-tol`,
   `--no-outline`, `--outline-style dark|selective`, `--no-tidy`, `--mirror`, `--palette`, `--fill`) are
   arguments of `pxtool.post`, whose defaults are what `pxmake.sh` uses.
   A kind with `tile` (opaque full-colour art: floors, walls) skips all of
   this: `pxtool.tile_post` cuts the sprite's rectangle out of the render
   (from the init's grid file), scales it down, and keeps the original's
   alpha and, with `--keep-edge N`, its outer N px (blended over 4 more).
   Clean up again refuses such results.
5. *Clean up again* (`POST /api/results/cleanup`) re-runs step 4 on a
   variant's saved render (`raw/*_s<seed>_*.png`) with the job's own
   size, grid (`init.png.json`), original and palette, and the settings sent
   by the page. Without `save` it returns the PNG as a data URL and writes
   nothing (the page asks for it live, so `_snap` looks each distinct colour
   up once); with `save` the result is `<name>_c<n>.png` next to the
   variant. Touch-ups and variants without a raw render are refused.

The JavaScript preview of palettes (`webapp/static/palette.js`) repeats
`pxtool`'s arithmetic, rounding included, so the preview matches the output
pixel for pixel; change both together (`tests/test_palette_js.py` checks
it).

### 5.1 Transitions

`pxtransition.sh` makes the frames between two sprites. `pxtool.py morph` computes them (`morph_frames`): both sprites are put, unscaled, on a square canvas (the largest side, up to 8, or `--side`); the silhouette is the zero set of a blend of the two signed distance fields (`morph`) or an ordered-dither choice between the two masks (`dissolve`); every pixel takes the colour of one sprite or the other (the nearest opaque pixel's colour outside a sprite) according to an 8x8 Bayer threshold, so no new colour appears. Frames are written to `morph/frame_NN.png` (00 and the last are the sprites).

`flow` (`morph_frames(mode="flow")`) moves pixels instead: `flow_pairs` pairs every opaque pixel of A with one of B (the smaller sprite's pixels are repeated evenly so the pairing is one to one) by minimising squared distance in a feature space of position (weight 1 - `follow`) and colour (weight `follow`). The optimal assignment (`scipy.optimize.linear_sum_assignment`) is used up to 1200 pixels; above, both sets are cut in halves by rank along the feature of most variance, recursively, and each half is solved on its own. `_flow_plan` makes neighbours travel together: the middle of each path leans toward the mean displacement of the pixel's 10 nearest neighbours (`smooth` 0.8; the ends stay exact), with a small arc (`arc` 0.12, mirrored left and right of the middle) and a start delay of up to `span` 0.35 of the time that grows with the distance from the middle, so each pixel has its own eased clock. Frame t draws each pixel at its rounded position, its colour the interpolation snapped to the two sprites' palette; the brightest pixel stays on top where several meet, and one-pixel gaps (5 or more opaque neighbours) are filled.

`parts` (`morph_frames(mode="parts")`) cuts each sprite into pieces and moves the pieces. `segment_parts`: a k-means (k-means++ start, seed 0) on position (weight 1.5) and colour, k = `pieces` (2 to 24, at most one per 6 pixels), each cluster split into its 8-connected parts, parts under 4 pixels joined to the nearest piece. `part_links`: an optimal assignment on centre distance (1 - `follow`), mean colour (`follow`) and size (0.3), which leaves the extra pieces of the sprite that has more; those are absorbed by (A) or grow out of (B) the partner of their nearest matched piece, so every piece is in a link. `parts_paths`: inside a link the pixels are paired by their place in the piece (offset from its centre divided by the square root of its area, plus colour weighted by `follow`) with the same `_match`, so a piece moves, grows or shrinks as a body; its group move is the move of its centre (`smooth` 0.6 in `_render_paths`) and its delay comes from the distance of its centre to the middle. `_render_paths` is shared with `flow`. With `symmetric`, `_paths` plans only the left half of each sprite (`_left_half`, about the column `_axis` finds: the middle of its pixels; the middle column stays), with the centre taken from the whole sprites, and `_mirror_paths` adds the mirror image of every path (positions flipped about the mean of the two axes, group and sway moves flipped in x), so both sides move the same way.

With `--refine MODEL`, each middle frame goes through `pxmake.sh --init` (low denoise, one shared seed) into `refine_NN/`; the result is copied to `frames/frame_NN.png`. `pxtool.py transition-build` then assembles the folder: it uses a redrawn frame where there is one and the computed one otherwise, and writes `<name>_sNN.png`, `transition.png` (one row), `transition.json` and `transition.gif`.

`transition.json` (`version` 1): `sheet`, `frame_width`, `frame_height`, `frame_count`, `columns`, `rows` (1), `fps`, `loop` (`none`, `loop`, `pingpong`), `play_order` (frame indexes, the ends of a ping-pong not repeated), `frames` (file names), `redrawn` (a flag per frame) The job's `job.txt` starts with `kind=transition`. Web app: `POST /api/transitions/preview` (computed frames as PNG data URLs, nothing saved), `GET /api/transitions/preview.zip?q=<request as JSON>` (the same preview as a zip: the frames, `transition.png/json/gif`) and `POST /api/transitions` (job kind `transition`, CPU lane, GPU lane with `refine`). `transition` is a working name: `is_variant` skips `transition.png`.

## 6. Training pipeline

`train_lora.sh dataset` calls `pxmodel.py dataset`: every trained sprite
framed on green at the kind's pixel grid (relit when the model asks and the
sprite reads as lit from below), its caption next to it. How often an image
is seen per epoch (`sprite_repeats`) comes from the model's `repeats`, or
about 300 steps per epoch, spread by `sprite_weights` when the model's
`balance` is on: a design drawn n times (`similar_groups`: sprites of one
group and kind whose shape-and-shade signatures are within `SIMILAR` of a
set's first sprite) weighs n^-0.5 per drawing, and the sprites of a kind
with less weight than the biggest weigh up to 3 times more. sd-scripts reads
the count from the image's folder name, so a balanced set has several
`<times>_<trigger>` folders. `pxmodel.py check` reports on the same numbers
(pixel scale per kind, steps, designs, words, sprites) without changing
anything. `train` runs sd-scripts'
`train_network.py` (SD 1.5) or `sdxl_train_network.py` (SDXL) with the
precision picked from the card and the memory savers; preview prompts come
from `pxmodel.py previews`.

**Previews afterwards.** Training renders them itself (every 2 epochs)
except on SDXL under 12 GB. `pxmodel.py preview-plan` lists what a run is
missing: for each checkpoint and each of the first N prompts of
`<output>/sample_prompts.txt` (else the model's), the cell with no
`sample/<name>_e<epoch>_<prompt>_*.png` yet; the unnumbered final file counts
as the run's last epoch (`FINAL_EPOCH`: the epochs of the last training
job, else the base model's default) unless a numbered checkpoint already is
that epoch. `pxpreviews.sh` copies each checkpoint into ComfyUI's loras
folder as `px_preview_*.safetensors` for the run, renders each cell with
`pxcomfy.py` (the prompt's own seed, steps and cfg, one image), and writes
it under the name the Train page's grid reads, with its background made
the pure key green (`pxtool.py flatten-background`) and its render time next
to it (`<name>.json`, written by `pxcomfy.py` beside every image as
`{"seconds", "seed"}` and read by `render_seconds`). Exit codes follow the batch
convention (0 ok, 4 some failed, 1 none made). In the app this is the
`previews` job kind (`POST /api/train/<model>/previews`, GPU lane, waits for
ComfyUI like generation); a training request with `previews_after` queues
it when the run finishes (`follow_up`). `GET /api/train/<model>` reports
`previews_todo`, `previews_by_epoch` and `final_epoch`.
`GET /api/loras` lists ComfyUI's LoRA files (model from `installed.json`, else from the
trigger the name starts with; epoch; the number of results whose `job.txt` names the file);
`POST /api/models/{id}/rename`, `/api/palettes/{id}/rename` and `/api/results/rename` move a resource to a new name (a result takes `title`, the `name=` of its `job.txt` and the start of its sprites' file names `<title>_s<seed>[_x4].png`, and/or `to`, its folder; picks, gallery sources and jobs' `out` follow through `_remap_result_paths`) (the registry id, and so the owner and shares, stay; `rewrite_job_heads` fixes `model=` in every `job.txt`; picks, gallery sources, installed-LoRA records and the groups' palettes are rewritten; a queued or running job on the thing refuses with 409). `POST /api/loras/use|rename|delete` change them (a model's own `<trigger>[_xl].safetensors`
cannot be renamed or a rename target; a rename keeps the file's id).
`GET /api/models/<id>/prompt?group=&kind=` returns the prompt the model builds
for a group and a kind; the Preview prompts editor uses it to start a row.
The stored `previews` list is unchanged (`"prompt --n words to avoid"`).

## 7. Web app

- **Accounts** (`accounts.py`, `auth_routes.py`; `users_cli.py` on the machine).
  Passwords are hashed with scrypt (a random salt each, parameters kept
  with the hash so they can change; 10 to 128 characters; a name or the
  current password is refused). A sign-in makes a random 256-bit token kept
  in the browser as the `sg_session` cookie (`HttpOnly`, `SameSite=Lax`,
  `Secure` over HTTPS or behind `X-Forwarded-Proto: https`) and, in
  `sessions.json`, only as its SHA-256; a session lasts a week and also ends
  with a password change, a reset, a disabled account or a removal. Wrong
  passwords are counted per user and per address: after 8 a lock of
  5 minutes, growing, whatever the password; an unknown user costs the same
  time as a known one. The sign-in page and the first-administrator setup
  (the one-time code of `setup_code`) are the only open routes. A user who
  must change the password may only use `/api/auth/*` until they have; the
  administrator-only routes (`ADMIN_ONLY` in `app.py`: settings, ComfyUI
  control, updates, SDXL download, users) answer 403 to anyone else; the
  last administrator cannot be removed, demoted or disabled. `auth.log` has
  one line for each sign-in, refusal, password change and account change.
- **Ownership and sharing** (`acl.json`): four kinds of resource, `model`
  (its id; its LoRA files follow it), `result` (the top folder of
  `$PX_OUTPUT`: a run, `batch-<tag>`, `matrix-<tag>`) and `palette` (its id) and `gallery` (an item's id),
  each with an `owner`, `users` and `all`. **Accounts are identified by an id**
  (`U-` and 32 hex digits, made when the account is created, in `users.json`;
  a name starts with a lowercase letter or digit, so it can never be mistaken for
  one): `owner` and `users` here, the owner of a job, a project or a pick list
  and the per-user folders all use the id, never the name, so a name given
  again after a deletion inherits nothing. Names appear only at the edges
  (the API answers and the pages show names; a session also remembers the id
  it belongs to). Older state keyed by names is migrated when the app starts
  (`Accounts.migrate_ids`, `migrate_identities`; a name with no account is
  dropped). Access is `write` (owner,
  administrators) or `read` (shared); `need()` and `can()` apply it, a
  resource nobody shares answers 404 (it does not exist for that user), a
  read-only one 403. The rule for a request comes from its method (a change
  needs `write`) unless the route says otherwise: the routes that only *use*
  a model, palette or result (generate, batch, comparison, palette apply,
  extract, autotune, clean-up preview) pass `write=False`. Paths from the
  browser go through `safe_path`, which also applies the rules to the folder
  they point into. Projects are labels each user keeps for their own models
  (`projects.json` entries carry the owner); jobs carry an `owner`, and
  `Jobs.view()` shows another user's job as a bare "another user's job" so
  the queue still tells the GPU is busy. Work done by the app itself (a job
  finishing, the start-up migration) has no signed-in user and is trusted.
  The first account takes everything that exists then (`adopt_existing`).
  A model's id and trigger word stay unique across users (their files would
  collide), so a new id that is taken is refused, with no word on whose it is.
- **Jobs**: a queue with two lanes. The GPU lane runs one job at a time
  (generation, batches, comparisons, training); the CPU lane runs at once
  (training sets, setup). Jobs are processes in their own group (cancel
  kills the group), logged to `logs/<id>.log`, persisted in `jobs.json`.
  `DELETE /api/jobs` clears the finished ones (`?only=done`: the successful
  ones only). The speed estimates (`speed()`) read only jobs that exited 0
  without an error.
- **Updates**: only released versions are installed: the latest release is the
  highest stable tag `vX.Y.Z` (`git ls-remote --tags --refs`; pre-release tags
  such as `v1.2.0-rc.1` and other names are ignored). `GET /api/updates`
  compares the installed version of Sprite Studio (`VERSION`, against
  `SG_UPDATE_REPO`, default the project's repository), the ComfyUI folder and
  `<lora_home>/sd-scripts` (a `git fetch --tags`; a checkout is behind when the
  release tag is not an ancestor of `HEAD`, so a checkout past the release is
  left alone). It never pulls or installs. The answer is cached for 15 minutes
  (`?force=1` looks again) and one check runs at a time. Each item carries
  `current_date` and `latest_date` (Unix times): for a checkout, the commit
  dates of `HEAD` and of the release tag; for Sprite Studio, the installed
  version's date in `CHANGELOG.md` (`## [X.Y.Z] - date`, `changelog_date`) and
  the release's `published_at` from GitHub (also what supplies `notes`, the
  release body, kept to 12 000 characters); 0 when unknown.
  `POST /api/updates/apply` (`{"target": "comfyui"|"sd-scripts"|"studio"|
  "studio-rollback"}`, administrators only) submits a CPU-lane `update` job
  running `scripts/pxupdate.py <target>`. What an update waits for is
  `update_blockers(target, active_jobs, comfy_busy)`, one list of reasons used
  by both the page and this route (409 with the reasons): any GPU-lane job or
  another update (all targets); for `comfyui` also a job that renders through
  ComfyUI (`generate`, `batch`, `matrix`, `previews`) and anything in ComfyUI's
  own queue (`GET <comfy_url>/queue`, so renders started outside this app
  count); for `sd-scripts` a `train`, `setup` or `dataset` job; for `studio`
  and `studio-rollback` any job at all (it restarts). `GET /api/updates` adds
  the list as `blocked` to every item on each call (the version check itself
  stays cached), and the page asks again every 10 s. In the other direction,
  `JOBS.submit` refuses (409) any new job while an `update` job is queued or
  running, so nothing starts under an update.
  - **ComfyUI, sd-scripts** (`git_target`): refuses modified tracked files,
    saves `pip freeze` to `<state>/update/<target>-freeze.txt`, checks out the
    release tag (detached), installs `requirements.txt`, then checks the result
    (ComfyUI: restart the service, `/system_stats` answers within 2 minutes;
    sd-scripts: `import library.train_util`). On any failure the previous
    branch or commit is checked out and the frozen packages reinstalled.
  - **Sprite Studio** (`studio_update`): refused on a git checkout (the
    installation made by `install.sh` is a copy). The release is cloned, its tag
    must be on the default branch and its `VERSION` must equal the tag, its
    Python files must compile, and its `pyproject.toml` must be readable
    (everything above happens before any installed file changes). The running
    files are copied to `<state>/backups/app-<version>-<time>` (the last three
    are kept) and the web environment's packages are saved
    (`pip freeze --local`, `<state>/update/studio-freeze.txt`). Then the marker
    `<state>/update_pending/` (`boots`, `backup`, `from`, `to`, `freeze`, and
    `phase` = `applying`) is written, atomically (a folder renamed into
    place), *before* the new files are copied over (`scripts`, `webapp`,
    `docs`, `README.md`, `CHANGELOG.md`, `VERSION`) and FastAPI and uvicorn
    installed; `phase` becomes `installed` when both are done. When the job
    ends the app re-executes itself. Safeguards: `webapp/run.sh` calls
    `pxupdate.py studio-guard` at each start: a marker still `applying` means
    the update was cut short (power loss, a kill) and is rolled back at once;
    otherwise its `boots` counter reaching 3 without a confirmation copies the
    backup back (files and packages). The
    new process probes `/api/auth/state` after 25 s (answers: marker removed,
    `last_update.json` says `ok`; no answer: `studio-rollback` and restart).
    `studio-rollback` (the *Go back* button) copies the newest backup back and
    records `last_update.json` (`rolled back`). Limit: the guard is the new
    version's own `run.sh`, so a release whose `run.sh` is broken is only
    caught by systemd restarting it into the 25 s probe, not by the guard.
- **Storage** (`storage.py`): pure functions on folders. `usage()` sums bytes per kind of file; `purge_bin`
  (entries named `<ns time>_<name>`), `purge_uploads`, `purge_comfy_input` (only `pxcomfy_*` files) and
  `purge_logs` erase what is older than N days. `GET /api/storage` and `POST /api/storage/clean`
  (`{"what": "bin|uploads|comfy_input|logs", "days": n, "all": true}`) are administrator-only and refuse while a
  job is queued or running. `start_housekeeping()` (a thread, started with the server) applies the `bin_days`
  and `temp_days` settings (30 and 7; 0 keeps everything) every 6 hours when no job runs. `pxcomfy.py` removes
  the images it uploaded to `$COMFY/input` (`PX_COMFY_INPUT`) when it finishes.
- **Gallery**: `<PX_OUTPUT>/.gallery/<id>/` (`id` = 16 hex digits) holds
  `image.png` (a copy of a variant) and `meta.json`: owner, name, folder, tags,
  note, `source` (the result path, informational), `seed`, `model`, `group`,
  `kind`, `lora`, `lora_sha` (SHA-256 of the LoRA file when it was kept),
  `lora_info` (epoch, checkpoint, trained...), the whole `job.txt` head as
  `params`, `prompt`, `what`, size. The folder is hidden, so no result list,
  bin or share sees it, and images are served only by the API with the `gallery`
  ACL (shared items read-only). Routes: `GET/POST /api/gallery` (POST takes a
  result variant's `path`; the same sprite twice answers the first item),
  `GET/PATCH /api/gallery/{id}` (only name, folder, tags, note change),
  `/image`, `POST /api/gallery/bulk` (folder, `add_tags`, `remove_tags`),
  `/delete`, `/export` (a zip of PNGs named after the sprites plus
  `manifest.json`; `folders` keeps the gallery folders). Folders and tags are
  labels on the item, not directories. Items outlive their results (they are
  copies). Links to a LoRA are by id, never by file name: the ids registry (`ids.json`, `lora_id(name)` makes one on first use, rename and
  archive move it with the file, delete drops it) gives each file a UUID; `pxmake.sh`
  writes it as `lora_id=` (from `PX_LORA_ID`) after `lora=` in `job.txt`, and a
  gallery item stores `lora_id`. `lora_references(file)` counts the result
  folders (every user's) and gallery items with that id; older ones that have
  only a name (or name plus content hash) are matched by that, and
  `adopt_legacy_refs` stamps them with the id just before a rename (rewriting
  the first line of their `job.txt`, the bin included). The name shown comes from
  the id (`lora_name_of`), so a rename changes nothing for them. While a count
  is non-zero `/api/loras/delete` answers 409; `/rename` is always allowed. `install_lora` never
  overwrites: an existing file is first renamed `<stem>_<mtime>.safetensors`
  with its install record (`archive_lora`); `train_lora.sh` does the same for
  `install`, and moves the last run's checkpoints and previews to
  `<output>/previous/<time>/` when a new training starts.
- **Picks to model**: `POST /api/picks/to-model` copies the picked sprites into
  a model's `sprites/` (a new model from `{"new": ...}`), numbering names that
  exist, with optional group / kind overrides.
- **Bin**: `GET /api/results/bin?items=1` lists the deleted folders; restore
  and empty take `{"ids": [...]}` for single ones.
  Training stops ComfyUI first (sudo rule for `systemctl`) when the card
  is small, and starts it again.
- **Progress** is parsed from the logs (training steps and epochs, batch
  sprites, matrix cells, generated images); the first error line becomes
  the job's summary. Exit code 4 from a batch or matrix means some items
  failed (shown as finished with a warning), 1 that nothing was made.
- **Paths**: every path the browser sends is checked to be under a known
  folder (`safe_path`); writes go only to the output and model folders.
  `/api/file` serves images and small text files only (`SERVED_SUFFIXES`),
  never model weights or code.
- **Limits**: a request body over `SG_MAX_UPLOAD_MB` is refused (413), counted
  as it is read by the `BodyLimit` ASGI middleware (a missing or false
  `Content-Length` does not get round it); a chunked one with no length (411); a change (POST, PUT, DELETE) from another site is refused (the
  `Origin` must be the app's own `Host`, `SG_ALLOWED_ORIGINS` adds more). Uploads
  are strict base64 and must open as images (`check_image`), at most 64 million
  pixels and 25 MB each; a base64 file is size-checked before it is decoded; a zip may hold 5000
  files and `SG_MAX_ZIP_MB` (250) unpacked; `/api/info` analyses images up to
  16 million pixels; `/api/file` serves text files up to 10 MB. At most
  `SG_MAX_QUEUED` jobs wait for the GPU and 8 CPU jobs run at once (429); one
  user may have at most `SG_MAX_QUEUED_PER_USER` (20) jobs waiting for the GPU
  and `SG_MAX_CPU_JOBS_PER_USER` (4) CPU jobs running, so one person cannot
  fill the queue for the others. The
  logs of jobs that fell off the 300 kept are deleted after a day.
- **Front end**: `app.js` (helpers, shared state, status bar, sprite and palette widgets, jobs panel, router), `pages-create.js` (Overview, Generate, Transitions), `pages-results.js` (Results, Compare, Gallery), `pages-models.js` (Train, Batch, Compare LoRAs, LoRA files, Models, Base models), `pages-palettes.js`, `pages-system.js` (Jobs, Settings, Storage, Users, Updates) and `main.js` (starts the page): plain scripts that `index.html` loads in this order and that share one global scope, each page file only defining `routes.<name>`; `accounts.js` (the account menu, Users page, Share dialog), `palette.js` and `markdown.js` (the part of Markdown that release notes use, read into a tree that `app.js` builds with `h()`: nothing is inserted as HTML, only http(s) links are kept; run by `tests/test_markdown_js.py` in Node), a small `h()` element helper, one route
  function per page, in-app dialogs (`askText`, `askConfirm`); no global
  build or framework.
- **Live views**: every view that keeps itself up to date (the status bar,
  job panels, Jobs, a job's log, Results, Train) uses the one `autoRefresh()`
  helper in `app.js`, and no other timer polls the server. A view gives it
  `fetch`, `every` (the delay until the next look, or null to stop), a
  `signature` of what it shows, `rebuild` (run only when the signature
  changed) and optionally `patch` (an in-place update when it did not). The
  helper looks at nothing while the tab is hidden, never overlaps two
  requests, retries after 10 s when the server does not answer, and stops
  with its route or when its host element leaves the page. Progress bars
  are painted in place from the status bar's loop (the `status` event), so a
  running job costs one request per 2.5 s in total, not one per view.

### 7.x Style rules

`app.css` holds the tokens (`--space-1..5`, `--surface-deep`, `--rail-bg`, `--log-bg`...) and the utilities (`mt-N`, `mb-N`, `gap-N`, `row end`, `modal-sm/md/lg/xl`). Pages use them instead of inline `style:`, which stays for values that are really computed (bar widths, zoom). Button classes go in one order: `btn primary|ghost danger sm block`. `login.html` uses `app.css` too.

## 8. Tests

`tests/` runs without a GPU or ComfyUI: `pxtool` image functions on
synthetic sprites, `pxmodel` on temporary models, the API through FastAPI's
test client on temporary folders, and `palette.js` against `pxtool` in
Node. Add a test with every bug fix
and every new rule.
