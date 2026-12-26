/* ============================================================
   ENTRA: assets/event-page.js
   The page buyers see. The live page, the organizer's preview and
   the public demo all use this file, so a preview is always exact.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, fmtRM, fmtDate, fmtTime, plural, moneyFor, toast, EMAIL_RE, poster, seats: SEATS } = ENTRA;

  // The venue map. Zones linked to a ticket type can be pressed: to add a ticket,
  // or to choose seats where the seats have numbers.
  ENTRA.seatMap = function ({ url, zones, rows, selected, pick, taken, chosen }) {
    const drawn = (zones || []).filter((z) => Number(z.w) > 0 && Number(z.h) > 0);
    if (!url && !drawn.length) return '';
    const place = (z) => `--z:${/^#[0-9a-f]{6}$/i.test(z.color) ? z.color : '#B9B2F0'};left:${Number(z.x)}%;top:${Number(z.y)}%;width:${Number(z.w)}%;height:${Number(z.h)}%`;
    const zone = (z, i) => {
      const a = (rows || []).find((r) => r.id === z.tier_id), seated = SEATS.has(z), left = seated ? SEATS.free(z, taken) : a ? a.available : 0, open = a && a.available > 0 && left > 0;
      const n = seated ? [...(chosen || new Map()).values()].filter((x) => x.zone_id === z.id).length : a && selected ? selected[a.id] || 0 : 0;
      const words = html`<b>${z.zone}</b>${a && html`<span>${open ? fmtRM(a.price_cents).replace('.00', '') : 'Sold out'}</span>`}`;
      const inner = seated ? html`${SEATS.dots(z, taken, chosen)}<span class="tag">${words}</span>` : words, cls = `zone ${n ? 'on' : ''} ${seated ? 'seated' : ''}`;
      return a && pick
        ? html`<button type="button" class="${cls}" style="${place(z)}" data-zone="${a.id}" data-area="${seated ? z.id : ''}" data-fk="z-${z.id || i}" ${open ? '' : html`disabled`} aria-label="${z.zone}, ${a.name}, ${!open ? 'sold out' : `${fmtRM(a.price_cents)}, ${seated ? `${left} seats free, choose seats` : 'add one'}`}">${inner}</button>`
        : html`<div class="${cls}" style="${place(z)}">${inner}</div>`;
    };
    return html`<div class="map ${url ? '' : 'blank'}">${url ? html`<img src="${url}" alt="Venue map"/>` : html`<div class="stage">Stage</div>`}${drawn.map(zone)}</div>`;
  };

  // data: { event, availability, taken }
  // o:    { cta, email, compact, onPicking(open), onCheckout({ email, items, seats, promo, selected, tickets }) }
  ENTRA.eventPage = function (host, data, o) {
    const ev = data.event, rate = ev.fee_rate, max = ev.max_tickets_per_order || 6;
    let rows = data.availability, taken = data.taken || {}, sel = {}, working = false, picker = null;
    // Numbered seats, in the order they were chosen. Each one belongs to a ticket type.
    const seats = new Map(), areas = (ev.seatmap_zones || []).filter(SEATS.has);
    const have = (id) => [...seats.values()].filter((x) => x.tier_id === id);
    const need = (id) => (sel[id] || 0) + rows.reduce((n, a) => n + (sel[a.id] || 0) * ((a.needs || {})[id] || 0), 0);
    const missing = () => rows.filter((a) => a.seated).map((a) => [a, need(a.id) - have(a.id).length]).filter(([, n]) => n > 0);
    const place = [ev.venue, ev.city].filter(Boolean).join(', ');
    const count = () => rows.reduce((n, a) => n + (sel[a.id] || 0) * (a.admits || 1), 0);

    put(host, html`<div class="${o.compact ? '' : 'wrap pt-6 pb-28 md:pb-16'}">
      <div ${o.compact ? html`hidden` : ''} class="rounded-[20px] overflow-hidden bg-midnight" style="aspect-ratio:21/9;min-height:190px;width:100%">${ev.banner_url ? html`<img src="${ev.banner_url}" alt="" style="width:100%;height:100%;object-fit:cover;display:block"/>` : poster(ev.slug || ev.title)}</div>
      <div class="grid lg:grid-cols-[minmax(0,1fr)_360px] gap-x-12 gap-y-10 ${o.compact ? '' : 'mt-9'}">
        <div class="min-w-0">
          ${o.compact ? html`<h3 class="h3 !text-[26px]">${ev.title}</h3><p class="muted mt-1 mb-0">${fmtDate(ev.event_date)}, ${fmtTime(ev.event_date)}. ${place}</p>` : html`<h1 class="h1" style="overflow-wrap:anywhere">${ev.title}</h1><p class="lead mt-3">by ${ev.organizer || 'the organizer'}</p>`}
          <dl ${o.compact ? html`hidden` : ''} class="grid sm:grid-cols-3 gap-5 mt-8 py-5 border-y border-white/10" style="margin-bottom:0">
            <div><dt class="muted small">Date</dt><dd class="m-0 font-semibold">${fmtDate(ev.event_date)}</dd></div>
            <div><dt class="muted small">Starts</dt><dd class="m-0 font-semibold">${fmtTime(ev.event_date) || 'To be announced'}</dd></div>
            <div><dt class="muted small">Venue</dt><dd class="m-0 font-semibold">${place ? html`<a class="text-white underline decoration-white/30 underline-offset-4 hover:decoration-volt" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}">${place}</a>` : 'To be announced'}</dd></div></dl>
          ${ev.description && !o.compact && html`<div class="mt-8 max-w-[68ch] text-[17px]" style="white-space:pre-line;overflow-wrap:anywhere">${ev.description}</div>`}
          ${o.compact ? html`<div class="mt-6"></div>` : html`<h2 class="h3 !text-[24px] mt-11 mb-5" id="tickets">Tickets</h2>`}
          <div data-map></div><div class="grid gap-3" data-rows></div>
        </div>
        <aside><div class="card p-6 lg:sticky lg:top-[88px]" data-summary>
          <h2 class="h3">Your order</h2><div class="mt-4" data-lines></div>
          <form class="grid gap-4 mt-5" novalidate>
            ${ev.promo_enabled && html`<details><summary class="link small w-max">Add a promo code</summary><label class="sr-only" for="ev-promo">Promo code</label><input class="input mt-3 uppercase" id="ev-promo" maxlength="24" autocomplete="off" placeholder="PROMO CODE"/><p class="hint">The discount shows on the payment page.</p></details>`}
            <div><label class="label" for="ev-email">Email for your tickets</label><input class="input" id="ev-email" type="email" autocomplete="email" value="${o.email || ''}" placeholder="you@example.com"/></div>
            <button class="btn btn-volt btn-block" data-buy></button></form>
          <p class="hint mt-4">We keep your seats for ${ev.hold_minutes} minutes. You pay on Stripe's secure page, then your tickets arrive by email as a PDF. Up to ${plural(max, 'ticket')} per order.</p>
          <p class="hint !mt-2">By paying you accept the <a class="link" href="/legal#buyers" target="_blank" rel="noopener">ticket terms</a>. ${ev.organizer || 'The organizer'} sells these tickets and receives your payment.</p>
        </div></aside></div></div>
      <div class="lg:hidden fixed inset-x-0 bottom-0 z-40 bg-ink2 border-t border-white/15 px-5 py-3 flex items-center justify-between gap-4 no-print" data-bar hidden><div><div class="font-semibold" data-bar-total></div><div class="muted small" data-bar-count></div></div><button type="button" class="btn btn-volt" data-jump>Continue</button></div>`);

    function why(a, dir) {
      const q = sel[a.id] || 0;
      if (dir < 0) return q > 0 ? null : 'none';
      if (q >= a.available) return a.available > 0 ? `Only ${a.available} left.` : 'Sold out.';
      if (a.max_per_order && q >= a.max_per_order) return `Up to ${a.max_per_order} of this ticket per order.`;
      if (count() + (a.admits || 1) > max) return `Up to ${plural(max, 'ticket')} per order.`;
      return null;
    }
    // Pressing a seat buys one ticket, unless it fills a seat that a combo still needs.
    function toggle(x) {
      const a = rows.find((r) => r.id === x.tier_id); if (!a) return 'This seat is not on sale.';
      if (seats.has(x.id)) { seats.delete(x.id); if (sel[a.id]) step(a.id, -1); else draw(); return null; }
      if (have(a.id).length < need(a.id)) { seats.set(x.id, x); draw(); return null; }
      const stop = why(a, 1); if (stop) return stop;
      seats.set(x.id, x); step(a.id, 1); return null;
    }
    // How many more seats of this type fit in the order.
    const room = (a) => { const open = need(a.id) - have(a.id).length; let n = Math.min(a.available - (sel[a.id] || 0), max - count()); if (a.max_per_order) n = Math.min(n, a.max_per_order - (sel[a.id] || 0)); return Math.max(open, n + open, 0); };
    function choose(id, start) {
      const a = rows.find((r) => r.id === id), mine = areas.filter((z) => z.tier_id === id); if (!a || !mine.length) return;
      const open = need(id) - have(id).length;
      picker = SEATS.pick({ title: `Choose your seats: ${a.name}`, zones: mine, start: start || (have(id)[0] || {}).zone_id, want: open || 2, taken: () => taken, chosen: () => new Map(have(id).map((x) => [x.id, x])), max: () => room(a), toggle,
        note: () => { const left = need(id) - have(id).length; return left > 0 ? `${plural(left, 'more seat')} to choose` : have(id).length ? plural(have(id).length, 'seat') : `${fmtRM(a.price_cents)} each`; }, onClose: () => { picker = null; if (o.onPicking) o.onPicking(false); } });
      if (o.onPicking) o.onPicking(true);
    }
    function draw() {
      const focus = document.activeElement && host.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
      put($('[data-map]', host), html`${[ENTRA.seatMap({ url: ev.seatmap_url, zones: ev.seatmap_zones, rows, selected: sel, pick: true, taken, chosen: seats })].filter((m) => m !== '').map((m) => html`<div class="mb-6">${m}<p class="hint">${areas.length ? 'Press an area to choose your seats.' : 'Press a zone to add a ticket there.'}</p></div>`)}`);
      put($('[data-rows]', host), rows.map((a) => {
        const mine = a.seated ? have(a.id) : [], wants = Object.keys(a.needs || {}).filter((id) => sel[a.id] && need(id) > have(id).length);
        const q = sel[a.id] || 0, out = a.available <= 0, low = !out && a.capacity && a.available <= Math.max(5, a.capacity * .1);
        return html`<div class="card p-5 flex flex-wrap items-center gap-x-5 gap-y-4 ${q ? '!border-volt/60' : ''} ${out ? 'opacity-55' : ''}">
          <div class="flex-1 min-w-[190px]"><div class="font-semibold text-[17px] text-white">${a.name}</div>
            ${a.kind === 'combo' && html`<div class="muted small">${a.includes ? a.includes.join(' + ') : ''}${a.description ? html`<br/>${a.description}` : ''}</div>`}
            <div class="small mt-1 ${low ? 'text-[#FF8D97] font-medium' : 'muted'}">${out ? 'Sold out' : a.capacity == null ? 'Available' : low ? `Only ${a.available} left` : `${ENTRA.fmtNum(a.available)} left`}</div></div>
          <div class="font-semibold text-[18px] num">${fmtRM(a.price_cents)}</div>
          ${a.seated ? html`<button type="button" class="btn ${mine.length ? 'btn-ghost' : 'btn-volt'} btn-sm !min-h-[44px]" data-seats="${a.id}" data-fk="s-${a.id}" ${out ? html`disabled` : ''}>${mine.length ? 'Change seats' : 'Choose seats'}</button>` : html`<div class="stepper" role="group" aria-label="${a.name}"><button type="button" data-step="-1" data-id="${a.id}" data-fk="m-${a.id}" ${q ? '' : html`disabled`} aria-label="Remove one ${a.name}">&minus;</button><output>${q}</output><button type="button" data-step="1" data-id="${a.id}" data-fk="p-${a.id}" ${out ? html`disabled` : ''} aria-label="Add one ${a.name}">+</button></div>`}
          ${mine.length > 0 && html`<div class="basis-full small text-volt">${SEATS.words(mine, areas.filter((z) => z.tier_id === a.id).length > 1)}</div>`}
          ${wants.map((id) => html`<button type="button" class="btn btn-volt btn-sm basis-full" data-seats="${id}">Choose ${plural(need(id) - have(id).length, 'seat')}${rows.filter((x) => x.seated).length > 1 ? ` in ${rows.find((x) => x.id === id).name}` : ''}</button>`)}</div>`;
      }));
      const picked = rows.filter((a) => sel[a.id]), n = count(), sub = picked.reduce((s, a) => s + sel[a.id] * a.price_cents, 0), m = moneyFor(rate, sub, n, ev.fee_payer);
      const line = (l, r, cls) => html`<div class="flex justify-between gap-4 ${cls || ''}"><span>${l}</span><span class="num whitespace-nowrap">${r}</span></div>`;
      put($('[data-lines]', host), n ? html`<div class="grid gap-2">${picked.map((a) => line(`${a.name} x ${sel[a.id]}`, fmtRM(sel[a.id] * a.price_cents)))}${seats.size > 0 && html`<p class="small muted m-0">${SEATS.words([...seats.values()], areas.length > 1)}</p>`}
        ${m.buyer_fee > 0 && html`${line(html`<span class="muted">${ev.fee_label || 'Booking fee'}</span>`, fmtRM(m.buyer_fee))}<p class="tiny muted m-0">Covers ticketing and secure payment.</p>`}<hr class="rule my-2"/>${line('Total', fmtRM(m.total), 'text-[20px] font-semibold text-white')}${!m.buyer_fee && html`<p class="tiny muted m-0">No extra fees at payment.</p>`}</div>` : html`<p class="muted m-0">Choose your tickets to see the total.</p>`);
      const none = rows.every((a) => a.available <= 0), buy = $('[data-buy]', host), open = missing().reduce((k, [, x]) => k + x, 0);
      buy.disabled = !n || working; buy.textContent = working ? 'Reserving your seats' : none ? 'Sold out' : open ? `Choose ${plural(open, 'more seat')}` : n ? o.cta || 'Reserve and pay' : 'Choose tickets first';
      $('[data-bar-total]', host).textContent = fmtRM(m.total); $('[data-bar-count]', host).textContent = plural(n, 'ticket');
      bar();
      if (focus) { const f = host.querySelector(`[data-fk="${CSS.escape(focus)}"]`); if (f) f.focus({ preventScroll: true }); }
    }
    // On a phone the order sits at the bottom of the page, so a small bar points to it.
    let summarySeen = false;
    const bar = () => { $('[data-bar]', host).hidden = o.compact || !count() || summarySeen; };
    new IntersectionObserver((e) => { summarySeen = e[0].isIntersecting; if (host.isConnected && $('[data-bar]', host)) bar(); }, { threshold: .25 }).observe($('[data-summary]', host));

    function step(id, dir) {
      const a = rows.find((r) => r.id === id), stop = a && why(a, dir);
      if (!a) return;
      if (stop) { if (stop !== 'none') toast(stop, 'signal'); return; }
      sel[id] = (sel[id] || 0) + dir; if (!sel[id]) delete sel[id];
      trim(); draw();
    }
    // Fewer tickets than seats: the seats chosen last are given up.
    function trim() { for (const a of rows.filter((r) => r.seated)) for (const x of have(a.id).slice(Math.max(0, need(a.id)))) seats.delete(x.id); }
    on(host, 'click', '[data-step]', (b) => step(b.dataset.id, Number(b.dataset.step)));
    on(host, 'click', '[data-zone]', (b) => { if (b.dataset.area) choose(b.dataset.zone, b.dataset.area); else step(b.dataset.zone, 1); });
    on(host, 'click', '[data-seats]', (b) => choose(b.dataset.seats));
    on(host, 'click', '[data-jump]', () => { $('[data-summary]', host).scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    $('form', host).addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#ev-email', host), email = input.value.trim(), promo = $('#ev-promo', host);
      if (!count() || working) return;
      if (missing().length) { choose(missing()[0][0].id); return; }
      if (!EMAIL_RE.test(email)) { toast('Enter the email address for your tickets.', 'signal'); input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      input.removeAttribute('aria-invalid');
      working = true; draw();
      try { await o.onCheckout({ email, promo: promo ? promo.value.trim() : '', items: Object.entries(sel).map(([tier_id, qty]) => ({ tier_id, qty })), seats: [...seats.keys()], chosen: [...seats.values()], selected: rows.filter((a) => sel[a.id]).map((a) => ({ ...a, qty: sel[a.id] })), tickets: count() }); }
      catch (x) { toast(x.message || 'Checkout did not start. Please try again.', 'signal'); }
      finally { working = false; if (host.isConnected && $('[data-buy]', host)) draw(); }
    });
    draw();
    return {
      refresh(fresh, now) {
        rows = fresh; if (now) taken = now;
        // Somebody else was faster, or the organizer took a seat out.
        const lost = [...seats.values()].filter((x) => { const z = areas.find((y) => y.id === x.zone_id); return !z || (taken[x.zone_id] || []).includes(x.key); });
        for (const x of lost) { seats.delete(x.id); if (sel[x.tier_id]) { sel[x.tier_id]--; if (!sel[x.tier_id]) delete sel[x.tier_id]; } }
        if (lost.length) toast(`${lost.map((x) => x.label).join('. ')} ${lost.length === 1 ? 'was' : 'were'} just taken. Please choose again.`, 'signal');
        for (const a of rows) if ((sel[a.id] || 0) > a.available) { if (a.available > 0) sel[a.id] = a.available; else delete sel[a.id]; toast(a.available > 0 ? `Only ${a.available} left of ${a.name}. We changed your order.` : `${a.name} just sold out.`, 'signal'); }
        for (const id of Object.keys(sel)) if (!rows.some((a) => a.id === id)) delete sel[id];
        trim(); draw(); if (picker) picker.refresh();
      },
      // Chooses tickets for the preview, with seats where they have numbers.
      select(id, qty) {
        seats.clear(); const a = rows.find((r) => r.id === id);
        if (a && a.seated) { const got = SEATS.best(areas.filter((z) => z.tier_id === id), taken, null, qty) || []; got.forEach((x) => seats.set(x.id, x)); sel = got.length ? { [id]: got.length } : {}; } else sel = { [id]: qty };
        draw();
      },
    };
  };

  // One ticket. `t`: { tier_name, sku_name, sku_id, tier_id, code, qr_hash, seat_label, status, checked_in }
  ENTRA.pass = function (t, ev, i, total) {
    const used = t.checked_in || t.status === 'used', off = t.status === 'void';
    return html`<article class="pass ${off ? 'off' : ''}"><div class="stub"><div class="flex justify-between gap-3 text-[14px]" style="color:#5B5480"><span>${ev.organizer || 'ENTRA'}</span><span>${total > 1 ? `${i + 1} of ${total}` : ''}</span></div>
      <h3 class="text-[22px] font-semibold leading-tight mt-1 mb-0" style="overflow-wrap:anywhere">${ev.title}</h3>
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 mt-4 mb-0"><div><dt>Ticket</dt><dd>${t.tier_name || 'Admission'}</dd></div><div><dt>${t.seat_label ? 'Seat' : 'Admits'}</dt><dd>${t.seat_label || 'One person'}</dd></div>
      <div><dt>Date</dt><dd>${fmtDate(ev.event_date)}</dd></div><div><dt>Starts</dt><dd>${fmtTime(ev.event_date) || 'To be announced'}</dd></div></dl></div>
      <div class="perf"></div><div class="body"><div class="qr" data-qr="${t.qr_hash}"></div><div class="code">${t.code.slice(0, 5)} ${t.code.slice(5)}</div>
      <p class="text-center text-[14px] mt-2 mb-0" style="color:#5B5480">${off ? 'This ticket was refunded.' : used ? 'Already used at the gate.' : 'Works once. Show it at the gate.'}</p></div></article>`;
  };
  ENTRA.drawCodes = (root) => Promise.all(ENTRA.$$('[data-qr]', root).map((el) => ENTRA.qr(el, el.dataset.qr)));
})();
