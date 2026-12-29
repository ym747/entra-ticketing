// ============================================================
// ENTRA: api/checkout.js  (buyers)
//   POST hold-tickets    reserve seats
//   POST create-session  open Stripe Checkout (direct charge)
//   POST release-hold    give seats back
//   GET  status          order + tickets        (needs the order link)
//   GET  ticket-pdf      tickets as PDF         (needs the order link)
//   GET  receipt-pdf     receipt as PDF         (needs the order link)
//   GET  my-orders       signed-in buyer's wallet
// ============================================================
const {
  APP_URL, EMAIL_RE, UUID_RE, ok, err, sendPdf, allowCors, supabaseAdmin, stripeClient, readJson, TERMS_VERSION,
  getClientIp, getSession, rateLimit, one, many, rpcFailure, failure,
} = require('../lib/server');
const { ticketsOf } = require('../lib/events');
const { ticketsPdf, receiptPdf, receiptNo } = require('../lib/pdf');
const { fulfilSession } = require('../lib/orders');
const { on } = require('../lib/connect');
const { seatWords } = require('../lib/seats');
const { hasAccepted } = require('../lib/consent');
const { askTerms } = require('../lib/merchant-auth');

// Stripe's shortest payment window is 30 minutes. We keep seats reserved a
// little longer than the page stays open, so nobody can pay for a lost seat.
const RESERVE_SECONDS = 35 * 60;
const SEAT_BUFFER_SECONDS = 2 * 60;

