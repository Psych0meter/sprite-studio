// Sprite Studio front end: Train, Batch, Compare LoRAs, LoRA files, Models, Base models: the models and their LoRAs.
// Plain script loaded after app.js (which holds the helpers and the router).
"use strict";

// ---------------------------------------------------------------- Train

routes.train = async (main, parts) => {
  await loadCatalog();
  const models = visibleModels();
  const want = parts[0] || store.get("trainCat", "");
  const cat = models.some((m) => m.id === want) ? want : models[0].id;
  store.set("trainCat", cat);
  main.append(head("Train", "Teach a model's LoRA the look of its sprites. Build the training set, train, then choose the best checkpoint from its previews. What a model learns (its groups, kinds, words and sprites) is set in Models."));
  main.append(h("div", { class: "chips mb-4" }, models.map((m) => h("button", { type: "button", class: "chip" + (m.id === cat ? " on" : ""),
    onclick: () => { location.hash = "#/train/" + m.id; } }, m.label))));
  const box = h("div", { class: "stack" });
  main.append(box);
  const opts = Object.assign({ model: "sd15", epochs: "", dim: "", lr: "0.0001", precision: "auto", repeats: "", src: "" }, store.get("train." + cat, {}));
  if (opts.precision === "no" && !store.get("precisionChosen", false)) opts.precision = "auto"; // the old default, not a choice
  if (opts.epochs === 12) opts.epochs = "";
  if (opts.dim === 32) opts.dim = "";
  const keep = () => store.set("train." + cat, opts);
  let captionFilter = "";
  let showCaptions = false;

  // The page shows the same thing until the server's answer changes (see autoRefresh): the progress of a running
  // job is painted in place, from the status bar's own loop, and only a new checkpoint or preview image, a job
  // starting or ending... rebuilds it.
  const live = { train: null, pv: null };
  let lastKinds = [];
  const sigOf = (info) => JSON.stringify([info.jobs.map((j) => [j.id, j.status]), info.checkpoints.map((k) => k.name), info.samples, info.installed.map((i) => i.name),
    info.dataset.mtime, info.dataset.count, info.base_ready, info.final_epoch]);
  const paintLive = (jobs) => {
    const find = (l) => l && jobs.find((j) => j.id === l.id && ["running", "queued"].includes(j.status));
    const t = find(live.train);
    if (t) live.train.el.replaceChildren(trainProgress(t));
    const v = find(live.pv);
    if (v) live.pv.paint(v);
  };
  const loop = autoRefresh({
    first: false,
    fetch: () => api(`/train/${cat}?model=${opts.model}`),
    signature: sigOf,
    rebuild: (info) => draw(info),
    patch: (info) => paintLive(info.jobs),
    // slow while training (checkpoints and previews appear every 2 epochs), faster while previews render one by one,
    // none when idle: the status bar's loop wakes this one up when a job of this model starts
    every: () => (!lastKinds.length ? null : lastKinds.includes("train") ? 20000 : lastKinds.includes("setup") ? 8000 : 4000),
  });
  const redraw = () => loop.poll({ force: true });
  const schedule = (ms) => loop.soon(ms, true);
  const onStatus = () => {
    if (!S.status || !box.isConnected) return;
    paintLive(S.status.running);
    if (!lastKinds.length && S.status.running.some((j) => ["train", "previews", "dataset", "setup"].includes(j.kind))) loop.poll();
  };
  document.addEventListener("status", onStatus);
  onLeave(() => document.removeEventListener("status", onStatus));
  const draw = async (info) => {
    live.train = null;
    live.pv = null;
    const c = models.find((m) => m.id === cat);
    const base = info.base || baseOf(opts.model);
    const xl = base.arch === "sdxl";
    const running = info.jobs.find((j) => j.kind !== "setup" && ["running", "queued"].includes(j.status));
    const downloading = info.jobs.find((j) => j.kind === "setup" && ["running", "queued"].includes(j.status));
    const trainJob = info.jobs.find((j) => j.kind === "train");
    const pvJob = info.jobs.find((j) => j.kind === "previews");
    const smallCard = xl && S.catalog.gpu_mb && S.catalog.gpu_mb < 12000; // training renders no previews there
    box.innerHTML = "";

    // 0. which base model
    const s0 = h("div", { class: "panel" },
      h("div", { class: "row between" },
        h("div", {}, h("h2", { class: "mb-1" }, "Base model"),
          h("p", { class: "small muted", style: { margin: 0, maxWidth: "80ch" } }, (xl
            ? `${base.label} renders at ${base.res} px: twice as many render pixels per sprite pixel as SD 1.5, so finer detail and cleaner pixels, but several times slower to train and to render.`
            : `${base.label} renders at ${base.res} px: quick to train and to render.`) + " Its LoRA is " + info.name + ". ",
            h("a", { href: "#/bases" }, "Base models"))),
        seg(((S.catalog && S.catalog.bases) || [{ id: "sd15", label: "SD 1.5" }, { id: "sdxl", label: "SDXL" }]).map((b) => ({ id: b.id, label: b.label })), opts.model, (v) => { opts.model = v; keep(); redraw(); })),
      xl && S.catalog.gpu_mb && S.catalog.gpu_mb < 12000 ? h("div", { class: "note warn mt-3" },
        `This card has ${(S.catalog.gpu_mb / 1024).toFixed(0)} GB: SDXL only fits with its weights kept in half precision (done automatically), with almost nothing to spare, `
        + "so close anything else using the GPU first. On GTX 10 cards (no fast half precision) expect many hours; SD 1.5 is the practical choice on such a card.") : null,
      !info.base_ready ? (() => {
        const dl = info.jobs.find((j) => j.kind === "setup");
        if (dl && ["running", "queued"].includes(dl.status)) {
          return h("div", { class: "note mt-3" }, `Downloading the ${base.label} model (a few minutes to an hour depending on the connection). `,
            h("a", { href: "#/jobs/" + dl.id }, "Follow it"), `. Training with ${base.label} is possible once it is done.`);
        }
        return h("div", { class: "note warn mt-3" },
          dl && dl.status === "failed" ? [`The ${base.label} download failed: `, h("a", { href: "#/jobs/" + dl.id }, "see why"), ". "] : `The ${base.label} model is not in ComfyUI yet. `,
          base.downloadable ? h("button", { class: "btn sm", onclick: async () => { if (await attempt(() => api(`/bases/${base.id}/download`, { body: {} }), `Downloading ${base.label}`)) schedule(1500); } }, "Download it")
            : h("a", { class: "btn sm", href: "#/bases" }, "Base models"));
      })() : null);
    box.append(s0);

    // 1. training set
    const ds = info.dataset;
    const s1 = h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("div", { class: "step-head" }, h("span", { class: "n" + (ds.exists ? " done" : "") }, "1"), h("h2", {}, "Training set")),
        ds.exists ? h("span", { class: "muted small" }, `${ds.count} images, ${ds.steps} steps per epoch${Number.isInteger(ds.repeats) ? ` (each seen ${ds.repeats} time${ds.repeats === 1 ? "" : "s"})` : " (balanced: variants and crowded kinds are seen less)"}, built ${ago(ds.mtime)}`) : null),
      h("p", { class: "muted small" }, `The model's ${c.sprites} sprites that are in an enabled group, each scaled onto the green background with a caption made from its group, kind, name and colours. `,
        h("a", { href: "#/models/" + cat }, `Groups: ${c.groups.filter((g) => g.enabled).map((g) => g.label).join(", ") || "none"}.`), " Change them in Models, then build again."),
      h("div", { class: "row" },
        h("div", { class: "field", style: { width: "130px" } }, h("label", {}, "Repeats"),
          h("input", { type: "number", min: 1, max: 30, value: opts.repeats, placeholder: String(c.repeats || ""), oninput: (e) => { opts.repeats = e.target.value; keep(); refreshEstimate(); } })),
        h("button", { class: "btn" + (ds.exists ? "" : " primary"), style: { alignSelf: "flex-end" }, disabled: !!running,
          onclick: async () => { const j = await attempt(() => api(`/train/${cat}/dataset`, { body: opts }), "Building the training set"); if (j) schedule(800); } },
          ds.exists ? "Build again" : "Build the training set")),
      h("div", { class: "hint mt-2" }, "Repeats: how often each image is seen per epoch. Aim for about 300 steps per epoch."));
    if (ds.exists) {
      s1.append(h("div", { class: "mt-4" }, h("img", { src: fileUrl(ds.sheet), class: "px", alt: "every training image", title: "Open full size",
        style: { maxWidth: "100%", maxHeight: "220px", borderRadius: "6px", cursor: "zoom-in" }, onclick: () => openSprite(ds.sheet, "Training set") })));
      s1.append(h("button", { class: "btn ghost sm mt-2", onclick: () => { showCaptions = !showCaptions; redraw(); } }, showCaptions ? "Hide the captions" : `Review the ${ds.count} captions`));
      if (showCaptions) {
        const tbody = h("tbody");
        const drawRows = () => {
          tbody.innerHTML = "";
          for (const r of ds.rows.filter((x) => (x.id + x.caption).toLowerCase().includes(captionFilter.toLowerCase()))) {
            const ta = h("textarea", { rows: 2 }, r.caption);
            const saveBtn = h("button", { class: "btn sm", disabled: true, onclick: async () => {
              if (await attempt(() => api(`/train/${cat}/caption`, { method: "PUT", body: { id: r.id, caption: ta.value, model: opts.model } }), "Caption saved")) { r.caption = ta.value; saveBtn.disabled = true; }
            } }, "Save");
            ta.addEventListener("input", () => { saveBtn.disabled = ta.value === r.caption; });
            tbody.append(h("tr", {}, h("td", { style: { width: "84px" } }, h("img", { class: "px", src: fileUrl(r.image), alt: r.id, style: { width: "72px", height: "72px", borderRadius: "4px" } })),
              h("td", { class: "caption-cell" }, h("div", { class: "mono small mb-1" }, r.id), ta), h("td", { style: { width: "70px" } }, saveBtn)));
          }
        };
        s1.append(h("div", { class: "mt-3" },
          h("input", { type: "text", placeholder: "Filter captions", value: captionFilter, oninput: (e) => { captionFilter = e.target.value; drawRows(); }, style: { maxWidth: "300px", marginBottom: "8px" } }),
          h("p", { class: "hint" }, "Edits are lost when the training set is built again. Every caption starts with the trigger word " + c.trigger + "."),
          h("table", {}, tbody)));
        drawRows();
      }
    }
    box.append(s1);
    // The model's check, once per model and base: problems are worth knowing before hours of training.
    const ck = `${cat}/${opts.model}`;
    if (!draw.checks) draw.checks = {};
    const showCheck = (r) => {
      if (!r || !r.problems || !s1.isConnected) return;
      s1.append(h("div", { class: "note bad mt-3" },
        `The model's check found ${r.problems} problem${r.problems === 1 ? "" : "s"} that would hold back this training: `,
        r.findings.filter((f) => f.level === "problem").map((f) => f.topic).join(", "), ". ",
        h("a", { href: `#/models/${cat}/check` }, "See the check")));
    };
    if (draw.checks[ck]) showCheck(draw.checks[ck]);
    else api(`/models/${cat}/check?base=${opts.model}`).then((r) => { draw.checks[ck] = r; showCheck(r); }).catch(() => {});

    // 2. training
    const stepsOf = () => (ds.exists ? (Number(opts.repeats) ? ds.count * Number(opts.repeats) : ds.steps || ds.count) * (Number(opts.epochs) || (xl ? 8 : 12)) : 0);
    const estimate = h("span", { class: "muted small" }, trainEstimate(opts.model, xl, stepsOf()));
    refreshEstimate = () => { estimate.textContent = trainEstimate(opts.model, xl, stepsOf()); };
    const s2 = h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("div", { class: "step-head" }, h("span", { class: "n" + (info.checkpoints.length ? " done" : "") }, "2"), h("h2", {}, "Train")),
        estimate));
    if (trainJob && ["running", "queued"].includes(trainJob.status)) {
      const holder = h("div", {}, trainProgress(trainJob));
      live.train = { id: trainJob.id, el: holder };
      s2.append(holder);
    } else {
      if (trainJob && trainJob.status === "failed" && trainJob.error) s2.append(h("div", { class: "note bad mb-3" }, trainJob.error));
      if (trainJob) s2.append(h("p", { class: "small" }, "Last run: ", statusLabel(trainJob), h("span", { class: "muted" }, " ", fmtTime(trainJob.ended), trainJob.started && trainJob.ended ? `, ${fmtDur(trainJob.ended - trainJob.started)}` : ""),
        " ", h("a", { href: "#/jobs/" + trainJob.id }, "log")));
      s2.append(h("div", { class: "inline-fields" },
        numField("Epochs", "epochs", 1, 60, 1, "passes over the set; a checkpoint every 2", xl ? "8" : "12"),
        numField("Rank", "dim", 4, 128, 4, xl ? "LoRA size; 16 keeps SDXL in 8 GB" : "LoRA size; 32 is plenty", String(base.dim)),
        lrField(),
        xl ? null : h("div", { class: "field" }, h("label", {}, "Precision"),
          h("select", { onchange: (e) => { opts.precision = e.target.value; store.set("precisionChosen", true); keep(); } },
            [["auto", "Automatic"], ["no", "Full (fp32)"], ["fp16", "Half (fp16)"], ["bf16", "Half (bf16, RTX 30 and newer)"]]
              .map(([v, l]) => h("option", { value: v, selected: (opts.precision || "auto") === v }, l))),
          h("div", { class: "hint" }, "Automatic: bf16 on RTX 30 and newer, fp16 on RTX 20, full on older cards"))));
      s2.append(h("div", { class: "note mt-4" }, (S.catalog.gpu_mb && S.catalog.gpu_mb >= 15000)
        ? "This card has room for both: ComfyUI keeps running during training (Settings can change it). Jobs already in the queue run first."
        : "Training needs the whole GPU: the app stops ComfyUI for the run and starts it again at the end. Jobs already in the queue run first."));
      if (smallCard) {
        s2.append(h("label", { class: "check", style: { display: "flex", marginTop: "14px" } },
          h("input", { type: "checkbox", checked: opts.previews_after !== false, onchange: (e) => { opts.previews_after = e.target.checked; keep(); } }),
          "Render previews when training ends (a few per checkpoint, about 2 minutes each on a GTX 1080)"));
        s2.append(h("div", { class: "hint" }, "This card cannot render them during training, so the app does it afterwards through ComfyUI."));
      }
      s2.append(h("div", { class: "mt-4" }, h("button", { class: "btn primary", disabled: !ds.exists || !!running || !info.base_ready,
        onclick: async () => { const j = await attempt(() => api(`/train/${cat}/start`, { body: Object.assign({}, opts, { previews_after: !!smallCard && opts.previews_after !== false }) }), "Training queued"); if (j) schedule(1500); } },
        ds.exists ? `Train ${info.name}` : "Build the training set first")));
    }
    box.append(s2);

    // 3. checkpoints and previews
    const s3 = h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("div", { class: "step-head" }, h("span", { class: "n" + (info.installed.length ? " done" : "") }, "3"), h("h2", {}, "Choose a checkpoint")),
        info.installed.length > 1 ? h("span", { class: "muted small" }, "Also installed: ", info.installed.filter((i) => i.name !== info.name + ".safetensors").map((i) => h("span", { class: "mono" }, i.name + " ")))
          : null),
      loraNote(modelById(cat), info.name + ".safetensors", true));
    const used = loraFor(modelById(cat), info.name + ".safetensors").info.checkpoint;
    if (!info.checkpoints.length) {
      s3.append(h("p", { class: "muted" }, "Checkpoints and their previews appear here during training, every 2 epochs. SDXL on a card under 12 GB saves the checkpoints without previews: try them on Compare LoRAs."));
    } else {
      s3.append(h("p", { class: "small muted" }, "Each column is one checkpoint, each row one test prompt (things your sprites do not show, to see the style rather than copies). Pick the earliest column that looks right: later ones tend to copy the training set."));
      s3.append(previewsBox(info, pvJob, running, smallCard));
      const grid = info.samples.grid;
      const epochs = [...new Set(Object.values(grid).flatMap((row) => Object.keys(row)))].map(Number).filter((e) => e > 0).sort((a, b) => a - b);
      const ckptFor = (e) => info.checkpoints.find((k) => k.epoch === e) || (e === Math.max(...epochs) ? info.checkpoints.find((k) => k.epoch === null) : null);
      const table = h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}), epochs.map((e) => {
          const k = ckptFor(e);
          return h("th", {}, h("div", {}, "Epoch " + e), k ? h("div", { class: "row", style: { justifyContent: "center", marginTop: "4px", gap: "4px" } },
            used === k.name ? h("span", { class: "tag ok", title: `Installed as ${info.name}.safetensors` }, "in use")
              : h("button", { class: "btn primary sm", title: `Install as ${info.name}.safetensors, the one the generator uses`, onclick: () => install(k.path, info.name) }, "Use"),
            h("button", { class: "btn sm", title: "Install under its own name, to compare", onclick: () => install(k.path, `${c.trigger}_e${e}${base.suffix}`) }, "Add")) : null);
        }))),
        h("tbody", {}, Object.keys(grid).sort().map((pi) => h("tr", {},
          h("td", { class: "prompt-cell" }, (info.samples.prompts[Number(pi)] || "").replace(c.trigger + ", ", "").split(", pixel art")[0]),
          epochs.map((e) => h("td", {}, grid[pi][String(e)] ? [h("img", { class: "px", src: fileUrl(grid[pi][String(e)]), alt: `epoch ${e}`, onclick: () => openSprite(grid[pi][String(e)], `Prompt ${Number(pi) + 1}, epoch ${e}`) }),
            (info.samples.times || {})[grid[pi][String(e)]] ? h("div", { class: "secs", title: "Render time" }, fmtDur(info.samples.times[grid[pi][String(e)]])) : null] : null))))));
      s3.append(h("div", { class: "preview-grid" }, table));
      if (!epochs.length) s3.append(h("p", { class: "muted small" }, "No previews yet: render them above."));
      const epochOf = (k) => (k.epoch === null ? info.final_epoch : k.epoch);
      const addName = (k) => `${c.trigger}_e${epochOf(k)}${base.suffix}`;
      const oldAddName = (k) => `${c.trigger}_${k.epoch === null ? "final" : "e" + k.epoch}${base.suffix}`;
      const isAdded = (k) => info.installed.some((i) => i.name === addName(k) + ".safetensors" || i.name === oldAddName(k) + ".safetensors");
      s3.append(keepOpen("train-files", h("details", { class: "mt-3" }, h("summary", { class: "label", style: { cursor: "pointer" } }, `All ${info.checkpoints.length} checkpoint files`),
        h("p", { class: "small muted" }, "Use installs a checkpoint as the LoRA the generator uses. Add installs it under its own name, to compare it with the others on Compare LoRAs."),
        h("table", {}, h("tbody", {}, info.checkpoints.map((k) => h("tr", {}, h("td", { class: "mono small" }, k.name), h("td", { class: "small" }, k.epoch === null ? `epoch ${epochOf(k)} (last)` : `epoch ${k.epoch}`), h("td", { class: "muted small" }, fmtMB(k.size)), h("td", { class: "muted small" }, fmtTime(k.mtime)),
          h("td", {}, h("div", { class: "row", style: { gap: "4px", justifyContent: "flex-end" } },
            used === k.name ? h("span", { class: "tag ok" }, "in use") : h("button", { class: "btn primary sm", title: `Install as ${info.name}.safetensors, the one the generator uses`, onclick: () => install(k.path, info.name) }, "Use"),
            isAdded(k) ? h("span", { class: "tag", title: `Installed as ${addName(k)}.safetensors` }, "added")
              : h("button", { class: "btn sm", title: "Install under its own name, to compare", onclick: () => install(k.path, addName(k)) }, "Add"))))))))));
    }
    box.append(s3);
    lastKinds = [running, downloading].filter(Boolean).map((j) => j.kind);
  };
  // Previews the training did not render (SDXL on a small card, or a stopped run): rendered afterwards through ComfyUI.
  const pvOff = new Set();
  const previewsBox = (info, pvJob, running, smallCard) => {
    const el = h("div", { class: "note", style: { margin: "0 0 14px" } });
    const spi = S.catalog.speed && S.catalog.speed.sec_per_image;
    if (pvJob && ["running", "queued"].includes(pvJob.status)) {
      const paint = (j) => {
        const p = j.progress || {};
        el.replaceChildren(h("div", { class: "row between mb-2" }, h("span", {}, statusLabel(j), h("span", { class: "muted small" }, "  Rendering previews: ", p.text || "")),
          h("div", { class: "row" }, h("a", { class: "btn ghost sm", href: "#/jobs/" + j.id }, "Log"),
            h("button", { class: "btn danger sm", onclick: () => attempt(() => api(`/jobs/${j.id}/cancel`, { body: {} }), "Previews cancelled") }, "Cancel"))),
        progressBar(j),
        h("div", { class: "hint" }, "Each one appears in the grid below when it is done; a cancelled run keeps what is finished."));
      };
      paint(pvJob);
      live.pv = { id: pvJob.id, paint };
      return el;
    }
    const by = info.previews_by_epoch || {};
    const eps = Object.keys(by).map(Number).sort((a, b) => a - b);
    if (pvJob && pvJob.status === "failed" && pvJob.error) el.append(h("div", { class: "note bad mb-3" }, pvJob.error, " ", h("a", { href: "#/jobs/" + pvJob.id }, "log")));
    if (!eps.length) {
      el.append(h("span", { class: "small" }, "Every checkpoint has its previews."));
      return el;
    }
    const picked = () => eps.filter((e) => !pvOff.has(e));
    const count = () => picked().reduce((n, e) => n + by[String(e)], 0);
    const label = h("span", { class: "small muted" });
    const go = h("button", { class: "btn primary", disabled: !!running });
    const update = () => {
      const n = count();
      label.textContent = n ? `${n} render${n === 1 ? "" : "s"}` + (spi ? `, about ${fmtDur(n * spi)} on this machine` : "") : "Nothing chosen";
      go.disabled = !!running || !n;
    };
    go.textContent = "Render the missing previews";
    go.onclick = async () => {
      const j = await attempt(() => api(`/train/${cat}/previews`, { body: { model: opts.model, epochs: picked() } }), "Rendering previews");
      if (j) schedule(1500);
    };
    el.append(h("div", { class: "small mb-2" }, smallCard
      ? "SDXL on this card is not rendered during training. Render a few previews per checkpoint here, then pick one."
      : "Some checkpoints have no previews (a stopped run, or ones added later). They can be rendered here, through ComfyUI."),
      h("div", { class: "row", style: { flexWrap: "wrap", gap: "14px", marginBottom: "10px" } }, h("span", { class: "label" }, "Checkpoints"),
        eps.map((e) => h("label", { class: "check small", style: { display: "flex" } },
          h("input", { type: "checkbox", checked: !pvOff.has(e), onchange: (ev) => { if (ev.target.checked) pvOff.delete(e); else pvOff.add(e); update(); } }), `epoch ${e}`))),
      h("div", { class: "row" }, go, label), h("div", { class: "hint" }, "The first 2 test prompts of the run, with its own seeds; the ones already rendered are kept."));
    update();
    return el;
  };
  let refreshEstimate = () => {};
  const numField = (label, key, min, max, step, hint, placeholder) => h("div", { class: "field" }, h("label", {}, label),
    h("input", { type: "number", min, max, step, value: opts[key], placeholder, oninput: (e) => { opts[key] = e.target.value; keep(); if (key === "epochs") refreshEstimate(); } }), h("div", { class: "hint" }, hint));
  // The learning rate is shown as a plain decimal in the browser's own format (0,0001 or 0.0001), never as an
  // exponent. A text input, so what is typed stays as typed; 1e-4, 0.0001 and 0,0001 are all read.
  const lrNumber = (v) => Number(String(v).trim().replace(",", "."));
  const lrText = (v) => { const n = lrNumber(v); return n > 0 ? n.toLocaleString(undefined, { maximumFractionDigits: 8, useGrouping: false }) : String(v); };
  const lrField = () => {
    const input = h("input", { type: "text", inputmode: "decimal", value: lrText(opts.lr), placeholder: lrText(0.0001),
      oninput: (e) => { opts.lr = String(lrNumber(e.target.value) || ""); keep(); },
      onchange: (e) => { const n = lrNumber(e.target.value); if (n > 0 && n <= 0.01) { e.target.value = lrText(n); opts.lr = String(n); keep(); } else { toast("Learning rate: a small number such as " + lrText(0.0001) + " (between " + lrText(0.00001) + " and " + lrText(0.001) + " is usual)", true); } } });
    return h("div", { class: "field" }, h("label", {}, "Learning rate"), input, h("div", { class: "hint" }, `${lrText(0.0001)} is a good start: smaller is slower and safer`));
  };
  const install = async (path, as) => {
    const r = await attempt(() => api(`/train/${cat}/install`, { body: { checkpoint: path, as } }));
    if (r) { toast(`Installed as ${r.installed}`); await loadCatalog(); redraw(); }
  };
  await redraw();
};

