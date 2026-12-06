// src/controllers/order.controller.js

const Order = require("../models/Order");
const mongoose = require("mongoose");
const PDFDocument = require("pdfkit");
const User = require("../models/User");
const bcrypt = require("bcryptjs");
const Product = require("../models/Product");
const WalletTransaction = require("../models/WalletTransaction");
const { Payment, ProductVariant, Inventory, ReturnRequest, OrderItem } = require("../models/MarketplaceModels");

const Razorpay = require("razorpay");
const crypto = require("crypto");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

/* ======================================================
   HELPERS
====================================================== */

const syncSkuStock = async (productId, sku) => {
  const product=await Product.findById(productId).select("seller variants");
  const variant=product?.variants?.find(v=>v.sku===sku);
  if(!product||!variant)return;
  await Promise.all([
    ProductVariant.findOneAndUpdate({product:productId,sku},{$set:{stock:variant.stock,isActive:variant.isActive!==false,price:variant.priceOverride}},{upsert:true,new:true}),
    Inventory.findOneAndUpdate({product:productId,variantSku:sku},{$set:{seller:product.seller,available:variant.stock}},{upsert:true,new:true})
  ]);
};

const restoreOrderStock = async (order) => {
  for (const item of order.items || []) {
    const qty=Number(item.quantity)||0;
    if(!qty) continue;
    if(item.variantSku) {
      await Product.updateOne({_id:item.productId,"variants.sku":item.variantSku},{$inc:{"variants.$.stock":qty,totalStock:qty}});
      await syncSkuStock(item.productId,item.variantSku);
    } else {
      await Product.updateOne({_id:item.productId},{$inc:{totalStock:qty}});
    }
  }
};

const reverseSellerEarnings = async (order) => {

  for (const item of order.items) {

    const seller = await User.findById(
      item.seller
    );

    if (!seller) continue;

    const amount =
      item.sellerEarning || 0;

    if (
      seller.walletBalance >= amount
    ) {

      seller.walletBalance -= amount;

      await seller.save();

      await WalletTransaction.create({
        user: seller._id,
        type: "DEBIT",
        amount,
        source: "refund",
        orderId: order._id,
        note: `Refund reversal for order ${order.orderNumber}`,
      });

    }

  }

};

/* ======================================================
   CREATE ORDER
====================================================== */

