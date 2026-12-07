import { connectDB } from "../lib/db/connect.js";
import { paginate } from "../lib/db/paginate.js";
import { badRequest, normalizeDbError } from "../lib/errors.js";
import { normalizePhone } from "../lib/utils/phone.js";
import { Contact, Unsubscribe } from "../models/index.js";

/** Adds a number to the unsubscribe list and opts the matching contact out. Safe to call twice. */
export async function unsubscribe({ phoneNumber, countryCode, international = false, source = "manual", reason, campaignId } = {}) {
  let phone;
  try {
    phone = normalizePhone(phoneNumber, countryCode ?? process.env.DEFAULT_COUNTRY_CODE ?? "91", { international });
  } catch (error) {
    throw badRequest(error.message);
  }
  await connectDB();
  const now = new Date();
  const contact = await Contact.findOneAndUpdate(
    { phoneNumber: phone.phoneNumber },
    { $set: { whatsappOptIn: false, optOutAt: now, status: "unsubscribed" } },
    { returnDocument: "after" },
  ).lean();
  try {
    const record = await Unsubscribe.findOneAndUpdate(
      { phoneNumber: phone.phoneNumber },
      { $setOnInsert: { phoneNumber: phone.phoneNumber, source, reason, campaignId: campaignId ?? null, unsubscribedAt: now }, $set: { contactId: contact?._id ?? null } },
      { upsert: true, returnDocument: "after", runValidators: true },
    ).lean();
    return record;
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function isUnsubscribed(phoneNumber) {
  await connectDB();
  return Boolean(await Unsubscribe.exists({ phoneNumber: String(phoneNumber).replace(/\D/g, "") }));
}

/** Removes the number from the list. The contact stays opted OUT until it opts in again explicitly. */
export async function removeUnsubscribe(phoneNumber) {
  await connectDB();
  const digits = String(phoneNumber).replace(/\D/g, "");
  const result = await Unsubscribe.deleteOne({ phoneNumber: digits });
  if (result.deletedCount) await Contact.updateOne({ phoneNumber: digits, status: "unsubscribed" }, { $set: { status: "active" } });
  return { removed: result.deletedCount > 0 };
}

export async function listUnsubscribes({ page, limit } = {}) {
  await connectDB();
  return paginate(Unsubscribe, {}, { page, limit, sort: { unsubscribedAt: -1 } });
}
