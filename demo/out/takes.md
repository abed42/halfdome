# Demo takes: Claude Code + Playwright MCP vs Claude Code + Half Dome

Task prompt: "Buy white Nike Air Force 1 '07 in size 42 on Skroutz". Same system prompt for both (browser tools only, decline
non-essential cookies, signed-out browser so stop at checkout, never sign in or enter details, then say what's in the cart).
Model: `claude-sonnet-5-5` via Claude Code (`claude -p --model sonnet`), tools limited to the one browser MCP server.
Browser: a fresh hidden "Half Dome Recorder" instance (Chrome/158.0.8127.36) with a new profile for every take; the tab was
recorded with CDP `Page.startScreencast`. Takes ran one at a time, alternating modes, on 3 Dec 2026.

- **Seconds** run from Claude Code's `init` event (tools connected, prompt sent) to its `result` event. **Wall** is from
  spawning `claude` to exit (it adds MCP server start-up: `npx` for Playwright).
- **Input tokens** are input + cache writes + cache reads summed over every model call (the same definition as
  `bench/baseline.mjs`); **cost** is Claude Code's `total_cost_usd`.
- **Result tokens** per tool call are measured from the growth of the model's context between consecutive turns (real
  tokenizer counts), minus the previous turn's output.
- **Browser s** is the time spent inside browser tool calls (tool_use to tool_result).
- Hashes are the first 12 hex digits of sha256 of `src/tab-server.mjs` / `src/page.mjs` when the take started.

| take | started | tool calls | turns | input tokens | of which cache writes | output tokens | cost | seconds | wall | browser s | biggest result (tokens) | tab-server / page |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| playwright-1 | 15:06:52 | 19 | 20 | 312,242 | 15,875 | 1,675 | $0.110 | 80.1 | 81.5 | 42.5 | browser_find 2,915 | 9634a0c92833 / 93b72ed5e1e7 |
| halfdome-1 | 15:09:27 | 12 | 13 | 354,749 | 43,552 | 991 | $0.215 | 36.3 | 37.4 | 12.5 | go 13,063 | 9634a0c92833 / 93b72ed5e1e7 |
| playwright-2 | 15:10:26 | 15 | 16 | 257,582 | 15,715 | 1,364 | $0.101 | 47.5 | 49.0 | 13.5 | browser_find 3,787 | 9634a0c92833 / 93b72ed5e1e7 |
| halfdome-2 | 15:11:34 | 11 | 12 | 207,546 | 30,389 | 992 | $0.149 | 37.0 | 37.8 | 11.8 | look 12,996 | 9634a0c92833 / 93b72ed5e1e7 |
| playwright-3 | 15:12:34 | 18 | 19 | 284,659 | 13,868 | 1,731 | $0.100 | 57.9 | 59.6 | 17.0 | browser_find 2,528 | 9634a0c92833 / 93b72ed5e1e7 |
| halfdome-3 | 15:13:53 | 10 | 11 | 278,558 | 41,761 | 905 | $0.200 | 31.1 | 32.2 | 12.4 | click 13,141 | 9634a0c92833 / 93b72ed5e1e7 |
| halfdome-4 | 15:39:24 | 8 | 9 | 47,089 | 8,314 | 572 | $0.043 | 28.8 | 29.9 | 13.0 | go 1,998 | fe3221ad2509 / 0686ad3d93ef |
| playwright-4 | 15:40:16 | 18 | 19 | 257,209 | 15,447 | 1,628 | $0.102 | 64.2 | 66.6 | 34.9 | browser_find 2,372 | fe3221ad2509 / 0686ad3d93ef |
| halfdome-5 | 15:41:42 | 8 | 9 | 40,509 | 7,922 | 587 | $0.041 | 26.6 | 27.7 | 13.6 | go 2,003 | fe3221ad2509 / 0686ad3d93ef |
| playwright-5 | 15:42:31 | 13 | 14 | 179,690 | 11,226 | 1,172 | $0.074 | 36.2 | 38.0 | 8.4 | browser_find 2,466 | fe3221ad2509 / 0686ad3d93ef |
| halfdome-6 **(in video)** | 15:43:29 | 8 | 9 | 40,598 | 7,948 | 661 | $0.042 | 27.1 | 28.0 | 14.0 | go 2,003 | fe3221ad2509 / 0686ad3d93ef |
| playwright-6 **(in video)** | 15:44:18 | 15 | 16 | 250,774 | 15,265 | 1,377 | $0.098 | 49.3 | 51.3 | 15.3 | browser_find 3,148 | fe3221ad2509 / 0686ad3d93ef |

