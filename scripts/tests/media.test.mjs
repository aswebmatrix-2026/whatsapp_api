/** Phase 6: Cloudinary media library (uses a fake Cloudinary server, see mocks/cloudinary-mock.mjs). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { Campaign, Media, ActivityLog, LoginAttempt } from "../../src/models/index.js";
import { createCampaign, setCampaignStatus } from "../../src/services/campaignService.js";
import { uploadMedia } from "../../src/services/mediaService.js";
import { detectMimeFromBytes, sanitizeFileName } from "../../src/lib/media/fileTypes.js";
import { req, login, upload, ensureTestAdmin } from "./helpers.mjs";

const MOCK = process.env.CLOUDINARY_UPLOAD_PREFIX;
const SECRET = process.env.CLOUDINARY_API_SECRET;
let cookie;
const api = (path, opts = {}) => req(path, { cookie, ...opts });
const mock = (path, body) => fetch(`${MOCK}${path}`, { method: "POST", body: JSON.stringify(body || {}) }).then((r) => r.json());
const mockState = () => fetch(`${MOCK}/__state`).then((r) => r.json());

// ---- tiny valid-looking files ----
const pad = (head, size = 2048) => Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x20)]);
const files = {
  jpeg: pad(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]), 3000),
  png: pad(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])),
  webp: pad(Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x10, 0, 0, 0]), Buffer.from("WEBPVP8 ")])),
  pdf: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"),
  mp4: pad(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.from([0, 0, 2, 0]), Buffer.from("isomiso2")])),
  gp3: pad(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftyp3gp4")])),
  m4a: pad(Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypM4A ")])),
  mp3: pad(Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1")),
  aac: pad(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x01, 0x7f, 0xfc])),
  ogg: pad(Buffer.from("OggS\x00\x02", "latin1")),
  amr: pad(Buffer.from("#!AMR\n")),
  txt: Buffer.from("Hello — plain text file\nSecond line\n", "utf8"),
  exe: pad(Buffer.from("MZ\x90\x00\x03", "latin1")),
  html: Buffer.from("<html><script>alert(1)</script></html>"),
  svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  ole: pad(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
};
async function office(kind) {
  if (kind === "xlsx") {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("a").addRow([1, 2]);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types/>");
  zip.file(kind === "docx" ? "word/document.xml" : "ppt/presentation.xml", "<x/>");
  return zip.generateAsync({ type: "nodebuffer" });
}
const up = (filename, buffer, type, fields) => upload("/api/media", { filename, buffer, type, cookie, fields });

before(async () => {
  await ensureTestAdmin();
  await Promise.all([Media.deleteMany({}), Campaign.deleteMany({}), LoginAttempt.deleteMany({})]);
  assert.ok(MOCK, "CLOUDINARY_UPLOAD_PREFIX must point at the mock");
  await mock("/__reset");
  ({ cookie } = await login());
});
after(() => disconnectDB());

test("file signature detection (unit)", async () => {
  assert.equal(detectMimeFromBytes(files.jpeg), "image/jpeg");
  assert.equal(detectMimeFromBytes(files.png), "image/png");
  assert.equal(detectMimeFromBytes(files.webp), "image/webp");
  assert.equal(detectMimeFromBytes(files.pdf), "application/pdf");
  assert.equal(detectMimeFromBytes(files.mp4), "video/mp4");
  assert.equal(detectMimeFromBytes(files.gp3), "video/3gpp");
  assert.equal(detectMimeFromBytes(files.m4a), "audio/mp4");
  assert.equal(detectMimeFromBytes(files.mp3), "audio/mpeg");
  assert.equal(detectMimeFromBytes(files.aac), "audio/aac");
  assert.equal(detectMimeFromBytes(files.ogg), "audio/ogg");
  assert.equal(detectMimeFromBytes(files.amr), "audio/amr");
  assert.equal(detectMimeFromBytes(files.txt), "text/plain");
  assert.match(detectMimeFromBytes(await office("docx")), /wordprocessingml/);
  assert.match(detectMimeFromBytes(await office("xlsx")), /spreadsheetml/);
  assert.match(detectMimeFromBytes(await office("pptx")), /presentationml/);
  assert.equal(detectMimeFromBytes(files.exe), null);
  assert.equal(detectMimeFromBytes(files.svg), "text/plain", "SVG is just text to the detector, and text must be named .txt");
  assert.equal(sanitizeFileName("../../etc/passwd.png"), "passwd.png");
  assert.equal(sanitizeFileName("a\u0000b\r\n<c>.pdf"), "abc.pdf");
  assert.equal(sanitizeFileName("   "), "file");
  assert.ok(sanitizeFileName(`${"x".repeat(400)}.pdf`).length <= 150);
});

test("media endpoints require authentication and never leak Cloudinary secrets", async () => {
  const id = "64b000000000000000000001";
  for (const [method, path] of [["GET", "/api/media"], ["POST", "/api/media"], ["GET", "/api/media/config"], ["GET", `/api/media/${id}`], ["PATCH", `/api/media/${id}`], ["DELETE", `/api/media/${id}`]]) {
    assert.equal((await req(path, { method, body: method === "GET" ? undefined : {} })).status, 401, `${method} ${path}`);
  }
  const cfg = await api("/api/media/config");
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.configured, true);
  assert.equal(cfg.json.limitsMb.image, 5);
  assert.ok(!cfg.text.includes(SECRET) && !cfg.text.includes(process.env.CLOUDINARY_API_KEY), "config exposes neither key nor secret");
  assert.ok(cfg.json.acceptedTypes.some((t) => t.mime === "application/pdf"));
});

test("uploads every supported type: stored in Cloudinary with a secure random id, metadata in MongoDB", async () => {
  await mock("/__reset");
  const cases = [
    ["photo.JPG", files.jpeg, "image/jpeg", "image", "image"],
    ["logo.png", files.png, "image/png", "image", "image"],
    ["flyer.pdf", files.pdf, "application/pdf", "document", "raw"],
    ["promo.mp4", files.mp4, "video/mp4", "video", "video"],
    ["clip.3gp", files.gp3, "video/3gpp", "video", "video"],
    ["voice.m4a", files.m4a, "audio/mp4", "audio", "video"],
    ["song.mp3", files.mp3, "audio/mpeg", "audio", "video"],
    ["tone.aac", files.aac, "audio/aac", "audio", "video"],
    ["note.ogg", files.ogg, "audio/ogg", "audio", "video"],
    ["note.amr", files.amr, "audio/amr", "audio", "video"],
    ["terms.txt", files.txt, "text/plain", "document", "raw"],
    ["offer.docx", await office("docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document", "raw"],
    ["sheet.xlsx", await office("xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "document", "raw"],
    ["deck.pptx", await office("pptx"), "application/vnd.openxmlformats-officedocument.presentationml.presentation", "document", "raw"],
    ["old.doc", files.ole, "application/msword", "document", "raw"],
  ];
  for (const [name, buffer, type, kind, resource] of cases) {
    const res = await up(name, buffer, type);
    assert.equal(res.status, 201, `${name}: ${res.text}`);
    const m = res.json.media;
    assert.equal(m.kind, kind, name);
    assert.equal(m.resourceType, resource, name);
    assert.equal(m.originalName, name);
    assert.equal(m.displayName, name);
    assert.equal(m.bytes, buffer.length);
    assert.match(m.publicId, new RegExp(`^aswm/${kind}/[0-9a-f-]{36}${resource === "raw" ? "\\." + name.split(".").pop().toLowerCase() : "$"}`), "random id, user name not in path");
    assert.ok(!m.publicId.includes(name.split(".")[0]) || name.length < 6);
    assert.match(m.secureUrl, /^https:\/\/res\.cloudinary\.com\//);
    assert.ok(!JSON.stringify(m).includes("mediaId"), "no WhatsApp media id in responses");
  }
  assert.equal(await Media.countDocuments(), cases.length);
  const state = await mockState();
  assert.equal(state.uploads.length, cases.length, "each file reached Cloudinary once, with a valid signature");
  assert.ok(state.uploads.every((u) => u.fields.includes("signature") && u.fields.includes("api_key") === true));
  const doc = await Media.findOne({ originalName: "flyer.pdf" }).lean();
  assert.equal(doc.mimeType, "application/pdf");
  assert.ok(doc.uploadedBy && doc.uploadedAt);
  assert.ok(await ActivityLog.exists({ action: "media.uploaded" }));
});

test("previews and WhatsApp compatibility hints", async () => {
  const list = (await api("/api/media?limit=100")).json.items;
  const img = list.find((m) => m.originalName === "photo.JPG");
  assert.match(img.thumbnailUrl, /\/upload\/c_fill,w_360,h_240,f_auto,q_auto\//);
  const vid = list.find((m) => m.originalName === "promo.mp4");
  assert.match(vid.thumbnailUrl, /so_0.*\.jpg$/);
  assert.equal(list.find((m) => m.originalName === "flyer.pdf").thumbnailUrl, null, "documents have no thumbnail");
  assert.equal(img.whatsapp.sendableAs, "image");
  const webp = await up("sticker.webp", files.webp, "image/webp");
  assert.equal(webp.status, 201);
  assert.equal(webp.json.media.whatsapp.sendable, false, "WebP cannot be sent as an image");
  assert.match(webp.json.media.whatsapp.note, /sticker/i);
  assert.equal(list.find((m) => m.originalName === "promo.mp4").whatsapp.note.includes("H.264"), true);
});

test("rejected uploads: wrong extension, spoofed type, executables, scripts, SVG, size, empty", async () => {
  await mock("/__reset");
  const before = await Media.countDocuments();
  const bad = async (name, buffer, type, status = 400, pattern) => {
    const res = await up(name, buffer, type);
    assert.equal(res.status, status, `${name} -> ${res.status} ${res.text}`);
    if (pattern) assert.match(res.json.error, pattern, name);
    return res;
  };
  await bad("image.jpg", files.png, "image/png", 400, /does not match its contents/);
  await bad("virus.pdf", files.exe, "application/pdf", 400, /not supported/);
  await bad("virus.exe", files.exe, "application/x-msdownload");
  await bad("page.jpg", files.html, "image/jpeg", 400, /extension|supported/);
  await bad("vector.svg", files.svg, "image/svg+xml", 400);
  await bad("vector.png", files.svg, "image/png");
  await bad("spoof.png", files.png, "video/mp4", 400, /browser/);
  await bad("empty.png", Buffer.alloc(0), "image/png", 400, /empty/);
  await bad("fake.docx", files.pdf, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 400, /extension|does not match/);
  const plainZip = await new JSZip().file("a.txt", "hello").generateAsync({ type: "nodebuffer" });
  await bad("archive.zip", plainZip, "application/zip");
  await bad("renamed.docx", plainZip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 400, /supported/);
  await bad("ole.png", files.ole, "image/png");
  await bad("huge.jpg", Buffer.concat([files.jpeg, Buffer.alloc(5 * 1024 * 1024)]), "image/jpeg", 413, /at most 5 MB/);
  await bad("huge.mp4", Buffer.concat([files.mp4, Buffer.alloc(17 * 1024 * 1024)]), "video/mp4", 413, /at most 16 MB/);
  const bomb = await new JSZip().file("word/document.xml", Buffer.alloc(40 * 1024 * 1024)).generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  assert.ok(bomb.length < 200_000);
  assert.equal((await up("bomb.docx", bomb, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).status, 201, "a 40 MB document is within the allowed ratio");
  await Media.deleteMany({ originalName: "bomb.docx" });
  const nofile = await fetch(`${process.env.TEST_BASE_URL || "http://localhost:3000"}/api/media`, { method: "POST", headers: { Cookie: cookie }, body: new FormData() });
  assert.equal(nofile.status, 400);
  assert.equal(await Media.countDocuments(), before, "nothing was saved for rejected files");
  assert.equal((await mockState()).uploads.length, 1, "only the one allowed document (bomb.docx) ever reached Cloudinary");
});

test("file names are sanitised; display name can be set at upload", async () => {
  const res = await up("../../etc/passwd\u0000.png", files.png, "image/png", { displayName: "  Summer banner  " });
  assert.equal(res.status, 201);
  assert.equal(res.json.media.originalName, "passwd.png");
  assert.equal(res.json.media.displayName, "Summer banner");
  assert.ok(!res.json.media.publicId.includes("passwd"));
});

test("upload CSRF: cross-site uploads are refused", async () => {
  const form = new FormData();
  form.append("file", new Blob([files.png], { type: "image/png" }), "x.png");
  const res = await fetch(`${process.env.TEST_BASE_URL || "http://localhost:3000"}/api/media`, { method: "POST", body: form, headers: { Cookie: cookie, Origin: "https://evil.example" } });
  assert.equal(res.status, 403);
  const raw = await req("/api/media", { method: "POST", cookie, raw: "x=1", headers: { "Content-Type": "text/plain" } });
  assert.equal(raw.status, 415);
});

test("Cloudinary failures: nothing is saved, messages are safe, secret never leaks", async () => {
  const count = await Media.countDocuments();
  for (const [mode, status, pattern] of [["fail500", 502, /could not complete/i], ["unauthorized", 502, /credentials/i], ["rate", 503, /rate limit/i], ["reject", 400, /rejected the file/i]]) {
    await mock("/__mode", { mode });
    const res = await up("fail.png", files.png, "image/png");
    assert.equal(res.status, status, mode);
    assert.match(res.json.error, pattern, mode);
    assert.ok(!res.text.includes(SECRET), "secret never in errors");
  }
  await mock("/__reset");
  assert.equal(await Media.countDocuments(), count);
});

test("consistency: if saving fails after upload, the Cloudinary asset is removed again", async () => {
  await mock("/__reset");
  const original = Media.create;
  Media.create = async () => { throw new Error("db exploded"); };
  try {
    await assert.rejects(uploadMedia({ buffer: files.png, fileName: "rollback.png", declaredMime: "image/png" }), (e) => e.code === "MEDIA_SAVE_FAILED");
  } finally {
    Media.create = original;
  }
  const state = await mockState();
  assert.equal(state.uploads.length, 1);
  assert.equal(state.destroys.length, 1);
  assert.equal(state.destroys[0].publicId, state.uploads[0].publicId, "the orphan was cleaned up");
});

test("library: search, filter, sort, pagination, rename", async () => {
  const all = (await api("/api/media?limit=100")).json;
  assert.ok(all.pagination.total >= 16);
  assert.equal((await api("/api/media?kind=audio&limit=100")).json.items.every((m) => m.kind === "audio"), true);
  assert.equal((await api("/api/media?kind=audio&limit=100")).json.pagination.total, 5);
  assert.equal((await api("/api/media?kind=bogus")).status, 400);
  assert.equal((await api("/api/media?search=summer")).json.pagination.total, 1, "search by display name");
  assert.equal((await api("/api/media?search=passwd")).json.pagination.total, 1, "search by original name");
  assert.equal((await api("/api/media?search=.*")).json.pagination.total, 0, "regex escaped");
  const p1 = (await api("/api/media?limit=5&page=1&sort=displayName")).json;
  assert.equal(p1.items.length, 5);
  assert.equal(p1.pagination.hasNext, true);
  const bySize = (await api("/api/media?limit=100&sort=-bytes")).json.items;
  assert.ok(bySize[0].bytes >= bySize[1].bytes);

  const target = (await api("/api/media?search=flyer")).json.items[0];
  const renamed = await api(`/api/media/${target.id}`, { method: "PATCH", body: { displayName: "  Diwali flyer  " } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.json.media.displayName, "Diwali flyer");
  assert.equal(renamed.json.media.publicId, target.publicId, "renaming never touches the Cloudinary id");
  assert.equal(renamed.json.media.originalName, "flyer.pdf");
  assert.equal((await api("/api/media?search=diwali")).json.pagination.total, 1);
  assert.equal((await api(`/api/media/${target.id}`, { method: "PATCH", body: { displayName: "   " } })).status, 400);
  assert.equal((await api(`/api/media/${target.id}`, { method: "PATCH", body: { displayName: "x".repeat(151) } })).status, 400);
  assert.equal((await api(`/api/media/not-an-id`, { method: "PATCH", body: { displayName: "x" } })).status, 400);
  assert.equal((await api(`/api/media/64b000000000000000000009`)).status, 404);
});

test("delete: blocked while an active campaign uses the file, consistent otherwise", async () => {
  await mock("/__reset");
  const image = (await up("campaign.png", files.png, "image/png")).json.media;
  const draft = await createCampaign({ name: "Uses the image", messageType: "image", mediaId: image.id });
  const detail = (await api(`/api/media/${image.id}`)).json;
  assert.equal(detail.usage.total, 1);
  assert.equal(detail.usage.active, 1);
  assert.equal(detail.usage.campaigns[0].name, "Uses the image");

  const blocked = await api(`/api/media/${image.id}`, { method: "DELETE" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.json.error, /Uses the image/);
  assert.equal((await mockState()).destroys.length, 0, "Cloudinary was not touched");
  assert.equal((await Media.findById(image.id)).status, "active", "record unlocked again");

  // Cloudinary outage: keep everything, report clearly, allow retry
  await Campaign.updateOne({ _id: draft._id }, { $set: { status: "completed" } });
  await mock("/__mode", { mode: "destroy_fail" });
  const failed = await api(`/api/media/${image.id}`, { method: "DELETE" });
  assert.equal(failed.status, 502);
  assert.match(failed.json.error, /not deleted/i);
  assert.equal((await Media.findById(image.id)).status, "active", "unlocked after the failure");

  // Only an inactive (completed) campaign uses it: allowed, and the response says how many were affected
  await mock("/__reset");
  const ok = await api(`/api/media/${image.id}`, { method: "DELETE" });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.deleted, true);
  assert.equal(ok.json.affectedInactiveCampaigns, 1);
  const state = await mockState();
  assert.deepEqual(state.destroys.at(-1), { resourceType: "image", publicId: image.publicId });
  assert.equal(await Media.countDocuments({ _id: image.id }), 0);
  assert.equal((await api(`/api/media/${image.id}`, { method: "DELETE" })).status, 404);
  await Campaign.deleteMany({});
});

test("delete uses the right Cloudinary resource type and treats 'not found' as already deleted", async () => {
  await mock("/__reset");
  const pdf = (await up("del.pdf", files.pdf, "application/pdf")).json.media;
  const audio = (await up("del.mp3", files.mp3, "audio/mpeg")).json.media;
  const gone = (await up("gone.png", files.png, "image/png")).json.media;
  assert.equal((await api(`/api/media/${pdf.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await api(`/api/media/${audio.id}`, { method: "DELETE" })).status, 200);
  const d = (await mockState()).destroys;
  assert.deepEqual(d.map((x) => x.resourceType), ["raw", "video"], "PDF is raw, audio is video in Cloudinary");
  await mock("/__mode", { mode: "destroy_notfound" });
  const res = await api(`/api/media/${gone.id}`, { method: "DELETE" });
  assert.equal(res.status, 200);
  assert.equal(res.json.cloudinary, "not found");
  assert.equal(await Media.countDocuments({ _id: gone.id }), 0, "database cleaned even though Cloudinary no longer had the file");
});

test("a file that is being deleted cannot be attached to a new campaign", async () => {
  const m = (await up("racing.png", files.png, "image/png")).json.media;
  await Media.updateOne({ _id: m.id }, { $set: { status: "deleting" } });
  await assert.rejects(createCampaign({ name: "Late campaign", messageType: "image", mediaId: m.id }), (e) => e.status === 400 && /being deleted/.test(e.message));
  assert.equal((await api(`/api/media/${m.id}`, { method: "DELETE" })).status, 409, "second delete while locked");
  await Media.updateOne({ _id: m.id }, { $set: { status: "active" } });
  const c = await createCampaign({ name: "Fine campaign", messageType: "image", mediaId: m.id });
  assert.equal(c.status, "draft");
  await setCampaignStatus(c._id, "cancelled");
});

test("credentials: missing configuration gives a clear 503 and the API secret is not in any response", async () => {
  const saved = process.env.CLOUDINARY_API_SECRET;
  delete process.env.CLOUDINARY_API_SECRET;
  try {
    await assert.rejects(uploadMedia({ buffer: files.png, fileName: "x.png", declaredMime: "image/png" }), (e) => e.status === 503 && e.code === "MEDIA_NOT_CONFIGURED");
  } finally {
    process.env.CLOUDINARY_API_SECRET = saved;
  }
});
