// src/controllers/order.controller.js

const Order = require("../models/Order");
const Coupon = require("../models/Coupon");
const mongoose = require("mongoose");
const PDFDocument = require("pdfkit");
const User = require("../models/User");
const bcrypt = require("bcryptjs");
const Product = require("../models/Product");
const WalletTransaction = require("../models/WalletTransaction");
const Notification = require("../models/Notification");
const AdminLog = require("../models/AdminLog");
const { calculateCommission } = require("../services/commission");
const { Payment, ProductVariant, Inventory, ReturnRequest, OrderItem, Seller } = require("../models/MarketplaceModels");

const Razorpay = require("razorpay");
const crypto = require("crypto");
const {isRazorpayTestMode,verifyPaymentSignature}=require("../services/razorpay.security");

const getRazorpay = () => {
  const keyId=process.env.RAZORPAY_KEY_ID||"";
  const keySecret=process.env.RAZORPAY_KEY_SECRET||"";
  if(!isRazorpayTestMode()||!process.env.RAZORPAY_WEBHOOK_SECRET) {
    throw Object.assign(new Error("Razorpay test mode is not configured. Live payments are disabled."),{statusCode:503});
  }
  return new Razorpay({key_id:keyId,key_secret:keySecret});
};
const razorpay = {
  orders:{create:(...args)=>getRazorpay().orders.create(...args)},
  payments:{
    fetch:(...args)=>getRazorpay().payments.fetch(...args),
    refund:(...args)=>getRazorpay().payments.refund(...args)
  }
};

/* ======================================================
   HELPERS
====================================================== */

