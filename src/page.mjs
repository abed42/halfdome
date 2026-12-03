import { connect, connectBrowser, listTargets, sleep } from "./cdp.mjs";

const ACTIONABLE = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio",
  "tab", "switch", "slider", "spinbutton", "option", "listbox", "treeitem",
]);
const LANDMARK = new Set(["dialog", "alertdialog", "alert", "navigation", "main", "form", "search", "banner", "contentinfo", "table", "list"]);
const STATE = ["checked", "expanded", "selected", "disabled", "pressed", "required", "invalid"];
const TEXT_LIMIT = 160;
const FIELD = new Set(["textbox", "searchbox", "combobox", "spinbutton", "listbox", "slider"]);
const NOTICE = new Set(["dialog", "alertdialog", "alert", "status", "log"]);
const CHROME = new Set(["banner", "navigation", "contentinfo"]);
const HINT_NOISE = new Set(["svg", "icon", "icons", "btn", "button", "class", "use", "path", "sprite", "http", "https", "www", "com", "div", "span", "wrapper", "container", "inner", "outer", "item", "true", "false", "js", "jsx", "css"]);
export const KEY_ACTION = /cart|basket|\bbag\b|checkout|check out|\bbuy|order|\bpay|purchase|remove|delete|quantity|\bqty|increase|decrease|\bsize|choose|select|καλαθι|ταμειο|αγορ|παραγγελ|πληρω|αφαιρεση|διαγραφ|ποσοτητα|αυξηση|μειωση|μεγεθ|επιλεξε|επιλογη|^[+−–-]$/i;
const fold = (s) => String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const sameLabel = (a, b) => fold(a).replace(/[^\p{L}\p{N}]+/gu, " ").trim() === fold(b).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const DETAIL = /[€$£]|\b(total|subtotal|shipping|delivery|sold by|ships from|seller|size|qty|quantity)\b|συνολ|πληρωτε|μεταφορικ|αποστολη|παραδοση|πωλητ|καταστημα|μεγεθ|νουμερο|ποσοτητα/i;
const SELLER = /\b(sold by|ships from|shipped by|seller)\b|αποστολη απο|πωλητ|καταστημα/i;
export const CART_PAGE = /cart|basket|checkout|\bbag\b|καλάθι|καλαθι|ταμείο|ταμειο|kalathi/i;
export const VIEW_BUDGET = 2000;
export const ACTION_BUDGET = 800;
export const FIND_BUDGET = 600;

const clip = (text, limit = TEXT_LIMIT) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

export const estimateTextTokens = (text) => {
  const s = String(text ?? "");
  let other = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 127) other += 1;
  return Math.ceil((s.length - other) / 2 + other / 1.3);
};

