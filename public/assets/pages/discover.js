/* ENTRA: what is on sale */
(function () {
  'use strict';
  const { $, html, put, qs, api, fmtDate, fmtRM, poster } = ENTRA;
  const results = $('#d-events') || $('#d-list');
  const initialQ = qs('q') || '';
  if ($('#d-q') && initialQ) $('#d-q').value = initialQ;
  let events = [], cat = ENTRA.INDUSTRIES.includes(qs('category')) ? qs('category') : '';
  put('#d-cat', html`<option value="">Every kind of event</option>${ENTRA.INDUSTRIES.map((i) => html`<option ${i === cat ? html`selected` : ''}>${i}</option>`)}`);
  const syncUrl = () => {
    const u = new URL(location.href);
    if (cat) u.searchParams.set('category', cat); else u.searchParams.delete('category');
    const q = $('#d-q') ? $('#d-q').value.trim() : '';
    if (q) u.searchParams.set('q', q); else u.searchParams.delete('q');
    history.replaceState(null, '', u.pathname + (u.search || ''));
  };
  const card = (e) => html`<a href="/event?slug=${encodeURIComponent(e.slug)}" class="group block no-underline text-[color:var(--text)]">
    <div class="rounded-[16px] overflow-hidden bg-midnight" style="aspect-ratio:16/9">${e.banner_url ? html`<img src="${e.banner_url}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;display:block"/>` : poster(e.slug)}</div>
    <div class="mt-4 text-lavender text-[15px]">${fmtDate(e.event_date)}</div><h2 class="h3 mt-1 group-hover:underline underline-offset-4 decoration-1" style="overflow-wrap:anywhere">${e.title}</h2>
    <div class="muted small mt-1">${[e.venue, e.city].filter(Boolean).join(', ')}</div><div class="mt-2 font-medium">${e.sold_out ? html`<span class="badge badge-signal">Sold out</span>` : 'From ' + fmtRM(e.min_price_cents)}</div></a>`;
  function draw() {
    const q = $('#d-q').value.trim().toLowerCase();
    const list = events.filter((e) => (!cat || e.category === cat) && (!q || [e.title, e.organizer, e.venue, e.city].join(' ').toLowerCase().includes(q)));
    put(results, list.length ? html`<div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-11">${list.map(card)}</div>`
      : events.length ? html`<div class="panel p-10 text-center"><h2 class="h3 !text-[22px]">Nothing matches that</h2><p class="muted mt-2">Try another word, or look at every kind of event.</p><button type="button" class="btn btn-ghost mt-3" id="d-clear">Show all events</button></div>`
      : html`<div class="panel p-10 sm:p-14 text-center"><h2 class="h2">The first events arrive soon</h2><p class="lead mt-3">ENTRA opens to its first organizers in January 2027. Join the pilot or explore the categories below.</p><div class="flex flex-wrap justify-center gap-3 mt-7"><a class="btn btn-volt" href="/merchant/login?new=1">Build a draft event</a><a class="btn btn-ghost" href="/#waitlist">Join the pilot</a><a class="btn btn-ghost" href="/demo">See how it works</a></div></div>`);
    const c = $('#d-clear'); if (c) c.onclick = () => { $('#d-q').value = ''; $('#d-cat').value = cat = ''; syncUrl(); draw(); };
  }
  $('#d-q').addEventListener('input', () => { syncUrl(); draw(); });
  $('#d-cat').addEventListener('change', (e) => { cat = e.target.value; syncUrl(); draw(); });
  put(results, html`<div class="grid sm:grid-cols-2 lg:grid-cols-3 gap-6">${[1, 2, 3].map(() => html`<div class="skel" style="aspect-ratio:16/9"></div>`)}</div>`);
  api('public?action=events').then((d) => { events = d.events; draw(); }).catch((e) => put(results, html`<div class="notice notice-signal">${e.message} <a class="link" href="">Try again</a></div>`));
})();
