import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserInfo, connectBrowser, freePort, sleep } from "./cdp.mjs";

const CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
];

async function waitForPort(port, { timeout = 60000, alive = () => true } = {}) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    if (!alive()) throw new Error("the browser exited before it opened its DevTools port");
    try {
      return await browserInfo(port);
    } catch {}
  }
  throw new Error(`no DevTools endpoint on port ${port} after ${timeout / 1000} s`);
}

function pidListening(port) {
  try {
    return Number(execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]) || null;
  } catch {
    return null;
  }
}

async function launchChrome({ executable, headless = false, port }) {
  const binary = executable ?? CHROME_PATHS.find(existsSync);
  if (!binary) throw new Error("no Chrome or Chromium found; pass --chrome <path>");
  const profile = mkdtempSync(join(tmpdir(), "halfdome-chrome-"));
  const args = [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", ...(headless ? ["--headless=new"] : []), "about:blank"];
  const child = spawn(binary, args, { stdio: "ignore" });
  let exited = false;
  child.on("exit", () => (exited = true));
  await waitForPort(port, { alive: () => !exited });
  return {
    kind: "chrome",
    port,
    pid: child.pid,
    async close() {
      try {
        const browser = await connectBrowser(port);
        await browser.send("Browser.close").catch(() => {});
        browser.close();
      } catch {}
      for (let i = 0; i < 50 && !exited; i++) await sleep(100);
      if (!exited) child.kill("SIGKILL");
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

async function launchHalfDome({ app, hidden = false, port, env = {} }) {
  if (!app || !existsSync(app)) throw new Error("pass --app <path to Half Dome.app>");
  if (existsSync(join(app, "Contents/Resources/main.jsbundle")) === false && !pidListening(8081))
    console.error("Note: a Debug build of Half Dome loads its UI from a dev server on port 8081, and none is running. Start one (the Half Dome Dev launcher, or pnpm dev in the Half Dome repo) or use a Release build.");
  const data = mkdtempSync(join(tmpdir(), "halfdome-profile-"));
  writeFileSync(join(data, "onboarding.json"), JSON.stringify({ version: 1, completedAt: 1 }));
  const variables = {
    ARDIA_DATA_DIR: data,
    ARDIA_REMOTE_DEBUGGING_PORT: String(port),
    ARDIA_TEST: "cdpTabsVisible",
    ...(hidden ? { ARDIA_BACKGROUND: "1" } : {}),
    ...env,
  };
  execFileSync("open", ["-g", "-n", ...Object.entries(variables).flatMap(([k, v]) => ["--env", `${k}=${v}`]), app]);
  await waitForPort(port, { timeout: 90000 });
  const pid = pidListening(port);
  return {
    kind: "halfdome",
    port,
    pid,
    async close() {
      try {
        const browser = await connectBrowser(port);
        await browser.send("Browser.close").catch(() => {});
        browser.close();
      } catch {}
      for (let i = 0; i < 50 && pid && pidListening(port) === pid; i++) await sleep(100);
      if (pid && pidListening(port) === pid) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {}
      }
      rmSync(data, { recursive: true, force: true });
    },
  };
}

export async function launchBrowser({ kind = "chrome", app, executable, headless, hidden, port, env } = {}) {
  const chosen = port ?? (await freePort());
  return kind === "halfdome" ? launchHalfDome({ app, hidden, port: chosen, env }) : launchChrome({ executable, headless, port: chosen });
}
