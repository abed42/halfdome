#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { connectFlat } from "./cdp-flat.mjs";
import { cartFacts, shortListing } from "./cart-facts.mjs";

const HELP = `Builds the demo video from recorded takes: picks the median take of each mode (by time), writes render/scene.js,
renders video.html frame by frame in a headless shell and encodes 1920x1080 30 fps H.264.

  node demo/build-video.mjs [--pw <take>] [--hd <take>] [--out out/half-dome-vs-playwright.mp4] [--workers 6]
                            [--from <s>] [--to <s>] [--stills] [--scene-only]`;

const { values: flags } = parseArgs({
  options: {
    pw: { type: "string" }, hd: { type: "string" }, round: { type: "string" }, out: { type: "string", default: "out/half-dome-vs-playwright.mp4" }, workers: { type: "string", default: "6" },
    from: { type: "string" }, to: { type: "string" }, stills: { type: "boolean" }, preview: { type: "string" }, "scene-only": { type: "boolean" }, square: { type: "boolean" }, help: { type: "boolean", short: "h" },
  },
});
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}

const DEMO = "/Users/abed42/Lab/halfdome/demo";
const SHELL = `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const FPS = 30;
const SPEED = 4;
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
const fmtK = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];

const allTakes = readdirSync(join(DEMO, "takes"))
  .filter((d) => existsSync(join(DEMO, "takes", d, "timeline.json")))
  .map((d) => JSON.parse(readFileSync(join(DEMO, "takes", d, "timeline.json"), "utf8")))
  .filter((t) => !t.isError && t.seconds);
const roundOf = (t) => Math.ceil(t.take / 3);
const complete = (r) => ["playwright", "halfdome"].every((m) => allTakes.some((t) => t.mode === m && roundOf(t) === r));
const ROUND = Number(flags.round ?? Math.max(...allTakes.map(roundOf).filter(complete)));
const takes = allTakes.filter((t) => roundOf(t) === ROUND);
const byMode = (mode) => takes.filter((t) => t.mode === mode).sort((a, b) => a.seconds - b.seconds);
const pick = (mode, label) => (label ? takes.find((t) => t.label === label) : byMode(mode)[Math.floor((byMode(mode).length - 1) / 2)]);
const pw = pick("playwright", flags.pw);
const hd = pick("halfdome", flags.hd);
if (!pw || !hd) throw new Error("need at least one finished take per mode");
console.log(`round ${ROUND}: using ${pw.label} (${pw.seconds} s) and ${hd.label} (${hd.seconds} s); takes: ${takes.map((t) => t.label).join(", ")}`);

const shortUrl = (u) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
function toolArg(t) {
  const i = t.input ?? {};
  if (i.url) return shortUrl(i.url).slice(0, 60);
  if (i.query) return JSON.stringify(i.query);
  if (i.regex) return i.regex;
  if (i.id) return i.id;
  if (i.target) return String(i.target);
  if (i.code) return i.code.replace(/^async \(page\) => \{\s*/, "").slice(0, 60);
  if (i.function) return i.function.replace(/^\(\) => /, "").slice(0, 60);
  if (i.direction) return i.direction;
  if (i.text) return JSON.stringify(i.text);
  return "";
}
function toolResult(t) {
  const r = t.result ?? "";
  const refused = /exceeds maximum allowed tokens/.exec(r);
  if (refused) {
    const chars = /result \(([\d,]+) characters/.exec(r)?.[1];
    return { res: `too big: ${chars ?? "?"} chars, refused`, big: true };
  }
  const timeout = /Timeout (\d+)ms exceeded/.exec(r);
  if (timeout) return { res: `timed out after ${Number(timeout[1]) / 1000} s`, big: true };
  if (t.isError) return { res: `error · ${fmtK(t.tokens ?? 0)} tokens`, big: false };
  return { res: `→ ${fmtK(t.tokens ?? 0)} tokens`, big: (t.tokens ?? 0) >= 5000 };
}
function pane(take, title, color) {
  const rel = (f) => f.replace(`${DEMO}/`, "");
  return {
    title, color, label: take.label,
    frames: take.frames.map((f) => ({ t: f.t, f: rel(f.file) })),
    urls: take.urls.map((u) => ({ t: u.at, u: shortUrl(u.url) })),
    turns: take.turns.map((u) => ({ t: u.at, cum: u.cumInput, cost: u.cumCost })),
    tools: take.tools.map((t) => ({ i: t.i, name: t.name, arg: toolArg(t), start: t.start, end: t.end ?? t.start, tok: t.tokens ?? 0, ...toolResult(t) })),
    done: { t: take.seconds, steps: take.toolCalls, tokens: take.inputTokens, cost: take.costUsd },
    answer: take.answer,
  };
}

const panes = { pw: pane(pw, "Claude Code + Playwright MCP", "var(--pw)"), hd: pane(hd, "Claude Code + Half Dome", "var(--hd)") };
const first = panes.hd.done.t <= panes.pw.done.t ? "hd" : "pw";
const second = first === "hd" ? "pw" : "hd";
const F = panes[first].done.t;
const Sd = panes[second].done.t;
const LEAD = 1.0, HOLD = 3.2;
const TITLE_END = 6.6;
const raceDur = LEAD + F + (Sd - F) / SPEED + HOLD;
const race = { start: TITLE_END, end: TITLE_END + raceDur, lead: LEAD, F, speed: SPEED, first, second,
  topbar: flags.square ? `<b>“Buy white Nike Air Force 1 '07 in size 42 on Skroutz”</b><br>${esc(modelName(hd.model))} in Claude Code · same Half Dome engine · real takes` : `<b>“Buy white Nike Air Force 1 '07 in size 42 on Skroutz”</b> &nbsp;·&nbsp; ${esc(modelName(hd.model))} &nbsp;·&nbsp; same Half Dome engine, fresh profile each` };

function modelName(id) {
  const m = /claude-(\w+)-(\d+)-(\d+)/.exec(id ?? "");
  return m ? `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : "Claude Sonnet";
}

