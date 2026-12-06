// src/models/User.js

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const SALT_ROUNDS = 12;

const OTP_EXPIRE_TIME =
  5 * 60 * 1000;

/* ======================================================
   WALLET TRANSACTION SCHEMA
====================================================== */

const walletTxnSchema =
  new mongoose.Schema(
    {
      type: {
        type: String,

        enum: [
          "credit",
          "debit",
        ],

        required: true,
      },

      amount: {
        type: Number,

        required: true,

        min: 0,
      },

      source: {
        type: String,

        enum: [
          "order",
          "withdrawal",
          "refund",
          "adjustment",
        ],

        default:
          "adjustment",
      },

      orderId: {
        type:
          mongoose.Schema.Types.ObjectId,

        ref: "Order",
      },

      status: {
        type: String,

        enum: [
          "pending",
          "completed",
          "failed",
        ],

        default:
          "pending",
      },

      note: {
        type: String,

        trim: true,
      },

      createdAt: {
        type: Date,

        default:
          Date.now,
      },
    },

    {
      _id: false,
    }
  );

/* ======================================================
   USER SCHEMA
====================================================== */

const userSchema =
  new mongoose.Schema(
    {
      /* ================= BASIC ================= */

      name: {
        type: String,

        required: true,

        trim: true,

        minlength: 2,

        maxlength: 100,
      },

      profileImage: {
        type: String,

        default: "",
      },

      email: {
        type: String,

        unique: true,

        sparse: true,

        lowercase: true,

        trim: true,

        match:
          /^\S+@\S+\.\S+$/,
      },

      phone: {
        type: String,

        trim: true,

        unique: true,

        sparse: true,

        match:
          /^[6-9]\d{9}$/,
      },

      password: {
        type: String,

        minlength: 8,

        select: false,
      },

      /* ================= ROLE ================= */

      role: {
        type: String,

        enum: [
          "user",
          "seller",
          "admin",
        ],

        default: "user",

        index: true,
      },

      /* ================= GOOGLE ================= */

      googleId: {
        type: String,

        sparse: true,
      },

      /* ================= BUSINESS TYPE ================= */

      businessType: {
        type: String,
        enum: ["fashion"],
        default: "fashion",
        index: true,
      },

      /* ================= SELLER ================= */

      sellerStatus: {
        type: String,

        enum: [
          "none",
          "pending",
          "approved",
          "rejected",
          "suspended",
        ],

        default: "none",

        index: true,
      },

      sellerProfileCompleted:
        {
          type: Boolean,

          default: false,
        },

      sellerRequestedAt:
        Date,

      sellerApprovedAt:
        Date,

      sellerRejectedAt:
        Date,

      sellerInfo: {
        storeName: {
          type: String,

          trim: true,
        },

        storeDescription:
          {
            type: String,

            trim: true,
          },

        gstNumber: {
          type: String,

          trim: true,
        },

        panNumber: {
          type: String,

          trim: true,
        },
      },

      /* ================= WALLET ================= */

      walletBalance: {
        type: Number,

        default: 0,

        min: 0,
      },

      walletTransactions:
        [
          walletTxnSchema,
        ],

      /* ================= WISHLIST ================= */

      wishlist: [
        {
          type:
            mongoose.Schema.Types.ObjectId,

          ref: "Product",
        },
      ],

      /* ================= ACCOUNT ================= */

      isVerified: {
        type: Boolean,

        default: false,
      },

      isBlocked: {
        type: Boolean,

        default: false,
      },

      /* ================= OTP ================= */

      otpCode: String,

      otpExpires: Date,

      otpAttempts: {
        type: Number,

        default: 0,
      },

      /* ================= LOGIN SECURITY ================= */

      failedLoginAttempts:
        {
          type: Number,

          default: 0,
        },

      lockUntil: Date,

      lastLogin: Date,

      tokenVersion: {
        type: Number,

        default: 0,
      },

      /* ================= 2FA ================= */

      twoFactorEnabled:
        {
          type: Boolean,

          default: false,
        },

      twoFactorSecret:
        {
          type: String,
        },

      /* ================= RESET PASSWORD ================= */

      resetOtpCode:
        String,

      resetOtpExpires:
        Date,

      resetOtpAttempts:
        {
          type: Number,

          default: 0,
        },

      resetPasswordAllowed: {
        type: Boolean,
        default: false,
      },

      resetPasswordAllowedUntil: Date,
    },

    {
      timestamps: true,
    }
  );

