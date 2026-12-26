// ============================================================
// ENTRA: lib/orders.js
// Turning a payment into tickets, and turning it back.
//
// Payments are direct charges on the organizer's own Stripe
// account (see lib/connect.js), so refunds and disputes happen
// there too. A refund made here also gives back ENTRA's cut.
// ============================================================
const { APP_URL, stripeClient, one } = require('./server');
const { on, dashboardUrl } = require('./connect');
const { sendTickets, sendRefund, sendNotice, alertTeam } = require('./email');

const rm = (cents) => `RM ${(Number(cents || 0) / 100).toFixed(2)}`;
const WITH_ORG = '*, events (*, organizations (id, name, owner_email, stripe_account_id))';
const accountOf = (o) => o.stripe_account_id || (o.events && o.events.organizations && o.events.organizations.stripe_account_id);

async function refundOrder(supabase, order, by, { notify = true } = {}) {
  if (order.status === 'refunded') return { already: true };
  const mark = async (id) => { const { error } = await supabase.rpc('mark_order_refunded', { p_order_id: order.id, p_refund_id: id, p_by: by }); if (error) throw error; if (notify) await sendRefund(supabase, order); return { refund_id: id }; };
  if (order.kind === 'free') return mark(null);
  if (!order.stripe_payment_intent_id || !order.stripe_account_id) throw Object.assign(new Error('This order has no payment to refund.'), { userMessage: true });
  // Stripe's own message about this refund can arrive before we are done. The
  // name written here tells it the refund came from ENTRA.
  const sign = (name) => supabase.from('orders').update({ refunded_by: name }).eq('id', order.id).neq('status', 'refunded');
  await sign(by);
  // Stripe repeats its first answer to a key for a day, errors too. A new key each minute lets a
  // refund go through once there is money in the balance. Refunding twice is refused by Stripe.
  const attempt = Math.floor(Date.now() / 60e3);
  let refundId = null;
  try {
    const r = await stripeClient().refunds.create({
      payment_intent: order.stripe_payment_intent_id,
      ...(order.fee_cents > 0 ? { refund_application_fee: true } : {}),
      metadata: { order_id: order.id, by },
    }, on(order.stripe_account_id, { idempotencyKey: `refund_${order.id}_${attempt}` }));
    refundId = r.id;
  } catch (e) {
    if (e.code !== 'charge_already_refunded') { await sign(null); throw e; }
  }
  return mark(refundId);
}

