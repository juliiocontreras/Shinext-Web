import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Acceso propio en Cloudflare (migración fuera de Firebase, fase 1,
// 2026-12-15): logins del Portal y del CRM con correo/contraseña contra
// el Worker shinext-auth y recuperación por correo. Acceso con Google
// (GIS, 2026-12-15): botón oficial de Google Identity Services que solo
// se muestra si el Worker reporta client ID (/auth/capabilities, sin
// secreto), ID token directo a /auth/google/idtoken con nonce de un
// solo uso; el OAuth code+PKCE queda como respaldo. Sin botón muerto
// ni botón personalizado duplicado.

for (const [rel, forgotId, googleId] of [
  ["../../portal/login.html", "worker-forgot-button", "worker-google-button"],
  ["../../crm/login.html", "crm-forgot-button", "crm-google-button"],
]) {
  test(`${rel} offers email login, recovery and hidden Google button`, async () => {
    const html = await readFile(new URL(rel, import.meta.url), "utf8");
    // Un solo contenedor para el botón oficial GIS; nada de botón
    // personalizado duplicado ni enlace muerto href="#".
    assert.equal(html.split(`id="${googleId}"`).length - 1, 1);
    assert.match(html, new RegExp(`<div id="${googleId}" class="google-signin"></div>`));
    assert.doesNotMatch(html, /class="google-button"/);
    assert.doesNotMatch(html, /Continúa con Google/);
    // Oculto hasta que /auth/capabilities confirme el client ID.
    assert.match(html, /class="login-google" hidden/);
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
  assert.match(client, /export async function googleAvailable/);
  assert.match(client, /export async function googleConfig/);
  assert.match(client, /export function googleStartUrl/);
  assert.match(client, /export async function completeGoogleLogin/);
  assert.match(client, /\/auth\/google\/exchange/);
  // GIS: script oficial, nonce del Worker, ID token directo, botón
  // oficial en español y re-render con nonce fresco tras fallar.
  assert.match(client, /export async function mountGoogleSignIn/);
  assert.match(client, /export async function loginWithGoogleIdToken/);
  assert.match(client, /https:\/\/accounts\.google\.com\/gsi\/client/);
  assert.match(client, /\/auth\/google\/nonce\?return=/);
  assert.match(client, /\/auth\/google\/idtoken/);
  assert.match(client, /renderButton/);
  assert.match(client, /theme: "outline"/);
  assert.match(client, /text: "continue_with"/);
  assert.match(client, /locale: "es"/);
  assert.match(client, /ux_mode: "popup"/);
  assert.match(client, /auto_select: false/);
  assert.doesNotMatch(client, /from "firebase/);
});

test("portal login and guard use own session and Google return", async () => {
  const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
  assert.match(portal, /await login\(email, password\)/);
  assert.match(portal, /await forgotPassword\(email\)/);
  assert.match(portal, /await currentAccount\(\)/);
  assert.match(portal, /completeGoogleLogin\(\)/);
  assert.match(portal, /googleConfig\(\)/);
  assert.match(portal, /mountGoogleSignIn\(googleButton, "\/portal\/"/);
  assert.doesNotMatch(portal, /googleStartUrl/);
  assert.doesNotMatch(portal, /signInWithGoogle|linkGoogleAccount|initGoogleLink/);
  const home = await readFile(new URL("../../portal/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(home, /google-link-button|google-link-status/);
});

test("crm login and guard use own session with staff role check", async () => {
  const crm = await readFile(new URL("../../src/crm/crm.ts", import.meta.url), "utf8");
  assert.match(crm, /await login\(email, password\)/);
  assert.match(crm, /await forgotPassword\(email\)/);
  assert.match(crm, /isStaffAccount\(account\)/);
  assert.match(crm, /completeGoogleLogin\(\)/);
  assert.match(crm, /googleConfig\(\)/);
  assert.match(crm, /mountGoogleSignIn\(googleButton, "\/crm\/"/);
  assert.doesNotMatch(crm, /googleStartUrl/);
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
  // Google OAuth de respaldo: PKCE, JWKS y sin alta automática.
  assert.match(auth, /\/auth\/google\/start/);
  assert.match(auth, /\/auth\/google\/callback/);
  assert.match(auth, /\/auth\/google\/exchange/);
  assert.match(auth, /code_challenge_method/);
  assert.match(auth, /oauth2\/v3\/certs/);
  assert.match(auth, /google_error=no_account|reason: "no_account"/);
  // GIS sin secreto: capabilities basta con el client ID público y lo
  // expone; nonce de un solo uso (kind='state', sin code_verifier) e
  // ID token verificado contra ese nonce antes de resolver la cuenta.
  assert.match(auth, /\/auth\/google\/nonce/);
  assert.match(auth, /\/auth\/google\/idtoken/);
  assert.match(auth, /google: Boolean\(clientId\), clientId: clientId \|\| null/);
  assert.match(auth, /VALUES\(\?,'state',\?,NULL,\?,\?,\?\)/);
  assert.match(auth, /payload\.nonce/);
  assert.match(auth, /nonce_mismatch/);
  assert.match(auth, /used_at IS NULL/);
  assert.match(auth, /async function resolveGoogleAccount/);
  assert.match(auth, /wrong_surface/);
});

test("login styles keep recovery link centered", async () => {
  for (const rel of ["../../public/portal/portal.css", "../../public/crm/crm.css"]) {
    const css = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(css, /\.forgot-link\s*\{[^}]*margin:\s*16px auto 0/);
    assert.match(css, /\.google-signin\s*\{[^}]*justify-content:\s*center/);
    assert.doesNotMatch(css, /\.google-button/);
    assert.match(css, /\.login-google\[hidden\]/);
  }
});
