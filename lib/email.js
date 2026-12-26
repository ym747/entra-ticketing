// ============================================================
// ENTRA: lib/email.js
// Every email is written to email_outbox first, so a failed send
// is visible in the admin console and is tried again later.
// ============================================================
const { APP_URL, resendClient, one, many } = require('./server');
const T = require('./email-templates');
const { ticketsPdf } = require('./pdf');
const { ticketsOf } = require('./events');

// Which address each kind of email comes from. Replies go to the same place.
const FROM = {
  ticket: () => process.env.EMAIL_FROM_TICKET || 'ENTRA Tickets <ticket@entra.sbs>',
  merchant: () => process.env.EMAIL_FROM_MERCHANT || 'ENTRA <merchant@entra.sbs>',
  support: () => process.env.EMAIL_FROM_SUPPORT || 'ENTRA Support <support@entra.sbs>',
};
const SUPPORT_TO = () => process.env.SUPPORT_EMAIL || 'support@entra.sbs';
const SALES_TO = () => process.env.ADMIN_ALERT_EMAIL || 'yugendran1@entra.sbs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resend allows only a few emails per second. In a rush we wait and try again.
async function transmit(row, from, message) {
  const resend = resendClient();
  if (!resend) throw new Error('RESEND_API_KEY is not set');
  for (let i = 0; ; i++) {
    const r = await resend.emails.send({
      from: FROM[from](), to: row.recipient, reply_to: message.reply_to || FROM[from](),
      subject: String(message.subject).replace(/[\r\n]+/g, ' ').slice(0, 200), html: message.html, attachments: message.attachments,
    });
    if (!r.error) return;
    if (r.error.name !== 'rate_limit_exceeded' || i >= 5) throw new Error(r.error.message || 'Resend refused the email');
    await sleep(500 * 2 ** i * (0.7 + Math.random() * 0.6));
  }
}

async function deliver(supabase, row, from, message) {
  let error = null;
  try { await transmit(row, from, message); } catch (e) { error = e.message; console.error('[entra] email failed:', row.kind, e.message); }
  await supabase.from('email_outbox').update({ status: error ? 'failed' : 'sent', last_error: error, sent_at: error ? null : new Date().toISOString() }).eq('id', row.id);
  return !error;
}

// dedupe: a key that may only ever be used once, so a repeated webhook does not send twice.
async function sendEmail(supabase, { kind, from, to, ref_id, dedupe, build }) {
  const { data, error } = await supabase.from('email_outbox').insert({
    kind, recipient: to, ref_id: ref_id || null, dedupe_key: dedupe || null, attempts: 1, next_attempt_at: new Date(Date.now() + 120e3).toISOString(),
  }).select('*');
  if (error) { if (error.code === '23505') return true; throw error; }
  let message;
  try { message = await build(); } catch (e) {
    await supabase.from('email_outbox').update({ status: 'failed', last_error: e.message }).eq('id', data[0].id);
    console.error('[entra] email build failed:', kind, e.message);
    return false;
  }
  return deliver(supabase, data[0], from, message);
}

// ---------- emails that can be rebuilt from the database ----------
async function buildTicket(supabase, orderId) {
  const order = one(await supabase.from('orders').select('*, events (*)').eq('id', orderId));
  if (!order || order.status !== 'paid') throw new Error('Order is not active');
  const tickets = await ticketsOf(supabase, orderId);
  const pdf = await ticketsPdf({ order, event: order.events, tickets });
  return {
    subject: `Your tickets: ${order.events.title}`,
    html: T.ticketEmail({ order, event: order.events, tickets, appUrl: APP_URL }),
    attachments: [{ filename: 'entra-tickets.pdf', content: Buffer.from(pdf).toString('base64') }],
  };
}
async function buildRefund(supabase, orderId) {
  const order = one(await supabase.from('orders').select('*, events (*)').eq('id', orderId));
  return { subject: `${order.kind === 'free' ? 'Cancelled' : 'Refund'}: ${order.events.title}`, html: T.refundEmail({ order, event: order.events }) };
}
async function buildApproved(supabase, orgId) {
  const org = one(await supabase.from('organizations').select('*').eq('id', orgId));
  return { subject: 'Your ENTRA account is approved', html: T.merchantApprovedEmail({ org, appUrl: APP_URL }) };
}
const REBUILD = { ticket: ['ticket', buildTicket], refund: ['ticket', buildRefund], merchant_approved: ['merchant', buildApproved] };

const sendTickets = (supabase, order, manual) => sendEmail(supabase, {
  kind: 'ticket', from: 'ticket', to: order.buyer_email, ref_id: order.id, dedupe: manual ? null : `ticket:${order.id}`, build: () => buildTicket(supabase, order.id),
});
const sendRefund = (supabase, order) => sendEmail(supabase, {
  kind: 'refund', from: 'ticket', to: order.buyer_email, ref_id: order.id, dedupe: `refund:${order.id}`, build: () => buildRefund(supabase, order.id),
});

// Tries failed emails again. `force` ignores the waiting time (the admin button).
async function retryEmails(supabase, { limit = 20, force = false } = {}) {
  const rows = many(await supabase.rpc('claim_emails', { p_limit: limit, p_force: force }));
  let sent = 0;
  for (const row of rows) {
    const [from, build] = REBUILD[row.kind];
    try { if (await deliver(supabase, row, from, await build(supabase, row.ref_id))) sent++; }
    catch (e) { await supabase.from('email_outbox').update({ status: 'failed', last_error: e.message }).eq('id', row.id); }
  }
  return { tried: rows.length, sent };
}

// A short message to an organizer, with an optional button.
const sendNotice = (supabase, to, { subject, title, text, button, dedupe, ref_id }) => sendEmail(supabase, {
  kind: 'merchant_notice', from: 'merchant', to, ref_id, dedupe, build: () => ({ subject, html: T.noticeEmail({ title, text, button }) }),
});

// Tells your team that something needs a decision. Never blocks the caller.
async function alertTeam(supabase, { subject, message, dedupe, ref_id }) {
  try {
    await sendEmail(supabase, { kind: 'team_alert', from: 'support', to: SALES_TO(), ref_id, dedupe, build: () => ({ subject, html: T.plainEmail({ message }) }) });
  } catch (e) { console.error('[entra] team alert failed:', e.message); }
}

module.exports = { sendEmail, sendTickets, sendRefund, sendNotice, buildApproved, retryEmails, alertTeam, SUPPORT_TO, SALES_TO, T };
