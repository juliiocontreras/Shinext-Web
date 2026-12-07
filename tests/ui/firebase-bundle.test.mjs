import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sourceFiles = [
  "../../src/app.ts",
  "../../src/content-loader.ts",
  "../../src/lib/firebase-client.ts",
  "../../src/crm/crm.ts",
  "../../src/crm/modules/content.ts",
  "../../src/crm/modules/purchasing.ts",
  "../../src/portal/portal.ts",
  "../../src/service-request.ts",
  "../../src/worker-application.ts",
];
const [app, contentLoader, firebaseClient, ...otherFirebaseSources] = await Promise.all(
  sourceFiles.map((path) => readFile(new URL(path, import.meta.url), "utf8")),
);
const viteConfig = await readFile(new URL("../../vite.config.ts", import.meta.url), "utf8");

test("la portada y el blog no importan Firestore de forma estática", () => {
  for (const [name, source] of [
    ["portada", app],
    ["blog", contentLoader],
  ]) {
    assert.doesNotMatch(
      source,
      /^import\s+(?:\{[\s\S]*?\}|[\w*]+)\s+from\s+["']firebase\/firestore["']/m,
      `${name} debe cargar Firestore de forma diferida`,
    );
  }
});

test("los módulos Firebase se descargan solo después de validar la configuración", () => {
  const configAt = firebaseClient.indexOf("await loadFirebaseConfig()");
  const sdkAt = firebaseClient.indexOf('import("firebase/app")');
  assert.ok(configAt >= 0 && sdkAt > configAt);

  for (const service of ["app", "auth", "firestore", "functions", "storage"]) {
    const staticImport = new RegExp(
      `^import\\s+(?!type\\b)[\\s\\S]{0,500}?from\\s+["']firebase/${service}["']`,
      "m",
    );
    assert.doesNotMatch(firebaseClient, staticImport, `${service} debe cargarse de forma diferida`);
  }
});

test("la app usa Firestore Lite y no el SDK completo", () => {
  const allFirebaseSources = [app, contentLoader, firebaseClient, ...otherFirebaseSources].join("\n");
  assert.doesNotMatch(allFirebaseSources, /firebase\/firestore(?!\/lite)/);
});

test("Vite separa los SDK Firebase pesados en chunks por servicio", () => {
  assert.match(viteConfig, /firebase-firestore/);
  assert.match(viteConfig, /firebase-auth/);
});
