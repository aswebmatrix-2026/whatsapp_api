import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { addToSuppression, listSuppression } from "@/services/suppressionService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p);
  return json(await listSuppression({ page, limit, search: p.get("search") || undefined }));
});

/** Adds a number that must never be messaged, even if it is not a contact. body: { phoneNumber, countryCode?, reason? } */
export const POST = adminRoute(async (request, { admin }) => json({ entry: await addToSuppression(await readJson(request), auditContext(request, admin)) }, 201));
