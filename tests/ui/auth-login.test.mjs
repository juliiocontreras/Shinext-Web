import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Acceso con Google (botón centrado) y recuperación de contraseña en los
// logins del Portal y del CRM. El proveedor de Google y la recuperación
// necesitan Authentication habilitado en Firebase; el código no inventa
// esa configuración, solo la usa y explica en pantalla cuando falta.

const GOOGLE_SVG = /<svg viewBox="0 0 48 48"[^>]*>[\s\S]*?Continúa con Google/s;

for (const [rel, googleId, forgotId] of [
  ["../../portal/login.html", "worker-google-button", "worker-forgot-button"],
  ["../../crm/login.html", "crm-google-button", "crm-forgot-button"],
]) {
  test(`${rel} offers centered Google sign-in and password recovery`, async () => {
    const html = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(html, new RegExp(`id="${googleId}"`), "missing Google button");
    assert.match(html, GOOGLE_SVG, "Google button must carry the G logo and label");
    assert.match(
      html,
      /<div class="login-google">[\s\S]*?Continúa con Google[\s\S]*?<\/div>/,
      "Google button must sit in the centered wrapper",
    );
    assert.match(html, /<div class="login-divider" role="separator"><span>o<\/span><\/div>/);
    assert.match(html, new RegExp(`id="${forgotId}"`));
    assert.match(html, /¿Olvidaste tu contraseña\?/);
  });
}

test("firebase client exposes Google sign-in, linking and password reset", async () => {
  const client = await readFile(
    new URL("../../src/lib/firebase-client.ts", import.meta.url),
    "utf8",
  );
  assert.match(client, /GoogleAuthProvider/);
  assert.match(client, /signInWithPopup/);
  assert.match(client, /linkWithPopup/);
  assert.match(client, /sendPasswordResetEmail/);
  assert.match(client, /export function signInWithGoogle/);
  assert.match(client, /export function linkGoogleAccount/);
  assert.match(client, /export function sendPasswordReset/);
});

test("portal login wires Google, recovery and in-portal linking", async () => {
  const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
  assert.match(portal, /signInWithGoogle\(auth\)/);
  assert.match(portal, /sendPasswordReset\(auth, email\)/);
  assert.match(portal, /linkGoogleAccount\(user\)/);
  assert.match(portal, /unlinkGoogleAccount\(user\)/);
  const home = await readFile(new URL("../../portal/index.html", import.meta.url), "utf8");
  assert.match(home, /id="google-link-button"/);
  assert.match(home, /id="google-link-status"/);
});

test("crm login wires Google and recovery with the same role check", async () => {
  const crm = await readFile(new URL("../../src/crm/crm.ts", import.meta.url), "utf8");
  assert.match(crm, /signInWithGoogle\(current\.auth\)/);
  assert.match(crm, /sendPasswordReset\(services\.auth, email\)/);
  assert.match(crm, /await getCollaborator\(cred\.user, current\)/);
});

test("auth errors are humanized, including missing Firebase Auth setup", async () => {
  const format = await readFile(new URL("../../src/lib/format.ts", import.meta.url), "utf8");
  assert.match(format, /export function humanizeAuthError/);
  assert.match(format, /configuration-not-found/);
  assert.match(format, /operation-not-allowed/);
  assert.match(format, /popup-closed-by-user/);
  const portal = await readFile(new URL("../../src/portal/portal.ts", import.meta.url), "utf8");
  assert.match(portal, /humanizeAuthError\(error\)/);
  const crm = await readFile(new URL("../../src/crm/crm.ts", import.meta.url), "utf8");
  assert.match(crm, /humanizeAuthError\(error\)/);
});

test("login styles center the Google button", async () => {
  for (const rel of ["../../public/portal/portal.css", "../../public/crm/crm.css"]) {
    const css = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.match(css, /\.login-google\s*\{[^}]*justify-content:\s*center/);
    assert.match(css, /\.google-button\s*\{[^}]*display:\s*inline-flex/);
    assert.match(css, /\.forgot-link\s*\{[^}]*margin:\s*16px auto 0/);
  }
});
