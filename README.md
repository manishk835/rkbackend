# RKFashion House — marketplace API

Node.js / Express / MongoDB backend for the RKFashion House storefront, seller workspace and Super Admin tools.

## Local setup

1. Install dependencies: `npm ci --legacy-peer-deps`.
2. Copy `.env.example` to `.env`.
3. Configure a MongoDB replica-set URI. Checkout uses MongoDB transactions.
4. Configure frontend origin, authentication secrets and any required service credentials.
5. For online checkout, configure Razorpay **test** credentials only: `RAZORPAY_MODE=test`, an `rzp_test_` Key ID, Key Secret and Webhook Secret.

Start locally with `npm run dev`.

## Validation

```bash
npm run check
npm test
```

## Payment safety

- Razorpay order creation is backend-only.
- Payment signatures and raw-body webhook signatures are verified server-side.
- A payment is marked paid only after provider capture verification and amount/currency/order matching.
- Webhook event IDs are persisted for deduplication.
- Live Razorpay credentials are intentionally rejected.
- Never commit secrets or expose private Razorpay credentials to the frontend.

## Staging and launch

Follow [docs/STAGING_AND_LAUNCH.md](docs/STAGING_AND_LAUNCH.md) for environment setup, webhook configuration, the test matrix and remaining launch gates.

Passing syntax/tests is not equivalent to hosted browser, MongoDB transaction, Razorpay webhook, refund or payout verification. Keep live payments disabled until every launch gate is signed off.
