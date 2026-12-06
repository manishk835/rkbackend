// src/controllers/product.controller.js

const Product = require("../models/Product");
const Notification = require("../models/Notification");
const { Inventory, ProductVariant } = require("../models/MarketplaceModels");
const syncInventory = async (product) => {
  const variants=product.variants||[];
  await Promise.all(variants.map(async v => {
    const attrs=v.attributes?.toObject?.()||v.attributes||{};
    await Promise.all([
      Inventory.findOneAndUpdate({product:product._id,variantSku:v.sku},{$set:{seller:product.seller,available:v.stock},$setOnInsert:{reserved:0,lowStockThreshold:product.lowStockThreshold||5}},{upsert:true,new:true,setDefaultsOnInsert:true}),
      ProductVariant.findOneAndUpdate({product:product._id,sku:v.sku},{$set:{size:attrs.size||"",color:attrs.color||"",attributes:attrs,price:v.priceOverride,stock:v.stock,isActive:v.isActive!==false}},{upsert:true,new:true,setDefaultsOnInsert:true})
    ]);
  }));
  const skus=variants.map(v=>v.sku);
  await Promise.all([
    Inventory.deleteMany({product:product._id,variantSku:{$nin:skus}}),
    ProductVariant.deleteMany({product:product._id,sku:{$nin:skus}})
  ]);
};
const Category = require("../models/Category");
const slugify = require("slugify");
const FASHION_SUBCATEGORY_SLUGS = new Set(["men","women","kids","ethnic-wear","western-wear","traditional-indian-wear","casual-wear","formal-wear","sportswear","winter-wear","footwear","sneakers","sandals-slippers","bags-wallets","accessories","watches","jewellery","belts-sunglasses","beauty-accessories"]);
const normalizeFashionCategory = (category, subCategory) => {
  let root = String(category || "").trim().toLowerCase();
  let child = String(subCategory || "").trim().toLowerCase();
  if (root !== "fashion" && !child) { child = root; root = "fashion"; }
  return { category: root, subCategory: child };
};

/* ======================================================
   CREATE PRODUCT
====================================================== */

exports.createProduct = async (req, res) => {
  try {
    const {
      name,
      title,
      price,
      category,
      subCategory,
      description,
      shortDescription,
      variants = [],
      attributes = {},
      images = [],
      thumbnail,
      brand,
      originalPrice,
      discountPercent,
    } = req.body;

    /* ================= NORMALIZE ================= */

    const productTitle = (title || name || "").trim();

    /* ================= VALIDATION ================= */

    if (!productTitle || !Number.isFinite(Number(price)) || Number(price) <= 0 || !category || typeof description !== "string" || description.trim().length < 10) {
      return res.status(400).json({
        message: "Title, price, category required",
      });
    }

    if (!Array.isArray(variants) || !variants.length || variants.length > 100) {
      return res.status(400).json({
        message: "At least one variant required",
      });
    }

    if (!Array.isArray(images) || !images.length || images.length > 6 || images.some(image => !image?.url || !image?.public_id || !String(image.url).startsWith("https://res.cloudinary.com/"))) {
      return res.status(400).json({
        message: "Images required",
      });
    }

    /* ================= FASHION TAXONOMY ================= */

    const taxonomy = normalizeFashionCategory(category, subCategory);
    if (taxonomy.category !== "fashion" || !taxonomy.subCategory) {
      return res.status(422).json({ success:false, message:"Products must belong to the fashion category and a valid fashion subcategory" });
    }
    const [categoryDoc, subCategoryDoc] = await Promise.all([
      Category.findOne({ slug:"fashion", isActive:true }),
      Category.findOne({ slug:taxonomy.subCategory, isActive:true })
    ]);
    if (!categoryDoc || !subCategoryDoc || !FASHION_SUBCATEGORY_SLUGS.has(taxonomy.subCategory)) {
      return res.status(422).json({ success:false, message:"Invalid fashion subcategory" });
    }

    /* ================= SKU VALIDATION ================= */

    const skus = variants
      .map((v) => v.sku)
      .filter(Boolean);

    const duplicate = skus.filter(
      (s, i) => skus.indexOf(s) !== i
    );

    if (duplicate.length) {
      return res.status(400).json({
        message: `Duplicate SKU: ${[
          ...new Set(duplicate),
        ].join(", ")}`,
      });
    }

    const existingSku = await Product.findOne({
      "variants.sku": { $in: skus },
    });

    if (existingSku) {
      return res.status(400).json({
        message: "SKU already exists",
      });
    }

    /* ================= STOCK ================= */

    if (variants.some(v => !v?.sku || !Number.isFinite(Number(v.stock)) || Number(v.stock) < 0 || (v.priceOverride !== undefined && Number(v.priceOverride) < 0))) return res.status(422).json({success:false,message:"Each variant needs a SKU and valid non-negative stock and price"});
    if (originalPrice !== undefined && Number(originalPrice) < Number(price)) return res.status(422).json({success:false,message:"Original price cannot be lower than selling price"});
    if (discountPercent !== undefined && (!Number.isFinite(Number(discountPercent)) || Number(discountPercent) < 0 || Number(discountPercent) > 100)) return res.status(422).json({success:false,message:"Discount must be between 0 and 100"});
    const totalStock = variants.reduce((acc, v) => acc + Number(v.stock), 0);

    /* ================= SLUG ================= */

    const baseSlug = slugify(productTitle, {
      lower: true,
      strict: true,
      trim: true,
    });

    const slug = `${baseSlug}-${Date.now()}`;

    /* ================= CREATE ================= */

    const product = await Product.create({
      title: productTitle,
      name: productTitle,

      slug,

      description,
      shortDescription,

      price: Number(price),

      category: taxonomy.category,
      subCategory: taxonomy.subCategory,

      brand,
      originalPrice: originalPrice === undefined ? undefined : Number(originalPrice),
      discountPercent: Number(originalPrice) > Number(price) ? Math.round(((Number(originalPrice) - Number(price)) / Number(originalPrice)) * 100) : 0,
      isApproved: false,
      isActive: false,
      status: "pending",

      attributes,
      variants,

      totalStock,

      thumbnail:
        thumbnail ||
        images?.[0]?.url ||
        images?.[0],

      images,

      seller: req.user._id,
    });

    await syncInventory(product);

    return res.status(201).json({
      message: "Product created",
      product,
    });

  } catch (err) {
    console.error("CREATE PRODUCT ERROR:", err);

    return res.status(500).json({
      message: err.message || "Create failed",
    });
  }
};

