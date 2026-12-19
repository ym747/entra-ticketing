/**
 * ENTRA — POST /api/connect-onboard
 * Merchant Stripe Connect onboarding (Standard account — required for MY platforms
 * since MY platforms cannot be loss-liable for Express/Custom accounts).
 */
const {
  ok, bad, boom, requireUser, stripeClient,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 'POST only');

  try {
    const auth = await requireUser(req, res, ['merchant']);
    if (!auth) return null;
    const { user, supabase } = auth;

    const { data: org } = await supabase
      .from('organizations')
      .select('*')
      .eq('owner_id', user.id)
      .order('created_at')
      .limit(1)
      .maybeSingle();
    if (!org) return bad(res, 'Create your organization on the dashboard first.');

    const stripe = stripeClient();

    /* 1. Create a Standard connected account on first run ----------- */
    let acctId = org.stripe_account_id;
    if (!acctId) {
      const account = await stripe.accounts.create({
        type: 'standard',
        country: 'MY',
        email: user.email,
        business_profile: { name: org.name },
        metadata: { platform: 'entra', org_id: org.id, owner_email: user.email },
      });
      acctId = account.id;
      await supabase.from('organizations')
        .update({ stripe_account_id: acctId })
        .eq('id', org.id);
      console.log('[entra:connect] created', acctId, 'for org', org.id);
    }

    /* 2. Hosted onboarding link (Standard accounts don't use Embedded Components) */
    const origin = req.headers.origin || 'https://entra-ticketing-black.vercel.app';
    const accountLink = await stripe.accountLinks.create({
      account: acctId,
      refresh_url: `${origin}/merchant/dashboard`,
      return_url: `${origin}/merchant/dashboard?stripe_onboarded=1`,
      type: 'account_onboarding',
    });

    return ok(res, {
      account_id: acctId,
      onboarding_url: accountLink.url,
      charges_enabled: org.charges_enabled,
      org_name: org.name,
    });
  } catch (e) {
    if (e && e.type === 'StripeInvalidRequestError') return bad(res, `Stripe: ${e.message}`);
    return boom(res, e);
  }
};

