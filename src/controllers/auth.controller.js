// src/controllers/auth.controller.js

const jwt = require("jsonwebtoken");

const crypto = require("crypto");

const nodemailer = require("nodemailer");

const User = require("../models/User");
const { setCsrfCookie, clearCsrfCookie } = require("../middlewares/csrf.middleware");

/* ======================================================
   ENV CHECK
====================================================== */

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET missing");
}

/* ======================================================
   EMAIL TRANSPORTER
====================================================== */

const transporter =
  nodemailer.createTransport({
    service: "gmail",

    auth: {
      user:
        process.env.EMAIL_USER,

      pass:
        process.env.EMAIL_PASS,
    },
  });

/* ======================================================
   SEND OTP EMAIL
====================================================== */

const sendOtpEmail =
  async (email, otp) => {

    await transporter.sendMail({
      from: `"RK Fashion" <${process.env.EMAIL_USER}>`,

      to: email,

      subject:
        "RK Fashion - OTP Verification",

      html: `
        <div style="font-family:Arial;padding:20px">
          <h2>OTP Verification</h2>

          <p>
            Your verification code is:
          </p>

          <h1 style="letter-spacing:5px">
            ${otp}
          </h1>

          <p>
            This OTP is valid for 5 minutes.
          </p>
        </div>
      `,
    });
  };

/* ======================================================
   TOKEN GENERATOR
====================================================== */

const generateToken =
  (user) => {

    return jwt.sign(
      {
        id: user._id,

        role: user.role === "user" ? "customer" : user.role,

        tokenVersion:
          user.tokenVersion,
      },

      process.env.JWT_SECRET,

      {
        expiresIn: "8h",
      }
    );
  };

/* ======================================================
   COOKIE OPTIONS
====================================================== */

const cookieOptions = {
  httpOnly: true,

  secure:
    process.env.NODE_ENV ===
    "production",

  sameSite: "lax",

  maxAge: 8 * 60 * 60 * 1000,

  path: "/",
};

/* ======================================================
   REGISTER
====================================================== */

exports.register =
  async (req, res) => {
    try {

      const {
        name,
        phone,
        password,
        email,
      } = req.body;

      /* ================= VALIDATION ================= */

      if (!name || !phone || !password) {
        return res.status(400).json({
          message:
            "Name, phone and password required",
        });
      }

      if (!email || !/^\S+@\S+\.\S+$/.test(String(email).trim())) {
        return res.status(422).json({ message: "A valid email is required for OTP delivery" });
      }

      if (
        !/^[6-9]\d{9}$/.test(
          phone
        )
      ) {
        return res.status(400).json({
          message:
            "Invalid phone number",
        });
      }

      if (typeof password !== "string" || password.length < 8) {
        return res.status(400).json({
          message:
            "Password must be at least 8 characters",
        });
      }

      /* ================= EMAIL ================= */

      let cleanEmail = null;

      if (email) {

        cleanEmail =
          email
            .trim()
            .toLowerCase();

        const existingEmail =
          await User.findOne({
            email:
              cleanEmail,
          });

        if (existingEmail && existingEmail.phone !== phone) {
          return res.status(400).json({
            message:
              "Email already registered",
          });
        }
      }

      /* ================= USER ================= */

      let user =
        await User.findOne({
          phone,
        });

      if (
        user &&
        user.isVerified
      ) {
        return res.status(400).json({
          message:
            "User already exists",
        });
      }

      if (!user) {

        user =
          new User({
            name:
              name.trim(),

            phone,

            password,

            email:
              cleanEmail,
          });

      } else {

        user.name =
          name.trim();

        user.password =
          password;

        if (cleanEmail) {
          user.email =
            cleanEmail;
        }
      }

      /* ================= OTP ================= */

      const otp =
        user.generateOTP();

      await user.save();

      if (user.email) {

        await sendOtpEmail(
          user.email,
          otp
        );

      } else {

        return res.status(422).json({ message: "Email is required because SMS verification is not configured" });
      }

      return res.json({
        success: true,

        message:
          "OTP sent successfully",

        phone,
      });

    } catch (err) {

      console.error(
        "Register Error:",
        err
      );

      return res.status(500).json({
        message:
          "Registration failed",
      });
    }
  };

/* ======================================================
   VERIFY OTP
====================================================== */

