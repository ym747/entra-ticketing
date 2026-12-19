/**
 * ENTRA — public runtime configuration.
 * ✏️  EDIT THIS FILE after you create your Supabase + Stripe projects.
 *
 * Only PUBLIC values live here (safe for the browser):
 *   - Supabase project URL + anon key (RLS-protected)
 *   - Stripe PUBLISHABLE key (pk_test_...)
 *   - Platform fee (for display only — the server recomputes the real fee)
 *
 * NEVER put STRIPE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY in this file.
 * Those go in Vercel → Project Settings → Environment Variables.
 */
window.ENTRA_CONFIG = {
  SUPABASE_URL: 'https://bxphasklqzxkrzbqmugs.supabase.co',            // e.g. https://abcd1234.supabase.co
  SUPABASE_ANON_KEY: 'sb_publishable_wWGLtR8mBytqbUeIxlsIJQ__smM7VHb',  // Project Settings → API → anon public
  STRIPE_PUBLISHABLE_KEY: 'pk_test_PASTE_YOURS',      // Stripe Dashboard → Developers → API keys

  // Display-only copy of the fee (server env is authoritative):
  PLATFORM_FEE_PERCENT: 3.5,      // % of subtotal
  PLATFORM_FEE_FIXED_SEN: 200,    // RM 2.00 flat, in sen
};
