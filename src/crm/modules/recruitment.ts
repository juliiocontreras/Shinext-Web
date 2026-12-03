// Reclutamiento del Shinext CRM: solicitudes de prestadores
// (colección Firestore workerApplications).
//
// Aprobar crea la cuenta del prestador con la Cloud Function
// approveWorker ({applicationId}). La llamada pasa por
// sparkSafeCallable: en el plan gratuito de Firebase (Spark) las
// Functions están desactivadas y la acción se rechaza con un mensaje
// claro en vez de fallar en silencio. Para que la aprobación funcione
// en producción hacen falta: Authentication habilitado en la consola,
// plan Blaze, functions desplegadas y la capacidad `functions` activada
// (window.SHINEXT_FIREBASE_CAPABILITIES).
import { firebaseCapabilities } from "../../lib/firebase-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import { sparkSafeCallable } from "./content";
import type { CrmRecord, CrmView } from "./view";
import { asString, setStatusText } from "./view";

export interface RecruitmentView extends CrmView {
  collection: "workerApplications";
  renderItem: (item: CrmRecord) => string;
  mount: () => void;
}

const STATUS_LABELS: Record<string, string> = {
  received: "Recibido",
  in_review: "En revisión",
  information_pending: "Información pendiente",
  approved: "Aprobado",
  rejected: "Rechazado",
};

/** Estados en los que la solicitud ya no se puede aprobar. */
const CLOSED_STATUSES = new Set(["approved", "rejected"]);

const approveApplication = sparkSafeCallable("approveWorker");

export function recruitmentView(): RecruitmentView {
  return {
    title: "Reclutamiento",
    kicker: "Candidatos y expedientes",
    collection: "workerApplications",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head"><div><p>Expedientes</p><h2>Candidatos</h2></div><span class="crm-chip">Aprobación habilitada</span></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando candidatos…</div></div>
        <p class="crm-status" id="recruitment-status" role="status"></p>
      </section>
    `,
    renderItem(item) {
      const status = asString(item["status"]);
      const label = STATUS_LABELS[status] || status || "Recibido";
      const id = escapeHtml(asString(item["id"]));
      const approveButton = CLOSED_STATUSES.has(status)
        ? ""
        : `<button type="button" class="crm-row-button" data-approve-application="${id}">Aprobar</button>`;
      return `<article class="crm-list-row"><div><small>${escapeHtml(label)}</small><strong>${escapeHtml(asString(item["fullName"], "Candidato"))}</strong><span>${escapeHtml(asString(item["email"]))} · ${escapeHtml(asString(item["zone"], "Zona sin registrar"))}</span></div><span class="crm-row-actions"><span class="crm-row-status">${escapeHtml(STATUS_LABELS[status] ?? "Recibido")}</span>${approveButton}</span></article>`;
    },
    mount() {
      // La etiqueta del panel no debe prometer lo que el plan no permite.
      if (!firebaseCapabilities.functions) {
        const chip = document.querySelector(".crm-panel .crm-chip");
        if (chip) chip.textContent = "Aprobación pendiente de activar";
      }
      const list = document.querySelector("#module-list");
      const statusEl = document.querySelector<HTMLElement>("#recruitment-status");
      if (!list) return;
      list.addEventListener("click", async (event) => {
        const button = (event.target as HTMLElement).closest<HTMLButtonElement>(
          "[data-approve-application]",
        );
        if (!button || button.disabled) return;
        const applicationId = button.dataset.approveApplication || "";
        if (!applicationId) return;
        const row = button.closest(".crm-list-row");
        const name =
          row?.querySelector("strong")?.textContent?.trim() || "El candidato";
        button.disabled = true;
        button.textContent = "Aprobando…";
        setStatusText(statusEl, "Creando la cuenta del prestador…");
        try {
          const data = (await approveApplication({ applicationId })) as {
            ok?: boolean;
            alreadyApproved?: boolean;
          } | null;
          if (data?.alreadyApproved) {
            setStatusText(
              statusEl,
              `${name} ya estaba aprobado.`,
              "success",
            );
          } else {
            setStatusText(
              statusEl,
              `Cuenta creada para ${name}. Para entrar debe fijar su contraseña con “¿Olvidaste tu contraseña?” en el login.`,
              "success",
            );
          }
          const statusBadge = row?.querySelector(".crm-row-status");
          if (statusBadge) statusBadge.textContent = "Aprobado";
          const small = row?.querySelector("small");
          if (small) small.textContent = "Aprobado";
          button.remove();
        } catch (error) {
          setStatusText(
            statusEl,
            errorMessage(error, "No se pudo aprobar la solicitud."),
            "error",
          );
          button.disabled = false;
          button.textContent = "Aprobar";
        }
      });
    },
  };
}
