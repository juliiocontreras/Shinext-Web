// Operaciones del Shinext CRM: solicitudes de servicio y asignaciones.
//
// Todo viene del Worker shinext-admin con el token propio (fase 4):
// leads (GET /leads, POST /leads/:id/status), cierre que genera la
// ganancia (POST /leads/:id/close, reemplaza closeService) e
// incidencias/alertas del portal (GET /operations/incidents|alerts).
// La colección heredada serviceRequests ya no se lee.
import { authFetch } from "../../lib/auth-client";
import { errorMessage, escapeHtml, money } from "../../lib/format";
import type { CrmRecord, CrmView } from "./view";
import { asNumber, asString } from "./view";

export interface OperationsView extends CrmView {
  mount: () => Promise<void>;
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

const LABELS: Record<string, string> = {
  home: "Casa y hogar",
  airbnb: "Airbnb",
  office: "Oficina",
  commerce: "Comercio",
  industrial: "Industrial",
  pending: "Nueva",
  assigned: "Asignada",
  confirmed: "Confirmada",
  in_progress: "En curso",
  completed: "Finalizada",
  cancelled: "Cancelada",
};

function label(value: string): string {
  return LABELS[value] || value || "Por confirmar";
}

/** Solicitud tal como la devuelve el Worker (GET /leads). */
export interface CloudLead extends CrmRecord {
  status?: string;
  requested_date?: string;
  time_window?: string;
  service_type?: string;
  client_price?: number;
  zone?: string;
  client_name?: string;
  client_phone?: string;
  supplies_source?: string;
  frequency?: string;
  assigned_worker_uid?: string;
  worker_earning?: number;
  provider_rating?: number;
  completed_services?: number;
  recurrence_status?: string;
  repeat_of_lead_id?: string;
  next_suggested_date?: string;
  client_confirmation_status?: string;
  queued_reminders?: number;
  commission_rate?: number;
  payment_status?: string;
  service_stage?: string;
  earning_payment_status?: string;
}

interface LifecycleAction {
  status: string;
  label: string;
}

function lifecycleAction(item: CloudLead): LifecycleAction | null {
  if (item.status === "assigned")
    return { status: "confirmed", label: "Confirmar servicio" };
  if (item.status === "confirmed")
    return { status: "in_progress", label: "Iniciar servicio" };
  if (item.status === "in_progress")
    return { status: "completed", label: "Marcar finalizado" };
  return null;
}

function recurrenceLabel(item: CloudLead): string {
  const base =
    item.frequency === "once"
      ? "Una vez"
      : item.frequency === "weekly"
        ? "Semanal"
        : item.frequency === "biweekly"
          ? "Quincenal"
          : "Mensual";
  const state =
    item.recurrence_status === "paused"
      ? " · Pausada"
      : item.recurrence_status === "active"
        ? " · Activa"
        : "";
  const repeat = item.repeat_of_lead_id ? " · Repetición" : "";
  const next = item.next_suggested_date
    ? ` · Próxima: ${escapeHtml(item.next_suggested_date)}`
    : "";
  return `${base}${state}${repeat}${next}`;
}

function renderLead(item: CloudLead): string {
  const date = [asString(item.requested_date), asString(item.time_window)]
    .filter(Boolean)
    .join(" · ");
  const action = lifecycleAction(item);
  const rating = asNumber(item.provider_rating);
  const completed = asNumber(item.completed_services);
  const reputation =
    rating > 0
      ? `${rating.toFixed(1)} / 5 · ${completed} calificación(es)`
      : "Sin historial";
  const quality = rating > 0 && rating < 4 ? " · Revisar calidad" : "";
  const confirmation =
    item.client_confirmation_status === "confirmed"
      ? "Confirmado"
      : item.client_confirmation_status === "needs_reschedule"
        ? "Solicita cambio de fecha"
        : "Pendiente";
  const payment =
    item.payment_status === "paid"
      ? "Pagado"
      : item.payment_status === "pending"
        ? "Pendiente"
        : "Aún no iniciado";
  return `<article class="crm-list-row crm-service-row" data-lead-id="${escapeHtml(item.id)}">
    <div>
      <small>${escapeHtml(label(asString(item.status)))} · ${escapeHtml(date)}</small>
      <strong>${escapeHtml(label(asString(item.service_type)))} · ${money(item.client_price)}</strong>
      <span>${escapeHtml(asString(item.zone) || "Zona por confirmar")} · ${escapeHtml(asString(item.client_name) || "Cliente")} · ${escapeHtml(asString(item.client_phone))}</span>
      <span>${item.supplies_source === "shinext" ? "Insumos Shinext Partner" : "Prestador lleva insumos"} · ${escapeHtml(asString(item.frequency) || "once")}</span>
      <span>Prestador: ${item.assigned_worker_uid ? escapeHtml(item.assigned_worker_uid) : "Pendiente de asignación"} · Ganancia: ${money(item.worker_earning)}</span>
      <span>Reputación: ${reputation}${quality}</span>
      <span>Recurrencia: ${recurrenceLabel(item)}</span>
      <span>Confirmación cliente: ${confirmation} · Recordatorios: ${asNumber(item.queued_reminders)}</span>
      <span>Comisión Shinext: ${asNumber(item.commission_rate) * 100}% · Pago: ${payment}</span>
    </div>
    <div class="crm-service-actions">
      <span class="crm-row-status">${escapeHtml(label(asString(item.status)))}</span>
      ${action ? `<button class="crm-primary-button crm-inline-action" type="button" data-lead-status="${escapeHtml(action.status)}">${escapeHtml(action.label)}</button>` : ""}${item.status === "completed" && !item.earning_payment_status ? `<button class="crm-primary-button crm-inline-action" type="button" data-lead-close="1">Cerrar y generar ganancia</button>` : ""}${item.earning_payment_status ? `<span class="crm-row-status">Ganancia ${item.earning_payment_status === "paid" ? "pagada" : "pendiente de pago"}</span>` : ""}
    </div>
  </article>`;
}

async function adminFetch(
  path: string,
  options: RequestInit = {},
): Promise<Record<string, unknown>> {
  return authFetch<Record<string, unknown>>(`${ADMIN_API}${path}`, options);
}

async function loadCloudLeads(): Promise<CloudLead[]> {
  const payload = await adminFetch("/leads");
  return Array.isArray(payload["leads"])
    ? (payload["leads"] as CloudLead[])
    : [];
}

async function renderCloudLeads(): Promise<void> {
  const list = document.querySelector("#module-list");
  if (!list) return;
  const leads = await loadCloudLeads();
  list.innerHTML = leads.length
    ? leads.map(renderLead).join("")
    : '<div class="crm-empty">No hay solicitudes para mostrar.</div>';

  list.querySelectorAll("[data-lead-status]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLButtonElement)) return;
      const row = button.closest("[data-lead-id]");
      const leadId =
        row instanceof HTMLElement ? row.dataset.leadId : undefined;
      const nextStatus = button.dataset.leadStatus;
      if (!leadId || !nextStatus) return;
      button.disabled = true;
      const original = button.textContent;
      button.textContent = "Actualizando…";
      try {
        await adminFetch(`/leads/${encodeURIComponent(leadId)}/status`, {
          method: "POST",
          body: JSON.stringify({ status: nextStatus }),
        });
        await renderCloudLeads();
      } catch (error) {
        button.disabled = false;
        button.textContent = original;
        window.alert(errorMessage(error, "No se pudo completar la acción."));
      }
    });
  });

  list.querySelectorAll("[data-lead-close]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLButtonElement)) return;
      const row = button.closest("[data-lead-id]");
      const leadId =
        row instanceof HTMLElement ? row.dataset.leadId : undefined;
      if (!leadId) return;
      button.disabled = true;
      const original = button.textContent;
      button.textContent = "Cerrando…";
      try {
        await adminFetch(`/leads/${encodeURIComponent(leadId)}/close`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        await renderCloudLeads();
      } catch (error) {
        button.disabled = false;
        button.textContent = original;
        window.alert(errorMessage(error, "No se pudo cerrar el servicio."));
      }
    });
  });
}

