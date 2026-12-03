#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { ACTION_BUDGET, VIEW_BUDGET, attachPage, diffEntries, estimateTextTokens, openPage, renderChanges, renderView } from "./page.mjs";

const HELP = `Half Dome agent tab: an MCP server that gives a coding agent one browser tab, read as a compact list of what's on
screen and driven by element ids, with only the changes sent back after each action.

  node src/tab-server.mjs --port <DevTools port> [--target <target id>]

Without --target it opens a new tab. Env: AGENT_TAB_PORT, AGENT_TAB_TARGET, AGENT_TAB_LOG (jsonl of every call),
AGENT_TAB_APPROVAL_URL (where purchase clicks are sent for a person to approve), AGENT_TAB_APPROVAL_TOKEN (sent as
X-Halfdome-Token), AGENT_TAB_TASK_ID (sent as "task"), AGENT_TAB_VIEWPORT=0 (whole-page views).`;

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
const APPROVAL_TOKEN = process.env.AGENT_TAB_APPROVAL_TOKEN;
const TASK_ID = process.env.AGENT_TAB_TASK_ID;
const REPEAT_MS = 20000;
const STALE = /No node found|No node with given id|Could not compute box model|Node is detached|does not have a layout/i;
const PURCHASE = /place (your |the )?order|complete (your |the )?(order|purchase)|confirm (your |the )?(order|purchase)|submit (your |the )?order|pay now|buy now|(pay|πληρωμή|πληρώστε)\s*[\d€$£]|ολοκλήρωση (της )?(παραγγελίας|αγοράς)|υποβολή (της )?παραγγελίας|επιβεβαίωση (της )?παραγγελίας/i;
const log = (entry) => process.env.AGENT_TAB_LOG && appendFileSync(process.env.AGENT_TAB_LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);

const reply = (value) => ({ content: [{ type: "text", text: value }] });
const string = { type: "string" };
const step = { type: "string", description: "A few words for the person watching, e.g. 'Choosing size 42'" };
const schema = (properties = {}, required = Object.keys(properties)) => ({ type: "object", properties: { ...properties, step }, required });
const pageUrl = async () => String((await page.cdp.eval("location.href").catch(() => "")) ?? "");
const sameDocument = (a, b) => a.split("#")[0] === b.split("#")[0];
let lastClick = null;

async function view() {
  await page.settle();
  const { snap } = await page.observe({ viewport: VIEWPORT });
  const body = renderView(snap, { budget: VIEW_BUDGET, header: `${snap === snap.full ? "Page" : "On screen"}:\n` });
  log({ observation: "view", tokens: estimateTextTokens(body) });
  return reply(body);
}

async function afterAction(head, startUrl) {
  await page.settle();
  const before = page.last;
  const { snap } = await page.observe({ viewport: VIEWPORT });
  const url = await pageUrl();
  const room = ACTION_BUDGET - estimateTextTokens(head) - 20;
  let body;
  if (!before || !sameDocument(startUrl, url)) body = `${head}\nNow on ${url}:\n${renderView(snap, { budget: room })}`;
  else {
    const changes = renderChanges(diffEntries(before, snap.full), { budget: room });
    body = changes ? `${head}\nChanged:\n${changes}` : `${head}\nNothing visible changed on the page. Check with look or find (a cart count, a message) before trying again.`;
  }
  log({ observation: "action", tokens: estimateTextTokens(body) });
  return reply(body);
}

async function gone(verb, id, meta) {
  await page.settle();
  const { snap } = await page.observe({ viewport: VIEWPORT });
  const head = `Not ${verb}: ${meta.label ? `"${meta.label}" ` : ""}[${id}] is gone (the page changed since you saw it). On screen now:`;
  return reply(`${head}\n${renderView(snap, { budget: ACTION_BUDGET - estimateTextTokens(head) - 20 })}`);
}

async function withFreshId(id, act) {
  try {
    await act(id);
    return { id, note: "" };
  } catch (e) {
    if (!STALE.test(e.message)) throw e;
    const found = await page.refind(id);
    if (!found) return null;
    await act(found);
    return { id: found, note: ` (the page had changed, so this is the matching element [${found}])` };
  }
}

async function askToPurchase(label) {
  const url = await page.cdp.eval("location.href").catch(() => "");
  const details = await page.moneyLines().catch(() => []);
  if (!APPROVAL_URL) return { approved: false, reason: "no approval gate is running" };
  try {
    const headers = { "content-type": "application/json", ...(APPROVAL_TOKEN ? { "X-Halfdome-Token": APPROVAL_TOKEN } : {}) };
    const res = await fetch(APPROVAL_URL, { method: "POST", headers, body: JSON.stringify({ label, url, details, ...(TASK_ID ? { task: TASK_ID } : {}) }) });
    return await res.json();
  } catch (e) {
    return { approved: false, reason: e.message };
  }
}

