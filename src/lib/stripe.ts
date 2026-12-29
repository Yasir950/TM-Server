// Server-only: Stripe billing for Pro, shared by app/api/billing/*. See docs/plans-and-billing.md.
import Stripe from "stripe";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { asCaller } from "@/lib/company-header";
import { appHref } from "@/lib/domains";
import { PRO_PRICE, PRO_PRICE_YEARLY } from "@/lib/plans";

// Set on the prices by scripts/stripe-setup.mjs
export const PRICE_KEYS = { month: "workchime_pro_monthly", year: "workchime_pro_yearly" } as const;
export type Interval = keyof typeof PRICE_KEYS;

export const LIVE = ["active", "trialing", "past_due"];

export type BillingContext = {
  company_id: string;
  company: string;
  state: "free" | "trial" | "active" | "grace" | "downgraded";
  email: string;
  // Paid seats: active members and any guests beyond the included ones
  seats: number;
  customer: string | null;
  subscription: string | null;
  status: string | null;
};

export function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  // A live key on a developer's machine would charge real cards
  if (process.env.NODE_ENV !== "production" && !key.includes("_test_")) {
    console.error("billing: STRIPE_SECRET_KEY is a live key. Use a sandbox key (sk_test_… or rk_test_…) outside production.");
    return null;
  }
  return new Stripe(key);
}

export function serviceDb(): SupabaseClient | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } }) : null;
}

// Absolute even when the app has no domain of its own (local development)
export const appUrl = (req: Request, path: string) => new URL(appHref(path), req.url).toString();

export const fail = (error: string, status: number) => Response.json({ error }, { status });

/** A database function's answer, or a thrown error */
export async function rpc<T>(db: SupabaseClient, fn: string, args?: object): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** The caller's workspace, if they own it; otherwise the response to send back */
export async function billingCaller(req: Request) {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return fail("Sign in first", 401);
  const stripe = getStripe();
  const db = serviceDb();
  if (!stripe || !db) {
    console.error(`billing: ${!stripe ? "STRIPE_SECRET_KEY" : "SUPABASE_SERVICE_ROLE_KEY"} is not set`);
    return fail("Card payments aren't set up yet. Please contact us and we'll help.", 503);
  }
  const caller = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false },
    global: { headers: asCaller(req, token) },
  });
  const { data, error } = await caller.rpc("billing_context");
  if (error) return fail(error.message, 403);
  return { stripe, db, ctx: data as BillingContext };
}

/** The Pro price for an interval. Never one with an amount other than the pricing page's. */
export async function proPrice(stripe: Stripe, interval: Interval) {
  const { data } = await stripe.prices.list({ lookup_keys: [PRICE_KEYS[interval]], active: true, limit: 1 });
  const price = data[0];
  if (!price || price.unit_amount !== (interval === "year" ? PRO_PRICE_YEARLY : PRO_PRICE) * 100 || price.currency !== "usd") {
    console.error("billing: run scripts/stripe-setup.mjs; no matching price for", PRICE_KEYS[interval]);
    return null;
  }
  return price;
}

const idOf = (x: string | { id: string }) => (typeof x === "string" ? x : x.id);
const intervalOf = (sub: Stripe.Subscription) => sub.items.data[0].price.recurring?.interval as Interval | undefined;

/** Other products sold from the same Stripe account are not ours to act on */
const ours = (sub: Stripe.Subscription) =>
  !!sub.metadata.company_id && Object.values(PRICE_KEYS).some((k) => k === sub.items.data[0]?.price.lookup_key || k === sub.metadata.price_key);

// Seats paid for in the current period. Stripe's own quantity can't say: it is lowered as soon as someone leaves, so
// that the next invoice is right, while their seat stays paid until then. Kept on the subscription, in the same update
// as the quantity, with the period it belongs to; after a renewal it is simply the quantity that was billed.
function paidSeats(sub: Stripe.Subscription) {
  const item = sub.items.data[0];
  const q = item.quantity ?? 1;
  return sub.metadata.paid_period === String(item.current_period_start) ? Math.max(q, Number(sub.metadata.paid_seats) || 0) : q;
}

/** Reads the subscription as it is now, so events that arrive late or out of order can't store old data */
export async function syncSubscription(stripe: Stripe, db: SupabaseClient, id: string, known?: Stripe.Subscription) {
  const sub = known ?? (await stripe.subscriptions.retrieve(id, { expand: ["latest_invoice"] }));
  if (!ours(sub)) return;
  const item = sub.items.data[0];
  const invoice = typeof sub.latest_invoice === "string" ? await stripe.invoices.retrieve(sub.latest_invoice) : sub.latest_invoice;
  const failed = sub.status === "past_due" ? invoice?.status_transitions?.finalized_at ?? invoice?.created : null;
  const next = sub.metadata.next_interval;
  await rpc(db, "billing_apply", {
    p_customer: idOf(sub.customer),
    p_company: sub.metadata.company_id,
    p_subscription: sub.id,
    p_status: sub.status,
    p_interval: item.price.recurring?.interval ?? null,
    p_seats: paidSeats(sub),
    p_period_end: new Date(item.current_period_end * 1000).toISOString(),
    // The portal schedules a cancellation with either field, depending on the API version
    p_cancel_at_period_end: sub.cancel_at_period_end || !!sub.cancel_at,
    p_failed_at: failed ? new Date(failed * 1000).toISOString() : null,
    p_next_interval: next && next !== intervalOf(sub) ? next : null,
    p_next_seats: item.quantity ?? null,
  });
}

