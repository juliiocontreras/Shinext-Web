// Contenido del Shinext CRM: videos del blog (media_embeds) y banners
// (banner_campaigns), gestionados en Cloudflare D1 vía el Worker
// shinext-admin (permiso manage_content). Fase 2 de la migración fuera
// de Firebase (2026-12-15): antes esto iba a las Cloud Functions
// saveMediaEmbed/saveBannerCampaign, bloqueadas en el plan Spark.
import { httpsCallable } from "firebase/functions";
import { firebaseCapabilities, getFirebase } from "../../lib/firebase-client";
import { authFetch } from "../../lib/auth-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";
import { asNumber, asString, formValue, setStatusText } from "./view";

export interface ContentView extends CrmView {
  collection?: undefined;
  renderItem?: undefined;
  mount: () => Promise<void>;
}

type SparkModeError = Error & { code?: string };

// Reclutamiento (approveWorker) aún usa este puente hasta la fase 3 de
// la migración; Contenido ya no lo usa.
export function sparkSafeCallable(
  name: string,
): (payload: Record<string, unknown>) => Promise<unknown> {
  return async (payload) => {
    const { functions } = await getFirebase();
    if (!firebaseCapabilities.functions) {
      const error: SparkModeError = new Error(
        "Esta acción está temporalmente deshabilitada mientras Shinext opera en modo gratuito de Firebase.",
      );
      error.code = "shinext/spark-mode";
      throw error;
    }
    const invoke = httpsCallable(functions, name);
    return (await invoke(payload)).data;
  };
}

const ADMIN_API = "https://shinext-admin.juliiocontreras.workers.dev";

interface BannerRecord {
  id: string;
  placement: string;
  type: string;
  title: string;
  text: string;
  cta: string;
  href: string;
  image: string | null;
  audience: string;
  device: string;
  priority: number;
  active: boolean;
  startAt: string | null;
  endAt: string | null;
}

interface MediaRecord {
  id: string;
  articleSlug: string;
  provider: string;
  title: string;
  description: string;
  canonicalUrl: string;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  priority: number;
  active: boolean;
}

let bannersCache: BannerRecord[] = [];
let mediaCache: MediaRecord[] = [];
let editingBannerId: string | null = null;
let editingMediaId: string | null = null;

const LOAD_ERROR =
  '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';

function rowActions(kind: "banner" | "media", id: string, active: boolean): string {
  return `<div class="crm-row-actions">
    <span class="crm-row-status">${active ? "Activo" : "Inactivo"}</span>
    <button class="crm-row-button crm-row-button-secondary" type="button" data-content-edit="${kind}" data-content-id="${escapeHtml(id)}">Editar</button>
    <button class="crm-row-button" type="button" data-content-toggle="${kind}" data-content-id="${escapeHtml(id)}" data-content-active="${active ? "false" : "true"}">${active ? "Desactivar" : "Activar"}</button>
  </div>`;
}

async function refreshLists(): Promise<void> {
  const media = document.querySelector("#content-media-list");
  const banners = document.querySelector("#content-banner-list");
  try {
    const [mediaPayload, bannerPayload] = await Promise.all([
      authFetch<{ media?: MediaRecord[] }>(`${ADMIN_API}/content/media`),
      authFetch<{ banners?: BannerRecord[] }>(`${ADMIN_API}/content/banners`),
    ]);
    mediaCache = mediaPayload.media ?? [];
    bannersCache = bannerPayload.banners ?? [];
    if (media) {
      media.innerHTML = mediaCache.length
        ? mediaCache
            .map(
              (x) =>
                `<article class="crm-list-row"><div><small>${escapeHtml(x.provider || "video")} · ${escapeHtml(x.articleSlug)}</small><strong>${escapeHtml(x.title || "Video")}</strong><span>Prioridad ${asNumber(x.priority)}</span></div>${rowActions("media", x.id, x.active)}</article>`,
            )
            .join("")
        : '<div class="crm-empty">Aún no hay videos administrados.</div>';
    }
    if (banners) {
      banners.innerHTML = bannersCache.length
        ? bannersCache
            .map(
              (x) =>
                `<article class="crm-list-row"><div><small>${escapeHtml(x.placement || "banner")} · prioridad ${asNumber(x.priority)}</small><strong>${escapeHtml(x.title || "Campaña")}</strong><span>${escapeHtml(x.text)}</span></div>${rowActions("banner", x.id, x.active)}</article>`,
            )
            .join("")
        : '<div class="crm-empty">Aún no hay banners administrados.</div>';
    }
  } catch {
    if (media) media.innerHTML = LOAD_ERROR;
    if (banners) banners.innerHTML = LOAD_ERROR;
  }
}

