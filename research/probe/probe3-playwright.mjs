import { chromium } from "playwright-core";
import { compactTree } from "../../src/page.mjs";
import { createServer } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [CHROME, SHOP, OUT, ...REAL] = process.argv.slice(2);
const deadline = setTimeout(() => { console.error("deadline"); process.exit(2); }, 280000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(readFileSync(SHOP)); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const shop = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const results = { playwright: "1.64.0", browser: browser.version() };

async function rendererMs(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return metrics.find((m) => m.name === "TaskDuration").value * 1000;
}

for (const url of [shop, ...REAL]) {
  const page = await context.newPage();
  const row = { url };
  try {
    await page.goto(url, { waitUntil: "load", timeout: 30000 });
    await sleep(1500);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    row.domElements = await page.evaluate(() => document.getElementsByTagName("*").length);
    const pw = [];
    let snap = "";
    for (let i = 0; i < 5; i++) {
      const r0 = await rendererMs(cdp); const t0 = performance.now();
      snap = await page.ariaSnapshot({ mode: "ai", timeout: 60000 });
      pw.push({ ms: performance.now() - t0, renderer: (await rendererMs(cdp)) - r0 });
    }
    row.playwrightAiSnapshot = { firstMs: Math.round(pw[0].ms), medianMs: Math.round(median(pw.map((x) => x.ms))), medianRendererMs: Math.round(median(pw.map((x) => x.renderer))), chars: snap.length, approxTokens: Math.round(snap.length / 4), refs: (snap.match(/\[ref=/g) ?? []).length };
    await cdp.send("Accessibility.enable");
    const ax = [];
    let nodes = [];
    for (let i = 0; i < 5; i++) {
      const r0 = await rendererMs(cdp); const t0 = performance.now();
      const res = await cdp.send("Accessibility.getFullAXTree", {});
      const ms = performance.now() - t0;
      ax.push({ ms, renderer: (await rendererMs(cdp)) - r0, bytes: JSON.stringify(res).length });
      nodes = res.nodes;
    }
    const compact = compactTree(nodes);
    const compactNoText = compactTree(nodes, { text: false });
    row.cdpGetFullAXTree = { firstMs: Math.round(ax[0].ms), medianMs: Math.round(median(ax.map((x) => x.ms))), medianRendererMs: Math.round(median(ax.map((x) => x.renderer))), bytes: ax.at(-1).bytes, approxTokens: Math.round(ax.at(-1).bytes / 4), axNodes: nodes.length };
    row.prototypeCompact = { chars: compact.text.length, approxTokens: Math.round(compact.text.length / 4), elements: compact.elements.size, noTextChars: compactNoText.text.length, noTextApproxTokens: Math.round(compactNoText.text.length / 4) };
    const ds = [];
    for (let i = 0; i < 5; i++) {
      const r0 = await rendererMs(cdp); const t0 = performance.now();
      const res = await cdp.send("DOMSnapshot.captureSnapshot", { computedStyles: [] });
      ds.push({ ms: performance.now() - t0, renderer: (await rendererMs(cdp)) - r0, bytes: JSON.stringify(res).length });
    }
    row.cdpCaptureSnapshotMinimal = { firstMs: Math.round(ds[0].ms), medianMs: Math.round(median(ds.map((x) => x.ms))), medianRendererMs: Math.round(median(ds.map((x) => x.renderer))), bytes: ds.at(-1).bytes };
    const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
    row.viewportJpegBase64Bytes = shot.data.length;
    row.viewportImageTokensByFormula = Math.ceil((1280 * 800) / 750);
    const root = (await cdp.send("DOM.getDocument", { depth: 0 })).root;
    const t0 = performance.now();
    try {
      const q = await Promise.race([cdp.send("Accessibility.queryAXTree", { backendNodeId: root.backendNodeId, role: "button" }), sleep(45000).then(() => { throw new Error("no reply in 45 s"); })]);
      row.cdpQueryAXTreeButtonOnce = { ms: Math.round(performance.now() - t0), matches: q.nodes.length, bytes: JSON.stringify(q).length };
    } catch (e) { row.cdpQueryAXTreeButtonOnce = { ms: Math.round(performance.now() - t0), error: e.message }; }
    await cdp.detach();
  } catch (e) { row.error = e.message; }
  results[url] = row;
  await Promise.race([page.close(), sleep(10000)]);
}

writeFileSync(join(OUT, "playwright-results.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
clearTimeout(deadline);
await browser.close();
server.close();
process.exit(0);
