// Catálogo cerrado de zonas de servicio, aprobado por Julio 2026-12-03.
// La misma lista vive en cloudflare/shinext-dispatch.js y
// cloudflare/shinext-provider.js (los Workers son JS plano sin imports):
// si cambia aquí, cambia en los tres sitios y en los <select name="zone">
// de trabaja/, solicitar/ y proveedores/.
export const ZONES = [
  "Centro",
  "Norte",
  "Sur",
  "Oriente",
  "Poniente",
  "Ramos Arizpe",
  "Arteaga",
] as const;

export type Zone = (typeof ZONES)[number];

export function isZone(value: string): value is Zone {
  return (ZONES as readonly string[]).includes(value);
}
