// markdown.js: the small part of Markdown that release notes and changelogs use, turned into a plain tree
// (the page builds elements from it with h(), so nothing is ever put in as HTML). No DOM here; the tests
// (tests/test_markdown_js.py) run it in Node.
//
// Blocks:  {t: "h", n, c}  {t: "p", c}  {t: "ul" | "ol", items: [{c, sub: [blocks]}]}  {t: "code", text}
//          {t: "quote", c}  {t: "hr"}
// Inline (c is a list of): {t: "text", v}  {t: "b" | "i", c}  {t: "code", v}  {t: "a", href, c}
// Only http(s) links are kept; any other target is shown as plain text.

const MD_INLINE = new RegExp(
  [
    "`([^`]+)`", // 1 code
    "\\*\\*(.+?)\\*\\*", // 2 bold
    "__(.+?)__", // 3 bold
    "\\*([^\\s*][^*]*?)\\*", // 4 italic
    "(?<![A-Za-z0-9])_([^\\s_][^_]*?)_(?![A-Za-z0-9])", // 5 italic
    "\\[([^\\]]+)\\]\\((\\S+?)\\)", // 6, 7 link
    "(https?://[^\\s<>]+)", // 8 bare link
  ].join("|"),
  "g",
);

const safeUrl = (u) => /^https?:\/\/[^\s]+$/i.test(u);

function mdInline(s) {
  const out = [];
  let last = 0, m;
  const re = new RegExp(MD_INLINE.source, "g");  // (its own position: the marks inside bold or links are read by a nested call)
  const text = (v) => { if (v) out.push({ t: "text", v }); };
  while ((m = re.exec(s))) {
    text(s.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) out.push({ t: "code", v: m[1] });
    else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: "b", c: mdInline(m[2] !== undefined ? m[2] : m[3]) });
    else if (m[4] !== undefined || m[5] !== undefined) out.push({ t: "i", c: mdInline(m[4] !== undefined ? m[4] : m[5]) });
    else if (m[6] !== undefined) {
      if (safeUrl(m[7])) out.push({ t: "a", href: m[7], c: mdInline(m[6]) });
      else text(m[0]);
    } else {
      let url = m[8], tail = "";
      const cut = url.match(/[.,;:!?)\]]+$/);  // (a link at the end of a sentence does not own its full stop)
      if (cut) { tail = cut[0]; url = url.slice(0, -tail.length); }
      out.push({ t: "a", href: url, c: [{ t: "text", v: url }] });
      text(tail);
    }
  }
  text(s.slice(last));
  return out;
}

const MD_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const MD_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const MD_HEAD = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const MD_FENCE = /^\s*(```|~~~)/;
const MD_QUOTE = /^\s*>\s?(.*)$/;

// A run of list lines as nested lists: a deeper indent belongs to the item above it.
function mdList(rows) {
  const root = { items: [], ordered: /\d/.test(rows[0].mark), indent: rows[0].indent };
  const stack = [root];
  for (const r of rows) {
    while (stack.length > 1 && r.indent < stack[stack.length - 1].indent) stack.pop();
    let cur = stack[stack.length - 1];
    if (r.indent > cur.indent) {
      const parent = cur.items[cur.items.length - 1];
      if (parent) {
        const sub = { items: [], ordered: /\d/.test(r.mark), indent: r.indent };
        parent.subs.push(sub);
        stack.push(sub);
        cur = sub;
      }
    }
    cur.items.push({ text: r.text, subs: [] });
  }
  const build = (l) => ({
    t: l.ordered ? "ol" : "ul",
    items: l.items.map((i) => ({ c: mdInline(i.text), sub: i.subs.map(build) })),
  });
  return build(root);
}

function mdBlocks(src) {
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const ln = lines[i];
    let m;
    if (!ln.trim()) { i++; continue; }
    if ((m = ln.match(MD_FENCE))) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(m[1])) body.push(lines[i++]);
      i++;
      out.push({ t: "code", text: body.join("\n") });
    } else if ((m = ln.match(MD_HEAD))) {
      out.push({ t: "h", n: m[1].length, c: mdInline(m[2]) });
      i++;
    } else if (MD_HR.test(ln)) {
      out.push({ t: "hr" });
      i++;
    } else if (MD_QUOTE.test(ln)) {
      const body = [];
      while (i < lines.length && (m = lines[i].match(MD_QUOTE))) { body.push(m[1]); i++; }
      out.push({ t: "quote", c: mdInline(body.join(" ")) });
    } else if (MD_ITEM.test(ln)) {
      const rows = [];
      while (i < lines.length && lines[i].trim()) {
        if ((m = lines[i].match(MD_ITEM))) rows.push({ indent: m[1].replace(/\t/g, "    ").length, mark: m[2], text: m[3] });
        else if (rows.length && /^\s+\S/.test(lines[i])) rows[rows.length - 1].text += " " + lines[i].trim();  // (a wrapped item)
        else break;
        i++;
      }
      out.push(mdList(rows));
    } else {
      const body = [];
      while (i < lines.length && lines[i].trim() && !MD_FENCE.test(lines[i]) && !MD_HR.test(lines[i]) && !MD_HEAD.test(lines[i]) && !MD_ITEM.test(lines[i]) && !MD_QUOTE.test(lines[i])) {
        body.push(lines[i].trim());
        i++;
      }
      out.push({ t: "p", c: mdInline(body.join(" ")) });
    }
  }
  return out;
}

if (typeof module !== "undefined") module.exports = { mdBlocks, mdInline };
