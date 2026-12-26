// ============================================================
// ENTRA: api/scanner.js  (organizer, manager or gate staff)
//   GET  stats    live gate numbers + latest scans
//   GET  list     what a phone keeps so it can check without a signal
//   POST checkin  admit one ticket for ONE chosen event
//   POST sync     scans that were made without a signal
// ============================================================
const { UUID_RE, ok, err, allowCors, supabaseAdmin, readJson, one, many, rpcFailure } = require('../lib/server');
const { requireMerchant } = require('../lib/merchant-auth');

const PAGE = 5000; // tickets per answer. The phone asks again until it has them all.

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const action = req.query.action, GET = req.method === 'GET', POST = req.method === 'POST';
  try {
    const supabase = supabaseAdmin();
    const auth = await requireMerchant(req, res, supabase, ['manager', 'gate']);
    if (!auth) return;
    const body = POST ? await readJson(req) : {};
    const eventId = String(req.query.event_id || body.event_id || '');
    const event = UUID_RE.test(eventId) ? one(await supabase.from('events').select('id, title, org_id, tiers').eq('id', eventId)) : null;
    if (!event || event.org_id !== auth.org.id) return err(res, 404, 'not_found', 'Choose an event first.');

    if (GET && action === 'stats') {
      const count = async (q) => { const r = await q; if (r.error) throw r.error; return r.count || 0; };
      const tickets = () => supabase.from('tickets').select('id', { count: 'exact', head: true }).eq('event_id', event.id).neq('status', 'void');
      const [total, inside, twice, scans] = await Promise.all([count(tickets()), count(tickets().eq('checked_in', true)),
        count(supabase.from('scan_logs').select('id', { count: 'exact', head: true }).eq('event_id', event.id).eq('admitted', true).neq('result', 'VALID')),
        supabase.from('scan_logs').select('result, scanned_at, offline, admitted, tickets (code, tier_name, seat_label)').eq('event_id', event.id).order('id', { ascending: false }).limit(12)]);
      return ok(res, { total, checked_in: inside, let_in_twice: twice, recent: many(scans), types: event.tiers.map((t) => ({ id: t.id, name: t.name })) });
    }

    if (GET && action === 'list') {
      const since = req.query.since ? new Date(req.query.since) : null, after = UUID_RE.test(req.query.after || '') ? req.query.after : null;
      // Taken before the question, and a minute early, so no change can slip between two answers.
      const at = new Date(Date.now() - 60e3).toISOString();
      const { data, error } = await supabase.rpc('gate_list', { p_event_id: event.id, p_since: since && !Number.isNaN(+since) ? since.toISOString() : null, p_after: after, p_limit: PAGE });
      if (error) throw error;
      return ok(res, { at, tickets: data, more: data.length === PAGE });
    }

    const scanId = (v) => (UUID_RE.test(String(v || '')) ? String(v) : null);
    if (POST && action === 'checkin') {
      const code = String(body.code || '').trim();
      if (!code || code.length > 200) return err(res, 400, 'bad_code', 'Scan or type a ticket code.');
      const types = Array.isArray(body.types) && body.types.length ? body.types.slice(0, 40).map((t) => String(t).slice(0, 64)) : null;
      const { data, error } = await supabase.rpc('checkin_ticket', { p_event_id: event.id, p_org_id: auth.org.id, p_code: code, p_user: auth.user.id, p_tiers: types, p_scan: { id: scanId(body.id) } });
      return error ? rpcFailure(res, error) : ok(res, data);
    }
    if (POST && action === 'sync') {
      const scans = (Array.isArray(body.scans) ? body.scans : []).slice(0, 200).map((s) => ({ id: scanId(s && s.id), code: String((s && s.code) || '').slice(0, 200), at: new Date((s && s.at) || '') }))
        .filter((s) => s.id && s.code && !Number.isNaN(+s.at)).map((s) => ({ ...s, at: s.at.toISOString() }));
      const { data, error } = await supabase.rpc('sync_scans', { p_event_id: event.id, p_org_id: auth.org.id, p_user: auth.user.id, p_scans: scans });
      return error ? rpcFailure(res, error) : ok(res, data);
    }
    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] scanner error:', e.message);
    return err(res, 500, 'server_error', 'Scanner error. Please try again.');
  }
};
