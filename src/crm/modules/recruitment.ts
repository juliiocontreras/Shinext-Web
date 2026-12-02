// Reclutamiento del Shinext CRM: solicitudes de prestadores
// (colección Firestore workerApplications).
import { escapeHtml } from "../../lib/format";
import type { CrmRecord, CrmView } from "./view";
import { asString } from "./view";

export interface RecruitmentView extends CrmView {
  collection: "workerApplications";
  renderItem: (item: CrmRecord) => string;
}

const STATUS_LABELS: Record<string, string> = {
  received: "Recibido",
  in_review: "En revisión",
  information_pending: "Información pendiente",
  approved: "Aprobado",
  rejected: "Rechazado",
};

export function recruitmentView(): RecruitmentView {
  return {
    title: "Reclutamiento",
    kicker: "Candidatos y expedientes",
    collection: "workerApplications",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head"><div><p>Expedientes</p><h2>Candidatos</h2></div><span class="crm-chip">Aprobación habilitada</span></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando candidatos…</div></div>
      </section>
    `,
    renderItem(item) {
      const status = asString(item["status"]);
      const label = STATUS_LABELS[status] || status || "Recibido";
      return `<article class="crm-list-row"><div><small>${escapeHtml(label)}</small><strong>${escapeHtml(asString(item["fullName"], "Candidato"))}</strong><span>${escapeHtml(asString(item["email"]))} · ${escapeHtml(asString(item["zone"], "Zona sin registrar"))}</span></div><span class="crm-row-status">${escapeHtml(STATUS_LABELS[status] ?? "Recibido")}</span></article>`;
    },
  };
}
