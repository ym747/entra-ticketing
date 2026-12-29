// ============================================================
// ENTRA: lib/connect.js
// Each organizer's own Stripe account.
//
// ENTRA uses Stripe Connect direct charges:
//   * The buyer pays the organizer's Stripe account, not ENTRA.
//   * Stripe takes its card fee from the organizer.
//   * ENTRA receives only its own cut (application_fee_amount),
//     set by the organizer's plan or contract.
//   * Refunds and chargebacks come out of the organizer's balance.
//     If they cannot cover one, Stripe carries the loss, not ENTRA.
//
// So every call about a ticket payment is made on the organizer's
// account: on(account) adds the Stripe-Account header.
// ============================================================
const { APP_URL, siteUrl, stripeClient, stripeMode, one } = require('./server');
const { alertTeam } = require('./email');
const { catchUp } = require('./payouts');

const on = (account, extra) => ({ stripeAccount: account, ...extra });
const gone = (e) => ['account_invalid', 'resource_missing'].includes(e.code) || e.type === 'StripePermissionError';

// Where the organizer manages disputes, payouts and their bank account.
const dashboardUrl = (path = '') => `https://dashboard.stripe.com/${stripeMode() === 'live' ? '' : 'test/'}${path}`;

const flags = (a) => ({ stripe_charges_enabled: !!a.charges_enabled, stripe_payouts_enabled: !!a.payouts_enabled });

// Saves what Stripe says about an account, and tells your team once when a
// new organizer has finished everything and is waiting for approval.
async function saveOrg(supabase, orgId, patch) {
  const saved = one(await supabase.from('organizations').update(patch).eq('id', orgId).select('*'));
  if (saved && saved.approval_status === 'pending' && saved.tos_accepted_at && saved.stripe_charges_enabled) {
    await alertTeam(supabase, { subject: `New merchant to review: ${saved.name}`, ref_id: saved.id, dedupe: `review:${saved.id}`,
      message: `${saved.name} finished setting up.\n\nBusiness type: ${saved.business_type}\nRegistration: ${saved.ssm_number || 'not given'}\nWebsite: ${saved.website || 'not given'}\nIdentity check: ${saved.identity_status}\n\nApprove or decline them in the admin console: ${APP_URL}/admin` });
  }
  return saved;
}

async function createAccount(org, email) {
  const a = await stripeClient().accounts.create({
    country: 'MY', email,
    // The organizer pays Stripe's fees and answers for their own chargebacks.
    controller: { fees: { payer: 'account' }, losses: { payments: 'stripe' }, stripe_dashboard: { type: 'full' }, requirement_collection: 'stripe' },
    capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
    business_profile: { name: org.name, url: org.website && /^https?:\/\//.test(org.website) ? org.website : undefined },
    metadata: { org_id: org.id },
    // A double click makes one account. A minute later it is a new try, because Stripe repeats
    // its first answer to a key for a day, errors too.
  }, { idempotencyKey: `account_${org.id}_${org.stripe_account_id || 'first'}_${Math.floor(Date.now() / 60e3)}` });
  return a.id;
}

// The page on Stripe where the organizer adds their business and bank details.
async function setupLink(supabase, org, email, back) {
  const link = (account) => stripeClient().accountLinks.create({ account, type: 'account_onboarding',
    refresh_url: siteUrl(back, 'stripe=refresh'), return_url: siteUrl(back, 'stripe=returned') });
  const fresh = async () => { const id = await createAccount(org, email); await saveOrg(supabase, org.id, { stripe_account_id: id, stripe_charges_enabled: false, stripe_payouts_enabled: false }); return id; };
  if (!org.stripe_account_id) return (await link(await fresh())).url;
  try { return (await link(org.stripe_account_id)).url; }
  catch (e) {
    // The account belongs to another Stripe mode (test or live) or was removed.
    if (!gone(e)) throw e;
    return (await link(await fresh())).url;
  }
}

async function refresh(supabase, org) {
  try { return { account: await stripeClient().accounts.retrieve(org.stripe_account_id), org: null }; }
  catch (e) {
    if (!gone(e)) throw e;
    return { account: null, org: await saveOrg(supabase, org.id, { stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false }) };
  }
}

// Reads the account and saves its state. Returns what is still missing too.
async function syncAccount(supabase, org) {
  if (!org.stripe_account_id) return { org, needs: [], blocked: null };
  const r = await refresh(supabase, org);
  if (!r.account) return { org: r.org, needs: [], blocked: null };
  const q = r.account.requirements || {};
  return { org: await saveOrg(supabase, org.id, flags(r.account)), needs: q.currently_due || [], blocked: q.disabled_reason || null };
}

// What the organizer sees about their money, read live from Stripe.
async function moneyOf(supabase, org) {
  if (!org.stripe_account_id) return { connected: false };
  const s = await syncAccount(supabase, org);
  if (!s.org.stripe_account_id) return { connected: false };
  const me = on(s.org.stripe_account_id), stripe = stripeClient();
  const [balance, list] = await Promise.all([stripe.balance.retrieve({}, me), stripe.payouts.list({ limit: 12 }, me)]);
  await catchUp(supabase, s.org, list.data || []).catch((e) => console.error('[entra] payouts:', e.message));
  const myr = (rows) => (rows || []).filter((b) => b.currency === 'myr').reduce((n, b) => n + b.amount, 0);
  return {
    connected: true, charges: s.org.stripe_charges_enabled, payouts: s.org.stripe_payouts_enabled, needs: s.needs.length, blocked: s.blocked,
    available_cents: myr(balance.available), pending_cents: myr(balance.pending), dashboard: dashboardUrl(),
    history: (list.data || []).map((p) => ({ id: p.id, amount_cents: p.amount, status: p.status, arrives: new Date(p.arrival_date * 1000).toISOString(), problem: p.failure_message || null })),
  };
}

// Stops or restarts automatic payouts to the organizer's bank. With direct
// charges they can still pay out by hand from their own Stripe dashboard,
// unless Stripe has restricted that for your platform.
async function holdPayouts(org, hold) {
  await stripeClient().accounts.update(org.stripe_account_id, { settings: { payouts: { schedule: hold ? { interval: 'manual' } : { interval: 'daily', delay_days: 'minimum' } } } });
}

module.exports = { on, dashboardUrl, flags, saveOrg, setupLink, syncAccount, moneyOf, holdPayouts };
