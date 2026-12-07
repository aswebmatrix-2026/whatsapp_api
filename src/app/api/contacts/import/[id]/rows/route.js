import { adminRoute, json } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { listRows } from "@/services/importService";

export const GET = adminRoute(async (request, { admin, params }) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p, { defaultLimit: 25, maxLimit: 100 });
  return json(await listRows((await params).id, admin._id, { status: p.get("status") || undefined, page, limit }));
});
