(() => {
  if (globalThis.__adom) return;
  const PUSH = globalThis.__adomPush;
  const push = (o) => { try { PUSH(JSON.stringify(o)); } catch (e) {} };
  const ACTIONABLE = new Set(["link","button","textbox","searchbox","combobox","checkbox","radio","menuitem","menuitemcheckbox","menuitemradio","tab","switch","slider","spinbutton","option","listbox","treeitem"]);
  const LANDMARK = new Set(["dialog","alertdialog","alert","status","navigation","main","form","search","banner","contentinfo","complementary","table","list"]);
  const NAME_FROM_CONTENT = new Set(["link","button","heading","tab","menuitem","menuitemcheckbox","menuitemradio","option","treeitem","switch","checkbox","radio"]);
  const SKIP = new Set(["script","style","noscript","template","head","meta","link","iframe","svg","canvas","video","audio"]);
  const INPUT_ROLE = {checkbox:"checkbox",radio:"radio",button:"button",submit:"button",reset:"button",image:"button",range:"slider",number:"spinbutton",search:"searchbox"};
  const ids = new WeakMap();
  const refs = new Map();
  let seq = 0;
  const idOf = (el) => { let id = ids.get(el); if (!id) { id = "e" + (++seq).toString(36); ids.set(el, id); refs.set(id, new WeakRef(el)); } return id; };
  const clip = (s, n = 160) => { const f = String(s ?? "").replace(/\s+/g, " ").trim(); return f.length > n ? f.slice(0, n - 1) + "…" : f; };
  const roleOf = (el) => {
    const r = el.getAttribute("role");
    if (r && r !== "presentation" && r !== "none" && r !== "generic") return r.split(/\s+/)[0];
    switch (el.localName) {
      case "a": return el.hasAttribute("href") ? "link" : null;
      case "button": case "summary": return "button";
      case "select": return el.multiple || el.size > 1 ? "listbox" : "combobox";
      case "textarea": return "textbox";
      case "input": { const t = (el.getAttribute("type") || "text").toLowerCase(); return t === "hidden" ? null : INPUT_ROLE[t] || "textbox"; }
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return "heading";
      case "nav": return "navigation";
      case "main": return "main";
      case "dialog": return el.open ? "dialog" : null;
      case "form": return el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") ? "form" : null;
      case "table": return "table";
      case "ul": case "ol": return "list";
      case "li": return "listitem";
      case "tr": return "row";
      case "img": return el.getAttribute("alt") ? "img" : null;
      case "aside": return "complementary";
      case "header": return el.closest("article,aside,main,nav,section") ? null : "banner";
      case "footer": return el.closest("article,aside,main,nav,section") ? null : "contentinfo";
    }
    if (el.isContentEditable && el.getAttribute("contenteditable") !== null) return "textbox";
    return null;
  };
  const textOf = (el) => clip(el.innerText ?? el.textContent);
  const nameOf = (el, role) => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = lb.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent || "").join(" ").trim(); if (t) return t; }
    const al = el.getAttribute("aria-label");
    if (al && al.trim()) return al;
    const tag = el.localName;
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const t = (el.getAttribute("type") || "").toLowerCase();
      if (t === "submit" || t === "button" || t === "reset") return el.value || (t === "submit" ? "Submit" : "");
      if (el.labels && el.labels.length) return [...el.labels].map((l) => l.innerText || l.textContent).join(" ");
      return el.getAttribute("placeholder") || el.getAttribute("title") || "";
    }
    if (tag === "img") return el.getAttribute("alt") || "";
    if (NAME_FROM_CONTENT.has(role)) { const t = textOf(el); if (t) return t; const img = el.querySelector("img[alt]"); return img ? img.getAttribute("alt") : el.getAttribute("title") || ""; }
    return el.getAttribute("title") || "";
  };
  const valueOf = (el, role) => {
    if (role === "combobox" && el.localName === "select") return el.selectedOptions[0]?.textContent ?? "";
    if (role === "textbox" || role === "searchbox" || role === "spinbutton" || role === "slider") return el.isContentEditable ? "" : el.value ?? "";
    return "";
  };
  const flagsOf = (el, role) => {
    const f = [];
    if (el.disabled || el.getAttribute("aria-disabled") === "true") f.push("disabled");
    if ((role === "checkbox" || role === "radio" || role === "switch") && (el.checked || el.getAttribute("aria-checked") === "true")) f.push("checked");
    const ex = el.getAttribute("aria-expanded"); if (ex === "true") f.push("expanded"); else if (ex === "false") f.push("collapsed");
    if (el.getAttribute("aria-selected") === "true") f.push("selected");
    if (el.getAttribute("aria-pressed") === "true") f.push("pressed");
    if (el.getAttribute("aria-invalid") === "true" || (el.matches?.(":user-invalid"))) f.push("invalid");
    if (el === document.activeElement) f.push("focused");
    return f;
  };
  const isVisible = (el) => el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true }) : true;
  const childrenOf = (el) => {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    if (el.localName === "slot") { const a = el.assignedNodes({ flatten: true }); return a.length ? a : el.childNodes; }
    return el.childNodes;
  };
  function build() {
    const vw = innerWidth, vh = innerHeight;
    const inViewRect = (r) => r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw && r.width > 0 && r.height > 0;
    const top = { role: "root", kids: [] };
    let actionable = 0;
    const walk = (node, parent, inNamed) => {
      if (node.nodeType === 3) {
        if (inNamed) return;
        const t = node.data.replace(/\s+/g, " ").trim();
        if (!t) return;
        const host = node.parentElement;
        const inView = host ? inViewRect(host.getBoundingClientRect()) : false;
        const last = parent.kids[parent.kids.length - 1];
        if (last && last.role === "text" && last.text.length < 160) { last.text = clip(last.text + " " + t); last.inView = last.inView || inView; }
        else parent.kids.push({ role: "text", text: clip(t), inView });
        return;
      }
      if (node.nodeType === 11) { for (const k of node.childNodes) walk(k, parent, inNamed); return; }
      if (node.nodeType !== 1) return;
      const el = node;
      if (SKIP.has(el.localName)) { if (el.localName === "svg" && el.getAttribute("aria-label") && !inNamed) parent.kids.push({ role: "img", name: clip(el.getAttribute("aria-label"), 60), inView: inViewRect(el.getBoundingClientRect()), kids: [] }); return; }
      if (el.getAttribute("aria-hidden") === "true") return;
      if (el.localName === "dialog" && !el.open) return;
      if (!isVisible(el) && getComputedStyle(el).display !== "contents") return;
      const role = roleOf(el);
      let me;
      let named = inNamed;
      if (role && (ACTIONABLE.has(role) || role === "heading" || LANDMARK.has(role) || role === "img" || role === "listitem" || role === "row")) {
        const n = { role, kids: [], inView: inViewRect(el.getBoundingClientRect()) };
        if (ACTIONABLE.has(role)) {
          n.id = idOf(el); n.name = clip(nameOf(el, role)); n.value = clip(valueOf(el, role), 60); n.flags = flagsOf(el, role); named = true; actionable++;
        } else if (role === "heading") {
          n.name = textOf(el); n.level = Number(el.getAttribute("aria-level") || el.localName.slice(1)) || 2; named = true;
        } else if (role === "img") {
          n.name = clip(nameOf(el, role), 80);
          if (!n.name || inNamed) return;
        } else n.name = clip(el.getAttribute("aria-label") || "", 60);
        parent.kids.push(n);
        me = n;
        if (el.localName === "select") return;
      } else {
        me = { role: "g", kids: [] };
        parent.kids.push(me);
      }
      for (const k of childrenOf(el)) walk(k, me, named);
    };
    const modal = document.querySelector("dialog:modal") || null;
    walk(modal || document.body || document.documentElement, top, false);
    return { tree: prune(top), actionable, modal: !!modal };
  }
  function prune(n) {
    if (!n.kids) return n;
    const out = [];
    for (const k of n.kids) {
      const p = prune(k);
      if (!p) continue;
      if (p.role === "g" && p.kids.length === 1) out.push(p.kids[0]);
      else if (p.role === "g" && p.kids.length === 0) continue;
      else out.push(p);
    }
    n.kids = out;
    if ((n.role === "g" || n.role === "listitem" || n.role === "row" || (LANDMARK.has(n.role) && n.role !== "dialog" && n.role !== "alert" && n.role !== "status")) && out.length === 0) return null;
    return n;
  }
  const FIELD = (r) => ACTIONABLE.has(r) || r === "heading";
  const shape = (n) => {
    if (n._shape !== undefined) return n._shape;
    let s = "";
    if (n.role === "text") s = "";
    else {
      const inner = (n.kids || []).map(shape).filter(Boolean).join(",");
      if (n.role === "g" || n.role === "listitem" || n.role === "row") s = inner;
      else if (FIELD(n.role) || n.role === "img") s = n.role + (inner ? `(${inner})` : "");
      else s = `${n.role}{${inner}}`;
    }
    n._shape = s;
    return s;
  };
  const anyInView = (n) => n.inView || (n.kids || []).some(anyInView);
  const fieldsOf = (n, acc = []) => {
    if (n.role === "text") acc.push({ kind: "text", text: clip(n.text, 80) });
    else if (FIELD(n.role)) acc.push({ kind: n.role, id: n.id, name: n.name, value: n.value, flags: n.flags });
    if (n.kids && !(n.role === "combobox")) for (const k of n.kids) if (!(FIELD(n.role) && k.role === "text")) fieldsOf(k, acc);
    return acc;
  };
  function groupRows(kids) {
    if (kids.length < 3) return null;
    const sh = kids.map(shape);
    for (const period of [1, 2]) {
      const keys = [];
      for (let i = 0; i + period <= kids.length; i += period) keys.push(sh.slice(i, i + period).join("|"));
      const counts = new Map();
      for (const k of keys) if (k.replace(/\|/g, "")) counts.set(k, (counts.get(k) || 0) + 1);
      let best = null;
      for (const [k, c] of counts) if (c >= 3 && (!best || c > best[1])) best = [k, c];
      if (best && best[1] * period >= Math.max(3, kids.length * 0.5)) return { period, key: best[0] };
    }
    return null;
  }
  function fieldText(f, constant) {
    if (f.kind === "text") return f.text;
    const v = f.value ? ` =${JSON.stringify(f.value)}` : "";
    const fl = f.flags && f.flags.length ? ` (${f.flags.join(",")})` : "";
    if (f.kind === "heading") return `#${f.name}`;
    return constant ? `[${f.id}]${v}${fl}` : `[${f.id}] ${f.name}${v}${fl}`;
  }
  function render({ viewport = true, templates = true } = {}) {
    const started = performance.now();
    const { tree, actionable, modal } = build();
    const lines = [];
    let hidden = 0, hiddenRows = 0;
    const emit = (n, depth) => {
      const pad = "  ".repeat(depth);
      if (n.role === "text") { if (!viewport || n.inView) lines.push(pad + n.text); return; }
      if (viewport && !anyInView(n)) { if (n.id) hidden++; else hidden += countActionable(n); return; }
      let next = depth;
      if (ACTIONABLE.has(n.role)) {
        const v = n.value ? ` value=${JSON.stringify(n.value)}` : "";
        const fl = n.flags.length ? ` (${n.flags.join(", ")})` : "";
        lines.push(`${pad}[${n.id}] ${n.role}${n.name ? ` ${JSON.stringify(n.name)}` : ""}${v}${fl}`);
        next = depth + 1;
      } else if (n.role === "heading") { lines.push(`${pad}${"#".repeat(Math.min(n.level, 6))} ${n.name}`); return; }
      else if (n.role === "img") { lines.push(`${pad}image ${JSON.stringify(n.name)}`); return; }
      else if (LANDMARK.has(n.role)) { lines.push(`${pad}${n.role}${n.name ? ` ${JSON.stringify(n.name)}` : ""}:`); next = depth + 1; }
      emitKids(n.kids || [], next);
    };
    const countActionable = (n) => (n.id ? 1 : 0) + (n.kids || []).reduce((s, k) => s + countActionable(k), 0);
    const PUNCT = /^[\p{P}\p{S}\s]*$/u;
    const planRows = (kids, period, key, sh) => {
      const rows = [], order = [];
      for (let i = 0; i < kids.length;) {
        const k = sh.slice(i, i + period).join("|");
        if (i + period <= kids.length && k === key) { const row = kids.slice(i, i + period); rows.push(row); order.push({ row }); i += period; }
        else { order.push({ single: kids[i] }); i++; }
      }
      if (rows.length < 3) return null;
      const rowFields = rows.map((row) => row.flatMap((k) => fieldsOf(k)).filter((f) => f.kind !== "text" || !PUNCT.test(f.text)));
      const sameCount = rowFields.every((f) => f.length === rowFields[0].length);
      return { rows, order, rowFields, sameCount };
    };
    const emitKids = (kids, depth) => {
      if (!templates || kids.length < 3) { for (const k of kids) emit(k, depth); return; }
      const sh = kids.map(shape);
      let plan = null;
      for (const [period, needAligned] of [[1, true], [2, true], [1, false]]) {
        const keys = [];
        for (let i = 0; i + period <= kids.length; i += period) keys.push(sh.slice(i, i + period).join("|"));
        const counts = new Map();
        for (const k of keys) if (k.replace(/\|/g, "")) counts.set(k, (counts.get(k) || 0) + 1);
        let best = null;
        for (const [k, c] of counts) if (c >= 3 && (!best || c > best[1])) best = [k, c];
        if (!best || best[1] * period < Math.max(3, kids.length * 0.5)) continue;
        const p = planRows(kids, period, best[0], sh);
        if (!p) continue;
        if (needAligned && !p.sameCount) continue;
        plan = p;
        break;
      }
      if (!plan) { for (const k of kids) emit(k, depth); return; }
      const { rows, order, rowFields, sameCount } = plan;
      const constant = rowFields[0].map((f, j) => sameCount && rowFields.every((r) => r[j].kind === f.kind && (f.kind === "text" ? r[j].text === f.text : r[j].name === f.name)));
      const header = rowFields[0].map((f, j) => (constant[j] ? (f.kind === "text" ? JSON.stringify(f.text) : `${f.kind} ${JSON.stringify(f.name)}`) : f.kind)).join(" · ");
      const pad = "  ".repeat(depth);
      let headerDone = false, skipped = 0;
      for (const item of order) {
        if (item.single) { emit(item.single, depth); continue; }
        const idx = rows.indexOf(item.row);
        if (viewport && !item.row.some(anyInView)) { skipped++; continue; }
        if (!headerDone) { lines.push(`${pad}rows ×${rows.length} [${header}]:`); headerDone = true; }
        const parts = rowFields[idx].map((f, j) => (constant[j] && f.kind === "text" ? null : fieldText(f, constant[j]))).filter((x) => x !== null && x !== "");
        lines.push(`${pad}  ${parts.join(" · ")}`);
      }
      if (skipped) { hiddenRows += skipped; lines.push(`${pad}  (+${skipped} rows off screen)`); }
    };
    emitKids(tree.kids, 0);
    if (viewport && hidden) lines.push(`(${hidden} more controls off screen: find or scroll)`);
    if (modal) lines.unshift("(a modal dialog covers the page; showing only the dialog)");
    const text = lines.join("\n");
    return { text, lines, chars: text.length, ms: Math.round((performance.now() - started) * 10) / 10, actionable };
  }
  const diff = (before, after) => {
    const count = (ls) => { const m = new Map(); for (const l of ls) m.set(l.trim(), (m.get(l.trim()) || 0) + 1); return m; };
    const a = count(before), b = count(after), out = [];
    for (const [l, n] of a) for (let i = 0; i < n - (b.get(l) || 0); i++) out.push(`- ${l}`);
    for (const [l, n] of b) for (let i = 0; i < n - (a.get(l) || 0); i++) out.push(`+ ${l}`);
    return out;
  };
  let lastSent = null;
  let timer = 0, firstDirty = 0, mutations = 0;
  const QUIET = 100, CAP = 1500;
  const flush = () => {
    timer = 0;
    const r = render({ viewport: true, templates: true });
    const d = lastSent ? diff(lastSent, r.lines) : r.lines.map((l) => `+ ${l}`);
    const m = mutations;
    mutations = 0; firstDirty = 0;
    if (!d.length) return;
    lastSent = r.lines;
    push({ t: "patch", text: d.join("\n"), chars: d.join("\n").length, renderMs: r.ms, mutations: m, fullChars: r.chars });
  };
  const dirty = () => {
    mutations++;
    const now = performance.now();
    if (!firstDirty) firstDirty = now;
    clearTimeout(timer);
    timer = setTimeout(flush, now - firstDirty > CAP ? 0 : QUIET);
  };
  new MutationObserver((records) => { for (let i = 0; i < records.length; i++) dirty(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  document.addEventListener("input", dirty, true);
  document.addEventListener("change", dirty, true);
  const el = (id) => { const e = refs.get(id)?.deref(); if (!e || !e.isConnected) throw new Error(`stale ${id}`); return e; };
  globalThis.__adom = {
    render,
    baseline() { const r = render({ viewport: true, templates: true }); lastSent = r.lines; return { chars: r.chars }; },
    find(q, role) { const { tree } = build(); let hit = null; const visit = (n) => { if (hit) return; if (n.id && (!role || n.role === role) && (n.name || "").includes(q)) hit = n.id; (n.kids || []).forEach(visit); }; visit(tree); return hit; },
    box(id) {
      const e = el(id);
      let r = e.getBoundingClientRect();
      if (!(r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth)) { e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); r = e.getBoundingClientRect(); }
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return { x, y, hit: !!top && (e === top || e.contains(top) || (top.shadowRoot && top.contains(e))), covering: top && !(e === top || e.contains(top)) ? `${top.localName}${top.id ? "#" + top.id : ""}` : null };
    },
    focus(id) { el(id).focus(); return document.activeElement === el(id); },
    stats() { return { ids: refs.size }; },
  };
  push({ t: "hello", url: location.href });
})();
