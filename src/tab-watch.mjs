import { connect } from "./cdp.mjs";

const STEP_TIMEOUT = 5000;
const LONGEST_BACKOFF = 30000;

function within(promise, ms, onLate = () => {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      promise.then(onLate, () => {});
      reject(new Error(`timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function findTarget(port, targetId) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(STEP_TIMEOUT) });
  return (await response.json()).find((t) => t.id === targetId) ?? null;
}

export async function captureThumbnail(cdp, { width = 480, quality = 60 } = {}) {
  const metrics = await cdp.send("Page.getLayoutMetrics", {}, { timeout: STEP_TIMEOUT });
  const view = metrics.cssVisualViewport ?? metrics.visualViewport;
  if (!(view?.clientWidth > 0 && view?.clientHeight > 0)) return null;
  const devicePixelsPerCss = metrics.cssVisualViewport && metrics.visualViewport?.clientWidth > 0 ? metrics.visualViewport.clientWidth / metrics.cssVisualViewport.clientWidth : 1;
  const scale = Math.min(1, width / (view.clientWidth * devicePixelsPerCss));
  const clip = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale };
  const { data } = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality, clip, captureBeyondViewport: false }, { timeout: STEP_TIMEOUT });
  return Buffer.from(data, "base64");
}

async function snapTarget(port, target, options) {
  const address = target.webSocketDebuggerUrl ?? `ws://127.0.0.1:${port}/devtools/page/${target.id}`;
  const cdp = await within(connect(address, target.url), STEP_TIMEOUT, (late) => late.close());
  try {
    return await captureThumbnail(cdp, options);
  } finally {
    cdp.close();
  }
}

export function watchTab({ port, targetId, everyMs = 3000, width = 480, quality = 60, onInfo = () => {}, onThumb = () => {} }) {
  let looking = null;
  let failures = 0;
  let retryAt = 0;
  const look = async () => {
    const target = await findTarget(port, targetId);
    if (!target) return;
    onInfo({ url: target.url, title: target.title });
    if (Date.now() < retryAt) return;
    try {
      const jpeg = await snapTarget(port, target, { width, quality });
      if (jpeg?.length) onThumb(jpeg);
      failures = 0;
      retryAt = 0;
    } catch {
      failures += 1;
      retryAt = Date.now() + Math.min(LONGEST_BACKOFF, everyMs * 2 ** failures);
    }
  };
  const tick = () => (looking ??= look().catch(() => {}).finally(() => (looking = null)));
  const timer = setInterval(tick, everyMs);
  tick();
  return {
    async stop() {
      clearInterval(timer);
      const lastLook = (looking ?? Promise.resolve()).then(() => {
        retryAt = 0;
        return tick();
      });
      await within(lastLook, 2 * STEP_TIMEOUT).catch(() => {});
    },
  };
}
