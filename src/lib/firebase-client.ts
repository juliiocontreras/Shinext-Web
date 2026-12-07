// Cliente Firebase para el frontend Shinext (TypeScript).
//
// CAMBIO CLAVE PARA CLOUDFLARE PAGES: el original cargaba la configuración
// desde /__/firebase/init.json en el top-level del módulo. Ese endpoint
// SOLO existe en Firebase Hosting, así que en Pages el import rompía TODA
// la página que lo usaba (solicitar, portal, CRM, trabaja).
//
// Ahora la inicialización es perezosa: getFirebase() resuelve los servicios
// cuando hay configuración y rechaza con FirebaseUnavailableError cuando no
// la hay. El flujo central del marketplace (cotizador + dispatch +
// seguimiento) vive en Workers Cloudflare + D1 y NO depende de Firebase, así
// que la web pública funciona en Pages sin él. El espejo a Firestore es
// best-effort. Portal y CRM muestran un aviso claro en vez de una pantalla
// en blanco cuando Firebase no está configurado.
//
// Para activar Firebase en Pages (decisión de Julio, pendiente): definir la
// configuración pública del proyecto shinex-e0c1f en el build con variables
// VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID,
// VITE_FIREBASE_STORAGE_BUCKET y VITE_FIREBASE_APP_ID, o servir
// /__/firebase/init.json. La apiKey web de Firebase es pública por diseño;
// lo que NUNCA va en el frontend son llaves de servicio o secretos.
import type { FirebaseApp } from "firebase/app";
import type { Auth, GoogleAuthProvider, User, UserCredential } from "firebase/auth";
import type { Firestore } from "firebase/firestore/lite";
import type { Functions } from "firebase/functions";
import type { FirebaseStorage } from "firebase/storage";
import type { FirebaseConfig } from "./types";

export class FirebaseUnavailableError extends Error {
  constructor(message = "Firebase no está configurado en este despliegue.") {
    super(message);
    this.name = "FirebaseUnavailableError";
  }
}

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  storage: FirebaseStorage;
  functions: Functions;
}

const isLocal =
  typeof window !== "undefined" &&
  ["localhost", "127.0.0.1"].includes(window.location.hostname);

const localConfig: FirebaseConfig = {
  apiKey: "demo",
  authDomain: "demo-shinext-local.firebaseapp.com",
  projectId: "demo-shinext-local",
  storageBucket: "demo-shinext-local.appspot.com",
  appId: "1:123456789:web:demo-shinext-local",
};

const requestedCapabilities =
  (typeof window !== "undefined" && window.SHINEXT_FIREBASE_CAPABILITIES) || {};

/** En Spark (plan gratuito) Functions y Storage están desactivados en prod. */
export const firebaseCapabilities = Object.freeze({
  functions: isLocal || requestedCapabilities.functions === true,
  storage: isLocal || requestedCapabilities.storage === true,
});

function envConfig(): FirebaseConfig | null {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const authDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const storageBucket = import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;
  if (!apiKey || !authDomain || !projectId || !storageBucket || !appId) return null;
  return { apiKey, authDomain, projectId, storageBucket, appId };
}

async function loadFirebaseConfig(): Promise<FirebaseConfig> {
  if (isLocal) return localConfig;
  if (typeof window !== "undefined" && window.SHINEXT_FIREBASE_CONFIG) {
    return window.SHINEXT_FIREBASE_CONFIG;
  }
  const fromEnv = envConfig();
  if (fromEnv) return fromEnv;
  // Solo existe en Firebase Hosting; en Pages responde 404 y se degrada.
  const response = await fetch("/__/firebase/init.json", {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw new FirebaseUnavailableError(
      "Firebase no está configurado en este despliegue. " +
        "El Portal y el CRM necesitan la configuración pública de Firebase (ver docs/cloudflare-pages.md).",
    );
  }
  // En Pages, /__/firebase/init.json NO existe: el fallback sirve index.html
  // con 200, así que response.json() revienta con un SyntaxError crudo
  // ("JSON.parse: unexpected character…") que llegaba tal cual a la pantalla
  // del Portal/CRM. Un JSON inválido es también "Firebase no configurado".
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new FirebaseUnavailableError(
      "Firebase no está configurado en este despliegue. " +
        "El Portal y el CRM necesitan la configuración pública de Firebase (ver docs/cloudflare-pages.md).",
    );
  }
  if (!parsed || typeof parsed !== "object" || !("apiKey" in parsed) || !("projectId" in parsed)) {
    throw new FirebaseUnavailableError(
      "Firebase no está configurado en este despliegue. " +
        "El Portal y el CRM necesitan la configuración pública de Firebase (ver docs/cloudflare-pages.md).",
    );
  }
  return parsed as FirebaseConfig;
}

