const Stripe = require('stripe');
const { ok } = require('../lib/server');
const { requireAdmin } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const accountId = String(req.query.account_id || '').trim();
    if (!accountId) return res.status(400).json({ error: 'Missing account_id' });
    if (!process.env.STRIPE_SECRET_KEY) return res.status(500).json({ error: 'STRIPE_SECRET_KEY not set' });

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const acct = await stripe.accounts.retrieve(accountId);

    return ok(res, {
      id: acct.id,
      charges_enabled: Boolean(acct.charges_enabled),
      payouts_enabled: Boolean(acct.payouts_enabled),
      details_submitted: Boolean(acct.details_submitted),
      requirements_due: acct.requirements?.currently_due || [],
    });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Stripe check failed' });
  }
};
