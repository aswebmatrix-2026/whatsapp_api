import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { deleteLocalTemplate, getTemplate, updateLocalTemplate } from "@/services/templateService";

export const GET = adminRoute(async (_request, { params }) => json({ template: await getTemplate((await params).id) }));
export const PATCH = adminRoute(async (request, { admin, params }) => json(await updateLocalTemplate((await params).id, await readJson(request), auditContext(request, admin))));
export const DELETE = adminRoute(async (request, { admin, params }) => json(await deleteLocalTemplate((await params).id, auditContext(request, admin))));
