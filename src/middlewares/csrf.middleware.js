const crypto = require("crypto");

const COOKIE_NAME = "rk_csrf";
const HEADER_NAME = "x-csrf-token";

const cookieOptions = {
  httpOnly: false,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict",
  path: "/",
  maxAge: 8 * 60 * 60 * 1000,
};

exports.issueCsrfToken = (req, res) => {
  const token = crypto.randomBytes(32).toString("hex");
  res.cookie(COOKIE_NAME, token, cookieOptions);
  return res.json({ success: true, csrfToken: token });
};

exports.setCsrfCookie = (res) => {
  const token = crypto.randomBytes(32).toString("hex");
  res.cookie(COOKIE_NAME, token, cookieOptions);
  return token;
};

exports.clearCsrfCookie = (res) => {
  res.clearCookie(COOKIE_NAME, { path: "/", sameSite: "strict", secure: process.env.NODE_ENV === "production" });
};

exports.requireCsrf = (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();\n  if (req.originalUrl.startsWith("/api/webhook")) return next();

  // Explicit bearer-token clients do not rely on ambient browser cookies.
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ") && !req.cookies?.token && !req.cookies?.admin_token) return next();

  const cookieToken = req.cookies?.[COOKIE_NAME];
  const headerToken = req.get(HEADER_NAME);
  if (!cookieToken || !headerToken || cookieToken.length !== headerToken.length ||
      !crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))) {
    return res.status(403).json({ success: false, message: "CSRF validation failed" });
  }

  const origin = req.get("origin");
  const allowedOrigins = [process.env.FRONTEND_URL, "http://localhost:3000"].filter(Boolean);
  if (origin && !allowedOrigins.includes(origin)) {
    return res.status(403).json({ success: false, message: "Origin not allowed" });
  }
  return next();
};
