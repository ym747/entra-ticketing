/* ============================================================
   ENTRA: assets/support-chat.js
   The help button in the merchant area. Type a question and it
   finds the best answer in faq.json. No AI and no running cost.
   When nothing fits, a short form goes to support@entra.sbs and
   to the Support tab in the admin console.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, api, toast, busy } = ENTRA;
  let faq = null, log = [], last = null, who = {};
  ENTRA.supportFor = (o) => { who = o; };

  // ---------- finding an answer ----------
  const STOP = new Set('a an and are as at be but by can do does for from get got have how i if in is it me my of on or so that the then there they this to up was we what when where which who why will with you your please hi hello saya nak macam mana apa ada boleh untuk yang di ke dan'.split(' '));
  const stem = (w) => (w.length > 4 ? w.replace(/(ings?|ed|es|s)$/, '') : w.replace(/s$/, ''));
  const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map(stem);
  let rare = {};
  async function load() {
    if (faq) return faq;
    const [list, P] = await Promise.all([fetch('/assets/faq.json').then((r) => r.json()), ENTRA.loadPlans()]), price = ENTRA.priceWords(P);
    // {premium.fee} and the like are filled from the plans table, so answers never show an old price.
    faq = list.map((f) => ({ ...f, a: f.a.replace(/\{([\w.]+)\}/g, (m, k) => price[k] || m) })).map((f) => ({ ...f, Q: words(f.q), K: words(f.k), A: words(f.a) }));
    for (const f of faq) for (const w of new Set([...f.Q, ...f.K])) rare[w] = (rare[w] || 0) + 1;
    return faq;
  }
  // A word counts for more in the question than in the answer, and rare words count for more than common ones.
  const near = (list, w) => list.some((x) => x === w || (w.length > 3 && (x.startsWith(w) || w.startsWith(x)) && x.length > 3));
  function find(text) {
    const q = [...new Set(words(text))];
    return faq.map((f) => ({ f, s: q.reduce((n, w) => { const v = 1 / Math.sqrt(rare[w] || 1); return n + (near(f.Q, w) ? 3 * v : 0) + (near(f.K, w) ? 2.4 * v : 0) + (near(f.A, w) ? .5 * v : 0); }, 0) / Math.sqrt(q.length || 1) })).filter((x) => x.s > .75).sort((a, b) => b.s - a.s).map((x) => x.f);
  }

  // ---------- the panel ----------
  const root = document.createElement('div'); root.id = 'support'; document.body.append(root);
  put(root, html`<button type="button" class="btn btn-volt fixed right-5 bottom-5 z-[60] !rounded-full shadow-2xl max-sm:!px-[15px]" data-open aria-label="Help" aria-expanded="false" aria-controls="help-panel"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.400" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8.500 8.500 0 0 1-12.400 7.500L4 21l1.400-4.400A8.500 8.500 0 1 1 21 12z"/></svg><span class="max-sm:hidden">Help</span></button>
    <section id="help-panel" role="dialog" aria-label="Help" hidden class="fixed z-[70] right-0 bottom-0 sm:right-5 sm:bottom-5 w-full sm:w-[390px] h-[min(620px,88dvh)] flex flex-col bg-ink2 border border-white/20 rounded-t-[20px] sm:rounded-[20px] shadow-2xl overflow-hidden">
      <header class="flex items-center justify-between px-5 py-4 border-b border-white/10"><div class="flex items-center gap-3"><h2 class="h3 !text-[18px] m-0">Help</h2><a class="link text-[13px]" href="/help" target="_blank" rel="noopener">All articles</a><a class="link text-[13px]" href="https://wa.me/60182128124" target="_blank" rel="noopener">WhatsApp</a></div><button type="button" class="btn btn-ghost btn-sm" data-shut>Close</button></header>
      <div class="flex-1 overflow-y-auto p-5 grid gap-4 content-start" data-log aria-live="polite"></div>
      <div class="border-t border-white/10 p-3" data-foot><div data-hints class="grid"></div><form class="flex gap-2" data-ask><label class="sr-only" for="help-in">Your question</label><input class="input input-sm flex-1" id="help-in" autocomplete="off" maxlength="200" placeholder="Type your question"/><button class="btn btn-volt btn-sm">Ask</button></form></div></section>`);
  const panel = $('#help-panel', root), box = $('[data-log]', root), input = $('#help-in', root), hints = $('[data-hints]', root), opener = $('[data-open]', root);

  const mine = (t) => html`<div class="justify-self-end max-w-[85%] bg-volt text-ink rounded-[14px] rounded-br-[4px] px-4 py-2.5 text-[15px]" style="overflow-wrap:anywhere">${t}</div>`;
  const theirs = (c) => html`<div class="justify-self-start max-w-[92%] bg-white/[.07] rounded-[14px] rounded-bl-[4px] px-4 py-3 text-[15px] leading-relaxed">${c}</div>`;
  const chips = (list) => html`<div class="flex flex-wrap gap-2">${list.map(([label, attr]) => html`<button type="button" class="text-left rounded-[10px] border border-white/25 bg-transparent text-[color:var(--text)] px-3 py-2 text-[14px] leading-snug cursor-pointer hover:border-volt font-[inherit]" ${attr}>${label}</button>`)}</div>`;
  const q = (f) => [f.q, html`data-q="${faq.indexOf(f)}"`];
  function add(...items) { log.push(...items); put(box, log); box.scrollTop = box.scrollHeight; }
  function start() {
    log = []; const topics = [...new Set(faq.map((f) => f.t))];
    add(theirs(html`What do you need help with? Type a question, or choose a topic.`), chips(topics.map((t) => [t, html`data-topic="${t}"`])));
  }
  function answer(f, rest) {
    last = f;
    add(theirs(html`<strong class="block text-white mb-1">${f.q}</strong>${f.a}${f.l && html`<br/><a class="link inline-block mt-2" href="${f.l[1]}">${f.l[0]}</a>`}`), chips([['That helped', html`data-yes`], ...(rest || []).slice(0, 2).map(q), ['Ask a person', html`data-person`]]));
  }
  function ask(text) {
    add(mine(text)); hints.textContent = '';
    const found = find(text);
    if (found.length) answer(found[0], found.slice(1)); else { add(theirs('I do not have an answer for that one. Send it to our team and a person will reply.')); person(text); }
  }
  function person(text) {
    add(html`<form class="grid gap-3 bg-white/[.07] rounded-[14px] p-4 w-full" data-person-form novalidate><div><label class="label" for="hp-m">Your message</label><textarea class="input" id="hp-m" rows="4" maxlength="4000">${text || ''}</textarea></div><div><label class="label" for="hp-e">We will reply to</label><input class="input input-sm" id="hp-e" type="email" value="${who.email || ''}"/></div><button class="btn btn-volt btn-sm">Send to support</button></form>`);
    $('#hp-m', box).focus();
  }

  async function open() { panel.hidden = false; opener.hidden = true; opener.setAttribute('aria-expanded', 'true'); try { await load(); if (!log.length) start(); } catch { put(box, theirs(html`Help did not load. Email <a class="link" href="mailto:support@entra.sbs">support@entra.sbs</a>.`)); } if (matchMedia('(min-width:640px)').matches) input.focus(); }
  function shut() { panel.hidden = true; opener.hidden = false; opener.setAttribute('aria-expanded', 'false'); opener.focus(); }
  on(root, 'click', '[data-open]', open); on(root, 'click', '[data-shut]', shut);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') shut(); });
  on(root, 'click', '[data-topic]', (b) => { add(mine(b.dataset.topic), chips(faq.filter((f) => f.t === b.dataset.topic).map(q))); });
  on(root, 'click', '[data-q]', (b) => { const f = faq[Number(b.dataset.q)]; add(mine(f.q)); answer(f, faq.filter((x) => x.t === f.t && x !== f)); input.value = ''; hints.textContent = ''; });
  on(root, 'click', '[data-yes]', () => add(theirs('Good. Ask me anything else, any time.')));
  on(root, 'click', '[data-person]', () => person(last ? `About "${last.q}": ` : ''));
  input.addEventListener('input', () => { const v = input.value.trim(); put(hints, v.length > 2 && faq ? find(v).slice(0, 3).map((f) => html`<button type="button" class="text-left bg-transparent border-0 px-2 py-2 text-[14px] text-lavender hover:text-white cursor-pointer font-[inherit]" data-q="${faq.indexOf(f)}">${f.q}</button>`) : ''); });
  root.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.matches('[data-ask]')) { const v = input.value.trim(); if (v && faq) { input.value = ''; ask(v); } return; }
    const message = $('#hp-m', e.target).value.trim(), email = $('#hp-e', e.target).value.trim();
    if (!message) { toast('Write your message first.', 'signal'); return; }
    if (!ENTRA.EMAIL_RE.test(email)) { toast('Enter an email we can reply to.', 'signal'); return; }
    busy($('button', e.target), 'Sending', async () => {
      await api('public?action=submit-inquiry', { body: { inquiry_type: 'support', full_name: who.name || email.split('@')[0], email, company_name: who.org || '', topic: 'Merchant help', message: `${message}\n\nSent from ${location.pathname}${location.hash}` } });
      log = log.filter((x) => !String(x).includes('data-person-form')); add(theirs(html`Sent. We will reply to ${email} from support@entra.sbs.`));
    });
  });
})();
