import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const client = await readFile(new URL("../../src/lib/firebase-client.ts", import.meta.url), "utf8");
const application = await readFile(new URL("../../src/worker-application.ts", import.meta.url), "utf8");
const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
const content = await readFile(new URL("../../src/crm/modules/content.ts", import.meta.url), "utf8");

test("production defaults billing-backed Firebase capabilities off while emulators keep them on", () => {
  assert.match(client, /SHINEXT_FIREBASE_CAPABILITIES/);
  assert.match(client, /functions:\s*isLocal\s*\|\|/);
  assert.match(client, /storage:\s*isLocal\s*\|\|/);
});

test("worker application sends documents to Cloudflare dispatch (fase 3)", () => {
  assert.match(application, /shinext-dispatch/);
  assert.match(application, /\/applications/);
  assert.match(application, /identificación oficial/);
  assert.doesNotMatch(application, /firebase/i);
});

test("portal operation runs on Cloudflare; Spark bridge is gone (fase 4)", () => {
  assert.match(portal, /shinext-provider/);
  assert.match(portal, /\/supply-requests/);
  assert.match(portal, /\/earnings/);
  assert.doesNotMatch(portal, /sparkSafeCallable/);
  assert.doesNotMatch(portal, /firebaseCapabilities/);
  assert.doesNotMatch(portal, /from "firebase\//);
});

test("CRM content runs on Cloudflare; Spark bridge is gone (fase 3)", () => {
  assert.match(content, /authFetch/);
  assert.match(content, /\/content\/banners/);
  assert.match(content, /\/content\/media/);
  assert.doesNotMatch(content, /sparkSafeCallable/);
  assert.doesNotMatch(content, /collection\(db, "(bannerCampaigns|mediaEmbeds)"\)/);
  assert.doesNotMatch(content, /firebase/i);
});
