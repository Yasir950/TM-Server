import { billingCaller, fail, proPrice, scheduleSwitch, syncSubscription, withLock, type Interval } from "@/lib/stripe";

// POST { interval: "month" | "year" } from Admin > Plan: the subscription continues monthly or yearly from its next
// renewal. Nothing is charged or credited now. Asking for the one it already has undoes a switch that is still to come.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { interval?: unknown } | null;
  if (body?.interval !== "month" && body?.interval !== "year") return fail("Choose monthly or yearly.", 400);
  const interval: Interval = body.interval;
  const who = await billingCaller(req);
  if (who instanceof Response) return who;
  const { stripe, db, ctx } = who;
  if (!ctx.customer || !ctx.subscription || ctx.status !== "active") return fail("Monthly or yearly can be changed while the subscription is active and paid.", 400);

  try {
    if (!(await proPrice(stripe, interval))) return fail("Card payments aren't set up yet. Please contact us and we'll help.", 503);
    const id = ctx.subscription;
    const out = await withLock(db, ctx.customer, async () => {
      const sub = await stripe.subscriptions.retrieve(id);
      if (sub.cancel_at_period_end || sub.cancel_at) return fail("This subscription is set to end. Renew it in Manage billing first.", 409);
      const current = sub.items.data[0].price.recurring?.interval;
      if (sub.schedule) await stripe.subscriptionSchedules.release(typeof sub.schedule === "string" ? sub.schedule : sub.schedule.id);
      // Saved first: if the schedule fails to be made, the next seat update makes it
      const updated = await stripe.subscriptions.update(id, { metadata: { next_interval: interval === current ? "" : interval }, expand: ["latest_invoice"] });
      if (interval !== current) await scheduleSwitch(stripe, updated, interval);
      await syncSubscription(stripe, db, id, updated);
      return Response.json({ ok: true });
    });
    return out ?? fail("Another billing change for this workspace is still running. Please try again in a minute.", 409);
  } catch (e) {
    console.error("billing interval", e);
    return fail("The change could not be saved. Please try again.", 502);
  }
}
