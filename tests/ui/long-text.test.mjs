// Textos largos justificados y palabras clave resaltadas (.kw) — descansos visuales.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = (p) => readFile(new URL(p, root), 'utf8');

test('los textos largos van justificados y las palabras clave en azul y bold', async () => {
  const css = await read('public/overrides.css');
  // Justificado con guiones en los textos largos.
  assert.match(css, /\.article p,\.article li\{[^}]*text-align:justify/);
  assert.match(css, /\.article-lead\{[^}]*text-align:justify/);
  assert.match(css, /\.blog-list article>p:not\(:first-child\)\{[^}]*text-align:justify/);
  assert.match(css, /\.hero-lead,\.work-copy>p\{[^}]*text-align:justify/);
  // Palabra clave: azul de marca + bold.
  assert.match(css, /\.kw\{color:#0875d1;font-weight:800\}/);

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
