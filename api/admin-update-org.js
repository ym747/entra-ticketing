const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { org_id, is_suspended, fee_bps } = req.body || {};
    if (!org_id) return res.status(400).json({ error: 'Missing org_id' });

    const patch = {};
    if (typeof is_suspended === 'boolean') patch.is_suspended = is_suspended;
    if (typeof fee_bps === 'number' && fee_bps >= 0 && fee_bps <= 3000) patch.fee_bps = Math.round(fee_bps);
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' });

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from('organizations')
      .update(patch)
      .eq('id', org_id)
      .select('*')
      .single();

    if (error) return res.status(500).json({ error: error.message });

    await logAdminAction(supabase, admin.email, 'update_org', 'organization', org_id, patch);

    return ok(res, { updated: true, organization: data });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Failed to update org' });
  }
};
