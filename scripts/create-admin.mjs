/**
 * One-time admin setup. There is NO public registration page or API; the only way to create the
 * owner account is to run this script on the server with the credentials in environment variables.
 *
 *   npm run admin:create                 create the owner (refuses if an admin already exists)
 *   npm run admin:reset-password         recovery: set a new password for the existing admin
 *
 * Reads ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD from .env.local.
 */
import { connectDB, disconnectDB } from "../src/lib/db/connect.js";
import { hashPassword, passwordProblems } from "../src/lib/auth/password.js";
import { Admin, Session } from "../src/models/index.js";

const reset = process.argv.includes("--reset-password");
const fail = (message) => {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
};

const name = (process.env.ADMIN_NAME || "").trim();
const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || "";

if (!email || !password || (!reset && !name)) fail("Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD in .env.local first.");
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) fail("ADMIN_EMAIL is not a valid email address.");
const problems = passwordProblems(password, { email, name });
if (problems.length) fail(`ADMIN_PASSWORD is too weak: ${problems.join(". ")}.`);
if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32) fail("AUTH_SECRET must be set (32+ characters) before creating the admin.");

try {
  await connectDB();
  const existing = await Admin.findOne().select("+passwordHash");

  if (reset) {
    if (!existing || existing.email !== email) fail("No admin with that email exists.");
    existing.passwordHash = await hashPassword(password);
    existing.passwordChangedAt = new Date();
    existing.isActive = true;
    await existing.save();
    await Session.deleteMany({ adminId: existing._id }); // sign out everywhere
    console.log(`\n✔ Password reset for ${email}. All sessions were signed out.`);
  } else {
    if (existing) fail("An admin account already exists. Setup can only run once. Use `npm run admin:reset-password` to recover access.");
    await Admin.create({ name, email, passwordHash: await hashPassword(password), role: "owner" });
    console.log(`\n✔ Owner account created for ${email}.`);
  }
  console.log("  Now remove ADMIN_PASSWORD from .env.local so it is not kept on disk.\n");
} catch (error) {
  fail(`Setup failed: ${error.message}`);
} finally {
  await disconnectDB();
}
