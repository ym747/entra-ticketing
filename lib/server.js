/**
 * ENTRA — shared server helpers for Vercel Serverless Functions.
 * Lives in /lib (NOT /api) so Vercel never deploys it as an endpoint.
 */
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

/* ---------- JSON helpers ---------- */
const json = (res, code, payload) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
  return null;
};
const ok      = (res, payload)      => json(res, 200, payload);
const bad     = (res, msg)          => json(res, 400, { error: msg });
const denied  = (res, msg = 'Not authenticated') => json(res, 401, { error: msg });
const boom    = (res, e) => {
  console.error('[entra:api]', e && (e.stack || e.message || e));
  return json(res, 500, { error: 'Internal error. Check Vercel function logs.' });
};

/* ---------- raw body (Stripe needs the EXACT bytes) ---------- */
const rawBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
const readJson = async (req) => {
  try { const b = await rawBody(req); return b ? JSON.parse(b) : {}; }
  catch { return {}; }
};

/* ---------- clients ---------- */
const supabaseAdmin = () => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY env vars');
  }
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
};
const stripeClient = () => {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('Missing STRIPE_SECRET_KEY env var');
  return Stripe(process.env.STRIPE_SECRET_KEY);
};

/* ---------- platform fee config ---------- */
const feeConfig = () => ({
  percent: parseFloat(process.env.PLATFORM_FEE_PERCENT || '3.5'),
  fixedSen: parseInt(process.env.PLATFORM_FEE_FIXED_SEN || '200', 10),
});
const computeFeeSen = (subtotalSen) => {
  const { percent, fixedSen } = feeConfig();
  return Math.max(0, Math.min(Math.round(subtotalSen * percent / 100) + fixedSen, subtotalSen));
};

/* ---------- bearer auth (verifies the caller's Supabase JWT) ---------- */
const bearer = (req) => {
  const h = req.headers && (req.headers.authorization || req.headers.Authorization);
  return h && h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : null;
};
/**
 * Verifies the Bearer JWT against Supabase Auth and loads the profile row.
 * Returns { user, profile, supabase, stripe } or null (after writing 401).
 */
const requireUser = async (req, res, roles = null) => {
  const token = bearer(req);
  if (!token) { denied(res); return null; }
  const supabase = supabaseAdmin();
  const { data: userData, error: uErr } = await supabase.auth.supabase.auth.admin.getUser(token);
  if (uErr || !userData || !userData.user) { denied(res, 'Invalid session'); return null; }
  const { data: profile } = await supabase
    .from('profiles').select('*').eq('id', userData.user.id).single();
  if (roles && (!profile || !roles.includes(profile.role))) {
    denied(res, `Requires role: ${roles.join(' or ')}`);
    return null;
  }
  return { user: userData.user, profile, supabase };
};

/* ---------- QR signing ---------- */
const crypto = require('crypto');
const qrSecret = () => {
  if (process.env.QR_SIGNING_SECRET) return process.env.QR_SIGNING_SECRET;
  console.warn('[entra:api] QR_SIGNING_SECRET not set — falling back to STRIPE_WEBHOOK_SECRET. Set it in Vercel env.');
  return (process.env.STRIPE_WEBHOOK_SECRET || 'entra-dev-secret') + ':qr';
};
const signQr = (payload) =>
  crypto.createHmac('sha256', qrSecret()).update(payload).digest('hex');

module.exports = {
  json, ok, bad, denied, boom,
  rawBody, readJson,
  supabaseAdmin, stripeClient,
  feeConfig, computeFeeSen,
  bearer, requireUser,
  signQr,
};
