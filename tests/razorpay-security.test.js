const test=require("node:test");
const assert=require("node:assert/strict");
const crypto=require("crypto");
const {isRazorpayTestMode,verifyPaymentSignature,verifyWebhookSignature}=require("../src/services/razorpay.security");

test("only explicitly configured rzp_test credentials enable payments",()=>{
  assert.equal(isRazorpayTestMode({RAZORPAY_MODE:"test",RAZORPAY_KEY_ID:"rzp_test_123",RAZORPAY_KEY_SECRET:"secret"}),true);
  assert.equal(isRazorpayTestMode({RAZORPAY_MODE:"live",RAZORPAY_KEY_ID:"rzp_live_123",RAZORPAY_KEY_SECRET:"secret"}),false);
  assert.equal(isRazorpayTestMode({RAZORPAY_MODE:"test",RAZORPAY_KEY_ID:"rzp_live_123",RAZORPAY_KEY_SECRET:"secret"}),false);
  assert.equal(isRazorpayTestMode({RAZORPAY_MODE:"test",RAZORPAY_KEY_ID:"",RAZORPAY_KEY_SECRET:"secret"}),false);
});

test("payment signature verifies exact provider order and payment pair",()=>{
  const secret="test_secret";
  const signature=crypto.createHmac("sha256",secret).update("order_123|pay_456").digest("hex");
  assert.equal(verifyPaymentSignature("order_123","pay_456",signature,secret),true);
  assert.equal(verifyPaymentSignature("order_123","pay_wrong",signature,secret),false);
  assert.equal(verifyPaymentSignature("order_123","pay_456","invalid",secret),false);
});

test("webhook signature verifies raw bytes only",()=>{
  const secret="webhook_secret";
  const raw=Buffer.from('{"event":"payment.captured"}');
  const signature=crypto.createHmac("sha256",secret).update(raw).digest("hex");
  assert.equal(verifyWebhookSignature(raw,signature,secret),true);
  assert.equal(verifyWebhookSignature(Buffer.from(raw.toString()+" "),signature,secret),false);
  assert.equal(verifyWebhookSignature(raw,signature,null),false);
  assert.equal(verifyWebhookSignature(raw.toString(),signature,secret),false);
});