/* ======================================================
   UPDATE PRODUCT
====================================================== */

exports.updateProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const variants = req.body.variants;
    const allowedFields = ["title","name","price","category","subCategory","description","shortDescription","variants","attributes","images","thumbnail","brand","tags","searchKeywords","originalPrice","discountPercent","material","fit","pattern","careInstructions"];
    if (req.user?.role === "admin") allowedFields.push("isActive","isFeatured","isNewArrival","isBestSeller");
    const updateData = {};
    for (const key of allowedFields) if (req.body[key] !== undefined) updateData[key] = req.body[key];
    if (updateData.category !== undefined || updateData.subCategory !== undefined) {
      const existingProduct = await Product.findById(id).select("category subCategory");
      if (!existingProduct) return res.status(404).json({ success:false, message:"Product not found" });
      const taxonomy = normalizeFashionCategory(updateData.category ?? existingProduct.category, updateData.subCategory ?? existingProduct.subCategory);
      if (taxonomy.category !== "fashion" || !taxonomy.subCategory || (!FASHION_SUBCATEGORY_SLUGS.has(taxonomy.subCategory) || !(await Category.exists({slug:taxonomy.subCategory,isActive:true})))) {
        return res.status(422).json({success:false,message:"Only valid fashion subcategories are allowed"});
      }
      updateData.category = taxonomy.category;
      updateData.subCategory = taxonomy.subCategory;
    }

    /* ================= SKU VALIDATION ================= */

    if (Array.isArray(variants) && variants.length) {

      const skus = variants
        .map((v) => v.sku)
        .filter(Boolean);

      const duplicate = skus.filter(
        (s, i) => skus.indexOf(s) !== i
      );

      if (duplicate.length) {
        return res.status(400).json({
          message: `Duplicate SKU: ${[
            ...new Set(duplicate),
          ].join(", ")}`,
        });
      }

      const existing = await Product.findOne({
        _id: { $ne: id },
        "variants.sku": { $in: skus },
      });

      if (existing) {
        return res.status(400).json({
          message: "SKU already exists",
        });
      }
    }

    /* ================= STOCK ================= */

    const totalStock = Array.isArray(variants) ? variants.reduce((acc,v)=>acc+(Number(v.stock)||0),0) : undefined;

    /* ================= UPDATE ================= */

    const ownershipFilter = req.user?.role === "admin" ? { _id:id } : { _id:id, seller:req.user._id };
    const product = await Product.findOneAndUpdate(
      ownershipFilter,
      {
        $set: {
          ...updateData,
          ...(updateData.category ? { category: updateData.category.toLowerCase() } : {}),
          ...(updateData.subCategory ? { subCategory: updateData.subCategory.toLowerCase() } : {}),
          ...(totalStock !== undefined ? { totalStock } : {}),
        },
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!product) {
      return res.status(404).json({
        message: "Product not found or unauthorized",
      });
    }

    await syncInventory(product);

    return res.json({
      message: "Product updated",
      product,
    });

  } catch (err) {
    console.error("UPDATE PRODUCT ERROR:", err);

    return res.status(500).json({
      message: err.message || "Update failed",
    });
  }
};

