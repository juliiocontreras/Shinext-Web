// Reclutamiento del Shinext CRM: solicitudes de prestadores en
// Cloudflare D1 (worker_applications) vía el Worker shinext-admin.
//
// Fase 3 de la migración fuera de Firebase (2026-12-15): la lista, el
// detalle con documentos privados, el cambio de estado, las notas y
// Aprobar viven en admin con permisos review_applications /
// approve_applications. Aprobar crea la cuenta, el registro de
// prestador y manda el correo de bienvenida para fijar contraseña.
import { authFetch, getAccessToken } from "../../lib/auth-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";
import { setStatusText } from "./view";

export interface RecruitmentView extends CrmView {
  collection?: undefined;
  renderItem?: undefined;
  mount: () => Promise<void>;
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

const STATUS_LABELS: Record<string, string> = {
  received: "Recibido",
  in_review: "En revisión",
  information_pending: "Información pendiente",
  approved: "Aprobado",
  rejected: "Rechazado",
};

/** Estados en los que la solicitud ya no se puede aprobar. */
const CLOSED_STATUSES = new Set(["approved", "rejected"]);

const EXPERIENCE_LABELS: Record<string, string> = {
  none: "Sin experiencia formal",
  under_1_year: "Menos de 1 año",
  "1_3_years": "1 a 3 años",
  over_3_years: "Más de 3 años",
};

const AVAILABILITY_LABELS: Record<string, string> = {
  weekdays: "Entre semana",
  weekends: "Fines de semana",
  both: "Entre semana y fines de semana",
  variable: "Horario variable",
};

const DOCUMENT_LABELS: Record<string, string> = {
  identity: "Identificación oficial",
  address: "Comprobante de domicilio",
  studies: "Comprobante de estudios",
};

interface ApplicationDocument {
  name: string;
  contentType: string;
  size: number;
}

interface ApplicationRecord {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  zone: string;
  experience: string;
  availability: string;
  serviceMode: string;
  hasOwnSupplies: boolean;
  status: string;
  documentsPending: boolean;
  documents: {
    identity: ApplicationDocument | null;
    address: ApplicationDocument | null;
    studies: ApplicationDocument | null;
  } | null;
  reviewNotes: string;
  hasLocation: boolean;
  accountId: string | null;
  createdAt: string;
}

let applicationsCache: ApplicationRecord[] = [];

function statusOptions(current: string): string {
  return Object.entries(STATUS_LABELS)
    .filter(([value]) => value !== "approved")
    .map(
      ([value, label]) =>
        `<option value="${value}"${value === current ? " selected" : ""}>${label}</option>`,
    )
    .join("");
}

function documentButtons(app: ApplicationRecord): string {
  if (!app.documents) return '<span class="crm-empty-note">Sin documentos en el expediente.</span>';
  return Object.entries(DOCUMENT_LABELS)
    .map(([type, label]) => {
      const doc = app.documents?.[type as keyof NonNullable<ApplicationRecord["documents"]>];
      if (!doc) return `<span class="crm-empty-note">${label}: no enviado</span>`;
      return `<button type="button" class="crm-row-button crm-row-button-secondary" data-document-type="${type}" data-application-id="${escapeHtml(app.id)}">Ver ${label.toLowerCase()}</button>`;
    })
    .join("");
}

function renderApplication(app: ApplicationRecord): string {
  const id = escapeHtml(app.id);
  const label = STATUS_LABELS[app.status] || app.status || "Recibido";
  const closed = CLOSED_STATUSES.has(app.status);
  const approveButton = closed
    ? ""
    : `<button type="button" class="crm-row-button" data-approve-application="${id}">Aprobar</button>`;
  const modeLabel =
    app.serviceMode === "shinext_partner" ? "Shinext Partner" : "Prestador independiente";
  const detail = closed
    ? ""
    : `<div class="crm-application-detail" data-detail="${id}" hidden>
        <dl class="crm-application-meta">
          <div><dt>Teléfono</dt><dd>${escapeHtml(app.phone)}</dd></div>
          <div><dt>Experiencia</dt><dd>${escapeHtml(EXPERIENCE_LABELS[app.experience] || app.experience)}</dd></div>
          <div><dt>Disponibilidad</dt><dd>${escapeHtml(AVAILABILITY_LABELS[app.availability] || app.availability)}</dd></div>
          <div><dt>Modalidad</dt><dd>${modeLabel}</dd></div>
          <div><dt>Ubicación</dt><dd>${app.hasLocation ? "Compartida" : "Solo zona"}</dd></div>
        </dl>
        <div class="crm-application-documents">${documentButtons(app)}</div>
        <form class="crm-form crm-application-review" data-review-form="${id}">
          <label>Estado
            <select name="status">${statusOptions(app.status)}</select>
          </label>
          <label>Notas de revisión
            <textarea name="reviewNotes" rows="2" maxlength="2000" placeholder="Notas internas del expediente">${escapeHtml(app.reviewNotes)}</textarea>
          </label>
          <button type="submit" class="crm-row-button crm-row-button-secondary">Guardar revisión</button>
        </form>
      </div>`;
  return `<article class="crm-list-row crm-application-row" data-application-row="${id}">
    <div><small>${escapeHtml(label)}</small><strong>${escapeHtml(app.fullName || "Candidato")}</strong><span>${escapeHtml(app.email)} · ${escapeHtml(app.zone || "Zona sin registrar")}</span></div>
    <span class="crm-row-actions"><span class="crm-row-status">${escapeHtml(label)}</span>${
      closed
        ? ""
        : `<button type="button" class="crm-row-button crm-row-button-secondary" data-toggle-detail="${id}">Expediente</button>`
    }${approveButton}</span>
    ${detail}
  </article>`;
}

async function openDocument(applicationId: string, type: string): Promise<void> {
  const token = await getAccessToken();
  const response = await fetch(
    `${ADMIN_API}/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(type)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || "No se pudo abrir el documento.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function recruitmentView(): RecruitmentView {
  return {
    title: "Reclutamiento",
    kicker: "Candidatos y expedientes",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head"><div><p>Expedientes</p><h2>Candidatos</h2></div><span class="crm-chip">Aprobación habilitada</span></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando candidatos…</div></div>
        <p class="crm-status" id="recruitment-status" role="status"></p>
      </section>
    `,
    async mount() {
      const list = document.querySelector("#module-list");
      const statusEl = document.querySelector<HTMLElement>("#recruitment-status");
      if (!list) return;

      const render = () => {
        list.innerHTML = applicationsCache.length
          ? applicationsCache.map(renderApplication).join("")
          : '<div class="crm-empty">No hay solicitudes para mostrar.</div>';
      };

      try {
        const data = await authFetch<{ applications: ApplicationRecord[] }>(
          `${ADMIN_API}/applications`,
        );
        applicationsCache = data.applications || [];
        render();
      } catch {
        list.innerHTML =
          '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';
        return;
      }

      list.addEventListener("click", async (event) => {
        const target = event.target as HTMLElement;

        const toggle = target.closest<HTMLButtonElement>("[data-toggle-detail]");
        if (toggle) {
          const detail = list.querySelector<HTMLElement>(
            `[data-detail="${toggle.dataset.toggleDetail}"]`,
          );
          if (detail) detail.hidden = !detail.hidden;
          return;
        }

        const docButton = target.closest<HTMLButtonElement>("[data-document-type]");
        if (docButton) {
          docButton.disabled = true;
          try {
            await openDocument(
              docButton.dataset.applicationId || "",
              docButton.dataset.documentType || "",
            );
          } catch (error) {
            setStatusText(statusEl, errorMessage(error, "No se pudo abrir el documento."), "error");
          } finally {
            docButton.disabled = false;
          }
          return;
        }

        const button = target.closest<HTMLButtonElement>("[data-approve-application]");
        if (!button || button.disabled) return;
        const applicationId = button.dataset.approveApplication || "";
        if (!applicationId) return;
        const app = applicationsCache.find((item) => item.id === applicationId);
        const name = app?.fullName || "El candidato";
        button.disabled = true;
        button.textContent = "Aprobando…";
        setStatusText(statusEl, "Creando la cuenta del prestador…");
        try {
          const data = await authFetch<{
            ok: boolean;
            alreadyApproved?: boolean;
            existingAccount?: boolean;
            emailSent?: boolean;
          }>(`${ADMIN_API}/applications/${encodeURIComponent(applicationId)}/approve`, {
            method: "POST",
            body: JSON.stringify({}),
          });
          if (app) app.status = "approved";
          render();
          if (data.alreadyApproved) {
            setStatusText(statusEl, `${name} ya estaba aprobado.`, "success");
          } else if (data.existingAccount) {
            setStatusText(
              statusEl,
              `${name} ya tenía cuenta de prestador; su perfil quedó actualizado y puede entrar al portal con su contraseña.`,
              "success",
            );
          } else if (data.emailSent) {
            setStatusText(
              statusEl,
              `Cuenta creada para ${name}. Le enviamos un correo para fijar su contraseña y entrar al portal.`,
              "success",
            );
          } else {
            setStatusText(
              statusEl,
              `Cuenta creada para ${name}. El correo de bienvenida no salió; puede fijar su contraseña con “¿Olvidaste tu contraseña?” en el login.`,
              "success",
            );
          }
        } catch (error) {
          setStatusText(statusEl, errorMessage(error, "No se pudo aprobar la solicitud."), "error");
          button.disabled = false;
          button.textContent = "Aprobar";
        }
      });

      list.addEventListener("submit", async (event) => {
        const form = (event.target as HTMLElement).closest<HTMLFormElement>(
          "[data-review-form]",
        );
        if (!form) return;
        event.preventDefault();
        const applicationId = form.dataset.reviewForm || "";
        const data = new FormData(form);
        const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (submitButton) submitButton.disabled = true;
        try {
          const result = await authFetch<{ application: ApplicationRecord }>(
            `${ADMIN_API}/applications/${encodeURIComponent(applicationId)}`,
            {
              method: "PATCH",
              body: JSON.stringify({
                status: String(data.get("status") || ""),
                reviewNotes: String(data.get("reviewNotes") || ""),
              }),
            },
          );
          const index = applicationsCache.findIndex((item) => item.id === applicationId);
          if (index >= 0) applicationsCache[index] = result.application;
          render();
          setStatusText(statusEl, "Revisión guardada.", "success");
        } catch (error) {
          setStatusText(statusEl, errorMessage(error, "No se pudo guardar la revisión."), "error");
          if (submitButton) submitButton.disabled = false;
        }
      });
    },
  };
}
