// Cliente de acceso propio de Shinext (migración fuera de Firebase,
// fase 1, 2026-12-15). Habla con el Worker shinext-auth: login
// correo/contraseña, JWT corto (30 min) + refresh rotativo revocable,
// recuperación por correo. Acceso con Google (sin Firebase,
// 2026-12-15): ruta principal Google Identity Services — el botón
// oficial entrega el ID token directo y aquí se manda al Worker con un
// nonce de un solo uso (sin secreto en el servidor); el flujo OAuth
// code+PKCE (?google_code=) queda como respaldo. La cuenta debe
// existir ya: Google solo prueba identidad.
//
// Los tokens viven en localStorage: el Worker va por workers.dev (otro
// sitio para el navegador), así que una cookie httpOnly sería de
// terceros y Safari la bloquearía. El refresh rota en cada uso y el
// servidor detecta reuso revocando todas las sesiones; el acceso dura
// 30 minutos y cada Worker revalida la cuenta contra D1.

const AUTH_API =
  (import.meta.env.VITE_AUTH_API as string | undefined) ||
  "https://shinext-auth.juliiocontreras.workers.dev";

export interface AuthAccount {
  id: string;
  email: string;
  role: string;
  displayName: string;
  active: boolean;
  permissions: string[];
  permissionGrants: string[];
  permissionRevokes: string[];
}

interface SessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  account: AuthAccount;
}

const ACCESS_KEY = "shinext.auth.access";
const REFRESH_KEY = "shinext.auth.refresh";
const ACCOUNT_KEY = "shinext.auth.account";

export class AuthError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

function storageGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storageSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Sin almacenamiento (modo privado estricto): la sesión dura la página.
  }
}
function storageRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignorado.
  }
}

function saveSession(session: SessionResponse): void {
  storageSet(ACCESS_KEY, session.accessToken);
  storageSet(REFRESH_KEY, session.refreshToken);
  storageSet(ACCOUNT_KEY, JSON.stringify(session.account));
}

export function clearSession(): void {
  storageRemove(ACCESS_KEY);
  storageRemove(REFRESH_KEY);
  storageRemove(ACCOUNT_KEY);
}

/** Cuenta guardada de la última sesión (para pintar sin esperar red). */
export function cachedAccount(): AuthAccount | null {
  const raw = storageGet(ACCOUNT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthAccount;
  } catch {
    return null;
  }
}

async function authRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${AUTH_API}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
  } catch {
    throw new AuthError("No pudimos conectar. Revisa tu internet e intenta otra vez.", 0);
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new AuthError(
      typeof body.error === "string" ? body.error : "No pudimos completar la acción.",
      response.status,
      typeof body.code === "string" ? body.code : undefined,
    );
  }
  return body as T;
}

export async function login(email: string, password: string): Promise<AuthAccount> {
  const session = await authRequest<SessionResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  saveSession(session);
  return session.account;
}

export interface GoogleConfig {
  google: boolean;
  clientId: string | null;
}

/**
 * ¿El Worker puede ofrecer Google? GIS solo necesita el client ID
 * público (sin secreto). Si no hay, el botón no se muestra.
 */
export async function googleConfig(): Promise<GoogleConfig> {
  try {
    const result = await authRequest<{ google: boolean; clientId?: string | null }>(
      "/auth/capabilities",
    );
    return {
      google: result.google === true && Boolean(result.clientId),
      clientId: result.clientId ?? null,
    };
  } catch {
    return { google: false, clientId: null };
  }
}

/** Compatibilidad: ¿hay acceso con Google disponible? */
export async function googleAvailable(): Promise<boolean> {
  return (await googleConfig()).google;
}

/** URL de inicio del flujo OAuth de respaldo; returnPath es /portal/ o /crm/. */
export function googleStartUrl(returnPath: string): string {
  return `${AUTH_API}/auth/google/start?return=${encodeURIComponent(returnPath)}`;
}

const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  no_account:
    "Ese correo aún no tiene cuenta en Shinext. Si quieres trabajar con nosotros, envía tu solicitud; el acceso se habilita cuando Reclutamiento aprueba tu expediente.",
  inactive: "Tu cuenta está desactivada. Contacta a Shinext para revisarla.",
  sub_conflict:
    "Esa cuenta de Google ya está vinculada a otra cuenta de Shinext. Entra con tu correo y contraseña o contacta a Shinext.",
  unverified_email:
    "Tu correo de Google no está verificado. Verifícalo en Google o entra con tu contraseña.",
  wrong_surface: "Esta cuenta no tiene acceso a esta sección. Revisa que entraste por el acceso correcto.",
  cancelled: "Cancelaste el acceso con Google. Puedes intentarlo de nuevo o entrar con tu contraseña.",
  not_configured: "El acceso con Google aún no está disponible. Entra con tu correo y contraseña.",
  rate_limited: "Demasiados intentos. Espera unos minutos y vuelve a intentar.",
  failed: "No pudimos completar el acceso con Google. Intenta de nuevo o entra con tu contraseña.",
};

