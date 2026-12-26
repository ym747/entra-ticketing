// ============================================================
// ENTRA — lib/email-templates.js
// Branded Resend HTML (dark ink + volt). QR codes are rendered
// as pure #000000 on #FFFFFF (max scanner compatibility) and
// attached as PNGs by the webhook.
// ============================================================
const QRCode = require('qrcode');

const BRAND = `
  <div style="padding:28px 32px;background:#07040F;border-bottom:1px solid rgba(255,255,255,0.10);">
    <span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:#FF4F5E;vertical-align:middle;margin-right:10px;"></span>
    <span style="font-family:'Space Grotesk',Arial,sans-serif;font-size:20px;font-weight:700;letter-spacing:6px;color:#E8FF5A;vertical-align:middle;">ENTRA</span>
  </div>`;

function layout(title, bodyHtml) {
  return `<!DOCTYPE html>
<html><body style="margin:0;padding:0;background:#0D0821;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${title}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0D0821;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#07040F;border:1px solid rgba(255,255,255,0.10);border-radius:16px;overflow:hidden;">
        ${BRAND}
        <tr><td style="padding:32px;color:#EFEDFA;font-family:'Space Grotesk',Arial,sans-serif;font-size:15px;line-height:1.65;">
          ${bodyHtml}
        </td></tr>
        <tr><td style="padding:18px 32px 26px;border-top:1px solid rgba(255,255,255,0.10);color:#B9B2F0;font-family:'Space Grotesk',Arial,sans-serif;font-size:12px;letter-spacing:1px;">
          ENTRA &middot; TICKETING INFRASTRUCTURE FOR LIVE EVENTS &middot; entra.sbs
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const rm = (cents) => 'RM ' + (Number(cents || 0) / 100).toFixed(2);

function button(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0 6px;"><tr><td style="background:#E8FF5A;border-radius:10px;">
    <a href="${href}" style="display:inline-block;padding:14px 30px;color:#07040F;font-family:'Space Grotesk',Arial,sans-serif;font-weight:700;font-size:15px;text-decoration:none;">${label}</a>
  </td></tr></table>`;
}

// ---------- buyer ticket email (sent on checkout.session.completed) ----------
function ticketEmail({ order, event, tickets, appUrl }) {
  const rows = (order.items || [])
    .map(
      (l) => `<tr>
        <td style="padding:10px 0;color:#EFEDFA;">${esc(l.tier_name)}</td>
        <td style="padding:10px 0;color:#B9B2F0;text-align:center;">x${l.qty}</td>
        <td style="padding:10px 0;color:#EFEDFA;text-align:right;">${rm(l.line_total_sen)}</td>
      </tr>`
    )
    .join('');
  const ticketList = (tickets || [])
    .map((t, i) => `<div style="margin:10px 0;padding:12px 16px;background:#0D0821;border:1px solid rgba(255,255,255,0.10);border-radius:10px;color:#EFEDFA;">
        <strong>Ticket ${i + 1}</strong> &mdash; ${esc(t.tier_name || 'Admission')}
        <span style="color:#B9B2F0;"> &middot; ${esc(t.code)}</span>
      </div>`)
    .join('');

  return layout(
    `Your tickets for ${event.title}`,
    `
    <h1 style="margin:0 0 4px;font-size:22px;color:#E8FF5A;">You're in.</h1>
    <p style="margin:0 0 20px;color:#B9B2F0;">${esc(event.title)}</p>
    <p style="color:#B9B2F0;margin:0 0 2px;">${esc(event.organizer || '')}</p>
    <p style="color:#B9B2F0;margin:0 0 18px;">${esc(event.venue || '')}${event.venue && event.city ? ', ' : ''}${esc(event.city || '')}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">
      <tr><td style="padding:6px 0;color:#B9B2F0;">Date</td><td style="padding:6px 0;color:#EFEDFA;text-align:right;">${esc(new Date(event.event_date).toUTCString())}</td></tr>
      <tr><td colspan="2" style="border-top:1px solid rgba(255,255,255,0.10);"></td></tr>
      ${rows}
      <tr><td style="padding:6px 0;color:#B9B2F0;">Platform fee</td><td style="padding:6px 0;color:#EFEDFA;text-align:right;">${rm(order.fee_cents)}</td></tr>
      <tr><td style="padding:10px 0;color:#E8FF5A;font-weight:700;">Total paid</td><td style="padding:10px 0;color:#E8FF5A;font-weight:700;text-align:right;">${rm(order.total_cents)}</td></tr>
    </table>
    ${ticketList}
    ${button(`${appUrl}/ticket?order_id=${order.id}`, 'VIEW MY QR TICKETS')}
    <p style="color:#B9B2F0;font-size:13px;">Your QR passes are attached to this email. Present them at the gate &mdash; each code scans once.</p>
    `
  );
}

