// Cliente de acceso propio de Shinext (migración fuera de Firebase,
// fase 1, 2026-12-15). Habla con el Worker shinext-auth: login
// correo/contraseña, JWT corto (30 min) + refresh rotativo revocable,
// recuperación por correo. Acceso con Google (OAuth directo, sin
// Firebase, 2026-12-15): el botón lleva al Worker, Google prueba la
// identidad y el callback regresa con un código de un solo uso que
// aquí se canjea por la sesión propia; la cuenta debe existir ya.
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

/** ¿El Worker tiene credenciales de Google? Si no, el botón no se muestra. */
export async function googleAvailable(): Promise<boolean> {
  try {
    const result = await authRequest<{ google: boolean }>("/auth/capabilities");
    return result.google === true;
  } catch {
    return false;
  }
}

/** URL de inicio del flujo con Google; returnPath es /portal/ o /crm/. */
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

/**
 * Si la URL trae el regreso del flujo con Google (?google_code= o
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
