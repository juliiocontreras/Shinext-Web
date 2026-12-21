// Textos largos alineados a la izquierda (nunca justificados al borde, Julio 2026-12-20) y palabras clave (.kw).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');

test('los textos largos NO van justificados y las palabras clave en azul y bold', async () => {
  const css = await read('public/overrides.css');
  // Nada de texto justificado al borde de los recuadros (Julio 2026-12-20).
  assert.ok(!/text-align:\s*justify/.test(css), 'overrides.css no debe justificar texto');
  const privacidad = await read('privacidad/index.html');
  assert.ok(!/text-align:\s*justify/.test(privacidad), 'privacidad no debe justificar texto');
  // Palabra clave: azul de marca + bold.
  assert.match(css, /\.kw\{color:#0875d1;font-weight:800\}/);

  // Titulares con renglones parejos (Julio 2026-12-20): balance en el CSS
  // global y en cada hoja propia; «vs.» nunca huérfano en el artículo.
  for (const sheet of ['public/styles.css', 'public/overrides.css',
    'public/solicitar/solicitar.css', 'public/trabaja/trabaja.css',
    'public/proveedores/proveedores.css', 'public/portal/portal.css',
    'public/crm/crm.css', 'public/seguimiento/seguimiento.css']) {
    assert.match(await read(sheet), /h1,h2,h3\{text-wrap:balance\}/, `${sheet}: titulares sin balance`);
  }
  const articulo = await read('blog/limpieza-profunda-vs-mantenimiento/index.html');
  assert.match(articulo, /profunda<\/span> <br>vs\.&nbsp;mantenimiento:/);
  const home = await read('index.html');
  assert.match(home, /Recibe el&nbsp;servicio/);

  // Cada texto largo trae resaltados, sin exagerar.
  const files = [
    'index.html',
    'blog/index.html',
    'blog/limpieza-profunda-vs-mantenimiento/index.html',
    'blog/checklist-limpieza-airbnb-saltillo/index.html',
    'blog/limpieza-de-oficinas-en-saltillo/index.html',
  ];
  for (const f of files) {
    const html = await read(f);
    const count = (html.match(/class="kw"/g) || []).length;
    assert.ok(count >= 2 && count <= 16, `${f}: ${count} resaltados, fuera de rango`);
    // Nada de .kw en títulos ni botones: solo en párrafos y listas.
    assert.ok(!/<h[12][^>]*>[^<]*class="kw"/.test(html), `${f}: .kw dentro de un título`);
    assert.ok(!/class="button[^"]*"[^>]*>[^<]*class="kw"/.test(html), `${f}: .kw dentro de un botón`);
  }
});