/* ======================================================
   INDEXES
====================================================== */

userSchema.index({
  email: 1,
});

userSchema.index({
  role: 1,
});

userSchema.index({
  sellerStatus: 1,
});

userSchema.index({
  businessType: 1,
});

userSchema.index({
  createdAt: -1,
});

/* ======================================================
   PASSWORD HASH
====================================================== */

userSchema.pre(
  "save",

  async function () {

    if (
      !this.isModified(
        "password"
      )
    ) {
      return;
    }

    const salt =
      await bcrypt.genSalt(
        SALT_ROUNDS
      );

    this.password =
      await bcrypt.hash(
        this.password,
        salt
      );
  }
);

/* ======================================================
   PASSWORD COMPARE
====================================================== */

userSchema.methods.comparePassword =
  function (
    candidatePassword
  ) {

    return bcrypt.compare(
      candidatePassword,
      this.password
    );
  };

/* ======================================================
   WALLET METHODS
====================================================== */

userSchema.methods.creditWallet =
  async function ({
    amount,
    source = "order",
    orderId,
    note,
  }) {

    this.walletBalance +=
      amount;

    this.walletTransactions.push(
      {
        type:
          "credit",

        amount,

        source,

        orderId,

        note,

        status:
          "completed",
      }
    );

    await this.save();
  };

userSchema.methods.debitWallet =
  async function ({
    amount,
    source =
      "withdrawal",
    note,
  }) {

    if (
      this.walletBalance <
      amount
    ) {
      throw new Error(
        "Insufficient balance"
      );
    }

    this.walletBalance -=
      amount;

    this.walletTransactions.push(
      {
        type:
          "debit",

        amount,

        source,

        note,

        status:
          "completed",
      }
    );

    await this.save();
  };

/* ======================================================
   OTP METHODS
====================================================== */

userSchema.methods.generateOTP =
  function () {

    if (
      this.otpExpires &&
      this.otpExpires >
        Date.now() -
          30000
    ) {

      throw new Error(
        "OTP already sent. Please wait"
      );
    }

    const otp = crypto.randomInt(100000, 1000000).toString();

    const hash =
      crypto
        .createHash(
          "sha256"
        )
        .update(otp)
        .digest("hex");

    this.otpCode =
      hash;

    this.otpExpires =
      Date.now() +
      OTP_EXPIRE_TIME;

    this.otpAttempts = 0;

    return otp;
  };

userSchema.methods.verifyOTP =
  function (otp) {

    if (
      !this.otpExpires ||
      this.otpExpires <
        Date.now()
    ) {
      return false;
    }

    if (
      this.otpAttempts >=
      5
    ) {
      return false;
    }

    const hash =
      crypto
        .createHash(
          "sha256"
        )
        .update(otp)
        .digest("hex");

    const storedHash = Buffer.from(this.otpCode || "", "hex");
    const suppliedHash = Buffer.from(hash, "hex");
    const isValid = storedHash.length === suppliedHash.length &&
      crypto.timingSafeEqual(storedHash, suppliedHash);

    if (!isValid) {
      this.otpAttempts += 1;
    }

    return isValid;
  };

/* ======================================================
   LOGIN HANDLERS
====================================================== */

userSchema.methods.handleFailedLogin =
  async function () {

    this.failedLoginAttempts += 1;

    if (
      this
        .failedLoginAttempts >=
      5
    ) {

      this.lockUntil =
        Date.now() +
        15 *
          60 *
          1000;
    }

    await this.save();
  };

userSchema.methods.handleLoginSuccess =
  async function () {

    this.failedLoginAttempts = 0;

    this.lockUntil =
      undefined;

    this.lastLogin =
      new Date();

    await this.save();
  };

/* ======================================================
   EXPORT
====================================================== */

module.exports =
  mongoose.models.User ||
  mongoose.model(
    "User",
    userSchema
  );