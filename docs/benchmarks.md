# Benchmarks: Half Dome's tab server vs Playwright MCP

![Time to finish and input tokens per task: Playwright MCP vs the Half Dome tab, medians](benchmark.png)

| Task (medians) | Playwright MCP time | Half Dome time | Playwright MCP input tokens | Half Dome input tokens |
|---|---|---|---|---|
| Real shop: Skroutz, size 42 into the cart (3 takes each) | 49.3 s | **27.1 s** | 250,774 | **40,598** |
| Test-shop checkout (3 runs each) | 22.4 s | **11.5 s** | 103,359 | **13,238** |
| Wikipedia look-up (3 runs each) | 9.9 s | **8.5 s** | 26,137 | **9,341** |
| Hacker News top three (3 runs each) | 8.8 s | **6.6 s** | 17,393 | **6,305** |
| 20 Online-Mind2Web look-ups (per task) | **13.8 s** | 17.9 s | 36,583 | **10,568** |

The Skroutz row comes from the recorded race (`demo/out/takes.md`, round 2); the other rows are this document's frozen-copy runs below.

Re-measured on the afternoon of 3 December 2026, after the tab server was rewritten to send much smaller results. The README's numbers are from that morning, before the rewrite; they are shown beside the new ones throughout.

Both tools are driven by the same agent and model (Claude Code 2.1.326, `claude -p --model sonnet`, which resolved to `claude-sonnet-5-5`) in the same browser (headless Chrome 158.0.8127.89). "Playwright MCP" is Microsoft's `@playwright/mcp@0.0.86`; "Half Dome" is `src/tab-server.mjs` with `src/page.mjs`.

Other sessions were still editing those two files while this was measured, so the headline runs use a frozen copy of the code taken at 16:09:15: tab-server `cd816e307e23`, page `0686ad3d93ef` (first 12 hex digits of sha256). These numbers describe that copy; the live tree may have moved on since. An earlier run on the live tree, during which the tab server changed, is reported separately at the end and is not part of the headline.

Every figure below was computed by a script from the result files in `bench/results/2026-12-03/` (`baseline.json`, `mind2web.json`, and `baseline-first-run.json` for the earlier run) and checked against them a second time by a separate script.

## Headline

Medians from the frozen-copy runs. Time is end to end, from starting `claude` to its exit. Input tokens include cache writes and cache reads. The ratio rows are Half Dome ÷ Playwright: below 1.00, Half Dome's number is lower.

| task | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| Test-shop checkout | Playwright MCP | 3/3 | 10 | 103,359 | $0.043 | 22.4 s |
|  | Half Dome | 3/3 | 5 | 13,238 | $0.013 | 11.5 s |
| | Half Dome ÷ Playwright | | 0.50 | 0.13 | 0.31 | 0.52 |
| Wikipedia look-up | Playwright MCP | 3/3 | 2 | 26,137 | $0.010 | 9.9 s |
|  | Half Dome | 3/3 | 2 | 9,341 | $0.010 | 8.5 s |
| | Half Dome ÷ Playwright | | 1.00 | 0.36 | 0.95 | 0.86 |
| Hacker News top three | Playwright MCP | 3/3 | 2 | 17,393 | $0.010 | 8.8 s |
|  | Half Dome | 3/3 | 1 | 6,305 | $0.011 | 6.6 s |
| | Half Dome ÷ Playwright | | 0.50 | 0.36 | 1.12 | 0.75 |
| Online-Mind2Web, 20 tasks (medians per task) | Playwright MCP | 12/20 | 3 | 36,583 | $0.0192 | 13.8 s |
|  | Half Dome | 14/20 | 2.5 | 10,568 | $0.0188 | 17.9 s |
| | Half Dome ÷ Playwright | | 0.83 | 0.29 | 0.98 | 1.30 |

The same in words:

- **Test-shop checkout**, Half Dome vs Playwright MCP: passed 3/3 vs 3/3; tool calls 5 vs 10 (2.0× fewer); input tokens 13,238 vs 103,359 (7.8× fewer); cost $0.0135 vs $0.0431 (3.2× lower); time 11.5 s vs 22.4 s (48% shorter).
- **Wikipedia look-up**, Half Dome vs Playwright MCP: passed 3/3 vs 3/3; tool calls 2 for both; input tokens 9,341 vs 26,137 (2.8× fewer); cost $0.0097 vs $0.0102 (5% lower); time 8.5 s vs 9.9 s (14% shorter).
- **Hacker News top three**, Half Dome vs Playwright MCP: passed 3/3 vs 3/3; tool calls 1 vs 2 (2.0× fewer); input tokens 6,305 vs 17,393 (2.8× fewer); cost $0.0109 vs $0.0097 (12% higher); time 6.6 s vs 8.8 s (25% shorter).
- **Online-Mind2Web subset**, Half Dome vs Playwright MCP: passed 14/20 vs 12/20; median tool calls 2.5 vs 3 (17% fewer); median input tokens 10.6k vs 36.6k (3.5× fewer); median cost $0.0188 vs $0.0192 (2% lower); total cost $0.554 vs $0.480 (15% higher); median time 17.9 s vs 13.8 s (30% longer). Both passed 12 tasks; on those Half Dome was cheaper on 6 and faster on 4.

## Since the morning

Morning figures for the three baseline tasks are the README's, which are rounded, so the percentages on cost are rough. For Online-Mind2Web they come from the morning's result file (`~/.halfdome/bench/mind2web-2026-12-03T12-41-19-516Z/results.json`), whose summary matches the README. Playwright MCP is the same version in both, so its drift from morning to now shows how much these numbers move between runs for reasons that have nothing to do with the tab server.

