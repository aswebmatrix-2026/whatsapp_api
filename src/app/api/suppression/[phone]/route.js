import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { removeFromSuppression } from "@/services/consentService";

/** body: { confirm: true, note? }. Opt-in must be recorded again afterwards; removal alone does NOT make a contact messageable. */
export const DELETE = adminRoute(async (request, { admin, params }) => json(await removeFromSuppression((await params).phone, await readJson(request), auditContext(request, admin))));
