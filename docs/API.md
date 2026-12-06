# RKFashion API reference
Base prefix /api. Existing authentication uses HttpOnly JWT cookie or Bearer token. Existing customer APIs remain: POST /auth/register, POST /auth/login, GET /auth/me; GET /products, GET /products/category/:category, GET /products/search?q=, GET /products/slug/:slug; GET /cart, POST /cart/add {productId,quantity,variant:{sku,attributes}}, PUT /cart/update {productId,sku,quantity}, DELETE /cart/remove {productId,sku}, DELETE /cart/clear; GET/POST /wishlist; GET/POST /address and PUT/DELETE /address/:id; POST /orders, GET /orders/my, GET /orders/:id, PUT /orders/:id/cancel, /orders/razorpay/create and /verify.

New routes are mounted under /api/marketplace. GET /brands?page=1&limit=20&featured=true returns {success,items,total,page,limit,totalPages}. GET /banners?placement=home-hero returns {success,banners}. GET/PUT /profile reads or updates {dateOfBirth?,gender?,preferences?,marketingOptIn?}. POST /seller/apply accepts {storeName,slug,description?,contactEmail?,contactPhone,gstin?}; GET /seller/orders; PATCH /seller/orders/:id/status accepts {status:Confirmed|Packed|Shipped|Delivered} and scopes updates to the seller's own line items. POST /coupons/validate accepts {code,subtotal} and returns {coupon,discount,subtotalAfterDiscount}; this endpoint validates only, checkout must revalidate and consume limits atomically. GET /products/:productId/reviews returns approved reviews and averageRating; POST the same path accepts {productId,rating,title?,body,orderId?}, creates pending moderation record, and requires delivered order for verified purchase. POST /returns accepts {orderId,productId,variantSku,quantity,reason,details?}; GET /returns/my lists customer returns. Admin POST/PATCH/DELETE /admin/banners manages {title,image:{url},placement,href,startsAt,endsAt}. Admin PATCH /admin/reviews/:id accepts {status:approved|rejected}. Admin GET/PATCH /admin/returns manages return requests. Admin GET /admin/inventory and PATCH /admin/inventory/adjust accepts {productId,sku,quantity,reason}. Admin GET /admin/sellers and PATCH /admin/sellers/:id/status accepts {status:approved|rejected|suspended}.

Existing User, Product (embedded variants/images), Category, Cart, Address, Order, Coupon and Notification models remain. MarketplaceModels.js defines CustomerProfile, Seller, Brand, ProductVariant, Inventory, Payment, Review, ReturnRequest, Banner, Wishlist and OrderItem with unique/lookup indexes. Embedded Product variants and Order item snapshots remain the legacy source of truth; normalized collections require a deliberate backfill/synchronization before relying on them. Never trust client prices/discounts at checkout. Use HTTPS, restrictive CORS, secure HttpOnly cookies, Cloudinary signed uploads, Razorpay signature verification/idempotent webhooks, secret environment variables and database backups.


## Marketplace administration additions
- Admin brand CRUD: `POST /api/marketplace/admin/brands` body `{name,slug,logo?,description?,website?,isFeatured?,isActive?}`; `PATCH /api/marketplace/admin/brands/:id` accepts the same fields optionally; `DELETE /api/marketplace/admin/brands/:id` soft-deactivates the brand.
- Admin payments: `GET /api/marketplace/admin/payments?status=captured&page=1&limit=20` returns persisted Razorpay payment attempts with related order and customer summaries.
- Admin review queue: `GET /api/marketplace/admin/reviews?status=pending&page=1&limit=20`.


## Migration
After setting MONGO_URI, run `npm run seed:fashion` to create the fashion-only category tree. Run `npm run sync:marketplace` once to backfill embedded product variants, stock, historical order line snapshots, Razorpay/COD payment records and legacy user wishlists into the normalized marketplace collections. The migration is idempotent; take a database backup before running it in production.


## Detailed customer and marketplace API contracts

All endpoints are prefixed with `/api`. Protected endpoints accept the existing HttpOnly JWT cookie or `Authorization: Bearer <token>`. JSON endpoints use `Content-Type: application/json`. IDs are MongoDB ObjectIds. List endpoints use `page` and `limit`; limits are bounded by the server.

