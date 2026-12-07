// Sprite Studio front end: Palettes.
// Plain script loaded after app.js (which holds the helpers and the router).
"use strict";

// ---------------------------------------------------------------- Palettes

routes.palettes = async (main, parts) => {
  await loadCatalog();
  await loadPalettes();
  main.append(head("Palettes", "Colours, and a tuning, put on what is generated: lighten a group that comes out too dark, keep a project's colours, reuse another project's. Set a group's palette in Models (Groups) or below, or pick one for a single run on Generate and Batch.",
    h("button", { class: "btn", onclick: () => importInput.click() }, "Import a file"),
    h("button", { class: "btn primary", onclick: () => newFromGroup() }, "New palette")));
  const importInput = h("input", { type: "file", accept: ".hex,.gpl,.json,.txt,.png,.gif,.bmp", hidden: true });
  // readFile returns a promise of a data URL: import once it is read.
  importInput.onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const r = await attempt(() => readFile(f).then((data) => api("/palettes/import", { body: { name: f.name, data } })));
    if (r) { toast(`${r.label}: ${r.colours.length} colours imported`); current = r.id; await loadPalettes(); drawList(); drawEditor(); }
  };
  main.append(importInput);
  const layout = h("div", { class: "split" });
  const listPanel = h("div", { class: "panel" });
  const editor = h("div", { class: "stack" });
  layout.append(listPanel, editor);
  main.append(layout);
  let current = parts[0] || (S.palettes[0] && S.palettes[0].id) || "";
  let edit = null;
  let dirty = false;
  const sample = store.get("palSample", { model: "", group: "" });

  const drawList = () => {
    listPanel.innerHTML = "";
    if (!S.palettes.length) {
      listPanel.append(h("div", { class: "empty" }, "No palette yet.", h("br"), "Take one from a group's sprites, import a .hex / .gpl file (Lospec, Aseprite, GIMP), or start empty.",
        h("br"), h("button", { class: "btn sm mt-3", onclick: () => newEmpty() }, "Start empty")));
      return;
    }
    listPanel.append(h("div", { class: "list" }, S.palettes.map((p) => h("div", { class: "list-item pal-item" + (p.id === current ? " on" : ""), tabindex: 0,
      onclick: async () => { if (dirty && !(await askConfirm("The changes to this palette are not saved.", { title: "Leave without saving?", ok: "Leave" }))) return; current = p.id; dirty = false; history.replaceState(null, "", "#/palettes/" + p.id); drawList(); drawEditor(); } },
    h("div", { style: { minWidth: 0, flex: 1 } }, h("div", { class: "t" }, p.label),
      swatchStrip(p.colours, p.tune),
      h("div", { class: "s" }, `${p.colours.length} colours, ${({ tune: "tuning only", snap: "snap", match: "match light, snap" })[p.mode]}`,
        p.used_by.length ? `, used by ${p.used_by.length} group${p.used_by.length === 1 ? "" : "s"}` : ""),
      ownerBadge(p))))),
    h("button", { class: "btn ghost sm mt-3", onclick: () => newEmpty() }, "Start an empty one"));
  };

  const newEmpty = async () => {
    const label = await askText("New empty palette", { input: "Name", value: "Brighter", hint: "Starts as a tuning only (brightness +25); take colours or add them by hand afterwards.", ok: "Create" });
    if (!label) return;
    const id = label.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "") || "palette";
    if (S.palettes.some((p) => p.id === id)) return toast("A palette has that name already.", true);
    const r = await attempt(() => api("/palettes/" + id, { method: "PUT", body: { label, colours: [], mode: "tune", tune: { brightness: 25 } } }));
    if (r) { current = id; await loadPalettes(); drawList(); drawEditor(); }
  };

  const newFromGroup = async () => {
    const ms = visibleModels();
    let mid = sample.model && ms.some((x) => x.id === sample.model) ? sample.model : ms[0].id;
    let gid = sample.group || "", kid = "", n = 32, how = "auto", batch = "", useIt = true, refMid = "";
    const batches = (await api("/results")).filter((r) => r.type === "batch" && !r.empty);
    batch = (batches[0] || {}).path || "";
    const m = $("#modal");
    const form = h("div", {});
    const HOW = {
      auto: "No colours: a tuning computed so the group's light, contrast and saturation match the model's other groups. The quick fix for a group that comes out darker or duller than the rest.",
      model: "The colours of a model's sprites (a group, a kind), merged down to a number of colours, each weighted by how much of the art it covers.",
      batch: "The colours of a batch's results (all, or one group's), merged the same way: to reuse the colours of a batch you liked.",
    };
    const draw = () => {
      const mm = modelById(mid);
      if (gid && !mm.groups.some((g) => g.id === gid)) gid = "";
      if (how === "auto" && !gid) gid = (mm.groups.find((g) => g.enabled) || mm.groups[0] || {}).id || "";
      form.innerHTML = "";
      form.append(seg([{ id: "auto", label: "Automatic tuning" }, { id: "model", label: "A model's colours" }, { id: "batch", label: "A batch's colours" }], how, (v) => { how = v; draw(); }),
        h("p", { class: "small muted" }, HOW[how]));
      if (how === "batch") {
        form.append(batches.length ? h("div", { class: "field" }, h("label", {}, "Batch"),
          h("select", { onchange: (e) => { batch = e.target.value; } }, batches.map((r) => h("option", { value: r.path, selected: r.path === batch }, `${r.title} (${r.count} sprites)`))))
          : h("div", { class: "note warn" }, "No batch with results yet."));
      }
      form.append(h("div", { class: "field mt-3" }, h("label", {}, "Model"),
        h("select", { onchange: (e) => { mid = e.target.value; gid = ""; kid = ""; draw(); } }, ms.map((x) => h("option", { value: x.id, selected: x.id === mid }, x.label)))));
      form.append(h("div", { class: "inline-fields mt-3" },
        h("div", { class: "field" }, h("label", {}, "Group"), h("select", { onchange: (e) => { gid = e.target.value; } },
          how === "auto" ? null : h("option", { value: "" }, "Every group"), mm.groups.map((g) => h("option", { value: g.id, selected: g.id === gid }, g.label)))),
        how === "model" && mm.kinds.length ? h("div", { class: "field" }, h("label", {}, "Kind"), h("select", { onchange: (e) => { kid = e.target.value; } }, h("option", { value: "" }, "Every kind"), mm.kinds.map((k) => h("option", { value: k.id, selected: k.id === kid }, k.label)))) : null,
        how !== "auto" ? h("div", { class: "field" }, h("label", {}, "Colours at most"), h("input", { type: "number", min: 2, max: 256, value: n, oninput: (e) => { n = e.target.value; } })) : null));
      if (how === "auto") {
        // what the group is compared with: the other groups of a model that has several
        const several = ms.filter((x) => x.groups.length > 1);
        if (!refMid || !ms.some((x) => x.id === refMid)) refMid = mm.groups.length > 1 ? mm.id : (several[0] || mm).id;
        form.append(h("div", { class: "field mt-3" }, h("label", {}, "Make it look like"),
          h("select", { onchange: (e) => { refMid = e.target.value; } }, ms.map((x) => h("option", { value: x.id, selected: x.id === refMid },
            x.groups.length > 1 ? `${x.label}: every group but this one` : `${x.label}: every sprite`))),
          h("div", { class: "hint" }, "A one-group model (a single group) has no other group: compare it with the model holding every group.")));
      }
      if (how === "auto") form.append(h("label", { class: "check small mt-3" },
        h("input", { type: "checkbox", checked: useIt, onchange: (e) => { useIt = e.target.checked; } }), "Make it the group's palette (everything generated for the group gets it)"));
    };
    draw();
    const go = async () => {
      let r;
      if (how === "auto") {
        const mm = modelById(mid);
        const g = mm.groups.find((x) => x.id === gid);
        const t = await attempt(() => api("/palettes/autotune", { body: { sprites: { model: mid, group: gid }, reference: modelById(refMid).groups.length > 1 ? { model: refMid, group: gid, others: true } : { model: refMid } } }));
        if (!t) return;
        let id = (g.id + "_auto").replace(/[^a-z0-9_]/g, "_"), k = 2;
        while (S.palettes.some((p) => p.id === id)) id = `${g.id}_auto_${k++}`;
        r = await attempt(() => api("/palettes/" + id, { method: "PUT", body: { label: `${g.label}: automatic`, colours: [], mode: "tune", tune: t.tune,
          source: `tuning computed: ${t.what} (light ${t.before.value.toFixed(2)} to ${t.after.value.toFixed(2)}, target ${t.target.value.toFixed(2)})` } }));
        if (r && useIt) {
          const d = await api("/models/" + mid);
          d.model.groups.forEach((x) => { if (x.id === gid) x.palette = id; });
          await attempt(() => api("/models/" + mid, { method: "PUT", body: { groups: d.model.groups } }));
          await loadCatalog();
        }
      } else {
        const body = how === "batch" ? { batch, group: gid, n: Number(n) } : { model: mid, group: gid, kind: kid, n: Number(n) };
        r = await attempt(() => api("/palettes/extract", { body }));
      }
      if (!r) return;
      closeModal();
      toast(how === "auto" ? `${r.label}: brightness ${r.tune.brightness}, contrast ${r.tune.contrast}, saturation ${r.tune.saturation}` : `${r.label}: ${r.colours.length} colours`);
      current = r.id; sample.model = mid; sample.group = gid; store.set("palSample", sample);
      await loadPalettes(); drawList(); drawEditor();
    };
    m.innerHTML = "";
    m.append(h("div", { class: "modal-box modal-md" }, h("h2", {}, "New palette"), form,
      h("div", { class: "row mt-4" },
        h("button", { class: "btn primary", onclick: (e) => { e.target.disabled = true; e.target.textContent = "Working…"; go().finally(() => { e.target.disabled = false; e.target.textContent = "Make the palette"; }); } }, "Make the palette"),
        h("button", { class: "btn ghost", onclick: closeModal }, "Cancel"))));
    m.hidden = false;
  };

  const drawEditor = async () => {
    editor.innerHTML = "";
    const p = S.palettes.find((x) => x.id === current);
    if (!p) { edit = null; return; }
    if (!edit || edit.id !== p.id || !dirty) edit = JSON.parse(JSON.stringify(p));
    const save = async () => {
      const r = await attempt(() => api("/palettes/" + edit.id, { method: "PUT", body: edit }), "Palette saved");
      if (r) { dirty = false; await loadPalettes(); drawList(); drawEditor(); }
    };
    const changed = () => { dirty = true; saveBtn.disabled = false; drawSwatches(); drawPreview(); };
    const saveBtn = h("button", { class: "btn primary", disabled: !dirty, onclick: save }, "Save");

    // colours
    const sw = h("div", {});
    const drawSwatches = () => {
      sw.innerHTML = "";
      const count = $("#pal-count");
      if (count) count.textContent = `Colours (${edit.colours.length})`;
      const tuned = tuneColours(edit.colours, edit.tune);
      sw.append(h("div", { class: "swatch-edit" }, edit.colours.map((c, i) => {
        const pick = h("input", { type: "color", value: c, oninput: (e) => { edit.colours[i] = e.target.value; changed(); } });
        return h("div", { class: "swatch", title: `${c}${edit.weights[i] ? `, ${edit.weights[i]} px` : ""}${tuneOn(edit.tune) ? ` → ${rgbHex(tuned[i])} tuned` : ""}` },
          h("label", { style: { background: c } }, pick),
          h("span", { class: "tuned", style: { background: rgbHex(tuned[i]) } }),
          h("button", { class: "x", type: "button", title: "Remove", onclick: () => { edit.colours.splice(i, 1); if (edit.weights.length) edit.weights.splice(i, 1); changed(); } }, "×"));
      }), h("label", { class: "swatch add", title: "Add a colour" }, "+", h("input", { type: "color", value: "#808080", onchange: (e) => {
        edit.colours.push(e.target.value); if (edit.weights.length) edit.weights.push(1); changed();
      } }))));
      const twins = nearDuplicates(edit.colours);
      if (twins.length) {
        sw.append(h("div", { class: "note warn", style: { margin: "8px 0" } },
          `${twins.length} colour${twins.length === 1 ? " is" : "s are"} almost the same as another one: near-twins make a sprite look blurry and waste the palette. `,
          h("button", { class: "btn sm", style: { marginLeft: "8px" }, onclick: () => {
            const drop = new Set(twins.map((t) => t.drop));
            const keep = edit.colours.map((_, i) => i).filter((i) => !drop.has(i));
            if (edit.weights.length) { for (const t of twins) edit.weights[t.keep] = (edit.weights[t.keep] || 0) + (edit.weights[t.drop] || 0); edit.weights = keep.map((i) => edit.weights[i]); }
            edit.colours = keep.map((i) => edit.colours[i]);
            changed();
          } }, "Merge them")));
      }
      if (edit.colours.length) sw.append(h("p", { class: "small muted" }, "Top: the colour, click to change it. Bottom strip: after the tuning. Sorted by how they were made; " + (edit.weights.length ? "hover shows how much of the art each covered." : "")));
    };

    // tuning
    const slider = (key, label, min, max, hint) => {
      const out = h("span", { class: "mono small", style: { minWidth: "44px", textAlign: "right" } }, String(edit.tune[key] || 0));
      return h("div", { class: "field tune" }, h("label", { title: hint }, label, hint ? h("span", { class: "muted small" }, " · " + hint) : null),
        h("div", { class: "row", style: { flexWrap: "nowrap" } },
          h("input", { type: "range", min, max, step: 1, value: edit.tune[key] || 0, style: { flex: 1 },
            oninput: (e) => { edit.tune[key] = Number(e.target.value); out.textContent = e.target.value; changed(); },
            ondblclick: (e) => { edit.tune[key] = 0; e.target.value = 0; out.textContent = "0"; changed(); } }), out));
    };

    // preview
    const prev = h("div", {});
    const drawPreview = async () => {
      prev.innerHTML = "";
      const ms = visibleModels();
      if (!sample.model || !ms.some((x) => x.id === sample.model)) sample.model = ms[0].id;
      const mm = modelById(sample.model);
      const d = await api("/models/" + mm.id);
      const ss = d.sprites.filter((x) => !sample.group || x.group === sample.group).slice(0, 8);
      prev.innerHTML = "";
      prev.append(h("div", { class: "row mb-3" },
        h("select", { onchange: (e) => { sample.model = e.target.value; sample.group = ""; store.set("palSample", sample); drawPreview(); } }, ms.map((x) => h("option", { value: x.id, selected: x.id === mm.id }, x.label))),
        h("select", { onchange: (e) => { sample.group = e.target.value; store.set("palSample", sample); drawPreview(); } }, h("option", { value: "" }, "Every group"),
          mm.groups.map((g) => h("option", { value: g.id, selected: g.id === sample.group }, g.label))),
        h("span", { class: "muted small" }, "Top: the sprite now. Bottom: with this palette, as generation will make it.")));
      if (!ss.length) { prev.append(h("p", { class: "muted small" }, "No sprite here.")); return; }
      prev.append(h("div", { class: "pal-preview " + ltClass() }, ss.map((x) => {
        const z = Math.max(1, Math.min(4, Math.floor(160 / Math.max(x.w || 64, x.h || 64))));
        return h("div", { class: "pal-pair", title: x.name }, palettePreview(x.path, null, z), palettePreview(x.path, edit, z));
      })));
    };

    // where it is used
    const uses = h("div", {});
    const drawUses = () => {
      uses.innerHTML = "";
      const all = visibleModels().flatMap((m) => m.groups.map((g) => ({ m, g })));
      let pick = "";
      uses.append(h("p", { class: "small" }, p.used_by.length ? ["Used by: ", h("b", {}, p.used_by.join(", ")), ". Everything generated for these groups gets it, unless Generate or Batch picks another."]
        : "No group uses it yet: it is applied only when you pick it on Generate or Batch."),
      h("div", { class: "row" },
        h("select", { onchange: (e) => { pick = e.target.value; } }, h("option", { value: "" }, "Use it for the group…"),
          all.map(({ m, g }) => h("option", { value: m.id + "/" + g.id }, `${m.label}: ${g.label}` + (g.palette && g.palette !== p.id ? ` (now ${g.palette})` : g.palette === p.id ? " (already)" : "")))),
        h("button", { class: "btn sm", onclick: async () => {
          if (!pick) return;
          const [mid, gid] = pick.split("/");
          const d = await api("/models/" + mid);
          d.model.groups.forEach((g) => { if (g.id === gid) g.palette = p.id; });
          if (await attempt(() => api("/models/" + mid, { method: "PUT", body: { groups: d.model.groups } }), "Group updated")) {
            await loadCatalog(); await loadPalettes(); drawList(); drawEditor();
          }
        } }, "Set")));
    };

    // automatic tuning: measure some sprites, match the light, contrast and saturation of others
    const autoRow = h("div", { class: "auto-tune" });
    const colRow = h("div", { class: "auto-tune" });
    const drawAuto = async () => {
      // Every model of the project, so any group (another model's too) can be measured or matched.
      const ms = visibleModels();
      const mm = modelById(sample.model && ms.some((x) => x.id === sample.model) ? sample.model : ms[0].id);
      const batches = (await api("/results")).filter((r) => r.type === "batch" && !r.empty);
      const gs = mm.groups;
      const g0 = sample.group || (gs[0] || {}).id;
      const allGroups = [...new Map(ms.flatMap((m) => m.groups).map((g) => [g.id, g])).values()];
      const opt = (spec, label, sel) => h("option", { value: JSON.stringify(spec), selected: !!sel }, label);
      const batchOpts = (withGroups) => batches.length ? h("optgroup", { label: "Batch results" }, batches.flatMap((r) => [opt({ batch: r.path }, `${r.title}: every result`)].concat(
        withGroups ? allGroups.map((g) => opt({ batch: r.path, group: g.id }, `${r.title}: ${g.label} results`)) : []))) : null;
      const groupOpts = (label, sel) => ms.map((m) => h("optgroup", { label: m.label },
        m.groups.map((g) => opt({ model: m.id, group: g.id }, label(m, g), sel && m.id === mm.id && g.id === g0))));
      const srcSel = h("select", {}, groupOpts((m, g) => `${g.label}: its sprites`, true), batchOpts(true));
      // default reference: the other groups of a model that has several (the measured group's own model, or the first such)
      const refModel = mm.groups.length > 1 ? mm : ms.find((m) => m.groups.length > 1) || mm;
      const refSel = h("select", {},
        h("optgroup", { label: "Several groups" }, ms.flatMap((m) => [
          m.groups.length > 1 ? opt({ model: m.id, others: true, auto: "others" }, `${m.label}: every group but the measured one`, m.id === refModel.id) : null,
          opt({ model: m.id }, `${m.label}: every sprite`, m.id === refModel.id && m.groups.length < 2)])),
        groupOpts((m, g) => `${m.label}: ${g.label}`, false), batchOpts(false));
      const out = h("span", { class: "muted small" });
      const btn = h("button", { class: "btn sm", onclick: async () => {
        const src = JSON.parse(srcSel.value);
        const ref = JSON.parse(refSel.value);
        if (ref.auto === "others") ref.group = src.group || g0;  // "every group but the measured one", by group id
        delete ref.auto;
        btn.disabled = true; btn.textContent = "Measuring…";
        const r = await attempt(() => api("/palettes/autotune", { body: { sprites: src, reference: ref, hue: edit.tune.hue || 0 } }));
        btn.disabled = false; btn.textContent = "Auto-tune";
        if (!r) return;
        edit.tune = r.tune;
        if (edit.mode !== "tune") { edit.mode = "tune"; toast("Switched to Tuning only: the automatic tuning is measured on the sprites' own colours."); }
        dirty = true;
        drawEditor();
        toast(`Light ${r.before.value.toFixed(2)} → ${r.after.value.toFixed(2)} (target ${r.target.value.toFixed(2)}), saturation ${r.before.saturation.toFixed(2)} → ${r.after.saturation.toFixed(2)}. Save to keep it.`);
      } }, "Auto-tune");
      // take colours: the same sources
      const colSel = h("select", {},
        h("optgroup", { label: "Whole models" }, ms.map((m) => opt({ model: m.id }, `${m.label}: every sprite`))),
        groupOpts((m, g) => `${g.label}: its sprites`, true), batchOpts(true));
      const nIn = h("input", { type: "number", min: 2, max: 256, value: 32, style: { width: "70px" } });
      const colBtn = h("button", { class: "btn sm", onclick: async () => {
        colBtn.disabled = true;
        const r = await attempt(() => api("/palettes/colours", { body: { sprites: JSON.parse(colSel.value), n: Number(nIn.value) } }));
        colBtn.disabled = false;
        if (!r) return;
        edit.colours = r.colours; edit.weights = r.weights; edit.source = r.what;
        if (edit.mode === "tune") edit.mode = "match";
        dirty = true;
        drawEditor();
        toast(`${r.colours.length} colours from ${r.what}. Save to keep them.`);
      } }, edit.colours.length ? "Replace the colours" : "Use these colours");
      colRow.innerHTML = "";
      colRow.append(h("span", { class: "label" }, "Take colours from"), colSel, h("span", { class: "small" }, "at most"), nIn, colBtn,
        h("div", { class: "hint", style: { width: "100%" } }, "For the same colours on every sprite: take them from the sprites whose look you want (the group's, a batch you liked), then use Match light, then snap."));
      autoRow.innerHTML = "";
      autoRow.append(h("span", { class: "label" }, "Automatic"), h("span", { class: "small" }, "Tune"), srcSel, h("span", { class: "small" }, "to look like"), refSel, btn, out,
        h("div", { class: "hint", style: { width: "100%" } }, "Sets the sliders so the first sprites get the mean light, contrast and saturation of the second. Measuring a batch's results tunes what the LoRA actually draws."));
    };
    drawAuto();

    const modeSeg = seg([{ id: "tune", label: "Tuning only" }, { id: "snap", label: "Snap to the colours" }, { id: "match", label: "Match light, then snap" }],
      edit.mode, (v) => { edit.mode = v; dirty = true; drawEditor(); });
    const MODE_HINT = {
      tune: "The render keeps its own colours, only adjusted by the tuning: the simplest fix for a group that comes out too dark or dull.",
      snap: "Every pixel takes the nearest colour of the palette (after tuning): the sprite uses exactly these colours.",
      match: "The render's light and shade are first spread like the palette's (a dark render gets the palette's brightness), then snapped: for renders much darker or lighter than the palette.",
    };
    const modeHint = h("p", { class: "small muted" }, MODE_HINT[edit.mode]);
    const noColours = edit.mode !== "tune" && !edit.colours.length;
    const noOp = edit.mode === "tune" && !changesSomething(edit.tune);
    const warn = noColours ? h("div", { class: "note bad", style: { margin: "8px 0" } }, "This palette has no colours, so Snap and Match have nothing to snap to: the sprites would come out unchanged. Take colours below (Take colours from…), or choose Tuning only.")
      : noOp ? h("div", { class: "note warn", style: { margin: "8px 0" } }, "Every slider is at 0 and there are no colours: this palette changes nothing yet. Move the sliders, use Auto-tune, or take colours.") : null;

    editor.append(
      h("div", { class: "panel" },
        h("div", { class: "panel-head" }, h("div", {},
          h("input", { type: "text", value: edit.label, style: { fontSize: "18px", fontWeight: 600, minWidth: "260px" }, oninput: (e) => { edit.label = e.target.value; dirty = true; saveBtn.disabled = false; } }),
          h("div", { class: "small muted mt-1" }, h("span", { class: "mono" }, edit.id), edit.source ? " · " + edit.source : "")),
        h("div", { class: "row" }, ownerBadge(p), shareButton("palette", p.id, p, p.label, async () => { await loadPalettes(); drawList(); drawEditor(); }),
          p.access === "read" ? h("button", { class: "btn", title: "It is shared with you to use. Make a copy of your own to change it.", onclick: async () => {
            let id = (p.id + "_" + ME.username).replace(/[^a-z0-9_]/g, "_").slice(0, 60), k = 2;
            while (S.palettes.some((x) => x.id === id)) id = `${p.id}_${ME.username}_${k++}`.replace(/[^a-z0-9_]/g, "_").slice(0, 60);
            const r = await attempt(() => api("/palettes/" + id, { method: "PUT", body: Object.assign({}, edit, { id }) }), "Copy made");
            if (r) { current = id; dirty = false; await loadPalettes(); drawList(); drawEditor(); }
          } }, "Make my own copy") : saveBtn,
          p.access === "read" ? null : h("button", { class: "btn ghost", title: "Change the palette's id (the groups using it follow)", onclick: async () => {
            const to = await askText("Rename the palette", { input: "New id", value: p.id, hint: "Lowercase letters, digits and _. The groups using it follow.", ok: "Rename" });
            if (!to || to === p.id) return;
            const r = await attempt(() => api("/palettes/" + p.id + "/rename", { body: { to } }), "Renamed");
            if (r) { current = r.id; dirty = false; await loadPalettes(); await loadCatalog(); drawList(); drawEditor(); }
          } }, "Rename id"),
          p.access === "read" ? null : h("button", { class: "btn ghost danger", onclick: async () => {
            if (!(await askConfirm(`Delete the palette ${p.label}?` + (p.used_by.length ? ` The groups using it (${p.used_by.join(", ")}) go back to no palette.` : ""), { danger: true, ok: "Delete", title: "Delete the palette" }))) return;
            if (await attempt(() => api("/palettes/" + p.id, { method: "DELETE" }), "Palette deleted")) { current = ""; dirty = false; await loadPalettes(); await loadCatalog(); current = (S.palettes[0] || {}).id || ""; drawList(); drawEditor(); }
          } }, "Delete"))),
        h("div", { class: "label" }, "How it is applied"), modeSeg, modeHint, warn,
        h("div", { class: "label mt-4" }, "Tuning ", h("span", { class: "muted small" }, "(double-click a slider to reset it)")),
        h("div", { class: "tune-grid" },
          slider("brightness", "Brightness", -100, 100, "lifts the darks"),
          slider("contrast", "Contrast", -100, 100, ""),
          slider("saturation", "Saturation", -100, 100, ""),
          slider("hue", "Hue", -180, 180, "degrees"),
          slider("light", "Light from the top", -100, 100, "for sprites lit from below")),
        autoRow,
        h("div", { class: "label", id: "pal-count", style: { marginTop: "14px" } }, `Colours (${edit.colours.length})`), sw, colRow,
        h("label", { class: "check small mt-3" }, h("input", { type: "checkbox", checked: edit.words, onchange: (e) => { edit.words = e.target.checked; dirty = true; saveBtn.disabled = false; } }),
          "Also name these colours in the prompt (instead of the colours read from the group's sprites)"),
        h("div", { class: "row mt-4" }, h("span", { class: "label" }, "Export"),
          ["hex", "gpl", "png", "json"].map((f) => h("a", { class: "btn sm", href: `/api/palettes/${p.id}/export?format=${f}`, download: `${p.id}.${f}`,
            title: { hex: "One colour per line (Lospec, Aseprite)", gpl: "GIMP, Krita, Inkscape palette", png: "A strip of swatches", json: "Everything, tuning included, to import elsewhere" }[f] }, "." + f)),
          dirty ? h("span", { class: "muted small" }, "save first: exports are made from the saved palette") : null)),
      h("div", { class: "panel" }, h("h2", {}, "Preview"), prev),
      h("div", { class: "panel" }, h("h2", {}, "Groups"), uses));
    drawSwatches();
    drawPreview();
    drawUses();
  };

  onLeave(() => { if (dirty) toast("Palette changes not saved", true); });
  drawList();
  drawEditor();
};
