-- Pro moves from $1 to $5 per user per month. Free (0) and Enterprise (null = custom) stay the same.
-- The yearly price ($50 per user) is only in src/lib/plans.ts; public.plans has no yearly column.
-- Admin > Plan shows this price to companies already on Pro, so tell them before running it (see /terms).

update public.plans set price_cents = 500 where id = 'pro';
