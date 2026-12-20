/**
 * ENTRA — GET /api/admin-overview
 * Super-admin endpoint: uses select('*') on every table + computes order totals from items jsonb.
 */
const { ok, supabaseAdmin } = require('../lib/server');
const { requireAdmin } = require('../lib/admin-auth');

function getOrderCents(o) {
  // 1. Direct column fallback if ever added later
  const direct = o.total_cents ?? o.amount_cents ?? o.total ?? (o.amount ? o.amount * 100 : 0);
  if (Number(direct) > 0) return Number(direct);

  // 2. Sum from items jsonb array
  let items = o.items;
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch { items = []; }
  }
  if (!Array.isArray(items)) return 0;

  return items.reduce((sum, item) => {
    const qty = Number(item.qty ?? item.quantity ?? 1) || 1;
    const unitCents =
      Number(item.price_cents ?? item.unit_price_cents ?? item.amount_cents ?? 0) ||
      Math.round((Number(item.price ?? item.unit_price ?? item.amount ?? 0) || 0) * 100);
    return sum + qty * unitCents;
  }, 0);
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const supabase = supabaseAdmin();

    const [orgsRes, eventsRes, ordersRes, ticketsRes, logsRes] = await Promise.all([
      supabase.from('organizations').select('*'),
      supabase.from('events').select('*'),
      supabase.from('orders').select('*, events(title)').limit(200),
      supabase.from('tickets').select('*'),
      supabase.from('admin_logs').select('*').order('created_at', { ascending: false }).limit(100),
    ]);

    if (orgsRes.error) return res.status(500).json({ error: 'organizations: ' + orgsRes.error.message });
    if (eventsRes.error) return res.status(500).json({ error: 'events: ' + eventsRes.error.message });
    if (ordersRes.error) return res.status(500).json({ error: 'orders: ' + ordersRes.error.message });
    if (ticketsRes.error) return res.status(500).json({ error: 'tickets: ' + ticketsRes.error.message });

    const orgs = orgsRes.data || [];
    const events = eventsRes.data || [];
    const orders = ordersRes.data || [];
    const tickets = ticketsRes.data || [];
    const logs = logsRes.error ? [] : (logsRes.data || []);

    const normalizedOrders = orders
      .map((o) => ({
        ...o,
        total_cents: getOrderCents(o),
        buyer_email: o.buyer_email || o.email || o.customer_email || '',
      }))
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

    const paidOrders = normalizedOrders.filter((o) => o.status === 'paid' || o.status === 'completed');
    const refundedOrders = normalizedOrders.filter((o) => o.status === 'refunded');
    const uniqueBuyers = new Set(
      paidOrders.map((o) => String(o.buyer_email || '').toLowerCase()).filter(Boolean)
    );

    const gmvCents = paidOrders.reduce((sum, o) => sum + o.total_cents, 0);

    return ok(res, {
      admin: { email: adminUser.email },
      stats: {
        total_merchants: orgs.length,
        connected_merchants: orgs.filter((o) => Boolean(o.stripe_account_id)).length,
        total_buyers: uniqueBuyers.size,
        total_events: events.length,
        paid_orders: paidOrders.length,
        refunded_orders: refundedOrders.length,
        tickets_sold: tickets.length,
        checked_in: tickets.filter((t) => Boolean(t.checked_in || t.used_at || t.status === 'used')).length,
        gmv_cents: gmvCents,
      },
      organizations: orgs,
      events,
      orders: normalizedOrders,
      logs,
    });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Unknown error' });
  }
};



