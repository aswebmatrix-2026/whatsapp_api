import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { badRequest } from "@/lib/errors";
import { objectIdList } from "@/lib/validation";
import { listContacts } from "@/services/contactService";
import { addContactsToGroup, getGroup, removeContactsFromGroup } from "@/services/groupService";

export const GET = adminRoute(async (request, { params }) => {
  const { id } = await params;
  const p = request.nextUrl.searchParams;
  const group = await getGroup(id);
  const { page, limit } = parsePagination(p);
  const contacts = await listContacts({ page, limit, group: id, search: p.get("search") || undefined, consent: p.get("consent") || undefined, sort: p.get("sort") || undefined });
  return json({ group, ...contacts });
});

/** body: { action: "add" | "remove", ids: [contactId, ...] } */
export const POST = adminRoute(async (request, { params }) => {
  const { id } = await params;
  const body = await readJson(request);
  const ids = objectIdList(body.ids, "ids", { max: 500 });
  if (body.action === "add") return json(await addContactsToGroup(id, ids));
  if (body.action === "remove") return json(await removeContactsFromGroup(id, ids));
  throw badRequest('action must be "add" or "remove"');
});
