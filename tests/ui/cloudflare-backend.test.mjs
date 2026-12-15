import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

// Contrato post-migración (fase 6, 2026-12-15): el backend completo vive
// en Cloudflare; ningún resto de Firebase debe volver al código.

const serviceWorker = await readFile(new URL("../../public/sw.js", import.meta.url), "utf8");
const appJs = await readFile(new URL("../../src/app.ts", import.meta.url), "utf8");
const contentLoader = await readFile(new URL("../../src/content-loader.ts", import.meta.url), "utf8");
const application = await readFile(new URL("../../src/worker-application.ts", import.meta.url), "utf8");
const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
const content = await readFile(new URL("../../src/crm/modules/content.ts", import.meta.url), "utf8");
const packageJson = JSON.parse(
  await readFile(new URL("../../package.json", import.meta.url), "utf8"),
);

test("package.json no depende de Firebase", () => {
  const deps = { ...packageJson.dependencies, ...packageJson.devDependencies };
  assert.equal(Object.keys(deps).some((name) => name.includes("firebase")), false);
});

test("ningún módulo de src importa Firebase ni lee VITE_FIREBASE_*", async () => {
  const srcRoot = new URL("../../src/", import.meta.url);
  const walk = async (dir) => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
      if (entry.isDirectory()) out.push(...(await walk(child)));
      else if (entry.name.endsWith(".ts")) out.push(child);
    }
    return out;
  };
  for (const file of await walk(srcRoot)) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /from "firebase\//, file.pathname);
    assert.doesNotMatch(text, /VITE_FIREBASE/, file.pathname);
    assert.doesNotMatch(text, /SHINEXT_FIREBASE/, file.pathname);
    assert.doesNotMatch(text, /sparkSafeCallable/, file.pathname);
  }
});

test("service worker nunca intercepta rutas privadas", () => {
  assert.match(serviceWorker, /PRIVATE_PREFIXES\s*=\s*\['\/crm\/', '\/portal\/', '\/__\/', '\/seguimiento\/'\]/);
  assert.match(serviceWorker, /PRIVATE_PREFIXES\.some/);
  assert.match(serviceWorker, /if \(!SHELL_PATHS\.has\(url\.pathname\)\) return/);
});

test("service worker cachea solo la shell pública del mismo origen", () => {
  assert.match(serviceWorker, /url\.origin !== self\.location\.origin/);
  assert.match(serviceWorker, /SHELL_PATHS = new Set\(SHELL\)/);
  assert.doesNotMatch(serviceWorker, /cache\.put\(event\.request, copy\).*portal/s);
});

test("contenido gestionado lee Cloudflare y conserva fallback local", () => {
  assert.match(appJs, /loadManagedBanners\(\)/);
  assert.match(contentLoader, /loadManagedArticleMedia\(\)\.catch/);
  assert.doesNotMatch(contentLoader, /from "firebase\/|getFirebase|collection\(db/);
});

test("worker application sends documents to Cloudflare dispatch", () => {
  assert.match(application, /shinext-dispatch/);
  assert.match(application, /\/applications/);
  assert.match(application, /identificación oficial/);
  assert.doesNotMatch(application, /from "firebase\/|getFirebase/);
});

test("portal operation runs on Cloudflare", () => {
  assert.match(portal, /shinext-provider/);
  assert.match(portal, /\/supply-requests/);
  assert.match(portal, /\/earnings/);
  assert.doesNotMatch(portal, /from "firebase\//);
});

test("CRM content runs on Cloudflare", () => {
  assert.match(content, /authFetch/);
  assert.match(content, /\/content\/banners/);
  assert.match(content, /\/content\/media/);
  assert.doesNotMatch(content, /collection\(db, "(bannerCampaigns|mediaEmbeds)"\)/);
  assert.doesNotMatch(content, /from "firebase\/|getFirebase|sparkSafeCallable/);
});
