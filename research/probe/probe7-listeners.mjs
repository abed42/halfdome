import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [CHROME, OUT, ...REALS] = process.argv.slice(2);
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


for (const url of REALS) {
  const row = { url };
  try {
    const p = await newPage(url);
    await p.s("DOM.enable");
    const runs = [];
    let last;
    for (let i = 0; i < 3; i++) {
      const obj = (await p.s("Runtime.evaluate", { expression: "document", objectGroup: "probe" })).result.result.objectId;
      const r = await p.s("DOMDebugger.getEventListeners", { objectId: obj, depth: -1, pierce: true }, 60000);
      runs.push({ ms: r.ms, bytes: r.size });
      last = r.result.listeners;
      await p.s("Runtime.releaseObjectGroup", { objectGroup: "probe" });
    }
    const types = {};
    for (const l of last) types[l.type] = (types[l.type] ?? 0) + 1;
    const nodes = new Set(last.map((l) => l.backendNodeId).filter(Boolean));
    const clickNodes = new Set(last.filter((l) => ["click", "mousedown", "mouseup", "pointerdown", "pointerup"].includes(l.type)).map((l) => l.backendNodeId).filter(Boolean));
    const snap = (await p.s("DOMSnapshot.captureSnapshot", { computedStyles: [] })).result;
    row.getEventListeners = { firstMs: Math.round(runs[0].ms), medianMs: Math.round(median(runs.map((x) => x.ms))), bytes: runs.at(-1).bytes, listeners: last.length, nodesWithListeners: nodes.size, nodesWithClickLikeListeners: clickNodes.size, topTypes: Object.entries(types).sort((a, b) => b[1] - a[1]).slice(0, 8) };
    row.domSnapshotIsClickable = snap.documents.reduce((n, d) => n + (d.nodes.isClickable?.index?.length ?? 0), 0);
    await cdp.send("Target.closeTarget", { targetId: p.targetId });
  } catch (e) { row.error = e.message; }
  results[url] = row;
}
finish(0);

function finish(code) {
  writeFileSync(join(OUT, "probe7-results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  clearTimeout(deadline);
  try { chrome.kill("SIGTERM"); } catch {}
  server.close();
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 500);
}
