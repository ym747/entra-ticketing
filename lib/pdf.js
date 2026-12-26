// ============================================================
// ENTRA: lib/pdf.js
// Tickets (one page each, QR + typed code), buyer receipts and
// organizer sales statements.
// ============================================================
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const QRCode = require('qrcode');
const { seatWords } = require('./seats');

const INK = rgb(0.027, 0.016, 0.059), GREY = rgb(0.42, 0.4, 0.5), LINE = rgb(0.87, 0.86, 0.9), VOLT = rgb(0.91, 1, 0.353), RED = rgb(1, 0.31, 0.37);
const rm = (c) => 'RM ' + (Number(c || 0) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (iso) => iso ? new Date(iso).toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : 'To be announced';
const day = (iso) => new Date(iso).toLocaleDateString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric' });
const receiptNo = (o) => 'ENT-' + String(o.receipt_no || 0).padStart(6, '0');

async function start() {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.CourierBold);
  const known = new Set(reg.getCharacterSet());
  // The built-in fonts cover Latin text only. Anything else is dropped here
  // so a Chinese or Tamil title can never stop a ticket from being made.
  const safe = (s) => {
    const raw = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return [...raw].filter((c) => known.has(c.codePointAt(0))).join('').trim() || (raw ? 'See event page' : '');
  };
  const wrap = (s, font, size, width, max) => {
    const lines = [''];
    for (const w of safe(s).split(' ')) {
      const next = lines[lines.length - 1] ? lines[lines.length - 1] + ' ' + w : w;
      if (font.widthOfTextAtSize(next, size) <= width) lines[lines.length - 1] = next; else lines.push(w);
    }
    const out = lines.filter(Boolean).slice(0, max);
    return out.map((l) => { while (font.widthOfTextAtSize(l, size) > width) l = l.slice(0, -1); return l; });
  };
  return { doc, reg, bold, mono, safe, wrap };
}

function logo(page, k, x, y, color) {
  page.drawRectangle({ x, y, width: 11, height: 11, color: RED });
  page.drawText('E N T R A', { x: x + 19, y: y + 0.5, size: 13, font: k.bold, color });
}

async function ticketsPdf({ order, event, tickets }) {
  const k = await start();
  const W = 420, H = 595, M = 32; // A5
  let n = 0;
  for (const t of tickets) {
    n++;
    const p = k.doc.addPage([W, H]);
    p.drawRectangle({ x: 0, y: H - 150, width: W, height: 150, color: INK });
    logo(p, k, M, H - 42, VOLT);
    p.drawText(`Ticket ${n} of ${tickets.length}`, { x: W - M - k.reg.widthOfTextAtSize(`Ticket ${n} of ${tickets.length}`, 10), y: H - 40, size: 10, font: k.reg, color: rgb(1, 1, 1) });
    let y = H - 82;
    for (const l of k.wrap(event.title, k.bold, 20, W - 2 * M, 2)) { p.drawText(l, { x: M, y, size: 20, font: k.bold, color: rgb(1, 1, 1) }); y -= 24; }
    p.drawText(k.wrap('by ' + (event.organizer || 'the organizer'), k.reg, 10, W - 2 * M, 1)[0], { x: M, y: H - 136, size: 10, font: k.reg, color: rgb(0.73, 0.7, 0.94) });

    const qr = await k.doc.embedPng(await QRCode.toBuffer(t.qr_hash, { errorCorrectionLevel: 'M', margin: 2, width: 600 }));
    p.drawImage(qr, { x: (W - 210) / 2, y: H - 372, width: 210, height: 210 });
    const code = t.code.slice(0, 5) + ' ' + t.code.slice(5);
    p.drawText(code, { x: (W - k.mono.widthOfTextAtSize(code, 22)) / 2, y: H - 396, size: 22, font: k.mono, color: INK });
    const hint = 'If the QR will not scan, staff can type this code';
    p.drawText(hint, { x: (W - k.reg.widthOfTextAtSize(hint, 8.5)) / 2, y: H - 411, size: 8.5, font: k.reg, color: GREY });

    p.drawLine({ start: { x: M, y: H - 426 }, end: { x: W - M, y: H - 426 }, thickness: 1, color: LINE, dashArray: [4, 4] });
    const field = (label, value, x, yy, w) => {
      p.drawText(label.toUpperCase(), { x, y: yy, size: 7.5, font: k.bold, color: GREY });
      k.wrap(value, k.bold, 11, w, 2).forEach((l, i) => p.drawText(l, { x, y: yy - 14 - i * 13, size: 11, font: k.bold, color: INK }));
    };
    const half = (W - 2 * M - 16) / 2;
    const type = t.sku_id && t.sku_id !== t.tier_id ? `${t.tier_name} (${t.sku_name})` : t.tier_name || 'Admission';
    field('Ticket', type, M, H - 446, half);
    field(t.seat_label ? 'Seat' : 'Admits', t.seat_label || 'One person, one entry', M + half + 16, H - 446, half);
    field('Date', when(event.event_date), M, H - 494, half);
    field('Venue', [event.venue, event.city].filter(Boolean).join(', ') || 'To be announced', M + half + 16, H - 494, half);
    p.drawText(k.wrap(`${order.kind === 'free' ? `Free ticket for ${order.guest_name || 'a guest'}` : `Order ${receiptNo(order)}`}  |  ${order.buyer_email}  |  Do not share this page. The first scan is the only entry.`, k.reg, 7.5, W - 2 * M, 1)[0], { x: M, y: 24, size: 7.5, font: k.reg, color: GREY });
  }
  return k.doc.save();
}

