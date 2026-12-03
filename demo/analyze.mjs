#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HELP = `Turns one take's raw logs into timeline.json: every tool call with its input, start and end time and result size
(measured from the growth of the model's context between turns), cumulative input tokens and cost per model turn,
and the chosen tab recording's frame list.

  node demo/analyze.mjs <take dir> [<take dir> …]`;

const WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 };

const readJsonl = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const resultText = (content) => (typeof content === "string" ? content : (content ?? []).map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[image]" : "")).join("\n"));

export function analyze(input) {
  const dir = resolve(input);
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const stream = readJsonl(join(dir, "stream.jsonl")).map(({ at, line }) => ({ at, event: JSON.parse(line) }));
  const t0 = meta.initAt ?? meta.spawnedAt;
  const rel = (at) => Math.round(at - t0) / 1000;
  const turns = [];
  const turnById = new Map();
  const tools = [];
  const toolById = new Map();
  let resultAt = null;
  let texts = [];
  for (const { at, event } of stream) {
    if (event.type === "assistant") {
      const msg = event.message ?? {};
      let turn = turnById.get(msg.id);
      if (!turn) {
        const u = msg.usage ?? {};
        turn = { id: msg.id, at: rel(at), input: u.input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0, tools: [] };
        turn.ctx = turn.input + turn.cacheWrite + turn.cacheRead;
        turnById.set(msg.id, turn);
        turns.push(turn);
      } else {
        const u = msg.usage ?? {};
        turn.output = Math.max(turn.output, u.output_tokens ?? 0);
      }
      for (const part of msg.content ?? []) {
        if (part.type === "tool_use") {
          const tool = { i: tools.length + 1, id: part.id, name: part.name.replace(/^mcp__browser__/, ""), input: part.input, start: rel(at), end: null, turn: turns.indexOf(turn) };
          tools.push(tool);
          toolById.set(part.id, tool);
          turn.tools.push(tool.i);
        } else if (part.type === "text" && part.text?.trim()) texts.push({ at: rel(at), text: part.text });
      }
    } else if (event.type === "user") {
      for (const part of event.message?.content ?? []) {
        if (part.type !== "tool_result") continue;
        const tool = toolById.get(part.tool_use_id);
        if (!tool) continue;
        tool.end = rel(at);
        tool.result = resultText(part.content);
        tool.resultChars = tool.result.length;
        tool.isError = !!part.is_error;
      }
    } else if (event.type === "result") resultAt = rel(at);
  }
  for (let k = 0; k < turns.length; k++) {
    const turn = turns[k];
    const next = turns[k + 1];
    const own = turn.tools.map((i) => tools[i - 1]);
    if (!own.length) continue;
    const growth = next ? Math.max(0, next.ctx - turn.ctx - turn.output) : null;
    const chars = own.reduce((s, t) => s + (t.resultChars ?? 0), 0) || 1;
    for (const t of own) t.tokens = growth === null ? null : Math.round((growth * (t.resultChars ?? 0)) / chars);
  }
  let w = 0, cum = 0;
  for (const turn of turns) {
    w += turn.input * WEIGHTS.input + turn.cacheWrite * WEIGHTS.cacheWrite + turn.cacheRead * WEIGHTS.cacheRead + turn.output * WEIGHTS.output;
    cum += turn.ctx;
    turn.weight = w;
    turn.cumInput = cum;
  }
  const totalCost = meta.costUsd ?? 0;
  for (const turn of turns) turn.cumCost = w ? (totalCost * turn.weight) / w : 0;

  const recorder = readJsonl(join(dir, "recorder.jsonl"));
  const urlsByTarget = new Map();
  for (const e of recorder) if (e.target && e.url) urlsByTarget.set(e.target, [...(urlsByTarget.get(e.target) ?? []), { at: rel(e.at), url: e.url, title: e.title }]);
  const recordings = (meta.recordings ?? []).map((r) => ({ ...r, skroutz: (urlsByTarget.get(r.targetId) ?? []).some((u) => /skroutz/.test(u.url)) }));
  const chosen = meta.agentTarget ? recordings.find((r) => r.targetId === meta.agentTarget) : recordings.filter((r) => r.skroutz).sort((a, b) => b.frames - a.frames)[0] ?? recordings.sort((a, b) => b.frames - a.frames)[0];
  let frames = [];
  if (chosen) {
    const frameDir = join(dir, "frames", chosen.targetId.slice(0, 8));
    frames = readJsonl(join(frameDir, "index.jsonl")).map((f) => ({ t: Math.round(f.ts - t0) / 1000, file: join(frameDir, f.file), w: f.w, h: f.h }));
  }
  const toolsLog = readJsonl(join(dir, "tools.jsonl")).map((e) => ({ ...e, t: rel(e.at) }));
  const approvals = readJsonl(join(dir, "approvals.jsonl")).map((e) => ({ ...e, t: rel(e.at) }));
  const timeline = {
    label: meta.label, mode: meta.mode, take: meta.take, model: meta.resultModel, engine: meta.engine, t0, spawnLead: meta.initAt ? Math.round(meta.initAt - meta.spawnedAt) / 1000 : null,
    seconds: resultAt, wallFromSpawn: meta.closedAt && meta.spawnedAt ? Math.round(meta.closedAt - meta.spawnedAt) / 1000 : null,
    costUsd: meta.costUsd, inputTokens: meta.inputTokens, outputTokens: meta.outputTokens, numTurns: meta.numTurns, isError: meta.isError, answer: meta.answer,
    sumTurnInput: cum, toolCalls: tools.length, tools, turns: turns.map(({ tools: _t, weight: _w, ...t }) => t), texts,
    urls: chosen ? urlsByTarget.get(chosen.targetId) ?? [] : [], recording: chosen ? { targetId: chosen.targetId, frames: frames.length } : null, frames, toolsLog, approvals,
    tabServerHash: meta.tabServerHash, pageHash: meta.pageHash,
  };
  writeFileSync(join(dir, "timeline.json"), JSON.stringify(timeline, null, 1));
  return timeline;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dirs = process.argv.slice(2);
  if (!dirs.length || dirs.includes("-h") || dirs.includes("--help")) {
    console.log(HELP);
    process.exit(dirs.length ? 0 : 2);
  }
  for (const dir of dirs) {
    const t = analyze(dir);
    console.log(`${t.label}: ${t.toolCalls} calls · ${t.inputTokens?.toLocaleString()} in (turn sum ${t.sumTurnInput.toLocaleString()}) · $${(t.costUsd ?? 0).toFixed(3)} · ${t.seconds} s · ${t.frames.length} frames · model ${t.model}`);
    for (const tool of t.tools) console.log(`  ${String(tool.start).padStart(6)}–${String(tool.end).padEnd(6)} ${tool.name.padEnd(22)} ${String(tool.tokens ?? "?").padStart(6)} tok  ${String(tool.resultChars ?? "?").padStart(7)} ch  ${JSON.stringify(tool.input).slice(0, 70)}`);
  }
}
