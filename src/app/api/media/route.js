import { adminRoute, auditContext, json, jsonError } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { MAX_UPLOAD_BYTES } from "@/lib/media/fileTypes";
import { listMedia, uploadMedia } from "@/services/mediaService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p, { defaultLimit: 24, maxLimit: 100 });
  return json(await listMedia({ page, limit, search: p.get("search") || undefined, kind: p.get("kind") || undefined, sort: p.get("sort") || undefined }));
});

/** multipart/form-data: "file" (required) and "displayName" (optional). Admin session required. */
export const POST = adminRoute(
  async (request, { admin }) => {
    // Reject oversized requests before reading the body into memory.
    if (Number(request.headers.get("content-length") || 0) > MAX_UPLOAD_BYTES + 1024 * 1024) return jsonError(413, "File is too large");
    let form;
    try {
      form = await request.formData();
    } catch {
      return jsonError(400, "Upload a file using multipart/form-data");
    }
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") return jsonError(400, 'Attach a file in the "file" field');
    const media = await uploadMedia({ buffer: Buffer.from(await file.arrayBuffer()), fileName: file.name, declaredMime: file.type, displayName: form.get("displayName"), adminId: admin._id }, auditContext(request, admin));
    return json({ media }, 201);
  },
  { multipart: true },
);
