/**
 * ENTRA — GET/POST /api/admin-order-tickets
 * GET  ?order_id=... → list tickets for an order
 * POST { ticket_id, checked_in } → manually check in or reset a ticket
 */
const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const supabase = supabaseAdmin();

    if (req.method === 'GET') {
      const orderId = String(req.query.order_id || '').trim();
      if (!orderId) return res.status(400).json({ error: 'Missing order_id' });

      const { data, error } = await supabase
        .from('tickets')
        .select('*')
        .eq('order_id', orderId);

      if (error) return res.status(500).json({ error: error.message });
      return ok(res, { tickets: data || [] });
    }

    if (req.method === 'POST') {
      const { ticket_id, checked_in } = req.body || {};
      if (!ticket_id) return res.status(400).json({ error: 'Missing ticket_id' });

      const patch = checked_in
        ? { checked_in: true, status: 'used', used_at: new Date().toISOString() }
        : { checked_in: false, status: 'valid', used_at: null };

      // Try updating full patch; if schema lacks checked_in/used_at, fall back to status only
      let { data, error } = await supabase
        .from('tickets')
        .update(patch)
        .eq('id', ticket_id)
        .select('*')
        .single();

      if (error) {
        ({ data, error } = await supabase
          .from('tickets')
          .update({ status: checked_in ? 'used' : 'valid' })
          .eq('id', ticket_id)
          .select('*')
          .single());
      }

      if (error) return res.status(500).json({ error: error.message });

      await logAdminAction(
        supabase,
        admin.email,
        checked_in ? 'manual_checkin' : 'reset_checkin',
        'ticket',
        ticket_id,
        { checked_in: Boolean(checked_in) }
      );

      return ok(res, { updated: true, ticket: data });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Ticket lookup failed' });
  }
};