// Rows of [label, value, bold?] down an A4 page, shared by receipt and statement.
function sheet(k, title, sub) {
  const W = 595, H = 842, M = 56;
  let p = k.doc.addPage([W, H]), y = H - 64;
  logo(p, k, M, y, INK);
  p.drawText(title, { x: W - M - k.bold.widthOfTextAtSize(title, 18), y: y - 2, size: 18, font: k.bold, color: INK });
  y -= 22;
  if (sub) p.drawText(k.safe(sub), { x: W - M - k.reg.widthOfTextAtSize(k.safe(sub), 10), y, size: 10, font: k.reg, color: GREY });
  y -= 34;
  const room = (n) => { if (y < 70 + n) { p = k.doc.addPage([W, H]); y = H - 64; } };
  return {
    pair(a, b) {
      room(16);
      p.drawText(a, { x: M, y, size: 10, font: k.reg, color: GREY });
      k.wrap(b, k.reg, 10, W - 2 * M - 120, 3).forEach((l) => { p.drawText(l, { x: M + 120, y, size: 10, font: k.reg, color: INK }); y -= 14; });
      y -= 3;
    },
    rule() { y -= 4; p.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: LINE }); y -= 18; },
    row(cells, widths, isBold, size = 10) {
      room(18);
      const f = isBold ? k.bold : k.reg; let x = M;
      cells.forEach((c, i) => {
        const w = widths[i], t = k.wrap(String(c), f, size, w - 5, 1)[0] || '';
        p.drawText(t, { x: i === 0 ? x : x + w - f.widthOfTextAtSize(t, size), y, size, font: f, color: INK });
        x += w;
      });
      y -= 18;
    },
    note(t) { y -= 6; k.wrap(t, k.reg, 8.5, W - 2 * M, 6).forEach((l) => { room(12); p.drawText(l, { x: M, y, size: 8.5, font: k.reg, color: GREY }); y -= 12; }); },
  };
}

async function receiptPdf({ order, event, org }) {
  const k = await start();
  const s = sheet(k, order.status === 'refunded' ? 'Receipt (refunded)' : 'Receipt', receiptNo(order));
  s.pair('Paid on', when(order.paid_at));
  s.pair('Paid by', order.buyer_email);
  s.pair('Event', event.title);
  s.pair('Event date', when(event.event_date));
  s.pair('Sold by', (org && org.name || event.organizer || 'Organizer') + (org && org.ssm_number ? ` (${org.ssm_number})` : ''));
  if ((order.seats || []).length) s.pair('Seats', seatWords(order.seats).join('; '));
  s.pair('Payment', 'Card or online banking through Stripe');
  s.rule();
  const w = [243, 60, 90, 90];
  s.row(['Item', 'Qty', 'Price', 'Amount'], w, true);
  for (const l of order.items) s.row([l.tier_name, l.qty, rm(l.unit_price_sen), rm(l.line_total_sen)], w);
  if (order.discount_cents) s.row([`Promo ${order.promo_code || ''}`, '', '', '-' + rm(order.discount_cents)], w);
  if (order.buyer_fee_cents) s.row([order.fee_label || 'Booking fee', '', '', rm(order.buyer_fee_cents)], w);
  s.rule();
  s.row(['Total paid', '', '', rm(order.total_cents)], w, true);
  if (order.status === 'refunded') s.row([`Refunded ${order.refunded_at ? day(order.refunded_at) : ''}`, '', '', '-' + rm(order.total_cents)], w, true);
  s.note('The organizer named above sold these tickets and received this payment through Stripe. This is a payment receipt, not a tax invoice. If you need a tax invoice or an e-Invoice, please contact the organizer.');
  return k.doc.save();
}

async function statementPdf({ org, from, to, rows }) {
  const k = await start();
  const s = sheet(k, 'Sales statement', `${day(from)} to ${day(to)}`);
  s.pair('Organizer', org.name + (org.ssm_number ? ` (${org.ssm_number})` : ''));
  s.pair('Prepared', when(new Date().toISOString()));
  s.rule();
  const w = [105, 34, 62, 58, 56, 54, 52, 62], less = (c) => (Number(c) ? '-' + rm(c) : rm(0)), signed = (c) => (Number(c) < 0 ? '-' + rm(-c) : rm(c));
  s.row(['Event', 'Tickets', 'Paid', 'Refunds', 'ENTRA', 'Stripe', 'Disputes', 'You received'], w, true, 8);
  const sum = { tickets: 0, paid: 0, refunded: 0, entra: 0, stripe: 0, disputes: 0, net: 0 };
  const line = (name, r, bold) => s.row([name, r.tickets, rm(r.paid), less(r.refunded), less(r.entra), less(r.stripe), signed(r.disputes), signed(r.net)], w, bold, 8);
  for (const r of rows) { line(r.event, r); for (const f of Object.keys(sum)) sum[f] += Number(r[f] || 0); }
  if (!rows.length) s.row(['No sales', '', '', '', '', '', '', ''], w, false, 8);
  s.rule();
  line('Total', sum, true);
  s.note('Every line adds up: paid, minus refunds, ENTRA fees and Stripe fees, plus or minus disputes, is what you received. Orders are listed by the day they were paid. Free tickets are not included. When you refund someone through ENTRA, ENTRA gives its fee back and Stripe keeps its own. Stripe fees are estimates until Stripe confirms them, usually within a minute.');
  return k.doc.save();
}

module.exports = { ticketsPdf, receiptPdf, statementPdf, receiptNo, rm, when };
