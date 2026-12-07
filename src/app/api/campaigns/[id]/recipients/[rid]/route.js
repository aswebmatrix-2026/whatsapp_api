import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { resolveUnconfirmed } from "@/services/campaigns/campaignController";

/** Body: { action: "mark_failed" | "resend", confirmDuplicateRisk?: true } for an "unconfirmed" recipient. */
export const POST = adminRoute(async (request, { params, admin }) => {
  const { id, rid } = await params;
  return json({ recipient: await resolveUnconfirmed(id, rid, await readJson(request), auditContext(request, admin)) });
});
