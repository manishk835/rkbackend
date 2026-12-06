// scripts/expirePendingCheckouts.js
// Run from a scheduler every 5 minutes. Never expires COD orders.
require("dotenv").config();

const mongoose = require("mongoose");
const Razorpay = require("razorpay");
const connectDB = require("../src/config/db");
const Order = require("../src/models/Order");
const Product = require("../src/models/Product");
const Coupon = require("../src/models/Coupon");
const OrderItem = require("../src/models/MarketplaceModels").OrderItem;
const { Payment, ProductVariant, Inventory } = require("../src/models/MarketplaceModels");
const { isRazorpayTestMode } = require("../src/services/razorpay.security");

const EXPIRY_MINUTES = Math.max(15, Number(process.env.CHECKOUT_EXPIRY_MINUTES) || 30);
const BATCH_SIZE = 100;

async function providerHasCapturedPayment(order, razorpay) {
  if (!order.razorpay?.orderId) return false;
  try {
    const providerOrder = await razorpay.orders.fetch(order.razorpay.orderId);
    return Number(providerOrder.amount_paid || 0) > 0 || providerOrder.status === "paid";
  } catch (error) {
    // Fail closed: if Razorpay cannot be queried, keep stock reserved for manual reconciliation.
    console.error("Could not verify provider order; leaving checkout untouched:", order._id, error.message);
    return true;
  }
}

async function expireOne(order, razorpay) {
  if (await providerHasCapturedPayment(order, razorpay)) return "provider-paid-or-unavailable";

  const session = await mongoose.startSession();
  let expired = false;
  try {
    await session.withTransaction(async () => {
      const current = await Order.findOne({
        _id: order._id,
        paymentMethod: "RAZORPAY",
        status: "Pending",
        paymentStatus: { $in: ["INITIATED", "FAILED"] },
        stockRestoredAt: { $exists: false },
      }).session(session);

      if (!current) return;

      const now = new Date();
      const result = await Order.updateOne(
        {
          _id: current._id,
          status: "Pending",
          paymentStatus: { $in: ["INITIATED", "FAILED"] },
          stockRestoredAt: { $exists: false },
        },
        {
          $set: { status: "Cancelled", paymentStatus: "FAILED", stockRestoredAt: now },
          $push: {
            statusHistory: { status: "Cancelled", note: "Unpaid checkout expired; inventory released", updatedAt: now },
            paymentLogs: { event: "checkout.expired", payload: { expiryMinutes: EXPIRY_MINUTES, expiredAt: now } },
          },
        },
        { session }
      );

      if (!result.modifiedCount) return;

      for (const item of current.items || []) {
        const product = await Product.findOneAndUpdate(
          { _id: item.productId, "variants.sku": item.variantSku },
          { $inc: { "variants.$.stock": Number(item.quantity), totalStock: Number(item.quantity) } },
          { new: true, session }
        );
        if (!product) throw new Error(`Cannot restore stock for order ${current._id}, product ${item.productId}, SKU ${item.variantSku}`);

        const variant = product.variants.find((entry) => entry.sku === item.variantSku);
        await ProductVariant.updateOne(
          { product: item.productId, sku: item.variantSku },
          { $set: { stock: variant.stock, isActive: variant.isActive !== false } },
          { upsert: true, session }
        );
        await Inventory.updateOne(
          { product: item.productId, variantSku: item.variantSku },
          { $set: { seller: product.seller, available: variant.stock } },
          { upsert: true, session }
        );
      }

      if (current.coupon) {
        await Coupon.updateOne(
          { _id: current.coupon, usedCount: { $gt: 0 } },
          { $inc: { usedCount: -1 } },
          { session }
        );
      }

      await Payment.updateMany(
        { order: current._id, provider: "razorpay", status: { $in: ["created", "failed"] } },
        { $set: { status: "failed", failureReason: "Checkout expired before payment capture" } },
        { session }
      );
      await OrderItem.updateMany(
        { order: current._id },
        { $set: { status: "cancelled" } },
        { session }
      );
      expired = true;
    });
    return expired ? "expired" : "already-updated";
  } finally {
    await session.endSession();
  }
}

async function main() {
  if (!isRazorpayTestMode() || !process.env.RAZORPAY_WEBHOOK_SECRET) {
    throw new Error("Checkout expiry requires configured Razorpay test credentials and webhook secret.");
  }
  await connectDB();
  if (mongoose.connection.readyState !== 1) throw new Error("MongoDB is not connected.");

  const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
  });
  const cutoff = new Date(Date.now() - EXPIRY_MINUTES * 60 * 1000);
  const candidates = await Order.find({
    paymentMethod: "RAZORPAY",
    status: "Pending",
    paymentStatus: { $in: ["INITIATED", "FAILED"] },
    createdAt: { $lte: cutoff },
    stockRestoredAt: { $exists: false },
  }).sort({ createdAt: 1 }).limit(BATCH_SIZE);

  const counts = { scanned: candidates.length, expired: 0, skipped: 0, errors: 0 };
  for (const order of candidates) {
    try {
      const result = await expireOne(order, razorpay);
      if (result === "expired") counts.expired += 1;
      else counts.skipped += 1;
    } catch (error) {
      counts.errors += 1;
      console.error("Checkout expiry failed; transaction rolled back:", order._id, error);
    }
  }
  console.log("Pending checkout expiry result:", counts);
  await mongoose.disconnect();
  if (counts.errors) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error("Pending checkout expiry job failed:", error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
