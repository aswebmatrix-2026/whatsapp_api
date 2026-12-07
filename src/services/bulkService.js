import { connectDB } from "../lib/db/connect.js";
import { badRequest } from "../lib/errors.js";
import { objectIdList } from "../lib/validation.js";
import { CampaignRecipient, Contact, MessageLog } from "../models/index.js";
import { recountGroups, addContactsToGroup, removeContactsFromGroup } from "./groupService.js";
import { recordOptOut } from "./consentService.js";
import { logActivity } from "./activityService.js";

export const BULK_ACTIONS = ["delete", "add_to_group", "remove_from_group", "opt_out", "add_tag", "remove_tag"];
const MAX = 500;

/**
 * Bulk operations on selected contacts. There is intentionally NO bulk opt-in:
 * consent must be recorded per contact (or through a confirmed import) so it can never be assumed.
 */
export async function bulkContactAction({ action, ids, groupId, tag, reason, confirm } = {}, ctx = {}) {
  if (!BULK_ACTIONS.includes(action)) throw badRequest(`Unknown action. Use one of: ${BULK_ACTIONS.join(", ")}`);
  const contactIds = objectIdList(ids, "ids", { max: MAX });
  await connectDB();

  switch (action) {
    case "delete": {
      if (confirm !== true) throw badRequest("Bulk delete needs confirmation", { confirm: "Confirmation is required" });
      const [withRecipients, withLogs] = await Promise.all([CampaignRecipient.distinct("contactId", { contactId: { $in: contactIds } }), MessageLog.distinct("contactId", { contactId: { $in: contactIds } })]);
      const history = new Set([...withRecipients, ...withLogs].map(String));
      const toArchive = contactIds.filter((id) => history.has(id));
      const toDelete = contactIds.filter((id) => !history.has(id));
      const groupsAffected = (await Contact.distinct("groups", { _id: { $in: contactIds } })).map(String);
      if (toArchive.length) await Contact.updateMany({ _id: { $in: toArchive } }, { $set: { status: "archived", whatsappOptIn: false } });
      const removed = toDelete.length ? await Contact.deleteMany({ _id: { $in: toDelete } }) : { deletedCount: 0 };
      await recountGroups(groupsAffected);
      await logActivity({ actorId: ctx.actorId, action: "contact.bulk_deleted", description: `Bulk delete: ${removed.deletedCount} deleted, ${toArchive.length} archived (had message history)`, tone: "warning", ipAddress: ctx.ip });
      return { requested: contactIds.length, deleted: removed.deletedCount, archived: toArchive.length };
    }
    case "add_to_group": {
      const result = await addContactsToGroup(groupId, contactIds);
      await logActivity({ actorId: ctx.actorId, action: "contact.bulk_grouped", description: `${result.modified} contact(s) added to a group`, tone: "info", ipAddress: ctx.ip });
      return { requested: contactIds.length, ...result };
    }
    case "remove_from_group": {
      const result = await removeContactsFromGroup(groupId, contactIds);
      return { requested: contactIds.length, ...result };
    }
    case "opt_out": {
      let done = 0;
      for (let i = 0; i < contactIds.length; i += 10) {
        await Promise.all(contactIds.slice(i, i + 10).map((id) => recordOptOut(id, { reason: reason || "Bulk opt-out" }, ctx).then(() => (done += 1))));
      }
      return { requested: contactIds.length, optedOut: done };
    }
    case "add_tag":
    case "remove_tag": {
      const clean = typeof tag === "string" ? tag.trim().toLowerCase() : "";
      if (!clean || clean.length > 40) throw badRequest("Tag must be 1 to 40 characters", { tag: "Invalid tag" });
      const update = action === "add_tag" ? { $addToSet: { tags: clean } } : { $pull: { tags: clean } };
      const result = await Contact.updateMany({ _id: { $in: contactIds } }, update);
      return { requested: contactIds.length, matched: result.matchedCount, modified: result.modifiedCount };
    }
    default:
      throw badRequest("Unsupported action");
  }
}

