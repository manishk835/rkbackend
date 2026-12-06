// src/routes/admin.routes.js

const express = require("express");

const router = express.Router();

/* ======================================================
   MIDDLEWARES
====================================================== */

const rateLimit = require(
  "express-rate-limit"
);

const { adminAuth } = require("../middlewares/admin.middleware");
const { requireCsrf } = require("../middlewares/csrf.middleware");
const { requireAdminPermission } = require("../middlewares/admin-permissions.middleware");
const adminMgmt = require("../controllers/admin.management.controller");

/* ======================================================
   CONTROLLERS
====================================================== */

const {
  adminLogin,
  adminLogout,

  enable2FA,
  verify2FA,

  getAdminLogs,

  getAdminDashboard,

  getPendingSellers,
  approveSeller,
  rejectSeller,

  getWithdrawRequests,
  approveWithdraw,
  rejectWithdraw,

  getAllUsers,
  toggleBlockUser,
} = require(
  "../controllers/admin.controller"
);

const {
  getLowStockProducts,
  getPendingProducts,
  approveProduct,
  getAllProductsAdmin,
  deleteProduct,
  toggleProductActive,
} = require(
  "../controllers/product.controller"
);

const {
  getAllOrders,
  adminCancelOrder,
  adminRefundReturn,
} = require(
  "../controllers/order.controller"
);

const {
  getAdminAnalytics,
} = require(
  "../controllers/admin.analytics.controller"
);

/* ======================================================
   🔐 RATE LIMITERS
====================================================== */

const loginLimiter =
  rateLimit({
    windowMs:
      10 * 60 * 1000,

    max: 5,

    standardHeaders:
      true,

    legacyHeaders:
      false,

    message: {
      message:
        "Too many login attempts. Try again later.",
    },
  });

const adminLimiter =
  rateLimit({
    windowMs:
      15 * 60 * 1000,

    max: 200,

    standardHeaders:
      true,

    legacyHeaders:
      false,

    message: {
      message:
        "Too many requests",
    },
  });

/* ======================================================
   🔐 OPTIONAL IP WHITELIST
====================================================== */

const allowedIPs = [
  "127.0.0.1",
  "::1",
];

const ipWhitelist = (
  req,
  res,
  next
) => {

  /* ================= SKIP IN PRODUCTION ================= */

  if (
    process.env.NODE_ENV ===
    "production"
  ) {
    return next();
  }

  const ip =
    req.ip ||
    req.connection
      .remoteAddress;

  if (
    !allowedIPs.includes(
      ip
    )
  ) {
    return res.status(403).json({
      message:
        "Access denied from this IP",
    });
  }

  next();
};

/* ======================================================
   🌐 PUBLIC ROUTES
====================================================== */

/* LOGIN */
router.post(
  "/login",
  loginLimiter,
  adminLogin
);

/* ======================================================
   🔒 AUTH REQUIRED
====================================================== */

router.use(adminAuth, requireCsrf);

/* LOGOUT */
router.post(
  "/logout",
  adminLogout
);

/* CURRENT ADMIN */
router.get(
  "/me",
  (req, res) => {

    return res.json({
      success: true,

      message:
        "Admin authorized",

      admin: { _id: req.user._id, name: req.user.name, email: req.user.email, role: "super_admin", isVerified: req.user.isVerified },
    });
  }
);

/* ======================================================
   🔐 SECURITY LAYER
====================================================== */

router.use(
  adminLimiter,
  ipWhitelist
);

/* ======================================================
   📊 DASHBOARD
====================================================== */

router.get(
  "/dashboard",
  adminMgmt.dashboard
);

/* ======================================================
   📈 ANALYTICS
====================================================== */

router.get(
  "/analytics",
  getAdminAnalytics
);

/* ======================================================
   🔐 2FA
====================================================== */

router.post(
  "/2fa/enable",
  enable2FA
);

router.post(
  "/2fa/verify",
  verify2FA
);

/* ======================================================
   📊 LOGS
====================================================== */

router.get(
  "/logs",
  getAdminLogs
);

/* ======================================================
   👥 USERS
====================================================== */

router.get(
  "/users",
  getAllUsers
);

router.patch(
  "/users/:id/toggle-block",
  toggleBlockUser
);

/* ======================================================
   📦 ORDERS
====================================================== */

router.get(
  "/orders",
  getAllOrders
);

/* ======================================================
   🛍 PRODUCTS
====================================================== */

router.get(
  "/products",
  getAllProductsAdmin
);

router.get(
  "/products/low-stock",
  getLowStockProducts
);

router.get(
  "/products/pending",
  getPendingProducts
);

router.put(
  "/products/:id/approve",
  approveProduct
);

router.put(
  "/products/:id/toggle-active",
  toggleProductActive
);

