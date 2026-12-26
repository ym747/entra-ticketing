/* ============================================================
   ENTRA: assets/plan.js
   Plans in the merchant area: the account label (Free, Premium,
   Enterprise), the plan picker used at sign-up and setup, and
   the "Move to Premium" window.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, api, busy, modal, store, feeText, plain, fmtRM, fmtNum, moneyFor, plural } = ENTRA;

  // The account label.
  const LOOK = { free: 'border border-white/35 text-white', premium: 'bg-volt text-ink', enterprise: 'bg-lavender text-ink' };
  ENTRA.tier = (plan) => html`<span class="inline-block rounded-[7px] px-2 py-[3px] text-[12.5px] font-semibold leading-none ${LOOK[plan.id] || LOOK.free}">${plan.name}</span>`;

  // Radio cards for Free and Premium, with a monthly or yearly switch.
  // st: { plan, period }. It is changed in place, then onChange runs.
  ENTRA.planPicker = function (host, P, st, onChange) {
    const { free, premium } = P, save = premium.monthly_price_cents * 12 - premium.yearly_price_cents;
    const card = (id, name, price, per, lines) => html`<label class="block rounded-[14px] border border-white/20 p-4 cursor-pointer has-[:checked]:border-volt has-[:checked]:bg-white/[.05] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-volt">
      <span class="flex items-start gap-3"><input type="radio" name="plan" value="${id}" class="mt-1.5 accent-[#E8FF5A] w-4 h-4 flex-none" ${st.plan === id ? html`checked` : ''}/><span class="flex-1 min-w-0"><span class="flex flex-wrap items-baseline justify-between gap-x-3"><b class="text-white text-[17px]">${name}</b><span><b class="text-white num">${price}</b> <span class="muted small">${per}</span></span></span>${lines.map((l) => html`<span class="muted small block mt-1">${l}</span>`)}</span></span></label>`;
    const draw = () => put(host, html`<fieldset class="border-0 p-0 m-0 grid gap-3"><legend class="sr-only">Plan</legend>
      ${card('free', 'Free', 'RM 0', 'a month', [`${feeText(free.rate)} per ticket sold. ${free.ticket_limit == null ? 'No ticket limit.' : `Up to ${fmtNum(free.ticket_limit)} tickets in total.`}`])}
      ${card('premium', 'Premium', plain(st.period === 'year' ? Math.round(premium.yearly_price_cents / 12) : premium.monthly_price_cents), 'a month', [`${feeText(premium.rate)} per ticket sold. Unlimited tickets, live sales, reports, promo codes and staff sign-ins.`, st.period === 'year' ? `Billed ${plain(premium.yearly_price_cents)} once a year.` : 'Billed every month. Stop whenever you like.'])}
      ${st.plan === 'premium' && html`<div class="seg justify-self-start" role="group" aria-label="How often to pay"><button type="button" data-period="month" aria-pressed="${st.period === 'month'}">Monthly</button><button type="button" data-period="year" aria-pressed="${st.period === 'year'}">Yearly${save > 0 ? `, save ${plain(save)}` : ''}</button></div>`}</fieldset>`);
    host.addEventListener('change', (e) => { if (e.target.name !== 'plan') return; st.plan = e.target.value; draw(); const r = $(`[value=${st.plan}]`, host); if (r) r.focus(); if (onChange) onChange(); });
    on(host, 'click', '[data-period]', (b) => { st.period = b.dataset.period; draw(); if (onChange) onChange(); });
    draw();
  };

  const rateOf = (me, p) => ({ bps: p.fee_bps, per_ticket: p.fee_fixed_cents, card_bps: me.fee_rate.card_bps, card_fixed: me.fee_rate.card_fixed });
  // What the last 30 days would have cost on Premium, plan included.
  ENTRA.premiumMath = function (me) {
    const p = me.plans.find((x) => x.id === 'premium'), s = me.summary, month = Math.round(p.yearly_price_cents / 12);
    const now = Number(s.fees30_cents), then = Math.ceil((Number(s.sales30_cents) * p.fee_bps) / 10000) + p.fee_fixed_cents * Number(s.tickets30) + month;
    const one = 5500, gap = moneyFor(me.fee_rate, one, 1).entra - moneyFor(rateOf(me, p), one, 1).entra;
    return { p, now, then, saves: now - then, even: gap > 0 ? Math.ceil(month / gap) : null, month };
  };

  ENTRA.upgrade = function (me, from) {
    const m = ENTRA.premiumMath(me), st = { period: 'year' }, p = m.p, save = p.monthly_price_cents * 12 - p.yearly_price_cents;
    const d = modal({ title: 'Move to Premium', body: html`<div data-in></div>` }), box = $('[data-in]', d);
    const compare = (l, a, b) => html`<tr><th scope="row" class="!font-normal !whitespace-normal !text-[color:var(--text)] !text-[15px]">${l}</th><td class="muted">${a}</td><td class="text-white font-semibold">${b}</td></tr>`;
    const draw = () => put(box, html`${m.saves > 0 && html`<div class="notice notice-volt mb-5">In the last 30 days you paid ENTRA ${fmtRM(m.now)}. On Premium it would have been ${fmtRM(m.then)}, plan included.</div>`}
      <table class="tbl"><thead><tr><th><span class="sr-only">What</span></th><th>${me.plan.name}, now</th><th>Premium</th></tr></thead><tbody>${compare('ENTRA fee, each ticket', feeText(me.fee_rate), feeText(rateOf(me, p)))}${compare('Tickets', me.ticket_limit == null ? 'Unlimited' : `${fmtNum(me.tickets_used)} of ${fmtNum(me.ticket_limit)} used`, 'Unlimited')}${compare('Live sales, analytics and reports', 'No', 'Yes')}${compare('Promo codes', 'No', 'Yes')}${compare('Manager, finance and gate sign-ins', 'No', 'Yes')}</tbody></table>
      <div class="flex flex-wrap items-center justify-between gap-4 mt-6"><div class="seg"><button type="button" data-p="month" aria-pressed="${st.period === 'month'}">Monthly</button><button type="button" data-p="year" aria-pressed="${st.period === 'year'}">Yearly${save > 0 ? `, save ${plain(save)}` : ''}</button></div><div class="text-right"><b class="text-[26px] text-white num">${plain(st.period === 'year' ? m.month : p.monthly_price_cents)}</b> <span class="muted">a month</span><div class="muted small">${st.period === 'year' ? `${plain(p.yearly_price_cents)} once a year` : 'Stop whenever you like'}</div></div></div>
      <button type="button" class="btn btn-volt btn-block mt-6" data-buy>Continue to payment</button><p class="hint text-center">${m.even ? `At RM 55 a ticket, Premium pays for itself after ${plural(m.even, 'ticket')} a month. ` : ''}You pay on Stripe's secure page.</p>`);
    draw();
    on(d, 'click', '[data-p]', (b) => { st.period = b.dataset.p; draw(); });
    on(d, 'click', '[data-buy]', (b) => busy(b, 'Opening payment', async () => { location.href = (await api('merchant?action=billing-checkout', { body: { interval: st.period, from } })).url; await new Promise((r) => setTimeout(r, 8000)); }));
  };

  // Puts the label in the header, and an Upgrade button for owners on Free.
  ENTRA.account = function (me) {
    if (!me.plan) return;
    const label = $('[data-tier]'); if (label) put(label, ENTRA.tier(me.plan));
    const can = me.role === 'owner' && me.plan.id === 'free';
    ENTRA.$$('[data-up]').forEach((el) => put(el, can && html`<button type="button" class="btn btn-volt btn-sm" data-upgrade>Upgrade</button>`));
    if (!ENTRA.account.on) { ENTRA.account.on = true; on(document.body, 'click', '[data-upgrade]', () => ENTRA.upgrade(ENTRA.account.me, ENTRA.account.from)); }
    ENTRA.account.me = me;
  };

  // After signing in, organizers on Free see the offer when it would help
  // them, and at most once every 14 days.
  ENTRA.offer = function (me) {
    if (me.role !== 'owner' || me.plan.id !== 'free' || Date.now() - (store.get('offered') || 0) < 14 * 864e5) return;
    const m = ENTRA.premiumMath(me);
    if (m.saves > 0 || (me.ticket_limit != null && me.tickets_used >= me.ticket_limit * .7)) { store.set('offered', Date.now()); ENTRA.upgrade(me); }
  };
})();
