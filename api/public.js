// ============================================================
// ENTRA: api/public.js  (no sign-in needed)
//   GET  events           what is on sale
//   GET  event-detail     one event page, with the seats that are taken
//   GET  share            /e/<event>: the short link, with a picture for WhatsApp
//   POST submit-inquiry   sales, support, partnership, other, waitlist
//   POST resend-tickets   email someone the links to their tickets
//   GET  plans            prices, for the pricing page and sign-up
//   GET  terms            has this signed-in person accepted the terms?
//   POST accept-terms     they tick the box
//   GET  health           which settings are still missing
// ============================================================
const { APP_URL, EMAIL_RE, UUID_RE, ok, okShared, err, allowCors, supabaseAdmin, readJson, getClientIp, getSession, rateLimit, one, many, supabaseSecret, failure, TERMS_VERSION } = require('../lib/server');
const { CATEGORIES, availabilityFor, publicEvent, eventCard, takenSeats, feeRate } = require('../lib/events');
const { featuresOf } = require('../lib/merchant-auth');
const { record, hasAccepted, kindOf } = require('../lib/consent');
const { sendEmail, SUPPORT_TO, SALES_TO, T } = require('../lib/email');

// Chat apps read the title, picture and text from here. People go straight on to
// the event page. Live events also get Event JSON-LD for search and AI crawlers.
function sharePage(res, slug, ev) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`),
    to = `/event?slug=${encodeURIComponent(slug)}`,
    shareUrl = `${APP_URL}/e/${encodeURIComponent(slug)}`;
  const card = ev && eventCard(ev),
    title = ev ? ev.title : 'Events on ENTRA',
    date = ev && new Date(ev.event_date).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }),
    place = ev ? [ev.venue, ev.city].filter(Boolean).join(', ') : '',
    priceText = card && !card.sold_out && Number.isFinite(card.min_price_cents) ? `Tickets from RM ${(card.min_price_cents / 100).toFixed(2)}` : card && card.sold_out ? 'Sold out' : '',
    text = ev ? [date, place, priceText].filter(Boolean).join('. ') : 'Find your next night out.',
    image = (ev && ev.banner_url) || `${APP_URL}/assets/og.png`;

  const meta = [
    ['og:type', 'website'],
    ['og:site_name', 'ENTRA'],
    ['og:title', title],
    ['og:description', text],
    ['og:url', shareUrl],
    ['og:image', image],
    ['og:image:alt', title],
    ['twitter:card', 'summary_large_image'],
    ['twitter:title', title],
    ['twitter:description', text],
    ['twitter:image', image],
  ].map(([k, v]) => `<meta property="${k}" content="${esc(v)}"/>`).join('');

  let jsonLd = '';
  if (ev) {
    const eventData = {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: ev.title,
      startDate: ev.event_date,
      url: shareUrl,
      description: text,
      image: [image],
      eventStatus: 'https://schema.org/EventScheduled',
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      location: {
        '@type': 'Place',
        name: ev.venue || 'Venue to be announced',
        address: {
          '@type': 'PostalAddress',
          addressLocality: ev.city || 'Malaysia',
          addressCountry: 'MY',
        },
      },
    };
    if (ev.end_date) eventData.endDate = ev.end_date;
    if (card && Number.isFinite(card.min_price_cents)) {
      eventData.offers = {
        '@type': 'Offer',
        price: (card.min_price_cents / 100).toFixed(2),
        priceCurrency: 'MYR',
        availability: card.sold_out ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
        url: shareUrl,
      };
    }
    const safeJson = JSON.stringify(eventData).replace(/</g, '\\u003c');
    jsonLd = `<script type="application/ld+json">${safeJson}</script>`;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=600');
  return res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${esc(title)}</title><meta name="description" content="${esc(text)}"/><meta name="robots" content="${ev ? 'index, follow' : 'noindex, follow'}"/><link rel="canonical" href="${esc(shareUrl)}"/>${meta}${jsonLd}<meta http-equiv="refresh" content="0;url=${esc(to)}"/></head><body style="margin:0;background:#07040F;color:#fff;font-family:sans-serif"><p style="padding:24px"><a style="color:#E8FF5A" href="${esc(to)}">${esc(title)}</a></p></body></html>`);
}

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const action = req.query.action;
  try {
    if (req.method === 'GET' && action === 'health') {
      const need = { SUPABASE_URL: 1, SUPABASE_SECRET_KEY: supabaseSecret(), SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY, STRIPE_SECRET_KEY: 1, RESEND_API_KEY: 1, ADMIN_EMAILS: 1, APP_URL: 1, CRON_SECRET: 1 };
      const missing = Object.entries(need).filter(([k, v]) => !(v === 1 ? process.env[k] : v)).map(([k]) => k);
      let database = 'not connected';
      try { const r = await supabaseAdmin().from('system_state').select('key').limit(1); database = r.error ? 'connected, but the SQL has not been run yet' : 'ready'; } catch { /* key missing */ }
      return ok(res, { ready: !missing.length && database === 'ready', missing, database });
    }
    const supabase = supabaseAdmin();

    if (req.method === 'GET' && action === 'plans') {
      const [plans, card] = await Promise.all([supabase.from('plans').select('*').then(many), supabase.from('system_state').select('value').eq('key', 'card_rate').then(one)]);
      return okShared(res, { plans, card: card ? card.value : { bps: 300, fixed: 100 } }, 30);
    }

    if (action === 'terms' || action === 'accept-terms') {
      const s = await getSession(req, supabase);
      if (!s) return err(res, 401, 'unauthorized', 'Please sign in.');
      const body = req.method === 'POST' ? await readJson(req) : {}, kind = await kindOf(supabase, s.user, body.portal || req.query.portal);
      if (req.method === 'POST') {
        if (body.accept !== true) return err(res, 400, 'not_accepted', 'Tick the box to accept the terms.');
        // Only what the person was shown is ever recorded.
        if (kind === 'merchant' && body.kind !== 'merchant') return err(res, 409, 'more_terms', 'Selling tickets also needs the ENTRA Merchant Sales Agreement.');
        await record(supabase, req, s.user, kind);
        return ok(res, { accepted: true, version: TERMS_VERSION });
      }
      return ok(res, { accepted: await hasAccepted(supabase, req, s.user, kind), version: TERMS_VERSION, kind });
    }

    if (req.method === 'GET' && action === 'events') {
      let q = supabase.from('events').select('*, organizations!inner (approval_status, is_suspended)').eq('status', 'live')
        .eq('organizations.approval_status', 'approved').eq('organizations.is_suspended', false)
        .gte('event_date', new Date(Date.now() - 12 * 3600e3).toISOString()).order('event_date').limit(100);
      if (CATEGORIES.includes(req.query.category)) q = q.eq('category', req.query.category);
      return okShared(res, { events: many(await q).map(eventCard), categories: CATEGORIES }, 15);
    }

    if (req.method === 'GET' && action === 'share') {
      const slug = String(req.query.slug || '').slice(0, 120), ev = one(await supabase.from('events').select('*, organizations (approval_status, is_suspended)').eq('slug', slug).eq('status', 'live'));
      return sharePage(res, slug, ev && ev.organizations.approval_status === 'approved' && !ev.organizations.is_suspended ? ev : null);
    }

    if (req.method === 'GET' && action === 'event-detail') {
      const slug = String(req.query.slug || ''), id = String(req.query.id || '');
      if (!slug && !UUID_RE.test(id)) return err(res, 404, 'not_found', 'Event not found.');
      const find = () => supabase.from('events').select('*, organizations (*, plans (*))').eq(slug ? 'slug' : 'id', slug || id).eq('status', 'live');
      let ev = one(await find());
      if (!ev || ev.organizations.approval_status !== 'approved' || ev.organizations.is_suspended) return err(res, 404, 'not_found', 'This event is not on sale.');
      const { data: swept } = await supabase.rpc('expire_stale_holds', { p_event_id: ev.id });
      if (swept) ev = one(await find()) || ev;
      const [rate, taken] = await Promise.all([feeRate(supabase, ev.org_id), takenSeats(supabase, ev)]);
      return okShared(res, { event: publicEvent(ev, rate, featuresOf(ev.organizations)), availability: availabilityFor(ev), taken }, 3);
    }

    if (req.method === 'POST' && action === 'submit-inquiry') {
      const b = await readJson(req);
      if (b.honeypot) return ok(res, { received: true });
      if (!(await rateLimit(supabase, `inquiry:${getClientIp(req)}`, 6, 3600))) return err(res, 429, 'slow_down', 'You have sent several messages. Please wait an hour or email support@entra.sbs.');
      const s = (v, n) => String(v || '').trim().slice(0, n) || null;
      const type = ['sales', 'support', 'partnership', 'waitlist'].includes(b.inquiry_type) ? b.inquiry_type : 'other';
      const email = String(b.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
      if (!s(b.full_name, 120)) return err(res, 400, 'bad_name', 'Enter your name.');
      const row = { inquiry_type: type, email, full_name: s(b.full_name, 120), phone: s(b.phone, 30), country: s(b.country, 60), topic: s(b.topic, 80), company_name: s(b.company_name, 160), industry: s(b.industry, 120), estimated_monthly_tickets: s(b.estimated_monthly_tickets, 60), message: s(b.message, 4000) };
      const saved = one(await supabase.from('inquiries').insert(row).select('id'));
      await sendEmail(supabase, { kind: 'inquiry_alert', from: 'support', to: type === 'support' ? SUPPORT_TO() : SALES_TO(), ref_id: saved.id,
        build: () => ({ subject: `[${type}] ${row.full_name}${row.company_name ? ', ' + row.company_name : ''}`.replace(/[\r\n]/g, ' '), html: T.inquiryAlertEmail({ inquiry: row }), reply_to: email }) });
      await sendEmail(supabase, { kind: 'inquiry_received', from: 'support', to: email, ref_id: saved.id,
        // Only a plain name is repeated back, so this form cannot be used to send links to strangers.
        build: () => ({ subject: 'We received your message', html: T.inquiryReceivedEmail({ name: /^[\p{L}' -]{1,40}$/u.test(row.full_name) ? row.full_name : '', type }) }) });
      return ok(res, { received: true });
    }

    if (req.method === 'POST' && action === 'resend-tickets') {
      const email = String((await readJson(req)).email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Enter a valid email address.');
      const allowed = (await rateLimit(supabase, `resend-ip:${getClientIp(req)}`, 10, 3600)) && (await rateLimit(supabase, `resend:${email}`, 3, 3600));
      if (allowed) {
        const orders = many(await supabase.from('orders').select('id, access_token, events!inner (title, event_date)').eq('buyer_email', email).eq('status', 'paid')
          .gte('events.event_date', new Date(Date.now() - 86400e3).toISOString()).order('created_at', { ascending: false }).limit(20));
        if (orders.length) await sendEmail(supabase, { kind: 'my_tickets', from: 'ticket', to: email, build: () => ({ subject: 'Your ENTRA tickets', html: T.myTicketsEmail({ orders, appUrl: APP_URL }) }) });
      }
      // Same answer either way, so nobody can test who bought tickets.
      return ok(res, { sent: true });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    return failure(res, 'public', action, e);
  }
};
