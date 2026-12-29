// Creates what billing needs in the Stripe account that STRIPE_SECRET_KEY belongs to. Safe to run again.
//   node --env-file=.env.local scripts/stripe-setup.mjs
//   node --env-file=.env.local scripts/stripe-setup.mjs https://app.workchime.app   (also creates the webhook)
// Live keys need --live as well. The webhook's signing secret is shown once: set it as STRIPE_WEBHOOK_SECRET.
import Stripe from "stripe";

// Keep the same as PRO_PRICE and PRO_PRICE_YEARLY in src/lib/plans.ts (checkout refuses to run if they differ)
const PRICES = [
  { lookup_key: "workchime_pro_monthly", unit_amount: 500, interval: "month" },
  { lookup_key: "workchime_pro_yearly", unit_amount: 5000, interval: "year" },
];
// What app/api/billing/webhook handles
const EVENTS = [
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed", "invoice.payment_action_required", "checkout.session.completed",
];
const PRODUCT = "workchime_pro";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
const live = !key.includes("_test_");
if (live && !process.argv.includes("--live")) throw new Error("This is a live key. Add --live if you mean it.");
const origin = process.argv.slice(2).find((a) => a.startsWith("https://"));
const stripe = new Stripe(key);

const found = await stripe.products.retrieve(PRODUCT).catch((e) => {
  if (e.code === "resource_missing") return null;
  throw e;
});
if (!found) await stripe.products.create({ id: PRODUCT, name: "Workchime Pro", description: "Workchime Pro, billed per member", unit_label: "member" });
console.log(`product ${PRODUCT}: ${found ? "exists" : "created"}`);

for (const p of PRICES) {
  const { data } = await stripe.prices.list({ lookup_keys: [p.lookup_key], active: true, limit: 1 });
  let price = data[0];
  const same = price?.unit_amount === p.unit_amount && price.currency === "usd" && price.recurring?.interval === p.interval;
  if (!same) {
    price = await stripe.prices.create({
      product: PRODUCT, currency: "usd", unit_amount: p.unit_amount, recurring: { interval: p.interval },
      lookup_key: p.lookup_key, transfer_lookup_key: true,
    });
  }
  console.log(`price ${p.lookup_key} $${p.unit_amount / 100}/${p.interval}: ${same ? "exists" : "created"}`);
}

// Its own configuration, so the account default (which other products may use) is left alone
const portal = {
  metadata: { app: "workchime" },
  features: {
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
    customer_update: { enabled: true, allowed_updates: ["name", "email", "address", "tax_id"] },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    // Off: Stripe would switch at once and give credits. Monthly/yearly is changed in the app, from the next renewal.
    subscription_update: { enabled: false },
  },
};
const configs = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
const mine = configs.data.find((c) => c.metadata?.app === "workchime");
if (mine) await stripe.billingPortal.configurations.update(mine.id, portal);
else await stripe.billingPortal.configurations.create(portal);
console.log("billing portal: ready");

if (origin) {
  const url = `${origin.replace(/\/+$/, "")}/api/billing/webhook`;
  const { data } = await stripe.webhookEndpoints.list({ limit: 100 });
  const hook = data.find((w) => w.url === url);
  if (hook) {
    await stripe.webhookEndpoints.update(hook.id, { enabled_events: EVENTS });
    console.log(`webhook ${url}: exists, events updated`);
  } else {
    const w = await stripe.webhookEndpoints.create({ url, enabled_events: EVENTS, description: "Workchime billing" });
    console.log(`webhook ${url}: created\nSTRIPE_WEBHOOK_SECRET=${w.secret}`);
  }
}
console.log(`done (${live ? "LIVE" : "test"} mode)`);
