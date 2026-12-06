// src/routes/address.routes.js

const express = require("express");

const router = express.Router();

/* ======================================================
   CONTROLLERS
====================================================== */

const {
  createAddress,
  getUserAddresses,
  getSingleAddress,
  updateAddress,
  deleteAddress,
  setDefaultAddress,
} = require("../controllers/address.controller");

/* ======================================================
   MIDDLEWARES
====================================================== */

const { protect, requireRole } = require("../middlewares/auth.middleware");
const customerAccess = [protect, requireRole("user", "customer")];

/* ======================================================
   PROTECTED ROUTES
====================================================== */

/* CREATE ADDRESS */
router.post(
  "/",
  ...customerAccess,
  createAddress
);

/* GET ALL USER ADDRESSES */
router.get(
  "/",
  ...customerAccess,
  getUserAddresses
);

/* GET SINGLE ADDRESS */
router.get(
  "/:id",
  ...customerAccess,
  getSingleAddress
);

/* UPDATE ADDRESS */
router.put(
  "/:id",
  ...customerAccess,
  updateAddress
);

/* DELETE ADDRESS */
router.delete(
  "/:id",
  ...customerAccess,
  deleteAddress
);

/* SET DEFAULT ADDRESS */
router.patch(
  "/:id/default",
  ...customerAccess,
  setDefaultAddress
);

module.exports = router;