// An order opens with its private link, or for the signed-in person who bought it.
async function openOrder(supabase, req, id, token) {
  if (!UUID_RE.test(id)) return null;
  const o = one(await supabase.from('orders').select('*, events (*, organizations (id, name, ssm_number))').eq('id', id));
  if (!o) return null;
  if (token && token === o.access_token) return o;
  const s = await getSession(req, supabase);
  if (!s) return null;
  const mine = o.buyer_user_id === s.user.id || (s.user.email_confirmed_at && (s.user.email || '').toLowerCase() === o.buyer_email);
  return mine ? o : null;
}

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const action = req.query.action;
  try {
    const supabase = supabaseAdmin();

    if (req.method === 'POST' && action === 'hold-tickets') {
      const ip = getClientIp(req);
      if (!(await rateLimit(supabase, `hold:${ip}`, 40, 60))) return err(res, 429, 'slow_down', 'Too many attempts. Please wait a minute.');
      const body = await readJson(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
      if (!UUID_RE.test(String(body.event_id || ''))) return err(res, 400, 'bad_event', 'Event not found.');
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 30).map((i) => ({ tier_id: String((i && i.tier_id) || '').slice(0, 64), qty: Number(i && i.qty) }));
      if (!items.length || items.some((i) => !i.tier_id || !Number.isInteger(i.qty) || i.qty < 1 || i.qty > 20)) return err(res, 400, 'bad_items', 'Choose at least one ticket.');
      const seats = (Array.isArray(body.seats) ? body.seats : []).slice(0, 40).map((x) => String(x).slice(0, 60));
      const s = await getSession(req, supabase);
      const { data, error } = await supabase.rpc('create_ticket_hold', {
        p_event_id: body.event_id, p_items: items, p_seats: seats, p_buyer_email: email, p_buyer_user_id: s ? s.user.id : null,
        p_buyer_ip: ip, p_device_hash: String(body.device_hash || '').slice(0, 64) || null, p_promo_code: String(body.promo_code || '').slice(0, 24) || null,
        p_terms_version: TERMS_VERSION, // the page says that paying accepts the terms
      });
      return error ? rpcFailure(res, error) : ok(res, data);
    }

    if (req.method === 'POST' && action === 'create-session') {
      const body = await readJson(req);
      const o = await openOrder(supabase, req, String(body.order_id || ''), String(body.token || ''));
      if (!o) return err(res, 404, 'not_found', 'Order not found.');
      const event = o.events;
      const org = one(await supabase.from('organizations').select('*').eq('id', event.org_id));
      if (event.status !== 'live' || org.is_suspended || org.approval_status !== 'approved') return err(res, 409, 'event_not_live', 'This event is not on sale right now.');
      if (!org.stripe_account_id || !org.stripe_charges_enabled) return err(res, 409, 'connect_required', 'This organizer has not finished setting up payments.');

      const stripe = stripeClient();
      if (o.stripe_session_id) {
        const old = await stripe.checkout.sessions.retrieve(o.stripe_session_id, {}, on(o.stripe_account_id));
        if (old.status === 'open') return ok(res, { url: old.url, expires_at: o.expires_at });
        if (old.status === 'complete' && old.payment_status === 'paid') {
          await fulfilSession(supabase, old, o.stripe_account_id);
          return ok(res, { paid: true, url: `${APP_URL}/ticket?order_id=${o.id}&t=${o.access_token}` });
        }
        if (old.status === 'complete' && old.payment_status === 'unpaid') {
          return ok(res, { processing: true, url: `${APP_URL}/ticket?order_id=${o.id}&t=${o.access_token}` });
        }
        return err(res, 409, 'HOLD_EXPIRED', 'Your reservation ended. Please choose your tickets again.');
      }
      const { data: until, error } = await supabase.rpc('start_payment_window', { p_order_id: o.id, p_seconds: RESERVE_SECONDS });
      if (error) return rpcFailure(res, error);

      const line = (name, amount, quantity, note) => ({ price_data: { currency: 'myr', product_data: { name: name.slice(0, 240), ...(note ? { description: note.slice(0, 400) } : {}) }, unit_amount: amount }, quantity });
      const seated = seatWords(o.seats).join('; '); // the buyer checks their seats once more on Stripe's page
      const lines = o.discount_cents
        ? [line(`${event.title}: ${o.admissions} ticket${o.admissions > 1 ? 's' : ''}, promo ${o.promo_code}`, o.subtotal_cents - o.discount_cents, 1, seated)]
        : o.items.map((l, i) => line(`${event.title}: ${l.tier_name}`, l.unit_price_sen, l.qty, i === 0 ? seated : ''));
      // Always its own line, with its real name, so the buyer sees the full price before paying.
      if (o.buyer_fee_cents) lines.push(line(o.fee_label, o.buyer_fee_cents, 1));
      const link = `order_id=${o.id}&t=${o.access_token}`;
      const session = await stripe.checkout.sessions.create({
        mode: 'payment', line_items: lines, customer_email: o.buyer_email,
        expires_at: Math.max(Math.floor(Date.now() / 1000) + 31 * 60, Math.floor(new Date(until).getTime() / 1000) - SEAT_BUFFER_SECONDS),
        success_url: `${APP_URL}/ticket?${link}`,
        cancel_url: `${APP_URL}/event?slug=${event.slug}&cancelled=1&${link}`,
        metadata: { kind: 'tickets', order_id: o.id, org_id: org.id },
        // Direct charge: the buyer pays the organizer's own Stripe account.
        // Stripe takes its fee from the organizer, and ENTRA receives only its cut.
        payment_intent_data: {
          ...(o.fee_cents > 0 ? { application_fee_amount: o.fee_cents } : {}),
          description: `${event.title}: ${o.admissions} ticket${o.admissions > 1 ? 's' : ''}`.slice(0, 500),
          metadata: { order_id: o.id, org_id: org.id },
        },
      }, on(org.stripe_account_id, { idempotencyKey: `checkout_${o.id}_${Math.floor(Date.now() / 60e3)}` }));
      // Saved before the buyer gets the link: only this page can turn the order into tickets.
      const saved = await supabase.from('orders').update({ stripe_session_id: session.id, stripe_account_id: org.stripe_account_id }).eq('id', o.id);
      if (saved.error) throw saved.error;
      return ok(res, { url: session.url, expires_at: until });
    }

    if (req.method === 'POST' && action === 'release-hold') {
      const body = await readJson(req);
      const o = await openOrder(supabase, req, String(body.order_id || ''), String(body.token || ''));
      if (!o) return err(res, 404, 'not_found', 'Order not found.');
      if (o.status !== 'held') return ok(res, { result: 'already_released' });
      if (o.stripe_session_id) {
        // Close the payment page first. If that fails the buyer has already
        // paid, so the seats must stay theirs.
        try { await stripeClient().checkout.sessions.expire(o.stripe_session_id, {}, on(o.stripe_account_id)); }
        catch (e) { return ok(res, { result: 'payment_in_progress' }); }
      }
      const { data, error } = await supabase.rpc('release_ticket_holds', { p_order_id: o.id, p_new_status: 'cancelled' });
      return error ? rpcFailure(res, error) : ok(res, { result: data });
    }

    if (req.method === 'GET' && ['status', 'ticket-pdf', 'receipt-pdf'].includes(action)) {
      const read = () => openOrder(supabase, req, String(req.query.order_id || ''), String(req.query.t || ''));
      let o = await read();
      if (!o) return err(res, 404, 'not_found', 'We could not open this order. Use the link in your email, or sign in with the address you paid with.');
      // The buyer is back from Stripe but the webhook has not arrived yet, so ask Stripe directly.
      let processing = false;
      if (action === 'status' && req.query.check === '1' && o.stripe_session_id && ['held', 'expired'].includes(o.status)) {
        if (await rateLimit(supabase, `check:${o.id}`, 45, 60)) {
          try {
            const session = await stripeClient().checkout.sessions.retrieve(o.stripe_session_id, {}, on(o.stripe_account_id));
            if (session.payment_status === 'paid') {
              await fulfilSession(supabase, session, o.stripe_account_id);
              o = await read();
            } else if (session.status === 'complete' && session.payment_status === 'unpaid') {
              processing = true;
            } else if (session.status === 'open' && o.status === 'held') {
              processing = true;
            }
          } catch (e) {
            console.error('[entra] status stripe:', o.id, e.message);
            if (o.status === 'held') processing = true;
          }
        } else if (o.status === 'held') {
          processing = true;
        }
      }
      const ev = o.events;
      if (action === 'receipt-pdf') {
        if (!o.receipt_no) return err(res, 409, 'not_paid', 'There is no receipt for this order yet.');
        return sendPdf(res, await receiptPdf({ order: o, event: ev, org: ev.organizations }), `${receiptNo(o)}.pdf`);
      }
      const tickets = o.status === 'paid' ? await ticketsOf(supabase, o.id) : [];
      if (action === 'ticket-pdf') {
        if (!tickets.length) return err(res, 409, 'not_paid', 'There are no active tickets on this order.');
        return sendPdf(res, await ticketsPdf({ order: o, event: ev, tickets }), 'entra-tickets.pdf');
      }
      return ok(res, {
        status: o.status,
        processing,
        order: { id: o.id, kind: o.kind, guest_name: o.guest_name, items: o.items, subtotal_cents: o.subtotal_cents, discount_cents: o.discount_cents, promo_code: o.promo_code, buyer_fee_cents: o.buyer_fee_cents, fee_label: o.fee_label, total_cents: o.total_cents, expires_at: o.expires_at, buyer_email: o.buyer_email, receipt: o.receipt_no ? receiptNo(o) : null },
        event: { id: ev.id, title: ev.title, slug: ev.slug, organizer: ev.organizer, event_date: ev.event_date, venue: ev.venue, city: ev.city, status: ev.status },
        tickets,
      });
    }

    if (req.method === 'GET' && action === 'my-orders') {
      const s = await getSession(req, supabase);
      if (!s) return err(res, 401, 'unauthorized', 'Please sign in.');
      if (!(await hasAccepted(supabase, req, s.user, 'buyer'))) return askTerms(res);
      const cols = 'id, kind, status, total_cents, admissions, created_at, events (title, event_date, venue, city, slug)';
      const base = () => supabase.from('orders').select(cols).in('status', ['paid', 'refunded']).order('created_at', { ascending: false }).limit(100);
      const lists = [many(await base().eq('buyer_user_id', s.user.id))];
      if (s.user.email && s.user.email_confirmed_at) lists.push(many(await base().eq('buyer_email', s.user.email.toLowerCase())));
      const byId = new Map(lists.flat().map((o) => [o.id, o]));
      return ok(res, { orders: [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)) });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    // Buyers never see Stripe's technical wording.
    if (e.type && String(e.type).startsWith('Stripe')) { console.error('[entra] checkout stripe:', action, e.message); return err(res, 502, 'payment_unavailable', 'The payment page could not open. Please try again, or contact the organizer.'); }
    return failure(res, 'checkout', action, e);
  }
};