const syncSkuStock = async (productId, sku, session) => {
  const product=await Product.findById(productId).select("seller variants").session(session);
  const variant=product?.variants?.find(v=>v.sku===sku);
  if(!product||!variant)return;
  await Promise.all([
    ProductVariant.findOneAndUpdate({product:productId,sku},{$set:{stock:variant.stock,isActive:variant.isActive!==false,price:variant.priceOverride}},{upsert:true,new:true,session}),
    Inventory.findOneAndUpdate({product:productId,variantSku:sku},{$set:{seller:product.seller,available:variant.stock}},{upsert:true,new:true,session})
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

exports.createOrder = async (req,res) => {
  const session=await mongoose.startSession();
  let createdOrder=null;
  try {
    const {customer,items,paymentMethod,couponCode}=req.body;
    const checkoutRequestId=String(req.headers["idempotency-key"]||"").trim();
    if(!checkoutRequestId)return res.status(428).json({success:false,message:"Idempotency-Key header is required for checkout"});
    if(checkoutRequestId.length<16||checkoutRequestId.length>100)return res.status(422).json({success:false,message:"Invalid checkout idempotency key"});
    if(checkoutRequestId){const prior=await Order.findOne({checkoutRequestId,user:req.user._id});if(prior)return res.status(200).json(prior);}
    if(!customer?.name||!/^[6-9]\d{9}$/.test(customer.phone||"")||!customer.address||!customer.city||!/^\d{6}$/.test(customer.pincode||""))
      return res.status(422).json({success:false,message:"Valid customer name, Indian mobile, address, city and PIN code are required"});
    if(!Array.isArray(items)||!items.length||items.length>30)return res.status(422).json({success:false,message:"Order must contain 1-30 items"});
    if(!["COD","RAZORPAY"].includes(paymentMethod))return res.status(422).json({success:false,message:"Invalid payment method"});
    if(items.some(i=>!mongoose.Types.ObjectId.isValid(i.productId)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>20||typeof i.variant?.sku!=="string"||!i.variant.sku.trim()))
      return res.status(422).json({success:false,message:"Each item needs a valid productId, quantity (1-20) and variant SKU"});
    const ids=[...new Set(items.map(i=>String(i.productId)))];
    if(items.length!==new Set(items.map(i=>String(i.productId)+":"+String(i.variant.sku).toUpperCase())).size)
      return res.status(422).json({success:false,message:"Duplicate product variant lines are not allowed"});
    await session.withTransaction(async()=>{
      const products=await Product.find({_id:{$in:ids},isActive:true,isApproved:true,isDeleted:{$ne:true}}).session(session);
      if(products.length!==ids.length)throw Object.assign(new Error("One or more products are unavailable"),{statusCode:400});
      let subtotal=0;const orderItems=[];
      for(const item of items){
        const product=products.find(p=>String(p._id)===String(item.productId));
        const sku=item.variant.sku.toUpperCase();
        const variant=product.variants.find(v=>v.sku===sku&&v.isActive!==false);
        if(!variant)throw Object.assign(new Error("Selected variant is unavailable for "+(product.title||product.name)),{statusCode:400});
        const price=Number(variant.priceOverride>0?variant.priceOverride:product.price);
        if(!Number.isFinite(price)||price<0)throw Object.assign(new Error("Invalid catalog price"),{statusCode:409});
        const updated=await Product.updateOne({_id:product._id,isActive:true,isApproved:true,variants:{$elemMatch:{sku,stock:{$gte:item.quantity},isActive:{$ne:false}}}},{$inc:{"variants.$.stock":-item.quantity,totalStock:-item.quantity}},{session});
        if(!updated.modifiedCount)throw Object.assign(new Error("Insufficient stock for "+(product.title||product.name)),{statusCode:409});
        await syncSkuStock(product._id,sku,session);
        const line=price*item.quantity;subtotal+=line;const sellerProfile=await Seller.findOne({user:product.seller}).select("commissionRate").session(session);const {commission,commissionAmount,sellerEarning}=calculateCommission(line,sellerProfile?.commissionRate??10);
        const attrs=variant.attributes?.toObject?.()||variant.attributes||{};
        orderItems.push({productId:product._id,seller:product.seller,title:product.title||product.name,price,quantity:item.quantity,thumbnail:product.thumbnail||product.images?.[0]?.url||"",variantSku:sku,variantName:variant.name||"",size:attrs.size||"",color:attrs.color||"",commission,commissionAmount,sellerEarning,status:"Pending"});
      }
      const shippingFee=subtotal>=999?0:49;
      let discount=0,coupon=null;
      if(couponCode){
        coupon=await Coupon.findOne({code:String(couponCode).trim().toUpperCase(),isActive:true,expiresAt:{$gt:new Date()}}).session(session);
        if(!coupon)throw Object.assign(new Error("Coupon is invalid or expired"),{statusCode:422});
        if(subtotal<Number(coupon.minOrderAmount||0))throw Object.assign(new Error("Minimum order amount for this coupon is ₹"+coupon.minOrderAmount),{statusCode:422});
        if(coupon.usageLimit&&coupon.usedCount>=coupon.usageLimit)throw Object.assign(new Error("Coupon usage limit reached"),{statusCode:422});
        const used=await Order.countDocuments({user:req.user._id,coupon:coupon._id,status:{$ne:"Cancelled"}}).session(session);
        if(used>=Number(coupon.perUserLimit||1))throw Object.assign(new Error("You have already used this coupon"),{statusCode:422});
        discount=coupon.discountType==="percentage"?subtotal*Number(coupon.discountValue)/100:Number(coupon.discountValue);
        if(coupon.maxDiscountAmount)discount=Math.min(discount,Number(coupon.maxDiscountAmount));
        discount=Math.min(subtotal,Math.round(discount));
        const couponUpdate=await Coupon.updateOne({_id:coupon._id,isActive:true,...(coupon.usageLimit?{usedCount:{$lt:coupon.usageLimit}}:{})},{$inc:{usedCount:1}},{session});
        if(!couponUpdate.modifiedCount)throw Object.assign(new Error("Coupon usage limit reached"),{statusCode:422});
      }
      const totalAmount=Math.max(0,subtotal+shippingFee-discount),estimatedDelivery=new Date(Date.now()+5*86400000);
      const [order]=await Order.create([{user:req.user._id,customer,items:orderItems,subtotal,shippingFee,discount,coupon:coupon?coupon._id:undefined,couponCode:coupon?.code,checkoutRequestId:checkoutRequestId||undefined,totalAmount,paymentMethod,paymentStatus:paymentMethod==="COD"?"PENDING":"INITIATED",status:"Pending",estimatedDelivery,statusHistory:[{status:"Pending",updatedAt:new Date()}]}],{session});
      if(paymentMethod==="COD")await Payment.create([{order:order._id,user:req.user._id,provider:"cod",amount:totalAmount,currency:"INR",status:"created"}],{session});
      createdOrder=order;
      await OrderItem.insertMany(order.items.map(i=>({order:order._id,product:i.productId,seller:i.seller,variantSku:i.variantSku,title:i.title,thumbnail:i.thumbnail,quantity:i.quantity,unitPrice:i.price,lineTotal:i.price*i.quantity,status:"placed"})),{session});
    });
    try {
      const sellerIds=[...new Set(createdOrder.items.map(item=>String(item.seller)))];
      await Notification.insertMany(sellerIds.map(user=>({user,title:"New order received",message:"A new customer order contains item(s) from your store.",type:"order",link:"/seller/orders",data:{orderId:createdOrder._id}})));
    } catch(notificationError) { console.error("Seller order notification failed:",notificationError.message); }
    return res.status(201).json(createdOrder);
  } catch(error) {
    console.error("Create Order Error:",error);
    if(error.code===11000&&checkoutRequestId){const prior=await Order.findOne({checkoutRequestId,user:req.user._id});if(prior)return res.status(200).json(prior);}
    return res.status(error.statusCode||500).json({success:false,message:error.statusCode?error.message:"Order creation failed"});
  } finally {
    await session.endSession();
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

        order.paymentStatus="REFUNDED";
        const paymentRecord=await Payment.findOne({providerPaymentId:order.razorpay.paymentId});
        if(paymentRecord){
          paymentRecord.refundAmount=Number(order.totalAmount);
          paymentRecord.status="refunded";
          paymentRecord.metadata={...(paymentRecord.metadata||{}),refundIds:[...new Set([...(paymentRecord.metadata?.refundIds||[]),refund.id])],lastRefundId:refund.id,cancelledByCustomer:true};
          await paymentRecord.save();
        }else{
          await Payment.create({order:order._id,user:req.user._id,provider:"razorpay",providerPaymentId:order.razorpay.paymentId,amount:Number(order.totalAmount),refundAmount:Number(order.totalAmount),currency:"INR",status:"refunded",metadata:{refundIds:[refund.id],lastRefundId:refund.id,cancelledByCustomer:true}});
        }
        order.paymentLogs.push({event:"refund.processed",payload:{refundId:refund.id,amount:Number(order.totalAmount)}});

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

    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order id" });
    }

    const order = await Order.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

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

exports.getPaymentConfig = async (req,res) => {
  const enabled=isRazorpayTestMode()&&Boolean(process.env.RAZORPAY_WEBHOOK_SECRET);
  return res.json({razorpayEnabled:enabled,mode:"test",availableMethods:enabled?["upi","card","netbanking","wallet","other_merchant_enabled_methods"]:[],message:enabled?"Razorpay test checkout is configured":"Razorpay test credentials and webhook secret are not configured; COD remains available"});
};

exports.createRazorpayOrder = async (req,res) => {
  try {
    const {orderId}=req.body||{};
    if(!mongoose.Types.ObjectId.isValid(orderId))return res.status(400).json({success:false,message:"Invalid order ID"});
    const order=await Order.findOne({_id:orderId,user:req.user._id});
    if(!order)return res.status(404).json({success:false,message:"Order not found"});
    if(order.paymentMethod!=="RAZORPAY")return res.status(409).json({success:false,message:"This order is not configured for online payment"});
    if(order.paymentStatus==="PAID")return res.status(409).json({success:false,message:"Order is already paid"});
    if(order.paymentStatus==="AUTHORIZED")return res.status(409).json({success:false,message:"Payment is authorized and awaiting capture confirmation. Please check order status before retrying."});
    if(order.status==="Cancelled")return res.status(409).json({success:false,message:"Cancelled orders cannot be paid"});
    let existing=await Payment.findOne({order:order._id,provider:"razorpay",status:"created",providerOrderId:{$exists:true}}).sort({createdAt:-1});
    let rpOrder;
    if(existing){
      rpOrder={id:existing.providerOrderId,amount:Math.round(Number(existing.amount)*100),currency:existing.currency||"INR"};
    }else{
      const locked=await Order.findOneAndUpdate(
        {_id:order._id,user:req.user._id,paymentStatus:{$ne:"PAID"},$or:[{paymentInitLockUntil:{$exists:false}},{paymentInitLockUntil:{$lt:new Date()}}]},
        {$set:{paymentInitLockUntil:new Date(Date.now()+60000)}},
        {new:true}
      );
      if(!locked){
        existing=await Payment.findOne({order:order._id,provider:"razorpay",status:"created",providerOrderId:{$exists:true}}).sort({createdAt:-1});
        if(!existing)return res.status(409).json({success:false,message:"Payment initialization is already in progress. Please retry in a few seconds."});
        rpOrder={id:existing.providerOrderId,amount:Math.round(Number(existing.amount)*100),currency:existing.currency||"INR"};
      }else{
        rpOrder=await razorpay.orders.create({amount:Math.round(Number(order.totalAmount)*100),currency:"INR",receipt:"rk_"+String(order._id).slice(-20),notes:{rk_order_id:String(order._id)}});
        await Payment.create({order:order._id,user:req.user._id,provider:"razorpay",providerOrderId:rpOrder.id,amount:Number(order.totalAmount),currency:"INR",status:"created"});
      }
    }
    order.paymentStatus="INITIATED";
    order.razorpay={...(order.razorpay?.toObject?.()||order.razorpay||{}),orderId:rpOrder.id};
    order.paymentInitLockUntil=undefined;
    await order.save();
    return res.json({id:rpOrder.id,amount:rpOrder.amount,currency:rpOrder.currency,key:process.env.RAZORPAY_KEY_ID,mode:"test",orderId:String(order._id)});
  } catch(error) {
    console.error("Razorpay create order error:",error);
    return res.status(error.statusCode||500).json({success:false,message:error.statusCode?error.message:"Unable to create payment order"});
  }
};

exports.verifyRazorpayPayment = async (req,res) => {
  try {
    const {razorpay_order_id,razorpay_payment_id,razorpay_signature,orderId}=req.body||{};
    if(![razorpay_order_id,razorpay_payment_id,razorpay_signature,orderId].every(v=>typeof v==="string"&&v.length>0))return res.status(422).json({success:false,message:"Payment verification fields are required"});
    if(!mongoose.Types.ObjectId.isValid(orderId))return res.status(400).json({success:false,message:"Invalid order ID"});
    const order=await Order.findOne({_id:orderId,user:req.user._id});
    if(!order)return res.status(404).json({success:false,message:"Order not found"});
    if(order.paymentStatus==="PAID"&&order.razorpay?.paymentId===razorpay_payment_id)return res.json({success:true,alreadyProcessed:true,orderId:String(order._id),paymentStatus:"PAID"});
    if(order.paymentMethod!=="RAZORPAY"||order.razorpay?.orderId!==razorpay_order_id)return res.status(409).json({success:false,message:"Payment order does not match this purchase"});
    const secret=process.env.RAZORPAY_KEY_SECRET||"";
    if(!isRazorpayTestMode()||!process.env.RAZORPAY_WEBHOOK_SECRET)return res.status(503).json({success:false,message:"Razorpay test mode and webhook secret are not configured"});
    if(!verifyPaymentSignature(razorpay_order_id,razorpay_payment_id,razorpay_signature,secret))return res.status(400).json({success:false,message:"Payment signature verification failed"});
    const rpPayment=await razorpay.payments.fetch(razorpay_payment_id);
    if(rpPayment.order_id!==razorpay_order_id||Number(rpPayment.amount)!==Math.round(Number(order.totalAmount)*100)||rpPayment.currency!=="INR")return res.status(409).json({success:false,message:"Payment amount or currency does not match the order"});
    if(rpPayment.status!=="captured") {
      const status=rpPayment.status==="authorized"?"authorized":rpPayment.status==="failed"?"failed":"created";
      await Payment.findOneAndUpdate({providerOrderId:razorpay_order_id},{$set:{providerPaymentId:razorpay_payment_id,status,signatureVerified:true,method:rpPayment.method,metadata:{providerStatus:rpPayment.status}}},{upsert:true,new:true,setDefaultsOnInsert:true});
      if(!["PAID","REFUNDED","PARTIALLY_REFUNDED"].includes(order.paymentStatus)){order.paymentStatus=status==="authorized"?"AUTHORIZED":status==="failed"?"FAILED":"INITIATED";await order.save();}
      return res.status(202).json({success:false,pending:true,paymentStatus:status,message:status==="authorized"?"Payment is authorized and awaiting capture confirmation":"Payment is not yet captured. Check order status before retrying."});
    }
    if(order.status==="Cancelled")return res.status(409).json({success:false,message:"Payment was captured for a cancelled order; support reconciliation is required"});
    const updated=await Order.findOneAndUpdate({_id:order._id,paymentStatus:{$ne:"PAID"},status:{$ne:"Cancelled"}},{$set:{paymentStatus:"PAID",status:"Confirmed","razorpay.paymentId":razorpay_payment_id,"razorpay.signature":razorpay_signature},$push:{paymentLogs:{event:"payment.signature_verified",payload:{paymentId:razorpay_payment_id,providerOrderId:razorpay_order_id}}}},{new:true});
    await Payment.findOneAndUpdate({providerOrderId:razorpay_order_id},{$set:{order:order._id,user:req.user._id,provider:"razorpay",providerPaymentId:razorpay_payment_id,amount:Number(rpPayment.amount)/100,currency:"INR",status:"captured",signatureVerified:true,method:rpPayment.method}},{upsert:true,new:true,setDefaultsOnInsert:true});
    return res.json({success:true,alreadyProcessed:!updated,orderId:String(order._id),paymentStatus:"PAID"});
  } catch(error) {
    console.error("Razorpay verification error:",error);
    return res.status(error.statusCode||500).json({success:false,message:"Payment verification could not be completed. Check order status before attempting another payment."});
  }
};

exports.refundPayment = async (req,res) => {
  try {
    const {orderId}=req.body||{};
    if(!mongoose.Types.ObjectId.isValid(orderId))return res.status(400).json({success:false,message:"Invalid order ID"});
    const order=await Order.findById(orderId);
    if(!order||order.paymentStatus!=="PAID"||!order.razorpay?.paymentId)return res.status(409).json({success:false,message:"Only captured Razorpay orders can be refunded through this endpoint"});
    const payment=await Payment.findOne({order:order._id,provider:"razorpay",providerPaymentId:order.razorpay.paymentId});
    if(payment?.status==="refunded"||Number(payment?.refundAmount)>=Number(order.totalAmount))return res.status(409).json({success:false,message:"This order has already been fully refunded"});
    const outstanding=Math.round((Number(order.totalAmount)-(Number(payment?.refundAmount)||0))*100);
    if(outstanding<=0)return res.status(409).json({success:false,message:"No refundable balance remains"});
    const refund=await razorpay.payments.refund(order.razorpay.paymentId,{amount:outstanding,notes:{rk_order_id:String(order._id)}});
    const refundAmount=Number(refund.amount)/100;
    const cumulative=Math.round(((Number(payment?.refundAmount)||0)+refundAmount)*100)/100;
    if(payment){payment.refundAmount=cumulative;payment.status=cumulative+0.01>=Number(order.totalAmount)?"refunded":"partially_refunded";payment.metadata={...(payment.metadata||{}),refundIds:[...new Set([...(payment.metadata?.refundIds||[]),refund.id])],lastRefundId:refund.id};await payment.save();}
    order.paymentStatus=cumulative+0.01>=Number(order.totalAmount)?"REFUNDED":"PARTIALLY_REFUNDED";
    order.paymentLogs.push({event:"refund.processed",payload:{refundId:refund.id,amount:refundAmount}});
    if(order.status!=="Cancelled")order.status="Cancelled";
    await order.save();
    await AdminLog.create({admin:req.user?._id,action:"ORDER_REFUNDED",ip:req.ip,userAgent:req.get("user-agent"),method:req.method,endpoint:req.originalUrl,statusCode:200,metadata:{orderId:order._id,refundId:refund.id,amount:refundAmount}});
    return res.json({success:true,refund:{id:refund.id,amount:refundAmount,cumulativeRefund:cumulative,status:refund.status},order});
  }catch(error){
    console.error("Refund error:",error);
    return res.status(error.statusCode||502).json({success:false,message:"Razorpay did not confirm the refund. No successful refund is recorded."});
  }
};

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

/* ======================================================
   SUPER ADMIN — CANCEL ORDER WITH PAYMENT / STOCK SAFEGUARDS
====================================================== */

exports.adminCancelOrder = async (req,res) => {
  let session;
  try {
    if(!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({success:false,message:"Invalid order id"});
    let order=await Order.findById(req.params.id);
    if(!order) return res.status(404).json({success:false,message:"Order not found"});
    if(order.status==="Cancelled") return res.status(409).json({success:false,message:"Order is already cancelled"});
    if(!["Pending","Confirmed","Packed"].includes(order.status)) return res.status(409).json({success:false,message:"Only unshipped orders can be cancelled by this workflow"});

    if(order.paymentStatus==="PAID" && order.paymentMethod==="RAZORPAY"){
      const existingPayment=await Payment.findOne({order:order._id,providerPaymentId:order.razorpay?.paymentId});
      const paymentRefunded=existingPayment?.status==="refunded" && Number(existingPayment.refundAmount)>=Number(order.totalAmount);
      let cancellationRefundId=existingPayment?.metadata?.lastRefundId;
      if(!paymentRefunded){
        if(!order.razorpay?.paymentId) return res.status(409).json({success:false,message:"Captured payment reference is missing; order was not cancelled"});
        let providerRefund;
        try { providerRefund=await razorpay.payments.refund(order.razorpay.paymentId,{amount:Math.round(Number(order.totalAmount)*100)}); }
        catch(refundError){console.error("Admin order refund failed:",refundError.message);return res.status(502).json({success:false,message:"Payment refund could not be confirmed. The order remains active."});}
        cancellationRefundId=providerRefund.id;
        order.paymentLogs.push({event:"admin.cancellation.refund.processed",payload:{refundId:providerRefund.id,amount:Number(order.totalAmount)}});
      }
      order.paymentStatus="REFUNDED";
      await order.save();
      const payment=existingPayment||new Payment({order:order._id,user:order.user,provider:"razorpay",providerPaymentId:order.razorpay.paymentId,amount:order.totalAmount});
      payment.refundAmount=Number(order.totalAmount);
      payment.status="refunded";
      payment.metadata={...(payment.metadata||{}),refundIds:[...new Set([...(payment.metadata?.refundIds||[]),...(cancellationRefundId?[cancellationRefundId]:[])])],lastRefundId:cancellationRefundId||payment.metadata?.lastRefundId,adminCancellation:true};
      await payment.save();
    } else if(order.paymentStatus==="PAID") {
      return res.status(409).json({success:false,message:"This paid order requires a separately confirmed manual refund before cancellation"});
    }

    if(order.paymentMethod==="RAZORPAY"&&order.paymentStatus==="REFUNDED"){
      let ledger=await Payment.findOne({order:order._id});
      if(!ledger) ledger=new Payment({order:order._id,user:order.user,provider:"razorpay",providerPaymentId:order.razorpay?.paymentId,amount:order.totalAmount});
      if(ledger.status!=="refunded"||Number(ledger.refundAmount)<Number(order.totalAmount)){
        ledger.status="refunded";
        ledger.refundAmount=Number(order.totalAmount);
        ledger.metadata={...(ledger.metadata||{}),refundIds:[...new Set([...(ledger.metadata?.refundIds||[]),...(order.paymentLogs||[]).map(log=>log.payload?.refundId).filter(Boolean)])],adminCancellation:true};
        await ledger.save();
      }
    }

    session=await mongoose.startSession();
    await session.withTransaction(async()=>{
      const current=await Order.findById(order._id).session(session);
      if(!current) throw new Error("Order disappeared during cancellation");
      if(current.status==="Cancelled") return;
      if(!["Pending","Confirmed","Packed"].includes(current.status)) throw new Error("Order is no longer eligible for cancellation");
      if(!current.stockRestoredAt){
        for(const item of current.items||[]){
          const qty=Number(item.quantity)||0;
          if(!qty) continue;
          if(!item.variantSku) throw new Error("Order item SKU missing; manual stock reconciliation required");
          const productUpdate=await Product.updateOne({_id:item.productId,"variants.sku":item.variantSku},{$inc:{"variants.$.stock":qty,totalStock:qty},$set:{inStock:true}},{session});
          if(!productUpdate.matchedCount) throw new Error("Could not restore stock for "+item.variantSku);
          await syncSkuStock(item.productId,item.variantSku,session);
          await Inventory.updateOne(
            {product:item.productId,variantSku:item.variantSku},
            {$push:{movements:{type:"release",quantity:qty,reason:"Super Admin order cancellation",createdBy:req.user._id}}},
            {session}
          );
        }
        current.stockRestoredAt=new Date();
      }
      current.status="Cancelled";
      current.cancelledAt=new Date();
      current.items.forEach(item=>{item.status="Cancelled";});
      current.statusHistory.push({status:"Cancelled",note:String(req.body?.reason||"Cancelled by Super Admin").slice(0,500),updatedAt:new Date()});
      await current.save({session});
      await OrderItem.updateMany({order:current._id},{$set:{status:"cancelled"}},{session});
    });
    const cancelled=await Order.findById(order._id).lean();
    try{await Notification.create({user:order.user,title:"Order cancelled",message:"Your order "+order.orderNumber+" was cancelled by marketplace support.",type:"order",link:"/account/orders",data:{orderId:order._id}});}catch(notificationError){console.error("Order cancellation notification failed:",notificationError.message);}
    try{await AdminLog.create({admin:req.user._id,action:"ORDER_CANCELLED",ip:req.ip,userAgent:req.get("user-agent"),method:req.method,endpoint:req.originalUrl,statusCode:200,metadata:{orderId:order._id,orderNumber:order.orderNumber,reason:req.body?.reason||""}});}catch(logError){console.error("Order cancellation audit failed:",logError.message);}
    return res.json({success:true,order:cancelled,message:"Order cancelled; any captured Razorpay payment was refunded before stock restoration"});
  }catch(error){
    console.error("Admin cancel order error:",error);
    return res.status(500).json({success:false,message:"Could not complete cancellation; reconcile payment and stock state before retrying"});
  }finally{if(session)await session.endSession();}
};

exports.adminRefundReturn = async (req,res) => {
  let session;
  try {
    if(!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({success:false,message:"Invalid return request id"});
    const request=await ReturnRequest.findById(req.params.id);
    if(!request) return res.status(404).json({success:false,message:"Return request not found"});
    if(request.status!=="received") return res.status(409).json({success:false,message:"Only received return requests can be refunded"});
    const order=await Order.findById(request.order);
    if(!order) return res.status(404).json({success:false,message:"Order not found"});
    if(order.paymentMethod!=="RAZORPAY"||!order.razorpay?.paymentId||!["PAID","REFUNDED"].includes(order.paymentStatus)) return res.status(409).json({success:false,message:"This payment requires a separately confirmed manual refund; automated refund was not attempted"});
    const item=order.items.find(x=>String(x.productId)===String(request.product)&&String(x.variantSku)===String(request.variantSku));
    if(!item||request.quantity>item.quantity) return res.status(409).json({success:false,message:"Return quantity does not match the purchased order line"});
    const alreadyReturned=await ReturnRequest.aggregate([{$match:{_id:{$ne:request._id},order:order._id,product:request.product,variantSku:request.variantSku,status:"refunded"}},{$group:{_id:null,quantity:{$sum:"$quantity"}}}]);
    if((alreadyReturned[0]?.quantity||0)+request.quantity>item.quantity) return res.status(409).json({success:false,message:"Total refunded quantity cannot exceed the purchased quantity"});
    const product=await Product.findById(request.product);
    if(!product||!product.variants.some(v=>v.sku===request.variantSku)) return res.status(409).json({success:false,message:"The returned product variant is no longer available for stock restoration"});
    const amount=Math.round(Number(item.price)*Number(request.quantity)*100)/100;
    if(!Number.isFinite(amount)||amount<=0) return res.status(422).json({success:false,message:"Refund amount could not be calculated"});

    // Persist the provider refund reference before ledger/stock work. Retries reuse it and never issue a second refund.
    let refundId=request.refundId;
    if(!refundId){
      const paymentBefore=await Payment.findOne({order:order._id});
      const previousRefund=Number(paymentBefore?.refundAmount)||0;
      if(previousRefund+amount>Number(order.totalAmount)+0.01) return res.status(409).json({success:false,message:"Cumulative refunds cannot exceed the order amount"});
      let providerRefund;
      try { providerRefund=await razorpay.payments.refund(order.razorpay.paymentId,{amount:Math.round(amount*100)}); }
      catch(refundError){console.error("Return refund failed:",refundError.message);return res.status(502).json({success:false,message:"Payment provider did not confirm the refund; return remains received"});}
      refundId=providerRefund.id;
      request.refundId=refundId;
      request.refundAmount=amount;
      await request.save();
    }

    // Idempotently reconcile the payment ledger and order refund history.
    let payment=await Payment.findOne({order:order._id});
    const metadata=payment?.metadata||{};
    const refundIds=Array.isArray(metadata.refundIds)?metadata.refundIds:[];
    const alreadyRecorded=refundIds.includes(refundId);
    const cumulative=Math.round(((Number(payment?.refundAmount)||0)+(alreadyRecorded?0:amount))*100)/100;
    if(payment){
      payment.refundAmount=cumulative;
      payment.status=cumulative+0.01>=Number(order.totalAmount)?"refunded":"partially_refunded";
      payment.metadata={...metadata,refundIds:alreadyRecorded?refundIds:[...refundIds,refundId],lastRefundId:refundId};
      await payment.save();
    }else{
      await Payment.create({order:order._id,user:order.user,provider:"razorpay",providerPaymentId:order.razorpay.paymentId,amount:order.totalAmount,refundAmount:cumulative,status:cumulative+0.01>=Number(order.totalAmount)?"refunded":"partially_refunded",metadata:{refundIds:[refundId],lastRefundId:refundId}});
    }
    if(!(order.paymentLogs||[]).some(log=>log.payload?.refundId===refundId)) order.paymentLogs.push({event:"return.refund.processed",payload:{refundId,amount,returnRequestId:request._id}});
    if(cumulative+0.01>=Number(order.totalAmount)) order.paymentStatus="REFUNDED";
    await order.save();

    // Stock and return state commit together. A failed transaction can be retried without another payment refund.
    session=await mongoose.startSession();
    await session.withTransaction(async()=>{
      if(!request.stockRestoredAt){
        const updated=await Product.updateOne({_id:product._id,"variants.sku":request.variantSku},{$inc:{"variants.$.stock":request.quantity,totalStock:request.quantity},$set:{inStock:true}},{session});
        if(!updated.matchedCount) throw new Error("Could not restore returned product variant stock");
        await syncSkuStock(product._id,request.variantSku,session);
        await Inventory.updateOne(
          {product:product._id,variantSku:request.variantSku},
          {$push:{movements:{type:"in",quantity:request.quantity,reason:"Accepted customer return",createdBy:req.user._id}}},
          {session}
        );
        const finalized=await ReturnRequest.updateOne(
          {_id:request._id,status:"received",stockRestoredAt:{$exists:false}},
          {$set:{status:"refunded",processedAt:new Date(),stockRestoredAt:new Date(),resolution:"Razorpay refund "+refundId+" for INR "+amount}},
          {session}
        );
        if(!finalized.matchedCount) throw new Error("Return request was already finalized");
      }
    });
    const finalizedRequest=await ReturnRequest.findById(request._id);
    try{await Notification.create({user:finalizedRequest.user,title:"Return refund processed",message:"Your return refund of INR "+amount+" has been processed.",type:"payment",link:"/account/orders",data:{orderId:order._id,returnRequestId:request._id,refundId}});}catch(notificationError){console.error("Return refund notification failed:",notificationError.message);}
    try{await AdminLog.create({admin:req.user._id,action:"RETURN_REFUNDED",ip:req.ip,userAgent:req.get("user-agent"),method:req.method,endpoint:req.originalUrl,statusCode:200,metadata:{returnRequestId:request._id,orderId:order._id,refundId,amount}});}catch(logError){console.error("Return refund audit failed:",logError.message);}
    return res.json({success:true,returnRequest:finalizedRequest,refund:{id:refundId,amount,cumulativeRefund:cumulative}});
  }catch(error){
    console.error("Admin return refund error:",error);
    return res.status(500).json({success:false,message:"Refund reference was preserved if already confirmed; retry the request to reconcile payment ledger and stock safely"});
  }finally{if(session)await session.endSession();}
};
