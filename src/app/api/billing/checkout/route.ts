import { appUrl, billingCaller, fail, LIVE, PRICE_KEYS, proPrice, withLock, type Interval } from "@/lib/stripe";

// POST { interval: "month" | "year" } from Admin > Plan → { url } of a Stripe Checkout page for the owner's workspace.
// The plan itself changes in /api/billing/webhook, once Stripe confirms the payment.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { interval?: unknown } | null;
  const interval: Interval = body?.interval === "year" ? "year" : "month";
  const who = await billingCaller(req);
  if (who instanceof Response) return who;
  const { stripe, db, ctx } = who;

  try {
    const price = await proPrice(stripe, interval);
    if (!price) return fail("Card payments aren't set up yet. Please contact us and we'll help.", 503);

    let customer = ctx.customer;
    if (!customer) {
      const created = await stripe.customers.create(
        { name: ctx.company, email: ctx.email, metadata: { company_id: ctx.company_id } },
        { idempotencyKey: `workchime-customer-${ctx.company_id}-${ctx.email}` },
      );
      const { error } = await db.from("company_billing").insert({ stripe_customer_id: created.id, company_id: ctx.company_id });
      // 23505: another request got here first; use the customer it made
      if (error && error.code !== "23505") throw new Error(error.message);
      const { data: row } = await db.from("company_billing").select("stripe_customer_id").eq("company_id", ctx.company_id).single();
      customer = (row?.stripe_customer_id as string | undefined) ?? created.id;
    }

    // One subscription per workspace: refuse a second one, and close checkout pages left open earlier, so there is never
    // more than one page that can be paid. The lock keeps two requests at once from each opening one.
    const paying = customer;
    const out = await withLock(db, paying, async () => {
      const [subs, open] = await Promise.all([
        stripe.subscriptions.list({ customer: paying, status: "all", limit: 100 }),
        stripe.checkout.sessions.list({ customer: paying, status: "open", limit: 100 }),
      ]);
      if (subs.data.some((s) => LIVE.includes(s.status))) return fail("This workspace already has a subscription. Use Manage billing to change it.", 409);
      await Promise.all(open.data.map((s) => stripe.checkout.sessions.expire(s.id)));

      const metadata = { company_id: ctx.company_id, price_key: PRICE_KEYS[interval] };
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: paying,
        client_reference_id: ctx.company_id,
        // Cards (and Apple Pay / Google Pay) only: bank debits can fail days after Pro is switched on
        allowed_payment_method_types: ["card"],
        // Link brings its own bank payments along, even with only cards allowed
        wallet_options: { link: { display: "never" } },
        // Charge the dollar price we advertise, not one converted to the local currency at a changing rate
        adaptive_pricing: { enabled: false },
        line_items: [{ price: price.id, quantity: Math.max(1, ctx.seats) }],
        subscription_data: { metadata, billing_mode: { type: "flexible" } },
        success_url: appUrl(req, "/?billing=success"),
        cancel_url: appUrl(req, "/?billing=cancelled"),
      });
      return Response.json({ url: session.url });
    });
    return out ?? fail("Another billing change for this workspace is still running. Please try again in a minute.", 409);
  } catch (e) {
    console.error("billing checkout", e);
    return fail("The payment page could not be opened. Please try again.", 502);
  }
}