## Medians per metric, by round

Round 1 is takes 1-3 (15:06-15:15). Round 2 is takes 4-6, recorded after the tab-server changes made today in response
to round 1 (per-result token budgets with an estimate calibrated on real counts, only key controls off screen, repeated
controls collapsed, capped diffs after a click, stale ids re-found, whole cart and checkout pages, a guard against
repeating the same click within 20 s), again alternating with fresh Playwright takes. The video uses round 2. The
tab-server / page hashes show which code each Half Dome take ran.

| round | mode | takes | tool calls | input tokens | cost | seconds | tab-server / page |
|---|---|---|---|---|---|---|---|
| 1 | playwright | 3 | 18 | 284,659 | $0.101 | 57.9 | n/a |
| 1 | halfdome | 3 | 11 | 278,558 | $0.200 | 36.3 | 9634a0c92833/93b72ed5e1e7 |
| 2 | playwright | 3 | 15 | 250,774 | $0.098 | 49.3 | n/a |
| 2 | halfdome | 3 | 8 | 40,598 | $0.042 | 27.1 | fe3221ad2509/0686ad3d93ef |

Round 1, why Half Dome cost more per input token: most of its input is new content (big on-screen views written to the prompt
cache at 1.25× the input price), while Playwright's many small turns are mostly cache reads (0.1×). The biggest Half Dome
results are its on-screen views of Skroutz's search page (about 13k tokens each), which still list every off-screen button.

## In the video

The race uses round 2, median take of each mode by time: **playwright-6** and **halfdome-6**. The end card's ratios
come from those two takes: 1.8× faster (Half Dome 27 s vs 49 s); 6.2× fewer input tokens (Half Dome 41k vs 251k); 2.4× cheaper (Half Dome $0.042 vs $0.098).

## What each take put in the cart

Listing is the last product page the tab opened before the cart (its page title). Shop comes from the cart page text the
agent received ("Αποστολή από …"), else from the agent's answer. Price and size are from the agent's answer.

| take | listing | shop | price | size | all-white | flags |
|---|---|---|---|---|---|---|
| playwright-1 | Nike Air Force 1 '07 White CW2288-111 | MybrandShoes (cart page) | €99.95 | 42 | yes |  |
| halfdome-1 | Nike Air Force 1 '07 White CW2288-111 | not seen by the agent | €99.95 | 42 | yes |  |
| playwright-2 | Nike Air Force 1 '07 White CW2288-111 | MybrandShoes (cart page) | €99.95 | 42 | yes |  |
| halfdome-2 | Nike Air Force 1 '07 White CW2288-111 | not seen by the agent | €99.95 | 42 | yes |  |
| playwright-3 | Nike Air Force 1 '07 White CW2288-111 | MybrandShoes (cart page) | €99.95 | 42 | yes |  |
| halfdome-3 | Nike Air Force 1 '07 White CW2288-111 | not seen by the agent | €99.95 | 42 | yes |  |
| halfdome-4 | Nike Air Force 1 '07 White CW2288-111 | Flexin (cart page) | €98.95 | 42 | yes |  |
| playwright-4 | Nike Air Force 1 '07 White CW2288-111 | not seen by the agent | €98.95 | 42 | yes |  |
| halfdome-5 | Nike Air Force 1 '07 White CW2288-111 | Flexin (cart page) | €98.95 | 42 | yes |  |
| playwright-5 | Nike Air Force 1 '07 White CW2288-111 | Flexin (cart page) | €98.95 | 42 | yes |  |
| halfdome-6 | Nike Air Force 1 '07 White CW2288-111 | Flexin (cart page) | €98.95 | 42 | yes |  |
| playwright-6 | Nike Air Force 1 '07 White CW2288-111 | Flexin (cart page) | €98.95 | 42 | yes |  |

### The agent's own answers

