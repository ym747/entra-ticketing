// ============================================================
// ENTRA: lib/server.js
// Shared helpers for every /api function. The Supabase service
// key and the Stripe secret key are only ever read here.
// ============================================================
const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');
const { Resend } = require('resend');

const APP_URL = (process.env.APP_URL || 'https://entra.sbs').replace(/\/$/, '');
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
// Change this when the wording at /legal changes. Everyone is asked again at their next sign-in.
const TERMS_VERSION = '2026-12-v2';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A link on this site with something added to its query. Keeps any #tab at the end.
const siteUrl = (path, query) => { const [p, hash] = path.split('#'); return `${APP_URL}${p}${query ? (p.includes('?') ? '&' : '?') + query : ''}${hash ? '#' + hash : ''}`; };

// ---------- responses ----------
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.end(JSON.stringify(body));
}
const ok = (res, data, status = 200) => send(res, status, { ok: true, data });
// The same answer for everyone, kept by the network for a few seconds. In a rush,
// thousands of people reading one event page cost the database a single read.
function okShared(res, data, seconds) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${seconds * 3}`);
  return res.end(JSON.stringify({ ok: true, data }));
}
const err = (res, status, code, message) => send(res, status, { ok: false, error: { code, message } });

function sendPdf(res, bytes, filename) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.end(Buffer.from(bytes));
}

function allowCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', APP_URL);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Entra-Org');
  if (req.method !== 'OPTIONS') return false;
  res.statusCode = 204;
  res.end();
  return true;
}

// ---------- clients ----------
// Supabase renamed this key. The old name still works while you switch over.
const supabaseSecret = () => process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

let _supa = null;
function supabaseAdmin() {
  if (_supa) return _supa;
  if (!process.env.SUPABASE_URL || !supabaseSecret()) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY');
  _supa = createClient(process.env.SUPABASE_URL, supabaseSecret(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _supa;
}

// 'off' until a key is set, 'test' with a sandbox key, 'live' with a live key.
const stripeMode = () => { const k = (process.env.STRIPE_SECRET_KEY || '').trim(); return !k ? 'off' : /^(sk|rk)_live_/.test(k) ? 'live' : 'test'; };

let _stripe = null;
function stripeClient() {
  if (_stripe) return _stripe;
  if (stripeMode() === 'off') throw Object.assign(new Error('Payments are not connected yet. ENTRA still needs its Stripe key.'), { userMessage: true });
  _stripe = new Stripe(process.env.STRIPE_SECRET_KEY.trim());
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
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim().slice(0, 60);
  return req.headers['x-real-ip'] || null;
}

// Vercel has usually parsed the body already. Otherwise it is read here.
async function readJson(req) {
  let raw;
  try { raw = req.body; } catch { return {}; } // Vercel throws when it is not valid JSON
  if (raw && typeof raw === 'object' && !Buffer.isBuffer(raw)) return raw;
  if (!raw) { const chunks = []; for await (const c of req) chunks.push(Buffer.from(c)); raw = Buffer.concat(chunks); }
  try { return JSON.parse(raw.toString('utf8')) || {}; } catch { return {}; }
}

// Returns { user, aal } once Supabase has confirmed the token, otherwise null.
// `aal` is 'aal2' only when this session passed an authenticator check.
async function getSession(req, supabase) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) return null;
  let aal = 'aal1';
  try { aal = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).aal || 'aal1'; } catch { /* stays aal1 */ }
  return { user: data.user, aal };
}

async function rateLimit(supabase, key, max, seconds) {
  const { data, error } = await supabase.rpc('hit_rate_limit', { p_key: key, p_max: max, p_window_seconds: seconds });
  if (error) { console.error('[entra] rate limit:', error.message); return true; }
  return data === true;
}

const one = (r) => { if (r.error) throw r.error; return (r.data && r.data[0]) || null; };
const many = (r) => { if (r.error) throw r.error; return r.data || []; };

// ---------- database error codes -> plain messages ----------
const RPC_MESSAGES = {
  EVENT_NOT_LIVE: [403, 'This event is not on sale right now.'],
  INSUFFICIENT_STOCK: [409, 'Not enough tickets left. Please choose fewer or another type.'],
  PER_USER_CAP: [429, 'You have reached the ticket limit per customer for this event. An unfinished checkout also counts until it ends, within 35 minutes.'],
  IP_VELOCITY: [429, 'Too many open checkouts from this network. Please finish or cancel one first.'],
  PER_ORDER_CAP: [400, 'That is more than the limit for one order.'],
  PLAN_LIMIT: [409, 'This organizer has no more tickets available right now.'],
  PROMO_INVALID: [400, 'That promo code is not valid for this event.'],
  PROMO_USED_UP: [400, 'That promo code has been fully used.'],
  TIER_NOT_FOUND: [400, 'One of the selected ticket types no longer exists.'],
  HOLD_EXPIRED: [409, 'Your reservation ended. Please choose your tickets again.'],
  SKU_IN_USE: [400, 'You cannot remove a ticket type that already has sales or open checkouts'],
  CAPACITY_BELOW_SOLD: [400, 'Capacity cannot go below what is already sold or reserved'],
  SEAT_TAKEN: [409, 'Someone was faster'],
  SEAT_GONE: [409, 'One of those seats is no longer on the map. Please choose again.'],
  SEATS_NEEDED: [400, 'Choose one seat for every ticket.'],
  SEAT_IN_USE: [400, 'Somebody already has this seat, so it has to keep its place, name and ticket type'],
  SEATING_LOCKED: [400, 'You cannot switch numbered seats on or off for a ticket type that already has sales'],
  FREE_LIMIT: [409, 'Free tickets are limited to 10% of an event, and at least 10. The most for this event is'],
  EVENT_NOT_FOUND: [404, 'Event not found.'],
  NOT_PUBLISHED: [409, 'Publish the event first. Free tickets can be sent once it is on sale.'],
  BAD_REPORT: [400, 'That report has an option we do not support.'],
  NO_ITEMS: [400, 'Choose at least one ticket.'],
  BAD_QTY: [400, 'Choose a valid quantity.'],
};
function rpcFailure(res, e) {
  const m = /ENTRA_ERR:([A-Z_]+)(?::(.*))?/.exec((e && e.message) || '');
  const hit = m && RPC_MESSAGES[m[1]];
  if (!hit) {
    console.error('[entra] rpc error:', e && e.message);
    return err(res, 500, 'rpc_failed', 'Something went wrong. Please try again.');
  }
  const detail = ['SKU_IN_USE', 'CAPACITY_BELOW_SOLD', 'SEAT_TAKEN', 'SEAT_IN_USE', 'SEATING_LOCKED', 'FREE_LIMIT'].includes(m[1]) ? `: ${m[2]}.` : '';
  return err(res, hit[0], m[1], hit[1] + detail);
}

// Used at the end of every function. Shows Stripe's own words when they help.
function failure(res, where, action, e) {
  if (e.userMessage) return err(res, 400, 'invalid', e.message);
  console.error(`[entra] ${where} error:`, action, e.message);
  if (e.type && String(e.type).startsWith('Stripe')) return err(res, 502, 'stripe_error', 'Stripe could not complete that request. Please try again.');
  return err(res, 500, 'server_error', 'Something went wrong. Please try again.');
}

module.exports = {
  APP_URL, siteUrl, TERMS_VERSION, EMAIL_RE, UUID_RE, ok, okShared, err, sendPdf, allowCors, supabaseAdmin, stripeClient, stripeMode, resendClient,
  getClientIp, readJson, getSession, rateLimit, one, many, rpcFailure, failure, supabaseSecret,
};
