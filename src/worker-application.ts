// Shinext — registro de prestador.
//
// Fase 3 de la migración a Cloudflare (2026-12-15): la solicitud y
// sus documentos van al Worker shinext-dispatch (POST /applications),
// que valida en servidor y guarda los documentos en R2 privado. Ya no
// hay sesión anónima ni documentos diferidos: identificación
// y domicilio se piden desde el registro, como valida Aprobar.
import { errorMessage } from "./lib/format";

const form = document.querySelector<HTMLFormElement>("#worker-application-form");
const submit = document.querySelector<HTMLButtonElement>("#application-submit");
const statusBox = document.querySelector<HTMLElement>("#application-status");

const DISPATCH_API = "https://shinext-dispatch.juliiocontreras.workers.dev";
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);

function setStatus(message: string, kind = "info"): void {
  if (!statusBox) return;
  statusBox.textContent = message;
  statusBox.dataset.visible = "true";
  statusBox.dataset.kind = kind;
}

// Ubicación opcional del prestador: con ella, el dispatch lo asigna a
// servicios cercanos por distancia real; sin ella, se usa su zona escrita.
const locationButton = document.querySelector<HTMLButtonElement>(
  "#application-location-button",
);
const locationStatus = document.querySelector<HTMLElement>(
  "#application-location-status",
);
locationButton?.addEventListener("click", () => {
  if (!("geolocation" in navigator)) {
    if (locationStatus) {
      locationStatus.textContent =
        "Tu navegador no permite compartir ubicación. Puedes seguir solo con tu zona.";
    }
    return;
  }
  if (locationStatus) locationStatus.textContent = "Obteniendo tu ubicación…";
  navigator.geolocation.getCurrentPosition(
    (position) => {
      const latField = form?.elements.namedItem("lat");
      const lonField = form?.elements.namedItem("lon");
      if (latField instanceof HTMLInputElement) {
        latField.value = String(position.coords.latitude);
      }
      if (lonField instanceof HTMLInputElement) {
        lonField.value = String(position.coords.longitude);
      }
      if (locationStatus) {
        locationStatus.textContent =
          "Ubicación lista. Te asignaremos servicios más cercanos a ti.";
      }
    },
    () => {
      if (locationStatus) {
        locationStatus.textContent =
          "No pudimos obtener tu ubicación. Puedes seguir solo con tu zona.";
      }
    },
    { timeout: 10000, maximumAge: 300000 },
  );
});

function validateFile(file: File | null, label: string, required: boolean): void {
  if (!file || file.size === 0) {
    if (required) throw new Error(`Falta tu ${label}.`);
    return;
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Usa únicamente archivos PDF, JPG o PNG.");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("Cada archivo debe pesar máximo 10 MB.");
  }
}

/** Archivo de un FormData (o null si el campo viene vacío o no es archivo). */
function formFile(data: FormData, name: string): File | null {
  const value = data.get(name);
  return value instanceof File ? value : null;
}

form?.addEventListener("submit", (event) => {
  void (async () => {
    event.preventDefault();
    if (!form) return;

    if (statusBox) statusBox.dataset.visible = "false";

    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const data = new FormData(form);

    try {
      validateFile(formFile(data, "identityDocument"), "identificación oficial", true);
      validateFile(formFile(data, "addressDocument"), "comprobante de domicilio", true);
      validateFile(formFile(data, "studiesDocument"), "comprobante de estudios", false);

      if (submit) {
        submit.disabled = true;
        submit.textContent = "Enviando expediente…";
      }
      setStatus("Protegiendo tus documentos y preparando tu solicitud…");

      const response = await fetch(`${DISPATCH_API}/applications`, {
        method: "POST",
        body: data,
      });
      const result = (await response.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!response.ok || !result?.ok) {
        throw new Error(
          result?.error ||
            "No pudimos completar el envío. Revisa tu conexión e inténtalo nuevamente.",
        );
      }

      form.reset();
      setStatus(
        "Solicitud recibida. Reclutamiento Shinext revisará tu expediente y se pondrá en contacto contigo.",
        "success",
      );
    } catch (error) {
      console.error(error);
      setStatus(
        errorMessage(
          error,
          "No pudimos completar el envío. Revisa tu conexión e inténtalo nuevamente.",
        ),
        "error",
      );
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.textContent = "Enviar mi solicitud";
      }
    }
  })();
});
