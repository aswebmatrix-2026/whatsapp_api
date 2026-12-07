import { adminRoute, json } from "@/lib/auth/guard";
import { objectId } from "@/lib/validation";
import { getEvent } from "@/services/webhookService";

/** Admin only. One delivery with its summary items and the redacted payload (no message text or names). */
export const GET = adminRoute(async (_request, { params }) => json(await getEvent(objectId((await params).id, "id"))));
