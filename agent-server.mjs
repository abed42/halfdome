#!/usr/bin/env node
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { connectBrowser, sleep } from "./src/cdp.mjs";
import { confirmCreditsPurchase, consumeCredit, createCreditsCheckout, creditsStatus } from "./src/credits.mjs";

const HELP = `Half Dome agent runner: one agent per tab, followed and steered from Half Dome's agent panel.

Opening /ask?id=…&task=…&token=… in a tab (the Half Dome Agent plugin's "✦ Ask agent" command-bar result) starts a
headless Claude Code in that tab with the Half Dome tab tools, plus Keenable when .env has a key. The plugin's panel
follows every task live over /events, answers purchase approvals and sends follow-ups. With no panel open, a purchase
asks in a macOS dialog, or is declined when HALFDOME_APPROVAL_FALLBACK=decline.

  node agent-server.mjs [--port 47321] [--cdp <DevTools port>] [--model sonnet]

Without --cdp it finds the DevTools port of a running Half Dome Agent. Env: HALFDOME_RUNNER_PORT,
HALFDOME_APPROVAL_FALLBACK (dialog|decline), HALFDOME_RUNS_DIR (default ~/.halfdome/agent-runs), HALFDOME_NOTIFY=0,
HALFDOME_AGENT_MODEL, HALFDOME_FREE_TASKS and HALFDOME_CREDITS_FILE. The token is HALFDOME_AGENT_TOKEN in .env.`;

const { values: flags } = parseArgs({
  options: {
    port: { type: "string" },
    http: { type: "string" },
    cdp: { type: "string" },
    devtools: { type: "string" },
    model: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = join(here, ".env");
if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const PORT = Number(flags.port ?? flags.http ?? process.env.HALFDOME_RUNNER_PORT ?? 47321);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error("--port needs a TCP port number.");
  process.exit(2);
}
const FIXED_CDP = Number(flags.cdp ?? flags.devtools) || null;
const MODEL = flags.model ?? process.env.HALFDOME_AGENT_MODEL ?? "sonnet";
const APPROVAL_FALLBACK = process.env.HALFDOME_APPROVAL_FALLBACK === "decline" ? "decline" : "dialog";
const NOTIFY = process.env.HALFDOME_NOTIFY !== "0";
const KEENABLE_KEY = process.env.KEENABLE_API_KEY?.trim() || null;
const RUNS = process.env.HALFDOME_RUNS_DIR || join(homedir(), ".halfdome", "agent-runs");
const PANEL_DIR = join(here, "panel");
const PANEL_FILES = { "/panel.js": "text/javascript; charset=utf-8", "/panel.css": "text/css; charset=utf-8" };
const TOKEN = agentToken();
mkdirSync(RUNS, { recursive: true });

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KEPT_TASKS = 20;
const PROMPT_LIMIT = 4000;
const BODY_LIMIT = 65536;
const APPROVAL_WAIT = 290000;
const EXIT_GRACE = 8000;
const TERMINAL = new Set(["done", "failed", "stopped"]);
const OWN_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const OWN_ORIGINS = new Set([...OWN_HOSTS].map((host) => `http://${host}`));
const SECRET_ENV = /^(CREEM_|KEENABLE_|HALFDOME_AGENT_TOKEN$)/;

const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;

function agentToken() {
  const saved = process.env.HALFDOME_AGENT_TOKEN?.trim();
  if (saved) {
    if (saved.length >= 32) return saved;
    console.error("HALFDOME_AGENT_TOKEN in .env is shorter than 32 characters: replace it with 32 or more random hex characters.");
    process.exit(2);
  }
  const created = randomBytes(24).toString("hex");
  const before = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  appendFileSync(ENV_FILE, `${before && !before.endsWith("\n") ? "\n" : ""}HALFDOME_AGENT_TOKEN=${created}\n`, { mode: 0o600 });
  console.log("Created HALFDOME_AGENT_TOKEN in .env. Rebuild the Half Dome Agent plugin so its panel uses it.");
  return created;
}

const SYSTEM = [
  "You are a browsing agent working in one live tab of Half Dome, a web browser, for the person who asked. They follow your progress in a side panel.",
  "Narrate for them: before your first step, and again whenever your plan changes, write one short plain sentence about what you found and what you'll do next, for example \"Found white Air Force 1 '07 at Escape Sport for €109. Choosing size 42.\" Write nothing else between steps.",
  "The tab tools (go, look, find, scroll, click, type) act in the tab: use them to open pages, click, type, fill forms and check out. The person may already be signed in there. On every tab tool call pass step: a few words for the person watching, such as \"Opening skroutz.gr\", \"Choosing size 42\" or \"Adding to cart\".",
  KEENABLE_KEY ? "Keenable (search_web_pages, fetch_page_content) searches the web and reads public pages without opening them: use it to find where to go or to read, and the tab to act." : "",
  "When shopping, check that the product title matches the request exactly (model, colour, kind such as sneaker rather than boot, and size) before adding it to the cart. Add it once, then open the cart to confirm it holds the right item, size and price.",
  "The button that places an order or pays asks the person to approve it first, so when checkout is ready just click it and report what they decided. If they decline, stop.",
  "Never type passwords or card details; if a step needs them, stop and tell the person. If a cookie banner asks, decline non-essential cookies. If a CAPTCHA or bot check appears, stop and say so.",
  "Take the fewest steps that finish the task. When done, reply in one or two plain sentences with what you did and anything the person must do next.",
].filter(Boolean).join(" ");

const appleString = (text) => `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const notify = (title, message) => NOTIFY && execFile("osascript", ["-e", `display notification ${appleString(String(message).slice(0, 220))} with title ${appleString(title)}`], () => {});

function approveInDialog(request) {
  const lines = [`The agent wants to click “${request.label || "?"}”.`, request.url ? `\n${request.url}` : "", ...request.details.slice(0, 8).map((line) => `\n• ${line}`)].join("");
  const script = `display dialog ${appleString(`${lines}\n\nPlace this order?`)} with title "Half Dome Agent" buttons {"Don't buy", "Place order"} default button "Don't buy" cancel button "Don't buy" with icon caution giving up after 280`;
  return new Promise((resolve) => {
    execFile("osascript", ["-e", script], (error, stdout) => {
      const approved = !error && /button returned:Place order/.test(stdout) && !/gave up:true/.test(stdout);
      resolve(approved ? { approved: true } : { approved: false, reason: "the person declined" });
    });
  });
}

const clip = (text, limit) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};
const quoted = (text, limit = 48) => `“${clip(text, limit)}”`;
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const newTaskId = () => `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

function hostOf(address) {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) ? url.hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

function withoutToken(address) {
  try {
    const url = new URL(address);
    if (!url.searchParams.has("token")) return address;
    url.searchParams.delete("token");
    return url.href;
  } catch {
    return address;
  }
}

function isRunnerPage(address) {
  try {
    return OWN_HOSTS.has(new URL(address).host);
  } catch {
    return false;
  }
}

async function answersDevtools(port) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}

async function detectDevtoolsPort() {
  let pids = [];
  try {
    pids = execFileSync("pgrep", ["-f", "Half Dome Agent.app/Contents/MacOS/HalfDome"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return null;
  }
  for (const pid of pids) {
    let lines = [];
    try {
      lines = execFileSync("lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n").slice(1);
    } catch {
      continue;
    }
    for (const line of lines) {
      const port = Number(line.split(/\s+/)[8]?.split(":").pop());
      if (port && (await answersDevtools(port))) return port;
    }
  }
  return null;
}

let detectedCdp = null;
async function cdpPort() {
  if (FIXED_CDP) return FIXED_CDP;
  if (detectedCdp && (await answersDevtools(detectedCdp))) return detectedCdp;
  detectedCdp = await detectDevtoolsPort();
  if (!detectedCdp) throw new Error("no Half Dome Agent with a DevTools port is running");
  return detectedCdp;
}

async function targetsOf(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) })).json();
}

