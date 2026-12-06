// src/controllers/seller.controller.js

const Product = require("../models/Product");
const Category = require("../models/Category");
const Order = require("../models/Order");
const User = require("../models/User");
const WalletTransaction = require("../models/WalletTransaction");

/* ======================================================
   SELLER PRODUCTS
====================================================== */

exports.getSellerProducts = async (req, res) => {
  try {

    const sellerId = req.user._id;

    const products = await Product.find({
      seller: sellerId,
      isDeleted: false,
    })
      .sort({ createdAt: -1 })
      .lean();

    return res.json(products);

  } catch (err) {

    console.error(
      "Seller Products Error:",
      err
    );

    return res.status(500).json({
      message: "Failed to load products",
    });
  }
};

/* ======================================================
   SINGLE SELLER PRODUCT
====================================================== */

exports.getSingleSellerProduct =
  async (req, res) => {
    try {

      const product =
        await Product.findOne({
          _id: req.params.id,
          seller: req.user._id,
          isDeleted: false,
        }).lean();

      if (!product) {
        return res.status(404).json({
          message: "Product not found",
        });
      }

      return res.json(product);

    } catch (err) {

      return res.status(500).json({
        message: "Failed to load product",
      });
    }
  };

/* ======================================================
   SELLER ORDERS
====================================================== */

exports.getSellerOrders = async (
  req,
  res
) => {
  try {

    const sellerId = req.user._id;

    const orders = await Order.find({
      "items.seller": sellerId,
    })
      .select(
        "_id status paymentStatus createdAt customer items totalAmount"
      )
      .sort({ createdAt: -1 })
      .lean();

    const filteredOrders =
      orders.map((order) => {

        const sellerItems =
          order.items.filter(
            (item) =>
              item.seller.toString() ===
              sellerId.toString()
          );

        const sellerTotal =
          sellerItems.reduce(
            (sum, item) =>
              sum +
              (item.sellerEarning || 0),
            0
          );

        return {
          _id: order._id,
          status: sellerItems.map(item=>item.status).sort((a,b)=>["Pending","Confirmed","Packed","Shipped","Delivered","Cancelled","Returned"].indexOf(a)-["Pending","Confirmed","Packed","Shipped","Delivered","Cancelled","Returned"].indexOf(b))[0] || "Pending",
          paymentStatus:
            order.paymentStatus,
          createdAt:
            order.createdAt,
          customer:
            order.customer,
          items: sellerItems,
          sellerTotal,
        };
      });

    return res.json(filteredOrders);

  } catch (err) {

    console.error(
      "Seller Orders Error:",
      err
    );

    return res.status(500).json({
      message: "Failed to load orders",
    });
  }
};

/* ======================================================
   SELLER DASHBOARD
====================================================== */

exports.getSellerDashboard =
  async (req, res) => {
    try {

      const sellerId = req.user._id;

      /* ================= PRODUCTS ================= */

      const totalProducts =
        await Product.countDocuments({
          seller: sellerId,
          isDeleted: false,
        });

      const activeProducts =
        await Product.countDocuments({
          seller: sellerId,
          isDeleted: false,
          isActive: true,
        });

      const pendingProducts =
        await Product.countDocuments({
          seller: sellerId,
          status: "pending",
          isDeleted: false,
        });

      const lowStockProducts =
        await Product.countDocuments({
          seller: sellerId,
          isDeleted: false,

          $expr: {
            $lte: [
              "$totalStock",
              "$lowStockThreshold",
            ],
          },
        });

      /* ================= ORDERS ================= */

      const totalOrders =
        await Order.countDocuments({
          "items.seller": sellerId,
        });

      const pendingOrders =
        await Order.countDocuments({
          "items.seller": sellerId,

          status: {
            $in: [
              "Pending",
              "Confirmed",
              "Packed",
            ],
          },
        });

      /* ================= REVENUE ================= */

      const totalRevenueAgg =
        await Order.aggregate([
          {
            $match: {
              status: "Delivered",
            },
          },

          {
            $unwind: "$items",
          },

          {
            $match: {
              "items.seller":
                sellerId,
            },
          },

          {
            $group: {
              _id: null,

              total: {
                $sum:
                  "$items.sellerEarning",
              },
            },
          },
        ]);

      const totalRevenue =
        totalRevenueAgg[0]
          ?.total || 0;

      /* ================= MONTHLY REVENUE ================= */

      const startOfMonth =
        new Date();

      startOfMonth.setDate(1);

      startOfMonth.setHours(
        0,
        0,
        0,
        0
      );

      const monthlyRevenueAgg =
        await Order.aggregate([
          {
            $match: {
              status: "Delivered",

              createdAt: {
                $gte:
                  startOfMonth,
              },
            },
          },

          {
            $unwind: "$items",
          },

          {
            $match: {
              "items.seller":
                sellerId,
            },
          },

          {
            $group: {
              _id: null,

              total: {
                $sum:
                  "$items.sellerEarning",
              },
            },
          },
        ]);

      const monthlyRevenue =
        monthlyRevenueAgg[0]
          ?.total || 0;

      return res.json({
        totalProducts,
        activeProducts,
        pendingProducts,

        totalOrders,
        pendingOrders,

        lowStockProducts,

        totalRevenue,
        monthlyRevenue,

        walletBalance:
          req.user.walletBalance || 0,
      });

    } catch (err) {

      console.error(
        "Seller Dashboard Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to load dashboard",
      });
    }
  };

