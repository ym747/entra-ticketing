/* ============================================================
   ENTRA: the organizer's dashboard
   ============================================================ */
(function () {
  'use strict';
  const { $, $$, html, put, on, api, store, toast, busy, ask, modal, download, saveCSV, fmtRM, fmtShort, fmtNum, fmtDate, fmtDateTime, plural, feeText, plain, qs, TZ, seats: SEATS } = ENTRA;
  let me = null, tab = '';
  const view = $('#view');
  // key, name, plan switch, who sees it besides the owner
  const M = ['manager'], F = ['finance'], MF = ['manager', 'finance'];
  const TABS = [['home', 'Home', null, MF], ['events', 'Events', null, M], ['live', 'Live sales', 'analytics', MF], ['orders', 'Orders', null, MF], ['ledger', 'Ledger', null, F], ['money', 'Money', null, F], ['analytics', 'Analytics', 'analytics', MF], ['reports', 'Reports', 'reports', MF],
    ['promos', 'Promo codes', 'promo_codes', M], ['venues', 'Venues', null, M], ['team', 'Team', 'staff', []], ['plan', 'Plan', null, []], ['settings', 'Settings', null, []]];
  const sees = (t) => me.role === 'owner' || t[3].includes(me.role), edits = () => me.role !== 'finance';
  const ROLES = { manager: ['Manager', 'Events, orders, guests and reports'], finance: ['Finance', 'Orders, refunds, reports, money and the ledger'], gate: ['Gate staff', 'The scanner, and nothing else'] };
  const LIVE = { live: ['badge-volt', 'On sale'], draft: ['badge-muted', 'Draft'], pending_review: ['badge-lav', 'In review'], paused: ['badge-signal', 'Paused'], hidden: ['badge-signal', 'Hidden by ENTRA'], cancelled: ['badge-muted', 'Cancelled'] };
  const badge = (s) => html`<span class="badge ${LIVE[s][0]}">${LIVE[s][1]}</span>`;
  const title = (t, right) => html`<div class="flex flex-wrap items-center justify-between gap-4 mb-7"><h1 class="h2">${t}</h1>${right && html`<div class="flex flex-wrap gap-3">${right}</div>`}</div>`;
  const wait = () => put(view, html`<div class="loading"><span class="spin"></span></div>`);
  const empty = (h, t, b) => html`<div class="panel p-9 sm:p-12"><h2 class="h3 !text-[22px]">${h}</h2><p class="muted mt-2 max-w-[56ch] ${b ? 'mb-6' : 'mb-0'}">${t}</p>${b}</div>`;
  const has = (f) => !!me.features[f];
  const cap = (ev) => ev.tiers.reduce((n, t) => n + t.capacity, 0);
  const sold = (ev) => ev.tiers.reduce((n, t) => n + (t.sold_count || 0), 0);
  const sum = (id) => me.summary.events[id] || { orders: 0, tickets: 0, sales_cents: 0, net_cents: 0, checked_in: 0 };
  const reload = async () => { me = await api('merchant?action=me'); side(); ENTRA.account(me); };
  const priceOf = (k) => me.plans.find((p) => p.id === 'premium')[k];
  const eventOptions = (pick, all) => html`${all && html`<option value="">${all}</option>`}${me.events.map((e) => html`<option value="${e.id}" ${e.id === pick ? html`selected` : ''}>${e.title}</option>`)}`;

  // ---------- side menu ----------
  function side() {
    const show = TABS.filter(sees);
    put('#side', html`<div class="lg:mb-6 mb-4">${me.workspaces.length > 1 ? html`<label class="sr-only" for="ws">Workspace</label><select class="select input-sm" id="ws">${me.workspaces.map((w) => html`<option value="${w.id}" ${w.id === me.org.id ? html`selected` : ''}>${w.name}</option>`)}</select>` : html`<div class="font-semibold text-white text-[17px] truncate">${me.org.name}</div>`}<div class="flex items-center gap-2.5 mt-2">${ENTRA.tier(me.plan)}${ROLES[me.role] && html`<span class="muted small">${ROLES[me.role][0]}</span>`}</div></div>
      <nav aria-label="Dashboard" class="flex lg:grid gap-1 overflow-x-auto -mx-[22px] px-[22px] lg:mx-0 lg:px-0 pb-2">${show.map(([k, l, f]) => html`<a href="#${k}" ${k === tab ? html`aria-current="page"` : ''} class="flex items-center justify-between gap-3 whitespace-nowrap no-underline rounded-[9px] px-3 py-2 text-[15.5px] ${k === tab ? 'bg-white/10 text-white font-semibold' : 'text-lavender hover:text-white hover:bg-white/5'}">${l}${f && !has(f) && html`<span class="badge badge-lav !text-[12px] !py-[3px]">Premium</span>`}</a>`)}</nav>`);
    const ws = $('#ws'); if (ws) ws.onchange = () => { store.set('org', ws.value); location.reload(); };
    const cur = $('#side [aria-current]'); if (cur && innerWidth < 1024) cur.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  const LOCK = {
    analytics: ['See what sells, and when', 'Daily sales, best tickets, busiest hours and how each promo code did.'],
    reports: ['Ask your own questions', 'Pick what to count and how to group it. Get a chart, a table and a file, and save the ones you use every week.'],
    promo_codes: ['Give the right people a better price', 'Codes for a percentage or a fixed amount, with a limit and an end date.'],
    staff: ['Give each person their own sign-in', 'Managers run events. Finance sees the money. Gate staff only see the scanner. Nobody shares your password.'],
  };
  const LIVE_LOCK = ['Watch it sell', 'Tickets an hour, as they happen, and when each ticket type will sell out at the pace it is going.'];
  function locked(t) {
    const say = t[0] === 'live' ? LIVE_LOCK : LOCK[t[2]];
    put(view, html`${title(t[1])}<div class="panel p-9 sm:p-12"><span class="badge badge-lav">Part of Premium</span><h2 class="h2 !text-[32px] mt-4 max-w-[18ch]">${say[0]}</h2><p class="lead mt-3 max-w-[48ch]">${say[1]}</p>${me.role === 'owner' ? html`<div class="mt-8 flex flex-wrap items-center gap-4"><button type="button" class="btn btn-volt" data-upgrade>Move to Premium</button><span class="muted">${plain(priceOf('monthly_price_cents'))} a month, or ${plain(Math.round(priceOf('yearly_price_cents') / 12))} a month paid yearly.</span></div>` : html`<p class="muted mt-6 mb-0">Ask the account owner to move to Premium.</p>`}</div>`);
  }

  // ---------- home ----------
  function setup() {
    const o = me.org, list = [['Your plan', !!o.plan_chosen_at || o.plan_id !== 'free'], ['Business details', !!(o.business_type && o.industry)], ['Identity', o.identity_status === 'verified'], ['Stripe', o.stripe_charges_enabled], ['ENTRA approval', o.approval_status === 'approved']];
    if (o.is_suspended) return html`<div class="notice notice-signal mb-8"><b>Your account is paused.</b> Sales have stopped while we check something. Tickets already sold still work. Email <a class="link" href="mailto:merchant@entra.sbs">merchant@entra.sbs</a>.</div>`;
    if (o.approval_status === 'approved' && o.stripe_charges_enabled) return '';
    const mine = list.slice(0, 4).every((x) => x[1]);
    return html`<div class="panel p-7 sm:p-9 mb-9"><h2 class="h3 !text-[22px]">${mine ? 'We are checking your account' : 'Finish setting up to start selling'}</h2><p class="muted mt-2 mb-5">${mine ? 'You will get an email from merchant@entra.sbs when it is approved. Meanwhile you can build your event as a draft.' : 'You can build drafts now. Publishing opens when every step has a tick.'}</p>
      <ul class="list-none p-0 m-0 flex flex-wrap gap-x-7 gap-y-3">${list.map(([l, done]) => html`<li class="flex items-center gap-2.5 ${done ? '' : 'muted'}"><span class="grid place-items-center w-[22px] h-[22px] rounded-full text-[13px] font-bold ${done ? 'bg-volt text-ink' : 'border-2 border-white/25'}">${done ? '✓' : ''}</span>${l}</li>`)}</ul>${!mine && me.role === 'owner' && html`<a class="btn btn-volt mt-7" href="/merchant/onboarding">Continue setup</a>`}</div>`;
  }
  const usage = () => me.ticket_limit != null && html`<div><div class="flex justify-between gap-4 mb-2"><span>${fmtNum(me.tickets_used)} of ${fmtNum(me.ticket_limit)} tickets sold${me.plan.id === 'free' ? ' on Free' : ''}</span>${me.role === 'owner' && me.plan.id === 'free' && html`<button type="button" class="link small" data-upgrade>Move to Premium for unlimited</button>`}</div><div class="meter ${me.tickets_used >= me.ticket_limit * .9 ? 'low' : 'volt'}"><i style="width:${Math.min(100, (me.tickets_used / me.ticket_limit) * 100)}%"></i></div></div>`;
  // Shown to owners on Free, with their own numbers when there are some.
  function offerCard() {
    if (me.role !== 'owner' || me.plan.id !== 'free' || Date.now() - (store.get('offer-off') || 0) < 14 * 864e5) return '';
    const m = ENTRA.premiumMath(me);
    return html`<div class="card p-6 mt-4 flex flex-wrap items-center justify-between gap-5" id="offer"><div class="max-w-[60ch]"><h2 class="h3">${m.saves > 0 ? `Premium would have saved you ${fmtRM(m.saves)} in the last 30 days` : `Premium drops the fee to ${feeText({ bps: m.p.fee_bps, per_ticket: m.p.fee_fixed_cents })} per ticket`}</h2><p class="muted mt-1 mb-0">${m.saves > 0 ? `You paid ${fmtRM(m.now)} in ENTRA fees. Premium would have been ${fmtRM(m.then)}, plan included.` : `${m.even ? `It pays for itself after about ${plural(m.even, 'ticket')} a month at RM 55. ` : ''}Unlimited tickets, reports, promo codes and staff sign-ins come with it.`}</p></div><div class="flex flex-wrap gap-3"><button type="button" class="btn btn-volt btn-sm" data-upgrade>See Premium</button><button type="button" class="btn btn-ghost btn-sm" id="offer-no">Not now</button></div></div>`;
  }
  on(view, 'click', '#offer-no', () => { store.set('offer-off', Date.now()); $('#offer').remove(); });
  function home() {
    const s = me.summary, up = me.events.filter((e) => ['live', 'paused', 'pending_review'].includes(e.status) && +new Date(e.event_date) > Date.now() - 12 * 36e5).sort((a, b) => new Date(a.event_date) - new Date(b.event_date));
    put(view, html`${title('Home', edits() && html`<a class="btn btn-volt" href="/merchant/events/new">New event</a>`)}${edits() ? setup() : ''}
      ${Number(s.open_disputes) > 0 && html`<div class="notice notice-signal mb-8"><b>${plural(s.open_disputes, 'buyer')} disputed a payment.</b> The bank decides for the buyer if nobody answers. ${sees(TABS.find((t) => t[0] === 'ledger')) ? html`<a class="link" href="#ledger" data-problem>See them in the ledger</a>` : 'Please tell the account owner.'}</div>`}
      <div class="grid sm:grid-cols-3 gap-4">${ENTRA.tile('To you, last 30 days', fmtRM(s.net30_cents), `From ${fmtRM(s.sales30_cents)} of tickets`)}${ENTRA.tile('Tickets sold, last 30 days', fmtNum(s.tickets30))}${ENTRA.tile('Orders, last 30 days', fmtNum(s.orders30))}</div>
      ${me.ticket_limit != null && html`<div class="card p-5 mt-4">${usage()}</div>`}${offerCard()}
      <h2 class="h3 !text-[22px] mt-12 mb-4">Coming up</h2>
      ${up.length ? html`<div class="grid gap-3">${up.map((e) => html`<div class="card p-5 sm:p-6 grid md:grid-cols-[1.4fr_1fr_auto] gap-5 items-center"><div class="min-w-0"><div class="flex flex-wrap items-center gap-3"><span class="font-semibold text-[18px] text-white" style="overflow-wrap:anywhere">${e.title}</span>${badge(e.status)}</div><div class="muted small mt-1">${fmtDateTime(e.event_date)}</div></div>
        <div><div class="flex justify-between small mb-2"><span>${fmtNum(sold(e))} of ${fmtNum(cap(e))} ${sum(e.id).free ? 'taken' : 'sold'}</span><span class="muted">${fmtNum(sum(e.id).checked_in)} inside</span></div><div class="meter volt"><i style="width:${cap(e) ? (sold(e) / cap(e)) * 100 : 0}%"></i></div></div>
        <div class="flex flex-wrap gap-2">${e.status === 'live' && html`<button type="button" class="btn btn-ghost btn-sm" data-copy="${e.slug}">Copy link</button>`}${has('analytics') && e.status !== 'pending_review' && html`<a class="btn btn-ghost btn-sm" href="#live" data-watch="${e.id}">Live sales</a>`}${edits() && html`<a class="btn btn-ghost btn-sm" href="/scanner?event=${e.id}">Scan</a>`}</div></div>`)}</div>`
        : !edits() ? empty('Nothing on sale right now', 'Events show up here once they are published.') : empty(me.events.length ? 'Nothing on sale right now' : 'Create your first event', me.events.length ? 'Publish a draft, or start a new event.' : 'Add a title, a date and your ticket types. You will see your real page as you type, and nothing goes live until you publish.', html`<div class="flex flex-wrap gap-3"><a class="btn btn-volt" href="/merchant/events/new">New event</a><a class="btn btn-ghost" href="/demo?side=organizer" target="_blank" rel="noopener">See how it works</a></div>`)}`);
  }
  on(document.body, 'click', '[data-copy]', async (b) => { const link = `${location.origin}/e/${b.dataset.copy}`; try { await navigator.clipboard.writeText(link); toast('Link copied. Paste it anywhere.', 'volt'); } catch { ask({ title: 'Your event link', text: 'Copy this link:', input: 'Link', value: link, action: 'Done' }); } });

  // ---------- events ----------
  function events() {
    const list = [...me.events].sort((a, b) => (a.status === 'cancelled') - (b.status === 'cancelled') || new Date(b.created_at) - new Date(a.created_at));
    put(view, html`${title('Events', html`<a class="btn btn-volt" href="/merchant/events/new">New event</a>`)}
      ${list.length ? html`<div class="grid gap-3">${list.map((e) => { const s = sum(e.id), off = e.status === 'cancelled'; return html`<article class="card p-5 sm:p-6 ${off ? 'opacity-60' : ''}"><div class="flex flex-wrap items-start justify-between gap-4"><div class="min-w-0"><div class="flex flex-wrap items-center gap-3"><h2 class="h3" style="overflow-wrap:anywhere">${e.title}</h2>${badge(e.status)}</div><div class="muted small mt-1">${fmtDateTime(e.event_date)}${e.venue ? `, ${e.venue}` : ''}</div></div>
        <div class="flex gap-7 sm:text-right"><div><div class="font-semibold num">${fmtNum(sold(e))} / ${fmtNum(cap(e))}</div><div class="muted tiny">${s.free ? `taken, ${fmtNum(s.free)} free` : 'sold'}</div></div><div><div class="font-semibold num">${fmtRM(s.net_cents)}</div><div class="muted tiny">to you</div></div></div></div>
        ${!off && html`<div class="flex flex-wrap gap-2 mt-5">${e.status === 'live' ? html`<button type="button" class="btn btn-ghost btn-sm" data-copy="${e.slug}">Copy link</button><button type="button" class="btn btn-ghost btn-sm" data-set="paused" data-id="${e.id}">Pause</button>` : ['draft', 'paused'].includes(e.status) && html`<button type="button" class="btn btn-volt btn-sm" data-set="live" data-id="${e.id}">Publish</button>`}
          <a class="btn btn-ghost btn-sm" href="/merchant/events/new?id=${e.id}">Edit</a><a class="btn btn-ghost btn-sm" href="/merchant/preview?id=${e.id}">Preview</a>
          ${sold(e) > 0 && html`<button type="button" class="btn btn-ghost btn-sm" data-guests="${e.id}">Guest list</button>`}${has('free_tickets') && ['live', 'paused'].includes(e.status) && html`<button type="button" class="btn btn-ghost btn-sm" data-gift="${e.id}">Free tickets</button>`}${e.status !== 'draft' && html`<a class="btn btn-ghost btn-sm" href="/scanner?event=${e.id}">Scan</a><button type="button" class="btn btn-signal btn-sm" data-cancel="${e.id}">Cancel event</button>`}</div>`}</article>`; })}</div>`
        : empty('No events yet', 'Your first event can be a draft. Nobody sees it until you publish.', html`<a class="btn btn-volt" href="/merchant/events/new">New event</a>`)}`);
  }
  on(view, 'click', '[data-set]', (b) => busy(b, b.dataset.set === 'live' ? 'Publishing' : 'Pausing', async () => { const r = await api('merchant?action=update-event', { body: { id: b.dataset.id, status: b.dataset.set } }); toast(r.notice || (r.event.status === 'live' ? 'Your event is on sale.' : 'Sales are paused.'), r.notice ? '' : 'volt'); await reload(); events(); }));
  on(view, 'click', '[data-guests]', (b) => busy(b, 'Preparing', async () => {
    const d = await api('merchant?action=attendees&event_id=' + b.dataset.guests);
    saveCSV('guest-list.csv', ['Code', 'Ticket', 'Sold as', 'Seat', 'Name', 'Email', 'Bought', 'Status', 'Came in at'], d.attendees.map((t) => [t.code, t.tier_name, t.orders.kind === 'free' ? 'Free ticket' : t.sku_name, t.seat_label, t.orders.guest_name, t.orders.buyer_email, fmtDateTime(t.orders.paid_at), { valid: 'Not arrived', used: 'Inside', void: 'Refunded or cancelled' }[t.status], t.used_at ? fmtDateTime(t.used_at) : '']));
  }));
  // Free tickets for sponsors, crew and guests. They use real places.
  on(view, 'click', '[data-gift]', (b) => busy(b, 'Opening', async () => {
    const p = (await api('merchant?action=event&id=' + b.dataset.gift)).preview, types = p.availability.filter((a) => a.kind === 'tier'), chosen = new Map(), max = Math.max(10, Math.floor(p.event.seatmap_zones ? types.reduce((n, a) => n + (me.events.find((e) => e.id === b.dataset.gift).tiers.find((t) => t.id === a.id) || {}).capacity, 0) * .1 : 10)), left = max - (sum(b.dataset.gift).free || 0);
    const d = modal({ title: 'Send free tickets', body: html`<form class="grid gap-5" novalidate><p class="muted m-0">For sponsors, crew, press and guests. They get the same PDF and QR as everyone else, and you pay no fee. ${left > 0 ? `You can send ${fmtNum(left)} more for this event. The most is 10% of its places.` : ''}</p>
      <div class="grid sm:grid-cols-2 gap-4"><div><label class="label" for="g-name">Guest's name</label><input class="input" id="g-name" maxlength="120" autocomplete="off"/></div><div><label class="label" for="g-mail">Their email</label><input class="input" id="g-mail" type="email" autocomplete="off"/></div></div>
      <div class="grid grid-cols-[1fr_110px] gap-4"><div><label class="label" for="g-type">Ticket</label><select class="select" id="g-type">${types.map((a) => html`<option value="${a.id}" ${a.available > 0 ? '' : html`disabled`}>${a.name}${a.available > 0 ? '' : ', sold out'}</option>`)}</select></div><div><label class="label" for="g-n">How many</label><input class="input" id="g-n" type="number" min="1" max="20" value="1"/></div></div>
      <div id="g-seats"></div><button class="btn btn-volt" ${left > 0 ? '' : html`disabled`}>${left > 0 ? 'Send free tickets' : `All ${max} free tickets are used`}</button></form>` });
    const type = () => types.find((a) => a.id === $('#g-type', d).value) || types[0], n = () => Math.max(1, Math.min(20, parseInt($('#g-n', d).value, 10) || 1));
    const seats = () => { const a = type(); $('#g-n', d).disabled = a.seated; if (a.seated) $('#g-n', d).value = chosen.size || 1; put($('#g-seats', d), a.seated && html`<div class="flex flex-wrap items-center justify-between gap-3"><span class="${chosen.size ? 'text-volt' : 'muted'} small">${chosen.size ? SEATS.words([...chosen.values()], true) : 'This ticket has numbered seats.'}</span><button type="button" class="btn btn-ghost btn-sm" id="g-pick">${chosen.size ? 'Change seats' : 'Choose seats'}</button></div>`); };
    $('#g-type', d).onchange = () => { chosen.clear(); $('#g-n', d).value = 1; seats(); }; seats();
    on(d, 'click', '#g-pick', () => { const a = type(); SEATS.pick({ title: `Seats for ${$('#g-name', d).value.trim() || 'your guest'}`, zones: p.event.seatmap_zones.filter((z) => z.tier_id === a.id && SEATS.has(z)), want: 2, taken: () => p.taken, chosen: () => chosen, max: () => Math.min(20, left) - chosen.size, toggle: (s) => { if (chosen.has(s.id)) chosen.delete(s.id); else if (chosen.size >= Math.min(20, left)) return `Up to ${plural(Math.min(20, left), 'seat')} at a time.`; else chosen.set(s.id, s); seats(); return null; } }); });
    $('form', d).addEventListener('submit', (e) => {
      e.preventDefault(); const a = type();
      if (a.seated && !chosen.size) { toast('Choose the seats first.', 'signal'); return; }
      busy($('form button:not([type])', d), 'Sending', async () => { const r = await api('merchant?action=free-tickets', { body: { event_id: b.dataset.gift, tier_id: a.id, qty: a.seated ? chosen.size : n(), seats: [...chosen.keys()], name: $('#g-name', d).value, email: $('#g-mail', d).value } }); d.close(); toast(r.sent ? 'Sent. They have their tickets by email.' : 'The tickets are ready, but the email did not go out. Open Orders to send it again.', r.sent ? 'volt' : 'signal'); await reload(); events(); });
    });
    $('#g-name', d).focus();
  }));
  on(view, 'click', '[data-cancel]', async (b) => {
    const e = me.events.find((x) => x.id === b.dataset.cancel), s = sum(e.id);
    const typed = await ask({ title: 'Cancel this event?', danger: true, action: 'Cancel and refund everyone', input: `Type ${e.title} to confirm`, text: s.orders ? `${plural(s.orders, 'order')} will be refunded in full, fees included. The money comes out of your own Stripe balance, so make sure there is enough in it. ENTRA gives back its fee. Stripe keeps its card fee.\n\nBuyers are emailed and their tickets stop working. This cannot be undone.` : 'Nobody has bought a ticket yet, so there is nothing to refund. This cannot be undone.' });
    if (!typed) return;
    if (typed !== e.title) { toast('That does not match the event title. Nothing was cancelled.', 'signal'); return; }
    const d = modal({ title: 'Cancelling', body: html`<p class="muted m-0" id="cx">Stopping sales.</p><div class="meter volt mt-4"><i id="cx-bar" style="width:4%"></i></div>`, onClose: async () => { await reload(); events(); } });
    try {
      for (let r, all = s.orders; ;) {
        r = await api('merchant?action=cancel-event', { body: { id: e.id, confirm: typed } });
        if (r.failed) { put($('#cx', d), html`Sales are stopped, but ${plural(r.remaining, 'order')} could not be refunded yet. Stripe said: ${r.failed}<br/><br/>Press Cancel event again later to continue, or ask us for help.`); return; }
        $('#cx', d).textContent = r.remaining ? `${plural(r.remaining, 'order')} left to refund. Please keep this page open.` : 'Done. Everyone has been refunded and emailed.';
        all = Math.max(all, r.remaining); $('#cx-bar', d).style.width = `${all ? Math.max(4, 100 - (r.remaining / all) * 100) : 100}%`;
        if (!r.remaining) return;
      }
    } catch (x) { $('#cx', d).textContent = `${x.message} Open Cancel event again to continue where it stopped.`; }
  });

  // ---------- orders ----------
  const orderState = (o) => (o.dispute_status === 'open' ? ['signal', 'Disputed'] : o.kind === 'free' ? (o.status === 'paid' ? ['lav', 'Free'] : ['muted', 'Cancelled']) : o.dispute_status === 'lost' ? ['signal', 'Dispute lost'] : o.status === 'paid' ? ['volt', 'Paid'] : ['signal', 'Refunded']);
  let oq = '', oe = '';
  async function orders() {
    put(view, html`${title('Orders')}<div class="flex flex-wrap gap-3 mb-6"><label class="sr-only" for="o-q">Buyer's email</label><input class="input input-sm !w-auto flex-1 min-w-[210px]" id="o-q" type="search" placeholder="Search by buyer's email" value="${oq}"/><label class="sr-only" for="o-e">Event</label><select class="select input-sm !w-auto min-w-[200px]" id="o-e">${eventOptions(oe, 'All events')}</select></div><div id="o-list"></div>`);
    const list = $('#o-list');
    async function load() {
      list.style.opacity = .5;
      const { orders: rows } = await api(`merchant?action=orders&q=${encodeURIComponent(oq)}&event_id=${oe}`);
      if (!list.isConnected) return; list.style.opacity = 1; list.rows = rows;
      const day = (o) => fmtDate(o.paid_at || o.created_at).replace(/^\w+, /, ''), badge_ = (o) => html`<span class="badge badge-${orderState(o)[0]}">${orderState(o)[1]}</span>${o.refund_problem && html`<div class="tiny text-[#FF8D97] mt-1">The bank returned it. Pay them another way.</div>`}`;
      const got = (o) => html`${o.items.map((i) => html`<div>${i.qty} x ${i.tier_name}</div>`)}${o.seats.length > 0 && html`<div class="muted tiny">${SEATS.group(o.seats.map((x) => x.label))}</div>`}${o.promo_code && html`<div class="muted tiny">Code ${o.promo_code}</div>`}`;
      const does = (o) => o.status === 'paid' && html`<button type="button" class="btn btn-ghost btn-sm" data-again="${o.id}">Send again</button> ${o.dispute_status !== 'open' && html`<button type="button" class="btn btn-signal btn-sm" data-refund="${o.id}">${o.kind === 'free' ? 'Cancel' : 'Refund'}</button>`}`;
      const paid = (o) => (o.kind === 'free' ? html`<span class="muted">Free</span>` : html`${fmtRM(o.net_cents)}<div class="muted tiny whitespace-nowrap font-normal">of ${fmtRM(o.total_cents)}</div>`);
      put(list, rows.length ? html`<div class="card max-lg:hidden"><table class="tbl"><thead><tr><th>Bought</th><th>Buyer</th><th>Tickets</th><th class="r">To you</th><th>Status</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>${rows.map((o) => html`<tr><td class="whitespace-nowrap">${day(o)}<div class="muted tiny">${ENTRA.fmtTime(o.paid_at || o.created_at)}</div></td><td>${o.guest_name && html`<div class="max-w-[210px] truncate">${o.guest_name}</div>`}<div class="max-w-[210px] truncate" title="${o.buyer_email}">${o.buyer_email}</div><div class="muted tiny max-w-[210px] truncate">${o.events.title}</div></td><td class="min-w-[140px]">${got(o)}</td><td class="r">${paid(o)}</td><td>${badge_(o)}</td><td class="whitespace-nowrap text-right">${does(o)}</td></tr>`)}</tbody></table></div>
        <div class="card lg:hidden px-4">${rows.map((o) => html`<article class="py-4 border-b border-white/10 last:border-0"><div class="flex justify-between gap-4"><div class="min-w-0"><div class="truncate text-white font-medium">${o.guest_name || o.buyer_email}</div><div class="muted tiny truncate">${o.guest_name ? `${o.buyer_email}, ` : ''}${o.events.title}</div><div class="muted tiny">${day(o)}, ${ENTRA.fmtTime(o.paid_at || o.created_at)}</div></div><div class="text-right flex-none font-semibold num">${paid(o)}</div></div>
          <div class="flex justify-between gap-4 mt-2.5 small"><div>${got(o)}</div><div class="text-right flex-none">${badge_(o)}</div></div><div class="flex gap-2 mt-3 empty:hidden">${does(o)}</div></article>`)}</div>${rows.length === 200 && html`<p class="hint">Showing the latest 200. Search or choose an event to find older ones.</p>`}`
        : empty(oq || oe ? 'No orders match' : 'No orders yet', oq || oe ? 'Try another email or event.' : 'They appear here the moment someone pays.'));
    }
    let t; $('#o-q').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { oq = e.target.value.trim(); load().catch((x) => toast(x.message, 'signal')); }, 300); };
    $('#o-e').onchange = (e) => { oe = e.target.value; load().catch((x) => toast(x.message, 'signal')); };
    await load();
  }
  const orderOf = (id) => $('#o-list').rows.find((o) => o.id === id);
  on(view, 'click', '[data-refund]', async (b) => {
    const o = orderOf(b.dataset.refund), free = o.kind === 'free';
    if (!(await ask(free ? { title: 'Cancel these free tickets?', danger: true, action: 'Cancel the tickets', text: `${o.guest_name || o.buyer_email} is told by email. The tickets stop working and the places go back on sale.` } : { title: `Refund ${fmtRM(o.total_cents)}?`, danger: true, action: 'Refund this order', text: `${o.buyer_email} gets everything back, out of your own Stripe balance. ENTRA gives back its ${fmtRM(o.fee_cents)} fee. Stripe keeps its card fee of about ${fmtRM(o.processing_cents)}, so that part is your cost.\n\nThe tickets stop working at once and the seats go back on sale.` }))) return;
    await busy(b, free ? 'Cancelling' : 'Refunding', async () => { await api('merchant?action=refund-order', { body: { order_id: o.id } }); toast(free ? 'Cancelled. They have been emailed.' : 'Refunded. The buyer has been emailed.', 'volt'); await reload(); await orders(); });
  });
  on(view, 'click', '[data-again]', async (b) => {
    const o = orderOf(b.dataset.again), to = await ask({ title: 'Send the tickets again', text: 'If the buyer made a typo, correct the address first. The tickets then belong to the new address.', input: 'Send to', value: o.buyer_email, type: 'email', action: 'Send tickets' });
    if (to) await busy(b, 'Sending', async () => { const r = await api('merchant?action=resend-ticket', { body: { order_id: o.id, email: to } }); toast(`Sent to ${r.email}.`, 'volt'); if (r.email !== o.buyer_email) await orders(); });
  });

  // ---------- dates ----------
  const DAY = 864e5, klDay = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: TZ });
  const range = (days) => ({ from: new Date(klDay(Date.now() - (days - 1) * DAY) + 'T00:00:00+08:00').toISOString(), to: new Date().toISOString() });

  // ---------- analytics ----------
  const an = { days: 30, event: '', what: 'ticket_sales' };
  async function analytics() {
    put(view, html`${title('Analytics')}<div class="flex flex-wrap items-center gap-3 mb-7"><div class="seg" id="a-days">${[[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '12 months']].map(([d, l]) => html`<button type="button" data-days="${d}" aria-pressed="${an.days === d}">${l}</button>`)}</div><label class="sr-only" for="a-ev">Event</label><select class="select input-sm !w-auto min-w-[200px]" id="a-ev">${eventOptions(an.event, 'All events')}</select></div><div id="a-body"></div>`);
    $('#a-ev').onchange = (e) => { an.event = e.target.value; load(); };
    $('#a-days').onclick = (e) => { const b = e.target.closest('[data-days]'); if (!b) return; an.days = Number(b.dataset.days); $$('#a-days button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); load(); };
    const body = $('#a-body');
    async function load() {
      body.style.opacity = .5;
      let d; try { d = await api(`merchant?action=analytics&from=${encodeURIComponent(range(an.days).from)}&to=${encodeURIComponent(range(an.days).to)}&event_id=${an.event}`); } catch (e) { toast(e.message, 'signal'); body.style.opacity = 1; return; }
      if (!body.isConnected) return; body.style.opacity = 1;
      const t = d.totals || {}, by = new Map(d.daily.map((r) => [r.day, r])), step = an.days > 180 ? 30 : an.days > 45 ? 7 : 1, slots = [];
      // Quiet days count as zero. Long ranges are added up by week or month.
      if (step === 30) { const m = new Map(); for (let i = an.days - 1; i >= 0; i--) { const k = klDay(Date.now() - i * DAY).slice(0, 7); if (!m.has(k)) m.set(k, { ticket_sales: 0, tickets: 0 }); } for (const r of d.daily) { const s = m.get(r.day.slice(0, 7)); if (s) { s.ticket_sales += r.ticket_sales; s.tickets += r.tickets; } } for (const [k, v] of m) { const w = new Date(k + '-15T00:00:00Z'); slots.push({ label: w.toLocaleDateString('en-MY', { month: 'short' }), long: w.toLocaleDateString('en-MY', { month: 'long', year: 'numeric' }), ...v }); } }
      else for (let i = an.days - 1; i >= 0; i -= step) { const s = { ticket_sales: 0, tickets: 0 }, first = Date.now() - i * DAY, n = Math.min(step, i + 1); for (let k = 0; k < n; k++) { const r = by.get(klDay(first + k * DAY)); if (r) { s.ticket_sales += r.ticket_sales; s.tickets += r.tickets; } } const f = (ms, o) => new Date(ms).toLocaleDateString('en-MY', { timeZone: TZ, ...o }); slots.push({ label: f(first, { day: 'numeric', month: 'short' }), long: n > 1 ? `${f(first, { day: 'numeric', month: 'short' })} to ${f(first + (n - 1) * DAY, { day: 'numeric', month: 'short', year: 'numeric' })}` : f(first, { weekday: 'long', day: 'numeric', month: 'long' }), ...s }); }
      const per = { 1: 'Day', 7: 'Week', 30: 'Month' }[step], hours = Array.from({ length: 24 }, (_, h) => { const r = d.hours.find((x) => parseInt(x.hour, 10) === h), name = `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`; return { label: name, long: `${name} to ${(h + 1) % 12 || 12} ${(h + 1) % 24 < 12 ? 'am' : 'pm'}`, value: r ? r.orders : 0 }; });
      put(body, html`<div class="grid grid-cols-2 lg:grid-cols-3 gap-4">${ENTRA.tile('Ticket sales', fmtRM(t.ticket_sales))}${ENTRA.tile('To you', fmtRM(t.you_receive), 'After all fees')}${ENTRA.tile('Tickets', fmtNum(t.tickets))}${ENTRA.tile('Orders', fmtNum(t.orders))}${ENTRA.tile('Average order', fmtRM(t.average_order))}${ENTRA.tile('Buyers', fmtNum(t.buyers))}</div>
        <section class="card p-5 sm:p-7 mt-4"><div class="flex flex-wrap items-center justify-between gap-3 mb-5"><h2 class="h3">${an.what === 'tickets' ? 'Tickets sold' : 'Ticket sales'} by ${per.toLowerCase()}</h2><div class="seg !p-[3px]" id="a-what"><button type="button" class="!py-1.5 !text-[14px]" data-what="ticket_sales" aria-pressed="${an.what === 'ticket_sales'}">Sales</button><button type="button" class="!py-1.5 !text-[14px]" data-what="tickets" aria-pressed="${an.what === 'tickets'}">Tickets</button></div></div><div id="c-day"></div></section>
        <div class="grid lg:grid-cols-2 gap-4 mt-4"><section class="card p-5 sm:p-7"><h2 class="h3 mb-5">Sales by event</h2>${ENTRA.hbars(d.events.map((r) => ({ label: r.event, value: r.ticket_sales, note: plural(r.tickets, 'ticket') })), { format: fmtRM })}</section>
          <section class="card p-5 sm:p-7"><h2 class="h3 mb-5">Tickets by type</h2>${ENTRA.hbars(d.types.map((r) => ({ label: r.ticket_type, value: r.tickets, note: r.checked_in ? `${fmtNum(r.checked_in)} came in` : '' })), { format: fmtNum })}</section>
          <section class="card p-5 sm:p-7"><h2 class="h3 mb-5">When people buy</h2><div id="c-hour"></div></section>
          <section class="card p-5 sm:p-7"><h2 class="h3 mb-5">Promo codes</h2>${d.promos.some((p) => p.promo !== 'No code') ? html`<table class="tbl"><thead><tr><th>Code</th><th class="r">Orders</th><th class="r">Discount given</th></tr></thead><tbody>${d.promos.map((p) => html`<tr><td>${p.promo}</td><td class="r">${fmtNum(p.orders)}</td><td class="r">${fmtRM(p.discounts)}</td></tr>`)}</tbody></table>` : html`<p class="muted m-0">No codes were used in these dates. <a class="link" href="#promos">Create one</a></p>`}</section></div>`);
      const main = () => ENTRA.columns($('#c-day'), slots.map((s) => ({ ...s, value: s[an.what] })), an.what === 'tickets' ? { format: fmtNum, head: [per, 'Tickets'] } : { format: fmtRM, axis: fmtShort, head: [per, 'Ticket sales'] });
      main(); ENTRA.columns($('#c-hour'), hours, { format: (n) => plural(n, 'order'), axis: fmtNum, head: ['Hour', 'Orders'], height: 190 });
      $('#a-what').onclick = (e) => { const b = e.target.closest('[data-what]'); if (!b) return; an.what = b.dataset.what; $$('#a-what button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); $('h2', b.closest('section')).textContent = `${an.what === 'tickets' ? 'Tickets sold' : 'Ticket sales'} by ${per.toLowerCase()}`; main(); };
    }
    await load();
  }

  // ---------- live sales ----------
  let watch = '';
  on(document.body, 'click', '[data-watch]', (b) => { watch = b.dataset.watch; });
  const change = (now, was) => { const d = now - was; return d === 0 ? 'Same as before' : `${fmtNum(Math.abs(d))} ${d > 0 ? 'more' : 'fewer'} than`; };
  async function live() {
    const list = me.events.filter((e) => ['live', 'paused'].includes(e.status)).sort((a, b) => new Date(a.event_date) - new Date(b.event_date)), next = list.find((e) => +new Date(e.event_date) > Date.now() - 12 * 36e5) || list[0];
    if (!list.length) { put(view, html`${title('Live sales')}${empty('Nothing on sale right now', 'Publish an event, then watch it sell here.')}`); return; }
    if (!list.some((e) => e.id === watch)) watch = next.id;
    put(view, html`${title('Live sales')}<div class="flex flex-wrap items-center justify-between gap-3 mb-6"><div><label class="sr-only" for="l-ev">Event</label><select class="select input-sm !w-auto min-w-[220px]" id="l-ev">${list.map((e) => html`<option value="${e.id}" ${e.id === watch ? html`selected` : ''}>${e.title}</option>`)}</select></div><span class="flex items-center gap-2.5 muted small"><i class="pulse"></i><span id="l-at">Updates by itself</span></span></div><div id="l-body"></div>`);
    const body = $('#l-body'); let before = '', first = true;
    // At this pace: hours left = seats left / tickets an hour.
    const soldOut = (left, day, hours) => { if (left <= 0) return 'Sold out'; const rate = day / hours; if (!rate) return 'No sales in the last day'; const h = left / rate, at = new Date(Date.now() + h * 36e5), ev = me.events.find((e) => e.id === watch); if (+at > +new Date(ev.event_date)) return 'Will not sell out before the event at this pace'; return h < 1.5 ? 'Sold out in about an hour' : h < 36 ? `Sold out in about ${Math.round(h)} hours` : `Sold out around ${fmtDate(at.toISOString()).replace(/ \d{4}$/, '')}`; };
    async function look() {
      if (document.hidden && !first) return;
      let p; try { p = await api('merchant?action=pulse&event_id=' + watch); } catch (e) { if (first) throw e; $('#l-at').textContent = 'No connection. Trying again.'; return; }
      if (!body.isConnected) { clearInterval(beat); return; }
      first = false; $('#l-at').textContent = `Updated at ${new Date(p.at).toLocaleTimeString('en-MY', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true })}`;
      const { at, ...rest } = p, now = JSON.stringify(rest); if (now === before) return; before = now;
      const all = p.tiers.reduce((n, t) => ({ cap: n.cap + t.capacity, sold: n.sold + t.sold, held: n.held + t.held }), { cap: 0, sold: 0, held: 0 }), left = all.cap - all.sold, same = (a, b) => (a === b ? 'Same as the one before' : `${change(a, b)} the one before`);
      const clock = (iso) => new Date(iso).toLocaleTimeString('en-MY', { timeZone: TZ, hour: 'numeric', hour12: true });
      put(body, html`<section class="panel p-6 sm:p-9"><div class="grid md:grid-cols-[auto_1fr] gap-x-14 gap-y-7 items-end"><div><div class="text-[64px] sm:text-[84px] font-semibold leading-none text-white num">${fmtNum(p.hour)}</div><div class="mt-2">${Number(p.hour) === 1 ? 'ticket' : 'tickets'} in the last hour</div><div class="muted small">${same(p.hour, p.hour_before)}</div></div>
          <div><div class="flex justify-between gap-4 mb-2.5"><span class="font-semibold text-white">${soldOut(left, p.day, p.hours)}</span><span class="num">${fmtNum(all.sold)} of ${fmtNum(all.cap)}</span></div><div class="meter volt" style="height:12px"><i style="width:${all.cap ? (all.sold / all.cap) * 100 : 0}%"></i></div><div class="muted small mt-2.5">${Number(p.paying_now) ? `${plural(p.paying_now, 'more ticket')} in the middle of being paid for.` : 'Nobody is paying right now.'}</div></div></div></section>
        <div class="grid grid-cols-2 lg:grid-cols-3 gap-4 mt-4">${ENTRA.tile('Tickets, last 24 hours', fmtNum(p.day), same(p.day, p.day_before))}${ENTRA.tile('To you, last 24 hours', fmtRM(p.day_net), 'After all fees')}<div class="max-lg:col-span-2">${ENTRA.tile('Tickets an hour, on average', (p.day / p.hours).toFixed(1).replace(/\.0$/, ''), p.hours < 24 ? 'Since the first sale' : 'Over the last 24 hours')}</div></div>
        <section class="card p-5 sm:p-7 mt-4"><h2 class="h3 mb-5">Tickets by hour, last 24 hours</h2><div id="l-chart"></div></section>
        <div class="grid lg:grid-cols-2 gap-4 mt-4"><section class="card p-5 sm:p-7"><h2 class="h3 mb-5">By ticket type</h2><div class="grid gap-5">${p.tiers.map((t) => html`<div><div class="flex justify-between gap-4 mb-2"><span class="font-semibold text-white">${t.name}</span><span class="num">${fmtNum(t.sold)} of ${fmtNum(t.capacity)}</span></div><div class="meter ${t.capacity - t.sold <= 0 ? 'low' : 'volt'}"><i style="width:${(t.sold / t.capacity) * 100}%"></i></div><div class="muted small mt-1.5">${soldOut(t.capacity - t.sold, t.day, p.hours)}</div></div>`)}</div></section>
          <section class="card p-5 sm:p-7"><h2 class="h3 mb-4">Latest orders</h2>${p.latest.length ? html`<ul class="list-none p-0 m-0">${p.latest.map((o) => html`<li class="flex justify-between gap-4 py-2.5 border-b border-white/10 last:border-0"><span class="min-w-0"><span class="text-white">${o.what}</span><span class="muted small block">${ENTRA.fmtTime(o.at)}${klDay(o.at) === klDay(Date.now()) ? '' : `, ${fmtDate(o.at).replace(/ \d{4}$/, '')}`}</span></span><span class="num whitespace-nowrap">${fmtRM(o.total)}</span></li>`)}</ul>` : html`<p class="muted m-0">The first sale will show up here.</p>`}</section></div>`);
      ENTRA.columns($('#l-chart'), p.by_hour.map((h) => ({ label: clock(h.hour), long: `${clock(h.hour)}, ${fmtRM(h.sales)}`, value: Number(h.tickets) })), { format: (n) => plural(n, 'ticket'), axis: fmtNum, head: ['Hour', 'Tickets'], height: 200 });
    }
    $('#l-ev').onchange = (e) => { watch = e.target.value; before = ''; first = true; look().catch((x) => toast(x.message, 'signal')); };
    await look(); clearInterval(beat); beat = setInterval(look, 8000);
  }

  // ---------- the ledger ----------
  const lg = { from: '', to: '', event: '', show: 'all', n: 100 };
  const SHOWS = { all: 'Everything', waiting: 'Not in your bank yet', refund: 'Refunds', dispute: 'Disputes', problem: 'Needs attention' };
  on(view, 'click', '[data-problem]', () => { lg.show = 'problem'; lg.from = klDay(Date.now() - 364 * DAY); });
  async function ledger() {
    lg.from = lg.from || klDay(Date.now() - 29 * DAY); lg.to = lg.to || klDay(Date.now()); lg.n = 100;
    put(view, html`${title('Ledger', html`<button type="button" class="btn btn-ghost" id="g-csv">Download</button>`)}<p class="lead -mt-3 mb-6 max-w-[62ch] !text-[17px]">Every order, from what the buyer paid to the day it reached your bank. It updates by itself.</p>
      <div class="flex flex-wrap items-end gap-3 mb-6"><div><label class="label" for="g-from">From</label><input class="input input-sm" type="date" id="g-from" value="${lg.from}"/></div><div><label class="label" for="g-to">To</label><input class="input input-sm" type="date" id="g-to" value="${lg.to}"/></div><div class="flex-1 min-w-[170px]"><label class="label" for="g-ev">Event</label><select class="select input-sm" id="g-ev">${eventOptions(lg.event, 'All events')}</select></div><div class="flex-1 min-w-[170px]"><label class="label" for="g-show">Show</label><select class="select input-sm" id="g-show">${Object.entries(SHOWS).map(([k, l]) => html`<option value="${k}" ${k === lg.show ? html`selected` : ''}>${l}</option>`)}</select></div></div><div id="g-body"></div>`);
    const body = $('#g-body'), open = new Set(); let before = '';
    const when = (iso) => fmtDate(iso).replace(/^\w+, | \d{4}$/g, '');
    body.addEventListener('toggle', (e) => { const id = e.target.dataset && e.target.dataset.row; if (id) (e.target.open ? open.add(id) : open.delete(id)); }, true);
    const ask_ = (limit, offset) => api(`merchant?action=ledger&from=${encodeURIComponent(lg.from + 'T00:00:00+08:00')}&to=${encodeURIComponent(new Date(+new Date(lg.to + 'T00:00:00+08:00') + DAY - 1).toISOString())}&event_id=${lg.event}&show=${lg.show}&limit=${limit}&offset=${offset}`);
    const minus = (c) => (Number(c) ? fmtRM(-Math.abs(c)) : html`<span class="muted">0.00</span>`), signed = (c) => (Number(c) ? fmtRM(c) : html`<span class="muted">0.00</span>`);
    const bank = (r) => (Number(r.net) <= 0 ? ['', ''] : !r.payout_id ? ['muted', 'Clearing'] : r.payout_status === 'paid' ? ['volt', `In bank ${when(r.payout_at)}`] : r.payout_status === 'failed' ? ['signal', 'Returned'] : ['lav', `Due ${when(r.payout_at)}`]);
    const what = (r) => (r.dispute_status === 'open' ? html`<span class="badge badge-signal">Disputed</span><div class="muted tiny mt-1">${r.dispute_reason ? r.dispute_reason[0].toUpperCase() + r.dispute_reason.slice(1) : ''}${r.dispute_due_at ? `. Answer by ${when(r.dispute_due_at)}` : ''}</div>` : r.dispute_status === 'lost' ? html`<span class="badge badge-signal">Dispute lost</span>` : r.dispute_status === 'won' ? html`<span class="badge badge-volt">Dispute won</span>` : r.refund_problem ? html`<span class="badge badge-signal">Refund bounced</span>` : r.status === 'refunded' ? html`<span class="badge badge-muted">Refunded</span>` : Number(r.refunded) ? html`<span class="badge badge-muted">Part refunded</span>` : '');
    async function load(quiet) {
      if (!quiet) body.style.opacity = .5;
      let d; try { d = await ask_(lg.n, 0); } catch (e) { if (!quiet) { body.style.opacity = 1; toast(e.message, 'signal'); } return; }
      if (!body.isConnected) { clearInterval(beat); return; }
      body.style.opacity = 1; const now = JSON.stringify(d); if (now === before) return; before = now;
      const t = d.totals, cell = (l, v, cls) => html`<div class="${cls || ''}"><dt class="muted small">${l}</dt><dd class="m-0 mt-0.5 font-semibold num text-white whitespace-nowrap">${v}</dd></div>`;
      put(body, html`<section class="panel p-6 sm:p-8"><dl class="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-x-6 gap-y-5 m-0 text-[18px]">${cell('Buyers paid', fmtRM(t.gross))}${cell('Stripe', minus(t.stripe))}${cell('ENTRA', minus(t.entra))}${cell('Refunds', minus(t.refunded))}${cell('Disputes', signed(t.dispute_net))}${cell('You keep', html`<span class="text-volt">${fmtRM(t.net)}</span>`)}</dl>
          <p class="muted small mt-6 mb-0">${fmtRM(t.in_bank)} has reached your bank and ${fmtRM(t.waiting)} is still clearing.${Number(t.open_disputes) ? ` ${plural(t.open_disputes, 'dispute')} waiting for an answer in Stripe.` : ''}${Number(t.estimates) ? ` Stripe has not confirmed its fee on ${plural(t.estimates, 'order')} yet, so those are estimates.` : ''}</p></section>
        ${d.rows.length ? html`<div class="card mt-4 max-lg:hidden"><table class="tbl [&_td]:!px-2.5 [&_th]:!px-2.5"><thead><tr><th>Paid</th><th>Order</th><th class="r">Buyer paid</th><th class="r">Stripe</th><th class="r">ENTRA</th><th class="r !whitespace-normal">Refund or dispute</th><th class="r">You keep</th><th>Bank</th></tr></thead><tbody>${d.rows.map((r) => html`<tr><td class="whitespace-nowrap">${when(r.paid_at)}<div class="muted tiny">${ENTRA.fmtTime(r.paid_at)}</div></td><td><span class="block max-w-[190px] truncate" title="${r.buyer_email}">${r.buyer_email}</span><div class="muted tiny max-w-[190px] truncate">${r.event}</div>${what(r)}</td><td class="r">${fmtRM(r.gross)}</td><td class="r">${minus(r.stripe)}${!r.exact && html`<div class="muted tiny">estimate</div>`}</td><td class="r">${minus(r.entra)}</td><td class="r">${signed(r.dispute_net - r.refunded)}</td><td class="r font-semibold ${Number(r.net) < 0 ? 'text-[#FF8D97]' : 'text-white'}">${fmtRM(r.net)}</td><td>${bank(r)[1] && html`<span class="badge badge-${bank(r)[0]}">${bank(r)[1]}</span>`}</td></tr>`)}</tbody></table></div>
          <div class="card mt-4 lg:hidden px-4">${d.rows.map((r) => html`<details class="border-b border-white/10 last:border-0" data-row="${r.id}" ${open.has(r.id) ? html`open` : ''}><summary class="flex justify-between gap-4 py-3.5 cursor-pointer list-none [&::-webkit-details-marker]:hidden"><span class="min-w-0"><span class="block truncate text-white">${r.buyer_email}</span><span class="muted tiny block truncate">${when(r.paid_at)}, ${r.event}</span>${what(r)}</span><span class="text-right flex-none"><span class="font-semibold num whitespace-nowrap ${Number(r.net) < 0 ? 'text-[#FF8D97]' : 'text-white'}">${fmtRM(r.net)}</span><span class="muted tiny block">you keep</span></span></summary>
            <dl class="grid gap-1.5 pb-4 m-0 small">${[['Buyer paid', fmtRM(r.gross)], [`Stripe${r.exact ? '' : ', an estimate'}`, minus(r.stripe)], ['ENTRA', minus(r.entra)], Number(r.refunded) && ['Refunded', minus(r.refunded)], Number(r.dispute_net) && ['Dispute, with its fee', signed(r.dispute_net)]].filter(Boolean).map(([l, v]) => html`<div class="flex justify-between gap-4"><dt class="muted">${l}</dt><dd class="m-0 num">${v}</dd></div>`)}${bank(r)[1] && html`<div class="flex justify-between gap-4 pt-1.5"><dt class="muted">Bank</dt><dd class="m-0"><span class="badge badge-${bank(r)[0]}">${bank(r)[1]}</span></dd></div>`}</dl></details>`)}</div>
          <div class="flex flex-wrap items-center justify-between gap-3 mt-3"><p class="hint !mt-0">Showing ${fmtNum(d.rows.length)} of ${fmtNum(t.orders)}. Answer disputes and change your bank account in <a class="link" href="#money">Stripe</a>.</p>${d.rows.length < t.orders && html`<button type="button" class="btn btn-ghost btn-sm" id="g-more">Show more</button>`}</div>` : html`<div class="mt-4">${empty(lg.show === 'all' ? 'No sales in these dates' : 'Nothing here', lg.show === 'problem' ? 'No open disputes, bounced refunds or returned payouts.' : 'Try other dates, or show everything.')}</div>`}`);
      if ($('#g-more')) $('#g-more').onclick = () => { lg.n = Math.min(1000, lg.n + 200); load(); };
    }
    const pick = () => { const a = $('#g-from').value, b = $('#g-to').value; if (!a || !b || a > b) { toast('Choose a start and an end date.', 'signal'); return; } Object.assign(lg, { from: a, to: b, event: $('#g-ev').value, show: $('#g-show').value, n: 100 }); load(); };
    ['#g-from', '#g-to', '#g-ev', '#g-show'].forEach((k) => { $(k).onchange = pick; });
    $('#g-csv').onclick = (e) => busy(e.target, 'Preparing', async () => {
      const rows = []; for (;;) { const d = await ask_(1000, rows.length); rows.push(...d.rows); if (d.rows.length < 1000) break; }
      const rm = (c) => Number(c) / 100;
      saveCSV(`entra-ledger-${lg.from}-to-${lg.to}.csv`, ['Paid at', 'Receipt', 'Event', 'Buyer', 'Tickets', 'Buyer paid (RM)', 'Stripe fee (RM)', 'ENTRA fee (RM)', 'Refunded (RM)', 'Dispute (RM)', 'You keep (RM)', 'Stripe fee is', 'Dispute status', 'Payout', 'Payout status', 'Payout date'], rows.map((r) => [fmtDateTime(r.paid_at), r.receipt_no ? 'ENT-' + String(r.receipt_no).padStart(6, '0') : '', r.event, r.buyer_email, r.admissions, rm(r.gross), -rm(r.stripe), -rm(r.entra), -rm(r.refunded), rm(r.dispute_net), rm(r.net), r.exact ? 'Confirmed' : 'Estimate', r.dispute_status || '', r.payout_id || '', r.payout_status || '', r.payout_at ? fmtDate(r.payout_at) : '']));
    });
    await load(); clearInterval(beat); beat = setInterval(() => { if (!document.hidden && lg.n === 100) load(true); }, 15000);
  }

  // ---------- reports ----------
  const R = {
    sales: { name: 'Orders', measures: { ticket_sales: 'Ticket sales', you_receive: 'You receive', tickets: 'Tickets', orders: 'Orders', buyers: 'Buyers', average_order: 'Average order', discounts: 'Discounts given', buyer_total: 'Paid by buyers', booking_fees: 'Fees buyers paid', entra_fees: 'ENTRA fees', stripe_fees: 'Stripe fees', refunds: 'Refunds', disputes: 'Disputes' }, dims: { event: 'Event', day: 'Day', week: 'Week', month: 'Month', weekday: 'Day of the week', hour: 'Hour of the day', promo: 'Promo code', city: 'City', buyer: 'Buyer', status: 'Paid or refunded' }, status: { '': 'Paid and refunded', paid: 'Paid only', refunded: 'Refunded only' } },
    tickets: { name: 'Tickets', measures: { tickets: 'Tickets', checked_in: 'Came in', not_arrived: 'Not arrived', voided: 'Refunded' }, dims: { ticket_type: 'Ticket type', event: 'Event', sold_as: 'Sold as', day: 'Day sold', week: 'Week sold', month: 'Month sold', weekday: 'Day of the week', hour: 'Hour sold', entry_hour: 'Hour of arrival', city: 'City', status: 'Ticket status' }, status: { '': 'Any status', valid: 'Not arrived', used: 'Came in', void: 'Refunded' } },
  };
  const READY = [['Sales by event', { dataset: 'sales', group_by: ['event'], measures: ['ticket_sales', 'you_receive', 'tickets', 'orders'], status: 'paid', sort: 'ticket_sales', dir: 'desc', days: 365 }], ['Sales by day', { dataset: 'sales', group_by: ['day'], measures: ['ticket_sales', 'tickets'], status: 'paid', days: 30 }], ['Best ticket types', { dataset: 'tickets', group_by: ['event', 'ticket_type'], measures: ['tickets', 'checked_in'], sort: 'tickets', dir: 'desc', days: 365 }], ['Promo code results', { dataset: 'sales', group_by: ['promo'], measures: ['orders', 'ticket_sales', 'discounts'], status: 'paid', sort: 'orders', dir: 'desc', days: 90 }], ['Busiest buying hours', { dataset: 'sales', group_by: ['hour'], measures: ['orders', 'tickets'], status: 'paid', days: 90 }], ['Arrivals by hour', { dataset: 'tickets', group_by: ['entry_hour'], measures: ['checked_in'], status: 'used', days: 90 }], ['Best customers', { dataset: 'sales', group_by: ['buyer'], measures: ['ticket_sales', 'orders', 'tickets'], status: 'paid', sort: 'ticket_sales', dir: 'desc', days: 365 }], ['Where the money goes', { dataset: 'sales', group_by: ['month'], measures: ['buyer_total', 'stripe_fees', 'entra_fees', 'refunds', 'disputes', 'you_receive'], status: '', days: 365 }], ['Refunds by event', { dataset: 'sales', group_by: ['event'], measures: ['orders', 'ticket_sales'], status: 'refunded', sort: 'orders', dir: 'desc', days: 365 }]];
  let spec = { ...READY[0][1], event_id: '' }, saved = [];
  async function reports() {
    ({ reports: saved } = await api('merchant?action=saved-reports'));
    put(view, html`${title('Reports')}<p class="lead -mt-3 mb-6 max-w-[60ch] !text-[17px]">Choose what to count and how to group it. Start from a ready one, then change anything.</p><div class="flex flex-wrap gap-2 mb-7" id="r-ready"></div><div class="grid xl:grid-cols-[340px_1fr] gap-7 items-start"><form class="card p-6 grid gap-5" id="r-form"></form><div id="r-out" class="min-w-0"></div></div>`);
    const chips = () => put('#r-ready', html`${READY.map(([n], i) => html`<button type="button" class="btn btn-ghost btn-sm" data-ready="${i}">${n}</button>`)}${saved.map((r, i) => html`<span class="inline-flex"><button type="button" class="btn btn-sm bg-lavender text-ink !rounded-r-none" data-saved="${i}">${r.name}</button><button type="button" class="btn btn-sm bg-lavender/70 text-ink !rounded-l-none !px-2.5" data-drop="${r.id}" aria-label="Delete ${r.name}">&times;</button></span>`)}`);
    const opt = (o, pick, none) => html`${none && html`<option value="">${none}</option>`}${Object.entries(o).map(([k, l]) => html`<option value="${k}" ${k === pick ? html`selected` : ''}>${l}</option>`)}`;
    function form() {
      const d = R[spec.dataset], g = spec.group_by || [];
      put('#r-form', html`<div><div class="label">Look at</div><div class="seg">${Object.entries(R).map(([k, v]) => html`<button type="button" data-set-data="${k}" aria-pressed="${k === spec.dataset}">${v.name}</button>`)}</div></div>
        <fieldset class="border-0 p-0 m-0"><legend class="label">Count</legend><div class="grid grid-cols-2 gap-2">${Object.entries(d.measures).map(([k, l]) => html`<label class="check small"><input type="checkbox" name="m" value="${k}" ${spec.measures.includes(k) ? html`checked` : ''}/>${l}</label>`)}</div></fieldset>
        <div class="grid grid-cols-2 gap-3"><div><label class="label" for="r-g1">Group by</label><select class="select input-sm" id="r-g1">${opt(d.dims, g[0], 'One total')}</select></div><div><label class="label" for="r-g2">Then by</label><select class="select input-sm" id="r-g2">${opt(d.dims, g[1], 'Nothing')}</select></div></div>
        <div class="grid grid-cols-2 gap-3"><div><label class="label" for="r-from">From</label><input class="input input-sm" type="date" id="r-from" value="${spec.from_day || klDay(Date.now() - ((spec.days || 30) - 1) * DAY)}"/></div><div><label class="label" for="r-to">To</label><input class="input input-sm" type="date" id="r-to" value="${spec.to_day || klDay(Date.now())}"/></div></div>
        <div><label class="label" for="r-ev">Event</label><select class="select input-sm" id="r-ev">${eventOptions(spec.event_id, 'All events')}</select></div>
        <div><label class="label" for="r-st">Include</label><select class="select input-sm" id="r-st">${opt(d.status, spec.status || '')}</select></div>
        <div class="grid grid-cols-2 gap-3"><div><label class="label" for="r-so">Sort by</label><select class="select input-sm" id="r-so">${opt({ ...Object.fromEntries(g.filter(Boolean).map((k) => [k, d.dims[k]])), ...Object.fromEntries(spec.measures.map((k) => [k, d.measures[k]])) }, spec.sort)}</select></div><div><label class="label" for="r-di">Order</label><select class="select input-sm" id="r-di">${opt({ asc: 'Lowest first', desc: 'Highest first' }, spec.dir || 'asc')}</select></div></div>
        <button class="btn btn-volt">Run report</button>`);
    }
    const read = () => { const f = $('#r-form'); spec = { dataset: spec.dataset, measures: $$('[name=m]:checked', f).map((x) => x.value).slice(0, 8), group_by: [...new Set([$('#r-g1').value, $('#r-g2').value].filter(Boolean))], from_day: $('#r-from').value, to_day: $('#r-to').value, event_id: $('#r-ev').value, status: $('#r-st').value, sort: $('#r-so').value, dir: $('#r-di').value }; };
    // What the server gets: only choices from fixed lists, and two dates.
    const send = () => { const { days, from_day, to_day, ...s } = spec; const a = from_day || klDay(Date.now() - ((days || 30) - 1) * DAY), b = to_day || klDay(Date.now()); return { ...s, from: `${a}T00:00:00+08:00`, to: new Date(+new Date(`${b}T00:00:00+08:00`) + DAY).toISOString(), limit: 2000 }; };
    const label = (k) => R[spec.dataset].measures[k] || R[spec.dataset].dims[k] || k;
    const show = (v, c) => (c.type === 'money' ? fmtRM(v) : c.type === 'number' ? fmtNum(v) : c.key === 'day' ? fmtDate(v + 'T04:00:00Z') : c.key === 'weekday' ? { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' }[v.slice(2)] || v : c.key === 'month' ? new Date(v + '-15').toLocaleDateString('en-MY', { month: 'long', year: 'numeric' }) : c.key === 'status' ? { paid: 'Paid', refunded: 'Refunded', valid: 'Not arrived', used: 'Came in', void: 'Refunded' }[v] || v : v);
    async function run(btn) {
      if (!spec.measures.length) { toast('Choose at least one thing to count.', 'signal'); return; }
      const out = $('#r-out'); out.style.opacity = .5;
      await busy(btn || $('#r-form button.btn-volt'), 'Running', async () => {
        const d = await api('merchant?action=report', { body: { spec: send() } }); if (!out.isConnected) return;
        const names = d.columns.filter((c) => c.type === 'text'), nums = d.columns.filter((c) => c.type !== 'text'), first = nums[0], what = (r) => names.map((c) => show(r[c.key], c)).join(', ') || 'Total', time = names.length === 1 && ['day', 'week', 'month', 'hour', 'weekday', 'entry_hour'].includes(names[0].key);
        const adds = nums.filter((c) => !['buyers', 'average_order'].includes(c.key));
        const heading = `${label(first.key)}${names.length ? ' by ' + names.map((c) => label(c.key).toLowerCase()).join(' and ') : ''}`;
        put(out, html`<div class="flex flex-wrap items-center justify-between gap-3 mb-5"><h2 class="h3 !text-[22px]">${heading}</h2><div class="flex gap-2"><button type="button" class="btn btn-ghost btn-sm" id="r-save">Save report</button><button type="button" class="btn btn-ghost btn-sm" id="r-csv">Download</button></div></div>
          ${d.rows.length ? html`${names.length > 0 && html`<div class="card p-5 sm:p-7 mb-4" id="r-chart"></div>`}<div class="card scroll-x"><table class="tbl"><thead><tr>${d.columns.map((c) => html`<th class="${c.type === 'text' ? '' : 'r'}">${label(c.key)}</th>`)}</tr></thead><tbody>${d.rows.slice(0, 500).map((r) => html`<tr>${d.columns.map((c) => html`<td class="${c.type === 'text' ? '' : 'r'}" ${c.type === 'text' ? html`style="overflow-wrap:anywhere"` : ''}>${show(r[c.key], c)}</td>`)}</tr>`)}</tbody>${names.length > 0 && d.rows.length > 1 && html`<tfoot><tr class="font-semibold text-white">${d.columns.map((c, i) => html`<td class="${c.type === 'text' ? '' : 'r'} border-t border-white/20">${i === 0 ? 'Total' : c.type === 'text' ? '' : adds.includes(c) ? show(d.rows.reduce((n, r) => n + Number(r[c.key]), 0), c) : ''}</td>`)}</tr></tfoot>`}</table></div>${d.rows.length > 500 && html`<p class="hint">Showing 500 of ${fmtNum(d.rows.length)} rows. Download to get them all.</p>`}` : empty('Nothing matches', 'Try a longer time, another event, or include every status.')}`);
        const chart = $('#r-chart');
        if (chart) { const f = (v) => show(v, first), pts = d.rows.map((r) => ({ label: time ? what(r).replace(/, \d{4}$/, '').slice(0, 11) : what(r), long: what(r), value: Number(r[first.key]) })); if (time) ENTRA.columns(chart, spec.sort && spec.sort !== names[0].key ? [...pts.keys()].sort((a, b) => (d.rows[a][names[0].key] < d.rows[b][names[0].key] ? -1 : 1)).map((i) => pts[i]) : pts.slice()[spec.dir === 'desc' ? 'reverse' : 'slice'](), { format: f, axis: first.type === 'money' ? fmtShort : fmtNum, head: [label(names[0].key), label(first.key)] }); else put(chart, ENTRA.hbars([...pts].sort((a, b) => b.value - a.value).slice(0, 12), { format: f })); }
        $('#r-csv').onclick = () => saveCSV('report.csv', d.columns.map((c) => label(c.key) + (c.type === 'money' ? ' (RM)' : '')), d.rows.map((r) => d.columns.map((c) => (c.type === 'money' ? Number(r[c.key]) / 100 : c.type === 'number' ? Number(r[c.key]) : show(r[c.key], c)))));
        $('#r-save').onclick = async (e) => { const name = await ask({ title: 'Save this report', text: 'It keeps your choices, not today\'s numbers. You can run it again whenever you like.', input: 'Name', value: heading.slice(0, 80), action: 'Save report' }); if (name) await busy(e.target, 'Saving', async () => { const { report } = await api('merchant?action=save-report', { body: { name, spec: { ...send(), days: spec.days, from_day: spec.from_day, to_day: spec.to_day } } }); saved.push(report); chips(); toast('Saved. Find it at the top.', 'volt'); }); };
      });
      out.style.opacity = 1;
    }
    $('#r-form').addEventListener('submit', (e) => { e.preventDefault(); read(); run(); });
    $('#r-form').addEventListener('change', () => { read(); form(); });
    $('#r-form').addEventListener('click', (e) => { const b = e.target.closest('[data-set-data]'); if (b && b.dataset.setData !== spec.dataset) { spec = b.dataset.setData === 'sales' ? { ...READY[0][1], event_id: '' } : { ...READY[2][1], event_id: '' }; form(); run(); } });
    $('#r-ready').onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.drop) { if (await ask({ title: 'Delete this report?', text: 'Your sales are not affected.', action: 'Delete', danger: true })) { await api('merchant?action=delete-report', { body: { id: b.dataset.drop } }); saved = saved.filter((r) => r.id !== b.dataset.drop); chips(); } return; }
      if (b.dataset.ready) spec = { ...READY[b.dataset.ready][1], event_id: '' };
      else { const { from, to, limit, ...s } = saved[b.dataset.saved].spec; spec = s.days ? { ...s, from_day: undefined, to_day: undefined } : s; }
      form(); run();
    };
    chips(); form(); await run();
  }

  // ---------- promo codes ----------
  async function promos() {
    const { promos: list } = await api('merchant?action=promos');
    put(view, html`${title('Promo codes', html`<button type="button" class="btn btn-volt" id="p-new">New code</button>`)}${list.length ? html`<div class="card scroll-x"><table class="tbl min-w-[720px]"><thead><tr><th>Code</th><th>Discount</th><th>Works for</th><th class="r">Used</th><th class="r">Given away</th><th>Ends</th><th>On</th></tr></thead><tbody>${list.map((p) => html`<tr><td class="font-semibold text-white">${p.code}</td><td>${p.kind === 'percent' ? `${p.value}%` : fmtRM(p.value)}</td><td>${p.events ? p.events.title : 'All events'}</td><td class="r">${fmtNum(p.used)}${p.max_uses ? ` of ${fmtNum(p.max_uses)}` : ''}</td><td class="r">${fmtRM(p.discounts_cents)}</td><td>${p.ends_at ? (new Date(p.ends_at) < Date.now() ? 'Ended' : fmtDate(p.ends_at)) : 'No end date'}</td><td><label class="switch"><input type="checkbox" data-promo="${p.id}" ${p.active ? html`checked` : ''} aria-label="${p.code} is on"/><span></span></label></td></tr>`)}</tbody></table></div>` : empty('No codes yet', 'Try an early-bird code for your first buyers, or one for each partner so you can see who brings people in.')}`);
    $('#p-new').onclick = () => {
      const d = modal({ title: 'New promo code', body: html`<form class="grid gap-5" novalidate><div><label class="label" for="p-code">Code</label><input class="input uppercase" id="p-code" maxlength="24" autocomplete="off" placeholder="EARLYBIRD"/></div>
        <div class="grid grid-cols-2 gap-4"><div><label class="label" for="p-kind">Discount</label><select class="select" id="p-kind"><option value="percent">Percentage</option><option value="amount">Amount in RM</option></select></div><div><label class="label" for="p-val"><span id="p-lab">Percent off</span></label><input class="input" id="p-val" inputmode="decimal" placeholder="10"/></div></div>
        <div><label class="label" for="p-ev">Works for</label><select class="select" id="p-ev">${eventOptions('', 'All events')}</select></div>
        <div class="grid grid-cols-2 gap-4"><div><label class="label" for="p-max">Number of orders</label><input class="input" id="p-max" inputmode="numeric" placeholder="No limit"/></div><div><label class="label" for="p-end">Last day</label><input class="input" id="p-end" type="date"/></div></div><p class="hint !mt-0">The discount comes off your ticket price. An amount is taken once per order.</p><button class="btn btn-volt">Create code</button></form>` });
      $('#p-kind', d).onchange = (e) => { $('#p-lab', d).textContent = e.target.value === 'percent' ? 'Percent off' : 'RM off'; };
      $('form', d).addEventListener('submit', (e) => { e.preventDefault(); const kind = $('#p-kind', d).value, v = parseFloat($('#p-val', d).value), end = $('#p-end', d).value;
        busy($('form button', d), 'Creating', async () => { await api('merchant?action=save-promo', { body: { code: $('#p-code', d).value, kind, value: kind === 'percent' ? v : Math.round(v * 100), event_id: $('#p-ev', d).value || null, max_uses: $('#p-max', d).value || null, ends_at: end ? `${end}T23:59:59+08:00` : null } }); d.close(); toast('Code created.', 'volt'); await promos(); }); });
      $('#p-code', d).focus();
    };
  }
  view.addEventListener('change', async (e) => { const t = e.target.closest('[data-promo]'); if (!t) return; t.disabled = true; try { await api('merchant?action=toggle-promo', { body: { id: t.dataset.promo, active: t.checked } }); toast(t.checked ? 'Code is on.' : 'Code is off.'); } catch (x) { t.checked = !t.checked; toast(x.message, 'signal'); } t.disabled = false; });

  // ---------- venues ----------
  let venueList = [];
  async function venues() {
    ({ venues: venueList } = await api('merchant?action=venues'));
    put(view, html`${title('Venues', html`<button type="button" class="btn btn-volt" data-venue="">New venue</button>`)}${venueList.length ? html`<div class="grid sm:grid-cols-2 gap-5">${venueList.map((v) => html`<article class="card p-5">${ENTRA.seatMap({ url: v.seatmap_url, zones: v.seatmap_zones }) || html`<div class="map blank"><div class="stage">Stage</div></div>`}<div class="flex items-start justify-between gap-4 mt-4"><div><h2 class="h3">${v.name}</h2><p class="muted small m-0">${[v.city, v.seatmap_zones.length ? plural(v.seatmap_zones.length, 'zone') : 'No zones yet'].filter(Boolean).join(', ')}</p></div><button type="button" class="btn btn-ghost btn-sm" data-venue="${v.id}">Edit</button></div></article>`)}</div>` : empty('Save a venue once, use it every time', 'Draw the zones of a place you use often. When you make an event there, choose the venue and link each zone to a ticket.', html`<button type="button" class="btn btn-volt" data-venue="">New venue</button>`)}`);
  }
  on(view, 'click', '[data-venue]', (b) => {
    const v = venueList.find((x) => x.id === b.dataset.venue), st = { url: v ? v.seatmap_url || '' : '', zones: v ? JSON.parse(JSON.stringify(v.seatmap_zones)) : [] };
    const d = modal({ title: v ? 'Edit venue' : 'New venue', wide: true, body: html`<div class="grid sm:grid-cols-2 gap-4 mb-6"><div><label class="label" for="v-name">Venue name</label><input class="input" id="v-name" maxlength="160" value="${v ? v.name : ''}"/></div><div><label class="label" for="v-city">City</label><input class="input" id="v-city" maxlength="80" value="${v ? v.city || '' : ''}"/></div></div><div id="v-map"></div>
      ${v && html`<p class="hint mt-5">Events that already use this venue keep their own map. Change those in the event itself.</p>`}<div class="flex flex-wrap justify-between gap-3 mt-7">${v ? html`<button type="button" class="btn btn-signal" id="v-del">Delete venue</button>` : html`<span></span>`}<button type="button" class="btn btn-volt" id="v-save">Save venue</button></div>` });
    ENTRA.seatmapEditor($('#v-map', d), st, {});
    $('#v-save', d).onclick = (e) => busy(e.target, 'Saving', async () => { await api('merchant?action=save-venue', { body: { id: v && v.id, name: $('#v-name', d).value, city: $('#v-city', d).value, seatmap_url: st.url, seatmap_zones: st.zones } }); d.close(); toast('Venue saved.', 'volt'); await venues(); });
    if (v) $('#v-del', d).onclick = async (e) => { if (await ask({ title: `Delete ${v.name}?`, text: 'Events that use it are not changed.', action: 'Delete venue', danger: true })) await busy(e.target, 'Deleting', async () => { await api('merchant?action=delete-venue', { body: { id: v.id } }); d.close(); await venues(); }); };
  });

  // ---------- team ----------
  async function team() {
    const { staff } = await api('merchant?action=staff');
    put(view, html`${title('Team')}<form class="card p-6 grid sm:grid-cols-[1.4fr_1fr_auto] gap-4 items-end mb-6" id="t-form" novalidate><div><label class="label" for="t-email">Their email</label><input class="input" id="t-email" type="email" autocomplete="off"/></div><div><label class="label" for="t-role">Role</label><select class="select" id="t-role">${Object.entries(ROLES).reverse().map(([k, v]) => html`<option value="${k}">${v[0]}</option>`)}</select></div><button class="btn btn-volt">Send invitation</button><dl class="col-span-full grid sm:grid-cols-3 gap-x-6 gap-y-3 m-0 pt-4 border-t border-white/10 small">${Object.values(ROLES).map(([a, t]) => html`<div><dt class="text-white font-semibold">${a}</dt><dd class="muted m-0">${t}</dd></div>`)}</dl></form>
      ${staff.length ? html`<div class="card scroll-x"><table class="tbl"><thead><tr><th>Person</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${staff.map((s) => html`<tr><td style="overflow-wrap:anywhere">${s.email}</td><td>${(ROLES[s.role] || ROLES.gate)[0]}</td><td>${s.joined ? html`<span class="badge badge-volt">Joined</span>` : html`<span class="badge badge-muted">Invited</span>`}</td><td class="text-right"><button type="button" class="btn btn-signal btn-sm" data-out="${s.id}" data-who="${s.email}">Remove</button></td></tr>`)}</tbody></table></div>` : empty('Only you so far', 'Give each person their own sign-in, with a code from their own phone. Only you can change the plan, the bank account and this page.')}`);
    $('#t-form').addEventListener('submit', (e) => { e.preventDefault(); busy($('#t-form button'), 'Sending', async () => { await api('merchant?action=add-staff', { body: { email: $('#t-email').value, role: $('#t-role').value } }); toast('Invitation sent.', 'volt'); await team(); }); });
  }
  on(view, 'click', '[data-out]', async (b) => { if (await ask({ title: 'Remove this person?', text: `${b.dataset.who} loses access straight away.`, action: 'Remove', danger: true })) await busy(b, 'Removing', async () => { await api('merchant?action=remove-staff', { body: { id: b.dataset.out } }); await team(); }); });

  // ---------- money ----------
  const PAYOUT = { paid: ['volt', 'Arrived'], in_transit: ['lav', 'On its way'], pending: ['lav', 'Preparing'], failed: ['signal', 'Your bank returned it'], canceled: ['muted', 'Cancelled'] };
  async function money() {
    const m = await api('merchant?action=money'), month = klDay(Date.now()).slice(0, 7);
    const say = !m.connected ? null : !m.charges ? ['signal', m.needs ? `Stripe has paused your payments and needs ${plural(m.needs, 'thing')} from you.` : 'Stripe is checking your account. You cannot take payments yet.'] : !m.payouts ? ['signal', 'You can take payments, but Stripe has not opened payouts to your bank yet. Open Stripe to see what it needs.'] : m.needs ? ['', `Stripe will soon need ${plural(m.needs, 'more detail')} from you. Add it now so nothing stops.`] : null;
    put(view, html`${title('Money')}
      ${m.on_hold && html`<div class="notice notice-signal mb-6">Automatic payouts to your bank are on hold while ENTRA checks something. Your money is safe in your Stripe balance. Email <a class="link" href="mailto:merchant@entra.sbs">merchant@entra.sbs</a>.</div>`}
      ${m.connected ? html`<section class="panel p-7 sm:p-9"><div class="flex flex-wrap items-start justify-between gap-6"><div><h2 class="h3 !text-[24px]">Your Stripe account</h2><p class="muted mt-1 mb-0 max-w-[52ch]">Buyers pay you directly. Stripe sends the money to your bank by itself.</p></div><div class="flex flex-wrap gap-3">${(!m.charges || m.needs > 0) && me.role === 'owner' && html`<button type="button" class="btn btn-volt" data-connect>Finish on Stripe</button>`}<a class="btn btn-ghost" href="${m.dashboard}" target="_blank" rel="noopener">Open Stripe</a></div></div>
          ${say && html`<div class="notice ${say[0] && 'notice-' + say[0]} mt-6">${say[1]}</div>`}
          <dl class="grid sm:grid-cols-2 gap-6 mt-7 mb-0"><div><dt class="muted small">Ready to send to your bank</dt><dd class="m-0 mt-1 text-[30px] font-semibold text-white num leading-tight">${fmtRM(m.available_cents)}</dd></div><div><dt class="muted small">Still clearing</dt><dd class="m-0 mt-1 text-[30px] font-semibold text-white num leading-tight">${fmtRM(m.pending_cents)}</dd></div></dl></section>
        <p class="hint mt-4 max-w-[70ch]">Refunds and payment disputes come out of this balance. Keep enough in it until your event is over.</p>
        <section class="mt-10"><h2 class="h3 !text-[22px] mb-4">Sent to your bank</h2>${m.history.length ? html`<div class="card scroll-x"><table class="tbl"><thead><tr><th>Arrives</th><th class="r">Amount</th><th>Status</th></tr></thead><tbody>${m.history.map((h) => html`<tr><td>${fmtDate(h.arrives)}</td><td class="r font-semibold text-white">${fmtRM(h.amount_cents)}</td><td><span class="badge badge-${(PAYOUT[h.status] || PAYOUT.pending)[0]}">${(PAYOUT[h.status] || PAYOUT.pending)[1]}</span>${h.problem && html`<div class="muted tiny mt-1">${h.problem}</div>`}</td></tr>`)}</tbody></table></div>` : html`<p class="muted m-0">Nothing yet. Your first payout usually takes about a week after your first sale.</p>`}</section>`
        : html`<div class="panel p-9 sm:p-12"><h2 class="h3 !text-[24px]">Connect Stripe to get paid</h2><p class="muted mt-2 mb-6 max-w-[56ch]">Buyers pay straight into your own Stripe account, and Stripe sends it to your bank. Use an account you already have, or make one in about five minutes.</p>${me.role === 'owner' ? html`<button type="button" class="btn btn-volt" data-connect>Connect with Stripe</button>` : html`<p class="m-0">Only the account owner can do this.</p>`}</div>`}
      <section class="mt-12"><h2 class="h3 !text-[22px]">Sales statement</h2><p class="muted mt-1 mb-5">A PDF for each event with what buyers paid, every fee, and what you received. Useful for your accountant.</p><form class="flex flex-wrap items-end gap-3" id="b-form"><div><label class="label" for="b-from">From</label><input class="input input-sm" type="date" id="b-from" value="${month}-01"/></div><div><label class="label" for="b-to">To</label><input class="input input-sm" type="date" id="b-to" value="${klDay(Date.now())}"/></div><button class="btn btn-ghost btn-sm !min-h-[38px]">Download statement</button></form></section>`);
    $('#b-form').addEventListener('submit', (e) => { e.preventDefault(); const a = $('#b-from').value, b = $('#b-to').value; if (!a || !b || a > b) { toast('Choose a start and an end date.', 'signal'); return; } busy($('#b-form button'), 'Preparing', () => download(`merchant?action=statement&from=${encodeURIComponent(`${a}T00:00:00+08:00`)}&to=${encodeURIComponent(new Date(+new Date(`${b}T00:00:00+08:00`) + DAY - 1).toISOString())}`, `entra-statement-${a}-to-${b}.pdf`)); });
  }
  const away = (b, action, body) => busy(b, 'Opening', async () => { location.href = (await api('merchant?action=' + action, { body })).url; await new Promise((r) => setTimeout(r, 8000)); });
  on(view, 'click', '[data-connect]', (b) => away(b, 'create-connect-link', { from: 'dashboard' }));

  // ---------- plan ----------
  function plan() {
    const o = me.org, id = me.plan.id, paying = !!o.stripe_subscription_id, year = o.plan_interval === 'year', r = me.fee_rate;
    const cost = id === 'free' ? 'RM 0 a month' : id === 'enterprise' ? 'By contract with ENTRA' : !paying ? 'Switched on by ENTRA' : year ? `${plain(priceOf('yearly_price_cents'))} a year` : `${plain(priceOf('monthly_price_cents'))} a month`;
    const when = o.plan_renews_at ? fmtDate(o.plan_renews_at) : '', state = !paying ? '' : o.plan_status === 'ending' ? `Ends ${when}. You keep Premium until then.` : o.plan_status === 'past_due' ? 'Your last payment failed. Update your card to keep Premium.' : `Renews ${when}.`;
    const save = priceOf('monthly_price_cents') * 12 - priceOf('yearly_price_cents'), ex = (p) => ENTRA.moneyFor(r, 5500, 1, p), line = (a, b) => html`<div class="flex justify-between gap-4 py-2 border-b border-white/10"><span class="muted">${a}</span><span class="num">${b}</span></div>`;
    put(view, html`${title('Plan')}
      <section class="panel p-7 sm:p-9"><div class="flex flex-wrap items-start justify-between gap-6"><div><div class="flex items-center gap-3">${ENTRA.tier(me.plan)}${paying && html`<span class="muted small">${year ? 'Paid yearly' : 'Paid monthly'}</span>`}</div><p class="text-[26px] font-semibold text-white mt-3 mb-0">${cost}</p>${state && html`<p class="${o.plan_status === 'past_due' ? 'text-[#FF8D97]' : 'muted'} mt-1 mb-0">${state}</p>`}</div>
          <div class="flex flex-wrap gap-3">${id === 'free' && html`<button type="button" class="btn btn-volt" data-upgrade>Move to Premium</button>`}${paying && !year && o.plan_status !== 'ending' && save > 0 && html`<button type="button" class="btn btn-volt" id="p-year">Pay yearly, save ${plain(save)}</button>`}${o.stripe_customer_id && html`<button type="button" class="btn btn-ghost" id="p-portal">Card, invoices and cancelling</button>`}</div></div>
        <div class="mt-7">${me.ticket_limit == null ? html`<b>Unlimited tickets</b>` : usage()}</div></section>
      <section class="mt-10"><h2 class="h3 !text-[22px]">What a RM 55 ticket costs you</h2><p class="muted mt-1 mb-5 max-w-[64ch]">ENTRA takes ${feeText(r)} per ticket. Stripe takes about ${(r.card_bps / 100).toFixed(2).replace(/\.?0+$/, '')}% + ${fmtRM(r.card_fixed)} per order. You choose who pays them in each event, under Fees.</p>
        <div class="grid sm:grid-cols-2 gap-4">${[['buyer', 'Buyers pay the fees'], ['organizer', 'You pay the fees']].map(([k, l]) => { const x = ex(k); return html`<div class="card p-6"><h3 class="h3 mb-3">${l}</h3>${line('Buyer pays', fmtRM(x.total))}${line('Stripe', '-' + fmtRM(x.stripe))}${line('ENTRA', '-' + fmtRM(x.entra))}<div class="flex justify-between gap-4 pt-3 text-[20px] font-semibold text-white"><span>You receive</span><span class="num">${fmtRM(x.receive)}</span></div></div>`; })}</div></section>
      ${id !== 'enterprise' && html`<p class="muted mt-8">Selling thousands of tickets a month? <a class="link" href="/contact?type=sales&topic=pricing" target="_blank" rel="noopener">Ask for a contract price</a></p>`}`);
    if ($('#p-portal')) $('#p-portal').onclick = (e) => away(e.target, 'billing-portal', {});
    if ($('#p-year')) $('#p-year').onclick = (e) => away(e.target, 'billing-portal', { change: true });
  }

  // ---------- settings ----------
  function settings() {
    const o = me.org;
    put(view, html`${title('Settings')}<section class="card p-6 sm:p-8"><div class="flex flex-wrap items-start justify-between gap-4"><div><h2 class="h3">Business details</h2><p class="muted mt-1 mb-0">${o.name}${o.ssm_number ? `, ${o.ssm_number}` : ''}</p></div><a class="btn btn-ghost btn-sm" href="/merchant/onboarding?step=profile">Change</a></div></section>
      <section class="card p-6 sm:p-8 mt-4"><h2 class="h3">Signing in</h2><p class="muted mt-1">You sign in as ${me.user.email}, with a code from your authenticator app. <span class="badge badge-volt">Two-step sign-in is on</span></p>
        <form class="grid sm:grid-cols-[1fr_auto] gap-3 items-end max-w-[520px] mt-6" id="s-pass" novalidate><div><label class="label" for="s-new">New password</label><input class="input" id="s-new" type="password" autocomplete="new-password"/></div><button class="btn btn-ghost">Save password</button></form>
        <hr class="rule my-7"/><button type="button" class="btn btn-signal btn-sm" id="s-all">Sign out on every device</button><p class="hint">Use this if a phone or laptop goes missing.</p></section>
      ${o.tos_accepted_at && html`<p class="muted small mt-5">You accepted the <a class="link" href="/legal#sales-agreement" target="_blank" rel="noopener">ENTRA Merchant Sales Agreement</a> on ${fmtDate(o.tos_accepted_at)}, version ${o.tos_version}.</p>`}`);
    $('#s-pass').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#s-new').value; if (v.length < 10) { toast('Use at least 10 characters.', 'signal'); return; } busy($('#s-pass button'), 'Saving', async () => { const { error } = await ENTRA.supa().auth.updateUser({ password: v }); if (error) throw error; $('#s-new').value = ''; toast('Password saved.', 'volt'); }); });
    $('#s-all').onclick = async () => { if (await ask({ title: 'Sign out everywhere?', text: 'You will need to sign in again on this device too.', action: 'Sign out everywhere', danger: true })) { await ENTRA.supa().auth.signOut({ scope: 'global' }); location.href = '/merchant/login'; } };
  }

  // ---------- start ----------
  let beat = 0; // the pages that keep themselves up to date
  const SHOW = { home, events, live, ledger, orders, analytics, reports, promos, venues, team, money, plan, settings };
  async function route() {
    const want = location.hash.slice(1), t = TABS.find((x) => x[0] === want && sees(x)) || TABS[0];
    clearInterval(beat);
    tab = t[0]; side(); document.title = `${t[1]}. ENTRA`;
    if (t[2] && !has(t[2])) { locked(t); return; }
    wait();
    try { await SHOW[tab](); } catch (e) { put(view, html`<div class="notice notice-signal">${e.message}</div><button type="button" class="btn btn-ghost mt-5" id="retry">Try again</button>`); $('#retry').onclick = route; }
    if (tab === t[0]) scrollTo({ top: 0 });
  }
  (async function () {
    try { me = await api('merchant?action=me'); }
    catch (e) { put('#dash', html`<div class="notice notice-signal mt-10">${e.message}</div><div class="flex gap-3 mt-5"><button type="button" class="btn btn-ghost" id="again">Try again</button><button type="button" class="btn btn-ghost" id="leave">Sign out</button></div>`); $('#again').onclick = () => location.reload(); $('#leave').onclick = () => ENTRA.signOut(); return; }
    if (me.role === 'gate') { location.replace('/scanner'); return; }
    ENTRA.supportFor({ email: me.user.email, name: me.user.name, org: me.org.name }); ENTRA.account(me);
    const paid = qs('upgraded'), back = qs('stripe'), hello = qs('welcome');
    if (paid || back || hello) history.replaceState(null, '', location.pathname + location.hash);
    if (paid) { try { await api('merchant?action=sync-billing', { body: { session_id: paid } }); me = await api('merchant?action=me'); ENTRA.account(me); toast(me.plan.id === 'premium' ? 'Welcome to Premium. Everything is unlocked.' : 'Your payment is still being confirmed. Refresh in a minute.', 'volt'); } catch (e) { toast(e.message, 'signal'); } }
    if (back) { try { const r = await api('merchant?action=sync-connect', { body: {} }); me.org = { ...me.org, ...r.org, plans: undefined }; toast(r.org.stripe_charges_enabled ? 'Stripe is connected. You can take payments.' : 'Stripe is still checking your details.', r.org.stripe_charges_enabled ? 'volt' : ''); } catch (e) { toast(e.message, 'signal'); } }
    if (hello) ENTRA.offer(me);
    addEventListener('hashchange', route);
    await route();
  })();
})();
