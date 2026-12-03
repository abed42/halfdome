import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compactTree, AgentPage } from "../../src/page.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOP = new URL("../../bench/fixture/shop.html", import.meta.url).pathname;
const RUNTIME = readFileSync(join(here, "runtime.js"), "utf8");
const deadline = setTimeout(() => { console.error("probe deadline hit"); process.exit(2); }, 420000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = (chars) => Math.ceil(chars / 4);
const results = {};

const server = createServer((req, res) => {
  if (req.method === "POST") { req.resume(); res.writeHead(204).end(); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(readFileSync(SHOP));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const shopUrl = `http://127.0.0.1:${server.address().port}/`;

const profile = mkdtempSync(join(here, "profile-"));
const chrome = spawn(CHROME, ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--window-size=1280,800", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const portFile = join(profile, "DevToolsActivePort");
for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(50);
const [port, wsPath] = readFileSync(portFile, "utf8").trim().split("\n");
const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
const listeners = new Set();
let bytesIn = 0;
ws.onmessage = (ev) => {
  const text = ev.data;
  bytesIn += text.length;
  const msg = JSON.parse(text);
  if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); p({ msg, size: text.length }); }
  else for (const l of listeners) l(msg, text.length);
};
const send = (method, params = {}, sessionId, timeout = 30000) => new Promise((resolve, reject) => {
  const id = ++seq;
  const t = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeout);
  pending.set(id, ({ msg, size }) => { clearTimeout(t); msg.error ? reject(new Error(`${method}: ${JSON.stringify(msg.error)}`)) : resolve({ ...msg.result, __size: size }); });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = (m, p, t) => send(m, p, sessionId, t);
const pushes = [];
let adomContext = null;
listeners.add((msg, size) => {
  if (msg.sessionId !== sessionId) return;
  if (msg.method === "Runtime.bindingCalled" && msg.params.name === "__adomPush") {
    const payload = JSON.parse(msg.params.payload);
    if (payload.t === "hello") adomContext = msg.params.executionContextId;
    pushes.push({ at: performance.now(), size, payload, contextId: msg.params.executionContextId });
  }
});
await S("Page.enable");
await S("Emulation.setFocusEmulationEnabled", { enabled: true });
results.noRuntimeEnable = true;

const evalIn = async (expression, contextId) => {
  const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return { value: r.result.value, size: r.__size };
};
const loaded = () => new Promise((resolve) => { const fn = (msg) => { if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") { listeners.delete(fn); resolve(); } }; listeners.add(fn); });
async function open(url) {
  adomContext = null;
  const l = loaded();
  await S("Page.navigate", { url });
  await Promise.race([l, sleep(20000)]);
  await sleep(1500);
  const frameId = (await S("Page.getFrameTree")).frameTree.frame.id;
  const t0 = performance.now();
  const { executionContextId } = await S("Page.createIsolatedWorld", { frameId, worldName: "adom" });
  await S("Runtime.addBinding", { name: "__adomPush", executionContextId });
  const inj = await S("Runtime.evaluate", { expression: RUNTIME, contextId: executionContextId, returnByValue: true });
  results.injectMs = results.injectMs || [];
  results.injectMs.push(Math.round((performance.now() - t0) * 10) / 10);
  if (inj.exceptionDetails) throw new Error("inject: " + JSON.stringify(inj.exceptionDetails).slice(0, 300));
  for (let i = 0; i < 100 && !adomContext; i++) await sleep(20);
  if (!adomContext) throw new Error(`no adom hello on ${url}`);
}
const cdpAdapter = { send: (m, p, o) => S(m, p, o?.timeout), eval: async (e) => (await evalIn(e)).value };

const PAGES = [shopUrl, "https://news.ycombinator.com/", "https://en.wikipedia.org/wiki/El_Capitan", "https://github.com/microsoft/playwright"];
for (const url of PAGES) {
  const row = (results[url] = {});
  try {
    await open(url);
    row.mainWorldSees = (await evalIn("typeof window.__adom + ',' + typeof window.__adomPush")).value;
    row.isolatedSees = (await evalIn("typeof globalThis.__adom + ',' + typeof globalThis.__adomPush", adomContext)).value;
    await S("Accessibility.enable");
    const t0 = performance.now();
    const ax = await S("Accessibility.getFullAXTree", {}, 60000);
    row.axFull = { ms: Math.round(performance.now() - t0), bytes: ax.__size, nodes: ax.nodes.length };
    const full = compactTree(ax.nodes);
    row.protoFullCompact = { chars: full.text.length, tokens: tok(full.text.length) };
    const page = new AgentPage(cdpAdapter);
    const vsnap = await page.snapshot({ viewport: true });
    row.protoViewportCompact = { chars: vsnap.text.length, tokens: tok(vsnap.text.length), ms: vsnap.ms };
    await S("Accessibility.disable");
    for (const [label, opts] of [["inpageFull", { viewport: false, templates: false }], ["inpageFullTemplated", { viewport: false, templates: true }], ["inpageViewport", { viewport: true, templates: false }], ["inpageViewportTemplated", { viewport: true, templates: true }]]) {
      const runs = [];
      let last = null;
      for (let i = 0; i < 3; i++) {
        const t1 = performance.now();
        const r = await evalIn(`(() => { const r = __adom.render(${JSON.stringify(opts)}); return { text: r.text, chars: r.chars, ms: r.ms, actionable: r.actionable }; })()`, adomContext);
        runs.push({ rtt: performance.now() - t1, ms: r.value.ms, size: r.size });
        last = r.value;
      }
      runs.sort((a, b) => a.rtt - b.rtt);
      const med = runs[1];
      row[label] = { chars: last.chars, tokens: tok(last.chars), inPageMs: med.ms, roundTripMs: Math.round(med.rtt * 10) / 10, bytesOverSocket: med.size, actionable: last.actionable };
      writeFileSync(join(here, `out-${new URL(url).hostname}-${label}.txt`), last.text);
    }
    writeFileSync(join(here, `out-${new URL(url).hostname}-protoViewport.txt`), vsnap.text);
  } catch (e) {
    row.error = String(e.message || e);
  }
  console.log(url, JSON.stringify(row));
}

async function clickId(id) {
  const box = (await evalIn(`__adom.box(${JSON.stringify(id)})`, adomContext)).value;
  if (!box.hit) return { refused: box.covering };
  for (const type of ["mousePressed", "mouseReleased"]) await S("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: "left", clickCount: 1 });
  return { x: Math.round(box.x), y: Math.round(box.y) };
}
async function collect(fromIndex, t0, { quietAfterFirst = 250, limit = 2000 } = {}) {
  for (;;) {
    const got = pushes.slice(fromIndex).filter((p) => p.payload.t === "patch");
    const now = performance.now();
    if (got.length && now - got[got.length - 1].at >= quietAfterFirst) break;
    if (now - t0 >= limit) break;
    await sleep(10);
  }
  return pushes.slice(fromIndex).filter((p) => p.payload.t === "patch").map((p) => ({ afterMs: Math.round(p.at - t0), bytes: p.size, tokens: tok(p.payload.chars), mutations: p.payload.mutations, renderMs: p.payload.renderMs, text: p.payload.text }));
}
const flow = (results.shopFlow = []);
try {
  await open(shopUrl);
  const base = (await evalIn("__adom.baseline()", adomContext)).value;
  flow.push({ step: "baseline view sent to model", tokens: tok(base.chars) });
  const steps = [
    ["click Add Kemi Snow Boots", async () => clickId((await evalIn(`__adom.find("Add Kemi Snow Boots")`, adomContext)).value)],
    ["click Cart", async () => clickId((await evalIn(`__adom.find("Cart", "button")`, adomContext)).value)],
    ["type email", async () => { const id = (await evalIn(`__adom.find("Email")`, adomContext)).value; await evalIn(`__adom.focus(${JSON.stringify(id)})`, adomContext); await S("Input.insertText", { text: "tester@example.com" }); return { id }; }],
    ["click Place order", async () => clickId((await evalIn(`__adom.find("Place order")`, adomContext)).value)],
  ];
  for (const [label, run] of steps) {
    const from = pushes.length;
    const before = bytesIn;
    const t0 = performance.now();
    const how = await run();
    const patches = await collect(from, t0);
    flow.push({ step: label, how, patches, cdpBytesIn: bytesIn - before });
  }
  const covered = await evalIn(`(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("Search")); return null; })()`, adomContext);
} catch (e) {
  flow.push({ error: String(e.message || e) });
}
console.log("shopFlow", JSON.stringify(flow, null, 1));
writeFileSync(join(here, "results.json"), JSON.stringify(results, null, 1));
chrome.kill("SIGTERM");
server.close();
ws.close();
await sleep(300);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
clearTimeout(deadline);
process.exit(0);
