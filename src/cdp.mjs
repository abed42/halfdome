import { createServer } from "node:net";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export async function browserInfo(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
}

export async function listTargets(port) {
  return (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
}

export async function connect(webSocketDebuggerUrl, name = webSocketDebuggerUrl) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`DevTools connection to ${name} failed`));
  });
  let seq = 0;
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (message) => {
    const msg = JSON.parse(message.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params);
    }
  };
  ws.onclose = () => {
    closed = true;
    for (const [, resolve] of pending) resolve({ error: "the target closed before replying" });
    pending.clear();
  };
  const send = async (method, params = {}, { timeout = 10000 } = {}) => {
    if (closed) throw new Error(`DevTools: ${name} closed (${method})`);
    const id = ++seq;
    const reply = new Promise((resolve) => pending.set(id, resolve));
    ws.send(JSON.stringify({ id, method, params }));
    const msg = await Promise.race([reply, sleep(timeout).then(() => ({ error: "timeout" }))]);
    pending.delete(id);
    if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
    return msg.result;
  };
  return {
    send,
    async eval(expression, { awaitPromise = true, timeout } = {}) {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, { timeout });
      if (result.exceptionDetails) throw new Error(`page: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
      return result.result?.value;
    },
    on(event, fn) {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      return () => listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn));
    },
    get closed() {
      return closed;
    },
    close() {
      try {
        ws.close();
      } catch {}
    },
  };
}

export async function connectBrowser(port) {
  const { webSocketDebuggerUrl } = await browserInfo(port);
  return connect(webSocketDebuggerUrl, "browser");
}
