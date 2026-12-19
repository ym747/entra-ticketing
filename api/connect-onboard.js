/**
 * ENTRA — POST /api/connect-onboard
 * Merchant Stripe Connect onboarding via Embedded Components.
 * Requires: Bearer <supabase token> + profile.role = 'merchant'.
 *
 * Flow:
 *   1. Find (or reject if none) the caller's organization.
 *   2. If the org has no Stripe account → create an Express connected
 *      account and persist acct_....
 *   3. Create an AccountSession and return its client_secret for
 *      stripe.initEmbeddedComponents() on the dashboard.
 */
const {
  ok, bad, denied, boom, readJson, requireUser, stripeClient,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 'POST only');

  try {
    const auth = await requireUser(req, res, ['merchant']);
    if (!auth) return null; // 401 already written
    const { user, profile, supabase } = auth;

    // Organization must exist first (created from the dashboard).
    const { data: org } = await supabase
      .from('organizations')
      .select('*')
      .eq('owner_id', user.id)
      .order('created_at')
      .limit(1)
      .maybeSingle();
    if (!org) return bad(res, 'Create your organization on the dashboard first.');

    const stripe = stripeClient();

    /* 1. Create the connected account on first run ------------------- */
    let acctId = org.stripe_account_id;
    if (!acctId) {
      const account = await stripe.accounts.create({
        type: 'express',
        email: user.email,
        business_profile: { name: org.name },
        capabilities: {
          card_payments: { requested: true },
          transfers: { requested: true },
        },
        metadata: { platform: 'entra', org_id: org.id, owner_email: user.email },
      });
      acctId = account.id;
      await supabase.from('organizations')
        .update({ stripe_account_id: acctId })
        .eq('id', org.id);
      console.log('[entra:connect] created', acctId, 'for org', org.id);
    }

    /* 2. AccountSession for Embedded Components ---------------------- */
    const session = await stripe.accountSessions.create({
      account: acctId,
      components: {
        account_onboarding: { enabled: true },
        notification_banner: { enabled: true },
        payouts: { enabled: true },
      },
    });

    return ok(res, {
      account_id: acctId,
      client_secret: session.client_secret,
      charges_enabled: org.charges_enabled,
      org_name: org.name,
    });
  } catch (e) {
    if (e && e.type === 'StripeInvalidRequestError') return bad(res, `Stripe: ${e.message}`);
    return boom(res, e);
  }
};
