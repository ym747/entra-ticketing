// ============================================================
// ENTRA — lib/merchant-auth.js
// Merchant gate: bearer token -> Supabase Auth user ->
// the organization they own. Service-role lookup, so it works
// regardless of RLS.
// ============================================================
const { err } = require('./server');

async function getOrgForUser(supabase, userId) {
  const { data } = await supabase
    .from('organizations')
    .select('*')
    .eq('owner_user_id', userId)
    .limit(1);
  return data && data[0] ? data[0] : null;
}

// Returns { user, org }, or null after writing an error response.
async function requireMerchant(req, res, supabase) {
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    err(res, 401, 'unauthorized', 'Merchant sign in required.');
    return null;
  }
  const token = header.slice(7).trim();
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) {
    err(res, 401, 'unauthorized', 'Invalid or expired session.');
    return null;
  }
  const org = await getOrgForUser(supabase, data.user.id);
  if (!org) {
    err(res, 403, 'no_organization', 'Complete merchant onboarding first.');
    return null;
  }
  return { user: data.user, org };
}

module.exports = { requireMerchant, getOrgForUser };
