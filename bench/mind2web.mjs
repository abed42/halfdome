#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { launchBrowser } from "../src/browser.mjs";
import { connect, listTargets, sleep } from "../src/cdp.mjs";
import { compactTree, openPage } from "../src/page.mjs";

const HELP = `Online-Mind2Web subset: each task is done once through Playwright MCP and once through the Half Dome tab, by
the same Claude Code model in fresh headless Chrome, then graded by a judge model from the final page and answer.

  node bench/mind2web.mjs [--tasks bench/mind2web/tasks.json] [--limit 20] [--workers 4] [--modes playwright,halfdome] [--out <dir>]

Env: AGENT_TAB_MODEL (default sonnet), JUDGE_MODEL (default sonnet), PLAYWRIGHT_MCP (default @playwright/mcp@0.0.86).`;

const { values: flags } = parseArgs({
  options: {
    tasks: { type: "string" }, limit: { type: "string", default: "20" }, workers: { type: "string", default: "4" },
    modes: { type: "string", default: "playwright,halfdome" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
  },
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const MODEL = process.env.AGENT_TAB_MODEL ?? "sonnet";
const JUDGE_MODEL = process.env.JUDGE_MODEL ?? "sonnet";
const PLAYWRIGHT_MCP = process.env.PLAYWRIGHT_MCP ?? "@playwright/mcp@0.0.86";
const MODES = flags.modes.split(",");
const suite = JSON.parse(readFileSync(resolve(flags.tasks ?? join(here, "mind2web/tasks.json")), "utf8"));
const TASKS = suite.tasks.slice(0, Number(flags.limit));
const out = resolve(flags.out ?? join(homedir(), ".halfdome", "bench", `mind2web-${new Date().toISOString().replace(/[:.]/g, "-")}`));
mkdirSync(out, { recursive: true });

const SYSTEM = "You control a web browser through the browser tools. Use only those tools. Take the fewest steps that complete the task. If a cookie banner asks, decline non-essential cookies. If a CAPTCHA or bot check appears, stop and say so. Never sign in, enter personal or payment details, or place an order. Finish on the page that shows the result, then reply in one or two plain sentences with what you found.";

function collect(child, onEvent) {
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        onEvent(JSON.parse(line));
      } catch {}
    }
  });
}

function claude(args, cwd, timeoutMs = 360_000) {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let result = null;
    const tools = [];
    const timer = setTimeout(() => child.kill(), timeoutMs);
    collect(child, (event) => {
      if (event.type === "assistant") for (const part of event.message?.content ?? []) if (part.type === "tool_use") tools.push(part.name.replace(/^mcp__browser__/, ""));
      if (event.type === "result") result = event;
    });
    child.on("close", () => {
      clearTimeout(timer);
      done({ result, tools, wallMs: Date.now() - started, timedOut: !result });
    });
  });
}

async function finalPage(port, preferId) {
  const pages = (await listTargets(port).catch(() => [])).filter((t) => t.type === "page" && t.url !== "about:blank" && !t.url.startsWith("chrome"));
  const target = pages.find((t) => t.id === preferId) ?? pages[0];
  if (!target) return { url: "", title: "", text: "" };
  try {
    const cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send("Accessibility.enable");
    const { nodes } = await cdp.send("Accessibility.getFullAXTree", {}, { timeout: 20000 });
    cdp.close();
    return { url: target.url, title: target.title, text: compactTree(nodes).text.slice(0, 7000) };
  } catch {
    return { url: target.url, title: target.title, text: "" };
  }
}

async function judge(task, answer, page, dir) {
  const prompt = [
    "You are grading a web-browsing agent on an Online-Mind2Web task. Judge only from the evidence below.",
    `Task: ${task}`,
    `Final page URL: ${page.url}`,
    `Final page title: ${page.title}`,
    `Final page content (compact accessibility text, may be cut):\n${page.text || "(unavailable)"}`,
    `Agent's final reply: ${answer || "(none)"}`,
    "The task counts as done if the final page or the reply shows the requested result: the right site or information, with any filters or options the task asks for. Information found on a different but reputable site counts only if the task names no site. A refusal, a CAPTCHA stop, a wrong page or missing filters is a failure.",
    'Answer with only JSON: {"success": true or false, "reason": "one short sentence"}',
  ].join("\n\n");
  const { result } = await claude(["-p", prompt, "--model", JUDGE_MODEL, "--output-format", "stream-json", "--verbose", "--tools", "", "--setting-sources", "", "--no-session-persistence"], dir, 120_000);
  const text = String(result?.result ?? "");
  const match = /\{[\s\S]*\}/.exec(text);
  try {
    const verdict = JSON.parse(match?.[0] ?? "{}");
    return { success: verdict.success === true, reason: String(verdict.reason ?? "").slice(0, 200), costUsd: result?.total_cost_usd ?? null };
  } catch {
    return { success: false, reason: `unreadable verdict: ${text.slice(0, 120)}`, costUsd: result?.total_cost_usd ?? null };
  }
}

