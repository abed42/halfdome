import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { confirmCreditsPurchase, createCreditsCheckout, creditsStatus } from "../src/credits.mjs";

const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const RETURN_URL = "http://127.0.0.1:47321/credits/return";
let failures = 0;

function check(name, passed, detail) {
  if (!passed) failures += 1;
  console.log(`${passed ? "ok  " : "FAIL"} ${name}: ${detail}`);
}

function signedReturnUrl(params) {
  const query = new URLSearchParams(params);
  const data = [...query].filter(([, value]) => value !== "").map(([key, value]) => `${key}=${value}`).concat(`salt=${process.env.CREEM_API_KEY}`).join("|");
  query.append("signature", createHash("sha256").update(data).digest("hex"));
  return `${RETURN_URL}?${query}`;
}

const madeUp = `ch_${randomBytes(11).toString("base64url")}`;
const productId = process.env.CREEM_PRODUCT_ID;

const before = creditsStatus();
console.log("creditsStatus", JSON.stringify(before));

const checkout = await createCreditsCheckout({ returnUrl: RETURN_URL });
const checkoutHost = new URL(checkout.checkoutUrl).host;
check("checkout created", Boolean(checkout.checkoutUrl && checkout.checkoutId), `checkout URL created on host ${checkoutHost}`);
check("return URL CREEM accepts", checkout.returnUrl === "http://localhost:47321/credits/return", `success_url sent to CREEM: ${checkout.returnUrl}`);

const unsigned = await confirmCreditsPurchase({ checkout_id: madeUp });
check("made-up checkout_id refused", unsigned.ok === false && unsigned.added === 0, unsigned.reason);

const forged = await confirmCreditsPurchase(`${RETURN_URL}?checkout_id=${madeUp}&order_id=ord_x&customer_id=cust_x&product_id=${productId}&signature=${"0".repeat(64)}`);
check("forged signature refused", forged.ok === false && forged.reason === "return signature does not match", forged.reason);

const signedMadeUp = await confirmCreditsPurchase(signedReturnUrl({ checkout_id: madeUp, order_id: "ord_x", customer_id: "cust_x", product_id: productId, request_id: "bench" }));
check("made-up checkout_id with a valid-recipe signature refused by the CREEM API", signedMadeUp.ok === false && signedMadeUp.reason === "CREEM has no such checkout", signedMadeUp.reason);

const unpaid = await confirmCreditsPurchase(new URLSearchParams({ checkout_id: checkout.checkoutId }));
check("real but unpaid checkout refused", unpaid.ok === false && unpaid.reason === "checkout is pending", unpaid.reason);

const signedUnpaid = await confirmCreditsPurchase(signedReturnUrl({ checkout_id: checkout.checkoutId, product_id: productId, request_id: checkout.requestId }));
check("real but unpaid checkout with a valid-recipe signature refused", signedUnpaid.ok === false && signedUnpaid.reason === "checkout is pending", signedUnpaid.reason);

const after = creditsStatus();
check("refusals left credits unchanged", JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));

console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exitCode = failures ? 1 : 0;
