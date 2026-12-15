// Contenido del Shinext CRM: videos del blog (mediaEmbeds) y banners
// (bannerCampaigns), gestionados con las Cloud Functions
// saveMediaEmbed y saveBannerCampaign.
//
// En el plan gratuito de Firebase (Spark) las Functions están
// desactivadas: las acciones de guardar se rechazan con un mensaje claro
// en vez de fallar en silencio (ver sparkSafeCallable).
import { httpsCallable } from "firebase/functions";
import { collection, getDocs } from "firebase/firestore";
import { firebaseCapabilities, getFirebase } from "../../lib/firebase-client";
import { errorMessage, escapeHtml } from "../../lib/format";
import type { CrmView } from "./view";
import { asNumber, asString, formValue, setStatusText } from "./view";

export interface ContentView extends CrmView {
  collection?: undefined;
  renderItem?: undefined;
  mount: () => Promise<void>;
}

type SparkModeError = Error & { code?: string };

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

const saveMediaEmbed = sparkSafeCallable("saveMediaEmbed");
const saveBannerCampaign = sparkSafeCallable("saveBannerCampaign");

const LOAD_ERROR =
  '<div class="crm-empty">No tienes acceso a esta información o no pudo cargarse.</div>';

async function refreshLists(): Promise<void> {
  const media = document.querySelector("#content-media-list");
  const banners = document.querySelector("#content-banner-list");
  try {
    const { auth, db } = await getFirebase();
    if (!auth.currentUser) {
      // Contenido aún en Firestore (fase 2): sin sesión de Firebase no
      // hay lectura posible; aviso claro en vez de error de acceso.
      const migration =
        '<div class="crm-empty">Este módulo se está migrando a Cloudflare y estará disponible muy pronto.</div>';
      if (media) media.innerHTML = migration;
      if (banners) banners.innerHTML = migration;
      return;
    }
    const [mediaSnap, bannerSnap] = await Promise.all([
      getDocs(collection(db, "mediaEmbeds")),
      getDocs(collection(db, "bannerCampaigns")),
    ]);
    if (media) {
      media.innerHTML = mediaSnap.empty
        ? '<div class="crm-empty">Aún no hay videos administrados.</div>'
        : mediaSnap.docs
            .map((d) => {
              const x = d.data();
              return `<article class="crm-list-row"><div><small>${escapeHtml(asString(x["provider"]) || "video")} · ${escapeHtml(asString(x["articleSlug"]))}</small><strong>${escapeHtml(asString(x["title"]) || "Video")}</strong><span>${x["active"] === false ? "Inactivo" : "Activo"}</span></div><span class="crm-row-status">${escapeHtml(asString(x["provider"]) || "video")}</span></article>`;
            })
            .join("");
    }
    if (banners) {
      banners.innerHTML = bannerSnap.empty
        ? '<div class="crm-empty">Aún no hay banners administrados.</div>'
        : bannerSnap.docs
            .map((d) => {
              const x = d.data();
              return `<article class="crm-list-row"><div><small>${escapeHtml(asString(x["placement"]) || "banner")}</small><strong>${escapeHtml(asString(x["title"]) || "Campaña")}</strong><span>${escapeHtml(asString(x["text"]))}</span></div><span class="crm-row-status">${x["active"] === false ? "Inactivo" : "Activo"}</span></article>`;
            })
            .join("");
    }
  } catch {
    if (media) media.innerHTML = LOAD_ERROR;
    if (banners) banners.innerHTML = LOAD_ERROR;
  }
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
       <label>Fecha de publicación <small>(opcional)</small><input name="publishedAt" type="date"></label>
       <button class="crm-primary-button" type="submit">Guardar video</button>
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
       <div class="crm-form-split"><label>Audiencia<select name="audience"><option value="client">Clientes</option><option value="worker">Trabajadores</option><option value="both">Ambos</option></select></label><label>Dispositivo<select name="device"><option value="all">Todos</option><option value="mobile">Móvil</option><option value="desktop">Escritorio</option></select></label></div>
       <label>Prioridad<input name="priority" type="number" min="0" max="999" value="0"></label>
       <button class="crm-primary-button" type="submit">Crear banner</button>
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
      await refreshLists();
      const mediaForm = document.querySelector<HTMLFormElement>("#media-form");
      const bannerForm =
        document.querySelector<HTMLFormElement>("#banner-form");
      mediaForm?.addEventListener("submit", async (event) => {
        event.preventDefault();
        const status =
          document.querySelector<HTMLElement>("#media-form-status");
        setStatusText(status, "Guardando…");
        try {
          const publishedAt = formValue(mediaForm, "publishedAt");
          await saveMediaEmbed({
            articleSlug: formValue(mediaForm, "articleSlug"),
            title: formValue(mediaForm, "title"),
            url: formValue(mediaForm, "url"),
            description: formValue(mediaForm, "description"),
            thumbnailUrl: formValue(mediaForm, "thumbnailUrl"),
            publishedAt: publishedAt || null,
            active: true,
          });
          mediaForm.reset();
          setStatusText(
            status,
            "Video guardado y listo para el artículo.",
            "success",
          );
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
          await saveBannerCampaign({
            placement: formValue(bannerForm, "placement"),
            title: formValue(bannerForm, "title"),
            text: formValue(bannerForm, "text"),
            cta: formValue(bannerForm, "cta"),
            href: formValue(bannerForm, "href"),
            audience: formValue(bannerForm, "audience"),
            device: formValue(bannerForm, "device"),
            priority: asNumber(
              new FormData(bannerForm).get("priority"),
            ),
            active: true,
          });
          bannerForm.reset();
          setStatusText(status, "Banner creado.", "success");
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
