/**
 * ENTRA — POST /api/admin-toggle-payout
 * Platform kill-switch: freeze / unfreeze an organizer.
 * Requires: Bearer <supabase token> + profile.role = 'admin'.
 *
 * Body: { org_id: '<uuid>', is_frozen: true|false }
 *
 * Freezing:
 *   - sets organizations.is_frozen = true  → /api/create-checkout refuses new sales
 *   - best-effort switches the connected account's payout schedule to
 *     "manual" on Stripe so pending transfers are held
 * Unfreezing reverts both.
 */
const {
  ok, bad, boom, readJson, requireUser, stripeClient,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 'POST only');

  try {
    const auth = await requireUser(req, res, ['admin']);
    if (!auth) return null;
    const { supabase } = auth;

    const body = await readJson(req);
    const org_id = String(body.org_id || '');
    const is_frozen = !!body.is_frozen;
    if (!/^[0-9a-f-]{36}$/.test(org_id)) return bad(res, 'Valid org_id required');

    const { data: org } = await supabase
      .from('organizations')
      .select('id, name, stripe_account_id, is_frozen')
      .eq('id', org_id)
      .single();
    if (!org) return bad(res, 'Organization not found');

    /* 1. Flip the DB flag (blocks new checkouts immediately) ---------- */
    const { data: updated, error } = await supabase
      .from('organizations')
      .update({ is_frozen })
      .eq('id', org_id)
      .select('id, name, is_frozen, charges_enabled, payouts_enabled')
      .single();
    if (error) return boom(res, error);

    /* 2. Best-effort: pause/resume Stripe payouts --------------------- */
    let stripe_action = 'skipped';
    if (org.stripe_account_id) {
      try {
        const stripe = stripeClient();
        await stripe.accounts.update(org.stripe_account_id, {
          settings: {
            payouts: {
              schedule: { interval: is_frozen ? 'manual' : 'daily' },
            },
          },
        });
        stripe_action = is_frozen ? 'payouts_set_manual' : 'payouts_resumed';
      } catch (e) {
        // Express accounts may reject schedule changes — the DB flag still
        // blocks all new sales, which is the critical control.
        stripe_action = `stripe_rejected: ${e.message}`;
        console.warn('[entra:killswitch] stripe update failed:', e.message);
      }
    }

    console.log(`[entra:killswitch] org ${org.name} → ${is_frozen ? 'FROZEN' : 'UNFROZEN'} (${stripe_action})`);
    return ok(res, { organization: updated, stripe_action });
  } catch (e) {
    return boom(res, e);
  }
};