/* ======================================================
   GET PRODUCTS
====================================================== */

exports.getProducts = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 12,
      sort,
      category,
      filter,
    } = req.query;

    const pageNum = Number(page);
    const limitNum = Number(limit);

    const skip =
      (pageNum - 1) * limitNum;

    /* ================= QUERY ================= */

    const query = {
      isActive: true,
      isApproved: true,
      isDeleted: false,
    };

    const isCategorySelected =
      category && category !== "all";

    if (isCategorySelected) {
      query.category = {
        $regex: new RegExp(
          `^${category}$`,
          "i"
        ),
      };
    }

    if (!isCategorySelected) {
      if (filter === "featured") {
        query.isFeatured = true;
      }

      if (filter === "new") {
        query.isNewArrival = true;
      }

      if (filter === "best") {
        query.isBestSeller = true;
      }
    }

    /* ================= SORT ================= */

    let sortQuery = {
      createdAt: -1,
    };

    if (sort === "price-low") {
      sortQuery = { price: 1 };
    }

    if (sort === "price-high") {
      sortQuery = { price: -1 };
    }

    if (sort === "az") {
      sortQuery = {
        title: 1,
        name: 1,
      };
    }

    /* ================= FETCH ================= */

    const [products, total] =
      await Promise.all([
        Product.find(query)
          .select(
            "-variants.sku -__v"
          )
          .sort(sortQuery)
          .skip(skip)
          .limit(limitNum)
          .lean(),

        Product.countDocuments(query),
      ]);

    return res.json({
      success: true,

      products,

      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(
          total / limitNum
        ),
      },
    });

  } catch (error) {
    console.error(
      "Get Products Error:",
      error
    );

    return res.status(500).json({
      success: false,
      products: [],
    });
  }
};

/* ======================================================
   GET PRODUCT BY SLUG
====================================================== */

exports.getProductBySlug = async (
  req,
  res
) => {
  try {

    const product =
      await Product.findOne({
        slug: req.params.slug,
        isDeleted: false,
      });

    if (!product) {
      return res.status(404).json({
        message: "Product not found",
      });
    }

    return res.json(product);

  } catch (error) {

    console.error(
      "Get Product By Slug Error:",
      error
    );

    return res.status(500).json({
      message: "Fetch failed",
    });
  }
};

/* ======================================================
   GET PRODUCT BY ID
====================================================== */

exports.getProductById = async (
  req,
  res
) => {
  try {

    const product =
      await Product.findOne({ _id:req.params.id, isActive:true, isApproved:true, isDeleted:false }).lean();

    if (!product) {
      return res.status(404).json({
        message: "Product not found",
      });
    }

    return res.json({
      product,
    });

  } catch (err) {

    return res.status(500).json({
      message: "Fetch failed",
    });
  }
};

/* ======================================================
   GET PRODUCTS BY CATEGORY
====================================================== */

