import { connectDB } from "../../lib/db/connect.js";
import { MessageTemplate } from "../../models/index.js";
import { getSetting, setSetting } from "../settingsService.js";
import { graphRequest } from "./whatsappClient.js";

const STATUS = { APPROVED: "approved", PENDING: "pending", IN_APPEAL: "pending", PENDING_DELETION: "disabled", DELETED: "disabled", REJECTED: "rejected", PAUSED: "paused", DISABLED: "disabled", LIMIT_EXCEEDED: "paused", FLAGGED: "paused" };
const CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"];
const LAST_SYNC_KEY = "whatsapp.templates_last_sync";

/** Only Meta can say a template is approved. Unknown words are treated as pending, never as approved. */
export const mapTemplateStatus = (status) => STATUS[String(status).toUpperCase()] ?? "pending";

/** Reads every template of the Business Account from Meta (follows pagination, max 500). */
export async function fetchMetaTemplates({ credentials }) {
  const all = [];
  let after;
  for (let page = 0; page < 10; page++) {
    const data = await graphRequest({ credentials, path: `${credentials.businessAccountId}/message_templates`, query: { fields: "id,name,language,status,category,components,parameter_format,rejected_reason", limit: 100, after } });
    all.push(...(data.data || []));
    after = data.paging?.cursors?.after;
    if (!data.paging?.next || !after || all.length >= 500) break;
  }
  return all.slice(0, 500);
}

export async function getLastSync() {
  return (await getSetting(LAST_SYNC_KEY)) ?? null;
}

/**
 * Copies Meta's templates into MongoDB:
 *  - new templates are added, existing ones get their status, category and content refreshed
 *  - templates that no longer exist in Meta are marked "disabled" (never silently deleted)
 *  - templates prepared locally and not yet submitted (drafts) are never touched
 * The result lists every status change, and the outcome (success or error) is remembered for the dashboard.
 */
export async function syncTemplates({ credentials }) {
  const startedAt = new Date();
  try {
    const remote = await fetchMetaTemplates({ credentials });
    await connectDB();
    const existing = await MessageTemplate.find({}).select("metaTemplateName language status origin metaTemplateId").lean();
    const before = new Map(existing.map((t) => [`${t.metaTemplateName}|${t.language}`, t]));
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const changes = [];
    const seen = new Set();

    for (const t of remote) {
      if (!/^[a-z0-9_]+$/.test(t.name) || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(t.language)) { skipped += 1; continue; }
      const key = `${t.name}|${t.language}`;
      seen.add(key);
      const status = mapTemplateStatus(t.status);
      const fields = {
        name: t.name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 120),
        category: CATEGORIES.includes(t.category) ? t.category : "UTILITY",
        components: t.components || [],
        status,
        metaTemplateId: String(t.id),
        parameterFormat: t.parameter_format === "NAMED" ? "NAMED" : "POSITIONAL",
        rejectedReason: t.rejected_reason && t.rejected_reason !== "NONE" ? String(t.rejected_reason).slice(0, 300) : undefined,
        lastSyncedAt: startedAt,
        submissionError: undefined,
      };
      const res = await MessageTemplate.updateOne({ metaTemplateName: t.name, language: t.language }, { $set: fields, $unset: { submissionError: 1 }, $setOnInsert: { metaTemplateName: t.name, language: t.language, origin: "meta" } }, { upsert: true });
      const prev = before.get(key);
      if (res.upsertedCount) { created += 1; changes.push({ name: t.name, language: t.language, from: null, to: status }); }
      else {
        if (res.modifiedCount) updated += 1;
        if (prev && prev.status !== status) changes.push({ name: t.name, language: t.language, from: prev.status, to: status });
      }
    }

    // Deleted in Meta. Drafts (no Meta id) are local work and are left alone.
    const gone = existing.filter((t) => t.metaTemplateId && t.status !== "disabled" && !seen.has(`${t.metaTemplateName}|${t.language}`));
    if (gone.length) {
      await MessageTemplate.updateMany({ _id: { $in: gone.map((t) => t._id) } }, { $set: { status: "disabled", rejectedReason: "No longer exists in Meta", lastSyncedAt: startedAt } });
      gone.forEach((t) => changes.push({ name: t.metaTemplateName, language: t.language, from: t.status, to: "disabled" }));
    }

    const result = { fetched: remote.length, created, updated, disabled: gone.length, skipped, changes: changes.slice(0, 50) };
    await setSetting(LAST_SYNC_KEY, { ok: true, at: startedAt.toISOString(), fetched: result.fetched, created, updated, disabled: result.disabled, changed: changes.length });
    return result;
  } catch (error) {
    await setSetting(LAST_SYNC_KEY, { ok: false, at: startedAt.toISOString(), error: String(error.message || "Sync failed").slice(0, 300) }).catch(() => {});
    throw error;
  }
}
