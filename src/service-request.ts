// Shinext — cotizador y solicitud de servicio (puerto TS de
// assets/js/service-request.js).
//
// Flujo del marketplace: el cliente cotiza contra el Worker dispatch
// (POST /quote), acepta el precio y crea el lead (POST /leads); el Worker
// empareja la solicitud con hasta 3 prestadores por zona, disponibilidad,
// tipo de servicio, modalidad y rating (sin distancia geográfica real: no
// hay lat/lon). El espejo a Firestore (serviceRequests) es best-effort y
// usa getFirebase() perezoso: sin Firebase en Pages, el dispatch por
// Workers sigue funcionando y la solicitud se registra igual.
import { signInAnonymously } from "firebase/auth";
import { addDoc, collection, serverTimestamp } from "firebase/firestore/lite";
import { getFirebase } from "./lib/firebase-client";
import { errorMessage, localTodayISO, money, normalizePhone, readJson } from "./lib/format";
import type {
  ApiErrorBody,
  CleaningLevel,
  Frequency,
  LeadPayload,
  LeadResult,
  Quote,
  ServiceType,
  SpaceSize,
  SuppliesSource,
  TimeWindow,
} from "./lib/types";

const DISPATCH_URL = "https://shinext-dispatch.juliiocontreras.workers.dev";

const form = document.querySelector<HTMLFormElement>("#service-request-form");
const submit = document.querySelector<HTMLButtonElement>("#request-submit");
const statusBox = document.querySelector<HTMLElement>("#request-status");
const success = document.querySelector<HTMLElement>("#request-success");
const folio = document.querySelector<HTMLElement>("#request-folio");
const requestPrice = document.querySelector<HTMLElement>("#request-price");
const trackingLink = document.querySelector<HTMLAnchorElement>("#request-tracking-link");
const quoteButton = document.querySelector<HTMLButtonElement>("#quote-button");
const quotePreviewPrice = document.querySelector<HTMLElement>("#quote-preview-price");
const quotePreviewDetail = document.querySelector<HTMLElement>("#quote-preview-detail");
const quoteAcceptance = document.querySelector<HTMLElement>("#quote-acceptance");

let activeQuote: Quote | null = null;

/** Campo del formulario por nombre (input, select o textarea). */
function namedField(
  owner: HTMLFormElement,
  name: string,
): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null {
  const element = owner.elements.namedItem(name);
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element;
  }
  return null;
}

const quoteAccepted = form ? namedField(form, "quoteAccepted") : null;
const requestedDate = form ? namedField(form, "requestedDate") : null;
const serviceSelect = form ? namedField(form, "serviceType") : null;

if (requestedDate instanceof HTMLInputElement) {
  requestedDate.min = localTodayISO();
}

const requestedService = new URLSearchParams(window.location.search).get("service");
if (
  serviceSelect &&
  requestedService &&
  ["home", "airbnb", "office", "commerce", "industrial"].includes(requestedService)
) {
  serviceSelect.value = requestedService;
}

// Prestador preferido desde /proveedores/?provider=<uid>: preferencia para
// el dispatch, no garantía de asignación (depende de disponibilidad).
const preferredProviderUid =
  new URLSearchParams(window.location.search).get("provider") || "";
if (preferredProviderUid) {
  setStatus(
    "Solicitando con tu prestador preferido: si está disponible, se le dará prioridad en la asignación.",
  );
}

// Ubicación opcional del servicio: mejora la asignación por distancia real.
// Si no se comparte, el dispatch usa la zona elegida de la lista.
const locationButton = document.querySelector<HTMLButtonElement>(
  "#request-location-button",
);
const locationStatus = document.querySelector<HTMLElement>("#request-location-status");
const latField = form ? namedField(form, "lat") : null;
const lonField = form ? namedField(form, "lon") : null;
locationButton?.addEventListener("click", () => {
  if (!("geolocation" in navigator)) {
    if (locationStatus) {
      locationStatus.textContent =
        "Tu navegador no permite compartir ubicación. Puedes seguir con tu zona de la lista.";
    }
    return;
  }
  if (locationStatus) locationStatus.textContent = "Obteniendo tu ubicación…";
  navigator.geolocation.getCurrentPosition(
    (position) => {
      if (latField instanceof HTMLInputElement) {
        latField.value = String(position.coords.latitude);
      }
      if (lonField instanceof HTMLInputElement) {
        lonField.value = String(position.coords.longitude);
      }
      if (locationStatus) {
        locationStatus.textContent =
          "Ubicación lista. La asignación considerará la distancia real.";
      }
    },
    () => {
      if (locationStatus) {
        locationStatus.textContent =
          "No pudimos obtener tu ubicación. Puedes seguir con tu zona de la lista.";
      }
    },
    { timeout: 10000, maximumAge: 300000 },
  );
});

