// ============================================================
// ENTRA: api/admin.js  (your company only)
// Needs: email on ADMIN_EMAILS + 2FA. Every change is logged.
// ============================================================
const { APP_URL, EMAIL_RE, UUID_RE, ok, err, allowCors, supabaseAdmin, stripeClient, stripeMode, resendClient, readJson, one, many, failure } = require('../lib/server');
const { requireAdmin, logAdminAction } = require('../lib/admin-auth');
const { ticketsOf } = require('../lib/events');
const { refundOrder } = require('../lib/orders');
const { syncAccount, holdPayouts } = require('../lib/connect');
const { stopSubscription } = require('../lib/billing');
const { hookState, install } = require('../lib/webhooks');
const { sendEmail, sendTickets, buildApproved, retryEmails, T } = require('../lib/email');

const FEATURES = ['scanner', 'venues', 'seats', 'free_tickets', 'staff', 'analytics', 'reports', 'promo_codes'];
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return v !== '' && v != null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n) || null;

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const action = String(req.query.action || '');
  const GET = req.method === 'GET', POST = req.method === 'POST';
  try {
    const supabase = supabaseAdmin();
    const admin = await requireAdmin(req, res, supabase);
    if (!admin) return;
    const me = admin.email.toLowerCase();
    const body = POST ? await readJson(req) : {};
    const log = (what, type, id, meta) => logAdminAction(supabase, me, what, type, id, meta);
    const find = async (table, id, cols = '*') => (UUID_RE.test(String(id || '')) ? one(await supabase.from(table).select(cols).eq('id', id)) : null);

    if (GET && action === 'overview') {
      const { data, error } = await supabase.rpc('admin_overview');
      if (error) throw error;
      return ok(res, { kpis: data, recent_orders: many(await supabase.from('orders').select('id, kind, status, dispute_status, total_cents, buyer_email, created_at, events (title)').in('status', ['paid', 'refunded']).order('created_at', { ascending: false }).limit(12)) });
    }

    // ---------- orders ----------
    if (GET && action === 'orders') {
      let q = supabase.from('orders').select('id, status, buyer_email, buyer_ip, admissions, subtotal_cents, discount_cents, buyer_fee_cents, fee_cents, processing_cents, total_cents, kind, receipt_no, dispute_status, refund_problem, created_at, events (title, organizations (name))').order('created_at', { ascending: false }).limit(300);
      if (req.query.status && req.query.status !== 'all') q = q.eq('status', String(req.query.status));
      if (req.query.q) q = q.ilike('buyer_email', `%${String(req.query.q).slice(0, 80).replace(/[%_\\]/g, '\\$&')}%`);
      return ok(res, { orders: many(await q) });
    }
    if (GET && action === 'order-tickets') {
      const order = await find('orders', req.query.order_id, 'id, status, buyer_email, total_cents, events (title)');
      if (!order) return err(res, 404, 'not_found', 'Order not found.');
      return ok(res, { order, tickets: (await ticketsOf(supabase, order.id)).map(({ qr_hash, ...t }) => t) });
    }
    if (POST && ['refund-order', 'resend-ticket'].includes(action)) {
      const o = await find('orders', body.order_id, '*, events (*)');
      if (!o || o.status !== 'paid') return err(res, 409, 'not_paid', 'This order is not active.');
      if (action === 'refund-order') { const r = await refundOrder(supabase, o, me); await log('refund_order', 'order', o.id, { ...r, amount_cents: o.total_cents }); return ok(res, r); }
      if (!(await sendTickets(supabase, o, true))) return err(res, 502, 'email_failed', 'Resend refused the email. See the Emails tab.');
      await log('resend_ticket', 'order', o.id, { to: o.buyer_email });
      return ok(res, { sent: true });
    }

    // ---------- merchants ----------
    if (GET && action === 'organizations') {
      const orgs = many(await supabase.from('organizations').select('*, plans (name, features, fee_bps, fee_fixed_cents, ticket_limit)').order('created_at', { ascending: false }).limit(500));
      return ok(res, { organizations: orgs, plans: many(await supabase.from('plans').select('*').order('monthly_price_cents')), features: FEATURES });
    }
    if (POST && action === 'update-org') {
      const org = await find('organizations', body.org_id);
      if (!org) return err(res, 404, 'not_found', 'Merchant not found.');
      const patch = {};
      if (body.plan_id !== undefined) {
        if (!['free', 'premium', 'enterprise'].includes(body.plan_id)) return err(res, 400, 'bad_plan', 'Unknown plan.');
        // Someone who pays through Stripe is not charged again. Going to Free, they keep Premium until the paid period ends.
        if (org.stripe_subscription_id && body.plan_id !== 'premium') { await stopSubscription(org); patch.plan_status = 'ending'; }
        if (!(org.stripe_subscription_id && body.plan_id === 'free')) patch.plan_id = body.plan_id;
      }
      if (body.custom_fee_bps !== undefined) patch.custom_fee_bps = int(body.custom_fee_bps, 0, 5000);
      if (body.custom_fee_fixed_cents !== undefined) patch.custom_fee_fixed_cents = int(body.custom_fee_fixed_cents, 0, 5000);
      if (body.custom_ticket_limit !== undefined) patch.custom_ticket_limit = int(body.custom_ticket_limit, -1, 100000000);
      if (body.feature_overrides !== undefined) patch.feature_overrides = Object.fromEntries(Object.entries(body.feature_overrides || {}).filter(([k, v]) => FEATURES.includes(k) && typeof v === 'boolean'));
      if (body.is_suspended !== undefined) patch.is_suspended = !!body.is_suspended;
      if (body.identity_status !== undefined) {
        if (!['unverified', 'processing', 'verified', 'requires_input'].includes(body.identity_status)) return err(res, 400, 'bad_status', 'Unknown identity status.');
        patch.identity_status = body.identity_status;
      }
      if (!Object.keys(patch).length) return err(res, 400, 'nothing', 'Nothing to change.');
      const saved = one(await supabase.from('organizations').update(patch).eq('id', org.id).select('*'));
      await log('update_org', 'organization', org.id, patch);
      if (patch.is_suspended === true && !org.is_suspended) {
        if (org.owner_email) await sendEmail(supabase, { kind: 'merchant_suspended', from: 'merchant', to: org.owner_email, ref_id: org.id, build: () => ({ subject: 'Your ENTRA account is paused', html: T.merchantSuspendedEmail({ org }) }) });
      }
      return ok(res, { org: saved });
    }
    if (POST && action === 'approve-merchant') {
      const org = await find('organizations', body.org_id);
      if (!org) return err(res, 404, 'not_found', 'Merchant not found.');
      const missing = [!org.tos_accepted_at && 'terms not accepted', !org.stripe_charges_enabled && 'Stripe not connected', org.identity_status !== 'verified' && 'identity not verified'].filter(Boolean);
      if (missing.length && !str(body.reason, 300)) return err(res, 409, 'checks_missing', `Still missing: ${missing.join(', ')}. Give a reason to approve anyway.`);
      const saved = one(await supabase.from('organizations').update({ approval_status: 'approved', is_suspended: false, approved_at: new Date().toISOString() }).eq('id', org.id).select('*'));
      await log('approve_merchant', 'organization', org.id, { missing, reason: str(body.reason, 300) });
      if (org.owner_email) await sendEmail(supabase, { kind: 'merchant_approved', from: 'merchant', to: org.owner_email, ref_id: org.id, dedupe: `approved:${org.id}`, build: () => buildApproved(supabase, org.id) });
      return ok(res, { org: saved });
    }
    // For someone who lost their phone. Check who they are first: this removes
    // their second lock, and they set up a new code app at the next sign-in.
    if (POST && action === 'reset-2fa') {
      const org = await find('organizations', body.org_id);
      if (!org || !org.owner_user_id) return err(res, 404, 'not_found', 'Merchant not found.');
      if (!str(body.reason, 300)) return err(res, 400, 'reason', 'Write down how you checked it is really them.');
      const { data, error } = await supabase.auth.admin.mfa.listFactors({ userId: org.owner_user_id });
      if (error) throw error;
      for (const f of data.factors || []) { const r = await supabase.auth.admin.mfa.deleteFactor({ id: f.id, userId: org.owner_user_id }); if (r.error) throw r.error; }
      await log('reset_2fa', 'organization', org.id, { removed: (data.factors || []).length, reason: str(body.reason, 300) });
      return ok(res, { removed: (data.factors || []).length });
    }
    if (POST && action === 'stripe-status') {
      const org = await find('organizations', body.org_id);
      if (!org || !org.stripe_account_id) return err(res, 404, 'not_found', 'No Stripe account yet.');
      const r = await syncAccount(supabase, org);
      const now = { stripe_charges_enabled: r.org.stripe_charges_enabled, stripe_payouts_enabled: r.org.stripe_payouts_enabled, needs: r.needs.length, blocked: r.blocked };
      await log('stripe_status', 'organization', org.id, now);
      return ok(res, now);
    }
    if (POST && action === 'payout-hold') {
      const org = await find('organizations', body.org_id);
      if (!org || !org.stripe_account_id) return err(res, 404, 'not_found', 'No Stripe account yet.');
      if (!str(body.reason, 300)) return err(res, 400, 'reason', 'Write down why.');
      await holdPayouts(org, !!body.hold);
      const { error } = await supabase.from('organizations').update({ payouts_on_hold: !!body.hold }).eq('id', org.id);
      if (error) throw error;
      await log(body.hold ? 'hold_payouts' : 'resume_payouts', 'organization', org.id, { reason: str(body.reason, 300) });
      return ok(res, { on_hold: !!body.hold });
    }

    // ---------- events ----------
    if (GET && action === 'events') return ok(res, { events: many(await supabase.from('events').select('id, title, slug, category, event_date, risk_tier, status, organizations (name)').order('created_at', { ascending: false }).limit(300)) });
    if (POST && action === 'toggle-event') {
      if (!['live', 'paused', 'hidden'].includes(body.status)) return err(res, 400, 'bad_status', 'Unknown status.');
      const ev = await find('events', body.event_id, 'id, status');
      if (!ev || ev.status === 'cancelled') return err(res, 404, 'not_found', 'This event cannot be changed.');
      await supabase.from('events').update({ status: body.status, ...(body.status === 'live' ? { reviewed_at: new Date().toISOString() } : {}) }).eq('id', ev.id);
      await log('toggle_event', 'event', ev.id, { from: ev.status, to: body.status });
      return ok(res, { status: body.status });
    }

    // ---------- ENTRA's own earnings ----------
    if (GET && action === 'fees') {
      const from = new Date(req.query.from || Date.now() - 30 * 86400e3), to = new Date(req.query.to || Date.now());
      if (Number.isNaN(+from) || Number.isNaN(+to) || from >= to) return err(res, 400, 'bad_dates', 'Choose a valid date range.');
      const { data, error } = await supabase.rpc('admin_fees', { p_from: from.toISOString(), p_to: to.toISOString() });
      if (error) throw error;
      return ok(res, { rows: data });
    }

    // ---------- plans and prices ----------
    if (GET && action === 'plans') {
      const card = one(await supabase.from('system_state').select('value').eq('key', 'card_rate'));
      return ok(res, { plans: many(await supabase.from('plans').select('*').order('monthly_price_cents')), features: FEATURES, card: card ? card.value : { bps: 300, fixed: 100 } });
    }
    if (POST && action === 'save-plan') {
      const old = ['free', 'premium', 'enterprise'].includes(body.id) ? one(await supabase.from('plans').select('*').eq('id', body.id)) : null;
      if (!old) return err(res, 404, 'not_found', 'Plan not found.');
      const row = { fee_bps: int(body.fee_bps, 0, 5000), fee_fixed_cents: int(body.fee_fixed_cents, 0, 5000), ticket_limit: body.ticket_limit === '' || body.ticket_limit == null ? null : int(body.ticket_limit, 1, 100000000),
        features: Object.fromEntries(FEATURES.map((f) => [f, !!(body.features || {})[f]])) };
      if (row.fee_bps === null || row.fee_fixed_cents === null || (body.ticket_limit && row.ticket_limit === null)) return err(res, 400, 'bad_numbers', 'Check the fee and the ticket limit.');
      if (body.id === 'premium') {
        row.monthly_price_cents = int(body.monthly_price_cents, 200, 10000000); row.yearly_price_cents = int(body.yearly_price_cents, 200, 100000000);
        if (row.monthly_price_cents === null || row.yearly_price_cents === null) return err(res, 400, 'bad_price', 'Premium needs a monthly and a yearly price of at least RM 2.');
      }
      const saved = one(await supabase.from('plans').update(row).eq('id', old.id).select('*'));
      await log('save_plan', 'plan', null, { plan: old.id, ...Object.fromEntries(Object.keys(row).filter((k) => JSON.stringify(row[k]) !== JSON.stringify(old[k])).map((k) => [k, row[k]])) });
      return ok(res, { plan: saved });
    }
    if (POST && action === 'save-card-rate') {
      const value = { bps: int(body.bps, 0, 1000), fixed: int(body.fixed, 0, 1000) };
      if (value.bps === null || value.fixed === null) return err(res, 400, 'bad_numbers', 'Check the card fee.');
      const { error } = await supabase.from('system_state').upsert({ key: 'card_rate', value, updated_at: new Date().toISOString() });
      if (error) throw error;
      await log('save_card_rate', 'setting', null, value);
      return ok(res, value);
    }

    // ---------- leads, support, calls ----------
    if (GET && action === 'inquiries') {
      let q = supabase.from('inquiries').select('*, call_logs (id, outcome, notes, called_by, created_at)').order('created_at', { ascending: false }).limit(300);
      if (req.query.group === 'support') q = q.eq('inquiry_type', 'support'); else if (req.query.group === 'leads') q = q.neq('inquiry_type', 'support');
      if (req.query.status && req.query.status !== 'all') q = q.eq('status', String(req.query.status));
      return ok(res, { inquiries: many(await q) });
    }
    if (POST && action === 'update-inquiry') {
      const patch = {};
      if (body.status !== undefined) { if (!['new', 'contacted', 'qualified', 'won', 'lost', 'closed'].includes(body.status)) return err(res, 400, 'bad_status', 'Unknown status.'); patch.status = body.status; }
      if (body.notes !== undefined) patch.notes = str(body.notes, 4000);
      if (!(await find('inquiries', body.id, 'id'))) return err(res, 404, 'not_found', 'Message not found.');
      await supabase.from('inquiries').update(patch).eq('id', body.id);
      await log('update_inquiry', 'inquiry', body.id, patch);
      return ok(res, patch);
    }
    if (POST && action === 'log-call') {
      if (!(await find('inquiries', body.inquiry_id, 'id'))) return err(res, 404, 'not_found', 'Lead not found.');
      const { error } = await supabase.from('call_logs').insert({ inquiry_id: body.inquiry_id, outcome: body.outcome, notes: str(body.notes, 2000), called_by: me });
      if (error) return err(res, 400, 'bad_outcome', 'Choose how the call went.');
      await supabase.from('inquiries').update({ status: 'contacted' }).eq('id', body.inquiry_id).eq('status', 'new');
      await log('log_call', 'inquiry', body.inquiry_id, { outcome: body.outcome });
      return ok(res, { saved: true });
    }
    if (POST && action === 'send-email') {
      const to = String(body.to || '').trim().toLowerCase(), subject = (str(body.subject, 200) || '').replace(/[\r\n]/g, ' '), message = str(body.message, 20000);
      if (!EMAIL_RE.test(to) || !subject || !message) return err(res, 400, 'bad_request', 'Fill in the address, subject and message.');
      if (!(await sendEmail(supabase, { kind: 'reply', from: 'support', to, ref_id: UUID_RE.test(body.inquiry_id || '') ? body.inquiry_id : null, build: () => ({ subject, html: T.plainEmail({ message }) }) }))) return err(res, 502, 'email_failed', 'Resend refused the email. See the Emails tab.');
      if (UUID_RE.test(body.inquiry_id || '')) await supabase.from('inquiries').update({ status: 'contacted' }).eq('id', body.inquiry_id).eq('status', 'new');
      await log('send_email', 'email', to, { subject });
      return ok(res, { sent: true });
    }

    // ---------- contracts ----------
    if (GET && action === 'contracts') return ok(res, { contracts: many(await supabase.from('contracts').select('*, organizations (name)').order('created_at', { ascending: false }).limit(200)) });
    if (POST && action === 'save-contract') {
      const org = await find('organizations', body.org_id, 'id');
      if (!org) return err(res, 400, 'no_org', 'Choose the merchant this contract is for.');
      const model = ['flat', 'volume', 'cost_plus'].includes(body.pricing_model) ? body.pricing_model : 'flat';
      const bands = (Array.isArray(body.volume_tiers) ? body.volume_tiers : []).slice(0, 10).map((t) => ({ min: int(t.min, 0, 1e9), fee_bps: int(t.fee_bps, 0, 5000), fee_fixed_cents: int(t.fee_fixed_cents, 0, 5000) }));
      if (model === 'volume' && (!bands.some((b) => b.min === 0) || bands.some((b) => b.min === null || b.fee_bps === null || b.fee_fixed_cents === null))) return err(res, 400, 'bad_bands', 'Fill in every volume band and start the first one at 0 tickets.');
      const date = (v) => { const d = v ? new Date(v) : null; return d && !Number.isNaN(+d) ? d.toISOString() : null; };
      const row = { org_id: org.id, title: str(body.title, 160) || 'Enterprise contract', pricing_model: model, fee_bps: int(body.fee_bps, 0, 5000) || 0, fee_fixed_cents: int(body.fee_fixed_cents, 0, 5000) || 0, card_bps: int(body.card_bps, 0, 1000) || 0, card_fixed_cents: int(body.card_fixed_cents, 0, 1000) || 0, volume_tiers: bands, ends_at: date(body.ends_at), notes: str(body.notes, 4000), created_by: me };
      const c = one(await supabase.from('contracts').insert(row).select('*'));
      await log('create_contract', 'contract', c.id, { org_id: org.id, model });
      return ok(res, { contract: c });
    }
    if (POST && action === 'contract-status') {
      const c = await find('contracts', body.id);
      if (!c || !['active', 'ended'].includes(body.status)) return err(res, 404, 'not_found', 'Contract not found.');
      if (body.status === 'active') {
        await supabase.from('contracts').update({ status: 'ended' }).eq('org_id', c.org_id).eq('status', 'active').neq('id', c.id);
        const org = await find('organizations', c.org_id);
        if (org) await stopSubscription(org); // a contract replaces Premium, so they are not charged for both
        await supabase.from('organizations').update({ plan_id: 'enterprise', plan_chosen_at: new Date().toISOString(), ...(org && org.stripe_subscription_id ? { plan_status: 'ending' } : {}) }).eq('id', c.org_id);
      }
      const { error } = await supabase.from('contracts').update({ status: body.status }).eq('id', c.id);
      if (error) throw error;
      await log('contract_status', 'contract', c.id, { status: body.status });
      return ok(res, { status: body.status });
    }

    // ---------- email health, audit ----------
    if (GET && action === 'emails') return ok(res, { emails: many(await supabase.from('email_outbox').select('id, kind, recipient, status, attempts, last_error, created_at').order('created_at', { ascending: false }).limit(200)) });
    if (POST && action === 'retry-emails') { const r = await retryEmails(supabase, { force: true }); await log('retry_emails', 'email', null, r); return ok(res, r); }
    if (GET && action === 'logs') return ok(res, { logs: many(await supabase.from('admin_logs').select('*').order('created_at', { ascending: false }).limit(200)) });

    // ---------- is everything connected? ----------
    if (POST && action === 'install-webhooks') { const r = await install(supabase); await log('connect_stripe_messages', 'setting', null, { ...r, mode: stripeMode() }); return ok(res, r); }
    if (GET && action === 'setup') {
      const E = process.env, has = (k) => !!(E[k] || '').trim(), checks = [];
      const add = (name, state, detail) => checks.push({ name, state, detail });
      let address = /^https:\/\//.test(APP_URL) ? ['ok', `APP_URL is ${APP_URL}`] : ['fix', `APP_URL is ${APP_URL}. It has to start with https.`];
      if (address[0] === 'ok') {
        // Stripe does not follow a redirect, so its messages would be lost.
        const r = await fetch(`${APP_URL}/api/config`, { redirect: 'manual', signal: AbortSignal.timeout(4000) }).catch(() => null);
        if (r && r.status >= 300 && r.status < 400) address = ['fix', `${APP_URL} sends visitors on to ${r.headers.get('location')}. In Vercel > Settings > Domains, make ${new URL(APP_URL).host} the main address.`];
      }
      add('Website address', ...address);
      const live = stripeMode() === 'live';
      if (stripeMode() === 'off') add('Stripe', 'fix', 'Add STRIPE_SECRET_KEY in Vercel. Start with the test key from your sandbox.');
      else {
        try { const a = await stripeClient().accounts.retrieve(); add('Stripe', live ? 'ok' : 'test', live ? `Live mode, charges ${a.charges_enabled ? 'on' : 'off'}` : 'Test mode. No real money moves.'); }
        catch (e) { add('Stripe', 'fix', e.message); }
      }
      const state = Object.fromEntries(many(await supabase.from('system_state').select('*')).map((r) => [r.key, r]));
      const ready = stripeMode() === 'off' ? {} : await hookState(supabase);
      const hook = (name, side, row, how) => add(name, !ready[side] ? 'fix' : row ? 'ok' : 'wait', !ready[side] ? 'Press Connect Stripe messages.' : row ? `Last one: ${row.value.type} at ${new Date(row.updated_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}` : `None received yet. ${how}`);
      hook('Ticket payment messages', 'connect', state.stripe_connect_webhook, 'Make a test purchase.');
      hook('Subscription messages', 'account', state.stripe_webhook, 'Move a test merchant to Premium.');
      if (!has('RESEND_API_KEY')) add('Email', 'fix', 'Add RESEND_API_KEY in Vercel.');
      else {
        try {
          const r = await resendClient().domains.list();
          const list = (r.data && (r.data.data || r.data)) || [];
          const d = Array.isArray(list) ? list.find((x) => x.name === new URL(APP_URL).hostname.replace(/^www\./, '')) : null;
          if (r.error) add('Email', 'wait', `Key is set. Resend would not list domains (${r.error.message}), which is normal for a sending-only key.`);
          else add('Email', d && d.status === 'verified' ? 'ok' : 'fix', d ? `Resend domain is ${d.status}` : 'Your domain is not in Resend yet.');
        } catch (e) { add('Email', 'fix', e.message); }
      }
      add('Daily clean-up', !has('CRON_SECRET') ? 'fix' : state.cron ? 'ok' : 'wait', !has('CRON_SECRET') ? 'Add CRON_SECRET in Vercel.' : state.cron ? `Last run ${new Date(state.cron.updated_at).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' })}` : 'Runs once a day. It has not run yet.');
      return ok(res, { checks, mode: stripeMode(), hooks: !!(ready.connect && ready.account) });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    return failure(res, 'admin', action, e);
  }
};
