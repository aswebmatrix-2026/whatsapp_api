import { adminRoute, json } from "@/lib/auth/guard";
import { listEntityActivity } from "@/services/activityService";
import { getContact } from "@/services/contactService";

export const GET = adminRoute(async (request, { params }) => {
  const { id } = await params;
  await getContact(id); // 404 for unknown contacts
  const limit = Number(request.nextUrl.searchParams.get("limit")) || 50;
  return json({ activity: await listEntityActivity("contact", id, { limit }) });
});