function setStatus(message: string, kind = ""): void {
  if (!statusBox) return;
  statusBox.textContent = message;
  statusBox.dataset.kind = kind;
}

interface PricingPayload {
  serviceType: string;
  cleaningLevel: string;
  spaceSize: string;
  frequency: string;
  suppliesSource: string;
}

function pricingPayload(): PricingPayload | null {
  if (!form) return null;
  return {
    serviceType: String(namedField(form, "serviceType")?.value || ""),
    cleaningLevel: String(namedField(form, "cleaningLevel")?.value || ""),
    spaceSize: String(namedField(form, "spaceSize")?.value || ""),
    frequency: String(namedField(form, "frequency")?.value || "once"),
    suppliesSource: String(namedField(form, "suppliesSource")?.value || "provider"),
  };
}

function invalidateQuote(): void {
  activeQuote = null;
  if (quoteAccepted instanceof HTMLInputElement) quoteAccepted.checked = false;
  if (quoteAcceptance) quoteAcceptance.hidden = true;
  if (quotePreviewPrice) quotePreviewPrice.textContent = "Aún no calculado";
  if (quotePreviewDetail) {
    quotePreviewDetail.textContent = "Calcula el precio antes de continuar.";
  }
  if (submit) submit.disabled = true;
}

async function loadQuote(): Promise<void> {
  const payload = pricingPayload();
  if (!payload || !form || !quoteButton) return;
  if (!payload.serviceType) {
    namedField(form, "serviceType")?.focus();
    setStatus("Selecciona el tipo de servicio para calcular el precio.", "error");
    return;
  }
  quoteButton.disabled = true;
  quoteButton.textContent = "Calculando…";
  setStatus("");
  try {
    const response = await fetch(`${DISPATCH_URL}/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const quote = await readJson<Quote & ApiErrorBody>(response);
    if (!response.ok) throw new Error(quote.error || "No pudimos calcular el precio.");
    activeQuote = quote;
    if (quotePreviewPrice) quotePreviewPrice.textContent = money(quote.clientPrice);
    if (quotePreviewDetail) {
      quotePreviewDetail.textContent =
        payload.suppliesSource === "shinext"
          ? "Incluye modalidad Shinext Partner con insumos provistos por Shinext."
          : "El prestador lleva los insumos requeridos para el servicio.";
    }
    if (quoteAcceptance) quoteAcceptance.hidden = false;
    if (quoteAccepted instanceof HTMLInputElement) quoteAccepted.checked = false;
    if (submit) submit.disabled = true;
  } catch (error) {
    invalidateQuote();
    setStatus(errorMessage(error, "No pudimos calcular el precio."), "error");
  } finally {
    quoteButton.disabled = false;
    quoteButton.textContent = "Actualizar precio";
  }
}

if (form) {
  ["serviceType", "cleaningLevel", "spaceSize", "frequency", "suppliesSource"].forEach(
    (name) => {
      namedField(form, name)?.addEventListener("change", invalidateQuote);
    },
  );
}
quoteButton?.addEventListener("click", () => void loadQuote());
quoteAccepted?.addEventListener("change", () => {
  if (submit && quoteAccepted instanceof HTMLInputElement) {
    submit.disabled = !(quoteAccepted.checked && activeQuote);
  }
});

/**
 * Espejo best-effort del lead en Firestore (colección serviceRequests).
 * Si Firebase no está disponible en Pages, solo se registra la advertencia:
 * el lead ya quedó creado en el Worker y el dispatch continúa.
 */
async function mirrorLeadToFirestore(
  payload: Omit<LeadPayload, "quoteAccepted" | "quotedClientPrice"> & {
    clientPrice: number;
    quoteConfirmed: boolean;
  },
): Promise<void> {
  try {
    const { auth, db } = await getFirebase();
    const credential = auth.currentUser
      ? { user: auth.currentUser }
      : await signInAnonymously(auth);
    await addDoc(collection(db, "serviceRequests"), {
      ownerUid: credential.user.uid,
      ...payload,
      status: "new",
      dispatchStatus: "pending",
      source: "web",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn("Shinext Firestore lead mirror unavailable.", error);
  }
}

form?.addEventListener("submit", (event) => {
  void (async () => {
    event.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    if (!activeQuote || !(quoteAccepted instanceof HTMLInputElement) || !quoteAccepted.checked) {
      setStatus("Primero revisa y acepta el precio estimado.", "error");
      return;
    }
    if (submit) submit.disabled = true;
    setStatus("Buscando disponibilidad…");
    try {
      const data = new FormData(form);
      const phone = normalizePhone(data.get("clientPhone"));
      if (phone.length < 10) {
        throw new Error("Ingresa un teléfono válido de 10 dígitos.");
      }

      const payload: LeadPayload = {
        serviceType: String(data.get("serviceType") || "") as ServiceType,
        cleaningLevel: String(data.get("cleaningLevel") || "") as CleaningLevel,
        zone: String(data.get("zone") || "").trim(),
        requestedDate: String(data.get("requestedDate") || ""),
        timeWindow: String(data.get("timeWindow") || "") as TimeWindow,
        spaceSize: String(data.get("spaceSize") || "") as SpaceSize,
        frequency: String(data.get("frequency") || "once") as Frequency,
        suppliesSource: String(data.get("suppliesSource") || "provider") as SuppliesSource,
        details: String(data.get("details") || "").trim(),
        clientName: String(data.get("clientName") || "").trim(),
        clientPhone: phone,
        clientEmail: String(data.get("clientEmail") || "").trim().toLowerCase(),
        quoteAccepted: true,
        quotedClientPrice: Number(activeQuote.clientPrice || 0),
        pricingVersion: String(activeQuote.pricingVersion || ""),
        lat: data.get("lat") ? Number(data.get("lat")) : null,
        lon: data.get("lon") ? Number(data.get("lon")) : null,
        preferredProviderUid: preferredProviderUid || undefined,
      };

      const response = await fetch(`${DISPATCH_URL}/leads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await readJson<LeadResult & ApiErrorBody>(response);
      if (!response.ok) {
        throw new Error(result.error || "No pudimos registrar la solicitud.");
      }

      void mirrorLeadToFirestore({
        serviceType: payload.serviceType,
        cleaningLevel: payload.cleaningLevel,
        zone: payload.zone,
        requestedDate: payload.requestedDate,
        timeWindow: payload.timeWindow,
        spaceSize: payload.spaceSize,
        frequency: payload.frequency,
        suppliesSource: payload.suppliesSource,
        details: payload.details,
        clientName: payload.clientName,
        clientPhone: payload.clientPhone,
        clientEmail: payload.clientEmail,
        clientPrice: Number(result.clientPrice || payload.quotedClientPrice || 0),
        pricingVersion: payload.pricingVersion,
        quoteConfirmed: true,
      });

      form.hidden = true;
      if (success) success.hidden = false;
      if (folio) {
        folio.textContent = result.folio || String(result.id || "").slice(0, 8).toUpperCase();
      }
      if (requestPrice && Number(result.clientPrice || 0) > 0) {
        requestPrice.textContent = money(result.clientPrice);
      }
      if (trackingLink && result.trackingToken) {
        trackingLink.href = `/seguimiento/?token=${encodeURIComponent(result.trackingToken)}`;
      }
      const successText = success?.querySelector("p");
      if (successText && Number(result.matched || 0) > 0) {
        successText.insertAdjacentText(
          "beforeend",
          ` Encontramos ${result.matched} prestador(es) compatibles para iniciar la asignación.`,
        );
      }
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({
        event: "service_request_created",
        service_type: payload.serviceType,
        matched: Number(result.matched || 0),
      });
    } catch (error) {
      console.error(error);
      setStatus(
        errorMessage(error, "No pudimos registrar la solicitud. Intenta nuevamente."),
        "error",
      );
      if (submit) submit.disabled = false;
    }
  })();
});
