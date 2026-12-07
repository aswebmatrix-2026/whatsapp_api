import { adminRoute, json } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate.js";
import { listInbox } from "@/services/inboxService";

/** Admin only. Incoming messages, newest first. */
export const GET = adminRoute(async (request) => {
  const { page, limit } = parsePagination(request.nextUrl.searchParams);
  return json(await listInbox({ page, limit }));
});
