import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate, escapeRegex, parseSort } from "../lib/db/paginate.js";
import { AppError, notFound, conflict, badRequest, normalizeDbError } from "../lib/errors.js";
import { Contact, ContactGroup, Campaign } from "../models/index.js";

const SORT_FIELDS = ["createdAt", "name", "contactCount"];
const ACTIVE_CAMPAIGN_STATUSES = ["scheduled", "queued", "running", "paused"];

const assertId = (id, what = "ID") => {
  if (!mongoose.isValidObjectId(id)) throw badRequest(`Invalid ${what}`);
};

/** Recomputes contactCount from the contacts collection, so the stored number can never drift. */
export async function recountGroups(groupIds) {
  const ids = [...new Set((groupIds || []).map(String))];
  await Promise.all(
    ids.map(async (id) => {
      const count = await Contact.countDocuments({ groups: id, status: { $ne: "archived" } });
      await ContactGroup.updateOne({ _id: id }, { $set: { contactCount: count } });
    }),
  );
}

export async function listGroups({ page, limit, search, sort } = {}) {
  await connectDB();
  const filter = search ? { name: { $regex: escapeRegex(search), $options: "i" } } : {};
  const result = await paginate(ContactGroup, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS) });

  // How many members can actually receive WhatsApp campaigns (opted in, active, never opted out).
  const ids = result.items.map((g) => g._id);
  const rows = ids.length
    ? await Contact.aggregate([
        { $match: { groups: { $in: ids }, status: "active", whatsappOptIn: true, optOutAt: null } },
        { $unwind: "$groups" },
        { $match: { groups: { $in: ids } } },
        { $group: { _id: "$groups", n: { $sum: 1 } } },
      ])
    : [];
  const eligible = new Map(rows.map((r) => [String(r._id), r.n]));
  result.items = result.items.map((g) => ({ ...g, eligibleCount: eligible.get(String(g._id)) ?? 0 }));
  return result;
}

export async function getGroup(id) {
  assertId(id, "group ID");
  await connectDB();
  const group = await ContactGroup.findById(id).lean();
  if (!group) throw notFound("Group");
  return group;
}

export async function createGroup({ name, description } = {}) {
  await connectDB();
  try {
    return (await ContactGroup.create({ name, description })).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function updateGroup(id, { name, description } = {}) {
  assertId(id, "group ID");
  await connectDB();
  const group = await ContactGroup.findById(id);
  if (!group) throw notFound("Group");
  if (name !== undefined) group.name = name;
  if (description !== undefined) group.description = description;
  try {
    return (await group.save()).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

/** Safe deletion: a group used by a scheduled or running campaign cannot be deleted. */
export async function deleteGroup(id) {
  assertId(id, "group ID");
  await connectDB();
  const group = await ContactGroup.findById(id);
  if (!group) throw notFound("Group");

  const inUse = await Campaign.countDocuments({ targetGroups: id, status: { $in: ACTIVE_CAMPAIGN_STATUSES } });
  if (inUse > 0) throw conflict(`This group is used by ${inUse} active campaign(s). Cancel or finish them first.`);

  await Contact.updateMany({ groups: id }, { $pull: { groups: id } }); // contacts are kept
  await Campaign.updateMany({ targetGroups: id }, { $pull: { targetGroups: id } });
  await group.deleteOne();
  return { deleted: true };
}

export async function addContactsToGroup(groupId, contactIds) {
  assertId(groupId, "group ID");
  if (!Array.isArray(contactIds) || contactIds.length === 0) throw badRequest("Provide at least one contact");
  if (contactIds.length > 5000) throw badRequest("At most 5000 contacts can be added at once");
  contactIds.forEach((id) => assertId(id, "contact ID"));
  await connectDB();
  if (!(await ContactGroup.exists({ _id: groupId }))) throw notFound("Group");
  // Only contacts that are not already members are touched, so "modified" is the number of NEW memberships.
  const matched = await Contact.countDocuments({ _id: { $in: contactIds } });
  const result = await Contact.updateMany({ _id: { $in: contactIds }, groups: { $ne: groupId } }, { $addToSet: { groups: groupId } });
  await recountGroups([groupId]);
  return { matched, modified: result.modifiedCount };
}

export async function removeContactsFromGroup(groupId, contactIds) {
  assertId(groupId, "group ID");
  if (!Array.isArray(contactIds) || contactIds.length === 0) throw badRequest("Provide at least one contact");
  contactIds.forEach((id) => assertId(id, "contact ID"));
  await connectDB();
  const matched = await Contact.countDocuments({ _id: { $in: contactIds } });
  const result = await Contact.updateMany({ _id: { $in: contactIds }, groups: groupId }, { $pull: { groups: groupId } });
  await recountGroups([groupId]);
  return { matched, modified: result.modifiedCount };
}

export { AppError };
