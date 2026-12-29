// Local testing only: Stripe can't reach localhost, so this passes new sandbox events to the app's webhook.
//   node --env-file=.env.local scripts/stripe-forward.mjs            (leave it running while you test; Ctrl+C stops it)
import Stripe from "stripe";

const { STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret } = process.env;
if (!key?.includes("_test_")) throw new Error("STRIPE_SECRET_KEY must be a sandbox (test) key");
if (!secret) throw new Error("STRIPE_WEBHOOK_SECRET is not set");
const target = process.argv[2] ?? "http://localhost:3000/api/billing/webhook";
const types = [
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed", "invoice.payment_action_required", "checkout.session.completed",
];
const stripe = new Stripe(key);
const since = Math.floor(Date.now() / 1000) - 60;
const done = new Set();

console.log(`forwarding sandbox events to ${target}`);
for (;;) {
  try {
    const { data } = await stripe.events.list({ types, created: { gte: since }, limit: 100 });
    for (const event of data.reverse()) {
      if (done.has(event.id)) continue;
      const payload = JSON.stringify(event);
      const res = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Stripe-Signature": stripe.webhooks.generateTestHeaderString({ payload, secret }) },
        body: payload,
      });
      console.log(event.type, res.status, res.ok ? "" : `${(await res.text()).slice(0, 200)} (will retry)`);
      if (res.ok) done.add(event.id);
    }
  } catch (e) {
    console.log("retrying:", e.message);
  }
  await new Promise((r) => setTimeout(r, 3000));
}