/** How long a training run takes here: the seconds per step measured on this machine's finished runs of this base
 *  model, times the steps this run will have (images x repeats x epochs). Without steps or runs: a rough guide. */
function trainEstimate(baseId, xl, steps) {
  const sp = S.catalog && S.catalog.speed;
  const sps = sp && sp.train_sec_per_step && sp.train_sec_per_step[baseId];
  if (sps && steps) return `about ${fmtDur(sps * steps)} (${steps} steps at ${sps.toFixed(1)} s each, from your last runs)`;
  const t = sp && sp.train_minutes && sp.train_minutes[baseId];
  if (t) return `about ${fmtDur(t * 60)} (your last run)`;
  return xl ? "several hours on an 8 GB card, less on newer ones" : "about 1 to 2 hours on an 8 GB card, less on newer ones";
}

function trainProgress(j) {
  const p = j.progress || {};
  const el = h("div", {});
  el.append(h("div", { class: "row between mb-2" }, h("span", {}, statusLabel(j), h("span", { class: "muted small" }, "  ", p.text || "")),
    h("div", { class: "row" }, h("a", { class: "btn ghost sm", href: "#/jobs/" + j.id }, "Log"),
      h("button", { class: "btn danger sm", onclick: () => attempt(() => api(`/jobs/${j.id}/cancel`, { body: {} }), "Training cancelled") }, "Cancel"))));
  el.append(progressBar(j));
  if (p.loss && p.loss.length > 2) {
    const last = p.loss[p.loss.length - 1][1];
    el.append(h("div", { class: "stats mt-4" },
      h("div", { class: "stat" }, h("b", {}, last.toFixed(4)), h("span", {}, "average loss")),
      h("div", { class: "stat" }, h("b", {}, p.elapsed || ""), h("span", {}, "elapsed"))));
    el.append(lossChart(p.loss));
    el.append(h("p", { class: "hint" }, "The loss goes down quickly, then wobbles: that is normal. The previews below matter more than the number."));
  }
  return el;
}

