// Portal del prestador de Shinext (marketplace de limpieza en Saltillo).
//
// Puerto a TypeScript strict de portal/portal.js (884 líneas). El portal es
// del PRESTADOR que recibe ofertas de servicio, no de un empleado: login con
// rol worker + perfil activo, ofertas (Cloudflare y Firebase), servicios con
// progreso, ganancias, insumos (solo Shinext Partners), disponibilidad
// semanal y reputación.
//
// Acceso propio en Cloudflare (migración fuera de Firebase, fase 1,
// 2026-12-15): login y guard con el Worker shinext-auth (src/lib/
// auth-client.ts), correo/contraseña; Google se suma después. Firebase
// queda solo como fuente de datos heredada (Firestore/callables) hasta
// las fases siguientes: sin sesión de Firebase esas listas se muestran
// vacías y las ofertas vivas vienen del Worker shinext-provider.
//
// NOTA — dispatch sin distancia: el dispatch rankea por zona,
// disponibilidad, tipo de servicio, modo (independent / shinext_partner) y
// rating, SIN lat/lon. No existe endpoint de búsqueda de proveedores ni de
// distancia, así que este archivo no inventa coordenadas ni ese endpoint.
import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
} from "firebase/firestore";
import {
  httpsCallable,
  type Functions,
} from "firebase/functions";
import {
  ref as storageRef,
  uploadBytes,
} from "firebase/storage";
import {
  firebaseCapabilities,
  getFirebase,
  type FirebaseServices,
} from "../lib/firebase-client";
import {
  authFetch,
  currentAccount,
  forgotPassword,
  login,
  logout,
  type AuthAccount,
} from "../lib/auth-client";
import {
  dateFrom,
  errorMessage,
  escapeHtml,
  formatDateTime as formatDate,
  humanizeAuthError,
  money as formatMoney,
} from "../lib/format";
import type {
  AvailabilitySlot,
  DateLike,
  EarningRecord,
  OfferBackend,
  ProviderOffer,
  ProviderSummary,
  ServiceMode,
  ServiceRecord,
  SupplyChecklist,
  SupplyRequest,
  TimeWindow,
  WorkerProfile,
} from "../lib/types";

const page = document.body.dataset.page;
const PROVIDER_API = "https://shinext-provider.juliiocontreras.workers.dev";

// ---------------------------------------------------------------------------
// Firebase perezoso: se inicializa una sola vez al entrar a login o portal.
// ---------------------------------------------------------------------------

let firebaseServices: FirebaseServices | null = null;

interface PortalCallables {
  respondToOffer: CallableFn;
  addServiceNote: CallableFn;
  reportIncident: CallableFn;
  createSupplyRequest: CallableFn;
  updateSupplyRequest: CallableFn;
  updateServiceStatus: CallableFn;
}

let portalCallables: PortalCallables | null = null;

/** Una Cloud Function invocable con payload plano y resultado sin tipar. */
type CallableFn = (payload: Record<string, unknown>) => Promise<{ data: unknown }>;

function sparkSafeCallable(functions: Functions, name: string): CallableFn {
  const invoke = httpsCallable<Record<string, unknown>, unknown>(functions, name);
  return async (payload: Record<string, unknown>): Promise<{ data: unknown }> => {
    if (!firebaseCapabilities.functions) {
      throw Object.assign(
        new Error(
          "Esta acción está temporalmente deshabilitada mientras Shinext opera en modo gratuito de Firebase.",
        ),
        { code: "shinext/spark-mode" },
      );
    }
    const result = await invoke(payload);
    return { data: result.data };
  };
}

/** Inicializa Firebase y las callables; rechaza si no hay configuración. */
async function initFirebase(): Promise<FirebaseServices> {
  if (firebaseServices && portalCallables) return firebaseServices;
  const services = await getFirebase();
  firebaseServices = services;
  portalCallables = {
    respondToOffer: sparkSafeCallable(services.functions, "respondToOffer"),
    addServiceNote: sparkSafeCallable(services.functions, "addServiceNote"),
    reportIncident: sparkSafeCallable(services.functions, "reportIncident"),
    createSupplyRequest: sparkSafeCallable(services.functions, "createSupplyRequest"),
    updateSupplyRequest: sparkSafeCallable(services.functions, "updateSupplyRequest"),
    updateServiceStatus: sparkSafeCallable(services.functions, "updateServiceStatus"),
  };
  return services;
}

function requireCallables(): PortalCallables {
  if (!portalCallables) {
    throw new Error(
      "Esta acción está temporalmente deshabilitada mientras Shinext opera en modo gratuito de Firebase.",
    );
  }
  return portalCallables;
}

// ---------------------------------------------------------------------------
// Utilidades sobre datos crudos de Firestore.
// ---------------------------------------------------------------------------

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function asServiceMode(value: unknown): ServiceMode {
  return value === "shinext_partner" ? "shinext_partner" : "independent";
}

// ---------------------------------------------------------------------------
// Cliente del Worker shinext-provider (ofertas, perfil, disponibilidad).
// ---------------------------------------------------------------------------

interface CloudOfferItem {
  id?: string;
  status?: string;
  service_type?: string;
  zone?: string;
  requested_date?: string;
  supplies_source?: string;
  worker_earning?: number | string;
  client_price?: number | string;
}

interface OffersResponse {
  offers?: CloudOfferItem[];
  error?: string;
}

async function providerFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  return authFetch<T>(`${PROVIDER_API}${path}`, options);
}

// ---------------------------------------------------------------------------
// Errores y estado.
// ---------------------------------------------------------------------------

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  }
  return "";
}