export function looksLikeCardNumber(text) {
  const digits = String(text).replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function compactTree(nodes, { text = true, visible = null, keep = null, hint = null } = {}) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  const entries = [];
  const elements = new Map();
  const info = new Map();
  let offscreen = 0;
  const live = (node) => (node.properties ?? []).some((p) => p.name === "live" && p.value?.value && p.value.value !== "off");
  const seenSelf = (node) => !visible || node.backendDOMNodeId === undefined || visible.has(node.backendDOMNodeId);
  const seen = (node) => {
    if (seenSelf(node)) return true;
    if (!ACTIONABLE.has(node.role?.value ?? "")) return false;
    let budget = 200;
    const any = (n, depth) => {
      for (const id of n.childIds ?? []) {
        const child = byId.get(id);
        if (!child || budget-- <= 0) continue;
        if (child.backendDOMNodeId !== undefined && visible.has(child.backendDOMNodeId)) return true;
        if (depth < 6 && any(child, depth + 1)) return true;
      }
      return false;
    };
    return any(node, 0);
  };
  const essential = (role, label, node) => FIELD.has(role) || (KEY_ACTION.test(fold(label)) && (role !== "link" || label.length <= 30)) || (role !== "link" && (/[€$£]/.test(label) || !!keep?.has(node.backendDOMNodeId)));
  const state = (node) => {
    const flags = [];
    for (const p of node.properties ?? []) {
      if (!STATE.includes(p.name)) continue;
      const v = p.value?.value;
      if (v === true || v === "true") flags.push(p.name);
      else if (p.name === "checked" && v === "mixed") flags.push("mixed");
      else if (p.name === "expanded" && (v === false || v === "false")) flags.push("collapsed");
    }
    return flags;
  };
  const ownText = (node) => {
    const parts = [];
    const walk = (n) => {
      if (!n) return;
      if (n.role?.value === "StaticText") parts.push(n.name?.value ?? "");
      for (const id of n.childIds ?? []) walk(byId.get(id));
    };
    walk(node);
    return clip(parts.join(" "));
  };
  const visit = (node, depth, insideActionable, notice, chrome, folded = false) => {
    if (!node) return;
    const role = node.role?.value ?? "";
    let next = depth;
    let inside = insideActionable;
    let fold_ = folded;
    const inNotice = notice || (!node.ignored && (NOTICE.has(role) || live(node)));
    const inChrome = chrome || (!node.ignored && CHROME.has(role));
    if (!node.ignored && role === "combobox" && state(node).includes("collapsed")) fold_ = true;
    if (!node.ignored) {
      const name = clip(node.name?.value);
      const actionable = ACTIONABLE.has(role);
      const id = `e${node.backendDOMNodeId}`;
      const label = actionable ? name || ownText(node) || (hint?.(node.backendDOMNodeId) ?? "") : name;
      if (actionable) {
        elements.set(id, node.backendDOMNodeId);
        info.set(id, { role, label });
      }
      const key = actionable && essential(role, label, node);
      const onScreen = seen(node);
      if (!onScreen && !inNotice && !key) {
        if (actionable) offscreen += 1;
      } else {
        const base = { indent: depth, offscreen: !onScreen, notice: inNotice, chrome: inChrome, folded, pad: "  ".repeat(depth) };
        if (actionable) {
          const value = node.value?.value !== undefined && node.value.value !== "" ? ` value=${JSON.stringify(clip(node.value.value, 60))}` : "";
          const flags = state(node);
          entries.push({ ...base, kind: "control", role, id, label, flags, priority: key || inNotice || (role === "link" && SELLER.test(fold(label))), text: `${base.pad}[${id}] ${role}${label ? ` ${JSON.stringify(label)}` : ""}${value}${flags.length ? ` (${flags.join(", ")})` : ""}` });
          inside = true;
          next = depth + 1;
        } else if (role === "heading") {
          const level = node.properties?.find((p) => p.name === "level")?.value?.value ?? 2;
          entries.push({ ...base, kind: "heading", priority: inNotice, text: `${base.pad}${"#".repeat(Math.min(Number(level) || 2, 6))} ${name || ownText(node)}` });
          inside = true;
        } else if (LANDMARK.has(role)) {
          entries.push({ ...base, kind: "landmark", priority: inNotice, text: `${base.pad}${role}${name ? ` ${JSON.stringify(name)}` : ""}:` });
          next = depth + 1;
        } else if (role === "image" && name && !insideActionable) {
          entries.push({ ...base, kind: "image", priority: false, text: `${base.pad}image ${JSON.stringify(name)}` });
        } else if (text && role === "StaticText" && !insideActionable && /[\p{L}\p{N}\p{S}]/u.test(name)) {
          entries.push({ ...base, kind: "text", priority: inNotice || DETAIL.test(fold(name)), text: `${base.pad}${name}` });
        }
      }
    }
    for (const id of node.childIds ?? []) visit(byId.get(id), next, inside, inNotice, inChrome, fold_);
  };
  visit(root, 0, false, false, false);
  const kept = entries.filter((e, i) => e.kind !== "landmark" || (entries[i + 1] !== undefined && entries[i + 1].indent > e.indent));
  const merged = [];
  for (const e of kept) {
    const prev = merged[merged.length - 1];
    if (e.kind === "text" && prev?.kind === "text" && prev.offscreen === e.offscreen && prev.notice === e.notice && prev.text.length + e.text.trim().length < TEXT_LIMIT) merged[merged.length - 1] = { ...prev, text: `${prev.text} ${e.text.trim()}` };
    else merged.push(e);
  }
  const lines = merged.map((e) => e.text);
  return { text: lines.join("\n"), lines, entries: merged, elements, info, offscreen };
}

const GROUP_MIN = 5;
const GROUP_TOKENS = 140;

