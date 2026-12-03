import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [CHROME, OUT, REAL_URL] = process.argv.slice(2);
const deadline = setTimeout(() => { console.error("probe deadline hit"); finish(2); }, 280000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const results = {};

const MUT = `<!doctype html><html><head><title>mut</title></head><body><main><h1>Mutations</h1>
<button id=b>Buy</button><button id=later>Later</button><div id=list></div>
</main><script>
document.getElementById('b').addEventListener('click', () => { fetch('/api?now=' + Date.now()); });
function scheduleFetch() { setTimeout(function fetchLater() { fetch('/api?later=' + Date.now()); }, 10); }
document.getElementById('later').addEventListener('click', function onLaterClick() { scheduleFetch(); });
</script></body></html>`;

const server = createServer((req, res) => {
  if (req.url.startsWith("/mut")) { res.writeHead(200, { "content-type": "text/html" }); res.end(MUT); return; }
  if (req.url.startsWith("/api")) { setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); }, 50); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const profile = mkdtempSync(join(OUT, "profile-"));
const chrome = spawn(CHROME, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1280,800", "about:blank"], { stdio: "ignore" });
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
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout ${method} after ${timeout} ms`)); }, timeout);
      this.pending.set(id, (msg, size) => { clearTimeout(t); if (msg.error) reject(new Error(`${method}: ${JSON.stringify(msg.error)}`)); else resolve({ result: msg.result, size, ms: performance.now() - started }); });
    });
  }
  waitFor(pred, ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.listeners.delete(l); resolve(null); }, ms);
      const l = (e) => { if (pred(e)) { clearTimeout(t); this.listeners.delete(l); resolve(e); } };
      this.listeners.add(l);
    });
  }
}
const cdp = new CDP(`ws://127.0.0.1:${port}${wsPath}`);
await cdp.open();

async function newPage(url, extra = {}) {
  const { result: { targetId } } = await cdp.send("Target.createTarget", { url: "about:blank", ...extra });
  const { result: { sessionId } } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p, t) => cdp.send(m, p, sessionId, t);
  await s("Page.enable"); await s("Runtime.enable");
  if (url) {
    const loaded = cdp.waitFor((e) => e.sessionId === sessionId && e.method === "Page.loadEventFired", 25000);
    await s("Page.navigate", { url });
    await loaded; await sleep(1500);
  }
  return { s, sessionId, targetId };
}
const evalv = async (s, expression) => (await s("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.result.value;
const since = (mark, sessionId, method) => cdp.events.slice(mark).filter((e) => e.sessionId === sessionId && e.method === method);
const center = (q) => ({ x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 });

try {
  const p = await newPage(`${base}/mut`);
  const r = {};
  await p.s("Accessibility.enable");
  const root = await p.s("Accessibility.getRootAXNode", {});
  const queue = [root.result.node.nodeId];
  while (queue.length) { const c = await p.s("Accessibility.getChildAXNodes", { id: queue.shift() }); for (const n of c.result.nodes) queue.push(n.nodeId); }
  await sleep(600);
  let mark = cdp.events.length; const t1 = performance.now();
  await evalv(p.s, "(async () => { for (let i = 0; i < 20; i++) { document.getElementById('b').textContent = 'n' + i; await new Promise(r => setTimeout(r, 5)); } return 1; })()");
  await sleep(1500);
  const burst = since(mark, p.sessionId, "Accessibility.nodesUpdated");
  r.burst = burst.map((e) => ({ atMs: Math.round(e.at - t1), nodes: e.params.nodes.length, roles: e.params.nodes.map((n) => n.role?.value).join(","), names: e.params.nodes.map((n) => n.name?.value).join(",") }));
  results.axBurstDetail = r;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.axBurstDetail = { error: e.message }; }

try {
  const p = await newPage(`${base}/mut`);
  await p.s("DOM.enable"); await p.s("Accessibility.enable");
  const doc = (await p.s("DOM.getDocument", { depth: 0 })).result.root;
  const b = (await p.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#b" })).result.nodeId;
  await p.s("Accessibility.getPartialAXTree", { nodeId: b, fetchRelatives: true });
  const mark = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').textContent = 'Changed'; 1");
  await sleep(1200);
  results.nodesUpdatedAfterGetPartialAXTree = since(mark, p.sessionId, "Accessibility.nodesUpdated").length;
  const anc = await p.s("Accessibility.getAXNodeAndAncestors", { nodeId: b });
  const mark2 = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').textContent = 'Changed again'; 1");
  await sleep(1200);
  results.nodesUpdatedAfterGetAXNodeAndAncestors = { events: since(mark2, p.sessionId, "Accessibility.nodesUpdated").length, ancestorsReturned: anc.result.nodes.length };
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.nodesUpdatedAfterGetPartialAXTree = { error: e.message }; }

try {
  const r = {};
  const p = await newPage(`${base}/mut`);
  await p.s("Network.enable");
  let mark = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').click(); 1");
  await sleep(400);
  r.freshPageScriptClick = { hasUserGesture: since(mark, p.sessionId, "Network.requestWillBeSent").find((e) => e.params.request.url.includes("/api?now"))?.params.hasUserGesture ?? null };
  mark = cdp.events.length;
  await evalv(p.s, "document.getElementById('b').click(); 1");
  await p.s("Runtime.evaluate", { expression: "document.getElementById('b').click(); 1", userGesture: true });
  await sleep(400);
  r.runtimeEvaluateUserGestureTrue = { hasUserGesture: since(mark, p.sessionId, "Network.requestWillBeSent").filter((e) => e.params.request.url.includes("/api?now")).map((e) => e.params.hasUserGesture) };
  await p.s("Debugger.enable"); await p.s("Debugger.setAsyncCallStackDepth", { maxDepth: 32 });
  await p.s("DOM.enable");
  const doc = (await p.s("DOM.getDocument", { depth: 0 })).result.root;
  const later = (await p.s("DOM.querySelector", { nodeId: doc.nodeId, selector: "#later" })).result.nodeId;
  const { x, y } = center((await p.s("DOM.getBoxModel", { nodeId: later })).result.model.content);
  mark = cdp.events.length;
  await p.s("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await p.s("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(500);
  const req = since(mark, p.sessionId, "Network.requestWillBeSent").find((e) => e.params.request.url.includes("/api?later"));
  const chain = []; let cur = req?.params.initiator.stack;
  while (cur) { chain.push({ description: cur.description ?? "(sync)", functions: cur.callFrames.map((f) => f.functionName || "(anonymous)") }); cur = cur.parent; }
  r.asyncChain = chain;
  r.asyncChainHasUserGesture = req?.params.hasUserGesture ?? null;
  results.attribution = r;
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
} catch (e) { results.attribution = { error: e.message }; }

try {
  const fg = await newPage(`${base}/mut`);
  const bg = await newPage(`${base}/mut`, { background: true });
  const tick = "new Promise(r => { let n = 0; const id = setInterval(() => n++, 4); setTimeout(() => { clearInterval(id); r(n); }, 1000); })";
  const raf = "new Promise(r => { let n = 0; const loop = () => { n++; requestAnimationFrame(loop); }; requestAnimationFrame(loop); setTimeout(() => r(n), 1000); })";
  const r = { before: { fgTicks: await evalv(fg.s, tick), bgTicks: await evalv(bg.s, tick), bgRaf: await evalv(bg.s, raf), bgVisibility: await evalv(bg.s, "document.visibilityState") } };
  await bg.s("Emulation.setFocusEmulationEnabled", { enabled: true });
  await sleep(200);
  r.afterFocusEmulation = { bgTicks: await evalv(bg.s, tick), bgRaf: await evalv(bg.s, raf), bgVisibility: await evalv(bg.s, "document.visibilityState") };
  results.backgroundThrottling = r;
  await cdp.send("Target.closeTarget", { targetId: fg.targetId });
  await cdp.send("Target.closeTarget", { targetId: bg.targetId });
} catch (e) { results.backgroundThrottling = { error: e.message }; }

if (REAL_URL) {
  try {
    const p = await newPage(REAL_URL);
    const r = { visibility: await evalv(p.s, "document.visibilityState") };
    await p.s("Accessibility.enable");
    const doc = (await p.s("DOM.getDocument", { depth: 0 })).result.root;
    const runs = [];
    for (let i = 0; i < 5; i++) {
      try { const q = await p.s("Accessibility.queryAXTree", { backendNodeId: doc.backendNodeId, role: "link" }, 20000); runs.push({ ms: Math.round(q.ms), matches: q.result.nodes.length, bytes: q.size }); }
      catch (e) { runs.push({ error: e.message }); }
    }
    r.queryAXTreeLinks = runs;
    const nm = [];
    for (let i = 0; i < 3; i++) {
      try { const q = await p.s("Accessibility.queryAXTree", { backendNodeId: doc.backendNodeId, accessibleName: "Search Wikipedia" }, 20000); nm.push({ ms: Math.round(q.ms), matches: q.result.nodes.length }); }
      catch (e) { nm.push({ error: e.message }); }
    }
    r.queryAXTreeByName = nm;
    const moves = [];
    for (let i = 0; i < 10; i++) moves.push((await p.s("Input.dispatchMouseEvent", { type: "mouseMoved", x: 400 + i, y: 300 })).ms);
    r.mouseMovedMedianMs = +median(moves).toFixed(2);
    results.realPage = r;
    await cdp.send("Target.closeTarget", { targetId: p.targetId });
  } catch (e) { results.realPage = { error: e.message }; }
}

finish(0);

function finish(code) {
  writeFileSync(join(OUT, "probe2-results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  clearTimeout(deadline);
  try { chrome.kill("SIGTERM"); } catch {}
  server.close();
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 500);
}
