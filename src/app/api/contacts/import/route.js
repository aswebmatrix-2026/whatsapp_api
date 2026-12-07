import { adminRoute, json, jsonError } from "@/lib/auth/guard";
import { IMPORT_LIMITS } from "@/lib/import/parseSpreadsheet";
import { createImport, listImports } from "@/services/importService";

export const GET = adminRoute(async (_request, { admin }) => json({ imports: await listImports(admin._id) }));

/** multipart/form-data with a "file" field (.csv or .xlsx). Creates the job and returns headers, a sample and a suggested mapping. */
export const POST = adminRoute(
  async (request, { admin }) => {
    const length = Number(request.headers.get("content-length") || 0);
    if (length > IMPORT_LIMITS.maxBytes + 64 * 1024) return jsonError(413, `File is too large (max ${IMPORT_LIMITS.maxBytes / 1024 / 1024} MB)`);
    let form;
    try {
      form = await request.formData();
    } catch {
      return jsonError(400, "Upload a file using multipart/form-data");
    }
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") return jsonError(400, 'Attach a file in the "file" field');
    const result = await createImport({ buffer: Buffer.from(await file.arrayBuffer()), fileName: file.name, adminId: admin._id });
    return json(result, 201);
  },
  { multipart: true },
);
