// Shinext — seguimiento de solicitud por token (puerto TS de
// assets/js/request-tracking.js).
//
// Todo el seguimiento vive en el Worker dispatch (GET /track/:token y
// POST /track/:token/confirm-service, /needs-reschedule, /confirm-next,
// /skip-next, /recurrence, /repeat y /rating). No usa Firebase: el
// cliente confirma el servicio, reprograma, califica al prestador,
// repite el servicio y pausa/reactiva la recurrencia contra el Worker.
import { errorMessage, escapeHtml, localTodayISO, money, readJson } from "./lib/format";
import {
  SERVICE_LABELS,
  TIME_LABELS,
  type ApiErrorBody,
  type TrackedLead,
} from "./lib/types";

const DISPATCH_URL = "https://shinext-dispatch.juliiocontreras.workers.dev";
const params = new URLSearchParams(window.location.search);
const token = params.get("token") || "";

const loading = document.querySelector<HTMLElement>("#tracking-loading");
const result = document.querySelector<HTMLElement>("#tracking-result");
const errorBox = document.querySelector<HTMLElement>("#tracking-error");
const providerCard = document.querySelector<HTMLElement>("#tracking-provider");
const providerName = document.querySelector<HTMLElement>("#tracking-provider-name");
const providerRating = document.querySelector<HTMLElement>("#tracking-provider-rating");
const ratingForm = document.querySelector<HTMLFormElement>("#rating-form");
const ratingStatus = document.querySelector<HTMLElement>("#rating-status");
const recurrenceControls = document.querySelector<HTMLElement>("#recurrence-controls");
const recurrenceLabel = document.querySelector<HTMLElement>("#recurrence-label");
const recurrenceHelper = document.querySelector<HTMLElement>("#recurrence-helper");
const recurrenceToggle = document.querySelector<HTMLButtonElement>("#recurrence-toggle");
const repeatForm = document.querySelector<HTMLFormElement>("#repeat-service-form");
const repeatStatus = document.querySelector<HTMLElement>("#repeat-status");
const nextServiceCard = document.querySelector<HTMLElement>("#next-service-card");
const nextServiceDate = document.querySelector<HTMLElement>("#next-service-date");
const confirmNextService = document.querySelector<HTMLButtonElement>("#confirm-next-service");
const skipNextService = document.querySelector<HTMLButtonElement>("#skip-next-service");
const nextServiceStatus = document.querySelector<HTMLElement>("#next-service-status");
const serviceConfirmationCard = document.querySelector<HTMLElement>(
  "#service-confirmation-card",
);
const confirmServiceButton = document.querySelector<HTMLButtonElement>("#confirm-service");
const rescheduleButton = document.querySelector<HTMLButtonElement>("#needs-reschedule");
const serviceConfirmationHelper = document.querySelector<HTMLElement>(
  "#service-confirmation-helper",
);
const serviceConfirmationStatus = document.querySelector<HTMLElement>(
  "#service-confirmation-status",
);
const providerDecisionCard = document.querySelector<HTMLElement>(
  "#provider-decision-card",
);
const providerDecisionHelper = document.querySelector<HTMLElement>(
  "#provider-decision-helper",
);
const acceptProviderButton = document.querySelector<HTMLButtonElement>(
  "#accept-provider",
);
const declineProviderButton = document.querySelector<HTMLButtonElement>(
  "#decline-provider",
);
const providerDecisionStatus = document.querySelector<HTMLElement>(
  "#provider-decision-status",
);

let currentTracking: TrackedLead | null = null;

const order = ["pending", "assigned", "confirmed", "in_progress", "completed"];

/** Respuesta de las acciones POST sobre /track/:token. */
interface TrackActionBody extends ApiErrorBody {
  folio?: string;
  clientPrice?: number;
  trackingToken?: string;
  next_suggested_date?: string;
  client_provider_decision?: string;
  status?: string;
  matched?: number;
  needsOperations?: boolean;
  message?: string;
}

function setText(element: HTMLElement | null, text: string): void {
  if (element) element.textContent = text;
}

function showError(): void {
  if (loading) loading.hidden = true;
  if (result) result.hidden = true;
  if (errorBox) errorBox.hidden = false;
}

