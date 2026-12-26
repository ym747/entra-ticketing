# ENTRA — Ticketing Infrastructure for Live Events

`entra.sbs` · Dark ink `#07040F` · Volt `#E8FF5A` · Lavender `#B9B2F0` · Signal `#FF4F5E`

Tier-1 ticketing SaaS: atomic 10-minute ticket holds, three-layer anti-scalper
protection, signed single-scan QR tickets, Stripe Connect Destination Charges,
Resend email delivery, and a Super Admin control center with mandatory TOTP 2FA.

**Stack:** static HTML5 + Vanilla JS + Tailwind (CDN) · Supabase (Auth + Postgres + Storage + MFA) · Stripe (Connect + Identity + Checkout + Webhooks) · Resend · Vercel serverless (6 functions — half the Hobby limit of 12).

---

## Repository layout

```
entra-ticketing/
├── vercel.json                    # clean URLs, rewrites, security headers
├── package.json
├── .env.example                   # server-side env var names (values live in Vercel only)
├── lib/                           # shared server helpers (NOT serverless functions)
│   ├── server.js                  # supabaseAdmin, stripe, resend, ok/err, CORS, RPC mapping
│   ├── admin-auth.js              # requireAdmin + audit logging
│   ├── merchant-auth.js           # requireMerchant + org lookup
│   └── email-templates.js         # branded ticket/inquiry/approval emails + QR PNGs
├── api/                           # EXACTLY 6 serverless functions
│   ├── public.js                  # events, event-detail, submit-inquiry, waitlist
│   ├── checkout.js                # hold-tickets, create-session, release-hold, status
│   ├── merchant.js                # me, create/update-event, upload, connect, identity
│   ├── scanner.js                 # verify, checkin, stats
│   ├── admin.js                   # 15 admin actions (overview→approve-merchant)
│   └── webhook-stripe.js          # the ONLY place tickets are minted
├── public/                        # served at entra.sbs/*
│   ├── index.html                 # landing + auto-gliding roadmap + waitlist
│   ├── discover.html  event.html  ticket.html  login.html
│   ├── pricing.html   solutions.html  developers.html  contact.html  legal.html
│   ├── scanner.html               # mobile gate scanner
│   ├── merchant/                  # login, onboarding (KYB + Identity + Connect),
│   │                              # dashboard (2FA, sales, events), event-builder, preview
│   ├── admin/                     # login (mandatory TOTP), index (control center)
│   └── assets/                    # config.js, theme.css, entra.js, favicon.svg
└── supabase/migrations/
    ├── 000_reset_legacy.sql       # ONLY if you ran the earlier draft SQL
    └── 001_tier1_schema_rls.sql   # the real schema (run this)
```

**Zero oversell guarantee:** every reservation runs inside one PostgreSQL
transaction (`create_ticket_hold` RPC) that locks the event row, expires stale
holds, runs all three anti-scalper checks, snapshots prices, and writes the
order + holds — or rolls back completely.

**Security golden rule:** the browser only ever holds the Supabase **anon**
key. Orders, holds, and tickets are written exclusively by `/api/*` functions
using the service-role key after Stripe signature verification.

---

# Step-by-step deployment

Total time: ~45 minutes. Work through the steps in order.

## STEP 1 — Supabase