exports.getProductsByCategory = async (req,res) => {
  try {
    const category=String(req.params.category||"").toLowerCase();
    const page=Math.max(1,parseInt(req.query.page,10)||1);
    const limit=Math.max(1,Math.min(60,parseInt(req.query.limit,10)||24));
    const filter={category,isActive:true,isApproved:true,isDeleted:false};
    if(req.query.type) filter.subCategory={$in:String(req.query.type).split(",").slice(0,20)};
    if(req.query.brand) filter.brand={$in:String(req.query.brand).split(",").slice(0,30)};
    if(req.query.available==="true") filter.totalStock={$gt:0};
    if(req.query.minPrice!==undefined||req.query.maxPrice!==undefined){
      filter.price={};
      const min=Number(req.query.minPrice),max=Number(req.query.maxPrice);
      if(req.query.minPrice!==undefined&&Number.isFinite(min)&&min>=0)filter.price.$gte=min;
      if(req.query.maxPrice!==undefined&&Number.isFinite(max)&&max>=0)filter.price.$lte=max;
    }
    if(req.query.rating!==undefined){const rating=Number(req.query.rating);if(Number.isFinite(rating)&&rating>=1&&rating<=5)filter.rating={$gte:rating};}
    if(req.query.attributes){
      let attrs;try{attrs=JSON.parse(req.query.attributes)}catch{return res.status(400).json({success:false,message:"Invalid attributes filter"});}
      for(const key of ["size","color"]){if(attrs[key]){const values=Array.isArray(attrs[key])?attrs[key]:[attrs[key]];filter["variants.attributes."+key]={$in:values.slice(0,20).map(String)};}}
    }
    const sortMap={"price-low":{price:1},"price-high":{price:-1},"rating":{rating:-1},"popularity":{purchases:-1,views:-1},"newest":{createdAt:-1},"az":{title:1,name:1}};
    const sortQuery=sortMap[req.query.sort]||{createdAt:-1};
    const skip=(page-1)*limit;
    const [products,total,brands,subCategories,priceAgg]=await Promise.all([
      Product.find(filter).select("-__v").sort(sortQuery).skip(skip).limit(limit).lean(),
      Product.countDocuments(filter),
      Product.aggregate([{$match:{category,isActive:true,isApproved:true,isDeleted:false}},{$group:{_id:"$brand",count:{$sum:1}}},{$sort:{_id:1}}]),
      Product.aggregate([{$match:{category,isActive:true,isApproved:true,isDeleted:false}},{$group:{_id:"$subCategory",count:{$sum:1}}},{$sort:{_id:1}}]),
      Product.aggregate([{$match:{category,isActive:true,isApproved:true,isDeleted:false}},{$group:{_id:null,minPrice:{$min:"$price"},maxPrice:{$max:"$price"}}}])
    ]);
    const sizes=new Set(),colors=new Set();
    products.forEach(p=>(p.variants||[]).forEach(v=>{const a=v.attributes||{};if(a.size)sizes.add(String(a.size));if(a.color)colors.add(String(a.color));}));
    return res.json({success:true,products,total,pagination:{page,limit,totalPages:Math.ceil(total/limit)},filters:{brands,subCategories,sizes:[...sizes].map(_id=>({_id})),colors:[...colors].map(_id=>({_id})),ratings:[5,4,3,2,1],priceRange:priceAgg[0]||{minPrice:0,maxPrice:0}}});
  } catch(error) {
    console.error("Get Products By Category Error:",error);
    return res.status(500).json({success:false,message:"Unable to load category products",products:[],filters:{}});
  }
};

/* ======================================================
   SEARCH PRODUCTS
====================================================== */

