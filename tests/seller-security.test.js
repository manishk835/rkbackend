process.env.JWT_SECRET = process.env.JWT_SECRET || "rkfashion-test-secret-not-for-production";
const test = require("node:test");
const assert = require("node:assert/strict");
const { requireRole, approvedSeller } = require("../src/middlewares/auth.middleware");
const router = require("../src/routes/seller.routes");
const sellerController = require("../src/controllers/seller.controller");
const marketplace = require("../src/models/MarketplaceModels");

function run(middleware, req) {
  let nextCalled = false;
  const res = { statusCode: 200, status(code){this.statusCode=code;return this;}, json(body){this.body=body;return this;} };
  middleware(req,res,()=>{nextCalled=true;});
  return {res,nextCalled};
}

test("customer cannot enter seller dashboard role guard",()=>{
  const {res,nextCalled}=run(requireRole("seller"),{user:{role:"user"}});
  assert.equal(res.statusCode,403);assert.equal(nextCalled,false);
});

test("seller role without approval cannot enter seller dashboard",()=>{
  const {res,nextCalled}=run(approvedSeller,{user:{role:"seller",sellerStatus:"pending"}});
  assert.equal(res.statusCode,403);assert.equal(nextCalled,false);
});

test("suspended seller cannot enter seller dashboard",()=>{
  const {res,nextCalled}=run(approvedSeller,{user:{role:"seller",sellerStatus:"suspended"}});
  assert.equal(res.statusCode,403);assert.equal(nextCalled,false);
});

test("approved seller passes seller dashboard guard",()=>{
  const {nextCalled}=run(approvedSeller,{user:{role:"seller",sellerStatus:"approved"}});
  assert.equal(nextCalled,true);
});

test("every seller API route is protected by auth, seller role and approval middleware",()=>{
  const routes=router.stack.filter(layer=>layer.route);
  assert.ok(routes.length>=20,"expected complete seller route set");
  for(const layer of routes){
    const names=layer.route.stack.map(item=>item.handle.name);
    assert.ok(names.includes("exports.protect"),layer.route.path+" missing protect");
    assert.ok(names.includes("exports.approvedSeller"),layer.route.path+" missing approvedSeller");
  }
});

test("seller profile query is scoped to authenticated seller id",async()=>{
  const original=marketplace.Seller.findOne;let captured;
  marketplace.Seller.findOne=(filter)=>{captured=filter;return {lean:async()=>({_id:"store-1"})};};
  try{
    const req={user:{_id:"seller-123"}};let payload;
    const res={status(code){this.code=code;return this;},json(body){payload=body;return this;}};
    await sellerController.getSellerProfile(req,res);
    assert.deepEqual(captured,{user:"seller-123"});
    assert.equal(payload.store._id,"store-1");
  }finally{marketplace.Seller.findOne=original;}
});

test("seller routes include ownership-sensitive returns, reviews, notifications and inventory",()=>{
  const paths=router.stack.filter(layer=>layer.route).map(layer=>layer.route.path);
  for(const path of ["/products/:id","/orders/:id/status","/orders/:id/cancel","/inventory","/reviews","/returns","/notifications","/profile"]) assert.ok(paths.includes(path),path+" route missing");
});
