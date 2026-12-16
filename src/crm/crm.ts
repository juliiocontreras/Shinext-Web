// Shinext CRM (TypeScript): acceso interno para Dirección, Reclutamiento,
// Operaciones, Contabilidad, Compras y Ventas.
//
// El HTML ya apunta aquí (/src/crm/crm.ts) desde crm/index.html y
// crm/login.html. Acceso propio en Cloudflare (migración fuera de
// Firebase, fase 1, 2026-12-15): login y guard con el Worker
// shinext-auth (src/lib/auth-client.ts); roles y permisos equivalentes
// a los de Firebase, con overrides grant/revoke resueltos en servidor.
// Todos los módulos leen del Worker shinext-admin con el token propio
// (fase 4: ya ninguna lista del CRM sale de Firestore).
import {
  completeGoogleLogin,
  currentAccount,
  forgotPassword,
  googleConfig,
  mountGoogleSignIn,
  login,
  logout,
  type AuthAccount,
} from "../lib/auth-client";
import { errorMessage } from "../lib/format";
import type { CrmView } from "./modules/view";
import { accountingView } from "./modules/accounting.ts";
import { contentView } from "./modules/content.ts";
import { dashboardView } from "./modules/dashboard.ts";
import { operationsView } from "./modules/operations.ts";
import { purchasingView } from "./modules/purchasing.ts";
import { recruitmentView } from "./modules/recruitment.ts";
import { salesView } from "./modules/sales.ts";

type ModuleKey =
  | "dashboard"
  | "recruitment"
  | "operations"
  | "accounting"
  | "purchasing"
  | "sales"
  | "content";

interface ModuleDef {
  label: string;
  view: () => CrmView;
}

const ROLE_MODULES: Record<string, readonly ModuleKey[]> = {
  director: [
    "dashboard",
    "recruitment",
    "operations",
    "accounting",
    "purchasing",
    "sales",
    "content",
  ],
  recruitment: ["dashboard", "recruitment"],
  operations: ["dashboard", "operations"],
  accounting: ["dashboard", "accounting"],
  purchasing: ["dashboard", "purchasing"],
  sales: ["dashboard", "sales"],
};

const MODULE_DEFS: Record<ModuleKey, ModuleDef> = {
  dashboard: { label: "Panel", view: dashboardView },
  recruitment: { label: "Reclutamiento", view: recruitmentView },
  operations: { label: "Operaciones", view: operationsView },
  accounting: { label: "Contabilidad", view: accountingView },
  purchasing: { label: "Compras", view: purchasingView },
  sales: { label: "Ventas", view: salesView },
  content: { label: "Contenido", view: contentView },
};

/** Permiso de colaborador -> módulo que habilita (o revoca). */
const PERMISSION_MODULES: Record<string, ModuleKey> = {
  review_applications: "recruitment",
  approve_applications: "recruitment",
  manage_services: "operations",
  view_financial_summary: "accounting",
  manage_payments: "accounting",
  manage_supplies: "purchasing",
  manage_inventory: "purchasing",
  manage_sales: "sales",
  manage_content: "content",
};

function setStatus(
  element: HTMLElement | null,
  message: string,
  kind = "",
): void {
  if (!element) return;
  element.textContent = message;
  element.dataset.kind = kind;
}

function isStaffAccount(account: AuthAccount): boolean {
  if (account.role === "worker") return false;
  return Boolean(ROLE_MODULES[account.role]);
}

function effectiveModules(account: AuthAccount): ModuleKey[] {
  const allowed = new Set<ModuleKey>(ROLE_MODULES[account.role] ?? []);
  // Permisos efectivos ya resueltos en servidor (rol + permissionGrants
  // - permissionRevokes); los grants también se aplican aquí por claridad.
  for (const permission of [...account.permissions, ...account.permissionGrants]) {
    const moduleKey = PERMISSION_MODULES[permission];
    if (moduleKey) allowed.add(moduleKey);
  }
  for (const permission of account.permissionRevokes) {
    const moduleKey = PERMISSION_MODULES[permission];
    if (moduleKey && account.role !== "director") allowed.delete(moduleKey);
  }
  allowed.add("dashboard");
  return [...allowed];
}

async function loadModule(key: string): Promise<void> {
  const def = MODULE_DEFS[key as ModuleKey] ?? MODULE_DEFS.dashboard;
  const view = def.view();
  const title = document.querySelector("#crm-section-title");
  if (title) title.textContent = view.title;
  const kicker = document.querySelector("#crm-section-kicker");
  if (kicker) kicker.textContent = view.kicker;
  const content = document.querySelector("#crm-content");
  if (!content) return;
  content.innerHTML = view.html;
  document
    .querySelectorAll<HTMLElement>("[data-crm-module]")
    .forEach((button) =>
      button.classList.toggle("active", button.dataset.crmModule === key),
    );
  if (view.mount) await view.mount();
}

function roleLabel(role: string): string {
  if (role === "director") return "Dirección";
  return role.charAt(0).toUpperCase() + role.slice(1);
}

