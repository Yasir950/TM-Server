import { getStripe, rpc, serviceDb, syncSeats } from "@/lib/stripe";

// Called by the database over pg_net, never by browsers (X-Push-Secret = PUSH_SECRET): with { company_id } right after
// members changed, and without one once a day and whenever something was left undone (billing_ping). Brings the seats in
// Stripe up to date (see setSeats) and cancels subscriptions whose workspace was deleted.
export const maxDuration = 300;

type Change = { stripe_subscription_id: string; company_id: string | null };

export async function POST(req: Request) {
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.get("x-push-secret") !== secret) return Response.json({ error: "forbidden" }, { status: 403 });
  const stripe = getStripe();
  const db = serviceDb();
  if (!stripe || !db) return Response.json({ error: "billing is not configured" }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { company_id?: unknown } | null;

  try {
    if (typeof body?.company_id === "string") {
      const done = await syncSeats(stripe, db, body.company_id);
      return Response.json({ updated: done ? 1 : 0 }, { status: done ? 200 : 409 });
    }
    let updated = 0;
    let cancelled = 0;
    let failed = 0;
    for (const c of await rpc<Change[]>(db, "billing_seat_changes")) {
      try {
        if (c.company_id) {
          if (await syncSeats(stripe, db, c.company_id)) updated++;
          else failed++;
        } else {
          // The webhook then stores that it ended
          await stripe.subscriptions.cancel(c.stripe_subscription_id);
          cancelled++;
        }
      } catch (e) {
        failed++;
        console.error("billing seats", c.stripe_subscription_id, e);
      }
    }
    return Response.json({ updated, cancelled, failed }, { status: failed ? 500 : 200 });
  } catch (e) {
    console.error("billing seats", e);
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
