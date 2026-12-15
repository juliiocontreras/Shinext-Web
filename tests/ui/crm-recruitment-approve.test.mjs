// Aprobar en Reclutamiento (fase 3 de la migración a Cloudflare): la
// lista, el expediente y Aprobar viven en el Worker shinext-admin; ya no
// hay puente Spark ni Cloud Function approveWorker.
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

test("reclutamiento lee y aprueba contra shinext-admin, sin Firebase", () => {
  assert.match(recruitment, /shinext-admin/);
  assert.match(recruitment, /authFetch/);
  assert.match(recruitment, /\/applications/);
  assert.match(recruitment, /\/approve/);
  assert.doesNotMatch(recruitment, /sparkSafeCallable|approveWorker/);
  assert.doesNotMatch(content, /sparkSafeCallable/);
});

test("cada solicitud abierta trae su botón Aprobar y las cerradas no", () => {
  assert.match(recruitment, /CLOSED_STATUSES = new Set\(\["approved", "rejected"\]\)/);
  assert.match(recruitment, /CLOSED_STATUSES\.has\(app\.status\)/);
  assert.match(recruitment, /data-approve-application="\$\{id\}"/);
  assert.match(recruitment, />Aprobar<\/button>/);
});

test("el panel muestra el resultado de aprobar y el expediente con documentos", () => {
  assert.match(recruitment, /id="recruitment-status"/);
  assert.match(recruitment, /Aprobación habilitada/);
  assert.doesNotMatch(recruitment, /Aprobación pendiente de activar/);
  assert.match(recruitment, /Aprobando…/);
  assert.match(recruitment, /¿Olvidaste tu contraseña\?/);
  assert.match(recruitment, /data-document-type/);
  assert.match(recruitment, /data-review-form/);
});

test("el botón de aprobar tiene estilo propio en el CRM", () => {
  assert.match(css, /\.crm-row-button\{[^}]*background:var\(--navy\)/);
  assert.match(css, /\.crm-row-actions\{display:flex/);
});
