/**
 * Authentication integration tests. Needs the app running (npm run start / dev) on TEST_BASE_URL
 * and an admin created with `npm run admin:create`.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { Admin, Session, LoginAttempt, ActivityLog } from "../../src/models/index.js";
import { BASE, EMAIL, PASSWORD, req, login, cookieFrom, ensureTestAdmin } from "./helpers.mjs";

const NEW_PASSWORD = "Ch4ngedPassw0rdX";
const secret = new TextEncoder().encode(process.env.AUTH_SECRET);
let admin;

before(async () => {
  await connectDB();
  admin = await ensureTestAdmin();
  await Promise.all([LoginAttempt.deleteMany({}), Session.deleteMany({})]);
  await Admin.updateOne({ _id: admin._id }, { isActive: true });
});
after(async () => {
  await LoginAttempt.deleteMany({});
  await disconnectDB();
});

const forge = (claims, { exp = "1h", key = secret, issuer = "as-whatsapp-manager" } = {}) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setIssuer(issuer).setIssuedAt().setExpirationTime(exp).sign(key);

test("API protection: every protected endpoint returns 401 without a session", async () => {
  for (const [method, path] of [["GET", "/api/auth/me"], ["PATCH", "/api/auth/me"], ["POST", "/api/auth/change-password"], ["GET", "/api/dashboard/stats"], ["GET", "/api/dashboard/charts"], ["GET", "/api/dashboard/recent"], ["GET", "/api/health/db"]]) {
    const res = await req(path, { method, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.equal(res.json.error, "Authentication required");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("page protection: dashboard pages redirect to /login with a safe next param", async () => {
  for (const path of ["/dashboard", "/contacts", "/campaigns/create", "/settings/whatsapp", "/profile"]) {
    const res = await req(path);
    assert.ok([302, 307, 308].includes(res.status), `${path} -> ${res.status}`);
    assert.match(res.location, /\/login/);
  }
  const res = await req("/contacts?x=1");
  assert.match(res.location, /next=%2Fcontacts%3Fx%3D1/);
});

test("login page is public and has no secrets", async () => {
  const res = await req("/login");
  assert.equal(res.status, 200);
  assert.match(res.text, /Admin sign in/);
  assert.ok(!res.text.includes(process.env.AUTH_SECRET));
  assert.ok(!res.text.includes(PASSWORD));
});

test("invalid password and unknown email give the same generic 401", async () => {
  const wrong = await login(EMAIL, "WrongPassword123");
  const unknown = await login("nobody@example.com", "WrongPassword123");
  assert.equal(wrong.res.status, 401);
  assert.equal(unknown.res.status, 401);
  assert.equal(wrong.res.json.error, "Invalid email or password");
  assert.deepEqual(wrong.res.json, unknown.res.json, "no account enumeration");
  assert.equal(wrong.cookie, null);
});

test("login input validation", async () => {
  const empty = await req("/api/auth/login", { method: "POST", body: {} });
  assert.equal(empty.status, 400);
  assert.ok(empty.json.fields.email && empty.json.fields.password);
  assert.equal((await req("/api/auth/login", { method: "POST", body: { email: "not-an-email", password: "x" } })).json.fields.email, "Enter a valid email address");
  assert.equal((await req("/api/auth/login", { method: "POST", body: { email: EMAIL, password: "x".repeat(200) } })).status, 400);
  assert.equal((await req("/api/auth/login", { method: "POST", body: { email: { $gt: "" }, password: { $gt: "" } } })).status, 400, "NoSQL operator objects rejected");
  assert.equal((await req("/api/auth/login", { method: "POST", raw: "email=a&password=b", headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status, 415);
  assert.equal((await req("/api/auth/login", { method: "POST", raw: "{broken", headers: { "Content-Type": "application/json" } })).status, 400);
  assert.equal((await req("/api/auth/login", { method: "POST", raw: JSON.stringify({ email: EMAIL, password: "a".repeat(9000) }), headers: { "Content-Type": "application/json" } })).status, 413);
});

test("CSRF: cross-site Origin is rejected on every state-changing endpoint", async () => {
  const { cookie } = await login();
  for (const path of ["/api/auth/login", "/api/auth/logout", "/api/auth/change-password"]) {
    const res = await req(path, { method: "POST", cookie, body: { email: EMAIL, password: PASSWORD }, headers: { Origin: "https://evil.example" } });
    assert.equal(res.status, 403, path);
  }
  assert.equal((await req("/api/auth/me", { cookie })).status, 200, "blocked cross-site logout did not end the session");
  const viaFetchMetadata = await req("/api/auth/logout", { method: "POST", cookie, headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(viaFetchMetadata.status, 403);
  const ok = await req("/api/auth/login", { method: "POST", body: { email: EMAIL, password: "WrongPassword123" }, headers: { Origin: BASE } });
  assert.equal(ok.status, 401, "same-origin requests pass the CSRF check");
});

test("successful login: secure cookie flags, session record, no secrets in response", async () => {
  const { res, cookie } = await login();
  assert.equal(res.status, 200);
  const header = res.setCookie.find((c) => c.startsWith("aswm_session="));
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=lax/i);
  assert.match(header, /Path=\//i);
  assert.ok(!/Expires=|Max-Age=/i.test(header), "session cookie (no persistence) when remember is off");
  assert.match(cookie, /^aswm_session=[\w-]+\.[\w-]+\.[\w-]+$/, "signed JWT");
  assert.equal(res.json.admin.email, EMAIL);
  assert.ok(!/passwordHash|\$2[aby]\$/.test(res.text), "no hash in response");
  const session = await Session.findOne({ adminId: admin._id });
  const hours = (session.expiresAt - Date.now()) / 3_600_000;
  assert.ok(hours > 7.9 && hours <= 8.01, `8h lifetime, got ${hours}`);
  assert.ok((await Admin.findById(admin._id)).lastLoginAt, "lastLoginAt recorded");
});

test("remember me: persistent cookie with the long lifetime", async () => {
  const { res, cookie } = await login(EMAIL, PASSWORD, true);
  const header = res.setCookie.find((c) => c.startsWith("aswm_session="));
  assert.match(header, /Expires=/i);
  const session = await Session.findOne({ remember: true }).sort({ createdAt: -1 });
  assert.ok((session.expiresAt - Date.now()) / 86_400_000 > 29.9);
  assert.equal((await req("/api/auth/me", { cookie })).status, 200);
});

test("authenticated access: /me, protected pages, dashboard APIs, DB health", async () => {
  const { cookie } = await login();
  const me = await req("/api/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.admin.email, EMAIL);
  assert.ok(!("passwordHash" in me.json.admin));
  for (const path of ["/dashboard", "/contacts", "/profile", "/settings"]) assert.equal((await req(path, { cookie })).status, 200, path);
  for (const path of ["/api/dashboard/stats", "/api/dashboard/charts", "/api/dashboard/recent"]) assert.equal((await req(path, { cookie })).status, 200, path);
  const health = await req("/api/health/db", { cookie });
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.ok(!health.text.includes("mongodb://"));
  const page = await req("/dashboard", { cookie });
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
});

test("signed-in users skip the login page; open redirects are blocked", async () => {
  const { cookie } = await login();
  assert.match((await req("/login", { cookie })).location, /\/dashboard$/);
  assert.match((await req("/login?next=//evil.example", { cookie })).location, /\/dashboard$/);
  assert.match((await req("/login?next=/contacts", { cookie })).location, /\/contacts$/);
  assert.match((await req("/login?next=https://evil.example", { cookie })).location, /\/dashboard$/);
});

test("tampered, wrongly signed and malformed cookies are rejected", async () => {
  const { cookie } = await login();
  const token = cookie.split("=")[1];
  const tampered = `aswm_session=${token.slice(0, -4)}AAAA`;
  assert.equal((await req("/api/auth/me", { cookie: tampered })).status, 401);
  const wrongKey = await forge({ sid: String(admin._id), aid: String(admin._id) }, { key: new TextEncoder().encode("x".repeat(48)) });
  assert.equal((await req("/api/auth/me", { cookie: `aswm_session=${wrongKey}` })).status, 401);
  assert.equal((await req("/api/auth/me", { cookie: "aswm_session=garbage" })).status, 401);
  const noneAlg = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sid: "1", aid: String(admin._id) })).toString("base64url")}.`;
  assert.equal((await req("/api/auth/me", { cookie: `aswm_session=${noneAlg}` })).status, 401, "alg:none rejected");
  const wrongIssuer = await forge({ sid: "x", aid: String(admin._id) }, { issuer: "someone-else" });
  assert.equal((await req("/api/auth/me", { cookie: `aswm_session=${wrongIssuer}` })).status, 401);
});

test("expired session: API returns 401 SESSION_EXPIRED and pages redirect with reason=expired", async () => {
  const expired = await new SignJWT({ sid: String(admin._id), aid: String(admin._id) }).setProtectedHeader({ alg: "HS256" }).setIssuer("as-whatsapp-manager").setIssuedAt(Math.floor(Date.now() / 1000) - 7200).setExpirationTime(Math.floor(Date.now() / 1000) - 3600).sign(secret);
  const cookie = `aswm_session=${expired}`;
  const api = await req("/api/dashboard/stats", { cookie });
  assert.equal(api.status, 401);
  assert.equal(api.json.code, "SESSION_EXPIRED");
  const page = await req("/dashboard", { cookie });
  assert.match(page.location, /\/login\?.*reason=expired/);
});

test("expiry is enforced server-side too: expired session row is rejected even with a valid token", async () => {
  const { cookie } = await login();
  await Session.updateMany({ adminId: admin._id }, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await req("/api/auth/me", { cookie })).status, 401);
  const page = await req("/dashboard", { cookie });
  assert.match(page.location, /\/login\?.*reason=expired/);
  const loginPage = await req("/login?reason=expired", { cookie });
  assert.equal(loginPage.status, 200, "stale cookie must not cause a redirect loop");
  assert.match(loginPage.text, /session has ended/i);
});

test("revoked session (row deleted) and deactivated admin lose access immediately", async () => {
  const a = await login();
  await Session.deleteMany({ adminId: admin._id });
  assert.equal((await req("/api/auth/me", { cookie: a.cookie })).status, 401);
  const b = await login();
  await Admin.updateOne({ _id: admin._id }, { isActive: false });
  assert.equal((await req("/api/auth/me", { cookie: b.cookie })).status, 401);
  assert.equal((await login()).res.status, 401, "inactive admin cannot sign in");
  await Admin.updateOne({ _id: admin._id }, { isActive: true });
});

test("change password: validation, wrong current password, success, other sessions revoked", async () => {
  const current = await login();
  const other = await login();
  const send = (body) => req("/api/auth/change-password", { method: "POST", body, cookie: current.cookie });

  const wrong = await send({ currentPassword: "NotMyPassword1", newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.fields.currentPassword, "Current password is incorrect");
  assert.ok((await send({ currentPassword: PASSWORD, newPassword: "short", confirmPassword: "short" })).json.fields.newPassword);
  assert.ok((await send({ currentPassword: PASSWORD, newPassword: "alllowercase12345", confirmPassword: "alllowercase12345" })).json.fields.newPassword);
  assert.ok((await send({ currentPassword: PASSWORD, newPassword: PASSWORD, confirmPassword: PASSWORD })).json.fields.newPassword, "must differ");
  assert.ok((await send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: "Different1Password" })).json.fields.confirmPassword);
  await LoginAttempt.deleteMany({});

  const ok = await send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD });
  assert.equal(ok.status, 200);
  assert.equal((await req("/api/auth/me", { cookie: current.cookie })).status, 200, "current device stays signed in");
  assert.equal((await req("/api/auth/me", { cookie: other.cookie })).status, 401, "other devices signed out");
  assert.equal((await login(EMAIL, PASSWORD)).res.status, 401, "old password no longer works");
  const fresh = await login(EMAIL, NEW_PASSWORD);
  assert.equal(fresh.res.status, 200, "new password works");
  assert.ok((await Admin.findById(admin._id)).passwordChangedAt);

  // restore the original password for the remaining tests
  const back = await req("/api/auth/change-password", { method: "POST", cookie: fresh.cookie, body: { currentPassword: NEW_PASSWORD, newPassword: PASSWORD, confirmPassword: PASSWORD } });
  assert.equal(back.status, 200);
});

test("password is stored as a bcrypt hash", async () => {
  const stored = await Admin.findById(admin._id).select("+passwordHash");
  assert.match(stored.passwordHash, /^\$2[aby]\$12\$/);
  assert.notEqual(stored.passwordHash, PASSWORD);
});

test("profile name update validates input", async () => {
  const { cookie } = await login();
  assert.equal((await req("/api/auth/me", { method: "PATCH", cookie, body: { name: "A" } })).status, 400);
  const ok = await req("/api/auth/me", { method: "PATCH", cookie, body: { name: "Test Owner", email: "hacker@example.com" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.admin.email, EMAIL, "email cannot be changed here");
});

test("logout: cookie cleared, server session destroyed, old cookie unusable", async () => {
  const { cookie } = await login();
  const sid = (await Session.findOne({ adminId: admin._id }).sort({ createdAt: -1 }))._id;
  const out = await req("/api/auth/logout", { method: "POST", cookie });
  assert.equal(out.status, 200);
  const cleared = out.setCookie.find((c) => c.startsWith("aswm_session="));
  assert.match(cleared, /Max-Age=0/i);
  assert.equal(await Session.exists({ _id: sid }), null, "session row deleted");
  assert.equal((await req("/api/auth/me", { cookie })).status, 401, "replaying the old cookie fails");
  assert.equal((await req("/api/auth/logout", { method: "POST" })).status, 200, "logout without a session is harmless");
  assert.match((await req("/dashboard", { cookie })).location, /\/login/);
});

test("login rate limiting: lock after repeated failures, even for the correct password; clears after the window", async () => {
  await LoginAttempt.deleteMany({});
  for (let i = 1; i <= 5; i++) assert.equal((await login(EMAIL, `WrongPassword${i}x`)).res.status, 401, `attempt ${i}`);
  const locked = await login(EMAIL, PASSWORD);
  assert.equal(locked.res.status, 429);
  assert.equal(locked.res.json.code, "RATE_LIMITED");
  assert.ok(Number(locked.res.headers.get("retry-after")) > 0);
  assert.equal(locked.cookie, null);
  assert.ok(!JSON.stringify(await LoginAttempt.find().lean()).includes(EMAIL), "email is stored only as a hash");

  await LoginAttempt.updateMany({}, { lockedUntil: new Date(Date.now() - 1000), windowEndsAt: new Date(Date.now() - 1000) });
  const after = await login(EMAIL, PASSWORD);
  assert.equal(after.res.status, 200, "works again once the lock has expired");
  assert.equal(await LoginAttempt.countDocuments({ lockedUntil: { $gt: new Date() } }), 0);
});

test("audit log records auth events without passwords", async () => {
  const actions = (await ActivityLog.distinct("action")).sort();
  for (const a of ["auth.login", "auth.login_failed", "auth.logout", "auth.password_changed"]) assert.ok(actions.includes(a), a);
  const dump = JSON.stringify(await ActivityLog.find().lean());
  for (const secretText of [PASSWORD, NEW_PASSWORD, "WrongPassword"]) assert.ok(!dump.includes(secretText), `log must not contain ${secretText}`);
});

test("login response time does not reveal whether the email exists", async () => {
  await LoginAttempt.deleteMany({});
  const time = async (email) => { const t = performance.now(); await login(email, "WrongPassword999"); return performance.now() - t; };
  await time(EMAIL);
  const known = await time(EMAIL);
  const unknown = await time("ghost@example.com");
  assert.ok(Math.abs(known - unknown) < Math.max(known, unknown) * 0.6 + 50, `known ${known.toFixed(0)}ms vs unknown ${unknown.toFixed(0)}ms`);
});
