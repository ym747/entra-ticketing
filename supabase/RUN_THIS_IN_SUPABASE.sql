-- ============================================================
-- ENTRA (entra.sbs): 001_tier1_schema_rls.sql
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
-- (gen_random_uuid() is core PostgreSQL since v13: no
-- extension required on Supabase or local test runs.)
-- ============================================================

-- ------------------------------------------------------------
-- organizations: one row per merchant (organizer)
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
-- events: tier/combo inventory lives in jsonb arrays that are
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
-- orders: one per checkout attempt; status 'held' carries the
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
-- ticket_holds: atomic inventory lock (zero oversell).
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
-- tickets: minted ONLY by convert_holds_to_tickets (webhook)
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
-- inquiries: sales / support / partnership / waitlist / other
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
-- admin_logs: super admin audit trail (service role only)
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
-- create_ticket_hold: atomic reservation inside ONE transaction.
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
-- release_ticket_holds: free one order's inventory immediately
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
-- convert_holds_to_tickets: called by webhook-stripe.js after a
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
-- expire_stale_holds: sweep past-expiry holds and orders.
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
-- nothing: all inventory mutations flow through /api/*.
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
-- H. STORAGE: public media bucket (banners + seatmaps)
-- Uploads happen only through /api/merchant.js (service role).
-- ============================================================
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('entra-media', 'entra-media', true)
  on conflict (id) do nothing;
exception
  when undefined_table or insufficient_privilege then null;
end $$;

-- The bucket is public, so images open by their address. No policy is added,
-- because a policy would also let strangers list every file.
-- ============================================================
-- ENTRA: 002_stock_and_tickets.sql
-- Stock safety, unique tickets, check-in.
--
-- Lock order everywhere: event row -> organization row -> order row.
-- Every stock change happens while the event row is locked, so two
-- buyers can never take the same last ticket.
-- Safe to run more than once.
-- ============================================================

-- ---------- columns ----------
alter table public.orders
  add column if not exists access_token       uuid not null default gen_random_uuid(),
  add column if not exists admissions         integer not null default 0,
  add column if not exists consumption        jsonb not null default '[]',
  add column if not exists ticket_plan        jsonb not null default '[]',
  add column if not exists discount_cents     integer not null default 0,
  add column if not exists promo_code_id      uuid,
  add column if not exists promo_code         text,
  add column if not exists payment_started_at timestamptz,
  add column if not exists paid_at            timestamptz,
  add column if not exists refunded_at        timestamptz,
  add column if not exists refund_id          text,
  add column if not exists refunded_by        text,
  add column if not exists disputed_at        timestamptz,
  add column if not exists receipt_no         bigint,
  -- The money, in sen. The buyer pays total_cents to the organizer's own Stripe account.
  --   fee_cents         ENTRA's cut, taken from that payment
  --   processing_cents  Stripe's fee, also taken from it (estimate until Stripe confirms)
  --   buyer_fee_cents   the booking fee line the buyer sees (0 when the organizer pays the fees)
  -- The organizer receives total_cents - fee_cents - processing_cents.
  add column if not exists buyer_fee_cents    integer not null default 0,
  add column if not exists processing_cents   integer not null default 0,
  add column if not exists processing_exact   boolean not null default false,
  add column if not exists fee_paid_by        text    not null default 'buyer' check (fee_paid_by in ('buyer', 'organizer')),
  add column if not exists fee_label          text    not null default 'Booking fee',
  add column if not exists stripe_account_id  text,
  add column if not exists terms_version      text,
  add column if not exists refund_problem     text,
  -- What happened to the money afterwards. Together with the lines above this
  -- gives net_cents: exactly what stays with the organizer.
  --   refunded_cents      sent back to the buyer
  --   fee_returned_cents  ENTRA's cut given back with a refund
  --   dispute_net_cents   what a bank dispute took (minus) or gave back
  add column if not exists refunded_cents     integer not null default 0,
  add column if not exists fee_returned_cents integer not null default 0,
  add column if not exists dispute_net_cents  integer not null default 0,
  add column if not exists dispute_status     text check (dispute_status in ('open', 'won', 'lost')),
  add column if not exists dispute_reason     text,
  add column if not exists dispute_due_at     timestamptz,
  add column if not exists payout_id          text,                       -- the Stripe payout that carried it to the bank
  add column if not exists kind               text not null default 'sale' check (kind in ('sale', 'free')),
  add column if not exists guest_name         text,                       -- free tickets only
  add column if not exists seats              jsonb not null default '[]'; -- numbered seats: [{ id, tier_id, label }]
alter table public.orders
  add column if not exists net_cents integer generated always as
    (total_cents - processing_cents - fee_cents + fee_returned_cents - refunded_cents + dispute_net_cents) stored;

alter table public.tickets
  add column if not exists code          text,
  add column if not exists tier_name     text,
  add column if not exists sku_id        text,
  add column if not exists sku_name      text,
  add column if not exists checked_in_by uuid,
  add column if not exists seat_id       text,
  add column if not exists updated_at    timestamptz not null default now();

alter table public.events
  add column if not exists settings    jsonb not null default '{}',
  add column if not exists reviewed_at timestamptz;   -- set when ENTRA approves a higher-risk event

alter table public.events drop constraint if exists events_status_check;
alter table public.events add constraint events_status_check
  check (status in ('draft', 'pending_review', 'live', 'paused', 'hidden', 'cancelled'));

create sequence if not exists public.receipt_no_seq;

-- Bring rows from the first version up to date.
update public.orders o
   set consumption = (select coalesce(jsonb_agg(jsonb_build_object('tier_id', l->>'tier_id', 'qty', (l->>'qty')::int)), '[]'::jsonb)
                        from jsonb_array_elements(o.items) l),
       ticket_plan = (select coalesce(jsonb_agg(jsonb_build_object('tier_id', l->>'tier_id', 'tier_name', l->>'tier_name',
                                     'sku_id', l->>'tier_id', 'sku_name', l->>'tier_name', 'qty', (l->>'qty')::int)), '[]'::jsonb)
                        from jsonb_array_elements(o.items) l),
       admissions  = (select coalesce(sum((l->>'qty')::int), 0) from jsonb_array_elements(o.items) l)
 where o.admissions = 0 and jsonb_array_length(o.items) > 0;
update public.orders set buyer_fee_cents = fee_cents
 where buyer_fee_cents = 0 and fee_cents > 0 and total_cents = subtotal_cents - discount_cents + fee_cents;
update public.orders set paid_at = created_at where status in ('paid', 'refunded') and paid_at is null;
update public.orders set receipt_no = nextval('public.receipt_no_seq') where status in ('paid', 'refunded') and receipt_no is null;
update public.tickets set code = upper(left(qr_hash, 10)) where code is null;

create unique index if not exists uq_tickets_code     on public.tickets (code);
create unique index if not exists uq_orders_receipt   on public.orders (receipt_no);
create unique index if not exists uq_orders_session   on public.orders (stripe_session_id) where stripe_session_id is not null;
create index if not exists idx_orders_paid_at         on public.orders (event_id, paid_at);
create index if not exists idx_holds_active_expiry    on public.ticket_holds (expires_at) where status = 'active';
create index if not exists idx_orders_payout          on public.orders (payout_id) where payout_id is not null;
create index if not exists idx_tickets_changed        on public.tickets (event_id, updated_at);
alter table public.tickets alter column code set not null;

-- Scanners ask only for tickets that changed since they last looked.
create or replace function public._touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := clock_timestamp(); return new; end; $$;
drop trigger if exists trg_tickets_touch on public.tickets;
create trigger trg_tickets_touch before update on public.tickets for each row execute function public._touch();

-- ---------- numbered seats ----------
-- One row for every seat that is reserved or sold. The primary key means a
-- seat can never belong to two orders, whatever the code above it does.
create table if not exists public.seat_claims (
  event_id uuid not null references public.events (id) on delete cascade,
  seat_id  text not null,   -- area, row and place, counted from 0: "z_1a2b3c4d:3-12"
  tier_id  text not null,
  label    text not null,   -- "Lower west, row D, seat 13"
  order_id uuid not null references public.orders (id) on delete cascade,
  primary key (event_id, seat_id)
);
create index if not exists idx_seat_claims_order on public.seat_claims (order_id);
-- And one working ticket per seat, checked again when tickets are made.
create unique index if not exists uq_tickets_seat on public.tickets (event_id, seat_id) where seat_id is not null and status <> 'void';

-- ---------- promo codes ----------
create table if not exists public.promo_codes (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  event_id   uuid references public.events (id) on delete cascade,
  code       text not null check (code = upper(code) and length(code) between 3 and 24),
  kind       text not null check (kind in ('percent', 'amount')),
  value      integer not null check (value > 0),
  max_uses   integer check (max_uses > 0),
  starts_at  timestamptz,
  ends_at    timestamptz,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, code),
  check (kind <> 'percent' or value <= 100)
);

-- ---------- scan history (drives the live gate view) ----------
create table if not exists public.scan_logs (
  id         bigint generated always as identity primary key,
  event_id   uuid not null references public.events (id) on delete cascade,
  ticket_id  uuid references public.tickets (id) on delete cascade,
  result     text not null,
  scanned_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists idx_scan_logs_event on public.scan_logs (event_id, created_at desc);
-- Scans made without a signal arrive later. client_id is made by the phone, so
-- sending the same scan twice changes nothing. admitted: the phone showed green.
alter table public.scan_logs
  add column if not exists client_id  uuid,
  add column if not exists offline    boolean not null default false,
  add column if not exists admitted   boolean not null default false,
  add column if not exists scanned_at timestamptz not null default now();
create unique index if not exists uq_scan_logs_client on public.scan_logs (client_id) where client_id is not null;
create index if not exists idx_scan_logs_ticket on public.scan_logs (ticket_id);

-- ============================================================
-- HELPERS
-- ============================================================

-- What a cart uses up. A tier uses itself. A combo uses its own
-- allocation AND the seats of every tier inside it.
create or replace function public._consumption(p_tiers jsonb, p_combos jsonb, p_items jsonb)
returns jsonb language sql stable set search_path = public as $$
  with cart as (
    select l->>'tier_id' as sku, (l->>'qty')::int as qty from jsonb_array_elements(p_items) l
  ), used as (
    select sku as id, qty from cart
    union all
    select i->>'tier_id', c.qty * (i->>'qty')::int
      from cart c
      join jsonb_array_elements(coalesce(p_combos, '[]'::jsonb)) b on b->>'id' = c.sku
      cross join lateral jsonb_array_elements(b->'items') i
  )
  select coalesce(jsonb_agg(jsonb_build_object('tier_id', id, 'qty', q) order by id), '[]'::jsonb)
    from (select id, sum(qty)::int as q from used group by id) z;
$$;

-- One entry per kind of ticket to print. Combos expand to their tiers.
create or replace function public._ticket_plan(p_tiers jsonb, p_combos jsonb, p_items jsonb)
returns jsonb language sql stable set search_path = public as $$
  with cart as (
    select l->>'tier_id' as sku, (l->>'qty')::int as qty from jsonb_array_elements(p_items) l
  ), t as (
    select x->>'id' as id, x->>'name' as name from jsonb_array_elements(coalesce(p_tiers, '[]'::jsonb)) x
  ), plan as (
    select t.id as tier_id, t.name as tier_name, t.id as sku_id, t.name as sku_name, c.qty
      from cart c join t on t.id = c.sku
    union all
    select i->>'tier_id', t.name, b->>'id', b->>'name', c.qty * (i->>'qty')::int
      from cart c
      join jsonb_array_elements(coalesce(p_combos, '[]'::jsonb)) b on b->>'id' = c.sku
      cross join lateral jsonb_array_elements(b->'items') i
      join t on t.id = i->>'tier_id'
  )
  select coalesce(jsonb_agg(to_jsonb(plan)), '[]'::jsonb) from plan;
$$;

create or replace function public._with_count(p_list jsonb, p_key text, p_counts jsonb, p_add boolean)
returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(
           t || jsonb_build_object(p_key,
             greatest(0, case when p_add then coalesce((t->>p_key)::int, 0) else 0 end
                         + coalesce((p_counts->>(t->>'id'))::int, 0)))
           order by ord), '[]'::jsonb)
    from jsonb_array_elements(coalesce(p_list, '[]'::jsonb)) with ordinality x (t, ord);
$$;

create or replace function public._recompute_held(p_event_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  select coalesce(jsonb_object_agg(tier_id, q), '{}'::jsonb) into v
    from (select tier_id, sum(qty)::int as q from public.ticket_holds
           where event_id = p_event_id and status = 'active' group by tier_id) z;
  update public.events
     set tiers  = public._with_count(tiers,  'held_count', v, false),
         combos = public._with_count(combos, 'held_count', v, false)
   where id = p_event_id;
end; $$;

drop function if exists public._bump_sold(uuid, jsonb);
create or replace function public._bump_sold(p_event_id uuid, p_consumption jsonb, p_sign integer)
returns void language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  select coalesce(jsonb_object_agg(l->>'tier_id', p_sign * (l->>'qty')::int), '{}'::jsonb) into v
    from jsonb_array_elements(p_consumption) l;
  update public.events
     set tiers  = public._with_count(tiers,  'sold_count', v, true),
         combos = public._with_count(combos, 'sold_count', v, true)
   where id = p_event_id;
end; $$;

-- Raises when any tier or combo in the cart is short. Caller holds the event lock.
create or replace function public._assert_stock(p_event_id uuid, p_consumption jsonb, p_ignore_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record; v_sku jsonb; v_held int; e public.events%rowtype;
begin
  select * into e from public.events where id = p_event_id;
  for r in select l->>'tier_id' as id, (l->>'qty')::int as qty from jsonb_array_elements(p_consumption) l loop
    v_sku := public._find_sku(e.tiers, e.combos, r.id);
    if v_sku is null then raise exception 'ENTRA_ERR:TIER_NOT_FOUND:%', r.id; end if;
    select coalesce(sum(qty), 0) into v_held from public.ticket_holds
     where event_id = p_event_id and tier_id = r.id and status = 'active'
       and order_id is distinct from p_ignore_order;
    if r.qty > coalesce((v_sku->>'capacity')::int, 0) - coalesce((v_sku->>'sold_count')::int, 0) - v_held then
      raise exception 'ENTRA_ERR:INSUFFICIENT_STOCK:%', r.id;
    end if;
  end loop;
end; $$;

-- Row letters: A to Z, then AA, AB and so on.
create or replace function public._row_name(n integer)
returns text language sql immutable set search_path = public as $$
  select case when n < 26 then chr(65 + n) else chr(64 + n / 26) || chr(65 + n % 26) end;
$$;

-- The seat behind an id, or null when the map has no such seat. Only one
-- spelling of each id is accepted, so "3-012" cannot pass for "3-12".
create or replace function public._seat(p_zones jsonb, p_id text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', p_id, 'tier_id', z->>'tier_id', 'label',
           (z->>'zone') || ', row ' || public._row_name(coalesce((z->'seats'->>'row0')::int, 0) + m[2]::int)
                        || ', seat ' || (coalesce((z->'seats'->>'seat0')::int, 1) + m[3]::int))
    from regexp_match(p_id, '^([a-z0-9_]{1,40}):(0|[1-9][0-9]{0,2})-(0|[1-9][0-9]{0,2})$') m
    join jsonb_array_elements(coalesce(p_zones, '[]'::jsonb)) z on z->>'id' = m[1]
   where jsonb_typeof(z->'seats') = 'object' and z->>'tier_id' is not null
     and m[2]::int < (z->'seats'->>'rows')::int and m[3]::int < (z->'seats'->>'cols')::int
     and not coalesce(z->'seats'->'off', '[]'::jsonb) ? (m[2] || '-' || m[3])
   limit 1;
$$;

-- Every ticket of a numbered type needs exactly one seat of that type.
create or replace function public._check_seats(p_tiers jsonb, p_zones jsonb, p_consumption jsonb, p_seats jsonb)
returns jsonb language plpgsql stable set search_path = public as $$
declare v jsonb := '[]'; s jsonb; k text; r record; v_all int := 0;
begin
  for k in select distinct x from jsonb_array_elements_text(coalesce(p_seats, '[]'::jsonb)) x order by x loop
    s := public._seat(p_zones, k);
    if s is null then raise exception 'ENTRA_ERR:SEAT_GONE'; end if;
    v := v || jsonb_build_array(s);
  end loop;
  for r in select coalesce((t->>'seated')::boolean, false) as seated,
                  (select coalesce(sum((c->>'qty')::int), 0) from jsonb_array_elements(p_consumption) c where c->>'tier_id' = t->>'id')::int as need,
                  (select count(*) from jsonb_array_elements(v) x where x->>'tier_id' = t->>'id')::int as got
             from jsonb_array_elements(p_tiers) t loop
    if r.got <> (case when r.seated then r.need else 0 end) then raise exception 'ENTRA_ERR:SEATS_NEEDED'; end if;
    v_all := v_all + r.got;
  end loop;
  if v_all <> jsonb_array_length(v) then raise exception 'ENTRA_ERR:SEAT_GONE'; end if;
  return v;
end; $$;

-- Takes the seats for one order, or refuses all of them. Caller holds the event lock.
create or replace function public._claim_seats(p_event_id uuid, p_order_id uuid, p_seats jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v text; n int;
begin
  if jsonb_array_length(coalesce(p_seats, '[]'::jsonb)) = 0 then return; end if;
  select string_agg(c.label, '; ' order by c.label) into v from public.seat_claims c
   where c.event_id = p_event_id and c.order_id <> p_order_id and c.seat_id in (select s->>'id' from jsonb_array_elements(p_seats) s);
  if v is not null then raise exception 'ENTRA_ERR:SEAT_TAKEN:%', v; end if;
  insert into public.seat_claims (event_id, seat_id, tier_id, label, order_id)
  select p_event_id, s->>'id', s->>'tier_id', s->>'label', p_order_id from jsonb_array_elements(p_seats) s
  on conflict do nothing;
  select count(*) into n from public.seat_claims where order_id = p_order_id;
  if n <> jsonb_array_length(p_seats) then raise exception 'ENTRA_ERR:SEAT_TAKEN:%', 'one of your seats'; end if;
end; $$;

-- Free plan allowance. Locks the organization row so two events of the
-- same organizer cannot both use the last free ticket.
create or replace function public._assert_plan_room(p_org_id uuid, p_need integer, p_ignore_order uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_limit int; v_used int;
begin
  select public._org_ticket_limit(p_org_id) into v_limit;
  if v_limit is null then return; end if;
  perform 1 from public.organizations where id = p_org_id for update;
  select coalesce(sum(o.admissions), 0) into v_used
    from public.orders o join public.events e on e.id = o.event_id
   where e.org_id = p_org_id and o.id is distinct from p_ignore_order
     and (o.status = 'paid' or (o.status = 'held' and o.expires_at > now()));
  if v_used + p_need > v_limit then raise exception 'ENTRA_ERR:PLAN_LIMIT'; end if;
end; $$;

-- Ten characters without look-alikes (no 0/O, 1/I/L), easy to type at a gate.
create or replace function public._new_ticket_code()
returns text language plpgsql volatile set search_path = public as $$
declare
  a constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  h text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  s text := ''; i int;
begin
  -- Skip hex positions 13 and 17 of each uuid: they are fixed, not random.
  h := left(h, 12) || substr(h, 19, 14) || substr(h, 33, 12) || substr(h, 51, 14);
  for i in 0..9 loop
    s := s || substr(a, 1 + (('x' || substr(h, 1 + i * 5, 5))::bit(20)::int % 31), 1);
  end loop;
  return s;
end; $$;

create or replace function public._sweep_event(p_event_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.ticket_holds set status = 'expired'
   where event_id = p_event_id and status = 'active' and expires_at < now();
  update public.orders set status = 'expired'
   where event_id = p_event_id and status = 'held' and expires_at < now();
  delete from public.seat_claims c using public.orders o
   where c.event_id = p_event_id and o.id = c.order_id and o.status not in ('held', 'paid');
  perform public._recompute_held(p_event_id);
end; $$;

-- Makes the tickets for a paid order. Numbered seats are handed out in order.
create or replace function public._mint_tickets(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o public.orders%rowtype; r record; i int; v_try int; v_left jsonb; v_seat jsonb; v_at int;
begin
  select * into o from public.orders where id = p_order_id;
  v_left := o.seats;
  for r in select l->>'tier_id' as tier_id, l->>'tier_name' as tier_name, l->>'sku_id' as sku_id,
                  l->>'sku_name' as sku_name, (l->>'qty')::int as qty from jsonb_array_elements(o.ticket_plan) l loop
    for i in 1..r.qty loop
      v_seat := null; v_at := null;
      select x, (n - 1)::int into v_seat, v_at from jsonb_array_elements(v_left) with ordinality y (x, n)
       where x->>'tier_id' = r.tier_id order by n limit 1;
      if v_at is not null then v_left := v_left - v_at; end if;
      v_try := 0;
      loop
        begin
          insert into public.tickets (order_id, event_id, tier_id, tier_name, sku_id, sku_name, seat_id, seat_label, qr_hash, code)
          values (o.id, o.event_id, r.tier_id, r.tier_name, r.sku_id, r.sku_name, v_seat->>'id', v_seat->>'label',
                  replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), public._new_ticket_code());
          exit;
        exception when unique_violation then
          v_try := v_try + 1;
          if v_try > 5 then raise; end if;
        end;
      end loop;
    end loop;
  end loop;
end; $$;

-- ============================================================
-- HOLD -> PAY -> TICKETS
-- ============================================================
drop function if exists public.create_ticket_hold(uuid, jsonb, text, uuid, text, text);
drop function if exists public.create_ticket_hold(uuid, jsonb, text, uuid, text, text, text);
drop function if exists public.create_ticket_hold(uuid, jsonb, text, uuid, text, text, text, text);
create or replace function public.create_ticket_hold(
  p_event_id uuid, p_items jsonb, p_seats jsonb, p_buyer_email text, p_buyer_user_id uuid,
  p_buyer_ip text, p_device_hash text, p_promo_code text, p_terms_version text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  e public.events%rowtype; g public.organizations%rowtype;
  v_cart jsonb; v_line jsonb; v_sku jsonb; v_items jsonb := '[]'; r record;
  v_cons jsonb; v_plan jsonb; v_seats jsonb; v_adm int; v_sub int := 0; v_disc int := 0;
  v_buyer_pays boolean; v_floor int; v_net int; v_total int; v_fee int; v_proc int;
  v_promo public.promo_codes%rowtype; v_uses int; v_mine int; v_n int; v_rate jsonb;
  v_id uuid := gen_random_uuid(); v_tok uuid := gen_random_uuid(); v_exp timestamptz;
begin
  select * into e from public.events where id = p_event_id and status = 'live' for update;
  if not found then raise exception 'ENTRA_ERR:EVENT_NOT_LIVE'; end if;
  if e.event_date is not null and e.event_date < now() - interval '12 hours' then
    raise exception 'ENTRA_ERR:EVENT_NOT_LIVE';
  end if;
  select * into g from public.organizations where id = e.org_id;
  if g.approval_status <> 'approved' or g.is_suspended then raise exception 'ENTRA_ERR:EVENT_NOT_LIVE'; end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ENTRA_ERR:NO_ITEMS';
  end if;
  if exists (select 1 from jsonb_array_elements(p_items) l where coalesce((l->>'qty')::int, 0) < 1) then
    raise exception 'ENTRA_ERR:BAD_QTY';
  end if;
  -- Merge repeated lines, so asking twice for one tier is checked as one request.
  select jsonb_agg(jsonb_build_object('tier_id', id, 'qty', q) order by id) into v_cart
    from (select l->>'tier_id' as id, sum((l->>'qty')::int)::int as q from jsonb_array_elements(p_items) l group by 1) z;

  for r in select l->>'tier_id' as id, (l->>'qty')::int as qty from jsonb_array_elements(v_cart) l loop
    v_sku := public._find_sku(e.tiers, e.combos, r.id);
    if v_sku is null then raise exception 'ENTRA_ERR:TIER_NOT_FOUND:%', r.id; end if;
    if r.qty > coalesce(nullif(v_sku->>'max_per_order', '')::int, e.max_tickets_per_order) then
      raise exception 'ENTRA_ERR:PER_ORDER_CAP';
    end if;
    v_line := jsonb_build_object('tier_id', r.id, 'tier_name', coalesce(v_sku->>'name', 'Ticket'), 'qty', r.qty,
      'unit_price_sen', (v_sku->>'price_cents')::int, 'line_total_sen', r.qty * (v_sku->>'price_cents')::int);
    v_items := v_items || jsonb_build_array(v_line);
    v_sub := v_sub + r.qty * (v_sku->>'price_cents')::int;
  end loop;

  v_cons := public._consumption(e.tiers, e.combos, v_cart);
  v_plan := public._ticket_plan(e.tiers, e.combos, v_cart);
  select coalesce(sum((l->>'qty')::int), 0) into v_adm from jsonb_array_elements(v_plan) l;
  if v_adm < 1 then raise exception 'ENTRA_ERR:NO_ITEMS'; end if;
  if v_adm > e.max_tickets_per_order then raise exception 'ENTRA_ERR:PER_ORDER_CAP'; end if;
  v_seats := public._check_seats(e.tiers, e.seatmap_zones, v_cons, p_seats);

  perform public._sweep_event(p_event_id);

  select coalesce(sum(admissions), 0) into v_mine from public.orders
   where event_id = p_event_id and status in ('held', 'paid') and kind = 'sale'
     and ((p_buyer_user_id is not null and buyer_user_id = p_buyer_user_id) or lower(buyer_email) = lower(p_buyer_email));
  if v_mine + v_adm > e.max_tickets_per_user then raise exception 'ENTRA_ERR:PER_USER_CAP'; end if;

  -- Unpaid holds from one network. Mobile networks share addresses, so this
  -- is deliberately generous and ignores people who paid.
  if p_buyer_ip is not null then
    select count(*) into v_n from public.orders
     where event_id = p_event_id and buyer_ip = p_buyer_ip and status = 'held';
    if v_n >= 10 then raise exception 'ENTRA_ERR:IP_VELOCITY'; end if;
  end if;

  perform public._assert_stock(p_event_id, v_cons, null);
  perform public._assert_plan_room(e.org_id, v_adm, null);

  v_rate := public.org_fee_rate(e.org_id);
  v_buyer_pays := coalesce(e.settings->>'fee_payer', 'buyer') <> 'organizer';
  -- Card payments have a floor of RM 2.00. When the organizer pays the fees, a
  -- discount also stops before the fees would eat the whole ticket price.
  v_floor := case when v_buyer_pays then 200 else greatest(200,
    ceil(((v_rate->>'per_ticket')::numeric * v_adm + (v_rate->>'card_fixed')::numeric) * 10000
         / (10000 - (v_rate->>'bps')::numeric - (v_rate->>'card_bps')::numeric))::int + 2) end;

  if coalesce(trim(p_promo_code), '') <> '' then
    select * into v_promo from public.promo_codes
     where org_id = e.org_id and code = upper(trim(p_promo_code)) and active
       and (event_id is null or event_id = p_event_id)
       and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now())
     for update;
    if not found or not public._org_feature(e.org_id, 'promo_codes') then raise exception 'ENTRA_ERR:PROMO_INVALID'; end if;
    if v_promo.max_uses is not null then
      select count(*) into v_uses from public.orders
       where promo_code_id = v_promo.id and (status = 'paid' or (status = 'held' and expires_at > now()));
      if v_uses >= v_promo.max_uses then raise exception 'ENTRA_ERR:PROMO_USED_UP'; end if;
    end if;
    v_disc := case v_promo.kind when 'percent' then floor(v_sub * v_promo.value / 100.0)::int else v_promo.value end;
    v_disc := greatest(0, least(v_disc, v_sub - v_floor));
  end if;

  v_net := v_sub - v_disc;
  v_fee := ceil(v_net * (v_rate->>'bps')::numeric / 10000)::int + (v_rate->>'per_ticket')::int * v_adm;
  if v_buyer_pays then
    -- The booking fee covers ENTRA's cut and Stripe's standard card fee, so
    -- the organizer receives the full ticket price.
    v_total := ceil((v_net + v_fee + (v_rate->>'card_fixed')::numeric) * 10000 / (10000 - (v_rate->>'card_bps')::numeric))::int;
    v_proc  := v_total - v_net - v_fee;
  else
    v_total := v_net;
    v_proc  := ceil(v_total * (v_rate->>'card_bps')::numeric / 10000)::int + (v_rate->>'card_fixed')::int;
    -- A price set below the fees never costs the organizer money: ENTRA takes less.
    v_fee   := greatest(0, least(v_fee, v_total - v_proc));
  end if;
  v_exp := now() + make_interval(mins => e.hold_minutes);

  insert into public.orders (id, access_token, event_id, buyer_user_id, buyer_email, buyer_ip, buyer_device_hash,
    items, consumption, ticket_plan, seats, admissions, subtotal_cents, discount_cents, promo_code_id, promo_code,
    fee_cents, processing_cents, buyer_fee_cents, fee_paid_by, fee_label, total_cents, terms_version, status, expires_at)
  values (v_id, v_tok, p_event_id, p_buyer_user_id, lower(p_buyer_email), p_buyer_ip, p_device_hash,
    v_items, v_cons, v_plan, v_seats, v_adm, v_sub, v_disc, v_promo.id, v_promo.code,
    v_fee, v_proc, v_total - v_net, case when v_buyer_pays then 'buyer' else 'organizer' end,
    coalesce(nullif(e.settings->>'fee_label', ''), 'Booking fee'), v_total, p_terms_version, 'held', v_exp);

  insert into public.ticket_holds (event_id, tier_id, order_id, buyer_user_id, buyer_email, qty, expires_at)
  select p_event_id, l->>'tier_id', v_id, p_buyer_user_id, lower(p_buyer_email), (l->>'qty')::int, v_exp
    from jsonb_array_elements(v_cons) l;
  perform public._claim_seats(p_event_id, v_id, v_seats);
  perform public._recompute_held(p_event_id);

  return jsonb_build_object('order_id', v_id, 'access_token', v_tok, 'expires_at', v_exp, 'items', v_items, 'seats', v_seats,
    'subtotal_cents', v_sub, 'discount_cents', v_disc, 'buyer_fee_cents', v_total - v_net, 'total_cents', v_total);
end; $$;

-- Stripe keeps a payment page open for at least 30 minutes. Once the buyer
-- presses Pay, the seats stay reserved for that whole window. Once only.
create or replace function public.start_payment_window(p_order_id uuid, p_seconds integer)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_event uuid; o public.orders%rowtype;
begin
  select event_id into v_event from public.orders where id = p_order_id;
  if not found then raise exception 'ENTRA_ERR:ORDER_NOT_FOUND'; end if;
  perform 1 from public.events where id = v_event for update;
  select * into o from public.orders where id = p_order_id for update;
  if o.status <> 'held' or o.expires_at < now() then raise exception 'ENTRA_ERR:HOLD_EXPIRED'; end if;
  if o.payment_started_at is not null then return o.expires_at; end if;
  o.expires_at := now() + make_interval(secs => p_seconds);
  update public.orders set payment_started_at = now(), expires_at = o.expires_at where id = p_order_id;
  update public.ticket_holds set expires_at = o.expires_at where order_id = p_order_id and status = 'active';
  return o.expires_at;
end; $$;

create or replace function public.release_ticket_holds(p_order_id uuid, p_new_status text)
returns text language plpgsql security definer set search_path = public as $$
declare v_event uuid; v_status text;
begin
  if p_new_status not in ('expired', 'cancelled') then raise exception 'ENTRA_ERR:BAD_STATUS'; end if;
  select event_id into v_event from public.orders where id = p_order_id;
  if not found then return 'order_not_found'; end if;
  perform 1 from public.events where id = v_event for update;
  select status into v_status from public.orders where id = p_order_id for update;
  if v_status <> 'held' then return 'already_released'; end if;
  update public.orders set status = p_new_status where id = p_order_id;
  update public.ticket_holds set status = 'released' where order_id = p_order_id and status = 'active';
  delete from public.seat_claims where order_id = p_order_id;
  perform public._recompute_held(v_event);
  return 'released';
end; $$;

-- Called only after Stripe confirms the money. Safe to call twice.
drop function if exists public.convert_holds_to_tickets(uuid, text, text, jsonb);
create or replace function public.convert_holds_to_tickets(
  p_order_id uuid, p_session_id text, p_payment_intent_id text, p_amount_cents integer
) returns text language plpgsql security definer set search_path = public as $$
declare v_event uuid; e public.events%rowtype; o public.orders%rowtype;
begin
  select event_id into v_event from public.orders where id = p_order_id;
  if not found then return 'order_not_found'; end if;
  select * into e from public.events where id = v_event for update;
  select * into o from public.orders where id = p_order_id for update;
  -- Organizers own their Stripe account, so they could make a payment page of
  -- their own that names someone's order. Only the page ENTRA made counts.
  if o.stripe_session_id is distinct from p_session_id then return 'session_mismatch'; end if;
  if o.status in ('paid', 'refunded') then return 'already_processed'; end if;

  update public.orders set stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id) where id = p_order_id;
  if p_amount_cents is distinct from o.total_cents then return 'amount_mismatch'; end if;
  if e.status = 'cancelled' then return 'event_cancelled'; end if;

  -- The hold lapsed before the money arrived: take the seats again, or refund.
  if not exists (select 1 from public.ticket_holds where order_id = p_order_id and status = 'active') then
    perform public._sweep_event(v_event);
    begin
      perform public._assert_stock(v_event, o.consumption, p_order_id);
      perform public._assert_plan_room(e.org_id, o.admissions, p_order_id);
      perform public._claim_seats(v_event, p_order_id, o.seats);
    exception when raise_exception then
      if sqlerrm like 'ENTRA_ERR:%' then return 'insufficient_stock'; end if;
      raise;
    end;
  end if;

  update public.ticket_holds set status = 'converted' where order_id = p_order_id;
  update public.orders set status = 'paid', paid_at = now(), receipt_no = nextval('public.receipt_no_seq') where id = p_order_id;
  perform public._bump_sold(v_event, o.consumption, 1);
  perform public._recompute_held(v_event);

  perform public._mint_tickets(p_order_id);
  return 'fulfilled';
end; $$;

-- Records a refund that Stripe already accepted: voids tickets, returns stock.
create or replace function public.mark_order_refunded(p_order_id uuid, p_refund_id text, p_by text)
returns text language plpgsql security definer set search_path = public as $$
declare v_event uuid; o public.orders%rowtype;
begin
  select event_id into v_event from public.orders where id = p_order_id;
  if not found then return 'order_not_found'; end if;
  perform 1 from public.events where id = v_event for update;
  select * into o from public.orders where id = p_order_id for update;
  if o.status = 'refunded' then return 'already_refunded'; end if;
  -- A dispute the organizer lost already took the money, so it is counted
  -- there. ENTRA gives its cut back only for refunds made through ENTRA.
  update public.orders set status = 'refunded', refunded_at = now(), refund_id = p_refund_id, refunded_by = p_by,
         refunded_cents = case when p_by = 'dispute_lost' then refunded_cents else total_cents end,
         fee_returned_cents = case when p_by in ('dispute_lost', 'stripe_dashboard') then 0 else fee_cents end
   where id = p_order_id;
  if o.status = 'paid' then
    update public.tickets set status = 'void' where order_id = p_order_id;
    perform public._bump_sold(v_event, o.consumption, -1);
  end if;
  update public.ticket_holds set status = 'released' where order_id = p_order_id and status = 'active';
  delete from public.seat_claims where order_id = p_order_id;
  perform public._recompute_held(v_event);
  return 'refunded';
end; $$;

drop function if exists public.expire_stale_holds(uuid);
create or replace function public.expire_stale_holds(p_event_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select distinct event_id as id from public.ticket_holds
            where status = 'active' and expires_at < now() and (p_event_id is null or event_id = p_event_id) order by 1 loop
    perform 1 from public.events where id = r.id for update;
    perform public._sweep_event(r.id);
    n := n + 1;
  end loop;
  return n;
end; $$;

-- Organizer edits prices or capacity while people are buying. Sold counts
-- always come from the locked row, never from the browser.
drop function if exists public.save_event_inventory(uuid, uuid, jsonb, jsonb);
create or replace function public.save_event_inventory(p_event_id uuid, p_org_id uuid, p_tiers jsonb, p_combos jsonb, p_zones jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e public.events%rowtype; r record; v_new jsonb; v_seat text;
begin
  select * into e from public.events where id = p_event_id and org_id = p_org_id for update;
  if not found then raise exception 'ENTRA_ERR:EVENT_NOT_FOUND'; end if;
  perform public._sweep_event(p_event_id);
  select * into e from public.events where id = p_event_id;
  -- A seat somebody holds must keep its place, its name and its ticket type.
  select c.label into v_seat from public.seat_claims c cross join lateral (select public._seat(p_zones, c.seat_id) as s) n
   where c.event_id = p_event_id and (n.s is null or n.s->>'tier_id' <> c.tier_id or n.s->>'label' <> c.label) order by c.label limit 1;
  if v_seat is not null then raise exception 'ENTRA_ERR:SEAT_IN_USE:%', v_seat; end if;
  for r in select x->>'id' as id, x->>'name' as name, coalesce((x->>'seated')::boolean, false) as seated,
                  coalesce((x->>'sold_count')::int, 0) + coalesce((x->>'held_count')::int, 0) as used
             from jsonb_array_elements(e.tiers || e.combos) x loop
    v_new := public._find_sku(p_tiers, p_combos, r.id);
    if r.used > 0 and v_new is null then raise exception 'ENTRA_ERR:SKU_IN_USE:%', r.name; end if;
    if v_new is not null and (v_new->>'capacity')::int < r.used then
      raise exception 'ENTRA_ERR:CAPACITY_BELOW_SOLD:%', r.name || ' (' || r.used || ')';
    end if;
    if r.used > 0 and coalesce((v_new->>'seated')::boolean, false) <> r.seated then raise exception 'ENTRA_ERR:SEATING_LOCKED:%', r.name; end if;
  end loop;
  update public.events set seatmap_zones = p_zones,
    tiers  = (select coalesce(jsonb_agg(x || jsonb_build_object('sold_count', coalesce((public._find_sku(e.tiers, '[]', x->>'id')->>'sold_count')::int, 0), 'held_count', 0) order by o), '[]'::jsonb) from jsonb_array_elements(p_tiers) with ordinality y (x, o)),
    combos = (select coalesce(jsonb_agg(x || jsonb_build_object('sold_count', coalesce((public._find_sku(e.combos, '[]', x->>'id')->>'sold_count')::int, 0), 'held_count', 0) order by o), '[]'::jsonb) from jsonb_array_elements(p_combos) with ordinality y (x, o))
   where id = p_event_id;
  perform public._recompute_held(p_event_id);
  return (select to_jsonb(ev) from public.events ev where id = p_event_id);
end; $$;

-- ============================================================
-- FREE TICKETS for guests, sponsors and crew. They use real seats and
-- count towards every limit, so they can never oversell a room.
-- At most 10% of an event, and at least 10.
-- ============================================================
create or replace function public.issue_free_tickets(p_event_id uuid, p_org_id uuid, p_tier_id text, p_qty integer, p_seats jsonb, p_email text, p_name text, p_by text)
returns uuid language plpgsql security definer set search_path = public as $$
declare e public.events%rowtype; g public.organizations%rowtype; v_sku jsonb; v_cons jsonb; v_seats jsonb; v_id uuid := gen_random_uuid(); v_max int; v_used int;
begin
  select * into e from public.events where id = p_event_id and org_id = p_org_id for update;
  if not found then raise exception 'ENTRA_ERR:EVENT_NOT_FOUND'; end if;
  select * into g from public.organizations where id = p_org_id;
  if e.status not in ('live', 'paused') or g.approval_status <> 'approved' or g.is_suspended then raise exception 'ENTRA_ERR:NOT_PUBLISHED'; end if;
  if p_qty is null or p_qty < 1 or p_qty > 20 then raise exception 'ENTRA_ERR:BAD_QTY'; end if;
  v_sku := public._find_sku(e.tiers, '[]', p_tier_id);
  if v_sku is null then raise exception 'ENTRA_ERR:TIER_NOT_FOUND:%', p_tier_id; end if;
  v_cons := jsonb_build_array(jsonb_build_object('tier_id', p_tier_id, 'qty', p_qty));
  v_seats := public._check_seats(e.tiers, e.seatmap_zones, v_cons, p_seats);
  perform public._sweep_event(p_event_id);
  select greatest(10, floor(coalesce(sum((t->>'capacity')::int), 0) * 0.1))::int into v_max from jsonb_array_elements(e.tiers) t;
  select coalesce(sum(admissions), 0) into v_used from public.orders where event_id = p_event_id and kind = 'free' and status = 'paid';
  if v_used + p_qty > v_max then raise exception 'ENTRA_ERR:FREE_LIMIT:%', v_max; end if;
  perform public._assert_stock(p_event_id, v_cons, null);
  perform public._assert_plan_room(p_org_id, p_qty, null);

  insert into public.orders (id, event_id, buyer_email, guest_name, kind, items, consumption, ticket_plan, seats, admissions, status, paid_at, expires_at)
  values (v_id, p_event_id, lower(p_email), p_name, 'free',
    jsonb_build_array(jsonb_build_object('tier_id', p_tier_id, 'tier_name', v_sku->>'name', 'qty', p_qty, 'unit_price_sen', 0, 'line_total_sen', 0)),
    v_cons, public._ticket_plan(e.tiers, '[]', v_cons), v_seats, p_qty, 'paid', now(), now());
  perform public._claim_seats(p_event_id, v_id, v_seats);
  perform public._bump_sold(p_event_id, v_cons, 1);
  perform public._recompute_held(p_event_id);
  perform public._mint_tickets(v_id);
  return v_id;
end; $$;

-- Every seat that cannot be chosen right now, grouped by area.
create or replace function public.taken_seats(p_event_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(zone, list), '{}'::jsonb) from (
    select split_part(c.seat_id, ':', 1) as zone, jsonb_agg(split_part(c.seat_id, ':', 2)) as list
      from public.seat_claims c join public.orders o on o.id = c.order_id
     where c.event_id = p_event_id and (o.status = 'paid' or (o.status = 'held' and o.expires_at > now())) group by 1) z;
$$;

-- ============================================================
-- GATE CHECK-IN: one ticket, one entry
--   p_tiers   ticket types this door lets in (null = all of them)
--   p_scan    { id, at, offline }: id is made by the phone, so a scan that is
--             sent twice counts once. offline: the phone already let them in.
-- ============================================================
drop function if exists public.checkin_ticket(uuid, uuid, text, uuid);
create or replace function public.checkin_ticket(p_event_id uuid, p_org_id uuid, p_code text, p_user uuid, p_tiers jsonb, p_scan jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v text := regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'); t record; v_id uuid; v_at timestamptz; v_res text; v_log public.scan_logs%rowtype;
        v_scan uuid := nullif(p_scan->>'id', '')::uuid; v_off boolean := coalesce((p_scan->>'offline')::boolean, false);
        v_when timestamptz := least(now(), greatest(now() - interval '3 days', coalesce((p_scan->>'at')::timestamptz, now())));
begin
  select k.*, ev.title, ev.org_id, o.buyer_email into t
    from public.tickets k join public.events ev on ev.id = k.event_id join public.orders o on o.id = k.order_id
   where case when length(v) >= 32 then k.qr_hash = lower(v) else k.code = upper(v) end;
  if not found or t.org_id <> p_org_id then
    insert into public.scan_logs (event_id, result, scanned_by, client_id, offline, admitted, scanned_at)
    values (p_event_id, 'INVALID', p_user, v_scan, v_off, v_off, v_when) on conflict do nothing;
    return jsonb_build_object('result', 'INVALID', 'reason', 'This ticket is not in our records.');
  end if;

  if v_scan is not null then
    select * into v_log from public.scan_logs where client_id = v_scan and ticket_id = t.id;
    if found then
      -- The answer to the first try was lost on the way, so the phone decided by itself.
      if v_off and not v_log.admitted then update public.scan_logs set admitted = true, offline = true where id = v_log.id; end if;
      v_res := v_log.result; v_at := t.used_at;
    end if;
  end if;
  if v_res is null then
    if t.event_id <> p_event_id then v_res := 'WRONG_EVENT';
    elsif t.status = 'void' then v_res := 'VOID';
    elsif not v_off and t.status = 'valid' and jsonb_typeof(p_tiers) = 'array' and not p_tiers ? coalesce(t.tier_id, '') then v_res := 'WRONG_DOOR';
    else
      update public.tickets set checked_in = true, status = 'used', used_at = v_when, checked_in_by = p_user
       where id = t.id and status = 'valid' and not checked_in returning id, used_at into v_id, v_at;
      v_res := case when v_id is not null then 'VALID' else 'DUPLICATE' end;
      if v_id is null then select used_at into v_at from public.tickets where id = t.id; end if;
    end if;
    insert into public.scan_logs (event_id, ticket_id, result, scanned_by, client_id, offline, admitted, scanned_at)
    values (p_event_id, t.id, v_res, p_user, v_scan, v_off, v_off or v_res = 'VALID', v_when) on conflict do nothing;
    -- The same scan arrived twice at the same moment: the first answer counts.
    if not found then select coalesce(max(result), v_res) into v_res from public.scan_logs where client_id = v_scan and ticket_id = t.id; end if;
  end if;
  return jsonb_build_object('result', v_res, 'ticket', jsonb_build_object('event', t.title, 'tier', coalesce(t.tier_name, 'Admission'),
    'combo', case when t.sku_id is distinct from t.tier_id then t.sku_name end,
    'seat', t.seat_label, 'code', t.code, 'used_at', v_at, 'buyer', t.buyer_email));
end; $$;

-- Scans a phone made without a signal, oldest first.
create or replace function public.sync_scans(p_event_id uuid, p_org_id uuid, p_user uuid, p_scans jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb; r jsonb; v_done jsonb := '[]'; v_twice int := 0;
begin
  for s in select x from jsonb_array_elements(p_scans) x order by x->>'at' loop
    r := public.checkin_ticket(p_event_id, p_org_id, s->>'code', p_user, null, jsonb_build_object('id', s->>'id', 'at', s->>'at', 'offline', true));
    v_done := v_done || jsonb_build_array(s->>'id');
    if r->>'result' <> 'VALID' then v_twice := v_twice + 1; end if;
  end loop;
  return jsonb_build_object('done', v_done, 'refused', v_twice);
end; $$;

-- The list a phone keeps so it can check tickets without a signal. It holds
-- shortened fingerprints, never the QR or the code, so a lost phone cannot
-- be used to make tickets. Each row: [id, qr, code, type, seat, state, used at]
create or replace function public.gate_list(p_event_id uuid, p_since timestamptz, p_after uuid, p_limit integer)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_array(k.id,
           left(encode(sha256(convert_to(k.qr_hash, 'UTF8')), 'hex'), 16),
           left(encode(sha256(convert_to(p_event_id::text || ':' || k.code, 'UTF8')), 'hex'), 10),
           k.tier_id, k.seat_label, case k.status when 'valid' then 0 when 'used' then 1 else 2 end,
           case when k.used_at is not null then floor(extract(epoch from k.used_at))::bigint end) order by k.id), '[]'::jsonb)
    from (select * from public.tickets where event_id = p_event_id and (p_since is null or updated_at >= p_since)
             and (p_after is null or id > p_after) order by id limit p_limit) k;
$$;
-- ============================================================
-- ENTRA: 003_roles_plans.sql
-- Plans, merchant feature switches, staff, contracts, sales leads,
-- venues, email queue, accepted terms and ENTRA's own numbers.
-- Safe to run more than once.
-- ============================================================

create table if not exists public.plans (
  id                  text primary key,
  name                text not null,
  monthly_price_cents integer not null default 0,
  yearly_price_cents  integer not null default 0,   -- the whole year, paid once
  fee_bps             integer not null check (fee_bps between 0 and 5000),   -- 100 = 1%
  fee_fixed_cents     integer not null default 0 check (fee_fixed_cents between 0 and 5000),
  ticket_limit        integer,                      -- null = unlimited, counted over the account's life
  features            jsonb not null default '{}'
);
-- Starting prices. Change them later in the admin console under Plans.
insert into public.plans (id, name, monthly_price_cents, yearly_price_cents, fee_bps, fee_fixed_cents, ticket_limit, features) values
  ('free',       'Free',       0,    0,      2000, 200, 100,  '{"scanner":true,"venues":true,"seats":true,"free_tickets":true,"staff":false,"analytics":false,"reports":false,"promo_codes":false}'),
  ('premium',    'Premium',    9900, 108000, 500,  150, null, '{"scanner":true,"venues":true,"seats":true,"free_tickets":true,"staff":true,"analytics":true,"reports":true,"promo_codes":true}'),
  ('enterprise', 'Enterprise', 0,    0,      500,  150, null, '{"scanner":true,"venues":true,"seats":true,"free_tickets":true,"staff":true,"analytics":true,"reports":true,"promo_codes":true}')
on conflict (id) do nothing;

alter table public.organizations
  add column if not exists plan_id                text not null default 'free' references public.plans (id),
  add column if not exists feature_overrides      jsonb not null default '{}',
  add column if not exists custom_ticket_limit    integer,   -- null = use plan, -1 = unlimited
  add column if not exists custom_fee_bps         integer check (custom_fee_bps between 0 and 5000),
  add column if not exists custom_fee_fixed_cents integer check (custom_fee_fixed_cents between 0 and 5000),
  add column if not exists stripe_customer_id     text,
  add column if not exists stripe_subscription_id text,
  add column if not exists plan_status            text,
  add column if not exists plan_interval          text check (plan_interval in ('month', 'year')),
  add column if not exists plan_chosen_at         timestamptz,   -- picked Free or Premium during setup
  add column if not exists payouts_on_hold        boolean not null default false,
  add column if not exists plan_renews_at         timestamptz,
  add column if not exists approved_at            timestamptz,
  add column if not exists owner_email            text;

create unique index if not exists uq_org_stripe_account on public.organizations (stripe_account_id) where stripe_account_id is not null;
create index if not exists idx_org_owner on public.organizations (owner_user_id);

-- ---------- staff ----------
create table if not exists public.org_members (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  email      text not null,
  user_id    uuid references auth.users (id) on delete cascade,
  role       text not null check (role in ('manager', 'finance', 'gate')),
  created_at timestamptz not null default now(),
  unique (org_id, email)
);
alter table public.org_members drop constraint if exists org_members_role_check;
alter table public.org_members add constraint org_members_role_check check (role in ('manager', 'finance', 'gate'));
create index if not exists idx_members_user on public.org_members (user_id);
create index if not exists idx_members_email on public.org_members (email) where user_id is null;

-- ---------- negotiated pricing ----------
create table if not exists public.contracts (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid references public.organizations (id) on delete cascade,
  inquiry_id      uuid references public.inquiries (id) on delete set null,
  title           text not null,
  pricing_model   text not null check (pricing_model in ('flat', 'volume', 'cost_plus')),
  fee_bps         integer not null default 0 check (fee_bps between 0 and 5000),
  fee_fixed_cents integer not null default 0 check (fee_fixed_cents between 0 and 5000),
  card_bps        integer not null default 0 check (card_bps between 0 and 1000),          -- cost_plus: the client's
  card_fixed_cents integer not null default 0 check (card_fixed_cents between 0 and 1000),  -- own Stripe card rate
  volume_tiers    jsonb not null default '[]',
  starts_at       timestamptz not null default now(),
  ends_at         timestamptz,
  status          text not null default 'draft' check (status in ('draft', 'active', 'ended')),
  notes           text,
  created_by      text,
  created_at      timestamptz not null default now()
);
create unique index if not exists uq_contract_active on public.contracts (org_id) where status = 'active';

-- ---------- sales pipeline ----------
alter table public.inquiries
  add column if not exists phone      text,
  add column if not exists country    text,
  add column if not exists org_id     uuid references public.organizations (id) on delete set null,
  add column if not exists topic      text,
  add column if not exists notes      text;
alter table public.inquiries drop constraint if exists inquiries_status_check;
alter table public.inquiries add constraint inquiries_status_check
  check (status in ('new', 'contacted', 'qualified', 'won', 'lost', 'closed'));

create table if not exists public.call_logs (
  id         uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references public.inquiries (id) on delete cascade,
  outcome    text not null check (outcome in ('answered', 'no_answer', 'voicemail', 'wrong_number', 'do_not_call')),
  notes      text,
  called_by  text,
  created_at timestamptz not null default now()
);

-- ---------- saved venues with seat maps ----------
create table if not exists public.venues (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.organizations (id) on delete cascade,
  name          text not null,
  city          text,
  seatmap_url   text,
  seatmap_zones jsonb not null default '[]',
  updated_at    timestamptz not null default now()
);
create index if not exists idx_venues_org on public.venues (org_id);

-- ---------- email queue ----------
create table if not exists public.email_outbox (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null,
  dedupe_key text unique,
  recipient  text not null,
  ref_id     uuid,
  status     text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  attempts   integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  next_attempt_at timestamptz not null default now()
);
create index if not exists idx_outbox_status on public.email_outbox (status, next_attempt_at);

-- Hands out emails that still need sending. Each row goes to one worker only,
-- and waits longer after every failure (2 min, 10 min, 1 h, 6 h, 24 h).
create or replace function public.claim_emails(p_limit integer, p_force boolean)
returns setof public.email_outbox language sql security definer set search_path = public as $$
  update public.email_outbox m
     set status = 'queued', attempts = m.attempts + 1,
         next_attempt_at = now() + (array[interval '2 min', interval '10 min', interval '1 hour', interval '6 hours', interval '24 hours'])[least(m.attempts + 1, 5)]
   where m.id in (
     select id from public.email_outbox
      where kind in ('ticket', 'refund', 'merchant_approved') and status <> 'sent' and attempts between 1 and 7
        and (next_attempt_at <= now() or (p_force and status = 'failed'))
      order by created_at limit p_limit for update skip locked)
  returning m.*;
$$;

-- ---------- who accepted which terms, and when ----------
create table if not exists public.consents (
  id          bigint generated always as identity primary key,
  user_id     uuid references auth.users (id) on delete set null,
  email       text not null,
  portal      text not null check (portal in ('buyer', 'merchant', 'staff')),
  version     text not null,
  ip          text,
  user_agent  text,
  documents   text[] not null default '{}',   -- terms, privacy, merchant_sales_agreement
  accepted_at timestamptz not null default now(),
  unique (user_id, portal, version)
);
alter table public.consents add column if not exists documents text[] not null default '{}';
alter table public.consents drop constraint if exists consents_portal_check;
alter table public.consents add constraint consents_portal_check check (portal in ('buyer', 'merchant', 'staff'));

-- ---------- rate limits ----------
create table if not exists public.rate_hits (
  key text not null, window_start timestamptz not null, hits integer not null default 1,
  primary key (key, window_start)
);
create or replace function public.hit_rate_limit(p_key text, p_max integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds); n int;
begin
  insert into public.rate_hits values (p_key, w, 1)
  on conflict (key, window_start) do update set hits = rate_hits.hits + 1 returning hits into n;
  return n <= p_max;
end; $$;

-- ---------- small shared settings, and when each connection was last heard from ----------
create table if not exists public.system_state (
  key text primary key, value jsonb not null default '{}', updated_at timestamptz not null default now()
);
-- Stripe's standard Malaysian card fee: 3% + RM 1.00. Used to work out the
-- booking fee when buyers cover the fees. Change it under Plans if Stripe does.
insert into public.system_state (key, value) values ('card_rate', '{"bps":300,"fixed":100}') on conflict (key) do nothing;

-- First visit to the merchant area creates one workspace, even if two
-- pages ask at the same moment.
create or replace function public.ensure_org(p_user_id uuid, p_name text, p_email text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  perform pg_advisory_xact_lock(hashtext('ensure_org:' || p_user_id::text));
  select id into v from public.organizations where owner_user_id = p_user_id order by created_at limit 1;
  if v is null then
    insert into public.organizations (owner_user_id, name, owner_email) values (p_user_id, p_name, lower(p_email)) returning id into v;
  else
    update public.organizations set owner_email = lower(p_email) where id = v and owner_email is distinct from lower(p_email);
  end if;
  return v;
end; $$;

-- ============================================================
-- PLAN RULES (used inside checkout, so the browser cannot skip them)
-- ============================================================
create or replace function public._org_ticket_limit(p_org_id uuid)
returns integer language sql stable security definer set search_path = public as $$
  select case when o.custom_ticket_limit = -1 then null
              when o.custom_ticket_limit is not null then o.custom_ticket_limit
              else p.ticket_limit end
    from public.organizations o join public.plans p on p.id = o.plan_id where o.id = p_org_id;
$$;

create or replace function public._org_feature(p_org_id uuid, p_feature text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(((p.features || o.feature_overrides)->>p_feature)::boolean, false)
    from public.organizations o join public.plans p on p.id = o.plan_id where o.id = p_org_id;
$$;

create or replace function public.org_tickets_used(p_org_id uuid)
returns integer language sql stable security definer set search_path = public as $$
  select coalesce(sum(o.admissions), 0)::int from public.orders o join public.events e on e.id = o.event_id
   where e.org_id = p_org_id and o.status = 'paid';
$$;

-- The one place that decides ENTRA's cut. Active contract first, then a
-- custom rate, then the plan. Also returns the card rate used to work out
-- how much Stripe will take from the organizer.
create or replace function public.org_fee_rate(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c public.contracts%rowtype; v jsonb; n int; o public.organizations%rowtype; p public.plans%rowtype;
        v_card jsonb; v_bps int; v_fix int; v_model text;
begin
  select value into v_card from public.system_state where key = 'card_rate';
  v_card := jsonb_build_object('card_bps', coalesce((v_card->>'bps')::int, 300), 'card_fixed', coalesce((v_card->>'fixed')::int, 100));

  select * into c from public.contracts where org_id = p_org_id and status = 'active'
     and starts_at <= now() and (ends_at is null or ends_at > now());
  if found then
    v_model := c.pricing_model; v_bps := c.fee_bps; v_fix := c.fee_fixed_cents;
    if c.pricing_model = 'cost_plus' then
      -- The client has its own card rate with Stripe. ENTRA adds a margin on top.
      v_card := jsonb_build_object('card_bps', c.card_bps, 'card_fixed', c.card_fixed_cents);
    elsif c.pricing_model = 'volume' then
      select coalesce(sum(r.admissions), 0) into n from public.orders r join public.events e on e.id = r.event_id
       where e.org_id = p_org_id and r.status = 'paid' and r.kind = 'sale' and r.paid_at >= date_trunc('month', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur';
      select t into v from jsonb_array_elements(c.volume_tiers) t where (t->>'min')::int <= n order by (t->>'min')::int desc limit 1;
      if v is not null then v_bps := (v->>'fee_bps')::int; v_fix := (v->>'fee_fixed_cents')::int; end if;
    end if;
  else
    select * into o from public.organizations where id = p_org_id;
    select * into p from public.plans where id = o.plan_id;
    v_model := 'plan'; v_bps := coalesce(o.custom_fee_bps, p.fee_bps); v_fix := coalesce(o.custom_fee_fixed_cents, p.fee_fixed_cents);
  end if;
  return jsonb_build_object('model', v_model, 'bps', v_bps, 'per_ticket', v_fix) || v_card;
end; $$;

-- What ENTRA earned from each merchant between two dates.
create or replace function public.admin_fees(p_from timestamptz, p_to timestamptz)
returns table (org_id uuid, name text, plan_id text, orders bigint, tickets bigint, paid_cents bigint, fee_cents bigint)
language sql stable security definer set search_path = public as $$
  select g.id, g.name, g.plan_id, count(*) filter (where o.status = 'paid'), coalesce(sum(o.admissions) filter (where o.status = 'paid'), 0)::bigint,
         coalesce(sum(o.total_cents) filter (where o.status = 'paid'), 0)::bigint, coalesce(sum(o.fee_cents - o.fee_returned_cents), 0)::bigint
    from public.orders o join public.events e on e.id = o.event_id join public.organizations g on g.id = e.org_id
   where o.status in ('paid', 'refunded') and o.kind = 'sale' and o.paid_at >= p_from and o.paid_at < p_to
   group by g.id, g.name, g.plan_id order by 7 desc;
$$;

create or replace function public.admin_overview()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'gross_volume_cents',      (select coalesce(sum(total_cents), 0) from public.orders where status = 'paid'),
    'platform_fees_cents',     (select coalesce(sum(fee_cents - fee_returned_cents), 0) from public.orders where status in ('paid', 'refunded')),
    'fees30_cents',            (select coalesce(sum(fee_cents - fee_returned_cents), 0) from public.orders where status in ('paid', 'refunded') and paid_at > now() - interval '30 days'),
    'mrr_cents',               (select coalesce(sum(case when o.plan_interval = 'year' then p.yearly_price_cents / 12 else p.monthly_price_cents end), 0)
                                  from public.organizations o join public.plans p on p.id = o.plan_id where o.stripe_subscription_id is not null),
    'paid_orders',             (select count(*) from public.orders where status = 'paid' and kind = 'sale'),
    'held_orders',             (select count(*) from public.orders where status = 'held' and expires_at > now()),
    'refunded_orders',         (select count(*) from public.orders where status = 'refunded'),
    'disputed_orders',         (select count(*) from public.orders where dispute_status = 'open'),
    'merchants',               (select count(*) from public.organizations),
    'premium_merchants',       (select count(*) from public.organizations where plan_id = 'premium'),
    'yearly_merchants',        (select count(*) from public.organizations where stripe_subscription_id is not null and plan_interval = 'year'),
    'enterprise_merchants',    (select count(*) from public.organizations where plan_id = 'enterprise'),
    'pending_merchants',       (select count(*) from public.organizations where approval_status = 'pending' and tos_accepted_at is not null),
    'live_events',             (select count(*) from public.events where status = 'live'),
    'open_inquiries',          (select count(*) from public.inquiries where status = 'new'),
    'failed_emails',           (select count(*) from public.email_outbox where status = 'failed'),
    'tickets_issued',          (select count(*) from public.tickets where status <> 'void'),
    'tickets_checked_in',      (select count(*) from public.tickets where checked_in));
$$;
-- ============================================================
-- ENTRA: 004_reports_permissions.sql
-- The Reports engine and the final permission pass.
-- Safe to run more than once.
-- ============================================================
create table if not exists public.saved_reports (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations (id) on delete cascade,
  name       text not null,
  spec       jsonb not null,
  created_at timestamptz not null default now()
);

-- Merchants choose from fixed lists. Nothing they type becomes SQL, and
-- the organization filter is always applied by the server.
create or replace function public.run_report(p_org_id uuid, p_spec jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_set text := coalesce(p_spec->>'dataset', 'sales');
  tz constant text := '''Asia/Kuala_Lumpur''';
  dims jsonb; meas jsonb; v_from text; v_ts text; k text; v_sel text := ''; v_grp text := ''; v_n int := 0;
  v_cols jsonb := '[]'; v_order text; v_dir text; q text; v_rows jsonb; v_lim int;
begin
  if v_set = 'sales' then
    v_ts := 'o.paid_at';
    v_from := 'from public.orders o join public.events e on e.id = o.event_id where e.org_id = $1 and o.kind = ''sale'' and o.status in (''paid'',''refunded'') and ($5 is null or o.status = $5)';
    dims := jsonb_build_object('status', 'o.status', 'promo', 'coalesce(o.promo_code, ''No code'')', 'buyer', 'o.buyer_email');
    meas := jsonb_build_object('orders', 'count(*)', 'tickets', 'coalesce(sum(o.admissions),0)',
      'ticket_sales', 'coalesce(sum(o.subtotal_cents - o.discount_cents),0)', 'discounts', 'coalesce(sum(o.discount_cents),0)',
      'you_receive', 'coalesce(sum(o.net_cents),0)', 'refunds', 'coalesce(sum(o.refunded_cents),0)', 'disputes', 'coalesce(sum(o.dispute_net_cents),0)',
      'entra_fees', 'coalesce(sum(o.fee_cents - o.fee_returned_cents),0)', 'stripe_fees', 'coalesce(sum(o.processing_cents),0)',
      'booking_fees', 'coalesce(sum(o.buyer_fee_cents),0)', 'buyer_total', 'coalesce(sum(o.total_cents),0)',
      'average_order', 'coalesce(round(avg(o.total_cents)),0)', 'buyers', 'count(distinct o.buyer_email)');
  elsif v_set = 'tickets' then
    v_ts := 'o.paid_at';
    v_from := 'from public.tickets t join public.orders o on o.id = t.order_id join public.events e on e.id = t.event_id where e.org_id = $1 and ($5 is null or t.status = $5)';
    dims := jsonb_build_object('status', 't.status', 'ticket_type', 'coalesce(t.tier_name, ''Admission'')', 'sold_as', 'case when o.kind = ''free'' then ''Free ticket'' else coalesce(t.sku_name, ''Single'') end',
      'entry_hour', 'coalesce(to_char(t.used_at at time zone ' || tz || ', ''YYYY-MM-DD HH24:00''), ''Not scanned'')');
    meas := jsonb_build_object('tickets', 'count(*)', 'checked_in', 'count(*) filter (where t.checked_in)',
      'not_arrived', 'count(*) filter (where t.status = ''valid'')', 'voided', 'count(*) filter (where t.status = ''void'')');
  else
    raise exception 'ENTRA_ERR:BAD_REPORT';
  end if;
  dims := dims || jsonb_build_object('event', 'e.title', 'city', 'coalesce(e.city, ''Not set'')',
    'day',     'to_char(' || v_ts || ' at time zone ' || tz || ', ''YYYY-MM-DD'')',
    'week',    'to_char(' || v_ts || ' at time zone ' || tz || ', ''IYYY-"W"IW'')',
    'month',   'to_char(' || v_ts || ' at time zone ' || tz || ', ''YYYY-MM'')',
    'weekday', 'to_char(' || v_ts || ' at time zone ' || tz || ', ''ID Dy'')',
    'hour',    'to_char(' || v_ts || ' at time zone ' || tz || ', ''HH24:00'')');

  for k in select * from jsonb_array_elements_text(coalesce(p_spec->'group_by', '[]')) limit 2 loop
    if not dims ? k then raise exception 'ENTRA_ERR:BAD_REPORT'; end if;
    v_n := v_n + 1;
    v_sel := v_sel || case when v_n > 1 then ', ' else '' end || (dims->>k) || ' as ' || quote_ident(k);
    v_grp := v_grp || case when v_n > 1 then ', ' else '' end || v_n;
    v_cols := v_cols || jsonb_build_array(jsonb_build_object('key', k, 'type', 'text'));
  end loop;
  for k in select * from jsonb_array_elements_text(coalesce(p_spec->'measures', '["tickets"]')) limit 8 loop
    if not meas ? k then raise exception 'ENTRA_ERR:BAD_REPORT'; end if;
    v_n := v_n + 1;
    v_sel := v_sel || case when v_n > 1 then ', ' else '' end || (meas->>k) || ' as ' || quote_ident(k);
    v_cols := v_cols || jsonb_build_array(jsonb_build_object('key', k, 'type',
      case when k in ('ticket_sales', 'discounts', 'you_receive', 'entra_fees', 'stripe_fees', 'booking_fees', 'buyer_total', 'average_order', 'refunds', 'disputes') then 'money' else 'number' end));
  end loop;
  if jsonb_array_length(v_cols) = 0 then raise exception 'ENTRA_ERR:BAD_REPORT'; end if;

  select c->>'key' into v_order from jsonb_array_elements(v_cols) c where c->>'key' = p_spec->>'sort';
  v_order := coalesce(v_order, v_cols->0->>'key');
  v_dir := case when p_spec->>'dir' = 'desc' then ' desc' else ' asc' end;
  v_lim := least(greatest(coalesce((p_spec->>'limit')::int, 200), 1), 2000);

  q := 'select coalesce(jsonb_agg(to_jsonb(z)), ''[]''::jsonb) from (select ' || v_sel || ' ' || v_from
    || ' and ($2 is null or ' || v_ts || ' >= $2) and ($3 is null or ' || v_ts || ' < $3) and ($4 is null or e.id = $4)'
    || case when v_grp <> '' then ' group by ' || v_grp else '' end
    || ' order by ' || quote_ident(v_order) || v_dir || ' limit ' || v_lim || ') z';
  execute q into v_rows using p_org_id, (p_spec->>'from')::timestamptz, (p_spec->>'to')::timestamptz,
    nullif(p_spec->>'event_id', '')::uuid, nullif(p_spec->>'status', '');
  return jsonb_build_object('columns', v_cols, 'rows', v_rows);
end; $$;

-- Per-event totals for the merchant home screen. Free tickets are counted apart.
create or replace function public.org_summary(p_org_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with o as (
    select x.*, x.status = 'paid' and x.kind = 'sale' as sale, x.kind = 'sale' and x.status in ('paid', 'refunded') as money,
           x.paid_at > now() - interval '30 days' as recent
      from public.orders x join public.events e on e.id = x.event_id where e.org_id = p_org_id and x.status in ('paid', 'refunded')
  ), s as (
    select e.id, count(o.id) filter (where o.sale) as orders,
           coalesce(sum(o.admissions) filter (where o.sale), 0) as tickets,
           coalesce(sum(o.admissions) filter (where o.status = 'paid' and o.kind = 'free'), 0) as free,
           coalesce(sum(o.subtotal_cents - o.discount_cents) filter (where o.sale), 0) as sales,
           coalesce(sum(o.net_cents) filter (where o.money), 0) as net,
           coalesce(sum(o.net_cents) filter (where o.money and o.recent), 0) as net30,
           coalesce(sum(o.fee_cents - o.fee_returned_cents) filter (where o.money and o.recent), 0) as fees30,
           coalesce(sum(o.subtotal_cents - o.discount_cents) filter (where o.sale and o.recent), 0) as sales30,
           count(o.id) filter (where o.sale and o.recent) as orders30,
           coalesce(sum(o.admissions) filter (where o.sale and o.recent), 0) as tickets30,
           count(o.id) filter (where o.dispute_status = 'open') as disputes
      from public.events e left join o on o.event_id = e.id where e.org_id = p_org_id group by e.id
  )
  select jsonb_build_object(
    'events', coalesce(jsonb_object_agg(id, jsonb_build_object('orders', orders, 'tickets', tickets, 'free', free, 'sales_cents', sales, 'net_cents', net,
       'checked_in', (select count(*) from public.tickets t where t.event_id = s.id and t.checked_in))), '{}'::jsonb),
    'sales30_cents', coalesce(sum(sales30), 0), 'net30_cents', coalesce(sum(net30), 0), 'fees30_cents', coalesce(sum(fees30), 0), 'orders30', coalesce(sum(orders30), 0),
    'tickets30', coalesce(sum(tickets30), 0), 'open_disputes', coalesce(sum(disputes), 0)) from s;
$$;

-- ============================================================
-- THE LEDGER: every order, line by line, until the money is in the bank.
-- ============================================================
create table if not exists public.bank_payouts (
  id           text primary key,        -- Stripe's own id
  org_id       uuid not null references public.organizations (id) on delete cascade,
  amount_cents bigint not null,
  status       text not null,           -- pending, in_transit, paid, failed, canceled
  arrives_at   timestamptz,
  problem      text,
  matched      boolean not null default false,   -- its orders are known
  created_at   timestamptz not null default now()
);
create index if not exists idx_payouts_org on public.bank_payouts (org_id, created_at desc);

-- p_show: all, dispute, refund, waiting (not in a payout yet), problem
create or replace function public.org_ledger(p_org_id uuid, p_event_id uuid, p_from timestamptz, p_to timestamptz, p_show text, p_limit integer, p_offset integer)
returns jsonb language sql stable security definer set search_path = public as $$
  with r as (
    select o.id, o.paid_at, o.receipt_no, o.buyer_email, e.title as event, o.admissions, o.status, o.total_cents as gross, o.processing_cents as stripe, o.processing_exact as exact,
           o.fee_cents - o.fee_returned_cents as entra, o.refunded_cents as refunded, o.dispute_net_cents as dispute_net, o.dispute_status, o.dispute_reason, o.dispute_due_at,
           o.net_cents as net, o.refund_problem, o.payout_id, p.status as payout_status, p.arrives_at as payout_at
      from public.orders o join public.events e on e.id = o.event_id left join public.bank_payouts p on p.id = o.payout_id and p.org_id = p_org_id
     where e.org_id = p_org_id and o.kind = 'sale' and o.status in ('paid', 'refunded') and (p_event_id is null or o.event_id = p_event_id)
       and (p_from is null or o.paid_at >= p_from) and (p_to is null or o.paid_at < p_to)
       and case p_show when 'dispute' then o.dispute_status is not null when 'refund' then o.refunded_cents > 0 or o.refund_problem is not null
                       when 'waiting' then o.payout_id is null and o.net_cents > 0 when 'problem' then o.dispute_status = 'open' or o.refund_problem is not null or p.status = 'failed' else true end
  )
  select jsonb_build_object(
    'totals', (select jsonb_build_object('orders', count(*), 'gross', coalesce(sum(gross), 0), 'stripe', coalesce(sum(stripe), 0), 'entra', coalesce(sum(entra), 0),
                 'refunded', coalesce(sum(refunded), 0), 'dispute_net', coalesce(sum(dispute_net), 0), 'net', coalesce(sum(net), 0), 'open_disputes', count(*) filter (where dispute_status = 'open'),
                 'waiting', coalesce(sum(net) filter (where payout_id is null), 0), 'in_bank', coalesce(sum(net) filter (where payout_status = 'paid'), 0), 'estimates', count(*) filter (where not exact)) from r),
    'rows', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from (select * from r order by paid_at desc, id limit least(p_limit, 1000) offset p_offset) z));
$$;

-- ============================================================
-- LIVE SALES: how fast one event is selling, right now.
-- ============================================================
create or replace function public.event_pulse(p_org_id uuid, p_event_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with e as (select * from public.events where id = p_event_id and org_id = p_org_id),
  o as (select x.* from public.orders x join e on e.id = x.event_id where x.status = 'paid' and x.kind = 'sale'),
  -- Speed is measured over the last day, or since the first sale when that is more recent.
  span as (select greatest(1, least(24, extract(epoch from now() - coalesce(min(paid_at), now())) / 3600))::numeric as hours from o),
  t as (select l->>'tier_id' as id, sum((l->>'qty')::int) as n from o cross join jsonb_array_elements(o.ticket_plan) l where o.paid_at > now() - interval '24 hours' group by 1),
  h as (select g as hour, coalesce(sum(o.admissions), 0) as tickets, coalesce(sum(o.subtotal_cents - o.discount_cents), 0) as sales
          from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') g
          left join o on o.paid_at >= g and o.paid_at < g + interval '1 hour' group by g)
  select case when not exists (select 1 from e) then null else jsonb_build_object(
    'at', now(), 'hours', (select hours from span),
    'hour', (select coalesce(sum(admissions), 0) from o where paid_at > now() - interval '1 hour'),
    'hour_before', (select coalesce(sum(admissions), 0) from o where paid_at > now() - interval '2 hours' and paid_at <= now() - interval '1 hour'),
    'day', (select coalesce(sum(admissions), 0) from o where paid_at > now() - interval '24 hours'),
    'day_before', (select coalesce(sum(admissions), 0) from o where paid_at > now() - interval '48 hours' and paid_at <= now() - interval '24 hours'),
    'day_net', (select coalesce(sum(net_cents), 0) from o where paid_at > now() - interval '24 hours'),
    'paying_now', (select coalesce(sum(admissions), 0) from public.orders where event_id = p_event_id and status = 'held' and expires_at > now()),
    'by_hour', (select jsonb_agg(jsonb_build_object('hour', hour, 'tickets', tickets, 'sales', sales) order by hour) from h),
    'tiers', (select coalesce(jsonb_agg(jsonb_build_object('id', x->>'id', 'name', x->>'name', 'capacity', (x->>'capacity')::int, 'sold', coalesce((x->>'sold_count')::int, 0),
                'held', coalesce((x->>'held_count')::int, 0), 'day', coalesce((select n from t where t.id = x->>'id'), 0)) order by ord), '[]'::jsonb) from e cross join jsonb_array_elements(e.tiers) with ordinality y (x, ord)),
    'latest', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'at', z.paid_at, 'tickets', z.admissions, 'total', z.total_cents, 'what', z.what) order by z.paid_at desc), '[]'::jsonb)
                 from (select o.id, o.paid_at, o.admissions, o.total_cents, (select string_agg((l->>'qty') || ' x ' || (l->>'tier_name'), ', ') from jsonb_array_elements(o.items) l) as what from o order by o.paid_at desc limit 8) z)) end;
$$;

-- ============================================================
-- PERMISSIONS: deny by default.
-- Browsers never write to a table. Every change goes through /api,
-- which checks the person, their role and their 2FA first.
-- ============================================================
do $$
declare t text; f record;
begin
  foreach t in array array['organizations','events','orders','ticket_holds','tickets','inquiries','admin_logs','plans',
    'org_members','contracts','call_logs','venues','email_outbox','consents','rate_hits','promo_codes','saved_reports','scan_logs','system_state',
    'seat_claims','bank_payouts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  grant usage on schema public to service_role;
  revoke all on sequence public.receipt_no_seq from anon, authenticated;
  grant usage, select on all sequences in schema public to service_role;
  -- Every ENTRA function: server only.
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname in ('_find_sku','_consumption','_ticket_plan','_with_count',
              '_recompute_held','_bump_sold','_assert_stock','_assert_plan_room','_new_ticket_code','_sweep_event','create_ticket_hold',
              'start_payment_window','release_ticket_holds','convert_holds_to_tickets','mark_order_refunded','expire_stale_holds',
              '_touch','_row_name','_seat','_check_seats','_claim_seats','_mint_tickets','issue_free_tickets','taken_seats','sync_scans','gate_list','org_ledger','event_pulse',
              'save_event_inventory','checkin_ticket','hit_rate_limit','_org_ticket_limit','_org_feature','org_tickets_used',
              'org_fee_rate','admin_fees','admin_overview','run_report','org_summary','claim_emails','ensure_org') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- Remove the looser rules from the first version.
drop policy if exists "org_select_own" on public.organizations;
drop policy if exists "org_update_own" on public.organizations;
drop policy if exists "events_public_read_live" on public.events;
drop policy if exists "events_merchant_all_own" on public.events;
drop policy if exists "orders_buyer_read_own" on public.orders;
drop policy if exists "orders_merchant_read_own" on public.orders;
drop policy if exists "tickets_buyer_read_own" on public.tickets;
drop policy if exists "tickets_merchant_read_own" on public.tickets;
drop policy if exists "tickets_merchant_checkin_own" on public.tickets;
drop policy if exists "inquiries_public_insert" on public.inquiries;

-- Read-only access that remains: a signed-in owner who passed 2FA can read
-- their organization and events, and a buyer can read their own orders.
drop policy if exists "org_owner_read_2fa" on public.organizations;
create policy "org_owner_read_2fa" on public.organizations for select to authenticated
  using (owner_user_id = (select auth.uid()) and (select auth.jwt()->>'aal') = 'aal2');
grant select (id, name, approval_status, identity_status, stripe_charges_enabled, plan_id, owner_user_id) on public.organizations to authenticated;

drop policy if exists "events_owner_read_2fa" on public.events;
create policy "events_owner_read_2fa" on public.events for select to authenticated
  using (org_id in (select id from public.organizations where owner_user_id = (select auth.uid())) and (select auth.jwt()->>'aal') = 'aal2');
grant select on public.events to authenticated;

drop policy if exists "orders_buyer_read" on public.orders;
create policy "orders_buyer_read" on public.orders for select to authenticated using (buyer_user_id = (select auth.uid()));
grant select (id, event_id, buyer_user_id, items, subtotal_cents, discount_cents, buyer_fee_cents, total_cents, status, paid_at, created_at) on public.orders to authenticated;

-- The first version let anyone list uploaded images. Remove that.
do $$
begin
  drop policy if exists "public_read_entra_media" on storage.objects;
exception
  when undefined_table or invalid_schema_name or insufficient_privilege then null;
end $$;
