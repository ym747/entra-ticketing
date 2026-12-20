/**
 * ENTRA — POST /api/admin-send-email
 * Super-admin endpoint: sends an email via Resend from your @entra.sbs domain.
 */
const { ok, boom, supabaseAdmin } = require('../lib/server');
const { Resend } = require('resend');

async function requireAdmin(req, res) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) {
    res.status(401).json({ error: 'Missing auth token' });
    return null;
  }

  const supabase = supabaseAdmin();
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    res.status(401).json({ error: 'Invalid or expired session' });
    return null;
  }

  const allowed = String(process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  if (!allowed.includes(String(user.email || '').toLowerCase())) {
    res.status(403).json({ error: 'Forbidden — admin access only' });
    return null;
  }

  return user;
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const adminUser = await requireAdmin(req, res);
    if (!adminUser) return;

    if (!process.env.RESEND_API_KEY) {
      return res.status(500).json({ error: 'RESEND_API_KEY is not configured in Vercel' });
    }

    const { to, subject, message, fromEmail } = req.body || {};
    if (!to || !subject || !message) {
      return res.status(400).json({ error: 'Missing required fields: to, subject, message' });
    }

    const resend = new Resend(process.env.RESEND_API_KEY);
    const sender = fromEmail || process.env.EMAIL_FROM || 'ENTRA <admin@entra.sbs>';

    const safeHtml = String(message)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>');

    const { data, error } = await resend.emails.send({
      from: sender,
      to: Array.isArray(to) ? to : [String(to).trim()],
      reply_to: adminUser.email,
      subject: String(subject).trim(),
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #07040F; max-width: 600px; line-height: 1.6;">
          <p>${safeHtml}</p>
          <hr style="border: none; border-top: 1px solid #E2E8F0; margin: 24px 0;">
          <p style="font-size: 12px; color: #64748B;">
            Sent by <strong style="color: #FF4F5E;">ENTRA</strong> Admin · <a href="https://entra.sbs" style="color: #07040F;">entra.sbs</a>
          </p>
        </div>
      `,
    });

    if (error) {
      return res.status(400).json({ error: error.message || 'Failed to send email' });
    }

    return ok(res, { sent: true, id: data?.id || null });
  } catch (e) {
    return boom(res, e);
  }
};