exports.createOrder = async (req, res) => {
  const changed = [];
  try {
    const { customer, items, paymentMethod } = req.body;
    if (!customer?.name || !/^[6-9]\\d{9}$/.test(customer.phone || "") || !customer?.address || !customer?.city || !/^\\d{6}$/.test(customer.pincode || "")) {
      return res.status(422).json({ success:false, message:"Valid customer name, Indian mobile, address, city and PIN code are required" });
    }
    if (!Array.isArray(items) || !items.length || items.length > 30) return res.status(422).json({success:false,message:"Order must contain 1-30 items"});
    if (!["COD","RAZORPAY"].includes(paymentMethod)) return res.status(422).json({success:false,message:"Invalid payment method"});
    const productIds=items.map(i=>i.productId);
    if (items.some(i=>!mongoose.Types.ObjectId.isValid(i.productId)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>20||typeof i.variant?.sku!=="string"||!i.variant.sku.trim())) return res.status(422).json({success:false,message:"Each item needs a valid productId, quantity (1-20) and variant SKU"});
    const products=await Product.find({_id:{$in:productIds},isActive:true,isApproved:true,isDeleted:{$ne:true}});
    if(products.length!==new Set(productIds).size) return res.status(400).json({success:false,message:"One or more products are unavailable"});
    let subtotal=0;const orderItems=[];
    for(const item of items){
      const product=products.find(p=>String(p._id)===String(item.productId));
      const sku=item.variant.sku.toUpperCase();
      const variant=product.variants.find(v=>v.sku===sku&&v.isActive!==false);
      if(!variant) throw Object.assign(new Error("Selected variant is unavailable for "+(product.title||product.name)),{statusCode:400});
      const price=Number(variant.priceOverride ?? product.price);
      if(!Number.isFinite(price)||price<0) throw Object.assign(new Error("Invalid catalog price"),{statusCode:409});
      const stockUpdate=await Product.updateOne({_id:product._id,isActive:true,isApproved:true,variants:{$elemMatch:{sku,stock:{$gte:item.quantity},isActive:{$ne:false}}}},{$inc:{"variants.$.stock":-item.quantity,totalStock:-item.quantity}});
      if(!stockUpdate.modifiedCount) { for(const x of changed) { await Product.updateOne({_id:x.productId},{$inc:{"variants.$[v].stock":x.quantity,totalStock:x.quantity}},{arrayFilters:[{"v.sku":x.sku}]}); await syncSkuStock(x.productId,x.sku); } return res.status(409).json({success:false,message:"Insufficient stock for "+(product.title||product.name)}); }
      changed.push({productId:product._id,sku,quantity:item.quantity});
      await syncSkuStock(product._id,sku);
      const line=price*item.quantity;subtotal+=line;
      const commission=10,commissionAmount=line*commission/100;
      orderItems.push({productId:product._id,seller:product.seller,title:product.title||product.name,price,quantity:item.quantity,thumbnail:product.thumbnail||product.images?.[0]?.url||"",variantSku:sku,variantName:variant.name||"",size:variant.attributes?.get?.("size")||variant.attributes?.size||"",color:variant.attributes?.get?.("color")||variant.attributes?.color||"",commission,commissionAmount,sellerEarning:line-commissionAmount});
    }
    const shippingFee=subtotal>=999?0:49,totalAmount=subtotal+shippingFee;
    const estimatedDelivery=new Date(Date.now()+5*86400000);
    const order=await Order.create({user:req.user._id,customer,items:orderItems,subtotal,shippingFee,discount:0,totalAmount,paymentMethod,paymentStatus:paymentMethod==="COD"?"PENDING":"INITIATED",status:"Pending",estimatedDelivery,statusHistory:[{status:"Pending",updatedAt:new Date()}]});
    try { await OrderItem.insertMany(order.items.map(i=>({order:order._id,product:i.productId,seller:i.seller,variantSku:i.variantSku,title:i.title,thumbnail:i.thumbnail,quantity:i.quantity,unitPrice:i.price,lineTotal:i.price*i.quantity,status:"placed"}))); }
    catch(syncError) { console.error("Normalized order item sync failed:",syncError); }
    return res.status(201).json(order);
  } catch(error) {
    for(const x of changed) { try { await Product.updateOne({_id:x.productId},{$inc:{"variants.$[v].stock":x.quantity,totalStock:x.quantity}},{arrayFilters:[{"v.sku":x.sku}]}); await syncSkuStock(x.productId,x.sku); } catch(rollbackError) { console.error("Stock rollback failed",rollbackError); } }
    console.error("Create Order Error:",error);
    return res.status(error.statusCode||500).json({success:false,message:error.statusCode?error.message:"Order creation failed"});
  }
};

exports.getUserOrders = async (req, res) => {
  try {

    const orders =
      await Order.find({
        user: req.user._id,
      }).sort({
        createdAt: -1,
      });

    return res.json(orders);

  } catch (error) {

    console.error(
      "User Orders Error:",
      error
    );

    return res.status(500).json({
      message:
        "Failed to fetch orders",
    });

  }
};

/* ======================================================
   ADMIN — GET ALL ORDERS
====================================================== */

exports.getAllOrders = async (req, res) => {
  try {

    const {
      status,
      page = 1,
      limit = 10,
      search,
    } = req.query;

    const filter = {};

    if (status) {
      filter.status = status;
    }

    if (search) {

      const conditions = [];

      if (
        mongoose.Types.ObjectId.isValid(
          search
        )
      ) {

        conditions.push({
          _id: search,
        });

      }

      conditions.push({
        "customer.phone": {
          $regex: search,
          $options: "i",
        },
      });

      filter.$or = conditions;

    }

    const skip =
      (Number(page) - 1) *
      Number(limit);

    const [orders, total] =
      await Promise.all([
        Order.find(filter)
          .populate(
            "user",
            "name phone role"
          )
          .sort({
            createdAt: -1,
          })
          .skip(skip)
          .limit(Number(limit)),

        Order.countDocuments(filter),
      ]);

    return res.json({
      orders,

      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(
          total / limit
        ),
      },
    });

  } catch (error) {

    console.error(
      "Admin Get Orders Error:",
      error
    );

    return res.status(500).json({
      message:
        "Failed to fetch orders",
    });

  }
};

