import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { createContact, listContacts, listFilterOptions } from "@/services/contactService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  if (p.get("options") === "1") return json(await listFilterOptions());
  const { page, limit } = parsePagination(p);
  const result = await listContacts({ page, limit, search: p.get("search") || undefined, status: p.get("status") || undefined, consent: p.get("consent") || undefined, group: p.get("group") || undefined, tag: p.get("tag") || undefined, city: p.get("city") || undefined, sort: p.get("sort") || undefined });
  return json(result);
});

export const POST = adminRoute(async (request, { admin }) => {
  const contact = await createContact(await readJson(request), auditContext(request, admin));
  return json({ contact }, 201);
});
