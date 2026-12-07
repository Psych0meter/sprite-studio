// Sprite Studio front end: Overview, Generate, Transitions: the pages that start work.
// Plain script loaded after app.js (which holds the helpers and the router).
"use strict";

// ---------------------------------------------------------------- Overview

routes[""] = async (main) => {
  main.append(head("Overview", "What the GPU is doing, and the latest sprites."));
  if (!S.catalog.models.length) {
    main.append(h("div", { class: "panel mb-4" }, h("h2", {}, "Getting started"),
      h("ol", { class: "small", style: { lineHeight: 1.8, margin: 0 } },
        h("li", {}, h("a", { href: "#/models" }, "Models"), ": create a model (empty, or from the Generic template set) and add its sprites: a folder, a zip or a few PNG files."),
        h("li", {}, "Give it groups (families, teams...) and kinds (sizes), with the words that describe them."),
        h("li", {}, h("a", { href: "#/train" }, "Train"), ": build the training set, train the LoRA, then pick the best epoch and click Use."),
        h("li", {}, h("a", { href: "#/generate" }, "Generate"), " or ", h("a", { href: "#/batch" }, "Batch"), ": remaster your sprites or invent new ones; tune the colours with ",
          h("a", { href: "#/palettes" }, "Palettes"), "."))));
  }
  const cards = h("div", { class: "cards" });
  const recent = h("div", { class: "panel" });
  main.append(cards, h("div", { style: { height: "16px" } }), recent);

  // Are ComfyUI and kohya sd-scripts behind their upstream? The Updates page has the details and the buttons.
  let behind = null;
  const updatesBox = () => h("div", { class: "row", style: { gap: "8px", margin: "8px 0 10px" } },
    h("a", { class: "btn ghost sm", href: "#/updates" }, "Updates"),
    behind ? h("span", { class: "tag amber" }, `update available: ${behind.join(", ")}`) : null);
  api("/updates", { quiet: true }).then((u) => {
    const names = u.items.filter((it) => it.ok && it.behind).map((it) => it.name);
    if (names.length) { behind = names; drawCards(); }
  }).catch(() => {});

  const drawCards = () => {
    const st = S.status;
    if (!st) return;
    cards.innerHTML = "";
    const c = st.comfy;
    cards.append(h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "ComfyUI"), h("span", { class: "status " + (c.up ? "done" : "failed") }, c.up ? "running" : "stopped")),
      h("p", { class: "muted small" }, c.up ? `${c.device || "GPU"}, ComfyUI ${c.version || ""}` : "Generation needs it running. Training stops it on its own and starts it again afterwards."),
      isAdmin() ? updatesBox() : null,
      isAdmin() ? h("div", { class: "row" },
        c.up ? h("button", { class: "btn sm", onclick: () => attempt(() => api("/comfy/restart", { body: {} }), "Restarting ComfyUI") }, "Restart")
          : h("button", { class: "btn primary sm", onclick: () => attempt(() => api("/comfy/start", { body: {} }), "Starting ComfyUI") }, "Start"),
        c.up ? h("button", { class: "btn ghost sm", onclick: () => attempt(() => api("/comfy/stop", { body: {} }), "Stopping ComfyUI") }, "Stop") : null) : null));
    const run = st.running;
    cards.append(h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "Working on"), h("a", { href: "#/jobs", class: "small" }, "All jobs")),
      run.length ? run.map((j) => h("div", { class: "mb-3" },
        h("div", { class: "row between" }, h("a", { href: "#/jobs/" + j.id }, j.title), h("span", { class: "muted small" }, fmtDur(Date.now() / 1000 - j.started))),
        progressBar(j), h("div", { class: "small muted mt-1" }, (j.progress && j.progress.text) || "")))
        : h("p", { class: "muted" }, "Nothing running."),
      st.queued.length ? h("div", { class: "small" }, h("div", { class: "label" }, "Waiting"), st.queued.map((j) => h("div", {}, h("a", { href: "#/jobs/" + j.id }, j.title)))) : null));
    const loras = S.catalog.loras;
    cards.append(h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "LoRAs"), h("a", { href: "#/train", class: "small" }, "Train")),
      loras.length ? h("div", { class: "scroll-box" }, h("table", {}, h("tbody", {}, loras.map((l) => h("tr", {}, h("td", { class: "mono" }, l.name), h("td", { class: "muted small nowrap" }, ago(l.mtime)))))))
        : h("p", { class: "muted" }, "No LoRA installed yet. Train one, or copy your .safetensors files to ComfyUI's models/loras.")));
  };
  document.addEventListener("status", drawCards);
  onLeave(() => document.removeEventListener("status", drawCards));
  drawCards();

  const results = await api("/results");
  recent.append(h("div", { class: "panel-head" }, h("h2", {}, "Latest results"), h("a", { href: "#/results", class: "small" }, "All results")));
  if (!results.length) {
    recent.append(h("div", { class: "empty" }, "No results yet.", h("br"), h("a", { class: "btn primary", href: "#/generate" }, "Generate sprites")));
    return;
  }
  recent.append(h("div", { class: "strip" }, results.slice(0, 14).map((r) => h("a", { href: "#/results?path=" + encodeURIComponent(r.path), title: r.title },
    h("div", { class: "thumb " + ltClass() }, r.cover ? h("img", { class: "px", src: fileUrl(r.cover), alt: "" }) : h("span", { class: "faint small" }, "empty")),
    h("div", { class: "lbl" }, r.title)))));
};

