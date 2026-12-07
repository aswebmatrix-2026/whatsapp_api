import { connectDB } from "../lib/db/connect.js";
import { AppError, badRequest, normalizeDbError } from "../lib/errors.js";
import { encryptSecret, decryptSecret } from "../lib/security/encryption.js";
import { AppSetting } from "../models/index.js";

/**
 * App settings. Plain values and secrets are handled by different functions on purpose:
 *  - setSetting / getSetting: non-sensitive values only.
 *  - setSecret / getSecret: encrypted with AES-256-GCM. getSecret returns the real value and must
 *    only be used server-side (for example when calling the Meta API). Never send it to the browser.
 * Planned secret keys: whatsapp.access_token, whatsapp.app_secret, whatsapp.webhook_verify_token.
 */
const SECRET_KEY_PREFIXES = ["whatsapp."];

const KEY_PATTERN = /^[a-z0-9_.-]{1,100}$/;
const assertKey = (key) => {
  if (!KEY_PATTERN.test(String(key))) throw badRequest("Setting key may only use lowercase letters, numbers, dots, dashes and underscores");
};

export async function getSetting(key) {
  await connectDB();
  const doc = await AppSetting.findOne({ key, isSecret: false }).lean();
  return doc ? doc.value : undefined;
}

export async function setSetting(key, value, updatedBy = null) {
  assertKey(key);
  await connectDB();
  if (value === undefined) throw badRequest("Value is required");
  try {
    const doc = await AppSetting.findOneAndUpdate({ key }, { $set: { value, isSecret: false, updatedBy }, $unset: { secret: 1 } }, { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }).lean();
    return { key: doc.key, value: doc.value };
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function setSecret(key, plainText, updatedBy = null) {
  assertKey(key);
  await connectDB();
  const secret = { ...encryptSecret(plainText), last4: String(plainText).slice(-4) };
  try {
    await AppSetting.findOneAndUpdate({ key }, { $set: { isSecret: true, secret, updatedBy }, $unset: { value: 1 } }, { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true });
    return { key, isSet: true, last4: secret.last4 };
  } catch (error) {
    throw normalizeDbError(error);
  }
}

/** SERVER-ONLY. Returns the decrypted secret or null. */
export async function getSecret(key) {
  await connectDB();
  const doc = await AppSetting.findOne({ key, isSecret: true }).select("+secret").lean();
  return doc?.secret ? decryptSecret(doc.secret) : null;
}

/** Safe for the UI: says whether a secret exists, never what it is. */
export async function getSecretStatus(key) {
  await connectDB();
  const doc = await AppSetting.findOne({ key, isSecret: true }).select("+secret updatedAt").lean();
  return doc ? { isSet: true, last4: doc.secret?.last4 ?? "", updatedAt: doc.updatedAt } : { isSet: false };
}

/** Lists settings for the UI. Secrets are reported as set/not set only. */
export async function listSettings() {
  await connectDB();
  const docs = await AppSetting.find({}).select("+secret").sort({ key: 1 }).lean();
  return docs.map((doc) => (doc.isSecret ? { key: doc.key, isSecret: true, isSet: true, last4: doc.secret?.last4 ?? "" } : { key: doc.key, isSecret: false, value: doc.value }));
}

export async function deleteSetting(key) {
  await connectDB();
  const result = await AppSetting.deleteOne({ key });
  return { deleted: result.deletedCount > 0 };
}

export function isSecretKey(key) {
  return SECRET_KEY_PREFIXES.some((prefix) => String(key).startsWith(prefix));
}

export { AppError };
