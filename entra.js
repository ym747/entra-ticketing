/**
 * ENTRA — shared client runtime.
 * Loaded on every page AFTER assets/config.js + supabase-js UMD.
 * Exposes: sb, fmtSen, fmtDate, esc, toast, mountNav, getProfile,
 *          requireRole, claimOrders, api (authed fetch helper), ENTRA.
 */
(function () {
  const CFG = window.ENTRA_CONFIG || {};
  const ready =
    CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY &&
    !String(CFG.SUPABASE_URL).includes('PASTE') &&
    !String(CFG.SUPABASE_ANON_KEY).includes('PASTE');

  window.ENTRA = {
    sb: ready && window.supabase ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY) : null,
    ready,
    fee: {
      percent: Number(CFG.PLATFORM_FEE_PERCENT ?? 3.5),
      fixedSen: Number(CFG.PLATFORM_FEE_FIXED_SEN ?? 200),
    },
  };
  const sb = window.ENTRA.sb;

  /* ---------- utils ---------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  window.esc = esc;

  window.fmtSen = (sen) => {
    const n = (Math.round(Number(sen) || 0) / 100).toLocaleString('en-MY', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
    return 'RM\u00A0' + n;
  };
  window.fmtDate = (iso) => {
    try {
      return new Intl.DateTimeFormat('en-MY', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
      }).format(new Date(iso));
    } catch { return String(iso); }
  };

  window.toast = (msg, kind = '') => {
    let wrap = document.getElementById('toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div'); wrap.id = 'toast-wrap';
      document.body.appendChild(wrap);
    }
    const t = document.createElement('div');
    t.className = 'toast ' + kind; t.textContent = msg;
    wrap.appendChild(t);
    setTimeout(() => t.remove(), 4200);
  };

  /* ---------- auth ---------- */
  window.getSession = async () => {
    if (!sb) return null;
    const { data: { session } } = await sb.auth.getSession();
    return session;
  };
  window.getProfile = async () => {
    const session = await window.getSession();
    if (!session) return { user: null, profile: null, session: null };
    const { data: profile } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
    return { user: session.user, profile: profile || null, session };
  };
  window.requireRole = async (roles) => {
    const { user, profile, session } = await window.getProfile();
    if (!user || !profile || !roles.includes(profile.role)) {
      location.replace('/login.html?next=' + encodeURIComponent(location.pathname + location.search));
      return null;
    }
    return { user, profile, session };
  };
  window.claimOrders = async () => {
    try { if (sb) await sb.rpc('claim_my_orders'); } catch {}
  };

  /* authed fetch to /api/* */
  window.api = async (path, opts = {}) => {
    const session = await window.getSession();
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (session) headers.Authorization = 'Bearer ' + session.access_token;
    const r = await fetch(path, { ...opts, headers });
    let data = null;
    try { data = await r.json(); } catch {}
    if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
    return data;
  };

  /* ---------- chrome: nav + config banner ---------- */
  const NAV_LINKS = {
    guest:    [['Discover', '/'], ['Sign in', '/login.html']],
    customer: [['Discover', '/'], ['My tickets', '/ticket.html']],
    merchant: [['Discover', '/'], ['Dashboard', '/merchant/dashboard.html'], ['New event', '/merchant/create-event.html'], ['My tickets', '/ticket.html']],
    staff:    [['Scanner', '/merchant/scanner.html'], ['Discover', '/']],
    admin:    [['Admin', '/admin/index.html'], ['Discover', '/'], ['My tickets', '/ticket.html']],
  };

  window.mountNav = async (active) => {
    const { profile } = await window.getProfile();
    const role = profile ? profile.role : 'guest';
    const links = NAV_LINKS[role] || NAV_LINKS.guest;
    const nav = document.getElementById('chrome-nav');
    if (nav) {
      nav.innerHTML = `
      <header class="sticky top-0 z-40 border-b border-[color:var(--line)] bg-[rgba(7,4,15,.82)] backdrop-blur-md">
        <div class="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
          <a href="/" class="flex items-center gap-3 shrink-0" aria-label="ENTRA home">
            <img src="/assets/logo.svg" alt="" width="38" height="38" style="width:38px">
            <span class="wordmark text-2xl">ENTRA</span>
          </a>
          <nav class="hidden md:flex items-center gap-1 text-sm">
            ${links.map(([label, href]) => `
              <a href="${href}" class="px-3 py-2 rounded-lg font-medium ${href === active ? 'text-[color:var(--volt)]' : 'text-[color:var(--lav)] hover:text-white'}">${label}</a>
            `).join('')}
          </nav>
          <div class="flex items-center gap-2">
            ${profile ? `<span class="chip hidden sm:inline-flex" title="${esc(profile.email)}">${esc((profile.full_name || profile.email).split(' ')[0])} · ${role}</span>
                         <button id="nav-signout" class="btn btn-ghost !py-2 !px-3 text-sm">Sign out</button>`
                       : `<a href="/login.html" class="btn btn-volt !py-2 !px-4 text-sm">Sign in</a>`}
          </div>
        </div>
        <nav class="md:hidden flex overflow-x-auto gap-1 px-4 pb-2 text-sm">
          ${links.map(([label, href]) => `<a href="${href}" class="px-3 py-1.5 rounded-lg whitespace-nowrap font-medium ${href === active ? 'text-[color:var(--volt)]' : 'text-[color:var(--lav)]'}">${label}</a>`).join('')}
        </nav>
      </header>`;
      const so = document.getElementById('nav-signout');
      if (so) so.onclick = async () => { await sb.auth.signOut(); location.href = '/'; };
    }

    if (!window.ENTRA.ready) {
      const b = document.createElement('div');
      b.className = 'panel mx-auto my-4 max-w-3xl p-4 text-sm text-[color:var(--lav)]';
      b.innerHTML = `⚠️ <b class="text-white">ENTRA is not configured yet.</b> Open
        <code class="text-[color:var(--volt)]">public/assets/config.js</code> and paste your Supabase URL + anon key
        and Stripe publishable key. See README.md → Step 5.`;
      (document.getElementById('chrome-nav') || document.body).after(b);
    }
  };

  /* ---------- gradient fallback for event covers ---------- */
  window.coverGradient = (seed) => {
    let h = 0; for (const ch of String(seed || 'entra')) h = (h * 31 + ch.charCodeAt(0)) % 360;
    const h2 = (h + 70) % 360;
    return `linear-gradient(135deg, hsl(${h} 90% 42%), hsl(${h2} 95% 22%) 55%, #0d0821)`;
  };
})();
