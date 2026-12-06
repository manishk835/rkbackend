process.env.JWT_SECRET = process.env.JWT_SECRET || "rkfashion-test-secret-not-for-production";
const test = require("node:test");
const assert = require("node:assert/strict");
const { requireRole, approvedSeller, protect } = require("../src/middlewares/auth.middleware");
const { requireCsrf } = require("../src/middlewares/csrf.middleware");
const { adminAuth } = require("../src/middlewares/admin.middleware");

function invoke(middleware, req) {
  let nextCalled = false;
  const res = {
    statusCode: 200,
    payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  middleware(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

test("unauthenticated protected request is rejected", async () => {
  const req = { cookies: {}, headers: {} };
  let nextCalled = false;
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  await protect(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("customer cannot access admin role guard", () => {
  const { res, nextCalled } = invoke(requireRole("admin"), { user: { role: "user" } });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("seller cannot access super-admin role guard", () => {
  const { res, nextCalled } = invoke(requireRole("admin"), { user: { role: "seller" } });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("legacy user role is accepted as customer only where explicitly allowed", () => {
  const { nextCalled, res } = invoke(requireRole("user", "customer"), { user: { role: "user" } });
  assert.equal(nextCalled, true);
  assert.equal(res.statusCode, 200);
});

test("pending seller cannot access approved seller routes", () => {
  const { res, nextCalled } = invoke(approvedSeller, { user: { role: "seller", sellerStatus: "pending" } });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("approved seller can pass seller approval guard", () => {
  const { nextCalled } = invoke(approvedSeller, { user: { role: "seller", sellerStatus: "approved" } });
  assert.equal(nextCalled, true);
});

test("CSRF rejects cookie-authenticated mutation without matching header", () => {
  const req = { method: "POST", originalUrl: "/api/cart", cookies: { token: "session", rk_csrf: "abc" }, get: () => undefined };
  const { res, nextCalled } = invoke(requireCsrf, req);
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("CSRF accepts matching cookie and request header", () => {
  const req = { method: "PATCH", originalUrl: "/api/profile", cookies: { token: "session", rk_csrf: "a".repeat(64) }, get: (name) => name === "x-csrf-token" ? "a".repeat(64) : name === "origin" ? "http://localhost:3000" : undefined };
  const { nextCalled } = invoke(requireCsrf, req);
  assert.equal(nextCalled, true);
});

test("CSRF does not block safe requests or bearer-only API clients", () => {
  const safe = invoke(requireCsrf, { method: "GET", cookies: { token: "session" } });
  const bearer = invoke(requireCsrf, { method: "POST", cookies: {}, headers: { authorization: "Bearer api-token" } });
  assert.equal(safe.nextCalled, true);
  assert.equal(bearer.nextCalled, true);
});

test("Super Admin API rejects requests without the dedicated admin cookie", async () => {
  const req = { cookies: {} };
  let nextCalled = false;
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  await adminAuth(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test("CSRF rejects a valid token sent from an untrusted origin", () => {
  const req = {
    method: "POST",
    originalUrl: "/api/cart",
    cookies: { token: "session", rk_csrf: "a".repeat(64) },
    get: (name) => name === "x-csrf-token" ? "a".repeat(64) : name === "origin" ? "https://attacker.example" : name === "sec-fetch-site" ? "same-site" : undefined,
  };
  const { res, nextCalled } = invoke(requireCsrf, req);
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test("CSRF allows same-site requests from the exact trusted frontend origin when legacy clients omit the token header", () => {
  const req = {
    method: "POST",
    originalUrl: "/api/cart",
    cookies: { token: "session" },
    get: (name) => name === "origin" ? "http://localhost:3000" : name === "sec-fetch-site" ? "same-site" : undefined,
  };
  const { nextCalled } = invoke(requireCsrf, req);
  assert.equal(nextCalled, true);
});
