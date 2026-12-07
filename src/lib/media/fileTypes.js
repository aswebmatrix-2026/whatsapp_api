import { AppError } from "../errors.js";

/**
 * Which files the media library accepts, and what WhatsApp can do with them.
 * WhatsApp limits (Cloud API): image 5 MB, video 16 MB, audio 16 MB, document 100 MB.
 */
const MB = 1024 * 1024;
const docMb = Math.min(100, Math.max(1, Number(process.env.MEDIA_MAX_DOCUMENT_MB) || 20));

export const SIZE_LIMITS = { image: 5 * MB, video: 16 * MB, audio: 16 * MB, document: docMb * MB };

const T = (kind, exts, resourceType, extra = {}) => ({ kind, exts, resourceType, ...extra });
export const MEDIA_TYPES = {
  "image/jpeg": T("image", ["jpg", "jpeg"], "image", { whatsappAs: "image" }),
  "image/png": T("image", ["png"], "image", { whatsappAs: "image" }),
  "image/webp": T("image", ["webp"], "image", { whatsappAs: "sticker", note: "WhatsApp cannot send WebP as a normal image message. WebP only works as a sticker. Use JPEG or PNG for campaigns." }),
  "video/mp4": T("video", ["mp4"], "video", { whatsappAs: "video", note: "WhatsApp needs H.264 video with AAC audio." }),
  "video/3gpp": T("video", ["3gp", "3gpp"], "video", { whatsappAs: "video" }),
  "audio/aac": T("audio", ["aac"], "video", { whatsappAs: "audio" }),
  "audio/mp4": T("audio", ["m4a"], "video", { whatsappAs: "audio" }),
  "audio/mpeg": T("audio", ["mp3"], "video", { whatsappAs: "audio" }),
  "audio/amr": T("audio", ["amr"], "video", { whatsappAs: "audio" }),
  "audio/ogg": T("audio", ["ogg", "opus"], "video", { whatsappAs: "audio", note: "WhatsApp accepts OGG only with the OPUS codec." }),
  "application/pdf": T("document", ["pdf"], "raw", { whatsappAs: "document" }),
  "application/msword": T("document", ["doc"], "raw", { whatsappAs: "document" }),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": T("document", ["docx"], "raw", { whatsappAs: "document" }),
  "application/vnd.ms-excel": T("document", ["xls"], "raw", { whatsappAs: "document" }),
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": T("document", ["xlsx"], "raw", { whatsappAs: "document" }),
  "application/vnd.ms-powerpoint": T("document", ["ppt"], "raw", { whatsappAs: "document" }),
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": T("document", ["pptx"], "raw", { whatsappAs: "document" }),
  "text/plain": T("document", ["txt"], "raw", { whatsappAs: "document" }),
};

const OLE_MIMES = ["application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"];
const MIME_ALIASES = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "audio/mp3": "audio/mpeg", "audio/x-m4a": "audio/mp4", "audio/x-aac": "audio/aac", "audio/x-amr": "audio/amr", "application/ogg": "audio/ogg", "video/x-m4v": "video/mp4", "audio/opus": "audio/ogg" };

const bad = (message, status = 400) => new AppError(message, { status, code: "INVALID_MEDIA" });

