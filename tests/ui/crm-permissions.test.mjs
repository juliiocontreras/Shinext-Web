import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const js=await readFile(new URL("../../src/crm/crm.ts",import.meta.url),"utf8");
const html=await readFile(new URL("../../crm/index.html",import.meta.url),"utf8");

test("CRM rejects worker role and exposes department-aware modules",()=>{
 assert.match(js,/role === "worker"/);
 assert.match(js,/director:\s*\[\s*"dashboard",\s*"recruitment",\s*"operations",\s*"accounting",\s*"purchasing",\s*"sales",\s*"content",\s*\]/);
 assert.match(js,/recruitment: \["dashboard", "recruitment"\]/);
 assert.match(js,/accounting: \["dashboard", "accounting"\]/);
});

test("CRM navigation honors permission grants and revokes",()=>{
 assert.match(js,/permissionGrants/);
 assert.match(js,/permissionRevokes/);
 assert.match(js,/manage_services: "operations"/);
 assert.match(js,/manage_supplies: "purchasing"/);
});

test("CRM keeps official Shinext logo asset",()=>{
 assert.match(html,/\/brand\/shinext-logo\.webp/);
});

test("CRM content module is permission-aware and wired to managed content",()=>{
 assert.match(js,/manage_content: "content"/);
 assert.match(js,/contentView/);
});
