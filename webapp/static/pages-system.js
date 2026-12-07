// Sprite Studio front end: Jobs, Settings, Storage, Users, Updates: running and keeping the app.
// Plain script loaded after app.js (which holds the helpers and the router).
"use strict";

routes.jobs = async (main, parts) => {
  if (parts[0]) return jobDetail(main, parts[0]);
  main.append(head("Jobs", "Everything the app ran. GPU jobs run one at a time, in order; training sets are built at once.",
    h("div", { class: "row", style: { gap: "8px" } },
      h("button", { class: "btn ghost", title: "Removes the jobs that succeeded; failed and cancelled ones stay so you can read why", onclick: async () => { if (await attempt(() => api("/jobs?only=done", { method: "DELETE" }), "Successful jobs cleared")) route(); } }, "Clear successful"),
      h("button", { class: "btn ghost danger", title: "Removes every job that is not running or waiting, failed ones too", onclick: async () => {
        if (await askConfirm("Remove every finished job, the failed and cancelled ones too, with their logs?", { danger: true, ok: "Clear all", title: "Clear finished jobs" })) { if (await attempt(() => api("/jobs", { method: "DELETE" }), "Finished jobs cleared")) route(); }
      } }, "Clear all finished"))));
  const box = h("div", { class: "panel" });
  main.append(box);
  const paging = Object.assign({ page: 0, size: 25 }, store.get("jobs_paging", {}));
  const draw = (jobs) => {
    box.innerHTML = "";
    if (!jobs.length) { box.append(h("div", { class: "empty" }, "No jobs yet.")); return; }
    const pg = pageOf(jobs, paging);
    box.append(h("table", {}, h("thead", {}, h("tr", {}, ["Job", "Status", "Progress", "Started", "Took", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, pg.rows.map((j) => h("tr", { class: j.foreign ? "" : "clickable", onclick: () => { if (!j.foreign) location.hash = "#/jobs/" + j.id; } },
        h("td", {}, j.foreign ? h("span", { class: "muted" }, j.title) : j.title, h("div", { class: "faint small" }, j.kind, j.owner && (isAdmin() || j.foreign) ? " · " + j.owner : "")),
        h("td", {}, statusLabel(j)),
        h("td", { style: { width: "220px" } }, j.status === "running" ? [progressBar(j), h("div", { class: "small muted" }, (j.progress && j.progress.text) || "")] : null),
        h("td", { class: "small muted nowrap" }, fmtTime(j.started || j.created)),
        h("td", { class: "small muted nowrap" }, j.started && j.ended ? fmtDur(j.ended - j.started) : ""),
        h("td", { class: "nowrap" }, j.foreign ? null : ["running", "queued"].includes(j.status)
          ? h("button", { class: "btn danger sm", onclick: (e) => { e.stopPropagation(); attempt(() => api(`/jobs/${j.id}/cancel`, { body: {} }), "Cancelled").then(() => loop.poll({ force: true })); } }, "Cancel")
          : ["failed", "cancelled", "interrupted"].includes(j.status)
            ? h("button", { class: "btn sm", onclick: (e) => { e.stopPropagation(); attempt(() => api(`/jobs/${j.id}/retry`, { body: {} }), "Queued again").then(() => loop.poll({ force: true })); } }, "Run again") : null))))));
    const pgr = pager(jobs.length, paging, () => { store.set("jobs_paging", { size: paging.size }); loop.poll({ force: true }); });
    if (pgr) box.append(pgr);
  };
  const busy = (jobs) => jobs.some((j) => ["running", "queued"].includes(j.status));
  const loop = autoRefresh({
    fetch: () => api("/jobs"),
    // the page shown: its rows' status and progress
    signature: (jobs) => JSON.stringify([jobs.length, paging.page, paging.size, pageOf(jobs, paging).rows.map((j) => [j.id, j.status, j.position, j.progress && j.progress.text, j.progress && j.progress.fraction, j.ended])]),
    rebuild: draw,
    every: (jobs) => (busy(jobs) ? 3000 : 15000),  // idle: a slow look, for jobs started from elsewhere
  });
};

async function jobDetail(main, id) {
  const j = await api("/jobs/" + id);
  main.append(head(j.title, null, h("a", { class: "btn ghost", href: "#/jobs" }, "All jobs")));
  const resBox = h("div", {});
  const panel = jobPanel(id, async (done) => {
    if (done.kind !== "generate") return;
    const r = await api("/jobs/" + id).catch(() => null);
    if (!r || !r.result) return;
    const res = r.result;
    const drawR = () => {
      resBox.innerHTML = "";
      resBox.append(h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Result"),
        h("a", { class: "btn sm", href: "#/results?path=" + encodeURIComponent(res.path) }, "Open in Results")),
        h("div", { class: "sprite-row" },
          res.orig ? tile({ path: res.orig, name: "before", w: res.orig_size && res.orig_size[0], h: res.orig_size && res.orig_size[1] }, { orig: true, refresh: drawR }) : null,
          res.variants.map((v) => tile(v, { pickAs: res.target, refresh: drawR, touchup: (x) => touchUp(x, res) })))));
    };
    await loadPicks();
    drawR();
  }, { detail: true });
  onLeave(() => panel.stop());
  main.append(panel, resBox);
  const logBox = h("pre", { class: "log", style: { maxHeight: "60vh" } });
  main.append(h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "Log"), h("span", { class: "faint small mono" }, j.log)),
    h("p", { class: "small muted mono" }, j.cmd.join(" ")),
    j.out ? h("p", { class: "small" }, "Output: ", h("a", { href: "#/results?path=" + encodeURIComponent(j.out) }, j.out)) : null, logBox));
  autoRefresh({
    fetch: async () => ({ status: (await api("/jobs/" + id)).status, log: await api(`/jobs/${id}/log`).catch(() => "") }),
    signature: ({ status, log }) => status + "|" + log.length,
    rebuild: ({ log }) => {
      const atEnd = logBox.scrollTop + logBox.clientHeight >= logBox.scrollHeight - 30;
      logBox.textContent = log;
      if (atEnd) logBox.scrollTop = logBox.scrollHeight;
    },
    every: ({ status }) => (["running", "queued"].includes(status) ? 2500 : null),
  });
}

