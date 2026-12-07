// Shinext — medios gestionados de los artículos del blog (puerto TS de
// assets/js/content-loader.js).
//
// Carga el video relacionado de un artículo desde Firestore (colección
// mediaEmbeds). Es contenido best-effort: si Firebase no está configurado
// en Cloudflare Pages, getFirebase() rechaza y el artículo estático sigue
// completo y usable (el catch del entry point lo absorbe).
import { getFirebase } from "./lib/firebase-client";
import { dateFrom } from "./lib/format";
import type { MediaEmbed } from "./lib/types";

void loadManagedArticleMedia().catch(() => {
  // Static article remains fully usable and indexable if managed media fails.
});

async function loadManagedArticleMedia(): Promise<void> {
  const { db } = await getFirebase();
  const { collection, getDocs, query, where } = await import("firebase/firestore/lite");
  const slug = location.pathname.replace(/^\/blog\//, "").replace(/\/$/, "");

  if (!slug) return;

  const snapshot = await getDocs(
    query(
      collection(db, "mediaEmbeds"),
      where("articleSlug", "==", slug),
      where("active", "==", true),
      where("public", "==", true),
    ),
  );

  if (snapshot.empty) return;

  const mediaList: MediaEmbed[] = snapshot.docs.map((document) => {
    const data = document.data() as Record<string, unknown>;
    return { id: document.id, ...data } as MediaEmbed;
  });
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
    // MediaEmbed.publishedAt puede ser un Timestamp de Firestore (toDate
    // opcional en el tipo) o una fecha plana: se normaliza antes de dateFrom.
    const rawPublished = media.publishedAt;
    const published =
      typeof rawPublished === "object" &&
      rawPublished !== null &&
      !(rawPublished instanceof Date) &&
      typeof rawPublished.toDate === "function"
        ? rawPublished.toDate()
        : dateFrom(rawPublished as string | Date | null);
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
