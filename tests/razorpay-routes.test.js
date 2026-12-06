const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");

test("customer payment routes use authenticated customer access",()=>{
  const routes=fs.readFileSync(path.join(root,"src/routes/order.routes.js"),"utf8");
  assert.match(routes,/\/razorpay\/create[\s\S]*?\.\.\.customerAccess/);
  assert.match(routes,/\/razorpay\/verify[\s\S]*?\.\.\.customerAccess/);
  assert.match(routes,/\/razorpay\/config[\s\S]*?\.\.\.customerAccess/);
  assert.match(routes,/router\.post\([\s\S]*?\.\.\.customerAccess[\s\S]*?createOrder/);
});

test("webhook raw body parser is mounted before JSON parsing",()=>{
  const app=fs.readFileSync(path.join(root,"src/index.js"),"utf8");
  assert.ok(app.indexOf("/api/webhook")<app.indexOf("express.json({"));
  const webhook=fs.readFileSync(path.join(root,"src/routes/webhook.routes.js"),"utf8");
  assert.match(webhook,/verifyWebhookSignature/);
  assert.match(webhook,/RazorpayWebhookEvent/);
});

test("server requires checkout idempotency and verifies provider capture before PAID",()=>{
  const controller=fs.readFileSync(path.join(root,"src/controllers/order.controller.js"),"utf8");
  assert.match(controller,/Idempotency-Key/);
  assert.match(controller,/rpPayment\.status!=="captured"/);
  assert.match(controller,/verifyPaymentSignature/);
  assert.match(controller,/isRazorpayTestMode/);
});
