/* ENTRA: pricing page. Prices come from the plans table. */
(async function () {
  'use strict';
  const { $, $$, html, put, on, fmtRM, fmtNum, moneyFor, feeText, plain, plural, loadPlans } = ENTRA;
  const P = await loadPlans(), pm = P.premium, month = Math.round(pm.yearly_price_cents / 12), save = pm.monthly_price_cents * 12 - pm.yearly_price_cents;

  // ---------- monthly or yearly ----------
  const seg = $('#period');
  function period(p) {
    $$('button', seg).forEach((b) => { const pick = b.dataset.period === p; b.setAttribute('aria-pressed', String(pick)); b.className = `border-0 rounded-[8px] px-3.5 py-2 text-[14.5px] font-medium cursor-pointer font-[inherit] ${pick ? 'bg-ink text-white' : 'bg-transparent text-black/70'}`; });
    $('#premium-price').textContent = plain(p === 'year' ? month : pm.monthly_price_cents);
    $('#period-note').textContent = p === 'year' ? `${plain(pm.yearly_price_cents)} once a year.${save > 0 ? ` You save ${plain(save)} vs ${plain(pm.monthly_price_cents)}/month.` : ''}` : 'Paid every month. Stop whenever you like.';
    $('#go-premium').href = `/merchant/login?plan=premium&period=${p}`;
  }
  seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) period(b.dataset.period); });
  period('year');

  // ---------- calculator ----------
  let plan = 'premium', payer = 'buyer', price = 55, qty = 300;
  const cap = P.free.ticket_limit == null ? Infinity : P.free.ticket_limit, seg2 = (id, list) => html`<div class="seg" id="${id}">${list.map(([k, l]) => html`<button type="button" data-k="${k}">${l}</button>`)}</div>`;
  put('#calc', html`<form class="grid gap-8 content-start"><div class="flex flex-wrap gap-x-8 gap-y-6"><div><div class="label">Plan</div>${seg2('k-plan', [['free', 'Free'], ['premium', 'Premium']])}</div><div><div class="label">Who pays the fees?</div>${seg2('k-payer', [['buyer', 'Buyers'], ['organizer', 'I do']])}</div></div>
    <div><label class="label flex justify-between" for="k-price"><span>Ticket price</span><b class="text-white num" id="k-price-v"></b></label><input type="range" id="k-price" min="10" max="500" step="5" value="${price}"/></div>
    <div><label class="label flex justify-between" for="k-qty"><span>Tickets sold in a month</span><b class="text-white num" id="k-qty-v"></b></label><input type="range" id="k-qty" min="10" max="5000" step="10" value="${qty}"/></div></form><div id="k-out" aria-live="polite"></div>`);
  function draw() {
    const cents = price * 100, m = moneyFor(P[plan].rate, cents, 1, payer), other = moneyFor(P[plan === 'free' ? 'premium' : 'free'].rate, cents, 1, payer), n = plan === 'free' ? Math.min(qty, cap) : qty, over = plan === 'free' && qty > cap, w = (x) => `${(x / m.total) * 100}%`;
    for (const [id, v] of [['#k-plan', plan], ['#k-payer', payer]]) $$('button', $(id)).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === v)));
    $('#k-price-v').textContent = fmtRM(cents); $('#k-qty-v').textContent = fmtNum(qty);
    const row = (l, r, note) => html`<div class="flex justify-between gap-5 py-3 border-b border-white/10"><span>${l}${note && html`<span class="muted small block">${note}</span>`}</span><span class="num font-semibold whitespace-nowrap">${r}</span></div>`;
    const key = (c, t) => html`<span class="flex items-center gap-2"><i class="w-3 h-3 rounded-[3px]" style="background:${c}"></i>${t}</span>`, gap = Math.abs(other.entra - m.entra), total = m.receive * n - (plan === 'premium' ? month : 0);
    put('#k-out', html`<p class="muted m-0">You receive, for each ticket</p><p class="text-[clamp(38px,6vw,56px)] font-semibold tracking-[-.04em] leading-tight text-white m-0 num">${fmtRM(m.receive)}</p>
      <div class="flex gap-[3px] mt-5" role="img" aria-label="${fmtRM(m.receive)} to you, ${fmtRM(m.stripe)} to Stripe, ${fmtRM(m.entra)} to ENTRA"><div class="h-[28px] rounded-[4px]" style="background:#E8FF5A;width:${w(m.receive)}"></div><div class="h-[28px] rounded-[4px]" style="background:#7C8CFF;width:${w(m.stripe)}"></div><div class="h-[28px] rounded-[4px]" style="background:#B9B2F0;width:${w(m.entra)}"></div></div>
      <div class="flex flex-wrap gap-x-7 gap-y-2 mt-3 mb-6 small">${key('#E8FF5A', 'You')}${key('#7C8CFF', 'Stripe')}${key('#B9B2F0', 'ENTRA')}</div>
      ${row('Buyer pays', fmtRM(m.total), payer === 'buyer' ? `${fmtRM(cents)} and a ${fmtRM(m.buyer_fee)} booking fee` : 'Exactly your price')}${row('Stripe', fmtRM(m.stripe), 'Malaysian card')}${row('ENTRA', fmtRM(m.entra), feeText(P[plan].rate))}${row(`To you for ${plural(n, 'ticket')}`, fmtRM(total), plan === 'premium' ? `After ${plain(month)} for the plan, paid yearly` : over ? `Free stops at ${fmtNum(cap)} tickets in total` : false)}
      <p class="mt-5 mb-0 ${plan === 'free' ? 'text-white' : 'muted'}">${gap === 0 ? 'ENTRA takes the same fee on both plans for this ticket price.' : plan === 'free' ? `On Premium, ENTRA takes ${fmtRM(gap)} less from this ticket. That covers the yearly plan rate after ${plural(Math.ceil(month / gap), 'ticket')} a month.` : `That is ${fmtRM(gap)} less per ticket for ENTRA than on Free (${fmtRM(gap * n)} on ${plural(n, 'ticket')}).`}</p>`);
  }
  on($('#calc'), 'click', '#k-plan button', (b) => { plan = b.dataset.k; draw(); });
  on($('#calc'), 'click', '#k-payer button', (b) => { payer = b.dataset.k; draw(); });
  $('#k-price').addEventListener('input', (e) => { price = Number(e.target.value); draw(); });
  $('#k-qty').addEventListener('input', (e) => { qty = Number(e.target.value); draw(); });
  draw();
})();
