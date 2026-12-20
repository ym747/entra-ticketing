/**
 * ENTRA — GET /api/admin-overview
 * Super-admin endpoint: uses select('*') on every table so it never crashes
 * on column name differences.
 */
const { ok, supabaseAdmin } = require('../lib/server');

async function requireAdmin(req, res) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    res.status(401).json({ error: 'Missing auth token' });
    return null;
  }

  const supabase = supabaseAdmin();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return null;
  }

  const allowed = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  if (!allowed.includes(String(user.email || '').toLowerCase())) {
    res.status(403).json({ error: 'Forbidden — admin access only' });
    return null;
  }

  return user;
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    const supabase = supabaseAdmin();

    const [orgsRes, eventsRes, ordersRes, ticketsRes] = await Promise.all([
      supabase.from('organizations').select('*'),
      supabase.from('events').select('*'),
      supabase.from('orders').select('*, events(title)').limit(200),
      supabase.from('tickets').select('*'),
    ]);

    if (orgsRes.error) return res.status(500).json({ error: 'organizations: ' + orgsRes.error.message });
    if (eventsRes.error) return res.status(500).json({ error: 'events: ' + eventsRes.error.message });
    if (ordersRes.error) return res.status(500).json({ error: 'orders: ' + ordersRes.error.message });
    if (ticketsRes.error) return res.status(500).json({ error: 'tickets: ' + ticketsRes.error.message });

    const orgs = orgsRes.data || [];
    const events = eventsRes.data || [];
    const orders = ordersRes.data || [];
    const tickets = ticketsRes.data || [];

    const getOrderCents = (o) =>
      Number(o.total_cents ?? o.amount_cents ?? o.total ?? (o.amount ? o.amount * 100 : 0)) || 0;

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
    });
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Unknown error' });
  }
};


