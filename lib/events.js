// ============================================================
// ENTRA: lib/events.js
// What a buyer is allowed to see about an event. Used by the
// public page and by the merchant preview, so both always match.
// ============================================================
const { many } = require('./server');

const CATEGORIES = [
  'Concerts & Festivals', 'Combat Sports & Athletics', 'Conferences & Expos',
  'Nightlife & Clubs', 'Theatre & Performing Arts', 'Workshops & Creator Events',
];

const left = (sku) => Math.max(0, (sku.capacity || 0) - (sku.sold_count || 0) - (sku.held_count || 0));

function availabilityFor(event) {
  const hide = event.settings && event.settings.show_remaining === false;
  const tiers = event.tiers || [];
  const cap = event.max_tickets_per_order || 6;
  const row = (s, kind, available, extra) => ({
    id: s.id, name: s.name, kind, price_cents: s.price_cents || 0, max_per_order: s.max_per_order || null,
    // With "show remaining" off, buyers only learn whether they can buy.
    available: hide ? Math.min(available, cap) : available,
    capacity: hide ? null : s.capacity || 0,
    ...extra,
  });
  return [
    ...tiers.map((t) => row(t, 'tier', left(t), { admits: 1, seated: !!t.seated })),
    ...(event.combos || []).map((c) => {
      const items = c.items || [];
      const byTier = items.map((i) => {
        const t = tiers.find((x) => x.id === i.tier_id);
        return t ? Math.floor(left(t) / i.qty) : 0;
      });
      return row(c, 'combo', Math.min(left(c), ...byTier), {
        description: c.description || '',
        admits: items.reduce((n, i) => n + i.qty, 0),
        // How many numbered seats of each type the buyer picks for one combo.
        needs: Object.fromEntries(items.filter((i) => (tiers.find((x) => x.id === i.tier_id) || {}).seated).map((i) => [i.tier_id, i.qty])),
        includes: items.map((i) => `${i.qty} x ${(tiers.find((x) => x.id === i.tier_id) || {}).name || 'Ticket'}`),
      });
    }),
  ];
}

// Names an organizer may give the fee their buyers pay. All of them say what it is.
const FEE_LABELS = ['Booking fee', 'Service fee', 'Ticketing fee'];
const feeLabel = (s) => (s && FEE_LABELS.includes(s.fee_label) ? s.fee_label : FEE_LABELS[0]);

function publicEvent(ev, rate, features) {
  return {
    id: ev.id, slug: ev.slug, title: ev.title, organizer: ev.organizer, category: ev.category, venue: ev.venue, city: ev.city,
    event_date: ev.event_date, banner_url: ev.banner_url, description: ev.description, seatmap_url: ev.seatmap_url,
    seatmap_zones: ev.seatmap_zones || [], max_tickets_per_order: ev.max_tickets_per_order, max_tickets_per_user: ev.max_tickets_per_user,
    hold_minutes: ev.hold_minutes, status: ev.status, fee_rate: rate,
    fee_payer: (ev.settings && ev.settings.fee_payer) === 'organizer' ? 'organizer' : 'buyer', fee_label: feeLabel(ev.settings),
    promo_enabled: !!(features && features.promo_codes) && !(ev.settings && ev.settings.allow_promo === false),
  };
}

function eventCard(ev) {
  const open = availabilityFor(ev).filter((a) => a.available > 0);
  return {
    id: ev.id, slug: ev.slug, title: ev.title, organizer: ev.organizer, category: ev.category, venue: ev.venue, city: ev.city,
    event_date: ev.event_date, banner_url: ev.banner_url,
    min_price_cents: open.length ? Math.min(...open.map((a) => a.price_cents)) : null, sold_out: !open.length,
  };
}

async function feeRate(supabase, orgId) {
  const { data, error } = await supabase.rpc('org_fee_rate', { p_org_id: orgId });
  if (error) throw error;
  return data;
}

// Seats that cannot be chosen right now: { area: ["row-place", ...] }
async function takenSeats(supabase, ev) {
  if (!(ev.tiers || []).some((t) => t.seated)) return {};
  const { data, error } = await supabase.rpc('taken_seats', { p_event_id: ev.id });
  if (error) throw error;
  return data;
}

async function ticketsOf(supabase, orderId) {
  const rows = many(await supabase.from('tickets').select('id, tier_id, tier_name, sku_id, sku_name, seat_label, qr_hash, code, status, checked_in, used_at')
    .eq('order_id', orderId).order('created_at').order('id'));
  // Seats in their own order: 9 before 10.
  return rows.sort((a, b) => String(a.seat_label || '').localeCompare(String(b.seat_label || ''), 'en', { numeric: true }));
}

module.exports = { CATEGORIES, FEE_LABELS, feeLabel, availabilityFor, publicEvent, eventCard, feeRate, takenSeats, ticketsOf };
