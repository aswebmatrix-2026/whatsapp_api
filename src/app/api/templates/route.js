import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { createLocalTemplate, listTemplates } from "@/services/templateService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p, { defaultLimit: 20, maxLimit: 100 });
  return json(await listTemplates({ page, limit, status: p.get("status") || undefined, category: p.get("category") || undefined, language: p.get("language") || undefined, origin: p.get("origin") || undefined, search: p.get("search") || undefined, sort: p.get("sort") || undefined }));
});

/** Saves a template prepared in the builder as a local DRAFT. It is never approved until Meta says so. */
export const POST = adminRoute(async (request, { admin }) => json(await createLocalTemplate(await readJson(request), auditContext(request, admin)), 201));
