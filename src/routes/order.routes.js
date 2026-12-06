// src/routes/order.routes.js

const express = require("express");

const router = express.Router();

const {
  createOrder,
  getAllOrders,
  getUserOrders,
  getOrderById,
  updateOrderStatus,
  getOrderByIdAdmin,
  exportOrdersCSV,
  cancelOrder,
  requestReturn,
  downloadInvoice,
  getPaymentConfig,
  createRazorpayOrder,
  verifyRazorpayPayment,
  refundPayment,
  getPaymentAnalytics,
} = require("../controllers/order.controller");

const { protect, requireRole } = require("../middlewares/auth.middleware");
const customerAccess = [protect, requireRole("user", "customer")];

const {
  adminAuth,
} = require("../middlewares/admin.middleware");

/* ======================================================
   USER ROUTES
====================================================== */

/* CREATE ORDER */
router.post(
  "/",
  ...customerAccess,
  createOrder
);

/* MY ORDERS */
router.get(
  "/my",
  ...customerAccess,
  getUserOrders
);

/* SINGLE ORDER */
router.get(
  "/:id",
  ...customerAccess,
  getOrderById
);

/* CANCEL ORDER */
router.put(
  "/:id/cancel",
  ...customerAccess,
  cancelOrder
);

/* RETURN ORDER */
router.put(
  "/:id/return",
  ...customerAccess,
  requestReturn
);

/* DOWNLOAD INVOICE */
router.get(
  "/:id/invoice",
  ...customerAccess,
  downloadInvoice
);

/* ======================================================
   RAZORPAY
====================================================== */

router.get("/razorpay/config",...customerAccess,getPaymentConfig);

/* CREATE PAYMENT ORDER */
router.post(
  "/razorpay/create",
  ...customerAccess,
  createRazorpayOrder
);

/* VERIFY PAYMENT */
router.post(
  "/razorpay/verify",
  ...customerAccess,
  verifyRazorpayPayment
);

/* ======================================================
   ADMIN ROUTES
====================================================== */

/* EXPORT CSV */
router.get(
  "/export/csv",
  adminAuth,
  exportOrdersCSV
);

/* PAYMENT ANALYTICS */
router.get(
  "/analytics/payments",
  adminAuth,
  getPaymentAnalytics
);

/* SINGLE ORDER */
router.get(
  "/admin/:id",
  adminAuth,
  getOrderByIdAdmin
);

/* ALL ORDERS */
router.get(
  "/",
  adminAuth,
  getAllOrders
);

/* UPDATE STATUS */
router.put(
  "/:id/status",
  adminAuth,
  updateOrderStatus
);

/* BACKWARD SUPPORT */
router.put(
  "/:id",
  adminAuth,
  updateOrderStatus
);

/* MANUAL REFUND */
router.post(
  "/refund",
  adminAuth,
  refundPayment
);

module.exports = router;