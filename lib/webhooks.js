// ============================================================
// ENTRA: lib/webhooks.js
// Tells Stripe where to send its messages. The admin console has
// a button that does this, so nothing is set up by hand.
//
// Stripe shows a signing secret only once, when the endpoint is
// made. It is kept in system_state, which only the server can
// read. Secrets set in Vercel are used first, if there are any.
// ============================================================
const { APP_URL, stripeClient, stripeMode, one } = require('./server');

const EVENTS = {
  // Ticket payments happen on the organizers' own Stripe accounts.
  connect: ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired',
    'charge.updated', 'charge.refunded', 'charge.refund.updated', 'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.funds_withdrawn', 'charge.dispute.funds_reinstated', 'charge.dispute.closed',
    'account.updated', 'account.application.deauthorized', 'payout.created', 'payout.updated', 'payout.paid', 'payout.canceled', 'payout.failed', 'payout.reconciliation_completed'],
  // Premium subscriptions and identity checks happen on ENTRA's account.
  account: ['checkout.session.completed', 'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.payment_failed',
    'identity.verification_session.verified', 'identity.verification_session.requires_input', 'identity.verification_session.processing'],
};
const KEY = () => `stripe_secrets_${stripeMode()}`;
const URL = () => `${APP_URL}/api/webhook-stripe`;
const env = (k) => (process.env[k] || '').trim();

async function savedSecrets(supabase) {
  const row = one(await supabase.from('system_state').select('value').eq('key', KEY()));
  return (row && row.value) || {};
}

// { connect, account }: true when ENTRA can check messages from that side.
async function hookState(supabase) {
  const saved = await savedSecrets(supabase);
  return { connect: !!(env('STRIPE_CONNECT_WEBHOOK_SECRET') || saved.connect), account: !!(env('STRIPE_WEBHOOK_SECRET') || saved.account) };
}

// Checks that a message really came from Stripe.
async function verify(supabase, raw, signature) {
  let last = new Error('Stripe messages are not set up yet');
  const check = (list) => { for (const s of list.filter(Boolean)) { try { return stripeClient().webhooks.constructEvent(raw, signature, s); } catch (e) { last = e; } } return null; };
  const event = check([env('STRIPE_CONNECT_WEBHOOK_SECRET'), env('STRIPE_WEBHOOK_SECRET')]);
  if (event) return event;
  const saved = await savedSecrets(supabase), again = check([saved.connect, saved.account]);
  if (again) return again;
  throw last;
}

// Makes both endpoints. Ones this button made before are replaced.
async function install(supabase) {
  if (!/^https:\/\//.test(APP_URL)) throw Object.assign(new Error('Set APP_URL to your https address in Vercel first.'), { userMessage: true });
  const stripe = stripeClient(), old = (await stripe.webhookEndpoints.list({ limit: 100 })).data.filter((e) => e.url === URL() && e.metadata && e.metadata.app === 'entra');
  const make = (side) => stripe.webhookEndpoints.create({ url: URL(), enabled_events: EVENTS[side], connect: side === 'connect', api_version: '2024-06-20', description: `ENTRA: ${side === 'connect' ? 'ticket payments' : 'subscriptions'}`, metadata: { app: 'entra', side } });
  const connect = await make('connect'), account = await make('account');
  const { error } = await supabase.from('system_state').upsert({ key: KEY(), value: { connect: connect.secret, account: account.secret }, updated_at: new Date().toISOString() });
  if (error) throw error;
  // Only after the new secrets are saved, so no message is ever lost.
  for (const e of old) await stripe.webhookEndpoints.del(e.id);
  return { made: 2, replaced: old.length };
}

module.exports = { EVENTS, hookState, verify, install };
