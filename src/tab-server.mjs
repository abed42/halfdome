#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { attachPage, estimateTextTokens, openPage } from "./page.mjs";

const HELP = `Half Dome agent tab: an MCP server that gives a coding agent one browser tab, read as a compact list of what's on
screen and driven by element ids, with only the changes sent back after each action.

  node src/tab-server.mjs --port <DevTools port> [--target <target id>]

Without --target it opens a new tab. Env: AGENT_TAB_PORT, AGENT_TAB_TARGET, AGENT_TAB_LOG (jsonl of every call),
AGENT_TAB_APPROVAL_URL (where purchase clicks are sent for a person to approve), AGENT_TAB_VIEWPORT=0 (whole-page views).`;

const { values: flags } = parseArgs({ options: { port: { type: "string" }, target: { type: "string" }, help: { type: "boolean", short: "h" } }, strict: false });
if (flags.help) {
  console.error(HELP);
  process.exit(0);
}
const port = Number(flags.port ?? process.env.AGENT_TAB_PORT);
if (!port) {
  console.error(HELP);
  process.exit(2);
}
const targetId = flags.target ?? process.env.AGENT_TAB_TARGET;
const page = targetId ? await attachPage(port, targetId) : await openPage(port);
const VIEWPORT = process.env.AGENT_TAB_VIEWPORT !== "0";
const APPROVAL_URL = process.env.AGENT_TAB_APPROVAL_URL;
const PURCHASE = /place (your |the )?order|complete (your |the )?(order|purchase)|confirm (your |the )?(order|purchase)|submit (your |the )?order|pay now|buy now|(pay|πληρωμή|πληρώστε)\s*[\d€$£]|ολοκλήρωση (της )?(παραγγελίας|αγοράς)|υποβολή (της )?παραγγελίας|επιβεβαίωση (της )?παραγγελίας/i;
const log = (entry) => process.env.AGENT_TAB_LOG && appendFileSync(process.env.AGENT_TAB_LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);

const reply = (value) => ({ content: [{ type: "text", text: value }] });
const string = { type: "string" };
const schema = (properties = {}, required = Object.keys(properties)) => ({ type: "object", properties, required });

async function view({ fresh = false } = {}) {
  await page.settle();
  const { snap, diff } = await page.observe({ viewport: VIEWPORT });
  const useDiff = !fresh && diff && estimateTextTokens(diff.text) < estimateTextTokens(snap.text) * 0.6;
  const body = useDiff ? `Changed since your last view:\n${diff.text}` : `${VIEWPORT ? "On screen" : "Page"}:\n${snap.text}`;
  log({ observation: useDiff ? "diff" : "snapshot", tokens: estimateTextTokens(body) });
  return reply(body);
}

async function askToPurchase(label) {
  const url = await page.cdp.eval("location.href").catch(() => "");
  const details = await page.moneyLines().catch(() => []);
  if (!APPROVAL_URL) return { approved: false, reason: "no approval gate is running" };
  try {
    const res = await fetch(APPROVAL_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label, url, details }) });
    return await res.json();
  } catch (e) {
    return { approved: false, reason: e.message };
  }
}

const TOOLS = {
  go: { description: "Open a URL in this tab. Returns what's on screen.", inputSchema: schema({ url: string }), run: async ({ url }) => (await page.cdp.send("Page.navigate", { url }), view({ fresh: true })) },
  look: {
    description: "Read what's on screen as a compact list. Elements you can act on carry an id like [e12]. To read the whole page, pass part: 1, 2, … (about 2,500 tokens each); prefer find for a specific fact.",
    inputSchema: schema({ part: { type: "number" } }, []),
    run: async ({ part }) => {
      if (!part) return view({ fresh: true });
      await page.settle();
      const chunk = await page.fullPage(part);
      log({ observation: "page-part", tokens: estimateTextTokens(chunk.text) });
      return reply(`Whole page, part ${chunk.part} of ${chunk.parts}:\n${chunk.text}${chunk.part < chunk.parts ? `\n(more: look with part ${chunk.part + 1})` : ""}`);
    },
  },
  find: {
    description: "Search the whole page, including off-screen parts, for elements or text containing these words (one or two distinctive words work best). Returns matching lines with ids you can click or type into.",
    inputSchema: schema({ query: string }),
    run: async ({ query }) => {
      await page.settle();
      const { hits, total, exact } = await page.search(query);
      log({ observation: "find", tokens: estimateTextTokens(hits.join("\n")) });
      const head = `${total} ${exact ? "" : "closest "}match${total === 1 ? "" : "es"}${total > hits.length ? `, first ${hits.length}` : ""}`;
      return reply(hits.length ? `${head}:\n${hits.join("\n")}` : "No matches.");
    },
  },
  scroll: {
    description: "Scroll the page by one screen, down or up. Returns what's on screen.",
    inputSchema: schema({ direction: { type: "string", enum: ["down", "up"] } }),
    run: async ({ direction }) => (await page.scrollPage(direction), view({ fresh: true })),
  },
  click: {
    description: "Click an element by id (it scrolls into view first). Returns what changed on the page. A button that places an order or pays is held for the person to approve first.",
    inputSchema: schema({ id: string }),
    run: async ({ id }) => {
      const label = page.labelOf(id);
      if (PURCHASE.test(label)) {
        log({ purchase: label });
        const decision = await askToPurchase(label);
        log({ purchaseDecision: decision });
        if (!decision.approved) return reply(`Not clicked: "${label}" places an order, and the person didn't approve it (${decision.reason ?? "declined"}). Tell them what's in the order and stop.`);
      }
      await page.click(id);
      return view();
    },
  },
  type: {
    description: "Type text into an element by id; submit presses Enter afterwards. Returns what changed on the page. Passwords and card details are refused: the person enters those.",
    inputSchema: schema({ id: string, text: string, submit: { type: "boolean" } }, ["id", "text"]),
    run: async ({ id, text, submit }) => (await page.type(id, text, { submit }), view()),
  },
};

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  if (message.method === "initialize")
    send({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "halfdome-tab", version: "0.1.0" } } });
  else if (message.method === "tools/list")
    send({ jsonrpc: "2.0", id: message.id, result: { tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) } });
  else if (message.method === "tools/call") {
    const tool = TOOLS[message.params.name];
    const started = Date.now();
    try {
      if (!tool) throw new Error(`no tool ${message.params.name}`);
      const result = await tool.run(message.params.arguments ?? {});
      log({ tool: message.params.name, args: message.params.arguments, ms: Date.now() - started });
      send({ jsonrpc: "2.0", id: message.id, result });
    } catch (e) {
      log({ tool: message.params.name, args: message.params.arguments, error: e.message });
      send({ jsonrpc: "2.0", id: message.id, result: { ...reply(`Error: ${e.message}`), isError: true } });
    }
  } else send({ jsonrpc: "2.0", id: message.id, result: {} });
}