router.delete(
  "/products/:id",
  deleteProduct
);

/* ======================================================
   🧑‍💼 SELLERS
====================================================== */

router.get(
  "/sellers/pending",
  getPendingSellers
);

router.put(
  "/sellers/:id/approve",
  approveSeller
);

router.put(
  "/sellers/:id/reject",
  rejectSeller
);

/* ======================================================
   💰 WITHDRAW REQUESTS
====================================================== */

router.get(
  "/withdraw-requests",
  getWithdrawRequests
);

router.post(
  "/withdraw/approve",
  approveWithdraw
);

router.post(
  "/withdraw/reject",
  rejectWithdraw
);

/* ======================================================
   EXPORT
====================================================== */


/* SUPER ADMIN CONTROL PLANE — every endpoint is authenticated and permission-guarded */
const guard = permission => requireAdminPermission(permission);
router.get("/control/products", guard("products.manage"), adminMgmt.products);
router.patch("/control/products/:id", guard("products.manage"), adminMgmt.productUpdate);
router.put("/control/products/:id/approve", guard("products.manage"), adminMgmt.productApprove);
router.put("/control/products/:id/reject", guard("products.manage"), adminMgmt.productReject);
router.delete("/control/products/:id", guard("products.manage"), adminMgmt.productRemove);
router.get("/control/inventory", guard("inventory.manage"), adminMgmt.inventory);
router.patch("/control/inventory/adjust", guard("inventory.manage"), adminMgmt.inventoryAdjust);

router.get("/control/categories", guard("categories.manage"), adminMgmt.categories);
router.post("/control/categories", guard("categories.manage"), adminMgmt.categoryCreate);
router.patch("/control/categories/:id", guard("categories.manage"), adminMgmt.categoryUpdate);
router.delete("/control/categories/:id", guard("categories.manage"), adminMgmt.categoryDelete);
router.get("/control/brands", guard("brands.manage"), adminMgmt.brands);
router.post("/control/brands", guard("brands.manage"), adminMgmt.brandCreate);
router.patch("/control/brands/:id", guard("brands.manage"), adminMgmt.brandUpdate);
router.delete("/control/brands/:id", guard("brands.manage"), adminMgmt.brandDelete);

router.get("/control/sellers", guard("sellers.manage"), adminMgmt.sellers);
router.patch("/control/sellers/:id/status", guard("sellers.manage"), adminMgmt.sellerStatus);
router.get("/control/sellers/:id/performance", guard("sellers.manage"), adminMgmt.sellerPerformance);
router.get("/control/customers", guard("customers.manage"), adminMgmt.customers);
router.patch("/control/customers/:id/block", guard("customers.manage"), adminMgmt.customerBlock);

router.get("/control/orders", guard("orders.manage"), adminMgmt.orders);
router.get("/control/orders/:id", guard("orders.manage"), adminMgmt.orderDetail);
router.patch("/control/orders/:id/status", guard("orders.manage"), adminMgmt.orderStatus);
router.post("/control/orders/:id/cancel", guard("orders.manage"), adminCancelOrder);

router.get("/control/finance/summary", guard("finance.read"), adminMgmt.financeSummary);
router.get("/control/finance/payments", guard("finance.read"), adminMgmt.payments);
router.get("/control/finance/withdrawals", guard("payouts.manage"), adminMgmt.withdrawals);
router.patch("/control/finance/withdrawals/:id", guard("payouts.manage"), adminMgmt.withdrawalStatus);
router.get("/control/returns", guard("returns.manage"), adminMgmt.returns);
router.patch("/control/returns/:id", guard("returns.manage"), adminMgmt.returnUpdate);
router.post("/control/returns/:id/refund", guard("returns.manage"), adminRefundReturn);

router.get("/control/coupons", guard("coupons.manage"), adminMgmt.coupons);
router.post("/control/coupons", guard("coupons.manage"), adminMgmt.couponCreate);
router.patch("/control/coupons/:id", guard("coupons.manage"), adminMgmt.couponUpdate);
router.get("/control/banners", guard("website.manage"), adminMgmt.banners);
router.post("/control/banners", guard("website.manage"), adminMgmt.bannerCreate);
router.patch("/control/banners/:id", guard("website.manage"), adminMgmt.bannerUpdate);
router.delete("/control/banners/:id", guard("website.manage"), adminMgmt.bannerDelete);

router.get("/control/permissions", guard("system.manage"), adminMgmt.permissions);
router.get("/control/audit-logs", guard("audit.read"), adminMgmt.auditLogs);
router.get("/control/notifications", guard("system.manage"), adminMgmt.adminNotifications);
router.post("/control/notifications/broadcast", guard("notifications.send"), adminMgmt.broadcast);

module.exports = router;