### Authentication and customer data

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| POST | `/auth/register` | `{name,phone,password}` | Created customer/user |
| POST | `/auth/login` | `{phone,password}` | Authenticated user; JWT is issued using the configured auth mechanism |
| GET | `/auth/me` | Auth required | Current user profile |
| GET / POST | `/address` | GET: none; POST: address fields `{name,phone,address,city,state,pincode,...}` | Address list / created address |
| GET / PUT / DELETE | `/address/:id` | PUT: address fields | Owned address / updated or deleted address |
| PATCH | `/address/:id/default` | No body | Updated default address |
| GET | `/profile` | Auth required | `{success,profile}` |
| PUT | `/profile` | `{dateOfBirth?,gender?,preferences?,marketingOptIn?}` | `{success,profile}` |

### Catalog and search

| Method | Endpoint | Request/query | Success response |
|---|---|---|---|
| GET | `/products` | `category?,filter=featured\|new\|best,sort?,page?,limit?` | Product list or `{products,total,...}` |
| GET | `/products/all` | `category?,brand?,rating?,minPrice?,maxPrice?,available?,sort?,page?,limit?` | `{products,total,page,totalPages,filters}` |
| GET | `/products/search` | `q,page,limit,category?,brand?,rating?,minPrice?,maxPrice?,available?,sort?` | `{success,products,total,pagination:{page,limit,totalPages}}` |
| GET | `/products/category/:category` | `type?,brand?,rating?,minPrice?,maxPrice?,attributes?,available?,sort?,page?,limit?` | `{success,products,total,pagination,filters}` |
| GET | `/products/slug/:slug` | Slug path | Public approved product |
| GET | `/products/id/:id` | Product ID path | `{product}` for active, approved products |

Search and category filters only return active, approved, non-deleted catalog products. Product listing is fashion-only: the catalog root is `fashion`; `subCategory` must be one of the seeded fashion taxonomy slugs. Supported subcategories include men, women, kids, ethnic-wear, western-wear, traditional-indian-wear, casual-wear, formal-wear, sportswear, winter-wear, footwear, sneakers, sandals-slippers, bags-wallets, accessories, watches, jewellery, belts-sunglasses and beauty-accessories.

### Cart and wishlist

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| GET | `/cart` | Auth required | Persisted cart |
| POST | `/cart/add` | `{productId,quantity,variant:{sku,attributes?}}` | Updated persisted cart |
| PUT | `/cart/update` | `{productId,sku,quantity}` | Updated persisted cart |
| DELETE | `/cart/remove` | `{productId,sku}` | Updated persisted cart |
| DELETE | `/cart/clear` | No body | Cleared persisted cart |
| GET | `/wishlist` | Auth required | Persisted wishlist |
| POST | `/wishlist` | `{productId}` | Updated wishlist |
| DELETE | `/wishlist/:productId` | Product ID path | Updated wishlist |
| GET | `/wishlist/check/:productId` | Product ID path | Membership result |

### Orders and payments

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| POST | `/orders` | `{customer:{name,phone,address,city,pincode,...},items:[{productId,quantity,variant:{sku}}],paymentMethod:"COD"\|"RAZORPAY"}` | Created order; server calculates prices and reserves stock |
| GET | `/orders/my` | Auth required; pagination where supported | Customer's order history |
| GET | `/orders/:id` | Auth required | Only the owning customer's order |
| PUT | `/orders/:id/cancel` | No body | Updated cancellation state where eligible |
| PUT | `/orders/:id/return` | `{reason?,details?}` | Return request submitted for review |
| GET | `/orders/:id/invoice` | Auth required | Invoice for the owning customer |
| POST | `/orders/razorpay/create` | Order/payment details accepted by the controller | Razorpay order details |
| POST | `/orders/razorpay/verify` | Razorpay order/payment IDs and signature | Verified payment/order state |
| POST | `/webhook/razorpay` | Raw Razorpay webhook body + signature header | Idempotent webhook acknowledgement |