// A refund made in the organizer's own Stripe dashboard.
async function refundedInStripe(supabase, charge, account) {
  const o = await orderByIntent(supabase, charge.payment_intent, account);
  if (!o || o.status === 'refunded') return;
  if (!charge.refunded) {
    // Part of the money went back. The tickets keep working, and the ledger shows the amount.
    const { error } = await supabase.from('orders').update({ refunded_cents: charge.amount_refunded }).eq('id', o.id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.rpc('mark_order_refunded', { p_order_id: o.id, p_refund_id: null, p_by: o.refunded_by || 'stripe_dashboard' });
  if (error) throw error;
}

// Called by the Stripe webhook, and by the ticket page while a buyer waits.
// Whichever arrives first makes the tickets. The database makes sure the
// second one changes nothing. `account` is the Stripe account it happened on.
async function fulfilSession(supabase, session, account) {
  const orderId = session.metadata && session.metadata.order_id;
  if (!orderId || session.payment_status !== 'paid') return null; // slow bank payments arrive later
  const before = one(await supabase.from('orders').select('id, stripe_account_id, stripe_session_id').eq('id', orderId));
  if (!before || before.stripe_account_id !== account || before.stripe_session_id !== session.id) {
    console.warn('[entra] ignored a payment page we did not make:', session.id, account);
    return 'session_mismatch';
  }
  const { data: result, error } = await supabase.rpc('convert_holds_to_tickets', {
    p_order_id: orderId, p_session_id: session.id, p_payment_intent_id: session.payment_intent || null, p_amount_cents: session.amount_total,
  });
  if (error) throw error;
  const order = one(await supabase.from('orders').select('*, events (*)').eq('id', orderId));
  if (result === 'fulfilled' || (result === 'already_processed' && order.status === 'paid')) {
    await sendTickets(supabase, order); // the outbox key makes repeats harmless
  } else if (['insufficient_stock', 'event_cancelled', 'amount_mismatch'].includes(result)) {
    console.warn('[entra] refunding order', orderId, result);
    await refundOrder(supabase, order, `system:${result}`);
  }
  return result;
}

const orderByIntent = async (supabase, pi, account) => (pi ? one(await supabase.from('orders').select(WITH_ORG).eq('stripe_payment_intent_id', pi).eq('stripe_account_id', account)) : null);

// Stripe tells us its real fee a moment after the payment.
async function saveStripeFee(supabase, charge, account) {
  const id = charge.balance_transaction && (charge.balance_transaction.id || charge.balance_transaction);
  if (!id || !charge.payment_intent) return;
  const order = one(await supabase.from('orders').select('id, processing_exact').eq('stripe_payment_intent_id', charge.payment_intent).eq('stripe_account_id', account));
  if (!order || order.processing_exact) return;
  const t = await stripeClient().balanceTransactions.retrieve(id, {}, on(account));
  const fee = (t.fee_details || []).filter((f) => f.type !== 'application_fee').reduce((n, f) => n + f.amount, 0);
  const { error } = await supabase.from('orders').update({ processing_cents: fee, processing_exact: true }).eq('id', order.id);
  if (error) throw error;
}

// Keeps the ledger exact: Stripe lists what a dispute took from the balance,
// its own fee included, and what came back when the organizer won.
async function disputeMoney(supabase, dispute, account) {
  const order = await orderByIntent(supabase, dispute.payment_intent, account);
  if (!order) return null;
  const state = dispute.status === 'lost' ? 'lost' : ['won', 'warning_closed'].includes(dispute.status) ? 'won' : 'open';
  const due = dispute.evidence_details && dispute.evidence_details.due_by;
  const { error } = await supabase.from('orders').update({ dispute_status: state, dispute_reason: String(dispute.reason || '').replace(/_/g, ' ').slice(0, 60) || null,
    dispute_net_cents: (dispute.balance_transactions || []).reduce((n, t) => n + (t.net || 0), 0),
    dispute_due_at: due && state === 'open' ? new Date(due * 1000).toISOString() : null, disputed_at: order.disputed_at || new Date().toISOString() }).eq('id', order.id);
  if (error) throw error;
  return order;
}

// The organizer answers disputes in their own Stripe dashboard.
async function disputeOpened(supabase, dispute, account) {
  const order = await disputeMoney(supabase, dispute, account);
  if (!order) return;
  const org = order.events.organizations, due = dispute.evidence_details && dispute.evidence_details.due_by;
  const by = due ? new Date(due * 1000).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'long', day: 'numeric', month: 'long' }) : 'the date Stripe shows';
  if (org.owner_email) await sendNotice(supabase, org.owner_email, { ref_id: order.id, dedupe: `dispute:${dispute.id}`, subject: `Answer a payment dispute: ${order.events.title}`, title: 'A buyer disputed a payment',
    text: [`${order.buyer_email} asked their bank to take back ${rm(dispute.amount)} for ${order.events.title}. The bank has already taken it from your Stripe balance, with a dispute fee, while they decide.`,
      `Answer before ${by}. Upload the receipt, the event page and proof that the ticket was scanned. If you do nothing, the buyer wins.`], button: ['Answer in Stripe', dashboardUrl('disputes')] });
  await alertTeam(supabase, { subject: `Dispute opened: ${org.name}`, ref_id: order.id, dedupe: `dispute_team:${dispute.id}`,
    message: `${order.buyer_email} disputed ${rm(dispute.amount)} for ${order.events.title}, sold by ${org.name}.\n\nThe money comes from the organizer, not from ENTRA. We have emailed them. Keep an eye on organizers with several of these.` });
}

async function disputeClosed(supabase, dispute, account) {
  const order = await disputeMoney(supabase, dispute, account);
  if (!order) return;
  const lost = dispute.status === 'lost', org = order.events.organizations;
  if (lost) { const { error } = await supabase.rpc('mark_order_refunded', { p_order_id: order.id, p_refund_id: null, p_by: 'dispute_lost' }); if (error) throw error; }
  if (org.owner_email) await sendNotice(supabase, org.owner_email, { ref_id: order.id, dedupe: `dispute_closed:${dispute.id}`, subject: `Dispute ${lost ? 'lost' : 'closed'}: ${order.events.title}`,
    title: lost ? 'The bank decided for the buyer' : 'The dispute is closed in your favour',
    text: lost ? [`${order.buyer_email} keeps the ${rm(dispute.amount)}. Their tickets for ${order.events.title} no longer work, and the seats are back on sale.`] : [`The ${rm(dispute.amount)} from ${order.buyer_email} for ${order.events.title} stays yours, and their tickets still work.`] });
}

// A refund that the buyer's bank could not accept. The money is back with the organizer.
async function refundFailed(supabase, refund, account) {
  const order = await orderByIntent(supabase, refund.payment_intent, account);
  if (!order) return;
  const { error } = await supabase.from('orders').update({ refund_problem: refund.failure_reason || 'The bank returned the refund' }).eq('id', order.id);
  if (error) throw error;
  const org = order.events.organizations;
  if (org.owner_email) await sendNotice(supabase, org.owner_email, { ref_id: order.id, dedupe: `refund_failed:${refund.id}`, subject: `A refund did not arrive: ${order.events.title}`, title: 'A refund did not arrive',
    text: [`${order.buyer_email}'s bank returned the ${rm(refund.amount)} refund, so the money is back in your Stripe balance.`, 'Please contact the buyer and pay them another way, such as a bank transfer.'], button: ['Open my orders', `${APP_URL}/merchant/dashboard#orders`] });
}

module.exports = { refundOrder, refundedInStripe, fulfilSession, saveStripeFee, disputeMoney, disputeOpened, disputeClosed, refundFailed, accountOf };