function setField(form: HTMLFormElement, name: string, value: string): void {
  const field = form.elements.namedItem(name) as
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement
    | null;
  if (field) field.value = value;
}

function dateInputValue(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

function setEditing(
  form: HTMLFormElement,
  submitLabel: string,
  editing: boolean,
): void {
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  if (submit) submit.textContent = submitLabel;
  const cancel = form.querySelector<HTMLButtonElement>("[data-content-cancel]");
  if (cancel) cancel.hidden = !editing;
}

export function contentView(): ContentView {
  return {
    title: "Contenido",
    kicker: "Blog, videos y banners",
    html: `
   <section class="crm-content-grid">
    <article class="crm-panel">
      <div class="crm-panel-head"><div><p>Multimedia</p><h2>Enlazar video al Blog</h2></div><span class="crm-chip">YouTube / TikTok</span></div>
      <form id="media-form" class="crm-form">
       <label>Artículo (slug)<input name="articleSlug" required placeholder="limpieza-profunda-vs-mantenimiento"></label>
       <label>Título del video<input name="title" required maxlength="160" placeholder="Consejos Shinext"></label>
       <label>URL oficial<input name="url" type="url" required placeholder="https://www.youtube.com/watch?v=..."></label>
       <label>Descripción<input name="description" maxlength="300"></label>
       <label>Miniatura <small>(opcional, recomendada para VideoObject)</small><input name="thumbnailUrl" type="url" placeholder="https://..."></label>
       <div class="crm-form-split"><label>Fecha de publicación <small>(opcional)</small><input name="publishedAt" type="date"></label><label>Prioridad<input name="priority" type="number" min="0" max="999" value="0"></label></div>
       <button class="crm-primary-button" type="submit">Guardar video</button>
       <button class="crm-row-button crm-row-button-secondary" type="button" data-content-cancel hidden>Cancelar edición</button>
       <div id="media-form-status" class="crm-status" aria-live="polite"></div>
      </form>
    </article>
    <article class="crm-panel">
      <div class="crm-panel-head"><div><p>Campañas</p><h2>Crear banner</h2></div></div>
      <form id="banner-form" class="crm-form">
       <label>Ubicación<select name="placement"><option value="hero">Hero</option><option value="services">Servicios</option><option value="cta">CTA</option><option value="blog">Blog</option><option value="distributor">Distribuidores</option></select></label>
       <label>Título<input name="title" required maxlength="160"></label>
       <label>Texto<textarea name="text" required maxlength="300" rows="3"></textarea></label>
       <label>Texto del botón<input name="cta" required maxlength="80" value="Conocer más"></label>
       <label>Enlace<input name="href" required placeholder="/blog/... o https://..."></label>
       <label>Imagen <small>(opcional, URL https)</small><input name="image" type="url" placeholder="https://..."></label>
       <div class="crm-form-split"><label>Audiencia<select name="audience"><option value="client">Clientes</option><option value="worker">Trabajadores</option><option value="both">Ambos</option></select></label><label>Dispositivo<select name="device"><option value="all">Todos</option><option value="mobile">Móvil</option><option value="desktop">Escritorio</option></select></label></div>
       <div class="crm-form-split"><label>Prioridad<input name="priority" type="number" min="0" max="999" value="0"></label><label>Tipo<select name="type"><option value="promotion">Promoción</option><option value="content">Guía</option><option value="distributor">Alianzas</option></select></label></div>
       <div class="crm-form-split"><label>Desde <small>(opcional)</small><input name="startAt" type="date"></label><label>Hasta <small>(opcional)</small><input name="endAt" type="date"></label></div>
       <button class="crm-primary-button" type="submit">Crear banner</button>
       <button class="crm-row-button crm-row-button-secondary" type="button" data-content-cancel hidden>Cancelar edición</button>
       <div id="banner-form-status" class="crm-status" aria-live="polite"></div>
      </form>
    </article>
   </section>
   <section class="crm-content-grid crm-content-lists">
    <article class="crm-panel"><div class="crm-panel-head"><div><p>Videos</p><h2>Multimedia registrada</h2></div></div><div id="content-media-list" class="crm-list"><div class="crm-empty">Cargando…</div></div></article>
    <article class="crm-panel"><div class="crm-panel-head"><div><p>Banners</p><h2>Campañas registradas</h2></div></div><div id="content-banner-list" class="crm-list"><div class="crm-empty">Cargando…</div></div></article>
   </section>
  `,
    async mount() {
      editingBannerId = null;
      editingMediaId = null;
      await refreshLists();
      const mediaForm = document.querySelector<HTMLFormElement>("#media-form");
      const bannerForm =
        document.querySelector<HTMLFormElement>("#banner-form");

      const resetMediaForm = (): void => {
        editingMediaId = null;
        mediaForm?.reset();
        if (mediaForm) setEditing(mediaForm, "Guardar video", false);
      };
      const resetBannerForm = (): void => {
        editingBannerId = null;
        bannerForm?.reset();
        if (bannerForm) setEditing(bannerForm, "Crear banner", false);
      };
      mediaForm
        ?.querySelector("[data-content-cancel]")
        ?.addEventListener("click", resetMediaForm);
      bannerForm
        ?.querySelector("[data-content-cancel]")
        ?.addEventListener("click", resetBannerForm);

      document
        .querySelectorAll<HTMLElement>(".crm-content-lists")
        .forEach((list) =>
          list.addEventListener("click", async (event) => {
            const button = (event.target as HTMLElement).closest<
              HTMLButtonElement
            >("[data-content-edit],[data-content-toggle]");
            if (!button) return;
            const kind = button.dataset.contentEdit
              ? "edit"
              : "toggle";
            const target = (button.dataset.contentEdit ||
              button.dataset.contentToggle) as "banner" | "media";
            const id = button.dataset.contentId ?? "";
            if (kind === "edit" && target === "banner" && bannerForm) {
              const banner = bannersCache.find((x) => x.id === id);
              if (!banner) return;
              editingBannerId = id;
              setField(bannerForm, "placement", banner.placement);
              setField(bannerForm, "title", banner.title);
              setField(bannerForm, "text", banner.text);
              setField(bannerForm, "cta", banner.cta);
              setField(bannerForm, "href", banner.href);
              setField(bannerForm, "image", banner.image ?? "");
              setField(bannerForm, "audience", banner.audience);
              setField(bannerForm, "device", banner.device);
              setField(bannerForm, "priority", String(banner.priority));
              setField(bannerForm, "type", banner.type);
              setField(bannerForm, "startAt", dateInputValue(banner.startAt));
              setField(bannerForm, "endAt", dateInputValue(banner.endAt));
              setEditing(bannerForm, "Guardar cambios", true);
              bannerForm.scrollIntoView({ behavior: "smooth", block: "start" });
              return;
            }
            if (kind === "edit" && target === "media" && mediaForm) {
              const media = mediaCache.find((x) => x.id === id);
              if (!media) return;
              editingMediaId = id;
              setField(mediaForm, "articleSlug", media.articleSlug);
              setField(mediaForm, "title", media.title);
              setField(mediaForm, "url", media.canonicalUrl);
              setField(mediaForm, "description", media.description);
              setField(mediaForm, "thumbnailUrl", media.thumbnailUrl ?? "");
              setField(
                mediaForm,
                "publishedAt",
                dateInputValue(media.publishedAt),
              );
              setField(mediaForm, "priority", String(media.priority));
              setEditing(mediaForm, "Guardar cambios", true);
              mediaForm.scrollIntoView({ behavior: "smooth", block: "start" });
              return;
            }
            // Activar / desactivar.
            button.disabled = true;
            try {
              await authFetch(
                `${ADMIN_API}/content/${target === "banner" ? "banners" : "media"}/${encodeURIComponent(id)}`,
                {
                  method: "PATCH",
                  body: JSON.stringify({
                    active: button.dataset.contentActive === "true",
                  }),
                },
              );
              await refreshLists();
            } catch (error) {
              button.disabled = false;
              const status = document.querySelector<HTMLElement>(
                target === "banner"
                  ? "#banner-form-status"
                  : "#media-form-status",
              );
              setStatusText(
                status,
                errorMessage(error, "No se pudo actualizar."),
                "error",
              );
            }
          }),
        );

      mediaForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status =
          document.querySelector<HTMLElement>("#media-form-status");
        setStatusText(status, "Guardando…");
        try {
          const publishedAt = formValue(mediaForm, "publishedAt");
          const payload = {
            articleSlug: formValue(mediaForm, "articleSlug"),
            title: formValue(mediaForm, "title"),
            url: formValue(mediaForm, "url"),
            description: formValue(mediaForm, "description"),
            thumbnailUrl: formValue(mediaForm, "thumbnailUrl"),
            publishedAt: publishedAt || null,
            priority: asNumber(new FormData(mediaForm).get("priority")),
          };
          if (editingMediaId) {
            await authFetch(
              `${ADMIN_API}/content/media/${encodeURIComponent(editingMediaId)}`,
              { method: "PATCH", body: JSON.stringify(payload) },
            );
            setStatusText(status, "Video actualizado.", "success");
          } else {
            await authFetch(`${ADMIN_API}/content/media`, {
              method: "POST",
              body: JSON.stringify({ ...payload, active: true }),
            });
            setStatusText(
              status,
              "Video guardado y listo para el artículo.",
              "success",
            );
          }
          resetMediaForm();
          await refreshLists();
        } catch (error) {
          setStatusText(
            status,
            errorMessage(error, "No se pudo guardar el video."),
            "error",
          );
        }
      });
      bannerForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status =
          document.querySelector<HTMLElement>("#banner-form-status");
        setStatusText(status, "Guardando…");
        try {
          const payload = {
            placement: formValue(bannerForm, "placement"),
            title: formValue(bannerForm, "title"),
            text: formValue(bannerForm, "text"),
            cta: formValue(bannerForm, "cta"),
            href: formValue(bannerForm, "href"),
            image: formValue(bannerForm, "image") || null,
            audience: formValue(bannerForm, "audience"),
            device: formValue(bannerForm, "device"),
            type: formValue(bannerForm, "type"),
            priority: asNumber(new FormData(bannerForm).get("priority")),
            startAt: formValue(bannerForm, "startAt") || null,
            endAt: formValue(bannerForm, "endAt") || null,
          };
          if (editingBannerId) {
            await authFetch(
              `${ADMIN_API}/content/banners/${encodeURIComponent(editingBannerId)}`,
              { method: "PATCH", body: JSON.stringify(payload) },
            );
            setStatusText(status, "Banner actualizado.", "success");
          } else {
            await authFetch(`${ADMIN_API}/content/banners`, {
              method: "POST",
              body: JSON.stringify({ ...payload, active: true }),
            });
            setStatusText(status, "Banner creado.", "success");
          }
          resetBannerForm();
          await refreshLists();
        } catch (error) {
          setStatusText(
            status,
            errorMessage(error, "No se pudo crear el banner."),
            "error",
          );
        }
      });
    },
  };
}
