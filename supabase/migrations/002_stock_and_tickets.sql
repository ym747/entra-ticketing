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
