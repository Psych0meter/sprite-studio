// Sprite Studio front end: one page, plain JavaScript, no build step.
"use strict";

// ---------------------------------------------------------------- helpers

// append() that skips null / false and flattens arrays, like h() does for its children
const nativeAppend = Element.prototype.append;
Element.prototype.append = function (...kids) {
  nativeAppend.apply(this, kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
};

const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), k === "onclick" || k === "onchange" ? loadingWhileCalling(v) : v);
    else if (k === "html") el.innerHTML = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// A request still running after a moment turns the corner spinner on (quick ones, like the status polls, never show it).
let pendingCalls = 0, pendingTimer = 0;
function pendingChange(n) {
  pendingCalls += n;
  clearTimeout(pendingTimer);
  const busy = $("#busy");
  if (!busy) return;
  if (pendingCalls > 0) pendingTimer = setTimeout(() => { busy.hidden = false; }, 400);
  else busy.hidden = true;
}

/** Marks elements as loading (dimmed, with a spinner over them) while `work` runs, and returns its result. */
async function busyWhile(els, work) {
  const list = [].concat(els).filter(Boolean);
  list.forEach((el) => el.classList.add("is-loading"));
  try { return await work(); } finally { list.forEach((el) => el.classList.remove("is-loading")); }
}

/** Wraps a click / change handler: when it returns a promise and a request is still running after a moment, the
 *  element is dimmed with a spinner until it settles (a handler waiting for the person, like a dialog, shows nothing). */
function loadingWhileCalling(fn) {
  return function (e) {
    const out = fn.call(this, e);
    if (!out || typeof out.then !== "function") return out;
    const el = e && e.currentTarget;
    if (!el || !el.classList) return out;
    const t = setTimeout(() => { if (pendingCalls > 0) el.classList.add("is-loading"); }, 250);
    const done = () => { clearTimeout(t); el.classList.remove("is-loading"); };
    out.then(done, done);
    return out;
  };
}

async function api(path, opts = {}) {
  if (opts.quiet) return apiCall(path, opts); // (background looks never turn the spinner on)
  pendingChange(1);
  try { return await apiCall(path, opts); } finally { pendingChange(-1); }
}

async function apiCall(path, opts) {
  const init = { method: opts.method || (opts.body ? "POST" : "GET"), headers: {} };
  if (opts.body !== undefined) {
    init.body = JSON.stringify(opts.body);
    init.headers["Content-Type"] = "application/json";
  }
  const r = await fetch("/api" + path, init);
  const text = await r.text();
  let data = text;
  try { data = JSON.parse(text); } catch (_) { /* plain text */ }
  if (data && typeof data === "object" && (data.login || data.must_change)) { location.reload(); return new Promise(() => {}); } // signed out, or must change the password: the sign-in page
  if (!r.ok) {
    const msg = (data && data.error) || (data && data.detail) || r.statusText;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return data;
}

function toast(msg, bad = false) {
  const t = h("div", { class: "toast" + (bad ? " bad" : "") }, msg);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), bad ? 9000 : 4500);
}

