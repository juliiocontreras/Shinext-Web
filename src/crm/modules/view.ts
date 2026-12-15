// Vista de un módulo del Shinext CRM: lo que crm.ts espera de cada módulo.
// Cada módulo exporta una función que devuelve una vista con esta forma y
// carga sus datos en mount() contra el Worker shinext-admin (fase 4: ya
// ninguna lista del CRM sale de Firestore).

/** Un registro ya leído de la API: id + campos crudos sin tipar. */
export type CrmRecord = Record<string, unknown> & { id: string };

export interface CrmView {
  /** Título que se muestra en #crm-section-title. */
  title: string;
  /** Subtítulo que se muestra en #crm-section-kicker. */
  kicker: string;
  /** HTML de la vista, que se inyecta en #crm-content. */
  html: string;
  /** Trabajo extra tras inyectar el HTML (opcional): formularios, listas. */
  mount?: () => Promise<void> | void;
}

/** Lee un campo como texto, con valor por defecto si viene vacío. */
export function asString(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

/** Lee un campo como número finito, con valor por defecto si no lo es. */
export function asNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Lee un campo de formulario por nombre (FormData), ya recortado. */
export function formValue(form: HTMLFormElement, name: string): string {
  return String(new FormData(form).get(name) ?? "").trim();
}

/** Escribe un mensaje de estado en un elemento .crm-status (si existe). */
export function setStatusText(
  element: HTMLElement | null,
  text: string,
  kind = "",
): void {
  if (!element) return;
  element.textContent = text;
  element.dataset.kind = kind;
}
