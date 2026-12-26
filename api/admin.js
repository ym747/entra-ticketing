// ============================================================
// ENTRA — api/admin.js
// Super Admin endpoints (ADMIN_EMAILS + bearer session; every
// action is audit-logged to public.admin_logs):
//   GET  ?action=overview                       KPIs + recent orders
//   GET  ?action=inquiries[&type=&status=]      inbox
//   GET  ?action=order-tickets&order_id=        tickets of an order
//   POST ?action=send-email                     reply to an inquiry
//   POST ?action=refund-order                   Stripe refund + void
//   POST ?action=resend-ticket                  re-deliver ticket email
//   POST ?action=toggle-event                   live/paused/hidden/...
//   POST ?action=update-org                     fee/approval/suspend
//   POST ?action=stripe-status                  sync a Connect account
//   POST ?action=update-inquiry                 new/contacted/closed
//   POST ?action=approve-merchant               approval gate + email
// ============================================================
const {
  supabaseAdmin, stripeClient, resendClient, ok, err, allowCors,
  readJson, APP_URL,
} = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');
const { ticketEmail, merchantApprovedEmail, qrAttachments } = require('../lib/email-templates');

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const supabase = supabaseAdmin();
  const action = req.query.action;

  try {
    const admin = await requireAdmin(req, res, supabase);
    if (!admin) return;
    const adminEmail = admin.email.toLowerCase();

    // ---------------- overview ----------------
    if (req.method === 'GET' && action === 'overview') {
      const { data: orders } = await supabase
        .from('orders')
        .select('id, status, subtotal_cents, fee_cents, total_cents, buyer_email, created_at, events (title, slug)')
        .order('created_at', { ascending: false })
        .limit(500);
      const all = orders || [];
      const paid = all.filter((o) => o.status === 'paid');
      const gross = paid.reduce((s, o) => s + o.total_cents, 0);
      const fees = paid.reduce((s, o) => s + o.fee_cents, 0);
      const reserves = paid.reduce((s, o) => s + o.subtotal_cents, 0);

      const { count: merchants } = await supabase.from('organizations').select('id', { count: 'exact', head: true });
      const { count: approved } = await supabase.from('organizations').select('id', { count: 'exact', head: true }).eq('approval_status', 'approved');
      const { count: liveEvents } = await supabase.from('events').select('id', { count: 'exact', head: true }).eq('status', 'live');
      const { count: openInquiries } = await supabase.from('inquiries').select('id', { count: 'exact', head: true }).eq('status', 'new');
      const { count: ticketsIssued } = await supabase.from('tickets').select('id', { count: 'exact', head: true });
      const { count: checkedIn } = await supabase.from('tickets').select('id', { count: 'exact', head: true }).eq('checked_in', true);

      return ok(res, {
        kpis: {
          gross_volume_cents: gross,
          platform_fees_cents: fees,
          organizer_reserves_cents: reserves,
          paid_orders: paid.length,
          held_orders: all.filter((o) => o.status === 'held').length,
          refunded_orders: all.filter((o) => o.status === 'refunded').length,
          merchants: merchants || 0,
          approved_merchants: approved || 0,
          live_events: liveEvents || 0,
          open_inquiries: openInquiries || 0,
          tickets_issued: ticketsIssued || 0,
          tickets_checked_in: checkedIn || 0,
        },
        recent_orders: all.slice(0, 12),
      });
    }

    // ---------------- inquiries inbox ----------------
    if (req.method === 'GET' && action === 'inquiries') {
      let query = supabase.from('inquiries').select('*').order('created_at', { ascending: false }).limit(200);
      const type = req.query.type;
      const status = req.query.status;
      if (type && type !== 'all') query = query.eq('inquiry_type', type);
      if (status && status !== 'all') query = query.eq('status', status);
      const { data } = await query;
      return ok(res, { inquiries: data || [] });
    }

    if (req.method === 'POST' && action === 'update-inquiry') {
      const body = await readJson(req);
      if (!['new', 'contacted', 'closed'].includes(body.status)) {
        return err(res, 400, 'bad_status', 'Unknown inquiry status.');
      }
      const { data, error } = await supabase
        .from('inquiries').update({ status: body.status }).eq('id', String(body.id || '')).select('*').limit(1);
      if (error || !data || !data[0]) return err(res, 404, 'not_found', 'Inquiry not found.');
      await logAdminAction(supabase, adminEmail, 'update_inquiry', 'inquiry', body.id, { status: body.status });
      return ok(res, { inquiry: data[0] });
    }

    // ---------------- reply by email ----------------
    if (req.method === 'POST' && action === 'send-email') {
      const body = await readJson(req);
      const to = String(body.to || '').trim();
      const subject = String(body.subject || '').slice(0, 200);
      const message = String(body.message || '').slice(0, 20000);
      if (!to || !subject || !message) return err(res, 400, 'bad_request', 'To, subject and message are required.');

      const resend = resendClient();
      const EMAIL_FROM = process.env.EMAIL_FROM;
      if (!resend || !EMAIL_FROM) return err(res, 500, 'email_unconfigured', 'RESEND_API_KEY / EMAIL_FROM missing.');
      await resend.emails.send({ from: EMAIL_FROM, to, subject, text: message });
      await logAdminAction(supabase, adminEmail, 'send_email', 'email', to, { subject });
      return ok(res, { sent: true });
    }

    // ---------------- organizations directory (Merchants tab) ----------------
    if (req.method === 'GET' && action === 'organizations') {
      const { data: orgs } = await supabase
        .from('organizations').select('*').order('created_at', { ascending: false }).limit(200);
      let emailById = {};
      try {
        const { data: users } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
        emailById = Object.fromEntries(((users && users.users) || []).map((u) => [u.id, u.email]));
      } catch (e) { /* auth admin list unavailable */ }
      return ok(res, {
        organizations: (orgs || []).map((o) => ({ ...o, owner_email: emailById[o.owner_user_id] || null })),
      });
    }

    // ---------------- events directory (Events tab) ----------------
    if (req.method === 'GET' && action === 'events') {
      const { data: events } = await supabase
        .from('events').select('*, organizations (name)').order('created_at', { ascending: false }).limit(300);
      return ok(res, { events: events || [] });
    }

    // ---------------- audit log ----------------
    if (req.method === 'GET' && action === 'logs') {
      const { data: logs } = await supabase
        .from('admin_logs').select('*').order('created_at', { ascending: false }).limit(200);
      return ok(res, { logs: logs || [] });
    }

    // ---------------- orders directory (Orders tab) ----------------
    if (req.method === 'GET' && action === 'orders') {
      let query = supabase
        .from('orders')
        .select('id, status, buyer_email, buyer_ip, subtotal_cents, fee_cents, total_cents, stripe_payment_intent_id, created_at, events (title, slug, tiers, combos)')
        .order('created_at', { ascending: false })
        .limit(300);
      if (req.query.status && req.query.status !== 'all') query = query.eq('status', req.query.status);
      const { data: orders } = await query;
      return ok(res, { orders: orders || [] });
    }

    // ---------------- order tickets ----------------
    if (req.method === 'GET' && action === 'order-tickets') {
      const orderId = String(req.query.order_id || '');
      const { data: order } = await supabase
        .from('orders').select('*, events (title)').eq('id', orderId).limit(1);
      if (!order || !order[0]) return err(res, 404, 'not_found', 'Order not found.');
      const { data: tickets } = await supabase
        .from('tickets').select('id, tier_id, seat_label, qr_hash, status, checked_in, used_at')
        .eq('order_id', orderId).order('created_at');
      return ok(res, { order: order[0], tickets: tickets || [] });
    }

    // ---------------- refund ----------------
    if (req.method === 'POST' && action === 'refund-order') {
      const body = await readJson(req);
      const orderId = String(body.order_id || '');
      const { data: found } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
      const order = found && found[0];
      if (!order) return err(res, 404, 'not_found', 'Order not found.');
      if (order.status === 'refunded') return err(res, 400, 'already_refunded', 'Order already refunded.');

      const stripe = stripeClient();
      let refund = null;
      if (order.stripe_payment_intent_id) {
        refund = await stripe.refunds.create({
          payment_intent: order.stripe_payment_intent_id,
          metadata: { order_id: orderId, by: adminEmail },
        });
      }
      await supabase.from('orders').update({ status: 'refunded' }).eq('id', orderId);
      await supabase.from('tickets').update({ status: 'void' }).eq('order_id', orderId);
      await logAdminAction(supabase, adminEmail, 'refund_order', 'order', orderId, {
        refund_id: refund ? refund.id : null,
        amount_cents: order.total_cents,
      });
      return ok(res, { refunded: true, refund_id: refund ? refund.id : null });
    }

    // ---------------- resend ticket email ----------------
    if (req.method === 'POST' && action === 'resend-ticket') {
      const body = await readJson(req);
      const orderId = String(body.order_id || '');
      const { data: found } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
      const order = found && found[0];
      if (!order || order.status !== 'paid') return err(res, 404, 'not_found', 'Paid order not found.');

      const { data: ev } = await supabase.from('events').select('*').eq('id', order.event_id).limit(1);
      const event = (ev && ev[0]) || {};
      const { data: tks } = await supabase.from('tickets').select('*').eq('order_id', orderId).order('created_at');
      const skus = [...(event.tiers || []), ...(event.combos || [])];
      const tickets = (tks || []).map((t) => ({
        ...t,
        tier_name: (skus.find((s) => s.id === t.tier_id) || {}).name || 'Admission',
        code: String(t.qr_hash).slice(0, 8).toUpperCase(),
      }));

      const resend = resendClient();
      const EMAIL_FROM = process.env.EMAIL_FROM;
      if (!resend || !EMAIL_FROM) return err(res, 500, 'email_unconfigured', 'RESEND_API_KEY / EMAIL_FROM missing.');
      await resend.emails.send({
        from: EMAIL_FROM,
        to: order.buyer_email,
        subject: `Your tickets — ${event.title || 'ENTRA event'}`,
        html: ticketEmail({ order, event, tickets, appUrl: APP_URL }),
        attachments: await qrAttachments(tickets),
      });
      await logAdminAction(supabase, adminEmail, 'resend_ticket', 'order', orderId, { to: order.buyer_email });
      return ok(res, { sent: true });
    }

    // ---------------- event moderation ----------------
    if (req.method === 'POST' && action === 'toggle-event') {
      const body = await readJson(req);
      const status = String(body.status || '');
      if (!['draft', 'pending_review', 'live', 'paused', 'hidden'].includes(status)) {
        return err(res, 400, 'bad_status', 'Unknown status.');
      }
      const { data, error } = await supabase
        .from('events').update({ status }).eq('id', String(body.event_id || '')).select('id, title, status').limit(1);
      if (error || !data || !data[0]) return err(res, 404, 'not_found', 'Event not found.');
      await logAdminAction(supabase, adminEmail, 'toggle_event', 'event', body.event_id, { to: status });
      return ok(res, { event: data[0] });
    }

    // ---------------- organization control ----------------
    if (req.method === 'POST' && action === 'update-org') {
      const body = await readJson(req);
      const patch = {};
      if (body.fee_bps !== undefined) {
        const bps = Math.round(Number(body.fee_bps));
        if (!Number.isInteger(bps) || bps < 0 || bps > 2000) return err(res, 400, 'bad_fee', 'Fee must be 0-2000 bps.');
        patch.fee_bps = bps;
      }
      if (body.approval_status !== undefined) {
        if (!['pending', 'approved', 'suspended'].includes(body.approval_status)) {
          return err(res, 400, 'bad_status', 'Unknown approval status.');
        }
        patch.approval_status = body.approval_status;
      }
      if (body.is_suspended !== undefined) patch.is_suspended = !!body.is_suspended;
      if (body.identity_status !== undefined) {
        if (!['unverified', 'processing', 'verified', 'requires_input'].includes(body.identity_status)) {
          return err(res, 400, 'bad_status', 'Unknown identity status.');
        }
        patch.identity_status = body.identity_status;
      }
      if (!Object.keys(patch).length) return err(res, 400, 'nothing_to_update', 'No changes provided.');

      const { data, error } = await supabase
        .from('organizations').update(patch).eq('id', String(body.org_id || '')).select('*').limit(1);
      if (error || !data || !data[0]) return err(res, 404, 'not_found', 'Organization not found.');
      await logAdminAction(supabase, adminEmail, 'update_org', 'organization', body.org_id, patch);
      return ok(res, { org: data[0] });
    }

    // ---------------- Stripe status sync ----------------
    if (req.method === 'POST' && action === 'stripe-status') {
      const body = await readJson(req);
      const { data: found } = await supabase.from('organizations').select('*').eq('id', String(body.org_id || '')).limit(1);
      const org = found && found[0];
      if (!org) return err(res, 404, 'not_found', 'Organization not found.');
      if (!org.stripe_account_id) return ok(res, { org, synced: false, note: 'No Stripe account yet.' });

      const stripe = stripeClient();
      const account = await stripe.accounts.retrieve(org.stripe_account_id);
      const patch = {
        stripe_charges_enabled: !!account.charges_enabled,
        stripe_payouts_enabled: !!account.payouts_enabled,
      };
      const { data: updated } = await supabase.from('organizations').update(patch).eq('id', org.id).select('*').limit(1);
      await logAdminAction(supabase, adminEmail, 'stripe_status', 'organization', org.id, patch);
      return ok(res, { org: updated[0], synced: true });
    }

    // ---------------- approve merchant ----------------
    if (req.method === 'POST' && action === 'approve-merchant') {
      const body = await readJson(req);
      const { data, error } = await supabase
        .from('organizations')
        .update({ approval_status: 'approved', is_suspended: false })
        .eq('id', String(body.org_id || ''))
        .select('*')
        .limit(1);
      if (error || !data || !data[0]) return err(res, 404, 'not_found', 'Organization not found.');
      await logAdminAction(supabase, adminEmail, 'approve_merchant', 'organization', body.org_id, {});

      try {
        const { data: owner } = await supabase
          .from('organizations').select('owner_user_id').eq('id', body.org_id).limit(1);
        if (owner && owner[0] && owner[0].owner_user_id) {
          const { data: users } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
          const u = (users && users.users || []).find((x) => x.id === owner[0].owner_user_id);
          const resend = resendClient();
          const EMAIL_FROM = process.env.EMAIL_FROM;
          if (u && resend && EMAIL_FROM) {
            await resend.emails.send({
              from: EMAIL_FROM,
              to: u.email,
              subject: 'Your ENTRA organizer account is approved',
              html: merchantApprovedEmail({ org: data[0], appUrl: APP_URL }),
            });
          }
        }
      } catch (e) {
        console.error('[entra] approve email failed:', e.message);
      }
      return ok(res, { org: data[0] });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] admin error:', e.message);
    return err(res, 500, 'server_error', 'Something went wrong. Please try again.');
  }
};
