import { defineConfig } from "vite";
import { resolve } from "node:path";

// Shinext es un sitio multi-página (MPA): cada ruta es un HTML estático
// con su propio entry TypeScript. No hay SPA ni router: las rutas
// /, /solicitar/, /trabaja/, /seguimiento/, /portal/, /crm/ y /blog/
// son archivos reales, lo que mantiene el SEO y la PWA como estaban.
const pages: Record<string, string> = {
  main: "index.html",
  solicitar: "solicitar/index.html",
  proveedores: "proveedores/index.html",
  trabaja: "trabaja/index.html",
  seguimiento: "seguimiento/index.html",
  portal: "portal/index.html",
  portalLogin: "portal/login.html",
  crm: "crm/index.html",
  crmLogin: "crm/login.html",
  restablecer: "restablecer/index.html",
  privacidad: "privacidad/index.html",
  blog: "blog/index.html",
  blogDeep: "blog/limpieza-profunda-vs-mantenimiento/index.html",
  blogAirbnb: "blog/checklist-limpieza-airbnb-saltillo/index.html",
  blogOffice: "blog/limpieza-de-oficinas-en-saltillo/index.html",
};

export default defineConfig({
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: Object.fromEntries(
        Object.entries(pages).map(([name, file]) => [
          name,
          resolve(__dirname, file),
        ]),
      ),
    },
  },
});
