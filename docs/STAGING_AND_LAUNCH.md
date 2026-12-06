# RKFashion House — staging, checkout and launch runbook

## Current payment safety boundary

The current backend is intentionally **Razorpay test-mode only**. It requires all of:

- `RAZORPAY_MODE=test`
- `RAZORPAY_KEY_ID` beginning with `rzp_test_`
- `RAZORPAY_KEY_SECRET`
- `RAZORPAY_WEBHOOK_SECRET`

The backend does not accept live credentials. Do not remove this restriction or add live credentials as part of staging. No secret belongs in Git, frontend environment variables, screenshots, support tickets, or browser code.

## Environments

Use separate MongoDB databases and Razorpay test credentials for local development and hosted staging. Use HTTPS for hosted staging.

### Backend environment

Copy `.env.example` to the hosting provider's secret environment configuration:

- `NODE_ENV=production` for hosted staging (this controls secure cookies; payment mode remains test)
- `PORT` supplied by the hosting provider
- `FRONTEND_URL` set to the exact frontend origin, with no trailing slash
- `MONGO_URI` set to a MongoDB replica-set connection string; checkout uses MongoDB transactions
- `JWT_SECRET` set to a unique, high-entropy secret
- `RAZORPAY_MODE=test`
- `RAZORPAY_KEY_ID=rzp_test_...`
- `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` set as private secrets

Never use a standalone MongoDB deployment for checkout transactions. Confirm that database indexes have been built before accepting test orders.

### Frontend environment

Copy `.env.example` to the frontend hosting provider. `NEXT_PUBLIC_API_URL` must be the HTTPS backend origin, without a trailing slash. It is public configuration, not a secret.

For cookie-based authentication, host the frontend and API on the same site (for example, `shop.example.com` and `api.example.com`) and configure the exact frontend origin in backend `FRONTEND_URL`. If using unrelated registrable domains, SameSite=Strict cookies will not provide the expected cross-site session; do not work around this by weakening cookie/CSRF protections.

## Razorpay test dashboard setup

1. Activate Test Mode in the Razorpay dashboard.
2. Copy the test Key ID and Key Secret into the backend secret store only.
3. Create a webhook pointing to `https://<backend-host>/api/webhook/razorpay`.
4. Set a long random webhook secret in the dashboard and the exact same value in `RAZORPAY_WEBHOOK_SECRET`.
5. Subscribe to the events handled by this backend:
   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `refund.processed`
   - `refund.failed`
6. Use the dashboard's webhook test facility and confirm the backend receives a 2xx response for a valid signature and rejects an invalid signature.
7. Confirm the webhook route receives the original raw request body. Do not place JSON/body-parsing middleware before the raw webhook middleware.

## Checkout behavior

- The backend recalculates catalog prices, variant availability, shipping, coupon discount and INR total. Never rely on browser totals.
- Shipping is currently ₹49 below a ₹999 subtotal and free at/above ₹999.
- Coupon eligibility and usage are rechecked during order creation.
- COD creates an order and a COD payment ledger record.
- Online payment creates the Razorpay order on the backend. The browser only receives the public test Key ID and provider order details.
- A payment becomes paid only after backend signature validation plus a provider fetch showing a captured payment with the expected provider order, INR currency and exact amount.
- Webhooks are independently signature-verified and deduplicated by provider event ID.
- UPI, cards, net banking, wallets and other payment instruments are displayed by Razorpay Checkout according to the methods enabled for the merchant account. RKFashion must never collect card numbers, CVV, UPI PINs or banking credentials itself.
- Customer order detail is the source to check after a browser dismissal or network interruption. Do not assume a modal success or failure is authoritative.

## Mandatory staging test matrix

Use low-value test orders and test instruments from Razorpay's current documentation/dashboard. Do not use real customer payment credentials.

| Scenario | Expected result |
|---|---|
| COD order | One order, COD payment record, stock reduced once |
| Successful test payment | One paid order after backend verification/webhook |
| UPI, card and net banking | Each supported test instrument completes via Razorpay Checkout |
| Payment failure | Order remains unpaid/failed; no false success page |
| Checkout modal dismissed | Order remains queryable; cart is not cleared as paid |
| Network lost after payment | Refresh order detail; webhook/provider reconciliation resolves status |
| Invalid payment signature | Verification rejected; order not marked paid |
| Wrong amount/currency/provider order | Verification rejected and logged |
| Invalid webhook signature | 4xx response; no order/payment mutation |
| Duplicate webhook event | Idempotent 2xx; no duplicate state transition |
| Two simultaneous checkout requests with same key | Same order returned; no duplicate stock/coupon consumption |
| Two simultaneous payment-init requests | One provider order reused; no duplicate provider orders |
| Coupon expired/limit reached | Order rejected by backend |
| Stock unavailable/variant inactive | Order rejected by backend |
| Customer A reads Customer B order | 404/authorization denial |
| Refund success/failure | Payment ledger reflects provider refund state and refund ID |
| Duplicate capture / capture after cancellation | Recorded for manual refund reconciliation; never silently ignored |

After every test, compare the customer order detail, backend Order document, Payment ledger, Razorpay test dashboard and webhook event ledger. Record the order ID and test result without recording secrets or payment credentials.

## Operational checks still required before any live launch

These are not represented as completed by a successful build:

- Run the full browser end-to-end suite against hosted staging, MongoDB replica set and Razorpay test mode.
- Exercise webhook retries and out-of-order events.
- Configure a scheduler to run `npm run expire:checkouts` every 5 minutes. The job expires unpaid Razorpay orders older than `CHECKOUT_EXPIRY_MINUTES` (minimum 15; default 30), first checks Razorpay for a captured amount, and transactionally releases stock/coupon usage. If the provider cannot be queried, it fails closed and leaves the reservation untouched. Verify this job in staging, including provider timeout, captured-order skip, repeated execution and stock/coupon consistency.
- Reconcile refund states, partial refunds and duplicate/late captures with the Razorpay dashboard.
- Review all dependency audit findings and update vulnerable packages with lockfile changes and CI validation. Do not use blind `npm audit fix --force`.
- Verify admin and seller role isolation, payout/settlement workflows, invoice GST/tax treatment, shipping integrations, cancellation/return policies, privacy policy, terms, refund policy and customer support process.
- Configure production monitoring, backups, alerting, rate limits, log redaction and incident response.
- Obtain a qualified review of GST, consumer-protection, privacy and marketplace compliance obligations.

## Commands

Backend:

```bash
npm ci --legacy-peer-deps
npm run check
npm test
npm start
```

Frontend:

```bash
npm ci --legacy-peer-deps
npm run lint
npm run build
npm start
```

Run the commands in the repository roots. Do not deploy if syntax, tests, lint or build fail. Configure the expiry command as a separate scheduled job; it is not started automatically by the web server.

## Live launch policy

The code in this branch deliberately blocks live Razorpay credentials. A live-payment implementation requires a separately reviewed change, production secrets, a production webhook, verified refund/reconciliation behavior and explicit owner approval after staging sign-off. Do not enable live mode by editing environment variables alone.
