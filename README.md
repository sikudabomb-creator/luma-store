# Luma Store — operations guide

Luma is a single-product storefront with a small Node backend. It runs in one of three payment modes:

| Mode | When | What happens at checkout |
| --- | --- | --- |
| **Demo** | Development, `STRIPE_SECRET_KEY` not set | A clearly labelled demo order is saved to SQLite. No money is taken, no email is sent, nothing goes to a supplier. |
| **Stripe test / live** | Ready: a valid `STRIPE_SECRET_KEY` (`sk_test_...`, `sk_live_...`, restricted `rk_test_...`/`rk_live_...`, or temporary sandbox `rkcs_test_...`), `STRIPE_WEBHOOK_SECRET` set, and in production a live key with an `https://` `APP_URL` | The bag is sent to Stripe hosted Checkout. Stripe collects email, phone, shipping address and card. Paid orders are recorded by webhook (plus a success-page reconciliation check). |
| **Unavailable** | Production without a ready Stripe setup | Checkout is disabled and the store says so. |

If the Stripe setup is incomplete in development, the store shows demo mode. `/admin` lists the exact missing settings under setup status.

## Quick start (development)

```bash
cd luma-store
npm install
npm run dev
```

- Storefront: http://127.0.0.1:5173
- API: http://127.0.0.1:8787
- Owner dashboard: http://127.0.0.1:5173/admin (or http://127.0.0.1:8787/admin)

Use the admin user and password from `.env`. Without Stripe keys, checkout is in demo mode.

## Go live checklist

Recommended order: claim and test the Stripe sandbox, publish the store and connect the domain with HTTPS, then add live Stripe keys and the live webhook. Keep Stripe keys empty or in test mode on the production host until the custom domain works.

### 1. Stripe payments

1. Create a Stripe account at https://dashboard.stripe.com/register and complete business verification.
2. In **Developers → API keys**, copy the **Secret key** (`sk_test_...` or `sk_live_...`) into `STRIPE_SECRET_KEY`. `STRIPE_PUBLISHABLE_KEY` is optional because checkout is hosted by Stripe.
3. Add a webhook endpoint in **Developers → Webhooks**:
   - URL: `https://YOUR-DOMAIN/api/stripe/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`
   - Copy the signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.
4. Restart the server. Checkout turns on only when the key format is valid, `STRIPE_WEBHOOK_SECRET` is set, and in production the key is a live key (`sk_live_` / `rk_live_`) with an `https://` `APP_URL`. `/admin` shows **Stripe live/test checkout is enabled** when ready, or lists the missing items.

Local test mode (Stripe CLI is installed as a dev dependency):

```bash
stripe login           # or: npx stripe login
npm run stripe:listen  # prints a whsec_... secret for .env; keep it running while you test
```

Use Stripe's test card `4242 4242 4242 4242` on the Stripe checkout page. Confirm that the order appears in `/admin` and that the success page shows it.

### Test payments without a Stripe account

The Stripe CLI can create a temporary test sandbox for 7 days with working test keys:

```bash
npx stripe sandbox create --email you@example.com
```

Put `secret_key` into `STRIPE_SECRET_KEY` and `publishable_key` into `STRIPE_PUBLISHABLE_KEY` in `.env`. Get the webhook signing secret with:

```bash
npx stripe listen --print-secret
```

Put that `whsec_...` value into `STRIPE_WEBHOOK_SECRET`, restart, then run `npm run stripe:listen` in its own terminal while you test. Sandbox keys have limits (1,000 requests per key in a 3-day window) and the sandbox expires after 7 days. It cannot take real money. Optional: set `STRIPE_SANDBOX_EXPIRES_AT=YYYY-MM-DD` to show the sandbox expiry date in `/admin`.

### Claim the Stripe sandbox

The sandbox created for this store is temporary (7 days) and starts with a placeholder email. The claim link is in `luma-store/data/stripe-sandbox-claim.txt` (git-ignored). The claim link expires on the date shown in that file.