- **Test-shop checkout.** Half Dome: tool calls 8 to 5, input tokens 23,507 to 13,238 (−44%), cost $0.017 to $0.013 (−21%), time 18.0 s to 11.5 s (−36%). Playwright MCP, which did not change: tool calls 10 both times, input tokens 102,742 to 103,359 (+1%), cost $0.041 to $0.043 (+5%), time 25.7 s to 22.4 s (−13%).
- **Wikipedia look-up.** Half Dome: tool calls 2 both times, input tokens 8,516 to 9,341 (+10%), cost $0.010 both times, time 9.4 s to 8.5 s (−10%). Playwright MCP, which did not change: tool calls 2 both times, input tokens 26,541 to 26,137 (−2%), cost $0.012 to $0.010 (−15%), time 10.0 s to 9.9 s (−1%).
- **Hacker News top three.** Half Dome: tool calls 1 both times, input tokens 5,386 to 6,305 (+17%), cost $0.011 both times, time 7.0 s to 6.6 s (−6%). Playwright MCP, which did not change: tool calls 2 both times, input tokens 17,366 to 17,393 (±0%), cost $0.010 both times, time 8.1 s to 8.8 s (+9%).
- **Online-Mind2Web subset.** Half Dome: passed 13 of 20 to 14 of 20, median tool calls 3 to 2.5, median input tokens 16.4k to 10.6k (−36%), median cost $0.0257 to $0.0188 (−27%), total cost $0.535 to $0.554 (+4%), median time 25.1 s to 17.9 s (−29%). Playwright MCP, which did not change: passed 14 of 20 to 12 of 20, median tool calls 2.5 to 3, median input tokens 30.7k to 36.6k (+19%), median cost $0.0177 to $0.0192 (+8%), total cost $0.573 to $0.480 (−16%), median time 14.7 s to 13.8 s (−6%).

## Where Half Dome is worse

Listed by the script from the same medians: every place where Half Dome's number is worse than Playwright's, or worse than its own morning number.

- Wikipedia look-up: Half Dome's median input tokens went up since the morning (8,516 to 9,341).
- Hacker News top three: higher cost (median $0.0109 vs $0.0097).
- Hacker News top three: Half Dome's median input tokens went up since the morning (5,386 to 6,305).
- Online-Mind2Web subset: higher total cost ($0.554 vs $0.480).
- Online-Mind2Web subset: slower at the median (17.9 s vs 13.8 s).
- Online-Mind2Web subset: on 6 of the 12 tasks both passed, Half Dome was not cheaper.
- Online-Mind2Web subset: on 8 of the 12 tasks both passed, Half Dome was not faster.
- Online-Mind2Web subset: on 3 of the 12 tasks both passed, Half Dome used more input tokens than Playwright (`561693d6`, `323bd85e`, `16200f51`).
- Online-Mind2Web subset: Half Dome failed 1 task(s) it passed in the morning (`1fc28d91`).
- Online-Mind2Web subset: Half Dome's total cost went up since the morning ($0.535 to $0.554).

What is behind these:

