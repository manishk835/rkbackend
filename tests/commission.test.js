const test=require("node:test");
const assert=require("node:assert/strict");
const {calculateCommission}=require("../src/services/commission");

test("commission is calculated from stored seller contract rate",()=>{
  assert.deepEqual(calculateCommission(1000,10),{commission:10,commissionAmount:100,sellerEarning:900});
  assert.deepEqual(calculateCommission(999,12.5),{commission:12.5,commissionAmount:124.88,sellerEarning:874.12});
  assert.deepEqual(calculateCommission(100,0),{commission:0,commissionAmount:0,sellerEarning:100});
});

test("commission calculator rejects invalid amounts and rates",()=>{
  assert.throws(()=>calculateCommission(-1,10),/Gross amount/);
  assert.throws(()=>calculateCommission(100,101),/commission rate/);
  assert.throws(()=>calculateCommission(100,NaN),/commission rate/);
});
