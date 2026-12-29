// Checks on a real Stripe sandbox that seats are billed as docs/plans-and-billing.md says, using the app's own code
// (src/lib/stripe.ts) and a Stripe test clock, which plays the renewals in a few minutes. Needs Node 22.15 or newer.
//   node --env-file=.env.local scripts/stripe-setup.mjs     (once, makes the prices)
//   node --env-file=.env.local scripts/stripe-check.mjs
// Never runs with a live key. Touches no database. Deletes the test clock, and with it the customers it makes.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!/^(sk|rk)_test_/.test(key)) {
  console.error("STRIPE_SECRET_KEY must be a sandbox key (sk_test_… or rk_test_…). Nothing was sent to Stripe.");
  process.exit(1);
}

// The app's modules are TypeScript, imported without endings and from "@/"
const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
registerHooks({
  resolve(name, context, next) {
    const base = name.startsWith("@/")
      ? path.join(src, name.slice(2))
      : name.startsWith(".") && context.parentURL?.startsWith("file:")
        ? path.join(path.dirname(fileURLToPath(context.parentURL)), name)
        : null;
    return base && existsSync(`${base}.ts`) ? { url: pathToFileURL(`${base}.ts`).href, shortCircuit: true, format: "module-typescript" } : next(name, context);
  },
});
const { proPrice, scheduleSwitch, setSeats, PRICE_KEYS } = await import("../src/lib/stripe.ts");

const stripe = new Stripe(key);
let failed = 0;
const ok = (what, good, saw) => {
  if (!good) failed++;
  console.log(`${good ? "ok  " : "FAIL"} ${what}${good ? "" : ` (saw ${JSON.stringify(saw)})`}`);
};
const DAY = 86400;
const start = Math.floor(Date.now() / 1000);
const newClock = () => stripe.testHelpers.testClocks.create({ frozen_time: start, name: "Workchime seat check" });
const clock = await newClock();
const yearClock = await newClock(); // apart, since a clock can't pass a year while something on it renews monthly

async function advance(to, clock_ = clock) {
  await stripe.testHelpers.testClocks.advance(clock_.id, { frozen_time: to });
  for (const until = Date.now() + 180_000; Date.now() < until; ) {
    await new Promise((r) => setTimeout(r, 2000));
    const { status } = await stripe.testHelpers.testClocks.retrieve(clock_.id);
    if (status === "ready") return;
    if (status === "internal_failure") break;
  }
  throw new Error("the test clock didn't get there");
}
const invoices = async (customer) => (await stripe.invoices.list({ customer, limit: 20, expand: ["data.lines"] })).data;
const count = async (customer) => (await invoices(customer)).length;
const periodEnd = async (id) => (await stripe.subscriptions.retrieve(id)).items.data[0].current_period_end;

async function subscribe(price, quantity, n, clock_ = clock) {
  const customer = await stripe.customers.create({
    name: `Seat check ${n}`,
    test_clock: clock_.id,
    payment_method: "pm_card_visa",
    invoice_settings: { default_payment_method: "pm_card_visa" },
  });
  // As api/billing/checkout makes it
  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: price.id, quantity }],
    metadata: { company_id: `check-${n}`, price_key: PRICE_KEYS.month },
    billing_mode: { type: "flexible" },
  });
  return { customer: customer.id, id: sub.id };
}
// As api/billing/interval does it
async function switchTo(id, interval) {
  await scheduleSwitch(stripe, await stripe.subscriptions.update(id, { metadata: { next_interval: interval } }), interval);
}
async function setCard(customer, card) {
  const pm = await stripe.paymentMethods.attach(card, { customer });
  await stripe.customers.update(customer, { invoice_settings: { default_payment_method: pm.id } });
}

