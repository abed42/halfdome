#!/usr/bin/env node
import { parseArgs } from "node:util";
import { launchBrowser } from "./src/browser.mjs";

const HELP = `Open a browser with a DevTools port that the Half Dome tab server can attach to, and keep it open until Ctrl-C.

  node browser.mjs [--port 9222] [--halfdome <path to Half Dome.app>] [--chrome <path>] [--headless]`;

const { values: flags } = parseArgs({ options: { port: { type: "string", default: "9222" }, halfdome: { type: "string" }, chrome: { type: "string" }, headless: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
if (flags.help) {
  console.log(HELP);
  process.exit(0);
}
const browser = await launchBrowser(flags.halfdome ? { kind: "halfdome", app: flags.halfdome, port: Number(flags.port) } : { kind: "chrome", executable: flags.chrome, headless: flags.headless, port: Number(flags.port) });
console.log(`${browser.kind === "halfdome" ? "Half Dome" : "Chrome"} is open with DevTools on port ${browser.port}. Connect an agent with:`);
console.log(`  claude mcp add halfdome -- node ${new URL("./src/tab-server.mjs", import.meta.url).pathname} --port ${browser.port}`);
console.log(`  codex mcp add halfdome -- node ${new URL("./src/tab-server.mjs", import.meta.url).pathname} --port ${browser.port}`);
console.log("Ctrl-C closes it.");
await new Promise((resolve) => process.on("SIGINT", resolve));
await browser.close();
