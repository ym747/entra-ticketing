/* ============================================================
   ENTRA: assets/pollen.js
   The moving network on the landing page. Every grain is a seat
   around a stage, joined to its neighbours by fine fibres. Grains
   float in and take their seats, then fill with light as if they
   were being sold. Move a mouse or finger through them and they
   part like pollen, light up behind you, then drift home.

   Stops when it is off screen or the tab is hidden. People who ask
   their device for less motion see it as a still picture.
   ============================================================ */
(function () {
  'use strict';
  ENTRA.pollen = function (canvas, area) {
    const ctx = canvas.getContext('2d');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, seats = [], fibres = [], dust = [], raf = 0, seen = true, born = 0, last = 0, nextLight = 0;
    const ptr = { x: -9999, y: -9999, vx: 0, vy: 0, on: 0 };

    function build() {
      const box = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
      if (!box.width || (box.width === W && Math.abs(box.height - H) < 90 && seats.length)) return;
      W = box.width; H = box.height; canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const small = W < 760, gap = small ? 31 : 38, cx = small ? W * .5 : W * .735, cy = small ? H * 1.02 : H * 1.03, far = Math.hypot(Math.max(cx, W - cx), cy) + gap;
      seats = []; fibres = []; dust = [];
      let before = [];
      for (let r = gap * 2.7, row = 0; r < far; r += gap, row++) {
        const n = Math.max(6, Math.round((Math.PI * r) / gap)), now = []; let prev = null;
        for (let i = 0; i <= n; i++) {
          const t = i / n, a = Math.PI + Math.PI * t, aisle = Math.abs(((t * 7 + .5) % 1) - .5) * (Math.PI * r) / 7 < gap * .52;
          const hx = cx + Math.cos(a) * r, hy = cy + Math.sin(a) * r;
          if (aisle || hx < -gap || hx > W + gap || hy < -gap || hy > H + gap) { prev = null; continue; }
          const s = { hx: hx + (Math.random() - .5) * 5, hy: hy + (Math.random() - .5) * 5, x: 0, y: 0, vx: 0, vy: 0, r: 1.9 + Math.random() * 1.5, p: Math.random() * 6.28, d: r / far, lit: 0, to: 0, near: 0, glow: 0 };
          const out = Math.random() * 6.28, away = 120 + Math.random() * Math.max(W, H) * .6;
          s.x = still ? s.hx : s.hx + Math.cos(out) * away; s.y = still ? s.hy : s.hy + Math.sin(out) * away - 80;
          if (prev) { fibres.push([prev, s, Math.random() - .5]); prev.next = s; }
          let best = null, bd = gap * 1.45; for (const b of before) { const d = Math.hypot(b.hx - s.hx, b.hy - s.hy); if (d < bd) { bd = d; best = b; } }
          if (best) fibres.push([best, s, Math.random() - .5]);
          seats.push(s); now.push(s); prev = s;
        }
        before = now;
      }
      for (let i = 0; i < (small ? 16 : 38); i++) dust.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: 0, r: .7 + Math.random() * 1.5, p: Math.random() * 6.28 });
      if (still) for (const s of seats) s.lit = s.to = Math.random() < .5 ? 1 : 0;
      born = performance.now();
    }

    // Wind from the pointer: pushes outwards, and drags along its path.
    function blow(o, reach, push, drag) {
      const dx = o.x - ptr.x, dy = o.y - ptr.y, d2 = dx * dx + dy * dy;
      if (d2 > reach * reach || !ptr.on) return 0;
      const d = Math.sqrt(d2) || 1, f = (1 - d / reach) ** 2 * ptr.on;
      o.vx += (dx / d) * f * push + ptr.vx * f * drag; o.vy += (dy / d) * f * push + ptr.vy * f * drag;
      return 1 - d / reach;
    }

    function frame(now) {
      raf = 0;
      const dt = Math.min(2.2, (now - last) / 16.7 || 1); last = now;
      const age = (now - born) / 1000, pull = .0016 + .0135 * Math.min(1, Math.max(0, (age - .15) / 1.7)), damp = Math.pow(age < 2 ? .915 : .9, dt), reach = W < 760 ? 105 : 165;
      if (age > 1.1 && now > nextLight && seats.length) {
        // People buy side by side, so light runs along a row, one to four seats at a time.
        nextLight = now + 60 + Math.random() * 130;
        if (seats.reduce((n, x) => n + x.to, 0) < seats.length * .6) { let s = seats[(Math.random() * seats.length) | 0]; for (let k = 1 + ((Math.random() * 4) | 0); k && s; k--) { s.to = 1; s = s.next; } }
      }
      ptr.vx *= .86; ptr.vy *= .86; ptr.on += ((ptr.x > -999 ? 1 : 0) - ptr.on) * .12 * dt;
      for (const s of seats) {
        const sway = Math.sin(now * .0007 + s.p) * 2.6, tx = s.hx + sway, ty = s.hy + Math.cos(now * .0006 + s.p * 1.7) * 2.6;
        s.vx += (tx - s.x) * pull * dt; s.vy += (ty - s.y) * pull * dt;
        const n = blow(s, reach, 2.5, .13); s.near += (n - s.near) * .16 * dt;
        // The seats you pass light up at once and dim slowly, so the pointer leaves a trail.
        s.glow = Math.max(s.glow * Math.pow(.972, dt), n > .3 ? Math.min(1, (n - .3) * 2.6) : 0);
        s.vx *= damp; s.vy *= damp; s.x += s.vx * dt; s.y += s.vy * dt; s.lit += (s.to - s.lit) * .05 * dt;
      }
      for (const g of dust) {
        g.vx += Math.sin(now * .0003 + g.p) * .006 * dt; g.vy -= .0035 * dt; blow(g, reach * 1.2, 1.1, .16);
        g.vx *= .975; g.vy *= .975; g.x += g.vx * dt; g.y += g.vy * dt;
        if (g.x < -20) g.x = W + 10; if (g.x > W + 20) g.x = -10; if (g.y < -20) g.y = H + 10; if (g.y > H + 20) g.y = -10;
      }
      draw();
      go();
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      ctx.lineWidth = 1; ctx.lineCap = 'round';
      const hot = [];
      ctx.strokeStyle = 'rgba(185,178,240,.2)'; ctx.beginPath();
      for (const f of fibres) {
        const [a, b, c] = f, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, bend = c * 9 + (a.vx + b.vx) * 1.7;
        if (a.near + b.near > .25) { hot.push([a, b, mx, my, bend]); continue; }
        ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx - (b.y - a.y) * .02 * bend, my + (b.x - a.x) * .02 * bend, b.x, b.y);
      }
      ctx.stroke();
      for (const [a, b, mx, my, bend] of hot) { ctx.strokeStyle = `rgba(222,218,255,${.2 + (a.near + b.near) * .32})`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx - (b.y - a.y) * .03 * bend, my + (b.x - a.x) * .03 * bend, b.x, b.y); ctx.stroke(); }
      for (const g of dust) { ctx.fillStyle = 'rgba(232,255,90,.5)'; ctx.beginPath(); ctx.arc(g.x, g.y, g.r, 0, 6.29); ctx.fill(); }
      for (const s of seats) {
        const l = Math.min(1, Math.max(s.lit, s.glow)), open = Math.max(0, s.near);
        // Close to the pointer a grain opens into a burr of tiny hairs.
        if (open > .12) {
          ctx.strokeStyle = l > .5 ? `rgba(232,255,90,${open * .9})` : `rgba(222,218,255,${open * .8})`; ctx.beginPath();
          for (let k = 0; k < 9; k++) { const a = s.p + k * .698, len = s.r + 3 + open * 8; ctx.moveTo(s.x + Math.cos(a) * s.r, s.y + Math.sin(a) * s.r); ctx.lineTo(s.x + Math.cos(a + s.vx * .03) * len, s.y + Math.sin(a + s.vy * .03) * len); }
          ctx.stroke();
        }
        ctx.fillStyle = `rgb(${(150 + l * 82) | 0},${(141 + l * 114) | 0},${(214 - l * 124) | 0})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r + l * 1.1 + open * 1.4, 0, 6.29); ctx.fill();
      }
    }
    const go = () => { if (!raf && seen && !document.hidden && !still) raf = requestAnimationFrame(frame); };

    const move = (x, y) => { const b = canvas.getBoundingClientRect(), nx = x - b.left, ny = y - b.top; if (ptr.x > -999) { ptr.vx += (nx - ptr.x) * .4; ptr.vy += (ny - ptr.y) * .4; } ptr.x = nx; ptr.y = ny; };
    const leave = () => { ptr.x = ptr.y = -9999; };
    area.addEventListener('pointermove', (e) => move(e.clientX, e.clientY));
    area.addEventListener('pointerleave', leave);
    area.addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
    area.addEventListener('touchend', leave, { passive: true });
    area.addEventListener('pointerdown', (e) => { move(e.clientX, e.clientY); let best = null, d = 60; for (const s of seats) { const q = Math.hypot(s.x - ptr.x, s.y - ptr.y); if (q < d) { d = q; best = s; } } if (best) best.to = best.to ? 0 : 1; });
    new IntersectionObserver((e) => { seen = e[0].isIntersecting; last = performance.now(); go(); }).observe(canvas);
    document.addEventListener('visibilitychange', () => { last = performance.now(); go(); });
    new ResizeObserver(() => { build(); if (still) draw(); go(); }).observe(canvas);
    build(); if (still) draw(); go();
  };
})();