/* ======================================================
   ADMIN — UPDATE STATUS
====================================================== */

exports.updateOrderStatus = async (req, res) => {
  try {

    const { status } = req.body;

    if (!status) {

      return res.status(400).json({
        message:
          "Status is required",
      });

    }

    const order =
      await Order.findById(
        req.params.id
      );

    if (!order) {

      return res.status(404).json({
        message:
          "Order not found",
      });

    }

    const prevStatus =
      order.status;

    order.status = status;
    for (const item of order.items) item.status = status;

    order.statusHistory.push({
      status,
      updatedAt: new Date(),
    });

    /* CREDIT SELLER */

    if (
      status === "Delivered" &&
      prevStatus !== "Delivered"
    ) {

      for (const item of order.items) {

        const seller =
          await User.findById(
            item.seller
          );

        if (!seller) continue;

        await seller.creditWallet({
          amount:
            item.sellerEarning || 0,

          source: "order",

          orderId: order._id,

          note:
            `Earning from order ${order.orderNumber}`,
        });

      }

    }

    await order.save();
    await OrderItem.updateMany({order:order._id},{$set:{status:status==="Pending"?"placed":status.toLowerCase()}});

    return res.json(order);

  } catch (error) {

    console.error(
      "Update Order Error:",
      error
    );

    return res.status(500).json({
      message:
        "Status update failed",
    });

  }
};

/* ======================================================
   ADMIN — SINGLE ORDER
====================================================== */

exports.getOrderByIdAdmin = async (req, res) => {
  try {

    const { id } = req.params;

    if (
      !mongoose.Types.ObjectId.isValid(
        id
      )
    ) {

      return res.status(400).json({
        message:
          "Invalid order id",
      });

    }

    const order =
      await Order.findById(id);

    if (!order) {

      return res.status(404).json({
        message:
          "Order not found",
      });

    }

    return res.json(order);

  } catch (error) {

    console.error(
      "Get Order Admin Error:",
      error
    );

    return res.status(500).json({
      message:
        "Failed to fetch order",
    });

  }
};

/* ======================================================
   EXPORT CSV
====================================================== */

exports.exportOrdersCSV = async (req, res) => {
  try {

    const orders =
      await Order.find().sort({
        createdAt: -1,
      });

    let csv =
      "OrderID,Name,Phone,Total,Status,Date\n";

    orders.forEach((o) => {

      csv += `"${o._id}","${o.customer.name}","${o.customer.phone}","${o.totalAmount}","${o.status}","${o.createdAt}"\n`;

    });

    res.header(
      "Content-Type",
      "text/csv"
    );

    res.attachment(
      "orders.csv"
    );

    return res.send(csv);

  } catch (err) {

    console.error(
      "CSV Export Error:",
      err
    );

    return res.status(500).send(
      "Export failed"
    );

  }
};

/* ======================================================
   CANCEL ORDER
====================================================== */

