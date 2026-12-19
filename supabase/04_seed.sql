-- ============================================================
-- ENTRA — 04_seed.sql — Demo data (3 events)
-- Run AFTER 01–03 AND after you have created at least one merchant
-- account (sign up at /login.html choosing "Organizer").
--
-- The seed creates an organization owned by your FIRST merchant
-- profile, plus 3 published events with ticket tiers priced in sen.
-- The org has NO real Stripe account, so buying seed-event tickets
-- will be blocked until you complete Connect onboarding in the
-- merchant dashboard (recommended) — see README step 7.
-- ============================================================

do $$
declare
  v_owner   uuid;
  v_org     uuid;
  v_event   uuid;
begin
  -- Find the first merchant profile
  select id into v_owner from public.profiles where role = 'merchant' order by created_at limit 1;

  if v_owner is null then
    raise notice 'ENTRA SEED: no merchant profile found. Sign up an Organizer account first, then re-run this file.';
    return;
  end if;

  -- Demo organization (no stripe account yet → not onboarded)
  insert into public.organizations (owner_id, name)
  values (v_owner, 'ENTRA Demo Collective')
  returning id into v_org;

  -- Event 1: KL Indie Night (fee absorbed by organizer)
  insert into public.events (org_id, title, slug, description, organizer, event_date, venue, fee_mode, status)
  values (
    v_org, 'KL Indie Night', 'kl-indie-night',
    'Five of Kuala Lumpur''s loudest indie bands on one stage. Doors 7:30 PM, first set 8:00 PM sharp.',
    'ENTRA Demo Collective', now() + interval '21 days', 'Zepp Kuala Lumpur, Bukit Bintang',
    'absorb', 'published'
  ) returning id into v_event;

  insert into public.ticket_tiers (event_id, name, price_sen, total_qty, available_qty) values
    (v_event, 'Early Bird',  8800, 100, 100),
    (v_event, 'Regular',    12800, 200, 200),
    (v_event, 'VIP Door',   25800,  50,  50);

  -- Event 2: Penang Food Fest 2026 (booking fee passed to buyer)
  insert into public.events (org_id, title, slug, description, organizer, event_date, venue, fee_mode, status)
  values (
    v_org, 'Penang Food Fest 2026', 'penang-food-fest-2026',
    '120 hawkers, 3 stages, 1 weekend. Char koay teow olympics at 4 PM Sunday.',
    'ENTRA Demo Collective', now() + interval '45 days', 'Espalanade Penang, George Town',
    'pass_to_buyer', 'published'
  ) returning id into v_event;

  insert into public.ticket_tiers (event_id, name, price_sen, total_qty, available_qty) values
    (v_event, 'Day Pass',     4500, 500, 500),
    (v_event, 'Weekend Pass',7500, 300, 300),
    (v_event, 'Foodie VIP',  15800,  80,  80);

  -- Event 3: StartupConf KL (fee absorbed, ID verification required)
  insert into public.events (org_id, title, slug, description, organizer, event_date, venue, requires_id_verification, fee_mode, status)
  values (
    v_org, 'StartupConf KL', 'startupconf-kl',
    'Southeast Asia''s builders'' conference. 40 speakers, 2 tracks, 0 fluff. Badge photo on arrival.',
    'ENTRA Demo Collective', now() + interval '70 days', 'KL Convention Centre',
    true, 'absorb', 'published'
  ) returning id into v_event;

  insert into public.ticket_tiers (event_id, name, price_sen, total_qty, available_qty) values
    (v_event, 'Community',  12900, 400, 400),
    (v_event, 'Founder',    29900, 200, 200),
    (v_event, 'Investor',   59900,  60,  60);

  -- Optional demo ledger rows so the ADMIN portal is not empty on first run.
  -- These reference fake Stripe txn ids (demo_*) — they will show up in the
  -- reconciliation panel as "ledger row with no matching Stripe order",
  -- which is exactly what that panel is designed to catch. Delete them with:
  --   delete from ledger_entries where stripe_balance_txn_id like 'demo_%';
  insert into public.ledger_entries (stripe_balance_txn_id, org_id, type, amount_sen) values
    ('demo_sale_001',    v_org, 'sale',         12800),
    ('demo_sale_001:fee',v_org, 'platform_fee',  -648),
    ('demo_payout_001',  v_org, 'payout',       -9500);

  raise notice 'ENTRA SEED: created org + 3 published events for merchant profile %', v_owner;
end;
$$;