function lossChart(points) {
  const W = 600, H = 120, pad = 4;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sx = (x) => pad + (x - x0) / ((x1 - x0) || 1) * (W - 2 * pad);
  const sy = (y) => H - pad - (y - y0) / ((y1 - y0) || 1) * (H - 2 * pad);
  const d = points.map((p, i) => (i ? "L" : "M") + sx(p[0]).toFixed(1) + " " + sy(p[1]).toFixed(1)).join(" ");
  const svg = `<svg class="loss" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Loss over the training steps">
    <path d="${d}" fill="none" stroke="#62c3da" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
  return h("div", { html: svg, style: { background: "var(--surface-deep)", borderRadius: "6px", border: "1px solid var(--line-soft)" } });
}

// ---------------------------------------------------------------- Batch

routes.batch = async (main) => {
  await loadCatalog();
  const b = Object.assign({ model: "", groups: [], kinds: [], count: 2, tag: "", denoise: "", lora: "", palette: "", mode: "remaster", invent: 4, ideas: "", size: "" }, store.get("batch2", {}));
  await loadPalettes();
  if (b.palette && b.palette !== "none" && !S.palettes.some((p) => p.id === b.palette)) b.palette = "";
  const keep = () => store.set("batch2", b);
  main.append(head("Batch", "Remaster every sprite of a model in one go, or invent new ones for each group and kind, a few variants each. Finished sprites are skipped, so a stopped batch picks up where it was when started again with the same name."));
  const layout = h("div", { class: "grid-form" });
  const form = h("div", { class: "panel" });
  const side = h("div", { class: "stack" });
  layout.append(form, side);
  main.append(layout);
  const planBox = h("div", { class: "panel" });
  const jobs = (await api("/jobs")).filter((j) => j.kind === "batch");
  const live = jobs.find((j) => ["running", "queued"].includes(j.status));
  if (live) side.append(jobPanel(live.id, () => {}));
  side.append(planBox);

  const chipSet = (items, key) => h("div", { class: "chips" }, items.map((x) => {
    const btn = h("button", { type: "button", class: "chip" + (b[key].includes(x.id) ? " on" : ""), onclick: () => {
      b[key] = b[key].includes(x.id) ? b[key].filter((y) => y !== x.id) : [...b[key], x.id]; btn.classList.toggle("on"); keep();
    } }, x.label);
    return btn;
  }));
  const draw = () => {
    form.innerHTML = "";
    const m = modelById(b.model);
    b.model = m.id;
    form.append(
      h("div", { class: "field" }, h("span", { class: "label" }, "Model"),
        h("div", { class: "chips" }, visibleModels().map((x) => h("button", { type: "button", class: "chip" + (x.id === b.model ? " on" : ""),
          onclick: () => { b.model = x.id; b.groups = []; b.kinds = []; b.lora = ""; keep(); draw(); } }, x.label)))),
      loraNote(m, b.lora),
      h("div", { class: "field mt-4" }, h("span", { class: "label" }, "What to make"),
        seg([{ id: "remaster", label: "Remaster every sprite" }, { id: "invent", label: "Invent new sprites" }], b.mode, (v) => { b.mode = v; keep(); draw(); }),
        h("div", { class: "hint" }, b.mode === "invent"
          ? "New designs from the description alone (no starting sprite), for each selected group and each kind it has sprites of (or the kinds selected). Expect more misses than remasters: render a few more and keep the best."
          : "Each sprite redone from itself: same shape, the LoRA's detail and the group's colours.")),
      b.mode === "invent" ? h("div", { class: "inline-fields mt-4" },
        h("div", { class: "field" }, h("label", { for: "b-inv" }, "New sprites per group and kind"),
          h("input", { id: "b-inv", type: "number", min: 1, max: 50, value: b.invent, oninput: (e) => { b.invent = e.target.value; keep(); } }))) : null,
      b.mode === "invent" ? h("div", { class: "field mt-4" }, h("label", { for: "b-ideas" }, "Ideas (optional, one per line)"),
        h("textarea", { id: "b-ideas", rows: 4, placeholder: "wide crescent body\nlong handle, twin side pods\nround shell, six legs", oninput: (e) => { b.ideas = e.target.value; keep(); } }, b.ideas),
        h("div", { class: "hint" }, "What each new sprite is or looks like, used in turn (new sprite 1 takes line 1...). Empty: the group's and kind's words only, a random design in their style.")) : null,
      h("div", { class: "field mt-4" }, h("span", { class: "label" }, "Groups"), chipSet(m.groups, "groups"),
        h("div", { class: "hint" }, "None selected: all of them.")),
      m.kinds.length ? h("div", { class: "field" }, h("span", { class: "label" }, "Kinds"), chipSet(m.kinds, "kinds"),
        h("div", { class: "hint" }, "None selected: all of them.")) : null,
      h("div", { class: "field" }, h("label", { for: "b-tag" }, "Batch name"),
        h("input", { id: "b-tag", type: "text", value: b.tag, placeholder: "model, LoRA and date", oninput: (e) => { b.tag = e.target.value; keep(); } }),
        h("div", { class: "hint" }, "Same name as an earlier batch: it continues that one.")),
      h("div", { class: "inline-fields mt-4" },
        h("div", { class: "field" }, h("label", { for: "b-n" }, "Variants each"), h("input", { id: "b-n", type: "number", min: 1, max: 8, value: b.count, oninput: (e) => { b.count = e.target.value; keep(); } })),
        b.mode === "invent" ? null : h("div", { class: "field" }, h("label", { for: "b-d" }, "Distance"), h("input", { id: "b-d", type: "number", min: 0.3, max: 0.95, step: 0.05, value: b.denoise, placeholder: "per kind", oninput: (e) => { b.denoise = e.target.value; keep(); } }))),
      h("div", { class: "field mt-4" }, h("label", { for: "b-fill" }, "Fill (%)"),
        h("input", { id: "b-fill", type: "number", min: 0, max: 100, step: 5, value: b.fill || "", placeholder: b.mode === "invent" ? "each kind's setting" : "like the originals",
          oninput: (e) => { b.fill = e.target.value; keep(); } }),
        h("div", { class: "hint" }, b.mode === "invent" ? "How much of the canvas each new sprite's longest side takes (50 to 100). Empty: each kind's Fill (Models)."
          : "Empty: every remaster keeps its original's size. A value refits every remaster to it (their drawn size changes).")),
      h("div", { class: "field mt-4" }, h("label", { for: "b-size" }, "Output size (px)"),
        h("input", { id: "b-size", type: "number", min: 8, max: 1024, step: 8, value: b.size || "", placeholder: "Each kind's / model's size",
          oninput: (e) => { b.size = e.target.value; keep(); } }),
        h("div", { class: "hint" }, "Empty: use each kind's configured size, or the model's default. Set a multiple of 8 to force every batch output to that square size.")),
      h("div", { class: "field mt-4" }, h("label", { for: "b-pal" }, "Palette"),
        h("select", { id: "b-pal", onchange: (e) => { b.palette = e.target.value; keep(); } },
          h("option", { value: "", selected: !b.palette }, "Each group's own" + (m.groups.some((x) => x.palette) ? ` (${m.groups.filter((x) => x.palette).map((x) => x.label + ": " + x.palette).join(", ")})` : " (none set)")),
          h("option", { value: "none", selected: b.palette === "none" }, "No palette"),
          (S.palettes || []).map((p) => h("option", { value: p.id, selected: p.id === b.palette }, p.label + " for every sprite"))),
        h("div", { class: "hint" }, "Set a group's own palette in Models or on the Palettes page.")),
      h("div", { class: "field mt-4" }, h("label", { for: "b-lora" }, "LoRA"), h("select", { id: "b-lora", onchange: (e) => { b.lora = e.target.value; keep(); draw(); } }, loraOptions(m, b.lora)),
        h("div", { class: "hint" }, "Default: the epoch chosen with Use on the Train page. The ones added with Add are listed too, to batch with another epoch.")),
      h("div", { class: "row mt-5" },
        h("button", { class: "btn", onclick: plan }, "Preview the list"),
        h("button", { class: "btn primary", onclick: start, disabled: !loraFor(m, b.lora).ok,
          title: loraFor(m, b.lora).ok ? "" : "No LoRA installed for this model: see the note at the top" }, "Start the batch")));
  };
  async function plan() {
    planBox.innerHTML = "";
    planBox.append(h("p", { class: "muted" }, "Listing…"));
    const p = await attempt(() => api("/batch/plan", { body: b }));
    planBox.innerHTML = "";
    if (!p) return;
    const per = (S.catalog.speed && S.catalog.speed.sec_per_image) || 15;
    planBox.append(h("div", { class: "panel-head" }, h("h2", {}, `${p.todo.length} sprites to render`),
      h("span", { class: "muted small" }, p.done ? `${p.done} already done` : "", p.todo.length ? `, about ${fmtDur(p.todo.length * Number(b.count || 2) * per)} with SD 1.5` : "")),
      p.error ? h("div", { class: "note bad" }, p.error) : null,
      h("div", { class: "chips" }, p.todo.map((t) => h("span", { class: "tag mono" }, t))));
  }
  async function start() {
    const j = await attempt(() => api("/batch", { body: b }), "Batch queued");
    if (j) { side.innerHTML = ""; side.append(jobPanel(j.id, () => toast("Batch finished: see Results"))); }
  }
  draw();
};

// ---------------------------------------------------------------- Compare LoRAs

routes.loras = async (main) => {
  await loadCatalog();
  const m = Object.assign({ model: "", loras: [], strengths: "0.8 1.0", seed: 1000, tag: "" }, store.get("matrix", {}));
  const keep = () => store.set("matrix", m);
  const model = modelById(m.model);
  m.model = model.id;
  main.append(head("Compare LoRAs", "Render the same test subjects with several LoRA files and strengths, on the same seeds, to choose between them: per group of the model, a new design and a remaster of one of its sprites. One sheet per subject."));
  const layout = h("div", { class: "grid-form" });
  const form = h("div", { class: "panel" });
  const side = h("div", { class: "stack" });
  layout.append(form, side);
  main.append(layout);
  const loras = S.catalog.loras.filter((l) => l.name.startsWith(model.trigger));
  form.append(
    h("div", { class: "field" }, h("span", { class: "label" }, "Model"),
      h("div", { class: "chips" }, visibleModels().map((x) => h("button", { type: "button", class: "chip" + (x.id === m.model ? " on" : ""),
        onclick: () => { m.model = x.id; m.loras = []; keep(); $("#main").classList.add("is-loading"); route(); } }, x.label)))),
    h("div", { class: "field" }, h("span", { class: "label" }, `Its LoRA files (${model.trigger}…)`),
      loras.length ? loras.map((l) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: m.loras.includes(l.name),
        onchange: (e) => { m.loras = e.target.checked ? [...m.loras, l.name] : m.loras.filter((x) => x !== l.name); keep(); } }), h("span", { class: "mono" }, l.name)))
        : h("p", { class: "muted small" }, `No ${model.trigger} LoRA installed: train the model first.`),
      h("div", { class: "hint" }, "Add checkpoints from Train with the Add button to compare epochs.")),
    h("div", { class: "field" }, h("label", { for: "m-s" }, "Strengths"), h("input", { id: "m-s", type: "text", value: m.strengths, oninput: (e) => { m.strengths = e.target.value; keep(); } }),
      h("div", { class: "hint" }, "Separated by spaces, between 0.6 and 1.2.")),
    h("div", { class: "inline-fields mt-4" },
      h("div", { class: "field" }, h("label", { for: "m-seed" }, "Seed"), h("input", { id: "m-seed", type: "number", value: m.seed, oninput: (e) => { m.seed = e.target.value; keep(); } })),
      h("div", { class: "field" }, h("label", { for: "m-tag" }, "Name"), h("input", { id: "m-tag", type: "text", value: m.tag, placeholder: "date and time", oninput: (e) => { m.tag = e.target.value; keep(); } }))),
    h("div", { class: "mt-5" }, h("button", { class: "btn primary block", onclick: async () => {
      const n = m.loras.length * m.strengths.split(/[ ,]+/).filter(Boolean).length * 2 * model.groups.filter((g) => g.enabled).slice(0, 6).length * 2;
      const j = await attempt(() => api("/matrix", { body: m }), `Queued: ${n} images, about ${fmtDur(n * ((S.catalog.speed && S.catalog.speed.sec_per_image) || 15))}`);
      if (j) { side.innerHTML = ""; side.append(jobPanel(j.id, () => { location.hash = "#/results?path=" + encodeURIComponent(j.out); })); }
    } }, "Start the comparison")));
  const jobs = (await api("/jobs")).filter((j) => j.kind === "matrix");
  const live = jobs.find((j) => ["running", "queued"].includes(j.status));
  if (live) side.append(jobPanel(live.id, () => {}));
  const past = (await api("/results")).filter((r) => r.type === "matrix");
  side.append(h("div", { class: "panel" }, h("h2", {}, "Earlier comparisons"),
    past.length ? h("table", {}, h("tbody", {}, past.map((r) => h("tr", { class: "clickable", onclick: () => { location.hash = "#/results?path=" + encodeURIComponent(r.path); } },
      h("td", {}, r.title), h("td", { class: "muted small" }, `${r.count} sheets`), h("td", { class: "muted small" }, ago(r.mtime))))))
      : h("p", { class: "muted" }, "None yet.")));
};

// ---------------------------------------------------------------- LoRA files

routes.lorafiles = async (main) => {
  await loadCatalog();
  const state = Object.assign({ model: "", find: "", sort: "date", dir: 1 }, store.get("lorafiles", {}));
  const keep = () => store.set("lorafiles", state);
  const picked = new Set();
  const paging = { page: 0, size: store.get("lorafiles_size", 25) };
  let lastFilter = "";
  main.append(head("LoRA files", "Every LoRA in ComfyUI's models/loras: where it comes from, which one a model generates with, and what it was used for. Install, rename or delete them here."));
  const body = h("div", {});
  main.append(body);
  const load = async () => {
    const data = await api("/loras");
    body.innerHTML = "";
    const files = data.files;
    if (!data.dir_ok) {
      body.append(h("div", { class: "note warn" }, "ComfyUI's models/loras folder is not visible from here (Settings, ComfyUI folder)."));
      return;
    }
    const models = [...new Map(files.filter((f) => f.model).map((f) => [f.model, f.model_label])).entries()];
    const q = state.find.trim().toLowerCase();
    const shown = files.filter((f) => (!state.model || f.model === state.model || (state.model === "-" && !f.model)) && (!q || f.name.toLowerCase().includes(q)));
    const sorts = {
      // each sort is the natural order of its column: newest, A to Z, smallest epoch first, largest
      date: (a, b) => b.mtime - a.mtime,
      name: (a, b) => a.name.localeCompare(b.name),
      model: (a, b) => (a.model_label || "~").localeCompare(b.model_label || "~") || (a.epoch || 0) - (b.epoch || 0),
      base: (a, b) => String(a.base).localeCompare(String(b.base)) || a.name.localeCompare(b.name),
      epoch: (a, b) => (a.epoch ?? 1e9) - (b.epoch ?? 1e9) || a.name.localeCompare(b.name),
      size: (a, b) => b.size - a.size,
      results: (a, b) => (b.results || 0) - (a.results || 0),
    };
    const sortBy = (k) => { if (state.sort === k) state.dir = -(state.dir || 1); else { state.sort = k; state.dir = 1; } keep(); load(); };
    const th = (k, label, title) => h("th", { class: "sortable", title: (title ? title + ". " : "") + "Click to sort", "aria-sort": state.sort === k ? ((state.dir || 1) > 0 ? "ascending" : "descending") : "none", onclick: () => sortBy(k) },
      label + (state.sort === k ? ((state.dir || 1) > 0 ? " ▲" : " ▼") : ""));
    shown.sort((a, b) => (state.dir || 1) * (sorts[state.sort] || sorts.date)(a, b));
    const filterKey = [state.model, state.find, state.sort, state.dir].join("|");
    if (filterKey !== lastFilter) { paging.page = 0; lastFilter = filterKey; }
    const pg = pageOf(shown, paging);
    const total = files.reduce((n, f) => n + f.size, 0);
    const act = async (fn, msg) => { if (await attempt(fn, msg)) { await loadCatalog(); load(); } };
    body.append(h("div", { class: "row", style: { marginBottom: "12px", gap: "10px", flexWrap: "wrap" } },
      h("select", { "aria-label": "Model", style: { width: "auto" }, onchange: (e) => { state.model = e.target.value; keep(); busyWhile($("#main"), load); } },
        h("option", { value: "" }, "All models"),
        models.map(([id, label]) => h("option", { value: id, selected: id === state.model }, label)),
        files.some((f) => !f.model) ? h("option", { value: "-", selected: state.model === "-" }, "No model") : null),
      h("input", { type: "search", placeholder: "Find a name", style: { width: "220px" }, value: state.find, "aria-label": "Find", oninput: (e) => { state.find = e.target.value; keep(); }, onchange: () => load() }),
      h("select", { "aria-label": "Sort", style: { width: "auto" }, onchange: (e) => { state.sort = e.target.value; state.dir = 1; keep(); load(); } },
        [["date", "Date"], ["name", "Name"], ["model", "Model, then epoch"], ["base", "Base"], ["epoch", "Epoch"], ["size", "Size"], ["results", "Results"]].map(([v, t]) => h("option", { value: v, selected: v === state.sort }, t))),
      h("span", { class: "muted small", style: { marginLeft: "auto" } }, `${files.length} files, ${fmtMB(total)}` + (data.disk_free != null ? `, ${(data.disk_free / 1073741824).toFixed(0)} GB free on the disk` : ""))));
    if (!shown.length) {
      body.append(h("p", { class: "muted" }, files.length ? "No file matches." : "No LoRA installed yet: train a model, then Use an epoch on the Train page."));
      return;
    }
    for (const n of [...picked]) if (!files.some((f) => f.name === n)) picked.delete(n);
    const sel = files.filter((f) => picked.has(f.name));
    const modelsPicked = [...new Set(sel.map((f) => f.model))];
    body.append(h("div", { class: "row", style: { marginBottom: "8px", gap: "8px", minHeight: "30px" } },
      sel.length ? [
        h("span", { class: "small" }, `${sel.length} selected`),
        h("button", { class: "btn sm", disabled: modelsPicked.length !== 1 || !modelsPicked[0], title: "Open Compare LoRAs with these files ticked (files of one model)",
          onclick: () => { store.set("matrix", Object.assign({ strengths: "0.8 1.0", seed: 1000, tag: "" }, store.get("matrix", {}), { model: modelsPicked[0], loras: sel.map((f) => f.name) })); location.hash = "#/loras"; } }, "Compare"),
        h("button", { class: "btn danger sm", onclick: async () => {
          const inUse = sel.filter((f) => f.in_use);
          const msg = `Delete ${sel.length} LoRA file(s) from ComfyUI? ${fmtMB(sel.reduce((n, f) => n + f.size, 0))} are freed. The trained checkpoints of the Train page are kept.` +
            (inUse.length ? ` ${inUse.map((f) => f.name).join(", ")} is what a model generates with: it will have no LoRA until you install another one.` : "");
          if (await askConfirm(msg, { danger: true, ok: "Delete", title: "Delete LoRA files" })) { const names = sel.map((f) => f.name); picked.clear(); act(() => api("/loras/delete", { body: { names } }), "Deleted"); }
        } }, "Delete"),
        h("button", { class: "btn ghost sm", onclick: () => { picked.clear(); load(); } }, "Clear")] : null));
    const allBox = h("input", { type: "checkbox", "aria-label": "Select all", checked: shown.every((f) => picked.has(f.name)), onchange: (e) => { shown.forEach((f) => (e.target.checked ? picked.add(f.name) : picked.delete(f.name))); load(); } });
    body.append(h("div", { class: "panel", style: { padding: 0, overflowX: "auto" } }, h("table", { class: "lora-table" },
      h("thead", {}, h("tr", {}, h("th", {}, allBox), th("name", "Name"), th("model", "Model"), th("base", "Base"), th("epoch", "Epoch"), th("date", "Date"), th("size", "Size"),
        th("results", "Results", "Result folders rendered with this file"), h("th", {}, ""))),
      h("tbody", {}, pg.rows.map((f) => h("tr", {},
        h("td", {}, h("input", { type: "checkbox", "aria-label": "Select " + f.name, checked: picked.has(f.name), onchange: (e) => { if (e.target.checked) picked.add(f.name); else picked.delete(f.name); load(); } })),
        h("td", {}, h("div", { class: "mono small" }, f.name), f.in_use ? h("span", { class: "tag ok", title: `The ${f.in_use} LoRA that ${f.model_label} generates with` }, `in use, ${f.in_use}`) : null),
        h("td", {}, f.model_label ? h("a", { href: "#/train/" + f.model }, f.model_label) : h("span", { class: "muted" }, "unknown")),
        h("td", {}, f.base),
        h("td", {}, f.epoch != null ? "epoch " + f.epoch : f.final ? "last epoch" : h("span", { class: "muted", title: "Copied outside the app, and the name has no epoch" }, "?")),
        h("td", {}, h("span", { class: "small", title: f.known ? `Created ${fmtTime(f.created)} (trained ${fmtTime(f.trained)}, installed ${fmtTime(f.installed_at)})` : "Created (the file's own date when the app first saw it)" }, fmtTime(f.created || f.mtime))),
        h("td", {}, h("span", { class: "muted small" }, fmtMB(f.size))),
        h("td", {}, f.results || f.gallery ? h("span", { class: "small", title: "Results rendered with it, and gallery images kept with it" }, String(f.results) + (f.gallery ? ` + ${f.gallery} in gallery` : "")) : h("span", { class: "muted" }, "0")),
        h("td", {}, h("div", { class: "row", style: { gap: "4px", justifyContent: "flex-end", flexWrap: "nowrap" } },
          f.model && !f.in_use ? h("button", { class: "btn primary sm", title: `Install as the ${f.base} LoRA that ${f.model_label} generates with`,
            onclick: () => act(() => api("/loras/use", { body: { name: f.name } }), "Installed as the one in use") }, "Use") : null,
          h("button", { class: "btn sm", disabled: !!f.in_use, title: f.in_use ? "The LoRA a model generates with keeps its name" : "Rename (results and gallery images follow)",
            onclick: async () => {
              const cur = f.name.replace(/\.safetensors$/, "");
              const to = await askText("Rename the LoRA", { input: "New name", value: cur, ok: "Rename" });
              if (to && to !== cur) act(() => api("/loras/rename", { body: { name: f.name, to } }), "Renamed");
            } }, "Rename"),
          h("button", { class: "btn danger sm", disabled: !!f.results || !!f.gallery, title: f.results || f.gallery ? "Results or gallery images still use it: delete them first" : "Delete this file",
            onclick: async () => {
              const msg = `Delete ${f.name} from ComfyUI? ${fmtMB(f.size)} are freed.` + (f.in_use ? ` It is what ${f.model_label} generates with: install another one afterwards.` : "");
              if (await askConfirm(msg, { danger: true, ok: "Delete", title: "Delete a LoRA file" })) { picked.delete(f.name); act(() => api("/loras/delete", { body: { names: [f.name] } }), "Deleted"); }
            } }, "Delete")))))))));
    const pgr = pager(shown.length, paging, () => { store.set("lorafiles_size", paging.size); load(); });
    if (pgr) body.append(pgr);
    body.append(h("p", { class: "hint" }, "Use copies a file as the one its model generates with (the file of each base model stays separate: SD 1.5, SDXL, or one added on the Base models page). Results counts the result folders rendered with the file, from their job notes, and the gallery images kept with it. A LoRA that results or gallery images still use cannot be deleted (renaming is fine: they follow the file), and installing a new LoRA over a name keeps the old file as name_<time>.safetensors."));
  };
  await load();
};

// ---------------------------------------------------------------- Models

routes.models = async (main, parts) => {
  await loadPalettes();
  await loadCatalog();
  if (parts[0]) return modelEditor(main, parts[0], parts[1] || "sprites");
  main.append(head("Models", "A model is one LoRA: its trigger word, its groups (teams, families...), its kinds (size classes), the words of each, and the sprites it learns from. Models belong to a project, one per game; the menu's project list shows one project at a time."));
  const templates = await api("/templates");
  const byProject = {};
  for (const m of visibleModels()) (byProject[m.project || "No project"] ||= []).push(m);
  if (!S.catalog.models.length) {
    main.append(h("div", { class: "empty" }, "No model yet. Start from a template set below, or create one."));
  }
  for (const [proj, ms] of Object.entries(byProject).sort()) {
    main.append(h("div", { class: "proj-head" }, proj));
    main.append(h("div", { class: "cards" }, ms.map((m) => h("a", { class: "panel model-card", href: "#/models/" + m.id },
      h("div", { class: "row between" }, h("h2", { style: { margin: 0 } }, m.label), h("span", { class: "tag mono" }, m.trigger)),
      h("p", { class: "small muted", style: { margin: "8px 0 0" } }, `${m.sprites} sprites, ${m.groups.length} group${m.groups.length === 1 ? "" : "s"}`,
        m.kinds.length ? `, ${m.kinds.length} kinds` : ""),
      h("p", { class: "small", style: { margin: "6px 0 0", color: "var(--muted)" } }, m.groups.map((g) => g.label).join(", ")),
      ownerBadge(m) ? h("p", { style: { margin: "8px 0 0" } }, ownerBadge(m)) : null))));
  }

  // new model
  const projects = projectsOf();
  const form = { id: "", label: "", trigger: "", from: "", groups: [], project: (S.project && S.project !== "No project" ? S.project : "") || (S.catalog.projects || [])[0] || "" };
  const groupChips = h("div", { class: "chips mt-2" });
  const drawGroupChips = () => {
    groupChips.innerHTML = "";
    if (!form.from.startsWith("copy:")) return;
    const src = S.catalog.models.find((x) => x.id === form.from.slice(5));
    if (!src) return;
    groupChips.append(h("span", { class: "label", style: { width: "100%" } }, "Keep only these groups (none: all)"),
      src.groups.map((g) => h("button", { type: "button", class: "chip" + (form.groups.includes(g.id) ? " on" : ""), onclick: () => {
        form.groups = form.groups.includes(g.id) ? form.groups.filter((x) => x !== g.id) : [...form.groups, g.id]; drawGroupChips();
      } }, g.label)));
  };
  const newPanel = h("div", { class: "panel" }, h("h2", {}, "New model"),
    h("div", { class: "field" }, h("label", { for: "nm-label" }, "Name"), h("input", { id: "nm-label", type: "text", placeholder: "Player units",
      oninput: (e) => {
        form.label = e.target.value;
        const id = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
        $("#nm-id").placeholder = id || "player_units"; $("#nm-trigger").placeholder = "px" + id.replace(/_/g, "").slice(0, 22);
      } })),
    h("div", { class: "inline-fields mt-4" },
      h("div", { class: "field" }, h("label", { for: "nm-id" }, "Id (folder)"), h("input", { id: "nm-id", type: "text", placeholder: "player_units", oninput: (e) => { form.id = e.target.value; } })),
      h("div", { class: "field" }, h("label", { for: "nm-trigger" }, "Trigger word"), h("input", { id: "nm-trigger", type: "text", placeholder: "pxplayer", oninput: (e) => { form.trigger = e.target.value; } }))),
    h("div", { class: "field" }, h("label", { for: "nm-project" }, "Project"),
      projectSelect(form.project, (v) => { form.project = v; }, { id: "nm-project" })),
    h("div", { class: "field" }, h("label", { for: "nm-from" }, "Start from"),
      h("select", { id: "nm-from", onchange: (e) => { form.from = e.target.value; form.groups = []; drawGroupChips(); } },
        h("option", { value: "" }, "An empty model"),
        h("optgroup", { label: "A copy of a model's settings (no sprites)" }, S.catalog.models.map((m) => h("option", { value: "copy:" + m.id }, `${m.label} (${m.project || "no project"})`))),
        templates.map((t) => h("optgroup", { label: "Template: " + t.label }, t.models.map((m) => h("option", { value: `tpl:${t.id}/${m.id}` }, m.label)))))),
    groupChips,
    h("button", { class: "btn primary mt-4", onclick: async () => {
      const id = form.id || $("#nm-id").placeholder;
      const body = { id, label: form.label || id, trigger: form.trigger || $("#nm-trigger").placeholder, project: form.project };
      if (form.from.startsWith("copy:")) Object.assign(body, { copy: form.from.slice(5), groups: form.groups });
      if (form.from.startsWith("tpl:")) { body.template = form.from.slice(4); if (!form.trigger) delete body.trigger; }
      const r = await attempt(() => api("/models", { body }), "Model created");
      if (r) { await loadCatalog(); location.hash = "#/models/" + id; }
    } }, "Create the model"));

  // template sets
  const tplPanel = h("div", { class: "panel" }, h("h2", {}, "Template sets"),
    h("p", { class: "small muted" }, "Ready-made models to start a project from. Adding a set creates its models that do not exist yet; then add sprites to each."),
    templates.map((t) => {
      const missing = t.models.filter((m) => !m.exists);
      return h("div", { class: "set" }, h("div", { class: "row between" }, h("strong", {}, t.label),
        missing.length ? h("button", { class: "btn sm", onclick: async () => {
          const project = await askText(`Add ${t.label}`, { input: "Project for these models", value: S.project && S.project !== "No project" ? S.project : "My game", ok: "Add the models" });
          if (project === null) return;
          const r = await attempt(() => api(`/templates/${t.id}/add`, { body: { project } }));
          if (r) { toast(`${r.created.length} models added`); await loadCatalog(); route(); }
        } }, `Add ${missing.length} model${missing.length === 1 ? "" : "s"}`) : h("span", { class: "muted small" }, "all added")),
        h("p", { class: "small muted", style: { margin: "4px 0 0" } }, t.description),
        h("p", { class: "small", style: { margin: "4px 0 0" } }, t.models.map((m) => m.label + (m.exists ? " ✓" : "")).join(", ")));
    }));

  // import a model file
  const imp = { project: S.project || "", asTemplate: false };
  const fileIn = h("input", { type: "file", accept: ".json,application/json", onchange: async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    let data;
    try { data = JSON.parse(await f.text()); } catch (_) { return toast("That file is not JSON.", true); }
    const r = await attempt(() => api("/models/import", { body: { data, project: imp.project, save_template: imp.asTemplate, template_name: f.name.replace(/\.json$/, "") } }));
    if (r) { toast(`Imported: ${r.created.join(", ")}`); await loadCatalog(); route(); }
  } });
  const impPanel = h("div", { class: "panel" }, h("h2", {}, "Import a model file"),
    h("p", { class: "small muted" }, "A model exported from Sprite Studio (Settings tab → Export), here or on another machine: its groups, kinds, words and settings, without sprites."),
    h("div", { class: "field" }, h("label", {}, "Into the project"), projectSelect("__keep__", (v) => { imp.project = v === "__keep__" ? "" : v; }, { keep: "The file's own" })),
    h("label", { class: "check small mt-3" }, h("input", { type: "checkbox", onchange: (e) => { imp.asTemplate = e.target.checked; } }), "Also keep it as a template"),
    h("div", { class: "mt-3" }, fileIn));

  main.append(h("div", { class: "proj-head" }, "Add models"), h("div", { class: "cards" }, newPanel, tplPanel, impPanel));

  // projects
  const plist = await api("/projects");
  const projPanel = h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Projects"),
    h("button", { class: "btn sm", onclick: async () => {
      const name = await askText("New project", { input: "Name", placeholder: "My project", ok: "Create" });
      if (name && await attempt(() => api("/projects", { body: { name } }), "Project created")) { await loadCatalog(); route(); }
    } }, "New project")),
    h("p", { class: "small muted" }, "A project groups the models of one project; the list at the top of the menu shows one at a time. Renaming moves its models with it; deleting one moves its models to another project (they are never deleted)."),
    h("table", {}, h("thead", {}, h("tr", {}, ["Project", "Models", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, plist.map((p) => {
        let dest = "";
        const others = plist.filter((x) => x.name !== p.name);
        if (!others.some((x) => x.name === "")) others.push({ name: "" });  // "No project" is always a place to move to
        return h("tr", {},
          h("td", {}, p.name ? h("b", {}, p.name) : h("span", { class: "muted" }, "No project")),
          h("td", { class: "small" }, p.models.length ? p.models.map((id) => (S.catalog.models.find((m) => m.id === id) || { label: id }).label).join(", ") : h("span", { class: "muted" }, "none yet")),
          h("td", { class: "nowrap" }, p.name ? h("div", { class: "row", style: { flexWrap: "nowrap" } },
            h("button", { class: "btn ghost sm", onclick: async () => {
              const name = await askText(`Rename ${p.name}`, { input: "New name", value: p.name, hint: "Its models follow. An existing project's name merges the two.", ok: "Rename" });
              if (!name || name === p.name) return;
              if (await attempt(() => api("/projects/rename", { body: { old: p.name, new: name } }), "Project renamed")) {
                if (S.project === p.name) { S.project = name; store.set("project", name); }
                await loadCatalog(); route();
              }
            } }, "Rename"),
            p.models.length ? h("select", { title: "Where its models go", onchange: (e) => { dest = e.target.value; } },
              others.map((o) => h("option", { value: o.name }, "move models to " + (o.name || "No project")))) : null,
            h("button", { class: "btn ghost danger sm", onclick: async () => {
              if (p.models.length && !dest) dest = (others[0] || { name: "" }).name;
              if (!(await askConfirm(`Delete the project ${p.name}?` + (p.models.length ? ` Its ${p.models.length} model(s) move to ${dest || "No project"}.` : ""), { danger: true, ok: "Delete", title: "Delete the project" }))) return;
              if (await attempt(() => api("/projects/delete", { body: { name: p.name, move_to: dest } }), "Project deleted")) {
                if (S.project === p.name) { S.project = ""; store.set("project", ""); }
                await loadCatalog(); route();
              }
            } }, "Delete")) : null));
      }))));
  main.append(h("div", { class: "proj-head" }, "Projects"), projPanel);
};

async function modelEditor(main, mid, tab) {
  let d = await api("/models/" + mid);
  let m = JSON.parse(JSON.stringify(d.model));
  let dirty = false;
  const tabs = [["sprites", "Sprites"], ["groups", "Groups and kinds"], ["previews", "Preview prompts"], ["settings", "Settings"], ["check", "Check"]];
  const headEl = h("div", {});
  const body = h("div", {});
  main.append(headEl, body);
  const drawHead = () => {
    headEl.innerHTML = "";
    headEl.append(head(m.label, null, ownerBadge(d), shareButton("model", mid, d, m.label, async () => { await reload(); draw(); }),
      h("a", { class: "btn ghost", href: "#/models" }, "All models"),
      d.access === "read" ? null : h("a", { class: "btn", href: "#/train/" + mid }, "Train it"), h("a", { class: "btn", href: "#/generate?model=" + mid }, "Generate")));
    if (d.access === "read") headEl.append(h("div", { class: "note warn mb-3" }, `${d.owner} shares this model with you to use: generate with it and look at its sprites. To change it, ask ${d.owner}, or make your own copy from Models → New model → A copy of a model.`));
    headEl.append(h("div", { class: "row mb-4" },
      seg(tabs.map(([id, label]) => ({ id, label })), tab, (t) => { history.replaceState(null, "", `#/models/${mid}/${t}`); tab = t; draw(); }),
      d.saved ? null : h("span", { class: "tag amber" }, "built-in defaults: saved on the first change")));
  };
  const reload = async () => { d = await api("/models/" + mid); m = JSON.parse(JSON.stringify(d.model)); dirty = false; await loadCatalog(); };
  const save = async (msg = "Model saved") => {
    const r = await attempt(() => api("/models/" + mid, { method: "PUT", body: m }), msg);
    if (r) { await reload(); draw(); }
    return r;
  };
  const saveBar = () => d.access === "read" ? null : h("div", { class: "row mt-4" },
    h("button", { class: "btn primary", onclick: () => save() }, "Save"),
    h("button", { class: "btn ghost", onclick: async () => { await reload(); draw(); } }, "Discard changes"),
    h("span", { class: "hint" }, "Saved changes apply to the next training set you build, and to generation at once."));

  // ---- sprites
  let filter = "all", search = "", selected = new Set();
  const uploadInto = { group: "", kind: "", folders: false };
  const drawSprites = () => {
    const ss = d.sprites;
    const count = (pred) => ss.filter(pred).length;
    const groupLabel = (id) => (m.groups.find((g) => g.id === id) || {}).label || id;
    const kindLabel = (id) => (m.kinds.find((k) => k.id === id) || {}).label || id;

    // adding sprites
    const fileIn = h("input", { type: "file", accept: "image/png,.zip,application/zip", multiple: true, hidden: true, onchange: (e) => upload([...e.target.files]) });
    const intoSel = h("select", { style: { width: "auto" }, onchange: (e) => { uploadInto.group = e.target.value; } },
      h("option", { value: "" }, "By their names"), m.groups.map((g) => h("option", { value: g.id, selected: g.id === uploadInto.group }, g.label)));
    const intoKind = m.kinds.length ? h("select", { style: { width: "auto" }, onchange: (e) => { uploadInto.kind = e.target.value; } },
      h("option", { value: "" }, "By their names"), m.kinds.map((k) => h("option", { value: k.id, selected: k.id === uploadInto.kind }, k.label))) : null;
    const drop = h("div", { class: "dropzone", tabindex: 0, onclick: () => fileIn.click(), onkeydown: (e) => { if (e.key === "Enter") fileIn.click(); } },
      h("strong", {}, "Drop PNG sprites or a zip of them here"), h("span", { class: "muted small" }, " or click to choose them. They are put in groups and kinds by their names (the patterns of Groups and kinds); change it below."));
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); upload([...e.dataTransfer.files].filter((f) => /\.(png|zip)$/i.test(f.name))); });
    const imp = { root: "game", glob: "", prefix: "", group: "" };
    const add = h("div", { class: "panel", hidden: d.access === "read" }, h("div", { class: "panel-head" }, h("h2", {}, "Add sprites"),
      m.imports.length ? h("button", { class: "btn", onclick: async () => {
        const r = await attempt(() => api(`/models/${mid}/import`, { body: {} }));
        if (r) { toast(r.imported.length ? `${r.imported.length} sprites imported` : "Nothing new to import"); await reload(); draw(); }
      } }, "Import from the source folders") : null),
      fileIn, h("div", { class: "row mb-3" }, h("span", { class: "label" }, "New sprites go into the group"), intoSel,
        intoKind ? [h("span", { class: "label" }, "kind"), intoKind] : null), drop,
      h("label", { class: "check small mt-2" }, h("input", { type: "checkbox", checked: uploadInto.folders, onchange: (e) => { uploadInto.folders = e.target.checked; } }),
        "Zip files: put each sub-folder's name in front of its sprites' names (icons/map/x.png becomes map_x.png)"),
      h("details", { class: "mt-3" }, h("summary", { class: "label", style: { cursor: "pointer" } }, "Import from a source folder of the server"),
        h("div", { class: "inline-fields mt-3" },
          h("div", { class: "field" }, h("label", {}, "Source folder"), h("select", { onchange: (e) => { imp.root = e.target.value; } },
            Object.entries(S.catalog.sources || {}).map(([k, v]) => h("option", { value: k, selected: k === imp.root, title: v }, k)))),
          h("div", { class: "field" }, h("label", {}, "Files"), h("input", { type: "text", placeholder: "units/*_128.png", oninput: (e) => { imp.glob = e.target.value; } })),
          h("div", { class: "field" }, h("label", {}, "Name prefix"), h("input", { type: "text", placeholder: "none", oninput: (e) => { imp.prefix = e.target.value; } })),
          h("div", { class: "field" }, h("label", {}, "Into group"), h("select", { onchange: (e) => { imp.group = e.target.value; } },
            h("option", { value: "" }, "By name"), m.groups.map((g) => h("option", { value: g.id }, g.label))))),
        h("button", { class: "btn sm mt-3", onclick: async () => {
          if (!imp.glob) return toast("Give the files to import, e.g. units/*_128.png", true);
          const r = await attempt(() => api(`/models/${mid}/import`, { body: imp }));
          if (r) { toast(`${r.imported.length} sprites imported`); await reload(); draw(); }
        } }, "Import")));

    // filter and grid
    const shown = ss.filter((s) => (filter === "all" || (filter === "none" && !s.group) || (filter === "excluded" && s.exclude) || s.group === filter)
      && s.name.toLowerCase().includes(search.toLowerCase()));
    const chips = [["all", `All ${ss.length}`], ...m.groups.map((g) => [g.id, `${g.label} ${count((s) => s.group === g.id)}`]),
      ["none", `No group ${count((s) => !s.group)}`], ["excluded", `Left out ${count((s) => s.exclude)}`]];
    const gridEl = h("div", { class: "sprite-grid" }, shown.map((s) => {
      const on = selected.has(s.name);
      return h("div", { class: "scard" + (on ? " on" : "") + (s.trained ? "" : " off"), tabindex: 0, title: s.caption || "not learned: no group, group off, or left out",
        onclick: () => { on ? selected.delete(s.name) : selected.add(s.name); drawSprites(); },
        onkeydown: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.target.click(); } } },
        h("div", { class: "simg " + ltClass() }, h("img", { class: "px", src: fileUrl(s.path), alt: "", loading: "lazy" })),
        h("div", { class: "sname mono" }, s.name.replace(/\.png$/, "")),
        h("div", { class: "sbadges" },
          s.group ? h("span", { class: "tag" + (s.auto.group ? "" : " amber"), title: s.auto.group ? "by name" : "set by hand" }, groupLabel(s.group)) : h("span", { class: "tag err-text" }, "no group"),
          s.kind ? h("span", { class: "tag" + (s.auto.kind ? "" : " amber") }, kindLabel(s.kind)) : null,
          s.exclude ? h("span", { class: "tag err-text" }, "left out") : null),
        s.words ? h("div", { class: "swords" }, s.words) : null);
    }));
    const sel = [...selected];
    const one = sel.length === 1 ? ss.find((s) => s.name === sel[0]) : null;
    const act = (bodyExtra, msg) => attempt(() => api(`/models/${mid}/sprites`, { body: Object.assign({ names: sel }, bodyExtra) }), msg).then(async (r) => { if (r) { await reload(); draw(); } });
    let wordsVal = one ? one.words : "";
    const bar = sel.length ? h("div", { class: "selbar" },
      h("strong", {}, `${sel.length} selected`),
      h("select", { onchange: (e) => act({ group: e.target.value === "__auto" ? null : e.target.value }, "Group set") },
        h("option", { value: "" }, "Group…"), h("option", { value: "__auto" }, "By name"), m.groups.map((g) => h("option", { value: g.id }, g.label))),
      m.kinds.length ? h("select", { onchange: (e) => act({ kind: e.target.value === "__auto" ? null : e.target.value }, "Kind set") },
        h("option", { value: "" }, "Kind…"), h("option", { value: "__auto" }, "By name"), m.kinds.map((k) => h("option", { value: k.id }, k.label))) : null,
      h("input", { type: "text", placeholder: "own words (empty: from the name)", value: wordsVal, style: { width: "220px" }, oninput: (e) => { wordsVal = e.target.value; } }),
      h("button", { class: "btn sm", onclick: () => act({ words: wordsVal.trim() ? wordsVal.trim() : null }, "Words set") }, "Set words"),
      h("button", { class: "btn sm", onclick: () => act({ exclude: true }, "Left out of training") }, "Leave out"),
      h("button", { class: "btn sm", onclick: () => act({ exclude: null }, "Back in training") }, "Put back"),
      h("button", { class: "btn danger sm", onclick: async () => {
        if (!(await askConfirm(`Remove ${sel.length} sprite(s) from the model? (They go to sprites/.trash.)`, { danger: true, ok: "Remove", title: "Remove sprites" }))) return;
        if (await attempt(() => api(`/models/${mid}/sprites`, { method: "DELETE", body: { names: sel } }), "Removed")) { selected.clear(); await reload(); draw(); }
      } }, "Remove"),
      h("button", { class: "btn ghost sm", onclick: () => { selected.clear(); drawSprites(); } }, "Clear")) : null;
    body.innerHTML = "";
    body.append(add, h("div", { class: "panel" },
      h("div", { class: "row between mb-3" },
        h("div", { class: "chips" }, chips.map(([id, label]) => h("button", { type: "button", class: "chip" + (id === filter ? " on" : ""), onclick: () => { filter = id; drawSprites(); } }, label))),
        h("div", { class: "row" },
          h("input", { type: "text", placeholder: "Filter by name", value: search, style: { width: "180px" }, oninput: (e) => { search = e.target.value; drawSprites(); setTimeout(() => { const i = body.querySelector("input[placeholder='Filter by name']"); if (i) { i.focus(); i.setSelectionRange(search.length, search.length); } }); } }),
          h("button", { class: "btn ghost sm", onclick: () => { shown.forEach((s) => selected.add(s.name)); drawSprites(); } }, "Select all shown"),
          h("button", { class: "btn ghost sm", title: "Finds the sprites that are the same image under different names and keeps one of each", onclick: async () => {
            const r = await attempt(() => api(`/models/${mid}/duplicates`, { body: {} }));
            if (!r) return;
            const extra = r.groups.reduce((n, g) => n + g.length - 1, 0);
            if (!extra) return toast("No duplicates: every sprite is a different image");
            const list = r.groups.slice(0, 6).map((g) => g.join(" = ")).join("\n") + (r.groups.length > 6 ? `\n… and ${r.groups.length - 6} more` : "");
            if (!(await askConfirm(`${extra} duplicate sprite(s) in ${r.groups.length} set(s). The first name of each set is kept, the others go to sprites/.trash.\n\n${list}`, { danger: true, ok: "Remove duplicates", title: "Remove duplicates" }))) return;
            if (await attempt(() => api(`/models/${mid}/duplicates`, { body: { remove: true } }), "Duplicates removed")) { selected.clear(); await reload(); draw(); }
          } }, "Remove duplicates"),
          h("button", { class: "btn ghost sm", title: "Selects the sprites whose shading is brighter at the bottom than at the top", onclick: async () => {
            const r = await attempt(() => api(`/models/${mid}/lighting`));
            if (!r) return;
            const below = r.filter((x) => x.top < -0.3).map((x) => x.name);
            selected = new Set(below);
            toast(below.length ? `${below.length} sprites look lit from below: selected` : "No sprite looks lit from below");
            drawSprites();
          } }, "Find sprites lit from below"))),
      bar,
      one ? h("p", { class: "small mono muted", style: { margin: "8px 0" } }, one.caption || "Not learned (no group, its group is off, or left out).") : null,
      ss.length ? gridEl : h("div", { class: "empty" }, "No sprites yet: drop some above", m.imports.length ? ", or import them from the source folders." : ".")));
  };
  const upload = async (files) => {
    if (!files.length) return;
    let saved = 0, skipped = [];
    for (const z of files.filter((f) => /\.zip$/i.test(f.name))) {
      const r = await attempt(() => readFile(z).then((data) => api(`/models/${mid}/upload-zip`, { body: { data, folders: uploadInto.folders, group: uploadInto.group } })));
      if (r) { saved += r.saved.length; skipped = skipped.concat(r.skipped); }
    }
    files = files.filter((f) => !/\.zip$/i.test(f.name));
    for (let i = 0; i < files.length; i += 20) {
      const batch = await Promise.all(files.slice(i, i + 20).map(async (f) => ({ name: f.name, data: await readFile(f) })));
      const r = await attempt(() => api(`/models/${mid}/upload`, { body: { files: batch, group: uploadInto.group, kind: uploadInto.kind } }));
      if (r) { saved += r.saved.length; skipped = skipped.concat(r.skipped); }
    }
    toast(`${saved} sprite${saved === 1 ? "" : "s"} added` + (skipped.length ? `, ${skipped.length} skipped (${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? "…" : ""})` : ""), !saved);
    await reload();
    draw();
  };

  // ---- groups and kinds
  const cell = (obj, key, opts = {}) => h("input", { type: opts.type || "text", value: obj[key] ?? "", placeholder: opts.ph || "", class: opts.mono ? "mono" : "", step: opts.step, min: opts.min, max: opts.max,
    style: { minWidth: opts.w || "80px" }, oninput: (e) => { obj[key] = opts.type === "number" ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value; dirty = true; } });
  const drawGroups = () => {
    const counts = {};
    d.sprites.forEach((s) => { counts[s.group] = (counts[s.group] || 0) + 1; });
    body.innerHTML = "";
    const gt = h("table", {}, h("thead", {}, h("tr", {}, ["On", "Id", "Label", "Words in every caption", "Keywords", "File name pattern", "Own words from", "Format", "Palette", "Sprites", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, m.groups.map((g, i) => h("tr", {},
        h("td", {}, h("input", { type: "checkbox", checked: g.enabled, title: "Learned, and offered by Generate", onchange: (e) => { g.enabled = e.target.checked; dirty = true; } })),
        h("td", {}, cell(g, "id", { mono: true, w: "110px" })), h("td", {}, cell(g, "label", { w: "120px" })),
        h("td", {}, cell(g, "words", { w: "170px", ph: "red team" })), h("td", {}, cell(g, "keywords", { w: "170px", ph: "optional" })),
        h("td", {}, cell(g, "pattern", { mono: true, w: "150px", ph: "_red_" })), h("td", {}, cell(g, "name_pattern", { mono: true, w: "150px", ph: "^(.+)$" })),
        h("td", {}, cell(g, "name_format", { w: "80px", ph: "{}" })),
        h("td", {}, h("select", { title: "Put on everything generated for this group (Palettes page)", onchange: (e) => { g.palette = e.target.value; dirty = true; } },
          h("option", { value: "" }, "None"), (S.palettes || []).map((p) => h("option", { value: p.id, selected: p.id === g.palette }, p.label)),
          g.palette && !(S.palettes || []).some((p) => p.id === g.palette) ? h("option", { value: g.palette, selected: true }, g.palette + " (missing)") : null)),
        h("td", { class: "muted small" }, String(counts[g.id] || 0)),
        h("td", {}, iconBtn("x", "Remove this group", () => { m.groups.splice(i, 1); dirty = true; drawGroups(); }))))));
    const kt = h("table", {}, h("thead", {}, h("tr", {}, ["Id", "Label", "Words in every caption", "Keywords", "Words to avoid", "Final size (px)", "Fill (%)", "Tile", "Keep edge (px)", "File name pattern", "Remaster distance", "Second pass", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, m.kinds.map((k, i) => h("tr", {},
        h("td", {}, cell(k, "id", { mono: true, w: "110px" })), h("td", {}, cell(k, "label", { w: "120px" })),
        h("td", {}, cell(k, "words", { w: "170px", ph: "small fighter" })), h("td", {}, cell(k, "keywords", { w: "170px", ph: "optional" })),
        h("td", {}, cell(k, "negative", { w: "150px", ph: "optional" })), h("td", {}, cell(k, "size", { type: "number", w: "70px" })),
        h("td", { title: "New sprites: how much of the canvas the longest side takes, 50 to 100 (0: the model's setting)" }, cell(k, "fill", { type: "number", w: "70px", ph: "0" })),
        h("td", {}, h("input", { type: "checkbox", checked: !!k.tile, title: "Opaque tiles (floors, walls) in full colour: no background removal, no colour limit, no outline", onchange: (e) => { k.tile = e.target.checked; dirty = true; } })),
        h("td", { title: "Tiles: a remaster keeps the original's outer pixels, so tiles that join still join (0: none, up to 64)" }, cell(k, "edge", { type: "number", w: "70px", ph: "0" })),
        h("td", {}, cell(k, "pattern", { mono: true, w: "150px", ph: "^small_" })), h("td", {}, cell(k, "denoise", { type: "number", w: "80px", step: 0.01, min: 0.3, max: 0.95 })),
        h("td", {}, h("input", { type: "checkbox", checked: k.passes >= 2, title: "Render this kind a second time at twice the size, so its pixels are big enough to be drawn cleanly. For kinds above 64 px with SD 1.5 (see the Check tab). About four times slower per image.", onchange: (e) => { k.passes = e.target.checked ? 2 : 1; dirty = true; } })),
        h("td", {}, iconBtn("x", "Remove this kind", () => { m.kinds.splice(i, 1); dirty = true; drawGroups(); }))))));
    body.append(
      h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Groups"),
        h("button", { class: "btn sm", onclick: () => { m.groups.push({ id: "group" + (m.groups.length + 1), label: "New group", words: "", keywords: "", pattern: ".", name_pattern: "", name_format: "{}", enabled: true }); dirty = true; drawGroups(); } }, "Add a group")),
        h("p", { class: "small muted" }, "The main axis: a team, a family of items. Its words and keywords go into every caption of its sprites, and into the prompt when you generate for it. A sprite joins the first group whose pattern (a regular expression on the file name) matches, unless you set it by hand in Sprites. \"Own words from\": a pattern whose first (bracket) part becomes the sprite's own words, e.g. the item's name."),
        h("div", { class: "table-wrap" }, gt)),
      h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Kinds"),
        h("button", { class: "btn sm", onclick: () => { m.kinds.push({ id: "kind" + (m.kinds.length + 1), label: "New kind", words: "", keywords: "", negative: "", size: m.size, pattern: ".", denoise: 0.7 }); dirty = true; drawGroups(); } }, "Add a kind")),
        h("p", { class: "small muted" }, "Optional second axis: a size class. Its words go into the captions too; its size sets the pixel grid of training and the size of what is generated. A model without kinds uses each sprite's own size."),
        m.kinds.length ? h("div", { class: "table-wrap" }, kt) : h("p", { class: "muted" }, "No kinds."),
        m.kinds.some((k) => !k.tile && Number(k.size) > 200) ? h("div", { class: "hint mt-2" }, "A sprite rarely needs more than about 200 px. Smaller sprites keep the pixel-art look, are quicker to train and are easier for the model to get right.") : null),
      saveBar());
  };

  // ---- previews
  // m.previews stays a list of lines ("prompt --n words to avoid"); the page edits them as rows.
  const drawPreviews = () => {
    body.innerHTML = "";
    const split = (line) => { const i = line.indexOf(" --n "); return i < 0 ? { text: line.trim(), avoid: "" } : { text: line.slice(0, i).trim(), avoid: line.slice(i + 5).trim() }; };
    const rows = (m.previews || []).filter((l) => l.trim()).map(split);
    const sync = () => { m.previews = rows.map((r) => r.text.trim() + (r.avoid.trim() ? " --n " + r.avoid.trim() : "")).filter((l) => l.trim()); dirty = true; };
    const list = h("div", {});
    const startsRight = (t) => t.trim().split(/[\s,]+/)[0] === m.trigger;
    // The prompt with the trigger word first: a first word that looks like a stale or mistyped trigger
    // (one word, repeated or close to the trigger) is replaced; anything else gets the trigger put in front.
    const fixedStart = (t) => {
      const parts = t.trim().split(",").map((x) => x.trim()).filter(Boolean);
      const first = parts[0] || "";
      const stale = /^[a-z0-9_]+$/i.test(first) && parts.length > 1 &&
        (parts[1].toLowerCase().startsWith(first.toLowerCase()) || m.trigger.startsWith(first) || first.startsWith(m.trigger.slice(0, 2)));
      return [m.trigger, ...(stale ? parts.slice(1) : parts)].join(", ");
    };
    const wrong = () => rows.filter((r) => r.text.trim() && !startsRight(r.text));
    const fixBar = h("div", {});
    const drawFixBar = () => {
      fixBar.innerHTML = "";
      const bad = wrong();
      if (!bad.length) return;
      fixBar.append(h("div", { class: "note warn", style: { display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap", marginBottom: "10px" } },
        h("span", {}, `${bad.length} prompt${bad.length === 1 ? " does" : "s do"} not start with the trigger word ${m.trigger}.`),
        h("button", { class: "btn primary sm", onclick: async () => {
          const cut = (s) => (s.length > 70 ? s.slice(0, 70) + "…" : s);
          const lines = bad.map((r) => `${cut(r.text.trim())}\n  →  ${cut(fixedStart(r.text))}`).join("\n\n");
          if (!(await askConfirm(`These starts will change (the rest of each prompt is kept):\n\n${lines}`, { ok: `Fix ${bad.length}`, title: "Put the trigger word first" }))) return;
          bad.forEach((r) => { r.text = fixedStart(r.text); });
          sync(); drawRows(); toast(`${bad.length} prompt${bad.length === 1 ? "" : "s"} fixed. Save to keep them.`);
        } }, `Auto-fix ${bad.length}`)));
    };
    const drawRows = () => {
      drawFixBar();
      list.innerHTML = "";
      if (!rows.length) list.append(h("p", { class: "muted" }, "No prompt of your own: training uses the automatic ones (see below)."));
      rows.forEach((r, i) => {
        const check = h("span", { class: "small" });
        const paint = () => {
          check.innerHTML = "";
          if (!r.text.trim()) return;
          if (startsRight(r.text)) check.append(h("span", { class: "tag ok" }, "starts with " + m.trigger));
          else check.append(h("span", { class: "tag amber", title: "The captions the LoRA learned start with its trigger word" }, "should start with " + m.trigger), " ",
            h("button", { class: "btn sm", onclick: () => { r.text = fixedStart(r.text); sync(); drawRows(); } }, "Fix"));
        };
        const ta = h("textarea", { rows: 3, class: "mono", oninput: (e) => { r.text = e.target.value; sync(); paint(); } }, r.text);
        const avoid = h("input", { type: "text", value: r.avoid, placeholder: "e.g. organic, creature, animal",
          oninput: (e) => { r.avoid = e.target.value; sync(); } });
        const move = (to) => () => { if (to < 0 || to >= rows.length) return; rows.splice(to, 0, rows.splice(i, 1)[0]); sync(); drawRows(); };
        list.append(h("div", { class: "panel", style: { padding: "12px 14px", marginBottom: "10px" } },
          h("div", { class: "row between mb-2" },
            h("div", { class: "row" }, h("strong", {}, "Prompt " + (i + 1)), i < 2 ? h("span", { class: "tag", title: "The previews rendered afterwards (Train page) use the first 2 prompts" }, "rendered afterwards") : null, check),
            h("div", { class: "row", style: { gap: "4px" } },
              h("button", { class: "btn ghost sm", title: "Move up", disabled: i === 0, onclick: move(i - 1) }, "↑"),
              h("button", { class: "btn ghost sm", title: "Move down", disabled: i === rows.length - 1, onclick: move(i + 1) }, "↓"),
              h("button", { class: "btn ghost danger sm", onclick: () => { rows.splice(i, 1); sync(); drawRows(); } }, "Remove"))),
          ta, h("div", { class: "field mt-2" }, h("label", {}, "Words to avoid (optional)"), avoid)));
        paint();
      });
    };
    // a prompt built from a group and a kind, the way the training captions are
    const pick = { group: (m.groups.find((g) => g.enabled) || m.groups[0] || {}).id || "", kind: (m.kinds[0] || {}).id || "" };
    const adder = h("div", { class: "row", style: { flexWrap: "wrap", gap: "8px", alignItems: "flex-end" } },
      h("div", { class: "field" }, h("label", {}, "Group"), h("select", { onchange: (e) => { pick.group = e.target.value; } },
        m.groups.map((g) => h("option", { value: g.id, selected: g.id === pick.group }, g.label)))),
      m.kinds.length ? h("div", { class: "field" }, h("label", {}, "Kind"), h("select", { onchange: (e) => { pick.kind = e.target.value; } },
        m.kinds.map((k) => h("option", { value: k.id, selected: k.id === pick.kind }, k.label)))) : null,
      h("button", { class: "btn", onclick: async () => {
        const r = await attempt(() => api(`/models/${mid}/prompt?group=${encodeURIComponent(pick.group)}&kind=${encodeURIComponent(pick.kind)}`));
        if (r) { rows.push({ text: r.prompt, avoid: "" }); sync(); drawRows(); }
      } }, "Add a prompt for them"));
    body.append(h("div", { class: "panel" },
      h("h2", {}, "Preview prompts"),
      h("p", { class: "small muted", style: { maxWidth: "80ch" } }, "Test prompts for training: each is one row of the checkpoint grid on the Train page, drawn at every saved epoch with the same seed, so the columns can be compared. Write new designs the training set does not contain, to see the style rather than copies."),
      h("p", { class: "small muted", style: { maxWidth: "80ch" } }, "Write them like the training captions: the trigger word " + m.trigger + " first, then the group's and kind's words, then what it looks like. A good set has one prompt per kind. Previews rendered afterwards use the first 2."),
      fixBar, list,
      h("div", { class: "row", style: { gap: "8px", marginTop: "4px" } },
        h("button", { class: "btn", onclick: () => { rows.push({ text: m.trigger + ", ", avoid: "" }); sync(); drawRows(); } }, "Add an empty prompt")),
      h("div", { class: "mt-4" }, h("div", { class: "label" }, "Or build one from a group and a kind"), adder),
      h("details", { class: "mt-4" }, h("summary", { class: "label", style: { cursor: "pointer" } }, "The automatic prompts (used when the list above is empty)"),
        h("p", { class: "small muted" }, "One per enabled group (up to 8), each with a kind that group has, and no sprite's own words."),
        d.auto_previews.map((p) => h("p", { class: "small mono" }, p.prompt)),
        h("button", { class: "btn sm", onclick: () => { rows.splice(0, rows.length, ...d.auto_previews.map((p) => split(p.prompt))); sync(); drawRows(); } }, "Copy them into the list to edit")),
      saveBar()));
    drawRows();
  };

  // ---- settings
  const drawSettings = () => {
    body.innerHTML = "";
    const field = (label, key, hint, opts = {}) => h("div", { class: "field" }, h("label", {}, label), cell(m, key, opts), hint ? h("div", { class: "hint" }, hint) : null);
    const impTa = h("textarea", { rows: 5, class: "mono", oninput: (e) => { try { m.imports = JSON.parse(e.target.value); impTa.style.borderColor = ""; dirty = true; } catch (_) { impTa.style.borderColor = "var(--err)"; } } },
      JSON.stringify(m.imports, null, 1));
    body.append(h("div", { class: "grid-2" },
      h("div", { class: "panel" }, h("h2", {}, "Model"),
        field("Name", "label"),
        h("div", { class: "field" }, h("label", {}, "Project"),
          projectSelect(m.project || "", (v) => { m.project = v; dirty = true; }),
          h("div", { class: "hint" }, "Projects are managed at the bottom of the Models page (new, rename, delete).")),
        field("Trigger word", "trigger", "The LoRA's word, first in every caption and prompt; also its file name (" + m.trigger + ".safetensors). Changing it means training again.", { mono: true }),
        field("Words at the end of every caption", "tail", "e.g. top-down view, facing up"),
        h("div", { class: "inline-fields mt-4" },
          h("div", { class: "field" }, h("label", {}, "Colour words"), h("select", { onchange: (e) => { m.colour_words = e.target.value; dirty = true; } },
            h("option", { value: "hard", selected: m.colour_words !== "neutral" }, "Hard surface (metal, plating)"), h("option", { value: "neutral", selected: m.colour_words === "neutral" }, "Neutral (body, highlights)"))),
          h("div", { class: "field" }, h("label", {}, "Remaster colours from"), h("select", { onchange: (e) => { m.colours_from = e.target.value; dirty = true; } },
            h("option", { value: "group", selected: m.colours_from === "group" }, "The group (one look per group)"), h("option", { value: "self", selected: m.colours_from === "self" }, "The sprite itself")))),
        h("div", { class: "inline-fields mt-4" },
          field("Size without a kind (px)", "size", null, { type: "number" }), field("Repeats", "repeats", "0: automatic (about 300 steps per epoch)", { type: "number" })),
        field("Words to avoid", "negative", "added to the generator's negative prompt and to the training previews, e.g. lit from below, shadows on top"),
        field("Fill for new sprites (%)", "fill", "50 to 100: how much of the canvas a new sprite's longest side takes (100: edge to edge; 90 leaves 3 px each side on 64 px). 0: as the LoRA draws it. A kind's own Fill overrides it; remasters keep the original's size", { type: "number" }),
        h("div", { class: "inline-fields mt-4" },
          h("div", { class: "field" }, h("label", {}, "Symmetry of new designs"), h("select", { onchange: (e) => { m.mirror = e.target.value; dirty = true; } },
            [["auto", "Automatic (like the model's sprites)"], ["left", "Always (mirror the left half)"], ["right", "Always (mirror the right half)"], ["none", "Never"]].map(([v, t]) => h("option", { value: v, selected: (m.mirror || "auto") === v }, t))),
            h("div", { class: "hint" }, "A sprite generated from a description or a sketch is mirrored about its own middle. Remasters follow their original.")),
          field("Colours kept", "colours", "the most colours a generated sprite keeps (2 to 256). 0: as many as the model's own sprites use", { type: "number" })),
        h("div", { class: "field" }, h("label", { class: "row", style: { gap: "8px" } },
          h("input", { type: "checkbox", checked: m.balance !== false, onchange: (e) => { m.balance = e.target.checked; dirty = true; } }), "Balance the training set"),
          h("div", { class: "hint" }, "Variants of one design, and the kinds with the most sprites, are seen less often in training, so neither takes over. Build the training set again after changing it.")),
        field("Relight for training (0 to 100)", "relight", "sprites whose shading is lit from below get their edges relit from the top in the training set (50 to 70 works well); build the training set again and retrain", { type: "number" }),
        field("Batches leave out", "batch_skip", "a pattern of file names, e.g. two-state art: _(armored|vulnerable)$", { mono: true }),
        saveBar()),
      h("div", { class: "stack" },
        h("div", { class: "panel" }, h("h2", {}, "Import rules"),
          h("p", { class: "small muted" }, "What \"Import from the source folders\" copies: root (game or input), glob, optional prefix, group and skip (a pattern)."), impTa),
        d.template ? h("div", { class: "panel" }, h("h2", {}, "Template settings"),
          h("p", { class: "small muted" }, "Puts the groups, kinds, words, previews and other settings back to the ones of the template this model comes from. The sprites and what you set on them by hand stay."),
          h("button", { class: "btn", onclick: async () => {
            if (!(await askConfirm("Replace this model's groups, kinds, words and settings with the template's ones? Its sprites stay.", { title: "Use the template's settings", ok: "Replace" }))) return;
            if (await attempt(() => api(`/models/${mid}/reset`, { body: {} }), "Built-in settings restored")) { await reload(); draw(); }
          } }, "Use the template's settings")) : null,
        h("div", { class: "panel" }, h("h2", {}, "Export"),
          h("p", { class: "small muted" }, "A file with this model's groups, kinds, words and settings (no sprites), to import on another machine or as a template for another game (Models → Import a model file)."),
          h("a", { class: "btn", href: `/api/models/${mid}/export`, download: `${mid}.json` }, "Export the model")),
        h("div", { class: "panel", hidden: d.access === "read" }, h("h2", {}, "Folder"), d.dir ? h("p", { class: "small mono muted" }, d.dir) : null,
          h("button", { class: "btn", style: { marginRight: "8px" }, title: "Change the model's id (its folder moves with it; results, LoRAs and the gallery follow)", onclick: async () => {
            const to = await askText("Rename the model", { input: "New id", value: mid, hint: "Lowercase letters, digits and _. Not while a job for it is queued or running.", ok: "Rename" });
            if (!to || to === mid) return;
            const r = await attempt(() => api(`/models/${mid}/rename`, { body: { to } }), "Renamed");
            if (r) { await loadCatalog(); location.hash = "#/models/" + to; }
          } }, "Rename this model"),
          h("button", { class: "btn danger", onclick: async () => {
            if (!(await askConfirm(`Delete the model ${m.label}? Its folder (sprites, training sets, checkpoints) is moved to .deleted, not erased.`, { danger: true, ok: "Delete", title: "Delete the model" }))) return;
            const r = await attempt(() => api("/models/" + mid, { method: "DELETE" }), "Model deleted");
            if (r) { await loadCatalog(); location.hash = "#/models"; }
          } }, "Delete this model")))));
  };

  // ---- check: what stands between this model and good sprites (pxmodel.py check)
  let checkBase = "sd15";
  const drawCheck = async () => {
    body.innerHTML = "";
    const list = h("div", { class: "stack" }, h("p", { class: "muted" }, "Checking…"));
    body.append(h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, "Check"),
        seg(((S.catalog && S.catalog.bases) || [{ id: "sd15", label: "SD 1.5" }, { id: "sdxl", label: "SDXL" }]).map((b) => ({ id: b.id, label: b.label })), checkBase, (v) => { checkBase = v; drawCheck(); })),
      h("p", { class: "muted small" }, "What would hold back the sprites this model makes: how big its pixels are for the base model, how long it trains, variants of the same design, words, the sprites themselves. Nothing is changed. Unsaved edits are not counted: save first."),
      list));
    const r = await attempt(() => api(`/models/${mid}/check?base=${checkBase}`));
    if (!r || tab !== "check") return;
    const cls = { problem: "bad", advice: "warn", ok: "ok" };
    const word = { problem: "Problem", advice: "Advice", ok: "Fine" };
    list.replaceChildren(
      h("p", {}, r.problems ? `${r.problems} problem${r.problems === 1 ? "" : "s"} to fix before training.` : "No problem found."),
      ...r.findings.map((f) => h("div", { class: "note " + cls[f.level] },
        h("strong", {}, `${word[f.level]} · ${f.topic}. `), f.text,
        f.fix ? h("div", { class: "mt-1" }, h("strong", {}, "What to do: "), f.fix) : null)));
  };

  const draw = () => {
    drawHead();
    ({ sprites: drawSprites, groups: drawGroups, previews: drawPreviews, settings: drawSettings, check: drawCheck }[tab] || drawSprites)();
  };
  const warn = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
  window.addEventListener("beforeunload", warn);
  onLeave(() => window.removeEventListener("beforeunload", warn));
  draw();
}

