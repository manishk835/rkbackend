# RKFashion House backend deployment

## Runtime

- Node.js 22 LTS
- Express 5
- MongoDB Atlas or a MongoDB replica set
- Cloudinary account for product/banner media
- Razorpay account for Indian payments

## Local setup

1. Clone the repository and check out `rkfashion-marketplace-backend-20261206`.
2. Install dependencies with `npm ci --legacy-peer-deps`.
3. Copy `.env.example` to `.env` and populate secrets locally.
4. Ensure the MongoDB connection string points to a replica-set deployment. Checkout uses MongoDB transactions; a standalone MongoDB server does not support those transactions.
5. Seed the fashion category tree with `npm run seed:fashion`.
6. Run `npm run sync:marketplace` only when intentionally migrating/synchronizing existing marketplace collections; review the script before running it against production data.
7. Start the API with `npm run dev` or `npm start`.

The category seed is idempotent. It creates only fashion categories and does not create demo products, users, orders or payment records.

## Required environment variables

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Set to `production` in production |
| `PORT` | HTTP port, default 5000 |
| `FRONTEND_URL` | Allowed customer storefront origin |
| `MONGO_URI` | MongoDB replica-set connection string |
| `JWT_SECRET` | High-entropy secret used to sign auth tokens |
| `JWT_EXPIRE` | Token lifetime |
| `CLOUDINARY_CLOUD_NAME` | Cloudinary account name |
| `CLOUDINARY_API_KEY` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Cloudinary API secret |
| `RAZORPAY_KEY_ID` | Server-side Razorpay key ID |
| `RAZORPAY_KEY_SECRET` | Server-side Razorpay secret |
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay webhook signing secret |
| `EMAIL_USER`, `EMAIL_PASS` | SMTP credentials where email delivery is enabled |

Never commit `.env`, production secrets, database URLs, Razorpay secrets or Cloudinary secrets. Configure them in the hosting provider's secret/environment settings.

## Production checklist

- Use a managed MongoDB replica set and restrict network access to the backend.
- Set a long random `JWT_SECRET`; rotate credentials if they were ever exposed.
- Set `NODE_ENV=production`, `FRONTEND_URL` to the exact HTTPS storefront origin and configure HTTPS.
- Configure Razorpay's webhook URL to the deployed `/api/webhook/razorpay` endpoint and set the matching webhook secret.
- Confirm that webhook raw-body handling remains before JSON body parsing in `src/index.js`.
- Configure Cloudinary credentials only on the backend; validate upload type and size.
- Use HTTPS-only cookies in production and verify cross-site cookie settings against the storefront domain.
- Configure platform health checks, logs, backups, alerts and database restore procedures.
- Run the backend syntax workflow and perform authenticated customer, seller, admin, COD, Razorpay test-mode, stock-conflict and webhook replay tests before opening checkout to customers.
- Do not use real payments until Razorpay credentials, webhook signature verification, refunds and reconciliation have been tested end-to-end.

## Deploying the frontend

Set `NEXT_PUBLIC_API_URL` in the Next.js deployment to the public backend origin (without an extra `/api` suffix). Ensure the backend CORS allowlist includes the exact storefront origin. Never put server-only credentials in a `NEXT_PUBLIC_*` variable.