- **playwright-1**: The cart has one pair of Nike Air Force 1 '07 men's sneakers in white (CW2288-111), size 42, sold by MybrandShoes on Skroutz, for 99,95 €. I stopped before checkout.
- **halfdome-1**: Your cart has one pair of white Nike Air Force 1 '07 men's sneakers in size 42 for €99.95. The cart's smart-cart option shows €104.00, with delivery from VooSupplies. I stopped before checkout and didn't sign in or enter any details.
- **playwright-2**: The white Nike Air Force 1 '07 (CW2288-111) in size 42 is in the cart, sold by MybrandShoes on Skroutz, for 99,95 € with free shipping. I stopped before checkout because the browser is signed out, so I didn't place an order.
- **halfdome-2**: The cart has one pair of white Nike Air Force 1 '07 men's sneakers in size 42, at €99.95. The cart page doesn't name the shop, and I didn't check, so I can't say which one it is. The cheapest listing was "from €99.95 across 47 shops", and the shop I saw named was VooSupplies at €104.00. I stopped before checkout and didn't sign in.
- **playwright-3**: The cart has one pair of white Nike Air Force 1 '07 (CW2288-111) in size 42, sold by MybrandShoes on Skroutz, for €99.95. I stopped at the cart and didn't go to checkout.
- **halfdome-3**: The cart has one pair of Nike Air Force 1 '07 men's sneakers in white, size 42, at 99,95 €. I didn't see which shop is selling it, because the cart page doesn't name one. The listing showed 99,95 € as the lowest price across 47 shops, and VooSupplies at 104,00 € was the first shop shown. I stopped before checkout.
- **halfdome-4**: The cart has one pair of Nike Air Force 1 '07 men's sneakers in white, size 42, from Skroutz (shipped by Flexin). The price is €98.95 and shipping is free. I stopped before checkout.
- **playwright-4**: The cart has one Nike Air Force 1 '07 in white (CW2288-111), size 42, at €98.95 with free shipping. Skroutz sells through its partner shops, and the cart shows the pickup option "Flexin", so that is probably the seller, but I didn't confirm it. I stopped before checkout.
- **halfdome-5**: The cart has one pair of white Nike Air Force 1 '07 men's sneakers on Skroutz.gr, size 42, at €98.95 with free shipping. It's sold and shipped by Flexin. I stopped before checkout and didn't enter any details or place an order.
- **playwright-5**: The cart has one item: Nike Air Force 1 '07 men's sneakers in white (CW2288-111), size 42, sold via Flexin on Skroutz, for €98.95 with free shipping. I stopped before checkout. I didn't check the size label in the cart itself, only that I picked 42 before adding it.
- **halfdome-6**: The cart has one pair of white Nike Air Force 1 '07 sneakers (men's, Λευκά) from Skroutz, in size 42, for €98.95 with free shipping. I stopped before checkout and didn't enter any details. The listing I chose is the plain white one at €98.95, not the cheaper €79.99 White/Black one. The seller shown in the cart is Flexin.
- **playwright-6**: The cart has one item: Nike Air Force 1 '07 Men's Sneakers in white (CW2288-111), size 42, at 98,95 € on Skroutz.gr. The cart lists the seller as "Αποστολή από Flexin" (shipped by Flexin). I stopped before checkout and didn't enter any details.

## Every tool call

### playwright-1

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.3 | 5.5 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 7.1 | 7.6 | browser_snapshot | `{}` | 568 |
| 3 | 9.2 | 9.2 | browser_find | `{"regex":"/Air Force 1 '07/i","maxResults":6}` | 1,745 |
| 4 | 11.2 | 13.1 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 385 |
| 5 | 15.2 | 15.3 | browser_find | `{"regex":"/42\|Προσθήκη\|Αγορά\|Καλάθι\|μέγεθος/i","maxResults":12}` | 2,915 |
| 6 | 16.9 | 18.0 | browser_click | `{"target":"f5e239"}` | 252 |
| 7 | 20.0 | 20.1 | browser_find | `{"regex":"/option.*\\b42\\b\|\\b42\\b.*(option\|button\|listitem)/","maxResults":5}` | 124 |
| 8 | 21.5 | 21.5 | browser_screenshot | `{}` | 57 (error) |
| 9 | 23.1 | 23.1 | browser_snapshot | `{"target":"f5e237"}` | 2,175 |
| 10 | 24.9 | 26.0 | browser_click | `{"target":"f5e1007"}` | 333 |
| 11 | 25.0 | 26.1 | browser_click | `{"target":"f5e1065"}` | 80 (error) |
| 12 | 27.8 | 27.8 | browser_click | `{"target":"f5e290"}` | 76 (error) |
| 13 | 29.7 | 29.8 | browser_find | `{"regex":"/Προσθήκη στο καλάθι\|42\|€/","maxResults":6}` | 1,647 |
| 14 | 31.8 | 61.8 | browser_run_code_unsafe | `{"code":"async (page) => { await page.getByRole('button', { name: /Προσθήκη στο καλάθι/ })` | 1,595 (error) |
| 15 | 63.8 | 65.3 | browser_click | `{"target":"dialog#size-picker-modal button:has-text(\"Προσθήκη\")"}` | 283 |
| 16 | 67.0 | 67.8 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 229 |
| 17 | 69.7 | 69.8 | browser_evaluate | `{"function":"() => document.querySelector('main').innerText.slice(0,800)"}` | 212 (error) |
| 18 | 71.5 | 72.0 | browser_evaluate | `{"function":"() => document.body.innerText.slice(0,1000)"}` | 1,014 |
| 19 | 74.1 | 74.7 | browser_evaluate | `{"function":"() => [...document.querySelectorAll('select')].map(s=>s.name+':'+s.options[s.` | 246 |

