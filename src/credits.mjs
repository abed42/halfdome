import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const CREDITS_PER_PACK = 100;
const DEFAULT_FREE_TASKS = 3;
const REQUEST_TIMEOUT = 15000;
const SETTLE_ATTEMPTS = 4;
const SETTLE_DELAY = 1500;
const USER_AGENT = "agent-credits/0.1";
const TEST_API = "https://test-api.creem.io";
const LIVE_API = "https://api.creem.io";
const RETURN_PARAMS = ["request_id", "checkout_id", "order_id", "customer_id", "subscription_id", "product_id"];

class CreemError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "CreemError";
    this.status = status;
  }
}

function stateFile() {
  return process.env.HALFDOME_CREDITS_FILE || join(homedir(), ".halfdome", "credits.json");
}

function freeAllowance() {
  const raw = process.env.HALFDOME_FREE_TASKS?.trim();
  const allowance = raw ? Number(raw) : NaN;
  return Number.isInteger(allowance) && allowance >= 0 ? allowance : DEFAULT_FREE_TASKS;
}

function count(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function freshState() {
  return { freeUsed: 0, purchased: 0, redeemedCheckouts: [] };
}

function readState() {
  const file = stateFile();
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return freshState();
    throw error;
  }
  let saved;
  try {
    saved = JSON.parse(text);
  } catch {
    renameSync(file, `${file}.unreadable-${Date.now()}`);
    return freshState();
  }
  return {
    freeUsed: count(saved?.freeUsed),
    purchased: count(saved?.purchased),
    redeemedCheckouts: Array.isArray(saved?.redeemedCheckouts) ? saved.redeemedCheckouts.filter((id) => typeof id === "string") : [],
  };
}

