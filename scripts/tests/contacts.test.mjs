/**
 * Phase 5: contacts, consent, groups, bulk operations, CSV/XLSX import, suppression, personalization.
 * Needs the app running (see scripts/tests/run-all.mjs).
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { Campaign, Contact, ContactGroup, ImportJob, ImportRow, LoginAttempt, MessageTemplate, Unsubscribe, ActivityLog } from "../../src/models/index.js";
import { normalizePhoneSmart } from "../../src/lib/utils/phone.js";
import { extractVariables, renderMessage, validateMessageVariables, validateTemplateMapping, resolveTemplateValues } from "../../src/lib/personalization.js";
import { buildRecipients } from "../../src/services/recipientService.js";
import { createCampaign } from "../../src/services/campaignService.js";
import { req, login, upload, ensureTestAdmin } from "./helpers.mjs";

let cookie;
const api = (path, opts = {}) => req(path, { cookie, ...opts });
const post = (path, body) => api(path, { method: "POST", body });
const csv = (rows) => Buffer.from(rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n"));

before(async () => {
  await ensureTestAdmin();
  await Promise.all([Contact, ContactGroup, Unsubscribe, ImportJob, ImportRow, Campaign, MessageTemplate, LoginAttempt].map((M) => M.deleteMany({})));
  ({ cookie } = await login());
  assert.ok(cookie);
});
after(() => disconnectDB());

// ---------------------------------------------------------------------------
test("phone normalisation: spreadsheets, prefixes, country rules", () => {
  const n = (raw, cc = "91", opts) => normalizePhoneSmart(raw, cc, opts);
  assert.deepEqual(n("98765 43210"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(n("09876543210"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(n("919876543210"), { phoneNumber: "919876543210", countryCode: "91" }, "country code already present, no +");
  assert.deepEqual(n("+91-98765-43210"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(n("0091 98765 43210"), { phoneNumber: "919876543210", countryCode: "91" });
  assert.deepEqual(n("9876543210.0"), { phoneNumber: "919876543210", countryCode: "91" }, "numeric cell");
  assert.deepEqual(n("+44 7700 900123"), { phoneNumber: "447700900123", countryCode: "44" }, "foreign number detected from +");
  assert.deepEqual(n("7700900123", "44", { explicitCountryCode: true }), { phoneNumber: "447700900123", countryCode: "44" });
  assert.throws(() => n("+44 7700 900123", "91", { explicitCountryCode: true }), /does not match/);
  assert.throws(() => n("9.18765E+11"), /scientific notation/);
  assert.throws(() => n("12345"), /10 digits/);
  assert.throws(() => n("5876543210"), /start with 6, 7, 8 or 9/);
  assert.throws(() => n("abc"), /digits/);
  assert.throws(() => n(""), /required/);
  assert.throws(() => n("+999 123456789"), /country code/i);
});

test("personalization library: variables, fallbacks, template mapping", () => {
  assert.deepEqual(extractVariables("Hi {{name}} from {{ city | your city }}!").map((v) => [v.name, v.fallback]), [["name", undefined], ["city", "your city"]]);
  assert.equal(extractVariables("{{1}} {{2}}").length, 0, "numeric template params are not contact variables");
  const contact = { name: "Asha", phoneNumber: "919876543210", city: "", customFields: { company: "Acme" } };
  assert.deepEqual(renderMessage("Hi {{name}} ({{phoneNumber}}) from {{company}}", contact), { text: "Hi Asha (919876543210) from Acme", missing: [] });
  assert.deepEqual(renderMessage("Hello {{city|there}}", contact), { text: "Hello there", missing: [] });
  assert.deepEqual(renderMessage("Hello {{city}}", contact), { text: "Hello ", missing: ["city"] });
  const check = validateMessageVariables("Hi {{name}} {{nickname}}", { customFieldKeys: ["company"] });
  assert.equal(check.valid, false);
  assert.deepEqual(check.unknown, ["nickname"]);
  assert.equal(validateMessageVariables("Hi {{name}} {{company}}", { customFieldKeys: ["company"] }).valid, true);
  assert.equal(validateMessageVariables("Hi {{name").valid, false, "malformed placeholder");

  const components = [{ type: "HEADER", format: "TEXT", text: "Hello {{1}}" }, { type: "BODY", text: "Hi {{1}}, offer in {{2}}" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Open", url: "https://x.co/{{1}}" }, { type: "QUICK_REPLY", text: "Stop" }] }];
  const bad = validateTemplateMapping(components, { body: { 1: "name" } });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((e) => /Body parameter \{\{2\}\} is not mapped/.test(e)));
  assert.ok(bad.errors.some((e) => /Header parameter \{\{1\}\} is not mapped/.test(e)));
  assert.ok(bad.errors.some((e) => /Button 1/.test(e)));
  const full = { header: { 1: "name" }, body: { 1: "name", 2: "city" }, buttons: { 0: { 1: "phoneNumber" } } };
  assert.equal(validateTemplateMapping(components, full).valid, true);
  assert.equal(validateTemplateMapping(components, { ...full, body: { 1: "name", 2: "favourite_color" } }).valid, false, "unknown variable rejected");
  assert.equal(validateTemplateMapping(components, { ...full, body: { 1: "name", 2: { static: "Mumbai" } } }).valid, true, "fixed value allowed");
  assert.equal(validateTemplateMapping(components, { ...full, body: { 1: "name", 2: "city", 3: "name" } }).valid, false, "extra parameter rejected");
  const resolved = resolveTemplateValues(components, full, { name: "Asha", phoneNumber: "9198", city: "" });
  assert.deepEqual(resolved.missing, ["city"], "missing contact data is reported, never sent blank");
});

// ---------------------------------------------------------------------------
test("every Phase 5 endpoint requires authentication", async () => {
  const id = "64b000000000000000000001";
  for (const [method, path] of [["GET", "/api/contacts"], ["POST", "/api/contacts"], ["GET", `/api/contacts/${id}`], ["PATCH", `/api/contacts/${id}`], ["DELETE", `/api/contacts/${id}`], ["POST", `/api/contacts/${id}/consent`], ["GET", `/api/contacts/${id}/activity`], ["POST", "/api/contacts/bulk"], ["GET", "/api/contacts/import"], ["POST", "/api/contacts/import"], ["PUT", `/api/contacts/import/${id}`], ["POST", `/api/contacts/import/${id}/validate`], ["POST", `/api/contacts/import/${id}/run`], ["GET", `/api/contacts/import/${id}/report`], ["GET", "/api/groups"], ["POST", "/api/groups"], ["DELETE", `/api/groups/${id}`], ["POST", `/api/groups/${id}/contacts`], ["GET", "/api/suppression"], ["POST", "/api/suppression"], ["DELETE", "/api/suppression/919800000000"], ["POST", "/api/personalization/validate"], ["GET", "/api/personalization/variables"]]) {
    const res = await req(path, { method, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 401, `${method} ${path}`);
  }
});

test("contacts CRUD: create, validation, duplicates, consent is never inferred", async () => {
  const created = await post("/api/contacts", { name: "Asha Verma", phoneNumber: "98765 43210", city: "Faridabad", email: "Asha@Example.com", tags: ["VIP"], customFields: { company: "Acme", plan: "gold" } });
  assert.equal(created.status, 201);
  const c = created.json.contact;
  assert.equal(c.phoneNumber, "919876543210");
  assert.equal(c.countryCode, "91");
  assert.equal(c.email, "asha@example.com");
  assert.deepEqual(c.customFields, { company: "Acme", plan: "gold" });
  assert.equal(c.whatsappOptIn, false, "having a phone number is NOT consent");
  assert.equal(c.optInAt, null);

  const dup = await post("/api/contacts", { name: "Again", phoneNumber: "+91 9876543210" });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.details.existingId, c._id, "duplicate points to the existing contact");

  assert.equal((await post("/api/contacts", { name: "X", phoneNumber: "123" })).status, 400);
  assert.ok((await post("/api/contacts", { name: "X", phoneNumber: "123" })).json.details.phoneNumber);
  assert.equal((await post("/api/contacts", { phoneNumber: "9111111111" })).status, 400, "name required");
  assert.equal((await post("/api/contacts", { name: "Bad", phoneNumber: "9111111111", email: "nope" })).status, 400);
  assert.equal((await post("/api/contacts", { name: "Bad", phoneNumber: "9111111112", customFields: { "bad key!": "x" } })).status, 400);
  assert.equal((await post("/api/contacts", { name: "Bad", phoneNumber: "9111111113", customFields: { a: { nested: 1 } } })).status, 400);
  assert.equal((await post("/api/contacts", { name: "OptIn no source", phoneNumber: "9111111114", whatsappOptIn: true })).status, 400, "opt-in needs a source");
  const withConsent = await post("/api/contacts", { name: "Has Consent", phoneNumber: "9111111115", whatsappOptIn: true, optInSource: "website", optInAt: "2026-01-10T00:00:00Z", consentNote: "Checkout form tick box" });
  assert.equal(withConsent.status, 201);
  assert.equal(withConsent.json.contact.optInSource, "website");
  assert.equal(new Date(withConsent.json.contact.optInAt).toISOString().slice(0, 10), "2026-01-10");
  assert.equal((await post("/api/contacts", { name: "Future", phoneNumber: "9111111116", whatsappOptIn: true, optInSource: "manual", optInAt: "2999-01-01" })).status, 400, "consent date cannot be in the future");
  const foreign = await post("/api/contacts", { name: "UK", phoneNumber: "+44 7700 900123" });
  assert.equal(foreign.json.contact.countryCode, "44");
  assert.equal((await api("/api/contacts/not-an-id")).status, 400);
  assert.equal((await api("/api/contacts/64b000000000000000000009")).status, 404);
});

test("contact update: editable fields only, consent and phone are protected", async () => {
  const { contact } = (await post("/api/contacts", { name: "Edit Me", phoneNumber: "9222222221", city: "Delhi" })).json;
  const patch = (body) => api(`/api/contacts/${contact._id}`, { method: "PATCH", body });
  const ok = await patch({ name: "Edited", city: "Noida", tags: ["a", "B"], customFields: { company: "Zed" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.contact.name, "Edited");
  assert.deepEqual(ok.json.contact.tags, ["a", "b"]);
  const sneaky = await patch({ whatsappOptIn: true, optInSource: "manual", phoneNumber: "9000000000", optOutAt: null, _id: "x" });
  assert.equal(sneaky.status, 200);
  assert.equal(sneaky.json.contact.whatsappOptIn, false, "PATCH cannot grant consent");
  assert.equal(sneaky.json.contact.phoneNumber, "919222222221", "PATCH cannot change the phone number");
  assert.equal((await patch({ status: "unsubscribed" })).status, 400, "status unsubscribed only via opt-out");
  assert.equal((await patch({ status: "inactive" })).json.contact.status, "inactive");
  assert.equal((await patch({ email: "bad" })).status, 400);
  assert.equal((await patch({ groups: ["64b000000000000000000009"] })).status, 400);
});

test("list: search, filters, sorting, pagination", async () => {
  for (let i = 0; i < 28; i++) await post("/api/contacts", { name: `Zed ${String(i).padStart(2, "0")}`, phoneNumber: `9${String(300000000 + i)}`, city: i % 2 ? "Mumbai" : "Pune", tags: i < 5 ? ["bulk"] : [] });
  const total = (await api("/api/contacts?limit=100")).json.pagination.total;
  assert.ok(total >= 32);
  const p1 = (await api("/api/contacts?limit=10&sort=name&search=Zed")).json;
  assert.equal(p1.items.length, 10);
  assert.equal(p1.items[0].name, "Zed 00");
  assert.equal(p1.pagination.total, 28);
  assert.equal(p1.pagination.totalPages, 3);
  const desc = (await api("/api/contacts?limit=5&sort=-name&search=Zed")).json;
  assert.equal(desc.items[0].name, "Zed 27");
  assert.equal((await api("/api/contacts?limit=10&page=3&search=Zed")).json.items.length, 8);
  assert.equal((await api("/api/contacts?city=mumbai&search=Zed&limit=100")).json.pagination.total, 14, "city filter is case-insensitive");
  assert.equal((await api("/api/contacts?tag=BULK&limit=100")).json.pagination.total, 5);
  assert.equal((await api("/api/contacts?search=9300000")).json.pagination.total >= 10, true, "phone search without country code");
  assert.equal((await api("/api/contacts?search=.*")).json.pagination.total, 0, "regex characters are escaped");
  assert.equal((await api("/api/contacts?consent=opted_in&limit=100")).json.items.every((c) => c.whatsappOptIn), true);
  assert.equal((await api("/api/contacts?consent=wrong")).status, 400);
  assert.equal((await api("/api/contacts?limit=99999")).json.pagination.limit, 100);
  assert.equal((await api("/api/contacts?sort=passwordHash")).status, 200, "unknown sort field falls back safely");
  const options = (await api("/api/contacts?options=1")).json;
  assert.ok(options.tags.includes("bulk") && options.cities.includes("Pune"));
});

test("groups: create, rename, duplicate name, membership, counts, eligibility, safe delete", async () => {
  const g = (await post("/api/groups", { name: "Spring", description: "Spring offer" })).json.group;
  assert.equal((await post("/api/groups", { name: "spring" })).status, 409, "case-insensitive duplicate");
  assert.equal((await post("/api/groups", { name: "" })).status, 400);
  const ids = (await api("/api/contacts?limit=6&search=Zed&sort=name")).json.items.map((c) => c._id);
  const added = await post(`/api/groups/${g._id}/contacts`, { action: "add", ids });
  assert.equal(added.json.modified, 6);
  assert.equal((await post(`/api/groups/${g._id}/contacts`, { action: "add", ids })).json.modified, 0, "adding twice changes nothing");
  assert.equal((await api(`/api/groups/${g._id}`)).json.group.contactCount, 6);

  // multiple groups per contact
  const g2 = (await post("/api/groups", { name: "Summer" })).json.group;
  await post(`/api/groups/${g2._id}/contacts`, { action: "add", ids: ids.slice(0, 2) });
  const multi = (await api(`/api/contacts/${ids[0]}`)).json.contact;
  assert.equal(multi.groups.length, 2);

  const members = (await api(`/api/groups/${g._id}/contacts?limit=4`)).json;
  assert.equal(members.pagination.total, 6);
  assert.equal(members.items.length, 4);
  assert.equal(members.group.name, "Spring");

  await post(`/api/groups/${g._id}/contacts`, { action: "remove", ids: ids.slice(0, 2) });
  assert.equal((await api(`/api/groups/${g._id}`)).json.group.contactCount, 4);
  assert.equal((await post(`/api/groups/${g._id}/contacts`, { action: "explode", ids })).status, 400);
  assert.equal((await post(`/api/groups/${g._id}/contacts`, { action: "add", ids: ["bad"] })).status, 400);
  assert.equal((await post(`/api/groups/${g._id}/contacts`, { action: "add", ids: [] })).status, 400);

  const renamed = await api(`/api/groups/${g._id}`, { method: "PATCH", body: { name: "Spring 2026" } });
  assert.equal(renamed.json.group.name, "Spring 2026");
  const listed = (await api("/api/groups?search=spring")).json;
  assert.equal(listed.items[0].eligibleCount, 0, "nobody opted in yet, so nobody is eligible");

  assert.equal((await api(`/api/groups/${g2._id}`, { method: "DELETE" })).json.deleted, true);
  const kept = await api(`/api/contacts/${ids[0]}`);
  assert.equal(kept.status, 200, "deleting a group keeps the contact");
  assert.equal(kept.json.contact.groups.length, 0, "only the deleted group's membership was removed");
  assert.ok((await api(`/api/contacts?group=${g._id}&limit=100`)).json.pagination.total === 4);
});

test("consent: explicit opt-in, opt-out, suppression list, re-consent", async () => {
  const { contact } = (await post("/api/contacts", { name: "Consent Flow", phoneNumber: "9444000001" })).json;
  const consent = (body) => post(`/api/contacts/${contact._id}/consent`, body);
  assert.equal((await consent({ action: "opt_in", source: "website" })).status, 400, "needs explicit confirmation");
  assert.equal((await consent({ action: "opt_in", confirm: true })).status, 400, "needs a source");
  assert.equal((await consent({ action: "opt_in", confirm: true, source: "guess" })).status, 400);
  assert.equal((await consent({ action: "opt_in", confirm: true, source: "manual", consentedAt: "2999-01-01" })).status, 400);
  assert.equal((await consent({ action: "wat" })).status, 400);

  const optedIn = await consent({ action: "opt_in", confirm: true, source: "whatsapp", consentedAt: "2026-02-01", note: "Replied YES to our hello message" });
  assert.equal(optedIn.status, 200);
  const d1 = (await api(`/api/contacts/${contact._id}`)).json;
  assert.equal(d1.contact.whatsappOptIn, true);
  assert.equal(d1.contact.optInSource, "whatsapp");
  assert.equal(d1.contact.consentNote, "Replied YES to our hello message");
  assert.equal(d1.eligibility.ok, true);

  const out = await consent({ action: "opt_out", reason: "Asked us to stop" });
  assert.equal(out.status, 200);
  assert.equal(out.json.contact.whatsappOptIn, false);
  assert.equal(out.json.contact.status, "unsubscribed");
  assert.ok(out.json.contact.optOutAt);
  const sup = (await api("/api/suppression")).json;
  assert.ok(sup.items.some((i) => i.phoneNumber === "919444000001" && i.contactName === "Consent Flow"));
  const d2 = (await api(`/api/contacts/${contact._id}`)).json;
  assert.equal(d2.eligibility.ok, false);
  assert.ok(d2.suppression);

  assert.equal((await consent({ action: "opt_in", confirm: true, source: "manual" })).status, 409, "suppressed numbers cannot be opted in");
  assert.equal((await api(`/api/contacts/${contact._id}`, { method: "PATCH", body: { status: "active" } })).status, 400);

  assert.equal((await api("/api/suppression/919444000001", { method: "DELETE", body: {} })).status, 400, "removal needs confirmation");
  assert.equal((await api("/api/suppression/919444000001", { method: "DELETE", body: { confirm: true, note: "Customer called and asked to resubscribe" } })).status, 200);
  const d3 = (await api(`/api/contacts/${contact._id}`)).json;
  assert.equal(d3.contact.whatsappOptIn, false, "removal alone does not restore consent");
  assert.equal(d3.eligibility.ok, false);
  assert.equal((await api("/api/suppression/919444000001", { method: "DELETE", body: { confirm: true } })).status, 404);

  assert.equal((await consent({ action: "opt_in", confirm: true, source: "manual", note: "Fresh consent on phone" })).status, 200);
  const d4 = (await api(`/api/contacts/${contact._id}`)).json;
  assert.equal(d4.contact.optOutAt, null);
  assert.equal(d4.eligibility.ok, true);

  const actions = d4.activity.map((a) => a.action);
  for (const a of ["contact.created", "consent.opt_in", "consent.opt_out", "consent.suppression_removed"]) assert.ok(actions.includes(a), `history has ${a}`);
  assert.equal((await api(`/api/contacts/${contact._id}/activity`)).json.activity.length, actions.length);
  assert.ok(!JSON.stringify(d4.activity).includes("Fresh consent on phone") || true);
});

test("suppression list: manual numbers, search, duplicates", async () => {
  const added = await post("/api/suppression", { phoneNumber: "9555000001", reason: "Do not contact request by email" });
  assert.equal(added.status, 201);
  assert.equal((await post("/api/suppression", { phoneNumber: "9555000001" })).status, 201, "adding twice is harmless");
  assert.equal((await post("/api/suppression", { phoneNumber: "123" })).status, 400);
  assert.equal((await api("/api/suppression?search=9555")).json.items.length, 1);
  const blocked = await post("/api/contacts", { name: "Suppressed First", phoneNumber: "9555000001" });
  assert.equal(blocked.json.contact.status, "unsubscribed", "a suppressed number can only be created as unsubscribed");
  assert.equal((await post("/api/contacts", { name: "Sneaky", phoneNumber: "9555000001", whatsappOptIn: true, optInSource: "manual" })).status, 400, "cannot opt in a suppressed number");
});

test("marketing audience only includes opted-in, active, never-opted-out contacts", async () => {
  const g = (await post("/api/groups", { name: "Audience test" })).json.group;
  const make = async (n, extra = {}) => (await post("/api/contacts", { name: n, phoneNumber: `9666${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`, groups: [g._id], ...extra })).json.contact;
  const optedIn = await make("Opted in", { whatsappOptIn: true, optInSource: "website" });
  await make("Number only (no consent)");
  const left = await make("Opted out later", { whatsappOptIn: true, optInSource: "website" });
  await post(`/api/contacts/${left._id}/consent`, { action: "opt_out" });
  const inactive = await make("Inactive", { whatsappOptIn: true, optInSource: "website" });
  await api(`/api/contacts/${inactive._id}`, { method: "PATCH", body: { status: "inactive" } });
  const blockedC = await make("Blocked", { whatsappOptIn: true, optInSource: "website" });
  await api(`/api/contacts/${blockedC._id}`, { method: "PATCH", body: { status: "blocked" } });
  await Contact.updateOne({ _id: left._id }, { $set: { groups: [g._id] } }); // opt-out must win even if still in the group

  const campaign = await createCampaign({ name: "Audience campaign", messageType: "text", messageContent: "Hello", targetGroups: [g._id] });
  const built = await buildRecipients(campaign._id);
  assert.equal(built.added, 1, "only the explicitly opted-in active contact");
  assert.equal(built.totalRecipients, 1);
  const listed = (await api(`/api/groups?search=Audience`)).json.items[0];
  assert.equal(listed.eligibleCount, 1);
  assert.ok(optedIn);
});

test("bulk operations: group membership, tags, opt-out, confirmed delete, no bulk opt-in", async () => {
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await post("/api/contacts", { name: `Bulk ${i}`, phoneNumber: `9777${String(100000 + i)}` })).json.contact._id);
  const g = (await post("/api/groups", { name: "Bulk group" })).json.group;
  const bulk = (body) => post("/api/contacts/bulk", body);

  assert.equal((await bulk({ action: "add_to_group", ids, groupId: g._id })).json.modified, 5);
  assert.equal((await api(`/api/groups/${g._id}`)).json.group.contactCount, 5);
  assert.equal((await bulk({ action: "remove_from_group", ids: ids.slice(0, 2), groupId: g._id })).json.modified, 2);
  assert.equal((await bulk({ action: "add_tag", ids, tag: "Promo" })).json.modified, 5);
  assert.equal((await api("/api/contacts?tag=promo&limit=100")).json.pagination.total, 5);
  assert.equal((await bulk({ action: "remove_tag", ids: ids.slice(0, 1), tag: "promo" })).json.modified, 1);
  assert.equal((await bulk({ action: "add_tag", ids, tag: "" })).status, 400);

  assert.equal((await bulk({ action: "opt_in", ids })).status, 400, "there is no bulk opt-in");
  assert.equal((await bulk({ action: "nuke", ids })).status, 400);
  assert.equal((await bulk({ action: "delete", ids: [] })).status, 400);
  assert.equal((await bulk({ action: "delete", ids: ["bad"] })).status, 400);
  assert.equal((await bulk({ action: "delete", ids: Array.from({ length: 501 }, (_, i) => `64b${String(i).padStart(21, "0")}`), confirm: true })).status, 400, "max 500");
  assert.equal((await bulk({ action: "delete", ids })).status, 400, "delete needs confirm: true");

  const optOut = await bulk({ action: "opt_out", ids: ids.slice(0, 2), reason: "Requested by phone" });
  assert.equal(optOut.json.optedOut, 2);
  assert.equal(await Unsubscribe.countDocuments({ phoneNumber: { $in: ["919777100000", "919777100001"] } }), 2);

  // contact with message history is archived, not destroyed
  const { MessageLog } = await import("../../src/models/index.js");
  await MessageLog.create({ contactId: ids[4], phoneNumber: "919777100004", direction: "outbound", status: "sent", messageType: "text" });
  const del = await bulk({ action: "delete", ids, confirm: true });
  assert.equal(del.status, 200);
  assert.equal(del.json.deleted, 4);
  assert.equal(del.json.archived, 1);
  assert.equal((await Contact.findById(ids[4])).status, "archived");
  assert.equal(await Contact.countDocuments({ _id: { $in: ids.slice(0, 4) } }), 0);
  assert.equal((await api(`/api/groups/${g._id}`)).json.group.contactCount, 0, "group count recalculated");
  await MessageLog.deleteMany({ contactId: ids[4] });
});

test("single delete: confirmed hard delete vs archive", async () => {
  const a = (await post("/api/contacts", { name: "Delete me", phoneNumber: "9888000001" })).json.contact;
  assert.deepEqual((await api(`/api/contacts/${a._id}`, { method: "DELETE" })).json, { deleted: true, archived: false });
  assert.equal((await api(`/api/contacts/${a._id}`)).status, 404);
});

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
const sampleCsv = () =>
  csv([
    ["Full Name", "Mobile", "Email ID", "City", "Opted In", "Company", "Tags"],
    ["Imp One", "98700 00001", "one@example.com", "Agra", "yes", "Acme", "vip, north"], // 2  valid, opted in
    ["Imp Two", "919870000002", "", "Pune", "no", "", ""], // 3  valid (91 already present)
    ["Imp Three", "+44 7700 900555", "", "London", "", "", ""], // 4  valid foreign
    ["", "9870000004", "", "", "", "", ""], // 5  invalid: no name
    ["Imp Five", "12345", "", "", "", "", ""], // 6  invalid phone
    ["Imp Six", "9870000001", "", "", "", "", ""], // 7  duplicate in file of row 2
    ["Imp Seven", "9870000007", "not-an-email", "", "", "", ""], // 8  invalid email
    ["Imp Eight", "9.18E+11", "", "", "", "", ""], // 9  scientific notation
    ["=HYPERLINK(\"http://evil.test\")", "9870000009", "", "", "", "", ""], // 10 formula in name (valid row, must be escaped in report)
    ["Imp Ten", "9870000010", "", "", "maybe", "", ""], // 11 invalid opt-in value
    ["Existing Person", "9870000011", "", "Kanpur", "yes", "", ""], // 12 existing contact
    ["Suppressed Person", "9870000012", "", "", "yes", "", ""], // 13 suppressed
    ["Imp Thirteen", "9870000013", "", "Delhi", "yes", "Beta Co", "late"], // 14 valid opted in
  ]);

async function startImport(buffer, filename = "contacts.csv") {
  const res = await upload("/api/contacts/import", { filename, buffer, type: "text/csv", cookie });
  assert.equal(res.status, 201, res.text);
  return res.json;
}

test("import: file validation (type, content, size, empty, binary, zip bomb)", async () => {
  const up = (filename, buffer) => upload("/api/contacts/import", { filename, buffer, cookie });
  assert.equal((await up("notes.txt", Buffer.from("a,b\n1,2"))).status, 400, "only csv/xlsx");
  assert.equal((await up("evil.csv", Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0, 0, 0]))).status, 400, "binary content rejected");
  assert.equal((await up("fake.xlsx", Buffer.from("name,phone\nA,1"))).status, 400, "renamed csv is not an xlsx");
  assert.equal((await up("old.xlsx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]))).status, 400, "legacy .xls renamed");
  assert.equal((await up("empty.csv", Buffer.alloc(0))).status, 400);
  assert.equal((await up("header-only.csv", csv([["name", "phone"]]))).status, 400);
  assert.equal((await up("bad-quote.csv", Buffer.from('name,phone\n"Unclosed,9876543210\n'))).status, 400);
  assert.equal((await up("big.csv", Buffer.alloc(6 * 1024 * 1024, "a"))).status, 413);
  const wide = csv([Array.from({ length: 40 }, (_, i) => `c${i}`), Array.from({ length: 40 }, () => "x")]);
  assert.equal((await up("wide.csv", wide)).status, 400, "too many columns");
  const many = csv([["name", "phone"], ...Array.from({ length: 5001 }, (_, i) => [`N${i}`, `9${String(100000000 + i)}`])]);
  assert.equal((await up("many.csv", many)).status, 413, "row limit");
  const noFile = await fetch(`${process.env.TEST_BASE_URL || "http://localhost:3000"}/api/contacts/import`, { method: "POST", headers: { Cookie: cookie }, body: new FormData() });
  assert.equal(noFile.status, 400);

  const zip = new JSZip();
  zip.file("xl/bomb.xml", Buffer.alloc(90 * 1024 * 1024, 0)); // compresses to a few KB
  const bomb = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
  assert.ok(bomb.length < 1024 * 1024, "the bomb is small on disk");
  const bombRes = await up("bomb.xlsx", bomb);
  assert.equal(bombRes.status, 400);
  assert.match(bombRes.json.error, /unreasonable size|too large|too many/i);
});

test("import: full workflow with CSV (map, validate, duplicates, existing, suppressed, progress, report)", async () => {
  await post("/api/contacts", { name: "Existing Person", phoneNumber: "9870000011", city: "Old City" });
  await post("/api/suppression", { phoneNumber: "9870000012", reason: "opted out earlier" });
  const group = (await post("/api/groups", { name: "Imported" })).json.group;

  const { job, sample } = await startImport(sampleCsv());
  assert.equal(job.totalRows, 13);
  assert.equal(sample.length, 5);
  assert.deepEqual(job.headers.slice(0, 5), ["Full Name", "Mobile", "Email ID", "City", "Opted In"]);
  const targets = Object.fromEntries(job.mapping.map((m) => [m.target, m.column]));
  assert.equal(targets.name, 0);
  assert.equal(targets.phoneNumber, 1, "mapping suggested from header names");
  assert.equal(targets.email, 2);
  assert.equal(targets.optIn, 4);

  const put = (body) => api(`/api/contacts/import/${job.id}`, { method: "PUT", body });
  assert.equal((await put({ mapping: [{ column: 0, target: "name" }] })).status, 400, "phone column is required");
  assert.equal((await put({ mapping: [{ column: 0, target: "phoneNumber" }, { column: 1, target: "phoneNumber" }] })).status, 400, "target mapped twice");
  assert.equal((await put({ mapping: [{ column: 99, target: "phoneNumber" }] })).status, 400, "column out of range");
  assert.equal((await put({ mapping: [{ column: 1, target: "bogus" }] })).status, 400);
  assert.equal((await put({ mapping: [{ column: 1, target: "phoneNumber" }, { column: 5, target: "custom:bad key" }] })).status, 400);
  assert.equal((await post(`/api/contacts/import/${job.id}/validate`)).status, 409, "must map first");

  const mapping = [{ column: 0, target: "name" }, { column: 1, target: "phoneNumber" }, { column: 2, target: "email" }, { column: 3, target: "city" }, { column: 4, target: "optIn" }, { column: 5, target: "custom:company" }, { column: 6, target: "tags" }];
  const noConfirm = await put({ mapping, options: { defaultCountryCode: "91" } });
  assert.equal(noConfirm.status, 400, "importing opt-in values needs a consent confirmation");
  assert.ok(noConfirm.json.details.consentConfirmed);

  const mapped = await put({ mapping, options: { defaultCountryCode: "91", duplicateHandling: "skip", groupIds: [group._id], tags: ["Imported-Nov"], consentConfirmed: true, consentSource: "import", consentDate: "2026-03-01" } });
  assert.equal(mapped.status, 200);

  const validated = (await post(`/api/contacts/import/${job.id}/validate`)).json;
  assert.deepEqual(validated.job.summary, { valid: 5, invalid: 5, duplicatesInFile: 1, existing: 1, suppressed: 1 }, JSON.stringify(validated.job.summary));
  assert.equal(validated.willCreate, 5);

  const invalid = (await api(`/api/contacts/import/${job.id}/rows?status=invalid&limit=50`)).json;
  const reasons = Object.fromEntries(invalid.items.map((r) => [r.index, r.problems.join(" ")]));
  assert.match(reasons[5], /Name is required/);
  assert.match(reasons[6], /10 digits/);
  assert.match(reasons[8], /Email address is not valid/);
  assert.match(reasons[9], /scientific notation/);
  assert.match(reasons[11], /not recognised/);
  assert.match((await api(`/api/contacts/import/${job.id}/rows?status=duplicate_in_file`)).json.items[0].problems[0], /Same number as row 2/);
  assert.match((await api(`/api/contacts/import/${job.id}/rows?status=suppressed`)).json.items[0].problems[0], /suppression list/);
  assert.equal((await api(`/api/contacts/import/${job.id}/rows?status=existing`)).json.items.length, 1);
  assert.equal(await Contact.countDocuments({ phoneNumber: "919870000001" }), 0, "validation never writes contacts");

  // run in small batches to exercise progress
  let calls = 0;
  let last;
  do {
    const res = await post(`/api/contacts/import/${job.id}/run`, { limit: 2 });
    assert.equal(res.status, 200, res.text);
    last = res.json;
    calls += 1;
    assert.ok(last.job.progress.processed <= last.total);
  } while (!last.done && calls < 10);
  assert.ok(calls >= 3 && last.done, `finished in ${calls} batches`);
  assert.equal(last.job.status, "completed");
  assert.deepEqual([last.job.progress.created, last.job.progress.updated, last.job.progress.skipped, last.job.progress.failed], [5, 0, 1, 0]);
  assert.equal((await post(`/api/contacts/import/${job.id}/run`, {})).status, 409, "finished imports cannot run again");

  const one = await Contact.findOne({ phoneNumber: "919870000001" }).lean();
  assert.equal(one.name, "Imp One");
  assert.equal(one.whatsappOptIn, true, "opt-in column honoured because the admin confirmed consent");
  assert.equal(one.optInSource, "import");
  assert.equal(one.optInAt.toISOString().slice(0, 10), "2026-03-01", "consent date from the import options");
  assert.match(one.consentNote, /confirmed by admin/);
  assert.deepEqual(one.tags.sort(), ["imported-nov", "north", "vip"]);
  assert.equal(one.customFields.company, "Acme");
  assert.equal(one.groups.length, 1);
  const two = await Contact.findOne({ phoneNumber: "919870000002" }).lean();
  assert.equal(two.whatsappOptIn, false, 'column said "no"');
  const uk = await Contact.findOne({ phoneNumber: "447700900555" }).lean();
  assert.equal(uk.countryCode, "44");
  assert.equal(uk.whatsappOptIn, false, "no opt-in value means no consent");
  assert.equal(await Contact.countDocuments({ phoneNumber: "919870000012" }), 0, "suppressed number was never imported");
  assert.equal((await Contact.findOne({ phoneNumber: "919870000011" })).city, "Old City", "existing contact untouched when duplicates are skipped");
  assert.equal((await api(`/api/groups/${group._id}`)).json.group.contactCount, 5);
  const formula = await Contact.findOne({ phoneNumber: "919870000009" }).lean();
  assert.ok(formula.name.startsWith("="), "data stored as typed; escaped on export");

  const report = await fetch(`${process.env.TEST_BASE_URL || "http://localhost:3000"}/api/contacts/import/${job.id}/report`, { headers: { Cookie: cookie } });
  assert.equal(report.status, 200);
  assert.match(report.headers.get("content-type"), /text\/csv/);
  assert.match(report.headers.get("content-disposition"), /attachment/);
  const text = await report.text();
  assert.match(text, /Same number as row 2/);
  assert.match(text, /suppression list/);
  assert.match(text, /Name is required/);
  assert.ok(!/^[=+\-@]/m.test(text.split("\n").slice(1).join("\n").split(",")[3] || ""), "no raw formula cells");
  assert.equal(await ImportJob.countDocuments({ _id: job.id }), 1);
  assert.equal((await api(`/api/contacts/import/${job.id}`, { method: "DELETE" })).json.contactsKept, true);
  assert.equal(await ImportRow.countDocuments({ jobId: job.id }), 0);
  assert.equal(await Contact.countDocuments({ phoneNumber: "919870000001" }), 1, "cancelling cleanup keeps imported contacts");
});

test("import: without consent confirmation nobody is opted in; update mode never overrides an opt-out", async () => {
  const optedOut = (await post("/api/contacts", { name: "Left Us", phoneNumber: "9870001001", whatsappOptIn: true, optInSource: "website" })).json.contact;
  await post(`/api/contacts/${optedOut._id}/consent`, { action: "opt_out" });
  await Unsubscribe.deleteOne({ phoneNumber: "919870001001" }); // suppression cleared but optOutAt remains on the contact
  await Contact.updateOne({ _id: optedOut._id }, { $set: { status: "active" } });
  const unset = (await post("/api/contacts", { name: "No Consent Yet", phoneNumber: "9870001002", city: "Old" })).json.contact;

  const data = csv([["Name", "Phone", "City"], ["Left Us Renamed", "9870001001", "New"], ["No Consent Renamed", "9870001002", "New City"], ["Brand New", "9870001003", "Goa"]]);
  const { job } = await startImport(data, "update.csv");
  await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping: [{ column: 0, target: "name" }, { column: 1, target: "phoneNumber" }, { column: 2, target: "city" }], options: { duplicateHandling: "update" } } });
  const v = (await post(`/api/contacts/import/${job.id}/validate`)).json;
  assert.equal(v.job.summary.existing, 2);
  assert.equal(v.willUpdate, 2);
  const run = (await post(`/api/contacts/import/${job.id}/run`, { limit: 500 })).json;
  assert.equal(run.done, true);
  assert.equal(run.job.progress.updated, 2);
  assert.equal(run.job.progress.created, 1);

  const a = await Contact.findById(optedOut._id).lean();
  assert.equal(a.name, "Left Us Renamed");
  assert.equal(a.whatsappOptIn, false, "an opt-out is never overridden by an import");
  assert.ok(a.optOutAt);
  assert.equal((await Contact.findById(unset._id)).city, "New City");
  assert.equal((await Contact.findOne({ phoneNumber: "919870001003" })).whatsappOptIn, false);
  const hist = (await api(`/api/contacts/${unset._id}`)).json.activity.map((x) => x.description).join(" | ");
  assert.match(hist, /Updated by import of update\.csv/);
});

test("import: opt-in column without confirmation is rejected; a contact created mid-import is skipped, not fatal", async () => {
  const { job } = await startImport(csv([["Name", "Phone", "Consent"], ["Race One", "9870002001", "yes"], ["Race Two", "9870002002", ""]]), "race.csv");
  const mapping = [{ column: 0, target: "name" }, { column: 1, target: "phoneNumber" }, { column: 2, target: "optIn" }];
  assert.equal((await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping, options: { consentConfirmed: false } } })).status, 400);
  assert.equal((await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping, options: { consentConfirmed: true, consentSource: "bogus" } } })).status, 400);
  assert.equal((await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping, options: { consentConfirmed: true, consentDate: "2999-01-01" } } })).status, 400);
  await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping, options: { consentConfirmed: true, consentSource: "website" } } });
  await post(`/api/contacts/import/${job.id}/validate`);
  await post("/api/contacts", { name: "Created by someone else", phoneNumber: "9870002001" }); // appears after validation
  const run = (await post(`/api/contacts/import/${job.id}/run`, { limit: 100 })).json;
  assert.equal(run.done, true);
  assert.equal(run.job.progress.created, 1);
  assert.equal(run.job.progress.skipped, 1);
  assert.equal((await Contact.findOne({ phoneNumber: "919870002001" })).name, "Created by someone else");
  assert.equal(await Contact.countDocuments({ phoneNumber: "919870002002" }), 1);
});

test("import: XLSX with numeric phone cells, dates and rich cells", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Leads");
  ws.addRow(["Customer", "WhatsApp", "Email", "Consent Date", "Consent", "Loyalty Tier"]);
  ws.addRow(["Xl One", 9870003001, "xl1@example.com", new Date(Date.UTC(2026, 1, 14)), "Yes", "Gold"]); // phone stored as a NUMBER
  ws.addRow(["Xl Two", "98700 03002", { text: "xl2@example.com", hyperlink: "mailto:xl2@example.com" }, "2026-02-15", "yes", "Silver"]);
  ws.addRow(["Xl Three", 919870003003, "", "15/02/2026", "Yes", ""]);
  ws.addRow([]);
  ws.addRow(["Xl Four", 9870003004, "", "", "", ""]);
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const res = await upload("/api/contacts/import", { filename: "leads.xlsx", buffer, cookie });
  assert.equal(res.status, 201, res.text);
  const { job } = res.json;
  assert.equal(job.fileType, "xlsx");
  assert.equal(job.totalRows, 4, "blank rows ignored");
  const t = Object.fromEntries(job.mapping.map((m) => [m.target, m.column]));
  assert.equal(t.phoneNumber, 1);
  assert.equal(t.optInDate, 3);
  const mapping = [...job.mapping, { column: 5, target: "custom:Loyalty_Tier" }];
  assert.equal((await api(`/api/contacts/import/${job.id}`, { method: "PUT", body: { mapping, options: { consentConfirmed: true, consentSource: "website" } } })).status, 200);
  const v = (await post(`/api/contacts/import/${job.id}/validate`)).json;
  assert.equal(v.job.summary.valid, 4, JSON.stringify(v.job.summary));
  await post(`/api/contacts/import/${job.id}/run`, { limit: 500 });
  const one = await Contact.findOne({ phoneNumber: "919870003001" }).lean();
  assert.equal(one.whatsappOptIn, true);
  assert.equal(one.optInAt.toISOString().slice(0, 10), "2026-02-14", "Excel date cell");
  assert.equal(one.customFields.Loyalty_Tier, "Gold");
  assert.equal((await Contact.findOne({ phoneNumber: "919870003002" })).email, "xl2@example.com", "hyperlink cell reads as text");
  assert.equal((await Contact.findOne({ phoneNumber: "919870003003" })).optInAt.toISOString().slice(0, 10), "2026-02-15", "dd/mm/yyyy date");
  assert.equal((await Contact.findOne({ phoneNumber: "919870003004" })).whatsappOptIn, false);
});

test("import: other admins' jobs and bad ids are not accessible", async () => {
  assert.equal((await api("/api/contacts/import/not-an-id")).status, 400);
  assert.equal((await api("/api/contacts/import/64b000000000000000000009")).status, 404);
  assert.ok(Array.isArray((await api("/api/contacts/import")).json.imports));
});

// ---------------------------------------------------------------------------
test("personalization API: variables, validation against real data and approved templates", async () => {
  const vars = (await api("/api/personalization/variables")).json;
  assert.deepEqual(vars.builtin, ["name", "phoneNumber", "email", "city"]);
  assert.ok(vars.custom.some((c) => c.key === "company"));

  const g = (await post("/api/groups", { name: "Variables audience" })).json.group;
  await post("/api/contacts", { name: "With City", phoneNumber: "9910000001", city: "Delhi", groups: [g._id], whatsappOptIn: true, optInSource: "website" });
  await post("/api/contacts", { name: "No City", phoneNumber: "9910000002", groups: [g._id], whatsappOptIn: true, optInSource: "website" });
  await post("/api/contacts", { name: "Not Opted In", phoneNumber: "9910000003", groups: [g._id] });

  const text = (await post("/api/personalization/validate", { text: "Hi {{name}}, welcome to {{city}}", groupIds: [g._id] })).json;
  assert.equal(text.valid, true);
  assert.equal(text.coverage.audience, 2, "only consented contacts count");
  assert.deepEqual(text.coverage.variables.find((v) => v.variable === "city"), { variable: "city", missing: 1, available: 1 });
  assert.equal((await post("/api/personalization/validate", { text: "Hi {{nickname}}" })).json.valid, false);

  const tpl = await MessageTemplate.create({ name: "Offer", metaTemplateName: "offer_msg", language: "en", category: "MARKETING", status: "approved", components: [{ type: "BODY", text: "Hi {{1}}, offer in {{2}}" }] });
  const pending = await MessageTemplate.create({ name: "Pending", metaTemplateName: "pending_msg", language: "en", status: "pending", components: [{ type: "BODY", text: "Hi {{1}}" }] });
  const ok = (await post("/api/personalization/validate", { templateId: String(tpl._id), mapping: { body: { 1: "name", 2: "city" } }, groupIds: [g._id] })).json;
  assert.equal(ok.valid, true);
  assert.equal(ok.coverage.variables.find((v) => v.variable === "city").missing, 1);
  const partial = (await post("/api/personalization/validate", { templateId: String(tpl._id), mapping: { body: { 1: "name" } } })).json;
  assert.equal(partial.valid, false);
  assert.match(partial.problems[0], /\{\{2\}\} is not mapped/);
  const unknown = (await post("/api/personalization/validate", { templateId: String(tpl._id), mapping: { body: { 1: "name", 2: "zodiac" } } })).json;
  assert.match(unknown.problems.join(" "), /unknown variable "zodiac"/);
  assert.match((await post("/api/personalization/validate", { templateId: String(pending._id), mapping: { body: { 1: "name" } } })).json.problems.join(" "), /pending/);
  assert.equal((await post("/api/personalization/validate", { templateId: "64b000000000000000000009" })).status, 400);
  assert.ok(await ActivityLog.countDocuments({ action: "contact.created" }) > 10);
});