exports.cancelOrder = async (req, res) => {
  try {

    if (
      !mongoose.Types.ObjectId.isValid(
        req.params.id
      )
    ) {

      return res.status(400).json({
        message:
          "Invalid order id",
      });

    }

    const order =
      await Order.findOne({
        _id: req.params.id,
        user: req.user._id,
      });

    if (!order) {

      return res.status(404).json({
        message:
          "Order not found",
      });

    }

    if (
      order.status ===
      "Cancelled"
    ) {

      return res.status(400).json({
        message:
          "Already cancelled",
      });

    }

    if (
      [
        "Shipped",
        "Delivered",
      ].includes(order.status)
    ) {

      return res.status(400).json({
        message:
          "Order cannot be cancelled now",
      });

    }

    /* REFUND */

    if (
      order.paymentStatus ===
        "PAID" &&
      order.razorpay?.paymentId
    ) {

      try {

        const refund =
          await razorpay.payments.refund(
            order.razorpay.paymentId,
            {
              amount:
                order.totalAmount *
                100,
            }
          );

        order.paymentStatus =
          "REFUNDED";

        order.paymentLogs.push({
          event:
            "refund.processed",
          payload: refund,
        });

      } catch (refundErr) {
        console.error("Refund failed:",refundErr);
        return res.status(502).json({success:false,message:"Refund could not be confirmed. The order remains active; please retry or contact support."});
      }

    }

    /* Restore inventory only after any required refund has succeeded. */
    await restoreOrderStock(order);

    order.status =
      "Cancelled";
    for (const item of order.items) item.status = "Cancelled";

    order.cancelledAt =
      new Date();

    order.statusHistory.push({
      status: "Cancelled",
      updatedAt: new Date(),
    });

    await order.save();
    await OrderItem.updateMany({order:order._id},{$set:{status:"cancelled"}});

    return res.json(order);

  } catch (err) {

    console.error(
      "Cancel Order Error:",
      err
    );

    return res.status(500).json({
      message:
        "Cancel failed",
    });

  }
};

/* ======================================================
   RETURN REQUEST
====================================================== */

exports.requestReturn = async (req,res) => {
  try {
    if(!mongoose.Types.ObjectId.isValid(req.params.id))return res.status(400).json({success:false,message:"Invalid order id"});
    const order=await Order.findOne({_id:req.params.id,user:req.user._id});
    if(!order)return res.status(404).json({success:false,message:"Order not found"});
    if(order.status!=="Delivered")return res.status(400).json({success:false,message:"Returns are accepted only after delivery"});
    const reasonMap={size_issue:"size_issue",damaged:"damaged",wrong_item:"wrong_item",quality_issue:"quality_issue",not_as_described:"not_as_described"};
    const reason=reasonMap[req.body.reason]||"other";
    const requests=[];
    for(const item of order.items||[]){
      const sku=item.variantSku||"DEFAULT";
      const exists=await ReturnRequest.findOne({order:order._id,product:item.productId,variantSku:sku,user:req.user._id,status:{$nin:["rejected","closed"]}});
      if(exists)continue;
      requests.push({order:order._id,user:req.user._id,seller:item.seller,product:item.productId,variantSku:sku,quantity:item.quantity,reason,details:req.body.details||""});
    }
    if(!requests.length)return res.status(409).json({success:false,message:"A return request already exists for this order"});
    const created=await ReturnRequest.insertMany(requests);
    order.isReturnRequested=true;
    order.returnRequestedAt=new Date();
    await order.save();
    return res.status(201).json({success:true,message:"Return request submitted for review",returnRequests:created});
  } catch(error) {
    console.error("Return request error:",error);
    return res.status(500).json({success:false,message:"Return request failed"});
  }
};

