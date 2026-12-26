/* ENTRA: the four steps before an organizer can sell */
(function () {
  'use strict';
  const { $, html, put, on, api, qs, store, toast, busy, plain, plural } = ENTRA;
  const STEPS = [['plan', 'Your plan'], ['profile', 'Business details'], ['identity', 'Identity'], ['stripe', 'Getting paid']];
  const TYPES = { individual: 'Just me', sole_prop: 'Sole proprietor', sdn_bhd: 'Sdn Bhd', enterprise: 'Larger company or public body' };
  let me = null, org = null, step = '', P = null, needs = 0;
  const TEST = (window.ENTRA_CONFIG || {}).PAYMENTS === 'test';
  const done = (k) => ({ plan: !!org.plan_chosen_at || org.plan_id !== 'free', profile: !!(org.name && org.business_type && org.industry), identity: org.identity_status === 'verified', stripe: org.stripe_charges_enabled })[k];
  const next = () => { const s = STEPS.find(([k]) => !done(k)); return s ? s[0] : 'finish'; };
  const TICK = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 12.500 5 5L20 6.500"/></svg>`;

  function draw(to) {
    step = to; history.replaceState(null, '', '?step=' + step);
    put('#steps', html`<ol class="list-none p-0 m-0 flex lg:grid gap-1 overflow-x-auto">${STEPS.map(([k, l], i) => html`<li><button type="button" data-step="${k}" ${k === step ? html`aria-current="step"` : ''} class="flex items-center gap-3 w-full text-left whitespace-nowrap rounded-[10px] px-3 py-2.5 border-0 font-[inherit] text-[15.5px] cursor-pointer ${k === step ? 'bg-white/10 text-white font-semibold' : 'bg-transparent text-lavender hover:text-white'}"><span class="grid place-items-center flex-none w-[26px] h-[26px] rounded-full text-[13px] font-semibold ${done(k) ? 'bg-volt text-ink' : 'border border-white/30'}">${done(k) ? TICK : i + 1}</span>${l}</button></li>`)}</ol>`);
    const cur = $('#steps [aria-current]'); if (cur && innerWidth < 1024) cur.scrollIntoView({ block: 'nearest', inline: 'center' });
    put('#step', ({ plan, profile, identity, stripe, finish })[step]());
    if (step === 'plan') wirePlan();
    const f = $('#step form'); if (f) f.addEventListener('submit', submit);
  }
  const head = (t, l) => html`<h1 class="h2">${t}</h1>${l && html`<p class="lead mt-3 max-w-[52ch] !text-[17px]">${l}</p>`}`;
  const input = (id, label, v, attrs, hint) => html`<div><label class="label" for="o-${id}">${label}</label><input class="input" id="o-${id}" value="${v || ''}" ${html([attrs || ''])}/>${hint && html`<p class="hint">${hint}</p>`}</div>`;
  const select = (id, label, opts, v) => html`<div><label class="label" for="o-${id}">${label}</label><select class="select" id="o-${id}"><option value="">Choose one</option>${opts.map(([k, l]) => html`<option value="${k}" ${String(k) === String(v) ? html`selected` : ''}>${l}</option>`)}</select></div>`;

  const profile = () => html`${head('Tell us who is selling', 'Buyers see the name. The rest helps us check your account.')}<form class="grid gap-5 mt-8 max-w-[620px]" novalidate>
    ${input('name', 'Business or organizer name', org.name, 'maxlength="120" autocomplete="organization"')}
    <div class="grid sm:grid-cols-2 gap-5">${select('type', 'You are', Object.entries(TYPES), org.business_type)}${input('ssm', 'SSM number, if registered', org.ssm_number, 'maxlength="40"')}${select('industry', 'You mostly organize', ENTRA.INDUSTRIES.map((i) => [i, i]), org.industry)}${select('volume', 'Tickets in a normal month', [[100, 'Under 100'], [500, '100 to 500'], [2000, '500 to 2,000'], [10000, '2,000 to 10,000'], [50000, 'More than 10,000']], org.expected_monthly_volume)}${input('phone', 'Phone', org.contact_phone, 'type="tel" maxlength="30" autocomplete="tel" placeholder="+60 12 345 6789"')}${input('web', 'Website or social page', org.website, 'maxlength="200" placeholder="https://"')}</div>
    <div><button class="btn btn-volt">Save and continue</button></div></form>`;
  const want = store.get('want') || {};
  const pick = { plan: want.plan === 'premium' ? 'premium' : 'free', period: want.period === 'month' ? 'month' : 'year' };
  const plan = () => (org.plan_id !== 'free' ? html`${head(`You are on ${me.plan.name}`, org.plan_id === 'premium' ? 'Everything is unlocked. Change or stop it any time under Plan.' : 'Your price is set in your contract.')}<button type="button" class="btn btn-volt mt-8" data-next>Continue</button>`
    : html`${head('Choose how you want to start', 'Both take payments, send tickets and scan them at the gate. You can change any time.')}<div class="mt-8 max-w-[620px]" id="pp"></div><div class="flex flex-wrap items-center gap-4 mt-7"><button type="button" class="btn btn-volt" id="pp-go"></button><a class="link" href="/contact?type=sales&topic=pricing" target="_blank" rel="noopener">Selling thousands of tickets? Talk to sales</a></div><p class="hint mt-6 max-w-[60ch]">Stripe also takes its own card fee, ${ENTRA.priceWords(P)['card.fee']} for Malaysian cards. For each event you decide who pays the fees: your buyers on top of the price, or you.</p>`);
  function wirePlan() {
    const go = $('#pp-go'); if (!go) return;
    const label = () => { go.textContent = pick.plan === 'free' ? 'Start on Free' : `Pay ${plain(pick.period === 'year' ? P.premium.yearly_price_cents : P.premium.monthly_price_cents)} and continue`; };
    ENTRA.planPicker($('#pp'), P, pick, label); label();
    go.onclick = () => (pick.plan === 'free'
      ? busy(go, 'Saving', async () => { org = (await api('merchant?action=choose-free', { body: {} })).org; store.set('want', null); draw(next()); })
      : busy(go, 'Opening payment', async () => { location.href = (await api('merchant?action=billing-checkout', { body: { interval: pick.period, from: 'onboarding' } })).url; await new Promise((r) => setTimeout(r, 8000)); }));
  }
  const identity = () => {
    const s = org.identity_status;
    return html`${head('Show us it is really you', 'You will take a photo of your MyKad, passport or driving licence on a secure Stripe page. ENTRA sees only the result, not the document.')}
      ${s === 'verified' ? html`<div class="notice notice-volt mt-8 max-w-[560px]">Your identity is confirmed.</div><button type="button" class="btn btn-volt mt-6" data-next>Continue</button>`
      : s === 'processing' ? html`<div class="notice mt-8 max-w-[560px] flex items-center gap-4"><span class="spin !w-5 !h-5 !border-2 flex-none"></span><span>Stripe is checking your document. This can take a few minutes, and you can carry on with the next step.</span></div><div class="flex flex-wrap gap-3 mt-6"><button type="button" class="btn btn-volt" data-to="stripe">Go to the next step</button><button type="button" class="btn btn-ghost" data-id>Start the check again</button></div>`
      : html`${s === 'requires_input' && html`<div class="notice notice-signal mt-8 max-w-[560px]">Stripe could not read that document. Try again in good light, with all four corners showing.</div>`}<div class="flex flex-wrap gap-3 mt-8"><button type="button" class="btn btn-volt" data-id>${s === 'requires_input' ? 'Try again' : 'Start the check'}</button><button type="button" class="btn btn-ghost" data-to="stripe">Do this later</button></div>`}
      <p class="hint mt-6 max-w-[60ch]">If the check is not available for you, carry on. We will verify you by hand before approving your account.</p>`;
  };
  const TESTING = html`<details class="card p-5 mt-7 max-w-[620px]"><summary class="font-semibold text-white cursor-pointer">Testing? Type these on Stripe's page</summary><dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 mt-4 mb-0 small">${[['Phone', '000 000 0000'], ['SMS code', '000 000'], ['Date of birth', '1 January 1901'], ['Address, line 1', 'address_full_match'], ['ID or registration number', '000000000'], ['Bank code', 'TESTMYKL'], ['Account number', '000123456000']].map(([a, b]) => html`<dt class="muted">${a}</dt><dd class="m-0 num select-all">${b}</dd>`)}</dl></details>`;
  const stripe = () => html`${head('Where should your money go?', 'Connect your own Stripe account, or let Stripe make one for you. It asks for your bank account and a few details, and takes about five minutes.')}
    <ul class="grid gap-3.5 mt-7 mb-0 p-0 list-none max-w-[60ch]">${['Buyers pay you directly. The money lands in your own Stripe account.', 'Stripe takes its card fee, ENTRA takes its fee, and the rest is yours.', 'Refunds and payment disputes come out of your Stripe balance, so keep enough in it until your event is over.'].map((t) => html`<li class="flex gap-3.5"><span class="text-volt mt-[7px]">${TICK}</span><span>${t}</span></li>`)}</ul>
    ${org.stripe_charges_enabled ? html`<div class="notice notice-volt mt-8 max-w-[560px]">Stripe is connected. You can take payments.${!org.stripe_payouts_enabled && ' Stripe has not opened payouts to your bank yet. It will email you if it needs anything.'}</div><button type="button" class="btn btn-volt mt-6" data-next>Continue</button>`
      : html`${org.stripe_account_id && html`<div class="notice mt-8 max-w-[560px]">${needs ? `Stripe still needs ${plural(needs, 'thing')} from you. Open it again to finish.` : 'Stripe is checking what you sent. This usually takes a few minutes.'}</div>`}<div class="flex flex-wrap gap-3 mt-8"><button type="button" class="btn btn-volt" data-pay>${org.stripe_account_id ? 'Continue with Stripe' : 'Connect with Stripe'}</button>${org.stripe_account_id && html`<button type="button" class="btn btn-ghost" data-check>Check again</button>`}</div>${TEST && TESTING}`}
    <p class="hint mt-6 max-w-[60ch]">Your bank details stay with Stripe. ENTRA never sees your account number.</p>`;
  const finish = () => html`${org.approval_status === 'approved' ? html`${head('You are ready to sell', 'Your account is approved. Create an event and press Publish.')}` : html`${head('All done. Now it is our turn.', 'A person checks every new account, usually within one working day. We will email you from merchant@entra.sbs.')}`}<div class="flex flex-wrap gap-3 mt-8"><a class="btn btn-volt" href="/merchant/events/new">Create an event</a><a class="btn btn-ghost" href="/merchant/dashboard">Go to my dashboard</a></div>`;

  const val = (id) => $('#o-' + id).value.trim();
  function submit(e) {
    e.preventDefault(); const b = $('#step form button');
    if (!val('name')) { toast('Enter your business or organizer name.', 'signal'); $('#o-name').focus(); return; }
    if (!val('type')) { toast('Choose what describes you.', 'signal'); $('#o-type').focus(); return; }
    if (!val('industry')) { toast('Choose what you mostly organize.', 'signal'); $('#o-industry').focus(); return; }
    busy(b, 'Saving', async () => { org = (await api('merchant?action=update-profile', { body: { name: val('name'), business_type: val('type'), ssm_number: val('ssm'), industry: val('industry'), expected_monthly_volume: val('volume'), contact_phone: val('phone'), website: val('web') } })).org; toast('Saved.', 'volt'); draw(next()); });
  }
  const leave = (b, action) => busy(b, 'Opening Stripe', async () => { location.href = (await api('merchant?action=' + action, { body: { from: 'onboarding' } })).url; await new Promise((r) => setTimeout(r, 8000)); });

  // Back from Stripe: ask a few times, because Stripe needs a moment to decide.
  async function settle(action, ok) {
    for (let i = 0; i < 6; i++) { try { const r = await api('merchant?action=' + action, { body: {} }); org = r.org; needs = r.needs || 0; } catch (e) { toast(e.message, 'signal'); return; } if (ok()) break; await new Promise((r) => setTimeout(r, 2500)); }
  }
  (async function () {
    try { [me, P] = await Promise.all([api('merchant?action=me'), ENTRA.loadPlans()]); } catch (e) { put('#step', html`<div class="notice notice-signal">${e.message}</div>`); return; }
    if (me.role !== 'owner') { location.replace(me.role === 'gate' ? '/scanner' : '/merchant/dashboard'); return; }
    org = me.org; ENTRA.account.from = 'onboarding'; ENTRA.account(me); ENTRA.supportFor({ email: me.user.email, org: org.name });
    if (!store.get('want') && me.user.want) Object.assign(pick, me.user.want);
    on(document.body, 'click', '[data-step]', (b) => draw(b.dataset.step)); on(document.body, 'click', '[data-to]', (b) => draw(b.dataset.to)); on(document.body, 'click', '[data-next]', () => draw(next()));
    on(document.body, 'click', '[data-id]', (b) => leave(b, 'create-identity-session')); on(document.body, 'click', '[data-pay]', (b) => leave(b, 'create-connect-link'));
    on(document.body, 'click', '[data-check]', (b) => busy(b, 'Checking', async () => { const r = await api('merchant?action=sync-connect', { body: {} }); org = r.org; needs = r.needs; toast(org.stripe_charges_enabled ? 'Stripe is connected.' : 'Stripe is not ready yet.', org.stripe_charges_enabled ? 'volt' : ''); draw('stripe'); }));
    if (qs('upgraded')) {
      put('#step', html`<div class="loading"><span class="spin"></span>Confirming your payment</div>`);
      try { await api('merchant?action=sync-billing', { body: { session_id: qs('upgraded') } }); me = await api('merchant?action=me'); org = me.org; ENTRA.account(me); store.set('want', null); if (me.plan.id === 'premium') toast('Welcome to Premium. Everything is unlocked.', 'volt'); } catch (e) { toast(e.message, 'signal'); }
      draw(done('plan') ? next() : 'plan'); return;
    }
    const back = qs('identity') ? 'identity' : qs('stripe') ? 'stripe' : '';
    if (back) { put('#step', html`<div class="loading"><span class="spin"></span>Checking with Stripe</div>`); if (back === 'identity') await settle('sync-identity', () => ['verified', 'requires_input'].includes(org.identity_status)); else await settle('sync-connect', () => org.stripe_charges_enabled); draw(done(back) ? next() : back); return; }
    if (org.identity_status === 'processing') api('merchant?action=sync-identity', { body: {} }).then((r) => { if (r.org.identity_status !== org.identity_status) { org = r.org; draw(step); } }).catch(() => {});
    draw(STEPS.some(([k]) => k === qs('step')) ? qs('step') : next());
  })();
})();
