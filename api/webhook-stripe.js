// ============================================================
// ENTRA: api/webhook-stripe.js
// Stripe tells us what really happened to the money.
// If anything fails we answer 500 and Stripe sends it again.
//
// Two endpoints in Stripe point here (see lib/webhooks.js):
//   Connected accounts  ticket payments, refunds, disputes
//   Your account        Premium subscriptions, identity checks
// ============================================================
const { APP_URL, supabaseAdmin, stripeMode, one } = require('../lib/server');
const { verify } = require('../lib/webhooks');
const { retryEmails, sendNotice } = require('../lib/email');
const { flags, saveOrg } = require('../lib/connect');
const { fulfilSession, saveStripeFee, refundedInStripe, disputeMoney, disputeOpened, disputeClosed, refundFailed } = require('../lib/orders');
const { savePayout, matchPayout, orgOf } = require('../lib/payouts');
const { syncSubscription, idOf } = require('../lib/billing');

const must = ({ error }) => { if (error) throw error; };

// ---------- ticket payments, on an organizer's Stripe account ----------
async function onMerchant(supabase, type, obj, account) {
  switch (type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      if ((await fulfilSession(supabase, obj, account)) === 'fulfilled') await retryEmails(supabase, { limit: 2 }).catch((e) => console.error('[entra] retry:', e.message));
      return;
    case 'checkout.session.expired':
    case 'checkout.session.async_payment_failed': {
      const o = one(await supabase.from('orders').select('id').eq('stripe_session_id', obj.id).eq('stripe_account_id', account));
      if (o) must(await supabase.rpc('release_ticket_holds', { p_order_id: o.id, p_new_status: 'expired' }));
      return;
    }
    case 'charge.updated':
      return saveStripeFee(supabase, obj, account);
    case 'charge.refunded': return refundedInStripe(supabase, obj, account);
    case 'charge.refund.updated':
    case 'refund.failed': return obj.status === 'failed' ? refundFailed(supabase, obj, account) : undefined;
    case 'charge.dispute.created': return disputeOpened(supabase, obj, account);
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated': await disputeMoney(supabase, obj, account); return;
    case 'charge.dispute.closed': return disputeClosed(supabase, obj, account);
    case 'account.updated': {
      const org = one(await supabase.from('organizations').select('id').eq('stripe_account_id', account));
      if (org) await saveOrg(supabase, org.id, flags(obj));
      return;
    }
    case 'account.application.deauthorized':
      must(await supabase.from('organizations').update({ stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false }).eq('stripe_account_id', account));
      return;
    case 'payout.created':
    case 'payout.updated':
    case 'payout.paid':
    case 'payout.canceled':
    case 'payout.failed':
    case 'payout.reconciliation_completed': {
      const org = await orgOf(supabase, account);
      if (!org) return;
      await savePayout(supabase, org, obj);
      if (type === 'payout.reconciliation_completed') await matchPayout(supabase, org, obj.id);
      if (type === 'payout.failed' && org.owner_email) await sendNotice(supabase, org.owner_email, { ref_id: org.id, dedupe: `payout_failed:${obj.id}`, subject: 'Your bank returned a payout', title: 'Your bank returned a payout',
        text: [`Stripe tried to send you RM ${(obj.amount / 100).toFixed(2)}, and your bank sent it back.${obj.failure_message ? ` Reason: ${obj.failure_message}` : ''}`, 'The money is safe in your Stripe balance. Check your bank details and Stripe will try again.'], button: ['See my payouts', `${APP_URL}/merchant/dashboard#money`] });
    }
  }
}

// ---------- Premium and identity checks, on ENTRA's own account ----------
async function onEntra(supabase, type, obj) {
  switch (type) {
    case 'checkout.session.completed':
      if (obj.mode === 'subscription' && obj.subscription) await syncSubscription(supabase, idOf(obj.subscription));
      return;
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const r = await syncSubscription(supabase, obj.id);
      if (r && r.ended && r.org.owner_email) await sendNotice(supabase, r.org.owner_email, { ref_id: r.org.id, dedupe: `plan_ended:${obj.id}`, subject: 'You are back on the Free plan', title: 'Your Premium plan has ended',
        text: ['Your events, orders and tickets are all still here. Free plan fees and its ticket limit apply from now on.', 'You can come back to Premium whenever you like.'], button: ['See my plan', `${APP_URL}/merchant/dashboard#plan`] });
      return;
    }
    case 'invoice.payment_failed': {
      const org = one(await supabase.from('organizations').select('id, owner_email').eq('stripe_customer_id', idOf(obj.customer)));
      if (org && org.owner_email) await sendNotice(supabase, org.owner_email, { ref_id: org.id, dedupe: `invoice_failed:${obj.id}:${obj.attempt_count || 1}`, subject: 'Your Premium payment did not go through', title: 'Your Premium payment did not go through',
        text: [`We could not charge RM ${((obj.amount_due || 0) / 100).toFixed(2)} for ENTRA Premium. Nothing has changed yet, and Stripe will try again over the next days.`, 'Update your card to keep Premium.'], button: ['Update my card', `${APP_URL}/merchant/dashboard#plan`] });
      return;
    }
    case 'identity.verification_session.verified':
    case 'identity.verification_session.requires_input':
    case 'identity.verification_session.processing':
      must(await supabase.from('organizations').update({ identity_status: type.split('.').pop() }).eq('stripe_identity_session_id', obj.id));
  }
}

const answer = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// Stripe signs the exact bytes it sends. A Vercel function written this way (a Request in, a
// Response out) gets them untouched. The (req, res) form may have parsed them already.
exports.POST = async (request) => {
  let event, supabase;
  try { supabase = supabaseAdmin(); event = await verify(supabase, Buffer.from(await request.arrayBuffer()), request.headers.get('stripe-signature') || ''); }
  catch (e) {
    console.error('[entra] webhook signature:', e.message);
    return answer(400, { ok: false, error: { code: 'bad_signature', message: 'Webhook signature verification failed.' } });
  }
  // Once you are live, Stripe also sends what organizers do in their own test mode.
  if (!!event.livemode !== (stripeMode() === 'live')) return answer(200, { ok: true, data: { ignored: 'other mode' } });
  try {
    const obj = event.data.object;
    if (event.account) await onMerchant(supabase, event.type, obj, event.account); else await onEntra(supabase, event.type, obj);
    await supabase.from('system_state').upsert({ key: event.account ? 'stripe_connect_webhook' : 'stripe_webhook', value: { type: event.type, livemode: !!event.livemode }, updated_at: new Date().toISOString() });
    return answer(200, { ok: true, data: { received: true } });
  } catch (e) {
    console.error('[entra] webhook failed:', event.type, e.message);
    return answer(500, { ok: false, error: { code: 'webhook_failed', message: 'Webhook handler error.' } });
  }
};
