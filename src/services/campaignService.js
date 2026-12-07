import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate, parseSort } from "../lib/db/paginate.js";
import { notFound, conflict, badRequest, normalizeDbError } from "../lib/errors.js";
import { Campaign, CampaignRecipient, Contact, ContactGroup, MessageTemplate, Media, ScheduledCampaign } from "../models/index.js";
import { SETTING_BOUNDS } from "../lib/campaigns/constants.js";
import { validateMessageVariables } from "../lib/personalization.js";
import { whatsappCompat } from "../lib/media/fileTypes.js";
import { assertTemplateUsable } from "./templateValidationService.js";
import { listCustomFieldKeys } from "./personalizationService.js";

const SORT_FIELDS = ["createdAt", "name", "status", "scheduledAt"];
const WRITABLE = ["name", "description", "campaignType", "messageType", "templateId", "language", "messageContent", "mediaId", "targetGroups", "individualContacts", "excludedContacts", "templateConfig", "settings"];
const COUNTERS = ["totalRecipients", "queuedCount", "sentCount", "deliveredCount", "readCount", "failedCount", "submittedCount", "eligibleCount", "excludedCount", "cancelledCount", "unconfirmedCount"];

/** Which status a campaign may move to next. Anything else is rejected. */
export const STATUS_TRANSITIONS = {
  draft: ["scheduled", "queued", "cancelled"],
  scheduled: ["draft", "queued", "cancelled"],
  queued: ["running", "paused", "cancelled", "failed"],
  running: ["paused", "completed", "failed", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  failed: ["draft"],
  cancelled: ["draft"],
};

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid campaign ID");
};

function pick(data, keys) {
  return Object.fromEntries(keys.filter((key) => data[key] !== undefined).map((key) => [key, data[key]]));
}

function cleanTemplateConfig(config) {
  if (config === undefined || config === null) return undefined;
  if (typeof config !== "object" || Array.isArray(config)) throw badRequest("templateConfig must be an object");
  const out = {};
  if (config.mapping !== undefined) {
    if (typeof config.mapping !== "object" || config.mapping === null || Array.isArray(config.mapping) || JSON.stringify(config.mapping).length > 8000) throw badRequest("templateConfig.mapping is invalid");
    out.mapping = config.mapping;
  }
  if (config.headerMediaId) {
    if (!mongoose.isValidObjectId(config.headerMediaId)) throw badRequest("templateConfig.headerMediaId is invalid");
    out.headerMediaId = config.headerMediaId;
  }
  if (config.couponCode) out.couponCode = String(config.couponCode).slice(0, 15);
  return out;
}

/** Sending speed overrides. Only whole numbers inside the hard bounds are accepted; empty means "use the account default". */
function cleanSettings(settings) {
  if (settings === undefined || settings === null) return undefined;
  if (typeof settings !== "object" || Array.isArray(settings)) throw badRequest("settings must be an object");
  const out = {};
  for (const [key, bounds] of Object.entries(SETTING_BOUNDS)) {
    const raw = settings[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) throw badRequest(`${key} must be a whole number from ${bounds.min} to ${bounds.max}`, { [key]: `Use ${bounds.min} to ${bounds.max}` });
    out[key] = value;
  }
  return out;
}

const cleanIdList = (list, label) => {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw badRequest(`${label} must be a list`);
  const ids = [...new Set(list.map(String))];
  ids.forEach((id) => {
    if (!mongoose.isValidObjectId(id)) throw badRequest(`Invalid contact ID in ${label}`);
  });
  if (ids.length > 5000) throw badRequest(`${label} can hold at most 5000 contacts`);
  return ids;
};

/** A template campaign may only use an APPROVED template whose variables, header and buttons are all filled in. */
async function assertTemplateReady(c) {
  if (c.messageType !== "template") return;
  await assertTemplateUsable({ templateId: c.templateId ? String(c.templateId) : undefined, mapping: c.templateConfig?.mapping || {}, headerMediaId: c.templateConfig?.headerMediaId ? String(c.templateConfig.headerMediaId) : undefined, couponCode: c.templateConfig?.couponCode, groupIds: (c.targetGroups || []).map(String), language: c.language || undefined });
}

