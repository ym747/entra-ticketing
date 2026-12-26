// ============================================================
// ENTRA: lib/merchant-auth.js
// Merchant gate. Checks the session, 2FA, which organization the
// person belongs to, what their role may do, and that they have
// accepted the current terms.
//   owner    everything
//   manager  events, orders, guests, reports
//   finance  orders, refunds, reports, money and the ledger
//   gate     the scanner
// ============================================================
const { err, getSession, TERMS_VERSION, one, many } = require('./server');
const { hasAccepted } = require('./consent');

const ORG_SELECT = '*, plans (*)';

function featuresOf(org) {
  return { ...((org.plans && org.plans.features) || {}), ...(org.feature_overrides || {}) };
}
function ticketLimitOf(org) {
  if (org.custom_ticket_limit === -1) return null;
  return org.custom_ticket_limit != null ? org.custom_ticket_limit : (org.plans ? org.plans.ticket_limit : null);
}

async function workspacesFor(supabase, user) {
  const list = many(await supabase.from('organizations').select(ORG_SELECT).eq('owner_user_id', user.id).order('created_at').limit(5))
    .map((org) => ({ org, role: 'owner' }));
  // Staff invitations are matched by email, only once that email is confirmed.
  if (user.email && user.email_confirmed_at) {
    await supabase.from('org_members').update({ user_id: user.id }).eq('email', user.email.toLowerCase()).is('user_id', null);
  }
  const staff = many(await supabase.from('org_members').select(`role, organizations (${ORG_SELECT})`).eq('user_id', user.id).limit(20));
  for (const m of staff) {
    if (m.organizations && featuresOf(m.organizations).staff) list.push({ org: m.organizations, role: m.role });
  }
  return list;
}

// Session + 2FA only. Used while an account is still being set up.
async function requireMerchantSession(req, res, supabase) {
  const s = await getSession(req, supabase);
  if (!s) { err(res, 401, 'unauthorized', 'Please sign in.'); return null; }
  if (s.aal !== 'aal2') { err(res, 403, 'mfa_required', 'Two-factor sign-in is required.'); return null; }
  return s.user;
}

// Owners accept for their organization. Gate staff are asked when they sign in,
// never in the middle of a show.
async function termsAccepted(supabase, req, user, org, role) {
  if (role === 'gate') return true;
  if (role === 'owner' && org.tos_version === TERMS_VERSION) return true;
  if (!(await hasAccepted(supabase, req, user, role === 'owner' ? 'merchant' : 'staff'))) return false;
  if (role === 'owner') {
    const at = { tos_accepted_at: new Date().toISOString(), tos_version: TERMS_VERSION };
    const { error } = await supabase.from('organizations').update(at).eq('id', org.id);
    if (error) throw error;
    Object.assign(org, at);
  }
  return true;
}
const askTerms = (res) => err(res, 403, 'terms_required', 'Please accept the current terms to continue.');

// `allowed`: the roles that may do this, besides the owner.
async function requireMerchant(req, res, supabase, allowed = ['manager']) {
  const user = await requireMerchantSession(req, res, supabase);
  if (!user) return null;
  const spaces = await workspacesFor(supabase, user);
  const wanted = req.headers['x-entra-org'];
  const pick = spaces.find((w) => w.org.id === wanted) || spaces[0];
  if (!pick) { err(res, 403, 'no_organization', 'Set up your organizer account first.'); return null; }
  if (pick.role !== 'owner' && !allowed.includes(pick.role)) { err(res, 403, 'role', 'Your role does not allow this.'); return null; }
  if (!(await termsAccepted(supabase, req, user, pick.org, pick.role))) { askTerms(res); return null; }
  return { user, org: pick.org, role: pick.role, features: featuresOf(pick.org) };
}

module.exports = { requireMerchant, requireMerchantSession, workspacesFor, termsAccepted, askTerms, featuresOf, ticketLimitOf };
