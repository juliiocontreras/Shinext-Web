import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const styles = await readFile(new URL("../../public/styles.css", import.meta.url), "utf8");
const desktop = await readFile(new URL("../../public/styles-desktop.css", import.meta.url), "utf8");
const overrides = await readFile(new URL("../../public/overrides.css", import.meta.url), "utf8");
const appTs = await readFile(new URL("../../src/app.ts", import.meta.url), "utf8");

// El CSS de escritorio NO va con @import: al inicio pierde contra las reglas
// base (misma especificidad, la base viene después) y al final el navegador
// lo ignora; en ambos casos a 1440 px se veía el layout móvil (nav oculta,
// barra .mobile-actions visible, beneficios en 2 columnas). Va como <link>
// DESPUÉS de styles.css en cada HTML que usa styles.css.
test("el CSS de escritorio va como link después de styles.css, sin @import", async () => {
  assert.doesNotMatch(styles, /@import\s+url\(['"]\/styles-desktop\.css['"]\)/);
  assert.match(desktop, /\.desktop-nav\{display:flex/);
  assert.match(desktop, /\.mobile-actions\{display:none\}/);
  const pages = [
    "../../index.html",
    "../../blog/index.html",
    "../../blog/checklist-limpieza-airbnb-saltillo/index.html",
    "../../blog/limpieza-de-oficinas-en-saltillo/index.html",
    "../../blog/limpieza-profunda-vs-mantenimiento/index.html",
    "../../trabaja/index.html",
  ];
  for (const page of pages) {
    const html = await readFile(new URL(page, import.meta.url), "utf8");
    const baseAt = html.indexOf('href="/styles.css"');
    const deskAt = html.indexOf('href="/styles-desktop.css"');
    assert.ok(baseAt >= 0 && deskAt > baseAt, `${page}: falta el link a styles-desktop.css después de styles.css`);
  }
});

// Hero actual: arco con foto recreada. Las clases del hero anterior
// (círculo .hero-shape-one, marco .worker-frame, rectángulo .uniform-cover
// sobre el pecho, captura de Julio 2026-11-30) ya no existen ni en el
// markup ni en el CSS: depuración de código muerto 2026-12-19.
test("el hero no trae clases del diseño anterior ni tinte sobre la foto", () => {
  for (const css of [styles, desktop, overrides]) {
    assert.doesNotMatch(css, /\.hero-shape|\.worker-frame|\.uniform-cover|\.work-uniform-cover|\.hero-blob|\.worker-cutout/);
  }
  assert.doesNotMatch(styles, /mix-blend-mode:multiply/);
});

// Header sticky opaco: con el fondo translúcido las pills se transparentaban
// y se veían cortadas por la mitad bajo el header.
test("el header sticky es opaco y los saltos de ancla libran el header y la barra", () => {
  assert.match(styles, /\.site-header\{[^}]*background:#fff/);
  assert.match(styles, /scroll-padding-top:84px;scroll-padding-bottom:132px/);
  assert.match(styles, /section\[id\]\{scroll-margin-top:84px\}/);
});

// Barra fija: al bajar para leer se oculta (ningún texto queda tapado por
// ella) y reaparece al subir; el final de página libra la barra + safe-area.
test("la barra inferior se oculta al bajar y el contenido libra su altura", () => {
  assert.match(styles, /\.mobile-actions--hidden\{transform:translateY/);
  assert.match(appTs, /mobile-actions--hidden/);
  assert.match(appTs, /scrollingDown/);
  assert.match(styles, /body\{[^}]*padding-bottom:110px/);
  assert.match(styles, /\.footer\{background:#03163d;color:#fff;padding:20px 20px 16px\}/);
});