/** Free-text campaigns: the {{variables}} must exist. Media campaigns: the file must be something WhatsApp can send as a message. */
async function assertMessageReady(c) {
  if (c.messageType === "text" || (["image", "video", "document"].includes(c.messageType) && c.messageContent)) {
    const keys = (await listCustomFieldKeys()).map((k) => k.key);
    const check = validateMessageVariables(c.messageContent || "", { customFieldKeys: keys });
    if (!check.valid) throw badRequest(check.errors.join(". "), { messageContent: check.errors.join(". ") });
  }
  if (["image", "video", "document"].includes(c.messageType) && c.mediaId) {
    const media = await Media.findById(c.mediaId).lean();
    const as = media ? whatsappCompat(media.mimeType).sendableAs : null;
    // Files without a recorded MIME type are checked again by the sender; known types must match the message type now.
    if (!media || (media.mimeType && as !== c.messageType)) throw badRequest(`The chosen file cannot be sent as a WhatsApp ${c.messageType}`, { mediaId: `Choose a ${c.messageType} file that WhatsApp accepts` });
    if (["image", "video", "document"].includes(c.messageType) && c.messageContent && c.messageContent.length > 1024) throw badRequest("A media caption can have at most 1024 characters", { messageContent: "Max 1024 characters" });
  }
}

async function assertReferences({ templateId, mediaId, targetGroups, individualContacts, excludedContacts, templateConfig }) {
  if (templateConfig?.headerMediaId && !(await Media.exists({ _id: templateConfig.headerMediaId, status: "active" }))) throw badRequest("The header media does not exist or is being deleted");
  if (templateId && !(await MessageTemplate.exists({ _id: templateId }))) throw badRequest("Template does not exist");
  if (mediaId && !(await Media.exists({ _id: mediaId, status: "active" }))) throw badRequest("Media file does not exist or is being deleted");
  if (targetGroups?.length) {
    const found = await ContactGroup.countDocuments({ _id: { $in: targetGroups } });
    if (found !== new Set(targetGroups.map(String)).size) throw badRequest("One or more target groups do not exist");
  }
  for (const [list, label] of [[individualContacts, "individual contacts"], [excludedContacts, "removed contacts"]]) {
    if (!list?.length) continue;
    const found = await Contact.countDocuments({ _id: { $in: list } });
    if (found !== new Set(list.map(String)).size) throw badRequest(`One or more ${label} do not exist`);
  }
}

export async function listCampaigns({ page, limit, status, search, sort } = {}) {
  await connectDB();
  const filter = {};
  if (status) filter.status = status;
  if (search) filter.name = { $regex: String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  return paginate(Campaign, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS) });
}

export async function getCampaign(id) {
  assertId(id);
  await connectDB();
  const campaign = await Campaign.findById(id).populate("targetGroups", "name contactCount").lean();
  if (!campaign) throw notFound("Campaign");
  return campaign;
}

