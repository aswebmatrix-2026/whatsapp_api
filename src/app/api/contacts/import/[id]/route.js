import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { cancelImport, getImport, saveMapping } from "@/services/importService";

export const GET = adminRoute(async (_request, { admin, params }) => json(await getImport((await params).id, admin._id)));

/** body: { mapping: [{ column, target }], options: { defaultCountryCode, duplicateHandling, groupIds, tags, consentConfirmed, consentSource, consentDate, fallbackName } } */
export const PUT = adminRoute(async (request, { admin, params }) => {
  const job = await saveMapping((await params).id, admin._id, await readJson(request));
  return json({ job });
});

export const DELETE = adminRoute(async (_request, { admin, params }) => json(await cancelImport((await params).id, admin._id)));