/* ======================================================
   SELLER ANALYTICS
====================================================== */

exports.getSellerAnalytics =
  async (req, res) => {
    try {

      const sellerId = req.user._id;

      const monthlySales =
        await Order.aggregate([
          {
            $match: {
              status: "Delivered",
            },
          },

          {
            $unwind: "$items",
          },

          {
            $match: {
              "items.seller":
                sellerId,
            },
          },

          {
            $group: {
              _id: {
                month: {
                  $month:
                    "$createdAt",
                },
              },

              revenue: {
                $sum:
                  "$items.sellerEarning",
              },

              orders: {
                $sum: 1,
              },
            },
          },

          {
            $sort: {
              "_id.month": 1,
            },
          },
        ]);

      return res.json({
        monthlySales,
      });

    } catch (err) {

      console.error(
        "Analytics Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to load analytics",
      });
    }
  };

/* ======================================================
   LOW STOCK PRODUCTS
====================================================== */

exports.getLowStockProducts =
  async (req, res) => {
    try {

      const products =
        await Product.find({
          seller: req.user._id,

          isDeleted: false,

          $expr: {
            $lte: [
              "$totalStock",
              "$lowStockThreshold",
            ],
          },
        })
          .select(
            "title name totalStock lowStockThreshold thumbnail"
          )
          .sort({
            totalStock: 1,
          });

      return res.json(products);

    } catch (err) {

      return res.status(500).json({
        message:
          "Failed to load low stock products",
      });
    }
  };

/* ======================================================
   UPDATE SELLER PRODUCT
====================================================== */

