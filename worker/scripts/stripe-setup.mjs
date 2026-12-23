#!/usr/bin/env node
// Sets up Keysmash Plus at Stripe, in the mode of the key it is given (test or live). Run again any time: it finds
// what it made before by metadata product = "keysmash-plus" and makes only what is missing.
//
//   node scripts/stripe-setup.mjs --key-file <file with the secret key> --out <env file to write> [--api https://keysmash.no]
//
// It makes: the product "Keysmash Plus", the price (49 NOK once, tax included, lookup key keysmash_plus_lifetime), a
// tax rate (25 % VAT, included; its id is noted on the price) and
// the webhook endpoint of the Worker (<api>/stripe/webhook). It writes STRIPE_WEBHOOK_SECRET to --out (mode 600) and
// prints no secret. The Stripe account has other products: nothing that is not marked as ours is touched.
import fs from "node:fs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith("--") ? [...a, [x.slice(2), all[i + 1]]] : a), []));
if (!args["key-file"] || !args.out) {
  console.error("usage: stripe-setup.mjs --key-file FILE --out FILE [--api URL]");
  process.exit(2);
}
const KEY = fs.readFileSync(args["key-file"], "utf8").trim();
const API = (args.api ?? "https://keysmash.no").replace(/\/+$/, "");
const PRODUCT = "keysmash-plus";
const LOOKUP = "keysmash_plus_lifetime";
const AMOUNT = 4900;
const EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "charge.refunded"];

async function stripe(method, path, form) {
  const body = new URLSearchParams();
  for (const [k, v] of form ?? []) body.append(k, v);
  const get = method === "GET";
  const res = await fetch(`https://api.stripe.com/v1${path}${get && form ? `?${body}` : ""}`, {
    method,
    headers: { authorization: `Bearer ${KEY}`, ...(get ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    body: get ? undefined : body.toString(),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data.error?.message ?? ""}`);
  return data;
}

async function all(path) {
  const out = [];
  let after;
  for (;;) {
    const page = await stripe("GET", path, [["limit", "100"], ...(after ? [["starting_after", after]] : [])]);
    out.push(...page.data);
    if (!page.has_more) return out;
    after = page.data.at(-1).id;
  }
}

const readOut = () => {
  try {
    return Object.fromEntries(fs.readFileSync(args.out, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  } catch {
    return {};
  }
};
const saved = readOut();
const mode = KEY.startsWith("sk_live_") || KEY.startsWith("rk_live_") ? "live" : "test";
console.log(`Stripe ${mode} mode; webhook ${API}/stripe/webhook`);

// The product
let product = (await all("/products")).find((p) => p.metadata?.product === PRODUCT && p.active);
if (!product) {
  product = await stripe("POST", "/products", [
    ["name", "Keysmash Plus"],
    ["description", "Keysmash Plus on keysmash.no: history and statistics across your devices, practice built from your weak keys, your own texts and code, and a streak for the daily challenge. One payment, yours for good."],
    ["metadata[product]", PRODUCT],
    // What the bank statement says: the Stripe account has other products too.
    ["statement_descriptor", "KEYSMASH.NO"],
  ]);
  console.log(`product: made ${product.id}`);
} else console.log(`product: have ${product.id}`);

// The price: paid once
const prices = (await stripe("GET", "/prices", [["lookup_keys[]", LOOKUP], ["active", "true"]])).data;
let price = prices.find((p) => p.product === product.id && p.unit_amount === AMOUNT && p.currency === "nok" && p.type === "one_time" && p.tax_behavior === "inclusive");
if (!price) {
  price = await stripe("POST", "/prices", [
    ["product", product.id],
    ["currency", "nok"],
    ["unit_amount", String(AMOUNT)],
    // 49 kr is what the customer pays: the tax is inside it.
    ["tax_behavior", "inclusive"],
    ["lookup_key", LOOKUP],
    // The lookup key moves to this price from an older one of ours, if there is one.
    ["transfer_lookup_key", "true"],
    ["nickname", "Keysmash Plus, lifetime"],
    ["metadata[product]", PRODUCT],
  ]);
  console.log(`price: made ${price.id}`);
} else console.log(`price: have ${price.id}`);

// The tax rate: 25 % Norwegian VAT, inside the price, so the receipt shows it. The Worker finds it through the
// price's metadata, so nothing has to be configured there.
let tax = (await all("/tax_rates")).find((t) => t.active && t.inclusive && t.percentage === 25 && t.metadata?.product === PRODUCT);
if (!tax) {
  tax = await stripe("POST", "/tax_rates", [["display_name", "MVA"], ["description", "Norwegian VAT 25 %"], ["percentage", "25"], ["inclusive", "true"], ["country", "NO"], ["metadata[product]", PRODUCT]]);
  console.log(`tax rate: made ${tax.id}`);
} else console.log(`tax rate: have ${tax.id}`);
if (price.metadata?.tax_rate !== tax.id) {
  await stripe("POST", `/prices/${price.id}`, [["metadata[tax_rate]", tax.id]]);
  console.log("price: tax rate noted on it");
}

// The webhook endpoint. Its secret is shown only when it is made, so one whose secret we do not have is made anew.
const url = `${API}/stripe/webhook`;
const hooks = (await all("/webhook_endpoints")).filter((h) => h.url === url);
let secret = saved.STRIPE_WEBHOOK_SECRET;
if (hooks.length !== 1 || !secret) {
  for (const h of hooks) await stripe("DELETE", `/webhook_endpoints/${h.id}`);
  const made = await stripe("POST", "/webhook_endpoints", [["url", url], ["description", "keysmash.no: Keysmash Plus"], ["metadata[product]", PRODUCT], ...EVENTS.map((e) => ["enabled_events[]", e])]);
  secret = made.secret;
  console.log(`webhook: made ${made.id}`);
} else {
  const have = [...hooks[0].enabled_events].sort().join();
  if (have !== [...EVENTS].sort().join()) {
    await stripe("POST", `/webhook_endpoints/${hooks[0].id}`, EVENTS.map((e) => ["enabled_events[]", e]));
    console.log(`webhook: have ${hooks[0].id} (events updated)`);
  } else console.log(`webhook: have ${hooks[0].id}`);
}

fs.writeFileSync(args.out, `STRIPE_WEBHOOK_SECRET=${secret}\n`, { mode: 0o600 });
fs.chmodSync(args.out, 0o600);
console.log(`wrote ${args.out} (STRIPE_WEBHOOK_SECRET)`);
