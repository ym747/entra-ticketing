/**
 * ENTRA — POST /api/admin-toggle-org
 * Super-admin endpoint: suspend or restore a merchant organization.
 * Requires an `is_suspended` boolean column on `organizations` (default false).
 */
const { ok, boom, supabaseAdmin } = require('../lib/server');

async function requireAdmin(req, res) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    res.status(401).json({ error: 'Missing auth token' });
    return null;
  }

  const supabase = supabaseAdmin();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return null;
  }

  const allowed = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  if (!allowed.includes(String(user.email || '').toLowerCase())) {
    res.status(403).json({ error: 'Forbidden — admin access only' });
    return null;
  }

  return user;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const { org_id, is_suspended } = req.body || {};
    if (!org_id || typeof is_suspended !== 'boolean') {
      return res.status(400).json({ error: 'Missing org_id or boolean is_suspended' });
    }

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from('organizations')
      .update({ is_suspended })
      .eq('id', org_id)
      .select('id, name, is_suspended')
      .single();

    if (error) throw error;

    return ok(res, { updated: true, organization: data });
  } catch (e) {
    return boom(res, e);
  }
};
