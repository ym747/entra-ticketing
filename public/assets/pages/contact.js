/* ENTRA: contact page */
(function () {
  'use strict';
  const { $, $$, html, put, on, qs, api, toast, busy, EMAIL_RE } = ENTRA;
  const KIND = {
    sales: { title: 'Talk to sales', lead: 'Contract pricing for bigger volumes, and early access to what is coming next.', topics: [['pricing', 'Volume or custom pricing'], ['api', 'API and webhooks (mid 2027)'], ['white-label', 'White-label (mid 2027)'], ['demo', 'A walk through ENTRA'], ['other', 'Something else']] },
    support: { title: 'Get help', lead: 'Tell us what happened. If your event is today, put the event name in the first line.', topics: [['tickets', 'I bought tickets'], ['selling', 'I sell tickets'], ['signin', 'I cannot sign in'], ['payment', 'A payment or refund'], ['other', 'Something else']] },
    partnership: { title: 'Work with us', lead: 'Venues, promoters, sponsors and anyone who runs events with others.' },
    other: { title: 'Say hello', lead: 'Questions, ideas or corrections. A person reads every message.' },
  };
  let kind = KIND[qs('type')] ? qs('type') : 'sales';
  const keep = {};
  function draw() {
    const k = KIND[kind], sales = kind === 'sales';
    $('#c-title').textContent = k.title; $('#c-lead').textContent = k.lead;
    $$('#c-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.type === kind)));
    const f = (id, label, attrs) => html`<div><label class="label" for="c-${id}">${label}</label><input class="input" id="c-${id}" value="${keep[id] || ''}" ${html([attrs || ''])}/></div>`;
    put('#c-zone', html`<form class="grid gap-5" novalidate><div class="grid sm:grid-cols-2 gap-5">${f('full_name', 'Your name', 'autocomplete="name" maxlength="120"')}${f('email', sales ? 'Work email' : 'Email', 'type="email" autocomplete="email" maxlength="160"')}
      ${sales && html`${f('phone', 'Phone, with country code', 'type="tel" autocomplete="tel" maxlength="30" placeholder="+60 12 345 6789"')}${f('company_name', 'Company or venue', 'autocomplete="organization" maxlength="160"')}`}</div>
      ${k.topics && html`<div><label class="label" for="c-topic">What is it about?</label><select class="select" id="c-topic">${k.topics.map(([v, l]) => html`<option value="${v}" ${(keep.topic || qs('topic')) === v ? html`selected` : ''}>${l}</option>`)}</select></div>`}
      ${sales && html`<div class="grid sm:grid-cols-2 gap-5"><div><label class="label" for="c-industry">What do you organize?</label><select class="select" id="c-industry"><option value="">Choose one</option>${ENTRA.INDUSTRIES.map((i) => html`<option>${i}</option>`)}</select></div><div><label class="label" for="c-volume">Tickets in a normal month</label><select class="select" id="c-volume"><option value="">Choose one</option>${['Under 500', '500 to 2,000', '2,000 to 10,000', 'More than 10,000'].map((i) => html`<option>${i}</option>`)}</select></div></div>`}
      <div><label class="label" for="c-message">${sales ? 'Tell us about your events' : 'Your message'}</label><textarea class="input" id="c-message" rows="6" maxlength="4000">${keep.message || ''}</textarea></div>
      <input type="text" id="c-hp" name="company_site" tabindex="-1" autocomplete="off" aria-hidden="true" class="sr-only"/>
      <div><button class="btn btn-volt">${sales ? 'Send to sales' : 'Send message'}</button></div></form>`);
    put('#c-side', kind === 'support' ? html`<div><h2 class="h3">Lost your tickets?</h2><p class="muted mt-2 mb-0">You do not need to write to us. <a class="link" href="/ticket">Send them to your email again</a>.</p></div><div><h2 class="h3">Want a refund?</h2><p class="muted mt-2 mb-0">The organizer decides on refunds. Tell us the event and we will pass it on.</p></div><div><h2 class="h3">Email</h2><p class="mt-2 mb-0"><a class="link" href="mailto:support@entra.sbs">support@entra.sbs</a></p></div>`
      : html`<div><h2 class="h3">Just getting started?</h2><p class="muted mt-2 mb-0">You do not need sales for that. <a class="link" href="/merchant/login?new=1">Create an account</a> and pay only when a ticket sells.</p></div><div><h2 class="h3">See it first</h2><p class="muted mt-2 mb-0"><a class="link" href="/demo">Press through a sample event</a> as a guest or as the organizer.</p></div>`);
    $('#c-side').insertAdjacentHTML('beforeend', '<div><h2 class="h3">Office</h2><p class="muted mt-2 mb-0">ENTRA Sdn Bhd<br/>Jalan Layang Layang 1<br/>47100 Puchong, Selangor<br/>Malaysia</p></div>');
    $('#c-zone form').addEventListener('submit', submit);
  }
  const val = (id) => ($('#c-' + id) ? $('#c-' + id).value.trim() : '');
  function submit(e) {
    e.preventDefault();
    if (!val('full_name')) { toast('Enter your name.', 'signal'); $('#c-full_name').focus(); return; }
    if (!EMAIL_RE.test(val('email'))) { toast('Enter your email address.', 'signal'); $('#c-email').focus(); return; }
    if (!val('message')) { toast('Write a short message.', 'signal'); $('#c-message').focus(); return; }
    const topic = $('#c-topic');
    busy($('#c-zone form button'), 'Sending', async () => {
      await api('public?action=submit-inquiry', { body: { inquiry_type: kind, full_name: val('full_name'), email: val('email'), phone: val('phone'), company_name: val('company_name'), topic: topic ? topic.selectedOptions[0].textContent : '', industry: val('industry'), estimated_monthly_tickets: val('volume'), message: val('message'), honeypot: val('hp') } });
      put('#c-zone', html`<div class="panel p-8"><h2 class="h2 !text-[28px]">Message sent</h2><p class="lead mt-3">We will reply to ${val('email')}. A copy of this notice is on its way there too.</p></div>`);
    });
  }
  on($('#c-tabs'), 'click', '[data-type]', (b) => { ['full_name', 'email', 'phone', 'company_name', 'message'].forEach((i) => { if ($('#c-' + i)) keep[i] = val(i); }); keep.topic = null; kind = b.dataset.type; history.replaceState(null, '', '?type=' + kind); draw(); });
  draw();
})();