- **Cost does not follow input tokens one for one.** Cache writes are billed above the plain input price and cache reads far below it (1.25× and 0.1×, the rates given in `demo/out/takes.md`). Half Dome sends far fewer tokens, but on the two reading tasks more of them are cache writes than Playwright's in absolute terms; the split is under each task's table. That is why Hacker News costs slightly more through Half Dome with about a third of the tokens. The morning showed the same pattern on that task.
- **On the two reading tasks Half Dome's input tokens went up, not down, since the morning.** The rewrite cut tokens on the checkout; on Wikipedia and Hacker News the medians rose. The cause was not investigated here.
- **Online-Mind2Web: Half Dome passed more tasks but spent more in total and took longer at the median.** The total is down to a few long runs. In its costliest run (`323bd85e`, Amtrak's ID rules) the agent opened 20 addresses, 13 of which came back nearly empty (250 tokens or fewer), before it reached the page through a link on Amtrak's planning page; Playwright's agent used 18 tool calls on the same task against Half Dome's 46. The next costliest (`16200f51`, a recipe with eggplant and mushrooms) took 29 tool calls against Playwright's 7. Both runs passed, so the success count does not show them. The median time is a different matter: most of that gap is outside the model, in browser tool calls and start-up (the split is under the Online-Mind2Web table). Why Half Dome's tool calls take longer there was not investigated.
- **The two extra passes are one run each.** `bf3b311c` (Apple Watch) and `871e7771` (Vancouver weather) passed with Half Dome and failed with Playwright because Playwright's agent gave an incomplete answer, not because a page was out of reach. With one run per task and our own judge, 14/20 against 12/20 is not evidence that either tool succeeds more often; in the morning it was 13/20 against 14/20.

## Real shop (not re-measured here)

The Skroutz task (put white Nike Air Force 1 '07 in EU 42 into the cart and stop there) was re-measured this afternoon by a separate session. Its figures are copied here from `demo/out/takes.md` (round 2, medians of 3 takes); these runs did not measure it. That session used a different set-up (a hidden Half Dome Recorder instance instead of headless Chrome, and seconds counted from Claude Code's `init` event to its `result` event) and an earlier tab server, `fe3221ad2509` / `0686ad3d93ef`, not the `cd816e307e23` measured on this page. The morning row is the README's: one run each, the `skroutz` task of `bench/baseline.mjs`. So the two rows are not like for like.

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| morning, 1 run (README) | Playwright MCP | yes, plus one item it didn't mean to add | 28 | 468,846 | $0.171 | 80.4 s |
| morning, 1 run (README) | Half Dome | yes | 10 | 144,650 | $0.102 | 28.9 s |
| afternoon, median of 3 (`demo/out/takes.md`) | Playwright MCP | 3/3 per takes.md | 15 | 250,774 | $0.098 | 49.3 s |
| afternoon, median of 3 (`demo/out/takes.md`) | Half Dome | 3/3 per takes.md | 8 | 40,598 | $0.042 | 27.1 s |
| morning, 1 run (README) | Half Dome ÷ Playwright | | 0.36 | 0.31 | 0.60 | 0.36 |
| afternoon, median of 3 (`demo/out/takes.md`) | Half Dome ÷ Playwright | | 0.53 | 0.16 | 0.43 | 0.55 |

## Runs and source hashes

Hashes are the first 12 hex digits of sha256 (`shasum -a 256 src/page.mjs src/tab-server.mjs | cut -c1-12`), written here as tab-server / page. They were recorded before and after each run and sampled every 4 seconds during it. The start time in each per-run row is when the harness set up that run's folder; start times and hashes come from the run folders and the hash log, not from the result files. In the order things happened:

1. **First baseline run, live tree** (`node bench/baseline.mjs --tasks shop,wiki,hn --runs 3`, run from the live tree). The live tree's tab-server / page before (15:57:16): `a5d109660e2b` / `0686ad3d93ef`; after (16:01:26): `cd816e307e23` / `0686ad3d93ef`; sampled every 4 s in between (63 samples). **The source changed during this run**: between 16:00:38 and 16:00:42 `a5d109660e2b` / `0686ad3d93ef` became `6e8c431d0807` / `0686ad3d93ef`; between 16:00:42 and 16:00:46 `6e8c431d0807` / `0686ad3d93ef` became `cd816e307e23` / `0686ad3d93ef`. Each run's row shows the hashes at the moment it started. The single sample of `6e8c431d0807` at 16:00:42 falls in the second the file was saved and never appeared again, so it was most likely the file read halfway through the save. The saved version is `cd816e307e23`.
2. **First Online-Mind2Web attempt, live tree** (`node bench/mind2web.mjs`, 16:01:42 to 16:03:10; tab-server / page `cd816e307e23` / `0686ad3d93ef` before and after). **Discarded.** The Claude account reached its 5-hour usage limit about half a minute in. Only 6 of the 40 agent runs produced any tokens and the judge answered for 2; from 16:02:10 every call came back within 3 seconds without reaching the model. None of its numbers are used on this page, and its result file was left out of the repo (it is at `~/.halfdome/bench/mind2web-rerun-2026-12-03-1/results.json`).
3. **Frozen copy**, taken at 16:09:15 once the limit was lifted: `src`, `bench` and `package.json` copied to `~/ardia-scratch/bench-snapshot-1604`. Every copied file was identical to the live tree at that moment; tab-server / page `cd816e307e23` / `0686ad3d93ef`. The two runs below were started from inside that folder, so the scripts' relative imports (`../src/…`) and the tab server they start are the copy's.
4. **Baseline, frozen copy** (`node bench/baseline.mjs --tasks shop,wiki,hn --runs 3`, run from the frozen copy). The copy's tab-server / page before (16:09:31): `cd816e307e23` / `0686ad3d93ef`; after (16:13:23): `cd816e307e23` / `0686ad3d93ef`; sampled every 4 s in between (58 samples). **No change during the run.** The live tree, which this run did not use, stayed at `cd816e307e23` / `0686ad3d93ef` throughout.
5. **Online-Mind2Web, frozen copy** (`node bench/mind2web.mjs`, run from the frozen copy). The copy's tab-server / page before (16:13:23): `cd816e307e23` / `0686ad3d93ef`; after (16:19:30): `cd816e307e23` / `0686ad3d93ef`; sampled every 4 s in between (91 samples). **No change during the run.** The live tree, which this run did not use, stayed at `cd816e307e23` / `0686ad3d93ef` throughout.

## Baseline tasks (frozen copy)

Three rounds, one run at a time, the two modes alternating which goes first. Result file: `bench/results/2026-12-03/baseline.json`.

### Checkout on the local test shop

The agent opens a test shop served by the benchmark itself, adds the Kemi Snow Boots to the cart, opens the cart, enters a test email and places the order. Success means the test shop's server received exactly that order, whatever the agent says. Nothing real is bought.

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| morning, median of 3 | Playwright MCP | 3/3 | 10 | 102,742 | $0.041 | 25.7 s |
| morning, median of 3 | Half Dome | 3/3 | 8 | 23,507 | $0.017 | 18.0 s |
| **now, median of 3** | **Playwright MCP** | **3/3** | **10** | **103,359** | **$0.043** | **22.4 s** |
| **now, median of 3** | **Half Dome** | **3/3** | **5** | **13,238** | **$0.013** | **11.5 s** |
| morning | Half Dome ÷ Playwright | | 0.80 | 0.23 | 0.41 | 0.70 |
| now | Half Dome ÷ Playwright | | 0.50 | 0.13 | 0.31 | 0.52 |
| Half Dome | now ÷ morning | | 0.63 | 0.56 | 0.79 | 0.64 |
| Playwright MCP | now ÷ morning | | 1.00 | 1.01 | 1.05 | 0.87 |

Where the tokens and the time go, medians: Playwright MCP 18 uncached, 7,114 cache writes, 97,643 cache reads, 659 output tokens, 16.6 s of model time and 5.7 s outside the model (browser tool calls and start-up); Half Dome 8 uncached, 2,156 cache writes, 11,071 cache reads, 374 output tokens, 7.1 s of model time and 4.7 s outside the model (browser tool calls and start-up).

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 9 | browser_navigate, browser_find, browser_click, browser_find, browser_click, browser_snapshot, browser_type, browser_click, browser_find | 91,142 | $0.0431 | 22.6 s | 16:09:32 | n/a |
| 1 | Half Dome | yes | 5 | go, click, click, type, click | 13,238 | $0.0149 | 11.5 s | 16:09:55 | cd816e307e23 / 0686ad3d93ef |
| 2 | Half Dome | yes | 5 | go, click, click, type, click | 13,250 | $0.0134 | 11.8 s | 16:10:46 | cd816e307e23 / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 10 | browser_navigate, browser_snapshot, browser_click, browser_click, browser_click, browser_click, browser_snapshot, browser_type, browser_click, browser_find | 109,740 | $0.0482 | 22.4 s | 16:10:58 | n/a |
| 3 | Playwright MCP | yes | 10 | browser_navigate, browser_snapshot, browser_click, browser_click, browser_click, browser_click, browser_snapshot, browser_type, browser_click, browser_find | 103,359 | $0.0395 | 22.2 s | 16:11:59 | n/a |
| 3 | Half Dome | yes | 5 | go, click, click, type, click | 13,230 | $0.0135 | 10.8 s | 16:12:23 | cd816e307e23 / 0686ad3d93ef |

### Wikipedia look-up

The agent starts at Wikipedia's Half Dome article and finds El Capitan's elevation using Wikipedia only. Success means the answer contains 7,573 ft or 2,308 m.

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| morning, median of 3 | Playwright MCP | 3/3 | 2 | 26,541 | $0.012 | 10.0 s |
| morning, median of 3 | Half Dome | 3/3 | 2 | 8,516 | $0.010 | 9.4 s |
| **now, median of 3** | **Playwright MCP** | **3/3** | **2** | **26,137** | **$0.010** | **9.9 s** |
| **now, median of 3** | **Half Dome** | **3/3** | **2** | **9,341** | **$0.010** | **8.5 s** |
| morning | Half Dome ÷ Playwright | | 1.00 | 0.32 | 0.83 | 0.94 |
| now | Half Dome ÷ Playwright | | 1.00 | 0.36 | 0.95 | 0.86 |
| Half Dome | now ÷ morning | | 1.00 | 1.10 | 0.97 | 0.90 |
| Playwright MCP | now ÷ morning | | 1.00 | 0.98 | 0.85 | 0.99 |

Where the tokens and the time go, medians: Playwright MCP 6 uncached, 1,342 cache writes, 24,788 cache reads, 232 output tokens, 5.7 s of model time and 4.2 s outside the model (browser tool calls and start-up); Half Dome 6 uncached, 1,771 cache writes, 7,566 cache reads, 187 output tokens, 5.1 s of model time and 3.4 s outside the model (browser tool calls and start-up).

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,134 | $0.0103 | 9.8 s | 16:10:07 | n/a |
| 1 | Half Dome | yes | 2 | go, find | 9,341 | $0.0097 | 8.5 s | 16:10:18 | cd816e307e23 / 0686ad3d93ef |
| 2 | Half Dome | yes | 2 | go, find | 5,986 | $0.0096 | 7.4 s | 16:11:21 | cd816e307e23 / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,137 | $0.0102 | 9.9 s | 16:11:29 | n/a |
| 3 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,169 | $0.0102 | 10.4 s | 16:12:34 | n/a |
| 3 | Half Dome | yes | 2 | go, find | 9,347 | $0.0097 | 9.1 s | 16:12:45 | cd816e307e23 / 0686ad3d93ef |

### Hacker News top three

The agent opens Hacker News and reports the top three stories with their points. Success means the answer contains the title that is first on the live front page, fetched by the harness right after the run.

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| morning, median of 3 | Playwright MCP | 3/3 | 2 | 17,366 | $0.010 | 8.1 s |
| morning, median of 3 | Half Dome | 3/3 | 1 | 5,386 | $0.011 | 7.0 s |
| **now, median of 3** | **Playwright MCP** | **3/3** | **2** | **17,393** | **$0.010** | **8.8 s** |
| **now, median of 3** | **Half Dome** | **3/3** | **1** | **6,305** | **$0.011** | **6.6 s** |
| morning | Half Dome ÷ Playwright | | 0.50 | 0.31 | 1.10 | 0.86 |
| now | Half Dome ÷ Playwright | | 0.50 | 0.36 | 1.12 | 0.75 |
| Half Dome | now ÷ morning | | 1.00 | 1.17 | 0.99 | 0.94 |
| Playwright MCP | now ÷ morning | | 1.00 | 1.00 | 0.97 | 1.09 |

Where the tokens and the time go, medians: Playwright MCP 4 uncached, 1,301 cache writes, 16,092 cache reads, 287 output tokens, 4.9 s of model time and 4.2 s outside the model (browser tool calls and start-up); Half Dome 4 uncached, 2,189 cache writes, 4,112 cache reads, 171 output tokens, 3.6 s of model time and 3.1 s outside the model (browser tool calls and start-up).

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 17,393 | $0.0097 | 8.8 s | 16:10:27 | n/a |
| 1 | Half Dome | yes | 1 | go | 6,302 | $0.0109 | 6.6 s | 16:10:38 | cd816e307e23 / 0686ad3d93ef |
| 2 | Half Dome | yes | 1 | go | 6,305 | $0.0112 | 7.5 s | 16:11:40 | cd816e307e23 / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 17,401 | $0.0097 | 9.3 s | 16:11:49 | n/a |
| 3 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 17,354 | $0.0095 | 8.8 s | 16:12:55 | n/a |
| 3 | Half Dome | yes | 1 | go | 6,308 | $0.0109 | 6.4 s | 16:13:05 | cd816e307e23 / 0686ad3d93ef |

## Online-Mind2Web subset (frozen copy)

20 tasks, each done once per mode, four workers in parallel, each verdict given by a judge model from the final page and the agent's reply. Result file: `bench/results/2026-12-03/mind2web.json`.

| when | mode | passed | success rate | median cost | total cost | median time | median input tokens | median tool calls |
|---|---|---|---|---|---|---|---|---|
| morning | Playwright MCP | 14/20 | 70% | $0.0177 | $0.573 | 14.7 s | 30.7k | 2.5 |
| morning | Half Dome | 13/20 | 65% | $0.0257 | $0.535 | 25.1 s | 16.4k | 3 |
| **now** | **Playwright MCP** | **12/20** | **60%** | **$0.0192** | **$0.480** | **13.8 s** | **36.6k** | **3** |
| **now** | **Half Dome** | **14/20** | **70%** | **$0.0188** | **$0.554** | **17.9 s** | **10.6k** | **2.5** |
| morning | Half Dome ÷ Playwright | | | 1.45 | 0.93 | 1.71 | 0.54 | 1.20 |
| now | Half Dome ÷ Playwright | | | 0.98 | 1.15 | 1.30 | 0.29 | 0.83 |
| Playwright MCP | now ÷ morning | | | 1.08 | 0.84 | 0.94 | 1.19 | 1.20 |
| Half Dome | now ÷ morning | | | 0.73 | 1.04 | 0.71 | 0.64 | 0.83 |

Where the time goes, medians: model time 7.7 s (Playwright) vs 8.1 s (Half Dome); the rest of the run, which is browser tool calls and start-up, 6.8 s vs 8.7 s.

Medians are over all 20 tasks per mode, passed or failed. The judge model's own cost is not in these figures ($0.840 for all 40 verdicts).

Both modes passed 12 of the 20 tasks. On those 12, Half Dome was cheaper on 6, faster on 4, both cheaper and faster on 3, and used fewer input tokens on 9. Medians over those 12: cost $0.0216 (Playwright) vs $0.0211 (Half Dome); time 15.3 s vs 22.0 s; input tokens 40.9k vs 16.5k.

Only Playwright passed 0; only Half Dome passed 2 (`bf3b311c`, `871e7771`); neither passed 6 (`92a3d423`, `fb7b4f78`, `b7a9a6b5`, `4091bdd3`, `38203be6`, `1fc28d91`).

Of those 12, Half Dome cost more on 6. The largest gaps, Half Dome vs Playwright: `323bd85e` $0.1624 vs $0.0885 (46 vs 18 tool calls, 183.1 s vs 64.3 s); `16200f51` $0.0896 vs $0.0460 (29 vs 7 tool calls, 58.0 s vs 20.4 s); `561693d6` $0.0289 vs $0.0111 (11 vs 2 tool calls, 40.8 s vs 14.9 s); `34ccd15a` $0.0276 vs $0.0178 (10 vs 4 tool calls, 64.9 s vs 15.7 s).

It cost less on 6. The largest gaps, Half Dome vs Playwright: `ade4c09a` $0.0212 vs $0.0357 (4 vs 6 tool calls, 16.0 s vs 28.3 s); `b6d10e9b` $0.0187 vs $0.0312 (2 vs 4 tool calls, 25.7 s vs 20.3 s); `6b5be176` $0.0147 vs $0.0203 (1 vs 3 tool calls, 11.6 s vs 14.2 s); `95cad96f` $0.0310 vs $0.0339 (4 vs 7 tool calls, 18.1 s vs 22.5 s).

One task carries much of Half Dome's total: `323bd85e` cost $0.1624, 29% of its $0.554 total (Playwright's run of the same task cost $0.0885, 18% of its $0.480). Without that task the totals are $0.392 for Half Dome and $0.392 for Playwright.

