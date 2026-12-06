// Seller dashboard API. Every route is scoped to the authenticated, approved seller.
const express = require("express");
const router = express.Router();
const seller = require("../controllers/seller.controller");
const upload = require("../middlewares/upload.middleware");
const { uploadMultipleImages } = require("../controllers/upload.controller");
const { protect, requireRole, approvedSeller } = require("../middlewares/auth.middleware");
const sellerAccess = [protect, requireRole("seller"), approvedSeller];

router.post("/upload", ...sellerAccess, upload.array("images", 6), uploadMultipleImages);
router.get("/profile", ...sellerAccess, seller.getSellerProfile);
router.patch("/profile", ...sellerAccess, seller.updateSellerProfile);
router.get("/dashboard", ...sellerAccess, seller.getSellerDashboard);
router.get("/analytics", ...sellerAccess, seller.getSellerAnalytics);

router.get("/products", ...sellerAccess, seller.getSellerProducts);
router.get("/products/low-stock", ...sellerAccess, seller.getLowStockProducts);
router.get("/products/:id", ...sellerAccess, seller.getSingleSellerProduct);
router.put("/products/:id", ...sellerAccess, seller.updateSellerProduct);
router.patch("/products/:id/toggle", ...sellerAccess, seller.toggleSellerProductStatus);
router.delete("/products/:id", ...sellerAccess, seller.deleteSellerProduct);

router.get("/inventory", ...sellerAccess, seller.getSellerInventory);
router.patch("/inventory/adjust", ...sellerAccess, seller.adjustSellerInventory);

router.get("/orders", ...sellerAccess, seller.getSellerOrders);
router.patch("/orders/:id/status", ...sellerAccess, seller.updateSellerOrderStatus);
router.post("/orders/:id/cancel", ...sellerAccess, seller.cancelSellerOrderItems);

router.get("/reviews", ...sellerAccess, seller.getSellerReviews);
router.patch("/reviews/:id/reply", ...sellerAccess, seller.replySellerReview);

router.get("/returns", ...sellerAccess, seller.getSellerReturns);
router.patch("/returns/:id", ...sellerAccess, seller.updateSellerReturn);

router.get("/notifications", ...sellerAccess, seller.getSellerNotifications);
router.patch("/notifications/read-all", ...sellerAccess, seller.markAllSellerNotificationsRead);
router.patch("/notifications/:id/read", ...sellerAccess, seller.markSellerNotificationRead);

router.get("/wallet", ...sellerAccess, seller.getWalletTransactions);
router.post("/wallet/withdraw", ...sellerAccess, seller.withdrawFromWallet);

module.exports = router;
