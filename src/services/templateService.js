import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate, parseSort } from "../lib/db/paginate.js";
import { notFound, conflict, badRequest, normalizeDbError } from "../lib/errors.js";
import { MessageTemplate, Campaign, Media } from "../models/index.js";
import { cleanDraft, toMetaComponents, validateDraft } from "../lib/templates/builder.js";
import { logActivity } from "./activityService.js";

const SORT_FIELDS = ["createdAt", "updatedAt", "name", "status", "language", "category"];
const WRITABLE = ["name", "metaTemplateName", "language", "category", "components", "status", "metaTemplateId"];

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid template ID");
};
const pick = (data, keys) => Object.fromEntries(keys.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));

export async function listTemplates({ page, limit, status, category, language, origin, search, sort } = {}) {
  await connectDB();
  const filter = {};
  if (search) filter.$or = [{ name: { $regex: String(search).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }, { metaTemplateName: { $regex: String(search).slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } }];
  if (status) filter.status = status;
  if (category) filter.category = category;
  if (language) filter.language = language;
  if (origin) filter.origin = origin;
  return paginate(MessageTemplate, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS, { updatedAt: -1 }) });
}

export async function getTemplate(id) {
  assertId(id);
  await connectDB();
  const template = await MessageTemplate.findById(id).lean();
  if (!template) throw notFound("Template");
  return template;
}

export async function createTemplate(data = {}) {
  await connectDB();
  try {
    return (await MessageTemplate.create(pick(data, WRITABLE))).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function updateTemplate(id, data = {}) {
  assertId(id);
  await connectDB();
  const template = await MessageTemplate.findById(id);
  if (!template) throw notFound("Template");
  Object.assign(template, pick(data, WRITABLE));
  try {
    return (await template.save()).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

/** Safe deletion: a template that a campaign still uses cannot be deleted. */
export async function deleteTemplate(id) {
  assertId(id);
  await connectDB();
  const template = await MessageTemplate.findById(id);
  if (!template) throw notFound("Template");
  const used = await Campaign.countDocuments({ templateId: id });
  if (used > 0) throw conflict(`This template is used by ${used} campaign(s) and cannot be deleted`);
  await template.deleteOne();
  return { deleted: true };
}

// ---------------------------------------------------------------------------
// Dashboard numbers
// ---------------------------------------------------------------------------
export async function getTemplateStats() {
  await connectDB();
  const rows = await MessageTemplate.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }]);
  const by = Object.fromEntries(rows.map((r) => [r._id, r.n]));
  const n = (k) => by[k] || 0;
  const [languages, categories] = await Promise.all([MessageTemplate.distinct("language"), MessageTemplate.aggregate([{ $group: { _id: "$category", n: { $sum: 1 } } }])]);
  return {
    total: rows.reduce((sum, r) => sum + r.n, 0),
    approved: n("approved"),
    pending: n("pending"),
    rejected: n("rejected"),
    paused: n("paused"),
    disabled: n("disabled"),
    drafts: n("draft"), // prepared locally, not sent to Meta yet
    languages: languages.sort(),
    categories: Object.fromEntries(categories.map((c) => [c._id, c.n])),
  };
}

// ---------------------------------------------------------------------------
// Local templates (the builder). They are NEVER approved locally: status stays "draft" until Meta decides.
// ---------------------------------------------------------------------------
async function checkedDraft(input) {
  const draft = cleanDraft(input);
  const { errors, warnings } = validateDraft(draft);
  const kind = { IMAGE: "image", VIDEO: "video", DOCUMENT: "document" }[draft.header.type];
  if (kind && draft.header.mediaId && !errors.headerMedia) {
    if (!mongoose.isValidObjectId(draft.header.mediaId)) errors.headerMedia = "Choose a file from the Media Library";
    else {
      const media = await Media.findOne({ _id: draft.header.mediaId, status: "active" }).select("kind").lean();
      if (!media) errors.headerMedia = "That file no longer exists";
      else if (media.kind !== kind) errors.headerMedia = `The header needs a ${kind}, but this file is a ${media.kind}`;
    }
  }
  if (Object.keys(errors).length) throw badRequest("Please correct the highlighted fields", errors);
  return { draft, warnings };
}

export async function createLocalTemplate(input, ctx = {}) {
  const { draft, warnings } = await checkedDraft(input);
  await connectDB();
  try {
    const template = await MessageTemplate.create({ name: draft.name, metaTemplateName: draft.metaTemplateName, language: draft.language, category: draft.category, components: toMetaComponents(draft), status: "draft", origin: "local", builder: draft });
    await logActivity({ actorId: ctx.actorId, action: "template.created", entityType: "template", entityId: template._id, description: `Template draft ${draft.metaTemplateName} (${draft.language}) created`, tone: "info", ipAddress: ctx.ip });
    return { template: template.toObject(), warnings };
  } catch (error) {
    throw normalizeDbError(error);
  }
}

function assertEditable(template) {
  if (!template) throw notFound("Template");
  if (template.origin !== "local" || template.metaTemplateId || template.status !== "draft") {
    throw conflict("Only drafts that have not been submitted to Meta can be changed here. Templates in Meta are edited in Meta Business Manager");
  }
}

export async function updateLocalTemplate(id, input, ctx = {}) {
  assertId(id);
  await connectDB();
  const template = await MessageTemplate.findById(id);
  assertEditable(template);
  const { draft, warnings } = await checkedDraft(input);
  Object.assign(template, { name: draft.name, metaTemplateName: draft.metaTemplateName, language: draft.language, category: draft.category, components: toMetaComponents(draft), builder: draft, submissionError: undefined });
  try {
    await template.save();
  } catch (error) {
    throw normalizeDbError(error);
  }
  await logActivity({ actorId: ctx.actorId, action: "template.updated", entityType: "template", entityId: template._id, description: `Template draft ${draft.metaTemplateName} updated`, tone: "info", ipAddress: ctx.ip });
  return { template: template.toObject(), warnings };
}

export async function deleteLocalTemplate(id, ctx = {}) {
  assertId(id);
  await connectDB();
  const template = await MessageTemplate.findById(id);
  assertEditable(template);
  await template.deleteOne();
  await logActivity({ actorId: ctx.actorId, action: "template.deleted", description: `Template draft ${template.metaTemplateName} deleted`, tone: "warning", ipAddress: ctx.ip });
  return { deleted: true };
}
