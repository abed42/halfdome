import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [CHROME, OUT, SHOP, ...REALS] = process.argv.slice(2);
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
  if (req.url.startsWith("/shop")) { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); return; }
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


function strings(buf) {
  const out = [];
  const walk = (b, depth) => {
    let i = 0;
    const varint = () => { let x = 0n, s = 0n; for (;;) { if (i >= b.length) throw new Error("eof"); const c = b[i++]; x |= BigInt(c & 0x7f) << s; s += 7n; if (!(c & 0x80)) return x; } };
    try {
      while (i < b.length) {
        const key = Number(varint()); const wt = key & 7;
        if (wt === 0) varint();
        else if (wt === 1) i += 8;
        else if (wt === 5) i += 4;
        else if (wt === 2) {
          const len = Number(varint()); const sub = b.subarray(i, i + len); i += len;
          let nested = false;
          if (depth < 60 && len > 1) { const before = out.length; nested = walk(sub, depth + 1); if (!nested) out.length = before; }
          if (!nested) { const s = sub.toString("utf8"); if (/^[\x20-\x7e -￿\s]+$/.test(s) && !s.includes("�")) out.push(s); }
        } else return false;
      }
      return i === b.length;
    } catch { return false; }
  };
  walk(buf, 0);
  return out;
}
for (const url of [`${base}/shop`, ...REALS]) {
  const row = { url };
  try {
    const p = await newPage(url);
    for (const actionable of [true, false]) {
      const runs = [];
      let data = "";
      for (let i = 0; i < 3; i++) {
        const r = await p.s("Page.getAnnotatedPageContent", { includeActionableInformation: actionable }, 30000);
        runs.push(r.ms); data = r.result.content;
      }
      const bin = Buffer.from(data, "base64");
      const strs = strings(bin);
      row[actionable ? "actionable" : "default"] = { firstMs: Math.round(runs[0]), medianMs: Math.round(median(runs)), protobufBytes: bin.length, base64Chars: data.length, stringCount: strs.length, stringChars: strs.reduce((n, s) => n + s.length, 0), sampleStrings: strs.slice(0, 25) };
    }
    await cdp.send("Target.closeTarget", { targetId: p.targetId });
  } catch (e) { row.error = e.message; }
  results[url] = row;
}
finish(0);

function finish(code) {
  writeFileSync(join(OUT, "probe5-results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  clearTimeout(deadline);
  try { chrome.kill("SIGTERM"); } catch {}
  server.close();
  setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(code); }, 500);
}
