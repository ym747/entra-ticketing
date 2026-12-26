/* ============================================================
   ENTRA: assets/seats.js
   Numbered seats: the window where buyers press their seats, the
   one where organizers lay out rows, and the dots on the map.

   An area with seats carries { rows, cols, row0, seat0, off }.
   A seat's id is "area:row-place", counted from 0. The database
   makes the same names in _seat(), and decides who gets a seat.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, modal, toast, fmtNum, fmtRM, plural } = ENTRA;
  const rowName = (n) => (n < 26 ? String.fromCharCode(65 + n) : String.fromCharCode(64 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26)));
  const rowIndex = (t) => { const s = String(t).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2); return s.length === 2 ? (s.charCodeAt(0) - 64) * 26 + s.charCodeAt(1) - 65 : s ? s.charCodeAt(0) - 65 : 0; };
  const has = (z) => !!(z && z.seats && z.seats.rows);
  const count = (z) => (has(z) ? z.seats.rows * z.seats.cols - z.seats.off.length : 0);
  const list = (taken, z) => (taken && taken[z.id]) || [];
  const free = (z, taken) => Math.max(0, count(z) - list(taken, z).length);
  const seat = (z, key) => { const [r, c] = key.split('-').map(Number), row = rowName(z.seats.row0 + r), no = z.seats.seat0 + c; return { id: `${z.id}:${key}`, key, r, c, zone: z.zone, zone_id: z.id, tier_id: z.tier_id, row, no, label: `${z.zone}, row ${row}, seat ${no}` }; };

  // Every seat as one dot. Three shapes in total, however many seats there are.
  function dots(z, taken, chosen) {
    if (!has(z)) return '';
    const { rows, cols, off } = z.seats, gone = new Set(off), sold = new Set(list(taken, z)), path = { free: '', sold: '', mine: '' };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const k = `${r}-${c}`; if (gone.has(k)) continue; path[chosen && chosen.has(`${z.id}:${k}`) ? 'mine' : sold.has(k) ? 'sold' : 'free'] += `M${c + .5} ${r + .5}h.01`; }
    return html`<svg class="dots" viewBox="0 0 ${cols} ${rows}" aria-hidden="true"><path class="sold" d="${path.sold}"/><path class="free" d="${path.free}"/><path class="mine" d="${path.mine}"/></svg>`;
  }

  // The best free seats side by side: near the front, near the middle.
  function best(zones, taken, chosen, n) {
    let win = null, loose = [];
    for (const z of zones.filter(has)) {
      const { rows, cols, off } = z.seats, no = new Set([...off, ...list(taken, z)]), mid = (cols - 1) / 2, ok = (r, c) => !no.has(`${r}-${c}`) && !(chosen && chosen.has(`${z.id}:${r}-${c}`));
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (!ok(r, c)) continue;
        loose.push([r + Math.abs(c - mid) * .3, z, `${r}-${c}`]);
        if (c + n > cols) continue;
        let run = true; for (let k = 1; k < n && run; k++) run = ok(r, c + k);
        const score = r + Math.abs(c + (n - 1) / 2 - mid) * .3;
        if (run && (!win || score < win[0])) win = [score, z, r, c];
      }
    }
    if (win) return Array.from({ length: n }, (_, k) => seat(win[1], `${win[2]}-${win[3] + k}`));
    return loose.length < n ? null : loose.sort((a, b) => a[0] - b[0]).slice(0, n).map(([, z, k]) => seat(z, k));
  }

  // Rows are straight when the plan is wider than the window, so each row stays
  // level with its letter while it is moved sideways.
  const settle = (box) => { box.classList.remove('flat'); box.classList.toggle('flat', box.scrollWidth > box.clientWidth + 2); };
  // The room itself. Rows bend gently around the stage. cell(r, c, key) draws one place.
  function hall(z, cell, head) {
    const { rows, cols, row0 } = z.seats, mid = (cols - 1) / 2 || 1, deep = Math.min(26, cols * .9);
    const bend = Array.from({ length: cols }, (_, c) => (deep - deep * ((c - mid) / mid) ** 2).toFixed(1));
    return html`<div class="in" style="--z:${/^#[0-9a-f]{6}$/i.test(z.color) ? z.color : '#B9B2F0'}"><div class="front">Stage</div>${head}${Array.from({ length: rows }, (_, r) => html`<div class="r"><b>${rowName(row0 + r)}</b>${bend.map((y, c) => cell(r, c, `${r}-${c}`, y))}<b>${rowName(row0 + r)}</b></div>`)}</div>`;
  }
  const SIZES = [15, 24, 32, 40];

  // o: { title, zones, start, price, taken(), chosen() -> Map id -> seat, max() -> how many more, toggle(seat) -> message, note(), done, onClose }
  function pick(o) {
    let at = Math.max(0, o.zones.findIndex((z) => z.id === o.start)), size = matchMedia('(pointer: coarse)').matches ? 3 : 2, want = Math.max(1, Math.min(o.want || 2, o.max() || 1)), shown = '';
    const d = modal({ title: o.title, wide: true, onClose: o.onClose, body: html`<div class="flex flex-wrap items-center justify-between gap-3 mb-4" data-top></div><div class="hall" data-hall></div><div data-foot></div>` });
    const box = $('[data-hall]', d), z = () => o.zones[at];
    function top() {
      put($('[data-top]', d), html`${o.zones.length > 1 ? (o.zones.length <= 3 ? html`<div class="seg" role="group" aria-label="Area">${o.zones.map((a, i) => html`<button type="button" data-at="${i}" aria-pressed="${i === at}">${a.zone}</button>`)}</div>` : html`<label class="sr-only" for="sp-at">Area</label><select class="select input-sm !w-auto" id="sp-at">${o.zones.map((a, i) => html`<option value="${i}" ${i === at ? html`selected` : ''}>${a.zone}, ${fmtNum(free(a, o.taken()))} free</option>`)}</select>`) : html`<span class="font-semibold text-white">${z().zone}</span>`}
        <div class="flex items-center gap-4 small max-sm:order-3 max-sm:basis-full"><span class="key"><i class="k-free" style="--z:${z().color}"></i>Free</span><span class="key"><i class="k-mine"></i>Yours</span><span class="key"><i class="k-sold"></i>Taken</span></div>
        <div class="stepper !rounded-lg" role="group" aria-label="Size of the plan"><button type="button" class="!w-9 !h-9" data-size="-1" aria-label="Smaller" ${size ? '' : html`disabled`}>&minus;</button><button type="button" class="!w-9 !h-9" data-size="1" aria-label="Larger" ${size < SIZES.length - 1 ? '' : html`disabled`}>+</button></div>`);
    }
    function room(keep) {
      const a = z(), gone = new Set(a.seats.off), sold = new Set(list(o.taken(), a)), mine = o.chosen(), pos = [box.scrollLeft, box.scrollTop]; let first = true;
      box.style.setProperty('--sz', SIZES[size] + 'px'); box.classList.toggle('far', SIZES[size] < 24);
      put(box, hall(a, (r, c, k, y) => {
        if (gone.has(k)) return html`<i class="seat"></i>`;
        const s = seat(a, k), yours = mine.has(s.id), out = sold.has(k) && !yours, stop = first && !out; if (stop) first = false;
        return html`<button type="button" class="seat" style="--y:${y}px" data-k="${k}" tabindex="${stop ? 0 : -1}" aria-pressed="${yours}" aria-label="Row ${s.row}, seat ${s.no}, ${yours ? 'yours' : out ? 'taken' : 'free'}" ${out ? html`disabled` : ''}>${s.no}</button>`;
      }));
      settle(box);
      if (keep) box.scrollTo(pos[0], pos[1]); else box.scrollTo((box.scrollWidth - box.clientWidth) / 2, 0);
      shown = JSON.stringify([a.id, a.seats, list(o.taken(), a)]);
    }
    function foot() {
      const mine = [...o.chosen().values()], more = o.max(); want = Math.max(1, Math.min(want, more || 1));
      put($('[data-foot]', d), html`<div class="flex flex-wrap items-center gap-2 mt-4 min-h-[38px]" aria-live="polite">${mine.length ? mine.map((s) => html`<button type="button" class="chip" data-drop="${s.id}" aria-label="Give up ${s.label}">${o.zones.length > 1 ? s.zone + ' ' : ''}${s.row}${s.no}<span aria-hidden="true">&times;</span></button>`) : html`<span class="muted">Press a seat to choose it.</span>`}</div>
        <div class="flex flex-wrap items-center justify-between gap-4 mt-4 pt-4 border-t border-white/10"><div class="autopick" role="group" aria-label="Let us choose good seats">${more > 0 ? html`<button type="button" data-want="-1" aria-label="One fewer" ${want > 1 ? '' : html`disabled`}>&minus;</button><button type="button" class="go" data-best>Pick ${want}${mine.length ? ' more' : ''} for me</button><button type="button" data-want="1" aria-label="One more" ${want < more ? '' : html`disabled`}>+</button>` : html`<span class="muted small px-3 py-2">That is the most for one order</span>`}</div>
          <div class="flex items-center gap-4 ml-auto">${o.note && html`<span class="muted small">${o.note()}</span>`}<button type="button" class="btn btn-volt" data-close>${o.done || 'Done'}</button></div></div>`);
    }
    const mark = () => { const mine = o.chosen(); ENTRA.$$('button.seat', box).forEach((b) => { const yours = mine.has(`${z().id}:${b.dataset.k}`); if ((b.getAttribute('aria-pressed') === 'true') !== yours) { b.setAttribute('aria-pressed', String(yours)); b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/(yours|free)$/, yours ? 'yours' : 'free')); } }); foot(); };
    const press = (s) => { const stop = o.toggle(s); if (stop) toast(stop, 'signal'); mark(); return !stop; };
    on(d, 'click', 'button.seat', (b) => press(seat(z(), b.dataset.k)));
    on(d, 'click', '[data-drop]', (b) => press(o.chosen().get(b.dataset.drop)));
    on(d, 'click', '[data-at]', (b) => { at = Number(b.dataset.at); top(); room(); });
    on(d, 'click', '[data-size]', (b) => { size = Math.max(0, Math.min(SIZES.length - 1, size + Number(b.dataset.size))); top(); room(); });
    on(d, 'click', '[data-want]', (b) => { want = Math.max(1, want + Number(b.dataset.want)); foot(); });
    on(d, 'click', '[data-best]', () => {
      const got = best([z()], o.taken(), o.chosen(), want) || best(o.zones, o.taken(), o.chosen(), want);
      if (!got) { toast('There are not enough free seats left here.', 'signal'); return; }
      const to = o.zones.findIndex((x) => x.id === got[0].zone_id); if (to !== at) { at = to; top(); room(); }
      for (const s of got) if (!press(s)) break;
      const b = $(`[data-k="${got[0].key}"]`, box); if (b) b.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    });
    d.addEventListener('change', (e) => { if (e.target.id === 'sp-at') { at = Number(e.target.value); top(); room(); } });
    box.addEventListener('keydown', (e) => {
      const b = e.target.closest('[data-k]'), m = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key]; if (!b || !m) return;
      e.preventDefault(); let [r, c] = b.dataset.k.split('-').map(Number); const S = z().seats;
      for (;;) { r += m[0]; c += m[1]; if (r < 0 || c < 0 || r >= S.rows || c >= S.cols) return; const n = $(`button[data-k="${r}-${c}"]:not(:disabled)`, box); if (n) { b.tabIndex = -1; n.tabIndex = 0; n.focus(); return; } }
    });
    top(); room(); foot();
    // New sales arrive while the window is open: only then is the room drawn again.
    return { dialog: d, refresh() { if (!d.isConnected) return; const a = z(); if (JSON.stringify([a.id, a.seats, list(o.taken(), a)]) !== shown) { room(true); if (o.zones.length > 3) top(); } foot(); } };
  }

  // The organizer's side: how many rows, how many seats, and which places have none.
  // o: { zone, sold: [keys], onSave(seats | null) }
  function design(o) {
    const s = o.zone.seats ? JSON.parse(JSON.stringify(o.zone.seats)) : { rows: 8, cols: 14, row0: 0, seat0: 1, off: [] }, sold = new Set(o.sold || []), locked = sold.size > 0;
    let off = new Set(s.off);
    const d = modal({ title: `Seats in ${o.zone.zone}`, wide: true, body: html`<div class="grid grid-cols-2 sm:grid-cols-4 gap-3">${[['rows', 'Rows', s.rows, 'type="number" min="1" max="60"'], ['cols', 'Seats in a row', s.cols, 'type="number" min="1" max="80"'], ['row0', 'First row', rowName(s.row0), `maxlength="2" ${locked ? 'disabled' : ''}`], ['seat0', 'First seat number', s.seat0, `type="number" min="0" max="9000" ${locked ? 'disabled' : ''}`]].map(([k, l, v, a]) => html`<div><label class="label" for="sd-${k}">${l}</label><input class="input input-sm" id="sd-${k}" data-f="${k}" value="${v}" ${html([a])}/></div>`)}</div>
      <p class="hint mb-4">Press a seat to take it out, for a pillar or a camera. Press a number at the top to make an aisle, or a row letter to clear the row.${locked ? ' Seats that are sold stay where they are.' : ''}</p><div class="hall" data-hall></div>
      <div class="flex flex-wrap items-center justify-between gap-3 mt-6"><span class="font-semibold text-white" data-n aria-live="polite"></span><div class="flex flex-wrap gap-3">${o.zone.seats && !locked && html`<button type="button" class="btn btn-signal" data-none>No numbered seats</button>`}<button type="button" class="btn btn-volt" data-ok>Use these seats</button></div></div>` });
    const box = $('[data-hall]', d);
    function draw() {
      const pos = [box.scrollLeft, box.scrollTop], z = { ...o.zone, seats: s }; box.style.setProperty('--sz', '28px');
      put(box, hall(z, (r, c, k, y) => html`<button type="button" class="seat ${off.has(k) ? 'out' : ''}" style="--y:${y}px" data-k="${k}" ${sold.has(k) ? html`disabled` : ''} aria-pressed="false" aria-label="Row ${rowName(s.row0 + r)}, seat ${s.seat0 + c}, ${sold.has(k) ? 'sold' : off.has(k) ? 'no seat' : 'seat'}">${s.seat0 + c}</button>`,
        html`<div class="r head"><b></b>${Array.from({ length: s.cols }, (_, c) => html`<button type="button" class="col" data-col="${c}" aria-label="Aisle at seat ${s.seat0 + c}">${s.seat0 + c}</button>`)}<b></b></div>`));
      ENTRA.$$('.r:not(.head) > b:first-child', box).forEach((b, r) => { b.dataset.row = r; b.style.cursor = 'pointer'; });
      settle(box); box.scrollTo(pos[0], pos[1]); $('[data-n]', d).textContent = plural(s.rows * s.cols - off.size, 'seat');
    }
    const flip = (keys) => { const can = keys.filter((k) => !sold.has(k)), empty = can.every((k) => off.has(k)); can.forEach((k) => (empty ? off.delete(k) : off.add(k))); draw(); };
    on(box, 'click', '[data-k]', (b) => { flip([b.dataset.k]); const n = $(`[data-k="${b.dataset.k}"]`, box); if (n) n.focus({ preventScroll: true }); });
    on(box, 'click', '[data-col]', (b) => flip(Array.from({ length: s.rows }, (_, r) => `${r}-${b.dataset.col}`)));
    on(box, 'click', '[data-row]', (b) => flip(Array.from({ length: s.cols }, (_, c) => `${b.dataset.row}-${c}`)));
    d.addEventListener('input', (e) => {
      const k = e.target.dataset.f; if (!k) return;
      if (k === 'row0') s.row0 = rowIndex(e.target.value);
      else { const lim = { rows: [1, 60], cols: [1, 80], seat0: [0, 9000] }[k], n = parseInt(e.target.value, 10); if (Number.isNaN(n)) return; s[k] = Math.max(lim[0], Math.min(lim[1], n)); }
      off = new Set([...off].filter((x) => { const [r, c] = x.split('-').map(Number); return r < s.rows && c < s.cols; }));
      draw();
    });
    $('[data-ok]', d).onclick = () => {
      if (off.size >= s.rows * s.cols) { toast('Keep at least one seat.', 'signal'); return; }
      if ([...sold].some((k) => { const [r, c] = k.split('-').map(Number); return r >= s.rows || c >= s.cols; })) { toast('Some sold seats would be cut off. Add the rows or seats back.', 'signal'); return; }
      o.onSave({ ...s, off: [...off] }); d.close();
    };
    if ($('[data-none]', d)) $('[data-none]', d).onclick = () => { o.onSave(null); d.close(); };
    draw();
  }

  // Seat names for a list of chosen seats: "Row B, seats 3, 4".
  function words(seats, withZone) {
    const by = new Map(); for (const s of seats) { const k = `${withZone ? s.zone + ', r' : 'R'}ow ${s.row}`; by.set(k, [...(by.get(k) || []), s.no]); }
    return [...by].map(([k, n]) => `${k}, seat${n.length > 1 ? 's' : ''} ${n.sort((a, b) => a - b).join(', ')}`).join('. ');
  }

  // The same from saved labels: "Stalls, row J, seats 1, 2".
  function group(labels) {
    const by = new Map(); for (const l of labels) { const i = l.lastIndexOf(', seat '), k = l.slice(0, i); by.set(k, [...(by.get(k) || []), Number(l.slice(i + 7))]); }
    return [...by].map(([k, n]) => `${k}, seat${n.length > 1 ? 's' : ''} ${n.sort((a, b) => a - b).join(', ')}`).join('. ');
  }

  ENTRA.seats = { group, rowName, has, count, free, seat, dots, best, pick, design, words, fmtRM };
})();
