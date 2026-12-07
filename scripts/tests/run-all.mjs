/**
 * Runs every test suite against throw-away infrastructure:
 *   - a separate test database (MONGODB_TEST_URI, default mongodb://127.0.0.1:27017/aswm_test, DROPPED during tests)
 *   - fake Meta Graph API and fake Cloudinary servers (so your real accounts are never touched)
 *   - the production build of the app on port 3100 with random test-only secrets
 * Requires: MongoDB running, and `npm run build` done (it builds automatically when missing).
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { startGraphMock } from "./mocks/graph-mock.mjs";
import { startCloudinaryMock } from "./mocks/cloudinary-mock.mjs";

const PORT = 3100;
const testUri = process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/aswm_test";
if (!/test/i.test(testUri)) throw new Error("MONGODB_TEST_URI must contain 'test' in its database name (it is dropped during tests)");

const cloud = { apiKey: "123456789012345", apiSecret: "test_secret_value_abc123", cloudName: "testcloud" };
const meta = { token: "EAAGtestTokenValue1234567890abcdefXYZ", appSecret: "abcdef0123456789abcdef0123456789", phoneId: "109876543210", wabaId: "208765432109", appId: "308765432198" };

const env = {
  ...process.env,
  NODE_ENV: "production",
  MONGODB_URI: testUri, MONGODB_TEST_URI: testUri,
  AUTH_SECRET: randomBytes(48).toString("base64url"),
  SETTINGS_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  AUTH_COOKIE_SECURE: "false", APP_TIMEZONE: "Asia/Kolkata", DEFAULT_COUNTRY_CODE: "91",
  CLOUDINARY_CLOUD_NAME: cloud.cloudName, CLOUDINARY_API_KEY: cloud.apiKey, CLOUDINARY_API_SECRET: cloud.apiSecret, CLOUDINARY_UPLOAD_PREFIX: "http://127.0.0.1:4011",
  WHATSAPP_GRAPH_BASE_URL: "http://127.0.0.1:4010", WHATSAPP_RETRY_BASE_MS: "5", NEXT_PUBLIC_APP_URL: `http://localhost:${PORT}`,
  MOCK_WA_TOKEN: meta.token, MOCK_WA_APP_SECRET: meta.appSecret, MOCK_WA_PHONE_ID: meta.phoneId, MOCK_WA_WABA_ID: meta.wabaId, MOCK_WA_APP_ID: meta.appId,
  TEST_BASE_URL: `http://localhost:${PORT}`,
};
delete env.CLOUDINARY_URL;

if (!existsSync(".next/BUILD_ID")) {
  console.log("Building the app first...");
  if (spawnSync("npm", ["run", "build"], { stdio: "inherit", env: { ...env, NODE_ENV: "production" } }).status !== 0) process.exit(1);
}

const graph = await startGraphMock({ port: 4010, token: meta.token, appSecret: meta.appSecret, phoneId: meta.phoneId, wabaId: meta.wabaId, appId: meta.appId });
const cloudinary = await startCloudinaryMock({ port: 4011, ...cloud });
// detached: the server gets its own process group, so all of it can be stopped (npx alone leaves next-server running).
const app = spawn("npx", ["next", "start", "-p", String(PORT)], { env, stdio: "ignore", detached: true });

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://localhost:${PORT}/login`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("The app did not start");
}

const suites = process.argv.length > 2 ? process.argv.slice(2) : ["db", "auth", "dashboard", "contacts", "media", "whatsapp", "webhooks", "templates", "campaigns", "scheduling"];
let failed = 0;
try {
  await waitReady();
  for (const name of suites) {
    console.log(`\n=== ${name} ===`);
    // Tests run with NODE_ENV=test (the demo seed script refuses to run in production); only the app runs in production mode.
    // Must be async: the fake Meta/Cloudinary servers run inside this process and need a free event loop.
    const code = await new Promise((resolve) => spawn("node", ["--test", `scripts/tests/${name}.test.mjs`], { env: { ...env, NODE_ENV: "test" }, stdio: "inherit" }).on("exit", resolve));
    if (code !== 0) failed += 1;
  }
} finally {
  try { process.kill(-app.pid, "SIGTERM"); } catch { app.kill("SIGTERM"); }
  await graph.close();
  await cloudinary.close();
}
console.log(failed ? `\n${failed} suite(s) FAILED` : "\nAll suites passed");
process.exit(failed ? 1 : 0);
