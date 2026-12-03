(() => {
  "use strict";

  const config = window.HALFDOME || {};
  const runner = String(config.runner || "http://127.0.0.1:47321").replace(/\/+$/, "");
  const token = String(config.token || "");
  const ACTIVE = new Set(["starting", "working", "needs-approval", "needs-credits"]);
  const STATUSES = new Set([...ACTIVE, "done", "failed", "stopped"]);
  const FREE_TASKS = 3;
  const PENDING_ID = "__pending";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const TOTAL_LINE = /total|σύνολο|πληρωτέο|summe|totale/i;
  const SUGGESTIONS = [
    "Find white Nike Air Force 1 '07 in size 42 on Skroutz and add the cheapest to the cart",
    "Compare AirPods Pro 2 prices on skroutz.gr",
    "Summarize what this page is about",
  ];

  const GLYPHS = {
    globe: ["M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0z", "M3.6 9h16.8", "M3.6 15h16.8", "M12 3c2.3 2.5 3.5 5.5 3.5 9s-1.2 6.5-3.5 9c-2.3-2.5-3.5-5.5-3.5-9s1.2-6.5 3.5-9z"],
    search: ["M16.5 10.5a6 6 0 1 1-12 0a6 6 0 0 1 12 0z", "M15 15l5 5"],
    eye: ["M2.5 12s3.5-6.5 9.5-6.5s9.5 6.5 9.5 6.5s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z", "M14.5 12a2.5 2.5 0 1 1-5 0a2.5 2.5 0 0 1 5 0z"],
    scroll: ["M12 4v16", "M8 8l4-4l4 4", "M8 16l4 4l4-4"],
    pointer: ["M5 4l5.6 15.2l2.3-6.3l6.3-2.3z", "M13.2 13.2l5.3 5.3"],
    keyboard: ["M3 7.5A1.5 1.5 0 0 1 4.5 6h15A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16.5z", "M7 10h.01", "M11 10h.01", "M15 10h.01", "M8 14h8"],
    page: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5", "M9 13h6", "M9 17h4"],
    sparkle: ["M12 3.5l1.9 5.6l5.6 1.9l-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"],
    alert: ["M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0z", "M12 7.5v5.5", "M12 16.5v.01"],
    check: ["M5 12.5l4.5 4.5L19 7.5"],
    cross: ["M7 7l10 10", "M17 7L7 17"],
    arrowUp: ["M12 19V5.5", "M6 11.5L12 5.5l6 6"],
    arrowDown: ["M12 5v13.5", "M6 12.5l6 6l6-6"],
    compose: ["M11 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V13", "M17.6 3.6a2 2 0 0 1 2.8 2.8L12.5 14.3l-3.8 1l1-3.8z"],
    chevron: ["M9.5 6l6 6l-6 6"],
    cart: ["M3.5 4.5h2.2l2.4 10.2a1.5 1.5 0 0 0 1.5 1.1h7.6a1.5 1.5 0 0 0 1.5-1.1L20.5 8H6.6", "M10.5 20a1 1 0 1 1-2 0a1 1 0 0 1 2 0z", "M18 20a1 1 0 1 1-2 0a1 1 0 0 1 2 0z"],
    lock: ["M6.5 11h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"],
    stopSquare: ["M8 8h8v8H8z"],
    minus: ["M7 12h10"],
  };
  const TOOL_GLYPH = { go: "globe", find: "search", look: "eye", scroll: "scroll", click: "pointer", type: "keyboard", search: "globe", fetch: "page", other: "sparkle" };

  const state = {
    tasks: new Map(),
    order: [],
    credits: null,
    viewedId: null,
    composingNew: false,
    earlierOpen: false,
    connected: false,
    everConnected: false,
    disconnectedAt: Date.now(),
    pending: null,
    sending: false,
    notice: null,
    live: new Set(),
    approvalSent: new Map(),
    decisions: new Map(),
    stopping: new Set(),
    checkout: { status: "idle", error: "" },
  };
  const ui = {};
  const failedFavicons = new Set();
  let stick = true;
  let renderQueued = false;

  const str = (value, max = 4000) => (typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "").slice(0, max);
  const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(className, text) {
    const node = el("button", className, text);
    node.type = "button";
    return node;
  }

  function glyph(name, size = 14, filled = false) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", filled ? "currentColor" : "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", filled ? "1.5" : "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("hd-glyph");
    for (const d of GLYPHS[name] || GLYPHS.sparkle) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function cleanHost(host) {
    const value = str(host, 300).trim().toLowerCase();
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/.test(value) ? value : "";
  }

  function hostOf(url) {
    try {
      const parsed = new URL(str(url, 3000));
      return /^https?:$/.test(parsed.protocol) ? cleanHost(parsed.host) : "";
    } catch {
      return "";
    }
  }

  const displayHost = (host) => host.replace(/^www\./, "");

  function faviconUrl(host) {
    const value = cleanHost(host);
    if (!value || !value.includes(".") || /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(value) || /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(value)) return "";
    return `https://${value}/favicon.ico`;
  }

  function iconNode(glyphName, host) {
    const box = el("span", "hd-icon");
    box.append(glyph(glyphName, 12));
    const src = faviconUrl(host);
    if (src && !failedFavicons.has(src)) {
      const img = document.createElement("img");
      img.className = "hd-favicon";
      img.alt = "";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      const fail = () => {
        failedFavicons.add(src);
        img.remove();
        box.classList.remove("has-favicon");
      };
      img.addEventListener("load", () => (img.naturalWidth > 0 ? box.classList.add("has-favicon") : fail()));
      img.addEventListener("error", fail);
      img.src = src;
      box.append(img);
    }
    return box;
  }

  function appendInline(parent, line) {
    line.split(/\*\*(.+?)\*\*/g).forEach((part, index) => {
      if (!part) return;
      if (index % 2) parent.append(el("strong", null, part));
      else parent.append(document.createTextNode(part));
    });
  }

  function richText(container, text) {
    container.replaceChildren();
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/;
    for (const block of text.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/)) {
      const lines = block.split("\n").filter((line) => line.trim());
      if (!lines.length) continue;
      if (lines.length > 1 && lines.every((line) => bullet.test(line))) {
        const list = el("ul", "hd-list");
        for (const line of lines) {
          const item = el("li");
          appendInline(item, line.replace(bullet, ""));
          list.append(item);
        }
        container.append(list);
        continue;
      }
      const paragraph = el("p");
      lines.forEach((line, index) => {
        if (index) paragraph.append(el("br"));
        appendInline(paragraph, line);
      });
      container.append(paragraph);
    }
  }

  function toolKind(tool) {
    const name = str(tool, 120).toLowerCase();
    if (name.includes("search")) return "search";
    if (name.includes("fetch")) return "fetch";
    for (const kind of ["go", "find", "look", "scroll", "click", "type"]) {
      if (name === kind || name.endsWith(`__${kind}`) || name.endsWith(`_${kind}`)) return kind;
    }
    return "other";
  }

  function formatSeconds(value) {
    const seconds = Math.max(0, Math.round(value));
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
  }

  function formatCost(value) {
    const cost = num(value);
    if (cost == null || cost <= 0) return "";
    return cost < 0.01 ? "<$0.01" : `$${cost.toFixed(2)}`;
  }

  function clockTime(ms) {
    if (!ms) return "";
    return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function normItem(item, index) {
    if (!item || typeof item !== "object") return null;
    if (item.kind === "text") {
      const text = str(item.text, 6000);
      return text.trim() ? { kind: "text", text } : null;
    }
    if (item.kind === "step") {
      const status = ["running", "done", "failed"].includes(item.status) ? item.status : "done";
      return { kind: "step", id: str(item.id, 80) || `i${index}`, tool: str(item.tool, 120), label: str(item.label, 300), host: cleanHost(item.host), status, ms: num(item.ms) };
    }
    return null;
  }

  function normTask(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = str(raw.id, 120);
    if (!id) return null;
    const tab = raw.tab && typeof raw.tab === "object" ? raw.tab : {};
    const approval = raw.approval && typeof raw.approval === "object" ? { label: str(raw.approval.label, 300), url: str(raw.approval.url, 3000), details: raw.approval.details } : null;
    const summary = raw.summary && typeof raw.summary === "object" ? { seconds: num(raw.summary.seconds), toolCalls: num(raw.summary.toolCalls), costUsd: num(raw.summary.costUsd) } : null;
    return {
      id,
      prompt: str(raw.prompt, 3000),
      status: STATUSES.has(raw.status) ? raw.status : "working",
      startedAt: num(raw.startedAt),
      endedAt: num(raw.endedAt),
      tab: { url: str(tab.url, 3000), title: str(tab.title, 300), host: cleanHost(tab.host) },
      items: Array.isArray(raw.items) ? raw.items.slice(-500).map(normItem).filter(Boolean) : [],
      approval,
      answer: str(raw.answer, 8000),
      summary,
      error: str(raw.error, 1200),
    };
  }

  function normCredits(raw) {
    if (!raw || typeof raw !== "object") return null;
    const count = (value) => Math.max(0, Math.floor(num(value) ?? 0));
    return { freeLeft: count(raw.freeLeft), purchased: count(raw.purchased), total: count(raw.total) };
  }

  function detailLines(details) {
    const lines = Array.isArray(details) ? details : typeof details === "string" ? details.split(/\n+/) : [];
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      let text = str(line, 400).replace(/\[e\d+\]/g, " ").replace(/\s+/g, " ").trim();
      const quoted = text.match(/^(?:[A-Za-z]+\s+)?"(.+)"$/);
      if (quoted) text = quoted[1].trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text.slice(0, 160));
      if (out.length === 5) break;
    }
    return out;
  }

  function latestTask() {
    for (let i = state.order.length - 1; i >= 0; i--) {
      const task = state.tasks.get(state.order[i]);
      if (task) return task;
    }
    return null;
  }

  function activeTask() {
    for (let i = state.order.length - 1; i >= 0; i--) {
      const task = state.tasks.get(state.order[i]);
      if (task && ACTIVE.has(task.status)) return task;
    }
    return null;
  }

  function viewedTask() {
    if (state.pending) return { id: PENDING_ID, prompt: state.pending.prompt, status: "starting", items: [], tab: {}, startedAt: state.pending.at };
    if (state.composingNew) return null;
    return state.tasks.get(state.viewedId) || latestTask();
  }

  function creditsText(credits) {
    if (!credits) return "";
    if (credits.total <= 0) return "No tasks left";
    if (credits.purchased > 0) return `${credits.total} ${credits.total === 1 ? "task" : "tasks"} left`;
    return `${credits.freeLeft} free ${credits.freeLeft === 1 ? "task" : "tasks"} left`;
  }

  const pageVisible = () => document.visibilityState !== "hidden";

  function reconcile(parent, specs, animate) {
    const existing = new Map();
    for (const child of Array.from(parent.children)) existing.set(child.dataset.key, child);
    const used = new Set();
    specs.forEach((spec, index) => {
      let node = existing.get(spec.key);
      if (node && node.dataset.kind !== spec.kind) node = null;
      if (!node) {
        node = spec.create();
        node.dataset.key = spec.key;
        node.dataset.kind = spec.kind;
        if (animate && pageVisible()) {
          node.classList.add("hd-enter");
          node.addEventListener("animationend", () => node.classList.remove("hd-enter"), { once: true });
        }
      }
      spec.update(node, spec);
      used.add(node);
      const at = parent.children[index];
      if (at !== node) parent.insertBefore(node, at || null);
    });
    for (const child of Array.from(parent.children)) if (!used.has(child)) child.remove();
  }

  function textSpec(key, text) {
    return {
      key,
      kind: "text",
      create: () => el("div", "hd-text"),
      update: (node) => {
        if (node.dataset.src === text) return;
        node.dataset.src = text;
        richText(node, text);
      },
    };
  }

  function stepSpec(rawStep, previous, index, taskActive) {
    const step = rawStep.status === "running" && !taskActive ? { ...rawStep, status: "done" } : rawStep;
    const tool = toolKind(step.tool);
    const host = step.host;
    const showFavicon = !!host && step.status !== "failed" && (tool === "go" || tool === "fetch" || !previous || previous.host !== host);
    const glyphName = step.status === "failed" ? "alert" : TOOL_GLYPH[tool];
    const iconKey = `${glyphName}|${showFavicon ? host : ""}`;
    const label = step.label || fallbackLabel(step, tool);
    return {
      key: `s:${step.id || index}`,
      kind: "step",
      isStep: true,
      create: () => {
        const node = el("div", "hd-step");
        node.append(el("span", "hd-icon"), el("span", "hd-step-label"));
        return node;
      },
      update: (node, spec) => {
        node.classList.toggle("is-running", step.status === "running");
        node.classList.toggle("is-failed", step.status === "failed");
        node.classList.toggle("is-last", !!spec.last);
        if (node.dataset.icon !== iconKey) {
          node.dataset.icon = iconKey;
          node.firstChild.replaceWith(iconNode(glyphName, showFavicon ? host : ""));
        }
        setText(node.lastChild, label);
        node.title = step.ms ? `${(step.ms / 1000).toFixed(1)} s` : "";
      },
    };
  }

  function fallbackLabel(step, tool) {
    const host = step.host ? displayHost(step.host) : "";
    return { go: host ? `Opening ${host}` : "Opening a page", find: "Looking around the page", look: "Reading the page", scroll: "Scrolling", click: "Clicking", type: "Typing", search: "Searching the web", fetch: host ? `Reading ${host}` : "Reading a page" }[tool] || "Working";
  }

  function placeholderSpec(key, label) {
    return {
      key,
      kind: "placeholder",
      isStep: true,
      create: () => {
        const node = el("div", "hd-step is-running hd-placeholder");
        node.append(iconNode("sparkle", ""), el("span", "hd-step-label", label));
        return node;
      },
      update: (node, spec) => node.classList.toggle("is-last", !!spec.last),
    };
  }

  function decisionSpec(decision, index) {
    return {
      key: `d:${index}`,
      kind: "decision",
      create: () => {
        const node = el("div", `hd-decision${decision.approve ? " is-approved" : ""}`);
        node.append(glyph(decision.approve ? "check" : "minus", 13), el("span", null, decision.approve ? "You approved the order" : "You chose not to buy"));
        return node;
      },
      update: () => {},
    };
  }

  function approvalSpec(task) {
    const approval = task.approval;
    const sent = state.approvalSent.get(task.id);
    const signature = JSON.stringify([approval.label, approval.url, detailLines(approval.details), sent ?? null]);
    return {
      key: "approval",
      kind: "approval",
      create: () => el("div", "hd-card hd-approval"),
      update: (node) => {
        if (node.dataset.sig === signature) return;
        node.dataset.sig = signature;
        node.replaceChildren(...approvalCard(task, approval, sent));
      },
    };
  }

  function approvalCard(task, approval, sent) {
    const title = el("div", "hd-card-title");
    title.append(glyph("cart", 16), el("span", null, "Ready to buy"));
    const nodes = [title];
    if (approval.label) nodes.push(el("div", "hd-approval-label", approval.label));
    const lines = detailLines(approval.details);
    if (lines.length) {
      const list = el("ul", "hd-approval-details");
      for (const line of lines) {
        const item = el("li", TOTAL_LINE.test(line) ? "is-total" : null, line);
        list.append(item);
      }
      nodes.push(list);
    }
    const host = hostOf(approval.url) || task.tab.host;
    if (host) {
      const row = el("div", "hd-approval-host");
      row.append(iconNode("globe", host), el("span", null, displayHost(host)));
      nodes.push(row);
    }
    const actions = el("div", "hd-actions");
    const decline = button("hd-btn hd-btn-secondary", "Don't buy");
    const accept = button("hd-btn hd-btn-primary", "Place order");
    decline.addEventListener("click", () => answerApproval(task.id, false));
    accept.addEventListener("click", () => answerApproval(task.id, true));
    if (sent !== undefined) decline.disabled = accept.disabled = true;
    actions.append(decline, accept);
    nodes.push(actions);
    if (sent !== undefined) nodes.push(el("div", "hd-card-note", sent ? "Placing the order…" : "Okay, not buying it."));
    return nodes;
  }

  function creditsSpec() {
    const signature = `${state.checkout.status}|${state.checkout.error}`;
    return {
      key: "credits",
      kind: "credits",
      create: () => el("div", "hd-card hd-credits-card"),
      update: (node) => {
        if (node.dataset.sig === signature) return;
        node.dataset.sig = signature;
        node.replaceChildren(...creditsCard());
      },
    };
  }

  function creditsCard() {
    const title = el("div", "hd-card-title");
    title.append(el("span", "hd-spark", "✦"), el("span", null, `You've used your ${FREE_TASKS} free agent tasks.`));
    const sub = el("div", "hd-card-sub", "Get more and this task picks up where it left off.");
    const checkout = state.checkout.status;
    const buy = button("hd-btn hd-btn-primary hd-btn-wide", checkout === "opening" ? "Opening checkout…" : "Get 100 tasks · €9");
    buy.disabled = checkout === "opening";
    buy.addEventListener("click", buyCredits);
    const foot = el("div", "hd-card-foot");
    foot.append(glyph("lock", 12), el("span", null, "Paid securely with CREEM"));
    const nodes = [title, sub, buy, foot];
    if (checkout === "opened") nodes.push(el("div", "hd-card-note", "Checkout is open in a new tab. This task continues once you've paid."));
    if (checkout === "error") nodes.push(el("div", "hd-card-note is-error", `Couldn't open checkout: ${state.checkout.error}`));
    return nodes;
  }

  function statsSpec(task, word) {
    const seconds = task.summary?.seconds ?? (task.endedAt && task.startedAt ? (task.endedAt - task.startedAt) / 1000 : null);
    const steps = task.summary?.toolCalls ?? task.items.filter((item) => item.kind === "step").length;
    const parts = [word];
    if (seconds != null) parts.push(formatSeconds(seconds));
    if (steps) parts.push(`${steps} ${steps === 1 ? "step" : "steps"}`);
    const cost = formatCost(task.summary?.costUsd);
    if (cost) parts.push(cost);
    const text = parts.join(" · ");
    const glyphName = task.status === "done" ? "check" : task.status === "failed" ? "alert" : "stopSquare";
    return {
      key: "stats",
      kind: `stats-${task.status}`,
      create: () => {
        const node = el("div", `hd-stats is-${task.status}`);
        node.append(glyph(glyphName, 13, glyphName === "stopSquare"), el("span"));
        return node;
      },
      update: (node) => setText(node.lastChild, text),
    };
  }

  function errorSpec(message) {
    return { key: "error", kind: "error", create: () => el("div", "hd-error"), update: (node) => setText(node, message) };
  }

  const squash = (text) => text.replace(/\s+/g, " ").trim();

  function answerShown(task) {
    const answer = squash(task.answer);
    if (!answer) return true;
    for (let i = task.items.length - 1; i >= 0; i--) {
      const item = task.items[i];
      if (item.kind === "text") return squash(item.text) === answer || squash(item.text).includes(answer);
    }
    return false;
  }

  function taskSpecs(task) {
    const specs = [{ key: "prompt", kind: "prompt", create: () => el("div", "hd-bubble"), update: (node) => setText(node, task.prompt || "Untitled task") }];
    const decisions = state.decisions.get(task.id) || [];
    const pushDecisions = (index, last) => decisions.forEach((decision, k) => {
      if (decision.afterItems === index || (last && decision.afterItems > index)) specs.push(decisionSpec(decision, k));
    });
    let previous = null;
    task.items.forEach((item, index) => {
      pushDecisions(index, false);
      if (item.kind === "text") specs.push(textSpec(`t:${index}`, item.text));
      else {
        specs.push(stepSpec(item, previous, index, ACTIVE.has(task.status)));
        previous = item;
      }
    });
    pushDecisions(task.items.length, true);
    const running = ACTIVE.has(task.status) && task.items.some((item) => item.kind === "step" && item.status === "running");
    if (task.status === "starting" && !running) specs.push(placeholderSpec("starting", "Getting started"));
    if (task.status === "working" && !running) specs.push(placeholderSpec("thinking", "Thinking"));
    if (task.status === "needs-approval" && task.approval) specs.push(approvalSpec(task));
    if (task.status === "needs-approval" && !task.approval && !running) specs.push(placeholderSpec("waiting", "Waiting for your approval"));
    if (task.status === "needs-credits") specs.push(creditsSpec());
    if (task.status === "done") {
      if (!answerShown(task)) specs.push(textSpec("answer", task.answer));
      specs.push(statsSpec(task, "Done"));
    }
    if (task.status === "failed") {
      specs.push(errorSpec(task.error || "Something went wrong, so the agent stopped."));
      specs.push(statsSpec(task, "Failed"));
    }
    if (task.status === "stopped") specs.push(statsSpec(task, "Stopped"));
    specs.forEach((spec, index) => {
      if (spec.isStep) spec.last = !specs[index + 1]?.isStep;
    });
    return specs;
  }

  function renderHeader() {
    const text = creditsText(state.credits);
    setText(ui.credits, text);
    ui.credits.hidden = !text;
    ui.credits.classList.toggle("is-empty", !!state.credits && state.credits.total <= 0);
    ui.newTask.disabled = !!activeTask() || state.sending;
  }

  function renderBanner() {
    const offlineFor = Date.now() - state.disconnectedAt;
    const show = !state.connected && offlineFor > 1500;
    ui.banner.hidden = !show;
    if (show) setText(ui.bannerText, state.everConnected ? "Reconnecting to the agent…" : "Can't reach the agent runner yet. Retrying…");
  }

  function renderEarlier() {
    const viewed = viewedTask();
    const others = state.order.map((id) => state.tasks.get(id)).filter((task) => task && (!viewed || task.id !== viewed.id)).reverse();
    const parts = ui.earlier;
    parts.root.hidden = others.length === 0;
    parts.root.classList.toggle("is-open", state.earlierOpen);
    parts.toggle.setAttribute("aria-expanded", String(state.earlierOpen));
    const latest = latestTask();
    setText(parts.label, viewed && latest && viewed.id !== latest.id && viewed.id !== PENDING_ID ? "Other tasks" : "Earlier");
    setText(parts.count, String(others.length));
    if (!state.earlierOpen) {
      parts.list.replaceChildren();
      return;
    }
    parts.list.replaceChildren(...others.map(earlierRow));
  }

  function earlierRow(task) {
    const row = button("hd-earlier-row");
    const dot = el("span", "hd-dot");
    dot.dataset.status = task.status;
    const meta = ACTIVE.has(task.status) ? "Working" : clockTime(task.startedAt);
    row.append(dot, el("span", "hd-earlier-prompt", task.prompt || "Untitled task"), el("span", "hd-earlier-meta", meta));
    row.title = task.prompt;
    row.addEventListener("click", () => {
      state.viewedId = task.id;
      state.composingNew = false;
      state.earlierOpen = false;
      stick = true;
      render();
    });
    return row;
  }

  function renderTask() {
    const task = viewedTask();
    ui.empty.hidden = !!task;
    if (!task) {
      ui.taskHost.replaceChildren();
      return;
    }
    let article = ui.taskHost.firstElementChild;
    if (!article || article.dataset.key !== task.id) {
      article = el("article", "hd-task");
      article.dataset.key = task.id;
      if ((state.live.has(task.id) || task.id === PENDING_ID) && pageVisible()) article.classList.add("hd-enter");
      ui.taskHost.replaceChildren(article);
      stick = true;
    }
    reconcile(article, taskSpecs(task), article.dataset.ready === "1");
    article.dataset.ready = "1";
  }

  function waitingText(task) {
    if (task.status === "needs-approval") return "Waiting for your answer above…";
    if (task.status === "needs-credits") return "Waiting for more tasks…";
    return "Working on it…";
  }

  function renderComposer() {
    const active = activeTask();
    const busy = !!active || state.sending;
    ui.input.disabled = busy;
    ui.input.placeholder = active ? waitingText(active) : state.sending ? "Starting…" : "Ask Half Dome to do something…";
    ui.send.hidden = !!active;
    ui.stop.hidden = !active;
    ui.send.disabled = busy || !ui.input.value.trim();
    const stopping = !!active && state.stopping.has(active.id);
    ui.stop.disabled = stopping;
    setText(ui.stopLabel, stopping ? "Stopping…" : "Stop");
    ui.form.classList.toggle("is-busy", busy);
    const notice = state.notice && state.notice.until > Date.now() ? state.notice : null;
    ui.notice.hidden = !notice;
    if (notice) {
      setText(ui.notice, notice.text);
      ui.notice.classList.toggle("is-error", notice.tone === "error");
    }
  }

  function render() {
    renderQueued = false;
    for (const part of [renderHeader, renderBanner, renderEarlier, renderTask, renderComposer]) {
      try {
        part();
      } catch (error) {
        console.warn("Half Dome agent panel couldn't draw part of the panel", error);
      }
    }
    if (stick) ui.scroll.scrollTop = ui.scroll.scrollHeight;
    updateScrollUi();
  }

  function renderIfQueued() {
    if (renderQueued) render();
  }

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(renderIfQueued);
    setTimeout(renderIfQueued, 120);
  }

  function updateScrollUi() {
    const scroll = ui.scroll;
    ui.root.classList.toggle("is-scrolled", scroll.scrollTop > 2);
    ui.jump.hidden = stick || scroll.scrollHeight <= scroll.clientHeight;
  }

  function setNotice(text, tone = "info", ms = 7000) {
    state.notice = { text, tone, until: Date.now() + ms };
    setTimeout(queueRender, ms + 50);
    queueRender();
  }

  async function post(path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(runner + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Halfdome-Token": token },
        body: JSON.stringify(body || {}),
        signal: controller.signal,
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok) throw new Error((data && typeof data.error === "string" && data.error.slice(0, 160)) || `the runner answered ${response.status}`);
      return data && typeof data === "object" ? data : {};
    } catch (error) {
      if (error && error.name === "AbortError") throw new Error("the runner didn't answer in time");
      if (error instanceof TypeError) throw new Error("can't reach the agent runner");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function adoptPending(id) {
    const article = ui.taskHost.firstElementChild;
    if (article && article.dataset.key === PENDING_ID) article.dataset.key = id;
    state.pending = null;
  }

  async function submitTask() {
    const text = ui.input.value.trim();
    if (!text || state.sending || activeTask()) return;
    const viewed = state.composingNew ? null : viewedTask();
    const body = { task: text };
    if (viewed && viewed.id !== PENDING_ID) body.tabOf = viewed.id;
    state.sending = true;
    state.pending = { prompt: text, at: Date.now() };
    state.composingNew = false;
    state.earlierOpen = false;
    stick = true;
    ui.input.value = "";
    autosize();
    render();
    try {
      const result = await post("/tasks", body);
      const id = result && result.id != null ? str(result.id, 120) : "";
      if (id) {
        if (state.pending) adoptPending(id);
        state.live.add(id);
        if (!state.tasks.has(id)) {
          state.tasks.set(id, { id, prompt: text, status: "starting", startedAt: Date.now(), endedAt: null, tab: { url: "", title: "", host: "" }, items: [], approval: null, answer: "", summary: null, error: "" });
          state.order.push(id);
        }
        state.viewedId = id;
      } else {
        state.pending = null;
      }
    } catch (error) {
      state.pending = null;
      ui.input.value = text;
      autosize();
      setNotice(`Couldn't start that: ${error.message}.`, "error");
    } finally {
      state.sending = false;
      render();
    }
  }

  async function stopTask() {
    const task = activeTask();
    if (!task || state.stopping.has(task.id)) return;
    state.stopping.add(task.id);
    render();
    try {
      await post(`/tasks/${encodeURIComponent(task.id)}/stop`, {});
    } catch (error) {
      state.stopping.delete(task.id);
      setNotice(`Couldn't stop it: ${error.message}.`, "error");
    }
    render();
  }

  async function answerApproval(id, approve) {
    if (state.approvalSent.has(id)) return;
    const task = state.tasks.get(id);
    state.approvalSent.set(id, approve);
    render();
    try {
      await post(`/tasks/${encodeURIComponent(id)}/approval`, { approve });
      const list = state.decisions.get(id) || [];
      list.push({ approve, afterItems: task ? task.items.length : 0 });
      state.decisions.set(id, list);
    } catch (error) {
      state.approvalSent.delete(id);
      setNotice(`Couldn't send your answer: ${error.message}.`, "error");
    }
    render();
  }

  async function buyCredits() {
    if (state.checkout.status === "opening") return;
    state.checkout = { status: "opening", error: "" };
    render();
    try {
      await post("/credits/checkout", {});
      state.checkout = { status: "opened", error: "" };
    } catch (error) {
      state.checkout = { status: "error", error: error.message };
    }
    render();
  }

  function startNewTask() {
    if (activeTask()) return;
    state.composingNew = true;
    state.earlierOpen = false;
    stick = true;
    render();
    ui.input.focus();
  }

  function autosize() {
    ui.input.style.height = "auto";
    ui.input.style.height = `${Math.min(ui.input.scrollHeight, 132)}px`;
  }

  function upsertTask(raw, live) {
    const task = normTask(raw);
    if (!task) return;
    const isNew = !state.tasks.has(task.id);
    state.tasks.set(task.id, task);
    if (task.status !== "needs-approval") state.approvalSent.delete(task.id);
    if (!ACTIVE.has(task.status)) state.stopping.delete(task.id);
    if (isNew) {
      state.order.push(task.id);
      if (live) {
        state.live.add(task.id);
        if (state.pending && squash(state.pending.prompt) === squash(task.prompt)) adoptPending(task.id);
        state.viewedId = task.id;
        state.composingNew = false;
        stick = true;
      }
    }
  }

  function applySnapshot(data) {
    state.tasks.clear();
    state.order = [];
    for (const raw of Array.isArray(data.tasks) ? data.tasks.slice(-20) : []) upsertTask(raw, false);
    const credits = normCredits(data.credits);
    if (credits) state.credits = credits;
    if (!state.tasks.has(state.viewedId)) state.viewedId = latestTask()?.id ?? null;
  }

  function parse(data) {
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  }

  function guarded(handler) {
    return (event) => {
      try {
        handler(event);
      } catch (error) {
        console.warn("Half Dome agent panel skipped an event it couldn't read", error);
      }
      queueRender();
    };
  }

  let source = null;
  let retryMs = 1000;
  let retryTimer = 0;

  function connect() {
    clearTimeout(retryTimer);
    if (source) source.close();
    try {
      source = new EventSource(`${runner}/events?token=${encodeURIComponent(token)}`);
    } catch {
      scheduleReconnect();
      return;
    }
    const current = source;
    current.addEventListener("open", () => {
      retryMs = 1000;
      state.connected = true;
      state.everConnected = true;
      queueRender();
    });
    current.addEventListener("snapshot", guarded((event) => {
      const data = parse(event.data);
      if (!data || typeof data !== "object") return;
      state.connected = true;
      state.everConnected = true;
      applySnapshot(data);
    }));
    current.addEventListener("task", guarded((event) => upsertTask(parse(event.data), true)));
    current.addEventListener("credits", guarded((event) => {
      const credits = normCredits(parse(event.data));
      if (!credits) return;
      state.credits = credits;
      if (credits.total > 0) state.checkout = { status: "idle", error: "" };
    }));
    current.addEventListener("error", () => {
      if (current !== source) return;
      if (state.connected) state.disconnectedAt = Date.now();
      state.connected = false;
      queueRender();
      setTimeout(queueRender, 1600);
      if (current.readyState === 2) scheduleReconnect();
    });
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 10000);
  }

  function buildEarlier() {
    const root = el("section", "hd-earlier");
    const toggle = button("hd-earlier-toggle");
    const chevron = glyph("chevron", 12);
    chevron.classList.add("hd-chev");
    const label = el("span", null, "Earlier");
    const count = el("span", "hd-earlier-count");
    toggle.append(chevron, label, count);
    toggle.addEventListener("click", () => {
      state.earlierOpen = !state.earlierOpen;
      render();
    });
    const list = el("div", "hd-earlier-list");
    root.append(toggle, list);
    return { root, toggle, label, count, list };
  }

  function buildEmpty() {
    const root = el("div", "hd-empty");
    root.append(el("div", "hd-empty-mark", "✦"), el("div", "hd-empty-title", "What should I do?"), el("div", "hd-empty-sub", "I work in a tab you can watch, and I ask before buying anything."));
    const list = el("div", "hd-suggestions");
    for (const suggestion of SUGGESTIONS) {
      const chip = button("hd-suggestion", suggestion);
      chip.addEventListener("click", () => {
        if (ui.input.disabled) return;
        ui.input.value = suggestion;
        autosize();
        renderComposer();
        ui.input.focus();
      });
      list.append(chip);
    }
    root.append(list);
    return root;
  }

  function mount() {
    const root = el("div", "hd-panel");
    const header = el("header", "hd-header");
    const title = el("div", "hd-title");
    title.append(el("span", "hd-spark", "✦"), el("span", null, "Agent"));
    ui.credits = el("span", "hd-credits");
    ui.newTask = button("hd-icon-btn");
    ui.newTask.title = "New task";
    ui.newTask.setAttribute("aria-label", "New task");
    ui.newTask.append(glyph("compose", 17));
    ui.newTask.addEventListener("click", startNewTask);
    header.append(title, ui.credits, ui.newTask);

    ui.banner = el("div", "hd-banner");
    ui.banner.append(el("span", "hd-banner-dot"));
    ui.bannerText = el("span");
    ui.banner.append(ui.bannerText);
    ui.banner.hidden = true;

    ui.scroll = el("main", "hd-scroll");
    ui.thread = el("div", "hd-thread");
    ui.earlier = buildEarlier();
    ui.taskHost = el("div", "hd-task-host");
    ui.empty = buildEmpty();
    ui.thread.append(ui.earlier.root, ui.taskHost, ui.empty);
    ui.scroll.append(ui.thread);

    const composer = el("footer", "hd-composer");
    ui.jump = button("hd-jump");
    ui.jump.setAttribute("aria-label", "Jump to latest");
    ui.jump.append(glyph("arrowDown", 15));
    ui.jump.hidden = true;
    ui.notice = el("div", "hd-notice");
    ui.notice.setAttribute("role", "status");
    ui.notice.hidden = true;
    ui.form = el("form", "hd-input");
    ui.input = el("textarea");
    ui.input.rows = 1;
    ui.input.placeholder = "Ask Half Dome to do something…";
    ui.input.setAttribute("aria-label", "Ask Half Dome to do something");
    ui.send = el("button", "hd-send");
    ui.send.type = "submit";
    ui.send.setAttribute("aria-label", "Send");
    ui.send.append(glyph("arrowUp", 16));
    ui.stop = button("hd-stop");
    ui.stop.append(glyph("stopSquare", 11, true));
    ui.stopLabel = el("span", null, "Stop");
    ui.stop.append(ui.stopLabel);
    ui.stop.hidden = true;
    ui.form.append(ui.input, ui.send, ui.stop);
    composer.append(ui.jump, ui.notice, ui.form);

    if (location.protocol === "ardia-plugin:") root.classList.add("is-sidecar");
    root.append(header, ui.banner, ui.scroll, composer);
    document.body.append(root);
    ui.root = root;

    ui.form.addEventListener("submit", (event) => {
      event.preventDefault();
      submitTask();
    });
    ui.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submitTask();
      }
    });
    ui.input.addEventListener("input", () => {
      autosize();
      renderComposer();
    });
    ui.stop.addEventListener("click", stopTask);
    ui.jump.addEventListener("click", () => {
      stick = true;
      ui.scroll.scrollTo({ top: ui.scroll.scrollHeight, behavior: "smooth" });
      updateScrollUi();
    });
    ui.scroll.addEventListener("scroll", () => {
      const scroll = ui.scroll;
      stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 32;
      updateScrollUi();
    }, { passive: true });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (stick) ui.scroll.scrollTop = ui.scroll.scrollHeight;
        updateScrollUi();
      }).observe(ui.thread);
    }
    render();
    connect();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") return;
      if (!state.connected) {
        retryMs = 1000;
        connect();
      }
      queueRender();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
})();