interface IncidentRow {
  id: string;
  leadId: string;
  description: string;
  status: string;
  reporterName: string | null;
  serviceType: string | null;
  zone: string | null;
  requestedDate: string | null;
  createdAt: string;
}

async function renderIncidents(): Promise<void> {
  const list = document.querySelector("#incidents-list");
  if (!list) return;
  let incidents: IncidentRow[] = [];
  try {
    const payload = await adminFetch("/operations/incidents");
    incidents = Array.isArray(payload["incidents"])
      ? (payload["incidents"] as IncidentRow[])
      : [];
  } catch {
    list.innerHTML =
      '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';
    return;
  }
  list.innerHTML = incidents.length
    ? incidents
        .map((incident) => {
          const open = incident.status === "open";
          const meta = [
            label(asString(incident.serviceType)),
            incident.zone || "",
            incident.requestedDate || "",
            incident.reporterName ? `Reportó ${incident.reporterName}` : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return `<article class="crm-list-row"><div><small>${open ? "Incidencia abierta" : "Incidencia resuelta"}</small><strong>${escapeHtml(incident.description)}</strong><span>${escapeHtml(meta)}</span></div><span class="crm-row-actions"><span class="crm-row-status">${open ? "Abierta" : "Resuelta"}</span>${open ? `<button class="crm-row-button" type="button" data-incident-resolve="${escapeHtml(incident.id)}">Resolver</button>` : ""}</span></article>`;
        })
        .join("")
    : '<div class="crm-empty">Sin incidencias reportadas.</div>';

  list.querySelectorAll("[data-incident-resolve]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLButtonElement)) return;
      const id = button.dataset.incidentResolve;
      if (!id) return;
      button.disabled = true;
      try {
        await adminFetch(`/operations/incidents/${encodeURIComponent(id)}/resolve`, {
          method: "POST",
          body: JSON.stringify({}),
        });
        await renderIncidents();
        await renderCloudLeads().catch(() => {});
      } catch (error) {
        button.disabled = false;
        window.alert(errorMessage(error, "No se pudo resolver la incidencia."));
      }
    });
  });
}

export function operationsView(): OperationsView {
  return {
    title: "Operaciones",
    kicker: "Servicios y asignaciones",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head">
          <div><p>Operación</p><h2>Solicitudes de servicio</h2></div>
          <span class="crm-chip">Autoasignación activa</span>
        </div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando solicitudes…</div></div>
      </section>
      <section class="crm-panel crm-content-lists">
        <div class="crm-panel-head">
          <div><p>Seguimiento</p><h2>Incidencias de servicio</h2></div>
        </div>
        <div id="incidents-list" class="crm-list"><div class="crm-empty">Cargando incidencias…</div></div>
      </section>
    `,
    async mount() {
      try {
        await renderCloudLeads();
      } catch {
        const list = document.querySelector("#module-list");
        if (list) {
          list.innerHTML =
            '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';
        }
      }
      await renderIncidents();
    },
  };
}
