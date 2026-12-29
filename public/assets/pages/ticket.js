/* ENTRA: one order, or everything a buyer has */
(function () {
  'use strict';
  const { $, html, put, on, qs, store, api, session, toast, busy, download, fmtRM, fmtDateTime, plural, EMAIL_RE } = ENTRA;
  const host = $('#tickets'), id = qs('order_id'), token = qs('t') || '';
  const link = `order_id=${encodeURIComponent(id || '')}&t=${encodeURIComponent(token)}`;
  const box = (inner) => put(host, html`<section class="wrap pt-14 pb-8">${inner}</section>`);
  const note = (title, text, buttons) => box(html`<div class="max-w-[620px]"><h1 class="h1 !text-[clamp(32px,5vw,48px)]">${title}</h1><p class="lead mt-4">${text}</p><div class="flex flex-wrap gap-3 mt-8">${buttons}</div></div>`);
  const FIND = html`<a class="btn btn-volt" href="/discover">Find events</a>`;

  function calendar(ev) {
    const f = (d) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, ''), t = (s) => String(s || '').replace(/([\\;,])/g, '\\$1').replace(/\n/g, '\\n');
    ENTRA.saveBlob(new Blob([['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ENTRA//Tickets//EN', 'BEGIN:VEVENT', `UID:${id}@entra.sbs`, `DTSTAMP:${f(Date.now())}`, `DTSTART:${f(ev.event_date)}`, `DTEND:${f(+new Date(ev.event_date) + 3 * 36e5)}`, `SUMMARY:${t(ev.title)}`, `LOCATION:${t([ev.venue, ev.city].filter(Boolean).join(', '))}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')], { type: 'text/calendar' }), 'event.ics');
  }

  function paid(d) {
    const ev = d.event, o = d.order, line = (l, r, c) => html`<div class="flex justify-between gap-4 ${c || ''}"><span>${l}</span><span class="num whitespace-nowrap">${r}</span></div>`;
    document.title = `${ev.title}. ENTRA`;
    box(html`${ev.status === 'cancelled' && html`<div class="notice notice-signal mb-8">The organizer cancelled this event. Your refund is on its way.</div>`}
      <h1 class="h1 !text-[clamp(32px,5vw,52px)]" style="overflow-wrap:anywhere">${ev.title}</h1><p class="lead mt-3">${fmtDateTime(ev.event_date)}${ev.venue && `. ${[ev.venue, ev.city].filter(Boolean).join(', ')}`}</p>
      <div class="flex flex-wrap gap-3 mt-7 no-print"><button type="button" class="btn btn-volt" data-pdf>Download ${d.tickets.length > 1 ? 'tickets' : 'ticket'} (PDF)</button><button type="button" class="btn btn-ghost" data-receipt>Receipt</button>${ev.event_date && html`<button type="button" class="btn btn-ghost" data-cal>Add to calendar</button>`}</div>
      <p class="muted mt-5">Also sent to ${o.buyer_email}. Each ticket lets one person in, once.</p>
      <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6 mt-8">${d.tickets.map((t, i) => ENTRA.pass(t, ev, i, d.tickets.length))}</div>
      <div class="max-w-[440px] mt-14"><h2 class="h3 mb-4">What you paid</h2><div class="grid gap-2">${o.items.map((l) => line(`${l.tier_name} x ${l.qty}`, fmtRM(l.line_total_sen)))}${o.discount_cents > 0 && line(`Promo ${o.promo_code}`, fmtRM(-o.discount_cents))}${o.buyer_fee_cents > 0 && line(html`<span class="muted">${o.fee_label || 'Booking fee'}</span>`, fmtRM(o.buyer_fee_cents))}<hr class="rule my-2"/>${line('Total', fmtRM(o.total_cents), 'font-semibold text-white')}</div><p class="muted small mt-4">Receipt ${o.receipt}</p></div>`);
    ENTRA.drawCodes(host).catch(() => toast('The QR codes did not load. The codes underneath still work.', 'signal'));
    on(host, 'click', '[data-pdf]', (b) => busy(b, 'Preparing', () => download('checkout?action=ticket-pdf&' + link, 'entra-tickets.pdf')));
    on(host, 'click', '[data-receipt]', (b) => busy(b, 'Preparing', () => download('checkout?action=receipt-pdf&' + link, `${o.receipt}.pdf`)));
    on(host, 'click', '[data-cal]', () => calendar(ev));
  }

  async function order() {
    const read = () => api('checkout?action=status&check=1&' + link);
    let d;
    try { d = await read(); } catch (e) { note('We could not open these tickets', e.message, html`<a class="btn btn-volt" href="/ticket">Find my tickets</a><a class="btn btn-ghost" href="/contact?type=support">Get help</a>`); return; }
    const isPending = (x) => !!x && (x.status === 'held' || x.processing === true);
    let attempt = 0;
    const maxAttempts = 70; // ~3.5 minutes at 3s intervals

    while (isPending(d) && attempt < maxAttempts) {
      const bankLikely = attempt >= 4 || d.processing === true;
      box(html`<div class="max-w-[620px]">
        <div class="loading"><span class="spin"></span><div>
          <p class="text-white text-[20px] font-semibold m-0">${bankLikely ? 'Waiting for bank confirmation' : 'Confirming your payment'}</p>
          <p class="mt-2 mb-0">${bankLikely
            ? 'If you paid with FPX or online banking, your bank is still confirming. You can safely close this page — your tickets will also arrive by email as soon as payment clears.'
            : 'This usually takes a few seconds.'}</p>
        </div></div>
        <div class="flex flex-wrap gap-3 mt-8">
          <button type="button" class="btn btn-volt" id="check-now">Check payment status now</button>
          <a class="btn btn-ghost" href="/ticket">My tickets</a>
        </div>
        <p class="muted small mt-4">Order ${d.order && d.order.id ? d.order.id.slice(0, 8) : ''} · ${d.order ? d.order.buyer_email : ''}</p>
      </div>`);
      let wake = null;
      const btn = $('#check-now');
      if (btn) btn.onclick = () => { if (wake) wake(); };
      const waitMs = attempt < 3 ? 2000 : 3000;
      await new Promise((r) => { wake = r; setTimeout(() => { wake = null; r(); }, waitMs); });
      attempt++;
      d = await read().catch(() => d);
    }

    if (d.status !== 'held' && !d.processing) store.set('hold:' + d.event.id, null);

    if (isPending(d)) {
      note('Still waiting for your bank', `If your payment goes through, the tickets will arrive at ${d.order.buyer_email}. If it does not, you will not be charged.`, html`<button type="button" class="btn btn-volt" id="again">Check again</button><a class="btn btn-ghost" href="/contact?type=support">Get help</a>`);
      const a = $('#again'); if (a) a.onclick = () => location.reload();
      return;
    }

    if (d.status === 'paid') paid(d);
    else if (d.status === 'refunded') note('This order was refunded', `${fmtRM(d.order.total_cents)} is going back to the way you paid. Banks usually show it within 5 to 10 working days. The tickets no longer work.`, html`<a class="btn btn-ghost" href="/ticket">My tickets</a>${FIND}`);
    else if (d.status === 'cancelled') note('Payment was not completed', 'The checkout was cancelled and you were not charged. You can choose tickets again if seats are still available.', html`<a class="btn btn-volt" href="/event?slug=${encodeURIComponent(d.event.slug)}">Choose tickets again</a>${FIND}`);
    else note('Reservation ended before payment confirmed', 'We did not receive payment confirmation, and the seats went back on sale. If your bank account shows a deduction, contact support with your order link — we will sort it out.', html`<a class="btn btn-volt" href="/event?slug=${encodeURIComponent(d.event.slug)}">Choose tickets again</a><a class="btn btn-ghost" href="/contact?type=support">Get help</a>`);
    const a = $('#again'); if (a) a.onclick = () => location.reload();
  }

  async function wallet() {
    const s = await session();
    const finder = html`<form class="max-w-[520px] grid gap-4" id="find" novalidate><div><label class="label" for="f-email">Email you used to pay</label><input class="input" id="f-email" type="email" autocomplete="email" placeholder="you@example.com"/></div><button class="btn btn-volt w-max">Send my tickets again</button></form>`;
    if (!s) box(html`<h1 class="h1">Find your tickets</h1><p class="lead mt-4 max-w-[50ch]">No account needed. We will email you a link to every ticket for events that have not finished.</p><div class="mt-8">${finder}</div><p class="muted mt-8">Bought with an account? <a class="link" href="/login?next=/ticket">Sign in</a> to see everything here.</p>`);
    else {
      let list;
      try { list = (await api('checkout?action=my-orders')).orders; } catch (e) { note('We could not load your tickets', e.message, html`<a class="btn btn-volt" href="">Try again</a>`); return; }
      const now = Date.now() - 12 * 36e5, up = list.filter((o) => o.status === 'paid' && +new Date(o.events.event_date) > now), past = list.filter((o) => !up.includes(o));
      const row = (o) => html`<a class="card p-5 flex flex-wrap items-center justify-between gap-4 no-underline text-[color:var(--text)] hover:!border-lavender" href="/ticket?order_id=${o.id}"><div><div class="font-semibold text-[18px] text-white">${o.events.title}</div><div class="muted small mt-1">${fmtDateTime(o.events.event_date)}</div></div><div class="flex items-center gap-4">${o.status === 'refunded' ? html`<span class="badge badge-signal">Refunded</span>` : html`<span class="muted">${plural(o.admissions, 'ticket')}</span>`}<span class="btn btn-ghost btn-sm">Open</span></div></a>`;
      box(html`<div class="flex flex-wrap items-end justify-between gap-4"><h1 class="h1">My tickets</h1><button type="button" class="link small" id="out">Sign out ${s.user.email}</button></div>
        ${list.length ? html`<div class="grid gap-3 mt-9">${up.map(row)}</div>${past.length > 0 && html`<h2 class="h3 mt-12 mb-4">Past and refunded</h2><div class="grid gap-3">${past.map(row)}</div>`}` : html`<div class="panel p-10 mt-9"><h2 class="h3 !text-[22px]">No tickets on this account yet</h2><p class="muted mt-2 mb-6">Paid with a different email? We can send those tickets to it.</p>${finder}</div>`}`);
      $('#out').onclick = () => ENTRA.signOut('/');
    }
    const f = $('#find');
    if (f) f.addEventListener('submit', (e) => {
      e.preventDefault(); const email = $('#f-email').value.trim();
      if (!EMAIL_RE.test(email)) { toast('Enter your email address.', 'signal'); $('#f-email').focus(); return; }
      busy($('button', f), 'Sending', async () => { await api('public?action=resend-tickets', { body: { email } }); put(f, html`<div class="notice notice-volt">If ${email} has tickets for an upcoming event, they are on their way. Check your spam folder too.</div>`); });
    });
  }
  if (id) order(); else wallet();
})();
