import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Catálogo cerrado de zonas aprobado por Julio 2026-12-03.
const ZONES = [
  "Centro",
  "Norte",
  "Sur",
  "Oriente",
  "Poniente",
  "Ramos Arizpe",
  "Arteaga",
];

function zonesFrom(source) {
  const match = source.match(/ZONES\s*=\s*\[([\s\S]*?)\]/);
  assert.ok(match, "ZONES array not found");
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

test("zones catalog is the approved 7 zones in every copy", async () => {
  const lib = await readFile(new URL("../../src/lib/zones.ts", import.meta.url), "utf8");
  assert.deepEqual(zonesFrom(lib), ZONES);
  for (const rel of [
    "../../cloudflare/shinext-dispatch.js",
    "../../cloudflare/shinext-provider.js",
  ]) {
    const worker = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.deepEqual(zonesFrom(worker), ZONES, `${rel} must carry the same catalog`);
  }
});

const FORMS = [
  ["../../trabaja/index.html", true],
  ["../../solicitar/index.html", true],
  ["../../proveedores/index.html", false],
];

for (const [rel, required] of FORMS) {
  test(`${rel} picks the zone from the closed catalog`, async () => {
    const html = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(html, /<select name="zone"/, "zone must be a select, not free text");
    assert.doesNotMatch(html, /<input[^>]*name="zone"/, "no free-text zone input may remain");
    for (const zone of ZONES) {
      assert.ok(html.includes(`<option>${zone}</option>`), `missing option ${zone}`);
    }
    if (required) {
      assert.match(html, /<select name="zone" required>/);
      assert.match(html, /<option value="" disabled selected>Elige tu zona<\/option>/);
    } else {
      assert.ok(html.includes(`<option value="">Todas las zonas</option>`));
    }
  });
}

test("dispatch validates the zone and filters providers by exact zone", async () => {
  const dispatch = await readFile(
    new URL("../../cloudflare/shinext-dispatch.js", import.meta.url),
    "utf8",
  );
  assert.match(dispatch, /Elige una zona válida\./);
  assert.match(dispatch, /if\(!isZone\(payload\.zone\)\)/);
  assert.match(dispatch, /normalize\(p\.zone\)===needle/);
  assert.doesNotMatch(
    dispatch,
    /normalize\(p\.zone\)\.includes\(needle\)/,
    "substring zone matching must be gone",
  );
});

test("provider worker rejects a zone outside the catalog", async () => {
  const provider = await readFile(
    new URL("../../cloudflare/shinext-provider.js", import.meta.url),
    "utf8",
  );
  assert.match(provider, /if\(zone&&!isZone\(zone\)\)/);
  assert.match(provider, /Elige una zona válida\./);
});

test("providers search accepts the zone select for initial filters", async () => {
  const providers = await readFile(new URL("../../src/providers.ts", import.meta.url), "utf8");
  assert.match(providers, /zoneField instanceof HTMLSelectElement/);
});
