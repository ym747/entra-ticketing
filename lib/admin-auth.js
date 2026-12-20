/**
 * ENTRA — Shared Super-Admin auth & audit logger
 */
const { supabaseAdmin } = require('./server');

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

async function logAdminAction(supabase, adminEmail, action, targetType, targetId, meta = {}) {
  try {
    await supabase.from('admin_logs').insert({
      admin_email: adminEmail,
      action,
      target_type: targetType,
      target_id: String(targetId || ''),
      meta,
    });
  } catch (e) {
    console.warn('[admin_logs] failed to write log:', e.message);
  }
}

module.exports = { requireAdmin, logAdminAction };
