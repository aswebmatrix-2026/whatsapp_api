import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { pick } from "@/lib/validation";
import { deleteGroup, getGroup, updateGroup } from "@/services/groupService";

export const GET = adminRoute(async (_request, { params }) => json({ group: await getGroup((await params).id) }));
export const PATCH = adminRoute(async (request, { params }) => json({ group: await updateGroup((await params).id, pick(await readJson(request), ["name", "description"])) }));
export const DELETE = adminRoute(async (_request, { params }) => json(await deleteGroup((await params).id)));
