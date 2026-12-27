import { getStripe, serviceDb } from "@/lib/stripe";

// Called once a day by billing_daily() in the database over pg_net, never by browsers (X-Push-Secret = PUSH_SECRET).
// Sets each subscription's seats to the workspace's active members (Stripe prorates the change on the next invoice)
// and cancels subscriptions whose workspace was deleted. The webhook then stores the result.
export const maxDuration = 300;

type Change = { stripe_subscription_id: string; company_id: string | null; members: number };

export async function POST(req: Request) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  const stripe = getStripe();
  const db = serviceDb();
  if (!stripe || !db) return Response.json({ error: "billing is not configured" }, { status: 503 });

  const { data, error } = await db.rpc("billing_seat_changes");
  if (error) return Response.json({ error: error.message }, { status: 500 });
  let updated = 0;
  let cancelled = 0;
  let failed = 0;
  for (const c of (data ?? []) as Change[]) {
    try {
      if (!c.company_id) {
        await stripe.subscriptions.cancel(c.stripe_subscription_id);
        cancelled++;
        continue;
      }
      const sub = await stripe.subscriptions.retrieve(c.stripe_subscription_id);
      await stripe.subscriptions.update(sub.id, {
        items: [{ id: sub.items.data[0].id, quantity: c.members }],
        proration_behavior: "create_prorations",
      });
      updated++;
    } catch (e) {
      failed++;
      console.error("billing seats", c.stripe_subscription_id, e);
    }
  }
  return Response.json({ updated, cancelled, failed }, { status: failed ? 500 : 200 });
}
