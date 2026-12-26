/* ============================================================
   ENTRA: assets/gate.js
   Lets the scanner work without a signal.

   While there is a connection, the phone keeps a list of every
   ticket for the chosen event. The list holds shortened
   fingerprints, not the QR or the code, so nobody can make a
   ticket from a lost phone. Without a connection, tickets are
   checked against that list. Each scan is written down first and
   sent when the signal is back, with the time it really happened.
   ============================================================ */
(function () {
  'use strict';
  const { api } = ENTRA;

  // ---------- a small box on the phone that survives a restart ----------
  let db;
  const open = () => db || (db = new Promise((ok, no) => {
    const r = indexedDB.open('entra-gate', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('lists'); r.result.createObjectStore('scans', { keyPath: 'id' }); r.result.createObjectStore('misc'); };
    r.onsuccess = () => ok(r.result); r.onerror = () => { db = null; no(r.error); };
  }));
  async function box(store, mode, fn) {
    const d = await open();
    return new Promise((ok, no) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); });
  }
  const keep = (store, key, v) => box(store, 'readwrite', (s) => (store === 'scans' ? s.put(v) : s.put(v, key))).catch((e) => { console.error('[entra] this phone could not save:', e); return null; });
  const read = (store, key) => box(store, 'readonly', (s) => s.get(key)).catch(() => null);
  const all = (store) => box(store, 'readonly', (s) => s.getAll()).catch(() => []);
  const drop = (store, key) => box(store, 'readwrite', (s) => s.delete(key)).catch(() => null);

  const hash = async (text, n) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, n);
  const clean = (code) => String(code).replace(/[\s-]/g, '');
  const within = (ms, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('slow'), { code: 'offline' })), ms))]);
  const lost = (e) => e.code === 'offline' || e.status === 0 || e.status >= 500;

  // One event's list. Rows: [id, qr, code, type, seat, state, used at]. State: 0 valid, 1 used, 2 refunded.
  ENTRA.gate = function (eventId, o) {
    const rows = new Map(), qr = new Map(), code = new Map();
    let at = null, saved = 0, stored = false, types = [], waiting = 0, busy = false, stopped = false, online = navigator.onLine;
    const say = () => { if (!stopped) o.onChange({ online, saved, count: numbers().total, waiting }); };
    const learn = (r) => { rows.set(r[0], r); qr.set(r[1], r[0]); code.set(r[2], r[0]); };

    async function load() {
      const l = await read('lists', eventId);
      if (l) { l.rows.forEach(learn); at = l.at; saved = l.saved; stored = true; }
      types = (await read('misc', 'types:' + eventId)) || [];
      // Scans made on this phone count, even if the list is older than they are.
      for (const s of (await all('scans')).filter((x) => x.event === eventId)) { const r = rows.get(s.ticket); if (r && r[5] === 0) { r[5] = 1; r[6] = Math.floor(new Date(s.at) / 1000); } if (!s.sent) waiting++; }
      say();
    }
    // The whole list the first time, and after that only what changed.
    async function refresh() {
      let after = '', first = null, n = 0;
      for (;;) {
        const d = await within(20000, api(`scanner?action=list&event_id=${eventId}${at ? '&since=' + encodeURIComponent(at) : ''}${after ? '&after=' + after : ''}`, { stay: true }));
        first = first || d.at; d.tickets.forEach(learn); n += d.tickets.length;
        if (!d.more) break;
        after = d.tickets[d.tickets.length - 1][0];
      }
      at = first; saved = Date.now(); online = true;
      if (n || !stored) { await keep('lists', eventId, { rows: [...rows.values()], at, saved }); stored = true; }
      for (const s of await all('scans')) if (s.sent && Date.now() - new Date(s.at) > 36e5) await drop('scans', s.id);
    }
    // Sends what is waiting, for this event and any other scanned on this phone.
    async function send() {
      for (;;) {
        const todo = (await all('scans')).filter((x) => !x.sent).sort((x, y) => (x.at < y.at ? -1 : 1));
        waiting = todo.filter((x) => x.event === eventId).length; say();
        if (!todo.length) return;
        const which = todo[0].event, batch = todo.filter((x) => x.event === which).slice(0, 100);
        const r = await within(20000, api('scanner?action=sync', { body: { event_id: which, scans: batch.map(({ id, code: c, at: t }) => ({ id, code: c, at: t })) }, stay: true }));
        const done = new Set(r.done);
        for (const x of batch) if (done.has(x.id)) await keep('scans', null, { ...x, sent: true });
        if (!done.size) return; // nothing was accepted, so do not ask again straight away
      }
    }
    async function round() {
      if (busy || stopped) return;
      busy = true;
      try { await send(); await refresh(); } catch (e) { if (lost(e)) online = false; else console.error('[entra] gate:', e.message); } finally { busy = false; say(); }
    }

    const find = async (c) => (c.length >= 32 ? qr.get(await hash(c.toLowerCase(), 16)) : code.get(await hash(`${eventId}:${c.toUpperCase()}`, 10)));
    const nameOf = (id) => (types.find((t) => t.id === id) || {}).name || 'Ticket';
    // Checked against the list on this phone. `fresh`: the ticket was unused when
    // this scan began, so if it is used now, that was most likely this very scan.
    async function local(c, tid, door, id, fresh) {
      const r = tid && rows.get(tid);
      if (!saved) return { result: 'NO_LIST', offline: true };
      if (!r) return { result: 'UNKNOWN', offline: true };
      const t = { tier: nameOf(r[3]), seat: r[4], used_at: r[6] ? new Date(r[6] * 1000).toISOString() : null };
      if (r[5] === 2) return { result: 'VOID', ticket: t, offline: true };
      if (r[5] === 1 && !fresh) return { result: 'DUPLICATE', ticket: t, offline: true };
      if (door && door.length && !door.includes(r[3])) return { result: 'WRONG_DOOR', ticket: t, offline: true };
      const now = new Date().toISOString();
      r[5] = 1; r[6] = Math.floor(Date.now() / 1000);
      // Written down before the green screen, so closing the app cannot lose it.
      await keep('scans', null, { id, event: eventId, ticket: tid, code: c, at: now, sent: false });
      waiting++; say();
      return { result: 'VALID', ticket: t, offline: true };
    }
    async function check(text, door) {
      const c = clean(text), tid = await find(c), had = tid && rows.get(tid), fresh = !!had && had[5] === 0;
      const id = crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
      if (navigator.onLine && (online || !saved)) {
        try {
          // The same id goes along if we have to decide here, so one person is never counted twice.
          const r = await within(saved ? 2800 : 15000, api('scanner?action=checkin', { body: { event_id: eventId, code: c, types: door, id }, stay: true }));
          online = true;
          if (r.result === 'VALID') { const row = tid && rows.get(tid); if (row) { row[5] = 1; row[6] = Math.floor(Date.now() / 1000); await keep('scans', null, { id, event: eventId, ticket: tid, code: c, at: new Date().toISOString(), sent: true }); } }
          return r;
        } catch (e) { if (!lost(e)) throw e; online = false; say(); }
      }
      return local(c, tid, door, id, fresh);
    }
    const back = () => { online = true; round(); }, gone = () => { online = false; say(); };
    addEventListener('online', back); addEventListener('offline', gone);
    const beat = setInterval(() => { if (navigator.onLine) round(); }, 20000);
    const ready = load().then(() => { if (navigator.onLine) round(); });
    function numbers() { let total = 0, inside = 0; for (const r of rows.values()) if (r[5] !== 2) { total++; if (r[5] === 1) inside++; } return { total, inside }; }
    return { ready, check, round, numbers, types: () => types, setTypes(list) { if (JSON.stringify(list) !== JSON.stringify(types)) { types = list; keep('misc', 'types:' + eventId, list); } }, isOnline: () => online && navigator.onLine, stop() { stopped = true; clearInterval(beat); removeEventListener('online', back); removeEventListener('offline', gone); } };
  };

  // Who is signed in and their events, so the page opens without a signal too.
  ENTRA.gate.remember = (me) => keep('misc', 'me', { me, at: Date.now() });
  ENTRA.gate.recall = () => read('misc', 'me');
  ENTRA.gate.within = within;
  ENTRA.gate.lost = lost;
  // Lists are removed three days after their event. Scans that were never sent are kept.
  ENTRA.gate.tidy = async (events) => { const old = new Set(events.filter((e) => Date.now() - new Date(e.event_date) > 3 * 864e5).map((e) => e.id)); for (const id of old) await drop('lists', id); };
  ENTRA.gate.forget = async () => { for (const s of ['lists', 'misc']) await box(s, 'readwrite', (x) => x.clear()).catch(() => null); };
  ENTRA.gate.unsent = async () => (await all('scans')).filter((s) => !s.sent).length;

  // Keeps the page itself on the phone. It only ever touches /scanner.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) navigator.serviceWorker.register('/scanner-sw.js', { scope: '/scanner' }).catch((e) => console.error('[entra] offline page:', e.message));
})();
