// Shinext — registro de prestador (puerto TS de
// assets/js/worker-application.js).
//
// El expediente del prestador vive en Firebase: la solicitud se guarda en
// Firestore (workerApplications) y los documentos en Storage. A diferencia
// del cotizador y el seguimiento (Workers + D1, sin Firebase), este flujo
// SÍ necesita Firebase: si getFirebase() rechaza en Cloudflare Pages, el
// formulario muestra el error en vez de una pantalla en blanco y no se
// envía nada a medias. La inicialización es perezosa (dentro del submit),
// nunca en el top-level del módulo.
//
// En el plan Spark, Functions y Storage están desactivados en producción:
// si firebaseCapabilities.storage es false, la sección de documentos se
// oculta, los inputs de archivo se deshabilitan y el perfil se crea con
// documentsPending: true para completar la verificación después.
import { signInAnonymously, type Auth, type User } from "firebase/auth";
import {
  collection,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore/lite";
import { ref, uploadBytes, type FirebaseStorage } from "firebase/storage";
import { firebaseCapabilities, getFirebase } from "./lib/firebase-client";
import { errorMessage } from "./lib/format";
import type { ServiceMode, WorkerApplication, WorkerDocumentRef } from "./lib/types";

const form = document.querySelector<HTMLFormElement>("#worker-application-form");
const submit = document.querySelector<HTMLButtonElement>("#application-submit");
const statusBox = document.querySelector<HTMLElement>("#application-status");

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png"]);

function setStatus(message: string, kind = "info"): void {
  if (!statusBox) return;
  statusBox.textContent = message;
  statusBox.dataset.visible = "true";
  statusBox.dataset.kind = kind;
}

if (!firebaseCapabilities.storage) {
  const documentsSection = document.querySelector<HTMLElement>("#documents-section");
  if (documentsSection) documentsSection.hidden = true;
  document.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((input) => {
    input.required = false;
    input.disabled = true;
  });
  setTimeout(() => {
    setStatus(
      "Puedes crear tu perfil ahora. La carga de documentos quedará pendiente para una etapa posterior de verificación.",
      "info",
    );
  }, 0);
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

function validateFile(file: File | null, required: boolean): void {
  if (!file && required) {
    throw new Error("Falta un documento obligatorio.");
  }
  if (!file) return;
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Usa únicamente archivos PDF, JPG o PNG.");
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("Cada archivo debe pesar máximo 10 MB.");
  }
}

async function getApplicantUser(auth: Auth): Promise<User> {
  if (auth.currentUser) return auth.currentUser;
  const credential = await signInAnonymously(auth);
  return credential.user;
}

async function uploadDocument(
  storage: FirebaseStorage,
  applicationId: string,
  type: string,
  file: File | null,
  ownerUid: string,
): Promise<WorkerDocumentRef | null> {
  if (!file) return null;

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100);
  const storageRef = ref(
    storage,
    `worker-applications/${applicationId}/${type}/${Date.now()}-${safeName}`,
  );

  await uploadBytes(storageRef, file, {
    contentType: file.type,
    customMetadata: {
      ownerUid,
      applicationId,
      documentType: type,
    },
  });

  return {
    path: storageRef.fullPath,
    name: file.name,
    contentType: file.type,
    size: file.size,
  };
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
    const identityFile = formFile(data, "identityDocument");
    const addressFile = formFile(data, "addressDocument");
    const studiesRaw = formFile(data, "studiesDocument");
    const studiesFile = studiesRaw?.size ? studiesRaw : null;

    try {
      if (firebaseCapabilities.storage) {
        validateFile(identityFile, true);
        validateFile(addressFile, true);
        validateFile(studiesFile, false);
      }

      if (submit) {
        submit.disabled = true;
        submit.textContent = "Enviando expediente…";
      }
      setStatus("Protegiendo tus documentos y preparando tu solicitud…");

      // Firebase perezoso: si no está configurado en Pages, esto rechaza
      // con FirebaseUnavailableError y se muestra el error sin enviar nada.
      const { auth, db, storage } = await getFirebase();
      const user = await getApplicantUser(auth);
      const applicationRef = doc(collection(db, "workerApplications"));

      const serviceMode = String(data.get("serviceMode") || "independent") as ServiceMode;
      const baseApplication: WorkerApplication & {
        createdAt: unknown;
        updatedAt: unknown;
      } = {
        ownerUid: user.uid,
        fullName: String(data.get("fullName") || "").trim(),
        email: String(data.get("email") || "").trim().toLowerCase(),
        phone: String(data.get("phone") || "").trim(),
        zone: String(data.get("zone") || "").trim(),
        experience: String(data.get("experience") || ""),
        availability: String(data.get("availability") || ""),
        serviceMode,
        hasOwnSupplies: serviceMode === "independent",
        status: "received",
        documentsPending: true,
        lat: data.get("lat") ? Number(data.get("lat")) : null,
        lon: data.get("lon") ? Number(data.get("lon")) : null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await setDoc(applicationRef, baseApplication);

      if (firebaseCapabilities.storage) {
        const [identity, address, studies] = await Promise.all([
          uploadDocument(storage, applicationRef.id, "identity", identityFile, user.uid),
          uploadDocument(storage, applicationRef.id, "address", addressFile, user.uid),
          uploadDocument(storage, applicationRef.id, "studies", studiesFile, user.uid),
        ]);

        await updateDoc(applicationRef, {
          documents: {
            identity,
            address,
            studies,
          },
          documentsPending: false,
          updatedAt: serverTimestamp(),
        });
      }

      form.reset();
      setStatus(
        firebaseCapabilities.storage
          ? "Solicitud recibida. Reclutamiento Shinext revisará tu expediente y se pondrá en contacto contigo."
          : "Perfil recibido. Reclutamiento Shinext revisará tus datos y te indicará cómo completar la verificación documental.",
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
