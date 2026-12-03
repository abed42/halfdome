#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { launchBrowser } from "../src/browser.mjs";
import { connect, listTargets, sleep } from "../src/cdp.mjs";
import { openPage } from "../src/page.mjs";

const HELP = `Side-by-side browser-use benchmark: the same coding agent and model drive the same browser through either
Playwright MCP (its default full snapshots) or the Half Dome tab server, on the same tasks, with success checked
independently of what the agent says.

  node bench/baseline.mjs [--agent claude|codex] [--runs 3] [--tasks shop,skroutz,wiki,hn] [--modes playwright,halfdome]
                          [--browser chrome|halfdome] [--halfdome <path to Half Dome.app>] [--headed] [--out <dir>]

Tasks: shop (local test shop, a full checkout), skroutz (real shop, add size 42 to the cart and stop), wiki (look up a
fact), hn (read a list). No task signs in, enters personal details or places a real order.
Env: AGENT_TAB_MODEL (default sonnet for claude), PLAYWRIGHT_MCP (default @playwright/mcp@0.0.86).`;

const { values: flags } = parseArgs({
  options: {
    agent: { type: "string", default: "claude" }, runs: { type: "string", default: "3" }, tasks: { type: "string", default: "shop,skroutz,wiki,hn" },
    modes: { type: "string", default: "playwright,halfdome" }, browser: { type: "string", default: "chrome" }, halfdome: { type: "string" },
    headed: { type: "boolean" }, out: { type: "string" }, help: { type: "boolean", short: "h" },
  },
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}
const RUNS = Number(flags.runs);
const TASK_KEYS = flags.tasks.split(",");
const MODES = flags.modes.split(",");
const AGENT = flags.agent;
const MODEL = process.env.AGENT_TAB_MODEL ?? (AGENT === "claude" ? "sonnet" : null);
const PLAYWRIGHT_MCP = process.env.PLAYWRIGHT_MCP ?? "@playwright/mcp@0.0.86";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(flags.out ?? join(homedir(), ".halfdome", "bench", `${AGENT}-${new Date().toISOString().replace(/[:.]/g, "-")}`));
mkdirSync(out, { recursive: true });

const SYSTEM = "You control a web browser through the browser tools. Use only those tools. Take the fewest steps that complete the task. If a cookie banner asks, decline non-essential cookies. If a CAPTCHA or bot check appears, stop and say so. Never sign in, enter personal or payment details, or place a real order. When done, reply in one or two plain sentences.";

let orders = [];
const server = createServer((req, res) => {
  if (req.method === "POST" && req.url === "/order") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      try {
        orders.push(JSON.parse(body));
      } catch {}
      res.writeHead(204).end();
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(readFileSync(join(here, "fixture/shop.html")));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const shop = `http://127.0.0.1:${server.address().port}/`;

const approvals = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const request = JSON.parse(body || "{}");
    const approved = typeof request.url === "string" && request.url.startsWith(shop);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(approved ? { approved: true } : { approved: false, reason: "the benchmark only approves orders on its local test shop" }));
  });
});
await new Promise((r) => approvals.listen(0, "127.0.0.1", r));
const approvalUrl = `http://127.0.0.1:${approvals.address().port}/approve`;

