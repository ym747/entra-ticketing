/* ENTRA: landing page */
(function () {
  'use strict';
  const { $, html, put, api, toast, busy, EMAIL_RE } = ENTRA;
  ENTRA.pollen($('#field'), $('#hero'));

  // Magnetic hero CTAs (desktop fine pointer only; respects reduced motion)
  if (window.matchMedia('(pointer: fine)').matches && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.querySelectorAll('.hero-btns a').forEach((el) => {
      el.addEventListener('mousemove', (e) => {
        const r = el.getBoundingClientRect();
        const x = ((e.clientX - r.left - r.width / 2) * 0.16).toFixed(1);
        const y = ((e.clientY - r.top - r.height / 2) * 0.16).toFixed(1);
        el.style.transform = `translate(${x}px, ${y}px)`;
      });
      el.addEventListener('mouseleave', () => { el.style.transform = ''; });
    });
  }
  ENTRA.demo($('#demo'), 'buyer');

  const when = ENTRA.sampleDate ? ENTRA.sampleDate() : new Date(Date.now() + 30 * 864e5).toISOString();
  put('#hero-pass', ENTRA.pass({ tier_name: 'Front standing', code: 'K7RWM4XH2P', qr_hash: 'ENTRA SAMPLE K7RWM4XH2P', status: 'valid' }, { title: 'Night Garden Festival', organizer: 'Sample Organizer', event_date: when }, 0, 1));
  ENTRA.drawCodes($('#hero-pass'));

  const apk = $('#apk-link');
  if (apk) apk.addEventListener('click', (e) => {
    e.preventDefault();
    ENTRA.modal({
      title: 'ENTRA for Android (APK)',
      body: html`<div class="grid gap-4">
        <p class="muted m-0">Direct install package for Android devices while the Play Store listing is pending. Installs the ENTRA web app for checking tickets and managing events.</p>
        <dl class="card p-4 m-0 grid gap-2 small">
          <div class="flex justify-between gap-4"><dt class="muted">File</dt><dd class="m-0 font-medium text-white">ENTRA.apk</dd></div>
          <div class="flex justify-between gap-4"><dt class="muted">Size</dt><dd class="m-0 font-medium text-white num">1.3 MB</dd></div>
          <div class="grid gap-1 pt-2 border-t border-white/10"><dt class="muted">SHA-256</dt><dd class="m-0 font-mono text-[12px] break-all text-lavender select-all">c14589307da0728b3232ae7c1e88da0c2ef4d12ad63341ce6f29136fb371f7ce</dd></div>
        </dl>
        <p class="hint !mt-0">Android will ask you to allow installs from your browser because this file is downloaded directly from entra.sbs. You can also use ENTRA in any mobile browser without installing anything.</p>
        <div class="flex flex-wrap gap-3 justify-end mt-1"><button type="button" class="btn btn-ghost" data-close>Cancel</button><a class="btn btn-volt" href="/downloads/entra.apk" download="ENTRA.apk">Download ENTRA.apk</a></div>
      </div>`,
    });
  });

  // Customer / organizer testimonial carousel (mobile-friendly swipe + arrows + dots)
  (function initCarousel() {
    const car = document.querySelector('#organizers[data-carousel]');
    if (!car) return;
    const track = car.querySelector('.tcar-track');
    if (!track) return;
    const slides = [...track.children];
    const dots = [...car.querySelectorAll('[data-dot]')];
    if (!slides.length) return;
    let idx = 0, timer = null, paused = false;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

    const go = (i) => {
      idx = (i + slides.length) % slides.length;
      track.style.transform = `translate3d(-${idx * 100}%, 0, 0)`;
      dots.forEach((d, j) => d.setAttribute('aria-current', String(j === idx)));
      slides.forEach((sl, j) => sl.setAttribute('aria-hidden', String(j !== idx)));
    };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const start = () => {
      stop();
      if (reduce || slides.length < 2 || paused) return;
      timer = setInterval(() => go(idx + 1), 5600);
    };
    const restart = () => { stop(); start(); };

    const prevBtn = car.querySelector('[data-prev]');
    const nextBtn = car.querySelector('[data-next]');
    if (prevBtn) prevBtn.addEventListener('click', () => { go(idx - 1); restart(); });
    if (nextBtn) nextBtn.addEventListener('click', () => { go(idx + 1); restart(); });
    dots.forEach((d, j) => d.addEventListener('click', () => { go(j); restart(); }));

    car.addEventListener('mouseenter', () => { paused = true; stop(); });
    car.addEventListener('mouseleave', () => { paused = false; start(); });
    car.addEventListener('focusin', () => { paused = true; stop(); });
    car.addEventListener('focusout', () => { paused = false; start(); });

    // Touch swipe
    let startX = 0, startY = 0, dragging = false;
    car.addEventListener('touchstart', (e) => {
      if (!e.touches[0]) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dragging = true;
      stop();
    }, { passive: true });

    car.addEventListener('touchend', (e) => {
      if (!dragging || !e.changedTouches[0]) { dragging = false; return; }
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      dragging = false;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        go(idx + (dx < 0 ? 1 : -1));
      }
      start();
    }, { passive: true });

    // Keyboard arrows when section is focused
    car.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(idx - 1); restart(); }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(idx + 1); restart(); }
    });

    go(0);
    start();
  })();

  // Live pulse ticker: swap in real event counts once events are on sale
  const pulseLabel = document.querySelector('[data-pulse-label]');
  if (pulseLabel) {
    fetch('/api/public?action=events')
      .then((r) => r.json())
      .then((res) => {
        const list = (res && res.data && res.data.events) || [];
        if (!list.length) return;
        const n = list.length;
        pulseLabel.textContent = n + ' live event' + (n === 1 ? '' : 's') + ' on sale now';
        const host = document.getElementById('pulse-live');
        if (host) {
          host.setAttribute('href', '/discover');
          host.style.cursor = 'pointer';
          host.addEventListener('click', () => { location.href = '/discover'; });
        }
      })
      .catch(() => {});
  }

  // A map you can press. The two sides have numbered seats, the rest is standing.
  const aisle = (n, c) => Array.from({ length: n }, (_, r) => `${r}-${c}`), side = (id, zone, x) => ({ id, zone, color: '#B9B2F0', tier_id: 'b', x, y: 24, w: 20, h: 52, seats: { rows: 16, cols: 9, row0: 0, seat0: 1, off: aisle(16, 4) } });
  const zones = [{ id: 'z_1', zone: 'Ringside', color: '#E8FF5A', tier_id: 'a', x: 28, y: 28, w: 44, h: 13 }, side('z_2', 'West stand', 4), side('z_3', 'East stand', 76), { id: 'z_4', zone: 'Floor', color: '#FF8A5C', tier_id: 'c', x: 28, y: 46, w: 44, h: 22 }, { id: 'z_5', zone: 'Upper tier', color: '#7C8CFF', tier_id: 'd', x: 12, y: 81, w: 76, h: 14 }];
  const rows = [{ id: 'a', name: 'Ringside', price_cents: 38000, available: 9 }, { id: 'b', name: 'Stand', price_cents: 18000, available: 140 }, { id: 'c', name: 'Floor', price_cents: 24000, available: 62 }, { id: 'd', name: 'Upper tier', price_cents: 7800, available: 410 }], sel = { a: 1 }, mine = new Map(), taken = { z_2: [], z_3: [] };
  for (let r = 0, h = 5; r < 16; r++) for (let c = 0; c < 9; c++) for (const z of ['z_2', 'z_3']) { h = (h * 61 + 17) % 997; if (c !== 4 && h % 100 < 58 - r * 2) taken[z].push(`${r}-${c}`); }
  const draw = () => put('#map-show', html`${ENTRA.seatMap({ zones, rows, selected: sel, pick: true, taken, chosen: mine })}<p class="muted mt-4 mb-0">${[...rows.filter((r) => sel[r.id]).map((r) => `${sel[r.id]} x ${r.name}`), mine.size && ENTRA.seats.words([...mine.values()], true)].filter(Boolean).join('. ') || 'Press an area.'}</p>`);
  ENTRA.on($('#map-show'), 'click', '[data-zone]', (b) => {
    if (b.dataset.area) { ENTRA.seats.pick({ title: 'Choose your seats', zones: zones.slice(1, 3), start: b.dataset.area, taken: () => taken, chosen: () => mine, max: () => 6 - mine.size, note: () => (mine.size ? ENTRA.fmtRM(mine.size * 18000) : 'RM 180.00 each'), toggle: (s) => { if (mine.has(s.id)) mine.delete(s.id); else if (mine.size >= 6) return 'Up to 6 seats per order.'; else mine.set(s.id, s); draw(); return null; } }); return; }
    const id = b.dataset.zone; sel[id] = ((sel[id] || 0) + 1) % 4; if (!sel[id]) delete sel[id]; draw();
  });
  draw();

  put('#w-ind', html`<option value="">Choose one</option>${ENTRA.INDUSTRIES.map((i) => html`<option>${i}</option>`)}`);
  $('#wait').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#w-name').value.trim(), email = $('#w-email').value.trim();
    if (!name) { toast('Enter your name.', 'signal'); $('#w-name').focus(); return; }
    if (!EMAIL_RE.test(email)) { toast('Enter your email address.', 'signal'); $('#w-email').focus(); return; }
    busy($('#wait button'), 'Joining', async () => {
      await api('public?action=submit-inquiry', { body: { inquiry_type: 'waitlist', full_name: name, email, industry: $('#w-ind').value, honeypot: $('#w-hp').value } });
      put('#wait', html`<div class="notice notice-volt">You are on the list. We will email ${email} when your place opens.</div>`);
    });
  });
})();