1. Open the claim link. It goes to Stripe's signup/claim page, with the sandbox details prefilled.
2. Change the email to your real email. Enter your full name and a strong password. Pick your country. Submit the form.
3. If you already have a Stripe account and Stripe offers a sign-in link, sign in and claim the sandbox to that account. Otherwise a new Stripe account is created for you.
4. After the dashboard opens, confirm that the sandbox is claimed. Stripe sends a verification email; verify it.
5. The temporary key (`rkcs_test_...`) works until the expiry date, with sandbox rate limits (1,000 requests per key per 3-day window). After the expiry date, checkout stops until you replace the key.

If the claim link has expired or was lost, create a new sandbox with `npx stripe sandbox create --email you@example.com` and claim its `claim_url` the same way.

### After claiming: use a regular test key

1. In the Stripe Dashboard, turn on **Test mode**.
2. Go to **Developers → API keys**. Copy the secret key (`sk_test_...`; a restricted `rk_test_...` key also works if it has Checkout, Webhook and Refund permissions).
3. Put that key into `STRIPE_SECRET_KEY` in `.env`. Remove `STRIPE_SANDBOX_EXPIRES_AT` (the sandbox warning in `/admin` goes away). Leave `STRIPE_PUBLISHABLE_KEY` unchanged or clear it; hosted Checkout does not need it.
4. In a terminal, run `npx stripe login` and sign in to the claimed account. Then run `npx stripe listen --print-secret`. Put the printed `whsec_...` value into `STRIPE_WEBHOOK_SECRET` if it changed, then run `npm run stripe:listen` while you test.
5. Restart the API (`npm run dev`), open `/admin`, and confirm the setup card says Stripe test checkout is enabled.
6. Test with card `4242 4242 4242 4242`. Confirm the order in `/admin`; refund it in the Stripe Dashboard.

### Switch to live keys

Production refuses test and sandbox keys, so checkout stays off until live keys and a working HTTPS domain are set. Publish the store and connect the domain first (see "Publish with HTTPS and a custom domain" below). Keep Stripe keys empty or in test mode on the host until HTTPS works on your domain. Do not add live keys early: if `APP_URL` is a real-looking domain that is not connected yet, checkout can turn on with a broken return link.

1. Finish the Render deploy and custom domain steps below. Confirm `https://www.YOUR-DOMAIN/` loads with a valid certificate and `/api/health` returns `{"ok":true,...}`.
2. In Stripe, complete **Activate your account**: legal business details, bank account for payouts, tax details, phone/email and identity checks. Wait until Stripe confirms **Live mode** is enabled.
3. In the live Dashboard, go to **Developers → Webhooks → Add endpoint**.
   - Endpoint URL: `https://www.YOUR-DOMAIN/api/stripe/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `charge.refunded`
   - Add the endpoint, then reveal and copy its **Signing secret** (`whsec_...`). This is a different secret from the test-mode listener.
4. In the live Dashboard, go to **Developers → API keys** and copy the live secret key (`sk_live_...` or `rk_live_...`).
5. In Render → **Environment**, set these values:
   - `APP_URL=https://www.YOUR-DOMAIN` (the exact canonical HTTPS origin, e.g. `https://www.lumalampstore.com`; no path, query or trailing slash)
   - `STRIPE_SECRET_KEY` = live secret key
   - `STRIPE_WEBHOOK_SECRET` = live endpoint signing secret
   - `ADMIN_USER`, `ADMIN_PASSWORD` = your dashboard login
   - `RESEND_API_KEY`, `EMAIL_FROM`, `OWNER_EMAIL`, `SUPPORT_EMAIL` = your email settings
6. Save and redeploy. In the Render Shell run `npm run preflight`; it must say **READY**. `/admin` shows **Stripe live checkout is enabled** only when the settings are complete. The store rejects `APP_URL` values that are missing, not HTTPS, localhost, placeholders (such as `.example` or `YOUR-DOMAIN`) or include a path.
7. Place one small live order with your own card, confirm it appears in `/admin` and that Stripe sent the webhook, then refund it in Stripe. Check that the refund webhook marks the order refunded.
8. Remove `STRIPE_SANDBOX_EXPIRES_AT` from any environment that still has it.

Keep `STRIPE_WEBHOOK_SECRET` different for local test mode and production. Never copy your live secret key into a git repository or chat.

