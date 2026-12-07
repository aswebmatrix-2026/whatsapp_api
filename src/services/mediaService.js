import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate, escapeRegex, parseSort } from "../lib/db/paginate.js";
import { AppError, badRequest, conflict, notFound, normalizeDbError } from "../lib/errors.js";
import { ACCEPTED_TYPES, SIZE_LIMITS, validateUpload, whatsappCompat } from "../lib/media/fileTypes.js";
import { destroyAsset, getCloudName, isCloudinaryConfigured, uploadBuffer } from "../lib/cloudinary/client.js";
import { Campaign, Media } from "../models/index.js";
import { logActivity } from "./activityService.js";

const SORT_FIELDS = ["uploadedAt", "displayName", "bytes"];
/** Campaigns in these states may still send the file, so it cannot be deleted. */
export const ACTIVE_CAMPAIGN_STATUSES = ["draft", "scheduled", "queued", "running", "paused"];
const WRITABLE = ["originalName", "cloudinaryPublicId", "secureUrl", "resourceType", "format", "bytes", "uploadedAt", "displayName", "kind", "mimeType", "uploadedBy"];

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid media ID");
};

/** Image/video thumbnails come from Cloudinary's own transformations; documents have none. */
function thumbnailFor(media) {
  const url = media.secureUrl || "";
  if (!/^https:\/\/res\.cloudinary\.com\//.test(url) || !url.includes("/upload/")) return null;
  if (media.kind === "image") return url.replace("/upload/", "/upload/c_fill,w_360,h_240,f_auto,q_auto/");
  if (media.kind === "video") return url.replace("/upload/", "/upload/c_fill,w_360,h_240,so_0/").replace(/\.[a-z0-9]+$/i, ".jpg");
  return null;
}

/** What the browser is allowed to see. Never includes the WhatsApp media id or any credential. */
export function serializeMedia(media) {
  const m = media.toObject ? media.toObject() : media;
  return {
    id: String(m._id),
    originalName: m.originalName,
    displayName: m.displayName || m.originalName,
    publicId: m.cloudinaryPublicId,
    secureUrl: m.secureUrl,
    thumbnailUrl: thumbnailFor(m),
    resourceType: m.resourceType,
    kind: m.kind,
    mimeType: m.mimeType,
    format: m.format,
    bytes: m.bytes,
    uploadedAt: m.uploadedAt,
    status: m.status || "active",
    whatsapp: { ...whatsappCompat(m.mimeType), cached: Boolean(m.whatsapp?.mediaId && m.whatsapp?.expiresAt && new Date(m.whatsapp.expiresAt) > new Date()) },
  };
}

export function getMediaConfig() {
  const MB = 1024 * 1024;
  return {
    configured: isCloudinaryConfigured(),
    cloudName: getCloudName(),
    limitsMb: Object.fromEntries(Object.entries(SIZE_LIMITS).map(([k, v]) => [k, Math.round(v / MB)])),
    acceptedTypes: ACCEPTED_TYPES,
  };
}

export async function listMedia({ page, limit, search, kind, sort } = {}) {
  await connectDB();
  const filter = {};
  if (kind) {
    if (!["image", "video", "audio", "document"].includes(kind)) throw badRequest("Unknown media type filter");
    filter.kind = kind;
  }
  if (search) {
    const term = escapeRegex(String(search).trim().slice(0, 100));
    filter.$or = [{ displayName: { $regex: term, $options: "i" } }, { originalName: { $regex: term, $options: "i" } }];
  }
  const result = await paginate(Media, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS, { uploadedAt: -1 }) });
  return { ...result, items: result.items.map(serializeMedia) };
}

export async function getMedia(id) {
  assertId(id);
  await connectDB();
  const media = await Media.findById(id).lean();
  if (!media) throw notFound("Media");
  return media;
}

/** Detail view: the file plus the campaigns that use it. */
export async function getMediaWithUsage(id) {
  const media = await getMedia(id);
  const campaigns = await Campaign.find({ mediaId: id }).sort({ createdAt: -1 }).limit(20).select("name status").lean();
  return { media: serializeMedia(media), usage: { total: await Campaign.countDocuments({ mediaId: id }), active: campaigns.filter((c) => ACTIVE_CAMPAIGN_STATUSES.includes(c.status)).length, campaigns: campaigns.map((c) => ({ id: String(c._id), name: c.name, status: c.status })) } };
}