exports.downloadInvoice = async (req, res) => {

  try {

    const order = await Order.findById(
      req.params.id
    );

    if (!order) {

      return res.status(404).json({
        message: "Order not found",
      });

    }

    /* ================= PDF INIT ================= */

    const doc = new PDFDocument({
      margin: 50,
    });

    res.setHeader(
      "Content-Type",
      "application/pdf"
    );

    res.setHeader(
      "Content-Disposition",
      `attachment; filename=invoice-${order._id}.pdf`
    );

    doc.pipe(res);

    /* ======================================================
       HEADER
    ====================================================== */

    doc
      .fontSize(26)
      .fillColor("#111")
      .text("RKFashion", {
        align: "left",
      });

    doc
      .fontSize(12)
      .fillColor("#666")
      .text("Premium Fashion Marketplace");

    doc.moveDown(2);

    /* ======================================================
       INVOICE TITLE
    ====================================================== */

    doc
      .fontSize(22)
      .fillColor("#000")
      .text("INVOICE", {
        align: "center",
      });

    doc.moveDown(2);

    /* ======================================================
       ORDER INFO
    ====================================================== */

    doc
      .fontSize(12)
      .fillColor("#000");

    doc.text(`Invoice ID: INV-${order._id.toString().slice(-8).toUpperCase()}`);

    doc.text(`Order ID: ${order._id}`);

    doc.text(
      `Date: ${new Date(order.createdAt).toLocaleDateString()}`
    );

    doc.text(
      `Payment Method: ${order.paymentMethod || "COD"}`
    );

    doc.text(
      `Payment Status: ${order.paymentStatus || "Pending"}`
    );

    doc.moveDown(2);

    /* ======================================================
       CUSTOMER
    ====================================================== */

    doc
      .fontSize(16)
      .text("Billing Details");

    doc.moveDown(0.5);

    doc
      .fontSize(12)
      .text(`Customer: ${order.customer?.name || "Customer"}`);

    doc.text(
      `Phone: ${order.customer?.phone || "-"}`
    );

    if (order.shippingAddress) {

      doc.text(
        `Address: ${[
          order.shippingAddress.addressLine1,
          order.shippingAddress.city,
          order.shippingAddress.state,
          order.shippingAddress.postalCode,
        ]
          .filter(Boolean)
          .join(", ")}`
      );

    }

    doc.moveDown(2);

    /* ======================================================
       ITEMS TABLE
    ====================================================== */

    doc
      .fontSize(16)
      .text("Order Items");

    doc.moveDown();

    const tableTop = doc.y;

    /* TABLE HEADER */

    doc
      .rect(50, tableTop, 500, 25)
      .fill("#f3f3f3");

    doc
      .fillColor("#000")
      .fontSize(11);

    doc.text("Product", 60, tableTop + 8);

    doc.text("Qty", 320, tableTop + 8);

    doc.text("Price", 380, tableTop + 8);

    doc.text("Total", 470, tableTop + 8);

    let position = tableTop + 35;

    /* ITEMS */

    order.items.forEach((item) => {

      const qty = item.quantity || 1;

      const price =
        item.price ||
        item.unitPrice ||
        0;

      const total = qty * price;

      doc
        .fillColor("#000")
        .fontSize(10);

      doc.text(
        item.title ||
        item.name ||
        "Product",
        60,
        position,
        {
          width: 220,
        }
      );

      doc.text(
        qty.toString(),
        330,
        position
      );

      doc.text(
        `₹${price}`,
        380,
        position
      );

      doc.text(
        `₹${total}`,
        470,
        position
      );

      position += 30;

    });

    doc.moveDown(3);

    /* ======================================================
       TOTALS
    ====================================================== */

    const subtotal =
      order.subtotal ||
      order.totalAmount;

    const shipping =
      order.shippingCharge || 0;

    const grandTotal =
      order.totalAmount;

    doc
      .fontSize(12)
      .text(
        `Subtotal: ₹${subtotal}`,
        {
          align: "right",
        }
      );

    doc.text(
      `Shipping: ₹${shipping}`,
      {
        align: "right",
      }
    );

    doc
      .fontSize(16)
      .fillColor("#000")
      .text(
        `Grand Total: ₹${grandTotal}`,
        {
          align: "right",
        }
      );

    doc.moveDown(3);

    /* ======================================================
       FOOTER
    ====================================================== */

    doc
      .fontSize(10)
      .fillColor("#666")
      .text(
        "Thank you for shopping with RKFashion ❤️",
        {
          align: "center",
        }
      );

    doc.text(
      "Support: support@rkfashion.com",
      {
        align: "center",
      }
    );

    doc.end();

  } catch (error) {

    console.error(
      "Invoice Error:",
      error
    );

    return res.status(500).json({
      message: "Invoice generation failed",
    });

  }

};

/* ======================================================
   CREATE RAZORPAY ORDER
====================================================== */

