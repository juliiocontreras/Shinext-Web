import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const loader=await readFile(new URL("../../src/content-loader.ts",import.meta.url),"utf8");
const app=await readFile(new URL("../../src/app.ts",import.meta.url),"utf8");
const article=await readFile(new URL("../../blog/limpieza-profunda-vs-mantenimiento/index.html",import.meta.url),"utf8");

test("blog article keeps static indexable content and adds managed media progressively",()=>{
  assert.match(article,/<article class="section-shell article">/);
  assert.match(article,/content-loader\.ts/);
  assert.match(loader,/article\.article/);
  assert.match(loader,/article-video-preview/);
});

test("managed media uses provider allowlist and lazy iframe creation",()=>{
  assert.match(loader,/\["youtube", "tiktok"\]/);
  assert.match(loader,/iframe\.loading = "lazy"/);
  assert.match(loader,/replaceWith\(iframe\)/);
});

test("eligible YouTube media can emit VideoObject structured data",()=>{
  assert.match(loader,/"@type": "VideoObject"/);
  assert.match(loader,/thumbnailUrl/);
  assert.match(loader,/uploadDate/);
});

test("banner manager reads Cloudflare campaigns but preserves local fallback",()=>{
  assert.match(app,/window\.ShinextBanners/);
  assert.match(app,/shinext-dispatch\.juliiocontreras\.workers\.dev/);
  assert.match(app,/\/banners/);
  assert.doesNotMatch(app,/bannerCampaigns/);
  assert.match(app,/Keep the local campaign fallback/);
});

test("managed media reads Cloudflare dispatch, not Firestore",()=>{
  assert.match(loader,/shinext-dispatch\.juliiocontreras\.workers\.dev/);
  assert.match(loader,/\/media\?slug=/);
  assert.doesNotMatch(loader,/mediaEmbeds/);
  assert.doesNotMatch(loader,/firebase/);
});
