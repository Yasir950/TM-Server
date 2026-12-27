import type Stripe from "stripe";
import { getStripe, serviceDb, syncSubscription } from "@/lib/stripe";

// Called by Stripe (endpoint created by scripts/stripe-setup.mjs). Anything but a 2xx makes Stripe try again later.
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

  try {
    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await syncSubscription(stripe, db, event.data.object.id);
    }
  } catch (e) {
    console.error("billing webhook", event.id, e);
    return Response.json({ error: "failed" }, { status: 500 });
  }
  return Response.json({ received: true });
}
