export async function connectFlat(webSocketDebuggerUrl) {
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`DevTools connection to ${webSocketDebuggerUrl} failed`));
  });
  let seq = 0;
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (message) => {
    const msg = JSON.parse(message.data);
    if (msg.id && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`${waiter.method}: ${msg.error.message}`));
      else waiter.resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId);
    }
  };
  ws.onclose = () => {
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error("DevTools connection closed"));
    pending.clear();
  };
  return {
    send(method, params = {}, sessionId, timeout = 15000) {
      if (closed) return Promise.reject(new Error(`DevTools connection closed (${method})`));
      const id = ++seq;
      const reply = new Promise((resolve, reject) => pending.set(id, { resolve, reject, method }));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`${method}: timeout`)), timeout).unref?.());
      return Promise.race([reply, timer]);
    },
    on(method, fn) {
      listeners.set(method, [...(listeners.get(method) ?? []), fn]);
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

export async function browserSocket(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  return connectFlat(webSocketDebuggerUrl);
}
