// ============================================================
// ENTRA — api/webhook-stripe.js
// The ONLY place tickets are minted. Raw-body signature
// verification first; then:
//   checkout.session.completed          -> fulfill + QR + email
//   checkout.session.expired            -> release holds
//   identity.verification_session.*     -> org identity status
//   account.updated                     -> connect status sync
//   charge.refunded                     -> mark refunded + void
// ============================================================
const crypto = require('crypto');
const {
  supabaseAdmin, stripeClient, ok, err, readRawBody, APP_URL,
} = require('../lib/server');
const { ticketEmail, qrAttachments } = require('../lib/email-templates');

module.exports = async (req, res) => {
  const stripe = stripeClient();
  const supabase = supabaseAdmin();

  const sig = req.headers['stripe-signature'];
  if (!sig) return err(res, 400, 'bad_signature', 'Missing Stripe signature.');

  let event;
  try {
    const raw = await readRawBody(req);
    event = stripe.webhooks.constructEvent(raw, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    console.error('[entra] webhook signature failure:', e.message);
    return err(res, 400, 'bad_signature', 'Webhook signature verification failed.');
  }

  try {
    switch (event.type) {
      // ----------------------------------------
      case 'checkout.session.completed': {
        const session = event.data.object;
        const orderId = session.metadata && session.metadata.order_id;
        if (!orderId) break;

        const { data: found } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
        const order = found && found[0];
        if (!order) { console.error('[entra] webhook: unknown order', orderId); break; }

        // Build the ticket payloads (unique, unguessable QR hashes).
        const ticketsPayload = [];
        for (const line of order.items || []) {
          for (let i = 0; i < line.qty; i++) {
            ticketsPayload.push({
              tier_id: line.tier_id,
              seat_label: null,
              qr_hash: crypto.randomBytes(24).toString('hex'),
            });
          }
        }

        const { data: result, error } = await supabase.rpc('convert_holds_to_tickets', {
          p_order_id: orderId,
          p_session_id: session.id,
          p_payment_intent_id: session.payment_intent || null,
          p_tickets: ticketsPayload,
        });
        if (error) throw error;

        if (result === 'insufficient_stock') {
          // Lock expired AND stock is gone: refund the late payment in full.
          console.warn('[entra] insufficient stock for paid order', orderId, '-> refunding');
          if (session.payment_intent) {
            await stripe.refunds.create({
              payment_intent: session.payment_intent,
              reason: 'requested_by_customer',
              metadata: { order_id: orderId, cause: 'stock_gone' },
            });
          }
          await supabase.rpc('release_ticket_holds', { p_order_id: orderId, p_new_status: 'expired' });
          await supabase.from('orders').update({ status: 'refunded' }).eq('id', orderId);
          break;
        }

        if (result === 'fulfilled') {
          // Ticket email (never fails the webhook; admin can resend).
          try {
            const { data: ev } = await supabase.from('events').select('*').eq('id', order.event_id).limit(1);
            const { data: tks } = await supabase
              .from('tickets').select('*').eq('order_id', orderId).order('created_at');
            const eventRow = (ev && ev[0]) || {};
            const skus = [...(eventRow.tiers || []), ...(eventRow.combos || [])];
            const nameOf = (id) => {
              const s = skus.find((x) => x.id === id);
              return s ? s.name : 'Admission';
            };
            const tickets = (tks || []).map((t) => ({
              ...t,
              tier_name: nameOf(t.tier_id),
              code: String(t.qr_hash).slice(0, 8).toUpperCase(),
            }));

            const { resendClient } = require('../lib/server');
            const resend = resendClient();
            const EMAIL_FROM = process.env.EMAIL_FROM;
            if (resend && EMAIL_FROM) {
              const { data: paidOrder } = await supabase.from('orders').select('*').eq('id', orderId).limit(1);
              await resend.emails.send({
                from: EMAIL_FROM,
                to: order.buyer_email,
                subject: `Your tickets — ${eventRow.title || 'ENTRA event'}`,
                html: ticketEmail({
                  order: paidOrder && paidOrder[0] ? paidOrder[0] : order,
                  event: eventRow,
                  tickets,
                  appUrl: APP_URL,
                }),
                attachments: await qrAttachments(tickets),
              });
            }
          } catch (e) {
            console.error('[entra] ticket email failed (non-fatal):', e.message);
          }
        }
        break;
      }

      // ----------------------------------------
      case 'checkout.session.expired': {
        const session = event.data.object;
        const orderId = session.metadata && session.metadata.order_id;
        if (orderId) {
          await supabase.rpc('release_ticket_holds', { p_order_id: orderId, p_new_status: 'expired' });
        }
        break;
      }

      // ----------------------------------------
      case 'identity.verification_session.verified':
      case 'identity.verification_session.requires_input': {
        const session = event.data.object;
        const orgId = session.metadata && session.metadata.org_id;
        const status = event.type.endsWith('.verified') ? 'verified' : 'requires_input';
        if (orgId) {
          await supabase.from('organizations')
            .update({ identity_status: status })
            .eq('id', orgId);
        }
        break;
      }

      // ----------------------------------------
      case 'account.updated': {
        const account = event.data.object;
        await supabase.from('organizations')
          .update({
            stripe_charges_enabled: !!account.charges_enabled,
            stripe_payouts_enabled: !!account.payouts_enabled,
          })
          .eq('stripe_account_id', account.id);
        break;
      }

      // ----------------------------------------
      case 'charge.refunded': {
        const charge = event.data.object;
        const pi = charge.payment_intent;
        if (!pi) break;
        const { data: found } = await supabase
          .from('orders').select('id, status').eq('stripe_payment_intent_id', pi).limit(1);
        const order = found && found[0];
        if (order && order.status !== 'refunded') {
          await supabase.from('orders').update({ status: 'refunded' }).eq('id', order.id);
          await supabase.from('tickets').update({ status: 'void' }).eq('order_id', order.id);
        }
        break;
      }

      default:
        break;
    }

    return ok(res, { received: true });
  } catch (e) {
    console.error('[entra] webhook handler error:', event.type, e.message);
    // 500 -> Stripe retries with backoff.
    return err(res, 500, 'webhook_failed', 'Webhook handler error.');
  }
};
