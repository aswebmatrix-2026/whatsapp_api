import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { pick } from "@/lib/validation";
import { createGroup, listGroups } from "@/services/groupService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p);
  return json(await listGroups({ page, limit, search: p.get("search") || undefined, sort: p.get("sort") || undefined }));
});

export const POST = adminRoute(async (request) => json({ group: await createGroup(pick(await readJson(request), ["name", "description"])) }, 201));
