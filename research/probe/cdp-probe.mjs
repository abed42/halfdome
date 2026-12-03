import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const [CHROME, SHOP, OUT, REAL_URL] = process.argv.slice(2);
const deadline = setTimeout(() => { console.error("probe deadline hit"); process.exit(2); }, 280000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const results = {};

const MUT = `<!doctype html><html><head><title>mut</title></head><body><main><h1>Mutations</h1>
<button id=b>Buy</button><button id=later>Later</button>
<div id=list></div><label>Email <input id=t></label>
<div id=fake style="cursor:pointer">Fake button</div></main>
<script>
window.log = { keydown: 0, input: 0, beforeinput: 0, trusted: [] };
const b = document.getElementById('b');
b.addEventListener('click', (e) => { window.log.trusted.push(e.isTrusted); fetch('/api?now=' + Date.now()); });
document.getElementById('later').addEventListener('click', () => { setTimeout(() => fetch('/api?later=' + Date.now()), 10); });
document.getElementById('fake').addEventListener('click', () => { window.fakeClicks = (window.fakeClicks || 0) + 1; });
const t = document.getElementById('t');
t.addEventListener('keydown', () => window.log.keydown++);
t.addEventListener('input', () => window.log.input++);
t.addEventListener('beforeinput', () => window.log.beforeinput++);
</script></body></html>`;

const server = createServer((req, res) => {
  if (req.url.startsWith("/shop")) { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); return; }
  if (req.url.startsWith("/mut")) { res.writeHead(200, { "content-type": "text/html" }); res.end(MUT); return; }
  if (req.url.startsWith("/api")) { setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); }, 50); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = mkdtempSync(join(OUT, "profile-"));
