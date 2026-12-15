import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const script = await readFile(
  new URL("../../scripts/production-hosting-smoke.mjs", import.meta.url),
  "utf8",
);

test("smoke check validates public and private shells", () => {
  for (const path of ["/", "/blog/", "/portal/", "/crm/"]) {
    assert.equal(
      script.includes(`expectHtml("${path}"`),
      true,
      `missing Hosting smoke check for ${path}`,
    );
  }
});

test("smoke check no depende de Firebase Hosting", () => {
  assert.doesNotMatch(script, /firebase/i);
  assert.doesNotMatch(script, /\/api\/healthz/);
});