function humanizeError(error: unknown): string {
  // Red de seguridad: un JSON inválido (p. ej. /__/firebase/init.json que
  // devuelve HTML) nunca debe llegar crudo a la pantalla.
  if (
    error instanceof SyntaxError ||
    (error instanceof Error && /JSON\.parse|unexpected character/i.test(error.message)) ||
    (error instanceof Error && error.name === "FirebaseUnavailableError")
  ) {
    return "Firebase no está configurado en este despliegue. El Portal necesita la configuración pública de Firebase.";
  }
  if (error instanceof Error && error.name === "AuthError") return error.message;
  const code = errorCode(error);
  // Errores de Firebase Auth: mensaje legible compartido con el CRM.
  const authMessage = humanizeAuthError(error);
  if (authMessage) return authMessage;
  if (
    code.includes("invalid-credential") ||
    code.includes("wrong-password") ||
    code.includes("user-not-found")
  ) {
    return "Correo o contraseña incorrectos.";
  }
  if (code.includes("too-many-requests")) {
    return "Demasiados intentos. Espera unos minutos y vuelve a intentar.";
  }
  if (code.includes("network-request-failed") || code.includes("unavailable")) {
    return "No pudimos conectar. Revisa tu internet e intenta otra vez.";
  }
  if (code.includes("already-exists")) {
    return "Este servicio ya fue cubierto por otro Trabajador Shinext.";
  }
  if (code.includes("failed-precondition")) {
    return "Esta solicitud ya no está disponible.";
  }
  if (code.includes("shinext/spark-mode")) {
    return "Esta acción no está disponible por ahora en modo gratuito de Firebase.";
  }
  return errorMessage(error, "No pudimos completar la acción.");
}

function setStatus(element: HTMLElement | null | undefined, message: string, kind = ""): void {
  if (!element) return;
  element.textContent = message;
  element.dataset.kind = kind;
}

interface ProviderSummaryFull extends ProviderSummary {
  service_mode?: string;
  service_types?: string[];
  zone?: string;
}

/**
 * Perfil del prestador en sesión: identidad de la cuenta propia
 * (shinext-auth) + zona/modalidad/servicios del Worker provider, que
 * Reclutamiento registró al aprobar su solicitud (fase 3).
 */
async function getWorkerProfile(account: AuthAccount): Promise<WorkerProfile> {
  if (account.role !== "worker") {
    throw new Error("Esta cuenta no pertenece al Portal del Trabajador.");
  }
  const summary = await providerFetch<ProviderSummaryFull>("/me").catch(
    (): ProviderSummaryFull => ({}),
  );
  return {
    uid: account.id,
    fullName: account.displayName || undefined,
    zone: summary.zone || undefined,
    serviceMode: asServiceMode(summary.service_mode),
    serviceTypes: summary.service_types?.length ? summary.service_types : undefined,
    active: true,
    lat: summary.lat ?? undefined,
    lon: summary.lon ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Login.
// ---------------------------------------------------------------------------

async function initLogin(): Promise<void> {
  const form = document.querySelector<HTMLFormElement>("#worker-login-form");
  const status = document.querySelector<HTMLElement>("#login-status");
  const button = document.querySelector<HTMLButtonElement>("#worker-login-button");

  // Si ya hay sesión propia de prestador, directo al portal.
  try {
    const account = await currentAccount();
    if (account?.role === "worker") {
      window.location.replace("/portal/");
      return;
    }
  } catch {
    // Sin red o sesión inválida: se queda en el login.
  }

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus(status, "Verificando tu cuenta…");
    if (button) button.disabled = true;
    try {
      const email = String(
        form.querySelector<HTMLInputElement>('input[name="email"]')?.value ?? "",
      )
        .trim()
        .toLowerCase();
      const password = String(
        form.querySelector<HTMLInputElement>('input[name="password"]')?.value ?? "",
      );
      const account = await login(email, password);
      if (account.role !== "worker") {
        await logout();
        throw new Error("Esta cuenta no pertenece al Portal del Trabajador.");
      }
      setStatus(status, "Acceso correcto. Abriendo tu portal…", "success");
      window.location.replace("/portal/");
    } catch (error) {
      setStatus(status, humanizeError(error), "error");
      if (button) button.disabled = false;
    }
  });

  // Recuperar contraseña: usa el correo escrito en el formulario. La
  // respuesta es genérica (no revela si el correo tiene cuenta).
  const forgotButton = document.querySelector<HTMLButtonElement>("#worker-forgot-button");
  forgotButton?.addEventListener("click", async () => {
    const email = String(
      form?.querySelector<HTMLInputElement>('input[name="email"]')?.value ?? "",
    )
      .trim()
      .toLowerCase();
    if (!email) {
      setStatus(status, "Escribe tu correo arriba y toca el enlace de nuevo.", "error");
      return;
    }
    setStatus(status, "Enviando el correo…");
    try {
      const message = await forgotPassword(email);
      setStatus(status, message, "success");
    } catch (error) {
      setStatus(status, humanizeError(error), "error");
    }
  });
}

// ---------------------------------------------------------------------------
// Navegación entre vistas del portal.
// ---------------------------------------------------------------------------

function setView(viewName: string | undefined): void {
  if (!viewName) return;
  document.querySelectorAll<HTMLElement>("[data-view]").forEach((section) => {
    const active = section.dataset.view === viewName;
    section.hidden = !active;
    section.classList.toggle("active", active);
  });

  document.querySelectorAll<HTMLElement>("[data-nav-view]").forEach((button) => {
    const active = button.dataset.navView === viewName;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });

  window.scrollTo({ top: 0, behavior: "smooth" });
}

