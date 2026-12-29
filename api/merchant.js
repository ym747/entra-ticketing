// ============================================================
// ENTRA: api/merchant.js  (organizer workspace)
// Every action needs a session that passed 2FA. The owner may do
// everything. ROLE says who else may, FEATURE which plan switch
// must be on.
// ============================================================
const crypto = require('crypto');
const { APP_URL, siteUrl, EMAIL_RE, UUID_RE, ok, err, sendPdf, allowCors, supabaseAdmin, stripeClient, readJson, rateLimit, one, many, rpcFailure, failure } = require('../lib/server');
const { requireMerchant, requireMerchantSession, workspacesFor, termsAccepted, askTerms, featuresOf, ticketLimitOf } = require('../lib/merchant-auth');
const { CATEGORIES, FEE_LABELS, availabilityFor, publicEvent, takenSeats, feeRate } = require('../lib/events');
const { MAX_SEATS, readSeats, seatCount } = require('../lib/seats');
const { statementPdf } = require('../lib/pdf');
const { refundOrder } = require('../lib/orders');
const { syncSubscription, checkoutUrl, portalUrl, idOf } = require('../lib/billing');
const connect = require('../lib/connect');
const { sendEmail, sendTickets, alertTeam, T } = require('../lib/email');

const OWNER = [], MONEY = ['finance'], BOTH = ['manager', 'finance']; // anything not listed: managers
const ROLE = { 'create-connect-link': OWNER, 'sync-connect': OWNER, 'create-identity-session': OWNER, 'sync-identity': OWNER,
  'update-profile': OWNER, 'choose-free': OWNER, 'billing-checkout': OWNER, 'billing-portal': OWNER, 'sync-billing': OWNER, staff: OWNER, 'add-staff': OWNER, 'remove-staff': OWNER,
  money: MONEY, ledger: MONEY, statement: BOTH, orders: BOTH, 'refund-order': BOTH, 'resend-ticket': BOTH, analytics: BOTH, pulse: BOTH, report: BOTH, 'saved-reports': BOTH, 'save-report': BOTH, 'delete-report': BOTH };
const FEATURE = { pulse: 'analytics', 'free-tickets': 'free_tickets', report: 'reports', 'saved-reports': 'reports', 'save-report': 'reports', 'delete-report': 'reports', analytics: 'analytics',
  promos: 'promo_codes', 'save-promo': 'promo_codes', 'toggle-promo': 'promo_codes', 'add-staff': 'staff' };