async function openTab(port, url) {
  let lastError = null;
  for (const extra of [{}, { newWindow: true }]) {
    let browser = null;
    try {
      browser = await connectBrowser(port);
      const { targetId } = await browser.send("Target.createTarget", { url, ...extra });
      for (const end = Date.now() + 5000; Date.now() < end; await sleep(150)) {
        const target = (await targetsOf(port)).find((t) => t.id === targetId);
        if (target) return target;
      }
      return { id: targetId, url, title: "" };
    } catch (e) {
      lastError = e;
    } finally {
      browser?.close();
    }
  }
  throw lastError;
}

async function findAskingTab(port, id) {
  const asked = (target) => {
    if (target.type !== "page") return false;
    try {
      const url = new URL(target.url);
      return OWN_HOSTS.has(url.host) && url.pathname === "/ask" && url.searchParams.get("id") === id;
    } catch {
      return false;
    }
  };
  for (const end = Date.now() + 10000; Date.now() < end; await sleep(200)) {
    const target = (await targetsOf(port)).find(asked);
    if (target) return target;
  }
  return null;
}

function describeStep(name, input, tabHost) {
  const [, server = "", tool = name] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  const given = typeof input.step === "string" ? clip(input.step, 80) : "";
  if (server === "tab") {
    const fallback = {
      go: `Opening ${hostOf(input.url) || clip(input.url, 60)}`,
      find: `Looking for ${quoted(input.query)}`,
      look: "Reading the page",
      scroll: "Scrolling",
      click: "Clicking",
      type: `Typing ${quoted(input.text)}`,
    };
    const host = tool === "go" ? hostOf(input.url) : tabHost;
    return { tool, label: given || fallback[tool] || clip(tool.replace(/_/g, " "), 40), host, given: Boolean(given) };
  }
  if (/search/i.test(tool)) return { tool, label: given || `Searching the web for ${quoted(input.query ?? input.q)}`, host: "", given: Boolean(given) };
  if (/fetch|read|content/i.test(tool)) {
    const host = hostOf(input.url ?? (Array.isArray(input.urls) ? input.urls[0] : ""));
    return { tool, label: given || `Reading ${host || "a page"}`, host, given: Boolean(given) };
  }
  return { tool, label: given || clip(tool.replace(/_/g, " "), 40), host: "", given: Boolean(given) };
}

