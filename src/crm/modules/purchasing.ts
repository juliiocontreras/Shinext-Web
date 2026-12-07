// Compras del Shinext CRM: inventario Shinext Partners, checklists de
// insumos por servicio y faltantes reportados por Partners.
//
// Colecciones Firestore: inventory, supplyChecklists y supplyRequests
// (esta última es la que el shell del CRM lista en #module-list).
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
} from "firebase/firestore/lite";
import { getFirebase } from "../../lib/firebase-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmRecord, CrmView } from "./view";
import { asNumber, asString, formValue, setStatusText } from "./view";

export interface PurchasingView extends CrmView {
  collection: "supplyRequests";
  renderItem: (item: CrmRecord) => string;
  mount: () => Promise<void>;
}

const SUPPLY_STATUS_LABELS: Record<string, string> = {
  reported: "Reportado",
  reviewed: "Revisado",
  preparing_purchasing: "Preparando / comprando",
  ready_for_delivery: "Listo para entrega",
  delivered: "Entregado",
};

const LOAD_ERROR =
  '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';

async function refreshInventory(): Promise<void> {
  try {
    const { db } = await getFirebase();
    const [inventorySnap, checklistSnap] = await Promise.all([
      getDocs(collection(db, "inventory")),
      getDocs(collection(db, "supplyChecklists")),
    ]);
    const inventory = document.querySelector("#inventory-list");
    const checklists = document.querySelector("#checklist-list");

    if (inventory) {
      inventory.innerHTML = inventorySnap.empty
        ? '<div class="crm-empty">Aún no hay inventario registrado.</div>'
        : inventorySnap.docs
            .map((d) => {
              const x = d.data();
              return `<article class="crm-list-row">
            <div><small>${escapeHtml(asString(x["category"]) || "Insumo")}</small><strong>${escapeHtml(asString(x["name"]) || "Insumo")}</strong><span>Existencia: ${asNumber(x["stock"])} ${escapeHtml(asString(x["unit"]) || "pz")} · mínimo ${asNumber(x["minimumStock"])}</span></div>
            <button class="crm-danger-button" type="button" data-delete-inventory="${escapeHtml(d.id)}">Eliminar</button>
          </article>`;
            })
            .join("");
    }

    if (checklists) {
      checklists.innerHTML = checklistSnap.empty
        ? '<div class="crm-empty">Aún no hay checklists configurados.</div>'
        : checklistSnap.docs
            .map((d) => {
              const x = d.data();
              const items = Array.isArray(x["items"])
                ? (x["items"] as unknown[])
                : [];
              return `<article class="crm-list-row">
            <div><small>${escapeHtml(asString(x["serviceType"]) || "Servicio")}</small><strong>${escapeHtml(asString(x["title"]) || "Checklist")}</strong><span>${items.map((item) => escapeHtml(asString(item))).join(" · ")}</span></div>
            <button class="crm-danger-button" type="button" data-delete-checklist="${escapeHtml(d.id)}">Eliminar</button>
          </article>`;
            })
            .join("");
    }

    document.querySelectorAll("[data-delete-inventory]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!(button instanceof HTMLElement)) return;
        const id = button.dataset.deleteInventory;
        if (!id) return;
        const { db } = await getFirebase();
        await deleteDoc(doc(db, "inventory", id));
        await refreshInventory();
      });
    });
    document.querySelectorAll("[data-delete-checklist]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!(button instanceof HTMLElement)) return;
        const id = button.dataset.deleteChecklist;
        if (!id) return;
        const { db } = await getFirebase();
        await deleteDoc(doc(db, "supplyChecklists", id));
        await refreshInventory();
      });
    });
  } catch {
    const inventory = document.querySelector("#inventory-list");
    if (inventory) inventory.innerHTML = LOAD_ERROR;
    const checklists = document.querySelector("#checklist-list");
    if (checklists) checklists.innerHTML = LOAD_ERROR;
  }
}