Never trust client-supplied product prices, discounts, seller identity, payment status or inventory counts. The order service reloads catalog prices and validates the SKU and available quantity server-side. Razorpay capture is confirmed by signature-verified webhook/verification handling.

### Seller APIs

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| POST | `/marketplace/seller/apply` | `{storeName,slug,description?,contactEmail?,contactPhone,gstin?}` | Pending seller application |
| GET | `/products/seller/my-products` | Approved seller auth | Seller-owned products |
| POST | `/products/seller/create` | Fashion product fields, variants and uploaded images | Created pending-review product |
| PUT | `/products/seller/update/:id` | Allowed product fields and optional images | Updated seller-owned product |
| PATCH | `/products/seller/toggle/:id` | No body | Updated active state |
| DELETE | `/products/seller/delete/:id` | Product ID path | Soft-deactivated owned product |
| GET | `/marketplace/seller/orders` | Approved seller auth; pagination | Only this seller's order lines |
| PATCH | `/marketplace/seller/orders/:id/status` | `{status:"Confirmed"\|"Packed"\|"Shipped"\|"Delivered"}` | Updated only this seller's lines |

Seller-created products remain unavailable publicly until approved by an administrator. Product images are uploaded through the configured Cloudinary middleware; clients must not submit Cloudinary secrets.

### Super Admin APIs

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| GET | `/products/admin/all` | Admin auth | Product catalog including moderation state |
| GET | `/products/admin/pending` | Admin auth | Pending products |
| PUT | `/products/admin/approve/:id` | Product ID path | Approved product |
| PUT | `/products/admin/update/:id` | Allowed product fields | Updated product |
| GET | `/marketplace/admin/sellers` | `status?,page?,limit?` | Paginated seller applications |
| PATCH | `/marketplace/admin/sellers/:id/status` | `{status:"approved"\|"rejected"\|"suspended"}` | Updated seller status |
| POST / PATCH / DELETE | `/marketplace/admin/brands`, `/marketplace/admin/brands/:id` | Brand fields | Created/updated/deactivated brand |
| POST / PATCH / DELETE | `/marketplace/admin/banners`, `/marketplace/admin/banners/:id` | Banner fields | Created/updated/deleted banner |
| GET | `/marketplace/admin/payments` | `status?,page?,limit?` | Paginated payment records |
| GET | `/marketplace/admin/reviews` | `status?,page?,limit?` | Review moderation queue |
| PATCH | `/marketplace/admin/reviews/:id` | `{status:"approved"\|"rejected"}` | Moderated review |
| GET / PATCH | `/marketplace/admin/returns`, `/marketplace/admin/returns/:id` | PATCH: `{status,resolution?,adminNote?}` | Return queue / updated request |
| GET | `/marketplace/admin/inventory` | `lowStock?,page?,limit?` | Inventory list |
| PATCH | `/marketplace/admin/inventory/adjust` | `{productId,sku,quantity,reason}` | Updated stock and movement record |

### Standard error handling

Validation failures return HTTP 400 or 422 with a JSON `message`; unauthenticated requests return 401; unauthorized role/ownership requests return 403 or 404; missing resources return 404; stock conflicts return 409; unexpected errors return 500 with a generic production message. Clients must treat non-2xx responses as failures and must not assume a write succeeded unless the API confirms it.


### Seller workspace APIs (approved seller only)

All routes below are mounted under `/api/seller`. Each request requires the authenticated seller role and `sellerStatus=approved`. The server derives the seller ID from the verified session; do not send a seller ID in request bodies.

