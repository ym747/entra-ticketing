/**
 * ENTRA — POST /api/admin-resend-ticket
 * Re-sends the ticket link & order confirmation email to the buyer.
 */
const { Resend } = require('resend');
const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { order_id } = req.body || {};
    if (!order_id) return res.status(400).json({ error: 'Missing order_id' });
    if (!process.env.RESEND_API_KEY) return res.status(500).json({ error: 'RESEND_API_KEY is not configured in Vercel' });

    const supabase = supabaseAdmin();
    const { data: order, error: ordErr } = await supabase
      .from('orders')
      .select('*, events(title, venue, event_date)')
      .eq('id', order_id)
      .single();

    if (ordErr || !order) return res.status(404).json({ error: 'Order not found' });

    const buyerEmail = order.buyer_email || order.email;
    if (!buyerEmail) return res.status(400).json({ error: 'Order has no buyer email' });

    const { data: tickets } = await supabase
      .from('tickets')
      .select('*')
      .eq('order_id', order_id);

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
          <p style="margin:24px 0 0;font-size:12px;color:#B9B2F0;">Need help? Reply to this email.</p>
        </div>
      `,
    });

    if (sendErr) return res.status(500).json({ error: sendErr.message || 'Resend failed' });

    await logAdminAction(supabase, admin.email, 'resend_ticket', 'order', order_id, {
      to: buyerEmail,
      resend_id: sent?.id || null,
      ticket_count: list.length,
    });

    return ok(res, { sent: true, to: buyerEmail, resend_id: sent?.id || null });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Failed to resend ticket' });
  }
};
