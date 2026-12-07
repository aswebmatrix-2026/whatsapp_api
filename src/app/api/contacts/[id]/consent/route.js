import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { badRequest } from "@/lib/errors";
import { recordOptIn, recordOptOut } from "@/services/consentService";

/** body: { action: "opt_in", source, consentedAt?, note?, confirm: true } or { action: "opt_out", reason? } */
export const POST = adminRoute(async (request, { admin, params }) => {
  const { id } = await params;
  const body = await readJson(request);
  const ctx = auditContext(request, admin);
  if (body.action === "opt_in") return json({ contact: await recordOptIn(id, body, ctx) });
  if (body.action === "opt_out") return json({ contact: await recordOptOut(id, body, ctx) });
  throw badRequest('action must be "opt_in" or "opt_out"');
});
