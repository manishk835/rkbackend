const express=require("express");
const crypto=require("crypto");
const router=express.Router();
const Order=require("../models/Order");
const {Payment,RazorpayWebhookEvent}=require("../models/MarketplaceModels");
const {isRazorpayTestMode,verifyWebhookSignature}=require("../services/razorpay.security");

router.post("/razorpay",async(req,res)=>{
  let ledger;
  try{
    const signature=req.headers["x-razorpay-signature"];
    const secret=process.env.RAZORPAY_WEBHOOK_SECRET;
    if(!isRazorpayTestMode()||!verifyWebhookSignature(req.body,signature,secret))return res.status(400).send("Invalid Razorpay webhook signature or test-mode configuration");
    let event;
    try{event=JSON.parse(req.body.toString("utf8"));}catch{return res.status(400).send("Invalid webhook JSON");}
    if(!event.id||!event.event)return res.status(400).send("Webhook event ID and type are required");
    const payloadHash=crypto.createHash("sha256").update(req.body).digest("hex");
    try{
      ledger=await RazorpayWebhookEvent.create({eventId:event.id,eventType:event.event,status:"processing",attempts:1,processingAt:new Date(),payloadHash});
    }catch(error){
      if(error.code!==11000)throw error;
      ledger=await RazorpayWebhookEvent.findOne({eventId:event.id});
      if(!ledger)return res.status(500).send("Webhook event ledger unavailable");
      if(ledger.payloadHash&&ledger.payloadHash!==payloadHash)return res.status(400).send("Webhook event ID payload mismatch");
      if(ledger.status==="completed")return res.status(200).json({success:true,duplicate:true});
      if(ledger.status==="processing"&&Date.now()-new Date(ledger.processingAt||0).getTime()<300000)return res.status(503).json({success:false,processing:true,message:"Webhook event is still processing; retry later"});
      ledger.status="processing";ledger.processingAt=new Date();ledger.attempts=(ledger.attempts||0)+1;ledger.error=undefined;await ledger.save();
    }

    const paymentEntity=event.payload?.payment?.entity;
    const refundEntity=event.payload?.refund?.entity;
    if(["payment.authorized","payment.captured","payment.failed"].includes(event.event)){
      if(!paymentEntity?.order_id||!paymentEntity?.id)throw new Error("Payment webhook payload is incomplete");
      const paymentRecord=await Payment.findOne({providerOrderId:paymentEntity.order_id});
      const order=paymentRecord?await Order.findById(paymentRecord.order):await Order.findOne({"razorpay.orderId":paymentEntity.order_id});
      if(!order){ledger.status="completed";ledger.processedAt=new Date();await ledger.save();return res.status(200).json({success:true,ignored:true});}
      if(Number(paymentEntity.amount)!==Math.round(Number(order.totalAmount)*100)||paymentEntity.currency!=="INR")throw new Error("Razorpay webhook amount or currency mismatch");
      if(event.event==="payment.captured"){
        if(order.status==="Cancelled"){
          order.paymentLogs.push({event:"payment.captured.cancelled_order",payload:{paymentId:paymentEntity.id,webhookEventId:event.id}});
          await order.save();
          await Payment.findOneAndUpdate({providerOrderId:paymentEntity.order_id},{$set:{order:order._id,user:order.user,provider:"razorpay",providerPaymentId:paymentEntity.id,amount:Number(paymentEntity.amount)/100,currency:"INR",status:"captured",method:paymentEntity.method,metadata:{cancelledOrderCapture:true,manualRefundReviewRequired:true}},$addToSet:{webhookEventIds:event.id}},{upsert:true,new:true,setDefaultsOnInsert:true});
        }else if(["REFUNDED","PARTIALLY_REFUNDED"].includes(order.paymentStatus)){
          const terminalRecord=await Payment.findOne({providerOrderId:paymentEntity.order_id});
          if(terminalRecord){
            const metadata=terminalRecord.metadata||{};
            const captures=Array.isArray(metadata.lateCaptures)?metadata.lateCaptures:[];
            if(!captures.some(capture=>capture.paymentId===paymentEntity.id))terminalRecord.metadata={...metadata,manualRefundReviewRequired:true,lateCaptures:[...captures,{paymentId:paymentEntity.id,eventId:event.id,amount:Number(paymentEntity.amount)/100,receivedAt:new Date()}]};
            terminalRecord.webhookEventIds.addToSet(event.id);
            await terminalRecord.save();
          }
          order.paymentLogs.push({event:"payment.captured_after_refund_review",payload:{paymentId:paymentEntity.id,webhookEventId:event.id}});
          await order.save();
        }else if(order.paymentStatus==="PAID"&&String(order.razorpay?.paymentId)!==String(paymentEntity.id)){
          const duplicateRecord=await Payment.findOne({providerOrderId:paymentEntity.order_id});
          if(duplicateRecord){
            const metadata=duplicateRecord.metadata||{};
            const captures=Array.isArray(metadata.duplicateCaptures)?metadata.duplicateCaptures:[];
            if(!captures.some(capture=>capture.paymentId===paymentEntity.id)){
              duplicateRecord.metadata={...metadata,duplicatePayment:true,manualRefundReviewRequired:true,duplicateCaptures:[...captures,{paymentId:paymentEntity.id,amount:Number(paymentEntity.amount)/100,currency:paymentEntity.currency,method:paymentEntity.method,eventId:event.id,receivedAt:new Date()}]};
            }
            duplicateRecord.webhookEventIds.addToSet(event.id);
            await duplicateRecord.save();
          }else{
            await Payment.create({order:order._id,user:order.user,provider:"razorpay",providerOrderId:paymentEntity.order_id,providerPaymentId:paymentEntity.id,amount:Number(paymentEntity.amount)/100,currency:"INR",status:"captured",method:paymentEntity.method,metadata:{duplicatePayment:true,manualRefundReviewRequired:true,duplicateCaptures:[{paymentId:paymentEntity.id,amount:Number(paymentEntity.amount)/100,eventId:event.id}]},webhookEventIds:[event.id]});
          }
          order.paymentLogs.push({event:"payment.duplicate_capture_review",payload:{paymentId:paymentEntity.id,webhookEventId:event.id}});
          await order.save();
        }else{
          if(order.paymentStatus!=="PAID"){
            order.paymentStatus="PAID";order.status="Confirmed";order.razorpay.paymentId=paymentEntity.id;
            order.paymentLogs.push({event:event.event,payload:{paymentId:paymentEntity.id,webhookEventId:event.id,amount:paymentEntity.amount,currency:paymentEntity.currency}});
            await order.save();
          }
          await Payment.findOneAndUpdate({providerOrderId:paymentEntity.order_id},{$set:{order:order._id,user:order.user,provider:"razorpay",providerPaymentId:paymentEntity.id,amount:Number(paymentEntity.amount)/100,currency:"INR",status:"captured",method:paymentEntity.method},$addToSet:{webhookEventIds:event.id}},{upsert:true,new:true,setDefaultsOnInsert:true});
        }
      }else if(event.event==="payment.authorized"){
        if(!["PAID","REFUNDED","PARTIALLY_REFUNDED"].includes(order.paymentStatus)){order.paymentStatus="AUTHORIZED";await order.save();}
        await Payment.findOneAndUpdate({providerOrderId:paymentEntity.order_id,status:{$ne:"captured"}},{$set:{providerPaymentId:paymentEntity.id,status:"authorized",method:paymentEntity.method},$addToSet:{webhookEventIds:event.id}},{upsert:true,new:true,setDefaultsOnInsert:true});
      }else{
        if(!["PAID","REFUNDED","PARTIALLY_REFUNDED"].includes(order.paymentStatus)){order.paymentStatus="FAILED";order.paymentLogs.push({event:event.event,payload:{paymentId:paymentEntity.id,errorCode:paymentEntity.error_code,errorDescription:paymentEntity.error_description,webhookEventId:event.id}});await order.save();}
        await Payment.findOneAndUpdate({providerOrderId:paymentEntity.order_id,status:{$ne:"captured"}},{$set:{providerPaymentId:paymentEntity.id,status:"failed",failureReason:paymentEntity.error_description||"Payment failed"},$addToSet:{webhookEventIds:event.id}},{new:true});
      }
    }else if(event.event==="refund.processed"&&refundEntity?.payment_id){
      const payment=await Payment.findOne({providerPaymentId:refundEntity.payment_id});
      if(payment){
        const refundIds=payment.metadata?.refundIds||[];
        if(!refundIds.includes(refundEntity.id)){
          payment.refundAmount=Math.round(((Number(payment.refundAmount)||0)+Number(refundEntity.amount)/100)*100)/100;
          payment.status=payment.refundAmount+0.01>=payment.amount?"refunded":"partially_refunded";
          payment.metadata={...(payment.metadata||{}),refundIds:[...refundIds,refundEntity.id],lastRefundId:refundEntity.id};
          await payment.save();
        }
        if(payment.status==="refunded")await Order.updateOne({_id:payment.order},{$set:{paymentStatus:"REFUNDED"}});
      }
    }else if(event.event==="refund.failed"){
      if(refundEntity?.payment_id)await Payment.updateOne({providerPaymentId:refundEntity.payment_id},{$set:{failureReason:refundEntity.error_description||"Refund failed"}});
    }
    ledger.status="completed";ledger.processedAt=new Date();ledger.error=undefined;await ledger.save();
    return res.status(200).json({success:true,received:true});
  }catch(error){
    console.error("Razorpay webhook processing failed:",error);
    if(ledger){ledger.status="failed";ledger.error=String(error.message||"Webhook processing failed").slice(0,500);await ledger.save().catch(()=>{});}
    return res.status(500).send("Webhook processing failed");
  }
});
module.exports=router;