exports.createRazorpayOrder = async (req, res) => {
  try {

    const { orderId } =
      req.body;

    if (
      !mongoose.Types.ObjectId.isValid(
        orderId
      )
    ) {

      return res.status(400).json({
        message:
          "Invalid order ID",
      });

    }

    const order =
      await Order.findById(
        orderId
      );

    if (!order) {

      return res.status(404).json({
        message:
          "Order not found",
      });

    }

    if (
      order.user.toString() !==
      req.user._id.toString()
    ) {

      return res.status(403).json({
        message:
          "Unauthorized",
      });

    }

    if (
      order.paymentStatus ===
      "PAID"
    ) {

      return res.status(400).json({
        message:
          "Order already paid",
      });

    }

    const razorpayOrder =
      await razorpay.orders.create({
        amount:
          order.totalAmount *
          100,

        currency: "INR",

        receipt:
          `rk_${order._id}`,
      });

    // order.paymentStatus =
    //   "INITIATED";

    // await order.save();
    order.paymentStatus = "INITIATED";

    order.razorpay = {
      ...order.razorpay,
      orderId: razorpayOrder.id,
    };
    
    await order.save();
    await Payment.create({order:order._id,user:req.user._id,provider:"razorpay",providerOrderId:razorpayOrder.id,amount:order.totalAmount,currency:"INR",status:"created"});
    return res.json({
      id: razorpayOrder.id,
      amount:
        razorpayOrder.amount,
      currency:
        razorpayOrder.currency,
      key:
        process.env
          .RAZORPAY_KEY_ID,
    });

  } catch (error) {

    console.error(
      "Razorpay Create Error:",
      error
    );

    return res.status(500).json({
      message:
        "Razorpay order failed",
    });

  }
};

/* ======================================================
   VERIFY PAYMENT
====================================================== */

// exports.verifyRazorpayPayment = async (req, res) => {
//   try {

//     const {
//       razorpay_order_id,
//       razorpay_payment_id,
//       razorpay_signature,
//       orderId,
//     } = req.body;

//     const order =
//       await Order.findById(
//         orderId
//       );

//     if (!order) {

//       return res.status(404).json({
//         message:
//           "Order not found",
//       });

//     }

//     if (
//       order.paymentStatus ===
//       "PAID"
//     ) {

//       return res.json({
//         message:
//           "Already verified",
//       });

//     }

//     const body =
//       razorpay_order_id +
//       "|" +
//       razorpay_payment_id;

//     const expectedSignature =
//       crypto
//         .createHmac(
//           "sha256",
//           process.env
//             .RAZORPAY_KEY_SECRET
//         )
//         .update(body)
//         .digest("hex");

//     if (
//       expectedSignature !==
//       razorpay_signature
//     ) {

//       order.paymentStatus =
//         "FAILED";

//       await order.save();

//       return res.status(400).json({
//         message:
//           "Invalid signature",
//       });

//     }

//     order.paymentStatus =
//       "PAID";

//     order.status =
//       "Confirmed";

//     order.razorpay = {
//       orderId:
//         razorpay_order_id,
//       paymentId:
//         razorpay_payment_id,
//       signature:
//         razorpay_signature,
//     };

//     order.statusHistory.push({
//       status: "Confirmed",
//       updatedAt: new Date(),
//     });

//     await order.save();

//     return res.json({
//       success: true,
//     });

//   } catch (error) {

//     console.error(
//       "Verify Error:",
//       error
//     );

//     return res.status(500).json({
//       message:
//         "Payment verification failed",
//     });

//   }
// };
exports.verifyRazorpayPayment = async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      orderId,
    } = req.body;

    // Validate required fields
    if (
      !mongoose.Types.ObjectId.isValid(orderId) ||
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment details",
      });
    }

    // Find order
    const order = await Order.findById(orderId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found",
      });
    }

    // Verify order ownership
    if (
      order.user.toString() !== req.user._id.toString()
    ) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized",
      });
    }

    // Already paid
    if (order.paymentStatus === "PAID") {
      return res.json({
        success: true,
        message: "Already verified",
      });
    }

    // Check stored Razorpay Order ID
    if (
      !order.razorpay?.orderId ||
      order.razorpay.orderId !== razorpay_order_id
    ) {
      return res.status(400).json({
        success: false,
        message: "Razorpay order ID mismatch",
      });
    }

    // Generate expected signature
    const body =
      razorpay_order_id + "|" + razorpay_payment_id;

    const expectedSignature = crypto
      .createHmac(
        "sha256",
        process.env.RAZORPAY_KEY_SECRET
      )
      .update(body)
      .digest("hex");

    // Compare signatures safely
    const expectedBuffer = Buffer.from(
      expectedSignature,
      "hex"
    );

    const receivedBuffer = Buffer.from(
      razorpay_signature,
      "hex"
    );

    if (
      expectedBuffer.length !== receivedBuffer.length ||
      !crypto.timingSafeEqual(
        expectedBuffer,
        receivedBuffer
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment signature",
      });
    }
    // Fetch actual payment details from Razorpay