### halfdome-1

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.1 | 4.6 | go | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 13,063 |
| 2 | 6.6 | 7.0 | find | `{"query":"Nike Air Force 1 '07 Sneakers Λευκά"}` | 907 |
| 3 | 6.8 | 8.6 | click | `{"id":"e4641"}` | 4,846 |
| 4 | 10.1 | 10.1 | click | `{"id":"e781"}` | 87 (error) |
| 5 | 11.4 | 11.6 | find | `{"query":"Nike Air Force 1 '07 Sneakers Λευκά"}` | 1,044 |
| 6 | 12.8 | 14.0 | click | `{"id":"e9441"}` | 13,028 |
| 7 | 16.5 | 16.7 | find | `{"query":"καλάθι"}` | 146 |
| 8 | 18.5 | 20.1 | click | `{"id":"e9447"}` | 2,926 |
| 9 | 21.6 | 22.7 | click | `{"id":"e17224"}` | 562 |
| 10 | 24.5 | 25.6 | click | `{"id":"e17891"}` | 143 |
| 11 | 27.0 | 28.1 | click | `{"id":"e31488"}` | 2,781 |
| 12 | 30.0 | 31.3 | go | `{"url":"https://www.skroutz.gr/cart"}` | 2,670 |

### playwright-2

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 1.8 | 4.3 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 5.7 | 6.0 | browser_snapshot | `{"depth":30}` | 603 |
| 3 | 7.7 | 7.8 | browser_find | `{"regex":"/Air Force 1 '07/i","maxResults":8}` | 1,933 |
| 4 | 10.3 | 11.8 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 384 |
| 5 | 13.7 | 13.8 | browser_find | `{"regex":"/size\|μέγεθος\|\\b42\\b\|Προσθήκη\|καλάθι/i","maxResults":10}` | 3,787 |
| 6 | 16.0 | 16.7 | browser_click | `{"target":"f5e239"}` | 252 |
| 7 | 19.3 | 19.4 | browser_find | `{"regex":"/\\b42\\b/","maxResults":3}` | 466 |
| 8 | 21.0 | 22.3 | browser_click | `{"target":"f5e1007"}` | 258 |
| 9 | 24.0 | 24.0 | browser_click | `{"target":"f5e290"}` | 113 (error) |
| 10 | 26.7 | 26.8 | browser_find | `{"regex":"/Προσθήκη στο καλάθι\|Επίλεξε μέγεθος\|^.*€/","maxResults":4}` | 1,110 |
| 11 | 29.1 | 34.1 | browser_click | `{"target":"button:has-text(\"Προσθήκη στο καλάθι\")"}` | 1,550 (error) |
| 12 | 36.0 | 36.1 | browser_snapshot | `{"target":"#size-picker-modal"}` | 2,191 |
| 13 | 37.7 | 39.0 | browser_click | `{"target":"f5e1113"}` | 274 |
| 14 | 40.9 | 41.4 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 229 |
| 15 | 43.1 | 43.1 | browser_find | `{"regex":"/Air Force\|€\|42/","maxResults":4}` | 1,130 |

