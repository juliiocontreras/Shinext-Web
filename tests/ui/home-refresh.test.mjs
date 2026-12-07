import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const home = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const refresh = await readFile(new URL("../../public/home-refresh.css", import.meta.url), "utf8").catch(() => "");

test("la portada ofrece un enlace para saltar la navegación al contenido", () => {
  assert.match(home, /<a class="skip-link" href="#contenido">Saltar al contenido<\/a>/);
  assert.match(home, /<main id="contenido">/);
});

test("los estilos de refresh se cargan después de las hojas existentes", () => {
  const base = home.indexOf('href="/styles.css"');
  const desktop = home.indexOf('href="/styles-desktop.css"');
  const refreshLink = home.indexOf('href="/home-refresh.css"');
  assert.ok(base >= 0 && desktop > base && refreshLink > desktop);
  assert.match(refresh, /:focus-visible/);
  assert.match(refresh, /prefers-reduced-motion:\s*reduce/);
});

test("los controles táctiles principales conservan un área cómoda en móvil", () => {
  assert.match(refresh, /\.mobile-actions a[^}]*min-height:\s*52px/s);
  assert.match(refresh, /\.button[^}]*min-height:\s*52px/s);
});