const blocks = (content) => (Array.isArray(content) ? content : []);
const resultText = (content) => (typeof content === "string" ? content : blocks(content).map((part) => (part?.type === "text" ? part.text : "")).join("\n"));

const tasks = new Map();
const runtime = new Map();
const panels = new Set();
const seenOrigins = new Set();

const recentTasks = () => [...tasks.values()].slice(-KEPT_TASKS);
const elapsed = (task) => `${((Date.now() - task.startedAt) / 1000).toFixed(1)}s`;

function sendEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const res of panels) sendEvent(res, event, data);
}

function credits() {
  try {
    return creditsStatus();
  } catch (e) {
    console.error(`agent credits unreadable: ${e.message}`);
    return { freeLeft: 0, purchased: 0, total: 0 };
  }
}

let lastCredits = JSON.stringify(credits());
function creditsChanged() {
  const now = credits();
  const text = JSON.stringify(now);
  if (text !== lastCredits) {
    lastCredits = text;
    broadcast("credits", now);
  }
  return now;
}

function save(task) {
  try {
    writeFileSync(join(runtime.get(task.id).dir, "task.json"), `${JSON.stringify(task, null, 2)}\n`);
  } catch {}
}

function changed(task) {
  const rt = runtime.get(task.id);
  if (rt && rt.savedStatus !== task.status) {
    rt.savedStatus = task.status;
    save(task);
  }
  broadcast("task", task);
}

function forgetOldTasks() {
  let surplus = tasks.size - KEPT_TASKS;
  for (const [id, task] of tasks) {
    if (surplus <= 0) break;
    if (!TERMINAL.has(task.status)) continue;
    tasks.delete(id);
    runtime.delete(id);
    surplus -= 1;
  }
}

function createTask({ id, prompt, origin, previous = null }) {
  const task = { id, prompt, status: "starting", startedAt: Date.now(), tab: { url: "", title: "", host: "" }, items: [] };
  const rt = {
    dir: join(RUNS, id),
    tag: `[${id.slice(-4)}]`,
    origin,
    previous,
    previousTarget: previous ? (runtime.get(previous.id)?.targetId ?? null) : null,
    cdp: null,
    targetId: null,
    child: null,
    exited: false,
    forcedExit: false,
    exitTimer: null,
    approval: null,
    stopped: false,
    steps: new Map(),
    toolCalls: 0,
    result: null,
    unwatch: null,
    savedStatus: null,
  };
  mkdirSync(rt.dir, { recursive: true });
  tasks.set(id, task);
  runtime.set(id, rt);
  forgetOldTasks();
  console.log(`\n${bold(`${rt.tag} ${origin === "ask" ? "Ask agent" : previous ? "Follow-up" : "New task"}:`)} ${clip(prompt, 200)}`);
  changed(task);
  return task;
}

function setTab(task, target) {
  const url = withoutToken(String(target.url ?? ""));
  const title = target.title && target.title !== target.url ? String(target.title) : "";
  if (url === task.tab.url && title === task.tab.title) return;
  task.tab = { url, title, host: hostOf(url) };
  if (!TERMINAL.has(task.status)) changed(task);
}

function watchTab(task) {
  const rt = runtime.get(task.id);
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const target = (await targetsOf(rt.cdp)).find((t) => t.id === rt.targetId);
      if (target) setTab(task, target);
    } catch {
    } finally {
      busy = false;
    }
  }, 1500);
  return () => clearInterval(timer);
}

async function begin(task, locate) {
  const rt = runtime.get(task.id);
  try {
    rt.cdp = await cdpPort();
    const target = await locate(rt.cdp);
    if (rt.stopped || TERMINAL.has(task.status)) return;
    if (!target) return finish(task, "failed", { error: "Couldn't find the tab that asked." });
    rt.targetId = target.id;
    setTab(task, target);
    await launch(task);
  } catch (e) {
    finish(task, "failed", { error: `The agent couldn't start: ${e.message}.` });
  }
}

async function launch(task) {
  const rt = runtime.get(task.id);
  if (rt.stopped || TERMINAL.has(task.status)) return;
  if (!consumeCredit()) {
    task.status = "needs-credits";
    changed(task);
    creditsChanged();
    console.log(`  ${dim(`${rt.tag} out of agent tasks: waiting for a credits purchase`)}`);
    return;
  }
  creditsChanged();
  task.status = "working";
  task.startedAt = Date.now();
  changed(task);
  rt.unwatch = watchTab(task);
  runClaude(task);
}

