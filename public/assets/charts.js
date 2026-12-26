/* ============================================================
   ENTRA: assets/charts.js
   Small charts for the dashboard. One colour, one axis, a pop-up
   on hover, arrow keys for keyboards, and a table for every chart.
   ============================================================ */
(function () {
  'use strict';
  const { html, put, $ } = ENTRA;
  let tip;
  function showTip(x, y, value, label) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip'; }
    tip.textContent = ''; const b = document.createElement('b'); b.textContent = value; tip.append(b, label);
    document.body.append(tip); tip.hidden = false;
    const r = tip.getBoundingClientRect(); tip.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, x - r.width / 2)) + 'px'; tip.style.top = Math.max(8, y - r.height - 12) + 'px';
  }
  const hideTip = () => { if (tip) tip.hidden = true; };
  addEventListener('scroll', hideTip, { passive: true });

  // Counts of tickets or orders never get a line at two and a half.
  const niceWhole = (max) => { const p = 10 ** Math.floor(Math.log10(max || 1)); return [2, 4, 6, 10].map((m) => m * p).find((v) => v >= max) || 20 * p; };
  const nice = (max) => { const p = 10 ** Math.floor(Math.log10(max || 1)); return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= max) || 10 * p; };
  const asTable = (head, rows) => html`<details class="mt-3"><summary class="link small w-max">View as a table</summary><div class="scroll-x mt-3 max-h-[320px] overflow-y-auto"><table class="tbl"><thead><tr>${head.map((h, i) => html`<th class="${i ? 'r' : ''}">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c, i) => html`<td class="${i ? 'r' : ''}">${c}</td>`)}</tr>`)}</tbody></table></div></details>`;

  // data: [{ label, long, value }].  o: { format, axis, head, height, empty }
  ENTRA.columns = function (host, data, o) {
    const fmt = o.format, axis = o.axis || fmt, H = o.height || 230, top = 10, bottom = 26;
    if (!data.length || data.every((d) => !d.value)) { put(host, html`<p class="muted m-0 py-10">${o.empty || 'Nothing to show for these dates yet.'}</p>`); return; }
    put(host, html`<div class="chart" tabindex="0" role="img" aria-label="${o.head[1]} by ${o.head[0].toLowerCase()}. Highest: ${fmt(Math.max(...data.map((d) => d.value)))}. Use the arrow keys to read each value."></div>${asTable(o.head, data.map((d) => [d.long || d.label, fmt(d.value)]))}`);
    const box = $('.chart', host); let at = -1, geo = [], width = 0;
    function draw() {
      const W = box.clientWidth; if (!W || W === width) return; width = W;
      const max = Math.max(...data.map((d) => d.value)), cap = axis === ENTRA.fmtNum ? niceWhole(max) : nice(max), ticks = [0, cap / 2, cap], left = Math.max(...ticks.map((t) => axis(t).length)) * 6.6 + 12, band = (W - left) / data.length, bw = Math.min(24, Math.max(2, band - (band > 7 ? 3 : 1)));
      const y = (v) => top + (H - top - bottom) * (1 - v / cap), every = Math.ceil(data.length / Math.max(2, Math.floor((W - left) / 74)));
      geo = data.map((d, i) => ({ x: left + band * i + band / 2, y: y(d.value) }));
      const bars = data.map((d, i) => { const h = H - bottom - geo[i].y, x = geo[i].x - bw / 2, r = Math.min(4, bw / 2, h); return `<g data-i="${i}">${d.value ? `<path class="mark" d="M${x} ${H - bottom}V${geo[i].y + r}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${H - bottom}z"/>` : ''}<rect class="hit" x="${left + band * i}" y="0" width="${band}" height="${H - bottom}"/></g>`; }).join('');
      box.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}">${ticks.map((t) => `<line class="axis" x1="${left}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${left - 9}" y="${y(t) + 4}" text-anchor="end">${ENTRA.esc(axis(t))}</text>`).join('')}${bars}${data.map((d, i) => (i % every === 0 && geo[i].x < W - 18 ? `<text x="${geo[i].x}" y="${H - 6}" text-anchor="middle">${ENTRA.esc(d.label)}</text>` : '')).join('')}</svg>`;
    }
    const point = (i) => { at = i; const r = box.getBoundingClientRect(); ENTRA.$$('g', box).forEach((g, k) => { const m = $('.mark', g); if (m) m.style.fill = k === i ? 'var(--volt)' : ''; }); if (i < 0) hideTip(); else showTip(r.left + geo[i].x, r.top + geo[i].y, fmt(data[i].value), data[i].long || data[i].label); };
    box.addEventListener('pointermove', (e) => { const g = e.target.closest('g'); if (g) { if (Number(g.dataset.i) !== at || tip.hidden) point(Number(g.dataset.i)); } });
    box.addEventListener('pointerleave', () => point(-1)); box.addEventListener('blur', () => point(-1));
    box.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); point(Math.max(0, Math.min(data.length - 1, at + d))); } });
    new ResizeObserver(draw).observe(box); draw();
  };

  // rows: [{ label, value, note }]
  ENTRA.hbars = function (rows, o) {
    if (!rows.length || rows.every((r) => !r.value)) return html`<p class="muted m-0 py-6">${(o && o.empty) || 'Nothing to show for these dates yet.'}</p>`;
    const max = Math.max(...rows.map((r) => r.value));
    return html`<div class="hbar">${rows.map((r) => html`<div class="row"><div class="flex justify-between gap-4 text-[15px]"><span class="truncate" title="${r.label}">${r.label}</span><span class="num whitespace-nowrap">${o.format(r.value)}${r.note && html` <span class="muted small">${r.note}</span>`}</span></div><div class="track"><i style="width:${(r.value / max) * 100}%"></i></div></div>`)}</div>`;
  };
  ENTRA.tile = (label, value, note) => html`<div class="card p-5"><div class="muted small">${label}</div><div class="text-[21px] sm:text-[28px] font-semibold leading-tight mt-1 text-white whitespace-nowrap" style="letter-spacing:-.02em">${value}</div>${note && html`<div class="muted tiny mt-1">${note}</div>`}</div>`;
})();