Optional `.env` switches:

- `ALLOW_PROMOTION_CODES=true` — buyers can enter Stripe promotion codes on checkout. Totals on the site do not show discounts; Stripe applies them.
- `STRIPE_AUTOMATIC_TAX=true` — Stripe Tax calculates tax on checkout. Enable it in Stripe first and register tax jurisdictions as required.
- `SHIPPING_COUNTRIES=US,CA,GB,AU` — countries offered by Stripe Checkout.
- `APP_URL=https://YOUR-DOMAIN` — **required in production**. It builds Stripe success/cancel links and dashboard links in emails.

### 2. Email (Resend)

1. Create a Resend account at https://resend.com/signup.
2. Verify your sending domain in Resend and add the DNS records it shows. For a first test you can keep `EMAIL_FROM=Luma <onboarding@resend.dev>` and send only to your own Resend account email.
3. Put your API key (`re_...`) into `RESEND_API_KEY`, set `EMAIL_FROM=Luma <hello@yourdomain.com>` and `OWNER_EMAIL=you@yourdomain.com`.
4. Set `SUPPORT_EMAIL` to your real business inbox so policy pages and emails show it.
5. Restart the server. New paid orders queue three emails in `email_outbox`: customer confirmation, owner alert (if `OWNER_EMAIL` is set) and — when you add tracking — shipping confirmation.

Without `RESEND_API_KEY`, emails stay in the outbox as `skipped`. After you add the key and restart, open an order in `/admin` and press **Retry failed emails**.

### 3. Owner dashboard

`/admin` uses HTTP Basic Auth. Set `ADMIN_USER` and a long random `ADMIN_PASSWORD` in `.env`. In production, serve the site over HTTPS so the password is encrypted. If `ADMIN_PASSWORD` is empty, `/admin` returns 503.

From the dashboard you can:

- See setup status, paid revenue, orders to fulfil and demo orders.
- Filter/search orders and open full details (customer, items, totals, timeline, emails, supplier status).
- **Fulfil** a paid order: tracking number is required, carrier and tracking URL are optional (links are built for USPS, UPS, FedEx and DHL). This queues the shipping email.
- **Edit tracking & resend email** after fulfilment if you correct a tracking number.
- Retry supplier dispatch and retry failed/skipped emails.
- **Export CSV** for supplier orders. The export includes all orders, a Refunded column, and neutralizes spreadsheet formulas in customer-entered fields.

Refunds are handled in the Stripe Dashboard. A `charge.refunded` webhook marks full refunds as refunded and records partial refunds (with the refunded amount) while keeping the order fulfillable. Fully refunded orders cannot be fulfilled.

### 4. Supplier dispatch

Luma uses a generic supplier webhook so you can connect any fulfilment partner or automation (Zapier, Make, a private endpoint):

- Set `SUPPLIER_WEBHOOK_URL`, `SUPPLIER_WEBHOOK_SECRET` and optionally `SUPPLIER_NAME`. Both the URL and the signing secret are required; dispatch stays off until both are set.
- When a Stripe payment is confirmed, the server POSTs JSON to that URL:
  - `event: "order.paid"`, `order.orderNumber`, `order.deliveryMethod`, `order.eta`, `order.customer`, `order.shipping`, `order.items[]` (`sku`, `name`, `color`, `bundle`, `includes`, `quantity`), and cent totals.
  - Header `X-Luma-Signature: sha256=<HMAC-SHA256 hex of the raw request body using SUPPLIER_WEBHOOK_SECRET>`.
- A 2xx response marks the order **Sent to supplier** and stores `reference` or `id` from the JSON reply if present. A failed send is shown in `/admin` with a **Retry supplier** button.
- Without a supplier webhook, use **Export CSV** and your supplier's normal order process, then add tracking in `/admin`.

Supplier payloads contain customer PII. Only send them to a supplier you trust over HTTPS.

## Publish with HTTPS and a custom domain (Render)

The store needs a long-running Node server and a persistent disk for SQLite (`/var/data`). Render fits this: Node web service, persistent disk, custom domain and automatic HTTPS. This repository has `render.yaml` (Blueprint) and a `Dockerfile` for container hosts.