const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n) || null;
const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const skuId = (p) => p + crypto.randomBytes(5).toString('hex');
const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'event';
const imageUrl = (v) => { const u = str(v, 500); return u && /^https:\/\//.test(u) ? u : null; };

class Bad extends Error {}
const bad = (m) => { throw new Bad(m); };

// Every area keeps its id for good, because the ids of its seats start with it.
function readZones(list, tierRef, numbered) {
  const used = new Set(); let total = 0;
  const zones = (Array.isArray(list) ? list : []).slice(0, 60).map((z) => {
    const pct = (v) => Math.min(100, Math.max(0, Math.round(Number(v) * 100) / 100 || 0));
    const id = /^z_[0-9a-f]{8}$/.test(z.id) && !used.has(z.id) ? z.id : 'z_' + crypto.randomBytes(4).toString('hex');
    used.add(id);
    const out = { id, zone: str(z.zone, 60) || 'Zone', color: /^#[0-9a-f]{6}$/i.test(z.color) ? z.color : '#E8FF5A', tier_id: tierRef(z.tier_id) };
    if (Number(z.w) > 0 && Number(z.h) > 0) Object.assign(out, { x: pct(z.x), y: pct(z.y), w: pct(z.w), h: pct(z.h) });
    const seats = numbered && readSeats(z.seats);
    if (seats) { out.seats = seats; total += seatCount(seats); }
    return out;
  });
  if (total > MAX_SEATS) bad(`One event can have up to ${MAX_SEATS.toLocaleString('en-MY')} numbered seats.`);
  return zones;
}

// Checks everything the browser sends about an event.
function readEvent(b, old, features) {
  const title = str(b.title, 120);
  if (!title || title.length < 3) bad('Give your event a title of at least 3 characters.');
  const date = new Date(b.event_date || '');
  if (Number.isNaN(date.getTime())) bad('Set the event date and time.');
  const known = new Set([...((old && old.tiers) || []), ...((old && old.combos) || [])].map((x) => x.id));
  const list = (v, max, label) => { const a = Array.isArray(v) ? v : []; if (a.length > max) bad(`You can have up to ${max} ${label}.`); return a; };
  const base = (x, prefix, label) => {
    const name = str(x.name, 60), price = Math.round(Number(x.price_cents)), capacity = Math.round(Number(x.capacity));
    if (!name) bad(`Every ${label} needs a name.`);
    if (!(price >= 200 && price <= 5000000)) bad(`${name}: the price must be between RM 2 and RM 50,000.`);
    if (!(capacity >= 1 && capacity <= 100000)) bad(`${name}: capacity must be between 1 and 100,000.`);
    return { id: known.has(x.id) ? x.id : skuId(prefix), name, price_cents: price, capacity };
  };
  const tiersIn = list(b.tiers, 20, 'ticket types');
  if (!tiersIn.length) bad('Add at least one ticket type.');
  const tiers = tiersIn.map((t) => ({ ...base(t, 't_', 'ticket type'), max_per_order: t.max_per_order ? int(t.max_per_order, 1, 20, null) : null }));
  if (new Set(tiers.map((t) => t.id)).size !== tiers.length) bad('Two ticket types share the same ID. Reload the page and try again.');
  // The builder refers to unsaved ticket types by position: "idx:2".
  const tierRef = (r) => { const m = /^idx:(\d+)$/.exec(r || ''); const t = m ? tiers[Number(m[1])] : tiers.find((x) => x.id === r); return t ? t.id : null; };
  const combos = list(b.combos, 12, 'combos').map((c) => {
    const items = {};
    for (const i of Array.isArray(c.items) ? c.items : []) { const id = tierRef(i.tier_id), q = int(i.qty, 1, 20, 0); if (id && q) items[id] = (items[id] || 0) + q; }
    const k = base(c, 'c_', 'combo');
    if (!Object.keys(items).length) bad(`${k.name}: choose what is inside this combo.`);
    return { ...k, description: str(c.description, 300), items: Object.entries(items).map(([tier_id, qty]) => ({ tier_id, qty })) };
  });
  // A ticket type is sold by seat when the areas linked to it have numbered seats.
  const zones = readZones(b.seatmap_zones, tierRef, features.seats || ((old && old.tiers) || []).some((t) => t.seated));
  for (const t of tiers) {
    const mine = zones.filter((z) => z.tier_id === t.id), seated = mine.filter((z) => z.seats);
    if (!seated.length) continue;
    if (seated.length !== mine.length) bad(`${t.name}: give every area linked to it numbered seats, or none of them.`);
    t.seated = true; t.capacity = seated.reduce((n, z) => n + seatCount(z.seats), 0);
  }
  const risk = int(b.risk_tier, 1, 3, 1);
  if (risk === 3) bad('This kind of event cannot be sold on ENTRA. See our event policy.');
  const perOrder = int(b.max_tickets_per_order, 1, 20, 6), st = b.settings || {};
  return {
    tiers, combos,
    fields: {
      title, organizer: str(b.organizer, 120), category: CATEGORIES.includes(b.category) ? b.category : CATEGORIES[0], venue: str(b.venue, 160), city: str(b.city, 80),
      event_date: date.toISOString(), banner_url: imageUrl(b.banner_url), description: str(b.description, 4000), seatmap_url: imageUrl(b.seatmap_url),
      seatmap_zones: zones, max_tickets_per_order: perOrder, max_tickets_per_user: int(b.max_tickets_per_user, 1, 20, 6),
      hold_minutes: int(b.hold_minutes, 3, 30, 10), risk_tier: risk, settings: { show_remaining: st.show_remaining !== false, allow_promo: st.allow_promo !== false,
        fee_payer: st.fee_payer === 'organizer' ? 'organizer' : 'buyer', fee_label: FEE_LABELS.includes(st.fee_label) ? st.fee_label : FEE_LABELS[0] },
    },
  };
}

// When the organizer pays the fees, every price must still leave them something.
function checkFees({ fields, tiers, combos }, rate) {
  if (fields.settings.fee_payer !== 'organizer') return;
  for (const s of [...tiers, ...combos]) {
    const admits = s.items ? s.items.reduce((n, i) => n + i.qty, 0) : 1;
    const left = s.price_cents - Math.ceil((s.price_cents * rate.bps) / 10000) - rate.per_ticket * admits - Math.ceil((s.price_cents * rate.card_bps) / 10000) - rate.card_fixed;
    if (left <= 0) bad(`${s.name}: the fees are higher than the price. Raise the price, or let buyers pay the fees.`);
  }
}

// Decides what "publish" is allowed to do right now.
function publishStatus(org, risk, wasReviewed) {
  if (org.is_suspended || org.approval_status !== 'approved') return { status: 'draft', notice: 'Saved as a draft. You can publish once ENTRA approves your account.' };
  if (!org.stripe_charges_enabled) return { status: 'draft', notice: 'Saved as a draft. Connect Stripe to publish.' };
  if (risk === 2 && !wasReviewed) return { status: 'pending_review', notice: 'Sent for review. We will check it before it goes live.' };
  return { status: 'live', notice: null };
}

const period = (q) => {
  const from = new Date(q.from || Date.now() - 30 * 86400e3), to = new Date(q.to || Date.now());
  if (Number.isNaN(+from) || Number.isNaN(+to) || from > to) bad('Choose a valid date range.');
  return { from: from.toISOString(), to: to.toISOString() };
};

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const action = String(req.query.action || '');
  const GET = req.method === 'GET', POST = req.method === 'POST';
  try {
    const supabase = supabaseAdmin();

    // ---------- who am I ----------
    if (GET && action === 'me') {
      const user = await requireMerchantSession(req, res, supabase);
      if (!user) return;
      let spaces = await workspacesFor(supabase, user);
      if (!spaces.length) {
        const { count } = await supabase.from('org_members').select('id', { count: 'exact', head: true }).eq('user_id', user.id);
        if (count) return err(res, 403, 'staff_paused', 'Your team is not on a plan with staff sign-ins right now. Please ask the account owner.');
      }
      if (!spaces.length || spaces.some((w) => w.role === 'owner' && !w.org.owner_email)) {
        const name = str(user.user_metadata && user.user_metadata.full_name, 120) || String(user.email || 'My organization').split('@')[0];
        const { error } = await supabase.rpc('ensure_org', { p_user_id: user.id, p_name: name, p_email: user.email || null });
        if (error) throw error;
        spaces = await workspacesFor(supabase, user);
      }
      const { org, role } = spaces.find((w) => w.org.id === req.headers['x-entra-org']) || spaces[0];
      // The terms are ticked before the account is made. Nobody gets further without them.
      if (!(await termsAccepted(supabase, req, user, org, role))) return askTerms(res);
      const m = user.user_metadata || {}, want = m.want_plan ? { plan: m.want_plan === 'premium' ? 'premium' : 'free', period: m.want_period === 'month' ? 'month' : 'year' } : null;
      const base = { user: { id: user.id, email: user.email, want }, role, workspaces: spaces.map((w) => ({ id: w.org.id, name: w.org.name, role: w.role })) };
      if (role === 'gate') {
        const events = many(await supabase.from('events').select('id, title, status, event_date, venue').eq('org_id', org.id).neq('status', 'draft').order('event_date'));
        return ok(res, { ...base, org: { id: org.id, name: org.name }, events });
      }
      const [events, summary, used, rate, allPlans] = await Promise.all([
        supabase.from('events').select('*').eq('org_id', org.id).order('created_at', { ascending: false }).then(many),
        supabase.rpc('org_summary', { p_org_id: org.id }).then((r) => { if (r.error) throw r.error; return r.data; }),
        supabase.rpc('org_tickets_used', { p_org_id: org.id }).then((r) => { if (r.error) throw r.error; return r.data; }),
        feeRate(supabase, org.id),
        supabase.from('plans').select('id, name, monthly_price_cents, yearly_price_cents, fee_bps, fee_fixed_cents, ticket_limit').then(many),
      ]);
      const { plans, ...plain } = org;
      return ok(res, { ...base, org: plain, plan: plans, features: featuresOf(org), ticket_limit: ticketLimitOf(org), tickets_used: used, fee_rate: rate, plans: allPlans, events, summary });
    }

    const auth = await requireMerchant(req, res, supabase, ROLE[action]);
    if (!auth) return;
    const { user, org, features } = auth;
    if (FEATURE[action] && !features[FEATURE[action]]) return err(res, 402, 'upgrade_required', 'This is part of the Premium plan.');
    const body = POST ? await readJson(req) : {};
    const ownEvent = async (id) => (UUID_RE.test(String(id || '')) ? one(await supabase.from('events').select('*').eq('id', id).eq('org_id', org.id)) : null);
    const saveOrg = (patch) => connect.saveOrg(supabase, org.id, patch);
    const askReview = (ev) => alertTeam(supabase, { subject: `Event to review: ${ev.title}`, ref_id: ev.id, dedupe: `event_review:${ev.id}:${Math.floor(Date.now() / 86400e3)}`,
      message: `${org.name} wants to publish "${ev.title}", which is in the higher-risk group.\n\nCheck it in the admin console: ${APP_URL}/admin` });

    // ---------- events ----------
    if (GET && action === 'event') {
      const ev = await ownEvent(req.query.id);
      if (!ev) return err(res, 404, 'not_found', 'Event not found.');
      return ok(res, { event: ev, preview: { event: publicEvent(ev, await feeRate(supabase, org.id), features), availability: availabilityFor(ev), taken: await takenSeats(supabase, ev) } });
    }

    if (POST && action === 'create-event') {
      const made = readEvent(body, null, features), { fields, tiers, combos } = made;
      checkFees(made, await feeRate(supabase, org.id));
      const pub = body.status === 'live' ? publishStatus(org, fields.risk_tier, false) : { status: 'draft', notice: null };
      const fresh = (l) => l.map((x) => ({ ...x, sold_count: 0, held_count: 0 }));
      const { data, error } = await supabase.from('events').insert({ ...fields, organizer: fields.organizer || org.name, org_id: org.id,
        slug: `${slugify(fields.title)}-${crypto.randomBytes(3).toString('hex')}`, tiers: fresh(tiers), combos: fresh(combos), status: pub.status }).select('*');
      if (error) throw error;
      if (pub.status === 'pending_review') await askReview(data[0]);
      return ok(res, { event: data[0], notice: pub.notice });
    }

    if (POST && action === 'update-event') {
      const ev = await ownEvent(body.id);
      if (!ev) return err(res, 404, 'not_found', 'Event not found.');
      if (ev.status === 'cancelled') return err(res, 409, 'cancelled', 'This event was cancelled and cannot be changed.');
      let patch = {}, notice = null;
      if (body.title !== undefined) {
        const made = readEvent(body, ev, features), { fields: { seatmap_zones, ...fields }, tiers, combos } = made;
        checkFees(made, await feeRate(supabase, org.id));
        const { error } = await supabase.rpc('save_event_inventory', { p_event_id: ev.id, p_org_id: org.id, p_tiers: tiers, p_combos: combos, p_zones: seatmap_zones });
        if (error) return rpcFailure(res, error);
        patch = { ...fields, organizer: fields.organizer || org.name };
        // Raising the risk level of a live event sends it back for review.
        if (fields.risk_tier !== ev.risk_tier) patch.reviewed_at = null;
        if (ev.status === 'live' && fields.risk_tier === 2 && ev.risk_tier !== 2) patch.status = 'pending_review';
      }
      if (body.status !== undefined) {
        const risk = patch.risk_tier || ev.risk_tier;
        if (body.status === 'live') {
          const pub = publishStatus(org, risk, !!ev.reviewed_at && ev.risk_tier === risk);
          patch.status = pub.status === 'draft' ? ev.status : pub.status;
          notice = pub.notice;
        } else if (['draft', 'paused'].includes(body.status)) patch.status = body.status === 'draft' && ev.status !== 'draft' ? 'paused' : body.status;
        else return err(res, 400, 'bad_status', 'Unknown status.');
      }
      const updated = Object.keys(patch).length ? one(await supabase.from('events').update(patch).eq('id', ev.id).select('*')) : ev;
      if (updated.status === 'pending_review' && ev.status !== 'pending_review') await askReview(updated);
      return ok(res, { event: updated, notice });
    }

    if (POST && action === 'cancel-event') {
      const ev = await ownEvent(body.id);
      if (!ev) return err(res, 404, 'not_found', 'Event not found.');
      if (body.confirm !== ev.title) return err(res, 400, 'confirm', 'Type the event title exactly to cancel it.');
      if (ev.status !== 'cancelled') { const { error } = await supabase.from('events').update({ status: 'cancelled' }).eq('id', ev.id); if (error) throw error; }
      // A few refunds per request. The page keeps calling until none are left.
      const batch = many(await supabase.from('orders').select('*').eq('event_id', ev.id).eq('status', 'paid').order('created_at').limit(5));
      let failed = null;
      for (const o of batch) {
        try { await refundOrder(supabase, o, user.email); }
        catch (e) { console.error('[entra] cancel refund:', o.id, e.message); failed = failed || e.message; }
      }
      const { count } = await supabase.from('orders').select('id', { count: 'exact', head: true }).eq('event_id', ev.id).eq('status', 'paid');
      return ok(res, { remaining: count || 0, failed });
    }

    if (POST && action === 'upload-image') {
      const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data_url || ''));
      const buf = m ? Buffer.from(m[2], 'base64') : Buffer.alloc(0);
      const real = buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpeg' : buf.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null;
      if (!m || real !== m[1]) return err(res, 400, 'bad_image', 'Upload a PNG, JPG or WebP image.');
      if (buf.length > 3 * 1024 * 1024) return err(res, 413, 'too_large', 'Images must be under 3 MB.');
      const path = `${org.id}/${crypto.randomUUID()}.${real === 'jpeg' ? 'jpg' : real}`;
      const { error } = await supabase.storage.from('entra-media').upload(path, buf, { contentType: `image/${real}` });
      if (error) throw error;
      return ok(res, { url: supabase.storage.from('entra-media').getPublicUrl(path).data.publicUrl });
    }

    // ---------- venues and seat maps ----------
    if (GET && action === 'venues') return ok(res, { venues: many(await supabase.from('venues').select('*').eq('org_id', org.id).order('name')) });
    if (POST && action === 'save-venue') {
      const row = { org_id: org.id, name: str(body.name, 160), city: str(body.city, 80), seatmap_url: imageUrl(body.seatmap_url), seatmap_zones: readZones(body.seatmap_zones, () => null, features.seats), updated_at: new Date().toISOString() };
      if (!row.name) return err(res, 400, 'bad_name', 'Give the venue a name.');
      const q = UUID_RE.test(body.id || '') ? supabase.from('venues').update(row).eq('id', body.id).eq('org_id', org.id) : supabase.from('venues').insert(row);
      return ok(res, { venue: one(await q.select('*')) });
    }
    if (POST && action === 'delete-venue') { many(await supabase.from('venues').delete().eq('id', String(body.id)).eq('org_id', org.id).select('id')); return ok(res, { deleted: true }); }

    // ---------- orders ----------
    if (GET && action === 'orders') {
      let q = supabase.from('orders').select('id, kind, guest_name, seats, status, buyer_email, items, admissions, subtotal_cents, discount_cents, buyer_fee_cents, fee_cents, processing_cents, processing_exact, fee_paid_by, total_cents, net_cents, promo_code, receipt_no, paid_at, created_at, dispute_status, refund_problem, events!inner (id, title, org_id)')
        .eq('events.org_id', org.id).in('status', ['paid', 'refunded']).order('created_at', { ascending: false }).limit(200);
      if (UUID_RE.test(req.query.event_id || '')) q = q.eq('event_id', req.query.event_id);
      if (req.query.q) q = q.ilike('buyer_email', `%${String(req.query.q).slice(0, 80).replace(/[%_\\]/g, '\\$&')}%`);
      return ok(res, { orders: many(await q) });
    }
    if (GET && action === 'attendees') {
      const ev = await ownEvent(req.query.event_id);
      if (!ev) return err(res, 404, 'not_found', 'Event not found.');
      const rows = [];
      for (let i = 0; ; i += 1000) {
        const page = many(await supabase.from('tickets').select('code, tier_name, sku_name, seat_label, status, checked_in, used_at, orders (kind, guest_name, buyer_email, paid_at)').eq('event_id', ev.id).order('created_at').order('id').range(i, i + 999));
        rows.push(...page);
        if (page.length < 1000) break;
      }
      return ok(res, { event: ev.title, attendees: rows });
    }
    if (POST && ['refund-order', 'resend-ticket'].includes(action)) {
      const o = UUID_RE.test(body.order_id || '') ? one(await supabase.from('orders').select('*, events!inner (*)').eq('id', body.order_id).eq('events.org_id', org.id)) : null;
      if (!o) return err(res, 404, 'not_found', 'Order not found.');
      if (o.status !== 'paid') return err(res, 409, 'not_paid', 'This order is not active.');
      if (action === 'resend-ticket') {
        const to = String(body.email || o.buyer_email).trim().toLowerCase();
        if (!EMAIL_RE.test(to)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
        if (!(await rateLimit(supabase, `resend-order:${o.id}`, 5, 3600))) return err(res, 429, 'slow_down', 'These tickets were sent several times already. Please wait an hour.');
        if (to !== o.buyer_email) { const { error } = await supabase.from('orders').update({ buyer_email: to }).eq('id', o.id); if (error) throw error; o.buyer_email = to; }
        return (await sendTickets(supabase, o, true)) ? ok(res, { sent: true, email: to }) : err(res, 502, 'email_failed', 'The email could not be sent. Please try again shortly.');
      }
      return ok(res, await refundOrder(supabase, o, user.email));
    }

    // ---------- free tickets for guests, sponsors and crew ----------
    if (POST && action === 'free-tickets') {
      const email = String(body.email || '').trim().toLowerCase(), name = str(body.name, 120);
      if (!(await ownEvent(body.event_id))) return err(res, 404, 'not_found', 'Event not found.');
      // The name goes into an email to somebody who did not ask for one, so it can only be a name.
      if (!name || !/^[\p{L}\p{M}\p{N} .,'’()\/@&-]{1,80}$/u.test(name) || /www\.|\.(com|net|org|my|io|co)\b/i.test(name)) return err(res, 400, 'bad_name', 'Enter the guest\'s name, without links.');
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
      if (!(await rateLimit(supabase, `free:${org.id}`, 200, 3600))) return err(res, 429, 'slow_down', 'That is a lot of free tickets in one hour. Please wait a little.');
      const seats = (Array.isArray(body.seats) ? body.seats : []).slice(0, 20).map((x) => String(x).slice(0, 60));
      const { data, error } = await supabase.rpc('issue_free_tickets', { p_event_id: body.event_id, p_org_id: org.id, p_tier_id: String(body.tier_id || ''), p_qty: int(body.qty, 1, 20, 0), p_seats: seats, p_email: email, p_name: name, p_by: user.email });
      if (error) return rpcFailure(res, error);
      const o = one(await supabase.from('orders').select('*').eq('id', data));
      return ok(res, { order_id: data, sent: await sendTickets(supabase, o) });
    }

    // ---------- live sales and the ledger ----------
    if (GET && action === 'pulse') {
      if (!UUID_RE.test(req.query.event_id || '')) return err(res, 400, 'bad_event', 'Choose an event.');
      const { data, error } = await supabase.rpc('event_pulse', { p_org_id: org.id, p_event_id: req.query.event_id });
      if (error) throw error;
      return data ? ok(res, data) : err(res, 404, 'not_found', 'Event not found.');
    }
    if (GET && action === 'ledger') {
      const p = period(req.query), show = ['dispute', 'refund', 'waiting', 'problem'].includes(req.query.show) ? req.query.show : 'all';
      const { data, error } = await supabase.rpc('org_ledger', { p_org_id: org.id, p_event_id: UUID_RE.test(req.query.event_id || '') ? req.query.event_id : null, p_from: p.from, p_to: p.to, p_show: show,
        p_limit: int(req.query.limit, 1, 1000, 100), p_offset: int(req.query.offset, 0, 1000000, 0) });
      if (error) throw error;
      return ok(res, data);
    }

    // ---------- analytics and reports ----------
    const run = async (spec) => { const r = await supabase.rpc('run_report', { p_org_id: org.id, p_spec: spec }); if (r.error) throw r.error; return r.data; };
    if (GET && action === 'analytics') {
      const range = { ...period(req.query), event_id: UUID_RE.test(req.query.event_id || '') ? req.query.event_id : null };
      const sale = { dataset: 'sales', status: 'paid', ...range };
      const [totals, daily, events, types, hours, promos] = await Promise.all([
        run({ ...sale, measures: ['orders', 'tickets', 'ticket_sales', 'you_receive', 'average_order', 'buyers'] }),
        run({ ...sale, group_by: ['day'], measures: ['ticket_sales', 'tickets'] }),
        run({ ...sale, group_by: ['event'], measures: ['ticket_sales', 'tickets'], sort: 'ticket_sales', dir: 'desc', limit: 8 }),
        run({ dataset: 'tickets', ...range, group_by: ['ticket_type'], measures: ['tickets', 'checked_in'], sort: 'tickets', dir: 'desc', limit: 8 }),
        run({ ...sale, group_by: ['hour'], measures: ['orders'] }),
        run({ ...sale, group_by: ['promo'], measures: ['orders', 'discounts'], sort: 'orders', dir: 'desc', limit: 8 }),
      ]);
      return ok(res, { totals: totals.rows[0], daily: daily.rows, events: events.rows, types: types.rows, hours: hours.rows, promos: promos.rows });
    }
    if (POST && action === 'report') {
      const r = await supabase.rpc('run_report', { p_org_id: org.id, p_spec: body.spec || {} });
      return r.error ? rpcFailure(res, r.error) : ok(res, r.data);
    }
    if (GET && action === 'saved-reports') return ok(res, { reports: many(await supabase.from('saved_reports').select('*').eq('org_id', org.id).order('created_at')) });
    if (POST && action === 'save-report') {
      if (!str(body.name, 80)) return err(res, 400, 'bad_name', 'Give the report a name.');
      const check = await supabase.rpc('run_report', { p_org_id: org.id, p_spec: body.spec || {} });
      if (check.error) return rpcFailure(res, check.error);
      return ok(res, { report: one(await supabase.from('saved_reports').insert({ org_id: org.id, name: str(body.name, 80), spec: body.spec }).select('*')) });
    }
    if (POST && action === 'delete-report') { many(await supabase.from('saved_reports').delete().eq('id', String(body.id)).eq('org_id', org.id).select('id')); return ok(res, { deleted: true }); }
    if (GET && action === 'statement') {
      const p = period(req.query);
      const [all, paid] = await Promise.all([
        run({ dataset: 'sales', ...p, group_by: ['event'], measures: ['buyer_total', 'refunds', 'entra_fees', 'stripe_fees', 'disputes', 'you_receive'], limit: 2000 }),
        run({ dataset: 'sales', status: 'paid', ...p, group_by: ['event'], measures: ['tickets'], limit: 2000 }),
      ]);
      const tickets = new Map(paid.rows.map((r) => [r.event, r.tickets]));
      const rows = all.rows.map((r) => ({ event: r.event, tickets: tickets.get(r.event) || 0, paid: r.buyer_total, refunded: r.refunds, entra: r.entra_fees, stripe: r.stripe_fees, disputes: r.disputes, net: r.you_receive }));
      return sendPdf(res, await statementPdf({ org, ...p, rows }), 'entra-statement.pdf');
    }

    // ---------- promo codes ----------
    if (GET && action === 'promos') {
      const [promos, used] = await Promise.all([
        supabase.from('promo_codes').select('*, events (title)').eq('org_id', org.id).order('created_at', { ascending: false }).then(many),
        run({ dataset: 'sales', status: 'paid', group_by: ['promo'], measures: ['orders', 'discounts'], limit: 2000 }),
      ]);
      const by = new Map(used.rows.map((r) => [r.promo, r]));
      return ok(res, { promos: promos.map((p) => ({ ...p, used: (by.get(p.code) || {}).orders || 0, discounts_cents: (by.get(p.code) || {}).discounts || 0 })) });
    }
    if (POST && action === 'save-promo') {
      const code = String(body.code || '').trim().toUpperCase();
      if (!/^[A-Z0-9_-]{3,24}$/.test(code)) return err(res, 400, 'bad_code', 'Codes use 3 to 24 letters, numbers, dashes or underscores.');
      const kind = body.kind === 'amount' ? 'amount' : 'percent', value = int(body.value, 1, kind === 'percent' ? 90 : 1000000, 0);
      if (!value) return err(res, 400, 'bad_value', kind === 'percent' ? 'Choose a discount from 1 to 90 percent.' : 'Enter a discount amount.');
      if (body.event_id && !(await ownEvent(body.event_id))) return err(res, 404, 'not_found', 'Event not found.');
      const ends = body.ends_at ? new Date(body.ends_at) : null;
      const { data, error } = await supabase.from('promo_codes').insert({ org_id: org.id, event_id: body.event_id || null, code, kind, value, max_uses: int(body.max_uses, 1, 1000000, null), ends_at: ends && !Number.isNaN(+ends) ? ends.toISOString() : null }).select('*');
      if (error) { if (error.code === '23505') return err(res, 409, 'exists', 'You already have a code with that name.'); throw error; }
      return ok(res, { promo: data[0] });
    }
    if (POST && action === 'toggle-promo') return ok(res, { promo: one(await supabase.from('promo_codes').update({ active: !!body.active }).eq('id', String(body.id)).eq('org_id', org.id).select('*')) });

    // ---------- staff ----------
    if (GET && action === 'staff') return ok(res, { staff: many(await supabase.from('org_members').select('id, email, role, user_id, created_at').eq('org_id', org.id).order('created_at')).map(({ user_id, ...m }) => ({ ...m, joined: !!user_id })) });
    if (POST && action === 'add-staff') {
      const email = String(body.email || '').trim().toLowerCase(), role = ['manager', 'finance'].includes(body.role) ? body.role : 'gate';
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
      if (email === (user.email || '').toLowerCase()) return err(res, 400, 'self', 'You already own this account.');
      if (!(await rateLimit(supabase, `staff:${org.id}`, 25, 86400))) return err(res, 429, 'slow_down', 'You have invited many people today. Please try again tomorrow.');
      const { data, error } = await supabase.from('org_members').insert({ org_id: org.id, email, role }).select('*');
      if (error) { if (error.code === '23505') return err(res, 409, 'exists', 'That person is already on your team.'); throw error; }
      await sendEmail(supabase, { kind: 'staff_invite', from: 'merchant', to: email, ref_id: data[0].id, build: () => ({ subject: `Join ${org.name} on ENTRA`.replace(/[\r\n]/g, ' '), html: T.staffInviteEmail({ org, role, appUrl: APP_URL }) }) });
      return ok(res, { added: true });
    }
    if (POST && action === 'remove-staff') { many(await supabase.from('org_members').delete().eq('id', String(body.id)).eq('org_id', org.id).select('id')); return ok(res, { removed: true }); }

    // ---------- account setup ----------
    if (POST && action === 'update-profile') {
      const name = str(body.name, 120);
      if (!name) return err(res, 400, 'bad_name', 'Enter your business name.');
      if (!['sole_prop', 'sdn_bhd', 'enterprise', 'individual'].includes(body.business_type)) return err(res, 400, 'bad_type', 'Choose a business type.');
      return ok(res, { org: await saveOrg({ name, business_type: body.business_type, ssm_number: str(body.ssm_number, 40), website: str(body.website, 200), contact_phone: str(body.contact_phone, 30), industry: CATEGORIES.includes(body.industry) ? body.industry : null, expected_monthly_volume: int(body.expected_monthly_volume, 1, 10000000, null) }) });
    }
    // ---------- the organizer's own Stripe account ----------
    if (POST && action === 'create-connect-link') {
      if (!org.tos_accepted_at) return err(res, 409, 'terms_first', 'Please accept the terms first. Sign out and in again to see them.');
      return ok(res, { url: await connect.setupLink(supabase, org, user.email, body.from === 'dashboard' ? '/merchant/dashboard#money' : '/merchant/onboarding?step=stripe') });
    }
    if (POST && action === 'sync-connect') { const r = await connect.syncAccount(supabase, org); return ok(res, { org: r.org, needs: r.needs.length, blocked: r.blocked }); }
    if (GET && action === 'money') return ok(res, { ...(await connect.moneyOf(supabase, org)), on_hold: org.payouts_on_hold });

    if (POST && action === 'create-identity-session') {
      const s = await stripeClient().identity.verificationSessions.create({ type: 'document', metadata: { org_id: org.id }, return_url: siteUrl('/merchant/onboarding', 'identity=returned') });
      await saveOrg({ stripe_identity_session_id: s.id, identity_status: 'processing' });
      return ok(res, { url: s.url });
    }
    if (POST && action === 'sync-identity') {
      if (!org.stripe_identity_session_id) return ok(res, { org });
      const s = await stripeClient().identity.verificationSessions.retrieve(org.stripe_identity_session_id);
      return ok(res, { org: await saveOrg({ identity_status: ['verified', 'processing', 'requires_input'].includes(s.status) ? s.status : 'unverified' }) });
    }

    // ---------- the plan (Stripe Billing) ----------
    if (POST && action === 'choose-free') return ok(res, { org: await saveOrg({ plan_chosen_at: new Date().toISOString() }) });
    if (POST && action === 'billing-checkout') {
      if (org.plan_id !== 'free') return err(res, 409, 'already', 'You are already on a paid plan.');
      const interval = body.interval === 'year' ? 'year' : 'month';
      return ok(res, { url: await checkoutUrl(supabase, org, user.email, interval, body.from === 'onboarding' ? '/merchant/onboarding?step=plan' : '/merchant/dashboard#plan') });
    }
    // Back from paying: read the result from Stripe instead of waiting for the webhook.
    if (POST && action === 'sync-billing') {
      const s = await stripeClient().checkout.sessions.retrieve(String(body.session_id || ''));
      if (!s.metadata || s.metadata.org_id !== org.id) return err(res, 404, 'not_found', 'We could not find that payment.');
      if (s.subscription) await syncSubscription(supabase, idOf(s.subscription));
      return ok(res, { paid: !!s.subscription });
    }
    if (POST && action === 'billing-portal') {
      if (!org.stripe_customer_id) return err(res, 409, 'no_billing', 'There is no billing account yet.');
      return ok(res, { url: await portalUrl(supabase, org, '/merchant/dashboard#plan', !!body.change) });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    if (e instanceof Bad) return err(res, 400, 'invalid', e.message);
    return failure(res, 'merchant', action, e);
  }
};