export async function createCampaign(data = {}) {
  await connectDB();
  const clientToken = typeof data.clientToken === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(data.clientToken) ? data.clientToken : undefined;
  // A double click sends the same token twice: the second request gets the campaign the first one created.
  if (clientToken) {
    const existing = await Campaign.findOne({ clientToken }).lean();
    if (existing) return existing;
  }
  const clean = { ...data, templateConfig: cleanTemplateConfig(data.templateConfig), settings: cleanSettings(data.settings), individualContacts: cleanIdList(data.individualContacts, "individualContacts"), excludedContacts: cleanIdList(data.excludedContacts, "excludedContacts") };
  await assertReferences(clean);
  await assertTemplateReady(clean);
  await assertMessageReady(clean);
  try {
    return (await Campaign.create({ ...pick(clean, WRITABLE), clientToken, status: "draft" })).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function updateCampaign(id, data = {}) {
  assertId(id);
  await connectDB();
  const campaign = await Campaign.findById(id);
  if (!campaign) throw notFound("Campaign");
  if (!["draft", "scheduled"].includes(campaign.status)) throw conflict(`A ${campaign.status} campaign cannot be edited`);
  // A confirmed campaign has a fixed recipient list. Editing it would change what the admin confirmed.
  if (campaign.confirmedAt) throw conflict("This campaign was already confirmed. Return it to draft before editing it");
  const clean = { ...data, templateConfig: data.templateConfig === undefined ? undefined : cleanTemplateConfig(data.templateConfig), settings: cleanSettings(data.settings), individualContacts: cleanIdList(data.individualContacts, "individualContacts"), excludedContacts: cleanIdList(data.excludedContacts, "excludedContacts") };
  await assertReferences(clean);
  Object.assign(campaign, pick(clean, WRITABLE));
  await assertTemplateReady(campaign.toObject());
  await assertMessageReady(campaign.toObject());
  try {
    return (await campaign.save()).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function setCampaignStatus(id, next) {
  assertId(id);
  await connectDB();
  const campaign = await Campaign.findById(id);
  if (!campaign) throw notFound("Campaign");
  if (!STATUS_TRANSITIONS[campaign.status]?.includes(next)) {
    throw conflict(`Cannot change a ${campaign.status} campaign to ${next}`);
  }
  // Meta can pause or disable a template at any time, so it is checked again before the campaign can move towards sending.
  if (["scheduled", "queued"].includes(next)) {
    try {
      await assertTemplateReady(campaign.toObject());
    } catch (error) {
      throw conflict(`The template is no longer usable: ${error.message}`);
    }
  }
  campaign.status = next;
  if (next === "running" && !campaign.startedAt) campaign.startedAt = new Date();
  if (["completed", "failed", "cancelled"].includes(next)) campaign.completedAt = new Date();
  if (next === "draft") Object.assign(campaign, { scheduledAt: null, startedAt: null, completedAt: null });
  try {
    await campaign.save();
  } catch (error) {
    throw normalizeDbError(error);
  }
  if (next === "cancelled" || next === "draft") {
    await ScheduledCampaign.updateOne({ campaignId: id, status: { $in: ["pending", "processing"] } }, { $set: { status: "cancelled" } });
  }
  return campaign.toObject();
}

export async function scheduleCampaign(id, scheduledAt, timezone = "Asia/Kolkata") {
  assertId(id);
  const when = new Date(scheduledAt);
  if (Number.isNaN(when.getTime()) || when <= new Date()) throw badRequest("Choose a send time in the future");
  await connectDB();
  const campaign = await Campaign.findById(id);
  if (!campaign) throw notFound("Campaign");
  if (!STATUS_TRANSITIONS[campaign.status]?.includes("scheduled") && campaign.status !== "scheduled") {
    throw conflict(`A ${campaign.status} campaign cannot be scheduled`);
  }
  try {
    await assertTemplateReady(campaign.toObject());
  } catch (error) {
    throw conflict(`The template is no longer usable: ${error.message}`);
  }
  campaign.status = "scheduled";
  campaign.scheduledAt = when;
  try {
    await campaign.save();
  } catch (error) {
    throw normalizeDbError(error);
  }
  await ScheduledCampaign.findOneAndUpdate(
    { campaignId: id },
    { $set: { scheduledFor: when, timezone, status: "pending", lockedAt: null, attempts: 0 }, $unset: { lockedBy: 1, lastError: 1 } },
    { upsert: true },
  );
  return campaign.toObject();
}

/** Safe deletion: only unsent drafts or cancelled campaigns can be deleted. Sent history is kept. */
export async function deleteCampaign(id) {
  assertId(id);
  await connectDB();
  const campaign = await Campaign.findById(id);
  if (!campaign) throw notFound("Campaign");
  if (!["draft", "cancelled"].includes(campaign.status) || campaign.sentCount > 0 || campaign.submittedCount > 0 || campaign.unconfirmedCount > 0) {
    throw conflict("Only draft or cancelled campaigns with no sent messages can be deleted");
  }
  await Promise.all([CampaignRecipient.deleteMany({ campaignId: id }), ScheduledCampaign.deleteMany({ campaignId: id })]);
  await campaign.deleteOne();
  return { deleted: true };
}

/** Atomic counter update, safe when many webhook events arrive at once. */
export async function incrementCounters(id, increments = {}) {
  assertId(id);
  const $inc = {};
  for (const [key, value] of Object.entries(increments)) {
    if (!COUNTERS.includes(key)) throw badRequest(`Unknown counter: ${key}`);
    if (!Number.isInteger(value)) throw badRequest(`Counter ${key} must be an integer`);
    $inc[key] = value;
  }
  await connectDB();
  const updated = await Campaign.findByIdAndUpdate(id, { $inc }, { returnDocument: "after" }).lean();
  if (!updated) throw notFound("Campaign");
  return updated;
}

/** Rebuilds all counters from the recipient rows. Use after bulk changes or to repair drift. */
export async function refreshCounters(id) {
  assertId(id);
  await connectDB();
  const rows = await CampaignRecipient.aggregate([{ $match: { campaignId: new mongoose.Types.ObjectId(id) } }, { $group: { _id: "$status", count: { $sum: 1 } } }]);
  const by = Object.fromEntries(rows.map((row) => [row._id, row.count]));
  const n = (key) => by[key] || 0;
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  // A message WhatsApp accepted and later reported as failed was still "submitted".
  const failedAfterAccept = await CampaignRecipient.countDocuments({ campaignId: id, status: "failed", messageId: { $ne: null } });
  const excluded = n("excluded") + n("skipped");
  const counters = {
    totalRecipients: total,
    eligibleCount: total - excluded,
    queuedCount: n("pending") + n("queued") + n("sending"),
    submittedCount: n("submitted") + n("sent") + n("delivered") + n("read") + failedAfterAccept,
    sentCount: n("sent") + n("delivered") + n("read"),
    deliveredCount: n("delivered") + n("read"),
    readCount: n("read"),
    failedCount: n("failed"),
    excludedCount: excluded,
    cancelledCount: n("cancelled"),
    unconfirmedCount: n("unconfirmed"),
  };
  const updated = await Campaign.findByIdAndUpdate(id, { $set: counters }, { returnDocument: "after" }).lean();
  if (!updated) throw notFound("Campaign");
  return updated;
}