1. Create a project at [supabase.com](https://supabase.com) (any region near your buyers; Singapore works well for SEA). Save the database password somewhere safe.
2. Open **SQL Editor → New query**. Paste the entire contents of
   `supabase/migrations/001_tier1_schema_rls.sql` and click **Run**.
   - It should report "Success. No rows returned."
   - It creates all 7 tables, indexes, RLS policies, the 5 RPCs, and the
     `entra-media` storage bucket.
   - **If you previously ran the older draft SQL** (01_schema/02_rls/03_functions), run `000_reset_legacy.sql` FIRST, then run `001` again.
   - Note: this migration deliberately declares no function parameter defaults, so the PostgreSQL `42P13` error ("input parameters after one with a default value must also have defaults") cannot occur.
3. **Get your API keys:** Project Settings → API. Copy:
   - `Project URL` (looks like `https://abcdefgh.supabase.co`)
   - `anon public` key → goes in the FRONTEND later (Step 6)
   - `service_role` key → goes in VERCEL ONLY (Step 5). Never in any browser file.
4. **Auth settings:** Authentication → Providers → Email: keep **Enable Email Provider** on. Turn **OFF** "Confirm email" only if you want instant sign-ins during testing (turn it back on for production).
5. **Site URL:** Authentication → URL Configuration → set Site URL to `https://entra.sbs` (use your Vercel preview URL until the domain is attached). No extra redirect URLs are required.

## STEP 2 — Stripe

1. Create/reopen a Stripe account in **test mode** (dashboard toggle: Test mode).
2. Copy the **Secret key** (`sk_test_...`): Developers → API keys. → goes in Vercel (Step 5).
3. **Create the webhook endpoint LAST** (Step 5, after Vercel is live) — but note now that you will subscribe it to exactly these events:
   - `account.updated`
   - `checkout.session.completed`
   - `checkout.session.expired`
   - `charge.refunded`
   - `identity.verification_session.verified`
   - `identity.verification_session.requires_input`
4. Optional now: Developers → Webhooks → "Signing secret" is generated when you create the endpoint (Step 5).

> Stripe Connect Express onboarding and Stripe Identity verification are
> invoked by the merchant onboarding flow through `/api/merchant` — no extra
> dashboard setup needed. Enable Identity in Developers → Identity if prompted.

## STEP 3 — Resend (email)

1. Create an account at [resend.com](https://resend.com), add and verify the domain `entra.sbs` (DNS TXT/DKIM records as prompted).
2. Create an API key (`re_...`). → goes in Vercel (Step 5).
3. You will send from `ENTRA <tickets@entra.sbs>` — that exact string is the default `EMAIL_FROM` in `.env.example`.

## STEP 4 — Push to GitHub

```bash
# inside the entra-ticketing folder
git init
git add .
git commit -m "ENTRA v1 — ticketing infrastructure"
git branch -M main
git remote add origin https://github.com/<your-username>/entra-ticketing.git
git push -u origin main
```

(`.gitignore` already excludes `.env*`, `node_modules`, `.vercel`.)

## STEP 5 — Deploy on Vercel

1. [vercel.com](https://vercel.com) → **Add New → Project** → import the `entra-ticketing` repo.
2. Framework preset: **Other**. Vercel auto-detects the static `public/` output directory (declared in `vercel.json`) and the 6 functions in `api/`. Leave build command empty.
3. **Environment Variables** (Project → Settings → Environment Variables) — add all of these:

| Name | Value | Where to find it |
|---|---|---|
| `SUPABASE_URL` | `https://xxxx.supabase.co` | Supabase → Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | `eyJ...` (service_role) | Supabase → Settings → API |
| `STRIPE_SECRET_KEY` | `sk_test_...` | Stripe → Developers → API keys |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | created below (step 5.5) |
| `RESEND_API_KEY` | `re_...` | Resend → API keys |
| `EMAIL_FROM` | `ENTRA <tickets@entra.sbs>` | your verified sender |
| `ADMIN_ALERT_EMAIL` | `yugendran1@entra.sbs` | receives inquiry alerts |
| `ADMIN_EMAILS` | `yugendran1@entra.sbs` | super-admin allowlist (comma-separated) |
| `APP_URL` | `https://entra.sbs` | your domain (use the preview URL until the domain is attached) |

4. Click **Deploy**. First deployment takes ~1 minute.
5. **Create the Stripe webhook now:** Stripe dashboard → Developers → Webhooks → Add endpoint →
   - URL: `https://<your-deployment>/api/webhook-stripe`
   - Events: the 6 listed in Step 2.3
   - Copy the **Signing secret** (`whsec_...`) back into Vercel env vars as `STRIPE_WEBHOOK_SECRET`, then **Redeploy** (Deployments → ⋯ → Redeploy) so it takes effect.
6. **Attach the domain:** Vercel → Settings → Domains → add `entra.sbs`, follow the DNS instructions (A/CNAME at your registrar). Update `APP_URL` if you used a preview URL earlier.

## STEP 6 — Frontend config (one file)

Open `public/assets/config.js` and paste your two safe-to-expose values:

```js
window.ENTRA_CONFIG = {
  SUPABASE_URL: 'https://abcdefgh.supabase.co',        // from Step 1.3
  SUPABASE_ANON_KEY: 'eyJ...anon public key...',        // from Step 1.3
};
```

Commit + push — Vercel redeploys automatically. **Never** put the
`service_role` key or `sk_test_...` in this file; they are server-only.

## STEP 7 — Create the Super Admin

1. Go to `https://entra.sbs/merchant/login` and sign up with `yugendran1@entra.sbs` (must match `ADMIN_EMAILS` exactly) and a strong password.
2. The account is now both a merchant AND the super admin. Go to `https://entra.sbs/admin/login`:
   - First visit forces **TOTP enrollment** (scan the QR with Google Authenticator/1Password/Authy, enter the code). This console requires AAL2 — there is no way around it.
3. In `/admin` → Merchants tab you now see your own organization. Click **Approve** on it (or approve other organizers later).

## STEP 8 — End-to-end test (test mode, ~10 minutes)

Use Stripe's test card everywhere: **4242 4242 4242 4242**, any future expiry, any CVC.

1. **Merchant onboarding:** `/merchant/login` → create a second test organizer account → `/merchant/onboarding`:
   - Step 1: fill the business profile → Save.
   - Step 2: accept the Sales Agreement.
   - Step 3: **Verify my identity** → Stripe Identity sandbox → complete with a document (test mode accepts anything reasonable).
   - Step 4: **Set up payments** → Stripe Connect Express onboarding (test mode: use the test answers, "Agree", done).
2. **Approve the merchant:** `/admin` → Merchants → **Approve** (identity badge should show *Verified*; you can also **Sync Stripe**).
3. **Build an event:** `/merchant/events/new` — title, date, 2 tiers (e.g. RM 55 × 100 capacity, RM 120 × 50), maybe a combo, banner upload, risk tier 1 → **Save draft** → **Publish** (tier 2 categories go to *In review* instead — approve them from `/admin` → Events).
4. **Buy as a customer:** open `/discover` → your event → pick 2 tickets → email → **Hold tickets & checkout**:
   - The 10-minute countdown starts; stock is now *held* (watch the meter on a second browser tab).
   - Pay with 4242…. You land on `/ticket?order_id=…` which polls, flips to **Order confirmed**, and shows one pure black-on-white QR per ticket. The buyer also gets the branded email with QR PNG attachments.
   - Try to buy over the per-customer cap or from the same IP 4× in 10 minutes — you'll get the anti-scalper toasts (429s).
5. **Scan at the gate:** open `/scanner` (signed in as the merchant): Start camera → scan ticket 1: **green VALID** flash; scan it again: **red ALREADY SCANNED** with the original time. Stats chips update live.
6. **Admin reconciliation:** `/admin` → Overview shows Gross Volume, Platform Fees (5% default), Organizer Reserves; Orders tab → **Refund** the test order → order flips to refunded, tickets void → scanning the refunded ticket now shows INVALID.
7. **Expiry path (optional):** start a checkout, close the Stripe tab, wait 10 minutes (or set `hold_minutes` lower in the builder) — the hold releases automatically and stock returns.

When everything works: switch Stripe keys to live mode (new `sk_live_...` + new webhook endpoint + `whsec_...`), update the Vercel env vars, redeploy, and you are live.

---

## Function count (Vercel Hobby ≤ 12)

| # | Function | Actions |
|---|---|---|
| 1 | `api/public.js` | events, event-detail, submit-inquiry, waitlist |
| 2 | `api/checkout.js` | hold-tickets, create-session, release-hold, status |
| 3 | `api/merchant.js` | me, create-event, update-event, upload-seatmap, create-connect-link, create-identity-session |
| 4 | `api/scanner.js` | verify, checkin, stats |
| 5 | `api/admin.js` | overview, orders, organizations, events, logs, inquiries, order-tickets, send-email, refund-order, resend-ticket, toggle-event, update-org, stripe-status, update-inquiry, approve-merchant |
| 6 | `api/webhook-stripe.js` | checkout.session.completed / .expired, identity.verification_session.*, account.updated, charge.refunded |

`lib/*` files are shared modules required by the functions — they do **not** count against the limit.

## Where money logic lives

| Concern | Location |
|---|---|
| Inventory + anti-scalper + price snapshot | `create_ticket_hold` RPC — one transaction |
| Charge + 5% fee split (Destination Charge) | `api/checkout.js` → `transfer_data.destination` + `application_fee_amount` |
| Ticket minting (never on redirect!) | `api/webhook-stripe.js` → `convert_holds_to_tickets` RPC |
| Late payment with expired hold | auto re-reserve, else **auto-refund** |
| Refunds | `/admin` → Stripe Refund API → order refunded, tickets voided |
| Fee per merchant | `organizations.fee_bps` (default 500 = 5.00%, editable in `/admin`) |

## Troubleshooting

- **SQL editor error `42P13`** — you are running the OLD draft `03_functions.sql`. Run `000_reset_legacy.sql` then `001_tier1_schema_rls.sql`.
- **401 on /api/merchant after login** — session expired; sign in again. If it persists, `SUPABASE_URL`/anon key mismatch between `config.js` and Vercel env.
- **Webhook 400 bad_signature** — `STRIPE_WEBHOOK_SECRET` missing/stale in Vercel; re-add and redeploy.
- **"This organizer cannot accept payments"** — merchant hasn't finished Stripe Connect (onboarding step 4) or `charges_enabled` is still false (check `/admin` → Merchants → Sync Stripe).
- **No email arrives** — check `RESEND_API_KEY` + `EMAIL_FROM` in Vercel, and that `entra.sbs` is verified in Resend.
- **Camera blocked on /scanner** — HTTPS is required for camera access; use the production domain (Vercel is HTTPS by default).

## Security notes

- The service-role key and `sk_test/sk_live` exist only in Vercel env vars, read only by `/api/*`.
- RLS: public reads live events only; buyers see only their orders/tickets; merchants only their org's rows; `admin_logs`/`ticket_holds` are service-role-only. Column grants block merchants from touching `approval_status`, `fee_bps`, or order statuses.
- Admin console requires email allowlist **and** AAL2 TOTP.
- QR hashes are 24-byte random (unguessable); tickets are one-scan.