try {
  const month = await proPrice(stripe, "month");
  if (!month || !(await proPrice(stripe, "year"))) throw new Error("no prices: run scripts/stripe-setup.mjs first");
  const a = await subscribe(month, 3, "seats");
  const b = await subscribe(month, 2, "failed payment");
  let list = await invoices(a.customer);
  ok("3 seats are charged at the start: $15", list.length === 1 && list[0].amount_paid === 1500, list.map((i) => i.amount_paid));
  await setCard(b.customer, "pm_card_chargeCustomerFail");

  await advance(start + 10 * DAY);
  await setSeats(stripe, a.id, 5, 5);
  await setSeats(stripe, a.id, 5, 5); // a retry
  ok("2 people join: nothing is charged now", (await count(a.customer)) === 1, await count(a.customer));
  await setSeats(stripe, a.id, 5, 4);
  ok("1 person leaves: no invoice and no credit now", (await count(a.customer)) === 1, await count(a.customer));

  const renewal = await periodEnd(a.id);
  const part = Math.round((1000 * (renewal - start - 10 * DAY)) / (renewal - start));
  await advance(renewal + 3 * 3600);
  list = await invoices(a.customer);
  ok(
    `renewal: 4 seats ($20) plus the part of the period for the 2 who joined ($${(part / 100).toFixed(2)})`,
    list.length === 2 && Math.abs(list[0].total - 2000 - part) <= 5,
    { total: list[0].total, lines: list[0].lines.data.map((l) => l.amount) },
  );
  ok("the renewal is paid", list[0].status === "paid", list[0].status);

  let sb = await stripe.subscriptions.retrieve(b.id);
  ok("a failed renewal is past due, not cancelled", sb.status === "past_due", sb.status);
  await setCard(b.customer, "pm_card_visa");
  await stripe.invoices.pay((await invoices(b.customer))[0].id);
  sb = await stripe.subscriptions.retrieve(b.id);
  ok("paying it makes the subscription active again", sb.status === "active", sb.status);

  const now = renewal + 3 * 3600;
  const next = await periodEnd(a.id);
  await switchTo(a.id, "year");
  ok("switch to yearly: nothing is charged now", (await count(a.customer)) === 2, await count(a.customer));
  await setSeats(stripe, a.id, 5, 5); // someone joins while the switch is waiting
  const extra = Math.round((500 * (next - now)) / (next - renewal));
  await advance(next + 3 * 3600);
  list = await invoices(a.customer);
  ok(`next renewal: 5 seats for a year ($250) plus the 1 who joined ($${(extra / 100).toFixed(2)})`, list.length === 3 && Math.abs(list[0].total - 25000 - extra) <= 5 && list[0].status === "paid", list.map((i) => [i.total, i.status]));
  ok("the paid year starts at that renewal", Math.abs((await periodEnd(a.id)) - next - 365.5 * DAY) < 2 * DAY, new Date((await periodEnd(a.id)) * 1000));

  const y = await subscribe(await proPrice(stripe, "year"), 2, "yearly", yearClock);
  await switchTo(y.id, "month");
  const yearEnd = await periodEnd(y.id);
  // A clock moves two months at a time at most when something on it can renew monthly
  for (let t = start + 55 * DAY; t < yearEnd; t += 55 * DAY) await advance(t, yearClock);
  await advance(yearEnd + 3 * 3600, yearClock);
  list = await invoices(y.customer);
  ok("yearly to monthly: $100 for the year, then $10 a month", list.length === 2 && list[1].total === 10000 && list[0].total === 1000 && list[0].status === "paid", list.map((i) => [i.total, i.status]));
  await advance((await periodEnd(y.id)) + 3 * 3600, yearClock);
  list = await invoices(y.customer);
  ok("and it goes on monthly after that", list.length === 3 && list[0].total === 1000, list.map((i) => i.total));
} catch (e) {
  failed++;
  console.error("stopped:", e.message);
} finally {
  await Promise.all([clock, yearClock].map((k) => stripe.testHelpers.testClocks.del(k.id)));
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
