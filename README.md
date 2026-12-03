# Half Dome: every tab can be an agent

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
- **Reads cheaply with Keenable.** With a Keenable key, the demo reads public pages through Keenable and opens the tab
  only to click, type and check out.

## Results

Measured on 3 December 2026: the same model (Claude Sonnet 5.5 through Claude Code) drove the same browser through
either [Playwright MCP](https://github.com/microsoft/playwright-mcp) 0.0.86 or the Half Dome tab, on the same tasks. A
task counts as done only if an independent check agrees (the test shop's server records the order; the answer must
contain the right fact). Costs are Claude Code's list-price figures, prompt caching included.

| Task | Tool | Done | Tool calls | Input tokens | Cost | End to end |
|---|---|---|---|---|---|---|
| Checkout on a test shop (median of 3) | Playwright MCP | 3/3 | 10 | 102,742 | $0.041 | 25.7 s |
| | **Half Dome tab** | 3/3 | 8 | **23,507** | **$0.017** | **18.0 s** |
| Real shop: Skroutz, size 42 into the cart (1 run each) | Playwright MCP | yes, plus one item it didn't mean to add | 28 | 468,846 | $0.171 | 80.4 s |
| | **Half Dome tab** | yes | 10 | **144,650** | **$0.102** | **28.9 s** |
| Look up a fact on Wikipedia (median of 3) | Playwright MCP | 3/3 | 2 | 26,541 | $0.012 | 10.0 s |
| | **Half Dome tab** | 3/3 | 2 | **8,516** | **$0.010** | 9.4 s |
| Read the Hacker News top three (median of 3) | Playwright MCP | 3/3 | 2 | 17,366 | $0.010 | 8.1 s |
| | **Half Dome tab** | 3/3 | 1 | **5,386** | $0.011 | **7.0 s** |

What this shows, and what it doesn't:

- The biggest wins are on interactive work: about 4× fewer tokens and less than half the cost on the checkout, and
  nearly 3× faster on the real shop. Reading tasks are close to a tie on cost, because Playwright MCP's large, repeated
  context is cheap once cached.
- These are small samples (one to three runs). The Wikipedia figure for the Half Dome tab comes from a separate run of
  three after a search fix. On Skroutz our agent picked an ankle-boot listing where Playwright found the '07 sneakers.
- Run it yourself: `node bench/baseline.mjs` (below).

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
- `demo.mjs`: the interactive demo with the approval prompt; `bench/baseline.mjs`: the benchmark.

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
[Playwright MCP](https://github.com/microsoft/playwright-mcp). Reading uses [Keenable](https://keenable.ai). Agents:
Claude Code and Codex.
