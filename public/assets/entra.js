/* ============================================================
   ENTRA — public/assets/entra.js
   Shared frontend runtime: nav + mega-menu, footer, toasts,
   API client, hold countdown, and the canonical event sales-page
   renderer (shared by /event and /merchant/preview so previews
   are pixel-exact).
   ============================================================ */
(function () {
  'use strict';

  // ---------------- tiny utils ----------------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const qs = (name) => new URLSearchParams(location.search).get(name);
  const fmtRM = (cents) => 'RM ' + (Number(cents || 0) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString('en-MY', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : 'TBA';
  const fmtDateTime = (iso) => iso ? fmtDate(iso) + ' · ' + new Date(iso).toLocaleTimeString('en-MY', { hour: 'numeric', minute: '2-digit', hour12: true }) : 'TBA';

  const INDUSTRIES = [
    'Concerts & Festivals', 'Combat Sports & Athletics', 'Conferences & Expos',
    'Nightlife & Clubs', 'Theatre & Performing Arts', 'Workshops & Creator Events',
  ];

  // ---------------- Supabase client (anon key only) ----------------
  let _supa = null;
  function supa() {
    if (_supa) return _supa;
    const cfg = window.ENTRA_CONFIG || {};
    if (!cfg.SUPABASE_URL || /YOUR-PROJECT/.test(cfg.SUPABASE_URL) || !cfg.SUPABASE_ANON_KEY || /PASTE-YOUR/.test(cfg.SUPABASE_ANON_KEY)) {
      console.warn('[ENTRA] public/assets/config.js is not configured yet.');
      return null;
    }
    _supa = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    return _supa;
  }

  async function getSessionUser() {
    const s = supa();
    if (!s) return null;
    try {
      const { data } = await s.auth.getSession();
      return (data && data.session && data.session.user) || null;
    } catch { return null; }
  }

  // ---------------- API client ----------------
  async function api(path, opts) {
    opts = opts || {};
    const headers = { 'Content-Type': 'application/json' };
    const s = supa();
    if (s) {
      try {
        const { data } = await s.auth.getSession();
        if (data && data.session) headers.Authorization = 'Bearer ' + data.session.access_token;
      } catch { /* ignore */ }
    }
    if (opts.auth && !headers.Authorization) {
      throw { status: 401, code: 'auth_required', message: 'Please sign in to continue.' };
    }
    const res = await fetch('/api/' + path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (!res.ok || !json || !json.ok) {
      throw {
        status: res.status,
        code: (json && json.error && json.error.code) || 'network_error',
        message: (json && json.error && json.error.message) || 'Network error. Please try again.',
      };
    }
    return json.data;
  }

  // ---------------- toast ----------------
  function toast(message, type) {
    let root = document.getElementById('toast-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'toast-root';
      document.body.appendChild(root);
    }
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 320);
    }, 4200);
  }

  // ---------------- device fingerprint (anti-scalper signal) ----------------
  function deviceHash() {
    const raw = [navigator.userAgent, screen.width, screen.height, screen.colorDepth,
      Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.language].join('|');
    let h = 5381;
    for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }

  // ---------------- hold countdown ----------------
  function countdown(el, expiresAtIso, onEnd) {
    const deadline = new Date(expiresAtIso).getTime();
    const total = Math.max(1, deadline - Date.now());
    el.innerHTML =
      '<div class="flex items-center justify-between mb-2">' +
      '  <span class="text-[11px] tracking-[0.14em] uppercase text-lavender font-semibold">Tickets held</span>' +
      '  <span class="font-bold text-volt text-lg" data-t>10:00</span>' +
      '</div><div class="timer-bar"><div data-bar style="width:100%"></div></div>';
    const tEl = el.querySelector('[data-t]');
    const bar = el.querySelector('[data-bar]');
    const wrap = el.querySelector('.timer-bar');
    const iv = setInterval(() => {
      const left = deadline - Date.now();
      if (left <= 0) {
        clearInterval(iv);
        tEl.textContent = '0:00';
        bar.style.width = '0%';
        if (onEnd) onEnd();
        return;
      }
      const m = Math.floor(left / 60000);
      const s = Math.floor((left % 60000) / 1000);
      tEl.textContent = m + ':' + String(s).padStart(2, '0');
      bar.style.width = Math.max(0, (left / total) * 100) + '%';
      if (left < 60000) wrap.classList.add('urgent');
    }, 250);
    return () => clearInterval(iv);
  }

  // ============================================================
  // Navigation + mega-menu + footer
  // ============================================================
  const LOGO_SVG = '<svg width="26" height="26" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#07040F" stroke="rgba(255,255,255,0.14)"/><path d="M17 19h30a4 4 0 0 1 4 4v4.2a5.8 5.8 0 0 0 0 11.6V43a4 4 0 0 1-4 4H17a4 4 0 0 1-4-4v-4.2a5.8 5.8 0 0 0 0-11.6V23a4 4 0 0 1 4-4z" fill="#FF4F5E"/><path d="M33 17v30" stroke="#07040F" stroke-width="2.4" stroke-dasharray="3.2 4.4" stroke-linecap="round"/><path d="M21 27.5l3.4 3.4 5.8-6.4M21 39.5l3.4 3.4 5.8-6.4" stroke="#07040F" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';

  function mountNav(active) {
    const host = document.getElementById('nav');
    if (!host) return;

    const industryLinks = INDUSTRIES.map((i) =>
      '<a class="mega-item" href="/discover?category=' + encodeURIComponent(i) + '">' +
      '<div class="text-[14px] font-semibold text-white">' + esc(i) + '</div>' +
      '<div class="text-[12px] text-lavender/70 mt-0.5">Browse live events</div></a>'
    ).join('');

    host.innerHTML =
      '<header class="sticky top-0 z-50 border-b border-white/10 bg-[#07040F]/85 backdrop-blur-md">' +
      '  <div class="max-w-7xl mx-auto px-5 h-16 flex items-center gap-8">' +
      '    <a href="/" class="flex items-center gap-2.5 shrink-0" aria-label="ENTRA home">' + LOGO_SVG +
      '      <span class="text-[17px] font-bold tracking-[0.3em] text-white">ENTRA</span></a>' +
      '    <nav class="hidden lg:flex items-center gap-7 flex-1">' +
      '      <a class="nav-link ' + (active === 'discover' ? 'active' : '') + '" href="/discover">Discover</a>' +
      '      <div class="has-mega">' +
      '        <a class="nav-link ' + (active === 'solutions' ? 'active' : '') + '" href="/solutions">Solutions ' +
      '          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" class="inline ml-0.5 opacity-60"><path d="m6 9 6 6 6-6"/></svg></a>' +
      '        <div class="mega px-5 pb-5">' +
      '          <div class="mega-inner max-w-5xl mx-auto mt-3 p-6 grid md:grid-cols-12 gap-6">' +
      '            <div class="md:col-span-5 grid gap-3 content-start">' +
      '              <a class="mega-item" href="/solutions">' +
      '                <div class="text-[14px] font-bold text-volt">No-Code Storefront</div>' +
      '                <div class="text-[12.5px] text-lavender/80 mt-1 leading-relaxed">Launch a high-converting sales page on entra.sbs in minutes — tiers, combos, seatmaps, instant checkout.</div></a>' +
      '              <a class="mega-item" href="/solutions#white-label">' +
      '                <div class="text-[14px] font-bold text-white flex items-center gap-2">Customizable White-Label ' +
      '                  <span class="badge badge-lav">Under construction</span></div>' +
      '                <div class="text-[12.5px] text-lavender/80 mt-1 leading-relaxed">Custom domains, embedded checkout and headless APIs for Enterprise partners.</div></a>' +
      '            </div>' +
      '            <div class="md:col-span-7">' +
      '              <div class="text-[11px] tracking-[0.16em] uppercase text-lavender/60 font-semibold mb-2 px-3.5">Industries</div>' +
      '              <div class="grid sm:grid-cols-2 gap-1">' + industryLinks + '</div>' +
      '            </div>' +
      '          </div>' +
      '        </div>' +
      '      </div>' +
      '      <a class="nav-link ' + (active === 'pricing' ? 'active' : '') + '" href="/pricing">Pricing</a>' +
      '      <a class="nav-link ' + (active === 'developers' ? 'active' : '') + '" href="/developers">Developers</a>' +
      '      <a class="nav-link ' + (active === 'contact' ? 'active' : '') + '" href="/contact">Contact</a>' +
      '    </nav>' +
      '    <div class="hidden lg:flex items-center gap-3 ml-auto" id="nav-auth">' +
      '      <a href="/login" class="text-[14px] text-lavender hover:text-white transition-colors no-underline">Sign in</a>' +
      '      <a href="/merchant/login" class="btn btn-volt btn-sm">Start selling</a>' +
      '    </div>' +
      '    <button id="nav-burger" class="lg:hidden ml-auto w-10 h-10 flex items-center justify-center rounded-xl border border-white/10 text-white" aria-label="Menu">' +
      '      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>' +
      '  </div>' +
      '  <div id="nav-mobile" class="hidden lg:hidden border-t border-white/10 bg-[#0D0821] px-5 py-4 flex-col gap-3">' +
      '    <a class="py-2 text-white no-underline" href="/discover">Discover</a>' +
      '    <a class="py-2 text-white no-underline" href="/solutions">Solutions</a>' +
      '    <a class="py-2 text-white no-underline" href="/pricing">Pricing</a>' +
      '    <a class="py-2 text-white no-underline" href="/developers">Developers</a>' +
      '    <a class="py-2 text-white no-underline" href="/contact">Contact</a>' +
      '    <hr class="border-white/10 my-2"/>' +
      '    <a class="py-2 text-lavender no-underline" href="/login">Sign in</a>' +
      '    <a class="btn btn-volt w-full" href="/merchant/login">Start selling</a>' +
      '  </div>' +
      '</header>';

    const burger = host.querySelector('#nav-burger');
    const panel = host.querySelector('#nav-mobile');
    if (burger) burger.addEventListener('click', () => {
      panel.classList.toggle('hidden');
      panel.classList.toggle('flex');
    });

    // Session-aware right side.
    getSessionUser().then((user) => {
      const slot = host.querySelector('#nav-auth');
      if (!slot) return;
      if (!user) return;
      const initial = (user.email || '?')[0].toUpperCase();
      slot.innerHTML =
        '<a href="/ticket" class="text-[14px] text-lavender hover:text-white transition-colors no-underline">My tickets</a>' +
        '<div class="flex items-center gap-2">' +
        '  <span class="w-8 h-8 rounded-full bg-midnight border border-white/15 flex items-center justify-center text-[13px] font-bold text-volt">' + esc(initial) + '</span>' +
        '  <button id="nav-signout" class="text-[13px] text-lavender/70 hover:text-signal transition-colors">Sign out</button>' +
        '</div>';
      slot.querySelector('#nav-signout').addEventListener('click', async () => {
        const s = supa();
        if (s) await s.auth.signOut();
        location.href = '/';
      });
    });

    const footer = document.getElementById('footer');
    if (footer) {
      footer.innerHTML =
        '<div class="border-t border-white/10 bg-[#0D0821]">' +
        '  <div class="max-w-7xl mx-auto px-5 py-14 grid md:grid-cols-12 gap-10">' +
        '    <div class="md:col-span-5">' +
        '      <div class="flex items-center gap-2.5 mb-4">' + LOGO_SVG + '<span class="text-[15px] font-bold tracking-[0.3em] text-white">ENTRA</span></div>' +
        '      <p class="text-[13.5px] text-lavender/80 leading-relaxed max-w-sm">Ticketing infrastructure for live events. Atomic ticket holds, anti-scalper caps, millisecond QR validation and automated settlement — from workshops to arenas.</p>' +
        '    </div>' +
        '    <div class="md:col-span-2">' +
        '      <div class="text-[11px] tracking-[0.16em] uppercase text-lavender/60 font-semibold mb-3">Product</div>' +
        '      <div class="grid gap-2 text-[14px]">' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/discover">Discover events</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/pricing">Pricing</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/solutions">Solutions</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/developers">Developers</a>' +
        '      </div></div>' +
        '    <div class="md:col-span-2">' +
        '      <div class="text-[11px] tracking-[0.16em] uppercase text-lavender/60 font-semibold mb-3">For organizers</div>' +
        '      <div class="grid gap-2 text-[14px]">' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/merchant/login">Merchant sign-in</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/merchant/onboarding">Onboarding</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/scanner">Gate scanner</a>' +
        '      </div></div>' +
        '    <div class="md:col-span-3">' +
        '      <div class="text-[11px] tracking-[0.16em] uppercase text-lavender/60 font-semibold mb-3">Company</div>' +
        '      <div class="grid gap-2 text-[14px]">' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/contact?type=sales">Contact sales</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/legal">Legal &amp; agreements</a>' +
        '        <a class="text-lavender/85 hover:text-volt no-underline" href="/legal#risk">Event risk policy</a>' +
        '      </div></div>' +
        '  </div>' +
        '  <div class="border-t border-white/10">' +
        '    <div class="max-w-7xl mx-auto px-5 py-5 flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-lavender/60">' +
        '      <span>© 2026 ENTRA. All rights reserved.</span>' +
        '      <span>entra.sbs — ticketing infrastructure for live events</span>' +
        '    </div></div>' +
        '</div>';
    }
  }

  // ============================================================
  // Canonical event sales page (used by /event and merchant preview)
  // ============================================================
  // data = { event, availability: [{id,name,kind,price_cents,capacity,sold_count,available,max_per_order,description}] }
  // opts = { preview:false, onCheckout: async (email, items, ui) => {} }
  // ui    = { setBusy(b), showTimer(iso, {onCancel}), hideTimer(), message(text,type) }
  // returns { refresh(newData) }
  function renderEventDetail(container, data, opts) {
    opts = opts || {};
    const ev = data.event;
    const avail = data.availability || [];
    const feeBps = ev.fee_bps || 500;
    const tiers = avail.filter((a) => a.kind === 'tier');
    const combos = avail.filter((a) => a.kind === 'combo');
    const state = { sel: {}, user: null };

    const banner = ev.banner_url
      ? '<img src="' + esc(ev.banner_url) + '" alt="' + esc(ev.title) + '" class="w-full h-[240px] sm:h-[340px] object-cover"/>'
      : '<div class="w-full h-[240px] sm:h-[340px] hero-grid dotted flex items-end p-8">' +
        '  <span class="text-[13px] tracking-[0.3em] uppercase text-lavender/80">' + esc(ev.category || 'Live event') + '</span></div>';

    const zones = Array.isArray(ev.seatmap_zones) && ev.seatmap_zones.length
      ? '<div class="flex flex-wrap gap-2 mt-4">' + ev.seatmap_zones.map((z) =>
          '<span class="chip" style="border-color:' + esc(z.color || '#B9B2F0') + '">' +
          '<span class="w-2.5 h-2.5 rounded-full inline-block" style="background:' + esc(z.color || '#B9B2F0') + '"></span>' +
          esc(z.zone || 'Zone') + '</span>').join('') + '</div>'
      : '';

    const seatmap = ev.seatmap_url
      ? '<section class="mt-10"><h2 class="text-[13px] tracking-[0.16em] uppercase text-lavender font-semibold mb-4">Seating map</h2>' +
        '<div class="card overflow-hidden"><img src="' + esc(ev.seatmap_url) + '" alt="Seating map" class="w-full"/></div>' + zones + '</section>'
      : '';

    function skuCard(a) {
      const pct = a.capacity ? Math.round((a.available / a.capacity) * 100) : 0;
      const soldOut = a.available <= 0;
      const low = !soldOut && pct <= 20;
      const comboNote = a.kind === 'combo'
        ? '<div class="text-[12.5px] text-lavender/70 mt-1">' + esc(a.description || 'Bundle') + '</div>' : '';
      return (
        '<div class="card card-hover p-5 flex flex-wrap items-center gap-4 ' + (soldOut ? 'opacity-50' : '') + '" data-sku="' + esc(a.id) + '">' +
        '  <div class="flex-1 min-w-[200px]">' +
        '    <div class="flex items-center gap-2">' +
        '      <span class="font-bold text-[16px] text-white">' + esc(a.name) + '</span>' +
        '      ' + (a.kind === 'combo' ? '<span class="badge badge-volt">Combo</span>' : '') +
        '    </div>' + comboNote +
        '    <div class="mt-2.5 max-w-[260px]">' +
        '      <div class="meter ' + (low ? 'low' : '') + '"><div style="width:' + Math.max(0, pct) + '%"></div></div>' +
        '      <div class="text-[12px] mt-1.5 ' + (low ? 'text-signal' : 'text-lavender/70') + '" data-avail-label>' +
        (soldOut ? 'Sold out' : a.available + ' of ' + a.capacity + ' available') + '</div>' +
        '    </div></div>' +
        '  <div class="text-right">' +
        '    <div class="font-bold text-volt text-[19px]">' + fmtRM(a.price_cents) + '</div>' +
        '    <div class="text-[11px] text-lavender/60">per ticket</div>' +
        '  </div>' +
        '  <div class="stepper" data-stepper="' + esc(a.id) + '">' +
        '    <button data-minus type="button" ' + (soldOut ? 'disabled' : '') + ' aria-label="Less">−</button>' +
        '    <span class="qty" data-qty="' + esc(a.id) + '">0</span>' +
        '    <button data-plus type="button" ' + (soldOut ? 'disabled' : '') + ' aria-label="More">+</button>' +
        '  </div>' +
        '</div>'
      );
    }

    container.innerHTML =
      '<div class="border-b border-white/10">' + banner + '</div>' +
      '<div class="max-w-6xl mx-auto px-5 py-10">' +
      '  <div class="flex flex-wrap items-center gap-2 mb-3">' +
      '    <span class="chip">' + esc(ev.category || 'Event') + '</span>' +
      (ev.city ? '<span class="chip">' + esc(ev.city) + '</span>' : '') +
      '  </div>' +
      '  <h1 class="text-3xl sm:text-[44px] font-bold tracking-tight text-white text-balance">' + esc(ev.title) + '</h1>' +
      '  <p class="text-lavender mt-2">by ' + esc(ev.organizer || ev.organizer_name || 'The organizer') + '</p>' +
      '  <div class="grid sm:grid-cols-3 gap-4 mt-8">' +
      '    <div class="card p-4"><div class="text-[11px] tracking-[0.14em] uppercase text-lavender/60 mb-1">Date</div><div class="font-semibold">' + fmtDate(ev.event_date) + '</div></div>' +
      '    <div class="card p-4"><div class="text-[11px] tracking-[0.14em] uppercase text-lavender/60 mb-1">Doors</div><div class="font-semibold">' + fmtDateTime(ev.event_date).split('· ')[1] + '</div></div>' +
      '    <div class="card p-4"><div class="text-[11px] tracking-[0.14em] uppercase text-lavender/60 mb-1">Venue</div><div class="font-semibold">' + esc(ev.venue || 'TBA') + '</div></div>' +
      '  </div>' +
      '  <div class="mt-10 text-[15px] leading-relaxed text-[#EFEDFA]/90 whitespace-pre-line max-w-3xl">' + esc(ev.description || '') + '</div>' +
      seatmap +
      '  <div class="grid lg:grid-cols-12 gap-8 mt-12">' +
      '    <div class="lg:col-span-7 grid gap-3 content-start">' +
      '      <h2 class="text-[13px] tracking-[0.16em] uppercase text-lavender font-semibold mb-1">Select tickets</h2>' +
      tiers.map(skuCard).join('') +
      (combos.length ? '<h2 class="text-[13px] tracking-[0.16em] uppercase text-lavender font-semibold mt-6 mb-1">Combos &amp; bundles</h2>' + combos.map(skuCard).join('') : '') +
      '    </div>' +
      '    <div class="lg:col-span-5">' +
      '      <div class="card p-6 lg:sticky lg:top-24" id="ed-summary">' +
      '        <div class="text-[11px] tracking-[0.16em] uppercase text-lavender/60 font-semibold mb-4">Order summary</div>' +
      '        <div id="ed-lines" class="grid gap-2 text-[14px]"></div>' +
      '        <div class="border-t border-white/10 mt-4 pt-4 grid gap-1.5 text-[14px]">' +
      '          <div class="flex justify-between"><span class="text-lavender/80">Subtotal</span><span id="ed-sub" class="font-semibold">RM 0.00</span></div>' +
      '          <div class="flex justify-between"><span class="text-lavender/80">Platform fee (' + (feeBps / 100).toFixed(1).replace(/\.0$/, '') + '%)</span><span id="ed-fee" class="font-semibold">RM 0.00</span></div>' +
      '          <div class="flex justify-between text-[17px] mt-1"><span class="font-bold">Total</span><span id="ed-total" class="font-bold text-volt">RM 0.00</span></div>' +
      '        </div>' +
      '        <div class="mt-5" id="ed-email-wrap">' +
      '          <label class="label" for="ed-email">Email for tickets</label>' +
      '          <input class="input" id="ed-email" type="email" placeholder="you@example.com" autocomplete="email"/>' +
      '        </div>' +
      '        <div id="ed-usernote" class="hidden text-[12.5px] text-lavender/70 mt-2"></div>' +
      '        <div class="mt-4" id="ed-timer"></div>' +
      '        <button class="btn btn-volt w-full mt-4" id="ed-cta">' + (opts.preview ? 'Preview mode — buyers check out here' : 'Hold tickets &amp; checkout') + '</button>' +
      '        <div id="ed-note" class="text-[12px] text-lavender/60 mt-3 leading-relaxed">' +
      '          Tickets are held for ' + esc(ev.hold_minutes || 10) + ' minutes while you pay. Max ' + esc(ev.max_tickets_per_order || 6) + ' per order, ' + esc(ev.max_tickets_per_user || 6) + ' per customer. QR passes arrive by email instantly.</div>' +
      '      </div>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    const $ = (sel) => container.querySelector(sel);
    const cta = $('#ed-cta');
    const emailWrap = $('#ed-email-wrap');
    const emailInput = $('#ed-email');
    const usernote = $('#ed-usernote');
    const timerEl = $('#ed-timer');

    getSessionUser().then((user) => {
      if (!user) return;
      state.user = user;
      emailWrap.classList.add('hidden');
      usernote.classList.remove('hidden');
      usernote.textContent = 'Checking out as ' + user.email + ' — tickets link to your account.';
    });

    function maxFor(a) {
      const perSku = a.max_per_order || ev.max_tickets_per_order || 6;
      return Math.min(a.available, perSku, ev.max_tickets_per_order || 6);
    }
    function totalSelected() {
      return Object.values(state.sel).reduce((s, n) => s + n, 0);
    }
    function updateSummary() {
      const lines = $('#ed-lines');
      let sub = 0;
      let html = '';
      for (const a of avail) {
        const q = state.sel[a.id] || 0;
        if (!q) continue;
        sub += q * a.price_cents;
        html += '<div class="flex justify-between"><span class="text-lavender/85">' + esc(a.name) + ' × ' + q + '</span><span class="font-semibold">' + fmtRM(q * a.price_cents) + '</span></div>';
      }
      if (!html) html = '<div class="text-lavender/50 text-[13.5px]">No tickets selected yet.</div>';
      lines.innerHTML = html;
      const fee = Math.ceil((sub * feeBps) / 10000);
      $('#ed-sub').textContent = fmtRM(sub);
      $('#ed-fee').textContent = fmtRM(fee);
      $('#ed-total').textContent = fmtRM(sub + fee);
      if (!opts.preview) {
        cta.disabled = totalSelected() === 0;
        cta.textContent = totalSelected() === 0 ? 'Select tickets to continue' : 'Hold tickets & checkout';
      }
    }

    avail.forEach((a) => {
      const plus = container.querySelector('[data-stepper="' + a.id + '"] [data-plus]');
      const minus = container.querySelector('[data-stepper="' + a.id + '"] [data-minus]');
      const qtyEl = container.querySelector('[data-qty="' + a.id + '"]');
      if (!plus) return;
      plus.addEventListener('click', () => {
        const cur = state.sel[a.id] || 0;
        if (totalSelected() >= (ev.max_tickets_per_order || 6)) { toast('Maximum ' + ev.max_tickets_per_order + ' tickets per order.', 'signal'); return; }
        if (cur >= maxFor(a)) { toast(cur >= a.available ? 'Only ' + a.available + ' left in this category.' : 'Maximum ' + maxFor(a) + ' of this ticket per order.', 'signal'); return; }
        state.sel[a.id] = cur + 1;
        qtyEl.textContent = state.sel[a.id];
        updateSummary();
      });
      minus.addEventListener('click', () => {
        const cur = state.sel[a.id] || 0;
        if (cur <= 0) return;
        state.sel[a.id] = cur - 1;
        if (!state.sel[a.id]) delete state.sel[a.id];
        qtyEl.textContent = state.sel[a.id] || 0;
        updateSummary();
      });
    });

    // ui controls handed to the checkout handler
    const ui = {
      setBusy(b) {
        cta.disabled = b;
        cta.textContent = b ? 'Reserving your tickets…' : 'Hold tickets & checkout';
        if (!b) updateSummary();
      },
      showTimer(iso, handlers) {
        countdown(timerEl, iso, () => {
          if (handlers && handlers.onEnd) handlers.onEnd();
        });
        const cancel = document.createElement('button');
        cancel.className = 'btn btn-ghost btn-sm w-full mt-2';
        cancel.textContent = 'Cancel and release tickets';
        cancel.addEventListener('click', () => { if (handlers && handlers.onCancel) handlers.onCancel(); });
        timerEl.appendChild(cancel);
      },
      hideTimer() { timerEl.innerHTML = ''; },
      message(text, type) { toast(text, type); },
    };

    if (opts.preview) {
      cta.disabled = true;
    } else if (opts.onCheckout) {
      cta.addEventListener('click', async () => {
        const items = Object.entries(state.sel).map(([tier_id, qty]) => ({ tier_id, qty }));
        if (!items.length) return;
        let email = state.user ? state.user.email : (emailInput.value || '').trim();
        if (!state.user) {
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { toast('Enter a valid email — your QR tickets are sent there.', 'signal'); emailInput.focus(); return; }
        }
        ui.setBusy(true);
        try {
          await opts.onCheckout(email, items, ui);
        } finally {
          ui.setBusy(false);
        }
      });
    }

    updateSummary();

    return {
      refresh(newData) {
        // Update availability meters + steppers without losing selection.
        const fresh = newData.availability || [];
        for (const a of fresh) {
          const row = container.querySelector('[data-sku="' + a.id + '"]');
          if (!row) continue;
          const meter = row.querySelector('.meter > div');
          const label = row.querySelector('[data-avail-label]');
          const pct = a.capacity ? Math.round((a.available / a.capacity) * 100) : 0;
          if (meter) meter.style.width = Math.max(0, pct) + '%';
          if (label) {
            label.textContent = a.available <= 0 ? 'Sold out' : a.available + ' of ' + a.capacity + ' available';
            label.classList.toggle('text-signal', a.available <= (a.capacity * 0.2));
          }
          const idx = avail.findIndex((x) => x.id === a.id);
          if (idx >= 0) { avail[idx].available = a.available; }
          if (a.available <= 0 && state.sel[a.id]) {
            delete state.sel[a.id];
            const q = container.querySelector('[data-qty="' + a.id + '"]');
            if (q) q.textContent = '0';
            toast('A category you selected just sold out — selection updated.', 'signal');
            updateSummary();
          }
        }
      },
    };
  }

  // ---------------- export ----------------
  window.ENTRA = {
    esc, qs, fmtRM, fmtDate, fmtDateTime, INDUSTRIES,
    supa, getSessionUser, api, toast, deviceHash, countdown,
    mountNav, renderEventDetail,
  };
})();