### What it costs

- Render web service: plan `0.5c-512mb` (Starter), about US$7/month. The free plan cannot attach a disk and spins down when idle.
- Render persistent disk: 1 GB, about US$0.25/month.
- Domain name: registration and yearly renewal from a registrar (commonly about US$10–25/year for a `.com`; check the registrar).
- HTTPS certificate: included by Render and renewed automatically.
- Stripe: per-transaction fees from Stripe's live pricing.
- Resend: paid or free tier; check current limits.

Prices can change; check Render and the registrar before you pay.

### 1. Put the store code in a Git repository

Render deploys from GitHub, GitLab or Bitbucket. Push `luma-store/` as its own private repository so secrets and local data are not included (`.env` and `data/` are git-ignored; check with `git status` before you push).

```bash
cd luma-store
git init
git add .
git status              # .env and data/ must NOT appear
git commit -m "Initial Luma store"
git branch -M main
git remote add origin https://github.com/YOUR-ACCOUNT/luma-store.git
git push -u origin main
```

### 2. Create the Render service

1. Create or sign in to a Render account at https://dashboard.render.com.
2. Choose **New → Blueprint**, connect the repository, and select the branch. Render reads `render.yaml`.
3. Enter the values it asks for. Leave Stripe keys empty for this first deploy; live keys come later, after HTTPS works on your domain.
   - `APP_URL`: leave blank if the form allows it; otherwise enter `https://luma-store.onrender.com` as a temporary value and correct it after the first deploy.
   - `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`: leave empty for now (see "Switch to live keys" above for the live values).
   - `ADMIN_PASSWORD`: long random password.
   - `RESEND_API_KEY`, `EMAIL_FROM`, `OWNER_EMAIL`, `SUPPORT_EMAIL`: your email settings (can be blank for the first deploy).
4. Confirm the plan (`0.5c-512mb`) and the 1 GB disk at `/var/data`. Render creates the service, builds with `npm ci && npm run build`, starts with `npm start` and checks `/api/health`. Checkout stays unavailable in production until live Stripe values are set, which is expected here.
5. Wait for the deploy to turn **Live**. Open the `*.onrender.com` URL to check the storefront, `/api/health` and `/admin`.
6. Optional: add `SUPPLIER_WEBHOOK_URL` and `SUPPLIER_WEBHOOK_SECRET` under Environment if you use supplier dispatch.
7. Connect your custom domain next. After HTTPS works, set live keys and run `npm run preflight` in the Render Shell to check launch settings.

Without the Blueprint, create a **Web Service** manually with: runtime Node, build `npm ci && npm run build`, start `npm start`, health check `/api/health`, plan `0.5c-512mb`, disk 1 GB at `/var/data`, and the same environment variables (`NODE_ENV=production`, `HOST=0.0.0.0`, `DATA_DIR=/var/data`).

### 3. Connect your custom domain

Buy a domain from a registrar if you do not have one. Check availability first. Names checked for this store: `lumalampstore.com`, `getlumaarc.com`, `lumaarc.store`, `lumaarc.shop` and `lumaarc.co` were available; `lumaarc.com` and `lumahomegoods.com` were registered. Availability can change; confirm at the registrar.

1. In Render, open the web service → **Settings → Custom Domains → Add Custom Domain**.
2. Add `www.YOUR-DOMAIN` (or the apex `YOUR-DOMAIN`). Render offers to add the matching redirect for the other name (for example, apex → www). Pick one canonical name and use it in `APP_URL`.
3. In your registrar's DNS settings, add the records Render shows:
   - `www` → `CNAME` → `YOUR-SERVICE.onrender.com`
   - Apex/root (`@`) → `A` → `216.24.57.1`, or an `ALIAS`/`ANAME`/flattened `CNAME` to `YOUR-SERVICE.onrender.com` if your registrar supports it.
   - Delete old `AAAA` records for the same name so IPv6 lookups do not point elsewhere.
   - Do not change nameservers unless you mean to move DNS hosting.