exports.updateSellerProduct =
  async (req, res) => {
    try {

      const sellerId =
        req.user._id;

      const product =
        await Product.findOne({
          _id: req.params.id,
          seller: sellerId,
          isDeleted: false,
        });

      if (!product) {
        return res.status(404).json({
          message:
            "Product not found",
        });
      }

      const allowedFields = [
        "title",
        "name",
        "description",
        "shortDescription",
        "price",
        "originalPrice",
        "category",
        "subCategory",
        "brand",
        "images",
        "thumbnail",
        "variants",
        "attributes",
        "tags",
      ];

      allowedFields.forEach(
        (field) => {
          if (
            req.body[field] !==
            undefined
          ) {
            product[field] =
              req.body[field];
          }
        }
      );

      if (!Number.isFinite(Number(product.price)) || Number(product.price) <= 0) return res.status(422).json({message:"Selling price must be greater than zero"});
      if (!Array.isArray(product.images) || !product.images.length || product.images.length > 6 || product.images.some(image=>!image?.url||!image?.public_id||!String(image.url).startsWith("https://res.cloudinary.com/"))) return res.status(422).json({message:"Use up to six product images uploaded through the seller Cloudinary upload endpoint"});
      if (product.category !== "fashion" || !product.subCategory || !["men","women","kids","ethnic-wear","western-wear","traditional-indian-wear","casual-wear","formal-wear","sportswear","winter-wear","footwear","sneakers","sandals-slippers","bags-wallets","accessories","watches","jewellery","belts-sunglasses","beauty-accessories"].includes(product.subCategory) || !(await Category.exists({slug:product.subCategory,isActive:true}))) return res.status(422).json({message:"Seller listings must use an active fashion subcategory"});
      const variantSkus=(product.variants||[]).map(v=>String(v.sku||"").toUpperCase());
      if(!variantSkus.length || variantSkus.some((sku,index)=>!sku || variantSkus.indexOf(sku)!==index) || (product.variants||[]).some(v=>!Number.isFinite(Number(v.stock))||Number(v.stock)<0)) return res.status(422).json({message:"Valid unique variant SKUs and non-negative stock are required"});
      const skuConflict=await Product.findOne({_id:{$ne:product._id},"variants.sku":{$in:variantSkus}}).select("_id");
      if(skuConflict)return res.status(409).json({message:"One or more variant SKUs are already in use"});
      if (product.originalPrice !== undefined && product.originalPrice !== null && Number(product.originalPrice) < Number(product.price)) return res.status(422).json({message:"Original price cannot be lower than selling price"});
      product.discountPercent = Number(product.originalPrice) > Number(product.price) ? Math.round(((Number(product.originalPrice)-Number(product.price))/Number(product.originalPrice))*100) : 0;

      /* ================= RECALCULATE STOCK ================= */

      if (
        product.variants?.length
      ) {
        product.totalStock =
          product.variants.reduce(
            (sum, variant) =>
              sum +
              (Number(
                variant.stock
              ) || 0),
            0
          );

        product.inStock =
          product.totalStock > 0;
      }

      /* ================= RE-APPROVAL FLOW ================= */

      product.status =
        "pending";

      product.isApproved =
        false;
      product.isActive = false;

      product.inStock = product.totalStock > 0;
      await product.save();
      await Promise.all((product.variants || []).map(async variant => {
        const attrs = variant.attributes?.toObject?.() || variant.attributes || {};
        await Promise.all([
          marketplace.Inventory.findOneAndUpdate({product:product._id,variantSku:variant.sku,seller:sellerId},{$set:{available:variant.stock},$setOnInsert:{reserved:0,lowStockThreshold:product.lowStockThreshold||5}},{upsert:true,new:true,setDefaultsOnInsert:true}),
          marketplace.ProductVariant.findOneAndUpdate({product:product._id,sku:variant.sku},{$set:{size:attrs.size||"",color:attrs.color||"",attributes:attrs,price:variant.priceOverride,stock:variant.stock,isActive:variant.isActive!==false}},{upsert:true,new:true,setDefaultsOnInsert:true})
        ]);
      }));

      return res.json({
        message:
          "Product updated and sent for approval",

        product,
      });

    } catch (err) {

      console.error(
        "Update Product Error:",
        err
      );

      return res.status(500).json({
        message:
          "Product update failed",
      });
    }
  };

/* ======================================================
   TOGGLE PRODUCT ACTIVE
====================================================== */

exports.toggleSellerProductStatus =
  async (req, res) => {
    try {

      const product =
        await Product.findOne({
          _id: req.params.id,
          seller: req.user._id,
          isDeleted: false,
        });

      if (!product) {
        return res.status(404).json({
          message:
            "Product not found",
        });
      }

      product.isActive =
        !product.isActive;

      await product.save();

      return res.json({
        message:
          product.isActive
            ? "Product activated"
            : "Product deactivated",

        isActive:
          product.isActive,
      });

    } catch (err) {

      return res.status(500).json({
        message:
          "Status update failed",
      });
    }
  };

/* ======================================================
   DELETE SELLER PRODUCT
====================================================== */

exports.deleteSellerProduct =
  async (req, res) => {
    try {

      const sellerId =
        req.user._id;

      const product =
        await Product.findOne({
          _id: req.params.id,
          seller: sellerId,
          isDeleted: false,
        });

      if (!product) {
        return res.status(404).json({
          message:
            "Product not found",
        });
      }

      /* ================= SOFT DELETE ================= */

      product.isDeleted = true;

      product.isActive = false;

      await product.save();

      return res.json({
        message:
          "Product deleted successfully",
      });

    } catch (err) {

      console.error(
        "Delete Product Error:",
        err
      );

      return res.status(500).json({
        message:
          "Product delete failed",
      });
    }
  };

