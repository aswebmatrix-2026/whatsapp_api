import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { deleteMedia, getMediaWithUsage, renameMedia } from "@/services/mediaService";

export const GET = adminRoute(async (_request, { params }) => json(await getMediaWithUsage((await params).id)));
export const PATCH = adminRoute(async (request, { admin, params }) => json({ media: await renameMedia((await params).id, (await readJson(request)).displayName, auditContext(request, admin)) }));
export const DELETE = adminRoute(async (request, { admin, params }) => json(await deleteMedia((await params).id, auditContext(request, admin))));
