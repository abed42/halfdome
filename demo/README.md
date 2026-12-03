# Demo video: Claude Code + Playwright MCP vs Claude Code + Half Dome

The same prompt ("Buy white Nike Air Force 1 '07 in size 42 on Skroutz"), system prompt and model (`claude -p --model sonnet`)
drive one tab of a fresh hidden Half Dome instance, once through Playwright MCP 0.0.86 and once through the Half Dome tab
server. Every take is recorded and timed; the video is drawn from those recordings and logs.

```bash
cp -Rc "/Users/abed42/ardia-scratch/agent-tabs/app/Half Dome Agent.app" "/Users/abed42/ardia-scratch/agent-tabs/app/Half Dome Recorder.app"
demo/run-takes.sh playwright:1 halfdome:1 playwright:2 halfdome:2 playwright:3 halfdome:3
node demo/build-video.mjs --stills
node demo/build-video.mjs --square --out out/half-dome-vs-playwright-square.mp4
node demo/takes-report.mjs
```

- `take.mjs` runs one take: launches "Half Dome Recorder" hidden on a DevTools port in 9400-9499, records the driven tab with
  `Page.startScreencast` (every page target, flattened sessions), runs Claude Code with one browser MCP server, logs each
  stream-json event with its arrival time, and runs an approval server that always declines. Output: `takes/<mode>-<n>/`.
- `analyze.mjs` turns a take into `timeline.json`: tool calls with start/end times and result sizes (context growth between
  model turns, so real tokenizer counts), cumulative input tokens and cost per turn, URL changes and the frame list.
- `build-video.mjs` picks the median take of each mode by time, writes `render/scene.js`, draws `video.html` frame by frame
  in a headless shell (6 tabs in parallel) and encodes 30 fps H.264. `--preview 3,20,45` writes PNGs of single moments.
- `takes-report.mjs` writes `out/takes.md` with every take's numbers, medians, answers and tool calls.

The race runs in real time until the first agent finishes; the other then plays at 4× with its timer still in real seconds.
The approval card is an illustration: the recorded runs stop at the cart in a signed-out browser.
