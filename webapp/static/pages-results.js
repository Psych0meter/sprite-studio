// Sprite Studio front end: Results, Compare, Gallery: what was made.
// Plain script loaded after app.js (which holds the helpers and the router).
"use strict";

// ---------------------------------------------------------------- Results

routes.results = async (main, _parts, params) => {
  main.append(head("Results", "Every generation, batch and LoRA comparison in the output folder. Star the variant to keep, then export the picks.",
    h("div", { class: "row", style: { gap: "8px" } },
      h("button", { class: "btn", title: "Copy the starred sprites into a new or existing model as training sprites", onclick: () => picksToModel() }, "Train on picks…"),
      h("button", { class: "btn", onclick: exportPicks }, "Export picks"))));
  const layout = h("div", { class: "split" });
  const listPanel = h("div", { class: "panel" });
  const view = h("div", {});
  layout.append(listPanel, view);
  main.append(layout);
  await loadPicks();
  let items = await api("/results");
  let bin = await api("/results/bin");
  let current = params.get("path") || (items.find((i) => !i.empty) || items[0] || {}).path;
  let filter = "";
  let typeFilter = "all";
  // The order of the list: when a result was made, when it was last changed (editing or deleting a sprite counts), or its name.
  const SORTS = { created: "Created", mtime: "Last edited", name: "Name" };
  let sortKey = "created", sortDesc = true;
  try {
    const saved = store.get("results.sort", JSON.parse(localStorage.getItem("results.sort") || "{}"));
    if (SORTS[saved.key]) { sortKey = saved.key; sortDesc = saved.desc !== false; }
  } catch { /* light per-viewer convenience only */ }
  const sortItems = (list) => {
    const by = sortKey === "name" ? (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }) : (a, b) => (a[sortKey] || 0) - (b[sortKey] || 0);
    // (name: A to Z first, the dates: newest first, until the arrow says otherwise)
    const flip = sortKey === "name" ? (sortDesc ? 1 : -1) : (sortDesc ? -1 : 1);
    return [...list].sort((a, b) => flip * by(a, b) || a.title.localeCompare(b.title));
  };
  const dates = (i) => [`created ${fmtTime(i.created || i.mtime)}`, i.mtime - (i.created || i.mtime) > 120 ? `, edited ${fmtTime(i.mtime)}` : ""];

  // Deleting moves the folders to the output folder's .bin: they can be put back until the bin is emptied.
  const removeResults = async (body, what) => {
    if (!(await askConfirm(`Delete ${what}? It goes to the bin (output folder/.bin) and can be put back until you empty the bin.`, { danger: true, ok: "Delete", title: "Delete" }))) return;
    const r = await attempt(() => api("/results/delete", { body }));
    if (!r) return;
    toast(`${r.deleted.length} result${r.deleted.length === 1 ? "" : "s"} moved to the bin`);
    bin = r.bin;
    items = await api("/results");
    if (r.deleted.some((x) => current && (current.endsWith("/" + x) || current.includes("/" + x + "/")))) {
      current = (items.find((i) => !i.empty) || items[0] || {}).path;
      history.replaceState(null, "", current ? "#/results?path=" + encodeURIComponent(current) : "#/results");
    }
    drawList();
    drawView();
  };

  // What is in the bin: put back or erase single results.
  const viewBin = async () => {
    const layer = h("div", { class: "modal dialog-layer" });
    const close = async () => {
      layer.remove(); document.removeEventListener("keydown", onKey, true);
      bin = await api("/results/bin"); items = await api("/results"); drawList(); drawView();
    };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); } };
    const box = h("div", { class: "modal-box dialog-box modal-md", role: "dialog", "aria-modal": "true" });
    layer.append(box);
    layer.addEventListener("click", (e) => { if (e.target === layer) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(layer);
    const draw = async () => {
      const info = await api("/results/bin?items=1");
      bin = info;
      box.innerHTML = "";
      box.append(h("h2", {}, "Bin"), h("p", { class: "dialog-text" }, info.count ? `${info.count} deleted result${info.count === 1 ? "" : "s"}, ${(info.bytes / 1048576).toFixed(1)} MB, newest first.` : "The bin is empty."));
      const list = h("div", { class: "bin-list" });
      for (const it of info.items || []) {
        list.append(h("div", { class: "bin-row" },
          h("img", { src: fileUrl(it.cover), alt: "", loading: "lazy" }),
          h("div", { style: { flex: "1", minWidth: "0" } }, h("div", { class: "mono small", style: { overflowWrap: "anywhere" } }, it.name),
            h("div", { class: "muted small" }, `deleted ${fmtTime(it.deleted)}, ${(it.bytes / 1048576).toFixed(1)} MB`)),
          h("button", { class: "btn sm", disabled: !it.restorable, title: it.restorable ? "Put it back in the results" : "A result with this name exists again",
            onclick: async () => { const r = await attempt(() => api("/results/bin/restore", { body: { ids: [it.id] } })); if (r) { toast(r.restored.length ? "Put back: " + r.restored.join(", ") : "Nothing put back", !r.restored.length); draw(); } } }, "Put back"),
          h("button", { class: "btn ghost danger sm", title: "Erase it for good",
            onclick: async () => { if (await askConfirm(`Erase ${it.name} for good?`, { danger: true, ok: "Erase", title: "Erase from the bin" })) { if (await attempt(() => api("/results/bin/empty", { body: { ids: [it.id] } }))) draw(); } } }, "Erase")));
      }
      box.append(list, h("div", { class: "row", style: { marginTop: "16px", justifyContent: "flex-end" } }, h("button", { class: "btn primary", onclick: close }, "Close")));
    };
    draw();
  };

  const binBar = () => {
    const nEmpty = items.filter((i) => i.empty).length;
    return h("div", { class: "results-tools" },
      nEmpty ? h("button", { class: "btn sm", title: "Results with nothing rendered in them (every sprite failed, or a stopped job)",
        onclick: () => removeResults({ empty: true }, `the ${nEmpty} empty result${nEmpty === 1 ? "" : "s"}`) }, `Delete empty (${nEmpty})`) : null,
      bin.count ? h("span", { class: "muted small" }, `In the bin: ${bin.count} (${(bin.bytes / 1048576).toFixed(1)} MB)`) : null,
      bin.count ? h("button", { class: "btn ghost sm", onclick: viewBin }, "View bin") : null,
      bin.count ? h("button", { class: "btn ghost sm", onclick: async () => {
        const r = await attempt(() => api("/results/bin/restore", { body: { count: 1 } }));
        if (!r) return;
        toast(r.restored.length ? "Put back: " + r.restored.join(", ") : "Nothing to put back (a folder with that name exists again)", !r.restored.length);
        bin = r.bin; items = await api("/results"); drawList(); drawView();
      } }, "Undo last delete") : null,
      bin.count ? h("button", { class: "btn ghost danger sm", onclick: async () => {
        if (!(await askConfirm(`Erase the ${bin.count} deleted result(s) for good?`, { danger: true, ok: "Erase", title: "Empty the bin" }))) return;
        const r = await attempt(() => api("/results/bin/empty", { body: {} }));
        if (r) { bin = r; toast("Bin emptied"); drawList(); }
      } }, "Empty bin") : null);
  };

  const saveSort = () => store.set("results.sort", { key: sortKey, desc: sortDesc });
  const dirLabel = () => (sortKey === "name" ? (sortDesc ? "A→Z" : "Z→A") : (sortDesc ? "Newest" : "Oldest"));
  const drawList = () => {
    listPanel.innerHTML = "";
    listPanel.append(binBar(), h("input", { type: "text", placeholder: "Filter by name", value: filter, oninput: (e) => { filter = e.target.value; drawItems(); } }),
      h("div", { class: "row", style: { gap: "6px", margin: "8px 0 0" } },
        h("span", { class: "small muted" }, "Sort by"),
        h("select", { "aria-label": "Sort the results by", onchange: (e) => { sortKey = e.target.value; saveSort(); drawItems(); } },
          Object.entries(SORTS).map(([k, label]) => h("option", { value: k, selected: k === sortKey }, label))),
        h("button", { class: "btn ghost sm", type: "button", id: "results-sort-dir", onclick: () => { sortDesc = !sortDesc; saveSort(); drawItems(); } }, dirLabel())),
      h("div", { style: { margin: "10px 0" } }, seg([{ id: "all", label: "All" }, { id: "single", label: "Runs" }, { id: "batch", label: "Batches" }, { id: "matrix", label: "LoRA tests" }],
        typeFilter, (v) => { typeFilter = v; drawItems(); })));
    const box = h("div", { class: "list" });
    listPanel.append(box);
    const drawItems = () => {
      const keep = box.scrollTop;
      box.innerHTML = "";
      const dirBtn = document.getElementById("results-sort-dir");
      if (dirBtn) { dirBtn.textContent = dirLabel(); dirBtn.title = "Click to reverse the order"; }
      const shown = sortItems(items.filter((i) => (typeFilter === "all" || i.type === typeFilter) && i.title.toLowerCase().includes(filter.toLowerCase())));
      if (!shown.length) box.append(h("p", { class: "muted small" }, "Nothing here."));
      for (const i of shown) {
        box.append(h("div", { class: "list-item" + (i.path === current ? " on" : ""), tabindex: 0,
          onclick: () => { current = i.path; history.replaceState(null, "", "#/results?path=" + encodeURIComponent(i.path)); drawItems(); drawView(); },
          onkeydown: (e) => { if (e.key === "Enter") e.target.click(); } },
          h("div", { class: "thumb " + ltClass() }, i.cover ? h("img", { class: "px", src: fileUrl(i.cover), alt: "" }) : null),
          h("div", { style: { minWidth: 0 } }, h("div", { class: "t", title: i.title }, i.title),
            h("div", { class: "s" }, i.type === "batch" ? h("span", { class: "tag amber" }, "batch") : i.type === "matrix" ? h("span", { class: "tag" }, "LoRA test") : null,
              i.empty ? [" ", h("span", { class: "tag bad", title: "Nothing was rendered: see the job's log on the Jobs page" }, "empty")] : null,
              i.busy ? [" ", h("span", { class: "tag" }, "running")] : null,
              " ", i.type === "matrix" ? `${i.count} subjects` : i.type === "batch" ? `${i.count} of ${i.planned || i.tried} sprites` : `${i.count} variants`),
            h("div", { class: "s muted", title: "Editing or deleting a sprite changes the last edited date, never the created one" }, dates(i)),
            ownerBadge(i) || i.access === "write" ? h("div", { class: "row", style: { gap: "6px", marginTop: "3px" } }, ownerBadge(i),
              i.access === "write" ? h("button", { class: "btn ghost sm", type: "button", style: { padding: "0 6px", minHeight: "20px" },
                onclick: (e) => { e.stopPropagation(); shareDialog("result", i.path.split("/").pop(), i.title, async () => { items = await api("/results"); drawItems(); }); } }, "Share") : null) : null)));
      }
    };
    drawItems();
    redrawItems = drawItems;
  };
  let redrawItems = () => {};

  const drawView = async () => {
    view.innerHTML = "";
    if (!current) {
      view.append(h("div", { class: "empty" }, "No results yet.", h("br"), h("a", { class: "btn primary", href: "#/generate" }, "Generate sprites")));
      return;
    }
    let d;
    const detailUrl = "/results/detail?path=" + encodeURIComponent(current);
    try { d = await api(detailUrl); } catch (e) { view.append(h("div", { class: "note bad" }, e.message)); return; }
    const body = h("div", {});
    const item = items.find((i) => i.path === d.path) || {};
    const renameBtn = (path) => item.busy || item.path !== path || item.access === "read" ? null : h("button", { class: "btn ghost sm",
      title: item.type === "single" ? "Give this result another name (its sprites are renamed with it) and, if you like, another folder" : "Give this result folder another name (its stars and gallery images follow)",
      onclick: async () => {
        const cur = path.split("/").pop();
        let body;
        if (item.type === "single") {
          const r = await askFields("Rename the result", [
            { key: "title", label: "Name", value: item.title, hint: "Shown in the list; the sprites are called after it." },
            { key: "to", label: "Folder", value: cur, hint: "Where it is kept. Leave it as it is to keep the folder." }], "Rename");
          if (!r || !r.title || !r.to || (r.title === item.title && r.to === cur)) return;
          body = { name: cur, title: r.title, to: r.to };
        } else {
          const to = await askText("Rename the result", { input: "New name", value: cur, ok: "Rename" });
          if (!to || to === cur) return;
          body = { name: cur, to };
        }
        const r = await attempt(() => api("/results/rename", { body }), "Renamed");
        if (!r) return;
        current = path.slice(0, path.length - cur.length) + r.renamed;
        history.replaceState(null, "", "#/results?path=" + encodeURIComponent(current));
        await loadPicks();
        items = await api("/results");
        drawList();
        drawView();
      } }, "Rename");
    const delBtn = (path, label, small) => item.busy ? null : h("span", { class: "row", style: { gap: "6px" } }, small ? null : renameBtn(path), h("button", { class: "btn ghost danger sm", title: "Move to the bin",
      onclick: () => removeResults({ paths: [path] }, label) }, small ? "Delete" : "Delete " + (d.type === "batch" ? "batch" : d.type === "matrix" ? "test" : "result")));
    const redraw = () => { body.innerHTML = ""; drawBody(); bar.replaceWith(bar = makeBar()); };
    const makeBar = () => viewBar(redraw, [h("label", { class: "check small" }, h("input", { type: "checkbox", checked: S.view.raw, onchange: (e) => { S.view.raw = e.target.checked; saveView(); redraw(); } }), "Raw renders")]);
    let bar = makeBar();
    const remaster = (set) => (v) => {
      const q = new URLSearchParams({ init: v.path });
      const p = set.params || {};
      if (p.model) q.set("model", p.model);
      if (p.group) q.set("group", p.group);
      if (p.kind && p.kind !== "none") q.set("kind", p.kind);
      location.hash = "#/generate?" + q;
    };
    liveRows = new Map();  // the rows on screen, so a live refresh replaces only the ones that changed
    const setRow = (s, pickAs, title, deletable) => {
      const el = makeRow(s, pickAs, title, deletable);
      liveRows.set(rowKey(s), { el, sig: rowSig(s), args: [pickAs, title, deletable] });
      return el;
    };
    makeRowFn = (...a) => makeRow(...a);
    const makeRow = (s, pickAs, title, deletable) => h("div", { class: "set" },
      h("div", { class: "set-head" }, h("h3", {}, title || s.name), s.done ? null : item.busy ? h("span", { class: "tag amber" }, "rendering…")
          : h("span", { class: s.variants.length ? "tag" : "tag bad" }, s.variants.length ? "unfinished" : "failed"),
        h("span", { class: "muted small", title: s.prompt }, [s.params.denoise && s.params.denoise !== "n/a" ? `denoise ${s.params.denoise}` : "", s.params.lora || "",
          s.params.palette && s.params.palette !== "none" ? "palette " + base(s.params.palette).replace(/\.json$/, "") : ""].filter(Boolean).join(", ")),
        deletable ? h("span", { style: { marginLeft: "auto" } }, delBtn(s.path, `the sprite ${s.name} of this batch`, true)) : null),
      s.animation ? h("div", { class: "anim-preview" }, h("img", { class: "px", src: fileUrl(s.animation), alt: "animation of " + s.name }),
        h("div", { class: "small muted" }, "Animation preview. The sheet, the json and the gif are in the folder.")) : null,
      h("div", { class: "sprite-row" },
        s.orig ? tile({ path: s.orig, name: "original", w: s.orig_size && s.orig_size[0], h: s.orig_size && s.orig_size[1] }, { orig: true, refresh: redraw }) : null,
        s.variants.map((v) => tile(v, { pickAs, refresh: redraw, remaster: remaster(s), touchup: (x) => touchUp(x, s),
          cleanup: (x) => cleanupDialog(x, s, async () => { items = await api("/results"); drawList(); drawView(); }),
          recolour: (x) => recolourDialog(x, async () => { items = await api("/results"); drawList(); drawView(); }) })),
        !s.variants.length ? h("span", { class: "muted small" }, item.busy && !s.done ? "being rendered: they appear here when the job finishes this sprite" : "no variants") : null));
    const drawBody = () => {
      if (d.type === "single") {
        body.append(h("div", { class: "panel" },
          h("div", { class: "panel-head" }, h("div", {}, h("h2", {}, d.name), h("div", { class: "small muted" }, `Created ${fmtTime(d.created || d.mtime)}, last edited ${fmtTime(d.mtime)}`)),
            h("div", { class: "row" }, h("button", { class: "btn ghost sm", title: d.path, onclick: () => { navigator.clipboard && navigator.clipboard.writeText(d.path); toast("Folder path copied"); } }, "Copy folder path"),
              delBtn(d.path, `the result ${d.name}`))),
          d.prompt ? h("p", { class: "small muted" }, d.prompt) : null,
          setRow(d, d.target, " ")));
      } else if (d.type === "batch") {
        const classes = [...new Set(d.sets.map((s) => s.class))];
        const pickedCount = d.sets.filter((s) => s.variants.some((v) => S.picks[v.path])).length;
        const failedSets = d.sets.filter((s) => !s.variants.length && !item.busy);
        body.append(h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Batch " + d.title),
          h("div", { class: "row" }, h("span", { class: "muted small", "data-count": "1" }, `${d.sets.length - failedSets.length} sprites made, ${pickedCount} picked` + (failedSets.length ? `, ${failedSets.length} failed` : "")),
            failedSets.length && failedSets.length < d.sets.length ? h("button", { class: "btn ghost sm", onclick: () => removeResults({ paths: failedSets.map((s) => s.path) }, `the ${failedSets.length} failed sprite(s) of this batch`) }, "Delete failed") : null,
            delBtn(d.path, `the whole batch ${d.title}`))),
          d.sheets.length ? h("div", { class: "row small" }, "Sheets: ", d.sheets.map((sh) => h("a", { href: "#", onclick: (e) => { e.preventDefault(); openSprite(sh); } }, base(sh)))) : null));
        for (const cls of classes) {
          const p = h("div", { class: "panel", "data-class": cls }, h("h2", {}, cls.replace("_", " ")));
          for (const s of d.sets.filter((x) => x.class === cls)) p.append(setRow(s, s.target, null, true));
          body.append(p);
        }
      } else {
        for (const subj of d.subjects) {
          const p = h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, subj.name),
            h("div", { class: "row" }, subj.sheet ? h("button", { class: "btn sm", onclick: () => openSprite(subj.sheet) }, "Sheet") : null,
              d.subjects[0] === subj ? delBtn(d.path, `the LoRA test ${d.title}`) : null)));
          for (const c of subj.cells) p.append(setRow(c, c.target, c.name.replace(subj.name + "_", "")));
          body.append(p);
        }
      }
    };
    drawBody();
    view.append(bar, body);
    shownBusy = !!item.busy;
    shownMtime = item.mtime;
    rowShown = current;
  };

  // Live updates, every 30 s while the page is open: the list on the left picks up new and changing results, and a
  // result a job is still writing is patched in place (only the sprites that changed are redrawn, nothing else flickers).
  const itemsSig = (list) => list.map((i) => [i.path, i.count, i.tried, i.busy, i.empty, i.cover, i.mtime].join()).join("|");
  const patchView = async () => {
    const shown = current;
    let d2;
    try { d2 = await api("/results/detail?path=" + encodeURIComponent(shown)); } catch { return; }
    if (current !== shown || !document.body.contains(view)) return;
    const sets = d2.type === "batch" ? d2.sets : d2.type === "single" ? [d2] : d2.subjects.flatMap((x) => x.cells);
    let rebuild = false;
    for (const x of sets) {
      const old = liveRows.get(rowKey(x));
      if (!old) {  // a new sprite of a batch: its row goes in its class's panel, in order
        const panel = d2.type === "batch" ? view.querySelector(`[data-class="${CSS.escape(x.class)}"]`) : null;
        if (!panel) { rebuild = true; continue; }
        const args = [x.target, null, true];
        const el = makeRowFn(x, ...args);
        const next = sets.slice(sets.indexOf(x) + 1).map((y) => liveRows.get(rowKey(y))).find((e) => e && e.el.parentNode === panel);
        panel.insertBefore(el, next ? next.el : null);
        liveRows.set(rowKey(x), { el, sig: rowSig(x), args });
        continue;
      }
      const sig = rowSig(x);
      if (sig === old.sig) continue;
      const el = makeRowFn(x, ...old.args);
      old.el.replaceWith(el);
      liveRows.set(rowKey(x), { el, sig, args: old.args });
    }
    if (rebuild) { await drawView(); return; }  // a sprite appeared that has no row yet: draw the whole result once
    const count = view.querySelector("[data-count]");
    if (count && d2.type === "batch") {
      const picked = d2.sets.filter((x) => x.variants.some((v) => S.picks[v.path])).length;
      count.textContent = `${d2.sets.length} sprites made, ${picked} picked`;
    }
  };
  let shownBusy = false, shownMtime = 0, rowShown = null, liveRows = new Map(), makeRowFn = null;
  const rowKey = (x) => x.path || x.target || x.name;
  const rowSig = (x) => (x.done ? "d" : "r") + "|" + (x.orig || "") + "|" + (x.animation || "") + "|" + x.variants.map((v) => v.path).join(",");
  // The list changes rarely: one look every 30 s, and a running result is patched row by row (no signature: the
  // list and the view each compare themselves with what they show).
  const liveLoop = autoRefresh({
    host: view,
    first: false,
    fetch: () => api("/results"),
    every: () => 30000,
    rebuild: async (fresh) => {
      const listChanged = itemsSig(fresh) !== itemsSig(items);
      items = fresh;
      if (listChanged) redrawItems();
      const it = current && items.find((i) => i.path === current);
      if (it && it.busy && shownBusy) await patchView();
      else if (it && (shownBusy !== !!it.busy || (!it.busy && it.mtime !== shownMtime))) await drawView();  // finished (or changed): settle the tags and buttons
    },
  });
  liveLoop.adopt(items);
  onLeave(liveLoop.stop);

  drawList();
  drawView();
};

