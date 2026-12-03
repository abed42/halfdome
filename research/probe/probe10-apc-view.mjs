import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { launch } = await import(`${process.env.HALFDOME_REPO ?? new URL("../../../half-dome", import.meta.url).pathname}/scripts/lib/instance.mjs`);
import { compactTree, estimateTextTokens } from "../../src/page.mjs";

const [APP, OUT, SHOP, ...REALS] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const results = { pages: {} };
let instance = null;
const deadline = setTimeout(() => { results.deadline = true; finish(2); }, 280000);

const server = createServer((req, res) => {
  if (req.url.startsWith("/shop")) { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

function fields(buf) {
  const out = [];
  let i = 0;
  const varint = () => { let x = 0n, s = 0n; for (;;) { const c = buf[i++]; x |= BigInt(c & 0x7f) << s; s += 7n; if (!(c & 0x80)) return x; } };
  while (i < buf.length) {
    const key = Number(varint()); const no = key >> 3, wt = key & 7;
    if (wt === 0) { const v = varint(); out.push({ no, wt, v: Number(BigInt.asIntN(32, v)) }); }
    else if (wt === 2) { const len = Number(varint()); out.push({ no, wt, b: buf.subarray(i, i + len) }); i += len; }
    else if (wt === 1) { i += 8; }
    else if (wt === 5) { i += 4; }
    else throw new Error(`wire type ${wt}`);
  }
  return out;
}
const one = (fs, no) => fs.find((f) => f.no === no);
const str = (f) => (f ? f.b.toString("utf8") : "");
const rect = (b) => { if (!b) return null; const fs = fields(b); const g = (n) => one(fs, n)?.v ?? 0; return { x: g(1), y: g(2), w: g(3), h: g(4) }; };
const packedEnums = (fs, no) => {
  const vals = [];
  for (const f of fs.filter((f) => f.no === no)) {
    if (f.wt === 0) vals.push(f.v);
    else { let i = 0; const b = f.b; while (i < b.length) { let x = 0, s = 0; for (;;) { const c = b[i++]; x |= (c & 0x7f) << s; s += 7; if (!(c & 0x80)) break; } vals.push(x); } }
  }
  return vals;
};

function parseNode(b) {
  const fs = fields(b);
  const attrs = one(fs, 2) ? fields(one(fs, 2).b) : [];
  const geo = one(attrs, 4) ? fields(one(attrs, 4).b) : [];
  const inter = one(attrs, 21) ? fields(one(attrs, 21).b) : [];
  const fc = one(attrs, 20) ? fields(one(attrs, 20).b) : null;
  const node = {
    id: one(attrs, 2)?.v ?? 0,
    type: one(attrs, 3)?.v ?? 0,
    visible: rect(one(geo, 2)?.b),
    text: one(attrs, 10) ? str(one(fields(one(attrs, 10).b), 1)) : "",
    href: one(attrs, 14) ? str(one(fields(one(attrs, 14).b), 1)) : "",
    label: str(one(attrs, 16)),
    reasons: packedEnums(inter, 15),
    disabled: (one(inter, 16)?.v ?? 0) === 1,
    focusable: (one(inter, 7)?.v ?? 0) === 1,
    form: fc && { name: str(one(fc, 1)), value: str(one(fc, 2)), type: one(fc, 3)?.v ?? 0, placeholder: str(one(fc, 5)), checked: (one(fc, 6)?.v ?? 0) === 1, required: (one(fc, 7)?.v ?? 0) === 1 },
    children: fs.filter((f) => f.no === 1).map((f) => parseNode(f.b)),
  };
  return node;
}

const T = { HEADING: 5, IMAGE: 9, TEXT: 20, ANCHOR: 22, FORM_CONTROL: 24, DIALOG_MODAL: 28, DIALOG_MODELESS: 29 };
const clip = (t, n = 160) => { const f = String(t ?? "").replace(/\s+/g, " ").trim(); return f.length > n ? `${f.slice(0, n - 1)}…` : f; };

const STRONG = new Set([0, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16]);
function render(root, viewport, { viewportOnly }) {
  const onScreen = (n) => !!n.visible && n.visible.w > 0 && n.visible.h > 0 && n.visible.x < viewport.x + viewport.w && n.visible.x + n.visible.w > viewport.x && n.visible.y < viewport.y + viewport.h && n.visible.y + n.visible.h > viewport.y;
  const lines = []; const stats = { nodes: 0, onScreen: 0, actionable: 0, actionableOnScreen: 0, nonSemanticClickable: 0, nonSemanticOnScreen: 0, clickIds: new Set(), weakContainersSkipped: 0 };
  const textOf = (n) => { const parts = []; const walk = (m) => { if (m.type === T.TEXT && m.text) parts.push(m.text); m.children.forEach(walk); }; walk(n); return clip(parts.join(" ")); };
  const strong = (n) => n.type === T.ANCHOR || n.type === T.FORM_CONTROL || n.reasons.some((r) => STRONG.has(r));
  const hasActionableBelow = (n) => n.children.some((c) => strong(c) || c.reasons.length > 0 || hasActionableBelow(c));
  const visit = (n, depth, inside) => {
    stats.nodes++;
    const vis = onScreen(n);
    if (vis) stats.onScreen++;
    const show = !viewportOnly || vis;
    let actionable = strong(n);
    if (!actionable && n.reasons.length > 0) { if (hasActionableBelow(n)) stats.weakContainersSkipped++; else actionable = true; }
    let next = depth, nowInside = inside;
    if (actionable) {
      stats.actionable++;
      if (vis) stats.actionableOnScreen++;
      stats.clickIds.add(n.id);
      const nonSemantic = n.type !== T.ANCHOR && n.type !== T.FORM_CONTROL && !n.reasons.includes(0) && !n.reasons.includes(6);
      if (nonSemantic) { stats.nonSemanticClickable++; if (vis) stats.nonSemanticOnScreen++; }
      if (show) {
        const pad = "  ".repeat(depth);
        if (n.type === T.FORM_CONTROL && n.form) {
          const f = n.form; const name = clip(n.label || f.placeholder || f.name, 60);
          const flags = [f.checked && "checked", f.required && "required", n.disabled && "disabled"].filter(Boolean);
          lines.push(`${pad}[e${n.id}] field${name ? ` ${JSON.stringify(name)}` : ""}${f.value ? ` value=${JSON.stringify(clip(f.value, 60))}` : ""}${flags.length ? ` (${flags.join(", ")})` : ""}`);
        } else {
          const label = clip(n.label || textOf(n));
          lines.push(`${pad}[e${n.id}] ${n.type === T.ANCHOR ? "link" : "button"}${label ? ` ${JSON.stringify(label)}` : ""}${n.disabled ? " (disabled)" : ""}`);
        }
      }
      nowInside = true;
    } else if (n.type === T.HEADING && !inside) {
      if (show) lines.push(`${"  ".repeat(depth)}## ${textOf(n)}`);
      nowInside = true;
    } else if ((n.type === T.DIALOG_MODAL || n.type === T.DIALOG_MODELESS) && show) {
      lines.push(`${"  ".repeat(depth)}dialog:`); next = depth + 1;
    } else if (n.type === T.TEXT && !inside && n.text && show) {
      lines.push(`${"  ".repeat(depth)}${clip(n.text)}`);
    }
    for (const c of n.children) visit(c, next, nowInside);
  };
  visit(root, 0, false);
  const merged = [];
  for (const line of lines) {
    const prev = merged[merged.length - 1];
    const plain = (l) => l !== undefined && !/^\s*(\[e\d+\]|##|dialog:)/.test(l);
    if (plain(line) && plain(prev) && prev.length + line.trim().length < 160) merged[merged.length - 1] = `${prev} ${line.trim()}`;
    else merged.push(line);
  }
  return { text: merged.join("\n"), stats };
}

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
  let version = null;
  for (let i = 0; i < 100 && !version; i++) {
    version = await fetch(`http://127.0.0.1:${instance.port}/json/version`).then((r) => r.json(), () => null);
    if (!version) await sleep(200);
  }
  results.version = version?.Browser;
  const cdp = new CDP(version.webSocketDebuggerUrl);
  await cdp.open();
  for (const url of [`${base}/shop`, ...REALS]) {
    const row = {};
    try {
      const { result: { targetId } } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { result: { sessionId } } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      const s = (m, p, t) => cdp.send(m, p, sessionId, t);
      await s("Page.enable");
      await s("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      const loaded = cdp.waitFor((e) => e.sessionId === sessionId && e.method === "Page.loadEventFired", 25000);
      await s("Page.navigate", { url });
      await loaded; await sleep(1500);
      const apc = await s("Page.getAnnotatedPageContent", { includeActionableInformation: true }, 30000);
      const bin = Buffer.from(apc.result.content, "base64");
      const top = fields(bin);
      const apcViewport = rect(one(top, 5)?.b);
      const lm = (await s("Page.getLayoutMetrics")).result;
      const cv = lm.cssVisualViewport ?? lm.visualViewport;
      const viewport = apcViewport && apcViewport.w > 0 ? apcViewport : { x: 0, y: 0, w: cv.clientWidth, h: cv.clientHeight };
      const t0 = performance.now();
      const root = parseNode(one(top, 2).b);
      const vp = render(root, viewport, { viewportOnly: true });
      const whole = render(root, viewport, { viewportOnly: false });
      const decodeMs = Math.round(performance.now() - t0);
      await s("Accessibility.enable");
      const ax = await s("Accessibility.getFullAXTree", {}, 30000);
      const [{ result: snap }, { result: metrics }] = await Promise.all([s("DOMSnapshot.captureSnapshot", { computedStyles: [] }, 30000), s("Page.getLayoutMetrics")]);
      const v = metrics.cssVisualViewport ?? metrics.visualViewport;
      const visible = new Set();
      const doc = snap.documents[0];
      for (let i = 0; i < doc.layout.nodeIndex.length; i++) {
        const [x, y, w, h] = doc.layout.bounds[i];
        if (w > 0 && h > 0 && x < v.pageX + v.clientWidth && x + w > v.pageX && y < v.pageY + v.clientHeight && y + h > v.pageY) visible.add(doc.nodes.backendNodeId[doc.layout.nodeIndex[i]]);
      }
      const axWhole = compactTree(ax.result.nodes);
      const axVp = compactTree(ax.result.nodes, { visible });
      const axIds = new Set([...axWhole.elements.values()]);
      const apcOnly = [...whole.stats.clickIds].filter((id) => !axIds.has(id)).length;
      row.viewport = viewport; row.apcViewportField = apcViewport;
      row.apc = { protobufBytes: bin.length, ms: Math.round(apc.ms), decodeAndRenderMs: decodeMs, nodes: whole.stats.nodes, onScreenNodes: vp.stats.onScreen, actionable: whole.stats.actionable, actionableOnScreen: vp.stats.actionableOnScreen, nonSemanticClickable: whole.stats.nonSemanticClickable, nonSemanticOnScreen: vp.stats.nonSemanticOnScreen, weakContainersSkipped: whole.stats.weakContainersSkipped, clickableNotInAxActionable: apcOnly, viewportTokens: estimateTextTokens(vp.text), wholeTokens: estimateTextTokens(whole.text) };
      row.ax = { bytes: ax.size, ms: Math.round(ax.ms), nodes: ax.result.nodes.length, actionable: axWhole.elements.size, viewportTokens: estimateTextTokens(axVp.text), wholeTokens: estimateTextTokens(axWhole.text), wholeTokensNoText: estimateTextTokens(compactTree(ax.result.nodes, { text: false }).text), domSnapshotBytes: 0 };
      row.apcViewportSample = vp.text.split("\n").slice(0, 30).join("\n");
      row.axViewportSample = axVp.text.split("\n").slice(0, 30).join("\n");
      await s("Accessibility.disable");
      await cdp.send("Target.closeTarget", { targetId });
    } catch (e) { row.error = e.message.slice(0, 300); }
    results.pages[url.replace(base, "local")] = row;
  }
  finish(0);
} catch (e) {
  results.error = e.stack?.slice(0, 600) ?? String(e);
  finish(1);
}

async function finish(code) {
  clearTimeout(deadline);
  try { if (instance) results.quit = await instance.quit({ timeout: 8000 }); } catch (e) { results.quitError = e.message; }
  server.close();
  writeFileSync(join(OUT, "probe10-apc-view-results.json"), JSON.stringify(results, null, 2));
  const brief = JSON.parse(JSON.stringify(results));
  for (const r of Object.values(brief.pages)) { delete r.apcViewportSample; delete r.axViewportSample; }
  console.log(JSON.stringify(brief, null, 2));
  process.exit(code);
}
