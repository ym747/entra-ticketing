/**
 * ENTRA — Unified Super-Admin API (1 Vercel Serverless Function)
 * Routes via ?action=overview | send-email | refund-order | toggle-event | update-org | stripe-status | order-tickets | resend-ticket
 */
const Stripe = require('stripe');
const { Resend } = require('resend');
const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

function getOrderCents(o) {
  const direct = o.total_cents ?? o.amount_cents ?? o.total ?? (o.amount ? o.amount * 100 : 0);
  if (Number(direct) > 0) return Number(direct);

  let items = o.items;
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  if (!Array.isArray(items)) return 0;

  return items.reduce((sum, item) => {
    const qty = Number(item.qty ?? item.quantity ?? 1) || 1;
    const unitCents =
      Number(item.price_cents ?? item.unit_price_cents ?? item.amount_cents ?? 0) ||
      Math.round((Number(item.price ?? item.unit_price ?? item.amount ?? 0) || 0) * 100);
    return sum + qty * unitCents;
  }, 0);
}

module.exports = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const action = String(req.query.action || '').trim();
    const supabase = supabaseAdmin();

    // ── OVERVIEW ───────────────────────────────────────────────
    if (action === 'overview' && req.method === 'GET') {
      const [orgsRes, eventsRes, ordersRes, ticketsRes, logsRes] = await Promise.all([
        supabase.from('organizations').select('*'),
        supabase.from('events').select('*'),
        supabase.from('orders').select('*, events(title)').limit(200),
        supabase.from('tickets').select('*'),
        supabase.from('admin_logs').select('*').order('created_at', { ascending: false }).limit(100),
      ]);

      if (orgsRes.error) return res.status(500).json({ error: 'organizations: ' + orgsRes.error.message });
      if (eventsRes.error) return res.status(500).json({ error: 'events: ' + eventsRes.error.message });
      if (ordersRes.error) return res.status(500).json({ error: 'orders: ' + ordersRes.error.message });
      if (ticketsRes.error) return res.status(500).json({ error: 'tickets: ' + ticketsRes.error.message });

      const orgs = orgsRes.data || [];
      const events = eventsRes.data || [];
      const orders = ordersRes.data || [];
      const tickets = ticketsRes.data || [];
      const logs = logsRes.error ? [] : (logsRes.data || []);

      const normalizedOrders = orders
        .map((o) => ({
          ...o,
          total_cents: getOrderCents(o),
          buyer_email: o.buyer_email || o.email || o.customer_email || '',
        }))
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

      const paidOrders = normalizedOrders.filter((o) => o.status === 'paid' || o.status === 'completed');
      const refundedOrders = normalizedOrders.filter((o) => o.status === 'refunded');
      const uniqueBuyers = new Set(
        paidOrders.map((o) => String(o.buyer_email || '').toLowerCase()).filter(Boolean)
      );

      return ok(res, {
        admin: { email: admin.email },
        stats: {
          total_merchants: orgs.length,
          connected_merchants: orgs.filter((o) => Boolean(o.stripe_account_id)).length,
          total_buyers: uniqueBuyers.size,
          total_events: events.length,
          paid_orders: paidOrders.length,
          refunded_orders: refundedOrders.length,
          tickets_sold: tickets.length,
          checked_in: tickets.filter((t) => Boolean(t.checked_in || t.used_at || t.status === 'used')).length,
          gmv_cents: paidOrders.reduce((sum, o) => sum + o.total_cents, 0),
        },
        organizations: orgs,
        events,
        orders: normalizedOrders,
        logs,
      });
    }

    // ── SEND EMAIL ─────────────────────────────────────────────
    if (action === 'send-email' && req.method === 'POST') {
      const { to, fromEmail, subject, message } = req.body || {};
      if (!to || !subject || !message) return res.status(400).json({ error: 'Missing to, subject, or message' });
      if (!process.env.RESEND_API_KEY) return res.status(500).json({ error: 'RESEND_API_KEY is not configured in Vercel' });

      const resend = new Resend(process.env.RESEND_API_KEY);
      const { data, error } = await resend.emails.send({
        from: fromEmail || 'ENTRA <admin@entra.sbs>',
        to,
        subject,
        html: `<div style="font-family:sans-serif;white-space:pre-line;">${message}</div>`,
      });
      if (error) return res.status(500).json({ error: error.message || 'Send failed' });

      await logAdminAction(supabase, admin.email, 'send_email', 'email', to, { subject, resend_id: data?.id || null });
      return ok(res, { sent: true, id: data?.id || null });
    }

    // ── REFUND ORDER ───────────────────────────────────────────
    if (action === 'refund-order' && req.method === 'POST') {
      const { order_id } = req.body || {};
      if (!order_id) return res.status(400).json({ error: 'Missing order_id' });

      const { data: order, error: ordErr } = await supabase
        .from('orders')
        .select('*, events(org_id)')
        .eq('id', order_id)
        .single();

      if (ordErr || !order) return res.status(404).json({ error: 'Order not found' });
      if (order.status === 'refunded') return res.status(400).json({ error: 'Order already refunded' });

      let connectedAccountId = null;
      const orgId = order.org_id || order.events?.org_id;
      if (orgId) {
        const { data: org } = await supabase.from('organizations').select('stripe_account_id').eq('id', orgId).maybeSingle();
        connectedAccountId = org?.stripe_account_id || null;
      }

      let stripeRefundId = null;
      const pi = order.stripe_payment_intent_id || order.payment_intent_id;
      if (pi && process.env.STRIPE_SECRET_KEY) {
        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
        try {
          const refund = await stripe.refunds.create({ payment_intent: pi });
          stripeRefundId = refund.id;
        } catch (err) {
          if (err.code === 'resource_missing' && connectedAccountId) {
            const refund = await stripe.refunds.create({ payment_intent: pi }, { stripeAccount: connectedAccountId });
            stripeRefundId = refund.id;
          } else {
            throw err;
          }
        }
      }

      await supabase.from('orders').update({ status: 'refunded' }).eq('id', order_id);
      await supabase.from('tickets').update({ status: 'void' }).eq('order_id', order_id);
      await logAdminAction(supabase, admin.email, 'refund_order', 'order', order_id, { stripe_refund_id: stripeRefundId });

      return ok(res, { refunded: true, stripe_refund_id: stripeRefundId });
    }

    // ── TOGGLE EVENT ───────────────────────────────────────────
    if (action === 'toggle-event' && req.method === 'POST') {
      const { event_id, status } = req.body || {};
      if (!event_id || !['live', 'paused', 'hidden'].includes(status)) {
        return res.status(400).json({ error: 'Invalid event_id or status' });
      }
      const { data, error } = await supabase.from('events').update({ status }).eq('id', event_id).select('*').single();
      if (error) return res.status(500).json({ error: error.message });
      await logAdminAction(supabase, admin.email, 'toggle_event', 'event', event_id, { status });
      return ok(res, { updated: true, event: data });
    }

    // ── UPDATE ORG ─────────────────────────────────────────────
    if (action === 'update-org' && req.method === 'POST') {
      const { org_id, is_suspended, fee_bps } = req.body || {};
      if (!org_id) return res.status(400).json({ error: 'Missing org_id' });
      const patch = {};
      if (typeof is_suspended === 'boolean') patch.is_suspended = is_suspended;
      if (typeof fee_bps === 'number' && fee_bps >= 0 && fee_bps <= 3000) patch.fee_bps = Math.round(fee_bps);
      if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' });

      const { data, error } = await supabase.from('organizations').update(patch).eq('id', org_id).select('*').single();
      if (error) return res.status(500).json({ error: error.message });
      await logAdminAction(supabase, admin.email, 'update_org', 'organization', org_id, patch);
      return ok(res, { updated: true, organization: data });
    }

    // ── STRIPE STATUS ──────────────────────────────────────────
    if (action === 'stripe-status' && req.method === 'GET') {
      const accountId = String(req.query.account_id || '').trim();
      if (!accountId) return res.status(400).json({ error: 'Missing account_id' });
      if (!process.env.STRIPE_SECRET_KEY) return res.status(500).json({ error: 'STRIPE_SECRET_KEY not set' });

      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
      const acct = await stripe.accounts.retrieve(accountId);
      return ok(res, {
        id: acct.id,
        charges_enabled: Boolean(acct.charges_enabled),
        payouts_enabled: Boolean(acct.payouts_enabled),
        details_submitted: Boolean(acct.details_submitted),
        requirements_due: acct.requirements?.currently_due || [],
      });
    }

    // ── ORDER TICKETS (GET list / POST toggle check-in) ───────
    if (action === 'order-tickets') {
      if (req.method === 'GET') {
        const orderId = String(req.query.order_id || '').trim();
        if (!orderId) return res.status(400).json({ error: 'Missing order_id' });
        const { data, error } = await supabase.from('tickets').select('*').eq('order_id', orderId);
        if (error) return res.status(500).json({ error: error.message });
        return ok(res, { tickets: data || [] });
      }
      if (req.method === 'POST') {
        const { ticket_id, checked_in } = req.body || {};
        if (!ticket_id) return res.status(400).json({ error: 'Missing ticket_id' });
        const patch = checked_in
          ? { checked_in: true, status: 'used', used_at: new Date().toISOString() }
          : { checked_in: false, status: 'valid', used_at: null };
        let { data, error } = await supabase.from('tickets').update(patch).eq('id', ticket_id).select('*').single();
        if (error) {
          ({ data, error } = await supabase.from('tickets').update({ status: checked_in ? 'used' : 'valid' }).eq('id', ticket_id).select('*').single());
        }
        if (error) return res.status(500).json({ error: error.message });
        await logAdminAction(supabase, admin.email, checked_in ? 'manual_checkin' : 'reset_checkin', 'ticket', ticket_id, { checked_in: Boolean(checked_in) });
        return ok(res, { updated: true, ticket: data });
      }
    }

    // ── RESEND TICKET ──────────────────────────────────────────
    if (action === 'resend-ticket' && req.method === 'POST') {
      const { order_id } = req.body || {};
      if (!order_id) return res.status(400).json({ error: 'Missing order_id' });
      if (!process.env.RESEND_API_KEY) return res.status(500).json({ error: 'RESEND_API_KEY is not configured in Vercel' });

      const { data: order, error: ordErr } = await supabase.from('orders').select('*, events(title)').eq('id', order_id).single();
      if (ordErr || !order) return res.status(404).json({ error: 'Order not found' });
      const buyerEmail = order.buyer_email || order.email;
      if (!buyerEmail) return res.status(400).json({ error: 'Order has no buyer email' });

      const { data: tickets } = await supabase.from('tickets').select('*').eq('order_id', order_id);
      const list = tickets || [];
      const ticketUrl = `https://entra.sbs/ticket.html?order_id=${encodeURIComponent(order_id)}`;
      const eventTitle = order.events?.title || 'Your ENTRA Event';

      const resend = new Resend(process.env.RESEND_API_KEY);
      const { data: sent, error: sendErr } = await resend.emails.send({
        from: 'ENTRA Support <support@entra.sbs>',
        to: buyerEmail,
        subject: `Your tickets for ${eventTitle}`,
        html: `
          <div style="font-family:sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#07040F;color:#ffffff;border-radius:12px;">
            <h2 style="margin:0 0 12px;color:#E8FF5A;">Your ENTRA Tickets</h2>
            <p style="margin:0 0 16px;color:#B9B2F0;">Here is a fresh copy of your tickets for <strong>${eventTitle}</strong>.</p>
            <p style="margin:0 0 20px;">Order ID: <code>${order_id}</code><br/>Tickets: <strong>${list.length}</strong></p>
            <a href="${ticketUrl}" style="display:inline-block;padding:12px 20px;background:#E8FF5A;color:#07040F;font-weight:bold;text-decoration:none;border-radius:8px;">Open My Tickets</a>
          </div>
        `,
      });
      if (sendErr) return res.status(500).json({ error: sendErr.message || 'Resend failed' });
      await logAdminAction(supabase, admin.email, 'resend_ticket', 'order', order_id, { to: buyerEmail, resend_id: sent?.id || null });
      return ok(res, { sent: true, to: buyerEmail });
    }

    return res.status(400).json({ error: `Unknown action or method: ${action} (${req.method})` });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Server error' });
  }
};
