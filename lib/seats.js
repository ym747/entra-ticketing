// ============================================================
// ENTRA: lib/seats.js
// Numbered seats on a venue map. An area with seats carries
//   seats: { rows, cols, row0, seat0, off }
// row0 is the first row's letter (0 = A), seat0 the first seat
// number, and off lists places without a seat, such as "0-4".
// A seat's id is "area:row-place", both counted from 0. The
// database works out the same names in _seat().
// ============================================================
const MAX_SEATS = 20000; // for one event

const whole = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };

// Checks a layout from the browser. Returns null when the area has no numbered seats.
function readSeats(s) {
  if (!s || typeof s !== 'object') return null;
  const rows = whole(s.rows, 1, 60, 0), cols = whole(s.cols, 1, 80, 0);
  if (!rows || !cols) return null;
  const off = [...new Set(Array.isArray(s.off) ? s.off.map(String) : [])].filter((k) => { const m = /^(0|[1-9]\d?)-(0|[1-9]\d?)$/.exec(k); return m && Number(m[1]) < rows && Number(m[2]) < cols; });
  if (off.length >= rows * cols) return null;
  return { rows, cols, row0: whole(s.row0, 0, 600, 0), seat0: whole(s.seat0, 0, 9000, 1), off };
}
const seatCount = (s) => (s ? s.rows * s.cols - s.off.length : 0);

// "Lower west, row D, seats 12, 13" for emails, receipts and Stripe.
function seatWords(seats) {
  const groups = new Map();
  for (const { label } of seats || []) { const i = label.lastIndexOf(', seat '), at = label.slice(0, i); groups.set(at, [...(groups.get(at) || []), label.slice(i + 7)]); }
  return [...groups].map(([at, list]) => `${at}, seat${list.length > 1 ? 's' : ''} ${list.sort((a, b) => a - b).join(', ')}`);
}

module.exports = { MAX_SEATS, readSeats, seatCount, seatWords };
