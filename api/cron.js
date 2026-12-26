// ============================================================
// ENTRA: api/cron.js  (Vercel runs this once a day)
// Clears old holds and tries failed emails again.
// ============================================================
const crypto = require('crypto');
const { ok, err, supabaseAdmin } = require('../lib/server');
const { retryEmails } = require('../lib/email');

module.exports = async (req, res) => {
  const given = Buffer.from(req.headers.authorization || ''), want = Buffer.from(`Bearer ${process.env.CRON_SECRET || ''}`);
  if (!process.env.CRON_SECRET || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return err(res, 401, 'unauthorized', 'Not allowed.');
  try {
    const supabase = supabaseAdmin();
    const { data: swept, error } = await supabase.rpc('expire_stale_holds', { p_event_id: null });
    if (error) throw error;
    await supabase.from('rate_hits').delete().lt('window_start', new Date(Date.now() - 2 * 86400e3).toISOString());
    const emails = await retryEmails(supabase, { limit: 40 });
    await supabase.from('system_state').upsert({ key: 'cron', value: { swept, emails }, updated_at: new Date().toISOString() });
    return ok(res, { swept, emails });
  } catch (e) {
    console.error('[entra] cron error:', e.message);
    return err(res, 500, 'server_error', 'Cron failed.');
  }
};
