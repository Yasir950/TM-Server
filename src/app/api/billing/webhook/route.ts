import type Stripe from "stripe";
import { getStripe, rpc, serviceDb, syncSubscription, withLock } from "@/lib/stripe";

// Called by Stripe (endpoint created by scripts/stripe-setup.mjs). Anything but a 2xx makes Stripe try again later.
// Every event leads to the same thing: read the subscription as it is now and store it (billing_apply), so events that
// come late, twice or in the wrong order do no harm.
export const maxDuration = 60;

const id = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : (x?.id ?? null));

// The customer and subscription an event is about; null for events that aren't about a subscription
function about(event: Stripe.Event): { customer: string; subscription: string } | null {
  let customer: string | null = null;
  let subscription: string | null = null;
  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      customer = id(event.data.object.customer);
      subscription = event.data.object.id;
      break;
    case "invoice.paid":
    case "invoice.payment_failed":
    case "invoice.payment_action_required":
      customer = id(event.data.object.customer);
      subscription = id(event.data.object.parent?.subscription_details?.subscription);
      break;
    case "checkout.session.completed":
      customer = id(event.data.object.customer);
      subscription = id(event.data.object.subscription);
  }
  return customer && subscription ? { customer, subscription } : null;
}

export async function POST(req: Request) {
  const stripe = getStripe();
  const db = serviceDb();
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!stripe || !db || !secret) return Response.json({ error: "billing is not configured" }, { status: 503 });

  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return Response.json({ error: "bad signature" }, { status: 400 });
  }
  const target = about(event);
  if (!target) return Response.json({ received: true });

  try {
    const begun = await rpc<"run" | "done" | "busy">(db, "stripe_event_begin", { p_id: event.id, p_type: event.type });
    if (begun === "done") return Response.json({ received: true, duplicate: true });
    if (begun === "busy") return Response.json({ error: "already being handled" }, { status: 409 });
    try {
      const done = await withLock(db, target.customer, async () => {
        await syncSubscription(stripe, db, target.subscription);
        return true;
      });
      if (!done) throw new Error("another billing change is still running");
      await rpc(db, "stripe_event_end", { p_id: event.id });
    } catch (e) {
      await db.rpc("stripe_event_end", { p_id: event.id, p_error: (e as Error).message });
      throw e;
    }
  } catch (e) {
    console.error("billing webhook", event.id, e);
    return Response.json({ error: "failed" }, { status: 500 });
  }
  return Response.json({ received: true });
}
