/* ============================================================
   ENTRA: preview of a real event, from both sides.
   With ?embed=1 this is the small window inside the event form,
   and the form sends it what to show.
   ============================================================ */
(function () {
  'use strict';
  const { $, $$, html, put, api, qs, busy, toast } = ENTRA;
  const host = $('#preview');
  if (qs('embed')) {
    let y = 0;
    addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'entra-preview') return;
      y = scrollY; const box = document.createElement('div'); host.replaceChildren(box);
      ENTRA.buyerFlow(box, e.data.data, { quiet: true }); scrollTo(0, y);
    });
    parent.postMessage({ type: 'entra-preview-ready' }, location.origin);
    return;
  }
  (async function () {
    let me, d;
    try { me = await api('merchant?action=me'); d = await api('merchant?action=event&id=' + encodeURIComponent(qs('id') || '')); }
    catch (e) { put(host, html`<div class="wrap pt-14"><h1 class="h2">We could not open this preview</h1><p class="lead mt-3">${e.message}</p><a class="btn btn-ghost mt-7" href="/merchant/dashboard#events">Back to my events</a></div>`); return; }
    const ev = d.event, can = me.org.approval_status === 'approved' && me.org.stripe_charges_enabled && !me.org.is_suspended;
    put(host, html`<div class="bg-midnight border-b border-white/10"><div class="wrap py-4 flex flex-wrap items-center justify-between gap-4"><div class="seg" role="tablist" aria-label="Whose view"><button type="button" role="tab" data-side="buyer">What buyers see</button><button type="button" role="tab" data-side="you">What you see</button></div>
      <div class="flex flex-wrap items-center gap-3"><span class="muted small">Preview. Nothing is sold or charged.</span><a class="btn btn-ghost btn-sm" href="/merchant/events/new?id=${ev.id}">Edit</a>${['draft', 'paused'].includes(ev.status) && html`<button type="button" class="btn btn-volt btn-sm" id="pub" ${can ? '' : html`disabled title="Finish setup first"`}>${ev.risk_tier === 2 && !ev.reviewed_at ? 'Send for review' : 'Publish'}</button>`}</div></div></div><div id="stage"></div>`);
    function show(side) {
      $$('[data-side]', host).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.side === side)));
      const s = document.createElement('div'); $('#stage').replaceChildren(s);
      if (side === 'buyer') { ENTRA.buyerFlow(s, d.preview, { quiet: true }); return; }
      put(s, html`<div class="wrap py-10"><div class="card !rounded-[22px] p-5 sm:p-8" id="mine"></div><p class="hint mt-4">Pretend buyers, using your own ticket types, prices and fees.</p></div>`);
      ENTRA.organizerFlow($('#mine'), { title: ev.title, date: ev.event_date, tiers: ev.tiers.map((t) => ({ name: t.name, price: t.price_cents / 100, cap: t.capacity })), rate: d.preview.event.fee_rate, payer: d.preview.event.fee_payer });
    }
    ENTRA.on(host, 'click', '[data-side]', (b) => show(b.dataset.side)); show('buyer');
    if ($('#pub')) $('#pub').onclick = (e) => busy(e.target, 'Publishing', async () => { const r = await api('merchant?action=update-event', { body: { id: ev.id, status: 'live' } }); if (r.notice) toast(r.notice); else { toast('Your event is on sale.', 'volt'); } setTimeout(() => { location.href = '/merchant/dashboard#events'; }, 1200); });
  })();
})();
