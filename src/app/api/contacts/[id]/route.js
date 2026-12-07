import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { deleteContact, getContactDetail, updateContact } from "@/services/contactService";

export const GET = adminRoute(async (_request, { params }) => json(await getContactDetail((await params).id)));

export const PATCH = adminRoute(async (request, { admin, params }) => {
  const contact = await updateContact((await params).id, await readJson(request), auditContext(request, admin));
  return json({ contact });
});

export const DELETE = adminRoute(async (request, { admin, params }) => json(await deleteContact((await params).id, auditContext(request, admin))));
