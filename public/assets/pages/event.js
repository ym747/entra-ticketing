/* ENTRA: one event, and starting to pay for it */
(function () {
  'use strict';
  const { $, html, put, qs, store, api, session, toast, busy, fmtTime } = ENTRA;
  const where = qs('slug') ? 'slug=' + encodeURIComponent(qs('slug')) : 'id=' + encodeURIComponent(qs('id') || '');
  let page = null, ev = null, key = '';
  const device = () => { let h = 5381; for (const c of [navigator.userAgent, screen.width, screen.height, navigator.language].join('|')) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(16); };
  const release = (o, opts) => api('checkout?action=release-hold', { body: { order_id: o.order_id, token: o.token }, ...opts });

  // Seats this browser already reserved but has not paid for.
  async function held() {
    const h = store.get(key), host = $('#held');
    if (!h || new Date(h.until) < Date.now()) { store.set(key, null); put(host, ''); return; }
    const now = await api(`checkout?action=status&check=1&order_id=${h.order_id}&t=${h.token}`).catch(() => null);
    if (now && now.status === 'paid') { store.set(key, null); location.href = `/ticket?order_id=${h.order_id}&t=${h.token}`; return; }
    if (!now || now.status !== 'held') { store.set(key, null); put(host, ''); return; }
    put(host, html`<div class="wrap pt-5"><div class="notice notice-volt flex flex-wrap items-center justify-between gap-4"><span>Your seats are reserved until ${fmtTime(h.until)}. Finish paying to keep them.</span><span class="flex flex-wrap gap-3"><button type="button" class="btn btn-volt btn-sm" id="h-pay">Continue to payment</button><button type="button" class="btn btn-ghost btn-sm" id="h-free">Give them up</button></span></div></div>`);
    $('#h-pay').onclick = (e) => busy(e.target, 'Opening', () => openPayment(h.order_id, h.token));
    $('#h-free').onclick = (e) => busy(e.target, 'Releasing', async () => { const r = await release(h); if (r.result === 'payment_in_progress') { location.href = `/ticket?order_id=${h.order_id}&t=${h.token}`; return; } store.set(key, null); put(host, ''); toast('Your seats are back on sale.'); refresh(true); });
  }
  async function openPayment(order_id, token) {
    const s = await api('checkout?action=create-session', { body: { order_id, token } });
    store.set(key, { order_id, token, until: s.expires_at });
    location.href = s.url;
    await new Promise((r) => setTimeout(r, 8000)); // keep the button busy while the payment page loads
  }
  async function onCheckout(c) {
    const old = store.get(key);
    if (old) { const r = await release(old).catch(() => null); if (r && r.result === 'payment_in_progress') { location.href = `/ticket?order_id=${old.order_id}&t=${old.token}`; return; } store.set(key, null); }
    const h = await api('checkout?action=hold-tickets', { body: { event_id: ev.id, items: c.items, seats: c.seats, email: c.email, promo_code: c.promo, device_hash: device() } }).catch((e) => { refresh(true); throw e; });
    store.set(key, { order_id: h.order_id, token: h.access_token, until: h.expires_at });
    try { await openPayment(h.order_id, h.access_token); }
    catch (e) { await release({ order_id: h.order_id, token: h.access_token }).catch(() => {}); store.set(key, null); throw e; }
  }
  // `now` skips the copy the network keeps for a few seconds.
  const refresh = async (now) => { if (page && !document.hidden) { try { const d = await api('public?action=event-detail&' + where + (now === true ? '&n=' + Date.now() : '')); page.refresh(d.availability, d.taken); } catch { /* try again on the next round */ } } };

  (async function () {
    let d;
    try { d = await api('public?action=event-detail&' + where); }
    catch (e) {
      put('#event', html`<section class="wrap pt-24 pb-10"><h1 class="h1">${e.status === 404 ? 'This event is not on sale' : 'We could not open this event'}</h1><p class="lead mt-5 max-w-[46ch]">${e.status === 404 ? 'It may have ended, been paused, or the link may be wrong.' : e.message}</p><div class="flex flex-wrap gap-3 mt-9"><a class="btn btn-volt" href="/discover">Find events</a><a class="btn btn-ghost" href="/ticket">Open my tickets</a></div></section>`);
      return;
    }
    ev = d.event; key = 'hold:' + ev.id; document.title = ev.title + '. ENTRA';
    const s = await session();
    // While someone is choosing seats, look for new sales more often.
    let beat = 0; const pace = (sec) => { clearInterval(beat); beat = setInterval(refresh, sec * 1000); };
    page = ENTRA.eventPage($('#event'), d, { email: s ? s.user.email : '', onCheckout, onPicking: (open) => { pace(open ? 6 : 20); if (open) refresh(); } });
    // Back from Stripe without paying: free the seats straight away.
    if (qs('cancelled') && qs('order_id')) {
      const o = { order_id: qs('order_id'), token: qs('t') };
      history.replaceState(null, '', '?slug=' + encodeURIComponent(ev.slug));
      const r = await release(o).catch(() => null);
      if (r && r.result === 'payment_in_progress') { location.href = `/ticket?order_id=${o.order_id}&t=${o.token}`; return; }
      store.set(key, null); toast('You were not charged. Your seats are back on sale.'); refresh(true);
    } else held();
    pace(20);
    // The Back button can show an old copy of this page.
    addEventListener('pageshow', (e) => { if (e.persisted) { held(); refresh(); } });
  })();
})();