// The starred sprites become training sprites of a new model, or are added to an existing one.
async function picksToModel(from) {  // from: {gallery: [ids]} to use gallery images instead of the starred ones
  const n = from ? from.gallery.length : Object.keys(S.picks || {}).length;
  if (!n) { toast("Nothing picked yet: star the variants you want first.", true); return; }
  await loadCatalog();
  const models = S.catalog.models;
  const f = { mode: models.length ? "existing" : "new", model: (models[0] || {}).id || "", label: "", trigger: "", group: "", kind: "", unpick: false };
  let detail = null;
  const layer = h("div", { class: "modal dialog-layer" });
  const box = h("div", { class: "modal-box dialog-box modal-sm", role: "dialog", "aria-modal": "true" });
  layer.append(box);
  const close = () => { layer.remove(); document.removeEventListener("keydown", onKey, true); };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); } };
  layer.addEventListener("click", (e) => { if (e.target === layer) close(); });
  document.addEventListener("keydown", onKey, true);
  const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  const loadDetail = async () => {
    detail = f.mode === "existing" && f.model ? (await api("/models/" + f.model)).model : null;
    if (!detail || !detail.groups.some((g) => g.id === f.group)) f.group = "";
    if (!detail || !detail.kinds.some((k) => k.id === f.kind)) f.kind = "";
  };
  const draw = () => {
    box.innerHTML = "";
    const opt = (v, l, cur) => h("option", { value: v, selected: v === cur }, l);
    box.append(h("h2", {}, from ? "Train on gallery sprites" : "Train on picks"),
      h("p", { class: "dialog-text" }, `${n === 1 ? (from ? "The selected sprite is" : "The starred sprite is") : `The ${n} ${from ? "selected" : "starred"} sprites are`} copied (the originals stay ${from ? "in the gallery" : "in Results"}) into a model's sprites, named after their pick name. Then train that model on the Train page.`),
      h("div", { class: "field mt-4" }, seg([{ id: "existing", label: "Existing model" }, { id: "new", label: "New model" }].filter((o) => o.id === "new" || models.length), f.mode,
        async (v) => { f.mode = v; await loadDetail(); draw(); })),
      f.mode === "existing"
        ? h("div", { class: "field" }, h("label", {}, "Model"), h("select", { onchange: async (e) => { f.model = e.target.value; await busyWhile(box, loadDetail); draw(); } }, models.map((x) => opt(x.id, x.label || x.id, f.model))))
        : [h("div", { class: "field" }, h("label", {}, "Name"), h("input", { type: "text", value: f.label, placeholder: "e.g. Boss ships", oninput: (e) => { f.label = e.target.value; } })),
          h("div", { class: "field" }, h("label", {}, "Trigger word (optional)"), h("input", { type: "text", value: f.trigger, class: "mono", placeholder: "made from the name", oninput: (e) => { f.trigger = e.target.value; } }),
            h("div", { class: "hint" }, "One group, \"Main\", holds the sprites; describe it in the model afterwards."))],
      detail ? h("div", { class: "inline-fields" },
        h("div", { class: "field" }, h("label", {}, "Group"), h("select", { onchange: (e) => { f.group = e.target.value; } }, opt("", "Automatic (by file name)", f.group), detail.groups.map((g) => opt(g.id, g.label, f.group)))),
        detail.kinds.length ? h("div", { class: "field" }, h("label", {}, "Kind"), h("select", { onchange: (e) => { f.kind = e.target.value; } }, opt("", "Automatic (by file name)", f.kind), detail.kinds.map((k) => opt(k.id, k.label, f.kind)))) : null) : null,
      from ? null : h("label", { class: "row", style: { gap: "8px", margin: "10px 0" } }, h("input", { type: "checkbox", checked: f.unpick, onchange: (e) => { f.unpick = e.target.checked; } }), h("span", { class: "small" }, "Remove the stars afterwards")),
      h("div", { class: "row end mt-5" },
        h("button", { class: "btn ghost", onclick: close }, "Cancel"),
        h("button", { class: "btn primary", onclick: async () => {
          const body = { group: f.group || null, kind: f.kind || null, unpick: !from && f.unpick };
          if (from) body.gallery = from.gallery;
          if (f.mode === "new") {
            if (!f.label.trim()) { toast("Give the new model a name", true); return; }
            body.new = { id: slug(f.label), label: f.label.trim(), trigger: f.trigger.trim() };
          } else body.model = f.model;
          const r = await attempt(() => api("/picks/to-model", { body }));
          if (!r) return;
          close();
          if (!from && f.unpick) S.picks = await api("/picks");
          toast(`${r.saved.length} sprite${r.saved.length === 1 ? "" : "s"} added to ${r.model}` + (r.skipped.length ? `, ${r.skipped.length} skipped` : ""), !r.saved.length);
          location.hash = "#/models/" + r.model;
        } }, "Add to the model")));
  };
  document.body.append(layer);
  await loadDetail();
  draw();
}