const isDiff = (text) => /(^|\n)Changed( since your last view)?:/.test(text);
const stripIcons = (text) => String(text ?? "").replace(/[\uE000-\uF8FF]/g, "").replace(/[ \t]+$/gm, "");
function highlight(text) {
  const clean = stripIcons(text);
  const diff = isDiff(clean);
  return esc(clean)
    .replace(/\[(e\d+)\]/g, '[<span class="id">$1</span>]')
    .replace(/\[ref=([\w]+)\]/g, '[ref=<span class="id">$1</span>]')
    .split("\n")
    .map((l) => (diff && /^\+ /.test(l) ? `<span class="add">${l}</span>` : diff && /^- /.test(l) ? `<span class="del">${l}</span>` : l))
    .join("\n");
}
const clipLines = (text, n, width = 92) => text.split("\n").slice(0, n).map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l)).join("\n");

function refusedSnapshot() {
  for (const take of [pw, ...byMode("playwright").filter((t) => t !== pw)]) {
    for (const tool of take.tools) {
      const m = /exceeds maximum allowed tokens\. Output has been saved to (\S+?\.txt)/.exec(tool.result ?? "");
      const chars = /result \(([\d,]+) characters across ([\d,]+) lines\)/.exec(tool.result ?? "");
      if (m && existsSync(m[1])) return { take: take.label, text: readFileSync(m[1], "utf8"), chars: Number(chars[1].replace(/,/g, "")), lines: Number(chars[2].replace(/,/g, "")), tool };
    }
  }
  return null;
}

