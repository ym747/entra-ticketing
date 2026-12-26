// ============================================================
// ENTRA — lib/server.js
// Shared helpers for every /api/* serverless function.
// SECURITY: this module is the ONLY place that touches the
// service-role key and Stripe secret key. They never reach
// the browser.
// ============================================================
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const { Resend } = require('resend');

const APP_URL = (process.env.APP_URL || 'https://entra.sbs').replace(/\/$/, '');

// ---------- responses ----------
function ok(res, data, status = 200) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.end(JSON.stringify({ ok: true, data }));
}

function err(res, status, code, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.end(JSON.stringify({ ok: false, error: { code, message } }));
}

// ---------- CORS (single-domain by design; kept narrow) ----------
function allowCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', APP_URL);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

// ---------- clients ----------
let _supa = null;
function supabaseAdmin() {
  if (_supa) return _supa;
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY env');
  }
  _supa = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _supa;
}

let _stripe = null;
function stripeClient() {
  if (_stripe) return _stripe;
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('Missing STRIPE_SECRET_KEY env');
  _stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  return _stripe;
}

let _resend = null;
function resendClient() {
  if (_resend) return _resend;
  if (!process.env.RESEND_API_KEY) return null;
  _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}

// ---------- request helpers ----------
function getClientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim().slice(0, 60);
  return (req.headers && req.headers['x-real-ip']) || null;
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const raw = await readRawBody(req);
  if (!raw || !raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    return {};
  }
}

// Raw body, unparsed — required for Stripe webhook signature verification.
async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

async function getUserFromRequest(req, supabase) {
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) return null;
  return data.user;
}

// Map ENTRA_ERR:* SQL exception codes to HTTP responses.
function rpcFailure(res, e) {
  const msg = (e && e.message) || '';
  const code = msg.includes(':') ? msg.split(':')[1] : 'rpc_failed';
  if (code === 'EVENT_NOT_LIVE') return err(res, 403, code, 'This event is not on sale right now.');
  if (code === 'INSUFFICIENT_STOCK') return err(res, 409, code, 'Sold out — someone just took the last tickets. Please refresh.');
  if (code === 'PER_USER_CAP') return err(res, 429, code, 'You have reached the per-customer ticket limit for this event.');
  if (code === 'IP_VELOCITY') return err(res, 429, code, 'Too many checkout attempts from this network. Please wait a few minutes.');
  if (code === 'PER_ORDER_CAP') return err(res, 400, code, 'Quantity exceeds the maximum allowed per order.');
  if (code === 'TIER_NOT_FOUND') return err(res, 400, code, 'One of the selected ticket types no longer exists.');
  if (code === 'NO_ITEMS' || code === 'BAD_QTY' || code === 'BAD_STATUS') return err(res, 400, code, 'Invalid request.');
  console.error('[entra] rpc error:', msg);
  return err(res, 500, 'rpc_failed', 'Something went wrong. Please try again.');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

module.exports = {
  APP_URL, ok, err, allowCors,
  supabaseAdmin, stripeClient, resendClient,
  getClientIp, readJson, readRawBody, getUserFromRequest,
  rpcFailure, EMAIL_RE,
};
