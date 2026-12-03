#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cartFacts, shortListing } from "./cart-facts.mjs";

const DEMO = "/Users/abed42/Lab/halfdome/demo";
const takes = readdirSync(join(DEMO, "takes"))
  .filter((d) => existsSync(join(DEMO, "takes", d, "timeline.json")))
  .map((d) => JSON.parse(readFileSync(join(DEMO, "takes", d, "timeline.json"), "utf8")))
  .sort((a, b) => a.t0 - b.t0);
const summary = existsSync(join(DEMO, "render/scene-summary.json")) ? JSON.parse(readFileSync(join(DEMO, "render/scene-summary.json"), "utf8")) : null;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const meta = (t) => JSON.parse(readFileSync(join(DEMO, "takes", t.label, "meta.json"), "utf8"));
const cacheWrites = (t) => meta(t).usage?.cache_creation_input_tokens ?? 0;
const toolSeconds = (t) => t.tools.reduce((s, x) => s + Math.max(0, (x.end ?? x.start) - x.start), 0);
const biggest = (t) => t.tools.reduce((m, x) => ((x.tokens ?? 0) > (m?.tokens ?? -1) ? x : m), null);
const time = (t) => new Date(t.t0).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Helsinki" });

const rows = takes.map((t) => {
  const big = biggest(t);
  const used = summary && Object.values(summary.picked).includes(t.label) ? " **(in video)**" : "";
  return `| ${t.label}${used} | ${time(t)} | ${t.toolCalls} | ${t.numTurns} | ${fmt(t.inputTokens)} | ${fmt(cacheWrites(t))} | ${fmt(t.outputTokens)} | $${t.costUsd.toFixed(3)} | ${t.seconds.toFixed(1)} | ${t.wallFromSpawn?.toFixed(1)} | ${toolSeconds(t).toFixed(1)} | ${big ? `${big.name} ${fmt(big.tokens ?? 0)}` : ""} | ${t.tabServerHash ?? ""} / ${t.pageHash ?? ""} |`;
});
const modes = ["playwright", "halfdome"];
const roundOf = (t) => Math.ceil(t.take / 3);
const rounds = [...new Set(takes.map(roundOf))].sort();
const medRows = rounds.flatMap((r) => modes.map((m) => {
  const rs = takes.filter((t) => t.mode === m && roundOf(t) === r && !t.isError);
  if (!rs.length) return null;
  const hashes = [...new Set(rs.map((t) => `${t.tabServerHash}/${t.pageHash}`))].join(", ");
  return `| ${r} | ${m} | ${rs.length} | ${median(rs.map((t) => t.toolCalls))} | ${fmt(median(rs.map((t) => t.inputTokens)))} | $${median(rs.map((t) => t.costUsd)).toFixed(3)} | ${median(rs.map((t) => t.seconds)).toFixed(1)} | ${m === "halfdome" ? hashes : "n/a"} |`;
}).filter(Boolean));
const answers = takes.map((t) => `- **${t.label}**: ${String(t.answer ?? "").replace(/\s+/g, " ").trim()}`);
const cartRows = takes.map((t) => {
  const f = cartFacts(t);
  return `| ${t.label} | ${shortListing(f)} | ${f.shop ? `${f.shop} (${f.shopSource})` : "not seen by the agent"} | ${f.price ?? "?"} | ${f.size42 ? "42" : "?"} | ${f.allWhite ? "yes" : "**NO**"} | ${f.flags.length ? f.flags.join("; ") : ""} |`;
});
const tools = takes.map((t) => `### ${t.label}\n\n| # | start | end | tool | input | result tokens |\n|---|---|---|---|---|---|\n${t.tools.map((x) => `| ${x.i} | ${x.start.toFixed(1)} | ${(x.end ?? x.start).toFixed(1)} | ${x.name} | \`${JSON.stringify(x.input).replace(/\|/g, "\\|").slice(0, 90)}\` | ${x.tokens === null || x.tokens === undefined ? "?" : fmt(x.tokens)}${x.isError ? " (error)" : ""} |`).join("\n")}`);

const md = `# Demo takes: Claude Code + Playwright MCP vs Claude Code + Half Dome

Task prompt: "Buy white Nike Air Force 1 '07 in size 42 on Skroutz". Same system prompt for both (browser tools only, decline
non-essential cookies, signed-out browser so stop at checkout, never sign in or enter details, then say what's in the cart).
Model: \`${takes[0]?.model}\` via Claude Code (\`claude -p --model sonnet\`), tools limited to the one browser MCP server.
Browser: a fresh hidden "Half Dome Recorder" instance (${takes[0]?.engine}) with a new profile for every take; the tab was
recorded with CDP \`Page.startScreencast\`. Takes ran one at a time, alternating modes, on 3 Dec 2026.

- **Seconds** run from Claude Code's \`init\` event (tools connected, prompt sent) to its \`result\` event. **Wall** is from
  spawning \`claude\` to exit (it adds MCP server start-up: \`npx\` for Playwright).
- **Input tokens** are input + cache writes + cache reads summed over every model call (the same definition as
  \`bench/baseline.mjs\`); **cost** is Claude Code's \`total_cost_usd\`.
- **Result tokens** per tool call are measured from the growth of the model's context between consecutive turns (real
  tokenizer counts), minus the previous turn's output.
- **Browser s** is the time spent inside browser tool calls (tool_use to tool_result).
- Hashes are the first 12 hex digits of sha256 of \`src/tab-server.mjs\` / \`src/page.mjs\` when the take started.

| take | started | tool calls | turns | input tokens | of which cache writes | output tokens | cost | seconds | wall | browser s | biggest result (tokens) | tab-server / page |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.join("\n")}

## Medians per metric, by round

Round 1 is takes 1-3 (15:06-15:15). Round 2 is takes 4-6, recorded after the tab-server changes made today in response
to round 1 (per-result token budgets with an estimate calibrated on real counts, only key controls off screen, repeated
controls collapsed, capped diffs after a click, stale ids re-found, whole cart and checkout pages, a guard against
repeating the same click within 20 s), again alternating with fresh Playwright takes. The video uses round 2. The
tab-server / page hashes show which code each Half Dome take ran.

| round | mode | takes | tool calls | input tokens | cost | seconds | tab-server / page |
|---|---|---|---|---|---|---|---|
${medRows.join("\n")}

Round 1, why Half Dome cost more per input token: most of its input is new content (big on-screen views written to the prompt
cache at 1.25× the input price), while Playwright's many small turns are mostly cache reads (0.1×). The biggest Half Dome
results are its on-screen views of Skroutz's search page (about 13k tokens each), which still list every off-screen button.

${summary ? `## In the video

The race uses round ${summary.round ?? 1}, median take of each mode by time: **${summary.picked.pw}** and **${summary.picked.hd}**. The end card's ratios
come from those two takes: ${summary.tiles.map((t) => `${t.x} ${t.l} (Half Dome ${t.d})`).join("; ")}.
` : ""}
## What each take put in the cart

Listing is the last product page the tab opened before the cart (its page title). Shop comes from the cart page text the
agent received ("Αποστολή από …"), else from the agent's answer. Price and size are from the agent's answer.

| take | listing | shop | price | size | all-white | flags |
|---|---|---|---|---|---|---|
${cartRows.join("\n")}

### The agent's own answers

${answers.join("\n")}

## Every tool call

${tools.join("\n\n")}
`;
writeFileSync(join(DEMO, "out/takes.md"), md);
console.log(`wrote ${join(DEMO, "out/takes.md")} (${takes.length} takes)`);