/* ======================================================
   GET WALLET TRANSACTIONS
====================================================== */

exports.getWalletTransactions =
  async (req, res) => {
    try {

      const transactions =
        await WalletTransaction.find({
          user: req.user._id,
        })
          .sort({
            createdAt: -1,
          })
          .lean();

      return res.json({
        balance:
          req.user.walletBalance || 0,

        transactions,
      });

    } catch (err) {

      console.error(
        "Wallet Fetch Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to load wallet",
      });
    }
  };

/* ======================================================
   WITHDRAW FROM WALLET
====================================================== */

exports.withdrawFromWallet =
  async (req, res) => {
    try {

      const amount =
        Number(req.body.amount);

      if (
        !amount ||
        amount <= 0
      ) {
        return res.status(400).json({
          message:
            "Invalid amount",
        });
      }

      if (amount < 100) {
        return res.status(400).json({
          message:
            "Minimum withdrawal is ₹100",
        });
      }

      const seller =
        await User.findById(
          req.user._id
        );

      if (!seller) {
        return res.status(404).json({
          message:
            "Seller not found",
        });
      }

      if (
        seller.walletBalance <
        amount
      ) {
        return res.status(400).json({
          message:
            "Insufficient balance",
        });
      }

      /* ================= CREATE TRANSACTION ================= */

      await WalletTransaction.create({
        user: seller._id,

        type: "DEBIT",

        amount,

        source:
          "withdrawal",

        status:
          "PENDING",

        note:
          "Seller withdrawal request",
      });

      return res.json({
        message:
          "Withdrawal request submitted",
      });

    } catch (err) {

      console.error(
        "Withdraw Error:",
        err
      );

      return res.status(500).json({
        message:
          "Withdrawal failed",
      });
    }
  };

/* ======================================================
   SELLER STORE PROFILE
====================================================== */
const marketplace = require("../models/MarketplaceModels");
const SellerProfile = marketplace.Seller;
const SellerInventory = marketplace.Inventory;
const SellerReview = marketplace.Review;
const SellerReturn = marketplace.ReturnRequest;
const SellerNotification = require("../models/Notification");
const pagination = require("../services/pagination");

exports.getSellerProfile = async (req,res) => {
  try {
    const seller = await SellerProfile.findOne({user:req.user._id}).lean();
    if (!seller) return res.status(404).json({success:false,message:"Seller store not found"});
    return res.json({success:true,store:seller});
  } catch (error) { console.error("Seller profile:",error); return res.status(500).json({success:false,message:"Could not load store profile"}); }
};

exports.updateSellerProfile = async (req,res) => {
  try {
    const allowed=["storeName","description","contactEmail","contactPhone","gstin"];
    const updates={};
    for (const key of allowed) if (req.body[key] !== undefined) updates[key]=typeof req.body[key]==="string"?req.body[key].trim():req.body[key];
    if (updates.storeName !== undefined && (updates.storeName.length<2 || updates.storeName.length>120)) return res.status(422).json({success:false,message:"Store name must be 2–120 characters"});
    if (updates.contactEmail !== undefined && !/^\S+@\S+\.\S+$/.test(updates.contactEmail)) return res.status(422).json({success:false,message:"Enter a valid contact email"});
    if (updates.contactPhone !== undefined && !/^[6-9]\d{9}$/.test(updates.contactPhone)) return res.status(422).json({success:false,message:"Enter a valid Indian mobile number"});
    const store=await SellerProfile.findOneAndUpdate({user:req.user._id},{$set:updates},{new:true,runValidators:true});
    if(!store)return res.status(404).json({success:false,message:"Seller store not found"});
    await User.findByIdAndUpdate(req.user._id,{$set:{"sellerInfo.storeName":store.storeName,"sellerInfo.storeDescription":store.description||"","sellerInfo.gstNumber":store.gstin||""}});
    return res.json({success:true,store});
  } catch(error) { console.error("Seller profile update:",error); return res.status(500).json({success:false,message:"Could not update store profile"}); }
};

