// ============================================================
// ENTRA: api/config.js  (served as /assets/env.js)
// The only values a browser is allowed to know. They are public by
// design, and row level security decides what they can reach.
// Set them once in Vercel. Nothing needs editing in the code.
// ============================================================
const { stripeMode, TERMS_VERSION } = require('../lib/server');

module.exports = (req, res) => {
  const config = {
    PAYMENTS: stripeMode(), // 'off', 'test' or 'live', for the notice on the site
    TERMS: TERMS_VERSION,
    SUPABASE_URL: (process.env.SUPABASE_URL || '').trim(),
    SUPABASE_KEY: (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim(),
    WHATSAPP_URL: (process.env.WHATSAPP_URL || 'https://wa.me/60182128124').trim(),
  };
  // A secret key pasted into the wrong box must never reach a browser.
  let role = '';
  try { role = JSON.parse(Buffer.from(config.SUPABASE_KEY.split('.')[1], 'base64url').toString()).role; } catch { /* new style key */ }
  if (config.SUPABASE_KEY.startsWith('sb_secret_') || role === 'service_role') {
    console.error('[entra] SUPABASE_PUBLISHABLE_KEY holds a SECRET key. Replace it in Vercel, then rotate that key in Supabase.');
    config.SUPABASE_KEY = '';
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Cache-Control', config.SUPABASE_URL && config.SUPABASE_KEY ? 'public, max-age=300, s-maxage=300, stale-while-revalidate=86400' : 'no-store');
  res.end(`window.ENTRA_CONFIG = ${JSON.stringify(config).replace(/</g, '\\u003c')};\n`);
};
