// Compras del Shinext CRM: inventario Shinext Partners, checklists de
// insumos por servicio y faltantes reportados por Partners.
//
// Todo en Cloudflare (fase 4): D1 inventory/supply_checklists/
// supply_requests vía shinext-admin, con permisos manage_inventory y
// manage_supplies. La foto del faltante vive en R2 privado y se abre por
// endpoint protegido. Avanzar el estado reemplaza la callable
// updateSupplyRequest (transition).
import { authFetch, getAccessToken } from "../../lib/auth-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";
import { asNumber, formValue, setStatusText } from "./view";

export interface PurchasingView extends CrmView {
  mount: () => Promise<void>;
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

const SUPPLY_STATUS_LABELS: Record<string, string> = {
  reported: "Reportado",
  reviewed: "Revisado",
  preparing_purchasing: "Preparando / comprando",
  ready_for_delivery: "Listo para entrega",
  delivered: "Entregado",
};
const SUPPLY_NEXT: Record<string, { status: string; label: string } | null> = {
  reported: { status: "reviewed", label: "Marcar revisado" },
  reviewed: { status: "preparing_purchasing", label: "Preparar / comprar" },
  preparing_purchasing: { status: "ready_for_delivery", label: "Listo para entrega" },
  ready_for_delivery: { status: "delivered", label: "Marcar entregado" },
  delivered: null,
};
const CATEGORY_LABELS: Record<string, string> = {
  cleaning_products: "Productos de limpieza",
  tools: "Herramientas",
  uniform: "Uniforme",
};

const LOAD_ERROR =
  '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';

interface InventoryItem {
  id: string;
  name: string;
  category: string;
  unit: string;
  stock: number;
  minimumStock: number;
}
interface Checklist {
  id: string;
  serviceType: string;
  title: string;
  items: string[];
  active: boolean;
}
interface SupplyRequestRow {
  id: string;
  workerUid: string;
  workerName: string | null;
  category: string;
  item: string;
  quantity: number;
  note: string;
  status: string;
  hasPhoto: boolean;
}

async function openSupplyPhoto(requestId: string): Promise<void> {
  const token = await getAccessToken();
  const response = await fetch(
    `${ADMIN_API}/purchasing/supply-requests/${encodeURIComponent(requestId)}/photo`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || "No se pudo abrir la foto.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function refreshPurchasing(): Promise<void> {
  const inventoryEl = document.querySelector("#inventory-list");
  const checklistsEl = document.querySelector("#checklist-list");
  const requestsEl = document.querySelector("#module-list");
  const statusEl = document.querySelector<HTMLElement>("#purchasing-status");

  const [inventoryData, checklistsData, requestsData] = await Promise.all([
    authFetch<{ inventory?: InventoryItem[] }>(`${ADMIN_API}/purchasing/inventory`).catch(
      () => null,
    ),
    authFetch<{ checklists?: Checklist[] }>(`${ADMIN_API}/purchasing/checklists`).catch(
      () => null,
    ),
    authFetch<{ requests?: SupplyRequestRow[] }>(
      `${ADMIN_API}/purchasing/supply-requests`,
    ).catch(() => null),
  ]);

  if (inventoryEl) {
    inventoryEl.innerHTML = !inventoryData
      ? LOAD_ERROR
      : inventoryData.inventory?.length
        ? inventoryData.inventory
            .map(
              (item) => `<article class="crm-list-row">
            <div><small>${escapeHtml(CATEGORY_LABELS[item.category] || "Insumo")}</small><strong>${escapeHtml(item.name || "Insumo")}</strong><span>Existencia: ${item.stock} ${escapeHtml(item.unit || "pz")} · mínimo ${item.minimumStock}</span></div>
            <button class="crm-danger-button" type="button" data-delete-inventory="${escapeHtml(item.id)}">Eliminar</button>
          </article>`,
            )
            .join("")
        : '<div class="crm-empty">Aún no hay inventario registrado.</div>';
  }

  if (checklistsEl) {
    checklistsEl.innerHTML = !checklistsData
      ? LOAD_ERROR
      : checklistsData.checklists?.length
        ? checklistsData.checklists
            .map(
              (checklist) => `<article class="crm-list-row">
            <div><small>${escapeHtml(checklist.serviceType || "Servicio")}</small><strong>${escapeHtml(checklist.title || "Checklist")}</strong><span>${(checklist.items ?? []).map((item) => escapeHtml(item)).join(" · ")}</span></div>
            <button class="crm-danger-button" type="button" data-delete-checklist="${escapeHtml(checklist.id)}">Eliminar</button>
          </article>`,
            )
            .join("")
        : '<div class="crm-empty">Aún no hay checklists configurados.</div>';
  }

  if (requestsEl) {
    requestsEl.innerHTML = !requestsData
      ? LOAD_ERROR
      : requestsData.requests?.length
        ? requestsData.requests
            .map((request) => {
              const next = SUPPLY_NEXT[request.status] ?? null;
              return `<article class="crm-list-row"><div><small>${escapeHtml(CATEGORY_LABELS[request.category] || "Insumo")}</small><strong>${escapeHtml(request.item || "Solicitud de insumo")}</strong><span>Cantidad ${request.quantity || 1} · Partner ${escapeHtml(request.workerName || request.workerUid)}${request.note ? ` · ${escapeHtml(request.note)}` : ""}</span></div><span class="crm-row-actions"><span class="crm-row-status">${escapeHtml(SUPPLY_STATUS_LABELS[request.status] || "Reportado")}</span>${request.hasPhoto ? `<button class="crm-row-button crm-row-button-secondary" type="button" data-supply-photo="${escapeHtml(request.id)}">Ver foto</button>` : ""}${next ? `<button class="crm-row-button" type="button" data-supply-advance="${escapeHtml(request.id)}" data-next-status="${next.status}">${next.label}</button>` : ""}</span></article>`;
            })
            .join("")
        : '<div class="crm-empty">No hay faltantes reportados por Partners.</div>';
  }

  document.querySelectorAll("[data-delete-inventory]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLElement)) return;
      const id = button.dataset.deleteInventory;
      if (!id) return;
      try {
        await authFetch(`${ADMIN_API}/purchasing/inventory/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        await refreshPurchasing();
      } catch (error) {
        setStatusText(statusEl, errorMessage(error, "No se pudo eliminar."), "error");
      }
    });
  });
  document.querySelectorAll("[data-delete-checklist]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLElement)) return;
      const id = button.dataset.deleteChecklist;
      if (!id) return;
      try {
        await authFetch(`${ADMIN_API}/purchasing/checklists/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        await refreshPurchasing();
      } catch (error) {
        setStatusText(statusEl, errorMessage(error, "No se pudo eliminar."), "error");
      }
    });
  });
  document.querySelectorAll("[data-supply-advance]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLButtonElement)) return;
      const id = button.dataset.supplyAdvance;
      const nextStatus = button.dataset.nextStatus;
      if (!id || !nextStatus) return;
      button.disabled = true;
      try {
        await authFetch(`${ADMIN_API}/purchasing/supply-requests/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify({ status: nextStatus }),
        });
        setStatusText(statusEl, "Solicitud actualizada.", "success");
        await refreshPurchasing();
      } catch (error) {
        button.disabled = false;
        setStatusText(statusEl, errorMessage(error, "No se pudo actualizar."), "error");
      }
    });
  });
  document.querySelectorAll("[data-supply-photo]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!(button instanceof HTMLElement)) return;
      const id = button.dataset.supplyPhoto;
      if (!id) return;
      try {
        await openSupplyPhoto(id);
      } catch (error) {
        setStatusText(statusEl, errorMessage(error, "No se pudo abrir la foto."), "error");
      }
    });
  });
}

export function purchasingView(): PurchasingView {
  return {
    title: "Insumos y recursos",
    kicker: "Shinext Partners",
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
        <p class="crm-status" id="purchasing-status" role="status"></p>
      </section>
    `,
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
          await authFetch(`${ADMIN_API}/purchasing/inventory`, {
            method: "POST",
            body: JSON.stringify({
              name: formValue(inventoryForm, "name"),
              category: formValue(inventoryForm, "category"),
              unit: formValue(inventoryForm, "unit"),
              stock: asNumber(new FormData(inventoryForm).get("stock")),
              minimumStock: asNumber(
                new FormData(inventoryForm).get("minimumStock"),
              ),
            }),
          });
          inventoryForm.reset();
          setStatusText(status, "Inventario actualizado.", "success");
          await refreshPurchasing();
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
          const items = formValue(checklistForm, "items")
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
          await authFetch(`${ADMIN_API}/purchasing/checklists`, {
            method: "POST",
            body: JSON.stringify({
              serviceType: formValue(checklistForm, "serviceType"),
              title: formValue(checklistForm, "title"),
              items,
              active: true,
            }),
          });
          checklistForm.reset();
          setStatusText(status, "Checklist guardado.", "success");
          await refreshPurchasing();
        } catch (error) {
          setStatusText(
            status,
            errorMessage(error, "No se pudo guardar."),
            "error",
          );
        }
      });

      await refreshPurchasing();
    },
  };
}
