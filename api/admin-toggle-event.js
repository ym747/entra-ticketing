const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { event_id, status } = req.body || {};
    if (!event_id || !['live', 'paused', 'hidden'].includes(status)) {
      return res.status(400).json({ error: 'Invalid event_id or status' });
    }

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from('events')
      .update({ status })
      .eq('id', event_id)
      .select('*')
      .single();

    if (error) return res.status(500).json({ error: error.message });

    await logAdminAction(supabase, admin.email, 'toggle_event', 'event', event_id, { status });

    return ok(res, { updated: true, event: data });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Failed to update event' });
  }
};