// --- ZIP helpers (Office files are ZIP archives) -----------------------------------------------
function zipEntries(buffer) {
  const from = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= from; i--) if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  if (count > 5000) return null;
  let offset = buffer.readUInt32LE(eocd + 16);
  const names = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    total += buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    names.push(buffer.toString("utf8", offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return { names, total };
}

/** Looks at the first bytes of the file, never at the name or the browser-supplied type. */
export function detectMimeFromBytes(buffer) {
  if (!buffer || buffer.length < 4) return null;
  const b = buffer;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (b.subarray(0, 1024).toString("latin1").includes("%PDF-")) return "application/pdf";
  if (b.length >= 12 && b.toString("ascii", 4, 8) === "ftyp") {
    const brand = b.toString("ascii", 8, 12);
    if (brand.startsWith("3gp")) return "video/3gpp";
    if (brand === "M4A ") return "audio/mp4";
    if (brand === "qt  ") return null; // QuickTime .mov is not supported by WhatsApp
    return "video/mp4";
  }
  if (b.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  if (b.toString("ascii", 0, 5) === "#!AMR") return "audio/amr";
  if (b.toString("ascii", 0, 3) === "ID3") return "audio/mpeg";
  if (b[0] === 0xff && (b[1] & 0xf0) === 0xf0) return (b[1] & 0x06) === 0 ? "audio/aac" : "audio/mpeg"; // ADTS vs MPEG audio frame
  if (b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return "ole";
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    const zip = zipEntries(b);
    if (!zip) return null;
    if (zip.total > 1024 * MB) return null; // zip bomb
    if (zip.names.includes("word/document.xml")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (zip.names.includes("xl/workbook.xml")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (zip.names.includes("ppt/presentation.xml")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    return null;
  }
  // Plain text: no NUL bytes and valid UTF-8 in the first 64 KB
  const head = b.subarray(0, 65_536);
  if (!head.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(head.length === b.length ? head : head.subarray(0, head.length - 3)); // allow a cut multi-byte char
      return "text/plain";
    } catch {
      return null;
    }
  }
  return null;
}

/** Removes paths, control characters and absurd length. The result is only a label; it is never used as a file path. */
export function sanitizeFileName(name) {
  const base = String(name || "file").replace(/\\/g, "/").split("/").pop();
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/\s+/g, " ").trim();
  const trimmed = clean.length > 150 ? `${clean.slice(0, 140)}${clean.slice(clean.lastIndexOf("."))}`.slice(0, 150) : clean;
  return trimmed && trimmed !== "." && trimmed !== ".." ? trimmed : "file";
}

export function whatsappCompat(mime) {
  const type = MEDIA_TYPES[mime];
  if (!type) return { sendable: false, sendableAs: null, note: "Not supported by WhatsApp" };
  return { sendable: type.whatsappAs !== "sticker", sendableAs: type.whatsappAs, note: type.note ?? null };
}

/**
 * Full validation of an uploaded file. Throws AppError(400/413) with a message safe to show the admin.
 * @returns {{ mime, kind, resourceType, ext, fileName, maxBytes }}
 */
export function validateUpload({ fileName, declaredMime, buffer }) {
  if (!buffer?.length) throw bad("The file is empty");
  const clean = sanitizeFileName(fileName);
  const ext = clean.includes(".") ? clean.split(".").pop().toLowerCase() : "";

  const detected = detectMimeFromBytes(buffer);
  if (!detected) throw bad("This file type is not supported, or the file contents do not match a supported format");

  let mime = detected;
  if (detected === "ole") {
    mime = OLE_MIMES.find((m) => MEDIA_TYPES[m].exts.includes(ext));
    if (!mime) throw bad("Old Office files must be named .doc, .xls or .ppt");
  }
  if (detected === "video/mp4" && ext === "m4a") mime = "audio/mp4"; // M4A audio often carries a generic MP4 brand
  const type = MEDIA_TYPES[mime];
  if (!type) throw bad("This file type is not supported");

  if (!type.exts.includes(ext)) throw bad(`The file extension ".${ext || "none"}" does not match its contents (looks like ${type.exts[0].toUpperCase()}). Rename the file or upload the correct one`);

  const declared = MIME_ALIASES[String(declaredMime || "").toLowerCase()] || String(declaredMime || "").toLowerCase();
  const generic = !declared || declared === "application/octet-stream";
  const sameFamily = declared === mime || (mime === "audio/mp4" && declared === "video/mp4") || (detected === "text/plain" && declared.startsWith("text/")) || (type.kind === "document" && declared === "application/zip") || (mime === "audio/ogg" && declared === "video/ogg");
  if (!generic && !sameFamily) throw bad(`The file type reported by the browser (${declared}) does not match the file contents (${mime})`);

  const maxBytes = SIZE_LIMITS[type.kind];
  if (buffer.length > maxBytes) throw bad(`${type.kind[0].toUpperCase()}${type.kind.slice(1)} files can be at most ${Math.round(maxBytes / MB)} MB (this one is ${(buffer.length / MB).toFixed(1)} MB)`, 413);

  return { mime, kind: type.kind, resourceType: type.resourceType, ext, fileName: clean, maxBytes };
}

export const ACCEPTED_TYPES = Object.entries(MEDIA_TYPES).map(([mime, t]) => ({ mime, kind: t.kind, exts: t.exts }));
export const MAX_UPLOAD_BYTES = Math.max(...Object.values(SIZE_LIMITS));
