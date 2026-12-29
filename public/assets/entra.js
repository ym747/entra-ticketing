/* ============================================================
   ENTRA: assets/entra.js
   Loaded on every page: sign-in session, API calls, header,
   footer, messages, dialogs and formatting.

   The site has three separate areas on one domain:
     buyer     /, /event, /login, /ticket ...
     merchant  /merchant/*, /scanner
     admin     /admin/*
   Each keeps its own sign-in, so signing in to one never signs
   you in to another. The server checks the role on every call.
   ============================================================ */
(function () {
  'use strict';
  const TZ = 'Asia/Kuala_Lumpur';
  const portal = /^\/admin/.test(location.pathname) ? 'admin' : /^\/(merchant|scanner)/.test(location.pathname) ? 'merchant' : 'buyer';
  const LOGIN = { admin: '/admin/login', merchant: '/merchant/login', buyer: '/login' };

  // ---------- safe HTML ----------
  // html`<b>${name}</b>` escapes every value. Only other html`` pieces pass through.
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"'`]/g, (c) => '&#' + c.charCodeAt(0) + ';');
  class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
  const piece = (v) => (v == null || v === false || v === true ? '' : Array.isArray(v) ? v.map(piece).join('') : v instanceof Safe ? v.s : esc(v));
  // true and false print nothing, except in aria-... attributes, where the words matter.
  const slot = (v, before) => (typeof v === 'boolean' && /aria-[a-z]+="$/.test(before) ? String(v) : piece(v));
  const html = (parts, ...vals) => new Safe(parts.reduce((out, p, i) => out + p + (i < vals.length ? slot(vals[i], p) : ''), ''));
  const put = (el, content) => { (typeof el === 'string' ? $(el) : el).innerHTML = piece(content); };
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];
  const on = (root, type, sel, fn) => root.addEventListener(type, (e) => { const t = e.target.closest(sel); if (t && root.contains(t)) fn(t, e); });

  // ---------- small things ----------
  const qs = (k) => new URLSearchParams(location.search).get(k);
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem('entra:' + k)); } catch { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem('entra:' + k); else localStorage.setItem('entra:' + k, JSON.stringify(v)); } catch { /* private window */ } },
  };
  const fmtNum = (n) => Number(n || 0).toLocaleString('en-MY');
  const fmtRM = (cents) => (cents < 0 ? '-' : '') + 'RM ' + (Math.abs(Number(cents || 0)) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtShort = (cents) => { const v = Number(cents || 0) / 100; return 'RM ' + (v >= 1e6 ? (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : v >= 1e4 ? (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'K' : v.toLocaleString('en-MY', { maximumFractionDigits: 0 })); };
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-MY', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'Date to be announced');
  const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-MY', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }) : '');
  const fmtDateTime = (iso) => (iso ? `${fmtDate(iso)}, ${fmtTime(iso)}` : 'Date to be announced');
  // Event times are always Malaysia time, whatever the laptop is set to.
  const toInput = (iso) => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: TZ }).slice(0, 16).replace(' ', 'T') : '');
  const fromInput = (v) => { const d = new Date((v || '') + ':00+08:00'); return Number.isNaN(+d) ? null : d.toISOString(); };
  const plural = (n, word, many) => `${fmtNum(n)} ${Number(n) === 1 ? word : many || word + 's'}`;
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  // Only paths on this site. "//evil.com" is a link to another site, so it is refused.
  const safeNext = (v, fallback) => (v && /^\/(?![/\\])/.test(v) ? v : fallback);
  const INDUSTRIES = ['Concerts & Festivals', 'Combat Sports & Athletics', 'Conferences & Expos', 'Nightlife & Clubs', 'Theatre & Performing Arts', 'Workshops & Creator Events'];

  // ---------- fees ----------
  // Same sum as the database (create_ticket_hold). `net` is the ticket price after any discount.
  //   entra   ENTRA's cut      stripe  Stripe's card fee, paid by the organizer
  //   buyer_fee  the fee line the buyer sees      receive  what the organizer keeps
  function moneyFor(rate, net, tickets, payer) {
    if (!tickets) return { total: 0, buyer_fee: 0, entra: 0, stripe: 0, receive: 0 };
    let entra = Math.ceil((net * rate.bps) / 10000) + rate.per_ticket * tickets;
    if (payer !== 'organizer') {
      const total = Math.ceil(((net + entra + rate.card_fixed) * 10000) / (10000 - rate.card_bps));
      return { total, buyer_fee: total - net, entra, stripe: total - net - entra, receive: net };
    }
    const stripe = Math.ceil((net * rate.card_bps) / 10000) + rate.card_fixed;
    entra = Math.max(0, Math.min(entra, net - stripe));
    return { total: net, buyer_fee: 0, entra, stripe, receive: net - entra - stripe };
  }
  const pct = (bps) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
  const feeText = (r) => [r.bps ? pct(r.bps) : '', r.per_ticket ? fmtRM(r.per_ticket) : ''].filter(Boolean).join(' + ') || 'No fee';
  const plain = (cents) => fmtRM(cents).replace(/\.00$/, '');

  // Prices come from the database, so a change in the admin console shows
  // everywhere. These are used only if that cannot be reached.
  const START = { plans: [{ id: 'free', name: 'Free', monthly_price_cents: 0, yearly_price_cents: 0, fee_bps: 2000, fee_fixed_cents: 200, ticket_limit: 100 }, { id: 'premium', name: 'Premium', monthly_price_cents: 9900, yearly_price_cents: 108000, fee_bps: 500, fee_fixed_cents: 150, ticket_limit: null }], card: { bps: 300, fixed: 100 } };
  let priced;
  const pack = ({ plans, card }) => ({ card, ...Object.fromEntries(plans.map((p) => [p.id, { ...p, rate: { bps: p.fee_bps, per_ticket: p.fee_fixed_cents, card_bps: card.bps, card_fixed: card.fixed } }])) });
  const loadPlans = () => priced || (priced = api('public?action=plans').then((d) => (d.plans && d.plans.length ? pack(d) : pack(START))).catch(() => pack(START)));
  const priceWords = (P) => ({ 'free.fee': feeText(P.free.rate), 'free.limit': P.free.ticket_limit == null ? 'unlimited' : fmtNum(P.free.ticket_limit), 'premium.fee': feeText(P.premium.rate), 'premium.month': plain(P.premium.monthly_price_cents),
    'premium.year': plain(Math.round(P.premium.yearly_price_cents / 12)), 'premium.year_total': plain(P.premium.yearly_price_cents), 'premium.save': plain(P.premium.monthly_price_cents * 12 - P.premium.yearly_price_cents), 'card.fee': `${pct(P.card.bps)} + ${fmtRM(P.card.fixed)}` });

  const loaded = {};
  const loadScript = (src) => loaded[src] || (loaded[src] = new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; no(new Error('Could not load part of the page. Please reload.')); }; document.head.append(s); }));
  async function qr(el, text, size) {
    await loadScript('/assets/vendor/qrcode.min.js');
    el.textContent = '';
    new window.QRCode(el, { text, width: size || 376, height: size || 376, colorDark: '#000000', colorLight: '#FFFFFF', correctLevel: window.QRCode.CorrectLevel.M });
    el.removeAttribute('title');
  }

  // ---------- session ----------
  let client;
  function supa() {
    if (client !== undefined) return client;
    const c = window.ENTRA_CONFIG || {};
    client = c.SUPABASE_URL && c.SUPABASE_KEY && window.supabase
      ? window.supabase.createClient(c.SUPABASE_URL, c.SUPABASE_KEY, { auth: { storageKey: `entra-${portal}-session`, flowType: portal === 'admin' ? 'pkce' : 'implicit', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
      : null;
    return client;
  }
  async function session() { const s = supa(); if (!s) return null; try { return (await s.auth.getSession()).data.session; } catch { return null; } }
  async function signOut(to) { if (ENTRA.beforeSignOut && !(await ENTRA.beforeSignOut())) return; const s = supa(); if (s) { try { await s.auth.signOut({ scope: 'local' }); } catch { /* already gone */ } } store.set('org', null); location.href = to || LOGIN[portal]; }

  // ---------- API ----------
  class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
  const toLogin = () => { location.href = `${LOGIN[portal]}?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`; };
  async function call(path, opts) {
    opts = opts || {};
    const headers = {};
    const s = await session();
    if (s) headers.Authorization = 'Bearer ' + s.access_token;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const org = portal === 'merchant' && store.get('org');
    if (org) headers['X-Entra-Org'] = org;
    let res;
    try { res = await fetch('/api/' + path, { method: opts.body !== undefined ? 'POST' : 'GET', headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, keepalive: !!opts.keepalive }); }
    catch { throw new ApiError(0, 'offline', 'No connection. Check your internet and try again.'); }
    if (res.ok) return res;
    const j = await res.json().catch(() => null);
    const e = new ApiError(res.status, (j && j.error && j.error.code) || 'error', (j && j.error && j.error.message) || 'Something went wrong. Please try again.');
    if (!opts.stay && (e.code === 'terms_required' || (portal !== 'buyer' && ['unauthorized', 'mfa_required'].includes(e.code)))) { toLogin(); await new Promise(() => {}); }
    throw e;
  }
  const api = async (path, opts) => (await (await call(path, opts)).json()).data;
  function saveBlob(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60e3); }
  const download = async (path, name) => saveBlob(await (await call(path)).blob(), name);
  function saveCSV(name, columns, rows) {
    // A cell starting with = + - @ would run as a formula in Excel, so it gets a leading quote mark.
    const cell = (v) => { let t = v == null ? '' : typeof v === 'number' ? String(v) : String(v).replace(/^([=+\-@\t\r])/, "'$1"); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    saveBlob(new Blob(['\ufeff' + [columns, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), name);
  }

  // ---------- messages and dialogs ----------
  function toast(message, type) {
    let root = $('#toast-root');
    if (!root) { root = document.createElement('div'); root.id = 'toast-root'; root.setAttribute('role', 'status'); root.setAttribute('aria-live', 'polite'); document.body.append(root); }
    // An open dialog sits above the page, so the message moves inside it.
    const top = $$('dialog[open]').pop(); (top || document.body).append(root);
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = message;
    root.append(el);
    setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 320); }, Math.max(4000, message.length * 65));
  }
  async function busy(btn, label, fn) {
    const old = btn.innerHTML;
    btn.disabled = true;
    if (label) btn.textContent = label;
    try { return await fn(); } catch (e) { console.error(e); toast(e.message || 'Something went wrong.', 'signal'); return undefined; } finally { btn.disabled = false; if (label) btn.innerHTML = old; }
  }
  function modal({ title, body, wide, onClose }) {
    const d = document.createElement('dialog');
    d.className = 'modal' + (wide ? ' wide' : '');
    d.setAttribute('aria-label', title);
    put(d, html`<div class="flex items-start justify-between gap-6 mb-5"><h2 class="h3 !text-[22px]">${title}</h2><button type="button" class="btn btn-ghost btn-sm" data-close>Close</button></div><div data-body>${body}</div>`);
    document.body.append(d);
    d.addEventListener('close', () => { const t = $('#toast-root', d); if (t) document.body.append(t); d.remove(); if (onClose) onClose(); });
    on(d, 'click', '[data-close]', () => d.close());
    d.showModal();
    return d;
  }
  // Resolves false, or true, or the typed text when `input` is set.
  function ask({ title, text, action, danger, input, value, type }) {
    return new Promise((done) => {
      let result = false;
      const d = modal({ title, onClose: () => done(result), body: html`<form class="grid gap-5"><p class="muted" style="white-space:pre-line;margin:0">${text}</p>
        ${input && html`<div><label class="label" for="ask-in">${input}</label><input class="input" id="ask-in" type="${type || 'text'}" value="${value || ''}" autocomplete="off" required/></div>`}
        <div class="flex flex-wrap gap-3 justify-end"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button class="btn ${danger ? 'btn-signal' : 'btn-volt'}">${action || 'Continue'}</button></div></form>` });
      $('form', d).addEventListener('submit', (e) => { e.preventDefault(); result = input ? $('#ask-in', d).value.trim() : true; d.close(); });
      const f = $('#ask-in', d); if (f) f.focus();
    });
  }

  // --- Move #2: giant masked footer wordmark ---
  if (portal === 'buyer' && !document.getElementById('entra-wm-style')) {
    const st = document.createElement('style');
    st.id = 'entra-wm-style';
    st.textContent = `
      .site-wm-wrap {
        overflow: hidden;
        margin-top: 1.25rem;
        line-height: 0.76;
        user-select: none;
        pointer-events: none;
      }
      .site-wm {
        display: block;
        width: 100%;
        text-align: center;
        font-family: 'Space Grotesk', system-ui, -apple-system, sans-serif;
        font-weight: 700;
        font-size: clamp(76px, 20.5vw, 280px);
        letter-spacing: -0.06em;
        color: transparent;
        -webkit-text-stroke: 1.5px rgba(255, 255, 255, 0.14);
        background: linear-gradient(180deg, rgba(232, 255, 90, 0.11) 0%, rgba(185, 178, 240, 0.04) 55%, rgba(7, 4, 15, 0) 100%);
        -webkit-background-clip: text;
        background-clip: text;
        transform: translateY(0.05em);
        transition: -webkit-text-stroke-color .4s ease, opacity .4s ease;
        opacity: .92;
      }
      @media (prefers-reduced-motion: no-preference) {
        .site-wm-wrap:hover .site-wm {
          -webkit-text-stroke-color: rgba(232, 255, 90, 0.30);
          opacity: 1;
        }
      }
    `;
    document.head.append(st);
  }

  // --- Move #4: ensure cross-document View Transitions CSS is present ---
  if (!document.getElementById('entra-vt-style')) {
    const st = document.createElement('style');
    st.id = 'entra-vt-style';
    st.textContent = `@view-transition { navigation: auto; } .site-head, #nav { view-transition-name: site-header; } .site-foot, #footer { view-transition-name: site-footer; } #hero { view-transition-name: hero-stage; }`;
    document.head.append(st);
  }

  // --- Accessibility & mobile polish ---
  if (!document.getElementById('entra-a11y-style')) {
    const st = document.createElement('style');
    st.id = 'entra-a11y-style';
    st.textContent = `
      :focus-visible { outline: 2px solid #E8FF5A; outline-offset: 3px; }
      @media (max-width: 639px) {
        .btn { min-height: 44px; }
        .input, .select { min-height: 44px; }
      }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
          scroll-behavior: auto !important;
        }
      }
    `;
    document.head.append(st);
  }

  // ---------- header and footer ----------
  const MARK = new Safe('<svg width="30" height="30" viewBox="0 0 64 64" aria-hidden="true"><path d="M10 14h44a5 5 0 0 1 5 5v6.500a6.500 6.500 0 0 0 0 13V45a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5v-6.500a6.500 6.500 0 0 0 0-13V19a5 5 0 0 1 5-5z" fill="#FF4F5E"/><path d="M43 19.500v25" stroke="#07040F" stroke-width="4" stroke-linecap="round" stroke-dasharray=".1 8.200"/><path d="m16.500 32.500 6 6L33 27" stroke="#07040F" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>');
  const PAGES = [['/discover', 'Events', 'discover'], ['/demo', 'How it works', 'demo'], ['/pricing', 'Pricing', 'pricing'], ['/solutions', 'Solutions', 'solutions'], ['/contact', 'Contact', 'contact']];

  // Says plainly when no real money can move.
  function modeBar() {
    const mode = (window.ENTRA_CONFIG || {}).PAYMENTS, shop = /^\/event/.test(location.pathname);
    if (!['off', 'test'].includes(mode) || (portal === 'buyer' && !shop)) return '';
    const text = mode === 'test' ? (shop ? html`<b>Test mode.</b> No real money moves. Pay with card 4242 4242 4242 4242, any future date and any CVC.` : html`<b>Test mode.</b> No real money moves yet.`)
      : portal === 'buyer' ? '' : html`<b>Payments are not connected yet.</b> You can build events. Paying and payouts open once ENTRA adds its Stripe key.`;
    return text && html`<div class="bg-lavender text-ink text-center text-[14px] leading-snug py-2 px-4 no-print" role="note">${text}</div>`;
  }

  function header(kind) {
    const host = $('#nav');
    if (!host || kind === 'none') return;
    const area = { merchant: 'Organizer', admin: 'Admin' }[portal];
    const link = ([href, label, key]) => html`<a href="${href}" ${kind === key ? new Safe('aria-current="page"') : ''}>${label}</a>`;
    const inside = portal !== 'buyer' && kind !== 'login';
    const links = portal === 'merchant' && inside ? [['/merchant/dashboard', 'Dashboard', 'dashboard'], ['/merchant/events/new', 'New event', 'builder'], ['/scanner', 'Scanner', 'scanner']] : portal === 'buyer' ? PAGES : [];
    const right = inside ? html`<span data-up></span><button class="btn btn-ghost btn-sm" data-signout>Sign out</button>` : portal === 'buyer' ? html`<a class="link !no-underline !text-lavender hover:!text-white" href="/ticket">My tickets</a><a class="btn btn-volt btn-sm" href="/merchant/login">Start selling</a>` : html`<a class="btn btn-ghost btn-sm" href="/">Back to the site</a>`;
    put(host, html`<a class="skip" href="#main">Skip to content</a>${modeBar()}<header class="site-head no-print"><div class="wrap bar">
      <a class="brand" href="${portal === 'merchant' && inside ? '/merchant/dashboard' : portal === 'admin' && inside ? '/admin' : '/'}" aria-label="ENTRA home">${MARK}ENTRA ${area && html`<small class="${portal === 'merchant' && inside ? 'max-md:hidden' : ''}">${area}</small>`}</a>${portal === 'merchant' && inside && html`<span data-tier></span>`}
      <nav class="site-nav desk" aria-label="Main">${links.map(link)}</nav>
      <div class="${links.length ? 'desk-only' : ''} flex items-center gap-5 ml-auto">${right}</div>
      ${links.length > 0 && html`<button class="btn btn-ghost btn-sm phone-only ml-auto" id="menu-btn" aria-expanded="false" aria-controls="menu">Menu</button>`}</div>
      ${links.length > 0 && html`<div id="menu" class="phone-only wrap pb-6 pt-2" hidden><nav class="grid" aria-label="Main">${links.map(([h, l]) => html`<a href="${h}" class="py-3 text-[18px] text-white no-underline border-b border-white/10">${l}</a>`)}</nav><div class="flex items-center gap-5 pt-5">${right}</div></div>`}
      </header>`);
    const b = $('#menu-btn', host), m = $('#menu', host);
    if (b) b.addEventListener('click', () => { m.hidden = !m.hidden; b.setAttribute('aria-expanded', String(!m.hidden)); b.textContent = m.hidden ? 'Menu' : 'Close'; });
    on(host, 'click', '[data-signout]', () => signOut());
  }

  function footer() {
    const host = $('#footer');
    if (!host || portal !== 'buyer') return;
    const col = (title, list) => html`<div><div class="font-semibold text-white mb-3">${title}</div><div class="grid gap-2.5">${list.map(([h, l]) => html`<a href="${h}" ${/^https?:/.test(h) ? new Safe('target="_blank" rel="noopener"') : ''}>${l}</a>`)}</div></div>`;
    const waUrl = (window.ENTRA_CONFIG && window.ENTRA_CONFIG.WHATSAPP_URL) || 'https://wa.me/60182128124';
    put(host, html`<footer class="site-foot no-print"><div class="wrap grid gap-10 md:grid-cols-[1.6fr_1fr_1fr_1fr]">
      <div><a class="brand" href="/">${MARK}ENTRA</a><p class="muted mt-4 max-w-[34ch]">Ticketing for live events in Malaysia. Payments are handled by Stripe.</p></div>
      ${col('Buy tickets', [['/discover', 'Events'], ['/ticket', 'My tickets'], ['/login', 'Sign in']])}
      ${col('Sell tickets', [['/merchant/login', 'Organizer sign in'], ['/demo', 'How it works'], ['/pricing', 'Pricing'], ['/scanner', 'Gate scanner']])}
      ${col('ENTRA', [['/contact?type=sales', 'Contact sales'], ['/contact?type=support', 'Get help'], ['/developers', 'Developers'], ['/help', 'Help & FAQ'], [waUrl, 'WhatsApp: +60 18-212 8124'], ['/legal', 'Terms and privacy']])}
      </div><div class="wrap mt-12 pb-2 flex flex-wrap items-center justify-between gap-3 muted small"><span>© ${new Date().getFullYear()} ENTRA</span><span>Ticketing for live events in Malaysia</span></div></div><div class="site-wm-wrap" aria-hidden="true"><span class="site-wm">ENTRA</span></div></footer>`);
  }

  // ---------- artwork for events without a picture ----------
  // A seating plan drawn from the event's own name, so every event looks different.
  function poster(seed, tall) {
    let h = 2166136261; for (const c of String(seed || 'entra')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0) / 4294967296);
    const [bg, dot, lit] = [['#120B3A', '#4A3F94', '#E8FF5A'], ['#2A0F3D', '#7A3F86', '#FF4F5E'], ['#0E1B4A', '#3E57A8', '#B9B2F0'], ['#3A0F2A', '#8E3B62', '#E8FF5A']][Math.floor(rnd() * 4)];
    const cx = 200 + rnd() * 240, gap = 21 + rnd() * 7, share = .16 + rnd() * .3; let dots = '';
    for (let r = 3; r < 22; r++) { const n = Math.floor((Math.PI * r * gap) / 23); for (let i = 0; i <= n; i++) { const a = Math.PI + (Math.PI * i) / n, x = cx + Math.cos(a) * r * gap, y = 372 + Math.sin(a) * r * gap; if (x > -10 && x < 650 && y > -10) { const l = rnd() < share; dots += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${l ? 6.2 : 4.2}" fill="${l ? lit : dot}"/>`; } } }
    return new Safe(`<svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" aria-hidden="true" style="display:block;width:100%;height:100%;${tall ? '' : ''}"><rect width="640" height="360" fill="${bg}"/>${dots}</svg>`);
  }

  window.ENTRA = { portal, html, put, esc, $, $$, on, qs, store, fmtNum, fmtRM, fmtShort, fmtDate, fmtTime, fmtDateTime, toInput, fromInput, plural, EMAIL_RE, safeNext, INDUSTRIES, moneyFor, feeText, plain, loadPlans, priceWords, loadScript, qr, supa, session, signOut, toLogin, api, call, download, saveBlob, saveCSV, toast, busy, modal, ask, poster, MARK, TZ };

  // ---------- Move #6: seat map tilt + keyboard navigation ----------

  // ---------- Move #6: seat map tilt + keyboard navigation ----------
  function enhanceSeatMaps(root) {
    if (!root) return;
    const scopes = root.querySelectorAll ? [root, ...root.querySelectorAll('#map-show, #demo, dialog, .modal')] : [root];
    const seen = new Set();
    for (const scope of scopes) {
      if (!scope || seen.has(scope)) continue;
      seen.add(scope);

      // Identify the element that actually holds the map (not the <p> caption)
      const candidates = scope.querySelectorAll('[data-zone], [data-seat], svg');
      if (!candidates.length) continue;

      // 1. Wrap the primary map stage for tilt (skip if already wrapped)
      if (scope.id === 'map-show' && !scope.querySelector(':scope > .seat-tilt-stage')) {
        const first = scope.firstElementChild;
        if (first && first.tagName !== 'P') {
          const stage = document.createElement('div');
          stage.className = 'seat-tilt-stage';
          const inner = document.createElement('div');
          inner.className = 'seat-tilt-inner';
          first.replaceWith(stage);
          inner.append(first);
          stage.append(inner);
        }
      }

      // 2. Make interactive items keyboard focusable & Arrow-key navigable
      const items = [...scope.querySelectorAll('[data-zone], [data-seat], [data-area]')].filter((el) => {
        if (el.hasAttribute('disabled')) return false;
        const tag = el.tagName.toLowerCase();
        if (tag === 'button' || tag === 'a') return true;
        return !el.closest('button, a');
      });

      items.forEach((el) => {
        if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
        if (!el.hasAttribute('role') && !['button', 'a'].includes(el.tagName.toLowerCase())) {
          el.setAttribute('role', 'button');
        }
        if (!el.hasAttribute('aria-label')) {
          const z = el.dataset.zone || el.dataset.seat || el.dataset.area || el.textContent.trim();
          if (z) el.setAttribute('aria-label', String(z).slice(0, 60));
        }
        // Space key should select like Enter
        if (!el.dataset.kbBound) {
          el.dataset.kbBound = '1';
          el.addEventListener('keydown', (ev) => {
            if (ev.key === ' ' || ev.key === 'Spacebar') {
              ev.preventDefault();
              el.click();
            } else if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(ev.key)) {
              ev.preventDefault();
              const rects = items.map((x) => ({ el: x, r: x.getBoundingClientRect() })).filter((o) => o.r.width || o.r.height);
              const cur = rects.find((o) => o.el === el);
              if (!cur) return;
              const cx = cur.r.left + cur.r.width / 2, cy = cur.r.top + cur.r.height / 2;
              let best = null, bestDist = Infinity;
              for (const o of rects) {
                if (o.el === el) continue;
                const ox = o.r.left + o.r.width / 2, oy = o.r.top + o.r.height / 2;
                const dx = ox - cx, dy = oy - cy;
                if (ev.key === 'ArrowRight' && dx <= 4) continue;
                if (ev.key === 'ArrowLeft' && dx >= -4) continue;
                if (ev.key === 'ArrowDown' && dy <= 4) continue;
                if (ev.key === 'ArrowUp' && dy >= -4) continue;
                const dist = Math.hypot(dx, dy) + (Math.abs(dx - dy) * 0.25);
                if (dist < bestDist) { bestDist = dist; best = o.el; }
              }
              if (best) best.focus();
            }
          });
        }
      });
    }
  }
  window.ENTRA.enhanceSeatMaps = enhanceSeatMaps;
  if (document.readyState !== 'loading') {
    requestAnimationFrame(() => enhanceSeatMaps(document));
  } else {
    document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(() => enhanceSeatMaps(document)));
  }
  // Watch for dynamically rendered maps (homepage #map-show, demo, seat picker dialog)
  let seatObserverTimer = null;
  new MutationObserver(() => {
    clearTimeout(seatObserverTimer);
    seatObserverTimer = setTimeout(() => enhanceSeatMaps(document), 80);
  }).observe(document.body, { childList: true, subtree: true });


  header(qs('embed') ? 'none' : document.body.dataset.nav || '');
  footer();
  const words = $$('[data-price]');
  if (words.length) loadPlans().then((P) => { const w = priceWords(P); words.forEach((el) => { if (w[el.dataset.price]) el.textContent = w[el.dataset.price]; }); });
})();