/* ======================================================
   SELLER INVENTORY (OWN PRODUCTS ONLY)
====================================================== */
exports.getSellerInventory = async (req,res) => {
  try {
    const {page,limit,skip}=pagination.parse(req.query);
    const filter={seller:req.user._id};
    if(req.query.lowStock==="true") filter.$expr={$lte:["$available","$lowStockThreshold"]};
    const [items,total]=await Promise.all([
      SellerInventory.find(filter).populate({path:"product",match:{seller:req.user._id,isDeleted:false},select:"name title slug thumbnail"}).sort({updatedAt:-1}).skip(skip).limit(limit).lean(),
      SellerInventory.countDocuments(filter)
    ]);
    const ownItems=items.filter(item=>item.product);
    return res.json({success:true,...pagination.result(ownItems,total,page,limit)});
  } catch(error) { console.error("Seller inventory:",error); return res.status(500).json({success:false,message:"Could not load inventory"}); }
};

exports.adjustSellerInventory = async (req,res) => {
  try {
    const {productId,sku,quantity,reason}=req.body;
    const amount=Number(quantity);
    if(!productId||!sku||!Number.isInteger(amount)||amount===0||!String(reason||"").trim()) return res.status(422).json({success:false,message:"Product, SKU, non-zero quantity and reason are required"});
    const product=await Product.findOne({_id:productId,seller:req.user._id,isDeleted:false});
    if(!product)return res.status(404).json({success:false,message:"Product not found"});
    const variant=product.variants.find(v=>v.sku===String(sku).toUpperCase());
    if(!variant)return res.status(404).json({success:false,message:"Variant not found"});
    if(variant.stock+amount<0)return res.status(409).json({success:false,message:"Stock cannot be negative"});
    variant.stock+=amount;
    product.totalStock=product.variants.reduce((sum,v)=>sum+Number(v.stock||0),0);
    product.inStock=product.totalStock>0;
    await product.save();
    const inventory=await SellerInventory.findOneAndUpdate({product:product._id,variantSku:variant.sku,seller:req.user._id},{
      $set:{available:variant.stock},
      $setOnInsert:{reserved:0,lowStockThreshold:product.lowStockThreshold||5},
      $push:{movements:{type:amount>0?"in":"out",quantity:Math.abs(amount),reason:String(reason).trim().slice(0,250),createdBy:req.user._id}}
    },{upsert:true,new:true,setDefaultsOnInsert:true});
    return res.json({success:true,inventory,totalStock:product.totalStock});
  } catch(error) { console.error("Seller inventory adjustment:",error); return res.status(500).json({success:false,message:"Inventory adjustment failed"}); }
};

/* ======================================================
   SELLER REVIEWS (ONLY LISTINGS OWNED BY THIS SELLER)
====================================================== */
exports.getSellerReviews = async (req,res) => {
  try {
    const {page,limit,skip}=pagination.parse(req.query);
    const products=await Product.find({seller:req.user._id,isDeleted:false}).distinct("_id");
    const filter={product:{$in:products}};
    if(["pending","approved","rejected"].includes(req.query.status))filter.status=req.query.status;
    const [reviews,total]=await Promise.all([
      SellerReview.find(filter).populate("product","name title thumbnail slug").populate("user","name profileImage").sort({createdAt:-1}).skip(skip).limit(limit).lean(),
      SellerReview.countDocuments(filter)
    ]);
    return res.json({success:true,...pagination.result(reviews,total,page,limit)});
  } catch(error) { console.error("Seller reviews:",error); return res.status(500).json({success:false,message:"Could not load reviews"}); }
};

exports.replySellerReview = async (req,res) => {
  try {
    const message=String(req.body.message||"").trim();
    if(message.length<2||message.length>1500)return res.status(422).json({success:false,message:"Reply must be 2–1500 characters"});
    const products=await Product.find({seller:req.user._id,isDeleted:false}).distinct("_id");
    const review=await SellerReview.findOne({ _id:req.params.id, product:{$in:products}, status:"approved" });
    if(!review)return res.status(404).json({success:false,message:"Review not found"});
    review.sellerReply={message,createdAt:new Date(),seller:req.user._id};
    await review.save();
    return res.json({success:true,review});
  } catch(error) { console.error("Seller review reply:",error); return res.status(500).json({success:false,message:"Could not reply to review"}); }
};