export interface GoogleReturn {
  account?: AuthAccount;
  error?: string;
  errorCode?: string;
}

/** Texto en español para un código de error de Google. */
export function googleErrorMessage(code: string | undefined, fallback?: string): string {
  if (code && GOOGLE_ERROR_MESSAGES[code]) return GOOGLE_ERROR_MESSAGES[code];
  return fallback ?? GOOGLE_ERROR_MESSAGES.failed;
}

/**
 * Manda el ID token de GIS al Worker con su nonce de un solo uso y
 * guarda la sesión propia igual que el login con contraseña.
 */
export async function loginWithGoogleIdToken(
  credential: string,
  nonce: string,
  returnPath: string,
): Promise<AuthAccount> {
  const session = await authRequest<SessionResponse>("/auth/google/idtoken", {
    method: "POST",
    body: JSON.stringify({ credential, nonce, return: returnPath }),
  });
  saveSession(session);
  return session.account;
}

interface GoogleCredentialResponse {
  credential?: string;
}

interface GoogleIdentityServices {
  accounts: {
    id: {
      initialize: (config: Record<string, unknown>) => void;
      renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentityServices;
  }
}

let gisScriptPromise: Promise<GoogleIdentityServices> | null = null;

/** Carga https://accounts.google.com/gsi/client una sola vez. */
function loadGoogleIdentityServices(): Promise<GoogleIdentityServices> {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (!gisScriptPromise) {
    gisScriptPromise = new Promise<GoogleIdentityServices>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      const timer = window.setTimeout(() => reject(new Error("gis_timeout")), 10000);
      script.onload = () => {
        window.clearTimeout(timer);
        if (window.google?.accounts?.id) resolve(window.google);
        else reject(new Error("gis_missing"));
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("gis_load"));
      };
      document.head.appendChild(script);
    });
    // Si la carga falla, un reintento posterior puede volver a pedirla.
    gisScriptPromise.catch(() => {
      gisScriptPromise = null;
    });
  }
  return gisScriptPromise;
}

export interface GoogleSignInHandlers {
  // Devuelve false si la cuenta no entró (p. ej. otra superficie):
  // el botón se re-renderiza con nonce fresco para poder reintentar.
  onAccount: (account: AuthAccount) => boolean | void | Promise<boolean | void>;
  onError: (message: string) => void;
  onStart?: () => void;
}

/**
 * Monta el botón oficial de Google (GIS) en el contenedor. Pide un
 * nonce fresco al Worker en cada render: el nonce es de un solo uso,
 * así que tras un intento fallido se vuelve a renderizar con nonce
 * nuevo para que el botón nunca quede muerto. Devuelve false si GIS
 * no cargó o el Worker no dio nonce (ya avisó por onError); el login
 * con correo y contraseña sigue funcionando igual.
 */
export async function mountGoogleSignIn(
  container: HTMLElement,
  returnPath: string,
  clientId: string,
  handlers: GoogleSignInHandlers,
): Promise<boolean> {
  let gis: GoogleIdentityServices;
  try {
    gis = await loadGoogleIdentityServices();
  } catch {
    handlers.onError(
      "No pudimos cargar el acceso con Google. Revisa tu internet o entra con tu correo y contraseña.",
    );
    return false;
  }

  const render = async (): Promise<boolean> => {
    let nonce: string;
    try {
      const result = await authRequest<{ nonce: string; clientId: string }>(
        `/auth/google/nonce?return=${encodeURIComponent(returnPath)}`,
      );
      nonce = result.nonce;
    } catch (error) {
      handlers.onError(
        error instanceof AuthError
          ? googleErrorMessage(error.code, error.message)
          : GOOGLE_ERROR_MESSAGES.failed,
      );
      return false;
    }
    gis.accounts.id.initialize({
      client_id: clientId,
      nonce,
      ux_mode: "popup",
      auto_select: false,
      cancel_on_tap_outside: true,
      callback: async (response: GoogleCredentialResponse) => {
        if (!response.credential) {
          handlers.onError(GOOGLE_ERROR_MESSAGES.failed);
          await render();
          return;
        }
        handlers.onStart?.();
        try {
          const account = await loginWithGoogleIdToken(response.credential, nonce, returnPath);
          const handled = await handlers.onAccount(account);
          if (handled === false) await render();
        } catch (error) {
          handlers.onError(
            error instanceof AuthError
              ? googleErrorMessage(error.code, error.message)
              : GOOGLE_ERROR_MESSAGES.failed,
          );
          // Nonce gastado: botón fresco para reintentar.
          await render();
        }
      },
    });
    container.replaceChildren();
    const width = Math.max(240, Math.min(320, container.clientWidth || 320));
    gis.accounts.id.renderButton(container, {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "continue_with",
      shape: "rectangular",
      logo_alignment: "left",
      locale: "es",
      width,
    });
    return true;
  };

  return render();
}

