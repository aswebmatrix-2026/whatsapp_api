import mongoose from "mongoose";
import { badRequest } from "./errors.js";

/** Small input helpers for API routes. They throw AppError(400) with a field-level message. */
export function objectId(value, label = "ID") {
  if (typeof value !== "string" || !mongoose.isValidObjectId(value) || String(new mongoose.Types.ObjectId(value)) !== value.toLowerCase()) {
    throw badRequest(`Invalid ${label}`, { [label]: `Invalid ${label}` });
  }
  return value;
}

export function objectIdList(value, label = "ids", { min = 1, max = 500 } = {}) {
  if (!Array.isArray(value)) throw badRequest(`${label} must be a list`);
  const unique = [...new Set(value.map((v) => objectId(v, label)))];
  if (unique.length < min) throw badRequest(`Select at least ${min} item(s)`);
  if (unique.length > max) throw badRequest(`At most ${max} items can be processed at once`);
  return unique;
}

export function optionalString(value, { max = 200, field = "value" } = {}) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw badRequest(`${field} must be text`, { [field]: `${field} must be text` });
  const trimmed = value.trim();
  if (trimmed.length > max) throw badRequest(`${field} is too long (max ${max} characters)`, { [field]: `Max ${max} characters` });
  return trimmed;
}

export function oneOf(value, allowed, field = "value") {
  if (!allowed.includes(value)) throw badRequest(`${field} must be one of: ${allowed.join(", ")}`, { [field]: "Invalid choice" });
  return value;
}

/** Keeps only whitelisted keys. Prevents callers from setting fields such as status or counters. */
export function pick(data, keys) {
  return Object.fromEntries(keys.filter((key) => data?.[key] !== undefined).map((key) => [key, data[key]]));
}

export function queryParams(searchParams, keys) {
  return Object.fromEntries(keys.map((key) => [key, searchParams.get(key) || undefined]));
}
