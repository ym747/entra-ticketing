# ENTRA — Event Ticketing Platform (v1 Light Stack)

Your next moment starts here. Ticketing for concerts, sport, festivals and travel.

Static HTML5 + Vanilla ES6 JS + Tailwind (CDN) · Supabase (PostgreSQL + Auth + RLS) · Stripe Connect (Express + Embedded Components) · Vercel (static hosting + Node.js Serverless Functions).

```
public/                     # customer-facing static pages (Vercel serves these at /)
  index.html                #   event directory
  event.html                #   event detail + ticket selector + checkout trigger
  ticket.html               #   buyer's digital QR pass viewer (post-purchase)
  login.html                #   unified auth (Customer / Merchant / Staff / Admin)
  merchant/
    dashboard.html          #   organizer sales, events, Stripe Connect onboarding
    create-event.html       #   event & ticket tier builder (+ fee mode toggle)
    scanner.html            #   mobile camera QR check-in (offline-friendly queue)
  admin/
    index.html              #   platform ledger, reconciliation, kill-switch
  assets/                   #   ENTRA brand, neon theme, shared runtime, config.js
api/                        # Vercel Serverless Functions (Node.js)
  create-checkout.js        #   atomic 10-min DB lock + Stripe Checkout Session
  webhook-stripe.js         #   verifies signature, issues QR tickets, writes ledger
  connect-onboard.js        #   creates acct_ + AccountSession client_secret
  verify-checkin.js         #   validates QR hash, marks checked_in = true
  admin-toggle-payout.js    #   kill-switch to pause organizer payouts
lib/server.js               # shared server helpers (NOT deployed as a function)
supabase/
  01_schema.sql             # tables, indexes, triggers
  02_rls.sql                # Row Level Security policies
  03_functions.sql          # atomic inventory RPCs
  04_seed.sql               # 3 demo events (optional)
vercel.json                 # routing & security headers
package.json                # deps: stripe, @supabase/supabase-js
```

## Security golden rule

Never expose `STRIPE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY` in HTML/frontend JS. Only the Supabase **anon key** and the Stripe **publishable key** live in the browser (`public/assets/config.js`). All writes to `orders`, `tickets`, and `ledger_entries` execute inside `/api/*` functions with the Service Role Key **after Stripe webhook signature verification**. RLS has no client-write policies on those tables.

---

## Step-by-step setup