let servicesPromise: Promise<FirebaseServices> | null = null;

/** Inicializa Firebase una sola vez; rechaza si no hay configuración. */
export function getFirebase(): Promise<FirebaseServices> {
  if (!servicesPromise) {
    servicesPromise = (async (): Promise<FirebaseServices> => {
      const firebaseConfig = await loadFirebaseConfig();
      const [appSdk, authSdk, firestoreSdk, functionsSdk, storageSdk] =
        await Promise.all([
          import("firebase/app"),
          import("firebase/auth"),
          import("firebase/firestore/lite"),
          import("firebase/functions"),
          import("firebase/storage"),
        ]);
      const app = appSdk.initializeApp(firebaseConfig);
      const auth = authSdk.getAuth(app);
      const db = firestoreSdk.getFirestore(app);
      const storage = storageSdk.getStorage(app);
      const functions = functionsSdk.getFunctions(app, "us-central1");
      if (isLocal && !window.__SHINEXT_FIREBASE_EMULATORS_CONNECTED__) {
        authSdk.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
        firestoreSdk.connectFirestoreEmulator(db, "127.0.0.1", 8080);
        functionsSdk.connectFunctionsEmulator(functions, "127.0.0.1", 5001);
        storageSdk.connectStorageEmulator(storage, "127.0.0.1", 9199);
        window.__SHINEXT_FIREBASE_EMULATORS_CONNECTED__ = true;
      }
      return { app, auth, db, storage, functions };
    })();
    // Si falla, permitir un reintento posterior en vez de cachear el error.
    servicesPromise.catch(() => {
      servicesPromise = null;
    });
  }
  return servicesPromise;
}

// ---------------------------------------------------------------------------
// Acceso con Google y recuperación de contraseña.
// ---------------------------------------------------------------------------
// OJO — el proveedor de Google tiene que estar habilitado en la consola de
// Firebase (Authentication → Sign-in method → Google) y shinext.site en
// Dominios autorizados; si no, signInWithPopup rechaza con
// auth/operation-not-allowed y el login lo explica en pantalla. Verificado
// 2026-12-03: Authentication NO estaba configurado en shinex-e0c1f
// (auth/configuration-not-found), así que ningún login funcionaba; la
// consola es un paso del dueño del proyecto, no del código.

let googleProvider: GoogleAuthProvider | null = null;

async function loadGoogleAuth(): Promise<{
  sdk: typeof import("firebase/auth");
  provider: GoogleAuthProvider;
}> {
  const sdk = await import("firebase/auth");
  if (!googleProvider) {
    googleProvider = new sdk.GoogleAuthProvider();
    // Pide elegir cuenta cada vez, incluso si ya hay una sesión en el navegador.
    googleProvider.setCustomParameters({ prompt: "select_account" });
  }
  return { sdk, provider: googleProvider };
}

/** Entra con Google (ventana emergente). No crea el rol: el login valida el rol después. */
export function signInWithGoogle(auth: Auth): Promise<UserCredential> {
  return loadGoogleAuth().then(({ sdk, provider }) =>
    sdk.signInWithPopup(auth, provider),
  );
}

/** ¿Esta cuenta ya tiene Google vinculado? */
export function isGoogleLinked(user: User): boolean {
  return user.providerData.some((info) => info.providerId === "google.com");
}

/**
 * Vincula Google a la cuenta en sesión (mismo uid, mismo rol): es lo que
 * hace que el botón de Google funcione después para un trabajador aprobado,
 * cuya cuenta nació con correo/contraseña en approveWorker. Sin vincular,
 * Google crea un usuario nuevo sin rol y el login lo rechaza.
 */
export function linkGoogleAccount(user: User): Promise<UserCredential> {
  return loadGoogleAuth().then(({ sdk, provider }) =>
    sdk.linkWithPopup(user, provider),
  );
}

/** Desvincula Google de la cuenta en sesión. */
export function unlinkGoogleAccount(user: User): Promise<User> {
  return import("firebase/auth").then(({ unlink }) => unlink(user, "google.com"));
}

/** Envía el correo para restablecer la contraseña a esa dirección. */
export function sendPasswordReset(auth: Auth, email: string): Promise<void> {
  return import("firebase/auth").then(({ sendPasswordResetEmail }) =>
    sendPasswordResetEmail(auth, email),
  );
}
