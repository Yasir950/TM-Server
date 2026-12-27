import { PRO_PRICE, PRO_PRICE_YEARLY } from "@/lib/plans";
import { appUrl, billingCaller, fail, LIVE, PRICE_KEYS, type Interval } from "@/lib/stripe";

// POST { interval: "month" | "year" } from Admin > Plan → { url } of a Stripe Checkout page for the caller's workspace.
// The plan itself changes in /api/billing/webhook, once Stripe confirms the payment.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { interval?: unknown } | null;
  const interval: Interval = body?.interval === "year" ? "year" : "month";
  const who = await billingCaller(req);
  if (who instanceof Response) return who;
  const { stripe, db, ctx } = who;
  if (ctx.plan === "enterprise") return fail("Your company is on Enterprise. Contact us to change it.", 400);

  try {
    const { data: prices } = await stripe.prices.list({ lookup_keys: [PRICE_KEYS[interval]], active: true, limit: 1 });
    const price = prices[0];
    const expected = (interval === "year" ? PRO_PRICE_YEARLY : PRO_PRICE) * 100;
    // Never charge an amount other than the one on the pricing page
    if (!price || price.unit_amount !== expected || price.currency !== "usd") {
      console.error("billing: run scripts/stripe-setup.mjs; no matching price for", PRICE_KEYS[interval]);
      return fail("Card payments aren't set up yet. Please contact us and we'll help.", 503);
    }

    let customer = ctx.customer;
    if (!customer) {
      const created = await stripe.customers.create(
        { name: ctx.company, email: ctx.email, metadata: { company_id: ctx.company_id } },
        { idempotencyKey: `workchime-customer-${ctx.company_id}-${ctx.email}` },
      );
      const { error } = await db.from("company_billing").insert({ stripe_customer_id: created.id, company_id: ctx.company_id });
      // 23505: another admin got here first; use the customer they made
      if (error && error.code !== "23505") throw new Error(error.message);
      const { data: row } = await db.from("company_billing").select("stripe_customer_id").eq("company_id", ctx.company_id).single();
      customer = (row?.stripe_customer_id as string | undefined) ?? created.id;
    }

    // One subscription per company: refuse a second one, and close checkout pages left open earlier
    const [subs, open] = await Promise.all([
      stripe.subscriptions.list({ customer, status: "all", limit: 100 }),
      stripe.checkout.sessions.list({ customer, status: "open", limit: 100 }),
    ]);
    if (subs.data.some((s) => LIVE.includes(s.status))) return fail("Your company already has a subscription. Use Manage billing to change it.", 409);
    await Promise.all(open.data.map((s) => stripe.checkout.sessions.expire(s.id)));

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: ctx.company_id,
      // Cards (and Apple Pay / Google Pay) only: bank debits can fail days after Pro is switched on
      allowed_payment_method_types: ["card"],
      // Charge the dollar price we advertise, not one converted to the local currency at a changing rate
      adaptive_pricing: { enabled: false },
      line_items: [{ price: price.id, quantity: Math.max(1, ctx.members) }],
      subscription_data: { metadata: { company_id: ctx.company_id, price_key: PRICE_KEYS[interval] } },
      success_url: appUrl(req, "/?billing=success"),
      cancel_url: appUrl(req, "/?billing=cancelled"),
    });
    return Response.json({ url: session.url });
  } catch (e) {
    console.error("billing checkout", e);
    return fail("The payment page could not be opened. Please try again.", 502);
  }
}
