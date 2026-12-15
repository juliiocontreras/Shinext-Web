// Shinext — medios gestionados de los artículos del blog (puerto TS de
// assets/js/content-loader.js).
//
// Carga el video relacionado de un artículo desde Cloudflare D1 (Worker
// dispatch, GET /media?slug=; fase 2 de la migración fuera de Firebase).
// Es contenido best-effort: si la lectura falla, el artículo estático
// sigue completo y usable (el catch del entry point lo absorbe).
import { dateFrom } from "./lib/format";
import type { MediaEmbed } from "./lib/types";

const DISPATCH_URL = "https://shinext-dispatch.juliiocontreras.workers.dev";

void loadManagedArticleMedia().catch(() => {
  // Static article remains fully usable and indexable if managed media fails.
});

async function loadManagedArticleMedia(): Promise<void> {
  const slug = location.pathname.replace(/^\/blog\//, "").replace(/\/$/, "");

  if (!slug) return;

  const response = await fetch(
    `${DISPATCH_URL}/media?slug=${encodeURIComponent(slug)}`,
  );
  if (!response.ok) return;
  const payload = (await response.json()) as { media?: MediaEmbed[] };
  const mediaList = payload.media ?? [];
  if (!mediaList.length) return;

  const media = mediaList.sort(
    (a, b) => Number(a.priority || 0) - Number(b.priority || 0),
  )[0];

  const article = document.querySelector<HTMLElement>("article.article");
  if (!article || !media?.embedUrl || !["youtube", "tiktok"].includes(media.provider ?? "")) {
    return;
  }

  const section = document.createElement("section");
  section.className = "article-media";
  section.setAttribute("aria-label", "Video relacionado");

  const title = document.createElement("h2");
  title.textContent = media.title || "Video de Shinext";

  const preview = document.createElement("button");
  preview.type = "button";
  preview.className = "article-video-preview";
  preview.textContent =
    media.provider === "youtube" ? "Ver video de YouTube" : "Ver video de TikTok";

  preview.addEventListener(
    "click",
    () => {
      const iframe = document.createElement("iframe");
      iframe.src = media.embedUrl ?? "";
      iframe.title = media.title || "Video de Shinext";
      iframe.loading = "lazy";
      iframe.allow =
        "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share";
      iframe.allowFullscreen = true;
      iframe.referrerPolicy = "strict-origin-when-cross-origin";
      preview.replaceWith(iframe);
    },
    { once: true },
  );

  section.append(title, preview);

  if (media.provider === "youtube" && media.thumbnailUrl && media.publishedAt) {
    const published = dateFrom(media.publishedAt);
    if (published && !Number.isNaN(published.getTime())) {
      const structured = document.createElement("script");
      structured.type = "application/ld+json";
      structured.textContent = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "VideoObject",
        name: media.title || "Video de Shinext",
        description: media.description || "Video relacionado de Shinext.",
        thumbnailUrl: [media.thumbnailUrl],
        uploadDate: published.toISOString(),
        embedUrl: media.embedUrl,
        contentUrl: media.canonicalUrl || undefined,
      });
      document.head.append(structured);
    }
  }

  const lead = article.querySelector(".article-lead");
  if (lead?.parentNode) lead.insertAdjacentElement("afterend", section);
  else article.append(section);
}