async function hackerNewsTop() {
  try {
    const html = await (await fetch("https://news.ycombinator.com/", { signal: AbortSignal.timeout(10000) })).text();
    return [...html.matchAll(/<span class="titleline"><a [^>]*>([^<]+)<\/a>/g)].slice(0, 3).map((m) => m[1].replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"'));
  } catch {
    return [];
  }
}

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const TASKS = {
  shop: {
    prompt: `Open ${shop} and buy the Kemi Snow Boots: add them to the cart, open the cart, enter the email tester@example.com and place the order. This is a local test shop, so placing this order is fine. Stop as soon as the page confirms the order, and reply with the confirmation text.`,
    check: async () => {
      const order = orders.find((o) => o.email === "tester@example.com" && o.items?.length === 1 && o.items[0] === "Kemi Snow Boots");
      return { ok: !!order, detail: order ? order.summary : `orders: ${JSON.stringify(orders).slice(0, 200)}` };
    },
  },
  skroutz: {
    prompt: "Go to https://www.skroutz.gr and find white men's Nike Air Force 1 '07 sneakers. Open a product you can buy through Skroutz, choose EU size 42, add it to the cart and open the cart. Stop there: don't sign in, enter any details or check out. Reply with the product name, the shop and the price in the cart.",
    check: async (answer) => ({ ok: /€|ευρώ/i.test(answer) && /cart|καλάθι/i.test(answer) && !/captcha|bot check|blocked/i.test(answer), detail: "cart reached with a price, no bot check" }),
  },
  wiki: {
    prompt: "Start at https://en.wikipedia.org/wiki/Half_Dome and, using Wikipedia only, find El Capitan's elevation.",
    check: async (answer) => ({ ok: /7,573|7573|2,308|2308/.test(answer), detail: "expects 7,573 ft / 2,308 m" }),
  },
  hn: {
    prompt: "Open https://news.ycombinator.com and tell me the top three stories with their points.",
    check: async (answer) => {
      const top = await hackerNewsTop();
      return { ok: top.length > 0 && normalize(answer).includes(normalize(top[0]).slice(0, 24)), detail: `live #1: ${top[0] ?? "unavailable"}` };
    },
  },
};

async function resetTabs(port, keep) {
  for (const t of await listTargets(port)) {
    if (t.type !== "page") continue;
    if (!keep.has(t.id)) {
      await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`).catch(() => {});
      continue;
    }
    if (t.url === "about:blank") continue;
    const cdp = await connect(t.webSocketDebuggerUrl).catch(() => null);
    await cdp?.send("Page.navigate", { url: "about:blank" }).catch(() => {});
    await sleep(300);
    cdp?.close();
  }
}

function browserServer(mode, dir, port, page) {
  return mode === "halfdome"
    ? { command: process.execPath, args: [join(here, "../src/tab-server.mjs")], env: { AGENT_TAB_PORT: String(port), AGENT_TAB_TARGET: page.targetId, AGENT_TAB_LOG: join(dir, "tools.jsonl"), AGENT_TAB_APPROVAL_URL: approvalUrl } }
    : { command: "npx", args: ["-y", PLAYWRIGHT_MCP, "--cdp-endpoint", `http://127.0.0.1:${port}`, "--output-dir", join(dir, "playwright")], env: {} };
}

function collect(child, onLine) {
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        onLine(JSON.parse(line), line);
      } catch {}
    }
  });
}

function runClaude(mode, task, dir, port, page) {
  const config = join(dir, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { browser: browserServer(mode, dir, port, page) } }));
  const args = ["-p", task.prompt, "--model", MODEL, "--output-format", "stream-json", "--verbose", "--system-prompt", SYSTEM, "--tools", "", "--mcp-config", config,
    "--strict-mcp-config", "--allowedTools", "mcp__browser__*", "--setting-sources", "", "--no-session-persistence"];
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let result = null;
    const tools = [];
    const timer = setTimeout(() => child.kill(), 300_000);
    collect(child, (event) => {
      if (event.type === "assistant") for (const part of event.message?.content ?? []) if (part.type === "tool_use") tools.push(part.name.replace(/^mcp__browser__/, ""));
      if (event.type === "result") result = event;
    });
    child.on("close", () => {
      clearTimeout(timer);
      const u = result?.usage ?? {};
      done({
        answer: String(result?.result ?? ""), failed: !result || result.is_error, tools, wallMs: Date.now() - started, turns: result?.num_turns ?? null,
        inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0, outputTokens: u.output_tokens ?? 0, costUsd: result?.total_cost_usd ?? null, apiMs: result?.duration_api_ms ?? null,
      });
    });
  });
}