Total time: ~25 minutes. You need accounts at [supabase.com](https://supabase.com), [stripe.com](https://stripe.com), [github.com](https://github.com), [vercel.com](https://vercel.com). Everything is testable in sandbox/test mode.

### Step 1 — Supabase: create the project and database

1. Create a project at [database.new](https://database.new) (pick the region nearest your buyers, e.g. Singapore).
2. Open **SQL Editor** → **New query**.
3. Paste the full contents of `supabase/01_schema.sql` → **Run**. Wait for "Success".
4. Repeat for `02_rls.sql`, then `03_functions.sql`.
5. (Optional, do it later) `04_seed.sql` creates 3 demo events — but only after at least one merchant account exists.
6. Go to **Project Settings → API** and keep this tab open. You will copy three values in Step 5 and Step 6:
   - `Project URL` (looks like `https://abcd1234.supabase.co`)
   - `anon public` key → safe for the browser
   - `service_role` key → SERVER ONLY, never in the browser
7. Recommended while testing: **Authentication → Sign In / Up → Providers → Email → disable "Confirm email"** so signups log in instantly. Also set **Authentication → URL Configuration → Site URL** to your Vercel URL once you have it (Step 6).

### Step 2 — Stripe: turn on Connect and grab your keys

1. In the [Stripe Dashboard](https://dashboard.stripe.com) (test mode toggle ON), go to **Settings → Connect** and activate it ("Express" is used by this build).
2. **Developers → API keys**: copy the **Secret key** (`sk_test_...`) and the **Publishable key** (`pk_test_...`).

### Step 3 — Push this repo to GitHub

Option A — upload in the browser:
1. Create a new repository (e.g. `entra-ticketing`) on GitHub. Do **not** add a README (we already have one).
2. On the repo page click **uploading an existing file** and drag the ENTIRE contents of this folder (all files and subfolders) in, then **Commit changes**.

Option B — command line:
```bash
cd entra-ticketing
git init -b main
git add -A
git commit -m "ENTRA v1 — ticketing platform"
git remote add origin https://github.com/<your-user>/entra-ticketing.git
git push -u origin main
```

### Step 4 — Import into Vercel and set environment variables

1. [vercel.com](https://vercel.com) → **Add New → Project** → import `entra-ticketing`. Vercel auto-detects the static `public/` dir and the `api/` functions. Leave everything default.
2. Before deploying, open **Environment Variables** and add ALL of these (Production + Preview):

| Name | Value | Where to get it |
|---|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_...` | Stripe → Developers → API keys |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` | Step 6 below (add a placeholder now, replace after) |
| `SUPABASE_URL` | `https://xxxx.supabase.co` | Supabase → Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | `eyJhbGci...` | Supabase → Settings → API (service_role) |
| `PLATFORM_FEE_PERCENT` | `3.5` | your fee model |
| `PLATFORM_FEE_FIXED_SEN` | `200` | RM 2.00 flat, in sen |
| `QR_SIGNING_SECRET` | any random 64 hex chars | `openssl rand -hex 32` |

3. Click **Deploy**. Your site is now live at `https://<project>.vercel.app`.

### Step 5 — Point the frontend at your keys

Edit **`public/assets/config.js`** and paste:
- `SUPABASE_URL` (same as above)
- `SUPABASE_ANON_KEY` (the **anon public** key — NOT the service_role key)
- `STRIPE_PUBLISHABLE_KEY` (`pk_test_...`)

Commit + push — Vercel redeploys automatically. (The page shows a friendly warning banner until this is done.)

### Step 6 — Stripe webhook

1. Stripe Dashboard → **Developers → Webhooks → Add endpoint**.
2. Endpoint URL: `https://<project>.vercel.app/api/webhook-stripe`
3. Select events: `account.updated`, `checkout.session.completed`, `checkout.session.expired`, `charge.refunded`, `payout.paid`.
4. Copy the **Signing secret** (`whsec_...`) → Vercel → Environment Variables → update `STRIPE_WEBHOOK_SECRET` → **Redeploy**.

Local dev alternative:
```bash
npm i -g vercel
vercel dev                                # serves public/ + api/ on :3000
stripe listen --forward-to localhost:3000/api/webhook-stripe
```

### Step 7 — End-to-end test

1. **Merchant onboarding**: open your site → **Sign in → Create account → Organizer** → on the dashboard create your organization → the Stripe Connect onboarding appears inline (Embedded Components) → complete it with test data. The `account.updated` webhook flips `charges_enabled` to true (refresh the dashboard).
2. *(Optional now)* Run `supabase/04_seed.sql` for 3 demo events. Note: the seed org has no real Stripe account — to buy seed tickets, either onboard it via its dashboard or point it at a test account you control.
3. **Create + publish an event** from **New event** (tiers, fee mode, etc.).
4. **Buy**: open the event page → pick tiers → checkout with card **`4242 4242 4242 4242`**, any future expiry, any CVC. On success you land on `ticket.html` which polls until the webhook mints your signed QR passes (a few seconds).
5. **Ledger**: sign up a second account as a customer, or just check the merchant dashboard stats — the sale + platform fee + Stripe fee rows are written automatically.
6. **Scan**: open `https://<project>.vercel.app/merchant/scanner.html` as the merchant (or a staff account — Step 8) → scan the QR → green **VALID** → scan again → orange **DUPLICATE** with the first scan time.
7. **Admin portal**: create yourself an admin (Step 8) → `/admin/index.html` → KPIs, organizer table, kill-switch, reconciliation.

### Step 8 — Roles: staff & admin provisioning

Roles are protected; they can only be granted with the **service_role / SQL** (run in Supabase SQL Editor):

```sql
-- promote someone to platform admin
update public.profiles set role = 'admin' where email = 'you@yourco.com';

-- create a gate-staff account for an existing user
update public.profiles set role = 'staff' where email = 'gatekeeper@yourco.com';
```
After this, those users sign in at `/login.html` and are routed automatically (admin → admin portal, staff → scanner).

### Go-live checklist (production)

- [ ] Stripe: switch to live keys (`sk_live_`, `pk_live_`) in Vercel env + `config.js`, create a LIVE webhook endpoint.
- [ ] Supabase: re-enable "Confirm email" if you want verified buyers.
- [ ] Set `Authentication → URL Configuration → Site URL` to your production domain.
- [ ] Verify your platform business details with Stripe (Connect goes live).
- [ ] Consider a Supabase cron / external pinger to hit the sweeper — the 10-minute expiry also runs on every webhook and every checkout attempt, which is enough at v1 volume.

---

## How overselling is prevented (the interesting bit)

`create_pending_order` (supabase/03_functions.sql) is a single Postgres transaction: it locks the tier rows (`FOR UPDATE`), checks `available_qty >= qty`, moves stock to `reserved_qty`, and stamps a 10-minute `expires_at`. If any tier is short, everything rolls back — no phantom holds. `expire_stale_orders` sweeps expired locks and restocks automatically (runs on every webhook + checkout attempt). If a buyer completes payment after their lock expired, `fulfill_order` re-reserves stock if still available, or the webhook **auto-refunds** them — you can never sell one seat twice or keep money for an undeliverable ticket.

## Design language

ENTRA brand: **Space Grotesk Bold** with tight tracking; palette **Midnight** `#120B3A`, **Signal** `#FF4F5E`, **Volt** `#E8FF5A`, **Paper** `#FFFFFF`, lavender `#B9B2F0`; the ticket mark (entry chevron + tear-off perforation) echoes through ticket stubs and the neon-on-black UI.
