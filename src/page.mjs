import { connect, connectBrowser, listTargets, sleep } from "./cdp.mjs";

const ACTIONABLE = new Set([
  "link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "menuitemcheckbox", "menuitemradio",
  "tab", "switch", "slider", "spinbutton", "option", "listbox", "treeitem",
]);
const LANDMARK = new Set(["dialog", "alertdialog", "alert", "navigation", "main", "form", "search", "banner", "contentinfo", "table", "list"]);
const STATE = ["checked", "expanded", "selected", "disabled", "pressed", "required", "invalid", "focused"];
const TEXT_LIMIT = 160;

const clip = (text, limit = TEXT_LIMIT) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

export const estimateTextTokens = (text) => Math.ceil(text.length / 4);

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

export function compactTree(nodes, { text = true, visible = null } = {}) {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId) ?? nodes[0];
  const lines = [];
  const elements = new Map();
  let offscreen = 0;
  const control = (role) => ACTIONABLE.has(role) && role !== "link";
  const shown = (node) => !visible || control(node.role?.value ?? "") || node.backendDOMNodeId === undefined || visible.has(node.backendDOMNodeId);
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
  const visit = (node, depth, insideActionable) => {
    if (!node) return;
    const role = node.role?.value ?? "";
    const name = clip(node.name?.value);
    let next = depth;
    let inside = insideActionable;
    if (!node.ignored && ACTIONABLE.has(role)) elements.set(`e${node.backendDOMNodeId}`, node.backendDOMNodeId);
    if (!node.ignored && !shown(node)) {
      if (ACTIONABLE.has(role)) offscreen += 1;
    } else if (!node.ignored) {
      if (ACTIONABLE.has(role)) {
        const id = `e${node.backendDOMNodeId}`;
        const label = name || ownText(node);
        const value = node.value?.value !== undefined && node.value.value !== "" ? ` value=${JSON.stringify(clip(node.value.value, 60))}` : "";
        const flags = state(node);
        lines.push(`${"  ".repeat(depth)}[${id}] ${role}${label ? ` ${JSON.stringify(label)}` : ""}${value}${flags.length ? ` (${flags.join(", ")})` : ""}`);
        inside = true;
        next = depth + 1;
      } else if (role === "heading") {
        const level = node.properties?.find((p) => p.name === "level")?.value?.value ?? 2;
        lines.push(`${"  ".repeat(depth)}${"#".repeat(Math.min(Number(level) || 2, 6))} ${name || ownText(node)}`);
        inside = true;
      } else if (LANDMARK.has(role)) {
        lines.push(`${"  ".repeat(depth)}${role}${name ? ` ${JSON.stringify(name)}` : ""}:`);
        next = depth + 1;
      } else if (role === "image" && name && !insideActionable) {
        lines.push(`${"  ".repeat(depth)}image ${JSON.stringify(name)}`);
      } else if (text && role === "StaticText" && !insideActionable && name) {
        lines.push(`${"  ".repeat(depth)}${name}`);
      }
    }
    for (const id of node.childIds ?? []) visit(byId.get(id), next, inside);
  };
  visit(root, 0, false);
  const indent = (l) => l.length - l.trimStart().length;
  const landmark = (l) => /^\s*\w+( "[^"]*")?:$/.test(l);
  const kept = lines.filter((line, i) => !landmark(line) || (lines[i + 1] !== undefined && indent(lines[i + 1]) > indent(line)));
  const merged = [];
  for (const line of kept) {
    const prev = merged[merged.length - 1];
    const plain = (l) => l !== undefined && !/^\s*(\[e\d+\]|#|image |\w+( "[^"]*")?:$)/.test(l);
    if (plain(line) && plain(prev) && prev.length + line.trim().length < TEXT_LIMIT) merged[merged.length - 1] = `${prev} ${line.trim()}`;
    else merged.push(line);
  }
  if (visible && offscreen) merged.push(`(${offscreen} more links off screen, plus text: use find or scroll)`);
  return { text: merged.join("\n"), lines: merged, elements, offscreen };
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

  async snapshot({ viewport = false, ...options } = {}) {
    const started = performance.now();
    const [{ nodes }, visible] = await Promise.all([
      this.cdp.send("Accessibility.getFullAXTree", {}, { timeout: 30000 }),
      viewport ? this.visibleBackendIds().catch(() => null) : Promise.resolve(null),
    ]);
    const snap = compactTree(nodes, { ...options, visible });
    snap.ms = Math.round(performance.now() - started);
    snap.rawNodes = nodes.length;
    return snap;
  }

  async observe({ viewport = false } = {}) {
    const snap = await this.snapshot({ viewport });
    const diff = this.last ? diffSnapshots(this.last, snap) : null;
    this.last = snap;
    return { snap, diff };
  }

  async search(query, limit = 20) {
    const full = await this.snapshot();
    if (this.last) for (const [id, backend] of full.elements) this.last.elements.set(id, backend);
    else this.last = full;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = full.lines.map((line, index) => ({ line, index, score: words.filter((w) => line.toLowerCase().includes(w)).length })).filter((s) => s.score > 0);
    const best = Math.max(0, ...scored.map((s) => s.score));
    const exact = best === words.length;
    const matches = best >= Math.ceil(words.length / 2) ? scored.filter((s) => s.score === best) : [];
    const withContext = (s) => {
      const next = full.lines[s.index + 1];
      return next && next.trim().length && !matches.some((m) => m.index === s.index + 1) ? `${s.line.trim()}\n    ${next.trim()}` : s.line.trim();
    };
    return { hits: matches.slice(0, limit).map(withContext), total: matches.length, exact };
  }

  async fullPage(part = 1, size = 10000) {
    const full = await this.snapshot();
    if (this.last) for (const [id, backend] of full.elements) this.last.elements.set(id, backend);
    const parts = [];
    let current = "";
    for (const line of full.lines) {
      if (current.length + line.length + 1 > size && current) {
        parts.push(current);
        current = "";
      }
      current += `${line}\n`;
    }
    if (current) parts.push(current);
    const index = Math.min(Math.max(1, part), parts.length) - 1;
    return { text: parts[index] ?? "", part: index + 1, parts: parts.length };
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
    const { model } = await this.cdp.send("DOM.getBoxModel", { backendNodeId });
    const q = model.content;
    const x = (q[0] + q[2] + q[4] + q[6]) / 4, y = (q[1] + q[3] + q[5] + q[7]) / 4;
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
