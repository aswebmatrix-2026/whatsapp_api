import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { AppError } from "../errors.js";

/**
 * AES-256-GCM encryption for secrets stored in MongoDB (for example the Meta access token).
 * The key lives only in the SETTINGS_ENCRYPTION_KEY environment variable, never in the database.
 * Each value gets its own random IV, and GCM authenticates the data so tampering is detected.
 */
const ALGORITHM = "aes-256-gcm";
const KEY_VERSION = 1;

function getKey() {
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!raw) {
    throw new AppError("SETTINGS_ENCRYPTION_KEY is not set", { status: 500, code: "ENCRYPTION_NOT_CONFIGURED" });
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new AppError("SETTINGS_ENCRYPTION_KEY must be 32 bytes encoded as base64", { status: 500, code: "ENCRYPTION_NOT_CONFIGURED" });
  }
  return key;
}

export function encryptSecret(plainText) {
  if (typeof plainText !== "string" || plainText.length === 0) {
    throw new AppError("Secret must be a non-empty string", { status: 400, code: "VALIDATION_ERROR" });
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const data = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  return {
    keyVersion: KEY_VERSION,
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: data.toString("base64"),
  };
}

export function decryptSecret(payload) {
  if (!payload?.iv || !payload?.authTag || !payload?.ciphertext) {
    throw new AppError("Invalid encrypted payload", { status: 500, code: "DECRYPT_FAILED" });
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, getKey(), Buffer.from(payload.iv, "base64"));
    decipher.setAuthTag(Buffer.from(payload.authTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    // Wrong key or tampered data. Never include the payload in the message.
    throw new AppError("Could not decrypt stored secret", { status: 500, code: "DECRYPT_FAILED" });
  }
}

/** Shows only the last 4 characters, e.g. "••••••••abcd". Safe to send to the UI. */
export function maskSecret(plainText) {
  if (!plainText) return "";
  return `${"•".repeat(8)}${String(plainText).slice(-4)}`;
}
