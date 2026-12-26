// ============================================================
// ENTRA: lib/consent.js
// Keeps proof of who accepted the terms: which documents, which
// version, when, and from which address. Everyone is asked before
// an account is made, and again when TERMS_VERSION changes.
//   buyer     Terms of Service, Privacy notice
//   merchant  the same, and the ENTRA Merchant Sales Agreement
//   staff     invited by a merchant: Terms of Service, Privacy notice
// ============================================================
const { TERMS_VERSION, getClientIp, one } = require('./server');

// The words are at /legal.
const DOCUMENTS = { buyer: ['terms', 'privacy'], staff: ['terms', 'privacy'], merchant: ['terms', 'privacy', 'merchant_sales_agreement'] };

// Somebody who only works for an organizer does not sign that organizer's agreement.
async function kindOf(supabase, user, portal) {
  if (portal !== 'merchant') return 'buyer';
  if (one(await supabase.from('organizations').select('id').eq('owner_user_id', user.id).limit(1))) return 'merchant';
  const email = (user.email || '').toLowerCase();
  const member = one(await supabase.from('org_members').select('id').eq('user_id', user.id).limit(1)) || (email && user.email_confirmed_at && one(await supabase.from('org_members').select('id').eq('email', email).limit(1)));
  return member ? 'staff' : 'merchant';
}

async function record(supabase, req, user, kind, at) {
  const { error } = await supabase.from('consents').upsert({
    user_id: user.id, email: (user.email || '').toLowerCase(), portal: kind, version: TERMS_VERSION, documents: DOCUMENTS[kind], ip: getClientIp(req),
    user_agent: String(req.headers['user-agent'] || '').slice(0, 300), accepted_at: (at || new Date()).toISOString(),
  }, { onConflict: 'user_id,portal,version', ignoreDuplicates: true });
  if (error) throw error;
}

async function hasAccepted(supabase, req, user, kind) {
  const enough = kind === 'staff' ? ['staff', 'merchant'] : [kind];
  if (one(await supabase.from('consents').select('id').eq('user_id', user.id).in('portal', enough).eq('version', TERMS_VERSION).limit(1))) return true;
  // Ticked on the sign-up form, before the email address was confirmed.
  const m = user.user_metadata || {}, at = new Date(m.terms_accepted_at || '');
  if (m.terms_version !== TERMS_VERSION || !enough.includes(m.terms_portal) || Number.isNaN(+at) || at > Date.now() + 60e3) return false;
  await record(supabase, req, user, m.terms_portal, at);
  return true;
}

module.exports = { record, hasAccepted, kindOf };
