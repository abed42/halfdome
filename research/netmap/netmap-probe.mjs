import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { compactTree, diffSnapshots } from "../../src/page.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [CHROME, OUT, WIKI_FLAG = "wiki"] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = (s) => Math.ceil(String(s ?? "").length / 4);
const results = {};
let phase = "init";

const PRODUCTS = [
  ["AUR-289", "Aurora Parka", 289, true], ["FJE-179", "Fjell Shell Jacket", 179, true], ["KEM-149", "Kemi Snow Boots", 149, true],
  ["INA-129", "Inari Hiking Boots", 129, false], ["ROV-099", "Rovaniemi Felt Boots", 99, true], ["SAA-039", "Saariselka Mittens", 39, true],
].map(([sku, name, price, stock]) => ({ sku, name, price, stock }));
const sessions = new Map();
const orders = [];
const serverLog = [];
const html = readFileSync(join(here, "shop2.html"), "utf8");
const cartView = (s) => ({ items: s.cart.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, price: l.price })), count: s.cart.reduce((n, l) => n + l.qty, 0), total: s.cart.reduce((n, l) => n + l.qty * l.price, 0) });

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const cookies = Object.fromEntries((req.headers.cookie ?? "").split(/;\s*/).filter(Boolean).map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));
  let sess = sessions.get(cookies.sid);
  const extra = {};
  if (!sess && url.pathname === "/") {
    const sid = randomBytes(8).toString("hex");
    sess = { sid, csrf: randomBytes(12).toString("hex"), cart: [] };
    sessions.set(sid, sess);
    extra["set-cookie"] = `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`;
  }
  const csrfHeader = req.headers["x-csrf-token"];
  const entry = {
    phase, method: req.method, path: url.pathname + url.search, origin: req.headers.origin ?? null, sfs: req.headers["sec-fetch-site"] ?? null,
    sfm: req.headers["sec-fetch-mode"] ?? null, sfd: req.headers["sec-fetch-dest"] ?? null, referer: req.headers.referer ? new URL(req.headers.referer).pathname : null,
    sid: !!sess, csrf: csrfHeader ? (sess && csrfHeader === sess.csrf ? "ok" : "bad") : "none", ua: (req.headers["user-agent"] ?? "").slice(-40),
  };
  serverLog.push(entry);
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = (status, value) => { res.writeHead(status, { "content-type": "application/json", ...extra }); res.end(JSON.stringify(value)); };
    const csrfOk = () => { if (!sess || entry.csrf !== "ok") { json(403, { error: "csrf" }); return false; } return true; };
    if (url.pathname === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...extra }); res.end(html.replace("__CSRF__", sess.csrf)); return; }
    if (url.pathname === "/api/products") { const q = (url.searchParams.get("q") ?? "").toLowerCase(); return json(200, { items: PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)), total: PRODUCTS.length }); }
    if (url.pathname === "/api/cart" && req.method === "GET") return sess ? json(200, cartView(sess)) : json(401, { error: "no session" });
    if (url.pathname === "/api/cart/items" && req.method === "POST") {
      if (!csrfOk()) return;
      let p; try { p = JSON.parse(body); } catch { return json(400, { error: "json" }); }
      const product = PRODUCTS.find((x) => x.sku === p.sku);
      if (!product) return json(404, { error: "sku" });
      if (!product.stock) return json(409, { error: "out of stock" });
      const line = sess.cart.find((l) => l.sku === p.sku);
      if (line) line.qty += Number(p.qty) || 1; else sess.cart.push({ ...product, qty: Number(p.qty) || 1 });
      return json(201, cartView(sess));
    }
    if (url.pathname === "/api/checkout" && req.method === "POST") {
      if (!csrfOk()) return;
      let p; try { p = JSON.parse(body); } catch { return json(400, { error: "json" }); }
      const existing = orders.find((o) => o.key === p.idempotencyKey && o.sid === sess.sid);
      if (existing) return json(200, existing.view);
      if (!sess.cart.length) return json(409, { error: "empty cart" });
      const view = { orderId: 1000 + orders.length + 1, items: sess.cart.map((l) => l.sku), total: cartView(sess).total, email: p.email, delivery: p.delivery };
      orders.push({ sid: sess.sid, key: p.idempotencyKey, phase, view });
      sess.cart = [];
      return json(201, view);
    }
    if (url.pathname === "/api/notifications") return json(200, { unread: 0 });
    if (url.pathname === "/collect") { res.writeHead(204, extra); res.end(); return; }
    res.writeHead(404, extra); res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.handlers = new Set(); this.stats = { cmds: 0, sent: 0, recv: 0, events: 0 }; }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const text = typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString();
      const msg = JSON.parse(text);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        this.stats.recv += text.length;
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      } else {
        this.stats.events += text.length;
        for (const h of [...this.handlers]) h(msg);
      }
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
    this.stats.cmds++;
    this.stats.sent += payload.length;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)); }, 20000);
      this.pending.set(id, { method, resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.ws.send(payload);
    });
  }
  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
}

