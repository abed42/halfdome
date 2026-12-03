import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { launch } = await import(`${process.env.HALFDOME_REPO ?? new URL("../../../half-dome", import.meta.url).pathname}/scripts/lib/instance.mjs`);
const [APP, OUT, SHOP] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/shop`;
let instance;
const deadline = setTimeout(async () => { try { await instance?.quit({ timeout: 5000 }); } catch {} process.exit(2); }, 120000);
function fields(buf) {
  const out = []; let i = 0;
  const varint = () => { let x = 0n, s = 0n; for (;;) { const c = buf[i++]; x |= BigInt(c & 0x7f) << s; s += 7n; if (!(c & 0x80)) return x; } };
  while (i < buf.length) { const key = Number(varint()); const no = key >> 3, wt = key & 7;
    if (wt === 0) out.push({ no, wt, v: Number(BigInt.asIntN(32, varint())) });
    else if (wt === 2) { const len = Number(varint()); out.push({ no, wt, b: buf.subarray(i, i + len) }); i += len; }
    else if (wt === 1) { out.push({ no, wt }); i += 8; } else if (wt === 5) { out.push({ no, wt, f: buf.readFloatLE(i) }); i += 4; } else throw new Error("wt " + wt); }
  return out;
}
try {
  instance = await launch(APP, { data: mkdtempSync(join(OUT, "hd-data-")), js: "none", ready: false });
  const version = await (async () => { for (let i = 0; i < 100; i++) { const v = await fetch(`http://127.0.0.1:${instance.port}/json/version`).then((r) => r.json(), () => null); if (v) return v; await sleep(200); } })();
  const ws = new WebSocket(version.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } };
  const send = (method, params = {}, sessionId) => new Promise((r) => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })); });
  const { result: { targetId } } = await send("Target.createTarget", { url: "about:blank" });
  const { result: { sessionId } } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send("Page.navigate", { url }, sessionId); await sleep(2500);
  const r = await send("Page.getAnnotatedPageContent", { includeActionableInformation: true }, sessionId);
  const bin = Buffer.from(r.result.content, "base64");
  const top = fields(bin);
  const hist = (name, list) => { const h = {}; for (const f of list) h[`${f.no}/${f.wt}`] = (h[`${f.no}/${f.wt}`] ?? 0) + 1; console.log(name, JSON.stringify(h)); };
  hist("top", top);
  for (const f of top.filter((f) => f.wt === 2)) { try { hist(`top.${f.no}`, fields(f.b)); } catch { console.log(`top.${f.no} not a message (${f.b.length} B)`); } }
  const attrs = [], children = [];
  const walk = (b, d) => { const fs = fields(b); for (const f of fs) { if (f.no === 1 && f.wt === 2) walk(f.b, d + 1); else if (f.wt === 2) attrs.push({ no: f.no, b: f.b }); } };
  const rootField = top.find((f) => f.no === 2);
  walk(rootField.b, 0);
  hist("node-level non-child fields", attrs);
  const ca = attrs.filter((a) => a.no === 2).map((a) => fields(a.b));
  hist("ContentAttributes fields (merged)", ca.flat());
  const sub = (no) => ca.map((fs) => fs.find((f) => f.no === no)).filter(Boolean).flatMap((f) => { try { return fields(f.b); } catch { return []; } });
  for (const no of [4, 21, 20, 14, 10]) hist(`ContentAttributes.${no} fields`, sub(no));
  const geo4 = sub(4);
  for (const g of geo4.filter((f) => f.wt === 2).slice(0, 6)) { try { console.log("geometry child", g.no, JSON.stringify(fields(g.b).map((x) => [x.no, x.v ?? x.f]))); } catch {} }
  const inter = sub(21);
  console.log("interaction samples", JSON.stringify(inter.slice(0, 20).map((x) => [x.no, x.wt, x.v ?? (x.b ? [...x.b] : null)])));
  await send("Target.closeTarget", { targetId });
} catch (e) { console.log("error", e.stack); }
clearTimeout(deadline);
console.log(JSON.stringify(await instance?.quit({ timeout: 8000 })));
server.close(); process.exit(0);
