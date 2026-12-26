/* ENTRA: landing page */
(function () {
  'use strict';
  const { $, html, put, api, toast, busy, EMAIL_RE } = ENTRA;
  ENTRA.pollen($('#field'), $('#hero'));
  ENTRA.demo($('#demo'), 'buyer');

  const when = new Date(Date.now() + 40 * 864e5); when.setUTCHours(12, 0, 0, 0);
  put('#hero-pass', ENTRA.pass({ tier_name: 'Front standing', code: 'K7RWM4XH2P', qr_hash: 'ENTRA SAMPLE K7RWM4XH2P', status: 'valid' }, { title: 'Night Garden Festival', organizer: 'Sample Organizer', event_date: when.toISOString() }, 0, 1));
  ENTRA.drawCodes($('#hero-pass'));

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
