-- ============================================================
-- ENTRA — 03_functions.sql — Atomic inventory RPCs
-- Run AFTER 01_schema.sql and 02_rls.sql.
--
-- All functions except claim_my_orders() are executed ONLY by the
-- Vercel /api/* functions with the SUPABASE_SERVICE_ROLE_KEY.
-- A single function call = a single transaction = fully atomic.
-- ============================================================

-- ------------------------------------------------------------
-- create_pending_order: atomic 10-minute reservation lock.
-- Locks tier rows, validates stock, snapshots prices, inserts the
-- pending order. Any failure raises → whole transaction rolls back.
-- Returns the new order id.
-- ------------------------------------------------------------
create or replace function public.create_pending_order(
  p_event_id     uuid,
  p_buyer_email  text,
  p_buyer_user_id uuid default null,
  p_items        jsonb
) returns uuid
language plpgsql
security definer set search_path = public
as $$
declare
  v_order_id uuid := gen_random_uuid();
  v_item     jsonb;
  v_tier     uuid;
  v_qty      int;
  v_price    int;
  v_updated  int;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'ENTRA_ERR:NO_ITEMS';
  end if;

  insert into public.orders (id, event_id, buyer_email, buyer_user_id, items, status, expires_at)
  values (v_order_id, p_event_id, lower(p_buyer_email), p_buyer_user_id, '[]'::jsonb, 'pending', now() + interval '10 minutes');

  for v_item in select * from jsonb_array_elements(p_items) loop
    v_tier  := (v_item->>'tier_id')::uuid;
    v_qty   := coalesce((v_item->>'qty')::int, 0);

    if v_qty is null or v_qty < 1 or v_qty > 10 then
      raise exception 'ENTRA_ERR:BAD_QTY';
    end if;

    -- Lock + validate + decrement in one statement. 0 rows = insufficient stock.
    update public.ticket_tiers
       set available_qty = available_qty - v_qty,
           reserved_qty  = reserved_qty  + v_qty
     where id = v_tier
       and event_id = p_event_id
       and available_qty >= v_qty
    returning price_sen into v_price;

    get diagnostics v_updated = row_count;
    if v_updated = 0 then
      raise exception 'ENTRA_ERR:INSUFFICIENT_STOCK:%', v_tier;
    end if;

    -- Append the price snapshot to the order (authoritative server-side price).
    update public.orders
       set items = items || jsonb_build_array(
             jsonb_build_object('tier_id', v_tier, 'qty', v_qty, 'unit_price_sen', v_price)
           )
     where id = v_order_id;
  end loop;

  return v_order_id;
end;
$$;

-- ------------------------------------------------------------
-- expire_stale_orders: sweep every pending order past its 10-minute
-- lock. Restocks available_qty and releases reserved_qty.
-- Returns the number of orders expired.
-- ------------------------------------------------------------
create or replace function public.expire_stale_orders()
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  v_ids   uuid[];
  v_id    uuid;
  v_items jsonb;
  v_item  jsonb;
  v_count integer := 0;
begin
  -- Lock the stale pending orders (row locks held until this txn commits).
  -- SKIP LOCKED keeps concurrent sweepers from blocking each other.
  v_ids := array(
    select id from public.orders
     where status = 'pending' and expires_at < now()
     order by created_at
     for update skip locked
  );

  foreach v_id in array v_ids loop
    -- Re-check status under the lock; fulfill_order may have won the race.
    update public.orders
       set status = 'expired'
     where id = v_id and status = 'pending'
    returning items into v_items;

    if v_items is not null then
      v_count := v_count + 1;
      for v_item in select * from jsonb_array_elements(v_items) loop
        update public.ticket_tiers
           set available_qty = available_qty + coalesce((v_item->>'qty')::int, 0),
               reserved_qty  = reserved_qty  - coalesce((v_item->>'qty')::int, 0)
         where id = (v_item->>'tier_id')::uuid;
      end loop;
    end if;
  end loop;

  return v_count;
end;
$$;

-- ------------------------------------------------------------
-- cancel_pending_order: release one order's lock immediately
-- (used when Stripe Checkout Session creation fails after reservation).
-- ------------------------------------------------------------
create or replace function public.cancel_pending_order(p_order_id uuid)
returns boolean
language plpgsql
security definer set search_path = public
as $$
declare
  v_items jsonb;
  v_item  jsonb;
  v_done  boolean := false;
begin
  select items into v_items from public.orders
   where id = p_order_id and status = 'pending' for update;

  if v_items is not null then
    update public.orders set status = 'expired' where id = p_order_id;
    for v_item in select * from jsonb_array_elements(v_items) loop
      update public.ticket_tiers
         set available_qty = available_qty + coalesce((v_item->>'qty')::int, 0),
             reserved_qty  = reserved_qty  - coalesce((v_item->>'qty')::int, 0)
       where id = (v_item->>'tier_id')::uuid;
    end loop;
    v_done := true;
  end if;

  return v_done;
end;
$$;

-- ------------------------------------------------------------
-- fulfill_order: called by webhook-stripe.js after a verified
-- checkout.session.completed. Marks paid, mints signed QR tickets,
-- moves reserved → sold. Handles three edge cases:
--   * already processed  → 'already_processed' (idempotent retries)
--   * lock expired but stock still available → re-reserve, fulfill
--   * lock expired and stock gone → 'insufficient_stock' (auto-refund upstream)
-- ------------------------------------------------------------
create or replace function public.fulfill_order(
  p_order_id            uuid,
  p_session_id          text,
  p_payment_intent_id   text,
  p_tickets             jsonb    -- [{tier_id, qr_hash}]
) returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_status text;
  v_items  jsonb;
  v_item   jsonb;
begin
  select status, items into v_status, v_items
    from public.orders where id = p_order_id for update;

  if not found then
    return 'order_not_found';
  end if;

  if v_status in ('paid','refunded') then
    return 'already_processed';
  end if;

  -- Order lock expired while the buyer was on the Stripe page.
  if v_status = 'expired' then
    -- Try to quietly re-reserve stock for this late payment. Guarded UPDATEs
    -- (same pattern as create_pending_order) so a concurrent sale can never
    -- be oversold; any shortfall rolls back and we refund upstream.
    for v_item in select * from jsonb_array_elements(v_items) loop
      update public.ticket_tiers
         set available_qty = available_qty - coalesce((v_item->>'qty')::int, 0),
             reserved_qty  = reserved_qty  + coalesce((v_item->>'qty')::int, 0)
       where id = (v_item->>'tier_id')::uuid
         and available_qty >= coalesce((v_item->>'qty')::int, 0);
      if not found then
        raise exception 'ENTRA_ERR:REQUEUE_FAILED';
      end if;
    end loop;
  end if;

  -- Commit the payment + session ids (status was validated + row locked above).
  update public.orders
     set status = 'paid',
         stripe_session_id        = coalesce(stripe_session_id, p_session_id),
         stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent_id)
   where id = p_order_id;

  -- Reserved → sold.
  for v_item in select * from jsonb_array_elements(v_items) loop
    update public.ticket_tiers
       set reserved_qty = reserved_qty - coalesce((v_item->>'qty')::int, 0)
     where id = (v_item->>'tier_id')::uuid;
  end loop;

  -- Mint the signed QR tickets.
  insert into public.tickets (order_id, tier_id, qr_hash)
  select p_order_id, (t->>'tier_id')::uuid, t->>'qr_hash'
    from jsonb_array_elements(p_tickets) as t;

  return 'fulfilled';
end;
$$;

-- ------------------------------------------------------------
-- mark_order_refunded: idempotent status flip used by the
-- charge.refunded webhook and the late-payment auto-refund path.
-- ------------------------------------------------------------
create or replace function public.mark_order_refunded(p_order_id uuid)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_status text;
begin
  select status into v_status from public.orders where id = p_order_id for update;
  if not found then return 'order_not_found'; end if;
  if v_status = 'refunded' then return 'already_refunded'; end if;

  update public.orders set status = 'refunded' where id = p_order_id;
  return 'refunded';
end;
$$;

-- ------------------------------------------------------------
-- claim_my_orders: after a guest buyer signs up / logs in with the
-- SAME email they used at checkout, attach those paid orders to
-- their account so the QR passes appear in ticket.html.
-- Executed by the browser with the anon key (authenticated only).
-- ------------------------------------------------------------
create or replace function public.claim_my_orders()
returns integer
language plpgsql
security definer set search_path = public
as $$
declare
  v_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  update public.orders
     set buyer_user_id = auth.uid()
   where buyer_user_id is null
     and status = 'paid'
     and lower(buyer_email) = lower(auth.jwt()->>'email');

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ------------------------------------------------------------
-- Permissions: service role can execute everything (it bypasses
-- these grants anyway); anon gets nothing; authenticated only
-- gets claim_my_orders.
-- ------------------------------------------------------------
revoke execute on function public.create_pending_order(uuid, text, uuid, jsonb) from anon, authenticated;
revoke execute on function public.expire_stale_orders() from anon, authenticated;
revoke execute on function public.cancel_pending_order(uuid) from anon, authenticated;
revoke execute on function public.fulfill_order(uuid, text, text, jsonb) from anon, authenticated;
revoke execute on function public.mark_order_refunded(uuid) from anon, authenticated;
revoke execute on function public.claim_my_orders() from anon;
grant  execute on function public.claim_my_orders() to authenticated;
