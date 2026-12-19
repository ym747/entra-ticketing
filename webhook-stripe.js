/**
 * ENTRA — POST/GET /api/webhook-stripe
 * Verifies the Stripe signature, then:
 *   checkout.session.completed → mark paid, mint signed QR tickets, write ledger
 *   checkout.session.expired   → release the 10-minute lock (restock)
 *   account.updated            → sync charges_enabled / payouts_enabled
 *   charge.refunded            → mark order refunded + refund ledger row
 *   payout.paid                → payout ledger row
 * All writes are idempotent (unique keys + status guards).
 */
const crypto = require('crypto');
const { rawBody, supabaseAdmin, stripeClient, signQr, ok, bad, boom } = require('../lib/server');

module.exports = async (req, res) => {
  const sig = req.headers && req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  let event;

  try {
    const body = await rawBody(req);
    if (!sig || !secret) return bad(res, 'Missing signature or STRIPE_WEBHOOK_SECRET');
    const stripe = stripeClient();
    event = await new Promise((resolve, reject) => {
      try {
        // stripe.webhooks.constructEvent is sync in current SDKs; promisify for safety
        resolve(stripe.webhooks.constructEvent(body, sig, secret));
      } catch (e) { reject(e); }
    });
  } catch (e) {
    console.error('[entra:webhook] signature verification failed:', e.message);
    return bad(res, `Webhook signature verification failed: ${e.message}`);
  }

  try {
    const supabase = supabaseAdmin();

    // Cheap housekeeping on every webhook delivery: sweep expired 10-min locks.
    if (event.type !== 'checkout.session.completed') {
      await supabase.rpc('expire_stale_orders').catch(() => {});
    }

    switch (event.type) {

      /* --------------------------------------------------- paid */
      case 'checkout.session.completed': {
        const session = event.data.object;
        const orderId = session.metadata && session.metadata.order_id;

        let order = null;
        if (orderId) {
          ({ data: order } = await supabase.from('orders').select('*').eq('id', orderId).single());
        }
        if (!order && session.id) {
          ({ data: order } = await supabase.from('orders').select('*').eq('stripe_session_id', session.id).maybeSingle());
        }
        if (!order) { console.error('[entra:webhook] completed: no order for session', session.id); return ok(res, { received: true, ignored: 'no_order' }); }

        if (session.payment_status !== 'paid') return ok(res, { received: true, ignored: 'not_paid_yet' });

        // Sync the email Stripe actually collected (guest checkout correction).
        const emailFromStripe = session.customer_details && session.customer_details.email;
        if (emailFromStripe && emailFromStripe.toLowerCase() !== String(order.buyer_email || '').toLowerCase()) {
          await supabase.from('orders').update({ buyer_email: emailFromStripe.toLowerCase() }).eq('id', order.id);
          order.buyer_email = emailFromStripe;
        }

        // Build one signed QR hash per ticket.
        const tickets = [];
        for (const item of order.items || []) {
          for (let i = 0; i < item.qty; i++) {
            const ticketPayload = `${crypto.randomUUID()}:${order.id}`;
            tickets.push({ tier_id: item.tier_id, qr_hash: signQr(ticketPayload) });
          }
        }

        const { data: result, error: rpcError } = await supabase.rpc('fulfill_order', {
          p_order_id: order.id,
          p_session_id: session.id,
          p_payment_intent_id: session.payment_intent || '',
          p_tickets: tickets,
        });

        // A late payment whose 10-minute lock expired AND whose stock was
        // resold while the buyer dawdled on Stripe. Refund automatically —
        // never keep money for undeliverable tickets.
        const requeueFailed = rpcError && /REQUEUE_FAILED/.test(rpcError.message || '');
        if (result === 'insufficient_stock' || requeueFailed) {
          const stripe = stripeClient();
          const refund = await stripe.refunds.create({
            payment_intent: session.payment_intent,
            metadata: { order_id: order.id, reason: 'stock_expired_auto_refund' },
          });
          await supabase.rpc('mark_order_refunded', { p_order_id: order.id });
          const { data: ev } = await supabase.from('events').select('org_id').eq('id', order.event_id).single();
          if (ev) {
            await supabase.from('ledger_entries').upsert({
              stripe_balance_txn_id: refund.id,
              org_id: ev.org_id, type: 'refund', amount_sen: -(refund.amount),
            }, { onConflict: 'stripe_balance_txn_id' });
          }
          console.warn('[entra:webhook] auto-refunded order', order.id);
          return ok(res, { received: true, auto_refunded: true });
        }

        // Any other RPC failure: throw → 500 → Stripe retries the delivery.
        if (rpcError) throw new Error('fulfill_order failed: ' + rpcError.message);

        // Ledger (org balance view). Idempotent via unique stripe_balance_txn_id.
        const faceSubtotal = (order.items || []).reduce((s, i) => s + i.unit_price_sen * i.qty, 0);

        // Recover the exact platform fee from the PaymentIntent.
        let platformFee = null;
        try {
          const stripe = stripeClient();
          const pi = await stripe.paymentIntents.retrieve(session.payment_intent, {
            expand: ['latest_charge.balance_transaction'],
          });
          platformFee = (pi.transfer_data && pi.transfer_data.amount) != null
            ? pi.amount - pi.transfer_data.amount
            : (pi.application_fee_amount != null ? pi.application_fee_amount : null);

          // Stripe processing fee ledger row (informational).
          const bt = pi.latest_charge && pi.latest_charge.balance_transaction;
          if (bt && bt.id && typeof bt.fee === 'number') {
            const { data: ev } = await supabase.from('events').select('org_id').eq('id', order.event_id).single();
            if (ev) {
              await supabase.from('ledger_entries').upsert({
                stripe_balance_txn_id: bt.id, org_id: ev.org_id, type: 'stripe_fee', amount_sen: -bt.fee,
              }, { onConflict: 'stripe_balance_txn_id' });
            }
          }
        } catch (e) { console.warn('[entra:webhook] fee expand failed:', e.message); }

        const { data: ev2 } = await supabase.from('events').select('org_id').eq('id', order.event_id).single();
        if (ev2) {
          await supabase.from('ledger_entries').upsert({
            stripe_balance_txn_id: session.id, org_id: ev2.org_id, type: 'sale', amount_sen: faceSubtotal,
          }, { onConflict: 'stripe_balance_txn_id' });

          if (platformFee != null && platformFee > 0) {
            await supabase.from('ledger_entries').upsert({
              stripe_balance_txn_id: `${session.id}:fee`, org_id: ev2.org_id, type: 'platform_fee', amount_sen: -platformFee,
            }, { onConflict: 'stripe_balance_txn_id' });
          }
        }

        return ok(res, { received: true, result });
      }

      /* --------------------------------------------------- session expired */
      case 'checkout.session.expired': {
        const session = event.data.object;
        const orderId = session.metadata && session.metadata.order_id;
        if (orderId) await supabase.rpc('cancel_pending_order', { p_order_id: orderId });
        return ok(res, { received: true });
      }

      /* --------------------------------------------------- connect account */
      case 'account.updated': {
        const acct = event.data.object;
        await supabase.from('organizations')
          .update({
            charges_enabled: !!acct.charges_enabled,
            payouts_enabled: !!acct.payouts_enabled,
          })
          .eq('stripe_account_id', acct.id);
        return ok(res, { received: true });
      }

      /* --------------------------------------------------- refund */
      case 'charge.refunded': {
        const charge = event.data.object;
        const refunds = charge.refunds && charge.refunds.data ? charge.refunds.data : [];
        const latest = refunds[refunds.length - 1];
        if (!latest) return ok(res, { received: true, ignored: 'no_refund_obj' });

        const { data: order } = await supabase.from('orders')
          .select('id, event_id, status')
          .eq('stripe_payment_intent_id', charge.payment_intent)
          .maybeSingle();

        if (order) {
          await supabase.rpc('mark_order_refunded', { p_order_id: order.id });
          const { data: ev } = await supabase.from('events').select('org_id').eq('id', order.event_id).single();
          if (ev) {
            await supabase.from('ledger_entries').upsert({
              stripe_balance_txn_id: latest.id, org_id: ev.org_id, type: 'refund', amount_sen: -latest.amount,
            }, { onConflict: 'stripe_balance_txn_id' });
          }
        }
        return ok(res, { received: true });
      }

      /* --------------------------------------------------- payout */
      case 'payout.paid': {
        const payout = event.data.object;
        const acct = event.account;
        const { data: org } = await supabase.from('organizations')
          .select('id').eq('stripe_account_id', acct).maybeSingle();
        if (org) {
          await supabase.from('ledger_entries').upsert({
            stripe_balance_txn_id: payout.id, org_id: org.id, type: 'payout', amount_sen: -payout.amount,
          }, { onConflict: 'stripe_balance_txn_id' });
        }
        return ok(res, { received: true });
      }

      default:
        return ok(res, { received: true, unhandled: event.type });
    }
  } catch (e) {
    // 500 makes Stripe retry the delivery — good for transient DB errors.
    return boom(res, e);
  }
};