export function purchasingView(): PurchasingView {
  return {
    title: "Insumos y recursos",
    kicker: "Shinext Partners",
    collection: "supplyRequests",
    html: `
      <section class="crm-content-grid">
        <article class="crm-panel">
          <div class="crm-panel-head"><div><p>Inventario</p><h2>Existencias Shinext</h2></div><span class="crm-chip">Partners</span></div>
          <form id="inventory-form" class="crm-form">
            <label>Insumo<input name="name" required maxlength="120" placeholder="Desengrasante"></label>
            <div class="crm-form-split">
              <label>Categoría<select name="category"><option value="cleaning_products">Productos</option><option value="tools">Herramientas</option><option value="uniform">Uniforme</option></select></label>
              <label>Unidad<input name="unit" required maxlength="30" value="pz"></label>
            </div>
            <div class="crm-form-split">
              <label>Existencia<input name="stock" type="number" min="0" step="0.01" required value="0"></label>
              <label>Mínimo<input name="minimumStock" type="number" min="0" step="0.01" required value="0"></label>
            </div>
            <button class="crm-primary-button" type="submit">Agregar al inventario</button>
            <div id="inventory-status" class="crm-status" aria-live="polite"></div>
          </form>
        </article>

        <article class="crm-panel">
          <div class="crm-panel-head"><div><p>Checklist</p><h2>Insumos por servicio</h2></div></div>
          <form id="checklist-form" class="crm-form">
            <label>Tipo de servicio<input name="serviceType" required maxlength="80" placeholder="Limpieza de hogar"></label>
            <label>Título<input name="title" required maxlength="120" placeholder="Kit básico"></label>
            <label>Lista de insumos <small>Uno por línea</small><textarea name="items" required rows="6" placeholder="Limpiador multiusos\nMicrofibras\nGuantes"></textarea></label>
            <button class="crm-primary-button" type="submit">Guardar checklist</button>
            <div id="checklist-status" class="crm-status" aria-live="polite"></div>
          </form>
        </article>
      </section>

      <section class="crm-content-grid crm-content-lists">
        <article class="crm-panel"><div class="crm-panel-head"><div><p>Stock</p><h2>Inventario actual</h2></div></div><div id="inventory-list" class="crm-list"><div class="crm-empty">Cargando…</div></div></article>
        <article class="crm-panel"><div class="crm-panel-head"><div><p>Preparación</p><h2>Checklists activos</h2></div></div><div id="checklist-list" class="crm-list"><div class="crm-empty">Cargando…</div></div></article>
      </section>

      <section class="crm-panel crm-content-lists">
        <div class="crm-panel-head"><div><p>Solicitudes</p><h2>Faltantes reportados por Partners</h2></div></div>
        <div id="module-list" class="crm-list"><div class="crm-empty">Cargando solicitudes…</div></div>
      </section>
    `,
    renderItem(item) {
      const status = asString(item["status"]);
      return `<article class="crm-list-row"><div><small>${escapeHtml(asString(item["category"]) || "Insumo")}</small><strong>${escapeHtml(asString(item["item"]) || "Solicitud de insumo")}</strong><span>Cantidad ${asNumber(item["quantity"]) || 1} · Partner ${escapeHtml(asString(item["workerUid"]))}</span></div><span class="crm-row-status">${escapeHtml(SUPPLY_STATUS_LABELS[status] || "Reportado")}</span></article>`;
    },
    async mount() {
      const inventoryForm =
        document.querySelector<HTMLFormElement>("#inventory-form");
      const checklistForm =
        document.querySelector<HTMLFormElement>("#checklist-form");

      inventoryForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status = document.querySelector<HTMLElement>("#inventory-status");
        setStatusText(status, "Guardando…");
        try {
          const { db } = await getFirebase();
          await addDoc(collection(db, "inventory"), {
            name: formValue(inventoryForm, "name"),
            category: formValue(inventoryForm, "category"),
            unit: formValue(inventoryForm, "unit"),
            stock: asNumber(new FormData(inventoryForm).get("stock")),
            minimumStock: asNumber(
              new FormData(inventoryForm).get("minimumStock"),
            ),
            updatedAt: serverTimestamp(),
          });
          inventoryForm.reset();
          setStatusText(status, "Inventario actualizado.", "success");
          await refreshInventory();
        } catch (error) {
          setStatusText(
            status,
            errorMessage(error, "No se pudo guardar."),
            "error",
          );
        }
      });

      checklistForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status = document.querySelector<HTMLElement>("#checklist-status");
        setStatusText(status, "Guardando…");
        try {
          const { db } = await getFirebase();
          const items = formValue(checklistForm, "items")
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
          await addDoc(collection(db, "supplyChecklists"), {
            serviceType: formValue(checklistForm, "serviceType"),
            title: formValue(checklistForm, "title"),
            items,
            active: true,
            updatedAt: serverTimestamp(),
          });
          checklistForm.reset();
          setStatusText(status, "Checklist guardado.", "success");
          await refreshInventory();
        } catch (error) {
          setStatusText(
            status,
            errorMessage(error, "No se pudo guardar."),
            "error",
          );
        }
      });

      await refreshInventory();
    },
  };
}
