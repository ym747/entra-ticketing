// ============================================================
// ENTRA — api/scanner.js
// Gate check-in endpoints (merchant session required):
//   GET  ?action=stats&event_id=   sold / checked-in counters
//   POST ?action=verify            dry-run: is this code valid?
//   POST ?action=checkin           atomic one-time admission
//
// Every lookup verifies the ticket's event belongs to the
// signed-in merchant's organization.
// ============================================================
const { supabaseAdmin, ok, err, allowCors, readJson } = require('../lib/server');
const { requireMerchant } = require('../lib/merchant-auth');

async function loadTicket(supabase, orgId, qrHash) {
  const { data } = await supabase
    .from('tickets')
    .select('id, order_id, event_id, tier_id, seat_label, qr_hash, status, checked_in, used_at, created_at, events!inner (id, title, org_id, tiers, combos)')
    .eq('qr_hash', qrHash)
    .limit(1);
  const t = data && data[0];
  if (!t) return { notFound: true };
  if (!t.events || t.events.org_id !== orgId) return { notFound: true }; // not this merchant's event
  return { ticket: t };
}

function skuName(t) {
  const skus = [...(t.events.tiers || []), ...(t.events.combos || [])];
  const s = skus.find((x) => x.id === t.tier_id);
  return s ? s.name : 'Admission';
}

async function buyerEmail(supabase, orderId) {
  const { data } = await supabase.from('orders').select('buyer_email').eq('id', orderId).limit(1);
  return (data && data[0] && data[0].buyer_email) || null;
}

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const supabase = supabaseAdmin();
  const action = req.query.action;

  try {
    const auth = await requireMerchant(req, res, supabase);
    if (!auth) return;
    const { org } = auth;

    // ---------------- stats ----------------
    if (req.method === 'GET' && action === 'stats') {
      const eventId = String(req.query.event_id || '');
      const { data: ev } = await supabase.from('events').select('*').eq('id', eventId).limit(1);
      const event = ev && ev[0];
      if (!event || event.org_id !== org.id) return err(res, 404, 'not_found', 'Event not found.');

      const sold = (event.tiers || []).reduce((s, t) => s + (t.sold_count || 0), 0)
        + (event.combos || []).reduce((s, c) => s + (c.sold_count || 0), 0);
      const { count: total } = await supabase
        .from('tickets').select('id', { count: 'exact', head: true }).eq('event_id', event.id);
      const { count: checkedIn } = await supabase
        .from('tickets').select('id', { count: 'exact', head: true })
        .eq('event_id', event.id).eq('checked_in', true);

      return ok(res, {
        event: { id: event.id, title: event.title },
        sold, total_tickets: total || 0, checked_in: checkedIn || 0,
      });
    }

    // ---------------- verify (dry run) ----------------
    if (req.method === 'POST' && action === 'verify') {
      const body = await readJson(req);
      const qrHash = String(body.qr_hash || '').trim();
      const { notFound, ticket } = await loadTicket(supabase, org.id, qrHash);
      if (notFound) return ok(res, { result: 'INVALID', reason: 'Code not recognized.' });
      return ok(res, {
        result: ticket.checked_in || ticket.status === 'used' ? 'DUPLICATE' : 'VALID',
        ticket: {
          event: ticket.events.title, tier: skuName(ticket), seat: ticket.seat_label,
          status: ticket.status, checked_in: ticket.checked_in, used_at: ticket.used_at,
        },
      });
    }

    // ---------------- checkin (atomic, one admission per code) ----------------
    if (req.method === 'POST' && action === 'checkin') {
      const body = await readJson(req);
      const qrHash = String(body.qr_hash || '').trim();
      if (!qrHash) return err(res, 400, 'bad_code', 'Missing QR code.');

      const { notFound, ticket } = await loadTicket(supabase, org.id, qrHash);
      if (notFound) return ok(res, { result: 'INVALID', reason: 'Code not recognized for your events.' });

      // Atomic claim: only a ticket still 'valid' + not checked in flips.
      const { data: claimed } = await supabase
        .from('tickets')
        .update({ checked_in: true, status: 'used', used_at: new Date().toISOString() })
        .eq('qr_hash', qrHash)
        .eq('status', 'valid')
        .eq('checked_in', false)
        .select('id, used_at, seat_label, tier_id, order_id')
        .limit(1);

      if (claimed && claimed[0]) {
        const t = claimed[0];
        return ok(res, {
          result: 'VALID',
          ticket: {
            event: ticket.events.title, tier: skuName(ticket), seat: t.seat_label,
            used_at: t.used_at, buyer: await buyerEmail(supabase, t.order_id),
          },
        });
      }

      // Claim failed -> it was already used (or voided).
      if (ticket.status === 'void' || (!ticket.checked_in && ticket.status === 'valid')) {
        return ok(res, { result: 'INVALID', reason: 'This ticket was voided (refunded).' });
      }
      return ok(res, {
        result: 'DUPLICATE',
        ticket: {
          event: ticket.events.title, tier: skuName(ticket), seat: ticket.seat_label,
          used_at: ticket.used_at, buyer: await buyerEmail(supabase, ticket.order_id),
        },
      });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] scanner error:', e.message);
    return err(res, 500, 'server_error', 'Scanner error. Please retry.');
  }
};
