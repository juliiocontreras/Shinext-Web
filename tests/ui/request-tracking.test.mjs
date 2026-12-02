import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const requestHtml=await readFile(new URL("../../solicitar/index.html",import.meta.url),"utf8");
const requestJs=await readFile(new URL("../../src/service-request.ts",import.meta.url),"utf8");
const trackingHtml=await readFile(new URL("../../seguimiento/index.html",import.meta.url),"utf8");
const trackingJs=await readFile(new URL("../../src/request-tracking.ts",import.meta.url),"utf8");
const portalJs=await readFile(new URL("../../src/portal/portal.ts",import.meta.url),"utf8");

test("request confirmation exposes quote and secure tracking link",()=>{
  assert.match(requestHtml,/request-price/);
  assert.match(requestHtml,/request-tracking-link/);
  assert.match(requestJs,/trackingToken/);
  assert.match(requestJs,/clientPrice/);
});

test("tracking page queries by opaque token rather than phone or lead id",()=>{
  assert.match(trackingJs,/URLSearchParams/);
  assert.match(trackingJs,/token/);
  assert.doesNotMatch(trackingJs,/clientPhone/);
  assert.match(trackingHtml,/Estado de tu servicio/);
});

test("provider offers show defined earning from dispatcher",()=>{
  assert.match(portalJs,/worker_earning/);
  assert.match(portalJs,/client_price/);
});

test("operations can advance lead lifecycle used by customer tracking",async()=>{
  const operations=await readFile(new URL("../../src/crm/modules/operations.ts",import.meta.url),"utf8");
  assert.match(operations,/confirmed/);
  assert.match(operations,/in_progress/);
  assert.match(operations,/completed/);
  assert.match(operations,/\/status/);
});


test("service worker never caches private tracking URLs",async()=>{
  const sw=await readFile(new URL("../../public/sw.js",import.meta.url),"utf8");
  assert.match(sw,/PRIVATE_PREFIXES[^\n]*\/seguimiento\//);
  assert.doesNotMatch(sw,/SHELL[^\n]*\/seguimiento\//);
});