const payment = await razorpay.payments.fetch(
  razorpay_payment_id
);

// Verify payment belongs to the same Razorpay order
if (payment.order_id !== razorpay_order_id) {
  return res.status(400).json({
    success: false,
    message: "Payment order mismatch",
  });
}

// Verify payment amount
const expectedAmount = Math.round(
  Number(order.totalAmount) * 100
);

if (
  payment.amount !== expectedAmount ||
  payment.currency !== "INR"
) {
  return res.status(400).json({
    success: false,
    message: "Payment amount mismatch",
  });
}

// Only captured payments can be marked as PAID
if (payment.status !== "captured") {
  return res.status(400).json({
    success: false,
    message: "Payment is not captured",
  });
}

    // Mark payment successful
    order.paymentStatus = "PAID";
    order.status = "Confirmed";

    order.razorpay = {
      ...order.razorpay,
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    };

    order.statusHistory.push({
      status: "Confirmed",
      updatedAt: new Date(),
    });

    await order.save();
    await Payment.findOneAndUpdate({providerOrderId:razorpay_order_id,user:req.user._id},{$set:{providerPaymentId:razorpay_payment_id,status:"captured",signatureVerified:true,method:payment.method}},{new:true});

    return res.json({
      success: true,
      message: "Payment verified successfully",
    });
  } catch (error) {
    console.error("Verify Error:", error);

    return res.status(500).json({
      success: false,
      message: "Payment verification failed",
    });
  }
};
/* ======================================================
   REFUND PAYMENT
====================================================== */

exports.refundPayment = async (req, res) => {
  try {

    const { orderId } =
      req.body;

    const order =
      await Order.findById(
        orderId
      );

    if (
      !order ||
      order.paymentStatus !==
        "PAID"
    ) {

      return res.status(400).json({
        message:
          "Invalid order",
      });

    }

    const refund =
      await razorpay.payments.refund(
        order.razorpay.paymentId,
        {
          amount:
            order.totalAmount *
            100,
        }
      );

    order.paymentStatus =
      "REFUNDED";

    order.status =
      "Cancelled";

    order.paymentLogs.push({
      event:
        "refund.processed",
      payload: refund,
    });

    await order.save();

    return res.json({
      success: true,
    });

  } catch (error) {

    console.error(
      "Refund Error:",
      error
    );

    return res.status(500).json({
      message:
        "Refund failed",
    });

  }
};

/* ======================================================
   PAYMENT ANALYTICS
====================================================== */

exports.getPaymentAnalytics = async (req, res) => {

  const totalRevenue =
    await Order.aggregate([
      {
        $match: {
          paymentStatus:
            "PAID",
        },
      },

      {
        $group: {
          _id: null,
          total: {
            $sum:
              "$totalAmount",
          },
        },
      },
    ]);

  const totalOrders =
    await Order.countDocuments();

  const paidOrders =
    await Order.countDocuments({
      paymentStatus:
        "PAID",
    });

  res.json({
    totalRevenue:
      totalRevenue[0]?.total || 0,

    totalOrders,

    paidOrders,
  });

};

/* ======================================================
   USER — SINGLE ORDER
====================================================== */

exports.getOrderById = async (req, res) => {
  try {

    const { id } = req.params;

    if (
      !mongoose.Types.ObjectId.isValid(id)
    ) {
      return res.status(400).json({
        message: "Invalid order id",
      });
    }

    const order = await Order.findOne({
      _id: id,
      user: req.user._id,
    });

    if (!order) {
      return res.status(404).json({
        message: "Order not found",
      });
    }

    return res.json({
      success: true,
      order,
    });

  } catch (error) {

    console.error(
      "Get Single Order Error:",
      error
    );

    return res.status(500).json({
      message: "Failed to fetch order",
    });

  }
};