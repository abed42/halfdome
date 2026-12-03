import { HOST_METHODS, ardia, definePlugin, sharedRuntime } from "@ardia/plugin-sdk";

declare const HALFDOME_RUNNER: string;
declare const HALFDOME_TOKEN: string;

type Suggestion = { title: string; url: string; subtitle?: string; icon?: string; badge?: string };
type KeenableResult = { title?: string; url?: string; snippet?: string; description?: string };
type Navigation = { url?: unknown; windowId?: unknown; sameDocument?: unknown };

const RUNNER = HALFDOME_RUNNER.replace(/\/+$/, "");
const ASK_PAGE = `${RUNNER}/ask`;
const AGENT_PANEL = "agent";
const KEENABLE = "https://api.keenable.ai/v1/search/public";

const hostOf = (url: string) => {
  const match = /^https?:\/\/([^/?#]+)/i.exec(url);
  return match ? match[1].replace(/^www\./, "") : url;
};

const looksLikeAddress = (query: string) => /^[a-z]+:\/\//i.test(query) || /^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(query);

function clip(text: string, limit: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

async function keenable(query: string): Promise<Suggestion[]> {
  const url = `${KEENABLE}?query=${encodeURIComponent(query)}&mode=realtime&max_results=5&keenable_title=${encodeURIComponent("Half Dome")}`;
  try {
    const response = await ardia.net.fetch({ url, timeoutMs: 2500 });
    if (!response.ok) return [];
    const data = (await response.json()) as { results?: KeenableResult[] };
    return (data.results ?? [])
      .filter((r): r is KeenableResult & { url: string } => typeof r.url === "string" && /^https?:\/\//.test(r.url))
      .slice(0, 5)
      .map((r) => ({
        title: clip(r.title || hostOf(r.url), 90),
        url: r.url,
        subtitle: clip(`${hostOf(r.url)}${r.snippet || r.description ? ` · ${r.snippet || r.description}` : ""}`, 140),
        icon: "magnifyingglass",
        badge: "Keenable",
      }));
  } catch {
    return [];
  }
}

function askAgent(query: string): Suggestion {
  const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  return {
    title: `Ask agent: ${clip(query, 80)}`,
    url: `${ASK_PAGE}?id=${id}&task=${encodeURIComponent(query)}&token=${encodeURIComponent(HALFDOME_TOKEN)}`,
    subtitle: "Does it in this tab · asks before buying",
    icon: "sparkles",
    badge: "Agent",
  };
}

async function suggestions(query: string): Promise<Suggestion[]> {
  const typed = query.trim();
  if (typed.length < 3 || looksLikeAddress(typed)) return [];
  return [askAgent(typed), ...(await keenable(typed))];
}

const withoutQuery = (url: string) => url.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();

const isAskPage = (url: unknown) => typeof url === "string" && withoutQuery(url) === ASK_PAGE.toLowerCase();

async function openAgentPanel(windowId: unknown) {
  if (typeof windowId === "string" && windowId) {
    const opened = await sharedRuntime()
      .request(HOST_METHODS.panelOpen, { panelId: AGENT_PANEL, windowId })
      .then(
        () => true,
        () => false,
      );
    if (opened) return;
  }
  await ardia.panels.open(AGENT_PANEL);
}

function onNavigated(navigation: Navigation) {
  if (navigation.sameDocument === true || !isAskPage(navigation.url)) return;
  void openAgentPanel(navigation.windowId).catch(() => {});
}

void definePlugin({
  omnibox: suggestions,
  events: { "tab.navigated": onNavigated },
});
