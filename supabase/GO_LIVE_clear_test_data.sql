-- ============================================================
-- ENTRA: GO_LIVE_clear_test_data.sql
-- Run this ONCE, on the day you replace the Stripe test key in
-- Vercel with the live key. Never run it after real sales.
--
-- Removes: every order, ticket, seat, scan, payout and email record, and the test
--          Stripe accounts and subscriptions.
-- Keeps:   merchants, events, venues, teams, promo codes, leads,
--          contracts, plans, accepted terms and the activity log.
--
-- Afterwards each merchant connects Stripe again, picks a plan again,
-- and publishes their events again.
-- ============================================================
begin;

-- Stops here if a live payment was ever recorded.
do $$
begin
  if exists (select 1 from public.system_state where key in ('stripe_webhook', 'stripe_connect_webhook') and (value->>'livemode')::boolean) then
    raise exception 'Live Stripe messages have already arrived, so nothing was deleted.';
  end if;
end $$;

truncate public.scan_logs, public.tickets, public.ticket_holds, public.seat_claims, public.orders, public.bank_payouts, public.email_outbox, public.rate_hits;
alter sequence public.receipt_no_seq restart with 1;

update public.events set
  tiers  = public._with_count(public._with_count(tiers,  'sold_count', '{}', false), 'held_count', '{}', false),
  combos = public._with_count(public._with_count(combos, 'sold_count', '{}', false), 'held_count', '{}', false),
  status = case when status = 'live' then 'paused' else status end;

update public.organizations set
  stripe_account_id = null, stripe_charges_enabled = false, stripe_payouts_enabled = false, payouts_on_hold = false,
  stripe_identity_session_id = null, identity_status = 'unverified',
  stripe_customer_id = null, stripe_subscription_id = null, plan_status = null, plan_interval = null, plan_renews_at = null,
  plan_id = case when plan_id = 'enterprise' then 'enterprise' else 'free' end,
  plan_chosen_at = case when plan_id = 'enterprise' then plan_chosen_at end;

delete from public.system_state where key like 'stripe%' or key like 'portal%';

commit;