// ---------------------------------------------------------------- Settings

routes.settings = async (main) => {
  const d = await api("/settings");
  const s = Object.assign({}, d.settings);
  main.append(head("Settings", "Where the sprites, results and models are. Empty a field to go back to its default."));
  const labels = {
    px_input: ["Source folder \"input\"", "a folder of sprites that models import from (import rules, Import from a folder)"],
    px_game: ["Source folder \"game\"", "a second source, e.g. a copy of a whole sprite folder"],
    sources: ["More source folders", "one per line, name=path, e.g. tiles=/srv/sprites/other_game/tiles"],
    px_output: ["Results", "where every run writes its sprites"],
    comfy_url: ["ComfyUI address", "the API the generator talks to"],
    comfy_dir: ["ComfyUI folder", "its models/loras holds the installed LoRAs"],
    lora_home: ["Training folder", "training sets, checkpoints and previews, one folder per category"],
    comfy_service: ["ComfyUI service", "the systemd unit the app stops and starts"],
    train_stops_comfy: ["Stop ComfyUI while training", "auto (only on cards with less than 15 GB), always or never"],
    bin_days: ["Keep the bin for (days)", "results deleted longer ago than this are erased for good; 0 keeps them for ever"],
    temp_days: ["Keep temporary files for (days)", "sketches sent for a generation, images left in ComfyUI's input folder and job logs; 0 keeps them for ever"],
  };
  const form = h("form", { class: "panel", onsubmit: async (e) => {
    e.preventDefault();
    if (await attempt(() => api("/settings", { method: "PUT", body: s }), "Settings saved")) { await loadCatalog(); route(); }
  } });
  for (const [k, [label, hint]] of Object.entries(labels)) {
    const check = d.checks[k];
    form.append(h("div", { class: "field" }, h("label", { for: "s-" + k }, label, check && check !== "ok" ? h("span", { class: "err-text" }, `  (${check})`) : null),
      k === "sources" ? h("textarea", { id: "s-" + k, rows: 3, class: "mono", oninput: (e) => { s[k] = e.target.value; } }, s[k] || "")
        : h("input", { id: "s-" + k, type: "text", value: s[k], placeholder: d.defaults[k], oninput: (e) => { s[k] = e.target.value; } }),
      h("div", { class: "hint" }, hint)));
  }
  form.append(h("div", { class: "mt-5" }, h("button", { class: "btn primary", type: "submit" }, "Save settings")));
  const missing = Object.entries(d.scripts_found).filter(([, ok]) => !ok).map(([n]) => n);
  main.append(h("div", { class: "grid-2" }, form, h("div", { class: "stack" },
    h("div", { class: "panel" }, h("h2", {}, "Checks"),
      h("table", {}, h("tbody", {},
        h("tr", {}, h("td", {}, "Scripts"), h("td", { class: missing.length ? "err-text" : "ok-text" }, missing.length ? "missing: " + missing.join(", ") : "found in " + d.scripts)),
        h("tr", {}, h("td", {}, "ComfyUI control"), h("td", { class: d.can_control_comfy ? "ok-text" : "err-text" }, d.can_control_comfy ? "the app can stop and start it" : "not allowed: add the sudo rule from run.sh")),
        Object.entries(d.checks).map(([k, v]) => h("tr", {}, h("td", {}, labels[k][0]), h("td", { class: v === "ok" ? "ok-text" : "err-text" }, v === "ok" ? "found" : v)))))),
    h("div", { class: "panel" }, h("h2", {}, "Picked sprites"),
      h("p", { class: "muted small" }, "Export picks (Results) copies every starred variant to the results folder's picked/, named after the sprite it replaces, ready to copy back into your project."),
      h("button", { class: "btn", onclick: exportPicks }, "Export picks")))));
};

