// Shinext CRM (TypeScript): acceso interno para Dirección, Reclutamiento,
// Operaciones, Contabilidad, Compras y Ventas.
//
// El HTML ya apunta aquí (/src/crm/crm.ts) desde crm/index.html y
// crm/login.html. Firebase es OPCIONAL en Cloudflare Pages: getFirebase()
// rechaza si no hay configuración, y el CRM REQUIERE Firebase Auth para
// entrar, así que ese fallo se muestra como error legible en el estado de
// login (#crm-login-status) o en la pantalla de carga, en vez de romper
// la página. Las lecturas de Firestore van tras getFirebase() con
// try/catch y el mensaje de "sin acceso / no pudo cargarse" del original.
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from "firebase/auth";
import { collection, doc, getDoc, getDocs } from "firebase/firestore/lite";
import {
  getFirebase,
  sendPasswordReset,
  signInWithGoogle,
  type FirebaseServices,
} from "../lib/firebase-client";
import { errorMessage, humanizeAuthError } from "../lib/format";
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

interface Collaborator {
  role: string;
  profile: Record<string, unknown>;
}

async function getCollaborator(
  user: User,
  services: FirebaseServices,
): Promise<Collaborator> {
  const token = await user.getIdTokenResult(true);
  const role = String(token.claims["role"] ?? "");
  if (!ROLE_MODULES[role] || role === "worker") {
    throw new Error("Esta cuenta no tiene acceso al Shinext CRM.");
  }
  let profile: Record<string, unknown> = {};
  try {
    const snap = await getDoc(doc(services.db, "collaborators", user.uid));
    if (snap.exists()) profile = snap.data();
  } catch {
    // Sin perfil en Firestore: se usan solo los claims del token.
  }
  return { role, profile };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function effectiveModules(
  role: string,
  profile: Record<string, unknown>,
): ModuleKey[] {
  const allowed = new Set<ModuleKey>(ROLE_MODULES[role] ?? []);
  for (const permission of stringList(profile["permissionGrants"])) {
    const moduleKey = PERMISSION_MODULES[permission];
    if (moduleKey) allowed.add(moduleKey);
  }
  for (const permission of stringList(profile["permissionRevokes"])) {
    const moduleKey = PERMISSION_MODULES[permission];
    if (moduleKey) allowed.delete(moduleKey);
  }
  allowed.add("dashboard");
  return [...allowed];
}

async function loadModule(
  key: string,
  services: FirebaseServices,
): Promise<void> {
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
  if (view.collection) {
    try {
      const snap = await getDocs(collection(services.db, view.collection));
      const list = document.querySelector("#module-list");
      if (list) {
        list.innerHTML = snap.empty
          ? '<div class="crm-empty">No hay registros para mostrar.</div>'
          : snap.docs
              .map((d) =>
                view.renderItem
                  ? view.renderItem({ id: d.id, ...d.data() })
                  : "",
              )
              .join("");
      }
    } catch {
      const list = document.querySelector("#module-list");
      if (list) {
        list.innerHTML =
          '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';
      }
    }
  }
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

  let services: FirebaseServices | null = null;
  try {
    services = await getFirebase();
  } catch (error) {
    setStatus(
      msg,
      `No se pudo iniciar el CRM: ${errorMessage(error, "Firebase no está configurado en este despliegue.")}`,
      "error",
    );
    // El envío del formulario reintentará getFirebase() por si la
    // configuración aparece (o el fallo fue transitorio).
  }

  const initial = services;
  if (initial) {
    onAuthStateChanged(initial.auth, async (user) => {
      if (!user) return;
      try {
        await getCollaborator(user, initial);
        location.replace("/crm/");
      } catch {
        // Sesión sin acceso al CRM: se queda en el login.
      }
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (btn) btn.disabled = true;
    setStatus(msg, "Verificando acceso…");
    try {
      const current = services ?? (await getFirebase());
      services = current;
      const data = new FormData(form);
      const email = String(data.get("email") ?? "").trim().toLowerCase();
      const password = String(data.get("password") ?? "");
      const cred = await signInWithEmailAndPassword(
        current.auth,
        email,
        password,
      );
      await getCollaborator(cred.user, current);
      location.replace("/crm/");
    } catch (error) {
      try {
        if (services) await signOut(services.auth);
      } catch {
        // La sesión ya estaba cerrada o no pudo cerrarse.
      }
      setStatus(msg, errorMessage(error, "No pudimos iniciar sesión."), "error");
      if (btn) btn.disabled = false;
    }
  });

  // Entrar con Google (botón centrado bajo el formulario). La cuenta de
  // Google tiene que ser la del colaborador: si no tiene rol en el CRM,
  // se cierra la sesión y se explica.
  const googleBtn = document.querySelector<HTMLButtonElement>("#crm-google-button");
  googleBtn?.addEventListener("click", async () => {
    if (!services) {
      try {
        services = await getFirebase();
      } catch (error) {
        setStatus(
          msg,
          humanizeAuthError(error) ??
            errorMessage(error, "Firebase no está configurado en este despliegue."),
          "error",
        );
        return;
      }
    }
    const current = services;
    setStatus(msg, "Abriendo Google…");
    if (googleBtn) googleBtn.disabled = true;
    try {
      const cred = await signInWithGoogle(current.auth);
      await getCollaborator(cred.user, current);
      location.replace("/crm/");
    } catch (error) {
      try {
        await signOut(current.auth);
      } catch {
        // La sesión ya estaba cerrada o no pudo cerrarse.
      }
      const authMessage = humanizeAuthError(error);
      if (authMessage) {
        setStatus(msg, authMessage, "error");
      } else {
        const base =
          error instanceof Error ? error.message : "No pudimos entrar con Google.";
        setStatus(
          msg,
          `${base} Entra con tu correo y contraseña; tu cuenta de Google debe estar vinculada a tu cuenta del CRM.`,
          "error",
        );
      }
      if (googleBtn) googleBtn.disabled = false;
    }
  });

  // Recuperar contraseña: usa el correo escrito en el formulario.
  const forgotBtn = document.querySelector<HTMLButtonElement>("#crm-forgot-button");
  forgotBtn?.addEventListener("click", async () => {
    const email = String(new FormData(form).get("email") ?? "").trim().toLowerCase();
    if (!email) {
      setStatus(msg, "Escribe tu correo arriba y toca el enlace de nuevo.", "error");
      return;
    }
    if (!services) {
      try {
        services = await getFirebase();
      } catch (error) {
        setStatus(
          msg,
          humanizeAuthError(error) ??
            errorMessage(error, "Firebase no está configurado en este despliegue."),
          "error",
        );
        return;
      }
    }
    setStatus(msg, "Enviando el correo…");
    try {
      await sendPasswordReset(services.auth, email);
      setStatus(
        msg,
        "Te enviamos un correo para restablecer tu contraseña. Revisa tu bandeja y spam.",
        "success",
      );
    } catch (error) {
      setStatus(
        msg,
        humanizeAuthError(error) ?? errorMessage(error, "No pudimos enviar el correo."),
        "error",
      );
    }
  });
}

async function initApp(): Promise<void> {
  let services: FirebaseServices | null = null;
  try {
    services = await getFirebase();
  } catch (error) {
    const loading = document.querySelector("#crm-loading");
    if (loading) {
      loading.textContent = `No se pudo cargar el CRM: ${errorMessage(error, "Firebase no está configurado en este despliegue.")}`;
    }
    return;
  }
  const fb = services;

  onAuthStateChanged(fb.auth, async (user) => {
    if (!user) {
      location.replace("/crm/login.html");
      return;
    }
    try {
      const { role, profile } = await getCollaborator(user, fb);
      const roleEl = document.querySelector("#crm-user-role");
      if (roleEl) roleEl.textContent = roleLabel(role);
      const nameEl = document.querySelector("#crm-user-name");
      if (nameEl) {
        nameEl.textContent =
          (typeof profile["displayName"] === "string" &&
            profile["displayName"]) ||
          user.displayName ||
          user.email ||
          "Colaborador Shinext";
      }
      const todayEl = document.querySelector("#crm-today");
      if (todayEl) {
        todayEl.textContent = new Intl.DateTimeFormat("es-MX", {
          dateStyle: "medium",
        }).format(new Date());
      }
      const modules = effectiveModules(role, profile);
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
              await loadModule(key, fb);
              document
                .querySelector(".crm-sidebar")
                ?.classList.remove("open");
              document
                .querySelector("#crm-menu-toggle")
                ?.setAttribute("aria-expanded", "false");
            }),
          );
      }
      const loading = document.querySelector<HTMLElement>("#crm-loading");
      if (loading) loading.hidden = true;
      const app = document.querySelector<HTMLElement>("#crm-app");
      if (app) app.hidden = false;
      await loadModule("dashboard", fb);
    } catch {
      try {
        await signOut(fb.auth);
      } catch {
        // La sesión ya estaba cerrada o no pudo cerrarse.
      }
      location.replace("/crm/login.html");
    }
  });

  document
    .querySelector("#crm-logout")
    ?.addEventListener("click", async () => {
      await signOut(fb.auth);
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