exports.verifyOTP =
  async (req, res) => {
    try {

      const {
        phone,
        otp,
      } = req.body;

      if (
        !phone ||
        !otp
      ) {
        return res.status(400).json({
          message:
            "Phone and OTP required",
        });
      }

      const user =
        await User.findOne({
          phone,
        });

      if (!user) {
        return res.status(400).json({
          message:
            "User not found",
        });
      }

      if (
        user.isVerified
      ) {
        return res.status(400).json({
          message:
            "Already verified",
        });
      }

      const isValid =
        user.verifyOTP(
          otp
        );

      if (!isValid) {
        await user.save();
        return res.status(400).json({ message: "Invalid or expired OTP" });
      }

      user.isVerified =
        true;

      user.otpCode =
        undefined;

      user.otpExpires =
        undefined;

      user.otpAttempts = 0;

      await user.save();

      return res.json({
        success: true,

        message:
          "Verified successfully",
      });

    } catch (err) {

      console.error(
        "Verify OTP Error:",
        err
      );

      return res.status(500).json({
        message:
          "Verification failed",
      });
    }
  };

/* ======================================================
   RESEND OTP
====================================================== */

exports.resendOtp =
  async (req, res) => {
    try {

      const { phone } =
        req.body;

      if (!phone) {
        return res.status(400).json({
          message:
            "Phone required",
        });
      }

      const user =
        await User.findOne({
          phone,
        });

      if (!user) {
        return res.status(404).json({
          message:
            "User not found",
        });
      }

      if (
        user.isVerified
      ) {
        return res.status(400).json({
          message:
            "Already verified",
        });
      }

      /* ================= COOLDOWN ================= */

      if (
        user.otpExpires &&
        user.otpExpires >
          Date.now() -
            30000
      ) {
        return res.status(429).json({
          message:
            "Please wait before requesting OTP again",
        });
      }

      // Match the cooldown enforced by User.generateOTP().
      if (user.otpExpires && new Date(user.otpExpires).getTime() > Date.now() - 30000) {
        return res.status(429).json({ message: "Please wait before requesting OTP again" });
      }

      const otp =
        user.generateOTP();

      await user.save();

      if (user.email) {

        await sendOtpEmail(
          user.email,
          otp
        );

      } else {

        return res.status(422).json({ message: "Email is required because SMS verification is not configured" });
      }

      return res.json({
        success: true,

        message:
          "OTP sent",
      });

    } catch (err) {

      console.error(
        "Resend OTP Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to resend OTP",
      });
    }
  };

/* ======================================================
   LOGIN
====================================================== */

exports.login =
  async (req, res) => {
    try {

      const {
        identifier,
        password,
      } = req.body;

      if (
        !identifier ||
        !password
      ) {
        return res.status(400).json({
          message:
            "Email/Phone and password required",
        });
      }

      const cleanIdentifier =
        identifier
          .trim()
          .toLowerCase();

      const user =
        await User.findOne({
          $or: [
            {
              phone:
                cleanIdentifier,
            },
            {
              email:
                cleanIdentifier,
            },
          ],
        }).select(
          "+password"
        );

      if (!user) {
        return res.status(400).json({
          message:
            "Invalid credentials",
        });
      }

      // Role is loaded from MongoDB; request-supplied role is ignored.
      if (req.path === "/seller-login") {
        if (user.role !== "seller" || user.sellerStatus !== "approved") {
          return res.status(403).json({ message: "Approved seller account required" });
        }
      } else if (user.role === "admin" || user.role === "seller") {
        return res.status(403).json({ message: "Use the correct account portal" });
      }

      /* ================= GOOGLE LOGIN CHECK ================= */

      if (
        !user.password ||
        user.password ===
          "google-oauth"
      ) {
        return res.status(400).json({
          message:
            "This account uses Google login. Please sign in with Google.",
        });
      }

      /* ================= VERIFY CHECK ================= */

      if (
        !user.isVerified
      ) {
        return res.status(403).json({
          message:
            "Please verify your account first",
        });
      }

      /* ================= BLOCK CHECK ================= */

      if (
        user.isBlocked
      ) {
        return res.status(403).json({
          message:
            "Account blocked",
        });
      }

      /* ================= LOCK CHECK ================= */

      if (
        user.lockUntil &&
        user.lockUntil >
          Date.now()
      ) {
        return res.status(423).json({
          message:
            "Account temporarily locked",
        });
      }

      /* ================= PASSWORD ================= */

      const isMatch =
        await user.comparePassword(
          password
        );

      if (!isMatch) {

        await user.handleFailedLogin();

        return res.status(400).json({
          message:
            "Invalid credentials",
        });
      }

      /* ================= SUCCESS ================= */

      await user.handleLoginSuccess();

      const token =
        generateToken(
          user
        );

      res.cookie("token", token, cookieOptions);
      setCsrfCookie(res);

      return res.json({
        success: true,

        message: "Login successful",
        user: {
          _id:
            user._id,

          name:
            user.name,

          phone:
            user.phone,

          email:
            user.email,

          role: user.role === "user" ? "customer" : user.role,

          sellerStatus:
            user.sellerStatus,

          profileImage:
            user.profileImage,
        },
      });

    } catch (err) {

      console.error(
        "Login Error:",
        err
      );

      return res.status(500).json({
        message:
          "Login failed",
      });
    }
  };

