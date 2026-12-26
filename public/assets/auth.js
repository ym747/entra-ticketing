/* ============================================================
   ENTRA: assets/auth.js
   One sign-in screen for buyers, organizers and admins:
   Google, email and password, new account, forgotten password,
   accepting the terms, choosing a plan, and the 6-digit code
   from an authenticator app.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, toast, busy, qs, supa, session, store, api, EMAIL_RE } = ENTRA;
  const GOOGLE = html`<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.500c3.500 0 6.600 1.200 9.100 3.600l6.800-6.800C35.800 2.400 30.300 0 24 0 14.600 0 6.500 5.400 2.600 13.200l7.900 6.200C12.400 13.700 17.700 9.500 24 9.500z"/><path fill="#4285F4" d="M47 24.500c0-1.600-.2-3.100-.4-4.500H24v9h12.900c-.6 3-2.300 5.500-4.800 7.200l7.700 6C44.400 38 47 31.800 47 24.500z"/><path fill="#FBBC05" d="M10.500 28.600a14.500 14.500 0 0 1 0-9.200l-7.900-6.200a24 24 0 0 0 0 21.600l7.900-6.200z"/><path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.700-6c-2.200 1.400-4.900 2.300-8.200 2.300-6.300 0-11.600-4.200-13.500-9.900l-7.900 6.200C6.500 42.600 14.600 48 24 48z"/></svg>`;
  const say = (e) => {
    const m = (e && e.message) || '';
    if (/invalid login credentials/i.test(m)) return 'That email and password do not match.';
    if (/email not confirmed/i.test(m)) return 'Confirm your email first. The link is in your inbox.';
    if (/invalid totp|mfa_verification|code/i.test(m) && /invalid|expired|failed/i.test(m)) return 'That code did not work. Wait for the next one and try again.';
    if (/rate limit|too many/i.test(m)) return 'Too many tries. Please wait a minute.';
    if (/provider is not enabled/i.test(m)) return 'Google sign-in is not switched on yet. Use your email instead.';
    return m || 'Something went wrong. Please try again.';
  };

  // o: { title, lead, google, signup, magic, need2fa, terms, plans, startWithNew, note, done(session) }
  // terms: { buyer | merchant | staff: [words beside each tick box] }, kind: which of them applies at sign-up.
  // plans: show the plan picker on the new account form.
  ENTRA.signIn = function (host, o) {
    const here = location.origin + location.pathname;
    const back = () => here + (qs('next') ? '?next=' + encodeURIComponent(qs('next')) : '');
    const VERSION = (window.ENTRA_CONFIG || {}).TERMS || '';
    const want = { plan: qs('plan') === 'premium' ? 'premium' : 'free', period: qs('period') === 'month' ? 'month' : 'year' };
    let email = '';
    const head = (t, l) => html`<h1 class="h2">${t}</h1>${l && html`<p class="lead mt-3 !text-[17px]">${l}</p>`}`;
    const field = (id, label, attrs) => html`<div><label class="label" for="${id}">${label}</label><input class="input" id="${id}" ${attrs}/></div>`;
    const A = (s) => html([s]);

    if (!supa()) {
      put(host, html`${head('Sign-in is not ready yet')}<div class="notice mt-6">This site still needs its Supabase settings. If you run ENTRA, open <a class="link" href="/api/public?action=health">the setup check</a> to see what is missing.</div>`);
      return;
    }
    const auth = supa().auth;

    // ---------- the terms ----------
    let kind = o.kind;
    const tick = () => html`<div class="grid gap-3.5">${o.terms[kind].map((t) => html`<label class="check"><input type="checkbox" data-ok/><span>${t}</span></label>`)}</div>`;
    const ticked = () => { const all = ENTRA.$$('[data-ok]', host), b = all.find((x) => !x.checked); if (!b) return true; toast(all.length > 1 ? 'Tick both boxes to continue.' : 'Tick the box to accept the terms.', 'signal'); b.focus(); return false; };
    const accept = () => api('public?action=accept-terms', { body: { portal: ENTRA.portal, kind, accept: true } });
    // Google and older accounts arrive without having ticked the box, so they are asked here.
    async function termsDone() {
      if (!o.terms) return true;
      const before = store.get('agreed');
      if (before && before.kind === kind && Date.now() - before.at < 36e5) { store.set('agreed', null); await accept().catch((e) => { if (e.code !== 'more_terms') throw e; }); }
      const t = await api('public?action=terms&portal=' + ENTRA.portal, { stay: true }); if (o.terms[t.kind]) kind = t.kind;
      return t.accepted;
    }
    function askTerms() {
      put(host, html`${head('One thing before you go in', `Please read ${o.terms[kind].length > 1 ? 'these and tick both boxes' : 'this and tick the box'}. We ask once, and again only if it changes.`)}<form class="grid gap-6 mt-7" novalidate>${tick()}<button class="btn btn-volt btn-block">Accept and continue</button></form><button type="button" class="link small mt-6" data-out>Use another account</button>`);
      $('form', host).addEventListener('submit', (e) => { e.preventDefault(); if (ticked()) busy($('form button', host), 'Saving', async () => { await accept(); await proceed(); }); });
    }

    // ---------- email and password ----------
    function form(tab) {
      const up = tab === 'up';
      put(host, html`${head(up ? o.signupTitle || 'Create your account' : o.title, up ? o.signupLead : o.lead)}
        ${o.signup && html`<div class="seg mt-7" role="tablist"><button type="button" role="tab" aria-selected="${!up}" data-tab="in">Sign in</button><button type="button" role="tab" aria-selected="${up}" data-tab="up">New account</button></div>`}
        ${up && o.plans && html`<div class="mt-7"><div class="label">Choose your plan</div><div data-plans></div></div>`}
        ${up && o.terms && html`<div class="mt-6">${tick()}</div>`}
        ${o.google && html`<button type="button" class="btn btn-white btn-block mt-6" data-google>${GOOGLE} ${up ? 'Sign up with Google' : 'Continue with Google'}</button><div class="flex items-center gap-4 my-5 muted small"><hr class="rule flex-1"/>or use your email<hr class="rule flex-1"/></div>`}
        <form class="grid gap-4 ${o.google ? '' : 'mt-7'}" novalidate>
          ${up && field('a-name', 'Your name', A('autocomplete="name" maxlength="120"'))}
          ${field('a-email', 'Email', html`type="email" autocomplete="email" value="${email}"`)}
          ${field('a-pass', 'Password', up ? A('type="password" autocomplete="new-password" minlength="10"') : A('type="password" autocomplete="current-password"'))}
          ${up && html`<p class="hint !mt-[-6px]">At least 10 characters. A short sentence works well.</p>`}
          <button class="btn btn-volt btn-block">${up ? 'Create account' : 'Sign in'}</button></form>
        ${!up && html`<div class="flex flex-wrap justify-between gap-3 mt-5 small"><button type="button" class="link" data-forgot>Forgot your password?</button>${o.magic && html`<button type="button" class="link" data-magic>Email me a sign-in link</button>`}</div>`}
        ${o.note && html`<p class="muted small mt-7">${o.note}</p>`}`);
      const pickPlan = $('[data-plans]', host);
      if (pickPlan) ENTRA.loadPlans().then((P) => { if (pickPlan.isConnected) ENTRA.planPicker(pickPlan, P, want); });
      $('form', host).addEventListener('submit', (e) => {
        e.preventDefault();
        const pass = $('#a-pass', host).value; email = $('#a-email', host).value.trim();
        if (!EMAIL_RE.test(email)) { toast('Enter your email address.', 'signal'); $('#a-email', host).focus(); return; }
        if (up && pass.length < 10) { toast('Use at least 10 characters for your password.', 'signal'); $('#a-pass', host).focus(); return; }
        if (up && !ticked()) return;
        busy($('form button', host), up ? 'Creating account' : 'Signing in', async () => {
          if (up) {
            if (o.plans) store.set('want', want);
            const { data, error } = await auth.signUp({ email, password: pass, options: { data: { full_name: $('#a-name', host).value.trim(), ...(o.terms ? { terms_version: VERSION, terms_portal: kind, terms_accepted_at: new Date().toISOString() } : {}), ...(o.plans ? { want_plan: want.plan, want_period: want.period } : {}) }, emailRedirectTo: back() } });
            if (error) throw new Error(say(error));
            if (!data.session) return sent('Confirm your email', `We sent a link to ${email}. Open it to finish creating your account. If you already have an account with this address, sign in instead.`);
          } else {
            const { error } = await auth.signInWithPassword({ email, password: pass });
            if (error) throw new Error(say(error));
          }
          return proceed();
        });
      });
    }
    function sent(title, text) { put(host, html`${head(title)}<div class="notice notice-volt mt-6">${text}</div><p class="muted small mt-5">Nothing after a few minutes? Look in your spam folder.</p><button type="button" class="btn btn-ghost mt-6" data-tab="in">Back to sign in</button>`); }
    function forgot() {
      put(host, html`${head('Reset your password', 'We will email you a link to choose a new one.')}<form class="grid gap-4 mt-7" novalidate>${field('a-email', 'Email', html`type="email" autocomplete="email" value="${email}"`)}<button class="btn btn-volt btn-block">Send the link</button></form><button type="button" class="link small mt-5" data-tab="in">Back to sign in</button>`);
      $('form', host).addEventListener('submit', (e) => {
        e.preventDefault(); email = $('#a-email', host).value.trim();
        if (!EMAIL_RE.test(email)) { toast('Enter your email address.', 'signal'); return; }
        busy($('form button', host), 'Sending', async () => {
          const { error } = await auth.resetPasswordForEmail(email, { redirectTo: here + '?reset=1' });
          if (error) throw new Error(say(error));
          sent('Check your inbox', `If ${email} has an account, a reset link is on its way.${ENTRA.portal === 'admin' ? ' Open it in this same browser.' : ''}`);
        });
      });
    }
    function newPassword() {
      put(host, html`${head('Choose a new password')}<form class="grid gap-4 mt-7" novalidate>${field('a-pass', 'New password', A('type="password" autocomplete="new-password"'))}<p class="hint !mt-[-6px]">At least 10 characters.</p><button class="btn btn-volt btn-block">Save password</button></form>`);
      $('#a-pass', host).focus();
      $('form', host).addEventListener('submit', (e) => {
        e.preventDefault(); const pass = $('#a-pass', host).value;
        if (pass.length < 10) { toast('Use at least 10 characters.', 'signal'); return; }
        busy($('form button', host), 'Saving', async () => {
          const { error } = await auth.updateUser({ password: pass });
          if (error) throw new Error(say(error));
          toast('Password saved.', 'volt'); history.replaceState(null, '', location.pathname); proceed(true);
        });
      });
    }

    // ---------- 6-digit code ----------
    const codeForm = (label) => html`<form class="grid gap-4 mt-6" novalidate><div><label class="label" for="a-code">6-digit code</label><input class="input !text-[26px] !tracking-[.3em] text-center font-semibold" id="a-code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000"/></div><button class="btn btn-volt btn-block">${label}</button></form>`;
    function wireCode(factorId, label) {
      const input = $('#a-code', host), f = $('form', host); let sending = false;
      input.focus();
      const go = () => {
        const code = input.value.replace(/\D/g, '');
        if (code.length !== 6) { toast('Enter all 6 digits.', 'signal'); return; }
        if (sending) return; sending = true;
        busy($('button', f), label, async () => {
          const { error } = await auth.mfa.challengeAndVerify({ factorId, code });
          if (error) { input.value = ''; throw new Error(say(error)); }
          await proceed();
        }).finally(() => { sending = false; if (input.isConnected) input.focus(); });
      };
      f.addEventListener('submit', (e) => { e.preventDefault(); go(); });
      input.addEventListener('input', () => { if (input.value.replace(/\D/g, '').length === 6) go(); });
    }
    function code(factorId) {
      put(host, html`${head('Enter your code', 'Open your authenticator app and type the 6 digits shown for ENTRA.')}${codeForm('Continue')}
        <div class="flex flex-wrap justify-between gap-3 mt-6 small"><button type="button" class="link" data-out>Use another account</button><button type="button" class="link" data-lost>I lost my phone</button></div>`);
      wireCode(factorId, 'Checking');
    }
    async function enroll(old) {
      put(host, html`<div class="loading"><span class="spin"></span></div>`);
      for (const f of old) await auth.mfa.unenroll({ factorId: f.id }); // half-finished tries
      const { data, error } = await auth.mfa.enroll({ factorType: 'totp', issuer: 'ENTRA', friendlyName: 'ENTRA ' + Date.now() });
      if (error) { put(host, html`${head('We could not start two-step sign-in')}<div class="notice notice-signal mt-6">${say(error)}</div><button type="button" class="btn btn-ghost mt-6" data-out>Start again</button>`); return; }
      put(host, html`${head('Add a second lock', 'Your account handles other people\'s money, so signing in also needs a code from your phone. This takes about a minute.')}
        <ol class="grid gap-6 mt-7 pl-5 list-decimal marker:text-volt">
          <li>Get an authenticator app if you do not have one. Google Authenticator, Microsoft Authenticator and Apple Passwords all work.</li>
          <li><span class="desk-only">Scan this with the app.</span><span class="phone-only">Add ENTRA to the app.</span>
            <div class="desk-only bg-white rounded-xl p-3 w-max mt-3" id="a-qr" style="width:204px;height:204px"></div>
            <a class="phone-only btn btn-ghost mt-3" href="${data.totp.uri}">Open my authenticator app</a>
            <details class="mt-3 small"><summary class="link">Type the key instead</summary><code class="block mt-2 p-3 rounded-lg bg-white/5 break-all select-all">${data.totp.secret}</code><button type="button" class="link small mt-2" data-copy="${data.totp.secret}">Copy key</button></details></li>
          <li>Type the 6 digits the app shows.</li></ol>${codeForm('Turn on and continue')}
        <button type="button" class="link small mt-6" data-out>Use another account</button>`);
      const box = $('#a-qr', host);
      if (box) ENTRA.qr(box, data.totp.uri, 180).catch(() => { box.remove(); });
      wireCode(data.id, 'Checking');
    }

    // ---------- what comes next ----------
    async function proceed(afterReset) {
      const s = await session();
      if (!s) { form(o.signup && (o.startWithNew || qs('plan') || qs('new')) ? 'up' : 'in'); return; }
      if (!(await termsDone().catch((e) => { if (e.status === 401) return false; console.error(e); return true; }))) { askTerms(); return; }
      const { data: level } = await auth.mfa.getAuthenticatorAssuranceLevel();
      if (!level || level.currentLevel !== 'aal2') {
        const { data: f, error } = await auth.mfa.listFactors();
        if (error) { await auth.signOut({ scope: 'local' }); form('in'); return; }
        const ready = f.all.find((x) => x.factor_type === 'totp' && x.status === 'verified');
        if (ready) { code(ready.id); return; }
        if (o.need2fa) { await enroll(f.all.filter((x) => x.factor_type === 'totp')); return; }
      }
      if (qs('reset') === '1' && !afterReset) { newPassword(); return; }
      put(host, html`<div class="loading"><span class="spin"></span>Signing you in</div>`);
      try { await o.done(s); } catch (e) { put(host, html`${head('We could not sign you in')}<div class="notice notice-signal mt-6">${e.message}</div><button type="button" class="btn btn-ghost mt-6" data-out>Use another account</button>`); }
    }

    on(host, 'click', '[data-tab]', (b) => form(b.dataset.tab));
    on(host, 'click', '[data-forgot]', () => { email = $('#a-email', host).value.trim(); forgot(); });
    on(host, 'click', '[data-google]', (b) => { if (!ticked()) return; busy(b, null, async () => { if ($('[data-ok]', host)) { store.set('agreed', { kind, at: Date.now() }); if (o.plans) store.set('want', want); } const { error } = await auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back() } }); if (error) throw new Error(say(error)); }); });
    on(host, 'click', '[data-magic]', (b) => {
      email = $('#a-email', host).value.trim();
      if (!EMAIL_RE.test(email)) { toast('Type your email above first.', 'signal'); $('#a-email', host).focus(); return; }
      busy(b, 'Sending', async () => { const { error } = await auth.signInWithOtp({ email, options: { emailRedirectTo: back() } }); if (error) throw new Error(say(error)); sent('Check your inbox', `We sent a sign-in link to ${email}.`); });
    });
    on(host, 'click', '[data-out]', async () => { await auth.signOut({ scope: 'local' }); form('in'); });
    on(host, 'click', '[data-copy]', async (b) => { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Key copied.', 'volt'); } catch { toast('Select the key and copy it.'); } });
    on(host, 'click', '[data-lost]', () => ENTRA.modal({ title: 'Lost your phone?', body: html`<p class="muted" style="margin:0">Email <a class="link" href="mailto:support@entra.sbs">support@entra.sbs</a> from the address you sign in with. We will check it is really you, then let you set up a new phone.</p>` }));

    // Google and email links come back with a message in the address when they fail.
    const problem = new URLSearchParams(location.hash.slice(1)).get('error_description') || qs('error_description');
    put(host, html`<div class="loading"><span class="spin"></span></div>`);
    proceed().then(() => { if (problem) toast(problem.replace(/\+/g, ' '), 'signal'); });
  };
})();
