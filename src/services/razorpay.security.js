const crypto=require("crypto");

const isRazorpayTestMode=(env=process.env)=>Boolean(
  env.RAZORPAY_MODE==="test"&&
  String(env.RAZORPAY_KEY_ID||"").startsWith("rzp_test_")&&
  String(env.RAZORPAY_KEY_SECRET||"").length>=1
);

const safeHexEqual=(expectedHex,receivedHex)=>{
  if(typeof receivedHex!=="string"||!/^[a-f0-9]+$/i.test(receivedHex))return false;
  const expected=Buffer.from(expectedHex,"hex");
  const received=Buffer.from(receivedHex,"hex");
  return expected.length===received.length&&crypto.timingSafeEqual(expected,received);
};

const verifyPaymentSignature=(orderId,paymentId,signature,secret)=>{
  if(!orderId||!paymentId||!secret)return false;
  const expected=crypto.createHmac("sha256",secret).update(String(orderId)+"|"+String(paymentId)).digest("hex");
  return safeHexEqual(expected,signature);
};

const verifyWebhookSignature=(rawBody,signature,secret)=>{
  if(!Buffer.isBuffer(rawBody)||!secret)return false;
  const expected=crypto.createHmac("sha256",secret).update(rawBody).digest("hex");
  return safeHexEqual(expected,signature);
};

module.exports={isRazorpayTestMode,verifyPaymentSignature,verifyWebhookSignature};
