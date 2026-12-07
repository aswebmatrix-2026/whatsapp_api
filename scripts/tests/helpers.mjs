export const BASE = process.env.TEST_BASE_URL || "http://localhost:3000";
export const EMAIL = process.env.TEST_ADMIN_EMAIL || "test-owner@example.com";
export const PASSWORD = process.env.TEST_ADMIN_PASSWORD || "Test-Passw0rd-123x";

/** Creates (or resets) the test admin directly in the database the app is using. */
export async function ensureTestAdmin() {
  const { connectDB } = await import("../../src/lib/db/connect.js");
  const { Admin } = await import("../../src/models/index.js");
  const { hashPassword } = await import("../../src/lib/auth/password.js");
  await connectDB();
  const passwordHash = await hashPassword(PASSWORD);
  return Admin.findOneAndUpdate({ email: EMAIL }, { $set: { name: "Test Owner", passwordHash, isActive: true, role: "owner" } }, { upsert: true, returnDocument: "after" });
}

/** multipart/form-data upload helper */
export async function upload(path, { filename, buffer, type = "application/octet-stream", cookie, fields = {}, field = "file" }) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append(field, new Blob([buffer], { type }), filename);
  const res = await fetch(BASE + path, { method: "POST", body: form, redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

/** Minimal HTTP client with manual redirects and cookie handling. */
export async function req(path, { method = "GET", body, cookie, headers = {}, raw } = {}) {
  const res = await fetch(BASE + path, {
    method,
    redirect: "manual",
    headers: { ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, setCookie: res.headers.getSetCookie(), location: res.headers.get("location"), json, text };
}

export const cookieFrom = (response) => {
  const raw = response.setCookie.find((c) => /aswm_session=/.test(c));
  return raw ? raw.split(";")[0] : null;
};

export async function login(email = EMAIL, password = PASSWORD, remember = false) {
  const res = await req("/api/auth/login", { method: "POST", body: { email, password, remember } });
  return { res, cookie: cookieFrom(res) };
}