async function load(): Promise<void> {
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    showError();
    return;
  }
  try {
    const response = await fetch(`${DISPATCH_URL}/track/${encodeURIComponent(token)}`, {
      cache: "no-store",
    });
    const data = await readJson<TrackedLead & ApiErrorBody>(response);
    if (!response.ok) throw new Error(data.error || "Not found");

    setText(
      document.querySelector<HTMLElement>("#tracking-status"),
      data.statusLabel || "Solicitud recibida",
    );
    setText(
      document.querySelector<HTMLElement>("#tracking-service"),
      SERVICE_LABELS[data.service_type as keyof typeof SERVICE_LABELS] ||
        data.service_type ||
        "Servicio de limpieza",
    );
    setText(document.querySelector<HTMLElement>("#tracking-zone"), data.zone || "Por confirmar");
    setText(
      document.querySelector<HTMLElement>("#tracking-date"),
      data.requested_date || "Por confirmar",
    );
    setText(
      document.querySelector<HTMLElement>("#tracking-time"),
      TIME_LABELS[data.time_window as keyof typeof TIME_LABELS] ||
        data.time_window ||
        "Por confirmar",
    );
    setText(
      document.querySelector<HTMLElement>("#tracking-price"),
      Number(data.client_price || 0) > 0 ? money(data.client_price) : "Por confirmar",
    );
    if (data.provider_name && providerCard) {
      providerCard.hidden = false;
      setText(providerName, data.provider_name);
      // Sin estrella como icono: la calificación se muestra como texto "4.8 / 5".
      setText(
        providerRating,
        Number(data.provider_rating || 0) > 0
          ? `${Number(data.provider_rating).toFixed(1)} / 5 · ${Number(data.provider_completed_services || 0)} servicio(s) calificado(s)`
          : "Prestador verificado · sin calificaciones todavía",
      );
    }
    // Decisión sobre el prestador: solo con prestador asignado y servicio
    // aún no iniciado. Si ya lo aceptó, se muestra como confirmado.
    if (providerDecisionCard) {
      const canDecide =
        Boolean(data.provider_name) &&
        ["assigned", "confirmed"].includes(data.status) &&
        data.client_provider_decision !== "accepted";
      providerDecisionCard.hidden = !canDecide;
      if (canDecide) {
        setText(
          providerDecisionHelper,
          Number(data.declined_count || 0) > 0
            ? `Ya descartaste ${data.declined_count} prestador(es) en esta solicitud. Puedes aceptar este o buscar otro.`
            : "Si lo aceptas, el servicio queda confirmado con él. Si lo descartas, buscamos otro prestador disponible.",
        );
        if (acceptProviderButton) acceptProviderButton.hidden = false;
        if (declineProviderButton) declineProviderButton.hidden = false;
        setText(providerDecisionStatus, "");
      }
    }
    if (ratingForm) {
      ratingForm.hidden = !(data.status === "completed" && !data.rating_submitted);
      if (data.rating_submitted) {
        setText(ratingStatus, "Gracias. Tu calificación ya fue registrada.");
      }
    }
    currentTracking = data;
    const canConfirmService = ["assigned", "confirmed"].includes(data.status);
    if (serviceConfirmationCard) {
      serviceConfirmationCard.hidden = !canConfirmService;
      if (canConfirmService) {
        const confirmation = data.client_confirmation_status || "pending";
        setText(
          serviceConfirmationHelper,
          confirmation === "confirmed"
            ? "Tu asistencia ya está confirmada."
            : confirmation === "needs_reschedule"
              ? "Operaciones ya fue notificado de que necesitas cambiar la fecha."
              : "Confirma para que Operaciones y tu prestador sepan que todo sigue en pie.",
        );
        if (confirmServiceButton) confirmServiceButton.hidden = confirmation === "confirmed";
        if (rescheduleButton) rescheduleButton.hidden = confirmation === "needs_reschedule";
      }
    }
    const recurring = Boolean(data.frequency) && data.frequency !== "once";
    const canConfirmNext =
      recurring &&
      data.status === "completed" &&
      data.recurrence_status === "active" &&
      Boolean(data.next_suggested_date);
    if (nextServiceCard) {
      nextServiceCard.hidden = !canConfirmNext;
      if (canConfirmNext) {
        setText(nextServiceDate, data.next_suggested_date ?? "");
        setText(
          nextServiceStatus,
          data.recurrence_confirmation_status === "skipped"
            ? "La fecha anterior fue omitida. Esta es la siguiente sugerencia."
            : "",
        );
      }
    }
    if (recurrenceControls) {
      recurrenceControls.hidden = !recurring;
      if (recurring) {
        const active = data.recurrence_status !== "paused";
        setText(recurrenceLabel, active ? "Plan activo" : "Plan pausado");
        setText(
          recurrenceHelper,
          active
            ? "La recurrencia sigue activa. Puedes pausarla cuando quieras."
            : "No se generarán nuevas solicitudes recurrentes mientras esté pausado.",
        );
        if (recurrenceToggle) {
          recurrenceToggle.textContent = active
            ? "Pausar recurrencia"
            : "Reactivar recurrencia";
          recurrenceToggle.dataset.nextStatus = active ? "paused" : "active";
        }
      }
    }
    if (repeatForm) {
      repeatForm.hidden = data.status !== "completed";
      const dateInput = repeatForm.elements.namedItem("requestedDate");
      if (dateInput instanceof HTMLInputElement && !dateInput.min) {
        dateInput.min = localTodayISO();
      }
    }

    const currentIndex = Math.max(0, order.indexOf(data.status));
    document.querySelectorAll<HTMLElement>("[data-step]").forEach((step, index) => {
      step.classList.toggle("active", index <= currentIndex);
      step.classList.toggle("current", index === currentIndex);
    });

    if (loading) loading.hidden = true;
    if (result) result.hidden = false;
  } catch {
    showError();
  }
}