/** Records metadata for a file that is already in Cloudinary (used by tests and future importers). */
export async function createMedia(data = {}) {
  await connectDB();
  const doc = Object.fromEntries(WRITABLE.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));
  try {
    return (await Media.create(doc)).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

/**
 * Validates, uploads to Cloudinary and saves the record.
 * If saving fails after the upload, the Cloudinary asset is removed again so the two never disagree.
 */
export async function uploadMedia({ buffer, fileName, declaredMime, displayName, adminId } = {}, ctx = {}) {
  if (!isCloudinaryConfigured()) throw new AppError("Cloudinary is not configured. Add the CLOUDINARY_* variables to .env.local", { status: 503, code: "MEDIA_NOT_CONFIGURED" });
  const checked = validateUpload({ fileName, declaredMime, buffer });
  await connectDB();

  // Random, unguessable id. The user's file name is never part of the Cloudinary path.
  const publicId = `aswm/${checked.kind}/${randomUUID()}${checked.resourceType === "raw" ? `.${checked.ext}` : ""}`;
  const label = typeof displayName === "string" && displayName.trim() ? displayName.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 150) : checked.fileName;

  const uploaded = await uploadBuffer(buffer, { public_id: publicId, resource_type: checked.resourceType, type: "upload", overwrite: false, unique_filename: false, use_filename: false, tags: ["as-whatsapp-manager"], display_name: label });
  if (!uploaded?.secure_url?.startsWith("https://") || !uploaded.public_id) throw new AppError("Cloudinary returned an unexpected response", { status: 502, code: "CLOUDINARY_ERROR" });

  try {
    const media = await Media.create({
      originalName: checked.fileName,
      displayName: label,
      cloudinaryPublicId: uploaded.public_id,
      secureUrl: uploaded.secure_url,
      resourceType: checked.resourceType,
      kind: checked.kind,
      mimeType: checked.mime,
      format: uploaded.format || checked.ext,
      bytes: uploaded.bytes ?? buffer.length,
      uploadedBy: adminId ?? null,
    });
    await logActivity({ actorId: adminId, action: "media.uploaded", entityType: "media", entityId: media._id, description: `Uploaded ${checked.kind}: ${label}`, tone: "info", ipAddress: ctx.ip });
    return serializeMedia(media);
  } catch (error) {
    await destroyAsset(uploaded.public_id, checked.resourceType).catch((e) => console.error("[media] rollback failed, orphan left in Cloudinary:", uploaded.public_id, e.code));
    throw normalizeDbError(error) instanceof AppError ? normalizeDbError(error) : new AppError("The file was uploaded but could not be saved. Nothing was kept. Try again", { status: 500, code: "MEDIA_SAVE_FAILED" });
  }
}

export async function renameMedia(id, displayName, ctx = {}) {
  assertId(id);
  const label = typeof displayName === "string" ? displayName.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  if (!label) throw badRequest("Name cannot be empty", { displayName: "Name cannot be empty" });
  if (label.length > 150) throw badRequest("Name is too long (max 150 characters)", { displayName: "Max 150 characters" });
  await connectDB();
  const media = await Media.findOneAndUpdate({ _id: id, status: "active" }, { $set: { displayName: label } }, { returnDocument: "after" });
  if (!media) throw notFound("Media");
  await logActivity({ actorId: ctx.actorId, action: "media.renamed", entityType: "media", entityId: media._id, description: `Renamed to ${label}`, tone: "info", ipAddress: ctx.ip });
  return serializeMedia(media);
}

/**
 * Deletes from Cloudinary AND MongoDB consistently:
 *  1. Lock the record (status "deleting") so no new campaign can reference it.
 *  2. Refuse if an active campaign uses it (and unlock).
 *  3. Delete from Cloudinary. If that fails, unlock and keep everything as it was.
 *  4. Delete the record. A retry after a half-finished delete is safe ("not found" counts as success).
 */
export async function deleteMedia(id, ctx = {}) {
  assertId(id);
  await connectDB();
  const media = await Media.findOneAndUpdate({ _id: id, status: "active" }, { $set: { status: "deleting" } }, { returnDocument: "after" });
  if (!media) {
    if (await Media.exists({ _id: id })) throw conflict("This file is already being deleted");
    throw notFound("Media");
  }
  const unlock = () => Media.updateOne({ _id: id }, { $set: { status: "active" } });

  const active = await Campaign.find({ mediaId: id, status: { $in: ACTIVE_CAMPAIGN_STATUSES } }).limit(5).select("name status").lean();
  if (active.length) {
    await unlock();
    throw new AppError(`This file is used by ${active.length > 1 ? "active campaigns" : "an active campaign"}: ${active.map((c) => `${c.name} (${c.status})`).join(", ")}. Remove it from the campaign or finish/cancel the campaign first`, { status: 409, code: "MEDIA_IN_USE", details: { campaigns: active.map((c) => ({ id: String(c._id), name: c.name, status: c.status })) } });
  }

  let outcome;
  try {
    outcome = await destroyAsset(media.cloudinaryPublicId, media.resourceType);
  } catch (error) {
    await unlock();
    throw error instanceof AppError ? new AppError(`${error.message}. The file was not deleted`, { status: error.status, code: error.code }) : error;
  }
  if (!["ok", "not found"].includes(outcome)) {
    await unlock();
    throw new AppError("Cloudinary did not confirm the deletion. The file was not deleted", { status: 502, code: "CLOUDINARY_ERROR" });
  }

  await Media.deleteOne({ _id: id });
  const affected = await Campaign.countDocuments({ mediaId: id });
  await logActivity({ actorId: ctx.actorId, action: "media.deleted", description: `Deleted ${media.kind}: ${media.displayName || media.originalName}`, tone: "warning", ipAddress: ctx.ip });
  return { deleted: true, cloudinary: outcome, affectedInactiveCampaigns: affected };
}