const TOOLS = {
  go: { description: "Open a URL in this tab. Returns what's on screen.", inputSchema: schema({ url: string }), run: async ({ url }) => (await page.cdp.send("Page.navigate", { url }), view()) },
  look: {
    description: "Read what's on screen as a compact list. Elements you can act on carry an id like [e12]. To read the whole page, pass part: 1, 2, … (about 2,000 tokens each); prefer find for a specific fact.",
    inputSchema: schema({ part: { type: "number" } }, []),
    run: async ({ part }) => {
      if (!part) return view();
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
      const head = `${total} ${exact ? "" : "closest "}match${total === 1 ? "" : "es"}${total > hits.length ? `, first ${hits.length}` : ""}`;
      const body = hits.length ? `${head}:\n${hits.join("\n")}${total > hits.length ? `\n(${total - hits.length} more: use more specific words)` : ""}` : "No matches.";
      log({ observation: "find", tokens: estimateTextTokens(body) });
      return reply(body);
    },
  },
  scroll: {
    description: "Scroll the page by one screen, down or up. Returns what's on screen.",
    inputSchema: schema({ direction: { type: "string", enum: ["down", "up"] } }),
    run: async ({ direction }) => (await page.scrollPage(direction), view()),
  },
  click: {
    description: "Click an element by id (it scrolls into view first). Returns what changed on the page. A button that places an order or pays is held for the person to approve first. Clicking the same element again within 20 s is refused unless you pass again: true.",
    inputSchema: schema({ id: string, again: { type: "boolean" } }, ["id"]),
    run: async ({ id, again }) => {
      const meta = await page.describe(id);
      const label = meta.label;
      const startUrl = await pageUrl();
      const backend = page.backendId(id);
      const repeat = lastClick && sameDocument(lastClick.url, startUrl) && Date.now() - lastClick.at < REPEAT_MS && (lastClick.backend === backend || (label && lastClick.label === label && lastClick.role === meta.role));
      if (repeat && !again)
        return reply(`Not clicked: you clicked "${label || id}" ${Math.round((Date.now() - lastClick.at) / 1000)} s ago on this page, and a second click can repeat its effect (another item in the cart). Check whether the first click worked (look, or find the cart count or a message). To click it again anyway, call click with again: true.`);
      if (PURCHASE.test(label)) {
        log({ purchase: label });
        const decision = await askToPurchase(label);
        log({ purchaseDecision: decision });
        if (!decision.approved) return reply(`Not clicked: "${label}" places an order, and the person didn't approve it (${decision.reason ?? "declined"}). Tell them what's in the order and stop.`);
      }
      const navigation = page.navigationWatch();
      const done = await withFreshId(id, (target) => page.click(target));
      await navigation();
      if (!done) return gone("clicked", id, meta);
      lastClick = { backend: page.backendId(done.id), label, role: meta.role, url: startUrl, at: Date.now() };
      return afterAction(`Clicked "${label || done.id}"${done.note}`, startUrl);
    },
  },
  type: {
    description: "Type text into an element by id; submit presses Enter afterwards. Returns what changed on the page. Passwords and card details are refused: the person enters those.",
    inputSchema: schema({ id: string, text: string, submit: { type: "boolean" } }, ["id", "text"]),
    run: async ({ id, text, submit }) => {
      const meta = await page.describe(id);
      const startUrl = await pageUrl();
      const navigation = page.navigationWatch();
      const done = await withFreshId(id, (target) => page.type(target, text, { submit }));
      await navigation();
      if (!done) return gone("typed", id, meta);
      return afterAction(`Typed ${JSON.stringify(String(text))} into "${meta.label || done.id}"${done.note}`, startUrl);
    },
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
    const args = message.params.arguments ?? {};
    const stepText = typeof args.step === "string" ? args.step : undefined;
    try {
      if (!tool) throw new Error(`no tool ${message.params.name}`);
      if (stepText) log({ starting: message.params.name, step: stepText });
      const result = await tool.run(args);
      log({ tool: message.params.name, step: stepText, args: message.params.arguments, ms: Date.now() - started });
      send({ jsonrpc: "2.0", id: message.id, result });
    } catch (e) {
      log({ tool: message.params.name, step: stepText, args: message.params.arguments, error: e.message });
      send({ jsonrpc: "2.0", id: message.id, result: { ...reply(`Error: ${e.message}`), isError: true } });
    }
  } else send({ jsonrpc: "2.0", id: message.id, result: {} });
}
