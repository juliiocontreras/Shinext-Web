import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Auditoría visual completa 2026-11-30 (390 y 1440 px, página por página).
// Defectos encontrados y su contrato:

const firebaseClient = await readFile(new URL("../../src/lib/firebase-client.ts", import.meta.url), "utf8");
const portalTs = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
const portalCss = await readFile(new URL("../../public/portal/portal.css", import.meta.url), "utf8");
const crmCss = await readFile(new URL("../../public/crm/crm.css", import.meta.url), "utf8");
const solicitarCss = await readFile(new URL("../../public/solicitar/solicitar.css", import.meta.url), "utf8");
const seguimientoCss = await readFile(new URL("../../public/seguimiento/seguimiento.css", import.meta.url), "utf8");
const trabajaCss = await readFile(new URL("../../public/trabaja/trabaja.css", import.meta.url), "utf8");

// /portal/ y /crm/ mostraban el texto crudo "JSON.parse: unexpected character…"
// a pantalla completa: en Pages, /__/firebase/init.json NO existe y el
// fallback sirve index.html con 200, así que response.json() reventaba.
test("la config de Firebase inválida se traduce a error humano, nunca JSON crudo", () => {
  assert.match(firebaseClient, /catch \{\s*\n?\s*throw new FirebaseUnavailableError/);
  assert.match(firebaseClient, /apiKey" in parsed/);
  assert.doesNotMatch(firebaseClient, /return \(await response\.json\(\)\) as FirebaseConfig/);
  // Fase 4: el portal ya no inicializa Firebase; el error humano viene
  // del cliente propio (auth-client) y nunca llega JSON crudo.
  assert.doesNotMatch(portalTs, /from "firebase\//);
  assert.doesNotMatch(portalTs, /getFirebase/);
});

// Los divs de carga a pantalla completa no tenían padding: el mensaje
// tocaba el borde izquierdo.
test("los estados de carga del Portal y el CRM tienen padding y centrado", () => {
  assert.match(portalCss, /\.portal-loading \{[^}]*padding: 24px;[^}]*text-align: center;/s);
  assert.match(crmCss, /\.crm-loading\{[^}]*padding:24px;text-align:center/);
});

// iOS Safari hace zoom al enfocar inputs con menos de 16 px. Medido en vivo:
// /solicitar/ 14 inputs a 13 px (heredaban del label), /seguimiento/ 6 a
// 13.33 px, /portal/login 2 a 14 px, /crm/login 2 a 13 px.
test("todos los inputs de formularios usan 16 px como mínimo", () => {
  assert.match(solicitarCss, /input,select,textarea\{[^}]*font-size:16px/);
  assert.match(seguimientoCss, /\.repeat-grid input,\.repeat-grid select\{[^}]*font-size:16px/);
  assert.match(seguimientoCss, /\.rating-form textarea\{[^}]*font-size:16px/);
  assert.match(portalCss, /\.login-form input \{[^}]*font-size: 16px;/s);
  // El formulario de insumos del portal (tras login) heredaba 13 px del label.
  assert.match(portalCss, /\.supply-form input,\s*\.supply-form textarea \{[^}]*font-size: 16px;/s);
  assert.match(crmCss, /\.crm-login-card input\{[^}]*font-size:16px/);
  assert.match(crmCss, /\.crm-form input,\.crm-form textarea,\.crm-form select\{[^}]*font-size:16px/);
});

// Los labels son display:grid: el texto, el "*" y el <small>(opcional)</small>
// caían cada uno en su propia fila y el "*" quedaba solo en una línea.
// La línea del label va envuelta en un <span> para que quede junta.
test("el * y el (opcional) van en la misma línea que el texto del label", async () => {
  const pages = [
    ["../../trabaja/index.html", ["Identificación oficial con fotografía", "Comprobante de domicilio", "Último comprobante de estudios"]],
    ["../../solicitar/index.html", ["Indicaciones", "Correo"]],
    ["../../seguimiento/index.html", ["Comentario"]],
  ];
  for (const [page, labels] of pages) {
    const html = await readFile(new URL(page, import.meta.url), "utf8");
    for (const label of labels) {
      assert.ok(html.includes(`<label><span>${label}`), `${page}: "${label}" sin envolver`);
    }
    // Ningún label con texto directo seguido de <span>*</span> o <small>(opcional)</small>
    // (esos son los que el grid partía en dos filas).
    assert.doesNotMatch(html, /<label>\s*[A-ZÁÉÍÓÚÑ][^<]*<(?:span|small)>/);
  }
});

// El "(opcional)" se pegaba a la última palabra: en /trabaja/ el texto largo
// hacía que quedara solo en la segunda línea aunque ya fuera inline.
test("el (opcional) no queda solo en su propia línea", () => {
  assert.match(trabajaCss, /#documents-section label small \{[^}]*white-space: nowrap;/s);
  // El nowrap NO debe tocar los <small> de las tarjetas de modalidad
  // (descripciones en bloque que deben envolver).
  assert.doesNotMatch(trabajaCss, /\.apply-card label small/);
  assert.match(solicitarCss, /label small\{[^}]*white-space:nowrap/);
  assert.match(seguimientoCss, /\.rating-form label small\{white-space:nowrap\}/);
});

// El toggle del menú del CRM medía 42 px (mínimo táctil 44 px).
test("el botón de menú del CRM mide 44 px", () => {
  assert.match(crmCss, /\.crm-menu-toggle\{[^}]*min-width:44px;height:44px/);
});
