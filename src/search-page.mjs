const KEENABLE_SEARCH = "https://api.keenable.ai/v1/search";
const SNIPPET_LIMIT = 280;
const TITLE_LIMIT = 140;

export class SearchError extends Error {}

export const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function clip(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s·,;:.-]+$/, "")}…`;
}

const searchKey = (text) => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function plainSnippet(markdown, title = "", limit = SNIPPET_LIMIT) {
  const titleWords = ` ${searchKey(title)} `;
  const seen = new Set();
  const parts = [];
  for (const raw of String(markdown ?? "").split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^#{1,6}(\s|$)/.test(line)) continue;
    if (/^\|?[\s:|-]+\|?$/.test(line) && line.includes("-")) {
      if (parts.at(-1)?.table) parts.pop();
      continue;
    }
    const table = line.startsWith("|");
    if (table) line = line.replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim()).filter(Boolean).join(", ");
    line = line
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d{1,3}[.)]\s+/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|`|\*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const key = searchKey(line);
    if (!key || seen.has(key) || titleWords.includes(` ${key} `)) continue;
    seen.add(key);
    parts.push({ text: line, table });
  }
  const joined = parts.map((part, i) => (i === 0 ? part.text : /[.!?…:;]$/.test(parts[i - 1].text) ? ` ${part.text}` : ` · ${part.text}`)).join("");
  return clip(joined, limit);
}

function webAddress(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function shortDate(value) {
  const date = new Date(value ?? "");
  return value && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
}

function statusMessage(status, keyed) {
  if ((status === 401 || status === 403) && keyed) return "Keenable didn't accept the API key in .env (KEENABLE_API_KEY). Fix it, or remove it to use Keenable's free public search.";
  if (status === 429) return "Keenable has had too many searches from here for now. Try again in a minute.";
  if (status >= 500) return "Keenable is having trouble right now. Try again in a moment.";
  return `Keenable couldn't run this search (error ${status}). Try different words.`;
}

export async function searchKeenable(query, { key = null, maxResults = 10, timeoutMs = 15000 } = {}) {
  let response;
  try {
    response = await fetch(key ? KEENABLE_SEARCH : `${KEENABLE_SEARCH}/public`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(key ? { "X-API-Key": key } : { "X-Keenable-Title": "Half Dome" }) },
      body: JSON.stringify({ query, max_results: maxResults }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new SearchError(e?.name === "TimeoutError" ? "Keenable took too long to answer. Try again in a moment." : "Couldn't reach Keenable. Check your internet connection and try again.");
  }
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw new SearchError(statusMessage(response.status, Boolean(key)));
  }
  const data = await response.json().catch(() => null);
  if (!Array.isArray(data?.results)) throw new SearchError("Keenable sent back an answer this page couldn't read. Try again in a moment.");
  const results = [];
  for (const item of data.results) {
    const address = webAddress(item?.url);
    if (!address) continue;
    const host = address.hostname.replace(/^www\./, "");
    results.push({
      url: address.href,
      host,
      title: clip(String(item.title ?? "").replace(/\s+/g, " ").trim(), TITLE_LIMIT) || host,
      snippet: plainSnippet(item.snippet || item.description, item.title),
      published: shortDate(item.published_at),
    });
  }
  return results;
}

const STYLE = `:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f7eef0;color:#2a2124;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:720px;margin:0 auto;padding:48px 20px 72px}
.search{display:flex;gap:8px;align-items:center;background:#fff;border-radius:16px;padding:6px 6px 6px 18px;box-shadow:0 1px 2px rgba(42,33,36,.06),0 8px 28px rgba(42,33,36,.06)}
.search:focus-within{box-shadow:0 0 0 3px rgba(178,91,107,.22),0 8px 28px rgba(42,33,36,.06)}
.search input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:17px;color:inherit;padding:8px 0}
.search button{border:0;border-radius:11px;padding:9px 16px;font:inherit;font-weight:600;color:#5b3a44;background:#f3e3e7;cursor:pointer}
.search button:hover{background:#ecd5db}
.bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;margin:16px 2px 14px}
.ask{display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;background:#b25b6b;color:#fff;font-weight:600;text-decoration:none;box-shadow:0 4px 14px rgba(178,91,107,.28)}
.ask:hover{background:#9f4d5d}
.ask:focus-visible{outline:3px solid rgba(178,91,107,.35);outline-offset:2px}
.source{margin:0;color:#8c7a80;font-size:13px}
.results{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.card{background:#fff;border-radius:16px;padding:16px 20px;box-shadow:0 1px 2px rgba(42,33,36,.05)}
.card .title{color:#2a2124;font-size:16.5px;font-weight:600;line-height:1.35;text-decoration:none;overflow-wrap:anywhere}
.card .title:hover{text-decoration:underline;text-underline-offset:2px}
.card .title:visited{color:#6d4a55}
.where{margin-top:3px;color:#a0606f;font-size:13px;overflow-wrap:anywhere}
.snippet{margin:6px 0 0;color:#5f4f55;font-size:14px;overflow-wrap:anywhere}
.notice{background:#fff;border-radius:16px;padding:18px 20px;color:#5f4f55}
.search+.notice{margin-top:16px}
.notice strong{color:#2a2124}`;

const card = (result) => `<li class="card"><a class="title" href="${escapeHtml(result.url)}">${escapeHtml(result.title)}</a>
<div class="where">${escapeHtml(result.host)}${result.published ? ` · ${escapeHtml(result.published)}` : ""}</div>${result.snippet ? `\n<p class="snippet">${escapeHtml(result.snippet)}</p>` : ""}</li>`;

export function renderSearchPage({ query = "", results = null, error = null, askHref = null }) {
  const shown = escapeHtml(query);
  let body;
  if (error) body = `<div class="notice" role="alert"><strong>The search didn't work.</strong> ${escapeHtml(error)}</div>`;
  else if (results?.length) body = `<ol class="results">\n${results.map(card).join("\n")}\n</ol>`;
  else if (results) body = `<div class="notice">Nothing came up for “${shown}”. Try other words, or ask an agent to do it.</div>`;
  else body = `<div class="notice">Type what you're looking for. Keenable searches the web, and an agent can take it from there.</div>`;
  const bar = askHref || results?.length
    ? `<div class="bar">${askHref ? `<a class="ask" href="${escapeHtml(askHref)}"><span aria-hidden="true">✦</span> Ask an agent to do this instead</a>` : ""}${results?.length ? `<p class="source">Results from Keenable</p>` : ""}</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${query ? `${shown} · Search` : "Search the web"}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<form class="search" action="/search" method="get" role="search">
<input type="search" name="q" value="${shown}" placeholder="Search the web with Keenable" aria-label="Search the web" autocomplete="off"${query ? "" : " autofocus"}>
<button type="submit">Search</button>
</form>
${bar}
${body}
</main>
</body>
</html>
`;
}