function groupRuns(entries) {
  const out = [];
  for (let i = 0; i < entries.length; ) {
    const e = entries[i];
    let j = i + 1;
    if (e.kind === "control" && !e.notice) while (j < entries.length && entries[j].kind === "control" && entries[j].role === e.role && entries[j].indent === e.indent && !entries[j].notice) j += 1;
    if (j - i < GROUP_MIN) {
      out.push(e);
      i += 1;
      continue;
    }
    const run = entries.slice(i, j);
    const items = [];
    let size = 0;
    for (const r of run) {
      const item = `[${r.id}] ${JSON.stringify(clip(r.label, 28))}${r.flags.length ? `(${r.flags.join(",")})` : ""}`;
      if (items.length && size + estimateTextTokens(item) > GROUP_TOKENS) break;
      items.push(item);
      size += estimateTextTokens(item) + 1;
    }
    const rest = run.length - items.length;
    out.push({ ...e, kind: "group", priority: run.some((r) => r.priority), offscreen: run.every((r) => r.offscreen), text: `${e.pad}${run.length} ${e.role}s: ${items.join(" ")}${rest ? ` … +${rest} more: use find("…")` : ""}` });
    i = j;
  }
  return out;
}

export const labelKey = (line) => line.trim().replace(/^\[e\d+\] \w+ /, "").replace(/^#+ /, "").replace(/^image /, "").replace(/ \([^)]*\)$/, "").replace(/^"|"$/g, "").toLowerCase();

function dedupeOffscreen(entries) {
  const counts = new Map();
  const out = [];
  let hidden = 0;
  for (const e of entries) {
    const key = labelKey(e.text);
    if (e.folded) continue;
    if (key.length >= 4 && e.kind !== "landmark" && out.slice(-3).some((p) => p.kind !== "landmark" && labelKey(p.text) === key)) continue;
    if (e.kind === "control" && !e.notice) {
      const key = `${e.role}|${e.label}|${e.offscreen}`;
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      if (n > (e.offscreen ? 2 : 3)) {
        hidden += 1;
        continue;
      }
    }
    out.push(e);
  }
  return { entries: out, hidden };
}

export function renderView(snap, { budget = VIEW_BUDGET, header = "" } = {}) {
  if (!snap.entries) return `${header}${snap.text}`;
  const { entries: unique, hidden } = dedupeOffscreen(snap.entries);
  const entries = groupRuns(unique);
  const cost = entries.map((e) => estimateTextTokens(e.text) + 1);
  const room = budget - estimateTextTokens(header) - 30;
  const keep = new Array(entries.length).fill(false);
  let used = 0;
  const take = (test, limit, stopOnMiss) => {
    for (let i = 0; i < entries.length; i++) {
      if (keep[i] || !test(entries[i])) continue;
      if (used + cost[i] > limit) {
        if (stopOnMiss) return;
        continue;
      }
      keep[i] = true;
      used += cost[i];
    }
  };
  take((e) => e.priority, room * 0.6, false);
  take((e) => !e.chrome, room, true);
  take(() => true, room, true);
  const shown = entries.filter((_, i) => keep[i]);
  const tidy = shown.filter((e, i) => e.kind !== "landmark" || (shown[i + 1] !== undefined && shown[i + 1].indent > e.indent));
  const more = entries.length - shown.length + hidden + (snap.offscreen ?? 0);
  const lines = tidy.map((e) => e.text);
  if (more) lines.push(`(${more} more items: use find("…") or look({part: 2}))`);
  return `${header}${lines.join("\n")}`;
}

export function diffEntries(before, after) {
  const count = (entries) => {
    const m = new Map();
    for (const e of entries) m.set(e.text.trim(), (m.get(e.text.trim()) ?? 0) + 1);
    return m;
  };
  const a = count(before.entries ?? []), b = count(after.entries ?? []);
  const unmatched = (list, other) => list.filter((e) => {
    const t = e.text.trim(), n = other.get(t) ?? 0;
    if (n > 0) {
      other.set(t, n - 1);
      return false;
    }
    return true;
  });
  return { added: unmatched(after.entries ?? [], a), removed: unmatched(before.entries ?? [], b) };
}

export function renderChanges({ added, removed }, { budget = ACTION_BUDGET } = {}) {
  if (!added.length && !removed.length) return "";
  const flat = (e) => ({ ...e, indent: 0, pad: "", text: e.text.trim() });
  const changedIds = new Set(added.filter((e) => e.id).map((e) => e.id));
  const plus = groupRuns(added.map(flat));
  const minus = groupRuns(removed.filter((e) => !e.id || !changedIds.has(e.id)).map(flat));
  const lines = [];
  let used = 0, dropped = 0, gone = 0;
  const push = (text, limit) => {
    const c = estimateTextTokens(text) + 1;
    if (used + c > limit) return false;
    lines.push(text);
    used += c;
    return true;
  };
  for (const e of plus) if (e.notice && !push(`+ ${e.text}`, budget - 30)) dropped += 1;
  for (const e of plus) if (!e.notice && !push(`+ ${e.text}`, budget - 30)) dropped += 1;
  const minusLimit = Math.min(budget - 30, used + 150);
  for (const [i, e] of minus.entries()) if (i >= 8 || !push(`- ${e.text}`, minusLimit)) gone += 1;
  if (dropped) lines.push(`(${dropped} more new lines: use look or find("…"))`);
  if (gone) lines.push(`(${gone} more lines gone${plus.some((e) => e.notice) ? ", hidden behind the dialog or removed" : ""})`);
  return lines.join("\n");
}

export function diffSnapshots(before, after) {
  const count = (lines) => {
    const m = new Map();
    for (const l of lines) m.set(l.trim(), (m.get(l.trim()) ?? 0) + 1);
    return m;
  };
  const a = count(before.lines), b = count(after.lines);
  const removed = [], added = [];
  for (const [line, n] of a) for (let i = 0; i < n - (b.get(line) ?? 0); i++) removed.push(line);
  for (const [line, n] of b) for (let i = 0; i < n - (a.get(line) ?? 0); i++) added.push(line);
  const text = !removed.length && !added.length ? "(no change)" : [...removed.map((l) => `- ${l}`), ...added.map((l) => `+ ${l}`)].join("\n");
  return { text, added, removed };
}

const SETTLE = `new Promise((resolve) => {
  const quiet = QUIET, deadline = performance.now() + LIMIT, started = performance.now();
  let last = performance.now();
  const observer = new MutationObserver(() => { last = performance.now(); });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const tick = () => {
    const now = performance.now();
    if ((document.readyState === "complete" && now - last >= quiet && !(window.__agentTimers && window.__agentTimers.size)) || now >= deadline) {
      observer.disconnect();
      resolve({ waited: Math.round(now - started), timedOut: now >= deadline });
    } else setTimeout(tick, 25);
  };
  tick();
})`;

const TRACK_TIMERS = `(() => {
  if (window.__agentTimers) return;
  const timers = (window.__agentTimers = new Set());
  const set = window.setTimeout, clear = window.clearTimeout;
  window.setTimeout = function (fn, delay, ...args) {
    if (typeof fn !== "function" || !(delay > 0) || delay > 1500) return set.call(window, fn, delay, ...args);
    const id = set.call(window, () => {
      timers.delete(id);
      fn(...args);
    }, delay);
    timers.add(id);
    return id;
  };
  window.clearTimeout = function (id) {
    timers.delete(id);
    return clear.call(window, id);
  };
})()`;

const CLICK_POINT = `function () {
  for (const el of [this, ...this.querySelectorAll("*")]) {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 2), y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 2);
    const hit = document.elementFromPoint(x, y);
    return { x, y, clear: !!hit && (this.contains(hit) || hit.contains(this)), framed: window !== window.top };
  }
  return null;
}`;

export async function attachPage(port, targetId) {
  let target = null;
  for (const end = Date.now() + 15000; !target && Date.now() < end; await sleep(100)) target = (await listTargets(port)).find((t) => t.id === targetId) ?? null;
  if (!target) throw new Error(`no DevTools target ${targetId}`);
  const cdp = await connect(target.webSocketDebuggerUrl, target.url);
  await cdp.send("Page.enable");
  await cdp.send("DOM.enable");
  await cdp.send("Accessibility.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: TRACK_TIMERS });
  const page = new AgentPage(cdp);
  page.targetId = targetId;
  return page;
}

export async function openPage(port, url = "about:blank") {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const browser = await connectBrowser(port);
    try {
      const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", ...(attempt > 0 ? { newWindow: true } : {}) });
      const page = await attachPage(port, targetId);
      if (url !== "about:blank") {
        await page.cdp.send("Page.navigate", { url });
        await sleep(150);
      }
      return page;
    } catch (e) {
      lastError = e;
      await sleep(1000);
    } finally {
      browser.close();
    }
  }
  throw lastError;
}

export class AgentPage {
  constructor(cdp) {
    this.cdp = cdp;
    this.last = null;
    this.known = new Map();
  }

  async settle({ quiet = 150, limit = 8000 } = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.cdp.eval(SETTLE.replace("QUIET", quiet).replace("LIMIT", limit), { timeout: limit + 4000 });
      } catch {
        await sleep(150);
      }
    }
    return { waited: limit, timedOut: true };
  }

  async visibleBackendIds() {
    const [{ documents }, metrics] = await Promise.all([
      this.cdp.send("DOMSnapshot.captureSnapshot", { computedStyles: [] }, { timeout: 30000 }),
      this.cdp.send("Page.getLayoutMetrics"),
    ]);
    const vp = metrics.cssVisualViewport ?? metrics.visualViewport;
    const left = vp.pageX, top = vp.pageY, right = left + vp.clientWidth, bottom = top + vp.clientHeight;
    const visible = new Set();
    const doc = documents[0];
    if (!doc) return null;
    const { nodeIndex, bounds } = doc.layout;
    for (let i = 0; i < nodeIndex.length; i++) {
      const [x, y, w, h] = bounds[i];
      if (w > 0 && h > 0 && x < right && x + w > left && y < bottom && y + h > top) visible.add(doc.nodes.backendNodeId[nodeIndex[i]]);
    }
    return visible;
  }

  async domInfo(viewport) {
    const [{ documents, strings }, metrics] = await Promise.all([
      this.cdp.send("DOMSnapshot.captureSnapshot", { computedStyles: [] }, { timeout: 30000 }),
      viewport ? this.cdp.send("Page.getLayoutMetrics") : Promise.resolve(null),
    ]);
    const doc = documents[0];
    if (!doc) return { visible: null, keep: null, hint: null };
    const backend = doc.nodes.backendNodeId;
    const attrs = doc.nodes.attributes ?? [];
    const str = (i) => (i >= 0 ? strings[i] ?? "" : "");
    const attrOf = (index, name) => {
      const list = attrs[index] ?? [];
      for (let k = 0; k < list.length; k += 2) if (str(list[k]) === name) return str(list[k + 1]);
      return "";
    };
    const keep = new Set();
    const indexOf = new Map();
    for (let i = 0; i < backend.length; i++) {
      indexOf.set(backend[i], i);
      if (!attrs[i]?.length) continue;
      if (attrOf(i, "type").toLowerCase() === "submit" || /(^|[\s_-])(primary|cta)([\s_-]|$)/i.test(attrOf(i, "class"))) keep.add(backend[i]);
    }
    let children = null;
    const kids = (i) => {
      if (!children) {
        children = new Map();
        const parents = doc.nodes.parentIndex ?? [];
        for (let k = 0; k < parents.length; k++) {
          if (parents[k] < 0) continue;
          const list = children.get(parents[k]);
          if (list) list.push(k);
          else children.set(parents[k], [k]);
        }
      }
      return children.get(i) ?? [];
    };
    const hint = (backendId) => {
      const start = indexOf.get(backendId);
      if (start === undefined) return "";
      const words = [];
      const walk = (i, depth) => {
        for (const name of ["title", "alt", "data-testid", "data-test", "data-action", "name", "id", "class", "href", "xlink:href"])
          for (const w of attrOf(i, name).split(/[^A-Za-zͰ-Ͽ]+|(?=[A-Z][a-z])/)) {
            const word = w.toLowerCase();
            if (word.length >= 3 && !HINT_NOISE.has(word) && !words.includes(word)) words.push(word);
          }
        if (depth < 3) for (const k of kids(i)) walk(k, depth + 1);
      };
      walk(start, 0);
      return words.length ? `icon: ${words.slice(0, 4).join(" ")}` : "";
    };
    let visible = null;
    if (viewport && metrics) {
      const vp = metrics.cssVisualViewport ?? metrics.visualViewport;
      const left = vp.pageX, top = vp.pageY, right = left + vp.clientWidth, bottom = top + vp.clientHeight;
      visible = new Set();
      const { nodeIndex, bounds } = doc.layout;
      for (let i = 0; i < nodeIndex.length; i++) {
        const [x, y, w, h] = bounds[i];
        if (w > 0 && h > 0 && x < right && x + w > left && y < bottom && y + h > top) visible.add(backend[nodeIndex[i]]);
      }
    }
    return { visible, keep, hint };
  }

  async snapshot({ viewport = false, ...options } = {}) {
    const started = performance.now();
    const [{ nodes }, dom] = await Promise.all([
      this.cdp.send("Accessibility.getFullAXTree", {}, { timeout: 30000 }),
      this.domInfo(viewport).catch(() => ({ visible: null, keep: null, hint: null })),
    ]);
    const full = compactTree(nodes, { ...options, hint: dom.hint });
    const snap = viewport && dom.visible ? compactTree(nodes, { ...options, visible: dom.visible, keep: dom.keep, hint: dom.hint }) : full;
    if (!this.known || this.known.size > 50000) this.known = new Map();
    for (const [id, meta] of full.info) this.known.set(id, meta);
    snap.full = full;
    snap.ms = Math.round(performance.now() - started);
    snap.rawNodes = nodes.length;
    return snap;
  }

  async observe({ viewport = false } = {}) {
    const where = await this.cdp.eval("location.pathname + ' ' + document.title").catch(() => "");
    const cart = CART_PAGE.test(String(where ?? ""));
    const snap = await this.snapshot({ viewport: viewport && !cart });
    const before = this.last;
    const diff = before ? diffSnapshots(before, snap.full) : null;
    this.last = snap.full;
    return { snap, diff, before, cart };
  }

  async search(query, { budget = FIND_BUDGET } = {}) {
    const full = (await this.snapshot()).full;
    this.last = full;
    const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const words = fold(String(query)).split(/\s+/).filter(Boolean);
    const scored = full.lines.map((line, index) => {
      const folded = fold(line);
      return { index, score: words.filter((w) => folded.includes(w)).length };
    }).filter((s) => s.score > 0);
    const best = Math.max(0, ...scored.map((s) => s.score));
    const exact = best === words.length;
    const matches = best >= Math.ceil(words.length / 2) ? scored.filter((s) => s.score === best) : [];
    const withContext = (s) => {
      const line = full.lines[s.index].trim();
      const next = full.lines[s.index + 1];
      return next && next.trim().length && !matches.some((m) => m.index === s.index + 1) ? `${line}\n    ${next.trim()}` : line;
    };
    const hits = [];
    let used = 0;
    const recent = [];
    for (const m of matches) {
      const key = labelKey(full.lines[m.index]);
      if (recent.some((p) => p.key === key && m.index - p.index < 12)) continue;
      recent.push({ key, index: m.index });
      const hit = withContext(m);
      const c = estimateTextTokens(hit) + 1;
      if (used + c > budget - 40) break;
      hits.push(hit);
      used += c;
    }
    return { hits, total: matches.length, exact };
  }

  async fullPage(part = 1, budget = VIEW_BUDGET) {
    const full = (await this.snapshot()).full;
    this.last = full;
    const parts = [];
    let current = "", used = 0;
    for (const line of full.lines) {
      const c = estimateTextTokens(line) + 1;
      if (used + c > budget - 40 && current) {
        parts.push(current);
        current = "";
        used = 0;
      }
      current += `${line}\n`;
      used += c;
    }
    if (current) parts.push(current);
    const index = Math.min(Math.max(1, part), parts.length) - 1;
    return { text: parts[index] ?? "", part: index + 1, parts: parts.length };
  }

  async describe(id) {
    const known = this.known?.get(id);
    if (known) return known;
    try {
      const { nodes } = await this.cdp.send("Accessibility.getPartialAXTree", { backendNodeId: this.backendId(id), fetchRelatives: false });
      const node = nodes?.find((n) => !n.ignored) ?? nodes?.[0];
      return { role: node?.role?.value ?? "", label: clip(node?.name?.value) };
    } catch {
      return { role: "", label: "" };
    }
  }

  async refind(id) {
    const meta = this.known?.get(id);
    if (!meta?.label) return null;
    const snap = await this.snapshot({ viewport: true });
    this.last = snap.full;
    const candidates = [...snap.full.info].filter(([other, m]) => other !== id && m.role === meta.role && sameLabel(m.label, meta.label)).map(([other]) => other);
    if (!candidates.length) return null;
    return candidates.find((c) => snap.entries.some((e) => e.id === c && !e.offscreen)) ?? candidates[0];
  }

  navigationWatch() {
    const main = this.targetId;
    const ours = (frameId) => !main || frameId === main;
    let requested = false, committed = false;
    const offs = [
      this.cdp.on("Page.frameRequestedNavigation", (p) => ours(p.frameId) && (requested = true)),
      this.cdp.on("Page.frameStartedLoading", (p) => ours(p.frameId) && (requested = true)),
      this.cdp.on("Page.frameNavigated", (p) => !p.frame?.parentId && (committed = true)),
      this.cdp.on("Page.navigatedWithinDocument", (p) => ours(p.frameId) && (committed = true)),
    ];
    return async () => {
      for (let i = 0; i < 6 && !requested && !committed; i++) await sleep(40);
      for (const end = Date.now() + 8000; requested && !committed && Date.now() < end; ) await sleep(50);
      for (const off of offs) off();
      return requested || committed;
    };
  }

  async scrollPage(direction) {
    await this.cdp.eval(`window.scrollBy(0, ${direction === "up" ? "-" : ""}Math.round(innerHeight * 0.9))`);
  }

  async pressEnter() {
    for (const type of ["rawKeyDown", "char", "keyUp"])
      await this.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "char" ? "\r" : undefined });
  }

  backendId(id) {
    const fromSnapshot = this.last?.elements.get(id);
    if (fromSnapshot) return fromSnapshot;
    const parsed = /^e(\d+)$/.exec(id);
    if (!parsed) throw new Error(`no element ${id} in the last snapshot`);
    return Number(parsed[1]);
  }

  labelOf(id) {
    const known = this.known?.get(id)?.label;
    if (known) return known;
    const line = this.last?.lines.find((l) => l.includes(`[${id}]`));
    const match = line && /\]\s+\w+\s+"([^"]*)"/.exec(line);
    return match ? match[1] : "";
  }

  async moneyLines(limit = 12) {
    const full = await this.snapshot();
    return full.lines.filter((l) => /[€$£]|\b(eur|usd|total|subtotal|σύνολο|σύνολο|πληρωτέο)\b/i.test(l)).slice(0, limit).map((l) => l.trim());
  }

  find(pattern, role) {
    const line = this.last.lines.find((l) => /^\s*\[e\d+\]/.test(l) && (!role || new RegExp(`\\] ${role}\\b`).test(l)) && pattern.test(l));
    if (!line) throw new Error(`no element matching ${pattern}${role ? ` (${role})` : ""}`);
    return line.match(/\[(e\d+)\]/)[1];
  }

  async click(id) {
    const backendNodeId = this.backendId(id);
    await this.cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
    const { object } = await this.cdp.send("DOM.resolveNode", { backendNodeId });
    const locate = async () => (await this.cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true, functionDeclaration: CLICK_POINT }).catch(() => null))?.result?.value ?? null;
    let spot = await locate();
    for (let i = 0; i < 10 && spot; i++) {
      await sleep(50);
      const next = await locate();
      const still = next && Math.abs(next.x - spot.x) < 1 && Math.abs(next.y - spot.y) < 1;
      spot = next ?? spot;
      if (still || !next) break;
    }
    if (spot && !spot.framed && !spot.clear) {
      await this.cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function () { this.click(); }" });
      return;
    }
    let x = spot?.x, y = spot?.y;
    if (!spot || spot.framed) {
      const { model } = await this.cdp.send("DOM.getBoxModel", { backendNodeId });
      const q = model.border ?? model.content;
      x = (q[0] + q[2] + q[4] + q[6]) / 4;
      y = (q[1] + q[3] + q[5] + q[7]) / 4;
    }
    await this.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
    for (const type of ["mousePressed", "mouseReleased"])
      await this.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }

  async type(id, text, { submit = false } = {}) {
    const backendNodeId = this.backendId(id);
    const { node } = await this.cdp.send("DOM.describeNode", { backendNodeId });
    const attrs = node.attributes ?? [];
    const attr = (name) => {
      for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === name) return attrs[i + 1];
      return "";
    };
    if (attr("type").toLowerCase() === "password") throw new Error("That's a password field: ask the person to sign in themselves.");
    if (/cc-|card/i.test(attr("autocomplete")) || looksLikeCardNumber(text)) throw new Error("Payment details are for the person to enter themselves.");
    await this.cdp.send("DOM.focus", { backendNodeId });
    await this.cdp.send("Input.insertText", { text });
    if (submit) await this.pressEnter();
  }

  async close() {
    await this.cdp.send("Page.close").catch(() => {});
  }
}
