// Operaciones del Shinext CRM: solicitudes de servicio y asignaciones.
//
// La lista principal viene del Worker shinext-admin
// (GET /leads, POST /leads/:id/status) con Bearer del idToken de Firebase.
// El shell del CRM además lista la colección Firestore serviceRequests como
// respaldo; si el Worker falla, se conserva esa lista ya cargada.
import { getFirebase } from "../../lib/firebase-client";
import { errorMessage, escapeHtml, money } from "../../lib/format";
import type { CrmRecord, CrmView } from "./view";
import { asNumber, asString } from "./view";

export interface OperationsView extends CrmView {
  collection: "serviceRequests";
  renderItem: (item: CrmRecord) => string;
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
      ${action ? `<button class="crm-primary-button crm-inline-action" type="button" data-lead-status="${escapeHtml(action.status)}">${escapeHtml(action.label)}</button>` : ""}
    </div>
  </article>`;
}

async function adminFetch(
  path: string,
  options: RequestInit = {},
): Promise<Record<string, unknown>> {
  const { auth } = await getFirebase();
  if (!auth.currentUser) throw new Error("Inicia sesión.");
  const token = await auth.currentUser.getIdToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (
    options.headers &&
    typeof options.headers === "object" &&
    !Array.isArray(options.headers) &&
    !(options.headers instanceof Headers)
  ) {
    Object.assign(headers, options.headers);
  }
  const response = await fetch(`${ADMIN_API}${path}`, {
    ...options,
    headers,
  });
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok)
    throw new Error(asString(body["error"], "No se pudo completar la acción."));
  return body;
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
}

export function operationsView(): OperationsView {
  return {
    title: "Operaciones",
    kicker: "Servicios y asignaciones",
    collection: "serviceRequests",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head">
          <div><p>Operación</p><h2>Solicitudes de servicio</h2></div>
          <span class="crm-chip">Autoasignación activa</span>
        </div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando solicitudes…</div></div>
      </section>
    `,
    renderItem(item) {
      return `<article class="crm-list-row"><div><small>${escapeHtml(asString(item["status"]) || "Nueva")}</small><strong>${escapeHtml(asString(item["serviceType"]) || "Servicio de limpieza")}</strong><span>${escapeHtml(asString(item["zone"]) || "Zona por confirmar")} · ${escapeHtml(asString(item["clientContactName"]) || asString(item["clientName"]) || "Cliente")}</span></div><span class="crm-row-status">${item["assignedWorkerUid"] ? "Asignado" : "Pendiente"}</span></article>`;
    },
    async mount() {
      try {
        await renderCloudLeads();
      } catch {
        // Keep the Firestore-rendered fallback already loaded by the CRM shell.
      }
    },
  };
}
