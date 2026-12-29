/* ============================================================
   ENTRA: assets/demo.js
   "How it works", as something you can press. Two sides:
   buying a ticket, and running the event. Sample data only.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, fmtRM, fmtNum, fmtTime, fmtDate, plural, moneyFor, feeText, poster } = ENTRA;
  const soon = () => { const d = new Date(Date.now() + 30 * 864e5); d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7)); d.setUTCHours(12, 0, 0, 0); return d.toISOString(); };
  // The sample organizer is on Premium.
  const RATE = { bps: 500, per_ticket: 150, card_bps: 300, card_fixed: 100 };
  // Numbered seats with an aisle on each side, and a bit more than half of them sold.
  const TERRACE = { id: 'z_00000003', zone: 'Terrace', color: '#FF8A5C', seats: { rows: 6, cols: 22, row0: 0, seat0: 1, off: Array.from({ length: 6 }, (_, r) => [`${r}-5`, `${r}-16`]).flat() } };
  const sold = { [TERRACE.id]: [] };
  for (let r = 0, h = 7; r < 6; r++) for (let c = 0; c < 22; c++) { h = (h * 73 + 41) % 1009; if (c !== 5 && c !== 16 && h % 100 < 62 - r * 5) sold[TERRACE.id].push(`${r}-${c}`); }
  const sample = () => ({
    event: { title: 'Night Garden Festival', slug: 'night-garden', organizer: 'Sample Organizer', venue: 'Lakeside Lawn', city: 'Kuala Lumpur', event_date: soon(), fee_rate: RATE, fee_payer: 'buyer', fee_label: 'Booking fee', max_tickets_per_order: 6, hold_minutes: 10, promo_enabled: false,
      seatmap_zones: [{ id: 'z_00000001', zone: 'Front', color: '#E8FF5A', tier_id: 'a', x: 27, y: 17, w: 46, h: 22 }, { id: 'z_00000002', zone: 'Lawn', color: '#B9B2F0', tier_id: 'b', x: 14, y: 42, w: 72, h: 22 }, { ...TERRACE, tier_id: 'c', x: 14, y: 68, w: 72, h: 27 }] },
    availability: [{ id: 'a', name: 'Front standing', kind: 'tier', price_cents: 12800, capacity: 200, available: 14, admits: 1 }, { id: 'b', name: 'Lawn', kind: 'tier', price_cents: 6800, capacity: 900, available: 412, admits: 1 },
      { id: 'c', name: 'Terrace seat', kind: 'tier', price_cents: 9800, capacity: ENTRA.seats.count(TERRACE), available: ENTRA.seats.free(TERRACE, sold), admits: 1, seated: true }, { id: 'd', name: 'Lawn for four', kind: 'combo', price_cents: 24000, capacity: 60, available: 31, admits: 4, includes: ['4 x Lawn'] }],
    taken: sold,
  });

  // ---------- the organizer's side ----------
  // seed: { title, date, tiers: [{ name, price, cap }] } walks through a real event instead of the sample.
  function organizer(host, seed) {
    const names = ['Create', 'Sell', 'Check in', 'Get paid'];
    const st = { title: 'My first show', tiers: [{ name: 'VIP', price: 120, cap: 20 }, { name: 'General', price: 55, cap: 80 }], ...seed, sold: [], orders: 0, refused: 0, waves: [], done: false, inside: 0, seenUsed: false };
    st.sold = st.tiers.map(() => 0);
    let step = 0, timer = 0, date = (seed && seed.date) || soon(), reached = 0;
    put(host, html`<div data-steps></div><div data-view class="mt-7"></div>`);
    const view = $('[data-view]', host), capAll = () => st.tiers.reduce((n, t) => n + t.cap, 0), soldAll = () => st.sold.reduce((n, x) => n + x, 0);
    const steps = () => { put($('[data-steps]', host), ENTRA.steps(names, step)); ENTRA.$$('[data-go]', host).forEach((b, i) => { b.disabled = i > reached; }); };
    const go = (n) => { clearInterval(timer); step = n; reached = Math.max(reached, n); steps(); [create, sell, check, paid][n](); };

    function create() {
      Object.assign(st, { sold: st.tiers.map(() => 0), orders: 0, refused: 0, waves: [], done: false, inside: 0 }); reached = 0; steps();
      put(view, html`<div class="grid lg:grid-cols-2 gap-10"><form class="grid gap-5 content-start">
        <div><label class="label" for="d-title">Event name</label><input class="input" id="d-title" maxlength="60" value="${st.title}"/></div>
        ${st.tiers.map((t, i) => html`<fieldset class="border-0 p-0 m-0 grid grid-cols-[1fr_96px_96px] gap-3"><div><label class="label" for="d-n${i}">Ticket ${i + 1}</label><input class="input" id="d-n${i}" data-t="${i}" data-k="name" maxlength="24" value="${t.name}"/></div><div><label class="label" for="d-p${i}">Price RM</label><input class="input num" id="d-p${i}" data-t="${i}" data-k="price" inputmode="numeric" value="${t.price}"/></div><div><label class="label" for="d-c${i}">Seats</label><input class="input num" id="d-c${i}" data-t="${i}" data-k="cap" inputmode="numeric" value="${t.cap}"/></div></fieldset>`)}
        <div><button class="btn btn-volt">Publish my event</button></div></form><div><p class="muted small mt-0 mb-3">Your page, as you type</p><div data-page></div></div></div>`);
      const page = () => put($('[data-page]', view), html`<div class="rounded-[18px] overflow-hidden border border-white/15"><div style="height:170px">${poster(st.title)}</div><div class="p-6 bg-ink"><div class="h3 !text-[24px]" style="overflow-wrap:anywhere">${st.title || 'Your event name'}</div><p class="muted mt-1 mb-4">${fmtDate(date)}, ${fmtTime(date)}</p>${st.tiers.map((t) => html`<div class="flex justify-between gap-4 py-3 border-t border-white/10"><span>${t.name || 'Ticket'}</span><span class="font-semibold num">${fmtRM(t.price * 100)}</span></div>`)}</div></div>`);
      page();
      view.oninput = (e) => { const d = e.target.dataset; if (e.target.id === 'd-title') st.title = e.target.value; else if (d.k === 'name') st.tiers[d.t].name = e.target.value; else if (d.k) st.tiers[d.t][d.k] = Math.min(d.k === 'cap' ? 400 : 5000, Math.max(d.k === 'cap' ? 1 : 2, parseInt(e.target.value, 10) || (d.k === 'cap' ? 1 : 2))); page(); };
      $('form', view).addEventListener('submit', (e) => { e.preventDefault(); view.oninput = null; go(1); });
    }

    function sell() {
      const draw = () => put(view, html`<div class="grid lg:grid-cols-[1fr_1fr] gap-10 items-start"><div><h3 class="h3 !text-[26px]">${st.done ? 'Sold out, and not one seat more' : 'Your page is live'}</h3>
          <p class="muted mt-3">${st.done ? `${plural(st.orders, 'order')} went through. ${plural(st.refused, 'buyer')} came too late and were told straight away, before paying.` : 'Now send a crowd at it. Every buyer wants one to four tickets, and they all press Buy in the same few seconds.'}</p>
          <div class="flex flex-wrap gap-3 mt-6">${st.done ? html`<button type="button" class="btn btn-volt" data-next>Open the doors</button>` : html`<button type="button" class="btn btn-volt" data-rush ${timer ? html`disabled` : ''}>${timer ? 'Selling' : `Send ${fmtNum(Math.max(200, Math.round(capAll() * .9)))} buyers at once`}</button>`}</div></div>
        <div class="grid gap-6">${st.tiers.map((t, i) => html`<div><div class="flex justify-between mb-2"><span class="font-semibold">${t.name || 'Ticket'}</span><span class="num">${fmtNum(st.sold[i])} of ${fmtNum(t.cap)} sold</span></div><div class="meter volt" style="height:12px"><i style="width:${(st.sold[i] / t.cap) * 100}%"></i></div></div>`)}
          <dl class="grid grid-cols-3 gap-4 m-0 pt-5 border-t border-white/10">${[['Orders', fmtNum(st.orders)], ['Turned away', fmtNum(st.refused)], ['Oversold', '0']].map(([k, v]) => html`<div><dt class="muted small">${k}</dt><dd class="m-0 text-[30px] font-semibold num leading-tight">${v}</dd></div>`)}</dl></div></div>`);
      draw();
      view.onclick = (e) => {
        if (e.target.closest('[data-next]')) { view.onclick = null; go(2); return; }
        if (!e.target.closest('[data-rush]') || timer) return;
        // Enough buyers to sell out, however big the room is.
        const CROWD = Math.max(200, Math.round(capAll() * .9)), batch = Math.max(3, Math.round(CROWD / 66)); let n = 0; clearInterval(timer);
        const pick = () => { let r = Math.random() * capAll(); return Math.max(0, st.tiers.findIndex((t) => (r -= t.cap) < 0)); };
        timer = setInterval(() => {
          for (let k = 0; k < batch && n < CROWD; k++, n++) {
            const i = pick(), want = 1 + ((Math.random() * 4) | 0), left = st.tiers[i].cap - st.sold[i];
            if (want <= left) { st.sold[i] += want; st.orders++; st.waves.push(want); } else st.refused++;
          }
          if (n >= CROWD) {
            clearInterval(timer); timer = 0;
            // The last single seats go to the last single buyers.
            st.tiers.forEach((t, i) => { const left = t.cap - st.sold[i]; if (left > 0) { st.sold[i] = t.cap; st.orders += left; st.refused = Math.max(0, st.refused - left); } });
            st.done = true; reached = Math.max(reached, 2); steps();
          }
          draw();
        }, 45);
        draw();
      };
    }

    function check(result) {
      const total = soldAll();
      put(view, html`<div class="grid md:grid-cols-[264px_1fr] gap-10 items-center"><div>${ENTRA.gatePhone(result, html`<div class="border-2 border-volt rounded-2xl" style="width:170px;height:170px"></div>`)}</div><div>
        <h3 class="h3 !text-[26px]">Scan with any phone</h3><p class="muted mt-3">Give each door its own staff sign-in. They can scan and nothing else, so nobody at the gate sees your sales or your bank details.</p>
        <div class="mt-6"><div class="flex justify-between mb-2"><span class="font-semibold">Inside</span><span class="num">${fmtNum(st.inside)} of ${fmtNum(total)}</span></div><div class="meter volt" style="height:12px"><i style="width:${total ? (st.inside / total) * 100 : 0}%"></i></div></div>
        <div class="flex flex-wrap gap-3 mt-7"><button type="button" class="btn btn-volt" data-in>Scan the next guest</button><button type="button" class="btn btn-ghost" data-dup>Try a copied ticket</button><button type="button" class="btn btn-ghost" data-void>Try a refunded ticket</button></div>
        <button type="button" class="link mt-6" data-next>The show is over, show me the money</button></div></div>`);
      view.onclick = (e) => {
        const hit = (s) => e.target.closest(s);
        if (hit('[data-in]')) { if (st.inside < total) st.inside = Math.min(total, st.inside + 1); check({ ok: true, title: 'VALID', text: (() => { let k = st.inside; const i = st.sold.findIndex((s) => (k -= s) <= 0); return st.tiers[Math.max(0, i)].name; })() }); }
        else if (hit('[data-dup]')) check({ ok: false, title: 'USED', text: 'Someone already came in with this ticket at 7:42 pm.' });
        else if (hit('[data-void]')) check({ ok: false, title: 'REFUNDED', text: 'This ticket was refunded and no longer works.' });
        else if (hit('[data-next]')) { view.onclick = null; go(3); }
      };
    }

    let payer = st.payer || 'buyer';
    function paid() {
      // Added up as single-ticket orders, so the card fee is never understated.
      const rate = st.rate || RATE, t = { total: 0, entra: 0, stripe: 0, receive: 0 };
      st.tiers.forEach((x, i) => { const m = moneyFor(rate, x.price * 100, 1, payer); for (const k of Object.keys(t)) t[k] += m[k] * st.sold[i]; });
      const row = (l, r, big) => html`<div class="flex justify-between gap-5 py-3.5 border-b border-white/10 ${big ? 'text-[22px] font-semibold text-white' : ''}"><span>${l}</span><span class="num whitespace-nowrap">${r}</span></div>`;
      put(view, html`<div class="grid lg:grid-cols-2 gap-10 items-start"><div><h3 class="h3 !text-[26px]">The money is already yours</h3><p class="muted mt-3">Every payment goes straight into your own Stripe account. Stripe sends it on to your bank.</p>
        <div class="mt-6"><div class="label">Who pays the fees?</div><div class="seg">${[['buyer', 'Buyers, on top'], ['organizer', 'I pay them']].map(([k, l]) => html`<button type="button" data-payer="${k}" aria-pressed="${payer === k}">${l}</button>`)}</div></div>
        <div class="flex flex-wrap gap-3 mt-8"><a class="btn btn-volt" href="/merchant/login?new=1">Start selling</a><button type="button" class="btn btn-ghost" data-go="0">Start over</button></div></div>
        <div>${row('Paid by buyers', fmtRM(t.total))}${row(html`<span class="muted">Stripe's card fee</span>`, '-' + fmtRM(t.stripe))}${row(html`<span class="muted">ENTRA, ${feeText(rate)} per ticket</span>`, '-' + fmtRM(t.entra))}${row('You receive', fmtRM(t.receive), true)}</div></div>`);
      view.onclick = (e) => { const b = e.target.closest('[data-payer]'); if (b) { payer = b.dataset.payer; paid(); } };
    }
    on(host, 'click', '[data-go]', (b) => { const n = Number(b.dataset.go); if (n !== step && n <= reached) { view.onclick = null; view.oninput = null; go(n); } });
    go(seed ? 1 : 0);
  }

  ENTRA.sampleDate = soon;
  ENTRA.organizerFlow = organizer;
  ENTRA.demo = function (host, side) {
    put(host, html`<div class="seg" role="tablist" aria-label="Choose a side"><button type="button" role="tab" data-side="buyer">Buying a ticket</button><button type="button" role="tab" data-side="organizer">Running the event</button></div>
      <div class="card !rounded-[22px] p-5 sm:p-8 mt-5" data-stage></div><p class="muted small mt-4 mb-0">A sample event on the Premium plan, with sample numbers. Nothing here is real, and nothing is charged.</p>`);
    const show = (s) => {
      ENTRA.$$('[data-side]', host).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.side === s)));
      const old = $('[data-stage]', host), stage = old.cloneNode(false); old.replaceWith(stage); // drops old listeners
      if (s === 'buyer') ENTRA.buyerFlow(stage, sample(), { compact: true }); else organizer(stage);
    };
    on(host, 'click', '[data-side]', (b) => show(b.dataset.side));
    show(side === 'organizer' ? 'organizer' : 'buyer');
  };
})();
