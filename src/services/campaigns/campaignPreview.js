import mongoose from "mongoose";
import { connectDB } from "../../lib/db/connect.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { renderMessage, resolveTemplateValues } from "../../lib/personalization.js";
import { Campaign, ContactGroup, Media, MessageTemplate } from "../../models/index.js";
import { serializeMedia } from "../mediaService.js";
import { validateTemplateUsage } from "../templateValidationService.js";
import { loadCredentials } from "../whatsapp/credentials.js";
import { getWorkerHealth } from "./campaignController.js";
import { dailyHeadroom, defaultSettings, fetchAccountLimits, resolveSettings } from "./campaignLimits.js";
import { resolveAudience } from "./recipientSelection.js";

/**
 * Everything the admin needs to see before confirming: what will be sent, to how many people, who is left out and why,
 * and what the Meta account's limits look like. Nothing is written and nothing is sent.
 */
export async function buildPreview(id) {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid campaign ID");
  await connectDB();
  const campaign = await Campaign.findById(id).lean();
  if (!campaign) throw notFound("Campaign");

  const blockers = [];
  const warnings = [];
  const audience = await resolveAudience(campaign, { sampleLimit: 25 });
  if (!campaign.targetGroups?.length && !campaign.individualContacts?.length) blockers.push("Choose at least one group or contact");
  if (audience.eligible === 0 && (campaign.targetGroups?.length || campaign.individualContacts?.length)) blockers.push("No eligible recipients: everyone selected is excluded or invalid");
  try {
    await loadCredentials();
  } catch (error) {
    blockers.push(error.message);
  }

  // ---- message preview
  let message = { kind: campaign.messageType };
  const first = audience.firstEligible;
  if (campaign.messageType === "template") {
    const template = await MessageTemplate.findById(campaign.templateId).lean();
    const check = await validateTemplateUsage({ templateId: String(campaign.templateId), mapping: campaign.templateConfig?.mapping || {}, headerMediaId: campaign.templateConfig?.headerMediaId ? String(campaign.templateConfig.headerMediaId) : undefined, couponCode: campaign.templateConfig?.couponCode, language: campaign.language || undefined });
    blockers.push(...check.problems);
    warnings.push(...check.warnings.filter((w) => !/contacts have no|No opted-in/.test(w)));
    let samples;
    if (template && first) {
      const { values } = resolveTemplateValues(template.components, campaign.templateConfig?.mapping || {}, first);
      samples = { header: Object.fromEntries(values.header.map((v) => [v.name, v.value])), body: Object.fromEntries(values.body.map((v) => [v.name, v.value])) };
    }
    const headerMedia = campaign.templateConfig?.headerMediaId ? await Media.findById(campaign.templateConfig.headerMediaId) : null;
    message = { kind: "template", template: template ? { name: template.metaTemplateName, language: template.language, category: template.category, components: template.components } : null, samples, headerMedia: headerMedia ? serializeMedia(headerMedia) : null, sampleContact: first?.name };
  } else if (campaign.messageType === "text") {
    message = { kind: "text", text: first ? renderMessage(campaign.messageContent, first).text : campaign.messageContent, sampleContact: first?.name };
  } else {
    const media = campaign.mediaId ? await Media.findById(campaign.mediaId) : null;
    message = { kind: "media", mediaType: campaign.messageType, media: media ? serializeMedia(media) : null, caption: first && campaign.messageContent ? renderMessage(campaign.messageContent, first).text : campaign.messageContent, sampleContact: first?.name };
  }
  if (campaign.messageType !== "template") warnings.push("Free-form messages can only reach people who messaged you in the last 24 hours. Everyone else is excluded. Use an approved template to reach people outside that window.");

  // ---- account limits (read from Meta, never assumed)
  const limits = await fetchAccountLimits();
  const headroom = await dailyHeadroom({ limits });
  if (campaign.messageType === "template") {
    if (headroom.cap && audience.eligible > headroom.headroom) warnings.push(`${audience.eligible} recipients exceed the daily messaging limit headroom (${headroom.headroom} of ${headroom.cap}, ${headroom.source === "manual" ? "your setting" : "reported by Meta"}). Sending will pause and continue automatically as the limit frees up.`);
    if (!limits.available) warnings.push("The account's messaging limit could not be read from Meta, so it is not being enforced. Set a daily limit yourself if your account has one.");
    if (limits.qualityRating && ["RED", "YELLOW"].includes(String(limits.qualityRating).toUpperCase())) warnings.push(`The phone number's quality rating is ${limits.qualityRating}. Sending large campaigns can lower it further.`);
  }
  const settings = resolveSettings(campaign);
  const worker = await getWorkerHealth();
  if (!worker.campaign.alive) warnings.push("The campaign worker is not running. Confirmed campaigns wait in the queue until you start it with: npm run worker");
  if (!worker.scheduler.alive) warnings.push("The scheduler is not running. Scheduled campaigns will not start at their time until you start it with: npm run scheduler");

  const groups = campaign.targetGroups?.length ? await ContactGroup.find({ _id: { $in: campaign.targetGroups } }).select("name contactCount").lean() : [];
  return {
    campaign: { _id: campaign._id, name: campaign.name, description: campaign.description, status: campaign.status, messageType: campaign.messageType, language: campaign.language, scheduledAt: campaign.scheduledAt },
    groups,
    individualCount: campaign.individualContacts?.length ?? 0,
    message,
    audience: { selected: audience.selected, removed: audience.removed, duplicates: audience.duplicates, invalid: audience.invalid, excluded: audience.excluded, eligible: audience.eligible, byReason: audience.byReason, samples: audience.samples },
    sending: { settings, defaults: defaultSettings(), minimumMinutes: audience.eligible && settings.pacingMs ? Math.ceil(((audience.eligible - 1) * settings.pacingMs) / 60000) : 0 },
    limits: { account: limits, daily: headroom },
    worker,
    blockers: [...new Set(blockers)],
    warnings: [...new Set(warnings)],
    canStart: blockers.length === 0 && campaign.status === "draft",
  };
}