For comparison, in the morning both passed 12; on those Half Dome was cheaper on 5 and faster on 5.

Failures, one line each (the kind, then the judge's own sentence):

- `1fc28d91` Find the 5-day price chart for Bitcoin. — **Half Dome**: bot check. The agent stopped at a CoinGecko bot-check page and never displayed or reported the 5-day Bitcoin price chart.
- `1fc28d91` Find the 5-day price chart for Bitcoin. — **Playwright MCP**: wrong result after a bot check elsewhere. The agent did not produce a 5-day price chart; it admitted it couldn't find one and left the 1W chart selected, which doesn't meet the specific 5-day requirement.
- `38203be6` Check the status of bus S92 for any disruptions on new.mta.info. — **Half Dome**: bot check. The site returned Access Denied, so the agent never retrieved S92 status or disruption information, and the task was not completed.
- `38203be6` Check the status of bus S92 for any disruptions on new.mta.info. — **Playwright MCP**: bot check. The site returned Access Denied, so the agent never retrieved S92 status or disruption information and the task was not completed.
- `4091bdd3` Find the list of neighborhood maps for Brooklyn on new.mta.info. — **Half Dome**: bot check. The site returned Access Denied and the agent did not retrieve the list of Brooklyn neighborhood maps, so the task was not completed.
- `4091bdd3` Find the list of neighborhood maps for Brooklyn on new.mta.info. — **Playwright MCP**: bot check. The site returned Access Denied, so the agent never retrieved the Brooklyn neighborhood maps list and the task was not completed.
- `871e7771` Find the weather for Vancouver, British Columbia for the next seven days. — **Playwright MCP**: incomplete answer. The agent provided only three days of forecast rather than the requested seven, so the task was not fully completed.
- `92a3d423` Find a 2022 Tesla Model 3 on CarMax. — **Half Dome**: page did not load. The CarMax site failed to load with ERR_HTTP2_PROTOCOL_ERROR, so no 2022 Tesla Model 3 listing was found or shown.
- `92a3d423` Find a 2022 Tesla Model 3 on CarMax. — **Playwright MCP**: page did not load. The agent never reached a 2022 Tesla Model 3 listing on CarMax; the site failed with a network error and no result was shown.
- `b7a9a6b5` Show me the list of Men's Blazers, Black, Size M on Uniqlo. — **Half Dome**: bot check. The site returned Access Denied and the agent never produced the list of Men's Blazers in Black, size M.
- `b7a9a6b5` Show me the list of Men's Blazers, Black, Size M on Uniqlo. — **Playwright MCP**: bot check. The site returned Access Denied and no list of Men's Blazers in Black, size M was shown, so the task was not completed.
- `bf3b311c` Compare Apple watches and learn more about the ultra version on apple. — **Playwright MCP**: incomplete answer. The agent visited the comparison page and the Ultra 4 page but did not actually compare the watches or summarize anything about the Ultra, admitting it hadn't read the specs.
- `fb7b4f78` Open the page with an overview of the submission of releases on Discogs. — **Half Dome**: bot check. The final page was a Cloudflare bot-verification check, not the requested submission overview page, and the agent stopped without completing the task.
- `fb7b4f78` Open the page with an overview of the submission of releases on Discogs. — **Playwright MCP**: bot check. The final page was a Cloudflare bot check ('Just a moment...') and the agent stopped without viewing the submission overview content, so the task was not completed.

Failure count by kind: Playwright MCP: 1 wrong result after a bot check elsewhere, 4 bot check, 2 incomplete answer, 1 page did not load; Half Dome: 5 bot check, 1 page did not load.

Verdicts that changed since the morning (5): `561693d6` Half Dome: failed in the morning, passed now; `323bd85e` Half Dome: failed in the morning, passed now; `bf3b311c` Playwright MCP: passed in the morning, failed now; `871e7771` Playwright MCP: passed in the morning, failed now; `1fc28d91` Half Dome: passed in the morning, failed now.

Every task:

| task | mode | result | tool calls | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|
| `92a3d423` Find a 2022 Tesla Model 3 on CarMax. | Playwright MCP | **fail** (page did not load) | 3 | 34,766 | $0.0120 | 11.7 s | 16:13:25 | n/a |
|  | Half Dome | **fail** (page did not load) | 3 | 10,632 | $0.0089 | 14.8 s | 16:13:44 | cd816e307e23 / 0686ad3d93ef |
| `fb7b4f78` Open the page with an overview of the submission of releases on Discog | Playwright MCP | **fail** (bot check) | 1 | 17,134 | $0.0086 | 11.0 s | 16:13:58 | n/a |
|  | Half Dome | **fail** (bot check) | 2 | 7,747 | $0.0073 | 25.1 s | 16:13:25 | cd816e307e23 / 0686ad3d93ef |
| `ade4c09a` Compare available plans for the AeroAPI on Flightaware. | Playwright MCP | pass | 6 | 61,270 | $0.0357 | 28.3 s | 16:13:25 | n/a |
|  | Half Dome | pass | 4 | 16,514 | $0.0212 | 16.0 s | 16:14:00 | cd816e307e23 / 0686ad3d93ef |
| `62f1626c` Find Playstation 5 digital edition on gamestop. | Playwright MCP | pass | 2 | 26,713 | $0.0140 | 12.8 s | 16:14:07 | n/a |
|  | Half Dome | pass | 2 | 9,960 | $0.0140 | 25.3 s | 16:14:25 | cd816e307e23 / 0686ad3d93ef |
| `b7a9a6b5` Show me the list of Men's Blazers, Black, Size M on Uniqlo. | Playwright MCP | **fail** (bot check) | 2 | 26,277 | $0.0119 | 12.0 s | 16:14:22 | n/a |
|  | Half Dome | **fail** (bot check) | 2 | 7,820 | $0.0089 | 11.3 s | 16:14:42 | cd816e307e23 / 0686ad3d93ef |
| `561693d6` Browse Marriott Bonvoy credit cards on Marriott. | Playwright MCP | pass | 2 | 26,066 | $0.0111 | 14.9 s | 16:15:03 | n/a |
|  | Half Dome | pass | 11 | 42,599 | $0.0289 | 40.8 s | 16:14:16 | cd816e307e23 / 0686ad3d93ef |
| `4091bdd3` Find the list of neighborhood maps for Brooklyn on new.mta.info. | Playwright MCP | **fail** (bot check) | 2 | 26,032 | $0.0114 | 11.2 s | 16:15:19 | n/a |
|  | Half Dome | **fail** (bot check) | 2 | 7,785 | $0.0085 | 13.8 s | 16:14:57 | cd816e307e23 / 0686ad3d93ef |
| `34ccd15a` Find out what to do when I lose an item on a bus on us.megabus. | Playwright MCP | pass | 4 | 44,817 | $0.0178 | 15.7 s | 16:15:00 | n/a |
|  | Half Dome | pass | 10 | 34,065 | $0.0276 | 64.9 s | 16:15:22 | cd816e307e23 / 0686ad3d93ef |
| `c698ff3f` Browse the page with event planning tips on Eventbrite. | Playwright MCP | pass | 1 | 17,025 | $0.0080 | 12.9 s | 16:15:40 | n/a |
|  | Half Dome | pass | 1 | 5,345 | $0.0083 | 10.0 s | 16:15:24 | cd816e307e23 / 0686ad3d93ef |
| `b6d10e9b` Check the current standings for MLS on Fox Sports. | Playwright MCP | pass | 4 | 48,366 | $0.0312 | 20.3 s | 16:15:38 | n/a |
|  | Half Dome | pass | 2 | 10,503 | $0.0187 | 25.7 s | 16:16:05 | cd816e307e23 / 0686ad3d93ef |
| `95cad96f` View the list of the Most Popular TV on rotten tomatoes. | Playwright MCP | pass | 7 | 79,555 | $0.0339 | 22.5 s | 16:16:22 | n/a |
|  | Half Dome | pass | 4 | 18,640 | $0.0310 | 18.1 s | 16:15:59 | cd816e307e23 / 0686ad3d93ef |
| `323bd85e` Tell me information about what identification I need to bring on my tr | Playwright MCP | pass | 18 | 176,129 | $0.0885 | 64.3 s | 16:16:35 | n/a |
|  | Half Dome | pass | 46 | 467,239 | $0.1624 | 183.1 s | 16:13:25 | cd816e307e23 / 0686ad3d93ef |
| `bf3b311c` Compare Apple watches and learn more about the ultra version on apple. | Playwright MCP | **fail** (incomplete answer) | 5 | 58,258 | $0.0261 | 17.5 s | 16:16:33 | n/a |
|  | Half Dome | pass | 2 | 10,048 | $0.0189 | 12.0 s | 16:16:57 | cd816e307e23 / 0686ad3d93ef |
| `38203be6` Check the status of bus S92 for any disruptions on new.mta.info. | Playwright MCP | **fail** (bot check) | 2 | 25,947 | $0.0109 | 11.3 s | 16:16:57 | n/a |
|  | Half Dome | **fail** (bot check) | 2 | 7,729 | $0.0082 | 11.7 s | 16:16:38 | cd816e307e23 / 0686ad3d93ef |
| `71f8de18` Search for papers related to reinforcement learning under the topics o | Playwright MCP | pass | 2 | 27,504 | $0.0181 | 13.4 s | 16:16:51 | n/a |
|  | Half Dome | pass | 3 | 13,637 | $0.0210 | 18.6 s | 16:17:10 | cd816e307e23 / 0686ad3d93ef |
| `871e7771` Find the weather for Vancouver, British Columbia for the next seven da | Playwright MCP | **fail** (incomplete answer) | 3 | 36,767 | $0.0214 | 12.0 s | 16:17:41 | n/a |
|  | Half Dome | pass | 5 | 23,730 | $0.0281 | 17.7 s | 16:17:16 | cd816e307e23 / 0686ad3d93ef |
| `1fc28d91` Find the 5-day price chart for Bitcoin. | Playwright MCP | **fail** (wrong result after a bot check elsewhere) | 8 | 87,200 | $0.0305 | 30.1 s | 16:17:16 | n/a |
|  | Half Dome | **fail** (bot check) | 2 | 7,507 | $0.0076 | 27.0 s | 16:17:53 | cd816e307e23 / 0686ad3d93ef |
| `6b5be176` Show me historical data for EUR/USD. | Playwright MCP | pass | 3 | 36,398 | $0.0203 | 14.2 s | 16:17:54 | n/a |
|  | Half Dome | pass | 1 | 6,654 | $0.0147 | 11.6 s | 16:17:35 | cd816e307e23 / 0686ad3d93ef |
| `16200f51` Find a recipe that includes eggplant and mushrooms. | Playwright MCP | pass | 7 | 78,194 | $0.0460 | 20.4 s | 16:17:46 | n/a |
|  | Half Dome | pass | 29 | 136,792 | $0.0896 | 58.0 s | 16:18:12 | cd816e307e23 / 0686ad3d93ef |
| `9586827a` Find the side effects of taking Montelukast. | Playwright MCP | pass | 3 | 37,041 | $0.0230 | 12.4 s | 16:18:20 | n/a |
|  | Half Dome | pass | 4 | 16,398 | $0.0206 | 14.6 s | 16:17:59 | cd816e307e23 / 0686ad3d93ef |

## First baseline run (live tree; the tab server changed during it)

This run started on the live tree at 15:57:16 and finished at 16:01:26. **`src/tab-server.mjs` changed at 16:00:42, during round 3**, from `a5d109660e2b` to `cd816e307e23`; `src/page.mjs` stayed at `0686ad3d93ef`. Seven of the nine Half Dome runs started on `a5d109660e2b`, including all three checkouts. The Wikipedia run 3 started at 16:00:41, one second before the change, so it is not known which version it loaded. The Hacker News run 3 started at 16:01:07 on `cd816e307e23`. Playwright runs do not load the tab server.
So the checkout numbers here are all from `a5d109660e2b`, and the Wikipedia and Hacker News medians mix two versions. This run is kept out of the headline and was re-run once, from the frozen copy (above). Result file: `bench/results/2026-12-03/baseline-first-run.json`.

### Checkout on the local test shop: first run

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| **first run, median of 3** | **Playwright MCP** | **3/3** | **10** | **109,623** | **$0.047** | **24.3 s** |
| **first run, median of 3** | **Half Dome** | **3/3** | **5** | **13,214** | **$0.013** | **12.8 s** |
| first run | Half Dome ÷ Playwright | | 0.50 | 0.12 | 0.28 | 0.53 |

The frozen-copy run's medians, for comparison: Playwright MCP 10 calls, 103,359 tokens, $0.043, 22.4 s; Half Dome 5 calls, 13,238 tokens, $0.013, 11.5 s.

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 10 | browser_navigate, browser_snapshot, browser_click, browser_click, browser_click, browser_click, browser_snapshot, browser_type, browser_click, browser_find | 106,469 | $0.0472 | 24.3 s | 15:57:17 | n/a |
| 1 | Half Dome | yes | 5 | go, click, click, type, click | 13,214 | $0.0204 | 13.1 s | 15:57:43 | a5d109660e2b / 0686ad3d93ef |
| 2 | Half Dome | yes | 5 | go, click, click, type, click | 13,202 | $0.0133 | 12.2 s | 15:58:37 | a5d109660e2b / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 11 | browser_navigate, browser_snapshot, browser_click, browser_click, browser_click, browser_click, browser_snapshot, browser_find, browser_type, browser_click, browser_find | 115,547 | $0.0411 | 24.7 s | 15:58:49 | n/a |
| 3 | Playwright MCP | yes | 10 | browser_navigate, browser_snapshot, browser_click, browser_click, browser_click, browser_click, browser_snapshot, browser_type, browser_click, browser_find | 109,623 | $0.0483 | 23.2 s | 15:59:53 | n/a |
| 3 | Half Dome | yes | 5 | go, click, click, type, click | 13,218 | $0.0135 | 12.8 s | 16:00:17 | a5d109660e2b / 0686ad3d93ef |

### Wikipedia look-up: first run

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| **first run, median of 3** | **Playwright MCP** | **3/3** | **2** | **26,154** | **$0.011** | **9.9 s** |
| **first run, median of 3** | **Half Dome** | **3/3** | **2** | **9,326** | **$0.010** | **8.8 s** |
| first run | Half Dome ÷ Playwright | | 1.00 | 0.36 | 0.87 | 0.89 |

The frozen-copy run's medians, for comparison: Playwright MCP 2 calls, 26,137 tokens, $0.010, 9.9 s; Half Dome 2 calls, 9,341 tokens, $0.010, 8.5 s.

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,122 | $0.0113 | 10.4 s | 15:57:56 | n/a |
| 1 | Half Dome | yes | 3 | go, find, find | 10,449 | $0.0137 | 8.1 s | 15:58:07 | a5d109660e2b / 0686ad3d93ef |
| 2 | Half Dome | yes | 2 | go, find | 9,326 | $0.0097 | 8.8 s | 15:59:15 | a5d109660e2b / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,154 | $0.0103 | 9.9 s | 15:59:24 | n/a |
| 3 | Playwright MCP | yes | 2 | browser_navigate, browser_find | 26,647 | $0.0126 | 9.7 s | 16:00:30 | n/a |
| 3 | Half Dome | yes | 2 | go, find | 9,318 | $0.0098 | 13.7 s | 16:00:41 | a5d109660e2b / 0686ad3d93ef, then cd816e307e23 / 0686ad3d93ef within 8 s of starting |

### Hacker News top three: first run

| when | mode | success | tool calls | input tokens | cost | time |
|---|---|---|---|---|---|---|
| **first run, median of 3** | **Playwright MCP** | **3/3** | **2** | **17,416** | **$0.010** | **10.8 s** |
| **first run, median of 3** | **Half Dome** | **3/3** | **1** | **6,295** | **$0.011** | **6.9 s** |
| first run | Half Dome ÷ Playwright | | 0.50 | 0.36 | 1.06 | 0.64 |

The frozen-copy run's medians, for comparison: Playwright MCP 2 calls, 17,393 tokens, $0.010, 8.8 s; Half Dome 1 call, 6,305 tokens, $0.011, 6.6 s.

Each run, in the order it ran:

| run | mode | success | tool calls | tools | input tokens | cost | time | started | tab-server / page at start |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 17,416 | $0.0110 | 10.9 s | 15:58:16 | n/a |
| 1 | Half Dome | yes | 1 | go | 6,293 | $0.0121 | 6.9 s | 15:58:29 | a5d109660e2b / 0686ad3d93ef |
| 2 | Half Dome | yes | 1 | go | 6,299 | $0.0111 | 6.7 s | 15:59:35 | a5d109660e2b / 0686ad3d93ef |
| 2 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 17,402 | $0.0099 | 7.8 s | 15:59:43 | n/a |
| 3 | Playwright MCP | yes | 2 | browser_navigate, browser_evaluate | 25,872 | $0.0104 | 10.8 s | 16:00:55 | n/a |
| 3 | Half Dome | yes | 1 | go | 6,295 | $0.0110 | 8.0 s | 16:01:07 | cd816e307e23 / 0686ad3d93ef |

## Method and its limits

- **Same agent, model and browser.** Claude Code 2.1.326 with `--model sonnet`, limited to the one browser MCP server, with the same system prompt for both tools. The harness starts a fresh headless Chrome 158; Playwright MCP 0.0.86 attaches to it over CDP and Half Dome's tab server drives one tab in it.
- **What is counted.** Tool calls are the browser tool calls the model made. Input tokens are input plus cache writes plus cache reads, summed over every model call. Cost is Claude Code's `total_cost_usd`. Time is wall time from starting `claude` to its exit, which includes starting the MCP server (`npx` for Playwright).
- **Baseline tasks.** Three runs per mode, one at a time, order alternating. Success is checked by the harness, not taken from the agent: the order the test shop received, the figure in the answer, the live Hacker News front page.
- **Online-Mind2Web.** 20 tasks from Online-Mind2Web (OSU NLP Group, github.com/OSU-NLP-Group/Online-Mind2Web, CC BY 4.0), a subset chosen to avoid sign-in, purchases and US zip codes. Each task runs once per mode. Four workers run in parallel, so its timings are noisier than the baseline's.
- **Our own judge.** Mind2Web verdicts come from a judge model (Sonnet) reading the final page's text and the agent's reply, not from the official Online-Mind2Web evaluator. The success rates are not comparable with published Online-Mind2Web results, and a verdict can be wrong in either direction.
- **Small samples.** A median of three runs, or one run per task, moves by several percent from one run to the next. The Playwright rows show this: the tool did not change, and its numbers still moved between morning and afternoon. Treat a difference of one task, or of ten percent, as noise.
- **Bot checks.** Headless Chrome is blocked by some sites for both tools. Those failures say more about the browser than about either tool, and they cap the success rate of both.
- **Live sites.** Wikipedia, Hacker News and the Mind2Web sites change through the day, so morning against afternoon also compares different pages.
- **A frozen copy.** The headline runs used a copy of `src` and `bench` taken at 16:09:15 on 3 December 2026 (`~/ardia-scratch/bench-snapshot-1604`), because the live files were still being edited. Later changes to the tab server are not measured here.
- **No sign-in, no purchase.** No task signs in, enters personal or payment details or places a real order. The checkout is on a test page served by the benchmark.
