/**
 * ENTRA — POST /api/verify-checkin
 * Validates a QR hash and marks the ticket checked in.
 * Requires: Bearer <supabase token> with role staff | merchant | admin.
 *
 * Body: { qr_hash: '<hex>' }
 * Returns { status: 'valid' | 'duplicate' | 'invalid', ... }
 */
const {
  ok, bad, denied, boom, readJson, requireUser,
} = require('../lib/server');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return bad(res, 'POST only');

  try {
    const auth = await requireUser(req, res, ['staff', 'merchant', 'admin']);
    if (!auth) return null;
    const { supabase } = auth;

    const body = await readJson(req);
    const qr_hash = String(body.qr_hash || '').trim().toLowerCase();
    if (!/^[a-f0-9]{16,128}$/.test(qr_hash)) return ok(res, { status: 'invalid', message: 'Malformed code' });

    /* 1. Look up the ticket + order + tier + event -------------------- */
    const { data: ticket } = await supabase
      .from('tickets')
      .select(`
        id, checked_in, checked_in_at,
        orders!inner(id, status, buyer_email),
        ticket_tiers!inner(name, events!inner(title, event_date, venue))
      `)
      .eq('qr_hash', qr_hash)
      .maybeSingle();

    if (!ticket) return ok(res, { status: 'invalid', message: 'Ticket not found' });

    const order = ticket.orders;
    if (order.status !== 'paid') {
      return ok(res, {
        status: 'invalid',
        message: order.status === 'refunded' ? 'Ticket was refunded' : 'Payment not completed',
      });
    }

    /* 2. Duplicate scan ------------------------------------------------ */
    if (ticket.checked_in) {
      return ok(res, {
        status: 'duplicate',
        message: 'Already scanned',
        checked_in_at: ticket.checked_in_at,
        ticket: {
          tier: ticket.ticket_tiers.name,
          event: ticket.ticket_tiers.events.title,
          buyer: order.buyer_email,
        },
      });
    }

    /* 3. Check in ------------------------------------------------------ */
    const nowIso = new Date().toISOString();
    const { error: updErr } = await supabase
      .from('tickets')
      .update({ checked_in: true, checked_in_at: nowIso })
      .eq('id', ticket.id)
      .eq('checked_in', false); // second guard against a race between two scanners

    if (updErr) return boom(res, updErr);
    const { count } = await supabase
      .from('tickets').select('id', { count: 'exact', head: true })
      .eq('id', ticket.id).eq('checked_in', true);

    if (count === 0) { // lost the race → treat as duplicate
      return ok(res, { status: 'duplicate', message: 'Already scanned (another gate)', checked_in_at: nowIso });
    }

    return ok(res, {
      status: 'valid',
      message: 'Checked in',
      checked_in_at: nowIso,
      ticket: {
        tier: ticket.ticket_tiers.name,
        event: ticket.ticket_tiers.events.title,
        buyer: order.buyer_email,
      },
    });
  } catch (e) {
    return boom(res, e);
  }
};
