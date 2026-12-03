// Aprobar en Reclutamiento: el botón crea la cuenta con approveWorker
// y se cierra bien cuando Functions no está disponible (plan Spark).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const recruitment = await readFile(
  new URL("../../src/crm/modules/recruitment.ts", import.meta.url),
  "utf8",
);
const content = await readFile(
  new URL("../../src/crm/modules/content.ts", import.meta.url),
  "utf8",
);
const css = await readFile(
  new URL("../../public/crm/crm.css", import.meta.url),
  "utf8",
);

test("la aprobación se comparte por sparkSafeCallable y falla cerrada en Spark", () => {
  assert.match(content, /export function sparkSafeCallable/);
  assert.match(recruitment, /import \{ sparkSafeCallable \} from "\.\/content"/);
  assert.match(recruitment, /sparkSafeCallable\("approveWorker"\)/);
  assert.match(recruitment, /firebaseCapabilities\.functions/);
});

test("cada solicitud abierta trae su botón Aprobar y las cerradas no", () => {
  assert.match(recruitment, /CLOSED_STATUSES = new Set\(\["approved", "rejected"\]\)/);
  assert.match(recruitment, /CLOSED_STATUSES\.has\(status\)/);
  assert.match(recruitment, /data-approve-application="\$\{id\}"/);
  assert.match(recruitment, />Aprobar<\/button>/);
});

test("el panel avisa el estado real y muestra el resultado de aprobar", () => {
  assert.match(recruitment, /id="recruitment-status"/);
  assert.match(recruitment, /Aprobación pendiente de activar/);
  assert.match(recruitment, /Aprobando…/);
  assert.match(recruitment, /¿Olvidaste tu contraseña\?/);
  assert.match(recruitment, /button\.remove\(\)/);
});

test("el botón de aprobar tiene estilo propio en el CRM", () => {
  assert.match(css, /\.crm-row-button\{[^}]*background:var\(--navy\)/);
  assert.match(css, /\.crm-row-actions\{display:flex/);
});
