-- ============================================================
-- ENTRA — 01_schema.sql — Tables, indexes, triggers
-- Run this FIRST in Supabase SQL Editor (or via Supabase CLI)
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- profiles (RBAC) ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null unique,
  full_name   text,
  role        text not null default 'customer'
              check (role in ('customer','merchant','staff','admin')),
  created_at  timestamptz not null default now()
);

-- ---------- organizations (merchants / organizers) ----------
create table if not exists public.organizations (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references public.profiles(id) on delete cascade,
  name               text not null,
  stripe_account_id  text unique,                -- acct_...
  charges_enabled    boolean not null default false,
  payouts_enabled    boolean not null default false,
  payout_hold_days   int not null default 2,
  is_frozen          boolean not null default false,
  created_at         timestamptz not null default now()
);

-- ---------- events ----------
create table if not exists public.events (
  id                       uuid primary key default gen_random_uuid(),
  org_id                   uuid not null references public.organizations(id) on delete cascade,
  title                    text not null,
  slug                     text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description              text default '',
  organizer                text not null default '',   -- display name copied from org (public card)
  event_date               timestamptz not null,
  venue                    text default '',
  cover_url                text,
  requires_id_verification boolean not null default false,
  fee_mode                 text not null default 'absorb' check (fee_mode in ('absorb','pass_to_buyer')),
  status                   text not null default 'draft' check (status in ('draft','published','ended')),
  created_at               timestamptz not null default now()
);

-- ---------- ticket tiers ----------
create table if not exists public.ticket_tiers (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.events(id) on delete cascade,
  name           text not null,
  price_sen      int  not null check (price_sen >= 0),   -- 10000 = RM 100.00
  total_qty      int  not null check (total_qty > 0),
  available_qty  int  not null check (available_qty >= 0),
  reserved_qty   int  not null default 0 check (reserved_qty >= 0),
  created_at     timestamptz not null default now()
);

-- ---------- orders ----------
create table if not exists public.orders (
  id                       uuid primary key default gen_random_uuid(),
  event_id                 uuid not null references public.events(id) on delete cascade,
  buyer_email              text not null,
  buyer_user_id            uuid references public.profiles(id),  -- null = guest checkout
  items                    jsonb not null default '[]',          -- snapshot [{tier_id, qty, unit_price_sen}]
  stripe_session_id        text unique,
  stripe_payment_intent_id text unique,
  status                   text not null default 'pending'
                           check (status in ('pending','paid','expired','refunded')),
  expires_at               timestamptz not null default (now() + interval '10 minutes'),
  created_at               timestamptz not null default now()
);

-- ---------- tickets ----------
create table if not exists public.tickets (
  id                    uuid primary key default gen_random_uuid(),
  order_id              uuid not null references public.orders(id) on delete cascade,
  tier_id               uuid not null references public.ticket_tiers(id),
  qr_hash               text not null unique,          -- HMAC-SHA256 signed, minted only by webhook
  stripe_identity_vs_id text,                          -- optional Stripe Identity verification session
  checked_in            boolean not null default false,
  checked_in_at         timestamptz
);

-- ---------- ledger (double-entry-ish, org balance view) ----------
create table if not exists public.ledger_entries (
  id                     uuid primary key default gen_random_uuid(),
  stripe_balance_txn_id  text not null unique,         -- prevents duplicate webhook writes
  org_id                 uuid not null references public.organizations(id) on delete cascade,
  type                   text not null check (type in ('sale','platform_fee','stripe_fee','refund','payout')),
  amount_sen             int  not null,                -- signed: + credit to org, - debit from org
  created_at             timestamptz not null default now()
);

-- ---------- indexes ----------
create index if not exists idx_events_org        on public.events (org_id);
create index if not exists idx_events_status     on public.events (status, event_date);
create index if not exists idx_tiers_event       on public.ticket_tiers (event_id);
create index if not exists idx_orders_event      on public.orders (event_id);
create index if not exists idx_orders_buyer      on public.orders (buyer_user_id);
create index if not exists idx_orders_sweep      on public.orders (status, expires_at);
create index if not exists idx_tickets_order     on public.tickets (order_id);
create index if not exists idx_ledger_org        on public.ledger_entries (org_id);
create index if not exists idx_ledger_type       on public.ledger_entries (type);

-- ============================================================
-- Trigger: auto-create profile on signup.
-- 'customer' | 'merchant' may be requested at signup via user_metadata.role
-- (login page sends role=merchant for organizers). 'staff' and 'admin' can
-- NEVER be self-assigned — set those manually via SQL (see README).
-- ============================================================
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    case lower(coalesce(new.raw_user_meta_data->>'role', ''))
      when 'merchant' then 'merchant'
      else 'customer'
    end
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- Trigger: block users from changing their own role (no self-escalation).
-- The service role (used by /api/admin-*) has no auth.uid() and is unaffected.
-- ============================================================
create or replace function public.protect_profile_role()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.role is distinct from old.role and auth.uid() = old.id then
    raise exception 'ENTRA: you cannot change your own role';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_role on public.profiles;
create trigger protect_profile_role
  before update on public.profiles
  for each row execute function public.protect_profile_role();