/* ======================================================
   SELLER RETURNS / CANCELLATION REQUESTS
====================================================== */
exports.getSellerReturns = async (req,res) => {
  try {
    const {page,limit,skip}=pagination.parse(req.query);
    const filter={seller:req.user._id};
    if(req.query.status)filter.status=req.query.status;
    const [items,total]=await Promise.all([SellerReturn.find(filter).populate("product","name title thumbnail").populate("user","name email phone").populate("order","orderNumber createdAt").sort({createdAt:-1}).skip(skip).limit(limit).lean(),SellerReturn.countDocuments(filter)]);
    return res.json({success:true,...pagination.result(items,total,page,limit)});
  } catch(error) { console.error("Seller returns:",error); return res.status(500).json({success:false,message:"Could not load return requests"}); }
};

exports.updateSellerReturn = async (req,res) => {
  try {
    const {status,resolution}=req.body;
    const allowed=["approved","rejected","pickup_scheduled"];
    if(!allowed.includes(status))return res.status(422).json({success:false,message:"Invalid seller return action"});
    const request=await SellerReturn.findOne({_id:req.params.id,seller:req.user._id});
    if(!request)return res.status(404).json({success:false,message:"Return request not found"});
    const transitions={requested:["approved","rejected"],approved:["pickup_scheduled"]};
    if(!(transitions[request.status]||[]).includes(status))return res.status(409).json({success:false,message:"Return status transition is not allowed"});
    request.status=status;
    request.resolution=String(resolution||"").trim().slice(0,500);
    request.processedAt=new Date();
    await request.save();
    await SellerNotification.create({user:request.user,title:"Return request updated",message:"Your return request status is now "+status.replaceAll("_"," "),type:"order",link:"/account/orders",data:{returnRequestId:request._id,orderId:request.order}});
    return res.json({success:true,returnRequest:request});
  } catch(error) { console.error("Seller return update:",error); return res.status(500).json({success:false,message:"Could not update return request"}); }
};

/* ======================================================
   SELLER NOTIFICATIONS (USER-SCOPED)
====================================================== */
exports.getSellerNotifications = async (req,res) => {
  try {
    const {page,limit,skip}=pagination.parse(req.query);
    const filter={user:req.user._id};
    const [items,total,unread]=await Promise.all([SellerNotification.find(filter).sort({createdAt:-1}).skip(skip).limit(limit).lean(),SellerNotification.countDocuments(filter),SellerNotification.countDocuments({...filter,isRead:false})]);
    return res.json({success:true,...pagination.result(items,total,page,limit),unread});
  } catch(error) { console.error("Seller notifications:",error); return res.status(500).json({success:false,message:"Could not load notifications"}); }
};

exports.markSellerNotificationRead = async (req,res) => {
  try {
    const item=await SellerNotification.findOneAndUpdate({_id:req.params.id,user:req.user._id},{$set:{isRead:true,readAt:new Date()}},{new:true});
    if(!item)return res.status(404).json({success:false,message:"Notification not found"});
    return res.json({success:true,notification:item});
  } catch(error) { return res.status(500).json({success:false,message:"Could not update notification"}); }
};

exports.markAllSellerNotificationsRead = async (req,res) => {
  try {
    const result=await SellerNotification.updateMany({user:req.user._id,isRead:false},{$set:{isRead:true,readAt:new Date()}});
    return res.json({success:true,modifiedCount:result.modifiedCount});
  } catch(error) { return res.status(500).json({success:false,message:"Could not update notifications"}); }
};