exports.searchProducts = async (req,res) => {
  try {
    const q=String(req.query.q||"").trim();
    if(!q)return res.json({success:true,products:[],total:0,pagination:{page:1,limit:24,totalPages:0}});
    if(q.length>80)return res.status(422).json({success:false,message:"Search query is too long"});
    const specials=new Set([".","*","+","?","^","$","{","}","(",")","|","[","]",String.fromCharCode(92)]);
    const slash=String.fromCharCode(92);
    const safeQuery=q.split("").map(ch=>specials.has(ch)?slash+ch:ch).join("");
    const regex=new RegExp(safeQuery,"i");
    const page=Math.max(1,parseInt(req.query.page,10)||1);
    const limit=Math.max(1,Math.min(60,parseInt(req.query.limit,10)||24));
    const filter={isActive:true,isApproved:true,isDeleted:false,$or:[{title:regex},{name:regex},{category:regex},{subCategory:regex},{brand:regex}]};
    if(req.query.category)filter.category=String(req.query.category).toLowerCase();
    if(req.query.brand)filter.brand={$in:String(req.query.brand).split(",").slice(0,20)};
    if(req.query.available==="true")filter.totalStock={$gt:0};
    if(req.query.rating!==undefined){const rating=Number(req.query.rating);if(Number.isFinite(rating)&&rating>=1&&rating<=5)filter.rating={$gte:rating};}
    if(req.query.minPrice!==undefined||req.query.maxPrice!==undefined){
      filter.price={};
      const min=Number(req.query.minPrice),max=Number(req.query.maxPrice);
      if(req.query.minPrice!==undefined&&Number.isFinite(min)&&min>=0)filter.price.$gte=min;
      if(req.query.maxPrice!==undefined&&Number.isFinite(max)&&max>=0)filter.price.$lte=max;
    }
    const sortMap={"newest":{createdAt:-1},"price-low":{price:1},"price-high":{price:-1},"rating":{rating:-1},"popularity":{purchases:-1,views:-1}};
    const sort=sortMap[req.query.sort]||sortMap.newest;
    const skip=(page-1)*limit;
    const [products,total]=await Promise.all([
      Product.find(filter).select("title name slug price originalPrice discountPercent thumbnail rating totalReviews images totalStock brand category subCategory").sort(sort).skip(skip).limit(limit).lean(),
      Product.countDocuments(filter)
    ]);
    return res.json({success:true,products,total,pagination:{page,limit,totalPages:Math.ceil(total/limit)}});
  } catch(error) {
    console.error("Search Products Error:",error);
    return res.status(500).json({success:false,message:"Search failed",products:[],total:0,pagination:{page:1,limit:24,totalPages:0}});
  }
};

/* ======================================================
   GET ALL PRODUCTS
====================================================== */

exports.getAllProducts = async (
  req,
  res
) => {
  try {

    let {
      sort,
      brand,
      rating,
      minPrice,
      maxPrice,
      page = 1,
      limit = 12,
      filter,
      category,
    } = req.query;

    page = Math.max(1, Number(page) || 1);
    limit = Math.max(1, Math.min(60, Number(limit) || 12));

    const skip =
      (page - 1) * limit;

    /* ================= QUERY ================= */

    const query = {
      isActive: true,
      isApproved: true,
      isDeleted: false,
    };

    if (
      category &&
      category !== "all"
    ) {
      query.category = {
        $regex: new RegExp(
          `^${category}$`,
          "i"
        ),
      };
    }

    if (
      !category ||
      category === "all"
    ) {
      if (filter === "featured") {
        query.isFeatured = true;
      }

      if (filter === "new") {
        query.isNewArrival = true;
      }

      if (filter === "best") {
        query.isBestSeller = true;
      }
    }

    if (req.query.available === "true") query.totalStock = { $gt: 0 };

    if (brand) {
      query.brand = {
        $in: brand.split(","),
      };
    }

    if (rating) {
      query.rating = {
        $gte: Number(rating),
      };
    }

    if (minPrice || maxPrice) {

      query.price = {};

      if (minPrice) {
        query.price.$gte =
          Number(minPrice);
      }

      if (maxPrice) {
        query.price.$lte =
          Number(maxPrice);
      }
    }

    /* ================= SORT ================= */

    let sortQuery = {
      createdAt: -1,
    };

    if (sort === "az") {
      sortQuery = {
        title: 1,
        name: 1,
      };
    }

    if (sort === "price-low") {
      sortQuery = { price: 1 };
    }

    if (sort === "price-high") {
      sortQuery = { price: -1 };
    }

    if (sort === "rating") {
      sortQuery = { rating: -1 };
    }

    /* ================= FETCH ================= */

    const [products, total] =
      await Promise.all([
        Product.find(query)
          .select(
            "-variants.sku -__v"
          )
          .sort(sortQuery)
          .skip(skip)
          .limit(limit)
          .lean(),

        Product.countDocuments(query),
      ]);

    /* ================= FILTERS ================= */

    const baseMatch = {
      isActive: true,
      isApproved: true,
      isDeleted: false,
    };

    if (
      category &&
      category !== "all"
    ) {
      baseMatch.category =
        category.toLowerCase();
    }

    const brands =
      await Product.aggregate([
        { $match: baseMatch },

        {
          $group: {
            _id: "$brand",
            count: {
              $sum: 1,
            },
          },
        },

        {
          $sort: { _id: 1 },
        },
      ]);

    const priceAgg =
      await Product.aggregate([
        { $match: baseMatch },

        {
          $group: {
            _id: null,

            minPrice: {
              $min: "$price",
            },

            maxPrice: {
              $max: "$price",
            },
          },
        },
      ]);

    return res.json({
      products,
      total,
      page,

      totalPages: Math.ceil(
        total / limit
      ),

      filters: {
        brands,

        ratings: [
          5,
          4,
          3,
          2,
          1,
        ],

        priceRange:
          priceAgg[0] || {
            minPrice: 0,
            maxPrice: 0,
          },
      },
    });

  } catch (error) {

    console.error(
      "Get All Products Error:",
      error
    );

    return res.status(500).json({
      products: [],
      total: 0,
      filters: {},
    });
  }
};

