/* ============================================================
   ENTRA: assets/pollen.js
   Interactive stadium seating network for PC and mobile.
   Seats curve around a stage, fill with light like a sold-out
   arena, part and ignite like pollen/lightning as you move a
   mouse or finger through them, and ripple on click/tap.
   ============================================================ */
(function () {
  'use strict';
  ENTRA.pollen = function (canvas, area) {
    const ctx = canvas.getContext('2d');
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0, H = 0, seats = [], fibres = [], dust = [], ripples = [];
    let raf = 0, seen = true, born = 0, last = 0, nextLight = 0;
    const ptr = { x: -9999, y: -9999, vx: 0, vy: 0, on: 0 };

    function build() {
      const box = canvas.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 2);
      if (!box.width || (box.width === W && Math.abs(box.height - H) < 90 && seats.length)) return;
      W = box.width;
      H = box.height;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const small = W < 760;
      const gap = small ? 32 : 38;
      const cx = small ? W * 0.5 : W * 0.72;
      const cy = small ? H * 0.85 : H * 1.03;
      const far = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)) * 1.15 + gap;
      const span = small ? Math.PI * 2 : Math.PI; // full ring on mobile so no gap below cy

      seats = [];
      fibres = [];
      dust = [];
      let before = [];

      for (let r = gap * 2.6, row = 0; r < far; r += gap, row++) {
        const n = Math.max(6, Math.round((span * r) / gap));
        const now = [];
        let prev = null;
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const a = Math.PI + span * t;
          const aisle = Math.abs(((t * 7 + 0.5) % 1) - 0.5) * (span * r) / 7 < gap * 0.5;
          const hx = cx + Math.cos(a) * r;
          const hy = cy + Math.sin(a) * r;
          if (aisle || hx < -gap || hx > W + gap || hy < -gap || hy > H + gap) {
            prev = null;
            continue;
          }
          const s = {
            hx: hx + (Math.random() - 0.5) * 4.5,
            hy: hy + (Math.random() - 0.5) * 4.5,
            x: 0, y: 0, vx: 0, vy: 0,
            r: (small ? 2.1 : 2.0) + Math.random() * 1.4,
            p: Math.random() * 6.28,
            d: r / far,
            lit: 0, to: 0, near: 0, glow: 0
          };
          const out = Math.random() * 6.28;
          const away = 90 + Math.random() * Math.max(W, H) * 0.48;
          s.x = still ? s.hx : s.hx + Math.cos(out) * away;
          s.y = still ? s.hy : s.hy + Math.sin(out) * away - 60;

          if (prev) {
            fibres.push([prev, s, Math.random() - 0.5]);
            prev.next = s;
          }
          let best = null, bd = gap * 1.45;
          for (const b of before) {
            const d = Math.hypot(b.hx - s.hx, b.hy - s.hy);
            if (d < bd) { bd = d; best = b; }
          }
          if (best) fibres.push([best, s, Math.random() - 0.5]);
          seats.push(s);
          now.push(s);
          prev = s;
        }
        before = now;
      }

      const dustCount = small ? 18 : 42;
      for (let i = 0; i < dustCount; i++) {
        dust.push({
          x: Math.random() * W,
          y: Math.random() * H,
          vx: 0, vy: 0,
          r: 0.9 + Math.random() * 1.6,
          p: Math.random() * 6.28
        });
      }

      if (still) {
        for (const s of seats) s.lit = s.to = Math.random() < 0.5 ? 1 : 0;
      }
      born = performance.now();
    }

    // Wind from the pointer: pushes outwards and drags along its path.
    function blow(o, reach, push, drag) {
      const dx = o.x - ptr.x;
      const dy = o.y - ptr.y;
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
      const dt = Math.min(2.2, (now - last) / 16.7 || 1);
      last = now;
      const age = (now - born) / 1000;
      const pull = 0.002 + 0.014 * Math.min(1, Math.max(0, (age - 0.1) / 1.5));
      const damp = Math.pow(age < 2 ? 0.915 : 0.9, dt);
      const reach = W < 760 ? 120 : 185;

      // Ambient "seats selling" fill animation
      if (age > 0.9 && now > nextLight && seats.length) {
        nextLight = now + 55 + Math.random() * 120;
        if (seats.reduce((n, x) => n + x.to, 0) < seats.length * 0.62) {
          let s = seats[(Math.random() * seats.length) | 0];
          for (let k = 1 + ((Math.random() * 4) | 0); k && s; k--) {
            s.to = 1;
            s = s.next;
          }
        }
      }

      // Advance click/tap stadium ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 9.5 * dt;
        rp.a *= Math.pow(0.955, dt);
        if (rp.a < 0.02 || rp.r > Math.max(W, H) * 0.9) ripples.splice(i, 1);
      }

      ptr.vx *= 0.86;
      ptr.vy *= 0.86;
      ptr.on += ((ptr.x > -999 ? 1 : 0) - ptr.on) * 0.14 * dt;

      for (const s of seats) {
        const sway = Math.sin(now * 0.0007 + s.p) * 2.4;
        const tx = s.hx + sway;
        const ty = s.hy + Math.cos(now * 0.0006 + s.p * 1.7) * 2.4;
        s.vx += (tx - s.x) * pull * dt;
        s.vy += (ty - s.y) * pull * dt;

        const n = blow(s, reach, 2.7, 0.14);
        s.near += (n - s.near) * 0.18 * dt;

        // Check ripple lighting
        let ripBoost = 0;
        for (const rp of ripples) {
          const dist = Math.hypot(s.x - rp.x, s.y - rp.y);
          const band = Math.abs(dist - rp.r);
          if (band < 38) {
            ripBoost = Math.max(ripBoost, (1 - band / 38) * rp.a);
          }
        }

        s.glow = Math.max(
          s.glow * Math.pow(0.968, dt),
          n > 0.22 ? Math.min(1, (n - 0.22) * 2.8) : 0,
          ripBoost
        );
        s.vx *= damp;
        s.vy *= damp;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.lit += (s.to - s.lit) * 0.055 * dt;
      }

      for (const g of dust) {
        g.vx += Math.sin(now * 0.0003 + g.p) * 0.007 * dt;
        g.vy -= 0.004 * dt;
        blow(g, reach * 1.25, 1.2, 0.18);
        g.vx *= 0.975;
        g.vy *= 0.975;
        g.x += g.vx * dt;
        g.y += g.vy * dt;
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

      // Soft concert spotlight following the cursor / finger
      if (ptr.on > 0.02 && ptr.x > -999) {
        const sr = small ? 180 : 280;
        const grad = ctx.createRadialGradient(ptr.x, ptr.y, 0, ptr.x, ptr.y, sr);
        grad.addColorStop(0, `rgba(232, 255, 90, ${0.14 * ptr.on})`);
        grad.addColorStop(0.45, `rgba(139, 92, 246, ${0.14 * ptr.on})`);
        grad.addColorStop(1, 'transparent');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);
      }

      // Click/tap shockwave rings
      for (const rp of ripples) {
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(232, 255, 90, ${rp.a * 0.35})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // Fibres connecting seats
      ctx.lineWidth = 1;
      ctx.lineCap = 'round';
      const hot = [];
      ctx.strokeStyle = 'rgba(185, 178, 240, 0.24)';
      ctx.beginPath();
      for (const f of fibres) {
        const [a, b, c] = f;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const bend = c * 9 + (a.vx + b.vx) * 1.7;
        if (a.near + b.near + a.glow + b.glow > 0.32) {
          hot.push([a, b, mx, my, bend]);
          continue;
        }
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx - (b.y - a.y) * 0.02 * bend, my + (b.x - a.x) * 0.02 * bend, b.x, b.y);
      }
      ctx.stroke();

      // Energised fibres near cursor/ripple
      for (const [a, b, mx, my, bend] of hot) {
        const energy = Math.min(1, (a.near + b.near + a.glow + b.glow) * 0.45);
        ctx.strokeStyle = energy > 0.45
          ? `rgba(232, 255, 90, ${0.25 + energy * 0.45})`
          : `rgba(222, 218, 255, ${0.22 + energy * 0.38})`;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx - (b.y - a.y) * 0.03 * bend, my + (b.x - a.x) * 0.03 * bend, b.x, b.y);
        ctx.stroke();
      }

      // Floating volt dust
      for (const g of dust) {
        ctx.fillStyle = 'rgba(232, 255, 90, 0.58)';
        ctx.beginPath();
        ctx.arc(g.x, g.y, g.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw seats with glowing halos
      for (const s of seats) {
        const l = Math.min(1, Math.max(s.lit, s.glow));
        const open = Math.max(0, s.near);

        // Burr rays when close to cursor
        if (open > 0.12) {
          ctx.strokeStyle = l > 0.45
            ? `rgba(232, 255, 90, ${open * 0.92})`
            : `rgba(222, 218, 255, ${open * 0.85})`;
          ctx.beginPath();
          const rays = small ? 6 : 9;
          for (let k = 0; k < rays; k++) {
            const a = s.p + k * (Math.PI * 2 / rays);
            const len = s.r + 3 + open * 8;
            ctx.moveTo(s.x + Math.cos(a) * s.r, s.y + Math.sin(a) * s.r);
            ctx.lineTo(s.x + Math.cos(a + s.vx * 0.03) * len, s.y + Math.sin(a + s.vy * 0.03) * len);
          }
          ctx.stroke();
        }

        // Soft halo on bright seats
        if (l > 0.55) {
          ctx.fillStyle = `rgba(232, 255, 90, ${(l - 0.55) * 0.28})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r + l * 4.5, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = `rgb(${(150 + l * 82) | 0},${(141 + l * 114) | 0},${(214 - l * 124) | 0})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r + l * 1.2 + open * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const go = () => {
      if (!raf && seen && !document.hidden && !still) raf = requestAnimationFrame(frame);
    };

    const move = (x, y) => {
      const b = canvas.getBoundingClientRect();
      const nx = x - b.left;
      const ny = y - b.top;
      if (ptr.x > -999) {
        ptr.vx += (nx - ptr.x) * 0.4;
        ptr.vy += (ny - ptr.y) * 0.4;
      }
      ptr.x = nx;
      ptr.y = ny;
    };
    const leave = () => { ptr.x = ptr.y = -9999; };

    area.addEventListener('pointermove', (e) => move(e.clientX, e.clientY), { passive: true });
    area.addEventListener('pointerleave', leave, { passive: true });
    area.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) move(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    area.addEventListener('touchend', leave, { passive: true });
    area.addEventListener('pointerdown', (e) => {
      move(e.clientX, e.clientY);
      ripples.push({ x: ptr.x, y: ptr.y, r: 10, a: 1 });
      let best = null, d = 60;
      for (const s of seats) {
        const q = Math.hypot(s.x - ptr.x, s.y - ptr.y);
        if (q < d) { d = q; best = s; }
      }
      if (best) best.to = best.to ? 0 : 1;
    }, { passive: true });

    new IntersectionObserver((e) => { seen = e[0].isIntersecting; last = performance.now(); go(); }).observe(canvas);
    document.addEventListener('visibilitychange', () => { last = performance.now(); go(); });
    new ResizeObserver(() => { build(); if (still) draw(); go(); }).observe(canvas);
    build();
    if (still) draw();
    go();
  };
})();