// ---------------------------------------------------------------- Generate

/** A model of the shown project (the first one when id is not among them). */
const modelById = (id) => visibleModels().find((m) => m.id === id) || visibleModels()[0];

routes.generate = async (main, _parts, params) => {
  const saved = store.get("gen2", {});
  const f = Object.assign({
    model: "", group: "", kind: "", refs_kind: "", extra: "", colours: "", start: "none", init: "", sketch: "",
    denoise: "", count: 4, seed: "", size: "", mirror: "auto", lora: "", strength: 1.0, name: "", keep_green: "auto", no_tidy: false, outline_style: "dark", palette: "", fill: "",
  }, saved, { init: "", sketch: "" });
  for (const k of ["model", "group", "kind"]) if (params.get(k)) f[k] = params.get(k);
  const asked = S.catalog.models.find((x) => x.id === params.get("model"));
  if (asked && !visibleModels().includes(asked)) { S.project = asked.project || "No project"; store.set("project", S.project); drawProjectPicker(); }
  if (params.get("init")) { f.start = "sprite"; f.init = params.get("init"); }
  const remember = () => store.set("gen2", Object.assign({}, f, { init: "", sketch: "" }));
  const fixChoices = () => {
    const m = modelById(f.model);
    f.model = m.id;
    if (!m.groups.some((g) => g.id === f.group)) f.group = (m.groups.find((g) => g.enabled) || m.groups[0] || {}).id || "";
    if (m.kinds.length && !m.kinds.some((k) => k.id === f.kind)) f.kind = m.kinds[0].id;
    if (!m.kinds.length) f.kind = "";
  };
  fixChoices();
  await loadPalettes();
  if (f.palette && f.palette !== "none" && !S.palettes.some((p) => p.id === f.palette)) f.palette = "";

  main.append(head("Generate", "Remaster a sprite, or draw a new one from a description or a sketch. The model's words for the group and kind are added to yours; each run renders a few variants."));
  const layout = h("div", { class: "grid-form" });
  const form = h("form", { class: "panel", onsubmit: (e) => { e.preventDefault(); submit(); } });
  const side = h("div", { class: "stack" });
  layout.append(form, side);
  main.append(layout);

  let sprites = [];
  const loadSprites = async () => {
    const d = await api("/models/" + f.model).catch(() => null);
    sprites = d ? d.sprites : [];
  };

  const draw = () => {
    form.innerHTML = "";
    const m = modelById(f.model);
    const g = m.groups.find((x) => x.id === f.group);
    const k = m.kinds.find((x) => x.id === f.kind);
    const loraMissing = !loraFor(m, f.lora).ok;

    form.append(h("div", { class: "field" }, h("span", { class: "label" }, "Model"),
      h("div", { class: "chips" }, visibleModels().map((x) => h("button", { type: "button", class: "chip" + (x.id === f.model ? " on" : ""),
        onclick: async () => { f.model = x.id; f.init = ""; f.lora = ""; fixChoices(); remember(); await busyWhile([form, side], loadSprites); draw(); drawSide(); } }, x.label)))),
      loraNote(m, f.lora));
    form.append(h("div", { class: "inline-fields mt-4" },
      h("div", { class: "field" }, h("label", { for: "f-group" }, "Group"),
        h("select", { id: "f-group", onchange: (e) => { f.group = e.target.value; remember(); draw(); drawSide(); } },
          m.groups.map((x) => h("option", { value: x.id, selected: x.id === f.group }, x.label + (x.enabled ? "" : " (not trained)"))))),
      m.kinds.length ? h("div", { class: "field" }, h("label", { for: "f-kind" }, "Kind"),
        h("select", { id: "f-kind", onchange: (e) => { f.kind = e.target.value; remember(); draw(); } },
          m.kinds.map((x) => h("option", { value: x.id, selected: x.id === f.kind }, `${x.label} (${x.size} px)`)))) : null));
    form.append(h("p", { class: "hint mt-2" }, "Prompt starts with: ",
      h("span", { class: "mono" }, [m.trigger, g && g.words, k && k.words].filter(Boolean).join(", "))));

    form.append(h("div", { class: "field" }, h("label", { for: "f-extra" }, "Description"),
      h("textarea", { id: "f-extra", rows: 2, placeholder: "what this one is or looks like",
        oninput: (e) => { f.extra = e.target.value; remember(); } }, f.extra),
      h("div", { class: "hint" }, "What this one is or looks like. Optional when starting from a sprite.")));

    form.append(h("div", { class: "field" }, h("span", { class: "label" }, "Start from"),
      seg([{ id: "none", label: "The description" }, { id: "sprite", label: "A sprite" }, { id: "sketch", label: "My sketch" }], f.start,
        (v) => { f.start = v; remember(); draw(); drawSide(); })));
    if (f.start === "sprite") {
      form.append(h("div", { class: "note " + (f.init ? "" : "warn") }, f.init ? ["Starting from ", h("strong", { class: "mono" }, base(f.init))] : "Pick the sprite on the right."));
    }
    if (f.start === "sketch") {
      form.append(h("div", { class: "field" },
        h("input", { type: "file", accept: "image/png", onchange: async (e) => {
          const file = e.target.files[0];
          if (!file) return;
          const data = await readFile(file);
          const up = await attempt(() => api("/upload", { body: { name: file.name, data } }), "Sketch uploaded");
          if (up) { f.sketch = up.path; draw(); }
        } }),
        h("div", { class: "hint" }, f.sketch ? "Using " + base(f.sketch) : "A rough silhouette in flat colours on a transparent or green background, nose up.")));
    }
    if (f.start !== "none") {
      const def = f.start === "sketch" ? 0.85 : (k && k.denoise) || 0.7;
      const val = f.denoise === "" ? def : Number(f.denoise);
      const out = h("output", {}, val.toFixed(2));
      form.append(h("div", { class: "field" }, h("label", { for: "f-denoise" }, "How far from it"),
        h("div", { class: "range-row" }, h("input", { id: "f-denoise", type: "range", min: 0.3, max: 0.95, step: 0.05, value: val,
          oninput: (e) => { f.denoise = e.target.value; out.textContent = Number(e.target.value).toFixed(2); remember(); } }), out),
        h("div", { class: "range-ends" }, h("span", {}, "Close to it"), h("span", {}, "A new design"))));
    }
    form.append(h("div", { class: "field" }, h("label", { for: "f-colours" }, "Colours"),
      h("input", { id: "f-colours", type: "text", value: f.colours, placeholder: m.colours_from === "self" ? "read from the sprite you start from" : "read from the group's sprites",
        oninput: (e) => { f.colours = e.target.value; remember(); } }),
      h("div", { class: "hint" }, "Empty: read from the sprites. Or your own words: \"dark grey body, bright glowing green lights\".")));

    form.append(h("div", { class: "field mt-4" }, h("label", { for: "f-lora" }, "LoRA"),
      h("select", { id: "f-lora", onchange: (e) => { f.lora = e.target.value; remember(); draw(); } }, loraOptions(m, f.lora)),
      h("div", { class: "hint" }, "Default: the epoch chosen with Use on the Train page. Pick another installed LoRA (another epoch, another model's) to generate with it this time only.")));
    form.append(h("div", { class: "inline-fields mt-4" },
      h("div", { class: "field" }, h("label", { for: "f-count" }, "Variants"), h("input", { id: "f-count", type: "number", min: 1, max: 32, value: f.count, oninput: (e) => { f.count = e.target.value; remember(); } })),
      h("div", { class: "field" }, h("label", { for: "f-size" }, "Size (px)"), h("input", { id: "f-size", type: "number", min: 8, max: 1024, step: 8, value: f.size, placeholder: (k && k.size) || m.size, oninput: (e) => { f.size = e.target.value; remember(); } })),
      h("div", { class: "field" }, h("label", { for: "f-seed" }, "Seed"), h("input", { id: "f-seed", type: "number", value: f.seed, placeholder: "random", oninput: (e) => { f.seed = e.target.value; } }))));

    const adv = keepOpen("generate-more", h("details", { class: "mt-4" }, h("summary", { class: "label", style: { cursor: "pointer" } }, "More settings")));
    adv.append(h("div", { class: "inline-fields mt-3" },
      h("div", { class: "field" }, h("label", { for: "f-strength" }, "Strength"),
        h("input", { id: "f-strength", type: "number", min: 0, max: 1.6, step: 0.05, value: f.strength, oninput: (e) => { f.strength = e.target.value; remember(); } }))));
    adv.append(h("div", { class: "inline-fields mt-4" },
      m.kinds.length ? h("div", { class: "field" }, h("label", { for: "f-refs" }, "Colours from the kind"),
        h("select", { id: "f-refs", onchange: (e) => { f.refs_kind = e.target.value; remember(); } },
          h("option", { value: "" }, "The same kind"), m.kinds.map((x) => h("option", { value: x.id, selected: x.id === f.refs_kind }, x.label)))) : null,
      h("div", { class: "field" }, h("label", { for: "f-mirror" }, "Symmetry"),
        h("select", { id: "f-mirror", onchange: (e) => { f.mirror = e.target.value; remember(); } },
          [["auto", "Like the original"], ["none", "None"], ["left", "Left half mirrored"], ["right", "Right half mirrored"]]
            .map(([v, l]) => h("option", { value: v, selected: v === f.mirror }, l)))),
      h("div", { class: "field" }, h("label", { for: "f-green" }, "Green parts"),
        h("select", { id: "f-green", onchange: (e) => { f.keep_green = e.target.value; remember(); } },
          [["auto", "Detect"], ["on", "Keep them"]].map(([v, l]) => h("option", { value: v, selected: v === f.keep_green }, l))))));
    const kfill = (k && Number(k.fill)) || 0;
    adv.append(h("div", { class: "field mt-4" }, h("label", { for: "f-fill" }, "Fill (%)"),
      h("input", { id: "f-fill", type: "number", min: 0, max: 100, step: 5, value: f.fill, placeholder: f.start === "sprite" ? "like the original" : kfill ? `${kfill} (the kind's)` : "as drawn",
        oninput: (e) => { f.fill = e.target.value; remember(); } }),
      h("div", { class: "hint" }, "How much of the canvas the sprite's longest side takes: 100 edge to edge, 90 leaves a small margin. Empty: the kind's setting for new sprites; a remaster keeps the original's size.")));
    adv.append(h("div", { class: "field mt-4" }, h("label", { for: "f-pal" }, "Palette"),
      h("select", { id: "f-pal", onchange: (e) => { f.palette = e.target.value; remember(); draw(); } }, paletteOptions(f.palette, g && g.palette)),
      h("div", { class: "hint" }, "Colours and tuning put on the results. ", h("a", { href: "#/palettes" }, "Palettes"))));
    adv.append(h("label", { class: "check small mt-3" }, h("input", { type: "checkbox", checked: f.no_tidy, onchange: (e) => { f.no_tidy = e.target.checked; remember(); } }), "No outline"));
    adv.append(h("div", { class: "field" }, h("label", { for: "f-outline" }, "Outline style"),
      h("select", { id: "f-outline", onchange: (e) => { f.outline_style = e.target.value; remember(); } },
        [["dark", "Dark: the darkest colour"], ["selective", "Selective: a darker shade of the sprite's own colour"]].map(([v, l]) => h("option", { value: v, selected: v === f.outline_style }, l))),
      h("div", { class: "hint" }, "Selective outlining softens the silhouette; a dark outline separates the sprite more from any background.")));
    adv.append(h("div", { class: "field" }, h("label", { for: "f-name" }, "Name of the results"),
      h("input", { id: "f-name", type: "text", value: f.name, placeholder: `${f.kind || f.model}_${f.group}`, oninput: (e) => { f.name = e.target.value; remember(); } })));
    form.append(adv);
    const activePal = f.palette === "none" ? null : S.palettes.find((p) => p.id === (f.palette || (g && g.palette)));
    if (activePal) form.append(h("div", { class: "note mt-4" }, "Palette ", h("b", {}, activePal.label), f.palette ? "" : " (the group's)",
      ` is put on the results (${({ tune: "tuning only", snap: "snapped to its colours", match: "light matched, then snapped" })[activePal.mode]}). `,
      swatchStrip(activePal.colours.length ? activePal.colours : [], activePal.tune)));

    if (S.status && !S.status.comfy.up) form.append(h("div", { class: "note warn mt-4" }, "ComfyUI is stopped. Start it on the Overview."));
    form.append(h("div", { class: "mt-5" }, h("button", { class: "btn primary block", type: "submit", disabled: loraMissing,
      title: loraMissing ? "No LoRA installed for this model: see the note at the top" : "" }, `Generate ${f.count} variant${Number(f.count) === 1 ? "" : "s"}`)));
  };

  const pickerPanel = h("div", { class: "panel" });
  const jobBox = h("div", {});
  side.append(jobBox, pickerPanel);
  let filter = "";
  let allGroups = false;
  const drawSide = () => {
    pickerPanel.innerHTML = "";
    const m = modelById(f.model);
    const list = sprites.filter((s) => (allGroups || s.group === f.group) && s.name.includes(filter));
    pickerPanel.append(h("div", { class: "panel-head" }, h("h2", {}, f.start === "sprite" ? "Sprite to start from" : "The group's sprites"),
      h("div", { class: "row" },
        h("label", { class: "check small" }, h("input", { type: "checkbox", checked: allGroups, onchange: (e) => { allGroups = e.target.checked; drawSide(); } }), "All groups"),
        h("input", { type: "text", placeholder: "Filter", value: filter, style: { width: "140px" }, oninput: (e) => { filter = e.target.value; drawSide(); } }))));
    if (!sprites.length) pickerPanel.append(h("div", { class: "note warn" }, "This model has no sprites yet. ", h("a", { href: "#/models/" + m.id }, "Add some in Models"), "."));
    else if (!list.length) pickerPanel.append(h("p", { class: "muted small" }, "No sprite in this group."));
    const choosable = f.start === "sprite";
    pickerPanel.append(h("div", { class: "picker" }, list.map((s) => h("div", {
      class: "pick" + (f.init === s.path ? " on" : ""), title: `${s.name} (${s.w}×${s.h})`, tabindex: choosable ? 0 : -1,
      onclick: () => { if (choosable) { f.init = s.path; if (s.kind) f.kind = s.kind; if (s.group) f.group = s.group; draw(); drawSide(); } else openSprite(s.path); },
    }, h("img", { class: "px", src: fileUrl(s.path), alt: "", loading: "lazy" }), h("span", {}, s.name.replace(/\.png$/, ""))))));
  };

  let panel = null;
  const submit = async () => {
    const body = Object.assign({}, f, { keep_green: f.keep_green === "on" });
    if (f.start === "sprite" && !f.init) return toast("Pick the sprite to start from.", true);
    if (f.start === "sketch" && !f.sketch) return toast("Upload your sketch first.", true);
    const job = await attempt(() => api("/generate", { body }), "Queued");
    if (!job) return;
    if (panel) panel.stop();
    jobBox.innerHTML = "";
    panel = jobPanel(job.id, async () => {
      const r = await api("/jobs/" + job.id);
      if (r.result) showResult(r.result);
    });
    jobBox.append(panel);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const showResult = (r) => {
    const box = h("div", { class: "panel" });
    const drawR = () => {
      box.innerHTML = "";
      box.append(h("div", { class: "panel-head" }, h("h2", {}, "Result"), h("a", { class: "btn sm", href: "#/results?path=" + encodeURIComponent(r.path) }, "Open in Results")));
      box.append(h("div", { class: "sprite-row" },
        r.orig ? tile({ path: r.orig, name: "original", w: r.orig_size && r.orig_size[0], h: r.orig_size && r.orig_size[1] }, { orig: true, refresh: drawR }) : null,
        r.variants.map((v) => tile(v, { pickAs: r.target, refresh: drawR, remaster: remasterFrom, touchup: (x) => touchUp(x, r), cleanup: (x) => cleanupDialog(x, r, drawR) }))));
      if (!r.variants.length) box.append(h("div", { class: "note bad" }, "No sprite came out of this run: see the log."));
    };
    drawR();
    jobBox.append(box);
  };
  const remasterFrom = (v) => { f.start = "sprite"; f.init = v.path; draw(); drawSide(); window.scrollTo({ top: 0, behavior: "smooth" }); };

  onLeave(() => panel && panel.stop());
  await loadPicks();
  await loadSprites();
  draw();
  drawSide();
};

function readFile(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}

// ---------------------------------------------------------------- Transitions

routes.transitions = async (main, _parts, params) => {
  const f = Object.assign({
    model: "", from: "", to: "", frames: 6, ease: "inout", mode: "morph", follow: 0.3, pieces: 10, symmetric: false, anchor: "center", size: "", fps: 10, loop: "loop",
    name: "transition", refine: false, group: "", kind: "", extra: "", denoise: 0.35, seed: "", lora: "", strength: 1.0,
  }, store.get("trans", {}), { from: "", to: "" });
  if (params.get("model")) f.model = params.get("model");
  if (params.get("from")) f.from = params.get("from");
  const m0 = modelById(f.model);
  f.model = m0.id;
  const remember = () => store.set("trans", Object.assign({}, f, { from: "", to: "" }));

  main.append(head("Transitions", "Frames that turn one sprite into another, as a sprite sheet and a GIF, for animations. The frames are computed from the two sprites; the model can redraw them so they look drawn."));
  const layout = h("div", { class: "grid-form" });
  const form = h("form", { class: "panel", onsubmit: (e) => { e.preventDefault(); submit(); } });
  const side = h("div", { class: "stack" });
  const pickerPanel = h("div", { class: "panel" });
  const previewPanel = h("div", { class: "panel" });
  const jobBox = h("div", { class: "stack" });
  side.append(previewPanel, pickerPanel, jobBox);
  layout.append(form, side);
  main.append(layout);

  let sprites = [];
  let filter = "";
  let pickFor = f.from ? "to" : "from";  // the sprite the next click on the list sets
  let timer = null, previewSeq = 0, preview = null;
  onLeave(() => { clearInterval(timer); if (panel) panel.stop(); });
  let panel = null;

  const loadSprites = async () => {
    const d = await api("/models/" + f.model).catch(() => null);
    sprites = d ? d.sprites : [];
  };

  const drawPreview = () => {
    clearInterval(timer);
    previewPanel.innerHTML = "";
    previewPanel.append(h("div", { class: "panel-head" }, h("h2", {}, "Preview")));
    if (!f.from || !f.to) { previewPanel.append(h("p", { class: "muted small" }, "Pick the first and the last sprite in the list below.")); return; }
    if (!preview) { previewPanel.append(h("p", { class: "muted small" }, "Computing...")); return; }
    const big = h("img", { class: "px", style: { width: "192px", height: "192px", imageRendering: "pixelated", background: "var(--panel-2, #222)" }, alt: "" });
    const order = (() => { const o = preview.frames.map((_, i) => i); return preview.loop === "pingpong" && o.length > 2 ? o.concat(o.slice(1, -1).reverse()) : o; })();
    let at = 0;
    const show = () => { big.src = preview.frames[order[at]]; at = (at + 1) % order.length; };
    show();
    timer = setInterval(show, Math.round(1000 / preview.fps));
    previewPanel.append(big,
      h("div", { class: "sprite-row mt-3" }, preview.frames.map((u, i) => h("div", { class: "tile" },
        h("img", { class: "px", src: u, style: { width: "64px", height: "64px", imageRendering: "pixelated" }, alt: "" }),
        h("span", { class: "small muted" }, i === 0 ? "first" : i === preview.frames.length - 1 ? "last" : String(i)),
        h("a", { class: "small", href: u, download: `${f.name || "transition"}_s${String(i).padStart(2, "0")}.png`, title: "Download this frame (PNG)" }, "PNG")))),
      h("div", { class: "row mt-3" },
        h("a", { class: "btn sm", href: "/api/transitions/preview.zip?q=" + encodeURIComponent(JSON.stringify(f)),
          title: "The frames, the sprite sheet, its json and the gif of this preview, in one zip" }, "Download the preview (zip)")),
      h("p", { class: "hint" }, `${preview.frames.length} frames of ${preview.side}×${preview.side} px. The redrawn version looks different: this is the computed one.`));
  };
  const refreshPreview = async () => {
    const seq = ++previewSeq;
    preview = null;
    drawPreview();
    if (!f.from || !f.to) return;
    try {
      const r = await api("/transitions/preview", { body: f });
      if (seq === previewSeq) { preview = r; drawPreview(); }
    } catch (e) {
      if (seq === previewSeq) { previewPanel.innerHTML = ""; previewPanel.append(h("div", { class: "note bad" }, e.message || String(e))); }
    }
  };

  const drawSide = () => {
    pickerPanel.innerHTML = "";
    const list = sprites.filter((s) => s.name.includes(filter));
    pickerPanel.append(h("div", { class: "panel-head" }, h("h2", {}, "Sprites"),
      h("input", { type: "text", placeholder: "Filter", value: filter, style: { width: "140px" }, oninput: (e) => { filter = e.target.value; drawSide(); } })));
    pickerPanel.append(h("p", { class: "hint" }, "Click a sprite to set the ", h("b", {}, pickFor === "from" ? "first" : "last"), " one."));
    if (!sprites.length) pickerPanel.append(h("div", { class: "note warn" }, "This model has no sprites yet. ", h("a", { href: "#/models/" + f.model }, "Add some in Models"), "."));
    pickerPanel.append(h("div", { class: "picker" }, list.map((s) => h("div", {
      class: "pick" + (f.from === s.path || f.to === s.path ? " on" : ""), title: `${s.name} (${s.w}×${s.h})`, tabindex: 0,
      onclick: () => { f[pickFor] = s.path; pickFor = pickFor === "from" ? "to" : "from"; draw(); drawSide(); refreshPreview(); },
    }, h("img", { class: "px", src: fileUrl(s.path), alt: "", loading: "lazy" }), h("span", {}, s.name.replace(/\.png$/, ""))))));
  };

  const num = (id, label, key, min, max, step, hint) => h("div", { class: "field" }, h("label", { for: id }, label),
    h("input", { id, type: "number", min, max, step, value: f[key], onchange: (e) => { f[key] = e.target.value; remember(); refreshPreview(); } }),
    hint ? h("div", { class: "hint" }, hint) : null);
  const choose = (label, key, opts, hint) => h("div", { class: "field" }, h("span", { class: "label" }, label),
    seg(opts, f[key], (v) => { f[key] = v; remember(); if (key === "mode") draw(); refreshPreview(); }), hint ? h("div", { class: "hint" }, hint) : null);

  const draw = () => {
    form.innerHTML = "";
    const m = modelById(f.model);
    form.append(h("div", { class: "field" }, h("span", { class: "label" }, "Sprites from"),
      h("div", { class: "chips" }, visibleModels().map((x) => h("button", { type: "button", class: "chip" + (x.id === f.model ? " on" : ""),
        onclick: async () => { f.model = x.id; f.from = ""; f.to = ""; f.group = ""; f.kind = ""; f.lora = ""; remember(); await busyWhile([form, side], loadSprites); draw(); drawSide(); refreshPreview(); } }, x.label)))));
    form.append(h("div", { class: "inline-fields mt-4" },
      h("div", { class: "field" }, h("span", { class: "label" }, "First"), h("div", { class: "mono small" }, f.from ? f.from.split("/").pop() : "not picked"),
        h("button", { type: "button", class: "btn sm", onclick: () => { pickFor = "from"; drawSide(); } }, "Pick")),
      h("div", { class: "field" }, h("span", { class: "label" }, "Last"), h("div", { class: "mono small" }, f.to ? f.to.split("/").pop() : "not picked"),
        h("button", { type: "button", class: "btn sm", onclick: () => { pickFor = "to"; drawSide(); } }, "Pick")),
      h("button", { type: "button", class: "btn sm", title: "Swap the two sprites", onclick: () => { [f.from, f.to] = [f.to, f.from]; draw(); drawSide(); refreshPreview(); } }, "Swap")));
    form.append(h("div", { class: "inline-fields mt-4" },
      num("t-frames", "Frames between", "frames", 1, 64, 1, "Without the two sprites."),
      num("t-fps", "Frames per second", "fps", 1, 60, 1),
      num("t-size", "Frame size (px)", "size", 8, 1024, 8, "Empty: the largest sprite, up to 8.")));
    form.append(choose("Change", "mode", [{ id: "morph", label: "Morph the shape" }, { id: "flow", label: "Move the pixels" }, { id: "parts", label: "Move the parts" }, { id: "dissolve", label: "Dissolve" }],
      "Morph moves the outline from one shape to the other. Move the pixels slides every pixel from one sprite to the other. Move the parts cuts both sprites in pieces (an eye, a wing...) that move, grow or shrink as bodies, changing colour on the way. Dissolve cuts both shapes as they are."));
    if (f.mode === "parts") form.append(num("t-pieces", "Pieces per sprite", "pieces", 2, 24, 1, "More pieces: finer movement, but harder to match."));
    if (f.mode === "flow" || f.mode === "parts") form.append(h("label", { class: "check mt-3" },
      h("input", { type: "checkbox", checked: f.symmetric, onchange: (e) => { f.symmetric = e.target.checked; remember(); refreshPreview(); } }), "Keep it symmetric (plan the left half, mirror it)"));
    if (f.mode === "flow" || f.mode === "parts") form.append(num("t-follow", "Pieces follow colour (0 to 1)", "follow", 0, 1, 0.1, "Low: a pixel goes to the nearest place. High: a bright core finds the other sprite's bright core, even far away."));
    form.append(choose("Speed", "ease", [{ id: "inout", label: "Slow ends" }, { id: "linear", label: "Even" }, { id: "in", label: "Speeds up" }, { id: "out", label: "Slows down" }]));
    form.append(choose("Sprites sit", "anchor", [{ id: "center", label: "In the middle" }, { id: "bottom", label: "On the same line" }],
      "On the same line suits walking or standing sprites."));
    form.append(choose("Plays", "loop", [{ id: "loop", label: "Loop" }, { id: "pingpong", label: "There and back" }, { id: "none", label: "Once" }]));
    form.append(h("div", { class: "field" }, h("label", { for: "t-name" }, "Name"),
      h("input", { id: "t-name", type: "text", value: f.name, onchange: (e) => { f.name = e.target.value.trim() || "transition"; remember(); } })));
    form.append(h("label", { class: "check mt-3" },
      h("input", { type: "checkbox", checked: f.refine, onchange: (e) => { f.refine = e.target.checked; remember(); draw(); } }), "Redraw the frames in between with the model"));
    if (f.refine) {
      if (!m.groups.some((g) => g.id === f.group)) f.group = (m.groups.find((g) => g.enabled) || m.groups[0] || {}).id || "";
      if (m.kinds.length && !m.kinds.some((k) => k.id === f.kind)) f.kind = m.kinds[0].id;
      form.append(loraNote(m, f.lora));
      form.append(h("div", { class: "inline-fields" },
        h("div", { class: "field" }, h("label", { for: "t-lora" }, "LoRA"),
          h("select", { id: "t-lora", onchange: (e) => { f.lora = e.target.value; remember(); draw(); } }, loraOptions(m, f.lora)),
          h("div", { class: "hint" }, "Default: the epoch chosen with Use on the Train page. Pick another installed LoRA to redraw with it this time only.")),
        h("div", { class: "field" }, h("label", { for: "t-strength" }, "Strength"),
          h("input", { id: "t-strength", type: "number", min: 0, max: 1.6, step: 0.05, value: f.strength, onchange: (e) => { f.strength = e.target.value; remember(); } }))));
      form.append(h("div", { class: "inline-fields" },
        h("div", { class: "field" }, h("label", { for: "t-group" }, "Group"),
          h("select", { id: "t-group", onchange: (e) => { f.group = e.target.value; remember(); } },
            m.groups.map((x) => h("option", { value: x.id, selected: x.id === f.group }, x.label)))),
        m.kinds.length ? h("div", { class: "field" }, h("label", { for: "t-kind" }, "Kind"),
          h("select", { id: "t-kind", onchange: (e) => { f.kind = e.target.value; remember(); } },
            m.kinds.map((x) => h("option", { value: x.id, selected: x.id === f.kind }, `${x.label} (${x.size} px)`)))) : null));
      form.append(h("div", { class: "field" }, h("label", { for: "t-extra" }, "What the sprite is (optional)"),
        h("input", { id: "t-extra", type: "text", value: f.extra, onchange: (e) => { f.extra = e.target.value; remember(); } })));
      form.append(h("div", { class: "inline-fields" },
        h("div", { class: "field" }, h("label", { for: "t-den" }, "How far the model may change a frame"),
          h("input", { id: "t-den", type: "number", min: 0.1, max: 0.9, step: 0.05, value: f.denoise, onchange: (e) => { f.denoise = e.target.value; remember(); } }),
          h("div", { class: "hint" }, "Low keeps the computed frame; high redraws more.")),
        h("div", { class: "field" }, h("label", { for: "t-seed" }, "Seed"),
          h("input", { id: "t-seed", type: "number", value: f.seed, placeholder: "random", onchange: (e) => { f.seed = e.target.value; remember(); } }),
          h("div", { class: "hint" }, "One seed for every frame keeps them alike."))));
    }
    form.append(h("div", { class: "row mt-4" }, h("button", { class: "btn primary", type: "submit" }, f.refine ? "Make the transition (GPU)" : "Make the transition")));
  };

  const submit = async () => {
    if (!f.from || !f.to) return toast("Pick the two sprites.", true);
    const body = Object.assign({}, f, {
      refine: f.refine ? { model: f.model, group: f.group, kind: f.kind, extra: f.extra, denoise: f.denoise, seed: f.seed, lora: f.lora, strength: f.strength } : null,
    });
    const job = await attempt(() => api("/transitions", { body }), "Queued");
    if (!job) return;
    if (panel) panel.stop();
    jobBox.innerHTML = "";
    panel = jobPanel(job.id, async () => {
      const r = await api("/jobs/" + job.id);
      if (r.result) showResult(r.result);
    });
    jobBox.append(panel);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const showResult = (r) => {
    const base = r.path.replace(/\/$/, "");
    jobBox.append(h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "Result"), h("a", { class: "btn sm", href: "#/results?path=" + encodeURIComponent(r.path) }, "Open in Results")),
      h("img", { src: fileUrl(base + "/transition.gif"), style: { imageRendering: "pixelated", maxWidth: "100%" }, alt: "The animation" }),
      h("div", { class: "row mt-3" },
        h("a", { class: "btn sm", href: fileUrl(base + "/transition.png"), download: "transition.png" }, "Sprite sheet (PNG)"),
        h("a", { class: "btn sm", href: fileUrl(base + "/transition.json"), download: "transition.json" }, "Sheet data (JSON)"),
        h("a", { class: "btn sm", href: fileUrl(base + "/transition.gif"), download: "transition.gif" }, "GIF")),
      h("div", { class: "sprite-row mt-3" }, r.variants.map((v) => tile(v, {})))));
  };

  await loadPicks();
  await loadSprites();
  draw();
  drawSide();
  refreshPreview();
};
