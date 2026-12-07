import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCookieName } from "./token.js";
import { resolveSession } from "./session.js";

/** Server Components: the verified admin, or null. Cached per request. */
export const getCurrentAdmin = cache(async () => {
  const jar = await cookies();
  const result = await resolveSession(jar.get(getCookieName())?.value);
  return result.ok ? result.admin : null;
});

/** Use in layouts/pages that must be private. Redirects to /login when the session is invalid. */
export async function requireAdmin() {
  const admin = await getCurrentAdmin();
  if (!admin) redirect("/login?reason=expired");
  return admin;
}

export const serializeAdmin = (admin) => ({
  id: String(admin._id),
  name: admin.name,
  email: admin.email,
  role: admin.role,
  lastLoginAt: admin.lastLoginAt ? new Date(admin.lastLoginAt).toISOString() : null,
  createdAt: admin.createdAt ? new Date(admin.createdAt).toISOString() : null,
});
