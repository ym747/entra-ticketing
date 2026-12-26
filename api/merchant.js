// ============================================================
// ENTRA — api/merchant.js
// Merchant workspace endpoints (all require a bearer session):
//   GET  ?action=me                       org + events bootstrap
//   POST ?action=create-event             validated event + tiers
//   POST ?action=update-event             edit / publish / pause
//   POST ?action=upload-seatmap           banner/seatmap -> Storage
//   POST ?action=create-connect-link      Stripe Connect (Express)
//   POST ?action=create-identity-session  Stripe Identity (document)
// ============================================================
const crypto = require('crypto');
const {
  supabaseAdmin, stripeClient, ok, err, allowCors, readJson,
  APP_URL,
} = require('../lib/server');
const { requireMerchant, getOrgForUser } = require('../lib/merchant-auth');

const CATEGORIES = [
  'Concerts & Festivals',
  'Combat Sports & Athletics',
  'Conferences & Expos',
  'Nightlife & Clubs',
  'Theatre & Performing Arts',
  'Workshops & Creator Events',
];

const skuId = (prefix) => prefix + crypto.randomBytes(5).toString('hex');

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'event';
}

// Validate + normalize the client payload into DB-ready jsonb.
// Returns { error } or { tiers, combos, settings }.
function normalizeEventPayload(body, existingEvent, supabaseHoldCounts) {
  const title = String(body.title || '').trim();
  if (title.length < 3 || title.length > 120) return { error: 'Title must be 3-120 characters.' };

  const tiersIn = Array.isArray(body.tiers) ? body.tiers : [];
  if (!tiersIn.length || tiersIn.length > 12) return { error: 'Define between 1 and 12 ticket tiers.' };

  const tiers = [];
  for (const t of tiersIn) {
    const name = String(t.name || '').trim();
    const price = Math.round(Number(t.price_cents));
    const capacity = Math.round(Number(t.capacity));
    const maxPerOrder = t.max_per_order ? Math.round(Number(t.max_per_order)) : null;
    if (!name || name.length > 60) return { error: 'Every tier needs a name (max 60 characters).' };
    if (!Number.isInteger(price) || price < 100) return { error: `Tier "${name}": minimum price is RM 1.00.` };
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100000) return { error: `Tier "${name}": capacity must be 1-100,000.` };
    if (maxPerOrder !== null && (maxPerOrder < 1 || maxPerOrder > 10)) return { error: `Tier "${name}": max per order must be 1-10.` };
    tiers.push({
      id: String(t.id || '').startsWith('t_') && existingEvent ? t.id : skuId('t_'),
      name, price_cents: price, capacity,
      sold_count: 0, held_count: 0, max_per_order: maxPerOrder,
    });
  }

  const combosIn = Array.isArray(body.combos) ? body.combos : [];
  const combos = [];
  // Combo items may reference tiers by final id OR by "idx:N" position
  // (used by the builder for not-yet-saved tiers). Resolve both.
  const resolveRef = (ref) => {
    if (tiers.some((t) => t.id === ref)) return ref;
    const m = /^idx:(\d+)$/.exec(String(ref || ''));
    if (m && tiers[Number(m[1])]) return tiers[Number(m[1])].id;
    return null;
  };
  for (const c of combosIn) {
    const name = String(c.name || '').trim();
    const price = Math.round(Number(c.price_cents));
    const capacity = Math.round(Number(c.capacity));
    if (!name || name.length > 60) return { error: 'Every combo needs a name.' };
    if (!Number.isInteger(price) || price < 100) return { error: `Combo "${name}": minimum price is RM 1.00.` };
    if (!Number.isInteger(capacity) || capacity < 1) return { error: `Combo "${name}": capacity must be at least 1.` };
    const items = [];
    for (const i of (Array.isArray(c.items) ? c.items : [])) {
      const ref = resolveRef(String((i && i.tier_id) || ''));
      const qty = Math.round(Number(i && i.qty));
      if (ref && Number.isInteger(qty) && qty >= 1) items.push({ tier_id: ref, qty });
    }
    if (!items.length) return { error: `Combo "${name}": include at least one valid tier.` };
    combos.push({
      id: String(c.id || '').startsWith('c_') && existingEvent ? c.id : skuId('c_'),
      name, description: String(c.description || '').slice(0, 300), price_cents: price,
      capacity, sold_count: 0, items,
    });
  }

  const clamp = (v, lo, hi, dflt) => {
    const n = Math.round(Number(v));
    return Number.isInteger(n) && n >= lo && n <= hi ? n : dflt;
  };
  const riskTier = [1, 2, 3].includes(Math.round(Number(body.risk_tier))) ? Math.round(Number(body.risk_tier)) : 1;
  if (riskTier === 3) return { error: 'Tier 3 (prohibited) events cannot be published on ENTRA. See the Supported Events & Risk Policy.' };

  return {
    tiers,
    combos,
    settings: {
      max_tickets_per_user: clamp(body.max_tickets_per_user, 1, 20, 6),
      max_tickets_per_order: clamp(body.max_tickets_per_order, 1, 20, 6),
      hold_minutes: clamp(body.hold_minutes, 1, 60, 10),
      risk_tier: riskTier,
    },
  };
}

