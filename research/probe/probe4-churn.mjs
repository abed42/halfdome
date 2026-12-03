import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [CHROME, OUT, REAL_URL] = process.argv.slice(2);
const deadline = setTimeout(() => { console.error("probe deadline hit"); finish(2); }, 280000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const results = {};

const CHURN = `<!doctype html><html><body><main><h1>Churn</h1><ul id=l></ul></main><script>const l = document.getElementById("l"); for (let i = 0; i < 300; i++) { const li = document.createElement("li"); const b = document.createElement("button"); b.textContent = "item " + i; li.appendChild(b); l.appendChild(li); } window.churn = (ms) => new Promise((r) => { const end = performance.now() + ms; let n = 0; const step = () => { const bs = l.querySelectorAll("button"); for (let i = 0; i < 50; i++) { const b = bs[(n * 50 + i) % bs.length]; b.textContent = "item " + Math.random().toString(36).slice(2, 7); } n++; if (performance.now() < end) setTimeout(step, 16); else r(n); }; step(); });</script></body></html>`;
const MUT = `<!doctype html><html><head><title>mut</title></head><body><main><h1>Mutations</h1>
<button id=b>Buy</button><button id=later>Later</button><div id=list></div>
</main><script>
document.getElementById('b').addEventListener('click', () => { fetch('/api?now=' + Date.now()); });
function scheduleFetch() { setTimeout(function fetchLater() { fetch('/api?later=' + Date.now()); }, 10); }
document.getElementById('later').addEventListener('click', function onLaterClick() { scheduleFetch(); });
</script></body></html>`;

const server = createServer((req, res) => {
  if (req.url.startsWith("/churn")) { res.writeHead(200, { "content-type": "text/html" }); res.end(CHURN); return; }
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


async function scenario(name, setup) {
  const p = await newPage(`${base}/churn`);
  await p.s("Performance.enable");
  if (setup) await setup(p);
  await sleep(300);
  const metric = async () => Object.fromEntries((await p.s("Performance.getMetrics")).result.metrics.map((m) => [m.name, m.value]));
  const before = await metric(); const mark = cdp.events.length; const bytesBefore = cdp.events.slice(mark).length;
  const steps = await evalv(p.s, "churn(2000)");
  await sleep(400);
  const after = await metric();
  const evs = cdp.events.slice(mark).filter((e) => e.sessionId === p.sessionId);
  const byMethod = {};
  for (const e of evs) { byMethod[e.method] = byMethod[e.method] ?? { count: 0, bytes: 0 }; byMethod[e.method].count++; byMethod[e.method].bytes += e.size; }
  results[name] = { steps, rendererTaskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000), scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000), styleMs: Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000), events: byMethod };
  await cdp.send("Target.closeTarget", { targetId: p.targetId });
}
for (let round = 0; round < 2; round++) {
  try { await scenario(`r${round}_baseline`, null); } catch (e) { results[`r${round}_baseline`] = { error: e.message }; }
  try { await scenario(`r${round}_axEnabledAfterFullTree`, async (p) => { await p.s("Accessibility.enable"); await p.s("Accessibility.getFullAXTree", {}); }); } catch (e) { results[`r${round}_axEnabledAfterFullTree`] = { error: e.message }; }
  try { await scenario(`r${round}_axSubscribedLazyWalk`, async (p) => { await p.s("Accessibility.enable"); const root = await p.s("Accessibility.getRootAXNode", {}); const q = [root.result.node.nodeId]; while (q.length) { const c = await p.s("Accessibility.getChildAXNodes", { id: q.shift() }); for (const n of c.result.nodes) q.push(n.nodeId); } }); } catch (e) { results[`r${round}_axSubscribedLazyWalk`] = { error: e.message }; }
  try { await scenario(`r${round}_domMirrorGetDocument`, async (p) => { await p.s("DOM.enable"); await p.s("DOM.getDocument", { depth: -1, pierce: true }); }); } catch (e) { results[`r${round}_domMirrorGetDocument`] = { error: e.message }; }
  try { await scenario(`r${round}_mutationObserverBinding`, async (p) => { await p.s("Runtime.addBinding", { name: "__agentDelta" }); await evalv(p.s, "(() => { let pending = 0; new MutationObserver((ms) => { pending += ms.length; }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true }); setInterval(() => { if (pending) { __agentDelta(String(pending)); pending = 0; } }, 100); return 1; })()"); }); } catch (e) { results[`r${round}_mutationObserverBinding`] = { error: e.message }; }
}
finish(0);

function finish(code) {
  writeFileSync(join(OUT, "probe4-results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  clearTimeout(deadline);
  try { chrome.kill("SIGTERM"); } catch {}
  server.close();
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 500);
}
