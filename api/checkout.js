// ============================================================
// ENTRA — api/checkout.js
// Buyer checkout pipeline:
//   POST ?action=hold-tickets   atomic 10-min reservation (RPC)
//   POST ?action=create-session Stripe Checkout (Destination
//                              Charges + application fee)
//   POST ?action=release-hold  buyer cancelled / failure cleanup
//   GET  ?action=status         order + minted tickets polling
//
// SECURITY: inventory math happens ONLY inside the Postgres RPC
// (create_ticket_hold / release_ticket_holds) with the service
// role key. The browser never writes orders, holds, or tickets.
// ============================================================
const {
  supabaseAdmin, stripeClient, ok, err, allowCors, readJson,
  getClientIp, getUserFromRequest, rpcFailure, EMAIL_RE, APP_URL,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const supabase = supabaseAdmin();
  const action = req.query.action;

  try {
    // ---------------- 1. atomic hold ----------------
    if (req.method === 'POST' && action === 'hold-tickets') {
      const body = await readJson(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Please provide a valid email address.');

      const items = Array.isArray(body.items) ? body.items : [];
      const clean = [];
      for (const it of items) {
        const tierId = String((it && it.tier_id) || '').slice(0, 64);
        const qty = parseInt(it && it.qty, 10);
        if (!tierId || !Number.isInteger(qty) || qty < 1 || qty > 20) {
          return err(res, 400, 'bad_items', 'Invalid ticket selection.');
        }
        clean.push({ tier_id: tierId, qty });
      }

      const user = await getUserFromRequest(req, supabase); // optional (guest checkout OK)

      const { data, error } = await supabase.rpc('create_ticket_hold', {
        p_event_id: String(body.event_id || ''),
        p_items: clean,
        p_buyer_email: email,
        p_buyer_user_id: user ? user.id : null,
        p_buyer_ip: getClientIp(req),
        p_device_hash: String(body.device_hash || '').slice(0, 64) || null,
      });
      if (error) return rpcFailure(res, error);
      return ok(res, data);
    }

    // ---------------- 2. Stripe Checkout Session ----------------
    if (req.method === 'POST' && action === 'create-session') {
      const body = await readJson(req);
      const orderId = String(body.order_id || '');
      const { data: order } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
      const o = order && order[0];
      if (!o) return err(res, 404, 'not_found', 'Order not found.');
      if (o.status !== 'held') return err(res, 400, 'not_holdable', `Order is ${o.status}.`);

      const expired = o.expires_at && new Date(o.expires_at).getTime() < Date.now();
      if (expired) {
        await supabase.rpc('release_ticket_holds', { p_order_id: o.id, p_new_status: 'expired' });
        return err(res, 409, 'hold_expired', 'Your 10-minute ticket hold expired. Please start again.');
      }

      const { data: ev } = await supabase.from('events').select('*').eq('id', o.event_id).limit(1);
      const event = ev && ev[0];
      if (!event || event.status !== 'live') {
        return err(res, 409, 'event_not_live', 'This event is no longer on sale.');
      }

      const { data: orgRows } = await supabase.from('organizations').select('*').eq('id', event.org_id).limit(1);
      const org = orgRows && orgRows[0];
      if (!org) return err(res, 409, 'event_not_live', 'This event is no longer on sale.');
      if (org.is_suspended || org.approval_status !== 'approved') {
        return err(res, 403, 'organizer_suspended', 'This organizer cannot accept payments right now.');
      }
      if (!org.stripe_account_id || !org.stripe_charges_enabled) {
        return err(res, 402, 'connect_required', 'This organizer has not finished payment setup yet.');
      }

      const stripe = stripeClient();
      const feeBps = org.fee_bps || 500;
      const lineItems = (o.items || []).map((l) => ({
        price_data: {
          currency: 'myr',
          product_data: { name: `${event.title} — ${l.tier_name}` },
          unit_amount: l.unit_price_sen,
        },
        quantity: l.qty,
      }));
      lineItems.push({
        price_data: {
          currency: 'myr',
          product_data: { name: `ENTRA platform fee (${(feeBps / 100).toFixed(2)}%)` },
          unit_amount: o.fee_cents,
        },
        quantity: 1,
      });

      const expiresAt = Math.max(
        Math.floor(Date.now() / 1000) + 60,
        Math.min(Math.floor(new Date(o.expires_at).getTime() / 1000), Math.floor(Date.now() / 1000) + 86400)
      );

      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        line_items: lineItems,
        customer_email: o.buyer_email,
        expires_at: expiresAt,
        success_url: `${APP_URL}/ticket?order_id=${o.id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${APP_URL}/event?slug=${event.slug}&cancelled=1`,
        metadata: { order_id: o.id, event_id: event.id, org_id: org.id },
        payment_intent_data: {
          application_fee_amount: o.fee_cents,
          transfer_data: { destination: org.stripe_account_id },
          metadata: { order_id: o.id },
        },
      });

      await supabase.from('orders').update({ stripe_session_id: session.id }).eq('id', o.id);
      return ok(res, { url: session.url, session_id: session.id, expires_at: o.expires_at });
    }

    // ---------------- 3. release a hold ----------------
    if (req.method === 'POST' && action === 'release-hold') {
      const body = await readJson(req);
      const { data, error } = await supabase.rpc('release_ticket_holds', {
        p_order_id: String(body.order_id || ''),
        p_new_status: 'cancelled',
      });
      if (error) return rpcFailure(res, error);
      return ok(res, { result: data });
    }

    // ---------------- 4. order status + tickets ----------------
    if (req.method === 'GET' && action === 'status') {
      const orderId = String(req.query.order_id || '');
      let { data: found } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
      let o = found && found[0];
      if (!o) return err(res, 404, 'not_found', 'Order not found.');

      if (o.status === 'held' && o.expires_at && new Date(o.expires_at).getTime() < Date.now()) {
        await supabase.rpc('release_ticket_holds', { p_order_id: o.id, p_new_status: 'expired' });
        const { data: again } = await supabase.from('orders').select('*').eq('id', o.id).limit(1);
        o = (again && again[0]) || o;
      }

      const { data: ev } = await supabase.from('events').select('*').eq('id', o.event_id).limit(1);
      const event = (ev && ev[0]) || {};
      const skus = [...(event.tiers || []), ...(event.combos || [])];
      const nameOf = (id) => {
        const s = skus.find((x) => x.id === id);
        return s ? s.name : 'Admission';
      };

      let tickets = [];
      if (o.status === 'paid') {
        const { data: tks } = await supabase
          .from('tickets')
          .select('id, tier_id, seat_label, qr_hash, status, checked_in, used_at')
          .eq('order_id', o.id)
          .order('created_at', { ascending: true });
        tickets = (tks || []).map((t) => ({
          ...t,
          tier_name: nameOf(t.tier_id),
          code: String(t.qr_hash).slice(0, 8).toUpperCase(),
        }));
      }

      return ok(res, {
        status: o.status,
        order: {
          id: o.id, items: o.items, subtotal_cents: o.subtotal_cents,
          fee_cents: o.fee_cents, total_cents: o.total_cents,
          expires_at: o.expires_at, buyer_email: o.buyer_email,
        },
        event: {
          id: event.id, title: event.title, slug: event.slug, organizer: event.organizer,
          event_date: event.event_date, venue: event.venue, city: event.city,
        },
        tickets,
      });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] checkout error:', e.message);
    return err(res, 500, 'server_error', 'Something went wrong. Please try again.');
  }
};
