import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { publicAdmin } from "@/lib/auth/session";
import { badRequest } from "@/lib/errors";
import { Admin } from "@/models";
import { logActivity } from "@/services/activityService";

export const GET = adminRoute(async (_request, { admin, session }) =>
  json({ admin: publicAdmin(admin), session: { expiresAt: session.expiresAt, remember: session.remember } }),
);

/** Updates the profile name (email changes are intentionally not allowed here). */
export const PATCH = adminRoute(async (request, { admin }) => {
  const body = await readJson(request, 4096);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 2 || name.length > 80) throw badRequest("Name must be 2 to 80 characters", { name: "Name must be 2 to 80 characters" });
  const updated = await Admin.findByIdAndUpdate(admin._id, { $set: { name } }, { returnDocument: "after" }).lean();
  await logActivity({ actorId: admin._id, action: "auth.profile_updated", description: "Profile name updated", tone: "info" });
  return json({ admin: publicAdmin(updated) });
});
