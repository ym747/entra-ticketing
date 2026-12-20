const Stripe = require('stripe');
const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { order_id } = req.body || {};
    if (!order_id) return res.status(400).json({ error: 'Missing order_id' });

    const supabase = supabaseAdmin();
    const { data: order, error: ordErr } = await supabase
      .from('orders')
      .select('*')
      .eq('id', order_id)
      .single();

    if (ordErr || !order) return res.status(404).json({ error: 'Order not found' });
    if (order.status === 'refunded') return res.status(400).json({ error: 'Order already refunded' });

    // Trigger Stripe refund if a PaymentIntent exists
    let stripeRefundId = null;
    const pi = order.stripe_payment_intent_id || order.payment_intent_id;
    if (pi && process.env.STRIPE_SECRET_KEY) {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
      const refund = await stripe.refunds.create({ payment_intent: pi });
      stripeRefundId = refund.id;
    }

    // Mark order refunded
    await supabase.from('orders').update({ status: 'refunded' }).eq('id', order_id);

    // Void linked tickets so QR immediately fails at gate scanner
    await supabase.from('tickets').update({ status: 'void' }).eq('order_id', order_id);

    await logAdminAction(supabase, admin.email, 'refund_order', 'order', order_id, {
      stripe_refund_id: stripeRefundId,
      buyer_email: order.buyer_email || order.email || null,
    });

    return ok(res, { refunded: true, stripe_refund_id: stripeRefundId });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Refund failed' });
  }
};