async function attempt(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const fileUrl = (p) => !p ? BLANK : "/api/file?path=" + encodeURIComponent(p) + (p.includes("/output/") ? "&t=" + Math.floor(Date.now() / 60000) : "");
const base = (p) => p.split("/").pop().replace(/\.png$/, "");
const fmtTime = (t) => t ? new Date(t * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
function fmtDur(s) {
  if (s == null) return "";
  s = Math.round(s);
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min " + String(s % 60).padStart(2, "0") + " s";
  return Math.floor(s / 3600) + " h " + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + " min";
}
const fmtBytes = (b) => b >= 1e9 ? (b / 1073741824).toFixed(1) + " GB" : b >= 1e6 ? (b / 1048576).toFixed(0) + " MB" : Math.max(0, Math.round(b / 1024)) + " KB";
const fmtMB = (b) => b ? (b / 1048576).toFixed(b > 1e9 ? 0 : 1) + " MB" : "";
function ago(t) {
  const s = Date.now() / 1000 - t;
  if (s < 90) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return fmtTime(t);
}

// 2026-11-09, in the browser's time zone.
function ymd(t) {
  const d = new Date(t * 1000);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

// Release notes and changelog text (Markdown) as elements: mdBlocks (markdown.js) reads it, the elements are built here,
// so the text is never inserted as HTML.
function mdInlineEls(list) {
  return list.map((x) => x.t === "text" ? x.v : x.t === "b" ? h("strong", {}, mdInlineEls(x.c)) : x.t === "i" ? h("em", {}, mdInlineEls(x.c))
    : x.t === "code" ? h("code", {}, x.v) : h("a", { href: x.href, target: "_blank", rel: "noopener noreferrer" }, mdInlineEls(x.c)));
}
function mdEls(blocks) {
  return blocks.map((b) => {
    if (b.t === "h") return h("h" + Math.min(6, b.n + 2), { class: "md-h" }, mdInlineEls(b.c));
    if (b.t === "p") return h("p", {}, mdInlineEls(b.c));
    if (b.t === "ul" || b.t === "ol") return h(b.t, {}, b.items.map((i) => h("li", {}, mdInlineEls(i.c), mdEls(i.sub))));
    if (b.t === "code") return h("pre", { class: "mono" }, b.text);
    if (b.t === "quote") return h("blockquote", {}, mdInlineEls(b.c));
    return h("hr", {});
  });
}
const markdown = (src) => h("div", { class: "md" }, mdEls(mdBlocks(src)));

// "epoch 8, 2026-11-09": what tells one LoRA file from another in a list.
function loraBrief(n) {
  const x = (S.catalog.loras || []).find((l) => l.name === n);
  if (!x) return "";
  const e = x.final ? "last epoch" : x.epoch ? "epoch " + x.epoch : "";
  return [e, x.created ? ymd(x.created) : ""].filter(Boolean).join(", ");
}

// The LoRA a render of model m will use (chosen: a file name, or "" for the model's default):
// {name, ok, info}. ok is false only when ComfyUI's folder is visible and the file isn't in it.
function loraFor(m, chosen) {
  const L = m.lora || { default: {}, extra: [], xl: {} };
  const all = [L.default, L.xl, ...(L.extra || [])].filter((x) => x && x.name);
  const name = chosen || (L.default && L.default.name) || m.trigger + ".safetensors";
  const info = all.find((x) => x.name === name) || (S.catalog.loras || []).find((x) => x.name === name) || { name };
  const installed = info.installed !== undefined ? info.installed : (S.catalog.loras || []).some((x) => x.name === name);
  return { name, info, ok: installed || L.dir_ok === false };
}

// One line saying which LoRA a render uses and where it came from, or why nothing can render.
function loraNote(m, chosen, onTrain) {
  const { name, info, ok } = loraFor(m, chosen);
  if (!ok && onTrain) return h("div", { class: "note warn lora-note" }, `Nothing installed yet: click Use on the epoch you prefer, it becomes ${name}, the LoRA generation uses.`);
  if (!ok) {
    return h("div", { class: "note bad lora-note" }, h("b", {}, `No LoRA installed for ${m.label}. `),
      `${name} isn't in ComfyUI's models/loras, so nothing can be rendered with it. Train the model, then pick an epoch and click Use on `,
      h("a", { href: "#/train/" + m.id }, "the Train page"), ".");
  }
  const where = info.checkpoint
    ? [info.final ? "the final epoch" : `epoch ${info.epoch}`, ` of the training of ${fmtTime(info.trained)}`, `, installed ${ago(info.installed_at)}`]
    : info.mtime ? [`installed ${ago(info.mtime)}`, h("span", { class: "muted" }, " (copied outside the app: epoch unknown)")] : [];
  return h("div", { class: "note ok lora-note" }, onTrain ? "In use: " : "LoRA ", h("b", { class: "mono" }, name), info.base && info.base !== "sd15" ? ` (${info.base_label}, ${baseOf(info.base).res || ""} px)` : "", where.length ? ": " : "", where,
    onTrain ? null : [" ", h("a", { href: "#/train/" + m.id, class: "small" }, "Change")]);
}

// The base models (SD 1.5, SDXL, the ones added on the Base models page), as the catalog lists them.
function baseOf(id) {
  return ((S.catalog && S.catalog.bases) || []).find((b) => b.id === id) || { id, label: id, arch: id === "sdxl" ? "sdxl" : "sd15", res: id === "sdxl" ? 1024 : 512, suffix: id === "sdxl" ? "_xl" : "" };
}

// " (SDXL)" after the name of a LoRA that was not made on SD 1.5.
function baseNote(name) {
  const row = (S.catalog.loras || []).find((x) => x.name === name);
  return row && row.base && row.base !== "SD 1.5" ? ` (${row.base})` : "";
}

// The model's installed LoRAs, for a "LoRA" select.
function loraOptions(m, chosen) {
  const L = m.lora || { extra: [] };
  const names = [L.xl, ...(L.extra || [])].filter((x) => x && x.installed).map((x) => x.name);
  const others = (S.catalog.loras || []).map((x) => x.name).filter((n) => !names.includes(n) && n !== (L.default && L.default.name));
  const def = (L.default && L.default.name) || m.trigger + ".safetensors";
  return [h("option", { value: "" }, `Default: ${def}` + (L.default && L.default.installed === false ? " (not installed)" : loraBrief(def) ? ` (${loraBrief(def)})` : "")),
    names.length ? h("optgroup", { label: "This model" }, names.map((n) => h("option", { value: n, selected: n === chosen }, n + (baseNote(n)) + (loraBrief(n) ? ` (${loraBrief(n)})` : "")))) : null,
    others.length ? h("optgroup", { label: "Other LoRAs" }, others.map((n) => h("option", { value: n, selected: n === chosen }, n + (loraBrief(n) ? ` (${loraBrief(n)})` : "")))) : null];
}

const store = {
  get(k, d) { try { const v = localStorage.getItem("ss." + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem("ss." + k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
};

const ICONS = {
  star: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.2 4.1 13.3 5 9 1.7 6l4.4-.5z"/></svg>',
  starOff: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.3" d="M8 1.5l1.9 4 4.4.5-3.3 3 .9 4.3L8 11.2 4.1 13.3 5 9 1.7 6l4.4-.5z"/></svg>',
  compare: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.3" d="M2 3h5v10H2zM9 3h5v10H9z"/></svg>',
  palette: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.3" d="M8 1.8C4.5 1.8 1.8 4.4 1.8 7.7c0 3.3 2.6 6.4 5.6 6.4 1.2 0 1.3-1 .8-1.7-.5-.8 0-1.8 1-1.8h1.7c1.9 0 3.3-1.5 3.3-3.3 0-3-2.8-5.5-6.2-5.5z"/><circle cx="5" cy="7" r="1" fill="currentColor"/><circle cx="7.5" cy="4.6" r="1" fill="currentColor"/><circle cx="10.6" cy="5.6" r="1" fill="currentColor"/></svg>',
  brush: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M13.5 2.5 7 9M7 9c-1.5-1-3.5 0-3.5 2 0 1-.5 2-1.5 2.5 2.5.5 5 0 5-2.5"/></svg>',
  tune: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M2 4.5h12M2 11.5h12"/><circle cx="10.5" cy="4.5" r="1.8" fill="var(--panel, #222)" stroke="currentColor" stroke-width="1.4"/><circle cx="5.5" cy="11.5" r="1.8" fill="var(--panel, #222)" stroke="currentColor" stroke-width="1.4"/></svg>',
  redo: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M12.5 6.5A5 5 0 1 0 13 10M12.8 2.5v4h-4"/></svg>',
  gallery: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.3" d="M3.5 1.8h9v12.4L8 11.3l-4.5 2.9z"/></svg>',
  galleryOn: '<svg viewBox="0 0 16 16"><path fill="currentColor" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" d="M3.5 1.8h9v12.4L8 11.3l-4.5 2.9z"/></svg>',
  download: '<svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" stroke-width="1.4" d="M8 2v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/></svg>',
  x: '<svg viewBox="0 0 16 16"><path stroke="currentColor" stroke-width="1.5" d="M4 4l8 8M12 4l-8 8"/></svg>',
};
const iconBtn = (name, title, onclick, on = false) =>
  h("button", { class: "icon-btn" + (on ? " on" : ""), title, "aria-label": title, type: "button", onclick, html: ICONS[name] });

/** Paging shared by the long tables (Jobs, LoRA files): the rows of the current page, with the page kept in range. */
const PAGE_SIZES = [25, 50, 100];
function pageOf(rows, state) {
  const size = PAGE_SIZES.includes(state.size) ? state.size : PAGE_SIZES[0];
  const pages = Math.max(1, Math.ceil(rows.length / size));
  state.page = Math.min(Math.max(0, state.page || 0), pages - 1);
  return { rows: rows.slice(state.page * size, (state.page + 1) * size), pages, size };
}

/** The page controls under a table; nothing while everything fits on one page. */
function pager(total, state, onChange) {
  if (total <= PAGE_SIZES[0]) return null;
  const { pages, size } = pageOf(new Array(total), state);
  const go = (n) => { state.page = n; onChange(); };
  return h("div", { class: "pager" },
    h("span", { class: "muted small" }, `${state.page * size + 1} to ${Math.min(total, (state.page + 1) * size)} of ${total}`),
    h("button", { class: "btn ghost sm", type: "button", disabled: state.page === 0, "aria-label": "Previous page", onclick: () => go(state.page - 1) }, "‹"),
    h("span", { class: "small" }, `Page ${state.page + 1} of ${pages}`),
    h("button", { class: "btn ghost sm", type: "button", disabled: state.page >= pages - 1, "aria-label": "Next page", onclick: () => go(state.page + 1) }, "›"),
    h("select", { "aria-label": "Rows per page", style: { width: "auto" }, onchange: (e) => { state.size = Number(e.target.value); state.page = 0; onChange(); } },
      PAGE_SIZES.map((n) => h("option", { value: n, selected: n === size }, `${n} per page`))));
}

// ---------------------------------------------------------------- shared state

const S = {
  catalog: null,
  status: null,
  picks: {},
  tray: store.get("tray", []),
  view: Object.assign({ zoom: "fit", bg: "check", grid: false, raw: false }, store.get("view", {})),
};

function saveView() { store.set("view", S.view); }
function setTray(t) { S.tray = t; store.set("tray", t); $("#tray-count").textContent = t.length || ""; }

// Calls made together (the router and the page both ask on a first visit) share one request.
let catalogCall = null;
async function loadCatalog() {
  if (!catalogCall) catalogCall = api("/catalog").finally(() => { catalogCall = null; });
  S.catalog = await catalogCall;
  drawProjectPicker();
  return S.catalog;
}

/** The project shown: every page lists only its models. */
S.project = store.get("project", "");
const projectsOf = () => [...new Set([...(S.catalog.projects || []), ...S.catalog.models.map((m) => m.project || "No project")])]
  .sort((a, b) => (a === "No project") - (b === "No project") || a.localeCompare(b));

/** A select of the projects, plus "No project" and "New project…" (asks for the name). */
function projectSelect(value, onchange, opts = {}) {
  const names = (S.catalog.projects || []).slice();
  if (value && !value.startsWith("__") && !names.includes(value)) names.push(value);
  const sel = h("select", { id: opts.id, onchange: async (e) => {
    if (e.target.value === "__new__") {
      const name = await askText("New project", { input: "Name", placeholder: "My project", ok: "Create" });
      if (!name) { e.target.value = value; return; }
      if (!(S.catalog.projects || []).includes(name)) await attempt(() => api("/projects", { body: { name } }));
      await loadCatalog();
      value = name;
      sel.replaceWith(sel2 = projectSelect(name, onchange, opts));
      onchange(name);
      return;
    }
    value = e.target.value;
    onchange(value);
  } },
  opts.keep ? h("option", { value: "__keep__", selected: value === "__keep__" }, opts.keep) : null,
  names.sort((a, b) => a.localeCompare(b)).map((n) => h("option", { value: n, selected: n === value }, n)),
  h("option", { value: "", selected: value === "" }, "No project"),
  h("option", { value: "__new__" }, "New project…"));
  let sel2 = sel;
  return sel;
}
function visibleModels() {
  const all = S.catalog.models;
  const shown = S.project ? all.filter((m) => (m.project || "No project") === S.project) : all;
  return shown.length ? shown : all;
}
function drawProjectPicker() {
  const box = $("#project-picker");
  if (!box || !S.catalog) return;
  const ps = projectsOf();
  if (S.project && !ps.includes(S.project)) S.project = "";
  box.innerHTML = "";
  if (ps.length < 2 && !S.project) return;
  box.append(h("select", { "aria-label": "Project", onchange: (e) => { S.project = e.target.value; store.set("project", S.project); route(); } },
    h("option", { value: "" }, "All projects"), ps.map((p) => h("option", { value: p, selected: p === S.project },
      p + (S.catalog.models.some((m) => (m.project || "No project") === p) ? "" : " (no model yet)")))));
}
async function loadPicks() { S.kept = (await api("/gallery/kept")).sources; S.picks = await api("/picks"); return S.picks; }  // (also which sprites are in the gallery)

// ---------------------------------------------------------------- status bar

// The status bar and what depends on it (job lists, the Train page...) hear "status" events from this one loop.
const statusLoop = autoRefresh({
  fetch: () => api("/status"),
  rebuild: (st) => { S.status = st; renderStatus(); },
  every: (st) => (st.running.length ? 2500 : 5000),
  onError: () => {
    $("#gpu-line").innerHTML = "";
    $("#gpu-line").append(h("span", {}, h("i", { class: "dot down" }), "The app is not answering"));
  },
  first: false,
  global: true,
});

// A label, a small bar (amber from 80 %, red from 92 % when `warn`) and a value, for the status line.
function meter(label, frac, text, title, warn = true) {
  const f = Math.max(0, Math.min(1, frac || 0));
  const cls = "meter" + (warn && f > 0.92 ? " bad" : warn && f > 0.8 ? " warn" : "");
  return h("span", { class: cls, title }, label, h("span", { class: "bar" }, h("i", { style: { width: Math.round(f * 100) + "%" } })), text);
}

function renderStatus() {
  const st = S.status;
  const c = st.comfy;
  const line = $("#gpu-line");
  if (st.version) $("#app-version").textContent = "Version " + st.version;
  line.innerHTML = "";
  line.append(h("span", {}, h("i", { class: "dot " + (c.up ? "up" : "down") }), c.up ? "ComfyUI running" : "ComfyUI stopped"));
  if (st.gpu) {
    const g = st.gpu;
    line.append(meter(g.name.replace("NVIDIA GeForce ", ""), g.mem_used / g.mem_total, `${(g.mem_used / 1024).toFixed(1)} of ${(g.mem_total / 1024).toFixed(0)} GB`,
      "Memory: what is allocated on the card."));
    line.append(meter("GPU busy", g.util / 100, `${g.util} %  ${g.temp} °C`,
      "The share of time the card was computing (100 % while training or rendering is normal, it is not memory).", false));
  } else if (c.up && c.vram_total) {
    const used = c.vram_total - c.vram_free;
    line.append(meter((c.device || "GPU").replace("NVIDIA GeForce ", ""), used / c.vram_total, `${(used / 1073741824).toFixed(1)} of ${(c.vram_total / 1073741824).toFixed(0)} GB`, "Memory in use on the card."));
  }
  (st.disks || []).forEach((d) => line.append(meter("Disk", d.used / d.total, `${fmtBytes(d.free)} free of ${fmtBytes(d.total)}`, `Holds: ${d.what.join(", ")}`)));
  const aj = $("#active-job");
  aj.innerHTML = "";
  const run = st.running.find((j) => j.lane === "gpu") || st.running[0];
  if (run) {
    const p = run.progress || {};
    aj.append(
      h("i", { class: "dot run" }),
      h("a", { href: "#/jobs/" + run.id, title: run.title }, run.title),
      h("div", { class: "bar" }, h("i", { style: { width: Math.round((p.fraction || 0) * 100) + "%" } })),
      h("span", { class: "muted small nowrap" }, p.text || ""),
    );
  } else if (st.queued.length) {
    aj.append(h("span", { class: "muted" }, st.queued.length + " waiting"));
  }
  $("#queue-count").textContent = (st.running.length + st.queued.length) || "";
  document.dispatchEvent(new CustomEvent("status", { detail: st }));
}

// ---------------------------------------------------------------- sprites

function ltClass() { return "lt-" + S.view.bg; }

const FIT = 224; // "Fit": the largest whole zoom that keeps a sprite within this many pixels
function fitFactor(W, H, box = FIT) {
  const m = Math.max(W, H) || 1;
  return m <= box ? Math.max(1, Math.floor(box / m)) : box / m;
}

/** A sprite drawn at the current zoom, pixel-exact ("fit": per sprite). */
function spriteImg(path, w, ht, zoom = S.view.zoom) {
  const img = h("img", { class: "px", src: fileUrl(path), alt: base(path), loading: "lazy" });
  const size = (W, H) => {
    const z = zoom === "fit" ? fitFactor(W, H) : zoom;
    img.style.width = W * z + "px"; img.style.height = H * z + "px";
  };
  if (w && ht) size(w, ht);
  else img.addEventListener("load", () => size(img.naturalWidth, img.naturalHeight), { once: true });
  return img;
}

function openSprite(path, title) {
  const m = $("#modal");
  let zoom = "fit2";
  let grid = S.view.grid;
  const stage = h("div", { class: "modal-stage " + ltClass() });
  const info = h("span", { class: "muted small" });
  const draw = () => {
    stage.innerHTML = "";
    const img = spriteImg(path, 0, 0, 1);
    const wrap = h("div", { class: grid ? "px-grid" : "" }, img);
    img.addEventListener("load", () => {
      const W = img.naturalWidth, H = img.naturalHeight;
      const z = zoom === "fit2" ? fitFactor(W, H, 640) : zoom;
      img.style.width = W * z + "px"; img.style.height = H * z + "px";
      wrap.style.setProperty("--cell", z + "px");
    }, { once: true });
    stage.append(wrap);
  };
  const zoomSeg = seg([{ id: "fit2", label: "Fit" }, ...[1, 2, 4, 8, 12].map((z) => ({ id: z, label: z + "×" }))], zoom, (z) => { zoom = z; draw(); });
  const box = h("div", { class: "modal-box" },
    h("div", { class: "row between mb-3" },
      h("strong", { class: "mono" }, title || base(path)),
      h("div", { class: "row" }, zoomSeg,
        h("label", { class: "check small" }, h("input", { type: "checkbox", checked: grid, onchange: (e) => { grid = e.target.checked; draw(); } }), "Pixel grid"),
        h("a", { class: "btn sm", href: fileUrl(path), download: base(path) + ".png", html: ICONS.download + "PNG" }),
        h("button", { class: "btn ghost sm", onclick: closeModal }, "Close"))),
    stage, h("div", { class: "row mt-3" }, info, h("span", { class: "faint small mono" }, path)));
  m.innerHTML = "";
  m.append(box);
  m.hidden = false;
  draw();
  api("/info?path=" + encodeURIComponent(path)).then((i) => {
    info.textContent = `${i.w}×${i.h} px, ${i.colours} colours, ${i.parts} part${i.parts === 1 ? "" : "s"}` + (i.standard ? "" : " (outside the sprite standard)");
  }).catch(() => {});
}
/** Touch-up editor: paint the pixels to redraw, the rest of the sprite stays. */
function touchUp(v, set) {
  const p = (set && set.params) || {};
  const img = new Image();
  img.onload = () => {
    const W = img.naturalWidth, H = img.naturalHeight;
    const z = Math.max(1, Math.floor(512 / Math.max(W, H)));
    const mask = new Uint8Array(W * H);
    let brush = 2, erase = false, denoise = 0.75, count = 4, extra = "";
    const mid = p.model || (visibleModels()[0] || {}).id;
    const group = p.group || "";
    const kind = p.kind && p.kind !== "none" ? p.kind : "";
    const cv = h("canvas", { width: W, height: H, class: "touch-mask", style: { width: W * z + "px", height: H * z + "px" } });
    const ctx = cv.getContext("2d");
    const paintAll = () => {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "rgba(240, 177, 60, 0.6)";
      for (let i = 0; i < mask.length; i++) if (mask[i]) ctx.fillRect(i % W, Math.floor(i / W), 1, 1);
      countLbl.textContent = mask.reduce((a, b) => a + b, 0) + " pixels marked";
    };
    const dab = (e) => {
      const r = cv.getBoundingClientRect();
      const x = Math.floor((e.clientX - r.left) / z), y = Math.floor((e.clientY - r.top) / z);
      const off = Math.floor((brush - 1) / 2);
      for (let dy = 0; dy < brush; dy++) for (let dx = 0; dx < brush; dx++) {
        const X = x - off + dx, Y = y - off + dy;
        if (X >= 0 && Y >= 0 && X < W && Y < H) mask[Y * W + X] = (erase || e.buttons === 2 || e.shiftKey) ? 0 : 1;
      }
      paintAll();
    };
    cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); dab(e); });
    cv.addEventListener("pointermove", (e) => { if (e.buttons) dab(e); });
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    const countLbl = h("span", { class: "muted small" });
    const stage = h("div", { class: "modal-stage " + ltClass() },
      h("div", { class: "touch-stage", style: { width: W * z + "px", height: H * z + "px" } },
        h("img", { class: "px", src: img.src, alt: "", style: { width: W * z + "px", height: H * z + "px" } }), cv));
    const out = h("output", {}, denoise.toFixed(2));
    const send = async () => {
      if (!mask.some((x) => x)) return toast("Paint over the part to redraw first.", true);
      if (!group) return toast("This run does not say which group it belongs to: use Generate with this sprite instead.", true);
      const mc = document.createElement("canvas");
      mc.width = W; mc.height = H;
      const mctx = mc.getContext("2d");
      mctx.fillStyle = "#000"; mctx.fillRect(0, 0, W, H);
      mctx.fillStyle = "#fff";
      for (let i = 0; i < mask.length; i++) if (mask[i]) mctx.fillRect(i % W, Math.floor(i / W), 1, 1);
      const up = await attempt(() => api("/upload", { body: { name: base(v.path) + "_mask.png", data: mc.toDataURL("image/png") } }));
      if (!up) return;
      const body = { start: "sprite", init: v.path, mask: up.path, denoise, count, name: ((set && set.target) || base(v.path)) + "_touchup",
        lora: p.lora || "", size: Math.max(W, H) % 8 === 0 ? Math.max(W, H) : "" };
      Object.assign(body, { model: mid, group, kind, extra: [(set && set.what) || "", extra].filter(Boolean).join(", ") });
      const j = await attempt(() => api("/generate", { body }), "Touch-up queued");
      if (j) { closeModal(); location.hash = "#/jobs/" + j.id; }
    };
    const box = h("div", { class: "modal-box modal-lg" },
      h("div", { class: "row between mb-3" },
        h("div", {}, h("h2", { style: { margin: 0 } }, "Touch up " + base(v.path)),
          h("div", { class: "small muted" }, "Paint the pixels to redraw (right click or Shift to erase). Everything else stays as it is.")),
        h("button", { class: "btn ghost sm", onclick: closeModal }, "Close")),
      h("div", { class: "row", style: { alignItems: "flex-start", gap: "18px" } },
        stage,
        h("div", { style: { width: "280px" } },
          h("div", { class: "field" }, h("span", { class: "label" }, "Brush"),
            seg([1, 2, 3, 5].map((b) => ({ id: b, label: b + " px" })), brush, (b) => { brush = b; })),
          h("div", { class: "field" }, h("span", { class: "label" }, "Mode"),
            seg([{ id: false, label: "Paint" }, { id: true, label: "Erase" }], erase, (m) => { erase = m; })),
          h("div", { class: "row mt-3" }, countLbl,
            h("button", { class: "btn ghost sm", onclick: () => { mask.fill(0); paintAll(); } }, "Clear")),
          h("div", { class: "field" }, h("label", {}, "What to draw there (optional)"),
            h("input", { type: "text", placeholder: "twin cannons, glowing core", oninput: (e) => { extra = e.target.value; } })),
          h("div", { class: "field" }, h("label", {}, "How much it changes"),
            h("div", { class: "range-row" }, h("input", { type: "range", min: 0.4, max: 1, step: 0.05, value: denoise,
              oninput: (e) => { denoise = Number(e.target.value); out.textContent = denoise.toFixed(2); } }), out),
            h("div", { class: "range-ends" }, h("span", {}, "Clean it up"), h("span", {}, "Redraw it"))),
          h("div", { class: "field" }, h("label", {}, "Variants"),
            h("input", { type: "number", min: 1, max: 12, value: count, oninput: (e) => { count = Number(e.target.value) || 4; } })),
          h("button", { class: "btn primary block mt-4", onclick: send }, "Redraw the marked pixels"))));
    const m = $("#modal");
    m.innerHTML = "";
    m.append(box);
    m.hidden = false;
    paintAll();
  };
  img.src = fileUrl(v.path);
}
// In-app dialogs instead of the browser's prompt() and confirm(): a layer of
// its own, so they also work above an open modal. Enter confirms, Escape cancels.
function dialog({ title, text, input, value = "", placeholder = "", hint = "", ok = "OK", cancel = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    const layer = h("div", { class: "modal dialog-layer" });
    const field = input ? h("input", { type: "text", value, placeholder, class: "dialog-input" }) : null;
    const done = (v) => { layer.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const submit = () => done(input ? field.value.trim() || null : true);
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(input ? null : false); }
      else if (e.key === "Enter" && (input ? document.activeElement === field : true)) { e.preventDefault(); submit(); }
    };
    layer.append(h("div", { class: "modal-box dialog-box", role: "dialog", "aria-modal": "true" },
      title ? h("h2", {}, title) : null,
      text ? h("p", { class: "dialog-text" }, text) : null,
      input ? h("div", { class: "field" }, input === true ? null : h("label", {}, input), field, hint ? h("div", { class: "hint" }, hint) : null) : null,
      h("div", { class: "row end mt-5" },
        h("button", { class: "btn ghost", type: "button", onclick: () => done(input ? null : false) }, cancel),
        h("button", { class: "btn" + (danger ? "danger-solid" : "primary"), type: "button", onclick: submit }, ok))));
    layer.addEventListener("click", (e) => { if (e.target === layer) done(input ? null : false); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(layer);
    setTimeout(() => (field || layer.querySelector(".btn.primary, .btn.danger-solid")).focus(), 0);
    if (field) setTimeout(() => field.select(), 0);
  });
}
// A dialog to pick from what exists: chips to click (one with multi false, any number with multi true)
// and, with `input`, a box for new names (commas separate several). Resolves to the list of names, or null.
function pickDialog({ title, text, choices, multi = true, input = "", ok = "OK", none = "", create = true }) {
  return new Promise((resolve) => {
    const layer = h("div", { class: "modal dialog-layer" });
    const picked = new Set();
    const field = input ? h("input", { type: "text", class: "dialog-input", placeholder: input, oninput: () => paint() }) : null;
    const chips = h("div", { class: "row", style: { gap: "6px", flexWrap: "wrap", margin: "8px 0" } });
    // What is being typed (the part after the last comma) narrows the buttons; the ones already picked stay.
    const paint = () => {
      const q = field ? field.value.split(",").pop().trim().toLowerCase() : "";
      const list = choices.filter((c) => picked.has(c.value) || !q || c.value.toLowerCase().includes(q));
      chips.replaceChildren(...(list.length ? list.map((c) => h("button", { class: "chip" + (picked.has(c.value) ? " on" : ""), type: "button",
        onclick: () => { if (picked.has(c.value)) picked.delete(c.value); else { if (!multi) picked.clear(); picked.add(c.value); } paint(); } }, c.label))
        : [h("span", { class: "muted small" }, create ? "No match: Enter creates it." : "No match.")]));
    };
    const done = (v) => { layer.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const submit = () => {
      const typed = field && create ? field.value.split(",").map((t) => t.trim()).filter(Boolean) : [];
      const all = multi ? [...new Set([...picked, ...typed])] : typed.length ? [typed[0]] : [...picked];
      if (all.length) done(all);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(null); }
      else if (e.key === "Enter" && document.activeElement === field) { e.preventDefault(); submit(); }
    };
    paint();
    layer.append(h("div", { class: "modal-box dialog-box", role: "dialog", "aria-modal": "true" },
      h("h2", {}, title), text ? h("p", { class: "dialog-text" }, text) : null,
      choices.length ? chips : h("p", { class: "muted small" }, none || "Nothing to pick from yet."),
      field ? h("div", { class: "field" }, field) : null,
      h("div", { class: "row end mt-5" },
        h("button", { class: "btn ghost", type: "button", onclick: () => done(null) }, "Cancel"),
        h("button", { class: "btn primary", type: "button", onclick: submit }, ok))));
    layer.addEventListener("click", (e) => { if (e.target === layer) done(null); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(layer);
    setTimeout(() => (field || layer.querySelector(".btn.primary")).focus(), 0);
  });
}
const askText = (title, opts = {}) => dialog(Object.assign({ title, input: true }, opts));
const askConfirm = (text, opts = {}) => dialog(Object.assign({ title: opts.title || "Are you sure?", text }, opts));

// A dialog with several text fields ([{ key, label, value, hint }]): resolves to { key: text }, or null when cancelled.
function askFields(title, fields, ok = "OK") {
  return new Promise((resolve) => {
    const layer = h("div", { class: "modal dialog-layer" });
    const inputs = fields.map((f) => h("input", { type: "text", value: f.value || "", class: "dialog-input" }));
    const done = (v) => { layer.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
    const submit = () => {
      const out = {};
      fields.forEach((f, i) => { out[f.key] = inputs[i].value.trim(); });
      done(out);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(null); }
      else if (e.key === "Enter" && inputs.includes(document.activeElement)) { e.preventDefault(); submit(); }
    };
    layer.append(h("div", { class: "modal-box dialog-box", role: "dialog", "aria-modal": "true" },
      h("h2", {}, title),
      ...fields.map((f, i) => h("div", { class: "field" }, h("label", {}, f.label), inputs[i], f.hint ? h("div", { class: "hint" }, f.hint) : null)),
      h("div", { class: "row end mt-5" },
        h("button", { class: "btn ghost", type: "button", onclick: () => done(null) }, "Cancel"),
        h("button", { class: "btn primary", type: "button", onclick: submit }, ok))));
    layer.addEventListener("click", (e) => { if (e.target === layer) done(null); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(layer);
    setTimeout(() => { inputs[0].focus(); inputs[0].select(); }, 0);
  });
}

function closeModal() { $("#modal").hidden = true; $("#modal").innerHTML = ""; }
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#modal").hidden) closeModal(); });

function seg(options, value, onchange) {
  const el = h("div", { class: "seg", role: "group" });
  const draw = () => {
    el.innerHTML = "";
    for (const o of options) {
      el.append(h("button", { type: "button", class: o.id === value ? "on" : "", "aria-pressed": String(o.id === value),
        onclick: () => { value = o.id; draw(); onchange(o.id); } }, o.label));
    }
  };
  draw();
  return el;
}

/** The zoom / backdrop / grid bar shared by every sprite view. */
function viewBar(redraw, extra = []) {
  return h("div", { class: "viewbar" },
    h("span", { class: "label" }, "Zoom"),
    seg([{ id: "fit", label: "Fit" }, ...[1, 2, 3, 4, 6, 8].map((z) => ({ id: z, label: z + "×" }))], S.view.zoom, (z) => { S.view.zoom = z; saveView(); redraw(); }),
    h("span", { class: "label" }, "Backdrop"),
    seg([{ id: "check", label: "Checker" }, { id: "dark", label: "Dark" }, { id: "floor", label: "Floor" }, { id: "light", label: "Light" }],
      S.view.bg, (b) => { S.view.bg = b; saveView(); redraw(); }),
    extra);
}

/** One sprite card: picture, name, pick / compare / remaster tools. */
function tile(v, opts = {}) {
  const picked = !!S.picks[v.path];
  const inTray = S.tray.some((t) => t.path === v.path);
  const el = h("div", { class: "tile" + (opts.orig ? " orig" : "") + (picked ? " picked" : "") });
  const stage = h("div", { class: "stage " + ltClass(), title: "Open", onclick: () => openSprite(v.path, v.label || v.name) },
    spriteImg(S.view.raw && v.raw ? v.raw : v.path, S.view.raw && v.raw ? 0 : v.w, S.view.raw && v.raw ? 0 : v.h,
      S.view.raw && v.raw ? (S.view.zoom === "fit" ? "fit" : Math.max(0.25, S.view.zoom / 4)) : S.view.zoom));
  const tools = h("div", { class: "tools" });
  if (!opts.orig && opts.pickAs !== undefined) {
    tools.append(iconBtn(picked ? "star" : "starOff", picked ? "Picked: click to unpick" : "Pick this one", async () => {
      await attempt(async () => { S.picks = await api("/picks", { body: { path: v.path, picked: !picked, as: opts.pickAs } }); });
      opts.refresh && opts.refresh();
    }, picked));
  }
  if (!opts.orig && opts.pickAs !== undefined && v.path) {
    const kept = !!(S.kept && S.kept[v.path]);
    tools.append(iconBtn(kept ? "galleryOn" : "gallery", kept ? "In your gallery (manage it on the Gallery page)" : "Keep in your gallery, with the recipe that made it", async () => {
      const r = await attempt(() => api("/gallery", { body: { path: v.path } }));
      if (!r) return;
      toast(r.already ? "Already in your gallery" : "Kept in your gallery: its LoRA can no longer be deleted while it is there");
      S.kept = Object.assign(S.kept || {}, { [v.path]: r.id });
      opts.refresh && opts.refresh();
    }, kept));
  }
  tools.append(iconBtn("compare", inTray ? "In the comparison: click to remove" : "Add to the comparison", () => {
    setTray(inTray ? S.tray.filter((t) => t.path !== v.path) : [...S.tray, { path: v.path, w: v.w, h: v.h, label: v.label || v.name }]);
    opts.refresh && opts.refresh();
  }, inTray));
  if (opts.touchup) tools.append(iconBtn("brush", "Touch up: repaint only the parts you mark", () => opts.touchup(v)));
  if (opts.cleanup && v.raw) tools.append(iconBtn("tune", "Clean up again: colours, edge, outline, symmetry, palette", () => opts.cleanup(v)));
  if (opts.recolour) tools.append(iconBtn("palette", "Recolour with a palette", () => opts.recolour(v)));
  if (opts.remaster) tools.append(iconBtn("redo", "Generate again from this one", () => opts.remaster(v)));
  el.append(stage, h("div", { class: "cap" },
    h("div", { class: "cap-text" }, h("div", { class: "name", title: v.label || v.name }, v.label || v.name),
      v.seed || v.seconds ? h("div", { class: "secs" },
        v.seed ? h("span", { class: "seed", title: "Seed (click to copy)", onclick: () => { navigator.clipboard && navigator.clipboard.writeText(v.seed); toast("Seed " + v.seed + " copied"); } }, "seed " + v.seed) : null,
        v.seed && v.seconds ? " · " : "", v.seconds ? h("span", { title: "Render time" }, fmtDur(v.seconds)) : null) : null), tools));
  return el;
}

// ---------------------------------------------------------------- palettes (UI)
//
// The palette arithmetic (tunePixel, relight, applyPalette...) is in palette.js.

/** A canvas showing the sprite at `path` with the palette on it (null: as it is), `zoom` px per pixel. */
function palettePreview(path, pal, zoom = 3) {
  const cv = h("canvas", { class: "px pal-canvas" });
  const img = new Image();
  img.onload = () => {
    cv.width = img.naturalWidth; cv.height = img.naturalHeight;
    cv.style.width = img.naturalWidth * zoom + "px"; cv.style.height = img.naturalHeight * zoom + "px";
    const ctx = cv.getContext("2d");
    ctx.drawImage(img, 0, 0);
    if (pal) {
      const d = ctx.getImageData(0, 0, cv.width, cv.height);
      applyPalette(d.data, pal, cv.width);
      ctx.putImageData(d, 0, 0);
    }
  };
  img.src = fileUrl(path);
  return cv;
}

const swatchStrip = (cols, t, big) => h("div", { class: "swatches" + (big ? " big" : "") },
  tuneColours(cols || [], t || {}).map((c) => h("span", { style: { background: rgbHex(c) }, title: rgbHex(c) })));

async function loadPalettes() { S.palettes = await api("/palettes"); return S.palettes; }

/** Options of a palette select: "" = the group's own (named), "none", then every saved palette. */
function paletteOptions(chosen, groupPalette) {
  const gp = (S.palettes || []).find((p) => p.id === groupPalette);
  return [h("option", { value: "", selected: !chosen }, groupPalette ? `The group's: ${gp ? gp.label : groupPalette}` : "The group's (none)"),
    h("option", { value: "none", selected: chosen === "none" }, "No palette"),
    (S.palettes || []).map((p) => h("option", { value: p.id, selected: p.id === chosen }, `${p.label} (${p.colours.length ? p.colours.length + " colours, " : ""}${p.mode})`))];
}

/** Recolour one sprite: pick a palette, see before and after, keep it as a new variant. */
async function recolourDialog(v, done) {
  await loadPalettes();
  const m = $("#modal");
  let pid = (S.palettes[0] || {}).id || "";
  const stage = h("div", { class: "row", style: { gap: "24px", alignItems: "flex-start" } });
  const draw = () => {
    stage.innerHTML = "";
    const pal = S.palettes.find((p) => p.id === pid);
    const z = Math.max(1, Math.floor(400 / Math.max(v.w || 128, v.h || 128)));
    stage.append(h("div", {}, h("div", { class: "label" }, "Now"), h("div", { class: "pal-stage " + ltClass() }, palettePreview(v.path, null, z))),
      h("div", {}, h("div", { class: "label" }, "With the palette"), h("div", { class: "pal-stage " + ltClass() }, pal ? palettePreview(v.path, pal, z) : null)));
  };
  const box = h("div", { class: "modal-box modal-lg" },
    h("div", { class: "row between mb-3" }, h("strong", {}, "Recolour " + (v.label || v.name)),
      h("button", { class: "btn ghost sm", onclick: closeModal }, "Close")),
    S.palettes.length ? h("div", { class: "row mb-4" },
      h("select", { style: { width: "auto" }, onchange: (e) => { pid = e.target.value; draw(); } }, S.palettes.map((p) => h("option", { value: p.id }, p.label))),
      h("a", { href: "#/palettes", class: "small", onclick: closeModal }, "Edit the palettes"))
      : h("div", { class: "note warn" }, "No palette yet. ", h("a", { href: "#/palettes", onclick: closeModal }, "Make one on the Palettes page"), "."),
    stage,
    h("div", { class: "row mt-4" },
      h("button", { class: "btn primary", disabled: !S.palettes.length, onclick: async () => {
        const r = await attempt(() => api("/palettes/apply", { body: { paths: [v.path], id: pid } }));
        if (r) { toast("Saved as " + base(r.files[0])); closeModal(); done && done(); }
      } }, "Keep it as a new variant"),
      h("span", { class: "muted small" }, "Saved next to it as <name>_pal-<palette>.png; the original stays.")));
  m.innerHTML = "";
  m.append(box);
  m.hidden = false;
  draw();
}


/** Clean up one variant again from its saved raw render: the raw render next to the result, the clean-up's
 *  settings as sliders, a live preview (nothing is written until "Keep it"). */
/** Colours that are almost the same as an earlier (or heavier) one: [{drop, keep}] indexes, for the palette editor's merge. */
function nearDuplicates(cols, limit = 18) {
  const rgb = cols.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  const dist = (a, b) => Math.sqrt(2 * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + 3 * (a[2] - b[2]) ** 2);
  const out = [], dropped = new Set();
  for (let i = 0; i < rgb.length; i++) {
    if (dropped.has(i)) continue;
    for (let j = i + 1; j < rgb.length; j++) {
      if (!dropped.has(j) && dist(rgb[i], rgb[j]) < limit) { dropped.add(j); out.push({ drop: j, keep: i }); }
    }
  }
  return out;
}

const CLEAN_DEFAULTS = { palette: "job", mirror: "auto", colours: 64, edge: 50, outline: true, outline_style: "dark", tidy: true, min_part: 0.4, key_tol: 70, keep_green: "auto" };

async function cleanupDialog(v, set, done) {
  await loadPalettes();
  const m = $("#modal");
  const f = Object.assign({}, CLEAN_DEFAULTS);
  let ticket = 0, timer = null, lastImage = "";
  const preview = h("div", { class: "pal-stage " + ltClass(), style: { minHeight: "120px", display: "inline-block" } }, h("span", { class: "muted small" }, "Working…"));
  const note = h("div", { class: "small muted", style: { marginTop: "8px", minHeight: "1.2em" } });
  const keepBtn = h("button", { class: "btn primary", disabled: true }, "Keep it as a new variant");
  const body = () => ({ path: v.path, palette: f.palette, mirror: f.mirror, colours: f.colours, edge: f.edge / 100, outline: f.outline, outline_style: f.outline_style,
    tidy: f.tidy, min_part: f.min_part / 100, key_tol: f.key_tol, keep_green: f.keep_green === "on" ? true : f.keep_green === "off" ? false : "auto" });
  const run = async () => {
    const mine = ++ticket;
    note.textContent = "Working…";
    try {
      const r = await api("/results/cleanup", { body: body() });
      if (mine !== ticket) return;
      lastImage = r.image;
      const z = Math.max(1, Math.floor(320 / Math.max(v.w || 128, v.h || 128)));
      preview.innerHTML = "";
      preview.append(h("img", { class: "px", src: r.image, style: { width: (v.w || 128) * z + "px", imageRendering: "pixelated" } }));
      note.textContent = r.notes || "";
      keepBtn.disabled = false;
    } catch (e) {
      if (mine !== ticket) return;
      note.textContent = e.message;
      keepBtn.disabled = true;
    }
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  const slider = (key, label, min, max, step, unit, hint) => {
    const out = h("span", { class: "small", style: { minWidth: "56px", textAlign: "right" } }, f[key] + unit);
    const inp = h("input", { type: "range", min, max, step, value: f[key], title: hint, style: { width: "100%" },
      oninput: (e) => { f[key] = Number(e.target.value); out.textContent = f[key] + unit; later(); } });
    return h("div", { class: "field" }, h("label", { title: hint }, label),
      h("div", { style: { display: "flex", alignItems: "center", gap: "10px" } }, h("span", { style: { flex: 1, display: "flex" } }, inp), out), h("div", { class: "hint" }, hint));
  };
  const select = (key, label, opts, hint) => h("div", { class: "field" }, h("label", {}, label),
    h("select", { onchange: (e) => { f[key] = e.target.value; later(); } }, opts.map(([val, l]) => h("option", { value: val, selected: val === f[key] }, l))),
    hint ? h("div", { class: "hint" }, hint) : null);
  const check = (key, label, hint) => h("label", { class: "check", title: hint, style: { display: "flex", margin: "6px 0" } },
    h("input", { type: "checkbox", checked: f[key], onchange: (e) => { f[key] = e.target.checked; later(); } }), label);
  const jobPal = (set && set.params && set.params.palette && set.params.palette !== "none") ? set.params.palette.split("/").pop().replace(/\.json$/, "") : "";
  const controls = h("div", { style: { flex: "1 1 300px", minWidth: "280px" } });
  const drawControls = () => {
    controls.innerHTML = "";
    controls.append(
      select("palette", "Palette", [["job", jobPal ? `As generated (${jobPal})` : "As generated (none)"], ["none", "No palette: the render's own colours"],
        ...S.palettes.map((p) => [p.id, p.label])], "The palette maps every pixel onto its colours: it is the biggest change from the raw render."),
      select("mirror", "Symmetry", [["auto", "Like the original"], ["none", "None"], ["left", "Left half mirrored"], ["right", "Right half mirrored"]],
        "Mirroring copies one half onto the other and drops what differs left and right."),
      slider("colours", "Colours at most", 2, 256, 1, "", "Fewer colours: flatter, more graphic. 64 is the usual limit for a sprite; a few colours well chosen read better than many close ones."),
      slider("edge", "Edge", 20, 80, 5, " %", "How much of a pixel's block must be part of the sprite to draw it. Lower: a fuller silhouette; higher: a thinner one."),
      slider("min_part", "Loose specks", 0, 5, 0.1, " %", "Separate bits smaller than this share of the sprite are dropped."),
      slider("key_tol", "Background tolerance", 20, 140, 5, "", "How close to the green a pixel must be to count as background. Higher removes more fringe, and may eat green-tinted parts of the sprite."),
      check("tidy", "Tidy lone pixels", "A pixel that matches none of its neighbours takes theirs."),
      check("outline", "Outline", "A one-pixel line around the silhouette (glowing edges are kept)."),
      select("outline_style", "Outline style", [["dark", "Dark: the darkest colour"], ["selective", "Selective: a darker shade of the sprite's own colour"]],
        "Selective outlining softens the silhouette and makes the sprite read as one form; a dark outline separates it more from any background."),
      select("keep_green", "Greens of its own", [["auto", "Detect"], ["on", "Keep them"], ["off", "Treat as background"]]),
      h("button", { class: "btn ghost sm mt-2", onclick: () => { Object.assign(f, CLEAN_DEFAULTS); drawControls(); later(); } }, "Reset the settings"));
  };
  keepBtn.onclick = async () => {
    const r = await attempt(() => api("/results/cleanup", { body: Object.assign(body(), { save: true }) }));
    if (r) { toast("Saved as " + base(r.file)); closeModal(); done && done(); }
  };
  const box = h("div", { class: "modal-box modal-xl" },
    h("div", { class: "row between mb-3" }, h("strong", {}, "Clean up again: " + (v.label || v.name)),
      h("div", { class: "row" }, keepBtn, h("button", { class: "btn ghost sm", onclick: () => { clearTimeout(timer); ticket++; closeModal(); } }, "Close"))),
    h("p", { class: "small muted", style: { marginTop: 0, maxWidth: "80ch" } },
      "The model's render is read again with these settings: no new rendering, nothing changes until you keep it. The new sprite is saved next to this one as <name>_c<number>."),
    h("div", { class: "row", style: { gap: "24px", alignItems: "flex-start", flexWrap: "wrap" } },
      h("div", { style: { flex: "0 0 auto" } }, h("div", { class: "label" }, "Raw render"), h("div", { class: "pal-stage " + ltClass(), style: { display: "inline-block" } }, h("img", { src: fileUrl(v.raw), style: { width: "320px", maxWidth: "100%" } }))),
      h("div", { style: { flex: "0 0 auto", maxWidth: "340px" } }, h("div", { class: "label" }, "Result"), preview, note),
      controls));
  m.innerHTML = "";
  m.append(box);
  m.hidden = false;
  drawControls();
  run();
}

// ---------------------------------------------------------------- jobs UI

function statusLabel(j) {
  const words = { queued: j.position ? `waiting (${j.position} in line)` : "waiting", running: "running", done: "finished",
    failed: "failed", cancelled: "cancelled", interrupted: "interrupted" };
  return h("span", { class: "status " + j.status }, words[j.status] || j.status);
}

function progressBar(j) {
  const f = j.status === "done" ? 1 : (j.progress && j.progress.fraction) || 0;
  return h("div", { class: "bar " + (j.status === "done" ? "done" : j.status === "failed" ? "failed" : "") },
    h("i", { style: { width: Math.round(f * 100) + "%" } }));
}

/** A live job panel: status, progress, log; calls onDone(job) once.
 *  opts.detail: on the job's own page (no Details link, the page shows the log). */
function jobPanel(jobId, onDone, opts = {}) {
  const el = h("div", { class: "panel" });
  let finished = false, showLog = false;
  const logBox = h("pre", { class: "log" });
  const isEnded = (j) => ["done", "failed", "cancelled", "interrupted"].includes(j.status);
  const draw = async ({ j, log }) => {
    const ended = isEnded(j);
    el.innerHTML = "";
    el.append(
      h("div", { class: "panel-head" },
        h("div", {}, h("h2", {}, j.title), h("div", { class: "small" }, statusLabel(j),
          h("span", { class: "muted" }, "  ", j.started ? (ended ? fmtDur(j.ended - j.started) : fmtDur(Date.now() / 1000 - j.started)) : ""))),
        h("div", { class: "row" },
          !ended ? h("button", { class: "btn danger sm", onclick: () => attempt(() => api(`/jobs/${j.id}/cancel`, { body: {} }), "Cancelled") }, "Cancel") : null,
          opts.detail ? null : h("button", { class: "btn ghost sm", onclick: () => { showLog = !showLog; loop.poll({ force: true }); } }, showLog ? "Hide log" : "Show log"),
          opts.detail ? null : h("a", { class: "btn ghost sm", href: "#/jobs/" + j.id }, "Full log and details"))),
      progressBar(j),
      h("p", { class: "small muted mt-2" }, (j.progress && j.progress.text) || ""),
      j.error ? h("div", { class: "note bad" }, j.error) : null,
    );
    if (log !== null) {
      logBox.textContent = log;
      el.append(logBox);
      logBox.scrollTop = logBox.scrollHeight;
    }
    if (ended && !finished) { finished = true; onDone && onDone(j); }
  };
  const loop = autoRefresh({
    host: el,
    fetch: async () => {
      const j = await api("/jobs/" + jobId);
      const log = !opts.detail && showLog ? await api(`/jobs/${j.id}/log?tail=20000`).catch(() => "") : null;
      return { j, log };
    },
    // the running time is part of what is shown: it moves every 10 s
    signature: ({ j, log }) => [j.status, j.error, j.position, j.progress && j.progress.text, j.progress && j.progress.fraction, log && log.length, !isEnded(j) && Math.floor(Date.now() / 10000)].join("|"),
    rebuild: draw,
    every: ({ j }) => (isEnded(j) ? null : 2000),
    onError: (e) => { el.textContent = e.message; },
  });
  el.stop = loop.stop;
  return el;
}

// ---------------------------------------------------------------- router

const routes = {};
let cleanup = [];
function onLeave(fn) { cleanup.push(fn); }

/** The one way a view keeps itself up to date (the status bar, job panels, Jobs, Results, Train...).
 *  - fetch(): asks the server and returns the data;
 *  - every(data): milliseconds until the next look, or null to stop (nothing is running, nothing can change);
 *  - signature(data): what the view shows, as a string; rebuild(data) runs only when it changed (or when
 *    there is no signature), patch(data), if given, is the cheap in-place update when it did not;
 *  - host: the element the view lives in, the loop ends when it leaves the page (else it ends with the route);
 *  - global: true for a loop that lives as long as the app (the status bar);
 *  - onError(err): the server did not answer; the loop tries again after 10 s.
 *  Nothing is asked while the tab is hidden (it looks at once when the tab is shown again), two requests never
 *  overlap, and the first look is made now unless `first: false`.
 *  The controller: poll({ force }) looks now (force: rebuild even if nothing changed), soon(ms, force) does it
 *  later (after an action), adopt(data) records data drawn by other means, stop(). */
function autoRefresh({ fetch, every, signature, rebuild, patch, host, onError, first = true, global = false }) {
  let timer = null, last = null, busy = false, dead = false, again = null;
  const ctl = {};
  const arm = (data) => {
    clearTimeout(timer);
    timer = null;
    let ms = null;
    try { ms = every(data); } catch (_) { /* a view that is gone */ }
    if (ms != null && !dead) timer = setTimeout(() => ctl.poll(), ms);
  };
  ctl.poll = async ({ force = false } = {}) => {
    if (dead) return;
    if (busy) { again = { force: force || !!(again && again.force) }; return; }
    clearTimeout(timer);
    timer = null;
    if (document.hidden && !force) return;  // looks again when the tab is shown
    busy = true;
    let data;
    try {
      data = await fetch();
      if (dead) return;
      if (!signature) await rebuild(data);
      else {
        const sig = signature(data);
        if (force || sig !== last) { last = sig; await rebuild(data); }
        else if (patch) await patch(data);
      }
    } catch (e) {
      if (onError) onError(e);
      if (!dead) timer = setTimeout(() => ctl.poll(), 10000);
      return;
    } finally { busy = false; }
    if (host && !host.isConnected) { ctl.stop(); return; }
    arm(data);
    if (again) { const a = again; again = null; ctl.poll(a); }
  };
  ctl.soon = (ms, force = false) => { clearTimeout(timer); timer = setTimeout(() => ctl.poll({ force }), ms); };
  ctl.adopt = (data) => { if (signature) last = signature(data); arm(data); };
  ctl.stop = () => { dead = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); };
  const onVis = () => { if (!document.hidden && !dead && !busy) ctl.poll(); };
  document.addEventListener("visibilitychange", onVis);
  if (!host && !global) onLeave(ctl.stop);
  if (first) ctl.poll({ force: true });
  return ctl;
}

async function route() {
  cleanup.forEach((f) => { try { f(); } catch (_) { /* ignore */ } });
  cleanup = [];
  const hash = location.hash.replace(/^#\/?/, "");
  const [path, query] = hash.split("?");
  const parts = path.split("/").filter(Boolean);
  const name = parts[0] || "";
  document.querySelectorAll(".rail a[data-route]").forEach((a) => a.classList.toggle("active", a.dataset.route === name));
  // A fresh element for every page: a page still loading when the user moves on keeps drawing into the one that
  // was dropped, instead of appending (Train under Results) to the new page.
  const old = $("#main");
  const main = old.cloneNode(false);
  main.classList.remove("is-loading");
  old.replaceWith(main);
  const params = new URLSearchParams(query || "");
  const loading = h("div", { class: "page-loading", role: "status" }, h("span", { class: "spinner" }), " Loading…");
  const slow = setTimeout(() => main.append(loading), 300);
  try {
    if (!S.catalog) await loadCatalog();
    if (NEEDS_MODEL.includes(name) && !S.catalog.models.length) {
      main.append(head(name[0].toUpperCase() + name.slice(1), ""),
        h("div", { class: "empty" }, "No model yet. A model is what learns your sprites: create one first.", h("br"),
          h("a", { class: "btn primary", href: "#/models", style: { marginTop: "12px" } }, "Create a model")));
      return;
    }
    await (routes[name] || routes[""])(main, parts.slice(1), params);
  } catch (e) {
    main.append(h("div", { class: "note bad" }, e.message));
  }
  clearTimeout(slow);
  loading.remove();
  main.classList.remove("is-loading");
  main.focus({ preventScroll: true });
}
window.addEventListener("hashchange", route);
// Pages that work on a model: an empty state instead when there is none yet.
const NEEDS_MODEL = ["generate", "transitions", "train", "batch", "loras", "palettes"];

// A <details> that stays open (or closed) when its page redraws, as the Train page does every few seconds.
const OPEN_DETAILS = {};
function keepOpen(key, d) {
  d.open = !!OPEN_DETAILS[key];
  d.addEventListener("toggle", () => { OPEN_DETAILS[key] = d.open; });
  return d;
}

function head(title, text, ...actions) {
  return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, title), text ? h("p", {}, text) : null), h("div", { class: "row" }, actions));
}
