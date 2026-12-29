/* ============================================================
   ENTRA: assets/pollen.js
   Lightweight stadium seating network for PC and mobile.
   - Caps seat/fibre counts and DPR for smooth rendering.
   - Batches seat/fibre/dust draws to reduce GPU/CPU load.
   - Throttles to ~30fps and pauses offscreen/hidden.
   ============================================================ */
(function () {
  'use strict';
  ENTRA.pollen = function (canvas, area) {
    const ctx = canvas.getContext('2d');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, seats = [], fibres = [], dust = [], ripples = [];
    let raf = 0, seen = true, born = 0, last = 0, lastDraw = 0, nextLight = 0, litCount = 0;
    let spot = null, spotR = 230;
    const ptr = { x: -9999, y: -9999, vx: 0, vy: 0, on: 0 };
    const BIN_COLORS = ['rgb(154,146,206)', 'rgb(178,176,190)', 'rgb(204,214,138)', 'rgb(228,248,98)'];

    function build() {
      const box = canvas.getBoundingClientRect();
      const small = box.width < 760;
      const dpr = Math.min(devicePixelRatio || 1, 1.25);
      if (!box.width || (box.width === W && Math.abs(box.height - H) < 90 && seats.length)) return;
      W = box.width;
      H = box.height;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const gap = small ? 40 : 48;
      const MAX_SEATS = small ? 150 : 360;
      const MAX_FIBRES = small ? 200 : 520;
      const cx = small ? W * 0.5 : W * 0.72;
      const cy = small ? H * 0.85 : H * 1.03;
      const far = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) * 1.12 + gap;
      const span = small ? Math.PI * 2 : Math.PI;

      seats = []; fibres = []; dust = []; litCount = 0;
      let before = [];

      for (let r = gap * 2.6; r < far && seats.length < MAX_SEATS; r += gap) {
        const n = Math.max(6, Math.round((span * r) / gap));
        const now = [];
        let prev = null;
        for (let i = 0; i <= n && seats.length < MAX_SEATS; i++) {
          const t = i / n;
          const a = Math.PI + span * t;
          const aisle = Math.abs(((t * 7 + 0.5) % 1) - 0.5) * (span * r) / 7 < gap * 0.5;
          const hx = cx + Math.cos(a) * r;
          const hy = cy + Math.sin(a) * r;
          if (aisle || hx < -gap || hx > W + gap || hy < -gap || hy > H + gap) { prev = null; continue; }
          const s = {
            hx: hx + (Math.random() - 0.5) * 4.5,
            hy: hy + (Math.random() - 0.5) * 4.5,
            x: 0, y: 0, vx: 0, vy: 0,
            r: (small ? 2.0 : 1.9) + Math.random() * 1.2,
            p: Math.random() * 6.28,
            lit: 0, to: 0, near: 0, glow: 0
          };
          const out = Math.random() * 6.28;
          const away = 90 + Math.random() * Math.max(W, H) * 0.45;
          s.x = still ? s.hx : s.hx + Math.cos(out) * away;
          s.y = still ? s.hy : s.hy + Math.sin(out) * away - 60;

          if (prev) {
            prev.next = s;
            if (fibres.length < MAX_FIBRES) fibres.push([prev, s, Math.random() - 0.5]);
          }
          let best = null, bd = gap * 1.45;
          for (const b of before) {
            const d = Math.hypot(b.hx - s.hx, b.hy - s.hy);
            if (d < bd) { bd = d; best = b; }
          }
          if (best && fibres.length < MAX_FIBRES) fibres.push([best, s, Math.random() - 0.5]);
          seats.push(s); now.push(s); prev = s;
        }
        before = now;
      }

      const dustCount = small ? 12 : 22;
      for (let i = 0; i < dustCount; i++) {
        dust.push({ x: Math.random() * W, y: Math.random() * H, vx: 0, vy: 0, r: 0.8 + Math.random() * 1.2, p: Math.random() * 6.28 });
      }
      if (still) {
        for (const s of seats) { s.lit = s.to = Math.random() < 0.55 ? 1 : 0; if (s.to) litCount++; }
      }

      spotR = small ? 150 : 230;
      spot = ctx.createRadialGradient(0, 0, 0, 0, 0, spotR);
      spot.addColorStop(0, 'rgba(232,255,90,0.13)');
      spot.addColorStop(0.45, 'rgba(139,92,246,0.12)');
      spot.addColorStop(1, 'rgba(0,0,0,0)');
      born = performance.now();
    }

    function blow(o, reach, push, drag) {
      const dx = o.x - ptr.x, dy = o.y - ptr.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > reach * reach || !ptr.on) return 0;
      const d = Math.sqrt(d2) || 1;
      const f = (1 - d / reach) ** 2 * ptr.on;
      o.vx += (dx / d) * f * push + ptr.vx * f * drag;
      o.vy += (dy / d) * f * push + ptr.vy * f * drag;
      return 1 - d / reach;
    }

    function frame(now) {
      raf = 0;
      if (now - lastDraw < 32) { raf = requestAnimationFrame(frame); return; }
      const dt = Math.min(2.4, (now - last) / 16.7 || 1);
      last = now; lastDraw = now;
      const age = (now - born) / 1000;
      const pull = 0.002 + 0.014 * Math.min(1, Math.max(0, (age - 0.1) / 1.5));
      const damp = Math.pow(age < 2 ? 0.915 : 0.9, dt);
      const reach = W < 760 ? 115 : 175;

      if (age > 0.9 && now > nextLight && seats.length) {
        nextLight = now + 90 + Math.random() * 160;
        if (litCount < seats.length * 0.62) {
          let s = seats[(Math.random() * seats.length) | 0];
          for (let k = 1 + ((Math.random() * 3) | 0); k && s; k--) {
            if (!s.to) litCount++;
            s.to = 1;
            s = s.next;
          }
        }
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 9.5 * dt;
        rp.a *= Math.pow(0.955, dt);
        if (rp.a < 0.02 || rp.r > Math.max(W, H) * 0.9) ripples.splice(i, 1);
      }

      ptr.vx *= 0.86; ptr.vy *= 0.86;
      ptr.on += ((ptr.x > -999 ? 1 : 0) - ptr.on) * 0.14 * dt;

      for (const s of seats) {
        const sway = Math.sin(now * 0.0007 + s.p) * 2.2;
        const tx = s.hx + sway;
        const ty = s.hy + Math.cos(now * 0.0006 + s.p * 1.7) * 2.2;
        s.vx += (tx - s.x) * pull * dt;
        s.vy += (ty - s.y) * pull * dt;
        const n = blow(s, reach, 2.6, 0.14);
        s.near += (n - s.near) * 0.18 * dt;

        let ripBoost = 0;
        for (const rp of ripples) {
          const dist = Math.hypot(s.x - rp.x, s.y - rp.y);
          const band = Math.abs(dist - rp.r);
          if (band < 36) ripBoost = Math.max(ripBoost, (1 - band / 36) * rp.a);
        }
        s.glow = Math.max(s.glow * Math.pow(0.968, dt), n > 0.22 ? Math.min(1, (n - 0.22) * 2.8) : 0, ripBoost);
        s.vx *= damp; s.vy *= damp;
        s.x += s.vx * dt; s.y += s.vy * dt;
        s.lit += (s.to - s.lit) * 0.055 * dt;
      }

      for (const g of dust) {
        g.vx += Math.sin(now * 0.0003 + g.p) * 0.007 * dt;
        g.vy -= 0.004 * dt;
        blow(g, reach * 1.25, 1.2, 0.18);
        g.vx *= 0.975; g.vy *= 0.975;
        g.x += g.vx * dt; g.y += g.vy * dt;
        if (g.x < -20) g.x = W + 10;
        if (g.x > W + 20) g.x = -10;
        if (g.y < -20) g.y = H + 10;
        if (g.y > H + 20) g.y = -10;
      }

      draw();
      go();
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      const small = W < 760;

      if (ptr.on > 0.02 && ptr.x > -999 && spot) {
        ctx.save();
        ctx.translate(ptr.x, ptr.y);
        ctx.globalAlpha = Math.min(1, ptr.on);
        ctx.fillStyle = spot;
        ctx.fillRect(-spotR, -spotR, spotR * 2, spotR * 2);
        ctx.restore();
      }

      for (const rp of ripples) {
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(232,255,90,${rp.a * 0.35})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Cold fibres batched
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      const hot = [];
      ctx.strokeStyle = 'rgba(185,178,240,0.22)';
      ctx.beginPath();
      for (const f of fibres) {
        const a = f[0], b = f[1], c = f[2];
        if (a.near + b.near + a.glow + b.glow > 0.32) { hot.push(f); continue; }
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const bend = c * 9 + (a.vx + b.vx) * 1.7;
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx - (b.y - a.y) * 0.02 * bend, my + (b.x - a.x) * 0.02 * bend, b.x, b.y);
      }
      ctx.stroke();

      for (const f of hot) {
        const a = f[0], b = f[1], c = f[2];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const bend = c * 9 + (a.vx + b.vx) * 1.7;
        const energy = Math.min(1, (a.near + b.near + a.glow + b.glow) * 0.45);
        ctx.strokeStyle = energy > 0.45 ? `rgba(232,255,90,${0.25 + energy * 0.45})` : `rgba(222,218,255,${0.22 + energy * 0.38})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx - (b.y - a.y) * 0.03 * bend, my + (b.x - a.x) * 0.03 * bend, b.x, b.y);
        ctx.stroke();
      }

      // Dust batched
      ctx.fillStyle = 'rgba(232,255,90,0.55)';
      ctx.beginPath();
      for (const g of dust) {
        ctx.moveTo(g.x + g.r, g.y);
        ctx.arc(g.x, g.y, g.r, 0, Math.PI * 2);
      }
      ctx.fill();

      // Seats batched into 4 brightness bins
      const bins = [[], [], [], []];
      const hotSeats = [];
      for (const s of seats) {
        const l = Math.min(1, Math.max(s.lit, s.glow));
        const open = Math.max(0, s.near);
        const rad = s.r + l * 1.1 + open * 1.5;
        const idx = l < 0.25 ? 0 : l < 0.55 ? 1 : l < 0.8 ? 2 : 3;
        bins[idx].push([s.x, s.y, rad]);
        if (open > 0.12 || s.glow > 0.08) hotSeats.push([s, l, open]);
      }
      for (let i = 0; i < 4; i++) {
        if (!bins[i].length) continue;
        ctx.fillStyle = BIN_COLORS[i];
        ctx.beginPath();
        for (const [x, y, r] of bins[i]) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }

      // Rays + halo only for seats near pointer/ripple
      for (const [s, l, open] of hotSeats) {
        if (open > 0.12) {
          ctx.strokeStyle = l > 0.45 ? `rgba(232,255,90,${open * 0.92})` : `rgba(222,218,255,${open * 0.85})`;
          ctx.beginPath();
          const rays = small ? 6 : 8;
          for (let k = 0; k < rays; k++) {
            const a = s.p + k * (Math.PI * 2 / rays);
            const len = s.r + 3 + open * 7;
            ctx.moveTo(s.x + Math.cos(a) * s.r, s.y + Math.sin(a) * s.r);
            ctx.lineTo(s.x + Math.cos(a + s.vx * 0.03) * len, s.y + Math.sin(a + s.vy * 0.03) * len);
          }
          ctx.stroke();
        }
        if (l > 0.55) {
          ctx.fillStyle = `rgba(232,255,90,${(l - 0.55) * 0.28})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r + l * 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    const go = () => {
      if (!raf && seen && !document.hidden && !still) raf = requestAnimationFrame(frame);
    };
    const move = (x, y) => {
      const b = canvas.getBoundingClientRect();
      const nx = x - b.left, ny = y - b.top;
      if (ptr.x > -999) { ptr.vx += (nx - ptr.x) * 0.4; ptr.vy += (ny - ptr.y) * 0.4; }
      ptr.x = nx; ptr.y = ny;
    };
    const leave = () => { ptr.x = ptr.y = -9999; };

    area.addEventListener('pointermove', (e) => move(e.clientX, e.clientY), { passive: true });
    area.addEventListener('pointerleave', leave, { passive: true });
    area.addEventListener('touchmove', (e) => { if (e.touches && e.touches[0]) move(e.touches[0].clientX, e.touches[0].clientY); }, { passive: true });
    area.addEventListener('touchend', leave, { passive: true });
    area.addEventListener('pointerdown', (e) => {
      move(e.clientX, e.clientY);
      ripples.push({ x: ptr.x, y: ptr.y, r: 10, a: 1 });
      let best = null, d = 55;
      for (const s of seats) { const q = Math.hypot(s.x - ptr.x, s.y - ptr.y); if (q < d) { d = q; best = s; } }
      if (best) {
        if (best.to) { best.to = 0; litCount = Math.max(0, litCount - 1); }
        else { best.to = 1; litCount++; }
      }
    }, { passive: true });

    new IntersectionObserver((e) => { seen = e[0].isIntersecting; last = performance.now(); go(); }).observe(canvas);
    document.addEventListener('visibilitychange', () => { last = performance.now(); go(); });
    new ResizeObserver(() => { build(); if (still) draw(); go(); }).observe(canvas);
    build();
    if (still) draw();
    go();
  };
})();
