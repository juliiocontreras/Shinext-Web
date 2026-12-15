import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Acceso propio en Cloudflare (migración fuera de Firebase, fase 1,
// 2026-12-15): logins del Portal y del CRM con correo/contraseña contra
// el Worker shinext-auth y recuperación por correo. El botón de Google
// se retiró por decisión de Julio (Google se suma después); no debe
// quedar botón muerto ni tarjeta de vinculación.

for (const [rel, forgotId] of [
  ["../../portal/login.html", "worker-forgot-button"],
  ["../../crm/login.html", "crm-forgot-button"],
]) {
  test(`${rel} offers email login and password recovery, no Google button`, async () => {
    const html = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(html, /google-button|Continúa con Google/);
    assert.match(html, new RegExp(`id="${forgotId}"`));
    assert.match(html, /¿Olvidaste tu contraseña\?/);
    assert.match(html, /type="email"/);
    assert.match(html, /type="password"/);
  });
}

test("auth client talks to shinext-auth with rotating refresh", async () => {
  const client = await readFile(
    new URL("../../src/lib/auth-client.ts", import.meta.url),
    "utf8",
  );
  assert.match(client, /shinext-auth\.juliiocontreras\.workers\.dev/);
  assert.match(client, /export async function login/);
  assert.match(client, /export async function logout/);
  assert.match(client, /export async function forgotPassword/);
  assert.match(client, /export async function resetPassword/);
  assert.match(client, /export async function currentAccount/);
  assert.match(client, /export async function authFetch/);
  assert.doesNotMatch(client, /from "firebase/);
});

test("portal login and guard use own session, no Google linking card", async () => {
  const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
  assert.match(portal, /await login\(email, password\)/);
  assert.match(portal, /await forgotPassword\(email\)/);
  assert.match(portal, /await currentAccount\(\)/);
  assert.doesNotMatch(portal, /signInWithGoogle|linkGoogleAccount|initGoogleLink/);
  const home = await readFile(new URL("../../portal/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(home, /google-link-button|google-link-status/);
});

test("crm login and guard use own session with staff role check", async () => {
  const crm = await readFile(new URL("../../src/crm/crm.ts", import.meta.url), "utf8");
  assert.match(crm, /await login\(email, password\)/);
  assert.match(crm, /await forgotPassword\(email\)/);
  assert.match(crm, /isStaffAccount\(account\)/);
  assert.doesNotMatch(crm, /signInWithGoogle|sendPasswordReset/);
  const operations = await readFile(
    new URL("../../src/crm/modules/operations.ts", import.meta.url),
    "utf8",
  );
  assert.match(operations, /authFetch/);
  assert.doesNotMatch(operations, /getIdToken/);
});

test("reset page sets password from email token", async () => {
  const html = await readFile(
    new URL("../../restablecer/index.html", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="reset-form"/);
  assert.match(html, /minlength="8"/);
  const reset = await readFile(
    new URL("../../src/auth/reset.ts", import.meta.url),
    "utf8",
  );
  assert.match(reset, /resetPassword\(token, password\)/);
});

test("workers verify own JWT and reject legacy Firebase sessions clearly", async () => {
  for (const rel of [
    "../../cloudflare/shinext-admin.js",
    "../../cloudflare/shinext-provider.js",
  ]) {
    const worker = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(worker, /shinext-auth/);
    assert.match(worker, /legacy_session/);
    assert.doesNotMatch(worker, /securetoken|jwks/i);
  }
  const auth = await readFile(
    new URL("../../cloudflare/shinext-auth.js", import.meta.url),
    "utf8",
  );
  assert.match(auth, /PBKDF2/);
  assert.match(auth, /\/auth\/bootstrap/);
  assert.match(auth, /Correo o contraseña incorrectos\./);
});

test("login styles keep recovery link centered", async () => {
  for (const rel of ["../../public/portal/portal.css", "../../public/crm/crm.css"]) {
    const css = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(css, /\.forgot-link\s*\{[^}]*margin:\s*16px auto 0/);
    assert.doesNotMatch(css, /\.google-button/);
  }
});
