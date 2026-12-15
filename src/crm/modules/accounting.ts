// Contabilidad del Shinext CRM: ganancias y pagos a prestadores
// (D1 worker_earnings vía shinext-admin, fase 4 de la migración).
// Marcar pagado/pendiente reemplaza la callable markWorkerPayment.
import { authFetch } from "../../lib/auth-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";
import { setStatusText } from "./view";

export interface AccountingView extends CrmView {
  mount: () => Promise<void>;
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

interface Earning {
  id: string;
  serviceId: string;
  workerUid: string;
  workerName: string | null;
  amount: number;
  paymentStatus: string;
  generatedAt: string;
  paidAt: string | null;
  serviceType: string | null;
  zone: string | null;
  requestedDate: string | null;
}

interface EarningsResponse {
  earnings?: Earning[];
  total?: number;
  paid?: number;
  pending?: number;
}

const SERVICE_LABELS: Record<string, string> = {
  home: "Casa y hogar",
  airbnb: "Airbnb",
  office: "Oficina",
  commerce: "Comercio",
  industrial: "Industrial",
};

function moneyMxn(amount: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
  }).format(amount);
}

export function accountingView(): AccountingView {
  return {
    title: "Contabilidad",
    kicker: "Ganancias y pagos",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head"><div><p>Finanzas</p><h2>Pagos a Trabajadores Shinext</h2></div><span class="crm-chip" id="accounting-summary">Cargando…</span></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando movimientos…</div></div>
        <p class="crm-status" id="accounting-status" role="status"></p>
      </section>
    `,
    async mount() {
      const list = document.querySelector("#module-list");
      const summary = document.querySelector("#accounting-summary");
      const status = document.querySelector<HTMLElement>("#accounting-status");
      if (!list) return;

      const render = async (): Promise<void> => {
        let data: EarningsResponse;
        try {
          data = await authFetch<EarningsResponse>(`${ADMIN_API}/accounting/earnings`);
        } catch {
          list.innerHTML =
            '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';
          if (summary) summary.textContent = "Sin acceso";
          return;
        }
        const earnings = data.earnings ?? [];
        if (summary) {
          summary.textContent = `Pendiente ${moneyMxn(data.pending ?? 0)} · Pagado ${moneyMxn(data.paid ?? 0)}`;
        }
        list.innerHTML = earnings.length
          ? earnings
              .map((earning) => {
                const paid = earning.paymentStatus === "paid";
                const service = [
                  SERVICE_LABELS[earning.serviceType ?? ""] || earning.serviceType || "Servicio",
                  earning.zone || "",
                  earning.requestedDate || "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `<article class="crm-list-row"><div><small>${paid ? "Pagado" : "Pendiente"}</small><strong>${escapeHtml(moneyMxn(earning.amount))}</strong><span>${escapeHtml(service)} · ${escapeHtml(earning.workerName || earning.workerUid)}</span></div><span class="crm-row-actions"><span class="crm-row-status">${paid ? "Pagado" : "Pendiente"}</span><button class="crm-row-button${paid ? " crm-row-button-secondary" : ""}" type="button" data-earning-payment="${escapeHtml(earning.serviceId)}" data-next-status="${paid ? "pending" : "paid"}">${paid ? "Marcar pendiente" : "Marcar pagado"}</button></span></article>`;
              })
              .join("")
          : '<div class="crm-empty">Aún no hay ganancias generadas. Se crean al cerrar un servicio completado en Operaciones.</div>';

        list
          .querySelectorAll<HTMLButtonElement>("[data-earning-payment]")
          .forEach((button) => {
            button.addEventListener("click", async () => {
              const serviceId = button.dataset.earningPayment ?? "";
              const paymentStatus = button.dataset.nextStatus ?? "";
              button.disabled = true;
              setStatusText(status, "Actualizando pago…");
              try {
                await authFetch(
                  `${ADMIN_API}/accounting/earnings/${encodeURIComponent(serviceId)}/payment`,
                  { method: "POST", body: JSON.stringify({ paymentStatus }) },
                );
                setStatusText(
                  status,
                  paymentStatus === "paid" ? "Pago marcado como pagado." : "Pago marcado como pendiente.",
                  "success",
                );
                await render();
              } catch (error) {
                button.disabled = false;
                setStatusText(status, errorMessage(error, "No se pudo actualizar el pago."), "error");
              }
            });
          });
      };

      await render();
    },
  };
}