function hydrateWorker(worker: WorkerProfile): void {
  const name = document.querySelector("#worker-name");
  const zone = document.querySelector("#worker-zone");
  const modeBadge = document.querySelector("#worker-mode-badge");
  const supplyHelper = document.querySelector("#supply-mode-helper");
  const partner = worker.serviceMode === "shinext_partner";
  document.body.dataset.providerMode = partner ? "shinext_partner" : "independent";
  const supplyGrid = document.querySelector<HTMLElement>(".supply-grid");
  if (supplyGrid) supplyGrid.hidden = !partner;
  if (name) name.textContent = String(worker.fullName || "bienvenido").split(" ")[0];
  if (zone) {
    const serviceLabels: Record<string, string> = {
      home: "Casa y hogar",
      airbnb: "Airbnb",
      office: "Oficinas",
      commerce: "Comercios",
      industrial: "Industrial",
      all: "Todos los servicios",
    };
    const services = (worker.serviceTypes ?? [])
      .map((type) => serviceLabels[type] || type)
      .join(", ");
    zone.textContent = [
      worker.zone ? `Zona registrada: ${worker.zone}` : "",
      services ? `Servicios: ${services}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (modeBadge) {
    modeBadge.textContent = partner ? "Shinext Partner · 80%" : "Independiente · 85%";
  }
  if (supplyHelper) {
    supplyHelper.textContent = partner
      ? "Shinext provee tus insumos. Reporta aquí cualquier faltante antes de tu siguiente servicio."
      : "Tú provees tus insumos. Usa el checklist para preparar cada servicio; las solicitudes a Compras están reservadas para Shinext Partners.";
  }
  document.querySelectorAll<HTMLButtonElement>("[data-supply-category]").forEach((button) => {
    button.disabled = !partner;
  });
}

// ---------------------------------------------------------------------------
// Render: ofertas.
// ---------------------------------------------------------------------------

type OfferView = NonNullable<ProviderOffer["workerView"]>;

function renderOffers(offers: ProviderOffer[]): void {
  const list = document.querySelector("#service-list");
  if (!list) return;

  const pending = offers.filter((offer) => offer.status === "pending");
  const actionablePending = pending.filter(
    (offer) => Number(offer.workerView?.workerEarning ?? 0) > 0,
  );
  const count = document.querySelector("#pending-offers");
  const empty = document.querySelector<HTMLElement>("#offers-empty");
  if (count) count.textContent = String(actionablePending.length);
  if (empty) empty.hidden = offers.length > 0;

  if (!offers.length) {
    list.replaceChildren();
    return;
  }

  list.innerHTML = offers
    .map((offer) => {
      const view: OfferView = offer.workerView ?? {};
      const canAccept = Number(view.workerEarning ?? 0) > 0;
      const pendingActions =
        offer.status === "pending"
          ? `<div class="service-actions">
          ${
            canAccept
              ? `<button class="offer-button accept" type="button" data-offer-action="accept" data-offer-id="${escapeHtml(offer.id)}" data-offer-backend="${escapeHtml(offer.backend ?? "firebase")}">Aceptar</button>`
              : ""
          }
          <button class="offer-button reject" type="button" data-offer-action="reject" data-offer-id="${escapeHtml(offer.id)}" data-offer-backend="${escapeHtml(offer.backend ?? "firebase")}">No me interesa</button>
        </div>`
          : "";

      const statusLabel: Record<string, string> = {
        pending: canAccept ? "Por responder" : "En preparación",
        accepted: "Aceptado",
        rejected: "Rechazado",
        covered: "Servicio cubierto",
        cancelled: "Cancelado",
      };
      const label = statusLabel[offer.status] ?? "Actualizado";

      return `<article class="worker-service-card" data-offer-card="${escapeHtml(offer.id)}">
      <div class="service-card-top">
        <span class="service-status status-${escapeHtml(offer.status)}">${label}</span>
        <strong class="service-pay">${canAccept ? formatMoney(view.workerEarning) : "Pago por confirmar"}</strong>
      </div>
      <h3>${escapeHtml(view.serviceType ?? "Servicio de limpieza")}</h3>
      <dl class="service-details">
        <div><dt>Fecha</dt><dd>${escapeHtml(formatDate(view.scheduledAt as DateLike))}</dd></div>
        <div><dt>Zona</dt><dd>${escapeHtml(view.zone ?? "Por confirmar")}</dd></div>
        <div><dt>Duración</dt><dd>${view.durationMinutes ? `${Number(view.durationMinutes)} min` : "Por confirmar"}</dd></div>
        <div><dt>Insumos</dt><dd>${escapeHtml(view.materialsProvider ?? "Por confirmar")}</dd></div>
      </dl>
      <div class="offer-feedback portal-status" aria-live="polite"></div>
      ${pendingActions}
    </article>`;
    })
    .join("");

  list.querySelectorAll<HTMLButtonElement>("[data-offer-action]").forEach((button) => {
    button.addEventListener("click", handleOfferAction);
  });
}

// ---------------------------------------------------------------------------
// Render: ganancias, insumos, calendario, servicios.
// ---------------------------------------------------------------------------

function renderEarnings(earnings: EarningRecord[]): void {
  const total = earnings.reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
  const paid = earnings
    .filter((item) => item.paymentStatus === "paid")
    .reduce((sum, item) => sum + Number(item.amount ?? 0), 0);
  const pending = total - paid;

  const totalNode = document.querySelector("#earning-total");
  const paidNode = document.querySelector("#earning-paid");
  const pendingNode = document.querySelector("#earning-pending");
  const homePending = document.querySelector("#pending-earnings");
  const empty = document.querySelector<HTMLElement>("#earnings-empty");
  const list = document.querySelector("#earnings-list");

  if (totalNode) totalNode.textContent = formatMoney(total);
  if (paidNode) paidNode.textContent = formatMoney(paid);
  if (pendingNode) pendingNode.textContent = formatMoney(pending);
  if (homePending) homePending.textContent = formatMoney(pending);

  if (!list || !empty) return;

  empty.hidden = earnings.length > 0;
  list.innerHTML = earnings
    .map((earning) => {
      const paidStatus = earning.paymentStatus === "paid";
      return `<article class="earning-row">
      <div>
        <small>Servicio</small>
        <strong>${escapeHtml(earning.serviceId ?? earning.id)}</strong>
      </div>
      <div>
        <small>Estado</small>
        <span class="earning-status ${paidStatus ? "paid" : "pending"}">${paidStatus ? "Pagado" : "Pendiente"}</span>
      </div>
      <strong class="earning-amount">${formatMoney(earning.amount)}</strong>
    </article>`;
    })
    .join("");
}

function renderSupplyRequests(requests: SupplyRequest[]): void {
  const list = document.querySelector("#supply-history");
  if (!list) return;

  if (!requests.length) {
    list.replaceChildren();
    return;
  }

  const categoryLabel: Record<string, string> = {
    cleaning_products: "Productos de limpieza",
    tools: "Herramientas",
    uniform: "Uniforme",
  };

  const statusLabel: Record<string, string> = {
    reported: "Reportado",
    reviewed: "Revisado",
    preparing_purchasing: "Preparando / comprando",
    ready_for_delivery: "Listo para entrega",
    delivered: "Entregado",
  };

  list.innerHTML = requests
    .map(
      (item) => `<article class="supply-history-row">
    <div>
      <small>${escapeHtml(categoryLabel[item.category ?? ""] ?? "Insumo")}</small>
      <strong>${escapeHtml(item.item ?? "Solicitud")}</strong>
      <span>Cantidad: ${Number(item.quantity ?? 1)}</span>
    </div>
    <span class="supply-history-status status-${escapeHtml(item.status ?? "reported")}">${escapeHtml(statusLabel[item.status ?? ""] ?? "Reportado")}</span>
  </article>`,
    )
    .join("");
}

const CALENDAR_ICON_SVG =
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>';

function renderCalendar(services: ServiceRecord[]): void {
  const list = document.querySelector("#calendar-list");
  if (!list) return;
  const upcoming = services
    .filter((service) => ["scheduled", "en_route", "started", "incident"].includes(service.status))
    .sort((a, b) => {
      const aDate = dateFrom(a.scheduledAt as DateLike)?.getTime() || Number.MAX_SAFE_INTEGER;
      const bDate = dateFrom(b.scheduledAt as DateLike)?.getTime() || Number.MAX_SAFE_INTEGER;
      return aDate - bDate;
    });

  if (!upcoming.length) {
    list.innerHTML = `<div class="calendar-placeholder"><span aria-hidden="true">${CALENDAR_ICON_SVG}</span><strong>Sin servicios programados</strong><p>Cuando tengas un servicio confirmado aparecerá aquí.</p></div>`;
    return;
  }

  list.innerHTML = upcoming
    .map((service) => {
      const date = dateFrom(service.scheduledAt as DateLike);
      const day = date
        ? new Intl.DateTimeFormat("es-MX", { day: "2-digit" }).format(date)
        : "--";
      const month = date
        ? new Intl.DateTimeFormat("es-MX", { month: "short" }).format(date)
        : "";
      const time = date
        ? new Intl.DateTimeFormat("es-MX", { hour: "numeric", minute: "2-digit" }).format(date)
        : "Por confirmar";
      return `<article class="calendar-service">
      <div class="calendar-date"><strong>${day}</strong><span>${escapeHtml(month)}</span></div>
      <div><small>${escapeHtml(time)}</small><strong>${escapeHtml(service.serviceType ?? "Servicio de limpieza")}</strong><span>${escapeHtml(service.zone ?? "Zona por confirmar")}</span></div>
    </article>`;
    })
    .join("");
}

function renderCompletedServices(services: ServiceRecord[]): void {
  const list = document.querySelector("#completed-service-list");
  if (!list) return;
  const completed = services
    .filter((service) => service.status === "completed")
    .sort((a, b) => {
      const aDate = dateFrom((a.completedAt ?? a.scheduledAt) as DateLike)?.getTime() || 0;
      const bDate = dateFrom((b.completedAt ?? b.scheduledAt) as DateLike)?.getTime() || 0;
      return bDate - aDate;
    });

  if (!completed.length) {
    list.innerHTML =
      '<div class="notice-card"><strong>Aún no hay servicios finalizados.</strong><span>Tu historial aparecerá aquí después de completar servicios.</span></div>';
    return;
  }

  list.innerHTML = completed
    .map(
      (service) => `<article class="worker-service-card completed-card">
    <div class="service-card-top">
      <span class="service-status status-accepted">Finalizado</span>
      <strong class="service-pay">${formatMoney(service.workerEarning)}</strong>
    </div>
    <h3>${escapeHtml(service.serviceType ?? "Servicio de limpieza")}</h3>
    <dl class="service-details">
      <div><dt>Fecha</dt><dd>${escapeHtml(formatDate((service.completedAt ?? service.scheduledAt) as DateLike))}</dd></div>
      <div><dt>Zona</dt><dd>${escapeHtml(service.zone ?? "Por confirmar")}</dd></div>
    </dl>
  </article>`,
    )
    .join("");
}

function renderServices(services: ServiceRecord[]): void {
  const list = document.querySelector("#confirmed-service-list");
  const upcoming = services
    .filter((service) => ["scheduled", "en_route", "started", "incident"].includes(service.status))
    .sort((a, b) => {
      const aDate = dateFrom(a.scheduledAt as DateLike)?.getTime() || Number.MAX_SAFE_INTEGER;
      const bDate = dateFrom(b.scheduledAt as DateLike)?.getTime() || Number.MAX_SAFE_INTEGER;
      return aDate - bDate;
    });

  renderCalendar(services);
  renderCompletedServices(services);

  const next = document.querySelector("#next-service");
  if (next) {
    next.textContent = upcoming.length
      ? `${upcoming[0].serviceType ?? "Limpieza"} · ${formatDate(upcoming[0].scheduledAt as DateLike)}`
      : "Sin servicios programados";
  }

  if (!list) return;

  if (!upcoming.length) {
    list.innerHTML = `<div class="notice-card"><strong>No tienes servicios confirmados.</strong><span>Cuando aceptes uno, aparecerá aquí con sus acciones de seguimiento.</span></div>`;
    return;
  }

  list.innerHTML = upcoming
    .map((service) => {
      const statusLabel: Record<string, string> = {
        scheduled: "Programado",
        en_route: "En camino",
        started: "Iniciado",
        incident: "Incidencia reportada",
      };
      const label = statusLabel[service.status] ?? "Activo";

      const progress: Record<string, { next: string; label: string }> = {
        scheduled: { next: "en_route", label: "Voy en camino" },
        en_route: { next: "started", label: "Iniciar servicio" },
        started: { next: "completed", label: "Finalizar servicio" },
      };
      const step = progress[service.status] ?? null;

      return `<article class="worker-service-card confirmed-card" data-service-card="${escapeHtml(service.id)}">
      <div class="service-card-top">
        <span class="service-status status-${escapeHtml(service.status)}">${label}</span>
        <strong class="service-pay">${formatMoney(service.workerEarning)}</strong>
      </div>
      <h3>${escapeHtml(service.serviceType ?? "Servicio de limpieza")}</h3>
      <dl class="service-details">
        <div><dt>Fecha</dt><dd>${escapeHtml(formatDate(service.scheduledAt as DateLike))}</dd></div>
        <div><dt>Zona</dt><dd>${escapeHtml(service.zone ?? "Por confirmar")}</dd></div>
        <div><dt>Dirección</dt><dd>${escapeHtml(service.fullAddress ?? "Se mostrará cuando esté disponible")}</dd></div>
        <div><dt>Contacto</dt><dd>${escapeHtml(service.clientContactName ?? service.clientContactPhone ?? "Por confirmar")}</dd></div>
      </dl>
      ${service.instructions ? `<p class="service-instructions"><strong>Indicaciones:</strong> ${escapeHtml(service.instructions)}</p>` : ""}
      ${step ? `<button type="button" class="service-progress-button" data-service-progress="${step.next}" data-service-id="${escapeHtml(service.id)}">${step.label}</button>` : ""}
      <div class="service-followup-actions">
        <button type="button" class="offer-button note" data-service-action="note" data-service-id="${escapeHtml(service.id)}">Agregar nota</button>
        <button type="button" class="offer-button incident" data-service-action="incident" data-service-id="${escapeHtml(service.id)}">Reportar incidencia</button>
      </div>
      <div class="service-feedback portal-status" aria-live="polite"></div>
    </article>`;
    })
    .join("");

  list.querySelectorAll<HTMLButtonElement>("[data-service-action]").forEach((button) => {
    button.addEventListener("click", handleServiceFollowup);
  });
  list.querySelectorAll<HTMLButtonElement>("[data-service-progress]").forEach((button) => {
    button.addEventListener("click", handleServiceProgress);
  });
}

function renderSupplyChecklists(checklists: SupplyChecklist[]): void {
  const root = document.querySelector("#service-supply-checklist");
  if (!root) return;
  const active = checklists.filter((item) => item.active !== false);
  root.innerHTML = active.length
    ? active
        .map(
          (item) =>
            `<article class="checklist-entry"><strong>${escapeHtml(item.title ?? item.serviceType ?? "Checklist")}</strong><small>${escapeHtml(item.serviceType ?? "Servicio de limpieza")}</small><ul>${(Array.isArray(item.items) ? item.items : []).map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul></article>`,
        )
        .join("")
    : '<p class="section-helper">Compras todavía no ha publicado checklists.</p>';
}

// ---------------------------------------------------------------------------
// Carga de operaciones del prestador.
// ---------------------------------------------------------------------------

type DocsSnapshot = {
  docs: Array<{ id: string; data: () => Record<string, unknown> }>;
};

async function loadWorkerOperations(services: FirebaseServices | null): Promise<void> {
  const cloudOffersPromise = providerFetch<OffersResponse>("/offers").catch(
    (): OffersResponse => ({ offers: [] }),
  );
  // Datos heredados de Firestore: solo con sesión de Firebase (ya no se
  // crea ninguna desde la fase 1; se migran en las fases 3-4). Sin ella,
  // las listas heredadas van vacías y mandan las ofertas de Cloudflare.
  const firebaseUser = services?.auth.currentUser ?? null;
  const empty: DocsSnapshot = { docs: [] };
  const [
    offersSnapshot,
    servicesSnapshot,
    earningsSnapshot,
    suppliesSnapshot,
    checklistSnapshot,
    cloudOfferResult,
  ] =
    services && firebaseUser
      ? await Promise.all([
          getDocs(
            query(collection(services.db, "serviceOffers"), where("workerUid", "==", firebaseUser.uid)),
          ) as Promise<DocsSnapshot>,
          getDocs(
            query(collection(services.db, "services"), where("assignedWorkerUid", "==", firebaseUser.uid)),
          ) as Promise<DocsSnapshot>,
          getDocs(
            query(collection(services.db, "workerEarnings"), where("workerUid", "==", firebaseUser.uid)),
          ) as Promise<DocsSnapshot>,
          getDocs(
            query(collection(services.db, "supplyRequests"), where("workerUid", "==", firebaseUser.uid)),
          ) as Promise<DocsSnapshot>,
          getDocs(collection(services.db, "supplyChecklists")) as Promise<DocsSnapshot>,
          cloudOffersPromise,
        ])
      : [empty, empty, empty, empty, empty, await cloudOffersPromise];

  const firebaseOffers: ProviderOffer[] = offersSnapshot.docs.map((document) => {
    const data = document.data() as Record<string, unknown>;
    return {
      id: document.id,
      status: asString(data.status) ?? "pending",
      backend: "firebase" as OfferBackend,
      createdAt: data.createdAt,
      workerView: data.workerView as ProviderOffer["workerView"],
    };
  });
  const cloudOffers: ProviderOffer[] = (cloudOfferResult.offers ?? []).map((offer) => ({
    id: offer.id ?? "",
    status: offer.status ?? "pending",
    backend: "cloudflare" as OfferBackend,
    workerView: {
      serviceType: offer.service_type,
      zone: offer.zone,
      scheduledAt: offer.requested_date,
      durationMinutes: 0,
      materialsProvider: offer.supplies_source === "shinext" ? "Shinext" : "Prestador",
      workerEarning: Number(offer.worker_earning ?? 0),
      clientPrice: Number(offer.client_price ?? 0),
    },
  }));
  const offers = [...cloudOffers, ...firebaseOffers].sort((a, b) => {
    const aDate = dateFrom(a.createdAt as DateLike)?.getTime() || 0;
    const bDate = dateFrom(b.createdAt as DateLike)?.getTime() || 0;
    return bDate - aDate;
  });

  const serviceRecords: ServiceRecord[] = servicesSnapshot.docs.map((document) => {
    const data = document.data() as Record<string, unknown>;
    return {
      id: document.id,
      status: asString(data.status) ?? "",
      serviceType: asString(data.serviceType),
      zone: asString(data.zone),
      scheduledAt: data.scheduledAt,
      completedAt: data.completedAt,
      fullAddress: asString(data.fullAddress),
      clientContactName: asString(data.clientContactName),
      clientContactPhone: asString(data.clientContactPhone),
      instructions: asString(data.instructions),
      workerEarning: asNumber(data.workerEarning),
    };
  });

  const earnings: EarningRecord[] = earningsSnapshot.docs
    .map((document) => {
      const data = document.data() as Record<string, unknown>;
      return {
        id: document.id,
        serviceId: asString(data.serviceId),
        amount: asNumber(data.amount),
        paymentStatus: asString(data.paymentStatus),
        generatedAt: data.generatedAt,
      };
    })
    .sort((a, b) => {
      const aDate = dateFrom(a.generatedAt as DateLike)?.getTime() || 0;
      const bDate = dateFrom(b.generatedAt as DateLike)?.getTime() || 0;
      return bDate - aDate;
    });

  const supplies: SupplyRequest[] = suppliesSnapshot.docs
    .map((document) => {
      const data = document.data() as Record<string, unknown>;
      return {
        id: document.id,
        category: asString(data.category),
        item: asString(data.item),
        quantity: asNumber(data.quantity),
        status: asString(data.status),
        createdAt: data.createdAt,
      };
    })
    .sort((a, b) => {
      const aDate = dateFrom(a.createdAt as DateLike)?.getTime() || 0;
      const bDate = dateFrom(b.createdAt as DateLike)?.getTime() || 0;
      return bDate - aDate;
    });

  renderOffers(offers);
  renderServices(serviceRecords);
  renderEarnings(earnings);
  renderSupplyRequests(supplies);
  renderSupplyChecklists(
    checklistSnapshot.docs.map((document) => {
      const data = document.data() as Record<string, unknown>;
      return {
        id: document.id,
        title: asString(data.title),
        serviceType: asString(data.serviceType),
        items: asStringArray(data.items),
        active: typeof data.active === "boolean" ? data.active : undefined,
      };
    }),
  );
}

// ---------------------------------------------------------------------------
// Acciones: ofertas, progreso de servicio, notas e incidencias.
// ---------------------------------------------------------------------------

async function handleOfferAction(event: Event): Promise<void> {
  const button = event.currentTarget as HTMLButtonElement | null;
  if (!button) return;
  const offerId = button.dataset.offerId ?? "";
  const decision = button.dataset.offerAction ?? "";
  const backend = (button.dataset.offerBackend ?? "firebase") as OfferBackend;
  const card = button.closest("[data-offer-card]");
  const feedback = card?.querySelector<HTMLElement>(".offer-feedback");
  const buttons = card?.querySelectorAll<HTMLButtonElement>("[data-offer-action]") ?? [];

  buttons.forEach((item) => {
    item.disabled = true;
  });
  setStatus(
    feedback,
    decision === "accept" ? "Confirmando servicio…" : "Registrando respuesta…",
    "info",
  );

  try {
    if (backend === "cloudflare") {
      await providerFetch(`/offers/${encodeURIComponent(offerId)}/respond`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
    } else {
      await requireCallables().respondToOffer({ offerId, decision });
    }
    setStatus(
      feedback,
      decision === "accept"
        ? "Servicio aceptado. Ya quedó agregado a tu agenda."
        : "Solicitud rechazada. Gracias por responder.",
      "success",
    );
    await loadWorkerOperations(firebaseServices);
  } catch (error) {
    setStatus(feedback, humanizeError(error), "error");
    buttons.forEach((item) => {
      item.disabled = false;
    });
  }
}

async function handleServiceProgress(event: Event): Promise<void> {
  const button = event.currentTarget as HTMLButtonElement | null;
  if (!button) return;
  const serviceId = button.dataset.serviceId ?? "";
  const nextStatus = button.dataset.serviceProgress ?? "";
  const card = button.closest("[data-service-card]");
  const feedback = card?.querySelector<HTMLElement>(".service-feedback");

  const confirmation: Record<string, string> = {
    en_route: "¿Confirmas que vas en camino al servicio?",
    started: "¿Confirmas que ya iniciaste el servicio?",
    completed: "¿Confirmas que terminaste el servicio?",
  };
  const confirmationText = confirmation[nextStatus] ?? "¿Confirmas este cambio?";

  if (!window.confirm(confirmationText)) return;

  button.disabled = true;
  setStatus(feedback, "Actualizando servicio…", "info");

  try {
    await requireCallables().updateServiceStatus({ serviceId, status: nextStatus });
    setStatus(
      feedback,
      nextStatus === "completed"
        ? "Servicio marcado como finalizado. Shinext validará el cierre y tu ganancia."
        : "Estado actualizado.",
      "success",
    );
    await loadWorkerOperations(firebaseServices);
  } catch (error) {
    setStatus(feedback, humanizeError(error), "error");
    button.disabled = false;
  }
}

async function handleServiceFollowup(event: Event): Promise<void> {
  const button = event.currentTarget as HTMLButtonElement | null;
  if (!button) return;
  const serviceId = button.dataset.serviceId ?? "";
  const action = button.dataset.serviceAction ?? "";
  const card = button.closest("[data-service-card]");
  const feedback = card?.querySelector<HTMLElement>(".service-feedback");
  const buttons = card?.querySelectorAll<HTMLButtonElement>("[data-service-action]") ?? [];

  const promptText =
    action === "incident"
      ? "Describe qué ocurrió. Esta incidencia será enviada a Operaciones Shinext."
      : "Escribe una nota breve para dejar contexto de este servicio.";
  const text = window.prompt(promptText);
  if (!text || !text.trim()) return;

  buttons.forEach((item) => {
    item.disabled = true;
  });
  setStatus(
    feedback,
    action === "incident" ? "Enviando incidencia…" : "Guardando nota…",
    "info",
  );

  try {
    if (action === "incident") {
      await requireCallables().reportIncident({ serviceId, description: text.trim() });
      setStatus(
        feedback,
        "Incidencia enviada. Operaciones Shinext ya puede darle seguimiento.",
        "success",
      );
    } else {
      await requireCallables().addServiceNote({
        serviceId,
        text: text.trim(),
        visibility: "worker",
      });
      setStatus(feedback, "Nota guardada en la bitácora del servicio.", "success");
    }

    await loadWorkerOperations(firebaseServices);
  } catch (error) {
    setStatus(feedback, humanizeError(error), "error");
  } finally {
    buttons.forEach((item) => {
      item.disabled = false;
    });
  }
}

// ---------------------------------------------------------------------------
// Disponibilidad, reputación y perfil del prestador (Worker Cloudflare).
// ---------------------------------------------------------------------------

function buildAvailabilityEditor(): void {
  const root = document.querySelector<HTMLElement>("#availability-grid");
  if (!root || root.dataset.ready === "true") return;
  const days = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
  const windows: ReadonlyArray<readonly [TimeWindow, string]> = [
    ["morning", "Mañana"],
    ["afternoon", "Tarde"],
    ["evening", "Noche"],
  ];
  root.innerHTML = days
    .map(
      (day, weekday) => `
    <div class="availability-day">
      <strong>${day}</strong>
      ${windows
        .map(
          ([value, label]) =>
            `<label class="availability-slot"><input type="checkbox" data-availability-weekday="${weekday}" data-availability-window="${value}"><span>${label}</span></label>`,
        )
        .join("")}
    </div>`,
    )
    .join("");
  root.dataset.ready = "true";
}

async function hydrateProviderReputation(): Promise<void> {
  const badge = document.querySelector("#provider-rating");
  const locationStatus = document.querySelector<HTMLElement>(
    "#provider-location-status",
  );
  if (!badge && !locationStatus) return;
  try {
    const summary = await providerFetch<ProviderSummary>("/me");
    const rating = Number(summary.rating ?? 0);
    const completed = Number(summary.completed_services ?? 0);
    if (badge) {
      badge.textContent =
        completed > 0
          ? `${rating.toFixed(1)} / 5 · ${completed} calificación(es)`
          : "Sin calificaciones";
    }
    if (locationStatus) {
      locationStatus.textContent = summary.hasLocation
        ? "Ubicación registrada. La asignación considera la distancia real."
        : "Sin ubicación registrada. La asignación usa tu zona.";
    }
  } catch {
    if (badge) badge.textContent = "Reputación pendiente";
  }
}

async function syncProviderProfile(worker: WorkerProfile): Promise<void> {
  // Solo el nombre: zona/modo/tipos los registra Reclutamiento (fase 3) y
  // el Worker provider actualiza por campos, sin pisar lo demás.
  await providerFetch("/profile", {
    method: "POST",
    body: JSON.stringify({ displayName: worker.fullName ?? "" }),
  });
}

/** Perfil del prestador en sesión, para reenviarlo al guardar ubicación. */
let currentWorker: WorkerProfile | null = null;

async function saveProviderLocation(event: Event): Promise<void> {
  event.preventDefault();
  if (!currentWorker) return;
  const button = document.querySelector<HTMLButtonElement>("#provider-location-button");
  const feedback = document.querySelector<HTMLElement>("#provider-location-feedback");
  const status = document.querySelector<HTMLElement>("#provider-location-status");
  if (!("geolocation" in navigator)) {
    setStatus(feedback, "Tu navegador no permite compartir ubicación.", "error");
    return;
  }
  if (button) button.disabled = true;
  setStatus(feedback, "Obteniendo tu ubicación…", "info");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      void (async () => {
        try {
          const worker = currentWorker as WorkerProfile;
          await providerFetch("/profile", {
            method: "POST",
            body: JSON.stringify({
              displayName: worker.fullName ?? "",
              lat: position.coords.latitude,
              lon: position.coords.longitude,
            }),
          });
          currentWorker = {
            ...worker,
            lat: position.coords.latitude,
            lon: position.coords.longitude,
          };
          if (status) {
            status.textContent =
              "Ubicación registrada. La asignación considera la distancia real.";
          }
          setStatus(feedback, "Ubicación guardada.", "success");
        } catch (error) {
          setStatus(feedback, humanizeError(error), "error");
        } finally {
          if (button) button.disabled = false;
        }
      })();
    },
    () => {
      setStatus(
        feedback,
        "No pudimos obtener tu ubicación. Revisa los permisos del navegador.",
        "error",
      );
      if (button) button.disabled = false;
    },
    { timeout: 10000, maximumAge: 300000 },
  );
}

async function saveProviderAvailability(event: Event): Promise<void> {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement | null;
  if (!form) return;
  const status = document.querySelector<HTMLElement>("#availability-status");
  const button = document.querySelector<HTMLButtonElement>("#availability-save");
  const slots: AvailabilitySlot[] = [
    ...form.querySelectorAll<HTMLInputElement>("[data-availability-weekday]"),
  ]
    .map((input) => ({
      weekday: Number(input.dataset.availabilityWeekday),
      timeWindow: input.dataset.availabilityWindow ?? "",
      available: input.checked,
    }))
    .filter((slot) => slot.available);
  if (button) button.disabled = true;
  setStatus(status, "Guardando disponibilidad…", "info");
  try {
    await providerFetch("/availability", {
      method: "POST",
      body: JSON.stringify({ slots }),
    });
    setStatus(
      status,
      "Disponibilidad guardada. El bot ya puede considerarla para nuevas solicitudes.",
      "success",
    );
  } catch (error) {
    setStatus(status, humanizeError(error), "error");
  } finally {
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Portal: arranque.
// ---------------------------------------------------------------------------

async function initPortal(): Promise<void> {
  const loading = document.querySelector<HTMLElement>("#portal-loading");
  const app = document.querySelector<HTMLElement>("#portal-app");

  // Guard con sesión propia (shinext-auth). Firebase solo aporta datos
  // heredados si hubiera sesión; su ausencia no bloquea el portal.
  let account: AuthAccount | null = null;
  try {
    account = await currentAccount();
  } catch (error) {
    if (loading) loading.textContent = humanizeError(error);
    return;
  }
  if (!account) {
    window.location.replace("/portal/login.html");
    return;
  }
  if (account.role !== "worker") {
    await logout();
    sessionStorage.setItem(
      "shinextPortalMessage",
      "Esta cuenta no pertenece al Portal del Trabajador.",
    );
    window.location.replace("/portal/login.html");
    return;
  }

  const services = await initFirebase().catch(() => null);
  try {
    const worker = await getWorkerProfile(account);
    currentWorker = worker;
    hydrateWorker(worker);
    buildAvailabilityEditor();
    await syncProviderProfile(worker).catch(() => {
      // Best-effort: el portal funciona aunque el espejo de perfil falle.
    });
    await hydrateProviderReputation();
    await loadWorkerOperations(services);
    if (loading) loading.hidden = true;
    if (app) app.hidden = false;
  } catch (error) {
    sessionStorage.setItem("shinextPortalMessage", humanizeError(error));
    window.location.replace("/portal/login.html");
    return;
  }

  document.querySelector("#logout-button")?.addEventListener("click", async () => {
    await logout();
    window.location.replace("/portal/login.html");
  });

  document.querySelectorAll<HTMLElement>("[data-nav-view]").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.navView));
  });

  document.querySelectorAll<HTMLElement>("[data-go-view]").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.goView));
  });

  document.querySelector("#availability-form")?.addEventListener("submit", saveProviderAvailability);
  document
    .querySelector("#provider-location-button")
    ?.addEventListener("click", saveProviderLocation);

  const supplyForm = document.querySelector<HTMLFormElement>("#supply-request-form");
  const supplyCategoryInput = document.querySelector<HTMLInputElement>("#supply-category");
  const supplyCategoryLabel = document.querySelector("#supply-category-label");
  const supplyStatus = document.querySelector<HTMLElement>("#supply-status");
  const supplySubmit = document.querySelector<HTMLButtonElement>("#supply-submit");
  const supplyLabels: Record<string, string> = {
    cleaning_products: "Productos de limpieza",
    tools: "Herramientas",
    uniform: "Uniforme",
  };

  document.querySelectorAll<HTMLElement>("[data-supply-category]").forEach((button) => {
    button.addEventListener("click", () => {
      const category = button.dataset.supplyCategory ?? "";
      if (supplyCategoryInput) supplyCategoryInput.value = category;
      if (supplyCategoryLabel) {
        supplyCategoryLabel.textContent = supplyLabels[category] ?? "Insumo";
      }
      if (supplyForm) supplyForm.hidden = false;
      setStatus(supplyStatus, "");
      supplyForm?.querySelector<HTMLInputElement>('input[name="item"]')?.focus();
    });
  });

  document.querySelector("#supply-form-close")?.addEventListener("click", () => {
    if (supplyForm) supplyForm.hidden = true;
    if (supplyCategoryInput) supplyCategoryInput.value = "";
    setStatus(supplyStatus, "");
  });

  supplyForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentUser = services?.auth.currentUser ?? null;
    if (!services || !currentUser) {
      setStatus(
        supplyStatus,
        "Las solicitudes de insumos se están migrando a Cloudflare y estarán disponibles muy pronto. Si necesitas insumos, avisa a Shinext por WhatsApp.",
        "error",
      );
      return;
    }

    const category = String(
      supplyForm.querySelector<HTMLInputElement>('input[name="category"]')?.value ?? "",
    );
    const item = String(
      supplyForm.querySelector<HTMLInputElement>('input[name="item"]')?.value ?? "",
    ).trim();
    const quantity = Number(
      supplyForm.querySelector<HTMLInputElement>('input[name="quantity"]')?.value ?? 1,
    );
    const note = String(
      supplyForm.querySelector<HTMLTextAreaElement>('textarea[name="note"]')?.value ?? "",
    ).trim();
    const photo =
      supplyForm.querySelector<HTMLInputElement>('input[name="photo"]')?.files?.[0] ?? null;

    if (supplySubmit) supplySubmit.disabled = true;
    setStatus(supplyStatus, "Enviando aviso a Compras…", "info");

    try {
      if (document.body.dataset.providerMode !== "shinext_partner") {
        throw new Error(
          "Las solicitudes de insumos están disponibles únicamente para Shinext Partners.",
        );
      }

      let requestId: string;
      if (firebaseCapabilities.functions) {
        const result = await requireCallables().createSupplyRequest({
          category,
          item,
          quantity,
          note,
        });
        const data = result.data as Record<string, unknown> | null;
        if (typeof data?.requestId !== "string" || !data.requestId) {
          throw new Error("No pudimos completar la acción.");
        }
        requestId = data.requestId;
      } else {
        const requestRef = await addDoc(collection(services.db, "supplyRequests"), {
          workerUid: currentUser.uid,
          category,
          item,
          quantity,
          note,
          status: "reported",
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        requestId = requestRef.id;
      }

      if (photo && firebaseCapabilities.storage) {
        if (photo.size > 8 * 1024 * 1024) {
          throw new Error("La foto supera el máximo de 8 MB.");
        }

        const extension = photo.name.split(".").pop()?.toLowerCase() || "jpg";
        const path = `supply-requests/${currentUser.uid}/${requestId}/evidence.${extension}`;
        await uploadBytes(storageRef(services.storage, path), photo, {
          contentType: photo.type,
        });
        await requireCallables().updateSupplyRequest({
          requestId,
          action: "attach_photo",
          photoPath: path,
        });
      }

      supplyForm.reset();
      if (supplyCategoryInput) supplyCategoryInput.value = "";
      if (supplyForm) supplyForm.hidden = true;
      setStatus(
        supplyStatus,
        "Aviso enviado. Compras Shinext podrá darle seguimiento.",
        "success",
      );
      await loadWorkerOperations(services);
    } catch (error) {
      setStatus(supplyStatus, humanizeError(error), "error");
    } finally {
      if (supplySubmit) supplySubmit.disabled = false;
    }
  });
}

if (page === "login") {
  const message = sessionStorage.getItem("shinextPortalMessage");
  if (message) {
    setStatus(document.querySelector<HTMLElement>("#login-status"), message, "error");
    sessionStorage.removeItem("shinextPortalMessage");
  }
  void initLogin();
} else if (page === "portal") {
  void initPortal();
}
