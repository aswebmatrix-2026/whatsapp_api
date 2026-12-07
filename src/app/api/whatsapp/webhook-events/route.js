import { adminRoute, json } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate.js";
import { listEvents } from "@/services/webhookService";

/**
 * Admin only. Webhook deliveries from Meta, newest first.
 * Query: page, limit, status (all | processed | failed | retrying | processing), eventType, phone, messageId.
 */
export const GET = adminRoute(async (request) => {
  const params = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(params);
  return json(
    await listEvents({
      page,
      limit,
      status: params.get("status") || "all",
      eventType: params.get("eventType") || undefined,
      phone: params.get("phone") || undefined,
      messageId: params.get("messageId") || undefined,
    }),
  );
});
