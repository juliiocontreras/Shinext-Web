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
  blog: "blog/index.html",
  blogDeep: "blog/limpieza-profunda-vs-mantenimiento/index.html",
  blogAirbnb: "blog/checklist-limpieza-airbnb-saltillo/index.html",
  blogOffice: "blog/limpieza-de-oficinas-en-saltillo/index.html",
};

const firebaseChunkPackages: ReadonlyArray<[string, string]> = [
  ["/node_modules/firebase/firestore/", "firebase-firestore"],
  ["/node_modules/@firebase/firestore/", "firebase-firestore"],
  ["/node_modules/@firebase/firestore-compat/", "firebase-firestore"],
  ["/node_modules/@firebase/webchannel-wrapper/", "firebase-firestore"],
  ["/node_modules/firebase/auth/", "firebase-auth"],
  ["/node_modules/@firebase/auth/", "firebase-auth"],
  ["/node_modules/@firebase/auth-compat/", "firebase-auth"],
  ["/node_modules/firebase/functions/", "firebase-functions"],
  ["/node_modules/@firebase/functions/", "firebase-functions"],
  ["/node_modules/@firebase/functions-compat/", "firebase-functions"],
  ["/node_modules/firebase/storage/", "firebase-storage"],
  ["/node_modules/@firebase/storage/", "firebase-storage"],
  ["/node_modules/@firebase/storage-compat/", "firebase-storage"],
  ["/node_modules/firebase/database/", "firebase-database"],
  ["/node_modules/@firebase/database/", "firebase-database"],
  ["/node_modules/@firebase/database-compat/", "firebase-database"],
  ["/node_modules/firebase/app/", "firebase-core"],
  ["/node_modules/@firebase/app/", "firebase-core"],
  ["/node_modules/@firebase/app-compat/", "firebase-core"],
  ["/node_modules/@firebase/app-types/", "firebase-core"],
  ["/node_modules/@firebase/component/", "firebase-core"],
  ["/node_modules/@firebase/installations/", "firebase-core"],
  ["/node_modules/@firebase/installations-compat/", "firebase-core"],
  ["/node_modules/@firebase/logger/", "firebase-core"],
  ["/node_modules/@firebase/util/", "firebase-core"],
];

function firebaseManualChunks(id: string): string | undefined {
  const normalizedId = id.replaceAll("\\", "/");
  if (!normalizedId.includes("/node_modules/")) return undefined;
  return firebaseChunkPackages.find(([packagePath]) =>
    normalizedId.includes(packagePath),
  )?.[1];
}

export default defineConfig({
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: { manualChunks: firebaseManualChunks },
      input: Object.fromEntries(
        Object.entries(pages).map(([name, file]) => [
          name,
          resolve(__dirname, file),
        ]),
      ),
    },
  },
});