/* ======================================================
   LOW STOCK
====================================================== */

exports.getLowStockProducts =
  async (req, res) => {
    try {

      const products =
        await Product.find({
          totalStock: {
            $lte: 5,
          },

          isActive: true,
          isDeleted: false,
        }).select(
          "title totalStock"
        );

      return res.json(products);

    } catch (err) {

      console.error(
        "Low stock error",
        err
      );

      return res.status(500).json([]);
    }
  };

/* ======================================================
   APPROVE PRODUCT
====================================================== */

exports.approveProduct = async (
  req,
  res
) => {
  try {

    if (req.user.role !== "admin") {
      return res.status(403).json({
        message: "Admin only",
      });
    }

    const product =
      await Product.findByIdAndUpdate(
        req.params.id,
        {
          isApproved: true,
          isActive: true,
          status: "approved",
          approvedBy: req.user._id,
          approvedAt: new Date(),
        },
        { new: true }
      );

    if (!product) {
      return res.status(404).json({
        message: "Product not found",
      });
    }

    try { await Notification.create({user:product.seller,title:"Product approved",message:"Your product "+(product.title||product.name)+" has been approved and is now eligible to appear in the marketplace.",type:"product",link:"/seller/products",data:{productId:product._id}}); } catch(notificationError) { console.error("Product approval notification failed:",notificationError.message); }
    return res.json({
      message: "Product approved",
      product,
    });

  } catch (err) {

    return res.status(500).json({
      message: err.message,
    });
  }
};

/* ======================================================
   GET MY PRODUCTS
====================================================== */

exports.getMyProducts = async (
  req,
  res
) => {
  try {

    const products =
      await Product.find({
        seller: req.user._id,
        isDeleted: false,
      })
        .sort({
          createdAt: -1,
        })
        .lean();

    return res.json({
      products,
    });

  } catch (err) {

    return res.status(500).json({
      message: err.message,
    });
  }
};

/* ======================================================
   GET PENDING PRODUCTS
====================================================== */

exports.getPendingProducts =
  async (req, res) => {
    try {

      const products =
        await Product.find({
          isApproved: false,
          isDeleted: false,
        }).populate(
          "seller",
          "name email"
        );

      return res.json(products);

    } catch (err) {

      return res.status(500).json({
        message: err.message,
      });
    }
  };

/* ======================================================
   GET ALL PRODUCTS ADMIN
====================================================== */

exports.getAllProductsAdmin =
  async (req, res) => {
    try {

      const products =
        await Product.find()
          .populate(
            "seller",
            "name email"
          )
          .sort({
            createdAt: -1,
          });

      return res.json(products);

    } catch (err) {

      return res.status(500).json({
        message:
          "Failed to fetch products",
      });
    }
  };

/* ======================================================
   DELETE PRODUCT
====================================================== */

exports.deleteProduct = async (req,res) => {
  try {
    const filter={_id:req.params.id};
    if(req.user?.role!=="admin") filter.seller=req.user._id;
    const product=await Product.findOneAndUpdate(filter,{isDeleted:true,isActive:false},{new:true});
    if(!product)return res.status(404).json({success:false,message:"Product not found or unauthorized"});
    return res.json({success:true,message:"Product deactivated"});
  } catch(error) { console.error("Delete product error",error); return res.status(500).json({success:false,message:"Delete failed"}); }
};

exports.toggleProductActive = async (req,res) => {
  try {
    const filter={_id:req.params.id};
    if(req.user?.role!=="admin") filter.seller=req.user._id;
    const product=await Product.findOne(filter);
    if(!product)return res.status(404).json({success:false,message:"Product not found or unauthorized"});
    product.isActive=!product.isActive;
    await product.save();
    return res.json({success:true,product});
  } catch(error) { console.error("Toggle product error",error); return res.status(500).json({success:false,message:"Update failed"}); }
};