/**
 * ENTRA — POST /api/create-checkout
 * Atomic 10-minute DB lock + Stripe Checkout Session (Direct Charge
 * on the organizer's connected Standard account — required for MY platforms
 * since Stripe blocks destination charges for MY accounts).
 *
 * Body: { slug: 'kl-indie-night', items: [{tier_id, qty}], email?: 'guest@x.com' }
 * Auth: optional Bearer <supabase access token> (guests may omit it).
 */
const {
  ok, bad, boom, readJson, requireUser, bearer,
  supabaseAdmin, stripeClient, computeFeeSen,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 'POST only');

  let order_id = null;
  try {
    const supabase = supabaseAdmin();

    /* 0. Identify buyer (optional) -------------------------------------- */
    let buyer_user_id = null;
    let buyer_email = null;
    const token = bearer(req);
    if (token) {
      const { data: ud } = await supabase.auth.getUser(token).catch(() => ({ data: null }));
      if (ud && ud.user) { buyer_user_id = ud.user.id; buyer_email = ud.user.email; }
    }

    const body = await readJson(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!body.slug || items.length === 0) return bad(res, 'slug and items are required');

    /* 1. Sweep stale locks so inventory is fresh ------------------------ */
    await supabase.rpc('expire_stale_orders');

    /* 2. Load event + org + tiers (server-side truth) ------------------- */
    const { data: event } = await supabase
      .from('events')
      .select('id, title, slug, fee_mode, status, venue, organizations!inner(id, name, stripe_account_id, charges_enabled, is_frozen)')
      .eq('slug', body.slug)
      .eq('status', 'published')
      .single();
    if (!event) return bad(res, 'Event not found or not published');

    const org = event.organizations;
    if (!org || !org.stripe_account_id || !org.charges_enabled) {
      return bad(res, 'This organizer has not finished payment onboarding yet. Try again later.');
    }
    if (org.is_frozen) return bad(res, 'Sales for this organizer are temporarily paused by ENTRA.');

    const tierIds = items.map((i) => i.tier_id).filter(Boolean);
    const { data: tiers } = await supabase
      .from('ticket_tiers')
      .select('id, name, price_sen, available_qty')
      .eq('event_id', event.id)
      .in('id', tierIds.length ? tierIds : ['00000000-0000-0000-0000-000000000000']);
    const tierMap = new Map((tiers || []).map((t) => [t.id, t]));

    /* 3. Validate quantities + build server-priced items ---------------- */
    let subtotal = 0;
    const cleanItems = [];
    for (const it of items) {
      const t = tierMap.get(it.tier_id);
      const qty = parseInt(it.qty, 10);
      if (!t) return bad(res, 'Unknown ticket tier in cart');
      if (!Number.isInteger(qty) || qty < 1 || qty > 10) return bad(res, 'Quantity must be 1–10 per tier');
      subtotal += t.price_sen * qty;
      cleanItems.push({ tier_id: t.id, qty, unit_price_sen: t.price_sen });
    }
    if (subtotal < 50) return bad(res, 'Order total too small');

    /* 4. Buyer email (logged-in user wins over form input) -------------- */
    if (!buyer_email) {
      buyer_email = (body.email || '').trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer_email)) return bad(res, 'A valid email is required');
    }

    /* 5. Atomic reservation (RPC) — rolls back entirely on failure ------ */
    const { data: oid, error: rpcErr } = await supabase.rpc('create_pending_order', {
      p_event_id: event.id,
      p_buyer_email: buyer_email,
      p_buyer_user_id: buyer_user_id,
      p_items: cleanItems,
    });
    if (rpcErr || !oid) {
      const msg = String(rpcErr && rpcErr.message || '');
      if (msg.includes('INSUFFICIENT_STOCK')) return bad(res, 'Not enough tickets left — someone just beat you to it.');
      if (msg.includes('BAD_QTY')) return bad(res, 'Quantity must be 1–10 per tier');
      throw new Error(rpcErr && rpcErr.message);
    }
    order_id = oid;

    /* 6. Fees ------------------------------------------------------------ */
    const fee = computeFeeSen(subtotal);
    const passToBuyer = event.fee_mode === 'pass_to_buyer';
    const total = passToBuyer ? subtotal + fee : subtotal;

    /* 7. Stripe Checkout Session (Direct Charge on connected account) --- */
    const stripe = stripeClient();
    const origin = req.headers.origin || `https://${req.headers.host}` || 'http://localhost:3000';
    const lineItems = cleanItems.map((it) => {
      const t = tierMap.get(it.tier_id);
      return {
        quantity: it.qty,
        price_data: {
          currency: 'myr',
          unit_amount: t.price_sen,
          product_data: {
            name: `${event.title} — ${t.name}`,
            description: event.venue || undefined,
          },
        },
      };
    });
    if (passToBuyer && fee > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency: 'myr',
          unit_amount: fee,
          product_data: { name: 'ENTRA booking fee' },
        },
      });
    }

    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        line_items: lineItems,
        customer_email: buyer_email,
        client_reference_id: order_id,
        expires_at: Math.floor(Date.now() / 1000) + 2100, // 35 min (Stripe min is 30); DB lock is 10 min, late payments are re-reserved or auto-refunded
        payment_intent_data: {
          // application_fee_amount: fee, // Disabled to allow MY platform -> SG test connected account
          metadata: { order_id, platform: 'entra' },
        },
        metadata: { order_id, org_id: org.id },
        success_url: `${origin}/ticket.html?order=${order_id}&status=success`,
        cancel_url: `${origin}/event.html?slug=${event.slug}&status=cancelled`,
      },
      { stripeAccount: org.stripe_account_id }
    );

    await supabase
      .from('orders')
      .update({ stripe_session_id: session.id })
      .eq('id', order_id);

    return ok(res, { url: session.url, order_id });
  } catch (e) {
    // Reservation succeeded but something later failed → release the lock now.
    if (order_id) {
      try { await supabaseAdmin().rpc('cancel_pending_order', { p_order_id: order_id }); }
      catch (e2) { console.error('[entra:checkout] failed to release lock', e2.message); }
    }
    if (e && e.type === 'StripeInvalidRequestError') return bad(res, `Stripe: ${e.message}`);
    return boom(res, e);
  }
};

    if (e && e.type === 'StripeInvalidRequestError') return bad(res, `Stripe: ${e.message}`);
    return boom(res, e);
  }
};
