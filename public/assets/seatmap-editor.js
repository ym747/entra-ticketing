/* ============================================================
   ENTRA: assets/seatmap-editor.js
   Draw a venue: upload a picture or start from a ready layout,
   drag to add a zone, drag to move it, pull a corner to resize.
   Everything also works from the keyboard and on a phone.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $, on, toast, api, fmtNum, seats: SEATS } = ENTRA;
  // An area keeps its id for good: the ids of its seats start with it.
  const newId = () => 'z_' + [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const COLORS = ['#E8FF5A', '#B9B2F0', '#FF8A5C', '#5AD7C8', '#FF6FA8', '#7C8CFF', '#FFC94D', '#9BE36B'];
  const Z = (zone, x, y, w, h, c) => ({ zone, x, y, w, h, color: COLORS[c] });
  const READY = {
    Theatre: [Z('Stalls', 24, 18, 52, 26, 0), Z('Circle', 16, 49, 68, 20, 1), Z('Balcony', 10, 74, 80, 17, 5)],
    Arena: [Z('Floor', 28, 17, 44, 30, 0), Z('West', 5, 17, 19, 52, 1), Z('East', 76, 17, 19, 52, 1), Z('South', 28, 52, 44, 17, 2), Z('Upper tier', 5, 75, 90, 17, 5)],
    Festival: [Z('Front', 26, 17, 48, 18, 0), Z('General', 10, 40, 58, 40, 1), Z('Terrace', 72, 40, 20, 40, 2)],
    'Fight night': [Z('Ringside north', 34, 16, 32, 11, 0), Z('Ringside west', 18, 30, 13, 34, 0), Z('Ringside east', 69, 30, 13, 34, 0), Z('Ringside south', 34, 67, 32, 11, 0), Z('Upper west', 3, 16, 12, 62, 1), Z('Upper east', 85, 16, 12, 62, 1), Z('Upper south', 18, 82, 64, 13, 1)],
    Tables: [Z('Table 1', 10, 20, 18, 18, 0), Z('Table 2', 41, 20, 18, 18, 0), Z('Table 3', 72, 20, 18, 18, 0), Z('Table 4', 10, 46, 18, 18, 1), Z('Table 5', 41, 46, 18, 18, 1), Z('Table 6', 72, 46, 18, 18, 1), Z('Standing bar', 10, 74, 80, 16, 2)],
  };

  // Shrinks big photos in the browser so uploads are quick on mobile data.
  ENTRA.uploadImage = async function (file, maxW) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Choose a PNG, JPG or WebP picture.');
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('That picture could not be read.')); i.src = url; });
      const k = Math.min(1, maxW / img.naturalWidth), c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#120B3A'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      return (await api('merchant?action=upload-image', { body: { data_url: c.toDataURL('image/jpeg', .86) } })).url;
    } finally { URL.revokeObjectURL(url); }
  };

  // state: { url, zones }
  // o: { tiers() -> [{ id, name }], onChange(), numbered: may use numbered seats, sold(zone) -> [keys] }
  ENTRA.seatmapEditor = function (host, state, o) {
    const tiers = o.tiers || (() => []);
    let sel = -1, drag = null;
    const clean = (z) => { z.w = Math.max(4, Math.min(100, z.w)); z.h = Math.max(4, Math.min(100, z.h)); z.x = Math.max(0, Math.min(100 - z.w, z.x)); z.y = Math.max(0, Math.min(100 - z.h, z.y)); for (const k of 'xywh') z[k] = Math.round(z[k] * 2) / 2; };
    const changed = () => { if (o.onChange) o.onChange(); };
    for (const z of state.zones) if (!z.id) z.id = newId();
    const placed = () => state.zones.map((z, i) => [z, i]).filter(([z]) => z.w);

    // The map box itself is never replaced, so a finger that is dragging never loses it.
    put(host, html`<div class="flex flex-wrap gap-2.5 mb-4" data-bar></div><div class="map cursor-crosshair" data-map style="touch-action:none"><div data-base></div><div data-zones></div></div><p class="hint" data-hint></p><div class="grid gap-3 mt-5" data-list></div>`);
    function drawZones() {
      put($('[data-zones]', host), placed().map(([z, i]) => html`<div class="zone !cursor-move ${i === sel ? 'outline outline-2 outline-white outline-offset-2 !z-10' : ''}" data-i="${i}" tabindex="0" role="button" aria-label="${z.zone}. Arrow keys move it, Shift and arrow keys resize it, Delete removes it." style="--z:${z.color};left:${z.x}%;top:${z.y}%;width:${z.w}%;height:${z.h}%;overflow:visible">${SEATS.has(z) ? html`${SEATS.dots(z)}<span class="tag"><b>${z.zone}</b></span>` : html`<b>${z.zone}</b>`}
        ${i === sel && ['nw', 'ne', 'sw', 'se'].map((c) => html`<i data-c="${c}" class="absolute w-[26px] h-[26px] grid place-items-center" style="${c[0] === 'n' ? 'top' : 'bottom'}:-13px;${c[1] === 'w' ? 'left' : 'right'}:-13px;cursor:${c === 'nw' || c === 'se' ? 'nwse' : 'nesw'}-resize"><i class="block w-3 h-3 rounded-full bg-white border-2 border-ink"></i></i>`)}</div>`));
      $('[data-hint]', host).textContent = state.zones.length ? 'Drag a zone to move it. Pull a corner to resize. Drag on an empty spot to draw another.' : 'Drag anywhere on the map to draw your first zone, or start from a layout.';
    }
    function draw() {
      put($('[data-bar]', host), html`<label class="btn btn-ghost btn-sm cursor-pointer focus-within:outline focus-within:outline-2 focus-within:outline-volt">${state.url ? 'Change picture' : 'Upload a picture'}<input type="file" accept="image/png,image/jpeg,image/webp" class="sr-only" data-file/></label>
        ${state.url && html`<button type="button" class="btn btn-ghost btn-sm" data-nopic>Remove picture</button>`}
        <label class="sr-only" for="sm-ready">Ready layouts</label><select class="select input-sm !w-auto" id="sm-ready"><option value="">Start from a layout</option>${Object.keys(READY).map((k) => html`<option>${k}</option>`)}</select>
        <button type="button" class="btn btn-ghost btn-sm" data-add>Add a zone</button>`);
      map().classList.toggle('blank', !state.url);
      put($('[data-base]', host), state.url ? html`<img src="${state.url}" alt="" draggable="false" style="display:block;width:100%;pointer-events:none"/>` : html`<div class="stage">Stage</div>`);
      put($('[data-list]', host), state.zones.map((z, i) => html`<div class="grid grid-cols-[44px_1fr] ${o.numbered ? 'sm:grid-cols-[44px_1.2fr_1fr_auto_auto]' : 'sm:grid-cols-[44px_1.2fr_1fr_auto]'} gap-3 items-center max-sm:pb-4 max-sm:border-b max-sm:border-white/10" data-row="${i}"><input type="color" class="w-[44px] h-[38px] rounded-lg bg-transparent border border-white/25 p-1 cursor-pointer" value="${z.color}" data-k="color" aria-label="Colour of ${z.zone}"/><input class="input input-sm" value="${z.zone}" data-k="zone" maxlength="60" aria-label="Zone name"/>
        ${tiers().length > 0 ? html`<select class="select input-sm col-start-2 sm:col-start-auto" data-k="tier_id" aria-label="Ticket for ${z.zone}"><option value="">No ticket linked</option>${tiers().map((t) => html`<option value="${t.id}" ${t.id === z.tier_id ? html`selected` : ''}>${t.name || 'Unnamed ticket'}</option>`)}</select>` : html`<span class="hidden sm:block"></span>`}
        <div class="col-start-2 sm:contents flex flex-wrap gap-3">${o.numbered && html`<button type="button" class="btn ${SEATS.has(z) ? 'btn-ghost !border-volt/60' : 'btn-ghost'} btn-sm" data-seating="${i}">${SEATS.has(z) ? `${fmtNum(SEATS.count(z))} seats` : 'Number the seats'}</button>`}<button type="button" class="btn btn-signal btn-sm w-max" data-del="${i}">Remove</button></div></div>`));
      drawZones();
    }
    // Refreshes the ticket menus in place, so a field in use never loses its focus.
    function names() {
      const menus = ENTRA.$$('[data-list] [data-k=tier_id]', host);
      if (state.zones.length && !menus.length !== !tiers().length) { draw(); return; }
      menus.forEach((m, i) => put(m, html`<option value="">No ticket linked</option>${tiers().map((t) => html`<option value="${t.id}" ${t.id === state.zones[i].tier_id ? html`selected` : ''}>${t.name || 'Unnamed ticket'}</option>`)}`));
    }
    const map = () => $('[data-map]', host);
    const pos = (e) => { const r = map().getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }; };
    const place = (i) => { const z = state.zones[i], el = $(`[data-zones] [data-i="${i}"]`, host); if (el) Object.assign(el.style, { left: z.x + '%', top: z.y + '%', width: z.w + '%', height: z.h + '%' }); };
    function add(z) { state.zones.push({ id: newId(), zone: `Zone ${state.zones.length + 1}`, color: COLORS[state.zones.length % COLORS.length], tier_id: '', ...z }); sel = state.zones.length - 1; clean(state.zones[sel]); draw(); changed(); }

    host.addEventListener('pointerdown', (e) => {
      const m = e.target.closest('[data-map]'); if (!m || e.button > 0) return;
      const el = e.target.closest('[data-i]'), corner = e.target.closest('[data-c]'), p = pos(e);
      if (el) { const i = Number(el.dataset.i); if (sel !== i) { sel = i; drawZones(); } drag = { i, corner: corner && corner.dataset.c, p, z: { ...state.zones[i] } }; }
      else { if (sel >= 0) { sel = -1; drawZones(); } drag = { fresh: p }; }
      e.preventDefault(); map().setPointerCapture(e.pointerId);
    });
    host.addEventListener('pointermove', (e) => {
      if (!drag) return; const p = pos(e);
      if (drag.fresh) {
        const f = drag.fresh; if (Math.abs(p.x - f.x) < 2 && Math.abs(p.y - f.y) < 2) return;
        add({ x: Math.min(f.x, p.x), y: Math.min(f.y, p.y), w: Math.abs(p.x - f.x), h: Math.abs(p.y - f.y) }); drag = { i: sel, corner: (p.y > f.y ? 's' : 'n') + (p.x > f.x ? 'e' : 'w'), p, z: { ...state.zones[sel] } };
        return;
      }
      const z = state.zones[drag.i], o0 = drag.z, dx = p.x - drag.p.x, dy = p.y - drag.p.y, c = drag.corner;
      if (!c) Object.assign(z, { x: o0.x + dx, y: o0.y + dy });
      else {
        const r = o0.x + o0.w, b = o0.y + o0.h;
        if (c[1] === 'e') z.w = Math.min(100 - o0.x, o0.w + dx); else { z.x = Math.max(0, Math.min(r - 4, o0.x + dx)); z.w = r - z.x; }
        if (c[0] === 's') z.h = Math.min(100 - o0.y, o0.h + dy); else { z.y = Math.max(0, Math.min(b - 4, o0.y + dy)); z.h = b - z.y; }
      }
      clean(z); place(drag.i);
    });
    const drop = () => { if (!drag) return; const moved = !drag.fresh; drag = null; if (moved) changed(); };
    host.addEventListener('pointerup', drop); host.addEventListener('pointercancel', drop);
    host.addEventListener('focusin', (e) => { const el = e.target.closest('[data-i]'); if (el && !drag && sel !== Number(el.dataset.i)) { sel = Number(el.dataset.i); drawZones(); $(`[data-zones] [data-i="${sel}"]`, host).focus(); } });
    host.addEventListener('keydown', (e) => {
      const el = e.target.closest('[data-i]'); if (!el) return;
      const i = Number(el.dataset.i), z = state.zones[i], d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (d) { e.preventDefault(); if (e.shiftKey) { z.w += d[0]; z.h += d[1]; } else { z.x += d[0]; z.y += d[1]; } clean(z); place(i); changed(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); state.zones.splice(i, 1); sel = -1; draw(); changed(); }
    });
    host.addEventListener('input', (e) => { const k = e.target.dataset.k, r = e.target.closest('[data-row]'); if (!k || !r) return; const i = Number(r.dataset.row); state.zones[i][k] = e.target.value; const el = $(`[data-map] [data-i="${i}"]`, host); if (el) { if (k === 'color') el.style.setProperty('--z', e.target.value); if (k === 'zone') $('b', el).textContent = e.target.value; } changed(); });
    host.addEventListener('change', async (e) => {
      if (e.target.matches('[data-file]') && e.target.files[0]) {
        const f = e.target.files[0], lab = e.target.closest('label'); lab.classList.add('opacity-50'); toast('Uploading your map.');
        try { state.url = await ENTRA.uploadImage(f, 1800); draw(); changed(); } catch (x) { toast(x.message, 'signal'); lab.classList.remove('opacity-50'); }
      }
      if (e.target.id === 'sm-ready' && e.target.value) {
        const next = READY[e.target.value];
        if (state.zones.length && !(await ENTRA.ask({ title: 'Replace your zones?', text: 'The layout replaces the zones you have now.', action: 'Replace zones' }))) { e.target.value = ''; return; }
        state.zones.splice(0, state.zones.length, ...next.map((z) => ({ ...z, id: newId(), tier_id: '' }))); sel = -1; draw(); changed();
      }
    });
    on(host, 'click', '[data-add]', () => { const n = placed().length; add({ x: 12 + (n % 4) * 20, y: 24 + (Math.floor(n / 4) % 3) * 22, w: 17, h: 16 }); });
    on(host, 'click', '[data-del]', (b) => { state.zones.splice(Number(b.dataset.del), 1); sel = -1; draw(); changed(); });
    on(host, 'click', '[data-seating]', (b) => { const z = state.zones[b.dataset.seating]; SEATS.design({ zone: z, sold: o.sold ? o.sold(z) : [], onSave: (seats) => { if (seats) z.seats = seats; else delete z.seats; draw(); changed(); } }); });
    on(host, 'click', '[data-nopic]', () => { state.url = ''; draw(); changed(); });
    draw();
    return { draw, names };
  };
})();
