import { appUrl, billingCaller, fail } from "@/lib/stripe";

// POST → { url } of Stripe's billing portal: card, invoices, monthly/yearly and cancelling
export async function POST(req: Request) {
  const who = await billingCaller(req);
  if (who instanceof Response) return who;
  if (!who.ctx.customer) return fail("Your company has no billing set up yet.", 400);
  try {
    // Made by scripts/stripe-setup.mjs
    const configs = await who.stripe.billingPortal.configurations.list({ active: true, limit: 100 });
    const configuration = configs.data.find((c) => c.metadata?.app === "workchime")?.id;
    if (!configuration) throw new Error("no portal configuration: run scripts/stripe-setup.mjs");
    const session = await who.stripe.billingPortal.sessions.create({ customer: who.ctx.customer, configuration, return_url: appUrl(req, "/?billing=portal") });
    return Response.json({ url: session.url });
  } catch (e) {
    console.error("billing portal", e);
    return fail("The billing page could not be opened. Please try again.", 502);
  }
}