4. Wait for DNS to propagate, then click **Verify** in Render. Render issues and renews the TLS certificate automatically. HTTPS works when the domain shows the certificate as issued and the lock icon loads.
5. Set `APP_URL=https://www.YOUR-DOMAIN` (the canonical HTTPS origin only, with no path or query) in Render Environment, save, and let Render redeploy. Render redirects HTTP to HTTPS automatically.
6. Add the DNS records Resend shows if you verify your sending domain there. After HTTPS works on your domain, follow "Switch to live keys" above to create the live Stripe webhook at `https://www.YOUR-DOMAIN/api/stripe/webhook` and add live keys.
7. After live keys are set, run `npm run preflight` in the Render Shell and confirm it says READY.

Render domain and DNS details can change; if a value differs, follow the records shown on your Render Custom Domains page.

### 4. Backups and updates

- Orders and the email outbox live in `/var/data/luma.sqlite` on the persistent disk. SQLite runs in WAL mode, so do not copy only `luma.sqlite` while the server is running: recent writes may still be in `luma.sqlite-wal`.
- For a consistent snapshot while the server runs, open the Render Shell and run `npm run backup`. It uses SQLite `VACUUM INTO` and writes `/var/data/backup-YYYYMMDDTHHMMSSZ.sqlite`. Copy the backup off the disk with Render's file tools or your own transfer method, and delete old backups from the disk to save space. Do not commit backups.
- Check the Render Dashboard for disk snapshot or backup options on your plan; enable them if available.
- To deploy an update, push to your repository; Render rebuilds and redeploys automatically. Database migrations run on server start.
- Health check: `GET /api/health` returns `200` with JSON that includes `"ok": true`.
- The disk requires a paid plan; Render free web services cannot keep SQLite data.

Docker hosts: `docker build -t luma-store luma-store`, then run with a persistent volume at `/var/data` and the same environment variables. The image runs as the non-root `node` user and exposes port 8787.

### 5. Local production check

```bash
npm run build
NODE_ENV=production HOST=127.0.0.1 PORT=8788 APP_URL=https://shop.lumalampstore.com \
  STRIPE_SECRET_KEY=sk_live_placeholderkey STRIPE_WEBHOOK_SECRET=whsec_placeholder \
  ADMIN_PASSWORD=long-random-password DATA_DIR=/tmp/luma-prod-data \
  npm run preflight
```

Persistent data lives in `DATA_DIR/luma.sqlite` by default, or `luma-store/data/luma.sqlite` locally (SQLite via Node's built-in `node:sqlite`, Node 22.13+). Back up that file; it holds orders and the email outbox. `.env`, `data/`, `dist/` and `node_modules/` are git-ignored.

## Storefront flow

- **Bag** → **Checkout**: review modal shows delivery choice and order summary. In Stripe mode, **Pay securely with Stripe** redirects to Stripe hosted Checkout. In demo mode, the same button is clearly labelled **Place demo order**.
- **Success page** `/order/success?session_id=...`: reconciles the order with the server, clears the bag and shows the order. Demo orders use `/order/success?demo=LUM-XXXXXXX`.
- **Cancel** returns to `/?checkout=cancelled#shop` and keeps the bag.
- Prices are always calculated on the server from `src/pricing.js`; the browser cannot set prices.
- Product reviews on the site are labelled sample/illustrative content. Replace them with real reviews before making review claims in ads.

## Security notes

- Stripe webhook signatures are verified against the raw request body; event IDs are stored to make retries idempotent.
- Checkout, demo orders and admin endpoints are rate-limited, with extra limits on failed admin sign-ins; state-changing admin POSTs reject cross-origin browser requests.
- Security headers come from Helmet with a restrictive Content Security Policy.
- Customer PII is never returned by the public order lookup (email is masked; full address is not sent).
- Secrets are read from `.env` on the server only. Do not commit `.env`.

## Tests

```bash
npm test
```

The test suite starts the Express app on a random local port with an in-memory SQLite database and mock Stripe, Resend and supplier HTTP servers. It covers checkout payloads, webhook signature checks and idempotency, launch readiness (including sandbox and live key rules), reconciliation, demo orders, admin auth and origin checks, fulfilment, tracking corrections, CSV export safety, full and partial refunds, and email dispatch.