| Method | Endpoint | Request | Success response |
|---|---|---|---|
| GET / PATCH | `/seller/profile` | PATCH: `{storeName,description,contactEmail,contactPhone,gstin}` | Current or updated seller store |
| GET | `/seller/dashboard` | No body | Seller-scoped product/order KPIs, delivered gross, commission and net earnings |
| GET | `/seller/analytics?year=YYYY` | Year query | Monthly seller-only delivered sales and commission totals |
| GET | `/seller/products` | Pagination where supported | Own product listings |
| GET | `/seller/products/:id` | Product ID | Only an owned product |
| PUT / DELETE / PATCH | `/seller/products/:id` | PUT: allowed product fields; PATCH uses `/toggle` | Updated/soft-deleted own listing; edits return to pending admin review |
| POST | `/seller/upload` | Multipart `images` (max 6, 5 MB each) | Cloudinary image URLs and public IDs |
| GET / PATCH | `/seller/inventory`, `/seller/inventory/adjust` | PATCH: `{productId,sku,quantity,reason}` | Own variant inventory and stock movement |
| GET / PATCH | `/seller/orders`, `/seller/orders/:id/status` | PATCH: permitted next status | Only the seller's own order lines |
| POST | `/seller/orders/:id/cancel` | No body | Cancels only the seller's unshipped lines and restores their stock |
| GET / PATCH | `/seller/reviews`, `/seller/reviews/:id/reply` | PATCH: `{message}` | Reviews for own products; seller reply |
| GET / PATCH | `/seller/returns`, `/seller/returns/:id` | PATCH: `{status:"approved"|"rejected"|"pickup_scheduled",resolution?}` | Own return requests; no direct refund authority |
| GET / PATCH | `/seller/notifications`, `/seller/notifications/:id/read`, `/seller/notifications/read-all` | No body | Only notifications addressed to the current seller |
| GET | `/seller/wallet` | No body | Seller wallet transactions |

Seller product creation is handled by `POST /api/products/seller/create`; all new products are inactive and pending until a Super Admin approves them. Price overrides, discounts and commission values are validated or calculated by the backend. The commission rate is read from the seller's marketplace contract at order creation and snapshotted into each order line. Seller earnings and sales reports aggregate only delivered line items owned by the authenticated seller.


## Super Admin control plane

All endpoints below are mounted under `/api/admin`. They require the dedicated `admin_token` session, an active account with the server-side `admin` role, and CSRF validation for mutations. Control-plane endpoints also pass a server-defined permission guard. Client-supplied roles or permission arrays are ignored.

| Method | Endpoint | Permission | Purpose |
|---|---|---|---|
| GET | `/admin/dashboard` | dashboard.read | Total sales, orders, customers, sellers, products, pending work and 30-day revenue series |
| GET | `/admin/control/products` | products.manage | Search/filter all non-deleted products |
| PATCH | `/admin/control/products/:id` | products.manage | Edit approved product fields |
| PUT | `/admin/control/products/:id/approve` / `reject` | products.manage | Approve or reject seller listings |
| DELETE | `/admin/control/products/:id` | products.manage | Soft-delete listing |
| GET/POST/PATCH/DELETE | `/admin/control/categories` | categories.manage | Category and navigation taxonomy management |
| GET/POST/PATCH/DELETE | `/admin/control/brands` | brands.manage | Brand management |
| GET/PATCH | `/admin/control/inventory`, `/inventory/adjust` | inventory.manage | Inventory visibility and audited stock adjustments |
| GET/PATCH | `/admin/control/sellers`, `/sellers/:id/status` | sellers.manage | Applications, approval, rejection, suspension and reactivation |
| GET | `/admin/control/sellers/:id/performance` | sellers.manage | Delivered sales, units, commission, earnings and top products |
| GET/PATCH | `/admin/control/customers`, `/customers/:id/block` | customers.manage | Customer accounts and order activity aggregates |
| GET/GET/PATCH/POST | `/admin/control/orders`, `/orders/:id`, `/orders/:id/status`, `/orders/:id/cancel` | orders.manage | Filter orders, view payment/return details, advance valid fulfilment transitions and cancel eligible unshipped orders |
| GET | `/admin/control/finance/summary`, `/finance/payments` | finance.read | Payment status, refund totals and delivered-line commission summary |
| GET/PATCH | `/admin/control/finance/withdrawals`, `/finance/withdrawals/:id` | payouts.manage | Review, approve, reject and mark seller payouts paid |
| GET/PATCH/POST | `/admin/control/returns`, `/returns/:id`, `/returns/:id/refund` | returns.manage | Return review, received-item confirmation and provider-confirmed Razorpay refund |
| GET/POST/PATCH/DELETE | `/admin/control/banners` | website.manage | Homepage and category banner management |
| GET/POST/PATCH | `/admin/control/coupons` | coupons.manage | Promotional coupon management |
| GET | `/admin/control/permissions` | system.manage | Server-defined Super Admin permission catalogue |
| GET | `/admin/control/audit-logs` | audit.read | Searchable administrative audit history |
| GET/POST | `/admin/control/notifications`, `/notifications/broadcast` | system.manage / notifications.send | Admin notifications and batched customer/seller announcements |

