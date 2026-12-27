// Server-only: Stripe billing for Pro, shared by app/api/billing/*. See docs/plans-and-billing.md.
import Stripe from "stripe";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { asCaller } from "@/lib/company-header";
import { appHref } from "@/lib/domains";

// Set on the prices by scripts/stripe-setup.mjs
export const PRICE_KEYS = { month: "workchime_pro_monthly", year: "workchime_pro_yearly" } as const;
export type Interval = keyof typeof PRICE_KEYS;

export const LIVE = ["active", "trialing", "past_due"];

export type BillingContext = { company_id: string; company: string; plan: string; email: string; members: number; customer: string | null };

export function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  return key ? new Stripe(key) : null;
}

export function serviceDb(): SupabaseClient | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key ? createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false } }) : null;
}

// Absolute even when the app has no domain of its own (local development)
export const appUrl = (req: Request, path: string) => new URL(appHref(path), req.url).toString();

export const fail = (error: string, status: number) => Response.json({ error }, { status });

/** The caller's workspace, if they are an owner or admin of it; otherwise the response to send back */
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

/** Reads the subscription as it is now, so events that arrive late or out of order can't store old data */
export async function syncSubscription(stripe: Stripe, db: SupabaseClient, id: string) {
  const sub = await stripe.subscriptions.retrieve(id);
  const item = sub.items.data[0];
  // Other products sold from the same Stripe account are not ours to act on
  if (!sub.metadata.company_id || !Object.values(PRICE_KEYS).some((k) => k === item?.price.lookup_key || k === sub.metadata.price_key)) return;
  const { error } = await db.rpc("billing_apply", {
    p_customer: typeof sub.customer === "string" ? sub.customer : sub.customer.id,
    p_company: sub.metadata.company_id,
    p_subscription: sub.id,
    p_status: sub.status,
    p_interval: item.price.recurring?.interval ?? null,
    p_seats: item.quantity ?? null,
    p_period_end: new Date(item.current_period_end * 1000).toISOString(),
    // The portal schedules a cancellation with either field, depending on the API version
    p_cancel_at_period_end: sub.cancel_at_period_end || !!sub.cancel_at,
  });
  if (error) throw new Error(`billing_apply: ${error.message}`);
}