async function exportPicks() {
  const r = await attempt(() => api("/picks/export", { body: {} }));
  if (r) toast(r.files.length ? `${r.files.length} sprite${r.files.length === 1 ? "" : "s"} copied to ${r.folder}` : "Nothing picked yet: star the variants you want first.", !r.files.length);
}

// ---------------------------------------------------------------- Compare

routes.compare = async (main) => {
  main.append(head("Compare", "Sprites you added with the compare button, side by side at the same scale.",
    h("button", { class: "btn ghost", onclick: () => { setTray([]); route(); } }, "Clear")));
  const body = h("div", {});
  const redraw = () => { body.innerHTML = ""; draw(); };
  main.append(viewBar(() => { main.innerHTML = ""; routes.compare(main); }), body);
  const draw = () => {
    if (!S.tray.length) {
      body.append(h("div", { class: "empty" }, "Nothing to compare yet. Use the compare button on any sprite in Results or Generate."));
      return;
    }
    body.append(h("div", { class: "panel" }, h("div", { class: "sprite-row" }, S.tray.map((t, i) => {
      const el = tile({ path: t.path, w: t.w, h: t.h, name: t.label }, { refresh: redraw });
      const tools = el.querySelector(".tools");
      tools.innerHTML = "";
      if (i > 0) tools.append(h("button", { class: "icon-btn", title: "Move left", onclick: () => { const a = [...S.tray]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setTray(a); redraw(); } }, "‹"));
      tools.append(iconBtn("x", "Remove", () => { setTray(S.tray.filter((_, k) => k !== i)); redraw(); }));
      return el;
    }))));
  };
  await loadPicks();
  draw();
};

