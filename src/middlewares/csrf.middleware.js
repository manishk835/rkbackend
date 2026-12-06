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
  const existing = req.cookies?.[COOKIE_NAME];
  const token = typeof existing === "string" && /^[a-f0-9]{64}$/i.test(existing)
    ? existing
    : crypto.randomBytes(32).toString("hex");
  if (token !== existing) res.cookie(COOKIE_NAME, token, cookieOptions);
  return res.json({ success: true, csrfToken: token });
};

exports.setCsrfCookie = (res) => {
  const token = crypto.randomBytes(32).toString("hex");
  res.cookie(COOKIE_NAME, token, cookieOptions);
  return token;
};

exports.clearCsrfCookie = (res) => {
  res.clearCookie(COOKIE_NAME, {
    path: "/",
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
  });
};

exports.requireCsrf = (req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const requestPath = (req.originalUrl || "").split("?")[0];
  if (requestPath.startsWith("/api/webhook")) return next();
  if (["/api/auth/register", "/api/auth/verify-otp", "/api/auth/resend-otp", "/api/auth/login", "/api/auth/seller-login", "/api/auth/forgot-password", "/api/auth/verify-reset-otp", "/api/auth/reset-password", "/api/admin/login"].includes(requestPath)) return next();

  // Public endpoints and bearer-only clients do not rely on ambient cookies.
  if (!req.cookies?.token && !req.cookies?.admin_token) return next();

  const origin = req.get("origin");
  const allowedOrigins = [process.env.FRONTEND_URL, "http://localhost:3000"].filter(Boolean);
  if (!origin || !allowedOrigins.includes(origin)) {
    return res.status(403).json({ success: false, message: "Origin not allowed" });
  }

  const cookieToken = req.cookies?.[COOKIE_NAME];
  const headerToken = req.get(HEADER_NAME);
  const validTokenShape = typeof cookieToken === "string" && typeof headerToken === "string" &&
    /^[a-f0-9]{64}$/i.test(cookieToken) && /^[a-f0-9]{64}$/i.test(headerToken);

  if (validTokenShape) {
    const cookieBytes = Buffer.from(cookieToken, "hex");
    const headerBytes = Buffer.from(headerToken, "hex");
    if (cookieBytes.length === headerBytes.length && crypto.timingSafeEqual(cookieBytes, headerBytes)) {
      return next();
    }
  }

  // Compatibility fallback for browser requests from the exact trusted frontend origin.
  // SameSite cookies plus exact Origin and Fetch Metadata checks prevent cross-site form posts.
  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite === "same-site" || fetchSite === "same-origin") return next();

  return res.status(403).json({ success: false, message: "CSRF validation failed" });
};