const profile = mkdtempSync(join(OUT, "profile-"));
const chrome = spawn(CHROME, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1280,800", "about:blank"], { stdio: ["ignore", "ignore", "ignore"] });
function finish(code = 0) {
  try { chrome.kill("SIGKILL"); } catch {}
  try { server.close(); } catch {}
  writeFileSync(join(OUT, "netmap-results.json"), JSON.stringify(results, null, 1));
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 300);
}
setTimeout(() => { console.error("probe deadline hit"); results.deadline = true; finish(2); }, 240000);
const portFile = join(profile, "DevToolsActivePort");
for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(50);
const [port, wsPath] = readFileSync(portFile, "utf8").trim().split("\n");
const cdp = new CDP(`ws://127.0.0.1:${port}${wsPath}`);
await cdp.open();

function waitEvent(sessionId, method, timeout) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { off(); resolve(null); }, timeout);
    const off = cdp.on((m) => { if (m.sessionId === sessionId && m.method === method) { clearTimeout(timer); off(); resolve(m.params); } });
  });
}
function recorder(sessionId) {
  const reqs = new Map();
  cdp.on((m) => {
    if (m.sessionId !== sessionId || !m.method?.startsWith("Network.")) return;
    const p = m.params;
    if (m.method === "Network.requestWillBeSent") {
      reqs.set(p.requestId, {
        id: p.requestId, at: performance.now(), method: p.request.method, url: p.request.url, type: p.type, initiator: p.initiator?.type,
        stack: (p.initiator?.stack?.callFrames ?? []).slice(0, 3).map((f) => f.functionName || "(anonymous)"), gesture: p.hasUserGesture ?? null,
        postData: p.request.postData ?? null, hasPostData: !!p.request.hasPostData, headers: p.request.headers ?? {}, done: false,
      });
    } else if (m.method === "Network.responseReceived") {
      const r = reqs.get(p.requestId);
      if (r) { r.status = p.response.status; r.mime = p.response.mimeType; }
    } else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") {
      const r = reqs.get(p.requestId);
      if (r) { r.done = true; r.doneAt = performance.now(); r.failed = m.method === "Network.loadingFailed"; r.bytes = p.encodedDataLength ?? 0; }
    }
  });
  return { reqs, since: (t) => [...reqs.values()].filter((r) => r.at >= t) };
}
async function openPage(url, browserContextId) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", ...(browserContextId ? { browserContextId } : {}) });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p = {}) => cdp.send(m, p, sessionId);
  await s("Page.enable");
  await s("DOM.enable");
  await s("Accessibility.enable");
  await s("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 });
  const page = { targetId, sessionId, s, rec: recorder(sessionId) };
  if (url) await navigate(page, url);
  return page;
}
async function navigate(page, url) {
  const loaded = waitEvent(page.sessionId, "Page.loadEventFired", 25000);
  page.navAt = performance.now();
  await page.s("Page.navigate", { url });
  await loaded;
}
async function world(page) {
  const { frameTree } = await page.s("Page.getFrameTree");
  const { executionContextId } = await page.s("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "hd-agent" });
  return executionContextId;
}
async function evalIn(page, contextId, expression) {
  const r = await page.s("Runtime.evaluate", { contextId, expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
const keyOf = (r) => { const u = new URL(r.url); return `${r.method} ${u.origin}${u.pathname}`; };
const classify = (r, bg) => r.type === "Ping" ? "beacon" : bg.has(keyOf(r)) ? "background" : r.type === "Document" ? "navigation" : r.type === "Fetch" || r.type === "XHR" ? "op" : "resource";
async function settleNet(page, t0, bg, { quiet = 200, cap = 5000, minWait = 60 } = {}) {
  const start = performance.now();
  await sleep(minWait);
  while (performance.now() - start < cap) {
    const mine = page.rec.since(t0).filter((r) => ["op", "navigation"].includes(classify(r, bg)) || (classify(r, bg) === "resource" && ["Script", "Document"].includes(r.type)));
    const last = Math.max(t0, ...mine.map((r) => Math.max(r.at, r.doneAt ?? 0)));
    if (mine.every((r) => r.done) && performance.now() - last >= quiet) return { ms: Math.round(performance.now() - start), ops: mine.length };
    await sleep(20);
  }
  return { ms: Math.round(performance.now() - start), timedOut: true };
}
async function nodeFor(page, selectors) {
  const { root } = await page.s("DOM.getDocument", { depth: 0 });
  for (const selector of [].concat(selectors)) {
    const { nodeIds } = await page.s("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
    for (const nodeId of nodeIds) {
      const { node } = await page.s("DOM.describeNode", { nodeId });
      const box = await page.s("DOM.getBoxModel", { backendNodeId: node.backendNodeId }).catch(() => null);
      if (!box || box.model.width === 0) continue;
      const attrs = {};
      for (let i = 0; i < (node.attributes ?? []).length; i += 2) attrs[node.attributes[i]] = node.attributes[i + 1];
      return { backendNodeId: node.backendNodeId, attrs, nodeName: node.nodeName, selector };
    }
  }
  throw new Error(`no visible node for ${selectors}`);
}
async function doClick(page, el) {
  await page.s("DOM.scrollIntoViewIfNeeded", { backendNodeId: el.backendNodeId });
  const { model } = await page.s("DOM.getBoxModel", { backendNodeId: el.backendNodeId });
  const q = model.content;
  const x = (q[0] + q[2] + q[4] + q[6]) / 4, y = (q[1] + q[3] + q[5] + q[7]) / 4;
  for (const type of ["mousePressed", "mouseReleased"]) await page.s("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
async function doType(page, el, text, submit) {
  await page.s("DOM.focus", { backendNodeId: el.backendNodeId });
  await page.s("Input.insertText", { text });
  if (submit) for (const t of ["rawKeyDown", "char", "keyUp"]) await page.s("Input.dispatchKeyEvent", { type: t, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: t === "char" ? "\r" : undefined });
}
const FACTS = `(() => ({
  meta: Object.fromEntries([...document.querySelectorAll('meta[name][content]')].map((m) => [m.name, m.content])),
  cookies: Object.fromEntries(document.cookie.split(/;\\s*/).filter(Boolean).map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)])),
  fields: [...document.querySelectorAll('input,select,textarea')].filter((e) => e.type !== 'password' && e.type !== 'hidden' || e.type === 'hidden').map((e) => ({ name: e.name || e.id, type: e.type, value: e.type === 'password' ? '' : e.value, label: ((e.labels && e.labels[0] ? e.labels[0].textContent : e.getAttribute('aria-label')) || '').trim().replace(/\\s+/g, ' ').slice(0, 40), options: e.tagName === 'SELECT' ? [...e.options].map((o) => o.value) : undefined })),
}))()`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function leaves(value, path = "") {
  if (Array.isArray(value)) return value.flatMap((v, i) => leaves(v, `${path}[${i}]`));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  return [{ path, value }];
}
function provenance(value, key, ctx, action) {
  const v = String(value);
  const found = [];
  const weak = v.length < 3;
  for (const t of [...ctx.typed].reverse()) if (t.text === v) found.push({ from: "typed", param: key, action: t.n, label: t.label });
  for (const [name, val] of Object.entries(action?.el?.attrs ?? {})) if (!weak && val === v && !["class", "style"].includes(name)) found.push({ from: "attr", param: key, name, on: action.el.attrs["aria-label"] ?? action.el.nodeName });
  for (const [name, val] of Object.entries(action?.facts?.meta ?? {})) if (val === v) found.push({ from: "meta", name });
  for (const [name, val] of Object.entries(action?.facts?.cookies ?? {})) if (val === v) found.push({ from: "cookie", name });
  for (const f of action?.facts?.fields ?? []) if (!weak && f.value !== "" && f.value === v) found.push({ from: "field", param: key, name: f.name, label: f.label, options: f.options });
  for (const p of [...ctx.prior].reverse()) if (!weak && String(p.value) === v) found.push({ from: "response", op: p.op, path: p.path.replace(/\[\d+\]/g, "[]"), param: key });
  if (!found.length && UUID.test(v)) found.push({ from: "gen", kind: "uuid" });
  if (!found.length && /^\d{13}$/.test(v) && Math.abs(Number(v) - Date.now()) < 1e7) found.push({ from: "gen", kind: "now" });
  if (!found.length) found.push({ from: "const", param: key, value });
  const [primary, ...alt] = found;
  return alt.length ? { ...primary, alt: alt.map(({ from, path, op, name }) => ({ from, ...(op ? { op } : {}), ...(path ? { path } : {}), ...(name ? { name } : {}) })) } : primary;
}
function skeleton(v) {
  if (Array.isArray(v)) return v.length ? [skeleton(v[0])] : [];
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, skeleton(v[k])]));
  return v === null ? "null" : typeof v;
}
function opName(op) {
  const segs = op.path.split("/").filter((s) => s && !["api", "w", "rest.php", "v1"].includes(s));
  const verb = op.method === "GET" ? (Object.values(op.query).some((s) => s.from === "typed") ? "search" : "get") : op.method === "POST" ? (segs.length > 1 ? "add" : "submit") : op.method.toLowerCase();
  return [...segs, verb].join(".");
}
function buildOp(r, action, ctx) {
  const u = new URL(r.url);
  const op = { method: r.method, origin: u.origin, path: u.pathname, query: {}, headers: {}, body: null, label: action?.el?.attrs?.["aria-label"] ?? null, trigger: action ? action.step.kind : "load", params: {} };
  const add = (slot) => { if (slot.param && ["typed", "attr", "field", "const"].includes(slot.from)) op.params[slot.param] = slot; return slot; };
  const secretLike = (v) => typeof v === "string" && v.length >= 16 && /^[A-Za-z0-9+/=_-]+$/.test(v) && new Set(v).size > 10;
  for (const [k, v] of u.searchParams) op.query[k] = add(provenance(v, k, ctx, action));
  for (const [k, v] of Object.entries(r.headers)) {
    if (!/^x-/i.test(k)) continue;
    const slot = provenance(v, k, ctx, action);
    op.headers[k] = slot.from === "const" && secretLike(v) ? { from: "unknown-secret" } : slot.from === "const" ? { from: "const", value: v } : slot;
    if (op.headers[k].from === "unknown-secret") op.replayable = false;
  }
  if (r.postData) {
    try { op.body = Object.fromEntries(Object.entries(JSON.parse(r.postData)).map(([k, v]) => [k, add(provenance(v, k, ctx, action))])); }
    catch { op.bodyRaw = r.postData.slice(0, 120); }
  }
  if (r.body) { try { op.shape = skeleton(JSON.parse(r.body)); } catch {} }
  op.effect = ["GET", "HEAD"].includes(r.method) ? "read" : "write";
  op.consequential = op.effect === "write" && /checkout|order|pay|purchase|buy|send|delete|transfer/i.test(`${op.path} ${op.label ?? ""}`);
  op.name = opName(op);
  return op;
}
function opListing(origin, map) {
  const lines = [`site ${origin} · ${Object.keys(map.ops).length} ops (learned from the last run, verified 0 times)`];
  const autos = new Set();
  for (const [name, op] of Object.entries(map.ops)) {
    for (const slots of [op.query, op.headers, op.body ?? {}]) for (const [k, s] of Object.entries(slots)) if (["meta", "cookie", "gen"].includes(s.from)) autos.add(`${k}←${s.from}${s.name ? ` ${s.name}` : ` ${s.kind}`}`);
    const params = Object.entries(op.params).map(([k, s]) => {
      if (s.from === "const") return `${k}=${JSON.stringify(s.value)}`;
      if (s.from === "field" && s.options) return `${k}: ${s.options.join("|")}`;
      const resp = (s.alt ?? []).find((a) => a.from === "response");
      if (s.from === "attr" || resp) return `${k}: from ${resp ? `${resp.op} ${resp.path}` : `the ${s.name} of '${s.on}'`}`;
      return `${k}: text`;
    }).join(", ");
    lines.push(`  ${name}(${params})  ${op.method} ${op.path}  ${op.effect}${op.consequential ? ", consequential: asks the user" : ""}`);
  }
  if (autos.size) lines.push(`  filled in the page, never shown: ${[...autos].join(", ")}`);
  return lines.join("\n");
}
const short = (v) => { const s = JSON.stringify(v); return s.length > 70 ? `${s.slice(0, 69)}…` : s; };
function diffState(a, b, path = "") {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (a === undefined) return [`+ ${path} ${short(b)}`];
  if (b === undefined) return [`- ${path}`];
  if (Array.isArray(a) && Array.isArray(b)) {
    const key = (x) => (x && typeof x === "object" ? x.sku ?? x.id ?? x.key ?? x.name ?? JSON.stringify(x) : JSON.stringify(x));
    const ka = new Map(a.map((x) => [key(x), x])), kb = new Map(b.map((x) => [key(x), x]));
    const out = [];
    for (const [k, x] of kb) out.push(...(ka.has(k) ? diffState(ka.get(k), x, `${path}[${k}]`) : [`+ ${path}[${k}] ${short(x)}`]));
    for (const [k] of ka) if (!kb.has(k)) out.push(`- ${path}[${k}]`);
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object") return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => diffState(a[k], b[k], path ? `${path}.${k}` : k));
  return [`~ ${path} ${short(a)} → ${short(b)}`];
}
function resourceOf(name, op, map) {
  for (const [other, o] of Object.entries(map.ops)) if (o.effect === "read" && JSON.stringify(o.shape) === JSON.stringify(op.shape)) return other.split(".")[0];
  return name.split(".")[0];
}
function receipt(stepResults, map, state) {
  const lines = [];
  for (const r of stepResults) {
    if (r.blocked) { lines.push(`✋ ${r.op}: ${r.blocked}`); continue; }
    if (r.error) { lines.push(`✗ ${r.op}: ${r.error}`); continue; }
    const op = map.ops[r.op];
    const res = resourceOf(r.op, op, map);
    const before = state[res];
    state[res] = r.json;
    const args = Object.entries(r.params).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ");
    const delta = before === undefined ? [`${res} = ${short(r.json)}`] : diffState(before, r.json, res);
    lines.push(`${r.status < 300 && r.shapeOk ? "✓" : "✗"} ${r.op}(${args}) ${r.status} ${r.ms} ms${r.shapeOk ? "" : " · response shape changed"}`);
    for (const d of delta.slice(0, 8)) lines.push(`    ${d}`);
    if (delta.length > 8) lines.push(`    … ${delta.length - 8} more changes`);
  }
  return lines.join("\n");
}
async function hdRun(map, plan) {
  const skeleton = (v) => (Array.isArray(v) ? (v.length ? [skeleton(v[0])] : []) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, skeleton(v[k])])) : v === null ? "null" : typeof v);
  const fits = (want, got) => {
    if (Array.isArray(want)) return Array.isArray(got) && (!want.length || !got.length || fits(want[0], got[0]));
    if (want && typeof want === "object") return !!got && typeof got === "object" && !Array.isArray(got) && Object.keys(want).every((k) => k in got && fits(want[k], got[k]));
    return want === got;
  };
  const pick = (obj, path) => {
    let cur = obj;
    for (const part of path.match(/[^.[\]]+|\[[^\]]*\]/g) ?? []) {
      if (cur == null) return undefined;
      if (part.startsWith("[")) {
        const inner = part.slice(1, -1), eq = inner.indexOf("=");
        cur = eq > 0 ? cur.find((x) => String(x?.[inner.slice(0, eq)]) === inner.slice(eq + 1)) : cur[Number(inner)];
      } else cur = cur[part];
    }
    return cur;
  };
  const out = [];
  for (const step of plan) {
    const op = map.ops[step.op];
    if (!op) { out.push({ op: step.op, error: "unknown op" }); break; }
    if (location.origin !== op.origin) { out.push({ op: step.op, error: `op belongs to ${op.origin}` }); break; }
    if (op.consequential && step.confirm !== map.confirmToken) { out.push({ op: step.op, blocked: "consequential op: needs the user's yes first" }); break; }
    const params = {};
    for (const [k, v] of Object.entries(step.params ?? {})) {
      if (typeof v === "string" && /^\$\d+\./.test(v)) { const dot = v.indexOf("."); params[k] = pick(out[Number(v.slice(1, dot))]?.json, v.slice(dot + 1)); }
      else params[k] = v;
    }
    const fill = (slot) => {
      if (slot.from === "meta") return document.querySelector(`meta[name="${slot.name}"]`)?.content ?? "";
      if (slot.from === "cookie") return (document.cookie.split(/;\s*/).find((c) => c.startsWith(`${slot.name}=`)) ?? "").slice(slot.name.length + 1);
      if (slot.from === "gen") return slot.kind === "uuid" ? crypto.randomUUID() : String(Date.now());
      if (slot.param && params[slot.param] !== undefined) return params[slot.param];
      if (slot.from === "const") return slot.value;
      throw new Error(`missing parameter ${slot.param}`);
    };
    try {
      const url = new URL(op.path, location.origin);
      for (const [k, s] of Object.entries(op.query)) url.searchParams.set(k, fill(s));
      const headers = {};
      for (const [k, s] of Object.entries(op.headers)) headers[k] = fill(s);
      let body;
      if (op.body) { body = JSON.stringify(Object.fromEntries(Object.entries(op.body).map(([k, s]) => [k, fill(s)]))); headers["content-type"] = "application/json"; }
      const t0 = performance.now();
      const res = await fetch(url, { method: op.method, headers, body, credentials: "same-origin" });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      const shapeOk = !op.shape || fits(op.shape, skeleton(json));
      out.push({ op: step.op, params, status: res.status, ms: Math.round(performance.now() - t0), shapeOk, json, bytes: text.length });
      if (!res.ok || !shapeOk) break;
    } catch (e) { out.push({ op: step.op, error: String(e?.message ?? e) }); break; }
  }
  return out;
}
const runPlan = (page, contextId, map, plan) => evalIn(page, contextId, `(${hdRun.toString()})(${JSON.stringify(map)}, ${JSON.stringify(plan)})`);
const stat = () => ({ ...cdp.stats });
const delta = (a, b = cdp.stats) => ({ cmds: b.cmds - a.cmds, sentBytes: b.sent - a.sent, recvBytes: b.recv - a.recv, eventBytes: b.events - a.events });

try {
  phase = "learn";
  const A = await openPage(`${base}/`);
  await sleep(400);
  const loadReqs = A.rec.since(A.navAt).filter((r) => r.type === "Fetch" || r.type === "XHR");
  const wA = await world(A);
  const bgStart = performance.now();
  await sleep(1600);
  const bg = new Set(A.rec.since(bgStart).filter((r) => r.type !== "Ping").map(keyOf));
  const ctx = { typed: [], prior: [], lastSnap: null };
  const map = { origin: base, ops: {}, confirmToken: randomBytes(6).toString("hex") };
  const loadFacts = await evalIn(A, wA, FACTS);
  for (const r of loadReqs) {
    if (bg.has(keyOf(r))) continue;
    const b = await A.s("Network.getResponseBody", { requestId: r.id }).catch(() => null);
    r.body = b ? (b.base64Encoded ? Buffer.from(b.body, "base64").toString() : b.body) : null;
    const op = buildOp(r, { n: 0, step: { kind: "load" }, el: { attrs: {} }, facts: loadFacts }, ctx);
    op.trigger = "load";
    map.ops[op.name] ??= op;
    if (r.body) for (const l of leaves(JSON.parse(r.body))) ctx.prior.push({ op: op.name, ...l });
  }
  const o0 = stat();
  const first = compactTree((await A.s("Accessibility.getFullAXTree")).nodes);
  ctx.lastSnap = first;
  const firstObs = { tokens: tok(`Page:\n${first.text}`), axBytes: delta(o0).recvBytes };
  const steps = [
    { kind: "type", selector: '#search input[name="q"]', text: "boots", submit: true, say: "type 'boots' in the search box and press Enter" },
    { kind: "click", selector: 'button[data-sku="KEM-149"]', say: "click 'Add Kemi Snow Boots to cart'" },
    { kind: "click", selector: "#cart-button", say: "open the cart" },
    { kind: "type", selector: 'input[name="email"]', text: "tester@example.com", say: "type the email" },
    { kind: "click", selector: '#checkout button[type="submit"]', say: "click 'Place order'" },
  ];
  const actions = [];
  let n = 0;
  for (const step of steps) {
    n += 1;
    const facts = await evalIn(A, wA, FACTS);
    const el = await nodeFor(A, step.selector);
    const t0 = performance.now();
    const c0 = stat();
    if (step.kind === "click") await doClick(A, el); else await doType(A, el, step.text, step.submit);
    const actCmds = delta(c0).cmds;
    const settled = await settleNet(A, t0, bg);
    const actMs = Math.round(performance.now() - t0);
    const s0 = stat();
    const snap = compactTree((await A.s("Accessibility.getFullAXTree")).nodes);
    const axBytes = delta(s0).recvBytes;
    const diff = diffSnapshots(ctx.lastSnap, snap);
    const useDiff = tok(diff.text) < tok(snap.text) * 0.6;
    const observation = useDiff ? `Changed since your last view:\n${diff.text}` : `Page:\n${snap.text}`;
    ctx.lastSnap = snap;
    const action = { n, step, el, facts };
    if (step.kind === "type") ctx.typed.push({ n, text: step.text, label: el.attrs["aria-label"] ?? el.attrs.name });
    const reqs = A.rec.since(t0).filter((r) => r.at <= t0 + actMs);
    const r0 = stat();
    const seen = [];
    for (const r of reqs) {
      const cls = classify(r, bg);
      seen.push({ cls, method: r.method, path: new URL(r.url).pathname + new URL(r.url).search, type: r.type, gesture: r.gesture, initiator: r.initiator, stack: r.stack });
      if (cls !== "op") continue;
      if (r.hasPostData && !r.postData) r.postData = (await A.s("Network.getRequestPostData", { requestId: r.id }).catch(() => ({}))).postData ?? null;
      if (/json/.test(r.mime ?? "")) {
        const b = await A.s("Network.getResponseBody", { requestId: r.id }).catch(() => null);
        r.body = b ? (b.base64Encoded ? Buffer.from(b.body, "base64").toString() : b.body) : null;
      }
      const op = buildOp(r, action, ctx);
      if (!map.ops[op.name]) map.ops[op.name] = op;
      if (r.body) try { for (const l of leaves(JSON.parse(r.body))) ctx.prior.push({ op: op.name, ...l }); } catch {}
    }
    const recCmds = delta(r0).cmds;
    actions.push({ n, say: step.say, actCmds, settleMs: settled.ms, settleTimedOut: !!settled.timedOut, actMs, obsKind: useDiff ? "diff" : "snapshot", obsTokens: tok(observation), axBytes, recCmds, requests: seen, observation: observation.slice(0, 600) });
  }
  const learnOrders = orders.filter((o) => o.phase === "learn").map((o) => o.view);
  const listing = opListing(base.replace("http://", ""), map);
  results.learn = { firstObs, actions, ordersPlaced: learnOrders, backgroundKeys: [...bg], map, listing, listingTokens: tok(listing) };

  phase = "replay";
  const { browserContextId: ctxB } = await cdp.send("Target.createBrowserContext");
  const B = await openPage(`${base}/`, ctxB);
  await sleep(300);
  const stateSeed = {};
  for (const r of B.rec.since(B.navAt).filter((x) => x.type === "Fetch" && !bg.has(keyOf(x)))) {
    const b = await B.s("Network.getResponseBody", { requestId: r.id }).catch(() => null);
    if (b) stateSeed[new URL(r.url).pathname.split("/").pop()] = JSON.parse(b.base64Encoded ? Buffer.from(b.body, "base64").toString() : b.body);
  }
  const c1 = stat();
  let wB = await world(B);
  const plan1 = [{ op: "products.search", params: { q: "boots" } }, { op: "cart.items.add", params: { sku: "$0.items[name=Kemi Snow Boots].sku" } }];
  const t1 = performance.now();
  const res1 = await runPlan(B, wB, map, plan1);
  const plan1Ms = Math.round(performance.now() - t1);
  const plan1Cost = delta(c1);
  const receipt1 = receipt(res1, map, stateSeed);
  const badgeAfterReplay = await evalIn(B, wB, `document.getElementById("count").textContent`);
  await navigate(B, `${base}/`);
  await sleep(300);
  wB = await world(B);
  const badgeAfterReload = await evalIn(B, wB, `document.getElementById("count").textContent`);
  const plan2 = [{ op: "checkout.submit", params: { email: "tester@example.com", delivery: "standard" } }];
  const blocked = await runPlan(B, wB, map, plan2);
  const t2 = performance.now();
  const res2 = await runPlan(B, wB, map, plan2.map((s) => ({ ...s, confirm: map.confirmToken })));
  const plan2Ms = Math.round(performance.now() - t2);
  const receipt2 = receipt([...blocked, ...res2], map, stateSeed);
  const replayOrders = orders.filter((o) => o.phase === "replay").map((o) => o.view);
  const pick = (ph, path, method) => serverLog.filter((e) => e.phase === ph && e.path.startsWith(path) && e.method === method).map(({ origin, sfs, sfm, sfd, referer, sid, csrf, ua }) => ({ origin, sfs, sfm, sfd, referer, sid, csrf, ua }));
  results.replay = {
    plan1, plan1Ms, plan1Cost, receipt1, receipt1Tokens: tok(receipt1), badgeAfterReplay, badgeAfterReload, blocked, plan2Ms, receipt2, receipt2Tokens: tok(receipt2),
    ordersPlaced: replayOrders,
    headers: {
      cartAdd: { ui: pick("learn", "/api/cart/items", "POST"), replay: pick("replay", "/api/cart/items", "POST") },
      checkout: { ui: pick("learn", "/api/checkout", "POST"), replay: pick("replay", "/api/checkout", "POST") },
      search: { ui: pick("learn", "/api/products?q", "GET"), replay: pick("replay", "/api/products?q", "GET") },
    },
  };

  phase = "batch";
  const { browserContextId: ctxC } = await cdp.send("Target.createBrowserContext");
  const C = await openPage(`${base}/`, ctxC);
  await sleep(300);
  const c3 = stat();
  const t3 = performance.now();
  const wC = await world(C);
  const plan3 = [
    { op: "products.search", params: { q: "boots" } },
    { op: "cart.items.add", params: { sku: "$0.items[name=Kemi Snow Boots].sku" } },
    { op: "checkout.submit", params: { email: "tester@example.com", delivery: "standard" }, confirm: map.confirmToken },
  ];
  const res3 = await runPlan(C, wC, map, plan3);
  const plan3Ms = Math.round(performance.now() - t3);
  const plan3Cost = delta(c3);
  const receipt3 = receipt(res3, map, {});
  const res3Bytes = JSON.stringify(res3).length;
  results.batch = { plan3, plan3Ms, plan3Cost, receipt3, receipt3Tokens: tok(receipt3), resultBytes: res3Bytes, receiptBytes: receipt3.length, ordersPlaced: orders.filter((o) => o.phase === "batch").map((o) => o.view) };

  phase = "noise";
  results.gestureOnBackground = A.rec.since(0).filter((r) => classify(r, bg) === "background").reduce((acc, r) => { acc[r.gesture ? "withGesture" : "withoutGesture"] += 1; return acc; }, { withGesture: 0, withoutGesture: 0 });
  results.beacons = A.rec.since(0).filter((r) => r.type === "Ping").map((r) => ({ path: new URL(r.url).pathname, gesture: r.gesture }));

  if (WIKI_FLAG === "wiki") {
    phase = "wiki";
    try {
      const W = await openPage("https://en.wikipedia.org/wiki/Half_Dome");
      await sleep(800);
      const wbgStart = performance.now();
      await sleep(1500);
      const wbg = new Set(W.rec.since(wbgStart).filter((r) => r.type !== "Ping").map(keyOf));
      const s0 = stat();
      const full = compactTree((await W.s("Accessibility.getFullAXTree")).nodes);
      const axBytes = delta(s0).recvBytes;
      const el = await nodeFor(W, ['input[name="search"]', "#searchInput", 'input[type="search"]']);
      const t0 = performance.now();
      await doType(W, el, "El Capitan", false);
      const settled = await settleNet(W, t0, wbg, { quiet: 700, cap: 6000 });
      const reqs = W.rec.since(t0).map((r) => ({ r, cls: classify(r, wbg) }));
      const wctx = { typed: [{ n: 1, text: "El Capitan", label: el.attrs["aria-label"] ?? el.attrs.placeholder ?? "search" }], prior: [] };
      const wmap = { origin: "https://en.wikipedia.org", ops: {}, confirmToken: "none" };
      const seen = [];
      for (const { r, cls } of reqs) {
        const u = new URL(r.url);
        seen.push({ cls, method: r.method, host: u.host, path: u.pathname + (u.search.length > 80 ? `${u.search.slice(0, 80)}…` : u.search), type: r.type, gesture: r.gesture, initiator: r.initiator });
        if (cls !== "op" || u.origin !== "https://en.wikipedia.org") continue;
        const b = await W.s("Network.getResponseBody", { requestId: r.id }).catch(() => null);
        r.body = b ? (b.base64Encoded ? Buffer.from(b.body, "base64").toString() : b.body) : null;
        const facts = await evalIn(W, await world(W), FACTS).catch(() => ({ meta: {}, cookies: {}, fields: [] }));
        const op = buildOp(r, { n: 1, step: { kind: "type" }, el, facts }, wctx);
        op.responseBytes = r.body?.length ?? null;
        wmap.ops[op.name] ??= op;
      }
      const wW = await world(W);
      const name = Object.keys(wmap.ops).find((k) => Object.values(wmap.ops[k].params).some((p) => p.from === "typed"));
      let replay = null;
      if (name) {
        const param = Object.values(wmap.ops[name].params).find((p) => p.from === "typed").param;
        const c5 = stat();
        const t5 = performance.now();
        const res = await runPlan(W, wW, wmap, [{ op: name, params: { [param]: "Yosemite Falls" } }]);
        replay = { op: name, ms: Math.round(performance.now() - t5), cost: delta(c5), status: res[0]?.status, shapeOk: res[0]?.shapeOk, bytes: res[0]?.bytes, error: res[0]?.error, firstTitles: JSON.stringify(res[0]?.json ?? null).slice(0, 300) };
      }
      results.wiki = { snapshotTokens: tok(full.text), axBytes, typedInto: el.selector, settled, requests: seen, ops: wmap.ops, listing: opListing("en.wikipedia.org", wmap), replay };
    } catch (e) {
      results.wiki = { error: e.message };
    }
  }
} catch (e) {
  results.error = `${e.message}\n${e.stack}`;
}
const L = results.learn, R = results.replay, Bt = results.batch;
if (L) {
  console.log("== learn (DOM path)");
  console.log(`first look: ${L.firstObs.tokens} tokens (${L.firstObs.axBytes} B of AX JSON)`);
  for (const a of L.actions) console.log(`  ${a.n}. ${a.say}: ${a.actCmds} input cmds, settle ${a.settleMs} ms${a.settleTimedOut ? " (cap)" : ""}, obs ${a.obsKind} ${a.obsTokens} tok (${a.axBytes} B AX), record cmds ${a.recCmds}; requests: ${a.requests.map((r) => `${r.cls}:${r.method} ${r.path} [${r.type}${r.gesture ? ", gesture" : ""}]`).join("; ")}`);
  console.log(`orders: ${JSON.stringify(L.ordersPlaced)}`);
  console.log(`background: ${L.backgroundKeys.join(", ")}`);
  console.log(`\n${L.listing}\n(${L.listingTokens} tokens)`);
  for (const [name, op] of Object.entries(L.map.ops)) console.log(`  ${name}: query ${JSON.stringify(op.query)} headers ${JSON.stringify(op.headers)} body ${JSON.stringify(op.body)}`);
}
if (R) {
  console.log("\n== replay (network path, new browser context)");
  console.log(`plan1 ${R.plan1Ms} ms, ${JSON.stringify(R.plan1Cost)}\n${R.receipt1}\n(${R.receipt1Tokens} tokens)`);
  console.log(`badge after replay: ${R.badgeAfterReplay}; after reload: ${R.badgeAfterReload}`);
  console.log(`plan2 ${R.plan2Ms} ms\n${R.receipt2}\n(${R.receipt2Tokens} tokens)`);
  console.log(`orders: ${JSON.stringify(R.ordersPlaced)}`);
  console.log(`headers: ${JSON.stringify(R.headers, null, 0)}`);
}
if (Bt) console.log(`\n== batch (one call)\n${Bt.plan3Ms} ms, ${JSON.stringify(Bt.plan3Cost)}, result ${Bt.resultBytes} B vs receipt ${Bt.receiptBytes} B\n${Bt.receipt3}\n(${Bt.receipt3Tokens} tokens) orders: ${JSON.stringify(Bt.ordersPlaced)}`);
console.log(`\nbackground polls: ${JSON.stringify(results.gestureOnBackground)} · beacons: ${JSON.stringify(results.beacons)}`);
if (results.wiki) console.log(`\n== wiki\n${JSON.stringify(results.wiki, null, 1).slice(0, 4000)}`);
if (results.error) console.log(`ERROR ${results.error}`);
finish(results.error ? 1 : 0);