// ---------------------------------------------------------------- Gallery
//
// The sprites a user keeps: a copy of the image and the recipe (LoRA, epoch, seed, prompt...) that made it. It stays
// when its result is deleted; while it is here the LoRA it was made with cannot be deleted.

async function downloadGalleryZip(ids, folders) {
  try {
    const r = await fetch("/api/gallery/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, folders }) });
    if (!r.ok) { let m = r.statusText; try { const d = await r.json(); m = d.detail || d.error || m; } catch (_) { /* not JSON */ } throw new Error(m); }
    const url = URL.createObjectURL(await r.blob());
    const a = h("a", { href: url, download: "gallery.zip" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`${ids.length} sprite${ids.length === 1 ? "" : "s"} exported (gallery.zip, with manifest.json)`);
  } catch (e) { toast(String(e.message || e), true); }
}

function galleryDialog(id, folders, onChange) {
  api(`/gallery/${id}`).then((g) => {
    const mine = g.access === "write";
    const li = g.lora_info || {};
    const p = g.params || {};
    const layer = h("div", { class: "modal dialog-layer" });
    const done = (changed) => { layer.remove(); document.removeEventListener("keydown", onKey, true); if (changed) onChange(); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
    const name = h("input", { type: "text", value: g.name, disabled: !mine });
    const folder = h("input", { type: "text", value: g.folder || "", list: "g-folders", disabled: !mine, placeholder: "no folder" });
    const tags = h("input", { type: "text", value: (g.tags || []).join(", "), disabled: !mine, placeholder: "comma separated" });
    const note = h("textarea", { rows: 2, disabled: !mine, placeholder: "a note" }, g.note || "");
    const row = (k, v) => v === "" || v == null ? null : h("tr", {}, h("td", { class: "muted small" }, k), h("td", { class: "small" }, v));
    const save = async () => {
      const r = await attempt(() => api(`/gallery/${id}`, { method: "PATCH", body: { name: name.value, folder: folder.value, tags: tags.value.split(","), note: note.value } }), "Saved");
      if (r) done(true);
    };
    const img = h("img", { class: "px", src: `/api/gallery/${id}/image`, alt: g.name, style: { maxWidth: "100%", maxHeight: "300px", minWidth: "128px", objectFit: "contain", background: "var(--panel)" } });
    layer.append(h("div", { class: "modal-box dialog-box modal-md", role: "dialog", "aria-modal": "true" },
      h("h2", {}, g.name),
      h("div", { class: "row", style: { alignItems: "flex-start", gap: "18px", flexWrap: "wrap" } },
        h("div", {}, img, h("div", { class: "small muted mt-2" }, `${g.w} × ${g.h} px`)),
        h("div", { style: { flex: "1 1 280px" } },
          h("table", {}, h("tbody", {},
            row("LoRA", g.lora ? [g.lora, li.epoch != null ? ` · epoch ${li.epoch}` : li.final ? " · last epoch" : ""] : "none recorded"),
            row("Checkpoint", li.checkpoint), row("Trained", li.trained ? fmtTime(li.trained) : ""),
            row("Seed", g.seed ? h("span", { class: "seed", title: "Click to copy", onclick: () => { navigator.clipboard && navigator.clipboard.writeText(String(g.seed)); toast("Seed copied"); } }, String(g.seed)) : ""),
            row("Model", g.model), row("Group", g.group), row("Kind", g.kind),
            row("Settings", Object.entries(p).filter(([k]) => !["name", "model", "group", "kind", "lora"].includes(k)).map(([k, v]) => `${k}=${v}`).join("  ")),
            row("Prompt", g.prompt), row("Extra", g.what), row("Saved", fmtTime(g.created)), row("Owner", g.owner))),
          h("p", { class: "hint" }, "The recipe cannot be changed. The LoRA file cannot be deleted while this image is in the gallery (renaming it is fine)."))),
      h("div", { class: "stack", style: { gap: "8px", marginTop: "12px" } },
        h("label", {}, "Name", name), h("label", {}, "Folder", folder), h("label", {}, "Tags", tags), h("label", {}, "Note", note)),
      h("div", { class: "row", style: { marginTop: "16px", justifyContent: "space-between", flexWrap: "wrap" } },
        h("div", { class: "row" },
          shareButton("gallery", id, g, g.name, () => done(true)),
          h("a", { class: "btn ghost sm", href: `/api/gallery/${id}/image`, download: g.name + ".png" }, "Download"),
          mine ? h("button", { class: "btn danger sm", type: "button", onclick: async () => {
            if (await askConfirm(`Remove ${g.name} from the gallery? The image and its recipe are erased.`, { danger: true, ok: "Remove", title: "Remove from the gallery" })) {
              const r = await attempt(() => api("/gallery/delete", { body: { ids: [id] } }), "Removed"); if (r) done(true);
            } } }, "Remove") : null),
        h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => done(false) }, mine ? "Cancel" : "Close"),
          mine ? h("button", { class: "btn primary", type: "button", onclick: save }, "Save") : null))));
    layer.addEventListener("click", (e) => { if (e.target === layer) done(false); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(layer);
  }).catch((e) => toast(String(e.message || e), true));
}

routes.gallery = async (main) => {
  const state = Object.assign({ find: "", folders: [], tags: [], noFolder: [], noTag: [], who: "all" }, store.get("gallery", {}));
  // (older saved filters held one folder and one tag)
  if (state.folder !== undefined) { if (state.folder !== "*") state.folders = [state.folder]; delete state.folder; }
  if (state.tag !== undefined) { if (state.tag) state.tags = [state.tag]; delete state.tag; }
  const keep = () => store.set("gallery", state);
  const sel = new Set();
  let items = [];
  main.append(head("Gallery", "The sprites you keep, each with the recipe that made it (LoRA, epoch, seed, prompt). They stay here when their results are deleted, and the LoRA they were made with cannot be deleted while they do. Keep one with the bookmark button in Results."));
  const body = h("div", {});
  main.append(body);
  const load = async () => { items = (await api("/gallery")).items; draw(); };
  const count = (list, f) => { const m = new Map(); list.forEach((i) => f(i).forEach((k) => m.set(k, (m.get(k) || 0) + 1))); return m; };
  // The items the filters keep; `skip` leaves one filter out ("folder" or "tag"), so a chip counts what it would show.
  const filtered = (skip) => {
    // Search words all have to match; a word starting with "-" must not match.
    const words = state.find.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const want = words.filter((w) => w[0] !== "-");
    const nope = words.filter((w) => w[0] === "-" && w.length > 1).map((w) => w.slice(1));
    return items.filter((i) =>
      (skip === "folder" || ((!state.folders.length || state.folders.includes(i.folder || "")) && !state.noFolder.includes(i.folder || ""))) &&
      (skip === "tag" || (state.tags.every((t) => (i.tags || []).includes(t)) && !(i.tags || []).some((t) => state.noTag.includes(t)))) &&
      (state.who === "all" || (state.who === "mine" ? i.owner === ME.username : i.owner !== ME.username)) &&
      ((txt) => want.every((w) => txt.includes(w)) && !nope.some((w) => txt.includes(w)))(
        [i.name, i.lora, i.model, i.group, i.kind, String(i.seed), i.folder, ...(i.tags || [])].join(" ").toLowerCase()));
  };
  const draw = () => {
    for (const id of [...sel]) if (!items.some((i) => i.id === id)) sel.delete(id);
    const shown0 = filtered();
    const folders = count(filtered("folder"), (i) => [i.folder || ""]);
    const tagCounts = count(shown0, (i) => i.tags || []);  // what each tag leaves of what is shown now
    const allFolders = [...new Set(items.map((i) => i.folder || ""))];
    const shown = filtered();
    for (const id of [...sel]) if (!shown.some((i) => i.id === id)) sel.delete(id);  // only what is on screen stays selected
    const names = [...new Set([...allFolders, ...state.folders, ...state.noFolder])].filter(Boolean).sort();
    const chip = (label, on, fn, title, off) => h("button", { class: "chip" + (on ? " on" : "") + (off ? " off" : ""), type: "button", title, onclick: fn }, off ? "not " + label : label);
    // Click: add it to what is shown; click again: hide it instead; once more: clear it. Folders: any of the chosen; tags: all of them.
    const cycle = (key, noKey, v) => () => {
      if (state[key].includes(v)) { state[key] = state[key].filter((x) => x !== v); state[noKey] = [...state[noKey], v]; }
      else if (state[noKey].includes(v)) state[noKey] = state[noKey].filter((x) => x !== v);
      else state[key] = [...state[key], v];
      keep(); draw();
    };
    const hint = "Click: show it (click several: folders any of them, tags all of them). Click again: hide it. A third time: clear.";
    const ids = shown.map((i) => i.id);
    const writable = [...sel].filter((id) => (items.find((i) => i.id === id) || {}).access === "write");
    body.replaceChildren(
      h("datalist", { id: "g-folders" }, names.map((n) => h("option", { value: n }))),
      h("div", { class: "panel" },
        h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap" } },
          h("input", { type: "search", placeholder: "Search; -word hides matches", title: "Words must all match. A word starting with - excludes: swarm -veteran", value: state.find, style: { maxWidth: "260px" }, oninput: (e) => {  // (the counts follow the search: draw it all again, keeping the cursor in the box)
            state.find = e.target.value; keep(); draw();
            const box = body.querySelector("input[type=search]");
            box.focus(); box.setSelectionRange(box.value.length, box.value.length);
          } }),
          (state.find.trim() || state.who !== "all" || state.folders.length || state.noFolder.length || state.tags.length || state.noTag.length)
            ? h("button", { class: "btn ghost sm", type: "button", title: "Remove the search and every filter", onclick: () => {
              Object.assign(state, { find: "", who: "all", folders: [], noFolder: [], tags: [], noTag: [] }); keep(); draw();
            } }, "Clear all filters") : null,
          chip("All", state.who === "all", () => { state.who = "all"; keep(); draw(); }), chip("Mine", state.who === "mine", () => { state.who = "mine"; keep(); draw(); }),
          chip("Shared with me", state.who === "shared", () => { state.who = "shared"; keep(); draw(); })),
        h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap", marginTop: "8px" } }, h("span", { class: "label" }, "Folders"),
          chip(`All (${filtered("folder").length})`, !state.folders.length && !state.noFolder.length, () => { state.folders = []; state.noFolder = []; keep(); draw(); }),
          folders.has("") || state.folders.includes("") || state.noFolder.includes("") ? chip(`No folder (${folders.get("") || 0})`, state.folders.includes(""), cycle("folders", "noFolder", ""), hint, state.noFolder.includes("")) : null,
          names.map((n) => chip(`${n} (${folders.get(n) || 0})`, state.folders.includes(n), cycle("folders", "noFolder", n), hint, state.noFolder.includes(n)))),
        tagCounts.size || state.tags.length || state.noTag.length ? h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap", marginTop: "8px" } }, h("span", { class: "label" }, "Tags"),
          [...new Set([...tagCounts.keys(), ...state.tags, ...state.noTag])].sort().map((t) => chip(`${t} (${tagCounts.get(t) || 0})`, state.tags.includes(t), cycle("tags", "noTag", t), hint, state.noTag.includes(t)))) : null),
      h("div", { class: "row", style: { gap: "8px", flexWrap: "wrap", margin: "12px 0" } },
        h("label", { class: "row", style: { gap: "6px" } }, h("input", { type: "checkbox", checked: ids.length > 0 && ids.every((id) => sel.has(id)),
          onchange: (e) => { ids.forEach((id) => (e.target.checked ? sel.add(id) : sel.delete(id))); draw(); } }), `Select all shown (${shown.length})`),
        h("span", { class: "muted small" }, shown.length === items.length ? `${items.length} sprites` : `${shown.length} of ${items.length} sprites`),
        sel.size ? [
          h("span", { class: "muted small" }, `${sel.size} selected`),
          h("button", { class: "btn sm", onclick: () => downloadGalleryZip([...sel], false) }, "Export zip"),
          h("button", { class: "btn sm", title: "Gallery folders become folders in the zip", onclick: () => downloadGalleryZip([...sel], true) }, "Export zip with folders"),
          h("button", { class: "btn sm", title: "Copy the selected sprites into a new or existing model as training sprites", onclick: () => picksToModel({ gallery: [...sel] }) }, "Train on these…"),
          writable.length ? [
            h("button", { class: "btn sm", onclick: async () => {
              const fc = count(items, (i) => [i.folder || ""]);
              const choices = [...fc.keys()].sort().map((n) => ({ value: n, label: n ? `${n} (${fc.get(n)})` : `No folder (${fc.get("")})` }));
              if (!fc.has("")) choices.push({ value: "", label: "No folder" });
              const f = await pickDialog({ title: "Move to a folder", text: `${writable.length} sprite${writable.length === 1 ? "" : "s"}: pick a folder or type a new name.`,
                choices, multi: false, input: "New folder name", ok: "Move" });
              if (f) { await attempt(() => api("/gallery/bulk", { body: { ids: writable, folder: f[0] } }), "Moved"); load(); }
            } }, "Move to folder"),
            h("button", { class: "btn sm", onclick: async () => {
              const tc = count(items, (i) => i.tags || []);
              const t = await pickDialog({ title: "Add tags", text: "Pick existing tags and/or type new ones, separated by commas.",
                choices: [...tc.keys()].sort().map((n) => ({ value: n, label: `${n} (${tc.get(n)})` })), input: "New tags, comma separated", ok: "Add" });
              if (t) { await attempt(() => api("/gallery/bulk", { body: { ids: writable, add_tags: t } }), "Tags added"); load(); }
            } }, "Add tags"),
            h("button", { class: "btn sm", onclick: async () => {
              const own = items.filter((i) => writable.includes(i.id));
              const tc = count(own, (i) => i.tags || []);
              const t = await pickDialog({ title: "Remove tags", text: "The tags the selected sprites carry (with how many have each):",
                choices: [...tc.keys()].sort().map((n) => ({ value: n, label: `${n} (${tc.get(n)})` })), input: "Type to filter the tags", create: false,
                none: "The selected sprites have no tags.", ok: "Remove" });
              if (t) { await attempt(() => api("/gallery/bulk", { body: { ids: writable, remove_tags: t } }), "Tags removed"); load(); }
            } }, "Remove tags"),
            h("button", { class: "btn danger sm", onclick: async () => {
              if (await askConfirm(`Remove ${writable.length} image${writable.length === 1 ? "" : "s"} from the gallery? The images and their recipes are erased; their LoRAs are free to delete again if nothing else uses them.`, { danger: true, ok: "Remove", title: "Remove from the gallery" })) {
                await attempt(() => api("/gallery/delete", { body: { ids: writable } }), "Removed"); sel.clear(); load();
              }
            } }, "Remove from gallery")] : null,
          h("button", { class: "btn ghost sm", onclick: () => { sel.clear(); draw(); } }, "Clear")] : null),
      grid);
    drawGrid();
  };
  const grid = h("div", { class: "gallery-grid" });
  const drawGrid = () => {
    const shown = filtered();
    grid.replaceChildren(...(shown.length ? shown.map((i) => h("div", { class: "tile g-card" + (sel.has(i.id) ? " picked" : "") },
      h("label", { class: "g-check" }, h("input", { type: "checkbox", checked: sel.has(i.id), "aria-label": "Select " + i.name,
        onchange: (e) => { if (e.target.checked) sel.add(i.id); else sel.delete(i.id); draw(); } })),
      h("div", { class: "stage " + ltClass(), title: "Open: recipe, folder, tags, sharing", onclick: () => galleryDialog(i.id, [], load) },
        h("img", { class: "px g-img", src: `/api/gallery/${i.id}/image`, alt: i.name, loading: "lazy" })),
      h("div", { class: "cap" }, h("div", { class: "cap-text" },
        h("div", { class: "name", title: i.name }, i.name),
        h("div", { class: "secs" }, [i.seed ? "seed " + i.seed : "", i.epoch != null ? "epoch " + i.epoch : ""].filter(Boolean).join(" · ")),
        i.folder || (i.tags || []).length ? h("div", { class: "secs" }, [i.folder ? "📁 " + i.folder : "", ...(i.tags || []).map((t) => "#" + t)].filter(Boolean).join(" ")) : null),
        ownerBadge(i)))) : [h("p", { class: "muted" }, items.length ? "Nothing matches." : "Nothing here yet: use the bookmark button on a sprite in Results to keep it.")]));
  };
  await load();
};
