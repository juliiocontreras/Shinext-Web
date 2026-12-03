// Shinext — búsqueda pública de prestadores (paso 2 del marketplace).
//
// Lista solo perfiles activos y solo datos públicos (nombre, zona, tipos,
// rating, servicios realizados, distancia si ambas ubicaciones se conocen).
// Nunca se muestran teléfono ni correo del prestador. Sin resultados no se
// inventan perfiles: se muestra el estado vacío con la opción de solicitar.
import { errorMessage, escapeHtml, readJson } from "./lib/format";
import {
  SERVICE_LABELS,
  type ApiErrorBody,
  type ProvidersResponse,
  type PublicProvider,
} from "./lib/types";

const DISPATCH_URL = "https://shinext-dispatch.juliiocontreras.workers.dev";

const form = document.querySelector<HTMLFormElement>("#providers-search-form");
const list = document.querySelector<HTMLElement>("#providers-list");
const loading = document.querySelector<HTMLElement>("#providers-loading");
const empty = document.querySelector<HTMLElement>("#providers-empty");
const errorBox = document.querySelector<HTMLElement>("#providers-error");
const count = document.querySelector<HTMLElement>("#providers-count");
const locationButton = document.querySelector<HTMLButtonElement>(
  "#providers-location-button",
);
const locationStatus = document.querySelector<HTMLElement>("#providers-location-status");

let clientLat: number | null = null;
let clientLon: number | null = null;

function setText(element: HTMLElement | null, text: string): void {
  if (element) element.textContent = text;
}

function serviceLabel(value: string): string {
  if (value === "all") return "Todos los servicios";
  return SERVICE_LABELS[value as keyof typeof SERVICE_LABELS] || value;
}

function renderProviders(providers: PublicProvider[]): void {
  if (!list) return;
  if (!providers.length) {
    list.hidden = true;
    if (empty) empty.hidden = false;
    setText(count, "");
    return;
  }
  if (empty) empty.hidden = true;
  list.hidden = false;
  setText(
    count,
    `${providers.length} prestador(es) disponible(s)${clientLat != null ? " · ordenados por distancia" : ""}`,
  );
  list.innerHTML = providers
    .map((provider) => {
      const rating =
        provider.rating > 0
          ? `${provider.rating.toFixed(1)} / 5 · ${provider.completedServices} servicio(s) calificado(s)`
          : "Prestador verificado · sin calificaciones todavía";
      const distance =
        provider.distanceKm != null
          ? ` · a ${provider.distanceKm.toFixed(1)} km de ti`
          : provider.hasLocation
            ? ""
            : " · distancia por zona";
      return `<article class="provider-card">
      <div class="provider-card-top">
        <h2>${escapeHtml(provider.displayName)}</h2>
        <span class="provider-mode">${provider.serviceMode === "shinext_partner" ? "Shinext Partner" : "Independiente"}</span>
      </div>
      <p class="provider-meta"><strong>${escapeHtml(rating)}</strong> · Zona ${escapeHtml(provider.zone || "Saltillo")}${escapeHtml(distance)}</p>
      <div class="provider-types">${provider.serviceTypes.map((type) => `<span>${escapeHtml(serviceLabel(type))}</span>`).join("")}</div>
      <div class="provider-actions">
        <a href="/solicitar/?provider=${encodeURIComponent(provider.id)}">Solicitar con este prestador</a>
        <a href="/solicitar/">Solicitar limpieza</a>
      </div>
    </article>`;
    })
    .join("");
}

async function load(): Promise<void> {
  if (loading) loading.hidden = false;
  if (list) list.hidden = true;
  if (empty) empty.hidden = true;
  if (errorBox) errorBox.hidden = true;
  try {
    const data = new FormData(form ?? undefined);
    const params = new URLSearchParams();
    const service = String(data.get("service") || "");
    const zone = String(data.get("zone") || "").trim();
    if (service) params.set("service", service);
    if (zone) params.set("zone", zone);
    if (clientLat != null && clientLon != null) {
      params.set("lat", String(clientLat));
      params.set("lon", String(clientLon));
    }
    const query = params.toString();
    const response = await fetch(
      `${DISPATCH_URL}/providers${query ? `?${query}` : ""}`,
      { cache: "no-store" },
    );
    const body = await readJson<ProvidersResponse & ApiErrorBody>(response);
    if (!response.ok) throw new Error(body.error || "No pudimos cargar los prestadores.");
    if (loading) loading.hidden = true;
    renderProviders(body.providers || []);
  } catch (error) {
    console.error(error);
    if (loading) loading.hidden = true;
    if (errorBox) errorBox.hidden = false;
    setText(count, errorMessage(error, "No pudimos cargar los prestadores."));
  }
}

locationButton?.addEventListener("click", () => {
  if (!("geolocation" in navigator)) {
    setText(locationStatus, "Tu navegador no permite compartir ubicación. Puedes buscar por zona.");
    return;
  }
  setText(locationStatus, "Obteniendo tu ubicación…");
  navigator.geolocation.getCurrentPosition(
    (position) => {
      clientLat = position.coords.latitude;
      clientLon = position.coords.longitude;
      setText(
        locationStatus,
        "Ubicación lista. Los resultados se ordenan por distancia real.",
      );
      void load();
    },
    () => {
      setText(
        locationStatus,
        "No pudimos obtener tu ubicación. Puedes buscar por zona.",
      );
    },
    { timeout: 10000, maximumAge: 300000 },
  );
});

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  void load();
});

// Filtros iniciales desde la URL (?service=home&zone=Centro).
const initial = new URLSearchParams(window.location.search);
const serviceField = form?.elements.namedItem("service");
if (serviceField instanceof HTMLSelectElement && initial.get("service")) {
  serviceField.value = initial.get("service") ?? "";
}
const zoneField = form?.elements.namedItem("zone");
if (
  (zoneField instanceof HTMLInputElement ||
    zoneField instanceof HTMLSelectElement) &&
  initial.get("zone")
) {
  zoneField.value = initial.get("zone") ?? "";
}

void load();
