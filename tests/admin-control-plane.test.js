process.env.JWT_SECRET=process.env.JWT_SECRET||"rkfashion-test-secret-not-for-production";
process.env.RAZORPAY_KEY_ID=process.env.RAZORPAY_KEY_ID||"rzp_test_admin_suite";
process.env.RAZORPAY_KEY_SECRET=process.env.RAZORPAY_KEY_SECRET||"admin-suite-test-secret";
const test=require("node:test");
const assert=require("node:assert/strict");
const {requireAdminPermission,ADMIN_PERMISSION_MATRIX}=require("../src/middlewares/admin-permissions.middleware");
const adminRouter=require("../src/routes/admin.routes");

function invoke(permission,req){let next=false;const res={statusCode:200,status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};requireAdminPermission(permission)(req,res,()=>{next=true;});return {res,next};}

test("authenticated Super Admin receives only server-defined permission checks",()=>{const {res,next}=invoke("orders.manage",{user:{_id:"admin-1",role:"admin",isBlocked:false},body:{role:"customer",permissions:[]}});assert.equal(next,true);assert.equal(res.statusCode,200);});
test("seller cannot call Super Admin permission guard",()=>{const {res,next}=invoke("orders.manage",{user:{_id:"seller-1",role:"seller",sellerStatus:"approved"}});assert.equal(next,false);assert.equal(res.statusCode,403);});
test("customer cannot call Super Admin permission guard",()=>{const {res,next}=invoke("products.manage",{user:{_id:"customer-1",role:"user"}});assert.equal(next,false);assert.equal(res.statusCode,403);});
test("blocked admin is rejected",()=>{const {res,next}=invoke("finance.read",{user:{_id:"admin-1",role:"admin",isBlocked:true}});assert.equal(next,false);assert.equal(res.statusCode,403);});
test("unknown permission fails closed",()=>{const {res,next}=invoke("users.delete.everything",{user:{_id:"admin-1",role:"admin"}});assert.equal(next,false);assert.equal(res.statusCode,500);});
test("permission catalogue covers all requested admin domains",()=>{const all=Object.values(ADMIN_PERMISSION_MATRIX).flat();for(const permission of ["products.manage","inventory.manage","categories.manage","brands.manage","sellers.manage","customers.manage","orders.manage","finance.read","payouts.manage","returns.manage","website.manage","coupons.manage","system.manage","audit.read","notifications.send"])assert.ok(all.includes(permission),permission+" missing");});
test("control plane exposes protected operations for core admin domains",()=>{const paths=adminRouter.stack.filter(x=>x.route).map(x=>x.route.path);for(const p of ["/control/products","/control/inventory","/control/categories","/control/brands","/control/sellers","/control/customers","/control/orders","/control/orders/:id/cancel","/control/finance/summary","/control/returns","/control/returns/:id/refund","/control/banners","/control/coupons","/control/permissions","/control/audit-logs","/control/notifications/broadcast"])assert.ok(paths.includes(p),p+" route missing");});