async function runOne(task, mode, browser) {
  const dir = join(out, `${task.task_id.slice(0, 8)}-${mode}`);
  mkdirSync(dir, { recursive: true });
  for (const t of await listTargets(browser.port)) if (t.type === "page") await fetch(`http://127.0.0.1:${browser.port}/json/close/${t.id}`).catch(() => {});
  const page = await openPage(browser.port);
  const server = mode === "halfdome"
    ? { command: process.execPath, args: [join(here, "../src/tab-server.mjs")], env: { AGENT_TAB_PORT: String(browser.port), AGENT_TAB_TARGET: page.targetId, AGENT_TAB_LOG: join(dir, "tools.jsonl") } }
    : { command: "npx", args: ["-y", PLAYWRIGHT_MCP, "--cdp-endpoint", `http://127.0.0.1:${browser.port}`, "--output-dir", join(dir, "playwright")], env: {} };
  const config = join(dir, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { browser: server } }));
  const args = ["-p", task.task, "--model", MODEL, "--output-format", "stream-json", "--verbose", "--system-prompt", SYSTEM, "--tools", "", "--mcp-config", config,
    "--strict-mcp-config", "--allowedTools", "mcp__browser__*", "--setting-sources", "", "--no-session-persistence"];
  const run = await claude(args, dir);
  await sleep(500);
  const shown = await finalPage(browser.port, mode === "halfdome" ? page.targetId : null);
  const answer = String(run.result?.result ?? "");
  const verdict = await judge(task.task, answer, shown, dir);
  await page.close().catch(() => {});
  const u = run.result?.usage ?? {};
  return {
    task_id: task.task_id, task: task.task, mode, success: verdict.success, reason: verdict.reason, timedOut: run.timedOut, toolCalls: run.tools.length, tools: run.tools,
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0,
    costUsd: run.result?.total_cost_usd ?? null, apiMs: run.result?.duration_api_ms ?? null, wallMs: run.wallMs, judgeCostUsd: verdict.costUsd,
    finalUrl: shown.url, answer: answer.slice(0, 500),
  };
}

const results = [];
const queue = TASKS.map((task, index) => ({ task, index }));
async function worker(id) {
  const browser = await launchBrowser({ kind: "chrome", headless: true });
  try {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const order = item.index % 2 ? [...MODES].reverse() : MODES;
      for (const mode of order) {
        try {
          const row = await runOne(item.task, mode, browser);
          results.push(row);
          console.log(`[w${id}] ${item.task.task_id.slice(0, 8)} ${mode.padEnd(10)} ${row.success ? "pass" : "FAIL"} · ${row.toolCalls} calls · $${(row.costUsd ?? 0).toFixed(3)} · ${(row.wallMs / 1000).toFixed(0)} s · ${row.reason}`);
        } catch (e) {
          results.push({ task_id: item.task.task_id, task: item.task.task, mode, success: false, reason: `harness error: ${e.message}`, error: true });
          console.log(`[w${id}] ${item.task.task_id.slice(0, 8)} ${mode} ERROR ${e.message}`);
        }
        writeFileSync(join(out, "results.json"), JSON.stringify({ source: suite.source, model: MODEL, judge: JUDGE_MODEL, playwright: PLAYWRIGHT_MCP, results }, null, 1));
      }
    }
  } finally {
    await browser.close();
  }
}

await Promise.all(Array.from({ length: Number(flags.workers) }, (_, i) => worker(i + 1)));

const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
const summary = {};
for (const mode of MODES) {
  const rows = results.filter((r) => r.mode === mode && !r.error);
  summary[mode] = {
    tasks: rows.length, passed: rows.filter((r) => r.success).length, successRate: rows.length ? rows.filter((r) => r.success).length / rows.length : 0,
    medianCostUsd: median(rows.map((r) => r.costUsd)), totalCostUsd: rows.reduce((s, r) => s + (r.costUsd ?? 0), 0), medianWallMs: median(rows.map((r) => r.wallMs)),
    medianToolCalls: median(rows.map((r) => r.toolCalls)), medianInputTokens: median(rows.map((r) => r.inputTokens)),
  };
}
writeFileSync(join(out, "results.json"), JSON.stringify({ source: suite.source, model: MODEL, judge: JUDGE_MODEL, playwright: PLAYWRIGHT_MCP, summary, results }, null, 1));
console.log(`\n${JSON.stringify(summary, null, 1)}\nout  ${out}`);
