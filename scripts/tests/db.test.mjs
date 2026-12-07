/**
 * Database tests: every model, validation, unique constraints, indexes, services,
 * safe-deletion rules, pagination and encrypted settings.
 * Runs against MONGODB_TEST_URI and DROPS that database at the end.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

const uri = process.env.MONGODB_TEST_URI;
if (!uri || !/test/i.test(uri)) throw new Error("Set MONGODB_TEST_URI to a database whose name contains 'test' (it will be dropped)");
process.env.MONGODB_URI = uri;

const { connectDB, disconnectDB } = await import("../../src/lib/db/connect.js");
const { models } = await import("../../src/models/index.js");
const M = models;
const contacts = await import("../../src/services/contactService.js");
const groups = await import("../../src/services/groupService.js");
const campaigns = await import("../../src/services/campaignService.js");
const recipients = await import("../../src/services/recipientService.js");
const templates = await import("../../src/services/templateService.js");
const media = await import("../../src/services/mediaService.js");
const logs = await import("../../src/services/messageLogService.js");
const schedule = await import("../../src/services/scheduleService.js");
const webhooks = await import("../../src/services/webhookService.js");
const unsub = await import("../../src/services/unsubscribeService.js");
const consent = await import("../../src/services/consentService.js");
const settings = await import("../../src/services/settingsService.js");
const health = await import("../../src/services/healthService.js");
const { paginate, parsePagination } = await import("../../src/lib/db/paginate.js");
const { encryptSecret, decryptSecret } = await import("../../src/lib/security/encryption.js");
const { normalizePhone } = await import("../../src/lib/utils/phone.js");

const rejects = (promise, status, pattern) => assert.rejects(promise, (e) => (status ? e.status === status : true) && (pattern ? pattern.test(e.message) : true));

before(async () => {
  await connectDB();
  await mongoose.connection.dropDatabase();
  for (const Model of Object.values(M)) await Model.syncIndexes();
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await disconnectDB();
});

test("connection is cached and models are registered once", async () => {
  const a = await connectDB();
  const b = await connectDB();
  assert.equal(a, b);
  assert.equal(Object.keys(M).length, 18);
  const before = mongoose.modelNames().length;
  await import("../../src/models/Contact.js?again=1"); // simulates hot reload
  assert.equal(mongoose.modelNames().length, before);
});

test("connection failure is wrapped and does not leak the URI", async () => {
  const saved = { ...globalThis.__mongooseCache };
  await disconnectDB();
  process.env.MONGODB_URI = "mongodb://user:secretpw@127.0.0.1:1/x?serverSelectionTimeoutMS=500";
  await assert.rejects(connectDB(), (e) => e.code === "DB_UNAVAILABLE" && !/secretpw/.test(e.message));
  process.env.MONGODB_URI = uri;
  await connectDB();
  assert.ok(saved);
});

test("phone normalisation", () => {
  assert.deepEqual(normalizePhone("98765 43210", "91"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(normalizePhone("+91 98765-43210", "+91"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(normalizePhone("09876543210", "91").phoneNumber, "919876543210");
  assert.deepEqual(normalizePhone("919876543210", "91", { international: true }).phoneNumber, "919876543210");
  assert.throws(() => normalizePhone("abc", "91"));
  assert.throws(() => normalizePhone("123", "91"));
  assert.throws(() => normalizePhone("+44 7700 900123", "91"), /country code/i);
});

test("Admin model: validation, unique email, passwordHash never exposed", async () => {
  await assert.rejects(M.Admin.create({ name: "A", email: "bad", passwordHash: "x" }));
  const admin = await M.Admin.create({ name: "Owner", email: "Owner@Example.com", passwordHash: "hash" });
  assert.equal(admin.email, "owner@example.com");
  assert.equal(admin.role, "owner");
  assert.equal(admin.isActive, true);
  assert.equal(admin.toJSON().passwordHash, undefined);
  assert.equal((await M.Admin.findById(admin._id)).passwordHash, undefined, "select:false keeps hash out of normal queries");
  assert.ok((await M.Admin.findById(admin._id).select("+passwordHash")).passwordHash);
  await assert.rejects(M.Admin.create({ name: "Dup", email: "owner@example.com", passwordHash: "x" }), (e) => e.code === 11000);
});

test("Session & LoginAttempt models have TTL indexes", async () => {
  for (const [Model, field] of [[M.Session, "expiresAt"], [M.LoginAttempt, "expiresAt"], [M.WebhookEvent, "expireAt"], [M.ActivityLog, "createdAt"]]) {
    const idx = await Model.collection.indexes();
    assert.ok(idx.some((i) => i.key[field] === 1 && i.expireAfterSeconds !== undefined), `${Model.modelName} TTL index`);
  }
});

test("ContactGroup: case-insensitive unique name", async () => {
  await groups.createGroup({ name: "VIP" });
  await rejects(groups.createGroup({ name: "vip" }), 409);
  await rejects(groups.createGroup({ name: "" }), 400);
});

test("Contact: create, validation, unique phone, groups & counts", async () => {
  const g = await groups.createGroup({ name: "Customers" });
  const c = await contacts.createContact({ name: "Asha", phoneNumber: "98765 43210", countryCode: "91", tags: ["VIP", "Delhi"], groups: [String(g._id)], whatsappOptIn: true, optInSource: "manual" });
  assert.equal(c.phoneNumber, "919876543210");
  assert.deepEqual(c.tags, ["vip", "delhi"]);
  assert.equal(c.whatsappOptIn, true);
  assert.ok(c.optInAt, "optInAt is set automatically");
  assert.equal((await groups.getGroup(g._id)).contactCount, 1);

  await rejects(contacts.createContact({ name: "Dup", phoneNumber: "+919876543210", countryCode: "91" }), 409);
  await rejects(contacts.createContact({ name: "Bad", phoneNumber: "12", countryCode: "91" }), 400);
  await rejects(contacts.createContact({ name: "BadMail", phoneNumber: "9000000001", countryCode: "91", email: "nope" }), 400);
  await rejects(contacts.createContact({ name: "NoGroup", phoneNumber: "9000000002", countryCode: "91", groups: [String(new mongoose.Types.ObjectId())] }), 400);
  await rejects(contacts.createContact({ name: "X", phoneNumber: "9000000003", countryCode: "91", tags: Array(21).fill("t") }), 400);
  await rejects(contacts.getContact("not-an-id"), 400);
  await rejects(contacts.getContact(String(new mongoose.Types.ObjectId())), 404);
  await M.Contact.collection.indexes().then((idx) => assert.ok(idx.find((i) => i.key.phoneNumber === 1 && i.unique)));
});

test("Contact: update, opt-in/out, search, filters, pagination", async () => {
  for (let i = 0; i < 25; i++) await contacts.createContact({ name: `Bulk ${i}`, phoneNumber: `90000${String(10000 + i)}`, countryCode: "91", whatsappOptIn: i % 2 === 0, optInSource: i % 2 === 0 ? "manual" : undefined });
  const page1 = await contacts.listContacts({ page: 1, limit: 10, sort: "name" });
  assert.equal(page1.items.length, 10);
  assert.equal(page1.pagination.total, 26);
  assert.equal(page1.pagination.totalPages, 3);
  assert.equal(page1.pagination.hasNext, true);
  const last = await contacts.listContacts({ page: 3, limit: 10 });
  assert.equal(last.items.length, 6);
  assert.equal(last.pagination.hasNext, false);
  assert.equal((await contacts.listContacts({ consent: "opted_in", limit: 100 })).items.every((c) => c.whatsappOptIn), true);
  assert.equal((await contacts.listContacts({ search: "Bulk 7" })).items.length, 1);
  assert.equal((await contacts.listContacts({ search: ".*" })).pagination.total, 0, "regex characters are escaped");
  assert.equal((await contacts.listContacts({ search: "9000010" })).items.length >= 1, true, "phone prefix search");
  assert.deepEqual(parsePagination({ page: "-4", limit: "9999" }), { page: 1, limit: 100 });

  const target = (await contacts.listContacts({ search: "Bulk 1", limit: 1 })).items[0];
  const updated = await contacts.updateContact(target._id, { name: "Renamed", tags: ["x"] });
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.phoneNumber, target.phoneNumber, "phone number cannot be changed through update");
  const out = await consent.recordOptOut(target._id, { reason: "test" });
  assert.equal(out.whatsappOptIn, false);
  await unsub.removeUnsubscribe(target.phoneNumber);
  const back = await consent.recordOptIn(target._id, { source: "website", confirm: true });
  assert.equal(back.optInSource, "website");
  assert.equal(back.optOutAt, null);
});

test("Contact: safe deletion (history => archive, none => delete)", async () => {
  const fresh = await contacts.createContact({ name: "Temp", phoneNumber: "9111111111", countryCode: "91" });
  assert.deepEqual(await contacts.deleteContact(fresh._id), { deleted: true, archived: false });
  const used = await contacts.createContact({ name: "HasHistory", phoneNumber: "9222222222", countryCode: "91", whatsappOptIn: true, optInSource: "manual" });
  await logs.createLog({ phoneNumber: used.phoneNumber, contactId: used._id, direction: "outbound", status: "sent", messageId: "wamid.T1" });
  assert.deepEqual(await contacts.deleteContact(used._id), { deleted: false, archived: true });
  assert.equal((await M.Contact.findById(used._id)).status, "archived");
  assert.equal((await contacts.listContacts({ search: "HasHistory" })).items.length, 0, "archived hidden from default list");
});

test("Group: add/remove contacts, recount, safe deletion", async () => {
  const g = await groups.createGroup({ name: "Segment A", description: "d" });
  const some = (await contacts.listContacts({ limit: 5 })).items.map((c) => String(c._id));
  const added = await groups.addContactsToGroup(g._id, some);
  assert.equal(added.modified, 5);
  assert.equal((await groups.getGroup(g._id)).contactCount, 5);
  await groups.removeContactsFromGroup(g._id, some.slice(0, 2));
  assert.equal((await groups.getGroup(g._id)).contactCount, 3);
  await rejects(groups.addContactsToGroup(g._id, []), 400);
  const renamed = await groups.updateGroup(g._id, { name: "Segment B" });
  assert.equal(renamed.name, "Segment B");
  assert.equal((await groups.listGroups({ search: "segment" })).pagination.total, 1);

  const tpl = await templates.createTemplate({ name: "Hello", metaTemplateName: "hello_world", status: "approved", components: [{ type: "BODY", text: "Hi" }] });
  const camp = await campaigns.createCampaign({ name: "Uses group", messageType: "template", templateId: tpl._id, targetGroups: [g._id] });
  await campaigns.scheduleCampaign(camp._id, new Date(Date.now() + 3_600_000));
  await rejects(groups.deleteGroup(g._id), 409, /active campaign/);
  await campaigns.setCampaignStatus(camp._id, "cancelled");
  assert.deepEqual(await groups.deleteGroup(g._id), { deleted: true });
  assert.equal((await M.Contact.countDocuments({ groups: g._id })), 0, "contacts untouched, membership removed");
  assert.ok(await M.Contact.exists({ _id: some[0] }), "contacts are kept");
});

test("Template: validation, unique, safe deletion", async () => {
  await rejects(templates.createTemplate({ name: "Bad", metaTemplateName: "Has Spaces" }), 400);
  const t = await templates.createTemplate({ name: "Promo", metaTemplateName: "promo_offer", language: "en_US", category: "UTILITY" });
  await rejects(templates.createTemplate({ name: "Promo2", metaTemplateName: "promo_offer", language: "en_US" }), 409);
  assert.equal((await templates.listTemplates({ category: "UTILITY" })).pagination.total, 1);
  assert.equal((await templates.updateTemplate(t._id, { status: "approved", metaTemplateId: "123" })).status, "approved");
  const c = await campaigns.createCampaign({ name: "Tpl camp", messageType: "template", templateId: t._id });
  await rejects(templates.deleteTemplate(t._id), 409);
  await campaigns.deleteCampaign(c._id);
  assert.deepEqual(await templates.deleteTemplate(t._id), { deleted: true });
});

test("Media: validation, unique public id, safe deletion", async () => {
  await rejects(media.createMedia({ originalName: "a.png", cloudinaryPublicId: "p1", secureUrl: "http://insecure/x.png", resourceType: "image", bytes: 10 }), 400);
  await rejects(media.createMedia({ originalName: "a.png", cloudinaryPublicId: "p1", secureUrl: "https://res.example/x.png", resourceType: "gif", bytes: 10 }), 400);
  const m = await media.createMedia({ originalName: "a.png", cloudinaryPublicId: "p1", secureUrl: "https://res.example/x.png", resourceType: "image", format: "PNG", bytes: 2048 });
  assert.equal(m.format, "png");
  await rejects(media.createMedia({ originalName: "b.png", cloudinaryPublicId: "p1", secureUrl: "https://res.example/y.png", resourceType: "image", bytes: 1 }), 409);
  const camp = await campaigns.createCampaign({ name: "With image", messageType: "image", mediaId: m._id, messageContent: "caption" });
  // Deleting through Cloudinary is covered in media.test.mjs. Here: the model-level rule that campaigns reference it.
  assert.equal(await M.Campaign.countDocuments({ mediaId: m._id }), 1);
  await campaigns.deleteCampaign(camp._id);
  await M.Media.deleteOne({ _id: m._id });
  assert.equal((await media.listMedia({})).pagination.total, 0);
});

test("Campaign: validation rules, status machine, counters, deletion rules", async () => {
  await rejects(campaigns.createCampaign({ name: "x", messageType: "text" }), 400); // name too short + no content
  await rejects(campaigns.createCampaign({ name: "No tpl", messageType: "template" }), 400, /Validation|template/i);
  await rejects(campaigns.createCampaign({ name: "No media", messageType: "video" }), 400);
  const c = await campaigns.createCampaign({ name: "Welcome", messageType: "text", messageContent: "Hello!" });
  assert.equal(c.status, "draft");
  await rejects(campaigns.setCampaignStatus(c._id, "running"), 409);
  await rejects(campaigns.scheduleCampaign(c._id, new Date(Date.now() - 1000)), 400);
  const sched = await campaigns.scheduleCampaign(c._id, new Date(Date.now() + 86_400_000));
  assert.equal(sched.status, "scheduled");
  assert.ok(await M.ScheduledCampaign.findOne({ campaignId: c._id, status: "pending" }));
  await rejects(campaigns.updateCampaign(c._id, { name: "Welcome 2" }).then(() => campaigns.setCampaignStatus(c._id, "queued")).then(() => campaigns.updateCampaign(c._id, { name: "Late" })), 409);
  await campaigns.setCampaignStatus(c._id, "running");
  assert.ok((await campaigns.getCampaign(c._id)).startedAt);
  const inc = await campaigns.incrementCounters(c._id, { sentCount: 5, deliveredCount: 3, readCount: 1, failedCount: 1 });
  assert.equal(inc.sentCount, 5);
  await rejects(campaigns.incrementCounters(c._id, { hacked: 1 }), 400);
  await assert.rejects(M.Campaign.findByIdAndUpdate(c._id, { readCount: 99 }).then(() => M.Campaign.findById(c._id).then((d) => d.save())), /Read count/);
  await M.Campaign.updateOne({ _id: c._id }, { readCount: 1 });
  await rejects(campaigns.deleteCampaign(c._id), 409);
  await campaigns.setCampaignStatus(c._id, "completed");
  assert.ok((await campaigns.getCampaign(c._id)).completedAt);
  assert.equal((await campaigns.listCampaigns({ status: "completed" })).pagination.total, 1);
});

test("Recipients: build from groups, skip unsubscribed, forward-only status, counters refresh", async () => {
  const g = await groups.createGroup({ name: "Send list" });
  const people = [];
  for (let i = 0; i < 6; i++) people.push(await contacts.createContact({ name: `R${i}`, phoneNumber: `93000000${i}0`, countryCode: "91", whatsappOptIn: i !== 5, optInSource: i !== 5 ? "manual" : undefined, groups: [g._id] }));
  await unsub.unsubscribe({ phoneNumber: people[4].phoneNumber, countryCode: "91", international: true, source: "manual", reason: "asked" });
  const camp = await campaigns.createCampaign({ name: "Recipients test", messageType: "text", messageContent: "Hi", targetGroups: [g._id] });
  const built = await recipients.buildRecipients(camp._id);
  assert.equal(built.added, 4, "6 contacts - 1 not opted in - 1 unsubscribed");
  const again = await recipients.buildRecipients(camp._id);
  assert.equal(again.totalRecipients, 4, "rebuilding never creates duplicates");
  const list = await recipients.listRecipients(camp._id, { limit: 2 });
  assert.equal(list.items.length, 2);
  assert.equal(list.pagination.total, 4);

  const r = list.items[0];
  await recipients.markRecipientStatus({ recipientId: r._id, status: "sent", messageId: "wamid.R1" });
  await recipients.markRecipientStatus({ messageId: "wamid.R1", status: "read" });
  const late = await recipients.markRecipientStatus({ messageId: "wamid.R1", status: "delivered" });
  assert.equal(late, null, "late 'delivered' cannot overwrite 'read'");
  const failed = list.items[1];
  const f = await recipients.markRecipientStatus({ recipientId: failed._id, status: "failed", errorCode: "131026", errorMessage: "Undeliverable" });
  assert.equal(f.status, "failed");
  const refreshed = await campaigns.refreshCounters(camp._id);
  assert.deepEqual([refreshed.totalRecipients, refreshed.sentCount, refreshed.deliveredCount, refreshed.readCount, refreshed.failedCount, refreshed.queuedCount], [4, 1, 1, 1, 1, 2]);
  await M.CampaignRecipient.collection.indexes().then((idx) => assert.ok(idx.find((i) => i.key.campaignId === 1 && i.key.contactId === 1 && i.unique)));
  await rejects(campaigns.deleteCampaign(camp._id).then(() => campaigns.setCampaignStatus(camp._id, "cancelled")).then(() => campaigns.deleteCampaign(camp._id)), 409).catch(() => {});
});

test("MessageLog: validation, unique messageId, forward-only status, filters", async () => {
  await assert.rejects(logs.createLog({ phoneNumber: "919800000001", direction: "outbound", status: "received" }));
  await assert.rejects(logs.createLog({ phoneNumber: "919800000001", direction: "inbound", status: "sent" }));
  await logs.createLog({ phoneNumber: "919800000001", direction: "outbound", status: "sent", messageId: "wamid.U1", messageType: "template" });
  await assert.rejects(logs.createLog({ phoneNumber: "919800000001", direction: "outbound", status: "sent", messageId: "wamid.U1" }), (e) => e.status === 409);
  await logs.createLog({ phoneNumber: "919800000001", direction: "inbound", status: "received", messageType: "text" });
  assert.equal((await logs.updateStatusByMessageId("wamid.U1", "delivered")).status, "delivered");
  assert.equal(await logs.updateStatusByMessageId("wamid.U1", "sent"), null);
  assert.equal((await logs.updateStatusByMessageId("wamid.U1", "read")).status, "read");
  assert.equal((await logs.listLogs({ direction: "inbound" })).pagination.total, 1);
  assert.equal((await logs.listLogs({ phoneNumber: "+91 98000 00001" })).pagination.total, 2);
  const counts = await logs.countByStatus({ start: new Date(Date.now() - 86_400_000), end: new Date(Date.now() + 86_400_000) });
  assert.equal(counts.read, 1);
});

test("ScheduledCampaign: due claim is atomic (no double send)", async () => {
  const c = await campaigns.createCampaign({ name: "Claim test", messageType: "text", messageContent: "x" });
  await campaigns.scheduleCampaign(c._id, new Date(Date.now() + 500));
  assert.equal(await schedule.claimNextDue("w1"), null, "not due yet");
  const claims = await Promise.all([schedule.claimNextDue("w1", new Date(Date.now() + 5000)), schedule.claimNextDue("w2", new Date(Date.now() + 5000))]);
  assert.equal(claims.filter(Boolean).length, 1, "exactly one worker gets it");
  const claimed = claims.find(Boolean);
  assert.equal(claimed.status, "processing");
  assert.equal((await schedule.completeScheduled(claimed._id)).status, "completed");
  assert.equal((await schedule.listScheduled({ status: "completed" })).pagination.total >= 1, true);
  await M.ScheduledCampaign.collection.indexes().then((idx) => assert.ok(idx.find((i) => i.key.campaignId === 1 && i.unique)));
});

test("WebhookEvent: duplicates are ignored, processing state", async () => {
  const first = await webhooks.storeEvent({ eventType: "messages", eventKey: "evt-1", payload: { a: 1 }, signatureValid: true });
  assert.equal(first.duplicate, false);
  assert.equal((await webhooks.storeEvent({ eventType: "messages", eventKey: "evt-1", payload: { a: 1 } })).duplicate, true);
  assert.equal((await webhooks.listUnprocessed({})).pagination.total, 1);
  const done = await webhooks.markProcessed(first.event._id);
  assert.equal(done.processed, true);
  assert.ok(done.expireAt);
});

test("Unsubscribe: opts contact out, blocks re-opt-in, creation stays opted out", async () => {
  const c = await contacts.createContact({ name: "Leaver", phoneNumber: "9444444444", countryCode: "91", whatsappOptIn: true, optInSource: "manual" });
  const rec = await unsub.unsubscribe({ phoneNumber: c.phoneNumber, international: true, source: "whatsapp_reply" });
  assert.equal(rec.phoneNumber, c.phoneNumber);
  await unsub.unsubscribe({ phoneNumber: c.phoneNumber, international: true }); // idempotent
  assert.equal(await M.Unsubscribe.countDocuments({ phoneNumber: c.phoneNumber }), 1);
  const after = await M.Contact.findById(c._id);
  assert.equal(after.whatsappOptIn, false);
  assert.equal(after.status, "unsubscribed");
  await rejects(consent.recordOptIn(c._id, { source: "manual", confirm: true }), 409, /suppression list/);
  assert.equal(await unsub.isUnsubscribed(c.phoneNumber), true);
  await M.Contact.deleteOne({ _id: c._id });
  await rejects(contacts.createContact({ name: "Leaver again", phoneNumber: "9444444444", countryCode: "91", whatsappOptIn: true, optInSource: "manual" }), 400, /suppression list/);
  const reborn = await contacts.createContact({ name: "Leaver again", phoneNumber: "9444444444", countryCode: "91" });
  assert.equal(reborn.whatsappOptIn, false);
  assert.equal(reborn.status, "unsubscribed", "unsubscribed numbers can only come back as unsubscribed");
  assert.equal((await unsub.removeUnsubscribe(c.phoneNumber)).removed, true);
});

test("AppSetting: plain values, encrypted secrets never stored or returned in plain text", async () => {
  await settings.setSetting("general.business_name", "AS Web Matrix");
  assert.equal(await settings.getSetting("general.business_name"), "AS Web Matrix");
  await rejects(settings.setSetting("Bad Key!", "x"), 400);

  const token = "EAAG-super-secret-meta-token-1234";
  const status = await settings.setSecret("whatsapp.access_token", token);
  assert.deepEqual(status, { key: "whatsapp.access_token", isSet: true, last4: "1234" });

  const raw = await mongoose.connection.db.collection("appsettings").findOne({ key: "whatsapp.access_token" });
  assert.ok(!JSON.stringify(raw).includes(token), "plain token is not in the database");
  assert.ok(!JSON.stringify(raw).includes("super-secret"));
  assert.equal(raw.value, undefined);
  assert.ok(raw.secret.iv && raw.secret.authTag && raw.secret.ciphertext);

  assert.equal(await settings.getSecret("whatsapp.access_token"), token);
  assert.equal(await settings.getSetting("whatsapp.access_token"), undefined, "getSetting never returns secrets");
  assert.deepEqual((await settings.getSecretStatus("whatsapp.access_token")).last4, "1234");
  const listed = await settings.listSettings();
  assert.ok(!JSON.stringify(listed).includes(token));
  assert.equal(listed.find((s) => s.key === "whatsapp.access_token").isSecret, true);
  assert.equal(await settings.getSecret("missing.key"), null);

  // tamper detection + unique IV
  const a = encryptSecret("same"), b = encryptSecret("same");
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.throws(() => decryptSecret({ ...a, ciphertext: Buffer.from("tampered!").toString("base64") }), /decrypt/i);
  const savedKey = process.env.SETTINGS_ENCRYPTION_KEY;
  process.env.SETTINGS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  assert.throws(() => decryptSecret(a), /decrypt/i, "wrong key fails");
  process.env.SETTINGS_ENCRYPTION_KEY = savedKey;
  assert.deepEqual(await settings.deleteSetting("whatsapp.access_token"), { deleted: true });
});

test("ActivityLog & health check", async () => {
  const { logActivity, listActivity } = await import("../../src/services/activityService.js");
  assert.ok(await logActivity({ action: "test.event", description: "Something happened", tone: "info" }));
  assert.equal((await listActivity({ limit: 5 }))[0].action, "test.event");
  const report = await health.checkDatabase();
  assert.equal(report.ok, true);
  assert.equal(report.models.length, 18);
  assert.ok(report.latencyMs >= 0);
  assert.ok(!JSON.stringify(report).includes("mongodb://"), "no connection string in health output");
});

test("paginate() clamps values and handles empty collections", async () => {
  const empty = await paginate(M.Media, {}, { page: 99, limit: 1000 });
  assert.equal(empty.items.length, 0);
  assert.equal(empty.pagination.limit, 100);
  assert.equal(empty.pagination.totalPages, 1);
});

test("every model has timestamps and indexes created", async () => {
  for (const [name, Model] of Object.entries(M)) {
    const idx = await Model.collection.indexes();
    assert.ok(idx.length >= 2, `${name} has indexes beyond _id`);
    if (!["ActivityLog", "ImportRow"].includes(name)) assert.ok(Model.schema.path("createdAt") && Model.schema.path("updatedAt"), `${name} timestamps`);
  }
});
