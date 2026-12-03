import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { launch } = await import(`${process.env.HALFDOME_REPO ?? new URL("../../../half-dome", import.meta.url).pathname}/scripts/lib/instance.mjs`);

const [APP, OUT, SHOP, ...REALS] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const results = { pages: {} };
let instance = null;
const deadline = setTimeout(() => { results.deadline = true; finish(2); }, 240000);

const server = createServer((req, res) => {
  if (req.url.startsWith("/shop")) { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); this.listeners = new Set(); }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const text = ev.data; const msg = JSON.parse(text);
      if (msg.id && this.pending.has(msg.id)) { const p = this.pending.get(msg.id); this.pending.delete(msg.id); p(msg, text.length); }
      else for (const l of this.listeners) l(msg);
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

try {
  const data = mkdtempSync(join(OUT, "hd-data-"));
  instance = await launch(APP, { data, js: "none", ready: false, startTimeout: 60000 });
  results.instance = { pid: instance.pid, port: instance.port };
  let version = null;
  for (let i = 0; i < 100 && !version; i++) {
    version = await fetch(`http://127.0.0.1:${instance.port}/json/version`).then((r) => r.json(), () => null);
    if (!version) await sleep(200);
  }
  results.version = { browser: version?.Browser, protocol: version?.["Protocol-Version"] };
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.open();
  for (const url of [`${base}/shop`, ...REALS]) {
    const row = {};
    try {
      const { result: { targetId } } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { result: { sessionId } } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      const s = (m, p, t) => cdp.send(m, p, sessionId, t);
      await s("Page.enable");
      const loaded = cdp.waitFor((e) => e.sessionId === sessionId && e.method === "Page.loadEventFired", 25000);
      await s("Page.navigate", { url });
      row.loaded = !!(await loaded);
      await sleep(1500);
      for (const actionable of [true, false]) {
        const key = actionable ? "apcActionable" : "apcDefault";
        try {
          const runs = []; let chars = 0;
          for (let i = 0; i < 3; i++) { const r = await s("Page.getAnnotatedPageContent", { includeActionableInformation: actionable }, 30000); runs.push(r.ms); chars = r.result.content.length; }
          row[key] = { ok: true, firstMs: Math.round(runs[0]), medianMs: Math.round(median(runs)), protobufBytes: Math.round(chars * 3 / 4), base64Chars: chars };
        } catch (e) { row[key] = { ok: false, error: e.message.slice(0, 200) }; }
      }
      try {
        await s("Accessibility.enable");
        const runs = []; let size = 0, nodes = 0;
        for (let i = 0; i < 3; i++) { const r = await s("Accessibility.getFullAXTree", {}, 30000); runs.push(r.ms); size = r.size; nodes = r.result.nodes.length; }
        row.fullAXTree = { nodes, bytes: size, firstMs: Math.round(runs[0]), medianMs: Math.round(median(runs)) };
        await s("Accessibility.disable");
      } catch (e) { row.fullAXTree = { error: e.message.slice(0, 200) }; }
      try { await s("WebMCP.enable", {}, undefined, 5000); row.webmcpEnable = "ok"; await s("WebMCP.disable", {}, undefined, 5000).catch(() => {}); }
      catch (e) { row.webmcpEnable = e.message.slice(0, 160); }
      await cdp.send("Target.closeTarget", { targetId });
    } catch (e) { row.error = e.message.slice(0, 300); }
    results.pages[url.replace(base, "local")] = row;
  }
  finish(0);
} catch (e) {
  results.error = e.message.slice(0, 400);
  finish(1);
}

async function finish(code) {
  clearTimeout(deadline);
  try { if (instance) results.quit = await instance.quit({ timeout: 8000 }); } catch (e) { results.quitError = e.message; }
  server.close();
  writeFileSync(join(OUT, "probe9-halfdome-results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  process.exit(code);
}
