/**
 * Inserts clearly marked DEMO records so the dashboard charts can be previewed.
 * Every record has isDemo: true and a "[DEMO]" name; the dashboard shows a demo-data notice.
 *   npm run seed:demo          add demo data
 *   npm run seed:demo:remove   delete ONLY demo data
 */
import { connectDB, disconnectDB } from "../src/lib/db/connect.js";
import { ActivityLog, Campaign, Contact, ContactGroup, MessageLog } from "../src/models/index.js";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed demo data when NODE_ENV=production.");
  process.exit(1);
}

await connectDB();
const remove = process.argv.includes("--remove");
const DAY = 86_400_000;
const daysAgo = (n, hour = 10) => new Date(Date.now() - n * DAY + (hour - 12) * 3_600_000);

if (remove) {
  const results = await Promise.all([Contact, ContactGroup, Campaign, MessageLog, ActivityLog].map((M) => M.deleteMany({ isDemo: true })));
  console.log("Removed demo records:", results.map((r) => r.deletedCount).join(", "));
  await disconnectDB();
  process.exit(0);
}

if (await Contact.exists({ isDemo: true })) {
  console.log("Demo data already exists. Run `npm run seed:demo:remove` first.");
  await disconnectDB();
  process.exit(0);
}

const groups = await ContactGroup.insertMany(["[DEMO] Customers", "[DEMO] Newsletter", "[DEMO] VIP"].map((name) => ({ name, description: "Demo group", isDemo: true })));

// Fake numbers in a reserved-looking range, never real people.
const contacts = await Contact.insertMany(
  Array.from({ length: 60 }, (_, i) => {
    const optIn = i % 4 !== 0;
    return {
      name: `[DEMO] Contact ${i + 1}`,
      countryCode: "91",
      phoneNumber: `9190000${String(10000 + i)}`,
      whatsappOptIn: optIn,
      optInAt: optIn ? daysAgo(40 - (i % 40)) : null,
      optInSource: optIn ? "import" : undefined,
      groups: [groups[i % 3]._id],
      status: "active",
      isDemo: true,
      createdAt: daysAgo(Math.floor((59 - i) * 0.7) + 1, 9 + (i % 8)),
    };
  }),
  { timestamps: false },
);
for (const g of groups) await ContactGroup.updateOne({ _id: g._id }, { $set: { contactCount: await Contact.countDocuments({ groups: g._id, isDemo: true }) } });

const specs = [
  { name: "[DEMO] Festive offer announcement", status: "completed", ago: 18, size: 45 },
  { name: "[DEMO] Appointment reminders", status: "completed", ago: 11, size: 38 },
  { name: "[DEMO] New product launch", status: "completed", ago: 5, size: 52 },
  { name: "[DEMO] Feedback request", status: "failed", ago: 2, size: 20 },
  { name: "[DEMO] Weekend sale", status: "scheduled", ago: 1, size: 0 },
  { name: "[DEMO] Draft: welcome series", status: "draft", ago: 0, size: 0 },
];

let seq = 0;
for (const spec of specs) {
  const logs = Array.from({ length: spec.size }, (_, i) => {
    const roll = (i * 7 + spec.ago) % 20;
    const status = spec.status === "failed" ? (roll < 12 ? "failed" : "sent") : roll < 1 ? "failed" : roll < 3 ? "sent" : roll < 10 ? "delivered" : "read";
    return { phoneNumber: contacts[i % contacts.length].phoneNumber, contactId: contacts[i % contacts.length]._id, direction: "outbound", messageType: "text", status, messageId: `wamid.DEMO.${Date.now()}.${seq++}`, timestamp: daysAgo(spec.ago, 9 + (i % 9)), isDemo: true };
  });
  const n = (s) => logs.filter((l) => l.status === s).length;
  const read = n("read");
  const delivered = n("delivered") + read;
  const sent = n("sent") + delivered;
  const campaign = await Campaign.create({
    name: spec.name,
    campaignType: "marketing",
    messageType: "text",
    messageContent: "Demo message content",
    targetGroups: [groups[0]._id],
    status: spec.status,
    totalRecipients: spec.size,
    sentCount: sent,
    deliveredCount: delivered,
    readCount: read,
    failedCount: n("failed"),
    scheduledAt: spec.status === "scheduled" ? new Date(Date.now() + 2 * DAY) : null,
    startedAt: spec.size ? daysAgo(spec.ago) : null,
    completedAt: spec.status === "completed" ? daysAgo(spec.ago, 11) : null,
    isDemo: true,
  });
  await Campaign.collection.updateOne({ _id: campaign._id }, { $set: { createdAt: daysAgo(spec.ago + 0.2) } }); // raw write: createdAt is immutable in Mongoose
  if (logs.length) await MessageLog.insertMany(logs.map((l) => ({ ...l, campaignId: campaign._id })), { timestamps: false });
}

await ActivityLog.insertMany(
  [
    ["campaign.completed", "[DEMO] Product launch finished sending", "primary", 5],
    ["contacts.imported", "[DEMO] 60 contacts imported", "info", 6],
    ["campaign.failed", "[DEMO] Feedback request had delivery failures", "danger", 2],
    ["group.created", "[DEMO] Group created", "info", 7],
    ["campaign.scheduled", "[DEMO] Weekend sale scheduled", "warning", 1],
  ].map(([action, description, tone, ago]) => ({ action, description, tone, isDemo: true, createdAt: daysAgo(ago) })),
  { timestamps: false },
);

console.log("Demo data added (60 contacts, 3 groups, 6 campaigns, message logs, activity).");
await disconnectDB();