/**
 * Brings Stripe's seats in line with the workspace. `now` is everyone who has access; `next` leaves out the people who
 * are leaving at the end of the paid period.
 *  - More people than paid for: the extra seats are prorated onto the next invoice, never charged at once.
 *  - Fewer: the quantity goes down without a credit, so the next invoice is smaller and nothing is refunded. A place
 *    left empty in the same period can be taken by someone else at no charge.
 * Works out everything from the subscription as it is, so running it twice, or again after it failed half way, is safe.
 */
export async function setSeats(stripe: Stripe, id: string, now: number, next: number) {
  let sub = await stripe.subscriptions.retrieve(id, { expand: ["latest_invoice"] });
  if (!ours(sub) || !LIVE.includes(sub.status)) return sub;
  const item = sub.items.data[0];
  const period = String(item.current_period_start);
  const paid = paidSeats(sub);
  const interval = sub.metadata.next_interval as Interval | undefined;
  const switching = !!interval && interval !== intervalOf(sub) && !sub.cancel_at_period_end && !sub.cancel_at;
  if (now <= paid && item.quantity === next && (!switching || sub.schedule)) return sub;

  // The switch to monthly or yearly at renewal is a schedule on the subscription, which would hold the old seats: taken
  // off for the change and put back after it. What it switches to stays in next_interval, so a retry finds it.
  if (sub.schedule) await stripe.subscriptionSchedules.release(idOf(sub.schedule));
  const update = async (quantity: number, seats: number, prorate: boolean) => {
    sub = await stripe.subscriptions.update(id, {
      items: [{ id: item.id, quantity }],
      metadata: { paid_seats: String(seats), paid_period: period },
      proration_behavior: prorate ? "create_prorations" : "none",
      expand: ["latest_invoice"],
    });
  };
  if (now > paid) {
    // From what was paid for, or seats already paid would be charged again
    if (item.quantity !== paid) await update(paid, paid, false);
    await update(now, now, true);
  }
  if (sub.items.data[0].quantity !== next) await update(next, Math.max(now, paid), false);
  if (switching) await scheduleSwitch(stripe, sub, interval);
  return sub;
}

/** At the next renewal the subscription continues on the other price, with nothing charged or credited before then */
export async function scheduleSwitch(stripe: Stripe, sub: Stripe.Subscription, interval: Interval) {
  const price = await proPrice(stripe, interval);
  if (!price) throw new Error(`no price for ${interval}`);
  const item = sub.items.data[0];
  const schedule = await stripe.subscriptionSchedules.create({ from_subscription: sub.id });
  await stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: "release",
    proration_behavior: "none",
    phases: [
      { items: [{ price: item.price.id, quantity: item.quantity }], start_date: schedule.phases[0].start_date, end_date: item.current_period_end, proration_behavior: "none" },
      // phase_start: the new period starts, and is invoiced, at the renewal. Without it Stripe counts the new interval from
      // the day the subscription began and sends no invoice at all.
      { items: [{ price: price.id, quantity: item.quantity }], duration: { interval, interval_count: 1 }, billing_cycle_anchor: "phase_start", proration_behavior: "none" },
    ],
  });
}

/** Runs `work` while no other billing change for this customer can. Null when another one didn't finish in time. */
export async function withLock<T>(db: SupabaseClient, customer: string, work: () => Promise<T>, waitMs = 10_000): Promise<T | null> {
  let token = await rpc<string | null>(db, "billing_lock", { p_customer: customer });
  for (const until = Date.now() + waitMs; !token && Date.now() < until; ) {
    await new Promise((r) => setTimeout(r, 500));
    token = await rpc<string | null>(db, "billing_lock", { p_customer: customer });
  }
  if (!token) return null;
  try {
    return await work();
  } finally {
    if (token !== "none") await db.rpc("billing_unlock", { p_token: token });
  }
}

type Seats = { subscription: string; now: number; next: number } | null;

/** Seats of one workspace, from the database to Stripe and back. False when another run kept it busy. */
export async function syncSeats(stripe: Stripe, db: SupabaseClient, company: string) {
  const { data: row } = await db.from("company_billing").select("stripe_customer_id").eq("company_id", company).maybeSingle();
  if (!row) return true;
  const done = await withLock(db, row.stripe_customer_id as string, async () => {
    try {
      const s = await rpc<Seats>(db, "billing_seats", { p_company: company });
      if (s) await syncSubscription(stripe, db, s.subscription, await setSeats(stripe, s.subscription, s.now, s.next));
    } catch (e) {
      // Still to do: the job that runs every 5 minutes picks it up
      await db.rpc("billing_mark", { p_company: company });
      throw e;
    }
    return true;
  });
  return !!done;
}
