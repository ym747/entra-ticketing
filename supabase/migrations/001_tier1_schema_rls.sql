-- ============================================================
-- ENTRA (entra.sbs) — 001_tier1_schema_rls.sql
-- Tier-1 Ticketing SaaS: schema, atomic ticket holds,
-- anti-scalper constraints, strict RLS, storage bucket.
--
-- Run in the Supabase SQL Editor (or `supabase db push`).
-- If you ever ran the earlier draft SQL, run 000_reset_legacy.sql
-- first, or use a fresh Supabase project.
--
-- NOTE ON FUNCTION PARAMETERS: no function below declares a
-- parameter DEFAULT. PostgreSQL raises 42P13 ("input parameters
-- after one with a default value must also have defaults") when a
-- defaulted parameter is followed by a non-defaulted one, so the
-- pattern is avoided entirely by design.
-- ============================================================

-- ============================================================
-- A. CORE TABLES
-- (gen_random_uuid() is core PostgreSQL since v13 — no
-- extension required on Supabase or local test runs.)
-- ============================================================

-- ------------------------------------------------------------
-- organizations — one row per merchant (organizer)
-- ------------------------------------------------------------
create table if not exists public.organizations (
  id                       uuid primary key default gen_random_uuid(),
  owner_user_id            uuid references auth.users (id) on delete set null,
  name                     text not null default 'My Organization',
  business_type            text not null default 'individual'
                             check (business_type in ('sole_prop', 'sdn_bhd', 'enterprise', 'individual')),
  ssm_number               text,
  website                  text,
  industry                 text,
  expected_monthly_volume  integer,
  contact_phone            text,
  -- Stripe Connect (Destination Charges)
  stripe_account_id        text,
  stripe_charges_enabled   boolean not null default false,
  stripe_payouts_enabled   boolean not null default false,
  -- Stripe Identity (Sandbox)
  stripe_identity_session_id text,
  identity_status          text not null default 'unverified'
                             check (identity_status in ('unverified', 'processing', 'verified', 'requires_input')),
  -- Platform gate
  approval_status          text not null default 'pending'
                             check (approval_status in ('pending', 'approved', 'suspended')),
  fee_bps                  integer not null default 500 check (fee_bps between 0 and 2000),
  is_suspended             boolean not null default false,
  tos_accepted_at          timestamptz,
  tos_version              text,
  created_at               timestamptz not null default now()
);

-- ------------------------------------------------------------
-- events — tier/combo inventory lives in jsonb arrays that are
-- mutated ONLY by the RPCs below (single source of atomicity).
-- ------------------------------------------------------------
create table if not exists public.events (
  id                    uuid primary key default gen_random_uuid(),
  org_id                uuid not null references public.organizations (id) on delete cascade,
  title                 text not null,
  slug                  text not null unique,
  organizer             text,
  category              text,
  venue                 text,
  city                  text,
  event_date            timestamptz,
  banner_url            text,
  description           text,
  seatmap_url           text,
  seatmap_zones         jsonb not null default '[]' check (jsonb_typeof(seatmap_zones) = 'array'),
  tiers                 jsonb not null default '[]' check (jsonb_typeof(tiers) = 'array'),
  combos                jsonb not null default '[]' check (jsonb_typeof(combos) = 'array'),
  max_tickets_per_user  integer not null default 6 check (max_tickets_per_user between 1 and 20),
  max_tickets_per_order integer not null default 6 check (max_tickets_per_order between 1 and 20),
  hold_minutes          integer not null default 10 check (hold_minutes between 1 and 60),
  risk_tier             integer not null default 1 check (risk_tier in (1, 2, 3)),
  status                text not null default 'draft'
                          check (status in ('draft', 'pending_review', 'live', 'paused', 'hidden')),
  created_at            timestamptz not null default now()
);

-- ------------------------------------------------------------
-- orders — one per checkout attempt; status 'held' carries the
-- 10-minute inventory lock.
-- ------------------------------------------------------------
create table if not exists public.orders (
  id                        uuid primary key default gen_random_uuid(),
  event_id                  uuid not null references public.events (id) on delete cascade,
  buyer_user_id             uuid references auth.users (id) on delete set null,
  buyer_email               text not null,
  buyer_ip                  text,
  buyer_device_hash         text,
  items                     jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  subtotal_cents            integer not null default 0 check (subtotal_cents >= 0),
  fee_cents                 integer not null default 0 check (fee_cents >= 0),
  total_cents               integer not null default 0 check (total_cents >= 0),
  stripe_session_id         text,
  stripe_payment_intent_id  text,
  status                    text not null default 'held'
                              check (status in ('held', 'paid', 'expired', 'refunded', 'cancelled')),
  expires_at                timestamptz,
  created_at                timestamptz not null default now()
);

-- ------------------------------------------------------------
-- ticket_holds — atomic inventory lock (zero oversell).
-- availability = tier.capacity - tier.sold_count - SUM(active holds)
-- ------------------------------------------------------------
create table if not exists public.ticket_holds (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.events (id) on delete cascade,
  tier_id        text not null,
  order_id       uuid not null references public.orders (id) on delete cascade,
  buyer_user_id  uuid,
  buyer_email    text,
  qty            integer not null check (qty > 0),
  expires_at     timestamptz not null,
  status         text not null default 'active'
                   check (status in ('active', 'converted', 'released', 'expired')),
  created_at     timestamptz not null default now()
);

-- ------------------------------------------------------------
-- tickets — minted ONLY by convert_holds_to_tickets (webhook)
-- ------------------------------------------------------------
create table if not exists public.tickets (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders (id) on delete cascade,
  event_id    uuid not null references public.events (id) on delete cascade,
  tier_id     text,
  seat_label  text,
  qr_hash     text not null unique,
  status      text not null default 'valid' check (status in ('valid', 'used', 'void')),
  checked_in  boolean not null default false,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- ------------------------------------------------------------
-- inquiries — sales / support / partnership / waitlist / other
-- ------------------------------------------------------------
create table if not exists public.inquiries (
  id                        uuid primary key default gen_random_uuid(),
  inquiry_type              text not null default 'other'
                              check (inquiry_type in ('sales', 'support', 'partnership', 'waitlist', 'other')),
  full_name                 text,
  email                     text not null,
  company_name              text,
  industry                  text,
  estimated_monthly_tickets text,
  message                   text,
  status                    text not null default 'new'
                              check (status in ('new', 'contacted', 'closed')),
  created_at                timestamptz not null default now()
);

-- ------------------------------------------------------------
-- admin_logs — super admin audit trail (service role only)
-- ------------------------------------------------------------
create table if not exists public.admin_logs (
  id          uuid primary key default gen_random_uuid(),
  admin_email text,
  action      text,
  target_type text,
  target_id   text,
  meta        jsonb,
  created_at  timestamptz not null default now()
);

-- ============================================================
-- B. INDEXES
-- ============================================================
create index if not exists idx_events_org         on public.events (org_id);
create index if not exists idx_events_status_date on public.events (status, event_date);
create index if not exists idx_orders_event       on public.orders (event_id);
create index if not exists idx_orders_buyer       on public.orders (buyer_user_id);
create index if not exists idx_orders_email       on public.orders (lower(buyer_email));
create index if not exists idx_orders_ip          on public.orders (event_id, buyer_ip, created_at);
create index if not exists idx_orders_session     on public.orders (stripe_session_id);
create index if not exists idx_orders_intent      on public.orders (stripe_payment_intent_id);
create index if not exists idx_holds_event_tier   on public.ticket_holds (event_id, tier_id, status);
create index if not exists idx_holds_order        on public.ticket_holds (order_id);
create index if not exists idx_holds_expiry       on public.ticket_holds (expires_at);
create index if not exists idx_tickets_order      on public.tickets (order_id);
create index if not exists idx_tickets_event      on public.tickets (event_id);
create index if not exists idx_inquiries_status   on public.inquiries (status, created_at desc);
create index if not exists idx_admin_logs_created on public.admin_logs (created_at desc);

-- ============================================================
-- C. INTERNAL HELPERS (not exposed to any client role)
-- ============================================================

-- _find_sku: look a purchasable SKU up in tiers first, then combos.
create or replace function public._find_sku(p_tiers jsonb, p_combos jsonb, p_id text)
returns jsonb
language plpgsql
stable
security definer set search_path = public
as $$
declare
  v jsonb;
begin
  select je.value into v
    from jsonb_array_elements(coalesce(p_tiers, '[]'::jsonb)) je
   where je.value->>'id' = p_id
   limit 1;
  if v is null then
    select je.value into v
      from jsonb_array_elements(coalesce(p_combos, '[]'::jsonb)) je
     where je.value->>'id' = p_id
     limit 1;
  end if;
  return v;
end;
$$;

-- _recompute_held: rewrite tiers.held_count from ACTIVE holds.
create or replace function public._recompute_held(p_event_id uuid)
returns void
language plpgsql
security definer set search_path = public
as $$
begin
  update public.events e
     set tiers = (
       select coalesce(jsonb_agg(
                case
                  when h.tier_id is not null
                    then jsonb_set(t, '{held_count}', to_jsonb(h.held_qty))
                  else jsonb_set(t, '{held_count}', '0'::jsonb)
                end
                order by ord), '[]'::jsonb)
         from jsonb_array_elements(e.tiers) with ordinality as x (t, ord)
         left join (
           select tier_id, sum(qty) as held_qty
             from public.ticket_holds
            where event_id = p_event_id and status = 'active'
            group by tier_id
         ) h on h.tier_id = t->>'id'
     )
   where e.id = p_event_id;
end;
$$;

-- _bump_sold: add quantities from an order's items to sold_count
-- in BOTH the tiers and the combos arrays.
create or replace function public._bump_sold(p_event_id uuid, p_items jsonb)
returns void
language plpgsql
security definer set search_path = public
as $$
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return;
  end if;

  update public.events e
     set tiers = (
       select coalesce(jsonb_agg(
                case
                  when s.sku_id is not null
                    then jsonb_set(t, '{sold_count}',
                           to_jsonb(coalesce((t->>'sold_count')::int, 0) + s.qty))
                  else t
                end
                order by ord), '[]'::jsonb)
         from jsonb_array_elements(e.tiers) with ordinality as x (t, ord)
         left join (
           select l->>'tier_id' as sku_id, sum((l->>'qty')::int) as qty
             from jsonb_array_elements(p_items) l
            group by 1
         ) s on s.sku_id = t->>'id'
     )
   where e.id = p_event_id;

  update public.events e
     set combos = (
       select coalesce(jsonb_agg(
                case
                  when s.sku_id is not null
                    then jsonb_set(t, '{sold_count}',
                           to_jsonb(coalesce((t->>'sold_count')::int, 0) + s.qty))
                  else t
                end
                order by ord), '[]'::jsonb)
         from jsonb_array_elements(e.combos) with ordinality as x (t, ord)
         left join (
           select l->>'tier_id' as sku_id, sum((l->>'qty')::int) as qty
             from jsonb_array_elements(p_items) l
            group by 1
         ) s on s.sku_id = t->>'id'
     )
   where e.id = p_event_id;
end;
$$;

-- ============================================================
-- D. PUBLIC RPCs (executed by /api/* with the service role key)
-- ============================================================

-- ------------------------------------------------------------
-- create_ticket_hold — atomic reservation inside ONE transaction.
-- Locks the event row FOR UPDATE (single serialization point),
-- expires stale holds, runs the three anti-scalper checks,
-- snapshots server-side prices, inserts order + holds.
-- Raises ENTRA_ERR:* codes on any refusal; the whole
-- transaction rolls back.
-- ------------------------------------------------------------
create or replace function public.create_ticket_hold(
  p_event_id      uuid,
  p_items         jsonb,
  p_buyer_email   text,
  p_buyer_user_id uuid,
  p_buyer_ip      text,
  p_device_hash   text
) returns jsonb
language plpgsql
security definer set search_path = public, extensions
as $$
declare
  v_event        public.events%rowtype;
  v_item         jsonb;
  v_tier_id      text;
  v_qty          integer;
  v_sku          jsonb;
  v_capacity     integer;
  v_sold         integer;
  v_held         integer;
  v_unit_price   integer;
  v_line         jsonb;
  v_items        jsonb := '[]'::jsonb;
  v_subtotal     integer := 0;
  v_fee_bps      integer := 500;
  v_fee          integer := 0;
  v_requested    integer := 0;
  v_per_user     integer := 0;
  v_ip_holds     integer := 0;
  v_order_id     uuid := gen_random_uuid();
  v_expires_at   timestamptz;
  v_approval     text;
  v_suspended    boolean;
begin
  -- 1. Lock the event row: everything below is serialized per event.
  select * into v_event
    from public.events
   where id = p_event_id and status = 'live'
   for update;
  if not found then
    raise exception 'ENTRA_ERR:EVENT_NOT_LIVE';
  end if;

  -- Organizer must be approved and not suspended.
  select o.approval_status, o.is_suspended
    into v_approval, v_suspended
    from public.organizations o
   where o.id = v_event.org_id;
  if v_approval is distinct from 'approved' or coalesce(v_suspended, false) then
    raise exception 'ENTRA_ERR:EVENT_NOT_LIVE';
  end if;

  -- 2. Validate the cart.
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ENTRA_ERR:NO_ITEMS';
  end if;

  for v_item in select je.value as line from jsonb_array_elements(p_items) je loop
    v_tier_id := v_item->>'tier_id';
    v_qty     := coalesce((v_item->>'qty')::int, 0);

    if v_qty is null or v_qty < 1 then
      raise exception 'ENTRA_ERR:BAD_QTY';
    end if;
    -- Anti-Scalper #2: per-order cap.
    if v_qty > v_event.max_tickets_per_order then
      raise exception 'ENTRA_ERR:PER_ORDER_CAP';
    end if;

    v_sku := public._find_sku(v_event.tiers, v_event.combos, v_tier_id);
    if v_sku is null then
      raise exception 'ENTRA_ERR:TIER_NOT_FOUND:%', v_tier_id;
    end if;
    -- Per-SKU order cap (tier-level max_per_order, when set).
    if v_sku ? 'max_per_order'
       and coalesce((v_sku->>'max_per_order')::int, v_event.max_tickets_per_order) < v_qty then
      raise exception 'ENTRA_ERR:PER_ORDER_CAP';
    end if;

    v_requested := v_requested + v_qty;
  end loop;

  if v_requested > v_event.max_tickets_per_order then
    raise exception 'ENTRA_ERR:PER_ORDER_CAP';
  end if;

  -- 3. Expire this event's stale holds so availability is truthful.
  update public.ticket_holds
     set status = 'expired'
   where event_id = p_event_id and status = 'active' and expires_at < now();
  perform public._recompute_held(p_event_id);

  -- 4. Anti-Scalper #1: per-account / per-email cap
  --    (active holds + paid tickets, same event).
  select coalesce(sum(qty), 0) into v_per_user
    from public.ticket_holds h
   where h.event_id = p_event_id
     and h.status = 'active'
     and ( (p_buyer_user_id is not null and h.buyer_user_id = p_buyer_user_id)
        or lower(h.buyer_email) = lower(p_buyer_email) );

  select coalesce(sum((elem.value->>'qty')::int), 0) + v_per_user into v_per_user
    from public.orders o
    cross join lateral jsonb_array_elements(o.items) elem (value)
   where o.event_id = p_event_id
     and o.status = 'paid'
     and ( (p_buyer_user_id is not null and o.buyer_user_id = p_buyer_user_id)
        or lower(o.buyer_email) = lower(p_buyer_email) );

  if v_per_user + v_requested > v_event.max_tickets_per_user then
    raise exception 'ENTRA_ERR:PER_USER_CAP';
  end if;

  -- 5. Anti-Scalper #3: IP velocity (max 3 holds / 10 min / event / IP).
  if p_buyer_ip is not null then
    select count(*) into v_ip_holds
      from public.orders
     where event_id = p_event_id
       and buyer_ip = p_buyer_ip
       and created_at > now() - interval '10 minutes';
    if v_ip_holds >= 3 then
      raise exception 'ENTRA_ERR:IP_VELOCITY';
    end if;
  end if;

  -- 6. Availability + price snapshot per line.
  for v_item in select je.value as line from jsonb_array_elements(p_items) je loop
    v_tier_id := v_item->>'tier_id';
    v_qty     := (v_item->>'qty')::int;

    v_sku := public._find_sku(v_event.tiers, v_event.combos, v_tier_id);
    v_capacity   := coalesce((v_sku->>'capacity')::int, 0);
    v_sold       := coalesce((v_sku->>'sold_count')::int, 0);
    v_unit_price := coalesce((v_sku->>'price_cents')::int, 0);

    select coalesce(sum(qty), 0) into v_held
      from public.ticket_holds
     where event_id = p_event_id and tier_id = v_tier_id and status = 'active';

    if v_qty > (v_capacity - v_sold - v_held) then
      raise exception 'ENTRA_ERR:INSUFFICIENT_STOCK:%', v_tier_id;
    end if;

    v_line := jsonb_build_object(
      'tier_id',        v_tier_id,
      'tier_name',      coalesce(v_sku->>'name', 'Ticket'),
      'qty',            v_qty,
      'unit_price_sen', v_unit_price,
      'line_total_sen', v_qty * v_unit_price
    );
    v_items     := v_items || jsonb_build_array(v_line);
    v_subtotal  := v_subtotal + (v_qty * v_unit_price);
  end loop;

  -- 7. Fees (platform fee passed to the buyer at checkout).
  select coalesce(o.fee_bps, 500) into v_fee_bps
    from public.organizations o
   where o.id = v_event.org_id;
  v_fee := ceil(v_subtotal * v_fee_bps / 10000.0)::int;

  v_expires_at := now() + make_interval(mins => coalesce(v_event.hold_minutes, 10));

  -- 8. Insert order, then holds.
  insert into public.orders (
    id, event_id, buyer_user_id, buyer_email, buyer_ip, buyer_device_hash,
    items, subtotal_cents, fee_cents, total_cents, status, expires_at
  ) values (
    v_order_id, p_event_id, p_buyer_user_id, lower(p_buyer_email), p_buyer_ip, p_device_hash,
    v_items, v_subtotal, v_fee, v_subtotal + v_fee, 'held', v_expires_at
  );

  insert into public.ticket_holds (
    event_id, tier_id, order_id, buyer_user_id, buyer_email, qty, expires_at, status
  )
  select p_event_id, l->>'tier_id', v_order_id, p_buyer_user_id, lower(p_buyer_email),
         (l->>'qty')::int, v_expires_at, 'active'
    from jsonb_array_elements(v_items) l;

  perform public._recompute_held(p_event_id);

  return jsonb_build_object(
    'order_id',       v_order_id,
    'expires_at',     v_expires_at,
    'items',          v_items,
    'subtotal_cents', v_subtotal,
    'fee_cents',      v_fee,
    'total_cents',    v_subtotal + v_fee
  );
end;
$$;

-- ------------------------------------------------------------
-- release_ticket_holds — free one order's inventory immediately
-- (buyer cancelled, or Stripe Checkout Session creation failed).
-- Idempotent.
-- ------------------------------------------------------------
create or replace function public.release_ticket_holds(
  p_order_id   uuid,
  p_new_status text
) returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_event_id uuid;
  v_status   text;
  v_done     boolean := false;
begin
  if p_new_status not in ('expired', 'cancelled') then
    raise exception 'ENTRA_ERR:BAD_STATUS';
  end if;

  select event_id, status into v_event_id, v_status
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 'order_not_found';
  end if;

  update public.ticket_holds
     set status = 'released'
   where order_id = p_order_id and status = 'active';
  if found then
    v_done := true;
  end if;

  if v_status = 'held' then
    update public.orders set status = p_new_status where id = p_order_id;
    v_done := true;
  end if;

  perform public._recompute_held(v_event_id);
  return case when v_done then 'released' else 'already_released' end;
end;
$$;

-- ------------------------------------------------------------
-- convert_holds_to_tickets — called by webhook-stripe.js after a
-- VERIFIED checkout.session.completed. Marks paid, mints the
-- signed QR tickets, moves reserved -> sold. Edge cases:
--   * already paid/refunded     -> 'already_processed' (idempotent)
--   * hold expired, stock free  -> quietly re-reserve and fulfill
--   * hold expired, stock gone  -> 'insufficient_stock' (refund upstream)
-- ------------------------------------------------------------
create or replace function public.convert_holds_to_tickets(
  p_order_id           uuid,
  p_session_id         text,
  p_payment_intent_id  text,
  p_tickets            jsonb
) returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_status   text;
  v_event_id uuid;
  v_items    jsonb;
  v_tiers    jsonb;
  v_combos   jsonb;
  v_item     jsonb;
  v_sku      jsonb;
  v_tier_id  text;
  v_qty      integer;
  v_capacity integer;
  v_sold     integer;
  v_held     integer;
begin
  select status, event_id, items into v_status, v_event_id, v_items
    from public.orders
   where id = p_order_id
   for update;
  if not found then
    return 'order_not_found';
  end if;

  if v_status in ('paid', 'refunded') then
    return 'already_processed';
  end if;

  -- Late payment: the 10-minute lock lapsed while the buyer was
  -- paying. Try to quietly re-reserve; if stock is gone the
  -- webhook refunds upstream.
  if v_status in ('expired', 'cancelled') then
    select tiers, combos into v_tiers, v_combos
      from public.events where id = v_event_id;
    for v_item in select je.value as line from jsonb_array_elements(v_items) je loop
      v_tier_id := v_item->>'tier_id';
      v_qty     := (v_item->>'qty')::int;
      v_sku := public._find_sku(v_tiers, v_combos, v_tier_id);
      v_capacity := coalesce((v_sku->>'capacity')::int, 0);
      v_sold     := coalesce((v_sku->>'sold_count')::int, 0);
      select coalesce(sum(qty), 0) into v_held
        from public.ticket_holds
       where event_id = v_event_id and tier_id = v_tier_id and status = 'active';
      if (v_capacity - v_sold - v_held) < v_qty then
        return 'insufficient_stock';
      end if;
    end loop;
  end if;

  -- Holds -> converted (includes re-reserved late payments).
  update public.ticket_holds
     set status = 'converted'
   where order_id = p_order_id
     and status in ('active', 'expired', 'released');

  update public.orders
     set status = 'paid',
         stripe_session_id        = coalesce(stripe_session_id, p_session_id),
         stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent_id)
   where id = p_order_id;

  perform public._bump_sold(v_event_id, v_items);
  perform public._recompute_held(v_event_id);

  -- Mint QR tickets.
  insert into public.tickets (order_id, event_id, tier_id, seat_label, qr_hash)
  select p_order_id, v_event_id, t->>'tier_id', t->>'seat_label', t->>'qr_hash'
    from jsonb_array_elements(p_tickets) t;

  return 'fulfilled';
end;
$$;

-- ------------------------------------------------------------
-- expire_stale_holds — sweep past-expiry holds and orders.
-- Pass an event id to sweep one event, or NULL to sweep all.
-- Returns the number of events touched.
-- ------------------------------------------------------------
create or replace function public.expire_stale_holds(p_event_id uuid)
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  v_event_ids uuid[];
  v_eid       uuid;
  v_count     integer := 0;
begin
  with swept as (
    update public.ticket_holds
       set status = 'expired'
     where status = 'active'
       and expires_at < now()
       and (p_event_id is null or event_id = p_event_id)
    returning event_id
  )
  select array(select distinct event_id from swept) into v_event_ids;

  update public.orders o
     set status = 'expired'
   where o.status = 'held'
     and o.expires_at < now()
     and (p_event_id is null or o.event_id = p_event_id)
     and not exists (
       select 1 from public.ticket_holds h
        where h.order_id = o.id and h.status = 'active'
     );

  if v_event_ids is not null then
    foreach v_eid in array v_event_ids loop
      perform public._recompute_held(v_eid);
      v_count := v_count + 1;
    end loop;
  end if;

  return v_count;
end;
$$;

-- ============================================================
-- E. FUNCTION PERMISSIONS
-- Default privileges grant EXECUTE to PUBLIC; tighten everything.
-- Service role keeps access (API layer); anon/authenticated get
-- nothing — all inventory mutations flow through /api/*.
-- ============================================================
revoke execute on function public._find_sku(jsonb, jsonb, text)                 from public, anon, authenticated;
revoke execute on function public._recompute_held(uuid)                         from public, anon, authenticated;
revoke execute on function public._bump_sold(uuid, jsonb)                       from public, anon, authenticated;
revoke execute on function public.create_ticket_hold(uuid, jsonb, text, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.release_ticket_holds(uuid, text)              from public, anon, authenticated;
revoke execute on function public.convert_holds_to_tickets(uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.expire_stale_holds(uuid)                      from public, anon, authenticated;
grant  execute on function public.create_ticket_hold(uuid, jsonb, text, uuid, text, text) to service_role;
grant  execute on function public.release_ticket_holds(uuid, text)              to service_role;
grant  execute on function public.convert_holds_to_tickets(uuid, text, text, jsonb) to service_role;
grant  execute on function public.expire_stale_holds(uuid)                      to service_role;

-- ============================================================
-- F. ROW LEVEL SECURITY
-- ============================================================
alter table public.organizations enable row level security;
alter table public.events         enable row level security;
alter table public.orders         enable row level security;
alter table public.ticket_holds   enable row level security;
alter table public.tickets        enable row level security;
alter table public.inquiries      enable row level security;
alter table public.admin_logs     enable row level security;

-- organizations: merchants see + update ONLY their own row.
drop policy if exists "org_select_own" on public.organizations;
create policy "org_select_own" on public.organizations
  for select to authenticated
  using (owner_user_id = auth.uid());

drop policy if exists "org_update_own" on public.organizations;
create policy "org_update_own" on public.organizations
  for update to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

-- events: public reads LIVE events only; merchants manage their own.
drop policy if exists "events_public_read_live" on public.events;
create policy "events_public_read_live" on public.events
  for select to anon, authenticated
  using (status = 'live');

drop policy if exists "events_merchant_all_own" on public.events;
create policy "events_merchant_all_own" on public.events
  for all to authenticated
  using (org_id in (select id from public.organizations where owner_user_id = auth.uid()))
  with check (org_id in (select id from public.organizations where owner_user_id = auth.uid()));

-- orders: buyers read their own; merchants read orders for their events.
drop policy if exists "orders_buyer_read_own" on public.orders;
create policy "orders_buyer_read_own" on public.orders
  for select to authenticated
  using (buyer_user_id = auth.uid());

drop policy if exists "orders_merchant_read_own" on public.orders;
create policy "orders_merchant_read_own" on public.orders
  for select to authenticated
  using (
    exists (
      select 1 from public.events e
       where e.id = orders.event_id
         and e.org_id in (select id from public.organizations where owner_user_id = auth.uid())
    )
  );

-- ticket_holds: service role only (zero policies).
drop policy if exists "holds_service_only" on public.ticket_holds;

-- tickets: buyers read tickets tied to their orders; merchants
-- read + check in tickets for their own events.
drop policy if exists "tickets_buyer_read_own" on public.tickets;
create policy "tickets_buyer_read_own" on public.tickets
  for select to authenticated
  using (
    exists (
      select 1 from public.orders o
       where o.id = tickets.order_id and o.buyer_user_id = auth.uid()
    )
  );

drop policy if exists "tickets_merchant_read_own" on public.tickets;
create policy "tickets_merchant_read_own" on public.tickets
  for select to authenticated
  using (
    exists (
      select 1 from public.events e
       where e.id = tickets.event_id
         and e.org_id in (select id from public.organizations where owner_user_id = auth.uid())
    )
  );

drop policy if exists "tickets_merchant_checkin_own" on public.tickets;
create policy "tickets_merchant_checkin_own" on public.tickets
  for update to authenticated
  using (
    exists (
      select 1 from public.events e
       where e.id = tickets.event_id
         and e.org_id in (select id from public.organizations where owner_user_id = auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.events e
       where e.id = tickets.event_id
         and e.org_id in (select id from public.organizations where owner_user_id = auth.uid())
    )
  );

-- inquiries: anyone may INSERT; nobody reads/writes via the API keys.
drop policy if exists "inquiries_public_insert" on public.inquiries;
create policy "inquiries_public_insert" on public.inquiries
  for insert to anon, authenticated
  with check (true);

-- admin_logs: service role only (zero policies).

-- ============================================================
-- G. COLUMN-LEVEL GRANTS (defense in depth)
-- RLS decides WHICH rows a merchant may touch; the grants below
-- decide WHICH COLUMNS. Platform-controlled columns (approval,
-- fees, Stripe flags, order status, ticket minting) are writable
-- only through the service-role /api/* functions.
-- ============================================================
revoke insert, update, delete on public.organizations from anon, authenticated;
grant update (
  name, business_type, ssm_number, website, industry,
  expected_monthly_volume, contact_phone, tos_accepted_at, tos_version
) on public.organizations to authenticated;

revoke insert, update, delete on public.events from anon, authenticated;
grant insert (
  org_id, title, slug, organizer, category, venue, city, event_date,
  banner_url, description, seatmap_url, seatmap_zones, tiers, combos,
  max_tickets_per_user, max_tickets_per_order, hold_minutes, risk_tier
) on public.events to authenticated;
grant update (
  title, organizer, category, venue, city, event_date, banner_url,
  description, seatmap_url, seatmap_zones, tiers, combos,
  max_tickets_per_user, max_tickets_per_order, hold_minutes, risk_tier
) on public.events to authenticated;
grant delete on public.events to authenticated;

revoke insert, update, delete on public.orders from anon, authenticated;

revoke insert, update, delete on public.ticket_holds from anon, authenticated;

revoke insert, update, delete on public.tickets from anon, authenticated;
grant update (checked_in, status, used_at) on public.tickets to authenticated;

revoke update, delete on public.inquiries from anon, authenticated;

-- ============================================================
-- H. STORAGE — public media bucket (banners + seatmaps)
-- Uploads happen only through /api/merchant.js (service role).
-- ============================================================
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('entra-media', 'entra-media', true)
  on conflict (id) do nothing;
exception
  when undefined_table then null;  -- storage schema absent (local test env)
end $$;

do $$
begin
  execute $ddl$
    drop policy if exists "public_read_entra_media" on storage.objects;
    create policy "public_read_entra_media" on storage.objects
      for select to anon, authenticated
      using (bucket_id = 'entra-media');
  $ddl$;
exception
  when undefined_table then null;  -- storage schema absent (local test env)
end $$;