/* ======================================================
   GET CURRENT USER
====================================================== */

exports.getMe =
  async (req, res) => {
    try {

      const user =
        await User.findById(
          req.user._id
        ).select(
          "-password -otpCode -otpExpires -resetOtpCode -resetOtpExpires"
        );

      if (!user) {
        return res.status(404).json({
          message:
            "User not found",
        });
      }

      return res.json({
        _id:
          user._id,

        name:
          user.name,

        phone:
          user.phone,

        email:
          user.email,

        role: user.role === "user" ? "customer" : user.role,

        sellerStatus:
          user.sellerStatus,

        profileImage:
          user.profileImage ||
          "",
      });

    } catch (err) {

      console.error(
        "GetMe Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to fetch user",
      });
    }
  };

/* ======================================================
   UPDATE PROFILE
====================================================== */

exports.updateProfile =
  async (req, res) => {
    try {

      const {
        name,
        profileImage,
      } = req.body;

      const user =
        await User.findById(
          req.user._id
        );

      if (!user) {
        return res.status(404).json({
          message:
            "User not found",
        });
      }

      if (
        name &&
        name.trim()
          .length < 2
      ) {
        return res.status(400).json({
          message:
            "Name must be at least 2 characters",
        });
      }

      if (name) {
        user.name =
          name.trim();
      }

      if (
        profileImage
      ) {
        user.profileImage =
          profileImage;
      }

      await user.save();

      return res.json({
        success: true,

        message:
          "Profile updated successfully",

        user: {
          name:
            user.name,

          profileImage:
            user.profileImage,
        },
      });

    } catch (err) {

      console.error(
        "Update Profile Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to update profile",
      });
    }
  };

/* ======================================================
   LOGOUT
====================================================== */

exports.logout = async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });

    res.clearCookie("token", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" });
    clearCsrfCookie(res);

    return res.json({
      success: true,

      message:
        "Logged out successfully",
    });
  };

/* ======================================================
   FORGOT PASSWORD
====================================================== */

exports.forgotPassword =
  async (req, res) => {
    try {

      const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const phone = typeof req.body.phone === "string" ? req.body.phone.trim() : "";
      const identifier = email || phone;

      if (!identifier) {
        return res.status(400).json({ message: "Email or phone required" });
      }

      const user = await User.findOne(
        /^\\S+@\\S+\\.\\S+$/.test(identifier)
          ? { email: identifier }
          : { phone: identifier }
      );

      /* ================= SAFE RESPONSE ================= */

      if (!user) {
        return res.json({
          success: true,

          message:
            "If account exists, OTP sent",
        });
      }

      const otp = crypto.randomInt(100000, 1000000).toString();

      const hash =
        crypto
          .createHash(
            "sha256"
          )
          .update(otp)
          .digest("hex");

      user.resetOtpCode =
        hash;

      user.resetOtpExpires =
        Date.now() +
        5 *
          60 *
          1000;

      user.resetOtpAttempts = 0;

      user.resetPasswordAllowed = false;
      user.resetPasswordAllowedUntil = undefined;
      await user.save();

      if (user.email) {

        await sendOtpEmail(
          user.email,
          otp
        );

      } else {

        return res.json({ success: true, message: "If account exists, reset instructions were sent" });
      }

      return res.json({
        success: true,

        message:
          "Reset OTP sent",
      });

    } catch (err) {

      console.error(
        "Forgot Password Error:",
        err
      );

      return res.status(500).json({
        message:
          "Failed to send reset OTP",
      });
    }
  };

/* ======================================================
   VERIFY RESET OTP
====================================================== */