async function postTrackAction(
  action: string,
  body: Record<string, unknown>,
): Promise<TrackActionBody> {
  const response = await fetch(
    `${DISPATCH_URL}/track/${encodeURIComponent(token)}/${action}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const parsed = await readJson<TrackActionBody>(response);
  if (!response.ok) {
    throw new Error(parsed.error || "No pudimos completar la acción.");
  }
  return parsed;
}

confirmServiceButton?.addEventListener("click", () => {
  void (async () => {
    if (!confirmServiceButton || !rescheduleButton) return;
    confirmServiceButton.disabled = true;
    rescheduleButton.disabled = true;
    setText(serviceConfirmationStatus, "Confirmando servicio…");
    try {
      await postTrackAction("confirm-service", {});
      setText(serviceConfirmationStatus, "Servicio confirmado.");
      await load();
    } catch (error) {
      setText(serviceConfirmationStatus, errorMessage(error, "No pudimos confirmar el servicio."));
    } finally {
      confirmServiceButton.disabled = false;
      rescheduleButton.disabled = false;
    }
  })();
});

rescheduleButton?.addEventListener("click", () => {
  void (async () => {
    if (!confirmServiceButton || !rescheduleButton) return;
    confirmServiceButton.disabled = true;
    rescheduleButton.disabled = true;
    setText(serviceConfirmationStatus, "Avisando a Operaciones…");
    try {
      await postTrackAction("needs-reschedule", {});
      setText(serviceConfirmationStatus, "Listo. Operaciones revisará el cambio de fecha.");
      await load();
    } catch (error) {
      setText(
        serviceConfirmationStatus,
        errorMessage(error, "No pudimos registrar la solicitud de cambio."),
      );
    } finally {
      confirmServiceButton.disabled = false;
      rescheduleButton.disabled = false;
    }
  })();
});

acceptProviderButton?.addEventListener("click", () => {
  void (async () => {
    if (!acceptProviderButton || !declineProviderButton) return;
    acceptProviderButton.disabled = true;
    declineProviderButton.disabled = true;
    setText(providerDecisionStatus, "Confirmando prestador…");
    try {
      await postTrackAction("accept-provider", {});
      setText(providerDecisionStatus, "Prestador aceptado. El servicio queda confirmado con él.");
      await load();
    } catch (error) {
      setText(
        providerDecisionStatus,
        errorMessage(error, "No pudimos registrar tu aceptación."),
      );
    } finally {
      acceptProviderButton.disabled = false;
      declineProviderButton.disabled = false;
    }
  })();
});

declineProviderButton?.addEventListener("click", () => {
  void (async () => {
    if (!acceptProviderButton || !declineProviderButton) return;
    if (
      !window.confirm(
        "¿Descartar a este prestador? Buscaremos otro prestador disponible para tu servicio.",
      )
    ) {
      return;
    }
    acceptProviderButton.disabled = true;
    declineProviderButton.disabled = true;
    setText(providerDecisionStatus, "Buscando otro prestador…");
    try {
      const body = await postTrackAction("decline-provider", {});
      setText(
        providerDecisionStatus,
        body.message ||
          "Prestador descartado. Estamos buscando otro prestador disponible.",
      );
      await load();
    } catch (error) {
      setText(
        providerDecisionStatus,
        errorMessage(error, "No pudimos descartar al prestador."),
      );
    } finally {
      acceptProviderButton.disabled = false;
      declineProviderButton.disabled = false;
    }
  })();
});

confirmNextService?.addEventListener("click", () => {
  void (async () => {
    if (!confirmNextService || !skipNextService || !nextServiceStatus) return;
    confirmNextService.disabled = true;
    skipNextService.disabled = true;
    nextServiceStatus.textContent = "Confirmando siguiente servicio…";
    try {
      const body = await postTrackAction("confirm-next", {});
      nextServiceStatus.innerHTML = `Siguiente servicio creado: <strong>${escapeHtml(body.folio || "")}</strong> · ${money(body.clientPrice)}.`;
      if (body.trackingToken) {
        const link = document.createElement("a");
        link.href = `/seguimiento/?token=${encodeURIComponent(body.trackingToken)}`;
        link.textContent = " Ver siguiente servicio";
        nextServiceStatus.appendChild(link);
      }
      confirmNextService.hidden = true;
      skipNextService.hidden = true;
    } catch (error) {
      nextServiceStatus.textContent = errorMessage(
        error,
        "No pudimos confirmar el siguiente servicio.",
      );
      confirmNextService.disabled = false;
      skipNextService.disabled = false;
    }
  })();
});

skipNextService?.addEventListener("click", () => {
  void (async () => {
    if (!confirmNextService || !skipNextService) return;
    confirmNextService.disabled = true;
    skipNextService.disabled = true;
    setText(nextServiceStatus, "Calculando la siguiente fecha…");
    try {
      const body = await postTrackAction("skip-next", {});
      setText(nextServiceDate, body.next_suggested_date || "—");
      setText(
        nextServiceStatus,
        "Fecha omitida. Te mostramos la siguiente opción del plan.",
      );
    } catch (error) {
      setText(nextServiceStatus, errorMessage(error, "No pudimos omitir esta fecha."));
    } finally {
      confirmNextService.disabled = false;
      skipNextService.disabled = false;
    }
  })();
});

recurrenceToggle?.addEventListener("click", () => {
  void (async () => {
    if (!recurrenceToggle) return;
    const nextStatus = recurrenceToggle.dataset.nextStatus;
    if (!nextStatus) return;
    recurrenceToggle.disabled = true;
    recurrenceToggle.textContent = "Actualizando…";
    try {
      await postTrackAction("recurrence", { status: nextStatus });
      await load();
    } catch (error) {
      setText(recurrenceHelper, errorMessage(error, "No pudimos actualizar la recurrencia."));
      recurrenceToggle.textContent =
        nextStatus === "paused" ? "Pausar recurrencia" : "Reactivar recurrencia";
    } finally {
      recurrenceToggle.disabled = false;
    }
  })();
});

repeatForm?.addEventListener("submit", (event) => {
  void (async () => {
    event.preventDefault();
    if (!repeatForm || !repeatStatus) return;
    const data = new FormData(repeatForm);
    const requestedDate = String(data.get("requestedDate") || "");
    const timeWindow = String(data.get("timeWindow") || "");
    const preferSameProvider = data.get("preferSameProvider") === "on";
    const button = repeatForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (button) button.disabled = true;
    repeatStatus.textContent = "Buscando disponibilidad…";
    try {
      const body = await postTrackAction("repeat", {
        requestedDate,
        timeWindow,
        preferSameProvider,
      });
      repeatStatus.innerHTML = `Nueva solicitud creada: <strong>${escapeHtml(body.folio || "")}</strong>. Precio: <strong>${money(body.clientPrice)}</strong>.`;
      if (body.trackingToken) {
        const link = document.createElement("a");
        link.href = `/seguimiento/?token=${encodeURIComponent(body.trackingToken)}`;
        link.textContent = " Ver nueva solicitud";
        repeatStatus.appendChild(link);
      }
      repeatForm
        .querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
          "input,select,button",
        )
        .forEach((node) => {
          node.disabled = true;
        });
    } catch (error) {
      repeatStatus.textContent = errorMessage(error, "No pudimos repetir el servicio.");
      if (button) button.disabled = false;
    }
  })();
});

ratingForm?.addEventListener("submit", (event) => {
  void (async () => {
    event.preventDefault();
    if (!ratingForm || !ratingStatus) return;
    const formData = new FormData(ratingForm);
    const rating = Number(formData.get("rating") || 0);
    const comment = String(formData.get("comment") || "").trim();
    const button = ratingForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (rating < 1 || rating > 5) {
      ratingStatus.textContent = "Selecciona una calificación de 1 a 5.";
      return;
    }
    if (button) button.disabled = true;
    ratingStatus.textContent = "Guardando tu calificación…";
    try {
      await postTrackAction("rating", { rating, comment });
      ratingStatus.textContent = "Gracias. Tu calificación quedó registrada.";
      ratingForm
        .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
          "input,textarea,button",
        )
        .forEach((node) => {
          node.disabled = true;
        });
      await load();
    } catch (error) {
      ratingStatus.textContent = errorMessage(
        error,
        "No pudimos guardar tu calificación.",
      );
      if (button) button.disabled = false;
    }
  })();
});

void load();
