// ============================================================
// ENTRA — api/public.js
// Public (anon) endpoints:
//   GET  ?action=events[&category=&q=]   live event directory
//   GET  ?action=event-detail&slug=|id=  full sales-page payload
//   POST ?action=submit-inquiry          sales/support/partnership/other
//   POST ?action=waitlist                landing-page waitlist
// ============================================================
const {
  supabaseAdmin, ok, err, allowCors, readJson, EMAIL_RE,
} = require('../lib/server');
const { inquiryAlertEmail, inquiryReceivedEmail } = require('../lib/email-templates');

const CATEGORIES = [
  'Concerts & Festivals',
  'Combat Sports & Athletics',
  'Conferences & Expos',
  'Nightlife & Clubs',
  'Theatre & Performing Arts',
  'Workshops & Creator Events',
];

function availabilityFor(event, holdMap) {
  const rows = [];
  for (const t of event.tiers || []) {
    const held = holdMap[`${event.id}:${t.id}`] || 0;
    rows.push({
      id: t.id, name: t.name, kind: 'tier',
      price_cents: t.price_cents ?? 0,
      capacity: t.capacity ?? 0,
      sold_count: t.sold_count ?? 0,
      max_per_order: t.max_per_order || null,
      available: Math.max(0, (t.capacity ?? 0) - (t.sold_count ?? 0) - held),
    });
  }
  for (const c of event.combos || []) {
    const held = holdMap[`${event.id}:${c.id}`] || 0;
    rows.push({
      id: c.id, name: c.name, kind: 'combo',
      description: c.description || '',
      price_cents: c.price_cents ?? 0,
      capacity: c.capacity ?? 0,
      sold_count: c.sold_count ?? 0,
      max_per_order: null,
      available: Math.max(0, (c.capacity ?? 0) - (c.sold_count ?? 0) - held),
    });
  }
  return rows;
}

async function activeHoldMap(supabase, eventIds) {
  if (!eventIds.length) return {};
  const { data } = await supabase
    .from('ticket_holds')
    .select('event_id, tier_id, qty')
    .eq('status', 'active')
    .in('event_id', eventIds);
  const map = {};
  for (const h of data || []) map[`${h.event_id}:${h.tier_id}`] = (map[`${h.event_id}:${h.tier_id}`] || 0) + h.qty;
  return map;
}

function eventCard(ev, avail) {
  const sellable = avail.filter((a) => a.kind === 'tier' && a.available > 0);
  const minPrice = sellable.length ? Math.min(...sellable.map((a) => a.price_cents)) : null;
  const totalAvailable = avail.reduce((s, a) => s + (a.kind === 'tier' ? a.available : 0), 0);
  return {
    id: ev.id, slug: ev.slug, title: ev.title, organizer: ev.organizer,
    category: ev.category, venue: ev.venue, city: ev.city,
    event_date: ev.event_date, banner_url: ev.banner_url,
    description: (ev.description || '').slice(0, 160),
    min_price_cents: minPrice,
    sold_out: totalAvailable === 0,
  };
}

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const supabase = supabaseAdmin();
  const action = req.query.action;

  try {
    // ---------------- events directory ----------------
    if (req.method === 'GET' && action === 'events') {
      await supabase.rpc('expire_stale_holds', { p_event_id: null });
      let query = supabase.from('events')
        .select('*')
        .eq('status', 'live')
        .order('event_date', { ascending: true })
        .limit(60);
      const category = req.query.category;
      if (category && CATEGORIES.includes(category)) query = query.eq('category', category);

      const { data: events } = await query;
      const list = events || [];
      const holdMap = await activeHoldMap(supabase, list.map((e) => e.id));
      const q = (req.query.q || '').toLowerCase().trim();
      const cards = list
        .map((ev) => eventCard(ev, availabilityFor(ev, holdMap)))
        .filter((c) => !q || `${c.title} ${c.organizer || ''} ${c.city || ''} ${c.venue || ''}`.toLowerCase().includes(q));
      return ok(res, { events: cards, categories: CATEGORIES });
    }

    // ---------------- single event sales page ----------------
    if (req.method === 'GET' && action === 'event-detail') {
      const key = req.query.slug ? 'slug' : req.query.id ? 'id' : null;
      if (!key) return err(res, 400, 'bad_request', 'Provide ?slug= or ?id=');
      const { data: ev } = await supabase
        .from('events').select('*').eq(key, req.query[key]).eq('status', 'live').limit(1);
      const event = ev && ev[0];
      if (!event) return err(res, 404, 'not_found', 'Event not found or not on sale.');

      await supabase.rpc('expire_stale_holds', { p_event_id: event.id });
      const holdMap = await activeHoldMap(supabase, [event.id]);
      const { data: org } = await supabase
        .from('organizations').select('name, approval_status, fee_bps').eq('id', event.org_id).limit(1);

      return ok(res, {
        event: {
          ...event,
          organizer_name: (org && org[0] && org[0].name) || event.organizer,
          fee_bps: (org && org[0] && org[0].fee_bps) || 500,
        },
        availability: availabilityFor(event, holdMap),
      });
    }

    // ---------------- inquiries + waitlist ----------------
    if (req.method === 'POST' && (action === 'submit-inquiry' || action === 'waitlist')) {
      const body = await readJson(req);
      if (body.honeypot) return ok(res, { received: true }); // silent spam trap

      const type = action === 'waitlist'
        ? 'waitlist'
        : ['sales', 'support', 'partnership', 'other'].includes(body.inquiry_type) ? body.inquiry_type : 'other';
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return err(res, 400, 'bad_email', 'Please provide a valid email address.');
      const name = String(body.full_name || '').trim().slice(0, 120);
      if (action === 'submit-inquiry' && !name) {
        return err(res, 400, 'bad_name', 'Please provide your full name.');
      }
      const message = String(body.message || '').trim().slice(0, 4000);

      const row = {
        inquiry_type: type,
        full_name: name || null,
        email,
        company_name: String(body.company_name || '').trim().slice(0, 160) || null,
        industry: String(body.industry || '').trim().slice(0, 120) || null,
        estimated_monthly_tickets: String(body.estimated_monthly_tickets || '').trim().slice(0, 60) || null,
        message: message || null,
      };
      const { data: inserted, error: insertErr } = await supabase
        .from('inquiries').insert(row).select('id').limit(1);
      if (insertErr) throw insertErr;

      // Instant alert to the platform inbox + confirmation to the sender.
      try {
        const { resendClient, APP_URL } = require('../lib/server');
        const { EMAIL_FROM } = process.env;
        const resend = resendClient();
        const alertTo = process.env.ADMIN_ALERT_EMAIL || 'yugendran1@entra.sbs';
        if (resend && EMAIL_FROM) {
          await resend.emails.send({
            from: EMAIL_FROM,
            to: alertTo,
            subject: `[ENTRA ${type}] ${name || email}`,
            html: inquiryAlertEmail({ inquiry: row }),
          });
          await resend.emails.send({
            from: EMAIL_FROM,
            to: email,
            subject: 'ENTRA — we received your message',
            html: inquiryReceivedEmail({ name, type }),
          });
        }
      } catch (e) {
        console.error('[entra] inquiry email failed:', e.message);
      }
      return ok(res, { id: inserted && inserted[0] && inserted[0].id, received: true });
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] public error:', e.message);
    return err(res, 500, 'server_error', 'Something went wrong. Please try again.');
  }
};