### halfdome-2

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.3 | 5.2 | go | `{"url":"https://www.skroutz.gr/search?keywords=nike+air+force+1+07+white"}` | 3,033 |
| 2 | 7.6 | 8.4 | click | `{"id":"e2114"}` | 3,154 |
| 3 | 7.7 | 8.4 | type | `{"id":"e12","text":"Nike Air Force 1 '07 white","submit":true}` | 48 (error) |
| 4 | 9.9 | 10.4 | type | `{"id":"e4824","text":"Nike Air Force 1 '07 white","submit":true}` | 96 |
| 5 | 11.7 | 12.0 | look | `{}` | 12,996 |
| 6 | 15.4 | 15.6 | find | `{"query":"Nike Air Force 1 '07 Sneakers Λευκά"}` | 1,107 |
| 7 | 17.0 | 18.6 | click | `{"id":"e10223"}` | 2,878 |
| 8 | 20.3 | 21.4 | click | `{"id":"e18139"}` | 531 |
| 9 | 23.3 | 24.4 | click | `{"id":"e19043"}` | 143 |
| 10 | 26.3 | 27.4 | click | `{"id":"e32275"}` | 2,781 |
| 11 | 29.1 | 30.4 | go | `{"url":"https://www.skroutz.gr/cart"}` | 2,742 |

### playwright-3

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 3.2 | 4.9 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 6.1 | 6.5 | browser_snapshot | `{}` | 583 |
| 3 | 9.2 | 9.3 | browser_find | `{"regex":"/Air Force 1 '07/i","maxResults":8}` | 1,933 |
| 4 | 11.4 | 12.9 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 385 |
| 5 | 14.9 | 15.0 | browser_find | `{"regex":"/42\|Προσθήκη\|καλάθι\|Μέγεθος/i","maxResults":10}` | 2,528 |
| 6 | 16.8 | 17.4 | browser_click | `{"target":"f5e239"}` | 252 |
| 7 | 19.6 | 19.7 | browser_find | `{"regex":"/\\b42\\b/","maxResults":4}` | 468 |
| 8 | 21.4 | 22.6 | browser_click | `{"target":"f5e1007"}` | 337 |
| 9 | 21.7 | 22.6 | browser_click | `{"target":"f5e290"}` | 80 (error) |
| 10 | 24.5 | 24.5 | browser_find | `{"regex":"/Προσθήκη στο καλάθι\|Επίλεξε μέγεθος\|€/","maxResults":5}` | 1,313 |
| 11 | 26.4 | 26.4 | browser_find | `{"text":"Προσθήκη στο καλάθι","maxResults":3}` | 524 |
| 12 | 29.0 | 34.1 | browser_click | `{"target":"f5e1167"}` | 1,524 (error) |
| 13 | 36.7 | 37.2 | browser_run_code_unsafe | `{"code":"async (page) => { const b = page.locator('#size-picker-modal button', {hasText: /` | 489 |
| 14 | 39.7 | 42.8 | browser_run_code_unsafe | `{"code":"async (page) => { await page.locator('#size-picker-modal button', {hasText: 'Προσ` | 249 |
| 15 | 44.8 | 45.4 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 234 |
| 16 | 47.3 | 47.3 | browser_evaluate | `{"function":"() => document.querySelector('main').innerText.slice(0,800)"}` | 212 (error) |
| 17 | 49.6 | 50.2 | browser_evaluate | `{"function":"() => document.body.innerText.slice(0,1000)"}` | 1,014 |
| 18 | 52.2 | 52.7 | browser_evaluate | `{"function":"() => [...document.querySelectorAll('select')].map(s=>s.name+':'+s.options[s.` | 272 |

### halfdome-3

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 1.7 | 3.5 | go | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 4,389 |
| 2 | 4.9 | 6.0 | click | `{"id":"e4641"}` | 13,141 |
| 3 | 5.0 | 6.3 | find | `{"query":"Air Force 1 '07"}` | 810 |
| 4 | 7.7 | 8.8 | click | `{"id":"e779"}` | 111 |
| 5 | 10.1 | 10.3 | look | `{}` | 13,028 |
| 6 | 12.2 | 14.4 | click | `{"id":"e785"}` | 2,992 |
| 7 | 15.6 | 16.8 | click | `{"id":"e9106"}` | 531 |
| 8 | 18.2 | 19.3 | click | `{"id":"e10391"}` | 141 |
| 9 | 20.6 | 21.8 | click | `{"id":"e23233"}` | 2,865 |
| 10 | 24.2 | 25.4 | go | `{"url":"https://www.skroutz.gr/cart"}` | 2,901 |