// ---------- instant alert to the platform inbox (inquiries + waitlist) ----------
function inquiryAlertEmail({ inquiry }) {
  return layout(
    `New ${inquiry.inquiry_type} inquiry`,
    `
    <h1 style="margin:0 0 14px;font-size:20px;color:#E8FF5A;">New ${esc(inquiry.inquiry_type)} submission</h1>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">
      <tr><td style="padding:5px 0;color:#B9B2F0;width:150px;">Name</td><td style="padding:5px 0;color:#EFEDFA;">${esc(inquiry.full_name)}</td></tr>
      <tr><td style="padding:5px 0;color:#B9B2F0;">Email</td><td style="padding:5px 0;color:#EFEDFA;">${esc(inquiry.email)}</td></tr>
      <tr><td style="padding:5px 0;color:#B9B2F0;">Company</td><td style="padding:5px 0;color:#EFEDFA;">${esc(inquiry.company_name || '—')}</td></tr>
      <tr><td style="padding:5px 0;color:#B9B2F0;">Industry</td><td style="padding:5px 0;color:#EFEDFA;">${esc(inquiry.industry || '—')}</td></tr>
      <tr><td style="padding:5px 0;color:#B9B2F0;">Est. monthly tickets</td><td style="padding:5px 0;color:#EFEDFA;">${esc(inquiry.estimated_monthly_tickets || '—')}</td></tr>
    </table>
    <div style="margin:16px 0;padding:14px 16px;background:#0D0821;border:1px solid rgba(255,255,255,0.10);border-radius:10px;color:#EFEDFA;">${esc(inquiry.message || '')}</div>
    <p style="color:#B9B2F0;font-size:13px;">Open the admin console to reply and track status.</p>
    `
  );
}

// ---------- confirmation to the person who wrote in ----------
function inquiryReceivedEmail({ name, type }) {
  const label = { waitlist: 'waitlist registration', sales: 'sales enquiry' }[type] || 'message';
  return layout(
    'We received your message',
    `
    <h1 style="margin:0 0 14px;font-size:20px;color:#E8FF5A;">Thanks${name ? ', ' + esc(name) : ''}.</h1>
    <p style="color:#EFEDFA;">We received your ${label} and the team will get back to you shortly.</p>
    <p style="color:#B9B2F0;">In the meantime, follow the ENTRA roadmap at <a href="https://entra.sbs" style="color:#E8FF5A;">entra.sbs</a>.</p>
    `
  );
}

// ---------- merchant approved ----------
function merchantApprovedEmail({ org, appUrl }) {
  return layout(
    'Your ENTRA organizer account is approved',
    `
    <h1 style="margin:0 0 14px;font-size:20px;color:#E8FF5A;">Welcome aboard.</h1>
    <p style="color:#EFEDFA;"><strong>${esc(org.name)}</strong> is now approved to publish live paid events on ENTRA.</p>
    <p style="color:#B9B2F0;">Head to your dashboard to create your first event, configure tiers and combos, and publish your sales page instantly.</p>
    ${button(`${appUrl}/merchant/dashboard`, 'OPEN MERCHANT DASHBOARD')}
    `
  );
}

// ---------- QR PNG attachments (black on white) ----------
async function qrAttachments(tickets) {
  const out = [];
  for (const t of tickets) {
    const png = await QRCode.toBuffer(t.qr_hash || t.code, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 420,
      color: { dark: '#000000', light: '#FFFFFF' },
    });
    out.push({
      filename: `entra-ticket-${t.code}.png`,
      content: png.toString('base64'),
      content_type: 'image/png',
    });
  }
  return out;
}

module.exports = {
  layout, ticketEmail, inquiryAlertEmail, inquiryReceivedEmail,
  merchantApprovedEmail, qrAttachments, esc,
};
