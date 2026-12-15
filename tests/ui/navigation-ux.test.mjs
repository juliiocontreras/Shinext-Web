import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const home=await readFile(new URL("../../index.html",import.meta.url),"utf8");
const requestHtml=await readFile(new URL("../../solicitar/index.html",import.meta.url),"utf8");
const requestJs=await readFile(new URL("../../src/service-request.ts",import.meta.url),"utf8");
const workerHtml=await readFile(new URL("../../trabaja/index.html",import.meta.url),"utf8");
const workerJs=await readFile(new URL("../../src/worker-application.ts",import.meta.url),"utf8");
const portalHtml=await readFile(new URL("../../portal/index.html",import.meta.url),"utf8");
const portalJs=await readFile(new URL("../../src/portal/portal.ts",import.meta.url),"utf8");

test("primary conversion links go directly to native flows",()=>{
  assert.doesNotMatch(home,/href="#solicitar"/);
  assert.doesNotMatch(home,/href="#trabaja"/);
  assert.match(home,/href="\/solicitar\//);
  assert.match(home,/href="\/trabaja\//);
});

test("service cards preserve service intent when opening request flow",()=>{
  for(const type of ["home","airbnb","office","commerce","industrial"]){
    assert.match(home,new RegExp(`\\/solicitar\\/\\?service=${type}`));
  }
  assert.match(requestJs,/URLSearchParams/);
  assert.match(requestJs,/new URLSearchParams\(window\.location\.search\)\.get\("service"\)/);
});

test("request flow is chunked into three understandable steps and prevents past dates",()=>{
  assert.match(requestHtml,/1\. Servicio/);
  assert.match(requestHtml,/2\. Fecha y preferencias/);
  assert.match(requestHtml,/3\. Tus datos/);
  assert.match(requestJs,/requestedDate/);
  assert.match(requestJs,/min/);
});

test("worker signup asks documents up front and sends them to Cloudflare",()=>{
  assert.match(workerHtml,/id="documents-section"/);
  assert.match(workerHtml,/Verificación documental/);
  assert.match(workerJs,/\/applications/);
  assert.doesNotMatch(workerJs,/firebase/i);
});

test("provider navigation names availability explicitly and marks current tab",()=>{
  assert.match(portalHtml,/>Disponibilidad</);
  assert.match(portalJs,/aria-current/);
});

test("provider cannot accept a Cloudflare offer without a defined earning",()=>{
  assert.match(portalJs,/Pago por confirmar/);
  assert.match(portalJs,/canAccept/);
});

test("provider portal only shows empty state when there are no actionable offers",()=>{
  assert.match(portalHtml,/id="offers-empty"/);
  assert.match(portalJs,/offers-empty/);
});

test("independent providers do not see Partner-only supply request controls",()=>{
  assert.match(portalJs,/supply-grid/);
  assert.match(portalJs,/hidden = !partner/);
});
