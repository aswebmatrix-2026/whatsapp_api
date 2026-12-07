/** Creates / updates every index. Run after deploying schema changes (autoIndex is off in production). */
import { connectDB, disconnectDB } from "../src/lib/db/connect.js";
import { models } from "../src/models/index.js";

await connectDB();
for (const [name, Model] of Object.entries(models)) {
  await Model.syncIndexes();
  console.log(`✔ ${name}`);
}
await disconnectDB();