/* ======================================================
   SELLER ORDER STATUS — ONLY OWN LINE ITEMS
====================================================== */
exports.updateSellerOrderStatus = async (req,res) => {
  try {
    const nextStatus=req.body.status;
    const transitions={Pending:"Confirmed",Confirmed:"Packed",Packed:"Shipped",Shipped:"Delivered"};
    if(!Object.values(transitions).includes(nextStatus))return res.status(422).json({success:false,message:"Invalid order status"});
    const order=await Order.findOne({_id:req.params.id,"items.seller":req.user._id});
    if(!order)return res.status(404).json({success:false,message:"Order not found"});
    const ownItems=order.items.filter(item=>String(item.seller)===String(req.user._id));
    if(!ownItems.length)return res.status(404).json({success:false,message:"Seller order items not found"});
    const statusRank={Pending:0,Confirmed:1,Packed:2,Shipped:3,Delivered:4,Cancelled:5,Returned:6};
    const toUpdate=ownItems.filter(item=>item.status!==nextStatus && statusRank[item.status]<statusRank[nextStatus]);
    if(toUpdate.some(item=>transitions[item.status]!==nextStatus))return res.status(409).json({success:false,message:"One or more items cannot move to this status"});
    toUpdate.forEach(item=>{item.status=nextStatus;});
    const allStatuses=order.items.map(item=>item.status);
    if(allStatuses.every(status=>status===nextStatus))order.status=nextStatus;
    order.statusHistory.push({status:order.status,note:"Seller updated own order items",updatedAt:new Date()});
    if(nextStatus==="Delivered" && ownItems.length)order.deliveredAt=new Date();
    await order.save();
    const statusLower=nextStatus.toLowerCase();
    if(toUpdate.length)await marketplace.OrderItem.updateMany({order:order._id,seller:req.user._id,variantSku:{$in:toUpdate.map(item=>item.variantSku)}},{$set:{status:statusLower}});
    await SellerNotification.create({user:order.user,title:"Order status updated",message:"A seller has updated an item in your order to "+nextStatus,type:"order",link:"/account/orders",data:{orderId:order._id}});
    return res.json({success:true,orderId:order._id,updatedItems:toUpdate.length,status:nextStatus});
  } catch(error) { console.error("Seller order status:",error); return res.status(500).json({success:false,message:"Could not update order"}); }
};

/* ======================================================
   SELLER DASHBOARD — AUTHORITATIVE, SELLER-SCOPED TOTALS
====================================================== */
exports.getSellerDashboard = async (req,res) => {
  try {
    const sellerId=req.user._id;
    const [store,totalProducts,activeProducts,pendingProducts,lowStockProducts,totalOrders,pendingOrders,deliveredAgg,monthlyAgg,recentOrders,user]=await Promise.all([
      SellerProfile.findOne({user:sellerId}).lean(),
      Product.countDocuments({seller:sellerId,isDeleted:false}),
      Product.countDocuments({seller:sellerId,isDeleted:false,isActive:true,isApproved:true}),
      Product.countDocuments({seller:sellerId,isDeleted:false,status:"pending"}),
      Product.countDocuments({seller:sellerId,isDeleted:false,$expr:{$lte:["$totalStock","$lowStockThreshold"]}}),
      Order.countDocuments({"items.seller":sellerId}),
      Order.countDocuments({"items.seller":sellerId,"items.status":{$in:["Pending","Confirmed","Packed"]}}),
      Order.aggregate([{$unwind:"$items"},{$match:{"items.seller":sellerId,"items.status":"Delivered"}},{$group:{_id:null,gross:{$sum:{$multiply:["$items.price","$items.quantity"]}},commission:{$sum:"$items.commissionAmount"},earnings:{$sum:"$items.sellerEarning"},items:{$sum:1}}}]),
      Order.aggregate([{$unwind:"$items"},{$match:{"items.seller":sellerId,"items.status":"Delivered",createdAt:{$gte:new Date(new Date().getFullYear(),new Date().getMonth(),1)}}},{$group:{_id:null,gross:{$sum:{$multiply:["$items.price","$items.quantity"]}},commission:{$sum:"$items.commissionAmount"},earnings:{$sum:"$items.sellerEarning"},items:{$sum:1}}}]),
      Order.find({"items.seller":sellerId}).select("orderNumber status paymentStatus createdAt items").sort({createdAt:-1}).limit(6).lean(),
      User.findById(sellerId).select("walletBalance")
    ]);
    const recent=recentOrders.map(order=>({...order,items:order.items.filter(item=>String(item.seller)===String(sellerId))}));
    const lifetime=deliveredAgg[0]||{gross:0,commission:0,earnings:0,items:0};
    const month=monthlyAgg[0]||{gross:0,commission:0,earnings:0,items:0};
    return res.json({success:true,store,totalProducts,activeProducts,pendingProducts,totalOrders,pendingOrders,lowStockProducts,totalRevenue:lifetime.gross,totalCommission:lifetime.commission,totalEarnings:lifetime.earnings,monthlyRevenue:month.gross,monthlyCommission:month.commission,monthlyEarnings:month.earnings,deliveredItems:lifetime.items,walletBalance:user?.walletBalance||0,recentOrders:recent});
  } catch(error) { console.error("Seller dashboard:",error); return res.status(500).json({success:false,message:"Failed to load seller dashboard"}); }
};

