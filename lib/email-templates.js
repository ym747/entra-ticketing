// ============================================================
// ENTRA: lib/email-templates.js  (HTML for every email we send)
// ============================================================
const { rm, when, receiptNo } = require('./pdf');
const { seatWords } = require('./seats');

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const F = "font-family:'Space Grotesk',Arial,sans-serif;";

function layout(title, body) {
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#0D0821;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0D0821;padding:24px 12px;"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#07040F;border:1px solid #2a2540;border-radius:16px;">
<tr><td style="padding:26px 32px;border-bottom:1px solid #2a2540;"><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:#FF4F5E;margin-right:10px;"></span><span style="${F}font-size:20px;font-weight:700;letter-spacing:6px;color:#E8FF5A;">ENTRA</span></td></tr>
<tr><td style="padding:32px;color:#EFEDFA;${F}font-size:15px;line-height:1.65;">${body}</td></tr>
<tr><td style="padding:18px 32px 26px;border-top:1px solid #2a2540;color:#B9B2F0;${F}font-size:12px;">ENTRA, ticketing for live events. entra.sbs</td></tr>
</table></td></tr></table></body></html>`;
}
const h1 = (t) => `<h1 style="margin:0 0 14px;font-size:22px;color:#E8FF5A;">${t}</h1>`;
const p = (t) => `<p style="margin:0 0 14px;color:#EFEDFA;">${t}</p>`;
const quiet = (t) => `<p style="margin:14px 0 0;color:#B9B2F0;font-size:13px;">${t}</p>`;
const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 6px;"><tr><td style="background:#E8FF5A;border-radius:10px;"><a href="${esc(href)}" style="display:inline-block;padding:14px 28px;color:#07040F;${F}font-weight:700;font-size:15px;text-decoration:none;">${label}</a></td></tr></table>`;
const table = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">${rows.map(([a, b]) => `<tr><td style="padding:6px 12px 6px 0;color:#B9B2F0;vertical-align:top;">${esc(a)}</td><td style="padding:6px 0;color:#EFEDFA;text-align:right;">${esc(b)}</td></tr>`).join('')}</table>`;
const orderLink = (o, appUrl) => `${appUrl}/ticket?order_id=${o.id}&t=${o.access_token}`;

const ticketEmail = ({ order, event, tickets, appUrl }) => layout(`Your tickets for ${event.title}`,
  h1("You're in.") + (order.kind === 'free' ? p(`${order.guest_name ? esc(order.guest_name) + ', ' : ''}${esc(event.organizer || 'the organizer')} sent you ${tickets.length === 1 ? 'a free ticket' : tickets.length + ' free tickets'}.`) : '') + p(`<strong>${esc(event.title)}</strong><br/>${esc(when(event.event_date))}<br/>${esc([event.venue, event.city].filter(Boolean).join(', '))}`) +
  p(`Your ${tickets.length === 1 ? 'ticket is' : tickets.length + ' tickets are'} attached as a PDF. Show the QR code at the gate, one page per person.`) +
  (order.kind === 'free' ? table(seatWords(order.seats).map((w) => ['Seat', w])) : table([...seatWords(order.seats).map((w) => ['Seat', w]), ...order.items.map((l) => [`${l.tier_name} x ${l.qty}`, rm(l.line_total_sen)]),
    ...(order.discount_cents ? [[`Promo ${order.promo_code || ''}`, '-' + rm(order.discount_cents)]] : []),
    ...(order.buyer_fee_cents ? [[order.fee_label || 'Booking fee', rm(order.buyer_fee_cents)]] : []), ['Total paid', rm(order.total_cents)], ['Receipt', receiptNo(order)]])) +
  button(orderLink(order, appUrl), 'View my tickets') + quiet('Each ticket works once. Please do not share the PDF or the link in this email.'));

const refundEmail = ({ order, event }) => order.kind === 'free' ? layout('Your free ticket was cancelled', h1('Your free ticket was cancelled') +
  p(`${esc(event.organizer || 'The organizer')} cancelled the ${order.admissions === 1 ? 'ticket' : 'tickets'} they sent you for <strong>${esc(event.title)}</strong>. ${order.admissions === 1 ? 'It no longer works' : 'They no longer work'} at the gate.`) + quiet('If you think this is a mistake, please ask the organizer.')) : layout('Your refund is on its way',
  h1('Your order was refunded') + p(`We refunded <strong>${rm(order.total_cents)}</strong> for <strong>${esc(event.title)}</strong> to the way you paid. Banks usually show it within 5 to 10 working days.`) +
  p('The tickets from this order no longer work at the gate.') + quiet(`Receipt ${receiptNo(order)}`));

const myTicketsEmail = ({ orders, appUrl }) => layout('Your ENTRA tickets', h1('Here are your tickets') +
  orders.map((o) => p(`<strong>${esc(o.events.title)}</strong><br/>${esc(when(o.events.event_date))}<br/><a href="${esc(orderLink(o, appUrl))}" style="color:#E8FF5A;">Open tickets</a>`)).join('') +
  quiet('You asked for this on entra.sbs. If you did not, you can ignore it.'));

const inquiryAlertEmail = ({ inquiry: q }) => layout(`New ${q.inquiry_type} message`, h1(`New ${esc(q.inquiry_type)} message`) +
  table([['Name', q.full_name || 'Not given'], ['Email', q.email], ['Phone', q.phone || 'Not given'], ['Company', q.company_name || 'Not given'],
    ['Interested in', q.topic || 'Not given'], ['Industry', q.industry || 'Not given'], ['Tickets a month', q.estimated_monthly_tickets || 'Not given']]) +
  `<div style="margin:16px 0 0;padding:14px 16px;background:#0D0821;border:1px solid #2a2540;border-radius:10px;white-space:pre-line;">${esc(q.message || 'No message')}</div>` +
  quiet('Reply to this email to answer them, or open the admin console.'));

const inquiryReceivedEmail = ({ name, type }) => layout('We received your message', h1(`Thanks${name ? ', ' + esc(name) : ''}.`) +
  p({ sales: 'Our sales team has your request and will get back to you soon.', waitlist: 'You are on the list. We will email you when your place opens.' }[type] || 'We have your message and will reply by email.'));

const merchantApprovedEmail = ({ org, appUrl }) => layout('Your ENTRA account is approved', h1('You can start selling') +
  p(`<strong>${esc(org.name)}</strong> is approved. Your events can now go live and take payments.`) + button(`${appUrl}/merchant/dashboard`, 'Open my dashboard'));

const merchantSuspendedEmail = ({ org }) => layout('Your ENTRA account is paused', h1('Your account is paused') +
  p(`Sales for <strong>${esc(org.name)}</strong> are paused while we check something. Tickets already sold still work at the gate.`) + p('Reply to this email and we will explain what we need.'));

const staffInviteEmail = ({ org, role, appUrl }) => layout(`Join ${org.name} on ENTRA`, h1(`${esc(org.name)} added you`) +
  p({ gate: 'You can scan tickets at the gate for their events.', finance: 'You can see their orders, refunds, reports and the money side. You cannot change events.' }[role] || 'You can manage their events, orders and reports.') +
  p('Sign in with this email address. You will set up a code app the first time, which takes about a minute.') + button(`${appUrl}/merchant/login?staff=1`, 'Open my sign-in'));

const noticeEmail = ({ title, text, button: b }) => layout(title, h1(esc(title)) + text.map((t) => p(esc(t))).join('') + (b ? button(b[1], esc(b[0])) : ''));

const plainEmail = ({ message }) => layout('A message from ENTRA', `<div style="white-space:pre-line;">${esc(message)}</div>`);

module.exports = { ticketEmail, refundEmail, myTicketsEmail, inquiryAlertEmail, inquiryReceivedEmail, merchantApprovedEmail, merchantSuspendedEmail, staffInviteEmail, noticeEmail, plainEmail };
