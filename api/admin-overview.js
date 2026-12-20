/**
 * ENTRA — GET /api/admin-overview
 * Super-admin endpoint: verifies the caller's Supabase JWT against ADMIN_EMAILS
 * and returns platform totals, merchants, buyers, recent orders, and events.
 */
const { ok, boom, supabaseAdmin } = require('../lib/server');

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

    // Fetch core platform tables in parallel
    const [
      { data: orgs, error: orgErr },
      { data: events, error: evErr },
      { data: orders, error: ordErr },
      { data: tickets, error: tktErr },
    ] = await Promise.all([
      supabase.from('organizations').select('*').order('created_at', { ascending: false }),
      supabase.from('events').select('id, title, event_date, venue, organizer, org_id, created_at').order('event_date', { ascending: false }),
      supabase.from('orders').select('*, events(title)').order('created_at', { ascending: false }).limit(200),
      supabase.from('tickets').select('id, order_id, checked_in, created_at'),
    ]);

    if (orgErr) throw orgErr;
    if (evErr) throw evErr;
    if (ordErr) throw ordErr;
    if (tktErr) throw tktErr;

    const getOrderCents = (o) =>
      Number(o.total_cents ?? o.amount_cents ?? o.total ?? (o.amount ? o.amount * 100 : 0)) || 0;

    const normalizedOrders = (orders || []).map((o) => ({
      ...o,
      total_cents: getOrderCents(o),
    }));

    const paidOrders = normalizedOrders.filter((o) => o.status === 'paid');
    const refundedOrders = normalizedOrders.filter((o) => o.status === 'refunded');
    const uniqueBuyers = new Set(
      paidOrders.map((o) => String(o.buyer_email || '').toLowerCase()).filter(Boolean)
    );

    const gmvCents = paidOrders.reduce((sum, o) => sum + o.total_cents, 0);

    return ok(res, {
      admin: { email: adminUser.email },
      stats: {
        total_merchants: (orgs || []).length,
        connected_merchants: (orgs || []).filter((o) => Boolean(o.stripe_account_id)).length,
        total_buyers: uniqueBuyers.size,
        total_events: (events || []).length,
        paid_orders: paidOrders.length,
        refunded_orders: refundedOrders.length,
        tickets_sold: (tickets || []).length,
        checked_in: (tickets || []).filter((t) => t.checked_in).length,
        gmv_cents: gmvCents,
      },
      organizations: orgs || [],
      events: events || [],
      orders: normalizedOrders,
    });
  } catch (e) {
    return boom(res, e);
  }
};

