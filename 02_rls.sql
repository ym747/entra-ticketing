-- ============================================================
-- ENTRA — 02_rls.sql — Row Level Security policies
-- Run AFTER 01_schema.sql.
--
-- Golden rule enforced here:
--   * orders / tickets / ledger_entries have NO client-write policies.
--     All writes happen in Vercel /api/* functions with the
--     SUPABASE_SERVICE_ROLE_KEY after Stripe webhook signature verification.
-- ============================================================

alter table public.profiles        enable row level security;
alter table public.organizations   enable row level security;
alter table public.events          enable row level security;
alter table public.ticket_tiers    enable row level security;
alter table public.orders          enable row level security;
alter table public.tickets         enable row level security;
alter table public.ledger_entries  enable row level security;

-- Helper predicate: is the caller a platform admin?
-- (defined as a SQL function so policies stay readable)
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;

-- ---------- profiles ----------
drop policy if exists profiles_select_self on public.profiles;
create policy profiles_select_self on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());
-- No insert policy: profiles rows are created by the handle_new_user trigger.
-- No delete policy: profiles are never deleted from the client.

-- ---------- organizations ----------
drop policy if exists orgs_owner_select on public.organizations;
create policy orgs_owner_select on public.organizations
  for select to authenticated
  using (owner_id = auth.uid() or public.is_admin());

drop policy if exists orgs_owner_insert on public.organizations;
create policy orgs_owner_insert on public.organizations
  for insert to authenticated
  with check (owner_id = auth.uid());

drop policy if exists orgs_owner_update on public.organizations;
create policy orgs_owner_update on public.organizations
  for update to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ---------- events ----------
drop policy if exists events_public_read on public.events;
create policy events_public_read on public.events
  for select to anon, authenticated
  using (status = 'published');

drop policy if exists events_owner_read on public.events;
create policy events_owner_read on public.events
  for select to authenticated
  using (
    exists (select 1 from public.organizations o
            where o.id = events.org_id and o.owner_id = auth.uid())
    or public.is_admin()
  );

drop policy if exists events_owner_insert on public.events;
create policy events_owner_insert on public.events
  for insert to authenticated
  with check (
    exists (select 1 from public.organizations o
            where o.id = events.org_id and o.owner_id = auth.uid())
  );

drop policy if exists events_owner_update on public.events;
create policy events_owner_update on public.events
  for update to authenticated
  using (
    exists (select 1 from public.organizations o
            where o.id = events.org_id and o.owner_id = auth.uid())
  );

drop policy if exists events_owner_delete on public.events;
create policy events_owner_delete on public.events
  for delete to authenticated
  using (
    exists (select 1 from public.organizations o
            where o.id = events.org_id and o.owner_id = auth.uid())
  );

-- ---------- ticket_tiers ----------
drop policy if exists tiers_public_read on public.ticket_tiers;
create policy tiers_public_read on public.ticket_tiers
  for select to anon, authenticated
  using (
    exists (select 1 from public.events e
            where e.id = ticket_tiers.event_id and e.status = 'published')
  );

drop policy if exists tiers_owner_all on public.ticket_tiers;
create policy tiers_owner_all on public.ticket_tiers
  for all to authenticated
  using (
    exists (select 1 from public.events e
            join public.organizations o on o.id = e.org_id
            where e.id = ticket_tiers.event_id and o.owner_id = auth.uid())
    or public.is_admin()
  )
  with check (
    exists (select 1 from public.events e
            join public.organizations o on o.id = e.org_id
            where e.id = ticket_tiers.event_id and o.owner_id = auth.uid())
  );

-- ---------- orders (READ ONLY for buyers + admins; writes via service role only) ----------
drop policy if exists orders_buyer_read on public.orders;
create policy orders_buyer_read on public.orders
  for select to authenticated
  using (buyer_user_id = auth.uid() or public.is_admin());

-- ---------- tickets (READ ONLY for buyers + admins; writes via service role only) ----------
drop policy if exists tickets_buyer_read on public.tickets;
create policy tickets_buyer_read on public.tickets
  for select to authenticated
  using (
    exists (select 1 from public.orders o
            where o.id = tickets.order_id and o.buyer_user_id = auth.uid())
    or public.is_admin()
  );

-- ---------- ledger_entries (READ ONLY for org owners + admins; writes via service role only) ----------
drop policy if exists ledger_owner_read on public.ledger_entries;
create policy ledger_owner_read on public.ledger_entries
  for select to authenticated
  using (
    exists (select 1 from public.organizations o
            where o.id = ledger_entries.org_id and o.owner_id = auth.uid())
    or public.is_admin()
  );
