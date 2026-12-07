import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { bulkContactAction } from "@/services/bulkService";

export const POST = adminRoute(async (request, { admin }) => json(await bulkContactAction(await readJson(request), auditContext(request, admin))));
