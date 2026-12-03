import type { DateLike } from "./types";

const mxn = new Intl.NumberFormat("es-MX", {
  style: "currency",
  currency: "MXN",
  maximumFractionDigits: 0,
});

export function money(value: number | string | null | undefined): string {
  return mxn.format(Number(value || 0));
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function normalizePhone(value: unknown): string {
  return String(value || "")
    .replace(/\D/g, "")
    .slice(-10);
}

/** Fecha local de hoy en formato YYYY-MM-DD (para min de <input type=date>). */
export function localTodayISO(): string {
  const today = new Date();
  return new Date(today.getTime() - today.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

export function dateFrom(value: DateLike): Date | null {
  if (!value && value !== 0) return null;
  if (typeof value === "object" && value instanceof Date) return value;
  if (typeof value === "object" && "toDate" in value && typeof value.toDate === "function") {
    try {
      return value.toDate();
    } catch {
      return null;
    }
  }
  const parsed = new Date(value as string | number);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatDateTime(value: DateLike): string {
  const date = dateFrom(value);
  if (!date) return "Fecha por confirmar";
  return new Intl.DateTimeFormat("es-MX", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return fallback;
}

function authCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    return String((error as { code?: unknown }).code ?? "");
  }
  return "";
}

/**
 * Mensajes legibles para errores de Firebase Auth, compartidos por el
 * Portal y el CRM. El código crudo (auth/...) nunca llega a la pantalla.
 */
export function humanizeAuthError(error: unknown): string | null {
  const code = authCode(error);
  if (!code) return null;
  if (code.includes("configuration-not-found")) {
    return (
      "La autenticación no está habilitada en Firebase para este proyecto. " +
      "Actívala en la consola (Authentication → Comenzar) y habilita Correo/contraseña y Google."
    );
  }
  if (code.includes("operation-not-allowed")) {
    return (
      "Este método de acceso no está habilitado en Firebase. " +
      "Actívalo en la consola (Authentication → Sign-in method)."
    );
  }
  if (code.includes("unauthorized-domain")) {
    return (
      "Este dominio no está autorizado en Firebase. " +
      "Agrégalo en la consola (Authentication → Settings → Dominios autorizados)."
    );
  }
  if (
    code.includes("invalid-credential") ||
    code.includes("wrong-password") ||
    code.includes("user-not-found")
  ) {
    return "Correo o contraseña incorrectos.";
  }
  if (code.includes("invalid-email")) {
    return "Revisa el correo: no tiene un formato válido.";
  }
  if (code.includes("too-many-requests")) {
    return "Demasiados intentos. Espera unos minutos y vuelve a intentar.";
  }
  if (code.includes("popup-closed-by-user") || code.includes("cancelled-popup-request")) {
    return "La ventana de Google se cerró antes de terminar. Inténtalo de nuevo.";
  }
  if (code.includes("popup-blocked")) {
    return "El navegador bloqueó la ventana de Google. Permite las ventanas emergentes para este sitio e inténtalo de nuevo.";
  }
  if (code.includes("account-exists-with-different-credential")) {
    return (
      "Ese correo ya tiene una cuenta con otro método. " +
      "Entra con correo y contraseña y vincula Google desde tu portal."
    );
  }
  if (code.includes("credential-already-in-use")) {
    return "Esa cuenta de Google ya está vinculada a otra cuenta Shinext.";
  }
  if (code.includes("network-request-failed") || code.includes("unavailable")) {
    return "No pudimos conectar. Revisa tu internet e intenta otra vez.";
  }
  return null;
}

/** Lee el cuerpo JSON de una respuesta sin romper si viene vacío. */
export async function readJson<T>(response: Response): Promise<T> {
  return (await response.json().catch(() => ({}))) as T;
}