async function resumeWaiting() {
  for (const task of [...tasks.values()]) {
    if (task.status !== "needs-credits") continue;
    if (credits().total <= 0) return;
    const rt = runtime.get(task.id);
    try {
      rt.cdp = await cdpPort();
      const target = (await targetsOf(rt.cdp)).find((t) => t.id === rt.targetId) ?? (await openTab(rt.cdp, "about:blank"));
      rt.targetId = target.id;
      setTab(task, target);
      console.log(`  ${dim(`${rt.tag} credits added: starting`)}`);
      await launch(task);
    } catch (e) {
      finish(task, "failed", { error: `The agent couldn't start: ${e.message}.` });
    }
  }
}

function promptFor(task) {
  const { previous } = runtime.get(task.id);
  const url = task.tab.url;
  const where =
    !url || url === "about:blank"
      ? "The tab is blank, so start by opening the site you need."
      : isRunnerPage(url)
        ? "The tab shows Half Dome's agent page, so start by opening the site you need."
        : `The tab is on ${url}.`;
  const earlier = previous
    ? [`Earlier in this tab the person asked: ${JSON.stringify(previous.prompt)}`, previous.answer ? `You replied: ${JSON.stringify(previous.answer)}` : previous.error ? `That ended early: ${previous.error}` : "", "Now they follow up."]
        .filter(Boolean)
        .join("\n")
    : "";
  return [earlier, where, `Task: ${task.prompt}`].filter(Boolean).join("\n\n");
}

