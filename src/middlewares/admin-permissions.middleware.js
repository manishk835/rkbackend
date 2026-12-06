const PERMISSIONS=Object.freeze({
 dashboard:["dashboard.read"],products:["products.manage"],inventory:["inventory.manage"],categories:["categories.manage"],brands:["brands.manage"],sellers:["sellers.manage"],customers:["customers.manage"],orders:["orders.manage"],finance:["finance.read","payouts.manage"],returns:["returns.manage"],website:["website.manage"],coupons:["coupons.manage"],system:["system.manage"],audit:["audit.read"],notifications:["notifications.send"]
});
exports.requireAdminPermission=permission=>(req,res,next)=>{
 if(!req.user||req.user.role!=="admin"||req.user.isBlocked)return res.status(403).json({success:false,message:"Super Admin access required"});
 if(!Object.values(PERMISSIONS).flat().includes(permission))return res.status(500).json({success:false,message:"Unknown admin permission"});
 // This deployment intentionally has one Super Admin role; all permissions are server-defined.
 // Frontend-supplied role/permission claims are never read.
 req.adminPermission=permission;
 return next();
};
exports.ADMIN_PERMISSION_MATRIX=PERMISSIONS;
