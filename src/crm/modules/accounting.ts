// Contabilidad del Shinext CRM: ganancias y pagos a prestadores
// (colección Firestore workerEarnings).
import { escapeHtml } from "../../lib/format";
import type { CrmRecord, CrmView } from "./view";
import { asNumber, asString } from "./view";

export interface AccountingView extends CrmView {
  collection: "workerEarnings";
  renderItem: (item: CrmRecord) => string;
}

export function accountingView(): AccountingView {
  return {
    title: "Contabilidad",
    kicker: "Ganancias y pagos",
    collection: "workerEarnings",
    html: `
      <section class="crm-panel">
        <div class="crm-panel-head"><div><p>Finanzas V1</p><h2>Pagos a Trabajadores Shinext</h2></div></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando movimientos…</div></div>
      </section>
    `,
    renderItem(item) {
      // Como en el original: formato MXN sin maximumFractionDigits.
      const amount = new Intl.NumberFormat("es-MX", {
        style: "currency",
        currency: "MXN",
      }).format(asNumber(item["amount"]));
      const paid = item["paymentStatus"] === "paid";
      return `<article class="crm-list-row"><div><small>${paid ? "Pagado" : "Pendiente"}</small><strong>${escapeHtml(amount)}</strong><span>Servicio ${escapeHtml(asString(item["serviceId"]))} · Trabajador ${escapeHtml(asString(item["workerUid"]))}</span></div><span class="crm-row-status">${paid ? "Pagado" : "Pendiente"}</span></article>`;
    },
  };
}