const chrome = spawn(CHROME, [
  "--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run",
  "--no-default-browser-check", "--disable-extensions", "--window-size=1280,800", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
chrome.stderr.on("data", (d) => { stderr += d; });
const portFile = join(profile, "DevToolsActivePort");
for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(50);
const [port, wsPath] = readFileSync(portFile, "utf8").trim().split("\n");

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.events = []; this.listeners = new Set(); }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const text = ev.data; const msg = JSON.parse(text);
      if (msg.id && this.pending.has(msg.id)) { const p = this.pending.get(msg.id); this.pending.delete(msg.id); p(msg, text.length); }
      else { const e = { ...msg, size: text.length, at: performance.now() }; this.events.push(e); for (const l of this.listeners) l(e); }
    };
  }
  send(method, params = {}, sessionId, timeout = 30000) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeout);
      this.pending.set(id, (msg, size) => { clearTimeout(t); if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`)); else resolve({ result: msg.result, size, ms: performance.now() - started }); });
    });
  }
  waitFor(pred, ms) {
    return new Promise((resolve) => {
      const hit = this.events.find(pred); if (hit) { resolve(hit); return; }
      const t = setTimeout(() => { this.listeners.delete(l); resolve(null); }, ms);
      const l = (e) => { if (pred(e)) { clearTimeout(t); this.listeners.delete(l); resolve(e); } };
      this.listeners.add(l);
    });
  }
}

const cdp = new CDP(`ws://127.0.0.1:${port}${wsPath}`);
await cdp.open();
results.version = (await cdp.send("Browser.getVersion")).result;

async function newPage(url, extra = {}) {
  const { result: { targetId } } = await cdp.send("Target.createTarget", { url: "about:blank", ...extra });
  const { result: { sessionId } } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p, t) => cdp.send(m, p, sessionId, t);
  await s("Page.enable"); await s("Runtime.enable"); await s("Performance.enable");
  if (url) await navigate(s, sessionId, url);
  return { s, sessionId, targetId };
}
async function navigate(s, sessionId, url) {
  const mark = cdp.events.length;
  await s("Page.navigate", { url });
  await cdp.waitFor((e) => cdp.events.indexOf(e) >= mark && e.sessionId === sessionId && e.method === "Page.loadEventFired", 20000);
  await sleep(1500);
}
const evalv = async (s, expression) => (await s("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.result.value;
async function taskMs(s) {
  const { result } = await s("Performance.getMetrics");
  const m = Object.fromEntries(result.metrics.map((x) => [x.name, x.value]));
  return { task: m.TaskDuration * 1000, layout: m.LayoutDuration * 1000, style: m.RecalcStyleDuration * 1000, script: m.ScriptDuration * 1000 };
}
async function measure(s, label, method, params, runs = 5) {
  const rows = [];
  for (let i = 0; i < runs; i++) {
    const before = await taskMs(s);
    const r = await s(method, params, 60000);
    const after = await taskMs(s);
    rows.push({ ms: r.ms, bytes: r.size, rendererTaskMs: after.task - before.task, layoutMs: after.layout - before.layout, styleMs: after.style - before.style, result: r.result });
  }
  const first = rows[0];
  return { label, runs, firstMs: Math.round(first.ms), medianMs: Math.round(median(rows.map((r) => r.ms))), bytes: median(rows.map((r) => r.bytes)), approxTokens: Math.round(median(rows.map((r) => r.bytes)) / 4), firstRendererTaskMs: Math.round(first.rendererTaskMs), medianRendererTaskMs: Math.round(median(rows.map((r) => r.rendererTaskMs))), medianLayoutMs: +median(rows.map((r) => r.layoutMs)).toFixed(1), last: rows.at(-1).result };
}

{
  const p = await newPage(`${base}/mut`);
  const rt = [];
  for (let i = 0; i < 50; i++) rt.push((await p.s("Runtime.evaluate", { expression: "1", returnByValue: true })).ms);
  results.roundTripRuntimeEvaluateMedianMs = +median(rt).toFixed(2);
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
}

async function staticCosts(name, url) {
  const p = await newPage(url);
  await p.s("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const out = { url };
  const domCount = await evalv(p.s, "document.getElementsByTagName('*').length");
  out.domElements = domCount;
  await p.s("Accessibility.enable");
  const ax = await measure(p.s, "Accessibility.getFullAXTree", "Accessibility.getFullAXTree", {});
  const nodes = ax.last.nodes;
  const sourcesBytes = nodes.reduce((n, x) => n + (x.name?.sources ? JSON.stringify(x.name.sources).length : 0), 0);
  const actionable = new Set(["link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "menuitem", "tab", "switch", "slider", "spinbutton", "option", "listbox", "treeitem"]);
  ax.axNodes = nodes.length; ax.ignoredNodes = nodes.filter((x) => x.ignored).length;
  ax.actionableNodes = nodes.filter((x) => !x.ignored && actionable.has(x.role?.value)).length;
  ax.nameSourcesBytes = sourcesBytes; delete ax.last; out.getFullAXTree = ax;
  const doc = (await p.s("DOM.getDocument", { depth: 0 })).result.root;
  const q = await measure(p.s, "Accessibility.queryAXTree role=button", "Accessibility.queryAXTree", { backendNodeId: doc.backendNodeId, role: "button" });
  q.matches = q.last.nodes.length; delete q.last; out.queryAXTreeButtons = q;
  const snapMin = await measure(p.s, "DOMSnapshot.captureSnapshot minimal", "DOMSnapshot.captureSnapshot", { computedStyles: [] });
  const docs = snapMin.last.documents;
  snapMin.snapshotNodes = docs.reduce((n, d) => n + (d.nodes.parentIndex?.length ?? 0), 0);
  snapMin.layoutNodes = docs.reduce((n, d) => n + d.layout.nodeIndex.length, 0);
  snapMin.isClickable = docs.reduce((n, d) => n + (d.nodes.isClickable?.index?.length ?? 0), 0);
  delete snapMin.last; out.captureSnapshotMinimal = snapMin;
  const snapFull = await measure(p.s, "DOMSnapshot.captureSnapshot paintOrder+rects+2 styles", "DOMSnapshot.captureSnapshot", { computedStyles: ["display", "visibility"], includePaintOrder: true, includeDOMRects: true });
  delete snapFull.last; out.captureSnapshotPaintRects = snapFull;
  const gd = await measure(p.s, "DOM.getDocument depth=-1 pierce", "DOM.getDocument", { depth: -1, pierce: true });
  delete gd.last; out.getDocumentFull = gd;
  const png = await measure(p.s, "Page.captureScreenshot png 1280x800@1x", "Page.captureScreenshot", { format: "png" }, 3);
  delete png.last; out.screenshotPng = png;
  const jpg = await measure(p.s, "Page.captureScreenshot jpeg q70 1280x800@1x", "Page.captureScreenshot", { format: "jpeg", quality: 70 }, 3);
  delete jpg.last; out.screenshotJpeg = jpg;
  results[name] = out;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
}
try { await staticCosts("shop", `${base}/shop`); } catch (e) { results.shop = { error: e.message }; }
if (REAL_URL) { try { await staticCosts("real", REAL_URL); } catch (e) { results.real = { error: e.message }; } }

try {
  const p = await newPage(`${base}/mut`);
  const r = {};
  await p.s("Accessibility.enable");
  await p.s("Accessibility.getFullAXTree", {});
  let mark = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').textContent = 'Buy now'; 1");
  await sleep(1500);
  r.nodesUpdatedAfterGetFullAXTree = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Accessibility.nodesUpdated").length;
  await p.s("Accessibility.disable"); await p.s("Accessibility.enable");
  const walkStart = performance.now(); let calls = 0; let bytes = 0;
  const root = await p.s("Accessibility.getRootAXNode", {}); calls++; bytes += root.size;
  const queue = [root.result.node.nodeId];
  while (queue.length) { const id = queue.shift(); const c = await p.s("Accessibility.getChildAXNodes", { id }); calls++; bytes += c.size; for (const n of c.result.nodes) queue.push(n.nodeId); }
  r.lazyWalk = { calls, bytes, ms: Math.round(performance.now() - walkStart) };
  mark = cdp.events.length; const t0 = performance.now();
  await evalv(p.s, "document.getElementById('b').textContent = 'Buy later'; 1");
  await sleep(1500);
  const upd = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Accessibility.nodesUpdated");
  r.afterLazyWalk = { events: upd.length, nodesPerEvent: upd.map((e) => e.params.nodes.length), bytes: upd.map((e) => e.size), firstEventLatencyMs: upd[0] ? Math.round(upd[0].at - t0) : null, roles: upd.flatMap((e) => e.params.nodes.map((n) => n.role?.value)) };
  mark = cdp.events.length; const t1 = performance.now();
  await evalv(p.s, "(async () => { for (let i = 0; i < 20; i++) { document.getElementById('b').textContent = 'n' + i; await new Promise(r => setTimeout(r, 5)); } return 1; })()");
  await sleep(1500);
  const burst = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Accessibility.nodesUpdated");
  r.burst20MutationsOver100ms = { events: burst.length, offsetsMs: burst.map((e) => Math.round(e.at - t1)) };
  mark = cdp.events.length; const t2 = performance.now();
  await evalv(p.s, "const d = document.createElement('button'); d.textContent = 'New'; document.getElementById('list').appendChild(d); 1");
  await sleep(1500);
  const ins = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Accessibility.nodesUpdated");
  r.insertNewButton = { events: ins.length, roles: ins.flatMap((e) => e.params.nodes.map((n) => n.role?.value)), firstEventLatencyMs: ins[0] ? Math.round(ins[0].at - t2) : null };
  mark = cdp.events.length;
  await navigate(p.s, p.sessionId, `${base}/mut?again`);
  r.loadCompleteOnNavigation = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Accessibility.loadComplete").length;
  results.axIncremental = r;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.axIncremental = { ...(results.axIncremental ?? {}), error: e.message }; }

try {
  const p = await newPage(`${base}/mut`);
  const r = {};
  await p.s("DOM.enable");
  let mark = cdp.events.length;
  const mutate = "(() => { const li = document.createElement('p'); li.textContent = 'row'; document.getElementById('list').appendChild(li); document.getElementById('b').setAttribute('data-x', String(Math.random())); document.querySelector('h1').firstChild.data = 'Changed ' + Math.random(); return 1; })()";
  await evalv(p.s, mutate); await sleep(500);
  r.domEventsWithoutGetDocument = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method?.startsWith("DOM.")).map((e) => e.method);
  const gd = await p.s("DOM.getDocument", { depth: -1, pierce: true });
  r.getDocumentBytes = gd.size;
  mark = cdp.events.length;
  await evalv(p.s, mutate); await sleep(500);
  const evs = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method?.startsWith("DOM."));
  r.domEventsAfterGetDocument = evs.map((e) => `${e.method}(${e.size}B)`);
  results.domMutationEvents = r;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.domMutationEvents = { ...(results.domMutationEvents ?? {}), error: e.message }; }

try {
  const p = await newPage(`${base}/mut`);
  const r = {};
  await p.s("Network.enable");
  await p.s("DOM.enable");
  const doc = (await p.s("DOM.getDocument", { depth: 0 })).result.root;
  const bq = (await p.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#b" })).result.nodeId;
  const box = []; let model;
  for (let i = 0; i < 10; i++) { const x = await p.s("DOM.getBoxModel", { nodeId: bq }); box.push(x.ms); model = x.result.model; }
  r.getBoxModelMedianMs = +median(box).toFixed(2);
  const q = model.content; const x = (q[0] + q[2] + q[4] + q[6]) / 4, y = (q[1] + q[3] + q[5] + q[7]) / 4;
  const press = [], release = [];
  for (let i = 0; i < 10; i++) {
    press.push((await p.s("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })).ms);
    release.push((await p.s("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })).ms);
  }
  r.dispatchMousePressedMedianMs = +median(press).toFixed(2);
  r.dispatchMouseReleasedMedianMs = +median(release).toFixed(2);
  await sleep(300);
  const reqs = cdp.events.filter((e) => e.sessionId === p.sessionId && e.method === "Network.requestWillBeSent" && e.params.request.url.includes("/api?now"));
  r.cdpClick = { trustedFlags: (await evalv(p.s, "JSON.stringify(window.log.trusted.slice(0,3))")), requests: reqs.length, initiatorType: reqs[0]?.params.initiator.type, initiatorHasStack: !!reqs[0]?.params.initiator.stack, initiatorTopFrame: reqs[0]?.params.initiator.stack?.callFrames?.[0]?.functionName ?? null, hasUserGesture: reqs[0]?.params.hasUserGesture ?? null };
  let mark = cdp.events.length;
  await evalv(p.s, "window.log.trusted = []; document.getElementById('b').click(); 1");
  await sleep(300);
  const req2 = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Network.requestWillBeSent" && e.params.request.url.includes("/api?now"));
  r.scriptClick = { trustedFlags: await evalv(p.s, "JSON.stringify(window.log.trusted)"), hasUserGesture: req2[0]?.params.hasUserGesture ?? null };
  await p.s("Debugger.enable"); await p.s("Debugger.setAsyncCallStackDepth", { maxDepth: 32 });
  const lq = (await p.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#later" })).result.nodeId;
  const lm = (await p.s("DOM.getBoxModel", { nodeId: lq })).result.model.content;
  const lx = (lm[0] + lm[2] + lm[4] + lm[6]) / 4, ly = (lm[1] + lm[3] + lm[5] + lm[7]) / 4;
  mark = cdp.events.length;
  await p.s("Input.dispatchMouseEvent", { type: "mousePressed", x: lx, y: ly, button: "left", clickCount: 1 });
  await p.s("Input.dispatchMouseEvent", { type: "mouseReleased", x: lx, y: ly, button: "left", clickCount: 1 });
  await sleep(400);
  const req3 = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Network.requestWillBeSent" && e.params.request.url.includes("/api?later"));
  const st = req3[0]?.params.initiator.stack;
  const chain = []; let cur = st; while (cur) { chain.push(cur.description ?? "(sync)"); cur = cur.parent; }
  r.timeoutFetchWithAsyncStacks = { requests: req3.length, stackChain: chain, hasUserGesture: req3[0]?.params.hasUserGesture ?? null };
  await p.s("Debugger.disable");
  const tq = (await p.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#t" })).result.nodeId;
  await p.s("DOM.focus", { nodeId: tq });
  await evalv(p.s, "window.log.keydown = 0; window.log.input = 0; window.log.beforeinput = 0; 1");
  const ins = [];
  for (let i = 0; i < 10; i++) ins.push((await p.s("Input.insertText", { text: "hello" })).ms);
  r.insertTextMedianMs = +median(ins).toFixed(2);
  r.insertTextEvents = await evalv(p.s, "JSON.stringify({keydown: window.log.keydown, beforeinput: window.log.beforeinput, input: window.log.input})");
  await evalv(p.s, "window.log.keydown = 0; window.log.input = 0; 1");
  const keys = [];
  for (let i = 0; i < 10; i++) {
    const a = await p.s("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a", windowsVirtualKeyCode: 65 });
    const b = await p.s("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
    keys.push(a.ms + b.ms);
  }
  r.dispatchKeyDownUpPairMedianMs = +median(keys).toFixed(2);
  r.keyEvents = await evalv(p.s, "JSON.stringify({keydown: window.log.keydown, input: window.log.input})");
  results.inputAndNetwork = r;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.inputAndNetwork = { ...(results.inputAndNetwork ?? {}), error: e.message }; }

try {
  const p = await newPage(null);
  await p.s("Page.setLifecycleEventsEnabled", { enabled: true });
  await p.s("Network.enable");
  let mark = cdp.events.length; const t0 = performance.now();
  await navigate(p.s, p.sessionId, `${base}/mut`);
  await sleep(1200);
  const life = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Page.lifecycleEvent").map((e) => `${e.params.name}@${Math.round(e.at - t0)}`);
  mark = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').click(); 1");
  await sleep(1500);
  const after = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId && e.method === "Page.lifecycleEvent").map((e) => e.params.name);
  await p.s("Runtime.addBinding", { name: "__agentPing" });
  const lat = [];
  for (let i = 0; i < 20; i++) {
    const m = cdp.events.length; const s0 = performance.now();
    await p.s("Runtime.evaluate", { expression: "setTimeout(() => __agentPing('x'), 0); 1" });
    const hit = await cdp.waitFor((e) => cdp.events.indexOf(e) >= m && e.method === "Runtime.bindingCalled", 2000);
    if (hit) lat.push(hit.at - s0);
  }
  results.lifecycleAndBinding = { lifecycleOnNavigation: life, lifecycleAfterClickThatFetches: after, bindingEvalPlusEventMedianMs: +median(lat).toFixed(2) };
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.lifecycleAndBinding = { ...(results.lifecycleAndBinding ?? {}), error: e.message }; }

try {
  const fg = await newPage(`${base}/mut`);
  const bg = await newPage(`${base}/mut`, { background: true });
  const tick = "new Promise(r => { let n = 0; const id = setInterval(() => n++, 4); setTimeout(() => { clearInterval(id); r(n); }, 1000); })";
  const r = {};
  r.visibility = { first: await evalv(fg.s, "document.visibilityState"), backgroundTarget: await evalv(bg.s, "document.visibilityState") };
  r.intervalTicksIn1s = { first: await evalv(fg.s, tick), backgroundTarget: await evalv(bg.s, tick) };
  r.hasFocusBefore = { first: await evalv(fg.s, "document.hasFocus()"), backgroundTarget: await evalv(bg.s, "document.hasFocus()") };
  await bg.s("Emulation.setFocusEmulationEnabled", { enabled: true });
  r.backgroundAfterFocusEmulation = { visibility: await evalv(bg.s, "document.visibilityState"), hasFocus: await evalv(bg.s, "document.hasFocus()") };
  results.headlessVisibility = r;
} catch (e) { results.headlessVisibility = { error: e.message }; }

writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
clearTimeout(deadline);
chrome.kill("SIGTERM");
server.close();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
