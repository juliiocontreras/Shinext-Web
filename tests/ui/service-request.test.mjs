import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html=await readFile(new URL("../../solicitar/index.html",import.meta.url),"utf8");
const js=await readFile(new URL("../../src/service-request.ts",import.meta.url),"utf8");
const manifest=await readFile(new URL("../../public/manifest.webmanifest",import.meta.url),"utf8");

test("public request flow is mobile-first and captures matching fields",()=>{
  for(const field of ["serviceType","cleaningLevel","zone","requestedDate","timeWindow","spaceSize","frequency","suppliesSource","clientName","clientPhone"]){
    assert.match(html,new RegExp(`name=["']${field}["']`));
  }
  assert.match(html,/viewport-fit=cover/);
});

test("public request sends the lead only to the Cloudflare dispatcher (solo Cloudflare)",()=>{
  assert.match(js,/shinext-dispatch\.juliiocontreras\.workers\.dev/);
  assert.match(js,/fetch\(/);
  assert.match(js,/\/leads/);
  assert.doesNotMatch(js,/signInAnonymously/);
  assert.doesNotMatch(js,/mirrorLeadToFirestore/);
  assert.doesNotMatch(js,/from "firebase\//);
});


test("PWA exposes direct request shortcut",()=>{
  assert.match(manifest,/"url":"\/solicitar\/"/);
});
