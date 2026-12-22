import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Contrato de correo (2026-12-22): Brevo es la vía elegida por Julio para
// remitente @shinext.site. Prioridad Brevo > Sender > Resend según la
// llave presente; sin BREVO_API_KEY el envío sigue por Resend como hoy.
// Sin red real: se afirma la forma del código de shinext-auth.

const worker = await readFile(
  new URL("../../cloudflare/shinext-auth.js", import.meta.url),
  "utf8",
);

test("Brevo: endpoint, header api-key y cuerpo transaccional", () => {
  assert.match(worker, /https:\/\/api\.brevo\.com/);
  assert.match(worker, /\/v3\/smtp\/email/);
  assert.match(worker, /"api-key": env\.BREVO_API_KEY/);
  assert.match(worker, /sender: match \? \{ name: match\[1\], email: match\[2\] \}/);
  assert.match(worker, /to: \[\{ email: account\.email \}\]/);
  assert.match(worker, /textContent: text/);
  assert.match(worker, /htmlContent: html/);
});

test("prioridad Brevo > Sender > Resend", () => {
  assert.match(worker, /const useBrevo = Boolean\(env\.BREVO_API_KEY\)/);
  assert.match(worker, /const useSender = !useBrevo && Boolean\(env\.SENDER_API_KEY\)/);
  const brevoBranch = worker.indexOf("if (useBrevo)");
  const senderBranch = worker.indexOf("} else if (useSender)");
  assert.ok(brevoBranch > -1 && senderBranch > brevoBranch);
  // Sin ninguna llave: se registra y no se envía (respuesta genérica).
  assert.match(worker, /if \(!useBrevo && !useSender && !env\.RESEND_API_KEY\)/);
});
