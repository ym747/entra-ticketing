/* ============================================================
   ENTRA: create or edit an event. The preview beside the form is
   the real buyer page in a small window, not a drawing of it.
   ============================================================ */
(function () {
  'use strict';
  const { $, $$, html, put, on, api, qs, store, toast, busy, modal, ask, fmtRM, fmtNum, toInput, fromInput, plural, seats: SEATS } = ENTRA;
  let me = null, id = qs('id'), dirty = false, seq = 1, venues = [], server = null, taken = {};
  const S = { title: '', organizer: '', category: ENTRA.INDUSTRIES[0], date: '', city: '', venue: '', description: '', banner: '', tiers: [], combos: [], map: { url: '', zones: [] }, perOrder: 6, perUser: 6, hold: 10, risk: 1, remaining: true, promo: true, payer: 'buyer', feeName: 'Booking fee' };
  const key = () => 'n' + seq++;
  const tier = (o) => ({ key: key(), id: '', name: '', price: '', cap: '', max: '', used: 0, ...o });
  const cents = (v) => Math.round(parseFloat(String(v).replace(/[^\d.]/g, '')) * 100) || 0;
  const whole = (v) => parseInt(String(v).replace(/[^\d]/g, ''), 10) || 0;
  // Ticket types sold by seat. The map decides how many there are.
  const areasOf = (t) => S.map.zones.filter((z) => z.tier_id === t.key && SEATS.has(z));
  const isSeated = (t) => areasOf(t).length > 0;
  const capOf = (t) => (isSeated(t) ? areasOf(t).reduce((n, z) => n + SEATS.count(z), 0) : whole(t.cap));
  const usable = () => S.tiers.filter((t) => t.name.trim());

  function load(ev) {
    server = ev;
    Object.assign(S, { title: ev.title, organizer: ev.organizer || '', category: ev.category || ENTRA.INDUSTRIES[0], date: toInput(ev.event_date), city: ev.city || '', venue: ev.venue || '', description: ev.description || '', banner: ev.banner_url || '', perOrder: ev.max_tickets_per_order, perUser: ev.max_tickets_per_user, hold: ev.hold_minutes, risk: ev.risk_tier, remaining: ev.settings.show_remaining !== false, promo: ev.settings.allow_promo !== false, payer: ev.settings.fee_payer === 'organizer' ? 'organizer' : 'buyer', feeName: ev.settings.fee_label || 'Booking fee' });
    S.tiers = ev.tiers.map((t) => ({ key: t.id, id: t.id, name: t.name, price: (t.price_cents / 100).toFixed(2), cap: String(t.capacity), max: t.max_per_order ? String(t.max_per_order) : '', used: (t.sold_count || 0) + (t.held_count || 0), sold: t.sold_count || 0 }));
    S.combos = ev.combos.map((c) => ({ key: c.id, id: c.id, name: c.name, price: (c.price_cents / 100).toFixed(2), cap: String(c.capacity), description: c.description || '', items: c.items.map((i) => ({ tier: i.tier_id, qty: i.qty })), used: (c.sold_count || 0) + (c.held_count || 0) }));
    S.map = { url: ev.seatmap_url || '', zones: ev.seatmap_zones || [] };
  }

  // ---------- live preview ----------
  function previewData() {
    const T = usable().map((t) => ({ id: t.key, name: t.name, kind: 'tier', price_cents: cents(t.price), max_per_order: whole(t.max) || null, available: Math.max(0, capOf(t) - t.used), capacity: S.remaining ? capOf(t) : null, admits: 1, seated: isSeated(t) }));
    const C = S.combos.filter((c) => c.name.trim() && c.items.some((i) => i.tier)).map((c) => { const items = c.items.filter((i) => T.some((t) => t.id === i.tier)); return { id: c.key, name: c.name, kind: 'combo', price_cents: cents(c.price), max_per_order: null, capacity: S.remaining ? whole(c.cap) : null, description: c.description, admits: items.reduce((n, i) => n + i.qty, 0), needs: Object.fromEntries(items.filter((i) => T.find((t) => t.id === i.tier).seated).map((i) => [i.tier, i.qty])), includes: items.map((i) => `${i.qty} x ${T.find((t) => t.id === i.tier).name}`), available: Math.max(0, Math.min(whole(c.cap) - (c.used || 0), ...items.map((i) => Math.floor(T.find((t) => t.id === i.tier).available / i.qty)))) }; });
    return { event: { title: S.title || 'Your event title', slug: S.title || 'preview', organizer: S.organizer || me.org.name, venue: S.venue, city: S.city, event_date: fromInput(S.date), banner_url: S.banner, description: S.description, seatmap_url: S.map.url, seatmap_zones: S.map.zones, fee_rate: me.fee_rate, fee_payer: S.payer, fee_label: S.feeName, max_tickets_per_order: S.perOrder, hold_minutes: S.hold, promo_enabled: S.promo && !!me.features.promo_codes }, availability: [...T, ...C], taken };
  }
  let wait = 0;
  const frame = () => $('#pv-frame');
  const show = () => { clearTimeout(wait); wait = setTimeout(() => { const f = frame(); if (f && f.contentWindow) f.contentWindow.postMessage({ type: 'entra-preview', data: JSON.parse(JSON.stringify(previewData())) }, location.origin); }, 180); };
  addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.type === 'entra-preview-ready') show(); });
  function fit() { const box = $('#pv-box'), f = frame(); if (!box || !f) return; const w = $('#pv-dev [aria-pressed=true]').dataset.w, k = Math.min(1, box.clientWidth / w); Object.assign(f.style, { width: w + 'px', height: Math.round(box.clientHeight / k) + 'px', transform: `scale(${k})` }); }
  function touched() { dirty = true; show(); if (!id) { const { map, ...rest } = S; store.set('draft', { ...rest, map }); } }

  // ---------- the form ----------
  const field = (k, label, o) => html`<div class="${(o && o.span) || ''}"><label class="label" for="f-${k}">${label}</label><input class="input" id="f-${k}" data-s="${k}" value="${S[k]}" ${html([(o && o.attrs) || ''])}/>${o && o.hint && html`<p class="hint">${o.hint}</p>`}</div>`;
  const section = (t, sub, body, right) => html`<section class="card p-6 sm:p-7"><div class="flex flex-wrap items-start justify-between gap-3 mb-5"><div><h2 class="h3">${t}</h2>${sub && html`<p class="muted small mt-1 mb-0">${sub}</p>`}</div>${right}</div>${body}</section>`;
  function form() {
    put('#form', html`
      ${section('The basics', null, html`<div class="grid sm:grid-cols-2 gap-5">${field('title', 'Event title', { span: 'sm:col-span-2', attrs: 'maxlength="120"' })}${field('organizer', 'Organizer name on the page', { attrs: 'maxlength="120"' })}
        <div><label class="label" for="f-category">Kind of event</label><select class="select" id="f-category" data-s="category">${ENTRA.INDUSTRIES.map((i) => html`<option ${i === S.category ? html`selected` : ''}>${i}</option>`)}</select></div>
        ${field('date', 'Date and start time', { attrs: 'type="datetime-local"', hint: 'Malaysia time' })}${field('city', 'City', { attrs: 'maxlength="80"' })}${field('venue', 'Venue', { span: 'sm:col-span-2', attrs: 'maxlength="160"' })}
        <div class="sm:col-span-2"><label class="label" for="f-description">About the event</label><textarea class="input" id="f-description" data-s="description" rows="6" maxlength="4000">${S.description}</textarea></div></div>`)}
      ${section('Picture', 'Wide pictures look best. Without one, we draw a seating pattern for you.', html`<div id="banner"></div>`)}
      ${section('Tickets', 'ENTRA stops selling exactly at the number of seats you set.', html`<div class="grid gap-4" id="tiers"></div>`, html`<button type="button" class="btn btn-ghost btn-sm" id="add-tier">Add a ticket type</button>`)}
      ${section('Combos', 'One price for several tickets. They use seats from the ticket types above.', html`<div class="grid gap-4" id="combos"></div>`, html`<button type="button" class="btn btn-ghost btn-sm" id="add-combo">Add a combo</button>`)}
      ${section('Seat map', me.features.seats ? 'Draw each area and link it to a ticket. Number its seats, and buyers choose the exact one.' : 'Draw zones and link each one to a ticket. Buyers press a zone to choose it.', html`<div id="map"></div>`, html`<div class="flex flex-wrap gap-2">${venues.length > 0 && html`<label class="sr-only" for="use-venue">Use a saved venue</label><select class="select input-sm !w-auto" id="use-venue"><option value="">Use a saved venue</option>${venues.map((v) => html`<option value="${v.id}">${v.name}</option>`)}</select>`}<button type="button" class="btn btn-ghost btn-sm" id="save-venue">Save as a venue</button></div>`)}
      ${section('Fees', 'ENTRA and Stripe each take a fee when a ticket sells. Choose who pays them for this event.', html`<div id="fees"></div>`)}
      ${section('Rules', null, html`<div class="grid sm:grid-cols-3 gap-5">${field('perOrder', 'Tickets per order', { attrs: 'type="number" min="1" max="20"' })}${field('perUser', 'Tickets per customer', { attrs: 'type="number" min="1" max="20"' })}${field('hold', 'Minutes to press Pay', { attrs: 'type="number" min="3" max="30"' })}</div>
        <div class="grid gap-5 mt-7"><label class="flex items-center justify-between gap-5 cursor-pointer"><span>Show buyers how many tickets are left</span><span class="switch"><input type="checkbox" data-s="remaining" ${S.remaining ? html`checked` : ''}/><span></span></span></label>
        <label class="flex items-center justify-between gap-5 ${me.features.promo_codes ? 'cursor-pointer' : 'opacity-50'}"><span>Accept promo codes${!me.features.promo_codes && html` <span class="badge badge-lav">Premium</span>`}</span><span class="switch"><input type="checkbox" data-s="promo" ${S.promo && me.features.promo_codes ? html`checked` : ''} ${me.features.promo_codes ? '' : html`disabled`}/><span></span></span></label></div>
        <fieldset class="border-0 p-0 mt-8 mb-0 mx-0"><legend class="label">Does this event need a closer look?</legend><div class="grid sm:grid-cols-2 gap-3">${[[1, 'No', 'Concerts, talks, theatre, workshops and most other events.'], [2, 'Yes', 'Combat sports, very large crowds, age limits or licensed venues. We check it before it goes live.']].map(([v, a, b]) => html`<label class="check rounded-[12px] border border-white/20 p-4 has-[:checked]:border-volt"><input type="radio" name="risk" value="${v}" ${S.risk === v ? html`checked` : ''}/><span><b class="text-white">${a}</b><span class="muted small block">${b}</span></span></label>`)}</div></fieldset>`)}`);
    drawBanner(); drawTiers(); drawCombos(); drawFees(); capNotes();
    editor = ENTRA.seatmapEditor($('#map'), S.map, { tiers: () => S.tiers.filter((t) => t.name.trim()).map((t) => ({ id: t.key, name: t.name })), numbered: !!me.features.seats || S.map.zones.some(SEATS.has), sold: (z) => taken[z.id] || [], onChange: () => { capNotes(); touched(); } });
  }
  let editor;
  // The boxes are drawn once. feeNotes() fills in the numbers, so a field in use never loses its focus.
  function drawFees() {
    const opt = (k, name, text) => html`<label class="block rounded-[12px] border border-white/20 p-4 cursor-pointer has-[:checked]:border-volt has-[:checked]:bg-white/[.04]"><span class="check"><input type="radio" name="payer" value="${k}" ${S.payer === k ? html`checked` : ''}/><span><b class="text-white">${name}</b><span class="muted small block">${text}</span></span></span><span class="grid gap-1.5 mt-4 small" data-fee="${k}"></span></label>`;
    put('#fees', html`<div class="grid sm:grid-cols-2 gap-3">${opt('buyer', 'Buyers pay them', 'Added on top of your price, as one line.')}${opt('organizer', 'I pay them', 'Buyers pay exactly the price you set.')}</div><p class="hint" id="fee-for"></p>
      <div id="fee-name"><div class="mt-5 max-w-[320px]"><label class="label" for="f-feeName">What buyers see it called</label><select class="select" id="f-feeName" data-s="feeName">${['Booking fee', 'Service fee', 'Ticketing fee'].map((n) => html`<option ${n === S.feeName ? html`selected` : ''}>${n}</option>`)}</select></div><p class="hint">It always shows with the full total before anyone pays. Malaysian law asks for the full price, and a surprise fee is what makes buyers dispute a payment.</p></div>`);
    feeNotes();
  }
  // Uses the first priced ticket, so the organizer sees their own numbers.
  function feeNotes() {
    const t = S.tiers.find((x) => cents(x.price) >= 200), price = t ? cents(t.price) : 5500, line = (a, b, c) => html`<span class="flex justify-between gap-3 ${c || ''}"><span class="${c ? '' : 'muted'}">${a}</span><span class="num">${b}</span></span>`;
    for (const k of ['buyer', 'organizer']) { const m = ENTRA.moneyFor(me.fee_rate, price, 1, k); put(`[data-fee=${k}]`, html`${line('Buyer pays', fmtRM(m.total))}${line('Stripe, about', '-' + fmtRM(m.stripe))}${line('ENTRA', '-' + fmtRM(m.entra))}${line('You receive', fmtRM(m.receive), 'pt-2 border-t border-white/10 font-semibold text-white')}`); }
    $('#fee-for').textContent = `Worked out for one ${t && t.name.trim() ? `${t.name.trim()} ticket` : 'ticket'} at ${fmtRM(price)}. Foreign cards cost you 1% more.`;
    $('#fee-name').hidden = S.payer !== 'buyer';
  }
  const tierNote = (t) => { if (t.used) return `${plural(t.used, 'seat')} sold or being paid for`; if (cents(t.price) < 200) return ''; const m = ENTRA.moneyFor(me.fee_rate, cents(t.price), 1, S.payer); return `${isSeated(t) ? 'Seats are counted on your map. ' : ''}Buyer pays ${fmtRM(m.total)}. You receive ${fmtRM(m.receive)}.`; };
  // Seats are counted on the map, so the box beside the price only shows the number.
  function capNotes() { S.tiers.forEach((t, i) => { const el = $(`#tiers-${i}-cap`); if (!el) return; const on_ = isSeated(t); if (on_) el.value = capOf(t); else if (el.disabled) el.value = t.cap; el.disabled = on_; el.title = on_ ? 'Counted from the numbered seats on your map' : ''; const n = $(`[data-tnote="${i}"]`); if (n) n.textContent = tierNote(t); }); }
  const inside = (pick) => html`<option value="">Choose a ticket</option>${usable().map((t) => html`<option value="${t.key}" ${t.key === pick ? html`selected` : ''}>${t.name}</option>`)}`;
  function notes() {
    S.tiers.forEach((t, i) => { const el = $(`[data-tnote="${i}"]`); if (el) el.textContent = tierNote(t); });
    S.combos.forEach((c, i) => { const el = $(`[data-cnote="${i}"]`); if (el) el.textContent = worth(c); });
    $$('#combos [data-k=tier]').forEach((m) => put(m, inside(S.combos[m.dataset.c].items[m.dataset.item].tier)));
    feeNotes(); editor.names(); capNotes();
  }
  const drawBanner = () => put('#banner', html`<div class="flex flex-wrap items-center gap-5"><div class="w-[220px] rounded-[12px] overflow-hidden bg-midnight" style="aspect-ratio:21/9">${S.banner ? html`<img src="${S.banner}" alt="" style="width:100%;height:100%;object-fit:cover;display:block"/>` : ENTRA.poster(S.title || 'preview')}</div><div class="flex flex-wrap gap-2.5"><label class="btn btn-ghost btn-sm cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-volt">${S.banner ? 'Change picture' : 'Upload a picture'}<input type="file" id="banner-in" class="sr-only" accept="image/png,image/jpeg,image/webp"/></label>${S.banner && html`<button type="button" class="btn btn-ghost btn-sm" id="banner-off">Remove</button>`}</div></div>`);
  const small = (list, i, k, label, v, attrs, cls) => html`<div class="${cls || ''}"><label class="label" for="${list}-${i}-${k}">${label}</label><input class="input input-sm" id="${list}-${i}-${k}" data-list="${list}" data-i="${i}" data-k="${k}" value="${v}" ${html([attrs || ''])}/></div>`;
  function drawTiers() {
    put('#tiers', S.tiers.map((t, i) => html`<div class="rounded-[12px] bg-white/[.035] p-4 grid grid-cols-2 sm:grid-cols-[1.6fr_1fr_1fr_1fr] gap-3">${small('tiers', i, 'name', 'Name', t.name, 'maxlength="60" placeholder="General"', 'col-span-2 sm:col-span-1')}${small('tiers', i, 'price', 'Price RM', t.price, 'inputmode="decimal" placeholder="55.00"')}${small('tiers', i, 'cap', 'Seats', t.cap, 'inputmode="numeric" placeholder="300"')}${small('tiers', i, 'max', 'Most per order', t.max, 'inputmode="numeric" placeholder="No limit"')}
      <div class="col-span-full flex items-center justify-between gap-4"><span class="muted small" data-tnote="${i}">${tierNote(t)}</span>${S.tiers.length > 1 && !t.used && html`<button type="button" class="link small !text-[#FF8D97]" data-rm="tiers" data-i="${i}">Remove</button>`}</div></div>`));
  }
  function drawCombos() {
    put('#combos', S.combos.length ? S.combos.map((c, i) => html`<div class="rounded-[12px] bg-white/[.035] p-4 grid grid-cols-2 sm:grid-cols-[1.6fr_1fr_1fr] gap-3">${small('combos', i, 'name', 'Name', c.name, 'maxlength="60" placeholder="Group of four"', 'col-span-2 sm:col-span-1')}${small('combos', i, 'price', 'Price RM', c.price, 'inputmode="decimal"')}${small('combos', i, 'cap', 'How many to sell', c.cap, 'inputmode="numeric"')}
      <div class="col-span-full grid gap-2"><div class="label !mb-0">What is inside</div>${c.items.map((it, j) => html`<div class="flex gap-2"><input class="input input-sm !w-[72px]" type="number" min="1" max="20" value="${it.qty}" data-item="${j}" data-c="${i}" data-k="qty" aria-label="How many"/><select class="select input-sm flex-1" data-item="${j}" data-c="${i}" data-k="tier" aria-label="Ticket">${inside(it.tier)}</select>${c.items.length > 1 && html`<button type="button" class="btn btn-ghost btn-sm" data-rmitem="${j}" data-c="${i}" aria-label="Remove">&times;</button>`}</div>`)}<button type="button" class="link small w-max" data-additem="${i}">Add another ticket type</button></div>
      ${small('combos', i, 'description', 'Extra note, if any', c.description, 'maxlength="300"', 'col-span-full')}<div class="col-span-full flex justify-between gap-4"><span class="muted small" data-cnote="${i}">${worth(c)}</span>${!c.used && html`<button type="button" class="link small !text-[#FF8D97]" data-rm="combos" data-i="${i}">Remove</button>`}</div></div>`) : html`<p class="muted small m-0">None yet. A group price is an easy way to sell more seats at once.</p>`);
  }
  const worth = (c) => { const full = c.items.reduce((n, i) => { const t = S.tiers.find((x) => x.key === i.tier); return n + (t ? cents(t.price) * i.qty : 0); }, 0), d = full - cents(c.price); return full && cents(c.price) ? (d > 0 ? `Saves the buyer ${fmtRM(d)}` : d < 0 ? `Costs ${fmtRM(-d)} more than buying separately` : 'Same price as buying separately') : ''; };

  function wire() {
    const f = $('#form');
    f.addEventListener('input', (e) => {
      const t = e.target, d = t.dataset;
      if (d.s) { const k = d.s; S[k] = t.type === 'checkbox' ? t.checked : t.type === 'number' ? whole(t.value) || S[k] : t.value; if (k === 'title' && !S.banner) { clearTimeout(f.t); f.t = setTimeout(drawBanner, 300); } touched(); }
      else if (d.list) { S[d.list][d.i][d.k] = t.value; touched(); }
      else if (d.item !== undefined) { S.combos[d.c].items[d.item][d.k] = d.k === 'qty' ? Math.max(1, whole(t.value)) : t.value; touched(); }
      else if (t.name === 'risk') { S.risk = Number(t.value); actions(); touched(); }
      else if (t.name === 'payer') { S.payer = t.value; notes(); touched(); }
    });
    // Helper lines and linked menus change in place when a field is finished.
    f.addEventListener('change', async (e) => {
      const d = e.target.dataset;
      if (d.list || d.item !== undefined) notes();
      if (e.target.id === 'banner-in' && e.target.files[0]) { toast('Uploading your picture.'); try { S.banner = await ENTRA.uploadImage(e.target.files[0], 1600); drawBanner(); touched(); } catch (x) { toast(x.message, 'signal'); } }
      if (e.target.id === 'use-venue' && e.target.value) {
        const v = venues.find((x) => x.id === e.target.value); e.target.value = '';
        if (S.map.zones.length && !(await ask({ title: `Use ${v.name}?`, text: 'Its map replaces the one you have now.', action: 'Use this venue' }))) return;
        S.map.url = v.seatmap_url || ''; S.map.zones.splice(0, S.map.zones.length, ...JSON.parse(JSON.stringify(v.seatmap_zones)).map((z) => ({ ...z, tier_id: '' }))); S.venue = v.name; S.city = v.city || S.city; $('#f-venue').value = S.venue; $('#f-city').value = S.city; editor.draw(); capNotes(); touched(); toast('Venue added. Now link each zone to a ticket.', 'volt');
      }
    });
    on(f, 'click', '#add-tier', () => { S.tiers.push(tier()); drawTiers(); capNotes(); $(`#tiers-${S.tiers.length - 1}-name`).focus(); });
    on(f, 'click', '#add-combo', () => { if (!usable().length) { toast('Name a ticket type first.', 'signal'); return; } S.combos.push({ key: key(), id: '', name: '', price: '', cap: '', description: '', items: [{ tier: usable()[0].key, qty: 2 }] }); drawCombos(); $(`#combos-${S.combos.length - 1}-name`).focus(); });
    on(f, 'click', '[data-rm]', (b) => { const [gone] = S[b.dataset.rm].splice(Number(b.dataset.i), 1); if (b.dataset.rm === 'tiers') { S.map.zones.forEach((z) => { if (z.tier_id === gone.key) z.tier_id = ''; }); S.combos.forEach((c) => c.items.forEach((i) => { if (i.tier === gone.key) i.tier = ''; })); drawTiers(); editor.draw(); feeNotes(); capNotes(); } drawCombos(); touched(); });
    on(f, 'click', '[data-additem]', (b) => { S.combos[b.dataset.additem].items.push({ tier: '', qty: 1 }); drawCombos(); touched(); });
    on(f, 'click', '[data-rmitem]', (b) => { S.combos[b.dataset.c].items.splice(Number(b.dataset.rmitem), 1); drawCombos(); touched(); });
    on(f, 'click', '#banner-off', () => { S.banner = ''; drawBanner(); touched(); });
    on(f, 'click', '#save-venue', async (b) => {
      if (!S.map.zones.length && !S.map.url) { toast('Draw a map first.', 'signal'); return; }
      const name = await ask({ title: 'Save this map as a venue', text: 'Next time, choose it instead of drawing again.', input: 'Venue name', value: S.venue, action: 'Save venue' });
      if (name) await busy(b, 'Saving', async () => { const same = venues.find((v) => v.name.toLowerCase() === name.toLowerCase()); const { venue } = await api('merchant?action=save-venue', { body: { id: same && same.id, name, city: S.city, seatmap_url: S.map.url, seatmap_zones: S.map.zones } }); venues = [...venues.filter((v) => v.id !== venue.id), venue]; toast('Venue saved.', 'volt'); });
    });
  }

  // ---------- saving ----------
  function problem() {
    if (S.title.trim().length < 3) return ['Give your event a title.', '#f-title'];
    if (!fromInput(S.date)) return ['Set the date and start time.', '#f-date'];
    if (!usable().length) return ['Add at least one ticket type.', '#tiers-0-name'];
    for (const [l, list] of [['tiers', S.tiers], ['combos', S.combos]]) for (const [i, t] of list.entries()) {
      if (!t.name.trim()) { if (l === 'tiers' && !t.price && !t.cap && !isSeated(t)) continue; return [`Name every ${l === 'tiers' ? 'ticket type' : 'combo'}.`, `#${l}-${i}-name`]; }
      if (cents(t.price) < 200) return [`${t.name}: the price must be RM 2.00 or more.`, `#${l}-${i}-price`];
      if (S.payer === 'organizer') { const n = l === 'combos' ? t.items.reduce((a, x) => a + Number(x.qty), 0) : 1, r = me.fee_rate, p = cents(t.price); if (p - Math.ceil((p * r.bps) / 1e4) - r.per_ticket * n - Math.ceil((p * r.card_bps) / 1e4) - r.card_fixed <= 0) return [`${t.name}: the fees are higher than the price. Raise it, or let buyers pay the fees.`, `#${l}-${i}-price`]; }
      if (l === 'tiers' && isSeated(t) && S.map.zones.some((z) => z.tier_id === t.key && !SEATS.has(z))) return [`${t.name}: number the seats in every area linked to it, or in none of them.`, '#map'];
      if ((l === 'tiers' ? capOf(t) : whole(t.cap)) < 1) return [`${t.name}: set how many you want to sell.`, `#${l}-${i}-cap`];
      if (l === 'combos' && !t.items.some((x) => S.tiers.some((y) => y.key === x.tier))) return [`${t.name}: choose what is inside.`, `#${l}-${i}-name`];
    }
    return null;
  }
  function payload() {
    const list = usable(), ref = (k) => { const n = list.findIndex((t) => t.key === k); return n < 0 ? null : list[n].id || `idx:${n}`; };
    return { id: id || undefined, title: S.title, organizer: S.organizer, category: S.category, event_date: fromInput(S.date), city: S.city, venue: S.venue, description: S.description, banner_url: S.banner,
      tiers: list.map((t) => ({ id: t.id || undefined, name: t.name, price_cents: cents(t.price), capacity: capOf(t), max_per_order: whole(t.max) || null })),
      combos: S.combos.map((c) => ({ id: c.id || undefined, name: c.name, description: c.description, price_cents: cents(c.price), capacity: whole(c.cap), items: c.items.map((i) => ({ tier_id: ref(i.tier), qty: i.qty })).filter((i) => i.tier_id) })),
      seatmap_url: S.map.url, seatmap_zones: S.map.zones.map((z) => ({ ...z, tier_id: ref(z.tier_id) })), max_tickets_per_order: S.perOrder, max_tickets_per_user: S.perUser, hold_minutes: S.hold, risk_tier: S.risk, settings: { show_remaining: S.remaining, allow_promo: S.promo, fee_payer: S.payer, fee_label: S.feeName } };
  }
  async function save(btn, status) {
    const p = problem();
    if (p) { toast(p[0], 'signal'); tabTo('edit'); const el = $(p[1]); if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); el.addEventListener('input', () => el.removeAttribute('aria-invalid'), { once: true }); } return; }
    await busy(btn, status ? 'Publishing' : 'Saving', async () => {
      const r = await api(`merchant?action=${id ? 'update' : 'create'}-event`, { body: { ...payload(), ...(status ? { status } : {}) } });
      id = r.event.id; dirty = false; store.set('draft', null); history.replaceState(null, '', '?id=' + id);
      load(r.event); form(); show(); actions(); $('#page-title').textContent = 'Edit event';
      if (status && r.event.status === 'live') published(r.event); else toast(r.notice || 'Saved.', r.notice ? '' : 'volt');
    });
  }
  function published(ev) {
    const link = `${location.origin}/e/${ev.slug}`;
    const d = modal({ title: 'Your event is on sale', body: html`<p class="muted mt-0">Share this link anywhere. It opens your page.</p><div class="flex gap-2"><input class="input input-sm" readonly value="${link}" id="pl"/><button type="button" class="btn btn-volt btn-sm" id="pc">Copy</button></div><div class="flex flex-wrap gap-3 mt-7"><a class="btn btn-ghost" href="${link}" target="_blank" rel="noopener">Open the page</a><a class="btn btn-ghost" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`${ev.title}\n${link}`)}">Share on WhatsApp</a><a class="btn btn-ghost" href="/merchant/dashboard#events">Go to my events</a></div>` });
    $('#pc', d).onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Link copied.', 'volt'); } catch { $('#pl', d).select(); } };
  }
  function actions() {
    const live = server && server.status === 'live', ready = me.org.approval_status === 'approved' && me.org.stripe_charges_enabled && !me.org.is_suspended;
    put('#actions', html`<button type="button" class="btn btn-ghost" id="a-save">${live ? 'Save changes' : id ? 'Save' : 'Save draft'}</button>${id && html`<a class="btn btn-ghost" href="/merchant/preview?id=${id}">Walk through it</a>`}${!live && !(server && server.status === 'pending_review') && html`<button type="button" class="btn btn-volt" id="a-pub" ${ready ? '' : html`disabled title="Finish setup first"`}>${S.risk === 2 && !(server && server.reviewed_at) ? 'Send for review' : 'Publish'}</button>`}`);
    $('#a-save').onclick = (e) => save(e.target); if ($('#a-pub')) $('#a-pub').onclick = (e) => save(e.target, 'live');
    put('#note', live ? html`<div class="notice notice-volt mb-6">This event is on sale. Changes show to buyers as soon as you save.</div>` : server && server.status === 'pending_review' ? html`<div class="notice mb-6">We are checking this event. You will be able to sell as soon as it is approved.</div>` : !ready && html`<div class="notice mb-6">${me.org.is_suspended ? 'Your account is paused, so nothing can go live right now.' : html`You can build and save drafts now. Publishing opens when your account is approved. <a class="link" href="/merchant/onboarding">Continue setup</a>`}</div>`);
  }
  const tabTo = (t) => { $$('#pv-tab button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === t))); $('#form').classList.toggle('max-lg:hidden', t !== 'edit'); $('#pv').classList.toggle('max-lg:hidden', t === 'edit'); fit(); };

  (async function () {
    try { me = await api('merchant?action=me'); if (me.role === 'gate') { location.replace('/scanner'); return; } if (me.role === 'finance') { location.replace('/merchant/dashboard'); return; } venues = (await api('merchant?action=venues')).venues; if (id) { const d = await api('merchant?action=event&id=' + encodeURIComponent(id)); taken = d.preview.taken || {}; load(d.event); } }
    catch (e) { put('#builder', html`<div class="notice notice-signal mt-6">${e.message}</div><a class="btn btn-ghost mt-5" href="/merchant/dashboard#events">Back to my events</a>`); return; }
    if (server && server.status === 'cancelled') { put('#builder', html`<div class="notice mt-6">This event was cancelled, so it cannot be changed.</div><a class="btn btn-ghost mt-5" href="/merchant/dashboard#events">Back to my events</a>`); return; }
    const kept = !id && store.get('draft');
    if (kept) { Object.assign(S, kept); seq = 1 + Math.max(0, ...[...S.tiers, ...S.combos].map((t) => Number(String(t.key).slice(1)) || 0)); }
    if (!S.tiers.length) S.tiers = [tier()];
    if (!S.organizer) S.organizer = me.org.name;
    $('#page-title').textContent = id ? 'Edit event' : 'New event';
    $('#loading').remove(); $('#builder').hidden = false;
    form(); wire(); actions(); ENTRA.account(me); ENTRA.supportFor({ email: me.user.email, org: me.org.name });
    if (kept) { toast('We kept what you typed last time.'); $('#fresh').hidden = false; $('#fresh').onclick = () => { store.set('draft', null); dirty = false; location.reload(); }; }
    frame().src = '/merchant/preview?embed=1';
    $('#pv-dev').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; $$('#pv-dev button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); fit(); };
    $('#pv-tab').onclick = (e) => { const b = e.target.closest('button'); if (b) tabTo(b.dataset.t); };
    new ResizeObserver(fit).observe($('#pv-box')); fit();
    addEventListener('beforeunload', (e) => { if (dirty && id) e.preventDefault(); });
  })();
})();