### Admin role model

The current deployment deliberately supports one privileged role: Super Admin (stored as `role=admin` for compatibility with the existing user schema). Permissions are mapped and checked on the backend. The control plane does not create subordinate administrator accounts or accept editable permissions from the browser; a separate least-privilege admin-user model is required before delegated admin roles can be safely enabled.

### Operational safeguards

- Product removal is a soft delete.
- Seller suspension/rejection revokes existing sessions by incrementing the user's token version.
- Order fulfilment uses valid forward transitions and synchronizes order-line statuses.
- Order cancellation is limited to unshipped orders; a captured Razorpay payment is refunded before stock is restored. Paid non-Razorpay orders require separately confirmed manual refunds.\n- Return refunds are available only after the returned item is marked received; Razorpay must confirm the partial/full refund before inventory is restored and the return is marked refunded. COD/manual refunds are not falsely marked as provider-refunded.
- Inventory adjustments require a product, SKU, non-zero integer delta and reason; each adjustment is recorded.
- Payouts can only be marked paid after approval. Marking paid is an administrative record and must follow actual off-platform bank/UPI transfer confirmation.
- Notification broadcasts are capped at 5,000 recipients per request.


## Indian checkout and Razorpay test payments

### Checkout contract
- `POST /api/orders` requires an authenticated customer and an `Idempotency-Key` header (16–100 characters). Replaying the same key for the same customer returns the original order rather than reserving stock or creating a second order.
- The server reloads every product and active SKU, validates stock and calculates line prices, delivery fee (₹49 below ₹999; free from ₹999), coupon eligibility, discount and final payable amount. Client totals are display-only.
- Coupon preview uses authenticated `POST /api/coupons/validate`; the final coupon validation and usage reservation occur again inside the order transaction.
- COD creates an order and a COD payment ledger entry. Razorpay checkout creates a pending order and a provider payment order separately.
- `GET /api/orders/razorpay/config` reports whether test credentials and webhook secret are configured; the frontend disables Razorpay when unavailable.\n- `POST /api/orders/razorpay/create` reuses a pending provider order and serializes concurrent initializations. It returns only the publishable test key ID.
- `POST /api/orders/razorpay/verify` verifies the HMAC signature with timing-safe comparison and fetches the payment from Razorpay. The order is marked paid only after Razorpay reports `captured` with matching order ID, INR currency and exact amount. Authorized/pending payments are not marked successful.
- `POST /api/webhook/razorpay` consumes raw request bytes before JSON parsing, verifies `X-Razorpay-Signature`, persists webhook event IDs and reconciles captured, authorized, failed and processed-refund events idempotently.
- Payment records are stored in the Payment collection. Order status/payment status and the customer order detail page expose delivery tracking and payment retry for unpaid Razorpay orders.
- Duplicate captured payments for one order are flagged for manual refund reconciliation; the platform does not silently mark them as normal successful orders.

### Test-mode safety
- Razorpay API calls are disabled unless `RAZORPAY_MODE=test`, the key ID begins with `rzp_test_`, and a key secret is configured.
- Set a separate Razorpay test webhook secret and configure the dashboard webhook URL to `/api/webhook/razorpay` with payment.authorized, payment.captured, payment.failed, refund.processed and refund.failed events.
- No live credentials or automatic live-mode switch are included. Never set live credentials in this feature branch. Production payments must remain disabled until staging checkout, webhook retries, duplicate requests, payment failures, refunds and COD order workflows have passed.
- Razorpay Checkout presents the payment instruments enabled for the merchant account, including UPI, cards, net banking and other enabled instruments. The application never collects or stores card/UPI credentials itself.
