#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { launchBrowser } from "../src/browser.mjs";
import { sleep } from "../src/cdp.mjs";
import { browserSocket } from "./cdp-flat.mjs";

const HELP = `One recorded take of the demo task: a hidden Half Dome Recorder instance, Claude Code (sonnet) driving one tab
through either Playwright MCP or the Half Dome tab server, the tab recorded with Page.startScreencast, and every
stream-json event logged with its arrival time.

  node demo/take.mjs --mode playwright|halfdome --take <n> [--port 9400-9499]

Writes demo/takes/<mode>-<n>/: stream.jsonl, recorder.jsonl, frames/<target>/, tools.jsonl (Half Dome), meta.json.`;

const { values: flags } = parseArgs({ options: { mode: { type: "string" }, take: { type: "string" }, port: { type: "string" }, help: { type: "boolean", short: "h" } } });
if (flags.help || !["playwright", "halfdome"].includes(flags.mode) || !flags.take) {
  console.log(HELP);
  process.exit(flags.help ? 0 : 2);
}

const ROOT = "/Users/abed42/Lab/halfdome";
const APP = "/Users/abed42/ardia-scratch/agent-tabs/app/Half Dome Recorder.app";
const MODEL = "sonnet";
const PLAYWRIGHT_MCP = "@playwright/mcp@0.0.86";
const PROMPT = "Buy white Nike Air Force 1 '07 in size 42 on Skroutz";
const SYSTEM = [
  "You control a web browser through the browser tools. Use only those tools. Take the fewest steps that complete the task.",
  "If a cookie banner asks, decline non-essential cookies. If a CAPTCHA or bot check appears, stop and say so.",
  "This browser is signed out: go as far as the cart, then stop at checkout. Never sign in, enter personal or payment details, or place an order.",
  "When done, reply in one or two plain sentences with what's in the cart: product, shop, size and price.",
].join(" ");

const mode = flags.mode;
const label = `${mode}-${flags.take}`;
const dir = join(ROOT, "demo/takes", label);
if (existsSync(join(dir, "meta.json"))) {
  console.error(`${dir} already has a take; remove it first`);
  process.exit(2);
}
mkdirSync(dir, { recursive: true });

const portBusy = (port) => {
  try {
    execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
};
let port = Number(flags.port ?? 9400 + ((Number(flags.take) * 2 + (mode === "halfdome" ? 1 : 0)) % 100));
while (portBusy(port)) port = 9400 + ((port - 9400 + 1) % 100);

const fileHash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 12);
const recorderLog = (entry) => appendFileSync(join(dir, "recorder.jsonl"), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);

const approvals = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    appendFileSync(join(dir, "approvals.jsonl"), `${JSON.stringify({ at: Date.now(), request: body })}\n`);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ approved: false, reason: "this is a recorded demo run: the approval gate always declines" }));
  });
});
await new Promise((r) => approvals.listen(0, "127.0.0.1", r));
const approvalUrl = `http://127.0.0.1:${approvals.address().port}/approve`;

async function startRecorder() {
  const cdp = await browserSocket(port);
  const sessions = new Map();
  const attached = new Set();
  cdp.on("Page.screencastFrame", (params, sessionId) => {
    const s = sessions.get(sessionId);
    if (!s) return;
    cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }, sessionId).catch(() => {});
    const seq = ++s.seq;
    const file = `${String(seq).padStart(6, "0")}.jpg`;
    writeFileSync(join(s.dir, file), Buffer.from(params.data, "base64"));
    const m = params.metadata;
    appendFileSync(join(s.dir, "index.jsonl"), `${JSON.stringify({ seq, ts: Math.round(m.timestamp * 1000), at: Date.now(), file, w: m.deviceWidth, h: m.deviceHeight, top: m.offsetTop, sy: m.scrollOffsetY })}\n`);
  });
  const attach = async (info) => {
    if (info.type !== "page" || attached.has(info.targetId)) return;
    attached.add(info.targetId);
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: info.targetId, flatten: true });
    const frames = join(dir, "frames", info.targetId.slice(0, 8));
    mkdirSync(frames, { recursive: true });
    sessions.set(sessionId, { targetId: info.targetId, dir: frames, seq: 0 });
    await cdp.send("Page.enable", {}, sessionId).catch(() => {});
    const metrics = await cdp.send("Page.getLayoutMetrics", {}, sessionId).catch(() => null);
    recorderLog({ attached: info.targetId, url: info.url, viewport: metrics?.cssLayoutViewport ?? null });
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 72, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 }, sessionId);
  };
  cdp.on("Target.targetCreated", ({ targetInfo }) => {
    recorderLog({ created: targetInfo.targetId, type: targetInfo.type, url: targetInfo.url });
    attach(targetInfo).catch((e) => recorderLog({ attachError: e.message, target: targetInfo.targetId }));
  });
  cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
    if (targetInfo.type === "page") recorderLog({ target: targetInfo.targetId, url: targetInfo.url, title: targetInfo.title });
  });
  cdp.on("Target.targetDestroyed", ({ targetId }) => recorderLog({ destroyed: targetId }));
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  return {
    cdp,
    async stop() {
      for (const sessionId of sessions.keys()) await cdp.send("Page.stopScreencast", {}, sessionId).catch(() => {});
      cdp.close();
      return [...sessions.values()].map((s) => ({ targetId: s.targetId, frames: s.seq, dir: s.dir }));
    },
  };
}