exports.verifyResetOtp =
  async (req, res) => {
    try {

      const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const phone = typeof req.body.phone === "string" ? req.body.phone.trim() : "";
      const identifier = email || phone;
      const otp = String(req.body.otp || "").trim();

      if (!identifier || !otp) {
        return res.status(400).json({ message: "Email/phone and OTP required" });
      }

      const user = await User.findOne(
        /^\\S+@\\S+\\.\\S+$/.test(identifier)
          ? { email: identifier }
          : { phone: identifier }
      );

      if (!user) {
        return res.status(400).json({
          message:
            "User not found",
        });
      }

      if (
        !user.resetOtpCode ||
        user.resetOtpExpires <
          Date.now()
      ) {
        return res.status(400).json({
          message:
            "OTP expired",
        });
      }

      const hash = crypto.createHash("sha256").update(String(otp)).digest("hex");

      if ((user.resetOtpAttempts || 0) >= 5) {
        return res.status(429).json({ message: "Too many OTP attempts" });
      }

      const savedHash = Buffer.from(user.resetOtpCode || "", "hex");
      const candidateHash = Buffer.from(hash, "hex");
      const validOtp =
        savedHash.length === candidateHash.length &&
        savedHash.length > 0 &&
        crypto.timingSafeEqual(savedHash, candidateHash);
      if (!validOtp) {

        user.resetOtpAttempts += 1;

        await user.save();

        return res.status(400).json({
          message:
            "Invalid OTP",
        });
      }

      user.resetPasswordAllowed = true;
      user.resetPasswordAllowedUntil = new Date(Date.now() + 10 * 60 * 1000);

      user.resetOtpCode =
        undefined;

      user.resetOtpExpires =
        undefined;

      await user.save();

      return res.json({
        success: true,

        message:
          "OTP verified",
      });

    } catch (err) {

      console.error(
        "Verify Reset OTP Error:",
        err
      );

      return res.status(500).json({
        message:
          "Verification failed",
      });
    }
  };

/* ======================================================
   RESET PASSWORD
====================================================== */

exports.resetPassword =
  async (req, res) => {
    try {

      const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const phone = typeof req.body.phone === "string" ? req.body.phone.trim() : "";
      const identifier = email || phone;
      const { password } = req.body;

      if (!identifier || typeof password !== "string" || password.length < 8) {
        return res.status(400).json({ message: "Email/phone and a password of at least 8 characters are required" });
      }

      const user = await User.findOne(
        /^\\S+@\\S+\\.\\S+$/.test(identifier)
          ? { email: identifier }
          : { phone: identifier }
      ).select("+password");

      if (!user) {
        return res.status(400).json({
          message:
            "User not found",
        });
      }

      if (!user.resetPasswordAllowed || !user.resetPasswordAllowedUntil || user.resetPasswordAllowedUntil <= new Date()) {
        return res.status(403).json({
          message:
            "OTP verification required",
        });
      }

      if (typeof password !== "string" || password.length < 8) {
        return res.status(400).json({
          message:
            "Password must be at least 8 characters",
        });
      }

      user.password =
        password;

      user.isVerified =
        true;

      user.resetPasswordAllowed = false;
      user.resetPasswordAllowedUntil = undefined;
      user.resetOtpAttempts = 0;

      user.tokenVersion += 1;

      await user.save();

      return res.json({
        success: true,

        message:
          "Password reset successful",
      });

    } catch (err) {

      console.error(
        "Reset Password Error:",
        err
      );

      return res.status(500).json({
        message:
          "Password reset failed",
      });
    }
  };

/* ======================================================
   CHANGE PASSWORD
====================================================== */

exports.changePassword =
  async (req, res) => {
    try {

      const {
        currentPassword,
        newPassword,
      } = req.body;

      const user =
        await User.findById(
          req.user._id
        ).select(
          "+password"
        );

      if (!user) {
        return res.status(404).json({
          message:
            "User not found",
        });
      }

      const isMatch =
        await user.comparePassword(
          currentPassword
        );

      if (!isMatch) {
        return res.status(400).json({
          message:
            "Current password incorrect",
        });
      }

      if (typeof newPassword !== "string" || newPassword.length < 8) {
        return res.status(400).json({
          message:
            "Password must be at least 8 characters",
        });
      }

      user.password =
        newPassword;

      user.tokenVersion = (user.tokenVersion || 0) + 1;

      await user.save();
      res.clearCookie("token", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/" });
      clearCsrfCookie(res);

      return res.json({
        success: true,

        message:
          "Password updated successfully. Please sign in again.",
      });

    } catch (err) {

      console.error(
        "Change Password Error:",
        err
      );

      return res.status(500).json({
        message:
          "Password change failed",
      });
    }
  };