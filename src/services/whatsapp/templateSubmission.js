import { AppError, badRequest, conflict, notFound } from "../../lib/errors.js";
import { cleanDraft, toMetaComponents, validateDraft } from "../../lib/templates/builder.js";
import { connectDB } from "../../lib/db/connect.js";
import { Media, MessageTemplate } from "../../models/index.js";
import { logActivity } from "../activityService.js";
import { defaultFetchBuffer } from "./sendService.js";
import { WhatsAppApiError } from "./errors.js";
import { graphRequest } from "./whatsappClient.js";
import { mapTemplateStatus } from "./templates.js";

const EXAMPLE_LIMIT = 5 * 1024 * 1024;
const EXAMPLE_KIND = { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" };

/**
 * Meta needs a real example file for image/video/document headers, uploaded with its Resumable Upload API.
 * Returns the handle ("h") that goes into the template's header example.
 */
export async function uploadHeaderExample({ credentials, buffer, mimeType, fileName }) {
  const session = await graphRequest({ credentials, method: "POST", path: `${credentials.appId}/uploads`, query: { file_length: buffer.length, file_type: mimeType, file_name: fileName }, retries: 0 });
  const upload = await graphRequest({ credentials, method: "POST", path: session.id, rawBody: buffer, extraHeaders: { file_offset: "0", "Content-Type": "application/octet-stream" }, authScheme: "OAuth", timeoutMs: 120_000, retries: 0 });
  if (!upload?.h) throw new AppError("Meta did not return a handle for the example file", { status: 502, code: "WHATSAPP_UNKNOWN" });
  return upload.h;
}

/** Sends a locally prepared template to Meta for review. Status becomes "pending", never "approved". */
export async function submitTemplate(id, { credentials, adminId, ip }, { fetchBuffer = defaultFetchBuffer } = {}) {
  await connectDB();
  const template = await MessageTemplate.findById(id);
  if (!template) throw notFound("Template");
  if (template.origin !== "local" || template.metaTemplateId) throw conflict("This template already exists in Meta. Only locally prepared drafts can be submitted");
  if (template.status !== "draft") throw conflict(`A ${template.status} template cannot be submitted`);

  const draft = cleanDraft(template.builder);
  const check = validateDraft(draft);
  if (!check.valid) throw badRequest("Fix the template before submitting it", check.errors);

  let headerHandle;
  try {
    if (EXAMPLE_KIND[draft.header.type]) {
      const media = await Media.findOne({ _id: draft.header.mediaId, status: "active" }).lean();
      if (!media) throw badRequest("The example media for the header no longer exists. Choose another file", { headerMedia: "Choose a file" });
      if (media.kind !== EXAMPLE_KIND[draft.header.type]) throw badRequest(`The header needs a ${EXAMPLE_KIND[draft.header.type]}, but the chosen file is a ${media.kind}`, { headerMedia: "Wrong file type" });
      if (media.bytes > EXAMPLE_LIMIT) throw badRequest("The example file must be 5 MB or smaller", { headerMedia: "Too large" });
      headerHandle = await uploadHeaderExample({ credentials, buffer: await fetchBuffer(media.secureUrl, EXAMPLE_LIMIT), mimeType: media.mimeType, fileName: media.originalName });
    }

    const components = toMetaComponents(draft, { headerHandle });
    const response = await graphRequest({ credentials, method: "POST", path: `${credentials.businessAccountId}/message_templates`, json: { name: draft.metaTemplateName, language: draft.language, category: draft.category, components }, retries: 0 });
    if (!response?.id) throw new AppError("Meta accepted the request but returned no template id. Run a sync to check", { status: 502, code: "WHATSAPP_UNKNOWN" });

    template.metaTemplateId = String(response.id);
    template.status = "pending"; // always pending: only a later status from Meta (sync / webhook) can change it
    if (["MARKETING", "UTILITY", "AUTHENTICATION"].includes(response.category)) template.category = response.category;
    template.components = components;
    template.submittedAt = new Date();
    template.submissionError = undefined;
    template.lastSyncedAt = new Date();
    await template.save();
    await logActivity({ actorId: adminId, action: "template.submitted", entityType: "template", entityId: template._id, description: `Template ${template.metaTemplateName} (${template.language}) submitted to Meta for review`, tone: "info", ipAddress: ip });
    return template.toObject();
  } catch (error) {
    const reason = error instanceof WhatsAppApiError ? error.userMessage || error.message : error.message;
    if (error instanceof WhatsAppApiError || error.status >= 500) {
      template.submissionError = String(reason).slice(0, 390);
      await template.save().catch(() => {});
    }
    if (error instanceof WhatsAppApiError && error.userMessage) throw new AppError(`Meta did not accept the template: ${error.userMessage}`, { status: 422, code: "TEMPLATE_REJECTED_ON_SUBMIT" });
    throw error;
  }
}

/** Asks Meta for the current status of ONE submitted template. */
export async function refreshTemplateStatus(id, { credentials }) {
  await connectDB();
  const template = await MessageTemplate.findById(id);
  if (!template) throw notFound("Template");
  if (!template.metaTemplateId) throw conflict("This template has not been submitted to Meta yet");
  try {
    const data = await graphRequest({ credentials, path: template.metaTemplateId, query: { fields: "id,name,status,category,language,components,rejected_reason" } });
    template.status = mapTemplateStatus(data.status);
    if (["MARKETING", "UTILITY", "AUTHENTICATION"].includes(data.category)) template.category = data.category;
    if (Array.isArray(data.components) && data.components.length) template.components = data.components;
    template.rejectedReason = data.rejected_reason && data.rejected_reason !== "NONE" ? String(data.rejected_reason).slice(0, 300) : undefined;
    template.lastSyncedAt = new Date();
    await template.save();
    return template.toObject();
  } catch (error) {
    if (error instanceof WhatsAppApiError && error.category === "parameter") throw new AppError("Meta does not know this template any more. Run a sync to refresh the list", { status: 404, code: "TEMPLATE_NOT_IN_META" });
    throw error;
  }
}