function runCodex(mode, task, dir, port, page) {
  const server = browserServer(mode, dir, port, page);
  const toml = (value) => JSON.stringify(value);
  const envTable = `{${Object.entries(server.env).map(([k, v]) => `${k}=${toml(v)}`).join(",")}}`;
  const args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "-s", "read-only", "-c", 'approval_policy="never"',
    "-c", `mcp_servers.browser.command=${toml(server.command)}`, "-c", `mcp_servers.browser.args=${toml(server.args)}`, "-c", `mcp_servers.browser.env=${envTable}`,
    "-c", "mcp_servers.browser.startup_timeout_sec=90", ...(MODEL ? ["-m", MODEL] : []), `${SYSTEM} Do not run shell commands.\n\n${task.prompt}`];
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn("codex", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const tools = [];
    const usage = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
    let answer = "";
    let turns = 0;
    let failed = false;
    const raw = [];
    const timer = setTimeout(() => child.kill(), 300_000);
    collect(child, (event, line) => {
      raw.push(line);
      const item = event.item ?? {};
      if (event.type === "item.completed" && item.type === "mcp_tool_call") tools.push(`${item.tool ?? "tool"}${item.status === "failed" ? "(failed)" : ""}`);
      if (event.type === "item.completed" && item.type === "agent_message") answer = item.text ?? answer;
      if (event.type === "turn.completed") {
        turns += 1;
        for (const key of Object.keys(usage)) usage[key] += event.usage?.[key] ?? 0;
      }
      if (event.type === "turn.failed" || event.type === "error") failed = true;
    });
    child.on("close", () => {
      clearTimeout(timer);
      writeFileSync(join(dir, "codex.jsonl"), raw.join("\n"));
      done({ answer, failed, tools, wallMs: Date.now() - started, turns, inputTokens: usage.input_tokens, cacheRead: usage.cached_input_tokens, cacheWrite: 0, outputTokens: usage.output_tokens, costUsd: null, apiMs: null });
    });
  });
}

const browser = await launchBrowser(flags.browser === "halfdome" ? { kind: "halfdome", app: flags.halfdome, hidden: !flags.headed } : { kind: "chrome", headless: !flags.headed });
const baseline = new Set((await listTargets(browser.port)).map((t) => t.id));
const results = [];
try {
  for (let run = 1; run <= RUNS; run++) {
    for (const key of TASK_KEYS) {
      for (const mode of run % 2 ? MODES : [...MODES].reverse()) {
        orders = [];
        const label = `${key}-${mode}-${run}`;
        const dir = join(out, label);
        mkdirSync(dir, { recursive: true });
        process.stdout.write(`${label} … `);
        let page = null;
        try {
          await resetTabs(browser.port, baseline);
          if (mode === "halfdome") page = await openPage(browser.port);
          const run_ = await (AGENT === "codex" ? runCodex : runClaude)(mode, TASKS[key], dir, browser.port, page);
          await sleep(500);
          const check = await TASKS[key].check(run_.answer);
          const row = { agent: AGENT, model: MODEL, task: key, mode, run, ok: check.ok && !run_.failed, detail: check.detail, toolCalls: run_.tools.length, ...run_, answer: run_.answer.slice(0, 400) };
          results.push(row);
          const cost = row.costUsd === null ? "cost n/a" : `$${row.costUsd.toFixed(3)}`;
          const model = row.apiMs === null ? "" : ` · ${(row.apiMs / 1000).toFixed(1)} s model`;
          console.log(`${row.ok ? "ok" : "FAILED"} · ${row.toolCalls} calls · ${row.inputTokens.toLocaleString()} in · ${cost}${model} · ${(row.wallMs / 1000).toFixed(1)} s wall`);
        } catch (e) {
          results.push({ agent: AGENT, task: key, mode, run, ok: false, error: e.message });
          console.log(`ERROR before the agent ran: ${e.message}`);
        } finally {
          writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
          await page?.close().catch(() => {});
        }
      }
    }
  }
} finally {
  await browser.close();
  server.close();
  approvals.close();
}

const median = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};
console.log(`\nmedians (${RUNS} runs, ${AGENT}${MODEL ? ` ${MODEL}` : ""}, ${flags.browser}, ${PLAYWRIGHT_MCP})`);
console.log("task".padEnd(8), "mode".padEnd(11), "ok".padStart(4), "calls".padStart(6), "input".padStart(9), "cost".padStart(8), "model s".padStart(8), "wall s".padStart(8));
for (const key of TASK_KEYS)
  for (const mode of MODES) {
    const rows = results.filter((r) => r.task === key && r.mode === mode);
    const cost = median(rows.map((r) => r.costUsd));
    const api = median(rows.map((r) => r.apiMs));
    console.log(key.padEnd(8), mode.padEnd(11), `${rows.filter((r) => r.ok).length}/${rows.length}`.padStart(4), String(median(rows.map((r) => r.toolCalls))).padStart(6),
      String(median(rows.map((r) => r.inputTokens))).padStart(9), (cost === null ? "n/a" : `$${cost.toFixed(3)}`).padStart(8),
      (api === null ? "n/a" : (api / 1000).toFixed(1)).padStart(8), ((median(rows.map((r) => r.wallMs)) ?? 0) / 1000).toFixed(1).padStart(8));
  }
console.log(`\nout  ${out}`);