/**
 * Si la URL trae el regreso del flujo OAuth de respaldo (?google_code= o
 * ?google_error=), lo procesa: canjea el código por la sesión o
 * traduce el error. Limpia el parámetro de la URL. Devuelve null si
 * la página no viene de Google.
 */
export async function completeGoogleLogin(): Promise<GoogleReturn | null> {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("google_code");
  const errorCode = url.searchParams.get("google_error");
  if (!code && !errorCode) return null;
  url.searchParams.delete("google_code");
  url.searchParams.delete("google_error");
  window.history.replaceState(null, "", url.toString());
  if (errorCode) {
    return {
      error: GOOGLE_ERROR_MESSAGES[errorCode] ?? GOOGLE_ERROR_MESSAGES.failed,
      errorCode,
    };
  }
  try {
    const session = await authRequest<SessionResponse>("/auth/google/exchange", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
    saveSession(session);
    return { account: session.account };
  } catch (error) {
    return {
      error:
        error instanceof AuthError
          ? error.message
          : "No pudimos completar el acceso con Google. Intenta de nuevo.",
    };
  }
}

export async function logout(): Promise<void> {
  const refreshToken = storageGet(REFRESH_KEY);
  clearSession();
  if (!refreshToken) return;
  try {
    await authRequest("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // El cierre local ya ocurrió; el servidor revoca al expirar.
  }
}

/** Pide el enlace de recuperación. La respuesta es genérica siempre. */
export async function forgotPassword(email: string): Promise<string> {
  const result = await authRequest<{ message: string }>("/auth/forgot", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  return result.message;
}

/** Fija la contraseña con el token del correo. Devuelve el rol. */
export async function resetPassword(token: string, password: string): Promise<string> {
  const result = await authRequest<{ ok: boolean; role: string }>("/auth/reset", {
    method: "POST",
    body: JSON.stringify({ token, password }),
  });
  clearSession();
  return result.role;
}

function accessTokenExpired(token: string): boolean {
  try {
    const payload = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    ) as { exp?: number };
    return !payload.exp || payload.exp * 1000 <= Date.now() + 30_000;
  } catch {
    return true;
  }
}

let refreshPromise: Promise<string> | null = null;

async function refreshSession(): Promise<string> {
  if (!refreshPromise) {
    refreshPromise = (async (): Promise<string> => {
      const refreshToken = storageGet(REFRESH_KEY);
      if (!refreshToken) throw new AuthError("Inicia sesión.", 401);
      try {
        const session = await authRequest<SessionResponse>("/auth/refresh", {
          method: "POST",
          body: JSON.stringify({ refreshToken }),
        });
        saveSession(session);
        return session.accessToken;
      } catch (error) {
        clearSession();
        throw error;
      }
    })();
    refreshPromise.catch(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/** Access token vigente; renueva con el refresh si expiró. */
export async function getAccessToken(): Promise<string> {
  const token = storageGet(ACCESS_KEY);
  if (token && !accessTokenExpired(token)) return token;
  return refreshSession();
}

export function hasSession(): boolean {
  return Boolean(storageGet(REFRESH_KEY));
}

/**
 * Cuenta en sesión validada contra el servidor, o null si no hay sesión.
 * Lanza AuthError solo ante fallos de red/servidor (no por falta de sesión).
 */
export async function currentAccount(): Promise<AuthAccount | null> {
  if (!hasSession()) return null;
  try {
    const token = await getAccessToken();
    const result = await authRequest<{ account: AuthAccount }>("/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    storageSet(ACCOUNT_KEY, JSON.stringify(result.account));
    return result.account;
  } catch (error) {
    if (error instanceof AuthError && error.status === 401) {
      clearSession();
      return null;
    }
    throw error;
  }
}

/**
 * fetch autenticado contra cualquier Worker de Shinext: añade el Bearer
 * propio y, ante un 401, renueva la sesión una vez y reintenta.
 */
export async function authFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const doFetch = async (token: string): Promise<Response> =>
    fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
        Authorization: `Bearer ${token}`,
      },
    });

  let response: Response;
  try {
    response = await doFetch(await getAccessToken());
    if (response.status === 401) {
      response = await doFetch(await refreshSession());
    }
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError("No pudimos conectar. Revisa tu internet e intenta otra vez.", 0);
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401) clearSession();
    throw new AuthError(
      typeof body.error === "string" ? body.error : "No pudimos completar la acción.",
      response.status,
      typeof body.code === "string" ? body.code : undefined,
    );
  }
  return body as T;
}
