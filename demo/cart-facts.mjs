const PRODUCT = /skroutz\.gr\/s\/\d+\//;
const PRICE = /(€\s?\d{1,4}(?:[.,]\d{2})?|\d{1,4}(?:[.,]\d{2})?\s?€)/;

export function cartFacts(take) {
  const visits = take.urls ?? [];
  const cartAt = visits.find((u) => /skroutz\.gr\/cart/.test(u.url))?.at ?? Infinity;
  const product = [...visits].reverse().find((u) => PRODUCT.test(u.url) && u.at <= cartAt && u.title && !/^skroutz\.gr\//.test(u.title));
  const listing = product ? product.title.replace(/\s*\|\s*Skroutz\.gr$/, "") : null;
  const results = [...(take.tools ?? [])].reverse().map((t) => t.result ?? "");
  const sellerText = results.find((r) => /Αποστολή από\s+\S/.test(r));
  const answer = String(take.answer ?? "");
  const seller = sellerText ? /Αποστολή από\s+([^\n"|›<]+)/.exec(sellerText.replace(/\\n/g, "\n"))?.[1]?.replace(/[\uE000-\uF8FF\u200B-\u200D]/g, "").trim() : null;
  const soldBy = /sold by ([A-Z][\w.&' -]*?)(?=\s+(?:on|for|at)\b|[,.])/.exec(answer)?.[1] ?? /\bat ([A-Z][\w.&'-]*(?: [A-Z][\w.&'-]*)*) for\b/.exec(answer)?.[1] ?? null;
  const rawPrice = PRICE.exec(answer)?.[1] ?? null;
  const amount = rawPrice ? Number(rawPrice.replace(/[€\s]/g, "").replace(",", ".")) : null;
  const price = amount ? `€${amount.toFixed(2)}` : null;
  const size42 = /\b42\b/.test(answer);
  const white = listing ? /Λευκ|White/i.test(listing) : /white|λευκ/i.test(answer);
  const otherColour = listing ? /Μαύρ|Black|\//i.test(listing) : /black|μαύρ/i.test(answer);
  const allWhite = white && !otherColour;
  const flags = [];
  if (!allWhite) flags.push("not an all-white pair");
  if (!size42) flags.push("answer doesn't confirm size 42");
  if (!listing) flags.push("no product page seen");
  return { listing, shop: seller ?? soldBy ?? null, shopSource: seller ? "cart page" : soldBy ? "agent's answer" : null, price, size42, allWhite, flags };
}

export function shortListing(facts) {
  if (!facts.listing) return "unknown listing";
  return facts.listing.replace(/Λευκά/g, "White").replace(/Μαύρα/g, "Black").replace(/Ανδρικά\s+/, "").replace(/Sneakers\s+/, "").replace(/\s+/g, " ").trim();
}
