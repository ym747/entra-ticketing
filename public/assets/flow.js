/* ============================================================
   ENTRA: assets/flow.js
   A walk through buying a ticket: choose, pay, ticket, gate.
   Used by the public demo with a sample event, and by the
   organizer's preview with their own event. Nothing is saved and
   nothing is charged.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, fmtRM, fmtTime, moneyFor, plural } = ENTRA;
  const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const sampleCode = () => Array.from({ length: 10 }, () => LETTERS[(Math.random() * LETTERS.length) | 0]).join('');

  // A numbered row of steps. Finished steps can be pressed to go back.
  ENTRA.steps = (names, now) => html`<ol class="flex flex-wrap gap-x-2 gap-y-2 list-none p-0 m-0" aria-label="Steps">${names.map((n, i) => html`<li><button type="button" data-go="${i}" ${i > now ? html`disabled` : ''} ${i === now ? html`aria-current="step"` : ''} class="flex items-center gap-2.5 rounded-lg px-3 py-2 text-[15px] border-0 font-[inherit] ${i === now ? 'bg-white/10 text-white font-semibold' : i < now ? 'bg-transparent text-lavender cursor-pointer hover:text-white' : 'bg-transparent text-lavender/50'}"><span class="grid place-items-center w-6 h-6 rounded-full text-[13px] font-semibold ${i < now ? 'bg-volt text-ink' : i === now ? 'bg-white text-ink' : 'border border-white/25'}">${i < now ? '✓' : i + 1}</span><span class="${i === now ? '' : 'max-sm:sr-only'}">${n}</span></button></li>`)}</ol>`;

  // A phone at the gate. `scan(kind)` returns { ok, title, text }.
  ENTRA.gatePhone = (result, inner) => html`<div class="mx-auto rounded-[34px] border-[7px] border-[#2A2352] bg-black overflow-hidden relative" style="width:264px;height:470px">
    <div class="absolute inset-0 grid place-items-center p-7" style="background:radial-gradient(circle at 50% 42%,#2b2550,#0b0816 75%)">${inner}</div>
    ${result && html`<div class="absolute inset-0 grid place-content-center text-center px-5" style="background:${result.ok ? '#E8FF5A' : result.warn ? '#FFB020' : '#FF4F5E'};color:${result.ok || result.warn ? '#07040F' : '#fff'}" role="status"><div class="font-semibold leading-none" style="font-size:46px;letter-spacing:-.04em">${result.title}</div><div class="mt-3 font-medium text-[15.5px] leading-snug">${result.text}</div></div>`}</div>`;

  // data: { event, availability }.  o: { compact, quiet }. `quiet` keeps the scroll position on the first draw.
  ENTRA.buyerFlow = function (host, data, o) {
    o = o || {};
    const ev = data.event, names = ['Choose', 'Pay', 'Ticket', 'Gate'];
    let drawn = false, step = 0, order = null, tickets = [], used = null, clock = 0;
    put(host, html`<div class="${o.compact ? '' : 'wrap pt-6'}" data-steps></div><div data-view class="${o.compact ? 'mt-7' : ''}"></div>`);
    const view = $('[data-view]', host);
    const box = (inner) => put(view, html`<div class="${o.compact ? '' : 'wrap py-10'}">${inner}</div>`);

    function go(n) {
      step = n; clearInterval(clock); put($('[data-steps]', host), ENTRA.steps(names, step));
      [choose, pay, ticket, gate][n]();
      if (!o.compact && !(o.quiet && !drawn)) scrollTo({ top: 0 });
      drawn = true;
    }
    function choose() {
      order = null; used = null;
      const page = ENTRA.eventPage(view, data, { compact: o.compact, cta: 'Reserve and pay', email: 'you@example.com', onCheckout: async (c) => {
        await new Promise((r) => setTimeout(r, 450));
        const sub = c.selected.reduce((s, a) => s + a.qty * a.price_cents, 0);
        order = { ...c, sub, ...moneyFor(ev.fee_rate, sub, c.tickets, ev.fee_payer), until: Date.now() + (ev.hold_minutes || 10) * 60e3 };
        // Seats go to the tickets of their own type, in the order they were chosen.
        const left = [...c.chosen], nameOf = (id) => (data.availability.find((a) => a.id === id) || {}).name;
        tickets = c.selected.flatMap((a) => (a.includes && a.includes.length ? a.includes.flatMap((x) => { const m = /^(\d+) x (.*)$/.exec(x); return Array(Number(m[1]) * a.qty).fill(m[2]); }) : Array(a.qty).fill(a.name))).map((name) => { const code = sampleCode(), at = left.findIndex((x) => nameOf(x.tier_id) === name), mine = at < 0 ? null : left.splice(at, 1)[0]; return { tier_name: name, seat_label: mine && mine.label, code, qr_hash: 'ENTRA SAMPLE ' + code, status: 'valid' }; });
        go(1);
      } });
      const first = data.availability.find((a) => a.seated && a.available > 1) || data.availability.find((a) => a.available > 1) || data.availability.find((a) => a.available > 0);
      if (o.compact && first) page.select(first.id, 2 * (first.admits || 1) <= ev.max_tickets_per_order ? 2 : 1);
    }
    function pay() {
      const total = order.total;
      box(html`<div class="grid md:grid-cols-2 rounded-[20px] overflow-hidden max-w-[860px] mx-auto">
        <div class="bg-midnight p-8"><p class="muted m-0">Pay for ${plural(order.tickets, 'ticket')}</p><p class="text-[42px] font-semibold leading-tight text-white m-0 num">${fmtRM(total)}</p>
          <div class="grid gap-2.5 mt-7 text-[15px]">${order.selected.map((a) => html`<div class="flex justify-between gap-4"><span>${a.name} x ${a.qty}</span><span class="num">${fmtRM(a.qty * a.price_cents)}</span></div>`)}${order.buyer_fee > 0 && html`<div class="flex justify-between gap-4"><span class="muted">${ev.fee_label || 'Booking fee'}</span><span class="num">${fmtRM(order.buyer_fee)}</span></div>`}</div>
          <p class="mt-8 mb-0 small"><span class="badge badge-volt num" data-clock></span> <span class="muted">Nobody else can buy these seats.</span></p></div>
        <div class="bg-paper text-ink p-8"><div class="grid gap-3"><div class="rounded-lg border border-black/20 bg-white px-4 py-3"><div class="text-[13px] text-black/60">Card</div><div class="font-medium num">4242 4242 4242 4242</div></div>
          <div class="grid grid-cols-2 gap-3"><div class="rounded-lg border border-black/20 bg-white px-4 py-3"><div class="text-[13px] text-black/60">Expiry</div><div class="font-medium">12 / 34</div></div><div class="rounded-lg border border-black/20 bg-white px-4 py-3"><div class="text-[13px] text-black/60">CVC</div><div class="font-medium">123</div></div></div>
          <button type="button" class="btn btn-block !bg-ink !text-white hover:!bg-midnight mt-1" data-pay>Pay ${fmtRM(total)}</button></div>
          <p class="text-[14px] text-black/60 mt-4 mb-0">This is a preview, so nothing is charged. On the live site this step is Stripe's own page, and ENTRA never sees the card number.</p></div></div>`);
      const tick = () => { const left = Math.max(0, order.until - Date.now()), el = $('[data-clock]', view); if (el) el.textContent = `Kept for ${Math.floor(left / 60e3)}:${String(Math.floor((left % 60e3) / 1e3)).padStart(2, '0')}`; };
      tick(); clock = setInterval(tick, 1000);
    }
    function ticket() {
      box(html`<div class="flex flex-wrap items-end justify-between gap-5 mb-7"><div><h3 class="h3 !text-[26px]">Your tickets are ready</h3><p class="muted mt-1 mb-0">Buyers also get them by email as a PDF, with a receipt.</p></div><div class="flex flex-wrap gap-3"><a class="btn btn-ghost" href="/assets/sample-ticket.pdf" target="_blank" rel="noopener">See a sample PDF</a><button type="button" class="btn btn-volt" data-go-gate>Go to the gate</button></div></div>
        <div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-5" style="--hole:${o.compact ? 'var(--ink2)' : 'var(--ink)'}">${tickets.slice(0, 6).map((t, i) => ENTRA.pass(t, ev, i, tickets.length))}</div>${tickets.length > 6 && html`<p class="muted mt-5">And ${tickets.length - 6} more.</p>`}`);
      ENTRA.drawCodes(view);
    }
    function gate(result) {
      const t = tickets[0];
      box(html`<div class="grid md:grid-cols-2 gap-10 items-center max-w-[860px] mx-auto"><div>${ENTRA.gatePhone(result, html`<div class="bg-white p-3 rounded-lg" style="width:170px;height:170px" data-qr="${t.qr_hash}" id="gate-qr"></div>`)}</div>
        <div><h3 class="h3 !text-[26px]">One ticket, one entry</h3><p class="muted mt-3">Staff scan the QR with any phone, or type the code <b class="text-white num">${t.code.slice(0, 5)} ${t.code.slice(5)}</b> if a screen is cracked. The second scan of the same ticket is always refused.</p>
        <div class="flex flex-wrap gap-3 mt-6"><button type="button" class="btn btn-volt" data-scan>${used ? 'Scan it again' : 'Scan this ticket'}</button><button type="button" class="btn btn-ghost" data-go="0">Start over</button></div></div></div>`);
      const el = $('#gate-qr', view); if (el) ENTRA.qr(el, t.qr_hash, 146);
    }
    on(host, 'click', '[data-go]', (b) => { const n = Number(b.dataset.go); if (n < step) go(n); });
    on(host, 'click', '[data-pay]', (b) => ENTRA.busy(b, 'Paying', async () => { await new Promise((r) => setTimeout(r, 700)); go(2); }));
    on(host, 'click', '[data-go-gate]', () => go(3));
    on(host, 'click', '[data-scan]', () => {
      if (!used) { used = new Date().toISOString(); gate({ ok: true, title: 'VALID', text: tickets[0].tier_name }); }
      else gate({ ok: false, title: 'USED', text: `This ticket already came in at ${fmtTime(used)}.` });
    });
    go(0);
  };
})();