// ---------------------------------------------------------------- Base models

routes.bases = async (main) => {
  const box = h("div", { class: "stack" });
  main.append(head("Base models", "The checkpoints LoRAs are trained on and rendered with. A LoRA only works with the base model it was trained on, so each base keeps its own training sets and LoRA files. Only SD 1.5 and SDXL architectures can be trained here; other checkpoints (SD 2, SD 3, Flux...) are not supported."), box);
  let data = null;
  const admin = isAdmin();
  const reload = async () => { data = await api("/bases"); await loadCatalog(); draw(); };
  const act = async (fn, ok) => { if (await attempt(fn, ok)) await reload(); };
  const state = (b) => {
    const dl = b.download && ["running", "queued"].includes(b.download.status) ? b.download : null;
    if (dl) return h("span", { class: "tag amber" }, [h("a", { href: "#/jobs/" + dl.id }, dl.status === "queued" ? "waiting to download" : "downloading"), b.partial ? ` ${fmtBytes(b.partial)}` : ""]);
    if (b.installed) return h("span", { class: "tag ok" }, "installed " + fmtBytes(b.bytes));
    if (b.partial) return h("span", { class: "tag bad" }, `incomplete (${fmtBytes(b.partial)})`);
    return h("span", { class: "tag" }, "not installed");
  };
  const remove = async (b) => {
    const lines = [b.builtin ? `Erase the ${b.label} checkpoint (${fmtBytes(b.bytes)}) from ComfyUI? It can be downloaded again.`
      : `Remove ${b.label} from the list${b.bytes ? ` and erase its checkpoint (${fmtBytes(b.bytes)})` : ""}?`];
    if (b.trained.length) lines.push(`Models trained on it keep their training folders (${b.trained.join(", ")}); they just cannot render or train until the checkpoint is back.`);
    if (!(await askConfirm(lines.join("\n\n"), { danger: true, ok: b.builtin ? "Erase" : "Remove", title: "Remove a base model" }))) return;
    await act(() => api(`/bases/${b.id}/remove`, { body: { delete_file: true } }), "Removed");
  };
  const addFound = async (f) => {
    const label = await askText("Add a base model", { input: "Name (shown on the Train page)", value: f.file.replace(/\.safetensors$/, "").replace(/[_-]+/g, " "), ok: "Add" });
    if (label === null || label === undefined) return;
    await act(() => api("/bases/add", { body: { file: f.file, label } }), "Added");
  };
  const form = { label: "", url: "", file: "", arch: "sd15", sha256: "" };
  const addWeb = async (e) => {
    e.preventDefault();
    const r = await attempt(() => api("/bases/add", { body: Object.assign({ download: true }, form) }), "Added: downloading");
    if (r) { Object.assign(form, { label: "", url: "", file: "", sha256: "" }); await reload(); }
  };
  const draw = () => {
    const free = data.disk ? ` ${fmtBytes(data.disk.free)} free on that disk.` : "";
    box.replaceChildren(
      h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Installed and available"), h("span", { class: "muted small mono" }, data.dir)),
        !data.dir_ok ? h("div", { class: "note warn" }, "ComfyUI's checkpoints folder is not visible from here: check ComfyUI's folder in Settings.") : null,
        h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Base model", "Architecture", "State", "Used by", ""].map((t) => h("th", {}, t)))),
          h("tbody", {}, data.bases.map((b) => h("tr", {},
            h("td", {}, h("b", {}, b.label), h("div", { class: "faint small mono" }, b.file)),
            h("td", {}, `${b.arch === "sdxl" ? "SDXL" : "SD 1.5"}, ${b.res} px`),
            h("td", {}, state(b)),
            h("td", { class: "small" }, `${b.loras.length} LoRA file${b.loras.length === 1 ? "" : "s"}`, b.trained.length ? h("div", { class: "muted" }, "trained: " + b.trained.join(", ")) : null),
            h("td", { class: "nowrap" }, admin ? [
              !b.installed && b.url ? h("button", { class: "btn sm", type: "button", disabled: b.busy, onclick: () => act(() => api(`/bases/${b.id}/download`, { body: {} }), "Downloading") }, b.partial ? "Resume" : "Download") : null, " ",
              (b.installed || !b.builtin) ? h("button", { class: "btn ghost danger sm", type: "button", disabled: b.busy || b.loras.length > 0,
                title: b.loras.length ? "LoRA files were made with it: delete them first (LoRA files page)" : b.busy ? "A download or a training uses it" : "", onclick: () => remove(b) }, b.builtin ? "Erase file" : "Remove") : null] : null)))))),
        h("p", { class: "hint" }, "SD 1.5 and SDXL are always listed. A base added here gets its own LoRA names (<trigger>_<id>) and training folders, so it never overwrites another one." + free)),
      admin ? h("div", { class: "grid-2" },
        h("div", { class: "panel" }, h("h2", {}, "Found in ComfyUI"),
          data.found.length ? h("table", {}, h("tbody", {}, data.found.map((f) => h("tr", {},
            h("td", {}, h("span", { class: "mono small" }, f.file), h("div", { class: "faint small" }, fmtBytes(f.bytes))),
            h("td", {}, f.arch ? h("span", { class: "tag ok" }, f.arch === "sdxl" ? "SDXL" : "SD 1.5") : h("span", { class: "tag bad", title: "Not an SD 1.5 or SDXL checkpoint" }, "not supported")),
            h("td", {}, f.arch ? h("button", { class: "btn sm", type: "button", onclick: () => addFound(f) }, "Add") : null)))))
            : h("div", { class: "empty" }, "Every checkpoint in ComfyUI's folder is listed above."),
          h("p", { class: "hint" }, "Put a .safetensors checkpoint in ComfyUI's models/checkpoints and it shows up here. Its architecture is read from the file.")),
        h("form", { class: "panel", onsubmit: addWeb }, h("h2", {}, "Add from the web"),
          h("div", { class: "field" }, h("label", { for: "b-label" }, "Name"), h("input", { id: "b-label", type: "text", required: true, value: form.label, oninput: (e) => { form.label = e.target.value; } })),
          h("div", { class: "field" }, h("label", { for: "b-url" }, "Download address (https)"), h("input", { id: "b-url", type: "text", required: true, value: form.url, placeholder: "https://huggingface.co/.../model.safetensors", oninput: (e) => { form.url = e.target.value; } })),
          h("div", { class: "field" }, h("label", { for: "b-file" }, "File name in ComfyUI"), h("input", { id: "b-file", type: "text", required: true, value: form.file, placeholder: "model.safetensors", oninput: (e) => { form.file = e.target.value; } })),
          h("div", { class: "inline-fields" },
            h("div", { class: "field" }, h("label", { for: "b-arch" }, "Architecture"), h("select", { id: "b-arch", onchange: (e) => { form.arch = e.target.value; } }, [["sd15", "SD 1.5 (512 px)"], ["sdxl", "SDXL (1024 px)"]].map(([v, t]) => h("option", { value: v, selected: v === form.arch }, t)))),
            h("div", { class: "field" }, h("label", { for: "b-sha" }, "SHA-256 (optional)"), h("input", { id: "b-sha", type: "text", value: form.sha256, class: "mono", oninput: (e) => { form.sha256 = e.target.value; } }))),
          h("div", { class: "hint" }, "The file is checked after the download: it must really be of the chosen architecture, or it is erased. Check the model's licence before you use what it makes."),
          h("div", { class: "mt-4" }, h("button", { class: "btn primary", type: "submit" }, "Add and download")))) : null);
  };
  await reload();
  const live = autoRefresh({
    host: box,
    first: false,
    fetch: () => api("/bases"),
    every: () => (data && data.bases.some((b) => b.download && ["running", "queued"].includes(b.download.status)) ? 4000 : null),
    signature: (d) => JSON.stringify(d.bases.map((b) => [b.id, b.installed, b.partial, b.download && b.download.status])),
    rebuild: (d) => { data = d; draw(); },
  });
  live.adopt(data);
  onLeave(live.stop);
};