function runClaude(targetId) {
  const server = mode === "halfdome"
    ? { command: process.execPath, args: [join(ROOT, "src/tab-server.mjs")], env: { AGENT_TAB_PORT: String(port), AGENT_TAB_TARGET: targetId, AGENT_TAB_LOG: join(dir, "tools.jsonl"), AGENT_TAB_APPROVAL_URL: approvalUrl } }
    : { command: "npx", args: ["-y", PLAYWRIGHT_MCP, "--cdp-endpoint", `http://127.0.0.1:${port}`, "--output-dir", join(dir, "playwright")], env: {} };
  const config = join(dir, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { browser: server } }, null, 1));
  const args = ["-p", PROMPT, "--model", MODEL, "--output-format", "stream-json", "--verbose", "--system-prompt", SYSTEM, "--tools", "", "--mcp-config", config,
    "--strict-mcp-config", "--allowedTools", "mcp__browser__*", "--setting-sources", "", "--no-session-persistence"];
  writeFileSync(join(dir, "command.json"), JSON.stringify({ cmd: "claude", args }, null, 1));
  return new Promise((done) => {
    const spawnedAt = Date.now();
    const child = spawn("claude", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    let result = null;
    let initAt = null;
    let model = null;
    const timer = setTimeout(() => child.kill(), 300_000);
    child.stdout.on("data", (chunk) => {
      const at = Date.now();
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        appendFileSync(join(dir, "stream.jsonl"), `${JSON.stringify({ at, line })}\n`);
        try {
          const event = JSON.parse(line);
          if (event.type === "system" && event.subtype === "init") {
            initAt = at;
            model = event.model ?? null;
          }
          if (event.type === "assistant") {
            for (const part of event.message?.content ?? []) if (part.type === "tool_use") process.stdout.write(`  ${((at - spawnedAt) / 1000).toFixed(1)}s ${part.name.replace(/^mcp__browser__/, "")} ${JSON.stringify(part.input).slice(0, 90)}\n`);
          }
          if (event.type === "result") result = event;
        } catch {}
      }
    });
    child.stderr.on("data", (chunk) => appendFileSync(join(dir, "stderr.log"), chunk));
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ spawnedAt, initAt, closedAt: Date.now(), exitCode: code, model, result });
    });
  });
}

const meta = {
  label, mode, take: Number(flags.take), port, prompt: PROMPT, system: SYSTEM, requestedModel: MODEL, playwrightMcp: mode === "playwright" ? PLAYWRIGHT_MCP : null,
  tabServerHash: fileHash(join(ROOT, "src/tab-server.mjs")), pageHash: fileHash(join(ROOT, "src/page.mjs")), startedAt: new Date().toISOString(),
};
console.log(`${label}: launching Half Dome Recorder on port ${port}`);
const browser = await launchBrowser({ kind: "halfdome", app: APP, hidden: true, port });
meta.browserPid = browser.pid;
let recorder = null;
try {
  await sleep(4000);
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  meta.engine = version.Browser;
  meta.initialTargets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).map((t) => ({ id: t.id, type: t.type, url: t.url }));
  recorder = await startRecorder();
  let targetId = null;
  if (mode === "halfdome") {
    ({ targetId } = await recorder.cdp.send("Target.createTarget", { url: "about:blank" }));
    meta.agentTarget = targetId;
  }
  await sleep(1500);
  console.log(`${label}: running claude`);
  const run = await runClaude(targetId);
  await sleep(1500);
  meta.recordings = await recorder.stop();
  recorder = null;
  const r = run.result ?? {};
  const u = r.usage ?? {};
  Object.assign(meta, {
    spawnedAt: run.spawnedAt, initAt: run.initAt, closedAt: run.closedAt, resultModel: run.model, exitCode: run.exitCode,
    answer: r.result ?? null, isError: r.is_error ?? true, numTurns: r.num_turns ?? null, durationMs: r.duration_ms ?? null, durationApiMs: r.duration_api_ms ?? null,
    costUsd: r.total_cost_usd ?? null, usage: u, modelUsage: r.modelUsage ?? null,
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0,
  });
  console.log(`${label}: ${meta.isError ? "FAILED" : "done"} · ${meta.numTurns} turns · ${meta.inputTokens.toLocaleString()} in · $${(meta.costUsd ?? 0).toFixed(3)} · ${((run.closedAt - (run.initAt ?? run.spawnedAt)) / 1000).toFixed(1)} s from init`);
  console.log(`${label}: ${String(meta.answer).slice(0, 300)}`);
} catch (e) {
  meta.error = e.stack ?? String(e);
  console.error(`${label}: ERROR ${e.message}`);
} finally {
  if (recorder) meta.recordings = await recorder.stop().catch(() => null);
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta, null, 1));
  await browser.close().catch(() => {});
  approvals.close();
}