// ---------------------------------------------------------------- Storage

routes.storage = async (main) => {
  if (!isAdmin()) { main.append(h("div", { class: "note bad" }, "Only an administrator sees the storage.")); return; }
  const box = h("div", { class: "stack" });
  main.append(head("Storage", "What takes room on the disks, and what the app can give back. Results, models, LoRAs and base models are never erased from here: only the bin, sketches sent for a generation, temporary images and job logs."), box);
  const run = async (c, all) => {
    const text = all
      ? `Erase everything in "${c.label}" now? This cannot be undone.`
      : `Erase what is older than the retention (${c.id === "bin" ? "bin" : "temporary files"} days, in Settings) in "${c.label}"?`;
    if (!(await askConfirm(text, { danger: true, ok: "Erase", title: "Free space" }))) return;
    const r = await attempt(() => api("/storage/clean", { body: { what: c.clean, all } }));
    if (r) { toast(`${r.freed.count} item(s), ${fmtBytes(r.freed.bytes)} freed`); draw(r.storage); }
  };
  const draw = (d) => {
    const max = Math.max(1, ...d.categories.map((c) => c.bytes));
    box.replaceChildren(
      h("div", { class: "panel" }, h("div", { class: "panel-head" }, h("h2", {}, "By kind of file"), h("span", { class: "muted small" }, "Total " + fmtBytes(d.total))),
        h("div", { class: "table-wrap" }, h("table", {}, h("tbody", {}, d.categories.map((c) => h("tr", {},
          h("td", {}, c.label, h("div", { class: "faint small mono" }, c.path), h("div", { class: "bar", style: { marginTop: "6px", maxWidth: "420px" } }, h("i", { style: { width: Math.round((c.bytes / max) * 100) + "%" } }))),
          h("td", { class: "nowrap" }, fmtBytes(c.bytes)),
          h("td", { class: "nowrap", style: { textAlign: "right" } }, c.clean ? [
            h("button", { class: "btn ghost sm", type: "button", disabled: !c.bytes, onclick: () => run(c, false) }, "Clean old"), " ",
            h("button", { class: "btn ghost danger sm", type: "button", disabled: !c.bytes, onclick: () => run(c, true) }, "Erase all")] : null))))))),
      h("div", { class: "grid-2" },
        h("div", { class: "panel" }, h("h2", {}, "Disks"), h("table", {}, h("tbody", {}, d.disks.map((k) => h("tr", {},
          h("td", {}, k.what.join(", ")), h("td", { style: { width: "30%" } }, h("div", { class: "bar" }, h("i", { style: { width: Math.round((k.used / k.total) * 100) + "%" } }))),
          h("td", { class: "nowrap small" }, `${fmtBytes(k.free)} free of ${fmtBytes(k.total)}`)))))),
        h("div", { class: "panel" }, h("h2", {}, "Retention"),
          h("p", { class: "small muted" }, `The bin keeps ${d.retention.bin_days || "no limit of"} days; temporary files ${d.retention.temp_days || "no limit of"} days. The app cleans by itself every few hours, when no job runs.`),
          h("a", { class: "btn sm", href: "#/settings" }, "Change in Settings"))),
      h("div", { class: "grid-2" },
        h("div", { class: "panel" }, h("h2", {}, "Models by size"),
          d.models.length ? h("div", { class: "table-wrap" }, h("table", {},
            h("thead", {}, h("tr", {}, ["Model", "Total", "Sprites", "Training sets", "Checkpoints"].map((t) => h("th", {}, t)))),
            h("tbody", {}, d.models.map((m) => h("tr", {}, h("td", {}, h("a", { href: "#/models/" + m.id }, m.id)), h("td", {}, fmtBytes(m.bytes)),
              h("td", {}, fmtBytes(m.sprites)), h("td", {}, fmtBytes(m.datasets)), h("td", {}, fmtBytes(m.checkpoints))))))) : h("div", { class: "empty" }, "No model yet."),
          h("p", { class: "hint" }, "Old checkpoints are cleaned from the Train page of each model.")),
        h("div", { class: "panel" }, h("h2", {}, "Base models"),
          d.bases.length ? h("table", {}, h("tbody", {}, d.bases.map((b) => h("tr", {}, h("td", { class: "mono small" }, b.name), h("td", { class: "nowrap" }, fmtBytes(b.bytes)))))) : h("div", { class: "empty" }, "No base model found in ComfyUI's checkpoints folder."))));
  };
  draw(await api("/storage"));
};

