## Scores

Each criterion is out of 10. For risk, 10 means lowest risk.

| Design | Speed and token gain over Playwright MCP | Feasible today | Novelty (what Boat judges) | Demo clarity | Long-term value for Half Dome | Risk | Total |
|---|---|---|---|---|---|---|---|
| **A. adom**: React-style agent DOM, a sidecar over raw CDP | 7 | 8 | 5 | 7 | 7 | 7 | **41** |
| **B. Agent Tree**: Blink's accessibility diff tapped in the engine, served as an `Agent.*` domain | 6 | 3 | 7 | 4 | 9 | 4 | **33** |
| **C. NetMap**: learns a site's API from the agent's clicks, replays it in the page, falls back to the DOM | 8 | 7 | 7 | 9 | 6 | 4 | **41** |

- **A** is the safest base. Its core idea, compact snapshots with stable ids, diffs and settle, is already done by browser-use, Stagehand, agent-browser and Half Dome's own `ardia browse`, so judges won't see it as new. The prototype it grows from already beats Playwright MCP on the shop task, measured.
- **B** is the right engine design and the best long-term bet. None of it can be built today: there is no Chromium tree on this Mac and only 19–22 GiB is free. Its stand-in for today ("agentd") still pulls 1.5–3.8 MB of accessibility JSON per step.
- **C** has the strongest demo. The probe replayed search, add to cart and checkout in 3 CDP commands and 6–8 ms. The DOM path took 19 input commands, 6 accessibility snapshots and about 1.2 s of settle waits. Replaying network requests is still prior art (agent-browser's saved flows, Unbrowse, Integuru). It only helps on sites whose UI runs on JSON APIs, and it carries the most terms-of-service and write risk.

**Recommendation:** use A as the base (observe and act), add C as the novel layer that learns each site, and put B behind A's host interface as the engine roadmap. The model sees the same protocol whichever one is underneath.

---

# Making Half Dome the fastest browser for coding agents

## 1. The agent DOM, in plain terms

Today's agent tools work the slow way. After every click they re-read the whole page and send it to the model: a screenshot, or a full accessibility dump (3 MB of JSON on a long Wikipedia article). The model pays for every token again on every turn.

The agent DOM works like React. Keep a small model of the page next to the browser. When something changes, send the model only the change, said in plain words. Let the agent say what it wants done, and let the browser work out the clicks.

| React | Agent DOM |
|---|---|
| The DOM, which is expensive to touch | Two expensive surfaces: the page (CDP round trips, megabytes of JSON) and the model's context (tokens). The context only grows, so every token we send stays there. |
| Virtual DOM | A compact tree of the page, built by a script in an isolated world inside each document. Each node has a handle, role, name, value, state, whether it is on screen, and its box. A full re-render takes 0.3–4.6 ms (measured). |
| Committed tree | What *this model has already been told* about this tab. Diffs are taken against that, not against the current screen. Otherwise scrolling looks like everything was "removed". The probe made exactly this mistake: a 307-token diff against a 290-token view. |
| `key` | A stable handle per element (a WeakMap entry or backendNodeId), plus a fingerprint of role, name and position so we can find an element again after a framework rebuilds it. |
| Reconciliation | Diff, then patch lines (`+`, `-`, `~`) plus events that say what happened: "dialog opened 'Your cart'", "alert: Order placed", "list grew by 12". |
| Batching | One `act` call with N steps gives one settle, one patch and one model turn. |
| `setState` (declarative) | `act({fill:{Email:'x'}, check:'Terms', click:'Place order', until:'alert'})`. Steps that are already true are skipped. |
| Suspense | Settle: nothing is reported until the page is stable or the 4 s cap is hit, and then it says "still loading". |
| `useEffect` | An effects receipt: requests, navigations, dialogs and downloads seen during that action. |
| Portals | When a modal dialog is open, the view shows only the dialog. |
| State and props, the data the UI is drawn from | The site's own JSON API. NetMap reads and writes that directly for flows it has learned. |
| memo | A per-site action map: learned operations, settle timings and noise to collapse. |
| Host config (react-dom vs react-native) | Today: CDP plus the in-page script. Later: Half Dome's engine behind the same protocol. |

Where the analogy breaks:
- The page owns the truth, not us.
- Pages destroy our "keys" when they re-render.
- The model needs a summary of what changed in meaning, not a structural diff. Playwright shipped an incremental-snapshot diff mode and removed it in March 2026 as "inefficient". Its maintainers published no data.

Chromium already has a real virtual-DOM diff. Blink's `AXTreeSerializer` sends screen readers only the accessibility nodes that changed, with flow control. Using it from Half Dome's engine is the long-term version of this idea (section 4).

## 2. Recommended architecture

Stability tags:
- **[S]** stable CDP
- **[E]** experimental CDP
- **[HD]** already in Half Dome, no rebuild
- **[ENG]** needs an engine change: new engine key and an incremental Chromium build
- **[?]** not verified

| Layer | Today (no engine change) | Later (engine) |
|---|---|---|
| **Connect and policy** | On Half Dome: `control.devtoolsEndpoint` for the token connection, `windows` for each tab's target id, `offscreen`, `tabs.hold` and `/ardia/active` **[HD]**. Attach only to agent tabs. The engine already keeps attached tabs rendering **[HD]**. On stock Chromium (Boat): `--remote-debugging-port` plus `Emulation.setFocusEmulationEnabled` **[E]**. Without it, a hidden tab got 3 timer ticks per second and 0 animation frames (measured). | Enforce "a plain tab is the opt-out" using the unused `g_ardia_devtools_may_attach` and `g_ardia_devtools_may_input` seams. That is layer code only, no new Chromium patch **[ENG]**. |
| **Observe** | The in-page runtime from `Page.createIsolatedWorld` plus `Runtime.addBinding(executionContextId)` (command **[S]**, `bindingCalled` event **[E]**). It needs no `Runtime.enable` and is invisible to page scripts (measured on Chrome 153). Inside the page: MutationObserver, `checkVisibility`, `getBoundingClientRect`, `:modal`. Accessibility domain **[E]** only as a per-node fallback and to check our role and name output. | A per-tab `ui::AXTree` mirror fed by `WebContentsObserver::AccessibilityEventReceived`, with `ui::AXEventGenerator` for the "what changed" events **[ENG]** (internal API). `Page.getAnnotatedPageContent` **[E]** adds geometry and catches clickables the accessibility tree misses (27 extra on GitHub). It works on Half Dome's Chromium 158 test instance (confirmed in the probe9 output) but **failed on Chrome for Testing 153**, so not on Boat as set up today. |
| **Map** | NetMap: `Network.requestWillBeSent`, `loadingFinished`, `getResponseBody` and `getRequestPostData` **[S]**. Each request value is traced to the text the agent typed, the element it clicked, a form field, a meta tag or cookie, or an earlier response, and compiled into typed per-origin operations. Requests are tied to an action by time window minus background requests. `hasUserGesture` **[E]** is useless here: 4 of 6 background polls carried it. Where a site declares its own WebMCP tools, prefer them: WebMCP domain **[E]**, which enables on 158. | Exact action-to-request causality through Blink task attribution. That needs a Blink patch, and whether it covers fetch in 158 is **[?]**. Settle per action from `Document::ActiveResourceRequestCount` **[ENG]**. |
| **Decide** | The coding agent (Claude Code or Codex) is the only model. The sidecar resolves targets in a fixed order: handle, then role and name, then list row, then word overlap. It never runs a model in the browser, which fits "AI only through the plugin". | The same. Any cheap-model resolver ships as a plugin program that is off by default. |
| **Act** | Clicks use `Input.dispatchMouseEvent` **[S]** after an in-page hit test. If something covers the target, the click is refused and the response names what covers it. Typing uses `Input.insertText` **[E]**, with `dispatchKeyEvent` **[S]** as the fallback. Native selects are set in the page, as Playwright's `selectOption` does (credited). Learned operations replay as a single `fetch` in the isolated world through `Runtime.evaluate(contextId)` **[S]**: same origin, cookies and CSRF token, which never reach the model. | Validated actions inside the renderer through `ChromeRenderFrame.InvokeTool`, one IPC instead of about 4 round trips **[ENG][?]**. Helium's disable-ai patch neuters the actor service. It may also need the GlicActor feature switched on, which could conflict with the AI-only-through-plugins rule. |
| **Verify** | Settle means: a 500 ms minimum on a site's first visit, 100 ms with no DOM changes, no new fetch or XHR still in flight, no pending navigation, and the `until` condition met. Caps are 800 ms when nothing happens and 4 s overall. Replayed operations get four checks: V0 transport and challenge page, V1 response shape, V2 read-back, V3 UI (reload, or flag the UI as stale; measured: the cart badge stayed stale after a replay). | Chromium's `PageStabilityMonitor` (network, main thread and the paints the interaction caused) through `CreatePageStabilityMonitor` **[ENG][?]**. |
| **Serve** | One MCP server over stdio, with five fixed tools: `open`, `view`, `find`, `read`, `act`. NetMap adds `ops`, `run` and `commit`; consequential writes go only through `commit`. Output is plain lines that only grow and don't change on re-read, so the prompt cache stays warm. Ships as a Half Dome plugin `programs` entry with the `control` permission **[HD]**. | Mirror the same tools as public control-socket verbs (the planned mediated browse verbs) and as an `Agent.*` domain on the token connection. Asynchronous replies need one more hunk in `chromium-devtools-control-token.patch` **[ENG]**. |

## 3. Is Playwright the right call?

**Not as the foundation. Yes as the baseline we beat.**

- Playwright is a client library over the same CDP Half Dome already speaks. It adds a relay hop and no engine access. It can't use Blink's accessibility diff, Annotated Page Content, the stability monitor or Half Dome's own pieces (`offscreen`, `tabs.hold`, `/ardia/active`, the `windows` target ids).
- Its AI snapshot is a full traversal by injected page script on every call: 218 KB, about 55k tokens, on the Wikipedia test page. Its diff mode was removed.
- browser-use left Playwright for raw CDP, citing relay hops, drift and hangs. Stagehand did the same in v3, then moved inside the browser in v4. Half Dome's own `ardia browse` chose raw CDP too.
- Our numbers on the same browser (Claude Code with the `sonnet` alias, Playwright MCP 0.0.86 attached with `--cdp-endpoint`, 3 runs, all successful; I re-read `results.json`):
  - Shop checkout: prototype 19.5–23.5k input tokens against Playwright's 93.6–103k. Cost $0.016–0.019 against $0.040–0.043.
  - Hacker News: 5.4k against 17.4k tokens, but **the same cost**.
  - Wikipedia: **the prototype lost on tokens in 2 of 3 runs** (about 30k against 26.5k), because it pulled the whole page.
- Keep a pinned Playwright MCP arm in every benchmark. Borrow its in-page behaviours, such as `selectOption`, with credit.
- Caveat: Playwright's `connectOverCDP` may attach to every tab. On Half Dome that would keep every tab rendering **[?]**. Run the baseline on a test instance or Chrome for Testing, never on your daily profile.

## 4. What to build

### Today, in order (fresh public repo, crediting Half Dome, Playwright and dom-accessibility-api)

0. **The probes from this research** are in `research/`: the in-page agent DOM runtime (`research/adom/`), the NetMap
   record-and-replay probe with its JSON-API shop (`research/netmap/`), and the CDP measurement scripts with their
   outputs (`research/probe/`). Turn them into product code in `src/` rather than shipping them as they are.
1. **Sidecar core.** Connect with `--port` (any Chromium) or `--halfdome` (token connection). Inject the isolated-world runtime and re-inject on navigation. Count in-flight requests from Network events. Implement the settle rule. `act` covers click, fill, select and press, with the hit-test refusal. Serve MCP over stdio with `open`, `view`, `find`, `read` and `act`. `find` returns whole rows or paragraphs, which fixes the Wikipedia regression.
2. **Minimal NetMap.** Record, compile, then `run` and `commit` on the JSON-API shop fixture (`shop2`). Reads and non-consequential writes replay; checkout goes only through `commit`. Add the V0–V2 checks and fall back to the DOM when a check fails.
3. **Benchmark** (`bench/run.mjs`). Arms: Playwright MCP 0.0.86, the compact DOM tab, and NetMap warm. Tasks: shop, shop2, wiki, hn. 3 runs each in rotated order, with a pinned model id recorded from stream-json. Output: `results.json` and `report.md`.
4. **Run it on Boat.** One `--type default` VM, `--ttl 7200 --no-snapshots`, Chrome for Testing headless with the fixtures on the same VM. **The boat CLI isn't installed on this Mac. Installing it and signing in is your step.** The API key goes in as an environment variable and never into the repo.

**——— Cut line: freeze by 17:00, leaving an hour for the submission ———**

5. A Chrome DevTools MCP arm, and a cold NetMap arm.
6. A Claude in Chrome arm on the Mac. Try `claude -p --chrome`; if it can't drive the extension, do 3 manual runs and read usage from the transcript JSONL. Label them as manual.
7. Semantic events from the diff (dialog, alert, list growth, invalid field), `until` conditions evaluated in the page, list templating.
8. A demo against your real Half Dome through the token connection.

### After the hackathon (engine, in `//chrome/browser/ardia/ac_agent_*.cc`)

- **Week 1:** a per-tab accessibility mode (web contents only, no native APIs, no inline text boxes), the `ui::AXTree` mirror, `AXEventGenerator`, per-session versions, and the `Agent.*` domain plus the send-later patch hunk. The sidecar switches to it automatically when it exists. The model's output doesn't change.
- **Week 2:** join Annotated Page Content for geometry and occlusion. Wire the plain-tab opt-out through the unused seams. Add telemetry: counts, settle times, refusal reasons, no URLs.
- **Weeks 3–4:** exact request causality through task attribution (Blink patch). Try `InvokeTool` and `PageStabilityMonitor`, and drop them if they need GlicActor turned on.
- **Later:** move a live agent tab to a Boat VM with per-origin consent. Turn learned operations into WebMCP-shaped typed tools.

Every engine step needs a warm tree (Mac mini or a Boat `xlarge` builder) and new Mac and Linux engines.

## 5. Benchmark design

- **Agent:** Claude Code in print mode, `claude -p --output-format stream-json`. One pinned model id, recorded. The same system prompt for every arm. `--tools ""`, `--strict-mcp-config`, no WebFetch or WebSearch, a 300 s cap per run.
- **Arms:**
  - A. Playwright MCP 0.0.86 (`--cdp-endpoint`, default snapshots)
  - B. Claude in Chrome, in real Chrome with a dedicated profile. It's a different browser, so report that as a confound.
  - C. The compact DOM tab (adom)
  - D. NetMap cold
  - E. NetMap warm, using a map compiled in an earlier, separate run
  - Optional: Chrome DevTools MCP, and `ardia browse` behind a thin MCP wrapper, as Half Dome's own baseline.
- **Tasks, each scored from server state or a public API, never from what the agent claims:**

  | Task | What it tests |
  |---|---|
  | shop-buy | Multi-step acting, judged from the server's order log. Exactly one order. |
  | shop2 | The warm map with new parameters |
  | async combobox, delayed toast, modal confirm | Settle |
  | 300-row infinite list | Templating and `find` |
  | Wikipedia at a pinned `oldid` | A long-page read |
  | Hacker News top 3 | A server-rendered list, a neutral task |
  | TodoMVC | Negative control: no API, so NetMap must fall back without losing |

- **Metrics:** success k/n; uncached input, cache write, cache read and output tokens; billed cost; turns and tool calls; wall time and model time; bytes per tool result; CDP messages and bytes (from a WebSocket proxy); and for NetMap, the share of steps served by a learned operation.
- **Runs:** at least 3 per cell, 5 if the budget allows, in rotated arm order, with a fresh profile and reset fixtures each run. Report cold-cache and warm-cache runs separately. Budget roughly $5–25.
- **What would convince:**
  - Success no worse than Playwright MCP on every task.
  - On the multi-step tasks, median **billed cost** at least 2× lower and turns at least 30% fewer. Tokens alone don't count: Hacker News had 3× fewer tokens at the same cost.
  - NetMap warm at least 3× cheaper than the DOM tab on shop and shop2.
  - No more than 10% worse on the neutral reading tasks.
  - All of it reproducible with one command (`node bench/run.mjs …` or `bench/boat.sh`).
  - No significance claims at n=3. At n=5, a sign test across tasks.

## 6. Risks and how the design handles them

- **Prompt injection from page content.** All page text and JSON is marked untrusted. Response data can never pick the next operation or add a URL. Replay only uses templates recorded on the tab's own origin. Consequential writes (checkout, pay, send, delete) go through a separate `commit` tool that the agent's own permission prompt approves, never the model's say-so. WebMCP tool output is untrusted by design.
- **Credentials.** CSRF tokens, session cookies and idempotency keys are filled inside the page and never shown or logged. Password, one-time-code and card fields are never captured. Maps store value types, never values, and are never synced. The DevTools token gives full browser access. Keeping plain tabs out is only the sidecar's policy until the engine seam is wired, so say that plainly in the README.
- **Terms of service for API replay.** Replay is off per site until the user turns it on. Finance, health and government sites are off by default. Requests are rate-capped, `Retry-After` is honoured, there is no bulk use, and private-API maps are never shared. Official APIs and a site's own WebMCP tools come first. Sites with bot management or signed requests stay DOM-only. CAPTCHAs and challenge pages stop the run and go to a person; they are never solved.
- **Writes and double-submits.** Writes go out at most once, with idempotency keys and no automatic retry. When the outcome is unknown, read back instead of resending. Fields the page computes, such as totals, are recomputed in the page or the operation is refused. The model never fills them.
- **Flaky sites and settle.** A 100 ms quiet rule missed a confirmation that appears after a 300 ms timer (measured). That is why there is a 500 ms minimum on first visit, `until` conditions, and a "still loading" flag at the cap. Stale handles return candidates instead of failing. Diffs fall back to a fresh view when the patch would be more than about 60% of one. Live sites drift, so pin Wikipedia by `oldid` and run tasks in the same time window on every VM.
- **Experimental CDP.** Isolated worlds, `insertText`, focus emulation, Accessibility and Annotated Page Content can change. Pin the Chromium version and rerun the no-model probe whenever Half Dome's engine moves.

### Not confirmed by the research

- **No model has run adom or NetMap yet.** Every end-to-end gain for them is an estimate: shop at about 8–11k tokens with 2–3 calls, NetMap warm about 3× cheaper than the DOM tab. Only the prototype vs Playwright MCP numbers are billed measurements, and the model behind the `sonnet` alias wasn't recorded.
- **Claude in Chrome and `ardia browse` have never been measured.** Whether `claude -p --chrome` works without a person at the keyboard is unknown.
- **Every engine path was read in source only:** the accessibility tap without native APIs, `InvokeTool`, `PageStabilityMonitor`, task attribution for fetch. Whether they work in a Helium build, and whether they need GlicActor on, is unknown. Annotated Page Content is the one engine-made feature confirmed working on Half Dome 158, and only on the test-only DevTools port, not on the token connection.
- **NetMap replay looking like UI traffic** was shown only against a local server. Sites with bot management are untested. Linking actions to requests by time window will misattribute requests on busy pages.
- **Remote savings for an agent on a Boat VM** are worked out from call counts, never timed. Boat itself hasn't been tried this session.
- **The role and name agreement** between the in-page tree and Chromium's accessibility tree (target 95% or better) hasn't been measured.
- **Token counts outside billed runs** are characters divided by 4.

Probe outputs checked: `research/probe/out/` (Annotated Page Content on Half Dome's Chromium 158, the Playwright
snapshot sizes, the accessibility-event measurements) and the baseline results summarised in the README.