# Authentication and authorization

## Roles and source of truth

- Customer accounts are stored with the legacy database role `user` for compatibility; API responses expose this as `customer`.
- Sellers are created through `POST /api/marketplace/seller/apply`. Applications remain customer accounts with `sellerStatus=pending` until an administrator approves them.
- Approval changes the server-side user role to `seller`; seller dashboard routes additionally require `sellerStatus=approved`.
- Super Admin is stored as `admin` and exposed in the admin portal as `super_admin`. There is no public admin registration endpoint.
- A role submitted by a browser is never used to grant access. Middleware reloads the user from MongoDB for every protected request.

## Customer and seller endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/auth/csrf` | Bootstrap a CSRF token |
| POST | `/api/auth/register` | Start customer registration and email OTP verification |
| POST | `/api/auth/verify-otp` | Verify registration OTP |
| POST | `/api/auth/login` | Customer login |
| POST | `/api/auth/seller-login` | Approved seller login |
| POST | `/api/auth/logout` | Revoke current account sessions |
| GET | `/api/auth/me` | Current authenticated account |
| PUT | `/api/auth/update` | Update allow-listed profile fields |
| POST | `/api/auth/forgot-password` | Request password reset OTP |
| POST | `/api/auth/verify-reset-otp` | Verify password reset OTP |
| POST | `/api/auth/reset-password` | Set a new password |
| PUT | `/api/auth/change-password` | Change password for authenticated account |
| POST | `/api/marketplace/seller/apply` | Submit seller application |

Registration OTP and password-reset OTP are emailed. SMS delivery is not configured; the API does not print OTPs to logs.

## Super Admin endpoints

- `POST /api/admin/login` authenticates only a database account with role `admin`.
- `GET /api/admin/me` returns a safe Super Admin profile.
- `POST /api/admin/logout` revokes active admin sessions.
- Existing admin user-management endpoints list and block/unblock customer accounts.
- Seller applications are reviewed through `/api/marketplace/admin/sellers` and `PATCH /api/marketplace/admin/sellers/:id/status` (approved, rejected, suspended).

There is intentionally no public endpoint to create an admin or promote a customer to admin. Provision the first Super Admin through a trusted, one-time database/operations procedure and rotate the initial credentials immediately.

## Session and CSRF contract

- Customer and seller sessions use an HTTP-only `token` cookie with an 8-hour JWT lifetime.
- Super Admin sessions use a separate HTTP-only `admin_token` cookie with a 4-hour lifetime.
- Session JWTs are checked against the current MongoDB role, account status and `tokenVersion`; logout and password changes increment `tokenVersion`.
- The CSRF token is stored in a readable `rk_csrf` cookie. Send the same value in the `X-CSRF-Token` header for state-changing cookie-authenticated requests. Fetch `GET /api/auth/csrf` to obtain it. For compatibility with existing browser screens, the API also accepts requests with the exact configured `FRONTEND_URL` origin and `Sec-Fetch-Site: same-site|same-origin`; untrusted origins are rejected.
- Send browser requests with credentials enabled (`credentials: "include"`).
- Bearer-token clients that do not use authentication cookies are not subject to cookie CSRF checks.

Example browser bootstrap:

```js
const response = await fetch("/api/auth/csrf", { credentials: "include" });
const { csrfToken } = await response.json();
// Keep csrfToken in memory and send X-CSRF-Token on cookie-authenticated mutations.
```

## Production requirements

- Set a high-entropy `JWT_SECRET`, `FRONTEND_URL`, `EMAIL_USER`, and `EMAIL_PASS`.
- Serve API and frontend over HTTPS. Secure cookies are enabled automatically in production.
- Configure exact CORS origin(s), do not use wildcard origins with credentials.
- Configure a real email provider and verify delivery, bounce handling and rate limits.
- Enable Super Admin 2FA, verify recovery procedures, then set `ADMIN_REQUIRE_2FA=true` in production to enforce it at login.
- Provision the initial Super Admin out-of-band. Never add admin role to public registration payloads.
- Review reverse-proxy trust settings before deployment; the app currently trusts one proxy hop.