routes.users = (main) => usersPage(main);

routes.updates = async (main) => {
  if (!isAdmin()) { main.append(h("div", { class: "note bad" }, "Only an administrator updates Sprite Studio, ComfyUI and kohya sd-scripts.")); return; }
  const box = h("div", { class: "stack" });
  const note = h("p", { class: "muted small" });
  main.append(head("Updates", "Sprite Studio, ComfyUI and kohya sd-scripts move to their latest released version only (a vX.Y.Z tag), never to unfinished work. Checking only reads; updating never touches your models, LoRAs or results. If an update fails its check, the previous version is put back automatically."),
    h("div", { class: "row mb-3" }, h("button", { class: "btn", type: "button", id: "recheck" }, "Check again"), note), box);
  const targets = { "Sprite Studio": "studio", "ComfyUI": "comfyui", "kohya sd-scripts": "sd-scripts" };
  let data = null, checking = false;
  const start = async (target, text, title, ok) => {
    if (!(await askConfirm(text, { ok, title }))) return;
    const job = await attempt(() => api("/updates/apply", { body: { target } }), "Started");
    if (job) location.hash = "#/jobs/" + job.id;
  };
  const studioNotes = (it) => [
    it.pending ? h("div", { class: "note warn" }, `Version ${it.pending.to} was installed and has not been confirmed yet. It is confirmed once it has run for 25 seconds; if it does not start, the previous version comes back on its own.`) : null,
    it.last && it.last.status === "rolled back" ? h("div", { class: "note bad" }, `The last update (to ${it.last.from || "?"}) was rolled back: ${it.last.reason || "it failed"}. You are on ${it.last.to}.`) : null,
  ];
  const draw = () => {
    note.textContent = checking ? "Checking…" : data ? "Checked " + fmtTime(data.checked) : "";
    box.replaceChildren(...(data ? data.items.map((it) => h("div", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", {}, it.name),
        it.ok ? (it.behind ? h("span", { class: "tag amber" }, `${it.latest} available`) : h("span", { class: "tag ok" }, "up to date")) : h("span", { class: "tag bad" }, "cannot check")),
      it.studio ? studioNotes(it) : null,
      it.blocked && it.blocked.length ? h("div", { class: "note warn", role: "status" }, h("b", {}, "Locked for now: "),
        it.blocked.join("; "), ". The update unlocks by itself when nothing is running (this page looks again every 10 seconds).") : null,
      it.backups_bytes ? h("p", { class: "small muted" }, `Kept previous versions: ${fmtBytes(it.backups_bytes)}`) : null,
      it.repo_url ? h("p", { class: "small" }, h("a", { href: it.repo_url, target: "_blank", rel: "noopener noreferrer" }, "GitHub page"),
        it.behind && it.release_url ? [" · ", h("a", { href: it.release_url, target: "_blank", rel: "noopener noreferrer" }, `Release ${it.latest}`)] : null) : null,
      it.behind && it.notes ? h("details", { class: "small", open: true }, h("summary", {}, `What's new in ${it.latest}`),
        h("div", { class: "md-box" }, markdown(it.notes))) : null,
      it.ok ? [
        h("p", { class: "small" }, `Installed ${it.current}`, it.current_date ? ` (${ymd(it.current_date)})` : "",
          `, latest release ${it.latest}`, it.latest_date ? ` (${ymd(it.latest_date)})` : "", h("span", { class: "muted mono" }, "  " + it.path)),
        it.dirty ? h("div", { class: "note warn" }, "Tracked files were edited here: update by hand (git stash, then update, then git stash pop), or the update refuses.") : null,
        it.behind ? h("button", { class: "btn primary", type: "button", disabled: it.dirty || (it.blocked && it.blocked.length > 0),
          title: it.blocked && it.blocked.length ? "Locked: " + it.blocked.join("; ") : "", onclick: () => start(targets[it.name],
          it.studio ? `Update Sprite Studio from ${it.current} to ${it.latest}? No job may be running. The page restarts by itself in a few seconds; if the new version does not start or answer, the previous one is put back automatically.`
            : `Update ${it.name} from ${it.current} to ${it.latest}?${it.name === "ComfyUI" ? " ComfyUI restarts at the end." : " No training should be running."} If its check fails, the previous version is put back. It runs as a job: you can follow it in Jobs.`,
          "Update " + it.name, "Update") }, "Update now") : null,
      ] : h("p", { class: "muted small" }, it.error || "unknown error"),
      it.studio && it.can_roll_back ? h("div", { class: "row mt-2" }, h("button", { class: "btn ghost sm", type: "button", disabled: it.blocked && it.blocked.length > 0,
        title: it.blocked && it.blocked.length ? "Locked: " + it.blocked.join("; ") : "", onclick: () => start("studio-rollback",
        "Put the previous Sprite Studio version back (the copy kept before the last update)? The page restarts by itself.", "Go back", "Go back") }, "Go back to the previous version")) : null)) : []));
  };
  const check = async (force) => {
    checking = true; draw();
    try { data = await api("/updates" + (force ? "?force=1" : "")); } catch (e) { toast(String(e.message || e), true); }
    checking = false; draw();
  };
  $("#recheck").addEventListener("click", () => check(true));
  await check(true);
  // The locks come and go with the jobs: the page looks again every 10 s (the check of the versions is reused, not redone).
  const live = autoRefresh({
    host: box,
    first: false,
    fetch: () => api("/updates"),
    every: () => 10000,
    signature: (d) => JSON.stringify(d.items.map((i) => [i.name, i.blocked, i.pending, i.behind])),
    rebuild: (d) => { if (!checking) { data = d; draw(); } },
  });
  live.adopt(data || { items: [] });
  onLeave(live.stop);
};
