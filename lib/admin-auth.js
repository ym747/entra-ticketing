// ============================================================
// ENTRA — lib/admin-auth.js
// Super admin gate: bearer token -> Supabase Auth user ->
// email must be listed in the ADMIN_EMAILS env var.
// Every admin action is written to public.admin_logs.
// ============================================================
const { err } = require('./server');

function adminEmails() {
  return (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Returns the admin user, or null after writing an error response.
async function requireAdmin(req, res, supabase) {
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    err(res, 401, 'unauthorized', 'Sign in required.');
    return null;
  }
  const token = header.slice(7).trim();
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) {
    err(res, 401, 'unauthorized', 'Invalid or expired session.');
    return null;
  }
  const email = (data.user.email || '').toLowerCase();
  if (!adminEmails().includes(email)) {
    err(res, 403, 'forbidden', 'Super admin access required.');
    return null;
  }
  return data.user;
}

// Never throws — audit logging must not break the action itself.
async function logAdminAction(supabase, adminEmail, action, targetType, targetId, meta) {
  try {
    await supabase.from('admin_logs').insert({
      admin_email: adminEmail,
      action,
      target_type: targetType || null,
      target_id: targetId || null,
      meta: meta || null,
    });
  } catch (e) {
    console.error('[entra] admin log failed:', e.message);
  }
}

module.exports = { requireAdmin, logAdminAction, adminEmails };
