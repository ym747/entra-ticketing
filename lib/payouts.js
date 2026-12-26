// ============================================================
// ENTRA: lib/payouts.js
// Which bank payout carried which order. Stripe pays organizers
// by itself, and tells us what was inside each automatic payout.
// ============================================================
const { stripeClient, one, many } = require('./server');

async function savePayout(supabase, org, p) {
  const { error } = await supabase.from('bank_payouts').upsert({ id: p.id, org_id: org.id, amount_cents: p.amount, status: p.status,
    arrives_at: p.arrival_date ? new Date(p.arrival_date * 1000).toISOString() : null, problem: p.failure_message || null,
    ...(p.created ? { created_at: new Date(p.created * 1000).toISOString() } : {}) }, { onConflict: 'id' });
  if (error) throw error;
}

// Reads every payment inside a payout and notes it on the order.
async function matchPayout(supabase, org, payoutId) {
  const stripe = stripeClient(), me = { stripeAccount: org.stripe_account_id }, paid = [];
  for (let after; ;) {
    const page = await stripe.balanceTransactions.list({ payout: payoutId, limit: 100, expand: ['data.source'], ...(after ? { starting_after: after } : {}) }, me);
    for (const t of page.data) { const s = t.source; if (s && s.payment_intent && t.type !== 'refund') paid.push(s.payment_intent.id || s.payment_intent); }
    if (!page.has_more || !page.data.length) break;
    after = page.data[page.data.length - 1].id;
  }
  for (let i = 0; i < paid.length; i += 100) {
    const { error } = await supabase.from('orders').update({ payout_id: payoutId }).eq('stripe_account_id', org.stripe_account_id).in('stripe_payment_intent_id', paid.slice(i, i + 100));
    if (error) throw error;
  }
  const { error } = await supabase.from('bank_payouts').update({ matched: true }).eq('id', payoutId).eq('org_id', org.id);
  if (error) throw error;
  return paid.length;
}

// Used when someone opens Money or the Ledger, in case a message from Stripe was missed.
async function catchUp(supabase, org, list) {
  const known = new Map(many(await supabase.from('bank_payouts').select('id, status, matched').eq('org_id', org.id).in('id', list.map((p) => p.id))).map((p) => [p.id, p]));
  let looked = 0;
  for (const p of list) {
    const k = known.get(p.id);
    if (!k || k.status !== p.status) await savePayout(supabase, org, p);
    if ((!k || !k.matched) && p.automatic && p.reconciliation_status === 'completed' && looked < 3) { looked++; await matchPayout(supabase, org, p.id); }
  }
}

const orgOf = async (supabase, account) => one(await supabase.from('organizations').select('id, owner_email, stripe_account_id').eq('stripe_account_id', account));

module.exports = { savePayout, matchPayout, catchUp, orgOf };
