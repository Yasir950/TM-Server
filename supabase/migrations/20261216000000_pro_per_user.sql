-- Pro moves from $100 per company per month to $1 per user per month.
-- price_cents is now the price per user per month (Free stays 0, Enterprise stays null = custom).
-- Safe to run before the plans migration (20261104010000_plans.sql), which now seeds Pro at 100 itself.

do $$
begin
  if to_regclass('public.plans') is not null then
    update public.plans set price_cents = 100 where id = 'pro';
    comment on column public.plans.price_cents is 'Price per user per month in cents; 0 = free, null = custom pricing';
  end if;
end $$;
