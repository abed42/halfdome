#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { launchBrowser } from "./src/browser.mjs";
import { listTargets } from "./src/cdp.mjs";
import { openPage } from "./src/page.mjs";

const HELP = `Half Dome agent tab demo: a browser window with one agent tab. Type a task; a headless Claude Code drives the tab
through the Half Dome tab tools (and Keenable for reading, when .env has a key). Clicks that place an order wait for you.

  node demo.mjs [start URL] [--halfdome <path to Half Dome.app>] [--chrome <path>] [--model sonnet] [--no-keenable]

Without --halfdome it uses Chrome with a throwaway profile. Sign in to a site yourself in that window before asking the
agent to buy something: the agent never types passwords or card details.`;

const { values: flags, positionals } = parseArgs({
  options: { halfdome: { type: "string" }, chrome: { type: "string" }, model: { type: "string", default: "sonnet" }, "no-keenable": { type: "boolean" }, task: { type: "string" }, help: { type: "boolean", short: "h" } },
  allowPositionals: true,
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const startUrl = positionals[0] ?? "https://www.skroutz.gr";
const out = join(homedir(), ".halfdome", "runs", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
if (existsSync(join(here, ".env"))) process.loadEnvFile(join(here, ".env"));
const KEENABLE_KEY = flags["no-keenable"] ? null : process.env.KEENABLE_API_KEY || null;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;

const SYSTEM = [
  "You are a browsing agent working in one live browser tab for the person who typed the task.",
  KEENABLE_KEY ? "Keenable (search_web_pages, fetch_page_content) finds and reads public pages without opening them: use it for anything you only need to read." : "",
  "The tab tools (go, look, find, scroll, click, type) act in the tab: use them to click, type, fill forms and check out. The person may already be signed in there.",
  "Never type passwords or card details; if a step needs them, stop and tell the person. If a cookie banner asks, decline non-essential cookies. If a CAPTCHA or bot check appears, stop and say so.",
  "Clicking a button that places an order or pays sends it to the person for approval; if they decline, stop.",
  "Take the fewest steps that complete the task. When done, reply in one or two plain sentences with what you did and anything the person must do next.",
].filter(Boolean).join(" ");

const rl = createInterface({ input: process.stdin, output: process.stdout });
let busy = Promise.resolve();
const approvals = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    const request = JSON.parse(body || "{}");
    const decision = await (busy = busy.then(async () => {
      console.log(`\n${yellow(bold("The agent wants to place an order."))} Button: ${bold(request.label ?? "?")}`);
      console.log(dim(`  ${request.url ?? ""}`));
      for (const line of request.details ?? []) console.log(`  ${line}`);
      const answer = (await rl.question(bold("Approve this purchase? Type yes to place it: "))).trim().toLowerCase();
      return answer === "yes" ? { approved: true } : { approved: false, reason: "the person declined" };
    }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(decision));
  });
});
await new Promise((r) => approvals.listen(0, "127.0.0.1", r));
const approvalUrl = `http://127.0.0.1:${approvals.address().port}/approve`;

console.log(dim(`Opening ${flags.halfdome ? "Half Dome" : "Chrome"} with a throwaway profile…`));
const browser = await launchBrowser(flags.halfdome ? { kind: "halfdome", app: flags.halfdome } : { kind: "chrome", executable: flags.chrome });
let page = await openPage(browser.port, startUrl);
await page.settle();

async function ensurePage() {
  const targets = await listTargets(browser.port).catch(() => []);
  if (targets.some((t) => t.id === page.targetId)) return;
  console.log(dim("The agent tab was closed, so it's opening again…"));
  page = await openPage(browser.port, startUrl);
  await page.settle();
}

function describe(name, input) {
  if (name.startsWith("mcp__keenable__")) return `keenable ${name.slice(15).replace(/_/g, " ")}: ${String(input.query ?? input.url ?? (input.urls ?? []).join(", ")).slice(0, 90)}`;
  const tool = name.replace(/^mcp__tab__/, "");
  if (tool === "click") return `tab click ${input.id}`;
  if (tool === "type") return `tab type ${JSON.stringify(input.text)} into ${input.id}${input.submit ? " + Enter" : ""}`;
  if (tool === "go") return `tab open ${input.url}`;
  if (tool === "find") return `tab find "${input.query}"`;
  if (tool === "look" && input.part) return `tab look (whole page, part ${input.part})`;
  return `tab ${tool}${input.direction ? ` ${input.direction}` : ""}`;
}

function runTask(task, step) {
  const config = join(out, `mcp-${step}.json`);
  const servers = {
    tab: { command: process.execPath, args: [join(here, "src/tab-server.mjs")], env: { AGENT_TAB_PORT: String(browser.port), AGENT_TAB_TARGET: page.targetId, AGENT_TAB_APPROVAL_URL: approvalUrl, AGENT_TAB_LOG: join(out, `tools-${step}.jsonl`) } },
  };
  if (KEENABLE_KEY) servers.keenable = { type: "http", url: "https://api.keenable.ai/mcp", headers: { "X-API-Key": KEENABLE_KEY } };
  writeFileSync(config, JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
  const args = ["-p", task, "--model", flags.model, "--output-format", "stream-json", "--verbose", "--system-prompt", SYSTEM, "--tools", "", "--mcp-config", config,
    "--strict-mcp-config", "--allowedTools", "mcp__tab__*", ...(KEENABLE_KEY ? ["mcp__keenable__*"] : []), "--setting-sources", "", "--no-session-persistence"];
  const started = Date.now();
  const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd: out, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    let result = null;
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (event.type === "assistant") for (const part of event.message?.content ?? []) if (part.type === "tool_use") console.log(`  ${dim(seconds())}  ${describe(part.name, part.input ?? {})}`);
        if (event.type === "result") {
          result = event;
          const u = event.usage ?? {};
          const tokens = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
          console.log(`\n${green(bold(String(event.result ?? "").trim() || "(no reply)"))}`);
          console.log(dim(`  ${event.num_turns} turns · ${tokens.toLocaleString()} input tokens · $${(event.total_cost_usd ?? 0).toFixed(3)} · ${seconds()}\n`));
        }
      }
    });
    child.stderr.on("data", (d) => process.stderr.write(dim(String(d))));
    child.on("close", () => {
      rmSync(config, { force: true });
      done(result);
    });
  });
}

const quit = async () => {
  approvals.close();
  await browser.close().catch(() => {});
};
process.on("SIGINT", () => quit().then(() => process.exit(0)));

try {
  console.log(`\n${bold("Agent tab ready.")} The window shows ${startUrl}.`);
  console.log(`Sign in there yourself if the task needs your account. Then type a task and press Enter; purchases wait for your yes.`);
  console.log(dim(`Keenable: ${KEENABLE_KEY ? "on (key from .env)" : "off"}. Empty line or Ctrl-C to quit.\n`));
  if (flags.task) {
    await runTask(flags.task, 1);
  } else {
    for (let step = 1; ; step++) {
      const task = (await rl.question(bold("task › ")).catch((e) => (e?.code === "ABORT_ERR" ? "" : Promise.reject(e)))).trim();
      if (!task) break;
      await ensurePage();
      await runTask(task, step);
    }
  }
} finally {
  rl.close();
  await quit();
}
