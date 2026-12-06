require("dotenv").config();
const connectDB=require("../config/db");
const Category=require("../models/Category");
const categories=[
 {name:"Fashion",slug:"fashion",parentSlug:null},
 {name:"Men",slug:"men",parentSlug:"fashion"},
 {name:"Women",slug:"women",parentSlug:"fashion"},
 {name:"Kids",slug:"kids",parentSlug:"fashion"},
 {name:"Ethnic Wear",slug:"ethnic-wear",parentSlug:"fashion"},
 {name:"Western Wear",slug:"western-wear",parentSlug:"fashion"},
 {name:"Traditional Indian Wear",slug:"traditional-indian-wear",parentSlug:"fashion"},
 {name:"Casual Wear",slug:"casual-wear",parentSlug:"fashion"},
 {name:"Formal Wear",slug:"formal-wear",parentSlug:"fashion"},
 {name:"Sportswear",slug:"sportswear",parentSlug:"fashion"},
 {name:"Winter Wear",slug:"winter-wear",parentSlug:"fashion"},
 {name:"Footwear",slug:"footwear",parentSlug:"fashion"},
 {name:"Sneakers",slug:"sneakers",parentSlug:"footwear"},
 {name:"Sandals and Slippers",slug:"sandals-slippers",parentSlug:"footwear"},
 {name:"Bags and Wallets",slug:"bags-wallets",parentSlug:"fashion"},
 {name:"Fashion Accessories",slug:"accessories",parentSlug:"fashion"},
 {name:"Watches",slug:"watches",parentSlug:"fashion"},
 {name:"Jewellery",slug:"jewellery",parentSlug:"fashion"},
 {name:"Belts and Sunglasses",slug:"belts-sunglasses",parentSlug:"fashion"},
 {name:"Beauty and Fashion Accessories",slug:"beauty-accessories",parentSlug:"fashion"}
];
(async()=>{try{await connectDB();const root=await Category.findOneAndUpdate({slug:"fashion"},{$setOnInsert:{name:"Fashion",slug:"fashion",parent:null,parentSlug:null}},{upsert:true,new:true});for(const c of categories.slice(1)){const parentDoc=c.parentSlug==="footwear"?await Category.findOne({slug:"footwear"}):root;await Category.updateOne({slug:c.slug},{$setOnInsert:{name:c.name,slug:c.slug,parent:parentDoc?._id||root._id,parentSlug:c.parentSlug}},{upsert:true});}console.log("Fashion categories seeded:",categories.length);process.exit(0);}catch(e){console.error(e);process.exit(1)}})();
