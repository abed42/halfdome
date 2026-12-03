# Half Dome: an agent-friendly browser

Half Dome is a Mac browser where every tab can be an agent, and Keenable is the search engine those agents use. We
built it at the Arctic Express hackathon in Espoo on 3 December 2026 (main track: Keenable × CREEM).

Type a task in the command bar and pick **✦ Ask agent**. That tab does the work while an Agent panel beside it shows
each step. It asks before it buys anything and refuses to type passwords or card numbers, so you sign in and pay
yourself. The agent is Claude Code, running on your own Claude Code login.

Keenable is how the agent finds and reads the web. With a Keenable key in `.env`, the agent searches and reads public
pages through Keenable and opens the tab only to click, type and check out. Keenable's results also show in the command
bar, under ✦ Ask agent. That's the design: Keenable as the default search engine for agents. (The browser's own search
setting, the one for people, still defaults to Google.)

CREEM sells agent tasks: 3 free, then 100 tasks for €9. Checkout runs in CREEM's test mode for now.

The browser is a fork of the open-source [Ardia](https://github.com/ardia-browser/ardia) browser, and nearly all of its
code is Ardia's ([The Half Dome app](#the-half-dome-app)). This repo is what we added: the agent tab, the runner, the
Agent panel, the benchmarks, the demo video scripts and the [site](https://halfdome-site-tau.vercel.app).

## The agent tab

Coding agents like Claude Code and Codex can already use a browser, but it's slow and expensive: they re-read whole pages
or screenshots after every click. Half Dome gives an agent a browser tab the way React gives an app the DOM: a small model
of the page, and only what changed.

- **A compact view of the page.** The agent sees every button, field and checkbox, plus the links and text that are
  actually on screen, as one short line each with a stable id. Off-screen text is a `find` away.
- **Act by id, get back the diff.** `click e42` or `type e17 "boots"`, then the tab waits until the page has settled
  (no DOM changes, no short timers left) and returns only what changed.
- **Any coding agent.** The tab is an MCP server, so Claude Code, Codex or anything else that speaks MCP can use it.
- **People stay in charge of money and logins.** A button that places an order waits for a person's yes. The tab refuses
  to type passwords or card numbers: you sign in and pay yourself.

## Results

Same agent (Claude Code with Sonnet 5.5), same browser, same task on a real shop: put white Nike Air Force 1 '07 in
size 42 into the cart on [Skroutz](https://www.skroutz.gr). [Playwright MCP](https://github.com/microsoft/playwright-mcp)
0.0.86 against the Half Dome tab, three takes each, run alternately on 3 December 2026. Input tokens include cache reads
and writes; cost is Claude Code's own figure. Medians:

| | Playwright MCP | Half Dome tab |
|---|---|---|
| Time | 49.3 s | **27.1 s** (1.8× faster) |
| Input tokens | 250,774 | **40,598** (6.2× fewer) |
| Cost | $0.098 | **$0.042** (2.4× cheaper) |
| Tool calls | 15 | **8** |

All six takes put the right shoe in size 42 in the cart. On the benchmark's test-shop checkout (median of 3, both 3/3)
the Half Dome tab took 11.5 s against 22.4 s and 13k input tokens against 103k.

<p align="center">
  <img src="demo/out/still-1-race.png" alt="Side by side: Claude Code with Playwright MCP on a Skroutz size picker, Claude Code with Half Dome already on the cart page" width="720" />
  <br />
  <sub>22 seconds into the race: Half Dome (right) is at the cart, Playwright MCP is still picking a size. The whole video plays on the <a href="https://halfdome-site-tau.vercel.app">site</a>.</sub>
</p>

![Time to finish and input tokens per task: Playwright MCP vs the Half Dome tab, medians](docs/benchmark.png)

What this doesn't show:

- These are small samples, three takes a side. Every take is in [demo/out/takes.md](demo/out/takes.md), including the
  round before this afternoon's tab-server fixes, when Half Dome was faster but cost twice as much. In the morning's
  single Skroutz run, our agent picked an ankle-boot listing instead of the sneakers.
- Reading tasks (a Wikipedia fact, the Hacker News top three) are about a tie on cost. On 20 Online-Mind2Web tasks Half
  Dome passed more (14 against 12) but was slower at the median (17.9 s against 13.8 s) and cost 15% more in total.
- The full write-up, with every place Half Dome is worse and the morning's numbers: [docs/benchmarks.md](docs/benchmarks.md).
  Run it yourself with `node bench/baseline.mjs` (below).

## Try it

You need Node 22 or newer, Claude Code signed in (`claude`), and Google Chrome (or a Half Dome build).

```bash
node demo.mjs
```

A Chrome window opens on skroutz.gr with a throwaway profile. Sign in there yourself if the task needs your account, then
type a task in the terminal, for example `find white Nike Air Force 1 '07 in size 42 and get it to checkout`. Every step
prints as it happens. If the agent reaches a button that places an order, the terminal shows the button and the totals on
the page and waits for you to type `yes`.

Options: `node demo.mjs <start URL>`, `--halfdome "/path/to/Half Dome.app"` to use Half Dome instead of Chrome,
`--no-keenable`, `--model opus`.

### The Half Dome app

The agent tab, the runner and the Agent panel are plain Node with no dependencies, and everything above works in Chrome.
The Half Dome browser itself is in `browser/`: a git submodule pointing at
[abed42/half-dome](https://github.com/abed42/half-dome), a snapshot of our fork of the open-source
[Ardia](https://github.com/ardia-browser/ardia) browser (React Native on macOS over a Chromium engine). Nearly all of
that code is Ardia's. What we changed is listed in its commit message:
- branding from late November;
- at this hackathon: the New Tab page's tucked mark and recent tabs with previews, ⌘T always giving the browser window
  the keyboard, an app icon drawn from the New Tab mark, and a bundled-build fix;
- the plugin hooks the Agent panel uses, which come from Ardia's plugin system.

Fetch it with `git submodule update --init` (190 MB). Building it takes Xcode, CocoaPods and a prebuilt engine
download, so during the hackathon the team shares a ready build directly (Apple silicon Macs only). With a build in hand:

1. Unzip it and move `Half Dome.app` to Applications.
2. The build isn't notarized, so clear the download quarantine once:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/Half Dome.app"
   ```

3. Run the demo in it: `node demo.mjs --halfdome "/Applications/Half Dome.app"`.

### The agent panel

In Half Dome, type a task in the command bar and pick **✦ Ask agent**. A panel opens on the right of the window. It shows
each step as the agent works in that tab, asks before anything is bought, and ends with the time, step count and cost.

1. Build the plugin: `HALFDOME_REPO=<half-dome checkout> node plugin/half-dome-agent/build.mjs`. It reads
   `HALFDOME_AGENT_TOKEN` from `.env` and creates it if it's missing. Half Dome loads the plugin from
   `<config folder>/plugins/half-dome-agent`. Approve it in Settings › Plugins, and again whenever `plugin.json` changes.
2. Start the runner beside the browser: `node agent-server.mjs`. It listens on port 47321 and finds the browser's
   DevTools port by itself; pass `--cdp <port>` to set it.
3. The runner serves the panel's UI from `panel/panel.js` and `panel/panel.css`, so changes there need no plugin
   rebuild: they show up the next time the panel loads.

What keeps web pages and the agent out of the runner: every route but `/health` and `/credits/return` needs the
token (`?token=` on GET, the `X-Halfdome-Token` header on POST, so a plain form post never passes); requests from web
pages (an http, https or `null` Origin) and requests for any other Host get a 403. An approval answers only the task
that asked, and times out to declined. The tab tools open only http and https pages, never the runner's or DevTools'
ports, and pressing Enter in a form whose button places an order asks for approval the same way as clicking it.

### Use it from your own coding agent

```bash
node browser.mjs
```

That opens a browser with DevTools on port 9222 and prints the command to connect:

```bash
claude mcp add halfdome -- node /path/to/halfdome/src/tab-server.mjs --port 9222
```

```bash
codex mcp add halfdome -- node /path/to/halfdome/src/tab-server.mjs --port 9222
```

Outside the demo there's no approval prompt, so the tab refuses order buttons and the agent asks you to click them.

### Benchmark

```bash
node bench/baseline.mjs --tasks shop,skroutz,wiki,hn --runs 3
```

It uses headless Chrome by default (`--browser halfdome --halfdome <app>` for Half Dome) and fetches Playwright MCP with
`npx`. `--agent codex` runs the same comparison with Codex. Results land in `~/.halfdome/bench/`.

### Keenable

Copy `.env.example` to `.env` and add your `KEENABLE_API_KEY`. The `.env` file never leaves your machine.

## How it works

- `src/page.mjs`: the agent's view of a page, built from Chromium's accessibility tree and layout over the DevTools
  protocol, plus diffs, the settle signal, search and actions.
- `src/tab-server.mjs`: the MCP server: `go`, `look`, `find`, `scroll`, `click`, `type`, the purchase gate and the
  password and card guards.
- `src/browser.mjs`, `src/cdp.mjs`: launching Chrome or Half Dome and talking DevTools.
- `agent-server.mjs`: the runner behind the Agent panel, headless Claude Code in the tab, with approvals and credits;
  `src/credits.mjs`: agent tasks and the CREEM checkout.
- `plugin/half-dome-agent/`: the Half Dome plugin for ✦ Ask agent and Keenable results in the command bar; `panel/`:
  the panel's UI.
- `demo.mjs`: the interactive demo with the approval prompt; `bench/baseline.mjs`: the benchmark; `demo/`: the race
  video's takes and scripts; `site/`: the landing site.

## Next

- **An action map per site:** remember how a site works (search, filters, checkout) and replay known flows with checks,
  so repeat tasks need almost no model calls.
- **A decision model:** a small, fast model takes routine steps; the big model plans.
- **In the engine:** move the agent view into Half Dome's Chromium, streaming accessibility changes from the renderer
  instead of polling, and linking each network request to the click that caused it.
- **Every tab an agent in the Half Dome window,** with plain tabs that no agent can touch, like incognito.
- **Remote agent tabs on Boat,** so an agent keeps working when your laptop sleeps.

## Credits

Built on [Half Dome](https://github.com/abed42/half-dome), a fork of the [Ardia](https://github.com/ardia-browser/ardia)
browser, and the Chrome DevTools Protocol. The baseline is Microsoft's
[Playwright MCP](https://github.com/microsoft/playwright-mcp). Search and reading use [Keenable](https://keenable.ai), and
agent tasks are sold through [CREEM](https://creem.io) (test mode). Agents: Claude Code and Codex.