function explainer() {
  const cards = [];
  const snap = refusedSnapshot();
  const hdView = hd.tools.find((t) => /^On screen:/.test(t.result ?? "") && t.resultChars > 2000) ?? hd.tools.find((t) => /^On screen:/.test(t.result ?? ""));
  const refusedChars = [pw, ...byMode("playwright")].flatMap((t) => t.tools).map((t) => /result \(([\d,]+) characters across/.exec(t.result ?? "")?.[1]).find(Boolean);
  const ymlDir = join(DEMO, "takes", pw.label, "playwright");
  const ymls = existsSync(ymlDir) ? readdirSync(ymlDir).filter((f) => f.endsWith(".yml")).sort() : [];
  const pwView = snap ?? (ymls.length ? (() => {
    const text = readFileSync(join(ymlDir, ymls[0]), "utf8");
    return { take: pw.label, text, chars: [...text].length, lines: text.split("\n").length, saved: true };
  })() : null);
  const hdChars = hdView?.resultChars ?? 0;
  const ratio = pwView && hdChars ? pwView.chars / hdChars : null;
  const viewText = (hdView?.result ?? "").replace(/^On screen:\n/, "");
  const firstProduct = viewText.split("\n").findIndex((l) => /\[e\d+\]/.test(l) && /Air Force 1 '07/.test(l));
  const hdExcerpt = clipLines(viewText.split("\n").slice(Math.max(0, firstProduct - 3)).join("\n"), 27);
  cards.push(`
  <div class="kicker" data-in="0.1">How Half Dome does it · 1 / 4</div>
  <h2 data-in="0.2">It reads what's on screen, with stable ids</h2>
  <div class="sub" data-in="0.35">One tool call, the same Skroutz search results page, measured in these takes.</div>
  <div class="cols">
    <div class="card" data-in="0.7"><div class="ch"><span class="who">Playwright MCP</span><span class="tool">${pwView?.saved ? "full-page snapshot" : "browser_snapshot · full page"}</span><span class="size"><span data-count="1.0,2.6,${pwView?.chars ?? 0}"></span> chars</span></div>
      <div class="code" style="height:520px" data-scroll="1.4,7.6,${Math.round(Math.max(0, Math.min(150, pwView?.lines ?? 0) - 26) * 14.5 * 1.42)}"><div>${highlight(clipLines(pwView?.text ?? "", 150))}</div><div class="fade"></div></div>
      <div class="note">${pwView ? `<b>${fmtInt(pwView.lines)} lines.</b> ${refusedChars ? `When the agent asked for it with browser_snapshot it was ${refusedChars} chars: too big, Claude Code refused it, so the agent searched with regexes instead.` : "Playwright MCP saves this to a file after each action."}` : ""}
        <div class="sizebar"><i data-grow="1.0,2.6" style="width:100%;background:#a1a1aa"></i></div></div></div>
    <div class="card" data-in="1.4"><div class="ch"><span class="who" style="color:var(--hd)">Half Dome</span><span class="tool">${esc(hdView?.name ?? "look")} · on screen</span><span class="size"><span data-count="1.7,3.0,${hdChars}"></span> chars</span></div>
      <div class="code" style="height:520px"><div>${highlight(hdExcerpt)}</div><div class="fade"></div></div>
      <div class="note"><b>${fmtInt(hdView?.tokens ?? 0)} tokens${ratio ? `, ${ratio.toFixed(0)}× fewer characters` : ""}.</b> Click by id: <span style="font-family:var(--mono);color:#93c5fd">click ${esc(hd.tools.find((t) => t.name === "click" && !t.isError)?.input?.id ?? "e12")}</span>
        <div class="sizebar"><i data-grow="1.7,3.0" style="width:${pwView?.chars ? Math.max(1, (100 * hdChars) / pwView.chars).toFixed(1) : 100}%;background:var(--hd)"></i></div></div>
      </div>
  </div>`);

  const diffScore = (t) => {
    const lines = (t.result ?? "").split("\n");
    const both = lines.some((l) => /^\+ /.test(l)) && lines.some((l) => /^- /.test(l));
    return (both ? 100 : 0) + (lines.length <= 22 ? 50 : 0) - Math.abs(lines.length - 8);
  };
  const hdDiff = hd.tools.filter((t) => t.name === "click" && isDiff(t.result ?? "")).sort((a, b) => diffScore(b) - diffScore(a))[0];
  const hdClick = hdDiff ?? hd.tools.filter((t) => t.name === "click" && !t.isError).sort((a, b) => a.resultChars - b.resultChars)[0];
  const pwClick = pw.tools.filter((t) => t.name === "browser_click" && !t.isError && !/Timeout/.test(t.result ?? "")).sort((a, b) => b.resultChars - a.resultChars)[0];
  const hdClickCount = hd.tools.filter((t) => t.name === "click" && !t.isError).length;
  const hdDiffCount = hd.tools.filter((t) => t.name === "click" && isDiff(t.result ?? "")).length;
  const pwFollow = pw.tools.filter((t, k) => t.name === "browser_click" && pw.tools[k + 1] && /find|snapshot|evaluate/.test(pw.tools[k + 1].name)).length;
  const pwClicks = pw.tools.filter((t) => t.name === "browser_click").length;
  cards.push(`
  <div class="kicker" data-in="0.1">How Half Dome does it · 2 / 4</div>
  <h2 data-in="0.2">After a click, only what changed comes back</h2>
  <div class="sub" data-in="0.35">The reply to a click is the agent's next view, so it doesn't spend another call looking.</div>
  <div class="cols">
    <div class="card" data-in="0.7"><div class="ch"><span class="who">Playwright MCP</span><span class="tool">browser_click ${esc(toolArg(pwClick ?? {}))}</span><span class="size">${fmtInt(pwClick?.tokens ?? 0)} tokens</span></div>
      <div class="code" style="height:470px"><div>${highlight(clipLines(pwClick?.result ?? "", 22))}</div></div>
      <div class="note">The page itself is a link to a file. In this run <b>${pwFollow} of ${pwClicks} clicks</b> were followed by another call to look.</div></div>
    <div class="card" data-in="1.4"><div class="ch"><span class="who" style="color:var(--hd)">Half Dome</span><span class="tool">click ${esc(hdClick?.input?.id ?? "")}</span><span class="size">${fmtInt(hdClick?.tokens ?? 0)} tokens</span></div>
      <div class="code" style="height:470px"><div>${highlight(clipLines(hdClick?.result ?? "", 22))}</div></div>
      <div class="note">${hdDiff ? "A diff of the on-screen view: lines added and removed." : "The new on-screen view."} It sends a diff when that's smaller than a fresh view: <b>${hdDiffCount} of ${hdClickCount} clicks</b> in this run.</div></div>
  </div>`);

  const span = Math.max(pw.seconds, hd.seconds);
  const blocks = (take, color) => take.tools.map((t) => `<div class="blk" style="left:${(t.start / span) * 100}%;width:${Math.max(0.25, (((t.end ?? t.start) - t.start) / span) * 100)}%;background:${color}"></div>`).join("");
  const toolTime = (take) => take.tools.reduce((s, t) => s + Math.max(0, (t.end ?? t.start) - t.start), 0);
  const longest = [...pw.tools].sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
  const longestWhy = /Timeout (\d+)ms exceeded/.test(longest?.result ?? "") ? `Playwright auto-waited ${(longest.end - longest.start).toFixed(1)} s on <code>${esc(longest.name)}</code>, then timed out${/intercepts pointer events/.test(longest.result) ? (/<dialog/.test(longest.result) ? ": a dialog was covering the button" : ": something was covering the button") : ""}.` : `Its longest wait: <code>${esc(longest?.name)}</code> took ${(longest.end - longest.start).toFixed(1)} s.`;
  const hdClickMs = hd.toolsLog.filter((e) => e.tool === "click" && e.ms).map((e) => e.ms);
  cards.push(`
  <div class="kicker" data-in="0.1">How Half Dome does it · 3 / 4</div>
  <h2 data-in="0.2">It knows when the page has settled</h2>
  <div class="sub" data-in="0.35">Each block is time spent inside a browser tool; the gaps are the model thinking. Same scale, real takes.</div>
  <div class="tl">
    <div class="tlrow" data-in="0.7"><div class="lbl">Playwright MCP<small>${esc(pw.label)} · ${pw.toolCalls} calls</small></div><div class="track" data-grow="0.9,2.6">${blocks(pw, "#a1a1aa")}</div><div class="tot">${toolTime(pw).toFixed(1)} s</div></div>
    <div class="tlrow" data-in="1.1"><div class="lbl" style="color:var(--hd)">Half Dome<small>${esc(hd.label)} · ${hd.toolCalls} calls</small></div><div class="track" data-grow="1.3,3.0">${blocks(hd, "var(--hd)")}</div><div class="tot">${toolTime(hd).toFixed(1)} s</div></div>
    <div class="legend" data-in="1.6"><span>Blocks: time inside browser tools, out of ${pw.seconds.toFixed(0)} s and ${hd.seconds.toFixed(0)} s in total. Gaps: the model reading and deciding, so fewer steps means fewer gaps.</span></div>
  </div>
  <div class="callout">
    <div class="box" data-in="2.6"><div class="h">Playwright MCP</div>${longestWhy}</div>
    <div class="box" data-in="3.2"><div class="h" style="color:var(--hd)">Half Dome</div>Answers as soon as the page is quiet: no DOM changes for 150 ms and the document loaded. Each click came back with the new view in ${hdClickMs.length ? `${(Math.min(...hdClickMs) / 1000).toFixed(1)}–${(Math.max(...hdClickMs) / 1000).toFixed(1)} s` : "about a second"}.</div>
  </div>`);

  const ans = hd.answer ?? "";
  const price = /(€\s?\d+[.,]\d{2}|\d+[.,]\d{2}\s?€)/.exec(ans)?.[1] ?? "";
  cards.push(`
  <div class="kicker" data-in="0.1">How Half Dome does it · 4 / 4</div>
  <h2 data-in="0.2">Before buying, it asks</h2>
  <div class="approval">
    <ol class="steps" data-in="0.6">
      <li>Clicks that place an order or pay, like <code>Ολοκλήρωση παραγγελίας</code> or <code>Pay now</code>, are held by the tab server.</li>
      <li>You see the item, the size and the total, and choose.</li>
      <li>Passwords and card numbers are refused outright: you type those.</li>
      <li style="color:var(--muted);font-size:22px">The recorded runs stop at the cart: this browser is signed out, so no order was placed.</li>
    </ol>
    <div class="dialog" data-in="1.2"><div class="illus">Illustration · not a recording</div>
      <div class="dt"><div class="icon">⛰</div><div><div class="t1">Half Dome Agent</div><div class="t2">The agent wants to click “Ολοκλήρωση παραγγελίας”.</div></div></div>
      <ul><li>Nike Air Force 1 '07, white</li><li>Size EU 42</li><li>Total ${esc(price || "as shown in the cart")}</li><li>skroutz.gr/cart</li></ul>
      <div class="q">Place this order?</div>
      <div class="btns"><div class="btn">Don't buy</div><div class="btn primary">Place order</div></div>
    </div>
  </div>`);
  return cards;
}

const SQUARE = !!flags.square;
const exCards = SQUARE ? [] : explainer();
const EX_LEN = [8.0, 7.5, 8.5, 7.5];
let cursor = race.end;
const explain = exCards.map((html, i) => {
  const sec = { start: cursor, end: cursor + EX_LEN[i], html };
  cursor = sec.end;
  return sec;
});

const pwRows = byMode("playwright"), hdRows = byMode("halfdome");
const ratio = (a, b) => (a >= b ? `${(a / b).toFixed(1)}×` : `${(b / a).toFixed(1)}×`);
const tiles = [
  { a: pw.seconds, b: hd.seconds, better: "faster", worse: "slower", show: (x) => `${x.toFixed(0)} s` },
  { a: pw.inputTokens, b: hd.inputTokens, better: "fewer input tokens", worse: "more input tokens", show: (x) => `${fmtK(x)}` },
  { a: pw.costUsd, b: hd.costUsd, better: "cheaper", worse: "more expensive", show: (x) => `$${x.toFixed(3)}` },
].map((t) => ({ x: ratio(t.a, t.b), l: t.a >= t.b ? t.better : t.worse, d: `${t.show(t.b)} vs ${t.show(t.a)}`, good: t.a >= t.b }));
const hdBig = Math.max(...hd.tools.map((t) => t.tokens ?? 0));
const worse = tiles.filter((t) => !t.good).map((t) => t.l.replace(/^more /, ""));
const WHY = hdBig >= 8000
  ? `Why it cost more on this run: on Skroutz's search page, Half Dome's on-screen view still lists every off-screen button (up to ${fmtK(hdBig)} tokens per view).`
  : `Where Half Dome lost on this run: ${worse.join(" and ")}.`;
const cartLine = (label, take) => {
  const f = cartFacts(take);
  const flag = f.allWhite ? "" : ` <span class="flag">not all-white</span>`;
  return `<span class="who">${label}</span> ${esc(shortListing(f))}${f.shop ? `, ${esc(f.shop)}` : ""}, ${esc(f.price ?? "?")}${flag}`;
};
const CARTS = `In the cart · ${cartLine("Playwright:", pw)} &nbsp;·&nbsp; ${cartLine("Half Dome:", hd)}`;
const end = {
  start: cursor, end: cursor + (SQUARE ? 6.5 : 8), last: true,
  html: `<div class="ratios">${tiles.map((t, i) => `<div class="ratio" data-in="${0.2 + i * 0.25}"><div class="x" style="color:${t.good ? "var(--hd)" : "var(--warn)"}">${t.x}</div><div class="l">${esc(t.l)}</div><div class="d">Half Dome ${esc(t.d)}</div></div>`).join("")}</div>
  ${tiles.some((t) => !t.good) ? `<div class="why" data-in="1.0">${esc(WHY)}</div>` : ""}
  <div class="carts" data-in="1.15">${CARTS}</div>
  <div class="tag" data-in="1.3">Half Dome: every tab can be an agent</div>
  <div class="gh" data-in="1.6">github.com/abed42/halfdome</div>
  <div class="small" data-in="2.0">${pwRows.length} take${pwRows.length === 1 ? "" : "s"} per mode${pwRows.length === hdRows.length ? "" : ` (${hdRows.length} for Half Dome)`}, alternating, median take by time shown · ${esc(modelName(hd.model))} via Claude Code · Playwright MCP 0.0.86 · same Half Dome engine, fresh profile per take · measured 3 Dec 2026${ROUND > 1 ? "<br>Every take, including round 1 before today's tab-server fix, is in demo/out/takes.md" : ""}</div>`,
};

const scene = {
  layout: SQUARE ? "square" : "wide", size: SQUARE ? [1080, 1080] : [1920, 1080],
  fps: FPS, duration: end.end, prompt: "Buy white Nike Air Force 1 '07 in size 42 on Skroutz",
  title: { start: 0, end: TITLE_END, headline: "Same task. Same model. Same browser.", note: "Real recorded runs. Times, token counts and cost come from Claude Code's own logs.", chips: [`<b>${esc(modelName(hd.model))}</b> in Claude Code`, `<b>Playwright MCP</b> vs <b>Half Dome</b>`, `Half Dome engine · fresh profile`] },
  race, panes, explain, end, picked: { pw: pw.label, hd: hd.label },
};
mkdirSync(join(DEMO, "render"), { recursive: true });
writeFileSync(join(DEMO, "render/scene.js"), `window.SCENE = ${JSON.stringify(scene)};\n`);
if (!SQUARE) writeFileSync(join(DEMO, "render/scene-summary.json"), JSON.stringify({ round: ROUND, picked: scene.picked, duration: scene.duration, race: { start: race.start, end: race.end, F, Sd, first }, explain: explain.map((e) => [e.start, e.end]), end: [end.start, end.end], tiles }, null, 1));
console.log(`scene: ${scene.duration.toFixed(1)} s; race ${race.start.toFixed(1)}–${race.end.toFixed(1)}; explainer ${explain.length ? `${explain[0].start.toFixed(1)}–${end.start.toFixed(1)}` : "none"}; end ${end.start.toFixed(1)}–${end.end.toFixed(1)}`);
console.log(tiles.map((t) => `${t.x} ${t.l} (${t.d})`).join(" · "));
if (flags["scene-only"]) process.exit(0);

async function startShell(port) {
  const profile = join(DEMO, "render", `shell-profile-${port}`);
  rmSync(profile, { recursive: true, force: true });
  const child = spawn(SHELL, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--allow-file-access-from-files", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--font-render-hinting=none", "--disable-gpu-vsync", "about:blank"], { stdio: "ignore" });
  for (let i = 0; i < 100; i++) {
    try {
      const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      return { child, info, profile };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("headless shell did not start");
}

async function openRenderer(browser) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => browser.send(m, p, sessionId, 60000);
  await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: scene.size[0], height: scene.size[1], deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise((resolve) => browser.on("Page.loadEventFired", (_, sid) => sid === sessionId && resolve()));
  await s("Page.navigate", { url: `file://${DEMO}/video.html` });
  await loaded;
  await s("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
  return { s, targetId };
}

async function stillsOnly(browser, shots) {
  const { s, targetId } = await openRenderer(browser);
  for (const [v, file] of shots) {
    const r = await s("Runtime.evaluate", { expression: `window.renderAt(${v})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`renderAt(${v}): ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    const png = await s("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(png.data, "base64"));
  }
  await browser.send("Target.closeTarget", { targetId });
}

async function renderRange(browser, from, to, outFile, stillsAt = []) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => browser.send(m, p, sessionId, 60000);
  await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: scene.size[0], height: scene.size[1], deviceScaleFactor: 1, mobile: false });
  const loaded = new Promise((resolve) => browser.on("Page.loadEventFired", (_, sid) => sid === sessionId && resolve()));
  await s("Page.navigate", { url: `file://${DEMO}/video.html` });
  await loaded;
  await s("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
  const ff = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS), outFile], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((resolve) => ff.on("close", resolve));
  for (let f = from; f < to; f++) {
    const v = f / FPS;
    const r = await s("Runtime.evaluate", { expression: `window.renderAt(${v})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`renderAt(${v}): ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    const shot = await s("Page.captureScreenshot", { format: "jpeg", quality: 92, captureBeyondViewport: false });
    const buf = Buffer.from(shot.data, "base64");
    if (!ff.stdin.write(buf)) await new Promise((r2) => ff.stdin.once("drain", r2));
  }
  ff.stdin.end();
  await done;
  for (const [v, file] of stillsAt) {
    await s("Runtime.evaluate", { expression: `window.renderAt(${v})`, awaitPromise: true });
    const png = await s("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(png.data, "base64"));
  }
  await browser.send("Target.closeTarget", { targetId });
}

const port = 9488;
const shell = await startShell(port);
try {
  const browser = await connectFlat(shell.info.webSocketDebuggerUrl);
  if (flags.preview) {
    const shots = flags.preview.split(",").map(Number).map((v) => [v, join(DEMO, "render", `preview-${String(v).replace(".", "_")}.png`)]);
    await stillsOnly(browser, shots);
    console.log(shots.map(([, f]) => f).join("\n"));
    browser.close();
  } else await renderAll(browser);
} finally {
  shell.child.kill("SIGTERM");
}

function raceStillAt() {
  const R = scene.race;
  const big = [...panes.hd.tools].filter((t) => t.end < R.F - 2).sort((a, b) => b.tok - a.tok)[0];
  const real = big ? Math.min(big.end + 1.2, R.F - 1) : Math.min(14, R.F * 0.45);
  return R.start + R.lead + real;
}

async function renderAll(browser) {
  const total = Math.round(scene.duration * FPS);
  const from = Math.round(Number(flags.from ?? 0) * FPS);
  const to = Math.min(total, Math.round(Number(flags.to ?? scene.duration) * FPS));
  const workers = Math.max(1, Number(flags.workers));
  const segDir = join(DEMO, "render", "segments");
  rmSync(segDir, { recursive: true, force: true });
  mkdirSync(segDir, { recursive: true });
  const chunk = Math.ceil((to - from) / workers);
  const started = Date.now();
  const jobs = [];
  for (let k = 0; k < workers; k++) {
    const a = from + k * chunk, b = Math.min(to, a + chunk);
    if (a >= b) break;
    jobs.push(renderRange(browser, a, b, join(segDir, `seg-${String(k).padStart(2, "0")}.mp4`)));
  }
  await Promise.all(jobs);
  const list = readdirSync(segDir).filter((f) => f.endsWith(".mp4")).sort().map((f) => `file '${join(segDir, f)}'`).join("\n");
  writeFileSync(join(segDir, "list.txt"), list);
  const outFile = join(DEMO, flags.out);
  mkdirSync(join(outFile, ".."), { recursive: true });
  await new Promise((resolve, reject) => spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(segDir, "list.txt"), "-c", "copy", "-movflags", "+faststart", outFile], { stdio: "inherit" }).on("close", (c) => (c ? reject(new Error(`concat ${c}`)) : resolve())));
  console.log(`rendered ${to - from} frames in ${((Date.now() - started) / 1000).toFixed(1)} s → ${outFile}`);
  if (flags.stills) {
    const R = scene.race;
    const stillTimes = [
      [raceStillAt(), "out/still-1-race.png"],
      [R.start + R.lead + R.F + 1.2, "out/still-2-half-dome-done.png"],
      [explain[0].start + 4.5, "out/still-3-on-screen-view.png"],
      [end.start + 3.5, "out/still-4-end-card.png"],
    ].map(([v, f]) => [v, join(DEMO, f)]);
    await stillsOnly(browser, stillTimes);
    console.log(`stills: ${stillTimes.map(([, f]) => f).join(", ")}`);
  }
  browser.close();
}
