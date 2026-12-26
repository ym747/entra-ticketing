/* ============================================================
   ENTRA: the gate scanner. Works on any phone with a camera.
   With a signal, the server decides every scan, so a copied,
   refunded or wrong-event ticket never gets a green screen.
   Without one, the phone checks its own list (assets/gate.js).
   ============================================================ */
(function () {
  'use strict';
  const { $, html, put, api, qs, store, toast, busy, ask, fmtTime, fmtDate, fmtNum, plural, loadScript } = ENTRA;
  let events = [], event = null, gate = null, types = [], cam = null, on = false, pausedUntil = 0, lastCode = '', timer = 0, sound = null, torch = false, state = {};
  const RESULT = {
    VALID: ['ok', 'VALID', (t) => { const what = t.combo ? `${t.tier}, from ${t.combo}` : t.tier; return t.seat ? [t.seat, what] : [what]; }], // the seat first: staff point the way
    DUPLICATE: ['no', 'USED', (t) => [t.tier, `First came in at ${fmtTime(t.used_at)}`]],
    VOID: ['no', 'REFUNDED', () => ['This ticket was refunded', 'It no longer works']],
    WRONG_EVENT: ['warn', 'WRONG EVENT', (t) => ['This ticket is for', t.event]],
    WRONG_DOOR: ['warn', 'OTHER DOOR', (t) => [`This is a ${t.tier} ticket`, 'Send them to the right door. It has not been used.']],
    INVALID: ['no', 'NOT FOUND', () => ['This is not an ENTRA ticket for your events', '']],
    UNKNOWN: ['warn', 'NOT ON THE LIST', () => ['This phone does not know this ticket', 'It may have been bought just now. Find a signal and scan it again.']],
    NO_LIST: ['warn', 'NO SIGNAL', () => ['This phone has no guest list yet', 'Connect once, then it works without a signal.']],
  };
  const SHORT = { VALID: 'Valid', DUPLICATE: 'Used', VOID: 'Refunded', WRONG_EVENT: 'Wrong event', WRONG_DOOR: 'Other door', INVALID: 'Not found' };
  function beep(ok) {
    try { sound = sound || new (window.AudioContext || window.webkitAudioContext)(); const o = sound.createOscillator(), g = sound.createGain(); o.frequency.value = ok ? 880 : 220; o.type = ok ? 'sine' : 'square'; g.gain.setValueAtTime(.18, sound.currentTime); g.gain.exponentialRampToValueAtTime(.001, sound.currentTime + (ok ? .18 : .45)); o.connect(g).connect(sound.destination); o.start(); o.stop(sound.currentTime + .5); } catch { /* no sound on this phone */ }
    if (navigator.vibrate) navigator.vibrate(ok ? 60 : [120, 70, 120]);
  }
  function flash(cls, title, lines, offline) {
    const old = $('.gate'); if (old) old.remove();
    const el = document.createElement('button'); el.type = 'button'; el.className = 'gate ' + cls; el.setAttribute('role', 'alert');
    put(el, html`<strong>${title}</strong><span class="t">${lines[0]}</span>${lines[1] && html`<span class="s">${lines[1]}</span>`}<span class="s" style="opacity:.75;margin-top:22px">${offline ? 'Checked without a signal. ' : ''}Tap to scan the next one</span>`);
    const close = () => { clearTimeout(timer); el.remove(); pausedUntil = Date.now() + 350; };
    el.onclick = close; document.body.append(el); el.focus({ preventScroll: true });
    // Green clears itself so the queue keeps moving. A refusal stays until staff have dealt with it.
    clearTimeout(timer); if (cls === 'ok') timer = setTimeout(close, 1500);
    pausedUntil = Infinity;
  }
  async function check(code) {
    pausedUntil = Infinity;
    try {
      const r = await gate.check(code, types);
      const [cls, title, lines] = RESULT[r.result] || RESULT.INVALID; beep(cls === 'ok'); flash(cls, title, lines(r.ticket || {}).filter(Boolean), r.offline);
      stats();
    } catch (e) {
      if (['unauthorized', 'mfa_required', 'terms_required'].includes(e.code)) { ENTRA.toLogin(); return; }
      beep(false); flash('warn', 'TRY AGAIN', [e.message, 'This ticket was not checked']);
    }
  }

  // ---------- numbers ----------
  const inside = (a, b) => put('#s-stats', html`<div class="flex justify-between items-baseline"><span class="text-[34px] font-semibold num text-white">${fmtNum(a)}</span><span class="muted">of ${fmtNum(b)} inside</span></div><div class="meter volt mt-2" style="height:10px"><i style="width:${b ? (a / b) * 100 : 0}%"></i></div>`);
  async function stats() {
    if (!gate.isOnline()) { const n = gate.numbers(); if (n.total) inside(n.inside, n.total); return; }
    try {
      const mine = event.id, s = await ENTRA.gate.within(8000, api('scanner?action=stats&event_id=' + mine, { stay: true })); if (mine !== event.id) return;
      inside(s.checked_in, s.total); event.types = s.types; gate.setTypes(s.types); doors();
      put('#s-twice', s.let_in_twice > 0 && html`<div class="notice notice-signal mt-4"><b>${plural(s.let_in_twice, 'ticket')} got in twice.</b> Two phones without a signal cannot see each other. To stop it, give each door its own ticket types.</div>`);
      put('#s-recent', s.recent.length ? html`<h2 class="h3 mb-3">Latest scans</h2><div class="grid gap-1.5">${s.recent.map((r) => { const bad = r.result !== 'VALID'; return html`<div class="flex justify-between gap-4 small py-1.5 border-b border-white/10 min-w-0"><span class="${bad ? 'text-[#FF8D97]' : 'text-volt'} font-medium flex-none">${bad && r.admitted ? 'In twice' : SHORT[r.result] || r.result}</span><span class="muted truncate flex-1 min-w-0">${r.tickets ? `${r.tickets.seat_label || r.tickets.tier_name}, ${r.tickets.code}` : 'Unknown code'}</span><span class="num whitespace-nowrap">${fmtTime(r.scanned_at)}</span></div>`; })}</div>` : '');
    } catch { /* the next round will try again */ }
  }
  // Says plainly whether this phone could work without a signal right now.
  function signal() {
    const on_ = state.online && navigator.onLine, list = state.saved ? `${plural(state.count, 'ticket')} on this phone, from ${fmtTime(new Date(state.saved).toISOString())}` : 'Getting the guest list';
    put('#s-signal', html`<span class="flex items-center gap-2.5"><i class="w-2.5 h-2.5 rounded-full flex-none ${on_ ? 'bg-volt' : 'bg-[#FFB020]'}"></i><b class="text-white font-semibold">${on_ ? 'Online' : state.saved ? 'No signal, still scanning' : 'No signal'}</b></span><span class="muted">${on_ || state.saved ? list : 'Connect once to get the guest list'}${state.waiting ? `. ${plural(state.waiting, 'scan')} waiting to be sent` : ''}</span>`);
  }

  // ---------- which tickets this door lets in ----------
  let drawn = '';
  function doors() {
    const list = event.types || [], key = JSON.stringify([event.id, list, types]); if (key === drawn || $('#s-door details[open]')) return; drawn = key;
    if (list.length < 2) { put('#s-door', ''); return; }
    const names = list.filter((t) => types.includes(t.id)).map((t) => t.name);
    put('#s-door', html`<details class="card mt-4"><summary class="flex justify-between gap-4 p-4 cursor-pointer list-none [&::-webkit-details-marker]:hidden"><span>This door lets in <b class="text-white">${names.length ? names.join(', ') : 'every ticket'}</b></span><span class="link small flex-none">Change</span></summary><div class="px-4 pb-4 grid gap-3">${list.map((t) => html`<label class="check"><input type="checkbox" value="${t.id}" ${!types.length || types.includes(t.id) ? html`checked` : ''}/>${t.name}</label>`)}<p class="hint !mt-0">Give each door its own ticket types, and nobody can get in twice even when no phone has a signal.</p></div></details>`);
    $('#s-door details').addEventListener('change', (e) => { const got = ENTRA.$$('input:checked', e.currentTarget).map((i) => i.value); if (!got.length) { e.target.checked = true; toast('A door has to let someone in.', 'signal'); return; } types = got.length === list.length ? [] : got; store.set('door:' + event.id, types.length ? types : null); });
    $('#s-door details').addEventListener('toggle', (e) => { if (!e.target.open) doors(); });
  }

  // ---------- camera ----------
  async function start(btn) {
    await busy(btn, 'Starting', async () => {
      await loadScript('/assets/vendor/html5-qrcode.min.js');
      cam = cam || new window.Html5Qrcode('s-cam', { formatsToSupport: [window.Html5QrcodeSupportedFormats.QR_CODE], verbose: false });
      $('#s-cam').hidden = false;
      try {
        await cam.start({ facingMode: 'environment' }, { fps: 12, qrbox: (w, h) => { const s = Math.floor(Math.min(w, h) * .72); return { width: s, height: s }; } }, (text) => {
          const now = Date.now(); if (now < pausedUntil || (text === lastCode && now < pausedUntil + 1500)) return;
          lastCode = text; check(text);
        }, () => {});
      } catch (e) { $('#s-cam').hidden = true; throw new Error(/permission|notallowed/i.test(String(e)) ? 'The camera is blocked. Allow it in your browser settings, or type the code below.' : 'No camera found. Type the code below instead.'); }
      on = true; pausedUntil = 0; try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch { /* the screen may dim */ }
    });
    controls();
  }
  async function stop() { if (cam && on) { try { await cam.stop(); } catch { /* already off */ } } on = false; torch = false; $('#s-cam').hidden = true; controls(); }
  function controls() {
    let light = false; try { light = on && cam.getRunningTrackCapabilities && 'torch' in cam.getRunningTrackCapabilities(); } catch { /* not supported */ }
    put('#s-ctl', on ? html`<button type="button" class="btn btn-ghost flex-1" id="s-stop">Stop camera</button>${light && html`<button type="button" class="btn btn-ghost" id="s-light" aria-pressed="${torch}">Light</button>`}` : html`<button type="button" class="btn btn-volt btn-block !min-h-[58px] !text-[18px]" id="s-start">Start camera</button>`);
    if ($('#s-start')) $('#s-start').onclick = (e) => { beepReady(); start(e.target); }; if ($('#s-stop')) $('#s-stop').onclick = stop;
    if ($('#s-light')) $('#s-light').onclick = async () => { torch = !torch; try { await cam.applyVideoConstraints({ advanced: [{ torch }] }); } catch { toast('This phone does not let websites use the light.'); } controls(); };
  }
  // iPhones only allow sound after a tap, so it is prepared on the first one.
  const beepReady = () => { try { sound = sound || new (window.AudioContext || window.webkitAudioContext)(); sound.resume(); } catch { /* silent */ } };

  async function choose(id) {
    event = events.find((e) => e.id === id) || events[0]; store.set('gate-event', event.id); lastCode = ''; drawn = ''; types = store.get('door:' + event.id) || [];
    $('#s-date').textContent = `${fmtDate(event.event_date)}, ${fmtTime(event.event_date)}`;
    put('#s-stats', html`<div class="muted">Counting</div>`); put('#s-recent', ''); put('#s-twice', ''); put('#s-door', '');
    if (gate) gate.stop();
    state = { online: navigator.onLine, saved: 0, count: 0, waiting: 0 };
    gate = ENTRA.gate(event.id, { onChange: (s) => { state = s; signal(); } }); signal();
    await gate.ready; if (!(event.types || []).length) event.types = gate.types(); doors(); stats();
  }
  const slim = (me) => ({ role: me.role, org: { id: me.org.id, name: me.org.name }, workspaces: me.workspaces, events: me.events.map(({ id, title, status, event_date }) => ({ id, title, status, event_date })) });

  (async function () {
    let me;
    try { me = slim(await ENTRA.gate.within(navigator.onLine ? 7000 : 1, api('merchant?action=me', { stay: true }))); ENTRA.gate.remember(me); }
    catch (e) {
      if (['unauthorized', 'mfa_required', 'terms_required'].includes(e.code)) { ENTRA.toLogin(); return; }
      const kept = ENTRA.gate.lost(e) && (await ENTRA.gate.recall()); // no signal: carry on as the person who was here last
      if (!kept) { put('#scan', html`<div class="notice notice-signal mt-8">${ENTRA.gate.lost(e) ? 'No signal. Open this page once with a connection, and it will work without one after that.' : e.message}</div><button type="button" class="btn btn-ghost mt-5" id="s-again">Try again</button>`); $('#s-again').onclick = () => location.reload(); return; }
      me = kept.me;
    }
    events = me.events.filter((e) => !['draft', 'cancelled'].includes(e.status)).sort((a, b) => Math.abs(new Date(a.event_date) - Date.now()) - Math.abs(new Date(b.event_date) - Date.now()));
    ENTRA.gate.tidy(me.events);
    if (me.role === 'gate') ENTRA.$$('#nav nav a[href^="/merchant"]').forEach((a) => a.remove());
    ENTRA.beforeSignOut = async () => {
      const n = await ENTRA.gate.unsent();
      if (n && !(await ask({ title: `${plural(n, 'scan')} not sent yet`, text: 'They are safe on this phone and are sent the next time you sign in here with a signal. It is better to wait until they are gone.', action: 'Sign out anyway', danger: true }))) return false;
      await ENTRA.gate.forget(); return true;
    };
    if (!events.length) { put('#scan', html`<div class="panel p-9 mt-8"><h1 class="h3 !text-[24px]">Nothing to scan yet</h1><p class="muted mt-2 ${me.role === 'gate' ? 'mb-0' : 'mb-6'}">Events show up here once they have been published.</p>${me.role !== 'gate' && html`<a class="btn btn-volt" href="/merchant/dashboard#events">Go to my events</a>`}</div>`); return; }
    const spaces = me.workspaces.length > 1 && html`<div class="mb-4"><label class="label" for="s-ws">Organizer</label><select class="select" id="s-ws">${me.workspaces.map((w) => html`<option value="${w.id}" ${w.id === me.org.id ? html`selected` : ''}>${w.name}</option>`)}</select></div>`;
    put('#scan', html`${spaces}<label class="label" for="s-event">You are checking tickets for</label><select class="select !text-[18px] !font-semibold !min-h-[54px]" id="s-event">${events.map((e) => html`<option value="${e.id}">${e.title}</option>`)}</select><p class="hint" id="s-date"></p>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1 small mt-4" id="s-signal" role="status"></div>
      <div class="card p-5 mt-4" id="s-stats"></div><div id="s-cam" class="mt-5 rounded-[18px] overflow-hidden bg-black" hidden></div><div class="flex gap-3 mt-5" id="s-ctl"></div>
      <form class="mt-7" id="s-form" novalidate><label class="label" for="s-code">Or type the code under the QR</label><div class="flex gap-3"><input class="input uppercase !text-[20px] !tracking-[.12em] font-semibold" id="s-code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="K7RWM 4XH2P"/><button class="btn btn-volt">Check</button></div></form>
      <div id="s-door"></div><div id="s-twice"></div><div class="mt-9" id="s-recent"></div>`);
    const pick = $('#s-event'); pick.value = [qs('event'), store.get('gate-event')].find((x) => events.some((e) => e.id === x)) || events[0].id;
    pick.onchange = () => choose(pick.value); controls(); choose(pick.value);
    if ($('#s-ws')) $('#s-ws').onchange = (e) => { store.set('org', e.target.value); location.reload(); };
    $('#s-form').addEventListener('submit', (e) => { e.preventDefault(); beepReady(); const c = $('#s-code').value.replace(/[\s-]/g, ''); if (c.length < 10) { toast('The code has 10 characters.', 'signal'); $('#s-code').focus(); return; } $('#s-code').value = ''; check(c); });
    setInterval(() => { if (!document.hidden) stats(); }, 10000);
    document.addEventListener('visibilitychange', async () => { if (!document.hidden && on && navigator.wakeLock) { try { await navigator.wakeLock.request('screen'); } catch { /* fine */ } } });
  })();
})();
