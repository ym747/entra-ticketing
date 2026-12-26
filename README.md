# ENTRA

Ticketing for live events. [entra.sbs](https://entra.sbs)

Three separate areas on one domain, each with its own sign-in:

| Who | Where | What they do |
|---|---|---|
| Buyers | `/`, `/discover`, `/event`, `/ticket` | Choose seats, buy tickets, get a PDF with QR and code |
| Merchants | `/merchant/*`, `/scanner` | Create events, sell, scan, see their money. Owner, manager, finance and gate staff each have their own sign-in |
| Your team | `/admin` | Approve merchants, set prices, handle leads |

**Built with** plain HTML and JavaScript, Supabase (database, sign-in, pictures), Stripe (Connect, Billing, Identity), Resend (email) and Vercel (hosting).

## Go live, in this order

Push to GitHub **last**, when everything below is ready.

### 1. Supabase
1. **SQL Editor:** paste all of `supabase/RUN_THIS_IN_SUPABASE.sql` and press Run. If it warns about destructive operations, that is the script replacing its own functions, so confirm. It is safe to run again.
   If the first version of ENTRA is already in this database and the SQL stops with an error, run `supabase/migrations/000_reset_legacy.sql` first. **It deletes the old tables.**
2. **Authentication > URL Configuration:** Site URL `https://entra.sbs`. Add the redirect URL `https://entra.sbs/**`.
3. **Authentication > Sign In / Providers > Email:** keep Confirm email **on**. It is what stops a stranger from signing up with your admin address. Set the minimum password length to 10.
4. **Authentication > Sign In / Providers > Google:** switch it on and copy the callback URL it shows. You need it in step 2.
5. **Authentication > Multi-Factor:** TOTP (authenticator app) on.
6. **Project Settings > API Keys:** copy the project URL, the publishable key and a secret key.

### 2. Google sign-in
In [Google Cloud](https://console.cloud.google.com), open Google Auth Platform and fill in Branding and Audience (External, then publish). Under Clients, create a **Web application**:
- Authorized JavaScript origin: `https://entra.sbs`
- Authorized redirect URI: the callback URL from Supabase

Paste the client ID and secret into Supabase > Google.

### 3. Resend
1. Add the domain `entra.sbs`. Copy the DNS records it shows into Spaceship > Launchpad > **Advanced DNS**. Leave the two `spacemail.com` MX records as they are. Wait for Verified.
2. Create an API key.
3. In Supabase > Authentication > Email > SMTP Settings, switch on custom SMTP: host `smtp.resend.com`, port `465`, username `resend`, password = the API key, sender `support@entra.sbs`. Without this Supabase only emails your own team, two an hour.
4. In Supabase > Authentication > Rate Limits, raise emails per hour before a big launch.

### 4. Spacemail
Spaceship > Launchpad > **Spacemail Manager**, the three dots next to the mailbox `yugendran1@entra.sbs`, **Set aliases**: add `ticket`, `merchant`, `support` and `legal`, so replies reach you.

### 5. Stripe (sandbox first)
1. Open your sandbox and start **Connect**. Choose the **platform** model: sellers collect payments directly and pay Stripe's fees.
2. Start **Identity** if your account offers it. If not, you check IDs by hand in the admin console.
3. Copy the test **secret key**. That is the only Stripe value you need. ENTRA makes the Premium prices, the customer portal and the webhooks itself.

### 6. Vercel
1. Settings > Environment Variables: add everything under "needed" in `.env.example`.
2. Settings > Domains: `entra.sbs` is the main address, and `www.entra.sbs` redirects to it. Not the other way round, because Stripe does not follow redirects. Vercel makes the SSL certificate by itself.

### 7. GitHub
Push this folder. Vercel deploys it.

### 8. Finish in the admin console
1. Open `/admin/login`, choose New account, and use an address from `ADMIN_EMAILS`. Set up your code app.
2. Open **Setup check** and press **Connect Stripe messages**.
3. Every line should say Ready, Test mode or Waiting.

### 9. Try it with test money
1. Sign up at `/merchant/login` with another email, pick Premium, and pay with card `4242 4242 4242 4242`.
2. Connect Stripe. The setup page shows the test details to type.
3. Approve that merchant in `/admin`.
4. Publish an event and buy a ticket with the same test card.
5. Scan the ticket twice at `/scanner`. The second scan is refused.
6. Put the phone in flight mode and scan another ticket. It still works, and the scan is sent when the signal is back.
7. Open Ledger in the merchant dashboard. The order shows every fee.

## From test to real money
1. Move Vercel to **Pro**. The free plan is for personal projects only. Consider Supabase Pro too: the free plan pauses when idle and has no backups.
2. Finish activating your Stripe account, and Connect, in live mode.
3. Run `supabase/GO_LIVE_clear_test_data.sql` once.
4. Replace `STRIPE_SECRET_KEY` in Vercel with the live key and redeploy.
5. In `/admin` > Setup check, press **Connect Stripe messages** again.
6. Ask your merchants to connect Stripe again. Test accounts do not work with real money.
7. Have a lawyer read `/legal`, and check that the company name matches your registration. When the wording changes, change the version in `public/legal.html` and `TERMS_VERSION` in `lib/server.js` together. Everyone is then asked to accept again.

## How the money moves

ENTRA uses Stripe Connect **direct charges** (`lib/connect.js`).

```
buyer pays RM 62.12  ->  merchant's own Stripe account
                            - RM 2.87  Stripe's card fee
                            - RM 4.25  ENTRA's cut (application fee)
                            = RM 55.00 stays with the merchant
```

- The merchant pays Stripe's fees, and answers for refunds and chargebacks.
- ENTRA's cut comes from the merchant's contract, custom price or plan, in that order: `org_fee_rate` in `003_roles_plans.sql`.
- Each event decides who pays the fees: buyers, as one named line, or the merchant.
- The ledger (`org_ledger` in `004_reports_permissions.sql`) keeps each order exact: paid, Stripe, ENTRA, refunds, disputes, what is left, and the bank payout that carried it.
- Change plan prices in `/admin` > Plans. The website follows.

## Where things are

| Folder | What is inside |
|---|---|
| `api/` | 8 Vercel functions. `checkout` sells, `webhook-stripe` listens, `merchant` and `admin` are the two consoles |
| `lib/` | Shared server code: `connect` (Stripe accounts), `orders` (tickets, refunds, disputes), `payouts`, `seats`, `billing` (Premium), `webhooks`, `email`, `pdf`, `consent` |
| `public/` | The website. `assets/pages/` has one script per page, `assets/seats.js` is the seat picker, `assets/gate.js` and `scanner-sw.js` make the scanner work without a signal |
| `styles/site.css` | The design. After changing a class run `npm run css` |
| `supabase/migrations/` | The database. `RUN_THIS_IN_SUPABASE.sql` is 001 to 004 in one file |

## Safety

- **No overselling:** every sale locks the event row first, so two people cannot get the last seat. A numbered seat is also a primary key in `seat_claims`, so the database itself refuses a second owner.
- **Row level security** is on for every table, and browsers cannot write to any of them.
- **Two-step sign-in** is required for merchants, staff and admins, and checked on the server for every request.
- **Payment pages:** only a page ENTRA made can turn an order into tickets.
- **Secrets** live in Vercel. The webhook secrets live in a table only the server can read.
- **Terms:** nobody gets an account without accepting them, and merchants also accept the ENTRA Merchant Sales Agreement. `consents` keeps the documents, version, time and network address. The server refuses anyone who has not accepted the current version.
- **Offline scanning:** the phone keeps shortened fingerprints of the tickets, never the QR or the code. Two phones that are both offline cannot see each other, so give each door its own ticket types.

## Not included yet

Shown on the site as coming mid 2027: API, webhooks for merchants, white-label. Also not built: waitlists, ticket transfers, reminder emails, refunding part of an order from the dashboard, LHDN e-Invoice, auto dialer, Chinese and Tamil letters inside PDF tickets.
