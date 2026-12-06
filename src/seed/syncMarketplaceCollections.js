require("dotenv").config();
const connectDB=require("../config/db");
const Product=require("../models/Product"),Order=require("../models/Order"),User=require("../models/User");
const {ProductVariant,Inventory,OrderItem,Wishlist,Payment}=require("../models/MarketplaceModels");
(async()=>{try{
 await connectDB();
 const products=await Product.find({}).select("_id seller variants totalStock lowStockThreshold").lean();
 for(const p of products){for(const v of p.variants||[]){const a=v.attributes||{};await Promise.all([
 ProductVariant.findOneAndUpdate({product:p._id,sku:v.sku},{$set:{size:a.size||"",color:a.color||"",attributes:a,price:v.priceOverride,stock:v.stock||0,isActive:v.isActive!==false}},{upsert:true,new:true}),
 Inventory.findOneAndUpdate({product:p._id,variantSku:v.sku},{$set:{seller:p.seller,available:v.stock||0},$setOnInsert:{reserved:0,lowStockThreshold:p.lowStockThreshold||5}},{upsert:true,new:true})
]);}}
 const orders=await Order.find({}).select("user items razorpay paymentMethod paymentStatus totalAmount").lean();
 for(const o of orders){for(const i of o.items||[]){await OrderItem.findOneAndUpdate({order:o._id,product:i.productId,variantSku:i.variantSku},{$set:{seller:i.seller,title:i.title,thumbnail:i.thumbnail,quantity:i.quantity,unitPrice:i.price,lineTotal:i.price*i.quantity,status:(i.status||"Pending")==="Pending"?"placed":String(i.status||"Pending").toLowerCase()}},{upsert:true,new:true});}
 if(o.razorpay?.orderId){await Payment.findOneAndUpdate({providerOrderId:o.razorpay.orderId},{$set:{order:o._id,user:o.user,provider:"razorpay",providerPaymentId:o.razorpay.paymentId,amount:o.totalAmount,currency:"INR",status:o.paymentStatus==="PAID"?"captured":"created",signatureVerified:o.paymentStatus==="PAID"}},{upsert:true,new:true});}
 else if(o.paymentMethod==="COD"){await Payment.findOneAndUpdate({order:o._id,provider:"cod"},{$setOnInsert:{order:o._id,user:o.user,provider:"cod",amount:o.totalAmount,currency:"INR",status:"created"}},{upsert:true,new:true});}
 }
 const users=await User.find({wishlist:{$exists:true,$ne:[]}}).select("_id wishlist").lean();
 for(const u of users)await Wishlist.findOneAndUpdate({user:u._id},{$set:{products:u.wishlist}},{upsert:true,new:true});
 console.log(JSON.stringify({products:products.length,orders:orders.length,usersWithWishlist:users.length}));
 process.exit(0);
}catch(e){console.error("Marketplace migration failed",e);process.exit(1)}})();
