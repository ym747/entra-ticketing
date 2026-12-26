// ============================================================
// ENTRA: lib/admin-auth.js
// Super admin gate. All three must be true on every request:
// valid session, email on ADMIN_EMAILS, and 2FA passed.
// ============================================================
const { err, getSession } = require('./server');

const adminEmails = () => (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

async function requireAdmin(req, res, supabase) {
  const s = await getSession(req, supabase);
  if (!s) { err(res, 401, 'unauthorized', 'Sign in required.'); return null; }
  const email = (s.user.email || '').toLowerCase();
  if (!s.user.email_confirmed_at || !adminEmails().includes(email)) {
    err(res, 403, 'forbidden', 'Super admin access required.');
    return null;
  }
  if (s.aal !== 'aal2') { err(res, 403, 'mfa_required', 'Enter your authenticator code to continue.'); return null; }
  return s.user;
}

async function logAdminAction(supabase, adminEmail, action, targetType, targetId, meta) {
  const { error } = await supabase.from('admin_logs').insert({
    admin_email: adminEmail, action, target_type: targetType || null, target_id: targetId || null, meta: meta || null,
  });
  if (error) console.error('[entra] admin log failed:', error.message);
}

module.exports = { requireAdmin, logAdminAction };
