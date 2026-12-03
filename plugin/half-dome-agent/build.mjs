#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `Build the Half Dome Agent plugin against Half Dome's plugin SDK.

  HALFDOME_REPO=<half-dome checkout> node plugin/half-dome-agent/build.mjs [--out <dir>]

  Reads HALFDOME_AGENT_TOKEN from the halfdome folder's .env, creating and appending it when missing,
  and bakes it and the runner URL into dist/index.js and dist/panel.html.

  HALFDOME_RUNNER   the runner's URL (default http://127.0.0.1:47321)
  --out <dir>       write a complete plugin folder (plugin.json and dist/) to <dir> instead of building in place.
                    Building in place needs the default runner URL: that folder is linked into the live browser.`;

const DEFAULT_RUNNER = "http://127.0.0.1:47321";
const PLUGIN_NAME = "half-dome-agent";
const TOKEN_KEY = "HALFDOME_AGENT_TOKEN";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}

function fail(message) {
  console.error(`build.mjs: ${message}`);
  process.exit(1);
}

function optionValue(name) {
  const at = args.indexOf(name);
  if (at < 0) return null;
  const value = args[at + 1];
  if (!value || value.startsWith("--")) fail(`${name} needs a value`);
  return value;
}

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const envFile = here("../../.env");

function runnerUrl() {
  const given = (process.env.HALFDOME_RUNNER ?? DEFAULT_RUNNER).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(given);
  } catch {
    fail(`HALFDOME_RUNNER isn't a URL: ${given}`);
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash)
    fail(`HALFDOME_RUNNER must be an http origin like ${DEFAULT_RUNNER}, not ${given}`);
  return parsed.origin;
}

function tokenFromEnvFile() {
  const text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const line = text.split(/\r?\n/).find((l) => l.trim().startsWith(`${TOKEN_KEY}=`));
  if (line) {
    const value = line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    if (!/^[0-9a-f]{32,}$/i.test(value)) fail(`${TOKEN_KEY} in ${envFile} must be 32 or more hex characters`);
    return { token: value, created: false };
  }
  const token = randomBytes(24).toString("hex");
  const separator = text && !text.endsWith("\n") ? "\n" : "";
  appendFileSync(envFile, `${separator}${TOKEN_KEY}=${token}\n`, { mode: 0o600 });
  return { token, created: true };
}

const htmlAttribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

function panelPage(runner, token) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent</title>
<script>window.HALFDOME = ${scriptJson({ runner, token })};</script>
<style>
:root { color-scheme: light dark; }
html, body { margin: 0; min-height: 100%; background: var(--ardia-card, var(--ardia-background, Canvas)); color: var(--ardia-text, CanvasText); font: 13px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
#halfdome-offline { padding: 20px 16px; }
#halfdome-offline[hidden] { display: none; }
#halfdome-offline h1 { margin: 0 0 6px; font-size: 13px; font-weight: 600; }
#halfdome-offline p { margin: 0 0 10px; color: var(--ardia-text-secondary, GrayText); }
#halfdome-offline code { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
#halfdome-offline button { font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid color-mix(in srgb, currentColor 28%, transparent); background: transparent; color: inherit; cursor: pointer; }
</style>
<link rel="stylesheet" href="${htmlAttribute(`${runner}/panel.css`)}">
</head>
<body>
<div id="halfdome-offline" hidden>
<h1>The agent isn't running</h1>
<p>Start it in the halfdome folder with <code>node agent-server.mjs</code>. This panel connects as soon as it's up.</p>
<button type="button" id="halfdome-retry">Try Again</button>
</div>
<script>
(() => {
  const runner = window.HALFDOME.runner;
  const offline = document.getElementById("halfdome-offline");
  const reachable = () => fetch(runner + "/health", { mode: "no-cors", cache: "no-store" }).then(() => true, () => false);
  const reloadWhenUp = () => reachable().then((up) => (up ? location.reload() : setTimeout(reloadWhenUp, 2000)));
  let shown = false;
  window.HALFDOME.showOffline = () => {
    if (shown) return;
    shown = true;
    reachable().then((up) => {
      offline.hidden = false;
      if (!up) return void setTimeout(reloadWhenUp, 2000);
      offline.querySelector("h1").textContent = "The agent runner is out of date";
      offline.querySelector("p").textContent = "It's running at " + runner + " but didn't send this panel. Restart node agent-server.mjs with the latest code, then try again.";
    });
  };
  document.getElementById("halfdome-retry").addEventListener("click", () => location.reload());
})();
</script>
<script src="${htmlAttribute(`${runner}/panel.js`)}" onerror="window.HALFDOME.showOffline()"></script>
</body>
</html>
`;
}

const outArg = optionValue("--out");
const runner = runnerUrl();
if (!outArg && runner !== DEFAULT_RUNNER) fail(`building in place needs the default runner URL (${DEFAULT_RUNNER}); pass --out <dir> to build for ${runner}`);

const target = outArg ? resolve(outArg) : here(".");
if (outArg && basename(target) !== PLUGIN_NAME) console.warn(`build.mjs: Half Dome loads a plugin only from a folder named ${PLUGIN_NAME}, and ${target} isn't`);

const repo = resolve(process.env.HALFDOME_REPO ?? here("../../../half-dome"));
const sdk = (path) => join(repo, "packages/plugin-sdk/src", path);
if (!existsSync(sdk("index.ts"))) fail(`no plugin SDK at ${sdk("index.ts")}; set HALFDOME_REPO to the half-dome checkout`);
const { build } = createRequire(join(repo, "package.json"))("esbuild");

const { token, created } = tokenFromEnvFile();
const dist = join(target, "dist");
mkdirSync(dist, { recursive: true });
const outfile = join(dist, "index.js");

await build({
  entryPoints: [here("src/index.ts")],
  outfile,
  bundle: true,
  format: "iife",
  platform: "neutral",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "@ardia/plugin-sdk",
  legalComments: "none",
  charset: "utf8",
  define: { HALFDOME_RUNNER: JSON.stringify(runner), HALFDOME_TOKEN: JSON.stringify(token) },
  alias: {
    "@ardia/plugin-sdk/jsx-runtime": sdk("jsxRuntime.ts"),
    "@ardia/plugin-sdk/jsx-dev-runtime": sdk("jsxRuntime.ts"),
    "@ardia/plugin-sdk": sdk("index.ts"),
  },
  logLevel: "warning",
});

writeFileSync(outfile, readFileSync(outfile, "utf8").replace(/\/\* @__PURE__ \*\/ /g, "").split("\n").filter((line) => !/^\s*\/\/ /.test(line)).join("\n"));
writeFileSync(join(dist, "panel.html"), panelPage(runner, token));
if (outArg) copyFileSync(here("plugin.json"), join(target, "plugin.json"));

console.log(`built ${target} for ${runner}${created ? `; added ${TOKEN_KEY} to ${envFile}` : ""}`);
