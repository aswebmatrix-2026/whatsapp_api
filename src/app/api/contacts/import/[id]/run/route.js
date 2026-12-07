import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { runImport } from "@/services/importService";

/** Processes the next batch. The browser calls this until `done` is true, which drives the progress bar. */
export const POST = adminRoute(async (request, { admin, params }) => {
  const body = await readJson(request);
  return json(await runImport((await params).id, admin._id, { limit: body.limit }));
});
