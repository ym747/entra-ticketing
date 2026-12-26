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