function writeState(state) {
  const file = stateFile();
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

export function creditsStatus() {
  const state = readState();
  const freeLeft = Math.max(0, freeAllowance() - state.freeUsed);
  return { freeLeft, purchased: state.purchased, total: freeLeft + state.purchased };
}

export function consumeCredit() {
  const state = readState();
  if (state.freeUsed < freeAllowance()) state.freeUsed += 1;
  else if (state.purchased > 0) state.purchased -= 1;
  else return false;
  writeState(state);
  return true;
}

function creemSettings() {
  const apiKey = process.env.CREEM_API_KEY?.trim() || null;
  const productId = process.env.CREEM_PRODUCT_ID?.trim() || null;
  const base = process.env.CREEM_API_BASE?.trim() || (apiKey && !apiKey.startsWith("creem_test_") ? LIVE_API : TEST_API);
  return { apiKey, productId, base: base.replace(/\/+$/, "") };
}

async function creem(path, { method = "GET", body } = {}) {
  const { apiKey, base } = creemSettings();
  const headers = { "x-api-key": apiKey, "User-Agent": USER_AGENT, Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = [data?.message].flat().filter(Boolean).join("; ") || data?.error || "";
    throw new CreemError(`CREEM ${method} ${path.split("?")[0]} answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`, response.status);
  }
  return data;
}

function creemAcceptedReturnUrl(returnUrl) {
  const url = new URL(returnUrl);
  if (/^127(?:\.\d{1,3}){3}$/.test(url.hostname) || url.hostname === "[::1]") url.hostname = "localhost";
  return url.href;
}

export async function createCreditsCheckout({ returnUrl, requestId } = {}) {
  const { apiKey, productId } = creemSettings();
  if (!apiKey || !productId) throw new Error("CREEM is not configured: set CREEM_API_KEY and CREEM_PRODUCT_ID");
  const successUrl = creemAcceptedReturnUrl(returnUrl);
  const request = requestId ? String(requestId) : `credits-${randomUUID()}`;
  const checkout = await creem("/v1/checkouts", {
    method: "POST",
    body: { product_id: productId, request_id: request, success_url: successUrl, metadata: { purpose: "agent-credits", credits: CREDITS_PER_PACK } },
  });
  if (!checkout?.checkout_url) throw new Error("CREEM created no checkout_url");
  return { checkoutUrl: checkout.checkout_url, checkoutId: checkout.id, requestId: request, returnUrl: successUrl };
}

function returnPairs(query) {
  if (query instanceof URLSearchParams) return [...query];
  if (query instanceof URL) return [...query.searchParams];
  if (typeof query === "string") {
    const text = query.split("#")[0];
    return [...new URLSearchParams(text.includes("?") ? text.slice(text.indexOf("?") + 1) : text)];
  }
  if (query && typeof query === "object") {
    return Object.entries(query).flatMap(([key, value]) => (value == null ? [] : [value].flat().map((item) => [key, String(item)])));
  }
  return [];
}

function signedString(pairs, apiKey) {
  return [...pairs.filter(([, value]) => value !== "" && value !== "null").map(([key, value]) => `${key}=${value}`), `salt=${apiKey}`].join("|");
}

function returnSignature(pairs, apiKey) {
  const signature = pairs.find(([key]) => key === "signature")?.[1];
  if (!signature) return "missing";
  const unsigned = pairs.filter(([key]) => key !== "signature");
  const creemOnly = unsigned.filter(([key]) => RETURN_PARAMS.includes(key));
  const documentedOrder = RETURN_PARAMS.flatMap((name) => creemOnly.filter(([key]) => key === name));
  const given = Buffer.from(signature.trim().toLowerCase());
  const matches = [unsigned, creemOnly, documentedOrder].some((candidate) => {
    const expected = Buffer.from(createHash("sha256").update(signedString(candidate, apiKey)).digest("hex"));
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
  return matches ? "valid" : "invalid";
}

function productIdOf(checkout) {
  return typeof checkout?.product === "string" ? checkout.product : (checkout?.product?.id ?? null);
}

async function settledCheckout(checkoutId, attempts) {
  for (let attempt = 1; ; attempt += 1) {
    const checkout = await creem(`/v1/checkouts?checkout_id=${encodeURIComponent(checkoutId)}`);
    const unsettled = checkout?.status === "pending" || checkout?.status === "processing";
    if (!unsettled || attempt >= attempts) return checkout;
    await sleep(SETTLE_DELAY);
  }
}

export async function confirmCreditsPurchase(query) {
  const refuse = (reason) => ({ ok: false, added: 0, reason });
  const pairs = returnPairs(query);
  const param = (name) => pairs.find(([key]) => key === name)?.[1] || null;
  const checkoutId = param("checkout_id");
  if (!checkoutId) return refuse("missing checkout_id");
  if (readState().redeemedCheckouts.includes(checkoutId)) return { ok: true, added: 0, reason: "already redeemed" };
  const { apiKey, productId } = creemSettings();
  if (!apiKey || !productId) return refuse("CREEM is not configured");
  const signature = returnSignature(pairs, apiKey);
  if (signature === "invalid") return refuse("return signature does not match");
  if (param("product_id") && param("product_id") !== productId) return refuse("checkout is for another product");
  let checkout;
  try {
    checkout = await settledCheckout(checkoutId, signature === "valid" ? SETTLE_ATTEMPTS : 1);
  } catch (error) {
    if (!(error instanceof CreemError)) return refuse(`could not reach CREEM (${error.name})`);
    if (error.status === 404 || error.status === 400) return refuse("CREEM has no such checkout");
    return refuse(`CREEM answered HTTP ${error.status}`);
  }
  if (checkout?.id !== checkoutId) return refuse("CREEM returned a different checkout");
  if (productIdOf(checkout) !== productId) return refuse("checkout is for another product");
  if (checkout.status !== "completed") return refuse(`checkout is ${checkout.status ?? "in an unknown state"}`);
  if (checkout.order?.status && checkout.order.status !== "paid") return refuse(`order is ${checkout.order.status}`);
  if (param("request_id") && checkout.request_id && param("request_id") !== checkout.request_id) return refuse("request_id does not match the checkout");
  const state = readState();
  if (state.redeemedCheckouts.includes(checkoutId)) return { ok: true, added: 0, reason: "already redeemed" };
  state.purchased += CREDITS_PER_PACK;
  state.redeemedCheckouts.push(checkoutId);
  writeState(state);
  return { ok: true, added: CREDITS_PER_PACK, reason: signature === "valid" ? "verified by CREEM return signature and checkout status" : "verified by CREEM checkout status" };
}