module.exports = async (req, res) => {
  if (allowCors(req, res)) return;
  const supabase = supabaseAdmin();
  const action = req.query.action;

  try {
    // ---------------- me ----------------
    if (req.method === 'GET' && action === 'me') {
      const user = await (async () => {
        const { getUserFromRequest } = require('../lib/server');
        return getUserFromRequest(req, supabase);
      })();
      if (!user) return err(res, 401, 'unauthorized', 'Sign in required.');

      let org = await getOrgForUser(supabase, user.id);
      if (!org) {
        const name = (user.user_metadata && user.user_metadata.full_name) || user.email.split('@')[0];
        const { data: created } = await supabase
          .from('organizations')
          .insert({ owner_user_id: user.id, name: String(name).slice(0, 120) })
          .select('*').limit(1);
        org = created && created[0];
      }

      const { data: events } = await supabase
        .from('events').select('*').eq('org_id', org.id).order('created_at', { ascending: false });

      return ok(res, { user: { id: user.id, email: user.email }, org, events: events || [] });
    }

    // Everything below requires an org.
    const auth = await requireMerchant(req, res, supabase);
    if (!auth) return;
    const { user, org } = auth;

    // ---------------- create-event ----------------
    if (req.method === 'POST' && action === 'create-event') {
      const body = await readJson(req);
      const norm = normalizeEventPayload(body, null, null);
      if (norm.error) return err(res, 400, 'invalid_event', norm.error);

      // Slug with short random suffix, collision-checked.
      let slug = '';
      for (let i = 0; i < 5; i++) {
        const candidate = `${slugify(body.title)}-${crypto.randomBytes(2).toString('hex')}`;
        const { data: clash } = await supabase.from('events').select('id').eq('slug', candidate).limit(1);
        if (!clash || !clash.length) { slug = candidate; break; }
      }
      if (!slug) return err(res, 500, 'slug_failed', 'Could not allocate a URL slug. Try again.');

      const wanted = body.status === 'live' ? 'live' : 'draft';
      let status = 'draft';
      let notice = null;
      if (wanted === 'live') {
        if (org.approval_status === 'approved' && norm.settings.risk_tier === 1) status = 'live';
        else if (norm.settings.risk_tier === 2) { status = 'pending_review'; notice = 'This event category requires review before going live.'; }
        else notice = 'Your organization is still pending ENTRA approval — the event is saved as a draft.';
      }

      const row = {
        org_id: org.id,
        title: String(body.title).trim(),
        slug,
        organizer: String(body.organizer || org.name).slice(0, 120),
        category: CATEGORIES.includes(body.category) ? body.category : CATEGORIES[0],
        venue: String(body.venue || '').slice(0, 160) || null,
        city: String(body.city || '').slice(0, 80) || null,
        event_date: body.event_date || null,
        banner_url: String(body.banner_url || '').slice(0, 500) || null,
        description: String(body.description || '').slice(0, 4000) || null,
        seatmap_url: String(body.seatmap_url || '').slice(0, 500) || null,
        seatmap_zones: Array.isArray(body.seatmap_zones) ? body.seatmap_zones.slice(0, 40) : [],
        tiers: norm.tiers,
        combos: norm.combos,
        ...norm.settings,
        status,
      };

      const { data: created, error } = await supabase.from('events').insert(row).select('*').limit(1);
      if (error) throw error;
      return ok(res, { event: created[0], status_effective: status, notice });
    }

    // ---------------- update-event ----------------
    if (req.method === 'POST' && action === 'update-event') {
      const body = await readJson(req);
      const id = String(body.id || '');
      const { data: found } = await supabase.from('events').select('*').eq('id', id).limit(1);
      const event = found && found[0];
      if (!event || event.org_id !== org.id) return err(res, 404, 'not_found', 'Event not found.');

      const patch = {};
      let notice = null;

      if (body.tiers !== undefined || body.title !== undefined) {
        // Full content update — validate + preserve counters.
        const { data: holdRows } = await supabase
          .from('ticket_holds').select('tier_id, qty').eq('event_id', event.id).eq('status', 'active');
        const holdCounts = {};
        for (const h of holdRows || []) holdCounts[h.tier_id] = (holdCounts[h.tier_id] || 0) + h.qty;

        const norm = normalizeEventPayload({ ...event, ...body }, event, null);
        if (norm.error) return err(res, 400, 'invalid_event', norm.error);
        const prev = new Map((event.tiers || []).map((t) => [t.id, t]));
        for (const t of norm.tiers) {
          const old = prev.get(t.id);
          if (old) {
            t.sold_count = old.sold_count || 0;
            const held = holdCounts[t.id] || 0;
            if (t.capacity < t.sold_count + held) {
              return err(res, 400, 'invalid_event', `Tier "${t.name}": capacity cannot go below ${t.sold_count + held} (already sold or held).`);
            }
          }
        }
        const prevCombos = new Map((event.combos || []).map((c) => [c.id, c]));
        for (const c of norm.combos) if (prevCombos.has(c.id)) c.sold_count = prevCombos.get(c.id).sold_count || 0;

        Object.assign(patch, {
          title: String(body.title ?? event.title).trim().slice(0, 120),
          organizer: String(body.organizer ?? event.organizer ?? org.name).slice(0, 120),
          category: CATEGORIES.includes(body.category) ? body.category : event.category,
          venue: String(body.venue ?? event.venue ?? '').slice(0, 160) || null,
          city: String(body.city ?? event.city ?? '').slice(0, 80) || null,
          event_date: body.event_date ?? event.event_date,
          banner_url: String(body.banner_url ?? event.banner_url ?? '').slice(0, 500) || null,
          description: String(body.description ?? event.description ?? '').slice(0, 4000) || null,
          seatmap_url: String(body.seatmap_url ?? event.seatmap_url ?? '').slice(0, 500) || null,
          seatmap_zones: body.seatmap_zones !== undefined ? body.seatmap_zones.slice(0, 40) : event.seatmap_zones,
          tiers: norm.tiers,
          combos: norm.combos,
          ...norm.settings,
        });
      }

      // Status transitions (publish / pause / hide).
      if (body.status !== undefined) {
        const wanted = String(body.status);
        if (!['draft', 'pending_review', 'live', 'paused', 'hidden'].includes(wanted)) {
          return err(res, 400, 'bad_status', 'Unknown status.');
        }
        if (wanted === 'live') {
          if (org.approval_status !== 'approved') {
            return err(res, 403, 'not_approved', 'Your organization is still pending ENTRA approval.');
          }
          if ((patch.risk_tier ?? event.risk_tier) === 2) {
            patch.status = 'pending_review';
            notice = 'Submitted for review — an ENTRA admin will approve this event shortly.';
          } else {
            patch.status = 'live';
          }
        } else {
          patch.status = wanted;
        }
      }

      if (!Object.keys(patch).length) return err(res, 400, 'nothing_to_update', 'No changes provided.');

      const { data: updated, error } = await supabase.from('events').update(patch).eq('id', event.id).select('*').limit(1);
      if (error) throw error;
      return ok(res, { event: updated[0], notice });
    }

    // ---------------- upload-seatmap / banner ----------------
    if (req.method === 'POST' && action === 'upload-seatmap') {
      const body = await readJson(req);
      const kind = body.kind === 'banner' ? 'banner' : 'seatmap';
      const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data_url || ''));
      if (!m) return err(res, 400, 'bad_image', 'Upload a PNG, JPEG or WebP image.');
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 4 * 1024 * 1024) return err(res, 413, 'too_large', 'Image must be under 4 MB.');

      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      const path = `${kind}/${user.id}/${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('entra-media')
        .upload(path, buf, { contentType: `image/${m[1] === 'jpg' ? 'jpeg' : m[1]}`, upsert: false });
      if (upErr) throw upErr;

      const { data: pub } = supabase.storage.from('entra-media').getPublicUrl(path);
      return ok(res, { url: pub.publicUrl, kind });
    }

    // ---------------- Stripe Connect onboarding link ----------------
    if (req.method === 'POST' && action === 'create-connect-link') {
      const stripe = stripeClient();
      let accountId = org.stripe_account_id;
      try {
        if (!accountId) {
          const account = await stripe.accounts.create({
            type: 'express',
            email: user.email,
            country: 'MY',
            capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
            business_profile: { name: org.name, url: org.website || undefined },
            metadata: { org_id: org.id },
          });
          accountId = account.id;
          await supabase.from('organizations').update({ stripe_account_id: accountId }).eq('id', org.id);
        }
        const link = await stripe.accountLinks.create({
          account: accountId,
          refresh_url: `${APP_URL}/merchant/onboarding?stripe=refresh`,
          return_url: `${APP_URL}/merchant/onboarding?stripe=returned`,
          type: 'account_onboarding',
        });
        return ok(res, { url: link.url, account_id: accountId });
      } catch (e) {
        console.error('[entra] connect error:', e.message);
        return err(res, 502, 'stripe_error', 'Could not start payment onboarding. ' + e.message);
      }
    }

    // ---------------- Stripe Identity session ----------------
    if (req.method === 'POST' && action === 'create-identity-session') {
      const stripe = stripeClient();
      try {
        const session = await stripe.identity.verificationSessions.create({
          type: 'document',
          metadata: { org_id: org.id },
        });
        await supabase.from('organizations')
          .update({ stripe_identity_session_id: session.id, identity_status: 'processing' })
          .eq('id', org.id);
        return ok(res, { url: session.url, session_id: session.id });
      } catch (e) {
        console.error('[entra] identity error:', e.message);
        return err(res, 502, 'stripe_error', 'Identity verification is unavailable right now. Contact support so we can verify you manually.');
      }
    }

    return err(res, 404, 'unknown_action', 'Unknown action.');
  } catch (e) {
    console.error('[entra] merchant error:', e.message);
    return err(res, 500, 'server_error', 'Something went wrong. Please try again.');
  }
};