async function initLogin(): Promise<void> {
  const form = document.querySelector<HTMLFormElement>("#crm-login-form");
  const msg = document.querySelector<HTMLElement>("#crm-login-status");
  const btn = document.querySelector<HTMLButtonElement>("#crm-login-button");
  if (!form) return;

  // Regreso del flujo con Google: error traducido o sesión canjeada.
  const googleReturn = await completeGoogleLogin();
  if (googleReturn?.error) setStatus(msg, googleReturn.error, "error");
  if (googleReturn?.account && isStaffAccount(googleReturn.account)) {
    location.replace("/crm/");
    return;
  }

  // Botón oficial de Google (GIS, sin secreto) solo si el Worker
  // reporta client ID; si GIS no carga, la caja se oculta y queda el
  // aviso honesto en el status, nunca un botón muerto.
  const googleBox = document.querySelector<HTMLElement>(".login-google");
  const googleButton = document.querySelector<HTMLElement>("#crm-google-button");
  const google = await googleConfig();
  if (googleBox && googleButton && google.google && google.clientId) {
    googleBox.hidden = false;
    const mounted = await mountGoogleSignIn(googleButton, "/crm/", google.clientId, {
      onStart: () => setStatus(msg, "Verificando tu cuenta de Google…"),
      onError: (message) => setStatus(msg, message, "error"),
      onAccount: async (account) => {
        if (!isStaffAccount(account)) {
          await logout();
          setStatus(msg, "Esta cuenta no tiene acceso al Shinext CRM.", "error");
          return false;
        }
        location.replace("/crm/");
      },
    });
    if (!mounted) googleBox.hidden = true;
  }

  // Si ya hay sesión propia de personal, directo al CRM.
  try {
    const account = await currentAccount();
    if (account && isStaffAccount(account)) {
      location.replace("/crm/");
      return;
    }
  } catch {
    // Sin red o sesión inválida: se queda en el login.
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (btn) btn.disabled = true;
    setStatus(msg, "Verificando acceso…");
    try {
      const data = new FormData(form);
      const email = String(data.get("email") ?? "").trim().toLowerCase();
      const password = String(data.get("password") ?? "");
      const account = await login(email, password);
      if (!isStaffAccount(account)) {
        await logout();
        throw new Error("Esta cuenta no tiene acceso al Shinext CRM.");
      }
      location.replace("/crm/");
    } catch (error) {
      setStatus(msg, errorMessage(error, "No pudimos iniciar sesión."), "error");
      if (btn) btn.disabled = false;
    }
  });

  // Recuperar contraseña: usa el correo escrito en el formulario. La
  // respuesta es genérica (no revela si el correo tiene cuenta).
  const forgotBtn = document.querySelector<HTMLButtonElement>("#crm-forgot-button");
  forgotBtn?.addEventListener("click", async () => {
    const email = String(new FormData(form).get("email") ?? "").trim().toLowerCase();
    if (!email) {
      setStatus(msg, "Escribe tu correo arriba y toca el enlace de nuevo.", "error");
      return;
    }
    setStatus(msg, "Enviando el correo…");
    try {
      const message = await forgotPassword(email);
      setStatus(msg, message, "success");
    } catch (error) {
      setStatus(msg, errorMessage(error, "No pudimos enviar el correo."), "error");
    }
  });
}

async function initApp(): Promise<void> {
  const loading = document.querySelector<HTMLElement>("#crm-loading");
  const app = document.querySelector<HTMLElement>("#crm-app");

  // Si viene del flujo con Google (?google_code=), primero se canjea
  // el código por la sesión; un error regresa al login con el mensaje.
  const googleReturn = await completeGoogleLogin();
  if (googleReturn?.error) {
    location.replace(
      `/crm/login.html?google_error=${encodeURIComponent(googleReturn.errorCode ?? "failed")}`,
    );
    return;
  }

  let account: AuthAccount | null = null;
  try {
    account = googleReturn?.account ?? (await currentAccount());
  } catch (error) {
    if (loading) {
      loading.textContent = `No se pudo cargar el CRM: ${errorMessage(error, "No pudimos conectar.")}`;
    }
    return;
  }
  if (!account) {
    location.replace("/crm/login.html");
    return;
  }
  if (!isStaffAccount(account)) {
    await logout();
    location.replace("/crm/login.html");
    return;
  }

  const roleEl = document.querySelector("#crm-user-role");
  if (roleEl) roleEl.textContent = roleLabel(account.role);
  const nameEl = document.querySelector("#crm-user-name");
  if (nameEl) {
    nameEl.textContent = account.displayName || account.email || "Colaborador Shinext";
  }
  const todayEl = document.querySelector("#crm-today");
  if (todayEl) {
    todayEl.textContent = new Intl.DateTimeFormat("es-MX", {
      dateStyle: "medium",
    }).format(new Date());
  }
  const modules = effectiveModules(account);
  const nav = document.querySelector("#crm-nav");
  if (nav) {
    nav.innerHTML = modules
      .map(
        (key) =>
          `<button type="button" data-crm-module="${key}">${MODULE_DEFS[key].label}</button>`,
      )
      .join("");
    nav
      .querySelectorAll<HTMLElement>("[data-crm-module]")
      .forEach((button) =>
        button.addEventListener("click", async () => {
          const key = button.dataset.crmModule;
          if (!key) return;
          await loadModule(key);
          document
            .querySelector(".crm-sidebar")
            ?.classList.remove("open");
          document
            .querySelector("#crm-menu-toggle")
            ?.setAttribute("aria-expanded", "false");
        }),
      );
  }
  if (loading) loading.hidden = true;
  if (app) app.hidden = false;
  await loadModule("dashboard");

  document
    .querySelector("#crm-logout")
    ?.addEventListener("click", async () => {
      await logout();
      location.replace("/crm/login.html");
    });
  const menuToggle = document.querySelector("#crm-menu-toggle");
  menuToggle?.addEventListener("click", () => {
    const sidebar = document.querySelector(".crm-sidebar");
    const open = sidebar?.classList.toggle("open") ?? false;
    menuToggle.setAttribute("aria-expanded", String(open));
  });
}

const page = document.body.dataset.crmPage;
if (page === "login") void initLogin();
else void initApp();