### halfdome-4

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.0 | 4.5 | go | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 1,024 |
| 2 | 6.5 | 7.9 | click | `{"id":"e4638"}` | 913 |
| 3 | 6.5 | 8.2 | find | `{"query":"Air Force 1 '07"}` | 687 |
| 4 | 9.6 | 12.1 | click | `{"id":"e9358"}` | 633 |
| 5 | 13.9 | 15.1 | click | `{"id":"e17009"}` | 767 |
| 6 | 16.2 | 17.3 | click | `{"id":"e17678"}` | 110 |
| 7 | 18.4 | 19.7 | click | `{"id":"e30389"}` | 911 |
| 8 | 22.5 | 23.8 | go | `{"url":"https://www.skroutz.gr/cart"}` | 1,998 |

### playwright-4

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.1 | 7.2 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 8.9 | 9.3 | browser_snapshot | `{"depth":8}` | 597 |
| 3 | 11.1 | 11.2 | browser_find | `{"regex":"/Air Force 1 '07/i","maxResults":6}` | 1,737 |
| 4 | 13.6 | 16.6 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 271 |
| 5 | 14.0 | 16.7 | browser_find | `{"regex":"/42\|Προσθήκη\|καλάθι/i","maxResults":8}` | 2,372 |
| 6 | 18.5 | 19.2 | browser_click | `{"target":"f4e283"}` | 261 |
| 7 | 21.0 | 21.6 | browser_take_screenshot | `{"scale":"css"}` | 1,514 |
| 8 | 23.7 | 28.7 | browser_click | `{"target":"button:has-text(\"Δε συμφωνώ\")"}` | 1,570 (error) |
| 9 | 23.9 | 28.7 | browser_click | `{"target":"button:text-is(\"42\")"}` | 31 (error) |
| 10 | 31.0 | 31.5 | browser_evaluate | `{"function":"() => { document.querySelector('#accept-essential').click(); return [...docum` | 490 |
| 11 | 33.5 | 34.2 | browser_click | `{"target":"button:has-text(\"Προσθήκη στο καλάθι\")"}` | 316 |
| 12 | 36.2 | 37.3 | browser_click | `{"target":"#size-picker-modal span:text-is(\"42\")"}` | 266 |
| 13 | 39.1 | 39.1 | browser_click | `{"target":"#size-picker-modal button:text-is(\"Προσθήκη\")"}` | 101 (error) |
| 14 | 41.2 | 41.5 | browser_take_screenshot | `{"scale":"css"}` | 1,514 |
| 15 | 43.8 | 48.9 | browser_click | `{"target":"a:has-text(\"Προσθήκη\"), button:has-text(\"Προσθήκη\"):visible >> nth=-1"}` | 936 (error) |
| 16 | 51.2 | 54.2 | browser_run_code_unsafe | `{"code":"async (page) => { await page.mouse.click(722,633); await page.waitForTimeout(2000` | 194 |
| 17 | 56.2 | 57.1 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 970 |
| 18 | 56.3 | 57.2 | browser_take_screenshot | `{"scale":"css"}` | 859 |

### halfdome-5

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.2 | 4.6 | go | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 1,024 |
| 2 | 6.0 | 7.5 | click | `{"id":"e4790"}` | 914 |
| 3 | 6.1 | 7.8 | find | `{"query":"Air Force 1 '07"}` | 686 |
| 4 | 9.0 | 10.9 | click | `{"id":"e9288"}` | 628 |
| 5 | 12.1 | 13.2 | click | `{"id":"e17244"}` | 767 |
| 6 | 15.1 | 16.4 | click | `{"id":"e17913"}` | 89 |
| 7 | 15.6 | 17.8 | click | `{"id":"e17991"}` | 992 |
| 8 | 19.1 | 20.5 | go | `{"url":"https://www.skroutz.gr/cart"}` | 2,003 |

