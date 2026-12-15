// Panel del Shinext CRM: resumen operativo con conteos reales de
// shinext-admin (GET /dashboard, fase 4) y alertas abiertas.
import { authFetch } from "../../lib/auth-client";
import { escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";

export interface DashboardView extends CrmView {
  mount: () => Promise<void>;
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

interface DashboardAlert {
  id: string;
  type: string;
  priority: string;
  title: string;
  createdAt: string;
}

interface DashboardResponse {
  metrics?: {
    unassigned?: number;
    pendingOffers?: number;
    openIncidents?: number;
    reportedSupplies?: number;
  };
  alerts?: DashboardAlert[];
}

export function dashboardView(): DashboardView {
  return {
    title: "Panel",
    kicker: "Resumen operativo",
    html: `
      <section class="crm-hero-card">
        <div><p>Centro de control</p><h2>Lo que necesita atención hoy</h2><span>Indicadores en vivo de la operación en Cloudflare.</span></div>
      </section>
      <section class="crm-metric-grid" id="dashboard-metrics">
        <article><small>Solicitudes sin asignar</small><strong data-metric="unassigned">—</strong></article>
        <article><small>Ofertas pendientes</small><strong data-metric="offers">—</strong></article>
        <article><small>Incidencias abiertas</small><strong data-metric="incidents">—</strong></article>
        <article><small>Insumos reportados</small><strong data-metric="supplies">—</strong></article>
      </section>
      <section class="crm-panel"><div class="crm-panel-head"><div><p>Pendientes</p><h2>Acciones prioritarias</h2></div></div><div id="dashboard-alerts" class="crm-list"><div class="crm-empty">Cargando pendientes…</div></div></section>
    `,
    async mount() {
      const alertsEl = document.querySelector("#dashboard-alerts");
      let data: DashboardResponse;
      try {
        data = await authFetch<DashboardResponse>(`${ADMIN_API}/dashboard`);
      } catch {
        if (alertsEl) {
          alertsEl.innerHTML =
            '<div class="crm-empty">No se pudieron cargar los indicadores.</div>';
        }
        return;
      }
      const metrics = data.metrics ?? {};
      const values: Record<string, number> = {
        unassigned: metrics.unassigned ?? 0,
        offers: metrics.pendingOffers ?? 0,
        incidents: metrics.openIncidents ?? 0,
        supplies: metrics.reportedSupplies ?? 0,
      };
      document
        .querySelectorAll<HTMLElement>("[data-metric]")
        .forEach((node) => {
          const key = node.dataset.metric ?? "";
          if (key in values) node.textContent = String(values[key]);
        });
      if (alertsEl) {
        const alerts = data.alerts ?? [];
        alertsEl.innerHTML = alerts.length
          ? alerts
              .map(
                (alert) =>
                  `<article class="crm-list-row"><div><small>${escapeHtml(alert.priority === "high" ? "Prioridad alta" : "Alerta")}</small><strong>${escapeHtml(alert.title)}</strong><span>Revisar en Operaciones · Incidencias de servicio</span></div><span class="crm-row-status">Abierta</span></article>`,
              )
              .join("")
          : '<div class="crm-empty">Sin pendientes por ahora.</div>';
      }
    },
  };
}
