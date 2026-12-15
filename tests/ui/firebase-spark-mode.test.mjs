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

test("worker application accepts profile signup and defers documents when Storage is unavailable", () => {
  assert.match(application, /firebaseCapabilities/);
  assert.match(application, /firebaseCapabilities\.storage/);
  assert.match(application, /documentos quedará pendiente|verificación documental/i);
  assert.match(application, /input\[type="file"\]/);
});

test("portal callables fail closed when Functions are unavailable", () => {
  assert.match(portal, /firebaseCapabilities/);
  assert.match(portal, /firebaseCapabilities\.functions/);
  assert.match(portal, /modo gratuito|modo Spark/i);
});

test("CRM content runs on Cloudflare; Spark bridge remains only for recruitment", () => {
  assert.match(content, /authFetch/);
  assert.match(content, /\/content\/banners/);
  assert.match(content, /\/content\/media/);
  assert.doesNotMatch(content, /sparkSafeCallable\("save/);
  assert.doesNotMatch(content, /collection\(db, "(bannerCampaigns|mediaEmbeds)"\)/);
  // sparkSafeCallable sigue exportado para approveWorker hasta la fase 3.
  assert.match(content, /export function sparkSafeCallable/);
  assert.match(content, /modo gratuito|modo Spark/i);
});