function childrenOf(pid) {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

const treeOf = (pid) => [pid, ...childrenOf(pid).flatMap(treeOf)];

function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

function killTree(pid) {
  if (!pid) return;
  const pids = treeOf(pid);
  signalAll([...pids, -pid], "SIGTERM");
  setTimeout(() => signalAll([...pids, -pid], "SIGKILL"), 3000).unref();
}

function runClaude(task) {
  const rt = runtime.get(task.id);
  const config = join(rt.dir, "mcp.json");
  const servers = {
    tab: {
      command: process.execPath,
      args: [join(here, "src/tab-server.mjs")],
      env: {
        AGENT_TAB_PORT: String(rt.cdp),
        AGENT_TAB_TARGET: rt.targetId,
        AGENT_TAB_LOG: join(rt.dir, "tools.jsonl"),
        AGENT_TAB_APPROVAL_URL: `http://127.0.0.1:${PORT}/approve?${new URLSearchParams({ task: task.id, token: TOKEN })}`,
        AGENT_TAB_APPROVAL_TOKEN: TOKEN,
        AGENT_TAB_TASK_ID: task.id,
      },
    },
  };
  if (KEENABLE_KEY) servers.keenable = { type: "http", url: "https://api.keenable.ai/mcp", headers: { "X-API-Key": KEENABLE_KEY } };
  writeFileSync(config, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  const args = ["-p", "--model", MODEL, "--output-format", "stream-json", "--verbose", "--system-prompt", SYSTEM, "--tools", "", "--mcp-config", config, "--strict-mcp-config",
    "--allowedTools", "mcp__tab__*", ...(KEENABLE_KEY ? ["mcp__keenable__*"] : []), "--setting-sources", "", "--no-session-persistence"];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRET_ENV.test(key)));
  const stream = join(rt.dir, "stream.jsonl");
  const forget = () => rmSync(config, { force: true });
  let child;
  try {
    child = spawn("claude", args, { cwd: RUNS, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  } catch (e) {
    forget();
    return finish(task, "failed", { error: `Claude Code couldn't start: ${e.message}.` });
  }
  rt.child = child;
  child.stdin.on("error", () => {});
  child.stdin.end(promptFor(task));
  let buffer = "";
  let stderrTail = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      try {
        appendFileSync(stream, `${line}\n`);
      } catch {}
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      try {
        onEvent(task, event);
      } catch (e) {
        console.error(`stream event failed: ${e.message}`);
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => {
    stderrTail = `${stderrTail}${text}`.slice(-600);
    process.stderr.write(dim(text));
  });
  child.on("error", (e) => {
    forget();
    finish(task, "failed", { error: e.code === "ENOENT" ? "Claude Code isn't installed here: there's no claude command on PATH." : `Claude Code couldn't start: ${e.message}.` });
  });
  child.on("close", (code, signal) => {
    rt.exited = true;
    clearTimeout(rt.exitTimer);
    forget();
    signalAll([-child.pid], "SIGTERM");
    concludeRun(task, { code, signal, stderrTail });
  });
}

function onEvent(task, event) {
  const rt = runtime.get(task.id);
  if (TERMINAL.has(task.status)) return;
  if (event.type === "system" && event.subtype === "init") {
    const down = blocks(event.mcp_servers).filter((s) => s?.status !== "connected").map((s) => `${s?.name} (${s?.status})`);
    if (down.length) console.log(`  ${dim(rt.tag)} ${red(`MCP not connected: ${down.join(", ")}`)}`);
    return;
  }
  if (event.type === "assistant") {
    let any = false;
    for (const part of blocks(event.message?.content)) {
      if (part?.type === "text") {
        const text = String(part.text ?? "").trim();
        if (!text) continue;
        task.items.push({ kind: "text", text });
        console.log(`  ${dim(rt.tag)} ${clip(text, 200)}`);
        any = true;
      } else if (part?.type === "tool_use") {
        rt.toolCalls += 1;
        const { tool, label, host, given } = describeStep(String(part.name ?? ""), part.input ?? {}, task.tab.host);
        const item = { kind: "step", id: String(part.id), tool, label, ...(host ? { host } : {}), status: "running", startedAt: Date.now() };
        task.items.push(item);
        rt.steps.set(item.id, { item, given });
        console.log(`  ${dim(`${rt.tag} ${elapsed(task)}`)}  ${label}`);
        any = true;
      }
    }
    if (any) changed(task);
    return;
  }
  if (event.type === "user") {
    let any = false;
    for (const part of blocks(event.message?.content)) {
      if (part?.type !== "tool_result") continue;
      const step = rt.steps.get(String(part.tool_use_id));
      if (!step || step.item.status !== "running") continue;
      const text = resultText(part.content);
      step.item.status = part.is_error ? "failed" : "done";
      step.item.ms = Date.now() - step.item.startedAt;
      const clicked = /^(?:Not clicked: |Clicked )"(.*?)"/.exec(text.split("\n")[0] ?? "");
      if (step.item.tool === "click" && !step.given && clicked?.[1]) step.item.label = `Clicking ${quoted(clicked[1], 60)}`;
      if (part.is_error) console.log(`  ${dim(rt.tag)} ${red(`${step.item.label} failed: ${clip(text, 160)}`)}`);
      any = true;
    }
    if (any) changed(task);
    return;
  }
  if (event.type === "result") {
    rt.result = event;
    rt.exitTimer = setTimeout(() => {
      if (rt.exited || !rt.child) return;
      rt.forcedExit = true;
      killTree(rt.child.pid);
    }, EXIT_GRACE);
  }
}

function summaryOf(task, result) {
  const usage = result.usage ?? {};
  return {
    seconds: Math.max(0, Math.round((Date.now() - task.startedAt) / 1000)),
    toolCalls: runtime.get(task.id).toolCalls,
    costUsd: Number(result.total_cost_usd ?? 0),
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
  };
}

function concludeRun(task, { code, signal, stderrTail }) {
  const rt = runtime.get(task.id);
  if (!rt || rt.stopped) return finish(task, "stopped");
  const result = rt.result;
  if (result) {
    const answer = String(result.result ?? "").trim();
    const summary = summaryOf(task, result);
    if (!result.is_error && (code === 0 || rt.forcedExit)) return finish(task, "done", { answer, summary });
    const error = result.is_error
      ? result.subtype === "error_max_turns"
        ? "The agent ran out of turns before it finished."
        : clip(answer || `Claude Code reported ${result.subtype ?? "an error"}`, 300)
      : `Claude Code exited with code ${code}.`;
    return finish(task, "failed", { answer: result.is_error ? undefined : answer, summary, error });
  }
  const why = code ? ` (exit code ${code})` : signal ? ` (${signal})` : "";
  const detail = clip(stderrTail.trim().split("\n").pop() ?? "", 200);
  finish(task, "failed", { error: `The agent stopped before it finished${why}.${detail ? ` ${detail}` : ""}` });
}

function finish(task, status, { answer, summary, error } = {}) {
  if (TERMINAL.has(task.status)) return;
  const rt = runtime.get(task.id);
  task.status = status;
  task.endedAt = Date.now();
  if (answer) task.answer = answer;
  if (summary) task.summary = summary;
  if (error) task.error = error;
  for (const item of task.items) {
    if (item.kind !== "step" || item.status !== "running") continue;
    item.status = status === "done" ? "done" : "failed";
    item.ms = task.endedAt - item.startedAt;
  }
  rt?.unwatch?.();
  if (rt) rt.unwatch = null;
  rt?.approval?.answer({ approved: false, reason: status === "stopped" ? "the person stopped the agent" : "the task ended" });
  delete task.approval;
  changed(task);
  const tag = rt?.tag ?? `[${task.id.slice(-4)}]`;
  if (status === "done") {
    const s = task.summary;
    const stats = s ? `${s.seconds} s · ${s.toolCalls} steps · $${s.costUsd.toFixed(2)} · ${s.inputTokens.toLocaleString()} input / ${s.outputTokens.toLocaleString()} output tokens` : "";
    console.log(`\n${green(bold(`${tag} ${task.answer || "Done."}`))}${stats ? `\n  ${dim(stats)}` : ""}\n`);
    notify("Half Dome Agent", task.answer || "Done.");
  } else if (status === "failed") {
    console.log(`\n${bold(red(`${tag} ${task.error || "The agent couldn't finish."}`))}\n`);
    notify("Half Dome Agent", task.error || "The agent couldn't finish.");
  } else console.log(`\n${bold(`${tag} stopped`)}\n`);
}

function stop(task) {
  const rt = runtime.get(task.id);
  if (!rt || TERMINAL.has(task.status)) return false;
  rt.stopped = true;
  if (rt.child && !rt.exited) killTree(rt.child.pid);
  finish(task, "stopped");
  return true;
}

async function stopAndWait(task) {
  const rt = runtime.get(task.id);
  const child = rt?.child;
  const running = child && !rt.exited;
  if (!stop(task) || !running) return;
  await Promise.race([new Promise((resolve) => child.once("close", resolve)), sleep(4000)]);
}

function askPanel(task, request) {
  const rt = runtime.get(task.id);
  rt.approval?.answer({ approved: false, reason: "a newer purchase request replaced this one" });
  return new Promise((resolve) => {
    let timer = null;
    const approval = {
      answer(decision) {
        if (rt.approval !== approval) return false;
        rt.approval = null;
        clearTimeout(timer);
        if (!TERMINAL.has(task.status)) {
          delete task.approval;
          task.status = "working";
          changed(task);
        }
        resolve(decision);
        return true;
      },
    };
    timer = setTimeout(() => approval.answer({ approved: false, reason: "no one answered in the panel within 5 minutes" }), APPROVAL_WAIT);
    rt.approval = approval;
    task.approval = request;
    task.status = "needs-approval";
    changed(task);
  });
}

function soleActiveTask() {
  const active = [...tasks.values()].filter((t) => t.status === "working" || t.status === "needs-approval");
  return active.length === 1 ? active[0] : null;
}

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

function page(res, status, { heading, line, quote = "" }) {
  const nonce = randomBytes(12).toString("base64");
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(quote ? `Agent · ${clip(quote, 60)}` : heading)}</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#f5f3f0;--card:#fff;--ink:#1e1c1a;--soft:#78716b;--line:#e8e3dd;--chip:#f1eeea}
@media (prefers-color-scheme:dark){:root{--bg:#191817;--card:#232220;--ink:#f2efeb;--soft:#a59f98;--line:#34322f;--chip:#2c2a28}}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{width:min(520px,calc(100vw - 48px));background:var(--card);border:1px solid var(--line);border-radius:18px;padding:26px 28px;box-shadow:0 12px 40px rgba(0,0,0,.06)}
h1{margin:0 0 12px;font-size:19px;font-weight:650;letter-spacing:-.01em}.task{margin:0 0 14px;padding:10px 14px;border-radius:12px;background:var(--chip);overflow-wrap:anywhere}p{margin:0;color:var(--soft)}
</style></head><body><main><h1>${escapeHtml(heading)}</h1>${quote ? `<p class="task">${escapeHtml(quote)}</p>` : ""}<p>${escapeHtml(line)}</p></main>
<script nonce="${nonce}">(()=>{const u=new URL(location.href);if(u.searchParams.has("token")){u.searchParams.delete("token");history.replaceState(history.state,"",u.pathname+u.search+u.hash)}})()</script></body></html>`);
}

function readJson(req, res) {
  return new Promise((resolve) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > BODY_LIMIT) {
        json(res, 413, { error: "The body is too large." });
        req.destroy();
        resolve(null);
      }
    });
    req.on("end", () => {
      try {
        const value = body.trim() ? JSON.parse(body) : {};
        resolve(value && typeof value === "object" && !Array.isArray(value) ? value : {});
      } catch {
        json(res, 400, { error: "The body isn't valid JSON." });
        resolve(null);
      }
    });
    req.on("close", () => resolve(null));
  });
}

function tokenOk(req, url) {
  const given = Buffer.from(String(req.headers["x-halfdome-token"] ?? url.searchParams.get("token") ?? ""));
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function originKind(origin) {
  if (!origin) return "none";
  if (OWN_ORIGINS.has(origin)) return "own";
  if (/^https?:/i.test(origin)) return "web";
  return "app";
}

function refuse(res, message, asPage) {
  if (asPage) return page(res, 403, { heading: "This agent link can't be used", line: `${message} Ask again from Half Dome's command bar.` });
  json(res, 403, { error: message, approved: false, reason: message });
}

function ask(url, res) {
  const id = url.searchParams.get("id");
  const prompt = clip(url.searchParams.get("task") ?? "", PROMPT_LIMIT);
  if (!id) {
    url.searchParams.set("id", newTaskId());
    res.writeHead(302, { location: `${url.pathname}${url.search}`, "referrer-policy": "no-referrer", "cache-control": "no-store" });
    return res.end();
  }
  if (!ID.test(id)) return page(res, 400, { heading: "That agent link isn't valid", line: "Ask again from Half Dome's command bar." });
  if (!prompt) return page(res, 400, { heading: "Nothing to do yet", line: "Type a task in Half Dome's command bar and pick ✦ Ask agent." });
  let task = tasks.get(id);
  const fresh = !task;
  if (fresh) task = createTask({ id, prompt, origin: "ask" });
  const outOfCredits = task.status === "needs-credits" || (fresh && credits().total <= 0);
  page(res, 200, outOfCredits ? { heading: "✦ Out of agent tasks", line: "Get more in the panel →", quote: task.prompt } : { heading: "✦ On it", line: "Follow along in the panel →", quote: task.prompt });
  if (fresh) begin(task, (port) => findAskingTab(port, id));
}

function events(req, res) {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
  res.write("retry: 2000\n\n");
  sendEvent(res, "snapshot", { tasks: recentTasks(), credits: creditsChanged() });
  panels.add(res);
  console.log(dim(`  panel connected (${panels.size} open)`));
  const forget = () => {
    if (!panels.delete(res)) return;
    console.log(dim(`  panel disconnected (${panels.size} open)`));
  };
  req.on("close", forget);
  res.on("error", forget);
}

async function newTask(req, res) {
  const body = await readJson(req, res);
  if (!body) return;
  const prompt = clip(typeof body.task === "string" ? body.task : "", PROMPT_LIMIT);
  if (!prompt) return json(res, 400, { error: "task is empty" });
  const previous = typeof body.tabOf === "string" ? (tasks.get(body.tabOf) ?? null) : null;
  const task = createTask({ id: newTaskId(), prompt, origin: "panel", previous });
  const { previousTarget } = runtime.get(task.id);
  json(res, 200, { id: task.id });
  begin(task, async (port) => {
    if (previous && !TERMINAL.has(previous.status)) await stopAndWait(previous);
    if (previousTarget) {
      const target = (await targetsOf(port)).find((t) => t.id === previousTarget);
      if (target) return target;
    }
    return openTab(port, "about:blank");
  });
}

async function approve(req, url, res) {
  const body = await readJson(req, res);
  if (!body) return;
  const request = {
    label: clip(body.label, 120),
    url: withoutToken(typeof body.url === "string" ? body.url : ""),
    details: (Array.isArray(body.details) ? body.details : []).slice(0, 12).map((line) => clip(line, 200)),
  };
  const task = tasks.get(String(body.task ?? url.searchParams.get("task") ?? "")) ?? soleActiveTask();
  const tag = task ? runtime.get(task.id).tag : "[----]";
  const viaPanel = Boolean(task && !TERMINAL.has(task.status) && panels.size > 0);
  console.log(`  ${bold(`${tag} purchase: ${quoted(request.label || "?", 80)}`)} ${dim(viaPanel ? "· asking in the panel" : APPROVAL_FALLBACK === "decline" ? "· no panel open: declined" : "· no panel open: asking in a dialog")}`);
  const decision = viaPanel
    ? await askPanel(task, request)
    : APPROVAL_FALLBACK === "decline"
      ? { approved: false, reason: "no one had the agent panel open to approve it" }
      : await approveInDialog(request);
  console.log(`  ${dim(tag)} ${decision.approved ? green("purchase approved") : red(`purchase declined: ${decision.reason ?? "declined"}`)}`);
  json(res, 200, decision);
}

async function taskAction(req, res, id, action) {
  const task = tasks.get(id);
  if (action === "stop") {
    req.resume();
    if (!task) return json(res, 404, { error: "No such task." });
    return json(res, 200, { ok: true, stopped: stop(task) });
  }
  const body = await readJson(req, res);
  if (!body) return;
  if (!task) return json(res, 404, { error: "No such task." });
  if (typeof body.approve !== "boolean") return json(res, 400, { error: "approve must be true or false" });
  const approval = runtime.get(id)?.approval;
  if (!approval) return json(res, 409, { error: "Nothing is waiting for approval." });
  approval.answer(body.approve ? { approved: true } : { approved: false, reason: "the person declined in the panel" });
  json(res, 200, { ok: true });
}

async function checkout(req, res) {
  req.resume();
  let made;
  try {
    made = await createCreditsCheckout({ returnUrl: `http://localhost:${PORT}/credits/return` });
  } catch (e) {
    console.error(red(`  credits checkout failed: ${e.message}`));
    return json(res, 502, { error: e.message });
  }
  console.log(dim("  opening a CREEM checkout for agent credits"));
  try {
    await openTab(await cdpPort(), made.checkoutUrl);
  } catch (e) {
    console.error(dim(`  couldn't open the checkout in a tab: ${e.message}`));
  }
  json(res, 200, { url: made.checkoutUrl });
}

async function creditsReturn(url, res) {
  let outcome;
  try {
    outcome = await confirmCreditsPurchase(url.searchParams);
  } catch (e) {
    outcome = { ok: false, added: 0, reason: e.message };
  }
  const now = creditsChanged();
  console.log(outcome.ok ? green(`  credits: +${outcome.added} (${outcome.reason}), ${now.total} agent tasks left`) : red(`  credits not added: ${outcome.reason}`));
  if (outcome.ok) page(res, 200, { heading: "Credits added.", line: `You can close this tab. ${now.total} agent tasks left.` });
  else page(res, 400, { heading: "Couldn't add credits", line: `${outcome.reason}.` });
  if (outcome.ok && now.total > 0) resumeWaiting().catch((e) => console.error(`resuming tasks failed: ${e.message}`));
}

function panelFile(path, res) {
  let body;
  try {
    body = readFileSync(join(PANEL_DIR, path.slice(1)));
  } catch {
    res.writeHead(404, { "cache-control": "no-store" });
    return res.end();
  }
  res.writeHead(200, { "content-type": PANEL_FILES[path], "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}

function health() {
  return { ok: true, port: PORT, cdp: FIXED_CDP ?? detectedCdp, tasks: tasks.size, running: [...tasks.values()].filter((t) => !TERMINAL.has(t.status)).length, panels: panels.size };
}

async function route(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  const origin = req.headers.origin;
  const kind = originKind(origin);
  if (origin && !seenOrigins.has(origin)) {
    seenOrigins.add(origin);
    console.log(dim(`  first request from Origin ${origin}: ${kind === "web" ? "refused" : "allowed"}`));
  }
  res.setHeader("vary", "Origin");
  if (!OWN_HOSTS.has(String(req.headers.host ?? ""))) return refuse(res, "That isn't the runner's address.", false);
  if (kind === "web" && path !== "/credits/return") return refuse(res, "Web pages can't use the agent runner.", req.method === "GET" && path === "/ask");
  if (kind === "app" || kind === "own") res.setHeader("access-control-allow-origin", origin);
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-headers": "X-Halfdome-Token, Content-Type",
      "access-control-allow-methods": "GET, POST",
      "access-control-max-age": "600",
      ...(req.headers["access-control-request-private-network"] ? { "access-control-allow-private-network": "true" } : {}),
    });
    return res.end();
  }
  if (req.method === "GET" && path === "/health") return json(res, 200, health());
  if (req.method === "GET" && path === "/credits/return") return creditsReturn(url, res);
  if (req.method === "GET" && PANEL_FILES[path]) return panelFile(path, res);
  if (!tokenOk(req, url)) return refuse(res, "Missing or wrong token.", req.method === "GET" && path === "/ask");
  if (req.method === "GET" && path === "/ask") return ask(url, res);
  if (req.method === "GET" && path === "/events") return events(req, res);
  if (req.method === "GET" && path === "/tasks") return json(res, 200, { tasks: recentTasks() });
  if (req.method === "POST" && path === "/tasks") return newTask(req, res);
  if (req.method === "POST" && path === "/approve") return approve(req, url, res);
  if (req.method === "GET" && path === "/credits") return json(res, 200, creditsChanged());
  if (req.method === "POST" && path === "/credits/checkout") return checkout(req, res);
  const action = /^\/tasks\/([A-Za-z0-9_-]{1,64})\/(approval|stop)$/.exec(path);
  if (req.method === "POST" && action) return taskAction(req, res, action[1], action[2]);
  req.resume();
  json(res, 404, { error: "Not found." });
}

const server = createServer((req, res) => {
  route(req, res).catch((e) => {
    console.error(`request failed: ${e.message}`);
    if (res.headersSent) return res.end();
    json(res, 500, { error: "The runner hit an error." });
  });
});

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is taken: is a runner already listening there? Pass --port.` : e.message);
  process.exit(1);
});

server.listen(PORT, "127.0.0.1", async () => {
  const cdp = await cdpPort().catch(() => null);
  console.log(`${bold("Half Dome agent runner")} on http://127.0.0.1:${PORT} · DevTools ${cdp ?? "not found yet"}${FIXED_CDP ? "" : " (auto)"} · Keenable ${KEENABLE_KEY ? "on" : "off"} · ${credits().total} agent tasks left`);
  console.log(dim(`Pick “✦ Ask agent” in Half Dome's command bar. Purchases ask in the agent panel, or ${APPROVAL_FALLBACK === "decline" ? "are declined" : "ask in a dialog"} when no panel is open. Runs: ${RUNS}`));
});

setInterval(() => {
  for (const res of panels) res.write(": ping\n\n");
}, 15000).unref();

function shutdown() {
  for (const rt of runtime.values()) if (rt.child && !rt.exited) signalAll([-rt.child.pid, rt.child.pid], "SIGTERM");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