/* ======================================================
   SELLER ANALYTICS — MONTH/YEAR SERIES FROM OWN DELIVERED ITEMS
====================================================== */
exports.getSellerAnalytics = async (req,res) => {
  try {
    const sellerId=req.user._id;
    const year=Math.max(2020,Math.min(2100,Number(req.query.year)||new Date().getFullYear()));
    const monthlySales=await Order.aggregate([{$unwind:"$items"},{$match:{"items.seller":sellerId,"items.status":"Delivered",createdAt:{$gte:new Date(year,0,1),$lt:new Date(year+1,0,1)}}},{$group:{_id:{$month:"$createdAt"},gross:{$sum:{$multiply:["$items.price","$items.quantity"]}},commission:{$sum:"$items.commissionAmount"},earnings:{$sum:"$items.sellerEarning"},units:{$sum:"$items.quantity"}}},{$sort:{_id:1}}]);
    const totals=monthlySales.reduce((a,m)=>({gross:a.gross+m.gross,commission:a.commission+m.commission,earnings:a.earnings+m.earnings,units:a.units+m.units}),{gross:0,commission:0,earnings:0,units:0});
    return res.json({success:true,year,monthlySales,totals});
  } catch(error) { console.error("Seller analytics:",error); return res.status(500).json({success:false,message:"Could not load sales report"}); }
};


/* ======================================================
   SELLER CANCELS OWN UNFULFILLED ORDER ITEMS
====================================================== */
exports.cancelSellerOrderItems = async (req,res) => {
  try {
    const order=await Order.findOne({_id:req.params.id,"items.seller":req.user._id});
    if(!order)return res.status(404).json({success:false,message:"Order not found"});
    const ownItems=order.items.filter(item=>String(item.seller)===String(req.user._id));
    if(!ownItems.length)return res.status(404).json({success:false,message:"Seller order items not found"});
    const cancellable=ownItems.filter(item=>["Pending","Confirmed"].includes(item.status));
    if(!cancellable.length)return res.status(409).json({success:false,message:"There are no unshipped seller items available to cancel"});
    for(const item of cancellable){
      const product=await Product.findOne({_id:item.productId,seller:req.user._id});
      const variant=product?.variants?.find(v=>v.sku===item.variantSku);
      if(product&&variant){variant.stock+=item.quantity;product.totalStock+=item.quantity;product.inStock=product.totalStock>0;await product.save();await marketplace.Inventory.findOneAndUpdate({product:product._id,variantSku:item.variantSku,seller:req.user._id},{$set:{available:variant.stock},$push:{movements:{type:"release",quantity:item.quantity,reason:"Seller cancelled unfulfilled order item",createdBy:req.user._id}}},{upsert:true,new:true});}
      item.status="Cancelled";
    }
    if(order.items.every(item=>item.status==="Cancelled"))order.status="Cancelled";
    order.statusHistory.push({status:order.status,note:"Seller cancelled own unfulfilled order items",updatedAt:new Date()});
    order.cancelledAt=new Date();
    await order.save();
    await marketplace.OrderItem.updateMany({order:order._id,seller:req.user._id,variantSku:{$in:cancellable.map(item=>item.variantSku)}},{$set:{status:"cancelled"}});
    await SellerNotification.create({user:order.user,title:"Order item cancelled",message:"A seller cancelled an unfulfilled item in your order. If you prepaid, the payment refund will be handled separately.",type:"order",link:"/account/orders",data:{orderId:order._id}});
    return res.json({success:true,orderId:order._id,cancelledItems:cancellable.length,refundRequiresPaymentWorkflow:order.paymentStatus==="PAID"});
  } catch(error){console.error("Seller cancellation:",error);return res.status(500).json({success:false,message:"Could not cancel seller order items"});}
};