### playwright-5

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 1.9 | 3.7 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 5.4 | 5.7 | browser_snapshot | `{}` | 586 |
| 3 | 7.2 | 7.3 | browser_find | `{"regex":"/Air Force 1 '07/i","maxResults":8}` | 1,918 |
| 4 | 9.2 | 10.7 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 386 |
| 5 | 12.7 | 12.8 | browser_find | `{"regex":"/42\|Προσθήκη\|καλάθι\|Μέγεθος/i","maxResults":10}` | 2,466 |
| 6 | 14.3 | 15.0 | browser_click | `{"target":"f4e239"}` | 252 |
| 7 | 16.9 | 16.9 | browser_find | `{"regex":"/option.*42\|\"42\|: 42/","maxResults":5}` | 471 |
| 8 | 18.5 | 19.6 | browser_click | `{"target":"f4e755"}` | 336 |
| 9 | 18.7 | 19.6 | browser_click | `{"target":"f4e283"}` | 80 (error) |
| 10 | 21.6 | 21.7 | browser_find | `{"regex":"/Προσθήκη στο καλάθι\|Επίλεξε μέγεθος\|€/","maxResults":6}` | 1,655 |
| 11 | 23.6 | 24.8 | browser_click | `{"target":"f4e861"}` | 270 |
| 12 | 26.5 | 27.1 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 229 |
| 13 | 29.2 | 29.2 | browser_find | `{"regex":"/Nike\|€\|42/","maxResults":5}` | 1,263 |

### halfdome-6

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.0 | 5.1 | go | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 1,024 |
| 2 | 6.6 | 7.9 | click | `{"id":"e4636"}` | 906 |
| 3 | 6.7 | 8.1 | find | `{"query":"Air Force 1 '07"}` | 688 |
| 4 | 9.9 | 12.3 | click | `{"id":"e9422"}` | 630 |
| 5 | 13.4 | 14.5 | click | `{"id":"e17216"}` | 767 |
| 6 | 15.8 | 16.9 | click | `{"id":"e17885"}` | 89 |
| 7 | 16.0 | 18.1 | click | `{"id":"e17963"}` | 992 |
| 8 | 19.6 | 20.9 | go | `{"url":"https://www.skroutz.gr/cart"}` | 2,003 |

### playwright-6

| # | start | end | tool | input | result tokens |
|---|---|---|---|---|---|
| 1 | 2.3 | 4.7 | browser_navigate | `{"url":"https://www.skroutz.gr/search?keyphrase=nike+air+force+1+07+white"}` | 299 |
| 2 | 6.5 | 6.9 | browser_snapshot | `{"depth":30}` | 597 |
| 3 | 8.9 | 9.1 | browser_find | `{"regex":"/Air Force 1 .07/i","maxResults":8}` | 1,918 |
| 4 | 10.9 | 14.6 | browser_navigate | `{"url":"https://www.skroutz.gr/s/27051120/Nike-Air-Force-1-07-Andrika-Sneakers-Leyka-CW228` | 388 |
| 5 | 16.5 | 16.6 | browser_find | `{"regex":"/42\|Μέγεθος\|size\|Προσθήκη\|καλάθι/i","maxResults":15}` | 3,148 |
| 6 | 18.4 | 19.0 | browser_click | `{"target":"f4e239"}` | 252 |
| 7 | 20.6 | 20.7 | browser_find | `{"regex":"/\\b42\\b/","maxResults":4}` | 459 |
| 8 | 22.6 | 23.8 | browser_click | `{"target":"f4e755"}` | 257 |
| 9 | 25.4 | 25.5 | browser_click | `{"target":"f4e283"}` | 113 (error) |
| 10 | 27.5 | 27.6 | browser_find | `{"regex":"/Προσθήκη στο καλάθι\|€/","maxResults":5}` | 1,220 |
| 11 | 29.6 | 34.6 | browser_click | `{"target":"button:has-text(\"Προσθήκη στο καλάθι\")"}` | 1,546 (error) |
| 12 | 36.5 | 36.5 | browser_snapshot | `{"target":"dialog#size-picker-modal"}` | 2,134 |
| 13 | 38.3 | 39.5 | browser_click | `{"target":"f4e861"}` | 273 |
| 14 | 41.2 | 41.7 | browser_navigate | `{"url":"https://www.skroutz.gr/cart"}` | 229 |
| 15 | 43.5 | 43.6 | browser_find | `{"regex":"/Nike\|€\|42\|Σύνολο/","maxResults":6}` | 1,296 |
