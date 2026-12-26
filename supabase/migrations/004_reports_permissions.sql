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
